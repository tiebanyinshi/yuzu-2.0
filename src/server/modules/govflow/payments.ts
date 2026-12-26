// 业财法 P05：付款与紧急特批（docs/APPROVAL_V4.md 第 9 节）。
//   POST /api/gf/payments                 发起付款申请（含税）：按合同 / 无合同 / 紧急特批分路，拦截重复支付与绕开合同
//   GET  /api/gf/payments/:id             付款要点、已付、特批剩余
//   POST /api/gf/payments/:id/pay         出纳付款：独立核验收款账户（要重新输入、与当前账户一致），分次累计不超申请金额与特批金额
//   POST /api/gf/payments/:id/reauthorize 换户以后旧授权失效：在同一张申请上开新一轮 部门负责人 → 财总 → CFO 三岗授权（业财法 V2.0 第 1 批）
//   POST /api/gf/payments/:id/reconfirm   （停用）原来的「财务一人重新确认」：换户沿用旧授权（必测反例 15），改走重新授权
//   POST /api/gf/payments/:id/invoice     后补发票（同一收款方同一发票号只付一次）

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addWorkdays, type GfRole } from '@shared/govflow';
import {
  INVOICE_LATER_WORKDAYS,
  INVOICE_STATES,
  PAYMENT_CATEGORIES,
  PAYMENT_REAUTH_NODES,
  PAYMENT_SEATS,
  routePayment,
  type InvoiceState,
  type PaymentReauthView,
  type PaymentRoute,
  type PaymentView,
} from '@shared/govflow-payment';
import { formatAmount } from '@shared/money';
import { maskAccount } from '@shared/mask';
import type { Db, Tx } from '../../db';
import { isUniqueViolation } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { staffOnly } from './staff-only';
import { createDocOnce } from './doc-key';
import { assertExecutionAuthority, docScope, everApproved, insertDoc, latestFlow, loadDoc, registerHooks, rolesOf, submitFlow, type DocRow, holidaysSince, gfToday } from './engine';
import { canView } from './routes';
import { lockReauthorization, mandateView, checkEmergency, invalidateForAccount, invalidateSupplier, registerAuthorityRoutes, reservePayment } from './payment-authority';
import { lockPaymentKey, recordEvent, replayEvent } from './payment-events';
import { evidenceView, openTask } from './payment-evidence';
import { checkReauthorization, controlApplication, lockPaymentSources, recheckPerformance, registerPaymentControls } from './payment-controls';
import { assertNotPaused } from './holds';
import { inLibrary } from './supply';
import { templateFor } from './types';

const uuid = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const yuan = (c: number) => `¥${formatAmount(c)}`;

/**
 * 在途 + 已付的付款申请（没撤回、最近一轮没驳回）。审批通过过的照旧算（业财法 V2.0 第 1 批）：换户的重新授权那一轮被驳回，
 * 原来批准的金额、已经付出去的钱、用过的发票号照旧占着合同、特批与发票查重，不能因此再另付一遍。
 */
const ACTIVE = (db: Db) => db`d.doc_type = 'payment' AND d.withdrawn_at IS NULL
  AND (EXISTS (SELECT 1 FROM gf_flows a WHERE a.doc_id = d.id AND a.status = 'approved')
    OR NOT EXISTS (SELECT 1 FROM gf_flows f WHERE f.doc_id = d.id AND f.status IN ('rejected') AND f.round = (SELECT max(round) FROM gf_flows g WHERE g.doc_id = d.id)))`;

/**
 * 同一收款方、同一发票号只付一次：按账户加锁（几个账户按字典序锁，不死锁；调用方已锁住要改的那张付款单），
 * 再查在途与已付的付款申请——重新授权在审的单按旧账户、待批的新账户都算（业财法 V2.0 第 1 批，审查第 2 轮）。
 * 返回撞上的那张单号，没撞上返回 null。
 */
async function dupInvoice(tx: Tx, accounts: string[], invoiceNo: string, excludeDocId: number | null): Promise<string | null> {
  const list = [...new Set(accounts.filter(Boolean))].sort();
  for (const a of list) await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`gf_payee:${a}`}, 0))`;
  if (!invoiceNo || !list.length) return null;
  const [dup] = await tx<{ bizNo: string }[]>`
    SELECT d.biz_no FROM gf_docs d WHERE ${ACTIVE(tx)} AND d.id <> ${excludeDocId ?? 0} AND d.payload->>'invoiceNo' = ${invoiceNo}
      AND (d.payload->>'payeeAccount' IN ${tx(list)} OR (d.payload->'reauth'->>'status' = 'pending' AND d.payload->'reauth'->>'account' IN ${tx(list)}))
    LIMIT 1`;
  return dup?.bizNo ?? null;
}

const PaymentInput = z.object({
  clientKey: uuid,
  title: z.string().trim().min(2).max(100),
  departmentId: z.number().int().positive(),
  category: z.enum(PAYMENT_CATEGORIES),
  contractDocId: z.number().int().positive().nullable().default(null),
  paymentNode: z.string().trim().max(60).default(''),
  supplierId: z.number().int().positive().nullable().default(null),
  payeeName: z.string().trim().max(80).default(''),
  payeeAccount: z
    .string()
    .trim()
    .regex(/^\d{6,30}$/, '收款账号是 6–30 位数字')
    .nullable()
    .default(null),
  amountCents: z.number().int().positive('付款金额要大于 0').max(100_000_000_000),
  acceptanceBasis: z.string().trim().max(300).default(''),
  prepay: z.boolean().default(false),
  invoice: z.enum(INVOICE_STATES),
  invoiceNo: z.string().trim().max(40).default(''),
  abnormal: z.boolean().default(false),
  authorizationNo: z.string().trim().min(1).max(64).optional(),
  specialId: z.number().int().positive().nullable().default(null),
  note: z.string().trim().max(500).default(''),
});
type PaymentInputT = z.infer<typeof PaymentInput>;

async function createPayment(deps: Deps, input: PaymentInputT, actor: Actor, ip: string): Promise<number> {
  const requestHash = hashRequest({ ...input, clientKey: undefined });
  const key = { clientKey: input.clientKey, actorId: actor.id, requestHash, mismatch: '该操作编号已用于另一笔付款，请刷新页面后重新填写' };
  const create = async (tx: Tx) => {
    if (input.specialId !== null) throw conflict('GF_REAUTH_REQUIRED', legacyMessage);
    const emergency = !!input.authorizationNo;
    // 合同与收款方
    let contract: DocRow | null = null;
    let contractValid = false;
    let supplierId = input.supplierId;
    let payeeName = input.payeeName;
    let accountName = '';
    if (input.contractDocId !== null) {
      contract = await loadDoc(tx, input.contractDocId, true);
      if (contract.docType !== 'contract') throw unprocessable('GF_CONTRACT', '关联的不是合同');
      const f = await latestFlow(tx, contract.id);
      contractValid = f?.status === 'approved' && !contract.withdrawnAt && !contract.payload.supersededBy;
      if (emergency && !contractValid && (contract.withdrawnAt || contract.payload.supersededBy || f?.status !== 'pending' || (await everApproved(tx, contract.id))))
        throw conflict('GF_AUTH_STALE', '紧急付款关联合同须在审或有效，已退回、驳回或作废的不能再付');
      supplierId = contract.payload.supplierId ? Number(contract.payload.supplierId) : supplierId;
      payeeName = String(contract.payload.counterparty ?? payeeName);
    }
    let payeeAccount = input.payeeAccount;
    let accountChangePending = false;
    let supplierActive = false;
    if (supplierId !== null) {
      const [s] = await tx<{ name: string; accountName: string; bankAccount: string; pendingChangeDocId: number | null; status: string }[]>`
        SELECT name, account_name, bank_account, pending_change_doc_id, status FROM gf_suppliers WHERE id = ${supplierId} FOR SHARE`;
      if (!s) throw unprocessable('GF_SUPPLIER', '供应商不存在');
      payeeName = s.name;
      accountName = s.accountName;
      payeeAccount = s.bankAccount || payeeAccount;
      accountChangePending = s.pendingChangeDocId !== null;
      supplierActive = (await inLibrary(tx, supplierId)).ok;
    }
    if (!payeeAccount) throw unprocessable('GF_PAYEE', '请填收款账号');
    if (!payeeName) throw unprocessable('GF_PAYEE', '请填收款方');
    // 同一合同串行算剩余应付；同一收款方同一发票号只付一次
    if (contract) await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`gf_contract_pay:${contract.id}`}, 0))`;
    const dup = await dupInvoice(tx, [payeeAccount], input.invoiceNo, null);
    if (dup) throw conflict('GF_DUPLICATE_PAYMENT', `同一收款方、同一发票号已经有付款申请（${dup}），不能重复支付`);
    let remaining: number | null = null;
    if (contract) {
      const total = Number(contract.payload.taxInclusiveCents ?? contract.amountCents ?? 0);
      const [used] = await tx<{ s: number }[]>`
        SELECT coalesce(sum(d.amount_cents), 0)::bigint AS s FROM gf_docs d WHERE ${ACTIVE(tx)} AND (d.payload->>'contractDocId')::bigint = ${contract.id}`;
      remaining = total - Number(used!.s);
    }
    if (emergency && supplierActive && contractValid) throw unprocessable('GF_NOT_EMERGENCY', '供应商已入库、合同已完成审批：走正常付款，不用紧急特批');
    if (input.payeeAccount && input.payeeAccount !== payeeAccount) throw conflict(emergency ? 'GF_SPECIAL_ACCOUNT' : 'GF_ACCOUNT_MISMATCH', '收款账户与供应商资料不一致');
    if (input.payeeName && input.payeeName !== payeeName) throw conflict('GF_AUTH_STALE', '收款方与合同或供应商资料不一致');
    if (input.supplierId !== null && input.supplierId !== supplierId) throw conflict('GF_CONTRACT_SCOPE', '供应商与关联合同不一致');
    const special = input.authorizationNo ? await reservePayment(tx, input.authorizationNo, actor, { ...input, payeeAccount, payeeName, supplierId }) : null;
    if (special && ((contract?.entityId && contract.entityId !== special.entityId) || special.accountName !== (accountName || payeeName))) throw conflict('GF_AUTH_STALE', '主体或户名变化，请重签');
    if (emergency && remaining !== null && input.amountCents > remaining) throw conflict('GF_OVERPAY', '申请超过合同余额（含在途）');
    const route: PaymentRoute = routePayment({
      hasContract: contract !== null,
      contractValid,
      category: input.category,
      amountCents: input.amountCents,
      remainingCents: remaining,
      hasAcceptanceBasis: input.acceptanceBasis.length >= 2,
      prepay: input.prepay,
      invoice: input.invoice,
      accountChangePending,
      abnormal: input.abnormal,
      emergency,
    });
    if (route.blockers.length) {
      const code = route.blockers.some((b) => b.includes('必须签合同'))
        ? 'GF_CONTRACT_REQUIRED'
        : route.blockers.some((b) => b.includes('重复支付'))
          ? 'GF_OVERPAY'
          : route.blockers.some((b) => b.includes('账户'))
            ? 'GF_ACCOUNT_PENDING'
            : 'GF_PAYMENT_BLOCKED';
      throw unprocessable(code, route.blockers.join('；'), { blockers: route.blockers });
    }
    // 普通合同付款留存真实履约依据。紧急付款沿用三岗授权的主体及范围，不能套用普通节点。
    const controls = special ? { entityId: special.entityId, payload: {} } : await controlApplication(tx, contract, input, actor.id);
    const flags: string[] = [];
    if (input.abnormal) flags.push('abnormal');
    if (input.prepay) flags.push('prepay');
    if (emergency) flags.push('urgent');
    const today = gfToday();
    const invoiceLater = input.invoice !== 'received';
    const id = await insertDoc(
      tx,
      {
        docType: 'payment',
        title: `付款：${input.title}`,
        note: input.note,
        departmentId: input.departmentId,
        entityId: controls.entityId,
        amountCents: input.amountCents,
        relatedDocId: contract?.id ?? null,
        flags,
        payload: {
          path: route.path,
          category: input.category,
          contractDocId: contract?.id ?? null,
          contractNo: contract?.payload.contractNo ?? null,
          paymentNode: input.paymentNode,
          supplierId,
          payeeName,
          payeeAccount,
          acceptanceBasis: input.acceptanceBasis,
          // 13 以服务端核出的 ERP 验收记录覆盖申请人填写的说明。
          ...controls.payload,
          prepay: input.prepay,
          invoice: input.invoice,
          invoiceNo: input.invoiceNo,
          specialId: input.specialId,
          specialNo: input.authorizationNo ?? null,
          accountName: accountName || payeeName,
          authorizationId: special?.id ?? null,
          authorizationRevision: special?.revision ?? null,
          authorizationFlowId: special?.flowId ?? null,
          needsReconfirm: false,
        },
        clientKey: input.clientKey,
        requestHash,
        dueOn: input.invoice === 'later' ? addWorkdays(today, INVOICE_LATER_WORKDAYS, await holidaysSince(tx, 7)) : null,
      },
      actor,
      today,
    );
    if (special) await recordEvent(tx, id, actor.id, 'reserve', { sourceId: special.id, amountCents: input.amountCents, revision: special.revision }, { flowId: special.flowId, ip });
    await writeAudit(tx, { staffId: actor.id, action: 'gf_payment', targetType: 'gf_doc', targetId: id, detail: { op: 'create', amountCents: input.amountCents }, ip });
    if (invoiceLater) await tx`UPDATE gf_docs SET backfill_open = true WHERE id = ${id}`;
    const doc = await loadDoc(tx, id, true);
    await submitFlow(tx, doc, await templateFor(tx, doc), actor);
    return id;
  };
  return createDocOnce(deps.sql, key, create, lockPaymentKey);
}

/** 审批链按发起时定下的路径重排（退回再提交时）；重新授权那一轮（还没通过）照旧是三岗授权 */
const reauthPending = (doc: DocRow) => (doc.payload.reauth as { status?: string } | undefined)?.status === 'pending';

function nodesFor(doc: DocRow) {
  const p = doc.payload;
  if (reauthPending(doc)) return PAYMENT_REAUTH_NODES;
  return routePayment({
    hasContract: p.contractDocId !== null,
    contractValid: true,
    category: p.category as PaymentInputT['category'],
    amountCents: doc.amountCents ?? 0,
    remainingCents: null,
    hasAcceptanceBasis: true,
    prepay: p.prepay === true,
    invoice: p.invoice as InvoiceState,
    accountChangePending: false,
    abnormal: doc.flags.includes('abnormal'),
    emergency: !!p.authorizationId || !!p.specialId,
  }).nodes;
}

interface ReauthRecord {
  status: 'pending' | 'approved';
  account: string;
  previous: string;
  revision?: number;
  payeeName?: string;
  accountName?: string;
  supplierVersion?: number;
  reason: string;
  requestedBy: number;
  at: string;
}

// 历史双人特批只供查账，换户重签也不能把它转为新三岗授权。
const legacyPayment = (doc: DocRow) => !!doc.payload.specialId || (doc.payload.path === 'emergency' && !doc.payload.authorizationId);
const legacyMessage = '旧双人特批仅供追溯，请核对历史实付和在途后从三岗授权原单申请';

registerHooks('payment', {
  template: nodesFor,
  // 重新授权那一轮（含退回以后再交）固定三岗，不随「流程与阈值」里给付款设的流程改
  lockedNodes: (doc) => (reauthPending(doc) ? PAYMENT_REAUTH_NODES : doc.payload.authorizationId ? [{ kind: 'role', role: 'cashier', stage: 'final', serialSpecial: true }] : null),
  beforeApprove: async (tx, doc, _flow, { actor }) => {
    if (legacyPayment(doc)) throw conflict('GF_REAUTH_REQUIRED', legacyMessage);
    if (!doc.payload.authorizationId || reauthPending(doc)) return;
    const { signers } = await checkEmergency(tx, doc, true);
    if (signers.includes(actor.id) || !(await rolesOf(tx, actor.id, undefined, docScope(doc))).includes('cashier')) throw forbidden('请由独立出纳核验');
  },
  beforeExecute: async (tx, doc, step) => {
    if (step !== 'archive') throw conflict('GF_PAYMENT_EXECUTE', '请由出纳登记实付，不可手动标记付款完成');
    const [open] = await tx`SELECT FROM gf_payouts o JOIN gf_payout_tasks t ON t.payout_id=o.id WHERE o.doc_id=${doc.id} AND t.closed_at IS NULL`;
    if (open) throw conflict('GF_SPECIAL_OPEN', '仍有分笔微信补证未完成');
    const [returned] = await tx`SELECT FROM gf_payment_events WHERE doc_id=${doc.id} AND kind='return'`;
    if (returned) throw conflict('GF_BANK_RETURN', '存在退汇待核对，暂不能归档');
  },
  // 记下这一轮授权的是哪个账户、多少钱、哪份合同：之后任何一样变了，旧授权就不算数（业财法 V2.0 第 1 批，问题 2）
  approved: async (tx, doc, actor) => {
    const p = doc.payload;
    const reauth = p.reauth as ReauthRecord | undefined;
    const reauthorized = reauth?.status === 'pending';
    const account = reauthorized ? reauth.account : String(p.payeeAccount);
    const before = p.authorized as { reauthorized?: boolean } | undefined;
    const authorized = {
      payeeAccount: account,
      payeeName: reauthorized ? (reauth.payeeName ?? p.payeeName) : p.payeeName,
      accountName: reauthorized ? (reauth.accountName ?? p.accountName) : p.accountName,
      title: doc.title,
      category: p.category,
      prepay: p.prepay,
      paymentNode: p.paymentNode,
      entityId: doc.entityId,
      departmentId: doc.departmentId,
      supplierId: p.supplierId,
      amountCents: doc.amountCents ?? 0,
      contractDocId: p.contractDocId ?? null,
      reauthorized: reauthorized || before?.reauthorized === true,
      at: new Date().toISOString(),
    };
    const patch: Record<string, unknown> = { authorized };
    if (reauthorized) {
      // 换到新账户生效前再核一次：在审期间新账户上可能已有同一发票号的单（补发票、别人新建），撞了不批
      const dup = await dupInvoice(tx, [account], String(p.invoiceNo ?? ''), doc.id);
      if (dup) throw conflict('GF_DUPLICATE_PAYMENT', `新账户同一发票号已经有付款申请（${dup}），不能按新账户授权：请先核对发票`);
      // 21 先验供应商档案版本。15 还要核对被撤销的原授权与本申请取得的新版本。
      const currentName = await checkReauthorization(tx, doc);
      if (currentName != null && currentName !== authorized.accountName) throw conflict('GF_ACCOUNT_CHANGED', '签批期间户名发生变化，请按最新资料重新授权');
      const round = (await latestFlow(tx, doc.id))!;
      const signs = await tx<{ seat: string; actorId: number; level: number }[]>`SELECT seat,actor_id,level FROM gf_flow_actions WHERE flow_id=${round.id} AND action='approve' ORDER BY id`;
      if (
        signs.length !== 3 ||
        new Set(signs.map((s) => s.actorId)).size !== 3 ||
        signs.some((s, i) => s.level !== i + 1 || s.seat !== PAYMENT_SEATS[i] || [doc.createdBy, round.submittedBy, doc.subjectStaffId].includes(s.actorId))
      )
        throw conflict('GF_REAUTH_REQUIRED', '换户必须在同一轮取得部门负责人、财总和 CFO 的独立顺签');
      if (p.authorizationId) {
        const { authority: a } = await lockReauthorization(tx, doc);
        if (a.revision !== reauth.revision || a.targetAccount !== account || a.targetName !== authorized.accountName)
          throw conflict('GF_AUTH_STALE', '签批期间收款资料再次发生变化，请退回后按最新资料重签');
        patch.authorizationRevision = a.revision;
      }
      await recordEvent(
        tx,
        doc.id,
        actor.id,
        'grant',
        { reason: reauth.reason, account: maskAccount(account), supplierVersion: reauth.supplierVersion ?? null, revision: reauth.revision ?? null },
        { flowId: round.id },
      );
      Object.assign(patch, { payeeName: authorized.payeeName, accountName: authorized.accountName, payeeAccount: account, needsReconfirm: false, reauth: { ...reauth, status: 'approved' } });
    }
    await tx`UPDATE gf_docs SET payload = payload || ${tx.json(patch as never)}, version = version + 1 WHERE id = ${doc.id}`;
  },
  ccRoles: (doc) => (doc.payload.path === 'normal' || doc.payload.path === 'no_contract' ? [] : ['chairman', 'business_gm', 'finance_chief', 'cfo']),
  beforeSubmit: async (tx, doc) => {
    if (legacyPayment(doc)) throw conflict('GF_REAUTH_REQUIRED', legacyMessage);
    if (reauthPending(doc)) {
      if (doc.payload.authorizationId) await lockReauthorization(tx, doc);
      await checkReauthorization(tx, doc, true);
    }
    if (doc.payload.supplierId) {
      const [s] = await tx<{ pendingChangeDocId: number | null }[]>`SELECT pending_change_doc_id FROM gf_suppliers WHERE id = ${Number(doc.payload.supplierId)}`;
      if (s?.pendingChangeDocId) throw conflict('GF_ACCOUNT_PENDING', '收款账户有在审的变更，审完再付');
    }
  },
});

/**
 * 现在还能不能按原来的授权付（业财法 V2.0 第 1 批，问题 2、必测反例 15）：收款账户变了（供应商换户、变更在审、与授权时的不一致、
 * 与特批时确认的不一致）、关联的合同变更作废了，旧授权一律失效。返回原因与能不能靠重新授权补上（合同作废的要按新合同重新发起）。
 */
async function authStale(db: Db, doc: DocRow): Promise<{ reason: string; code: 'GF_ACCOUNT_CHANGED' | 'GF_AUTH_STALE'; reauthorizable: boolean } | null> {
  const p = doc.payload;
  if (legacyPayment(doc)) return { reason: legacyMessage, code: 'GF_AUTH_STALE', reauthorizable: false };
  if (p.contractDocId) {
    const contract = await loadDoc(db, Number(p.contractDocId));
    const f = await latestFlow(db, contract.id);
    const pendingEmergency = p.authorizationId && f?.status === 'pending' && !(await everApproved(db, contract.id));
    if (contract.withdrawnAt || contract.payload.supersededBy || (f?.status !== 'approved' && !pendingEmergency)) {
      return { reason: '关联的合同已变更作废（或已撤回）：原付款授权失效，请按新合同重新发起付款', code: 'GF_AUTH_STALE', reauthorizable: false };
    }
  }
  const snapshot = p.authorized as Record<string, unknown> | undefined;
  if (
    snapshot?.title !== undefined &&
    (snapshot.amountCents !== doc.amountCents ||
      snapshot.title !== doc.title ||
      snapshot.category !== p.category ||
      snapshot.paymentNode !== p.paymentNode ||
      snapshot.prepay !== p.prepay ||
      snapshot.departmentId !== doc.departmentId ||
      snapshot.entityId !== doc.entityId ||
      snapshot.supplierId !== p.supplierId ||
      snapshot.contractDocId !== p.contractDocId ||
      snapshot.payeeName !== p.payeeName ||
      snapshot.accountName !== p.accountName)
  )
    return { reason: '金额、收款方、主体、部门或用途与批准版本不同，请重新申请', code: 'GF_AUTH_STALE', reauthorizable: false };
  if (p.authorizationId) {
    try {
      await checkEmergency(db, doc);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      return { reason: e.message, code: e.code === 'GF_ACCOUNT_CHANGED' ? 'GF_ACCOUNT_CHANGED' : 'GF_AUTH_STALE', reauthorizable: e.code === 'GF_ACCOUNT_CHANGED' };
    }
  }
  const pendingReauth = (p.reauth as ReauthRecord | undefined)?.status === 'pending';
  if (p.needsReconfirm || pendingReauth)
    return {
      reason: p.authorizationId ? '原特批余款已失效，请对本申请重新取得部门负责人 → 财总 → CFO 授权' : '收款资料已变更，请核实银行在途，再由部门负责人 → 财总 → CFO 重新授权本单',
      code: 'GF_ACCOUNT_CHANGED',
      reauthorizable: true,
    };
  const authorized = p.authorized as { payeeAccount?: string; reauthorized?: boolean } | undefined;
  if (authorized?.payeeAccount && authorized.payeeAccount !== p.payeeAccount) {
    return { reason: '收款账户与授权时的不一致：要重新授权', code: 'GF_ACCOUNT_CHANGED', reauthorizable: true };
  }
  if (p.supplierId) {
    const [s] = await db<
      { name: string; accountName: string; bankAccount: string; pendingChangeDocId: number | null }[]
    >`SELECT name,account_name,bank_account, pending_change_doc_id FROM gf_suppliers WHERE id = ${Number(p.supplierId)}`;
    if (s?.pendingChangeDocId) return { reason: '供应商收款账户有在审的变更：审完以后要重新授权', code: 'GF_ACCOUNT_CHANGED', reauthorizable: false };
    if (s?.bankAccount !== p.payeeAccount || (p.accountName && (s?.accountName !== p.accountName || s?.name !== p.payeeName)))
      return { reason: '供应商收款账户已变更：原来的付款授权已失效，要部门负责人 → 财总 → CFO 重新授权', code: 'GF_ACCOUNT_CHANGED', reauthorizable: true };
  }
  return null;
}

async function paymentView(db: Db, doc: DocRow, actor: Actor): Promise<PaymentView> {
  const p = doc.payload;
  const stale = doc.completedAt || doc.withdrawnAt ? null : await authStale(db, doc);
  const flow = await latestFlow(db, doc.id);
  const roles = await rolesOf(db, actor.id, undefined, docScope(doc));
  // 能重新授权：授权失效了（供应商换户、特批账户对不上、上次重新授权被退回或驳回），或手填收款方的单要主动换账户
  const open = !doc.completedAt && !doc.withdrawnAt && flow?.status !== 'pending' && (await everApproved(db, doc.id));
  const wants = stale ? stale.reauthorizable : !p.supplierId;
  const canReauthorize = open && wants && (doc.createdBy === actor.id || roles.includes('finance_reviewer'));
  const payouts = await db<{ id: number; amountCents: number; payeeAccount: string; bankRef: string; paidByName: string; paidAt: Date }[]>`
    SELECT o.id, o.amount_cents, o.payee_account, o.bank_ref, s.display_name AS paid_by_name, o.paid_at FROM gf_payouts o JOIN staff s ON s.id = o.paid_by WHERE o.doc_id = ${doc.id} ORDER BY o.id`;
  let specialRemaining: number | null = null;
  if (p.specialId) {
    const [r] = await db<{ amount: number; used: number }[]>`
      SELECT s.amount_cents AS amount, coalesce((SELECT sum(o.amount_cents) FROM gf_payouts o JOIN gf_docs d ON d.id = o.doc_id WHERE (d.payload->>'specialId')::bigint = s.id), 0)::bigint AS used
      FROM gf_specials s WHERE s.id = ${Number(p.specialId)}`;
    specialRemaining = r ? Number(r.amount) - Number(r.used) : null;
  }
  const authorization = p.authorizationId ? await mandateView(db, await loadDoc(db, Number(p.authorizationId)), actor) : null;
  if (authorization) specialRemaining = authorization.amountCents - authorization.paidCents;
  const evidence = await evidenceView(db, doc.id);
  const history = await db<
    { action: string; by: string; at: Date; note: string }[]
  >`SELECT e.kind AS action,s.display_name AS by,e.created_at AS at,coalesce(e.detail->>'reason',e.detail->>'account','') AS note
    FROM gf_payment_events e JOIN staff s ON s.id=e.staff_id WHERE e.doc_id=${doc.id} OR e.doc_id=${Number(p.authorizationId ?? 0)} ORDER BY e.id`;
  const [signed] =
    await db`SELECT FROM gf_flow_actions a JOIN gf_flows f ON f.id=a.flow_id WHERE f.doc_id IN (${doc.id},${Number(p.authorizationId ?? 0)}) AND a.action='approve' AND a.seat<>'cashier' AND a.actor_id=${actor.id}`;
  return {
    authorization,
    history: history.map((r) => ({ ...r, at: new Date(r.at).toISOString() })),
    canBackfill: actor.id === doc.createdBy || roles.includes('finance_reviewer'),
    canReportReturn: roles.includes('cashier') || roles.includes('finance_reviewer'),
    docId: doc.id,
    path: p.path as PaymentView['path'],
    contractDocId: p.contractDocId ? Number(p.contractDocId) : null,
    contractNo: (p.contractNo as string | null) ?? null,
    supplierId: p.supplierId ? Number(p.supplierId) : null,
    payeeName: String(p.payeeName),
    accountName: String(p.accountName ?? p.payeeName),
    payeeAccountMasked: maskAccount(String(p.payeeAccount)),
    amountCents: doc.amountCents ?? 0,
    paidCents: payouts.reduce((a, o) => a + Number(o.amountCents), 0),
    invoice: p.invoice as InvoiceState,
    invoiceNo: String(p.invoiceNo ?? ''),
    needsReconfirm: p.needsReconfirm === true || (p.reauth as ReauthRecord | undefined)?.status === 'pending',
    authStale: stale?.reason ?? null,
    canReauthorize,
    canPay: roles.includes('cashier') && open && !stale && flow?.status === 'approved' && (!p.authorizationId || (!signed && actor.id !== doc.createdBy)),
    reauth: await reauthView(db, p.reauth as ReauthRecord | undefined),
    specialId: p.specialId ? Number(p.specialId) : null,
    specialNo: (p.specialNo as string | null) ?? null,
    specialRemainingCents: specialRemaining,
    payouts: payouts.map((o) => ({
      ...o,
      ...(evidence.get(o.id) ?? { returnNote: null, evidence: null }),
      id: Number(o.id),
      amountCents: Number(o.amountCents),
      payeeAccount: maskAccount(o.payeeAccount),
      paidAt: new Date(o.paidAt).toISOString(),
    })),
  };
}

async function reauthView(db: Db, r: ReauthRecord | undefined): Promise<PaymentReauthView | null> {
  if (!r) return null;
  const [who] = await db<{ name: string }[]>`SELECT display_name AS name FROM staff WHERE id = ${r.requestedBy}`;
  return {
    status: r.status,
    reason: r.reason,
    accountName: r.accountName ?? '',
    accountMasked: maskAccount(r.account),
    previousMasked: maskAccount(r.previous),
    requestedByName: who?.name ?? '',
    at: r.at,
  };
}

/** 21 暂停供应商所有未付清申请。15 同时撤销特批原单的剩余授权，包括还没有付款申请的授权。 */
export async function flagReconfirm(tx: Tx, supplierId: number, actorId: number) {
  await tx`
    UPDATE gf_docs SET payload = payload || '{"needsReconfirm": true}'::jsonb, version = version + 1
    WHERE doc_type = 'payment' AND (payload->>'supplierId')::bigint = ${supplierId} AND completed_at IS NULL AND withdrawn_at IS NULL`;
  await invalidateSupplier(tx, supplierId, actorId);
}

const PayInput = z.object({
  clientKey: uuid,
  amountCents: z.number().int().positive(),
  paidAt: z.iso.datetime({ offset: true }).optional(),
  nameConfirm: z.string().trim().max(80).optional(),
  consentChecked: z.boolean().optional(),
  bankRef: z.string().trim().min(4, '请填银行流水号').max(60),
  accountConfirm: z
    .string()
    .trim()
    .regex(/^\d{6,30}$/, '请重新输入收款账号核对'),
});

// OA 先批、随后补录微信的，出纳核验原件可能晚于付款单批准。两个时点都要核对。
function payoutTime(requested: string | undefined, approval: string | undefined, emergency: { wechat: boolean; verifiedAt?: string } | null) {
  const paidAt = requested ? new Date(requested) : new Date();
  if (emergency?.wechat && !emergency.verifiedAt) throw conflict('GF_AUTH_STALE', '缺少出纳核验微信原件的时间，请核对原授权');
  const earliest = Math.max(approval ? Date.parse(approval) : 0, emergency?.verifiedAt ? Date.parse(emergency.verifiedAt) : 0);
  if (!Number.isFinite(earliest) || paidAt.getTime() < earliest || paidAt.getTime() > Date.now()) throw unprocessable('GF_PAY_TIME', '实付不能早于本轮批准和微信核验，也不能晚于现在');
  return paidAt;
}

const ReauthInput = z.object({
  clientKey: uuid.optional(),
  reason: z.string().trim().min(2, '请写重新授权的原因（至少 2 个字）').max(200),
  accountName: z.string().trim().min(1).max(80).optional(),
  /** 没有供应商档案（手填收款方）的付款：新的收款账号 */
  payeeAccount: z
    .string()
    .trim()
    .regex(/^\d{6,30}$/, '收款账号是 6–30 位数字')
    .nullable()
    .default(null),
});

export function registerPaymentRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  registerPaymentControls(app, deps, staffOnly);
  // 办某一张付款单的角色：只认管得到这张单的经营主体、费用承担部门的授权
  const hasRole = async (tx: Tx, actor: Actor, roles: readonly GfRole[], doc: DocRow) => (await rolesOf(tx, actor.id, undefined, docScope(doc))).some((r) => roles.includes(r));

  registerAuthorityRoutes(app, deps, staffOnly);
  app.post('/api/gf/payments', { preHandler: staffOnly }, async (req) => {
    const input = parse(PaymentInput, req.body);
    const id = await createPayment(deps, input, req.actor, req.ip);
    return { docId: id };
  });
  app.get('/api/gf/payments/:id', { preHandler: staffOnly }, async (req) => {
    const doc = await loadDoc(sql, parse(idParam, req.params).id);
    if (doc.docType !== 'payment') throw notFound('不是付款申请');
    const roles = await rolesOf(sql, req.actor.id, undefined, docScope(doc));
    if ((doc.payload.authorizationId || !roles.some((r) => ['cashier', 'finance_reviewer', 'finance_chief', 'cfo'].includes(r))) && !(await canView(sql, req.actor, doc)))
      throw forbidden('无权查看这张付款申请');
    return paymentView(sql, doc, req.actor);
  });
  app.post('/api/gf/payments/:id/pay', { preHandler: staffOnly }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(PayInput, req.body);
    await withTx(sql, async (tx) => {
      if (await replayEvent(tx, input.clientKey, req.actor.id, 'pay', { id, ...input })) return;
      await lockPaymentSources(tx, id);
      const doc = await loadDoc(tx, id, true);
      if (doc.docType !== 'payment') throw notFound('不是付款申请');

      // 同一编号原样重提不再付；编号用在了别的付款申请、别的金额或流水号上拒绝（锁里核对内容，2026-12-09 同类排查）
      const [done] = await tx<{ docId: number; amountCents: number; bankRef: string; paidBy: number; payeeAccount: string }[]>`
        SELECT doc_id, amount_cents, bank_ref,paid_by,payee_account FROM gf_payouts WHERE client_key = ${input.clientKey}`;
      if (done) {
        if (
          Number(done.docId) !== id ||
          Number(done.amountCents) !== input.amountCents ||
          done.bankRef !== input.bankRef ||
          done.payeeAccount !== input.accountConfirm ||
          done.paidBy !== req.actor.id ||
          input.paidAt ||
          input.nameConfirm ||
          input.consentChecked
        )
          throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔付款，请刷新页面后重新操作');
        return;
      }
      if (!(await hasRole(tx, req.actor, ['cashier'], doc))) throw forbidden('付款由出纳操作');
      const flow = await latestFlow(tx, id);
      if (flow?.status !== 'approved') throw conflict('GF_NOT_APPROVED', '审批通过以后才能付款');
      if (doc.withdrawnAt) throw conflict('GF_WITHDRAWN', '已撤回');
      const p = doc.payload;
      if (p.contractDocId) await assertNotPaused(tx, Number(p.contractDocId));
      await assertExecutionAuthority(tx, doc, flow);
      // 原授权与付款单是两份审批。先锁原事项，再核三岗、代理与当前授权版本。
      if (p.authorizationId) {
        const source = await loadDoc(tx, Number(p.authorizationId), true);
        const original = await latestFlow(tx, source.id);
        if (original?.status !== 'approved' || original.id !== p.authorizationFlowId) throw conflict('GF_AUTH_STALE', '原付款授权已失效');
        await assertExecutionAuthority(tx, source, original);
      }
      // 换户、合同变更作废以后旧授权失效（业财法 V2.0 第 1 批）：不能沿用原来的审批付到新账户
      const stale = await authStale(tx, doc);
      if (stale) throw conflict(stale.code, stale.reason);
      const emergency = p.authorizationId ? await checkEmergency(tx, doc, true) : null;
      if (!emergency) await recheckPerformance(tx, doc);
      const approval = (p.authorized as { at?: string } | undefined)?.at;
      const paidAt = payoutTime(input.paidAt, approval, emergency);
      if (emergency) {
        const [signed] = await tx`SELECT FROM gf_flow_actions a JOIN gf_flows f ON f.id=a.flow_id WHERE f.doc_id=${id} AND a.action='approve' AND a.seat<>'cashier' AND a.actor_id=${req.actor.id}`;
        if (signed || emergency.signers.includes(req.actor.id) || doc.createdBy === req.actor.id) throw forbidden('出纳必须独立于申请人与三岗授权人');
        if (!approval || !input.consentChecked || input.nameConfirm !== (p.accountName ?? p.payeeName)) throw conflict('GF_ACCOUNT_MISMATCH', '请独立核验有效授权、户名与账号');
      }
      // 出纳独立核验：重新输入的账号要与申请时（授权时）一致，也要与供应商现在的账户一致（上面已核对）
      if (input.accountConfirm !== p.payeeAccount) throw conflict('GF_ACCOUNT_MISMATCH', '输入的收款账号与申请的不一致，请核对');
      const [paid] = await tx<{ s: number }[]>`SELECT coalesce(sum(amount_cents), 0)::bigint AS s FROM gf_payouts WHERE doc_id = ${id}`;
      const total = Number(paid!.s) + input.amountCents;
      if (total > (doc.amountCents ?? 0)) throw conflict('GF_OVERPAY', `累计付款 ${yuan(total)} 超过申请金额 ${yuan(doc.amountCents ?? 0)}`);
      try {
        const [payout] = await tx<{ id: number }[]>`
          INSERT INTO gf_payouts (doc_id, amount_cents, payee_account, bank_ref, client_key, paid_by,paid_at)
          VALUES (${id}, ${input.amountCents}, ${String(p.payeeAccount)}, ${input.bankRef}, ${input.clientKey}, ${req.actor.id},${paidAt}) RETURNING id`;
        await recordEvent(
          tx,
          id,
          req.actor.id,
          'pay',
          {
            amountCents: input.amountCents,
            bankRef: input.bankRef,
            paidAt: paidAt.toISOString(),
            revision: p.authorizationRevision ?? null,
            account: maskAccount(input.accountConfirm),
            consentChecked: input.consentChecked ?? false,
          },
          { key: input.clientKey, input: { id, ...input }, flowId: flow.id, payoutId: payout!.id, ip: req.ip },
        );
        if (emergency?.wechat) await openTask(tx, doc, payout!.id, paidAt);
      } catch (error) {
        if (isUniqueViolation(error, 'gf_payouts_bank_ref_key')) throw conflict('GF_DUPLICATE_PAYMENT', '这个银行流水号已经登记过，不能重复支付');
        throw error;
      }
      const full = total === (doc.amountCents ?? 0);
      await tx`
        UPDATE gf_docs SET exec_started_at = coalesce(exec_started_at, now()), exec_started_by = coalesce(exec_started_by, ${req.actor.id}),
          completed_at = ${full ? tx`now()` : null}, completed_by = ${full ? req.actor.id : null}, version = version + 1, updated_at = now()
        WHERE id = ${id}`;
    });
    return paymentView(sql, await loadDoc(sql, id), req.actor);
  });
  // 原来的「财务一人按新账户重新确认」会让新账户沿用旧审批（必测反例 15）：停用，改走三岗重新授权
  app.post('/api/gf/payments/:id/reconfirm', { preHandler: staffOnly }, async () => {
    throw conflict('GF_REAUTH_REQUIRED', '收款账户变更以后不能由财务一人重新确认：请经办人发起重新授权（部门负责人 → 财总 → CFO）');
  });
  // 重新授权：经办人（或财务审核人，经办人离职时）在同一张申请上开新一轮三岗授权；通过以后才按新账户付
  app.post('/api/gf/payments/:id/reauthorize', { preHandler: staffOnly }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(ReauthInput, req.body);
    await withTx(sql, async (tx) => {
      if (input.clientKey && (await replayEvent(tx, input.clientKey, req.actor.id, 'reauthorize', { id, ...input }))) return;
      // 加锁顺序与供应商变更通过（先改 gf_suppliers、再标这家的付款单）一致：先锁供应商，再锁付款单
      const peek = await loadDoc(tx, id);
      if (peek.docType !== 'payment') throw notFound('不是付款申请');
      const supplierId = peek.payload.supplierId ? Number(peek.payload.supplierId) : null;
      const [s] = supplierId
        ? await tx<
            { name: string; accountName: string; bankAccount: string; pendingChangeDocId: number | null; version: number }[]
          >`SELECT name,account_name,bank_account, pending_change_doc_id, version FROM gf_suppliers WHERE id = ${supplierId} FOR SHARE`
        : [];
      const doc = await loadDoc(tx, id, true);
      if (doc.createdBy !== req.actor.id && !(await hasRole(tx, req.actor, ['finance_reviewer'], doc))) throw forbidden('重新授权由付款经办人（或财务审核人）发起');
      if (doc.completedAt) throw conflict('GF_STEP', '已经付完了');
      if (doc.withdrawnAt) throw conflict('GF_WITHDRAWN', '已撤回');
      const flow = await latestFlow(tx, id);
      if (flow?.status === 'pending') throw conflict('GF_STEP', '这张申请正在审批（或重新授权）中');
      // 审批通过过才谈得上重新授权；上次重新授权被退回、驳回的，可以改了再发起
      if (!(await everApproved(tx, id))) throw conflict('GF_STEP', '审批通过以后才需要重新授权');
      const p = doc.payload;
      const current = String(p.payeeAccount);
      let account: string;
      if (supplierId) {
        if (!s) throw unprocessable('GF_SUPPLIER', '供应商不存在');
        if (s.pendingChangeDocId) throw conflict('GF_ACCOUNT_PENDING', '收款账户变更还在审，审完再重新授权');
        account = s.bankAccount;
        if (input.payeeAccount && input.payeeAccount !== account) throw unprocessable('GF_PAYEE', '库内供应商只能付到供应商资料里的收款账户（变更走供应商变更）');
      } else {
        if (!input.payeeAccount) throw unprocessable('GF_PAYEE', '请填新的收款账号');
        account = input.payeeAccount;
      }
      const stale = await authStale(tx, doc);
      if (stale && !stale.reauthorizable) throw conflict(stale.code, stale.reason);
      if (s && (!s.accountName || !s.bankAccount)) throw unprocessable('GF_PAYEE', '请先核实供应商收款户名和账号');
      if (s && input.accountName && input.accountName !== s.accountName) throw unprocessable('GF_PAYEE', '库内户名请走供应商变更');
      const accountName = s?.accountName ?? input.accountName ?? String(p.accountName ?? p.payeeName);
      if (!stale && account === current && accountName === (p.accountName ?? p.payeeName)) throw conflict('GF_STEP', '收款账户没有变，原授权有效，不用重新授权');
      // 换到新账户以后，同一收款方同一发票号也只付一次（与新建付款申请同一把锁）
      const dup = await dupInvoice(tx, [account], String(p.invoiceNo ?? ''), id);
      if (dup) throw conflict('GF_DUPLICATE_PAYMENT', `新账户同一发票号已经有付款申请（${dup}），不能重复支付`);
      const revision = p.authorizationId ? await invalidateForAccount(tx, doc, req.actor.id, account, accountName, input.reason) : undefined;
      const reauth: ReauthRecord = {
        status: 'pending',
        revision,
        supplierVersion: s?.version,
        payeeName: s?.name ?? String(p.payeeName),
        accountName,
        account,
        previous: current,
        reason: input.reason,
        requestedBy: req.actor.id,
        at: new Date().toISOString(),
      };
      await tx`UPDATE gf_docs SET payload = payload || ${tx.json({ reauth, needsReconfirm: true } as never)}, version = version + 1, updated_at = now() WHERE id = ${id}`;
      const fresh = await loadDoc(tx, id, true);
      const round = await submitFlow(tx, fresh, PAYMENT_REAUTH_NODES, req.actor, { reauthorize: true });
      await recordEvent(
        tx,
        id,
        req.actor.id,
        'reauthorize',
        { reason: input.reason, previous: maskAccount(current), account: maskAccount(account), supplierVersion: s?.version ?? null, revision: revision ?? null },
        { flowId: round.id, key: input.clientKey, input: { id, ...input }, ip: req.ip },
      );
    });
    return paymentView(sql, await loadDoc(sql, id), req.actor);
  });
  app.post('/api/gf/payments/:id/invoice', { preHandler: staffOnly }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { invoiceNo } = parse(z.object({ invoiceNo: z.string().trim().min(4).max(40) }), req.body);
    await sql.begin(async (tx) => {
      const doc = await loadDoc(tx, id, true);
      if (doc.docType !== 'payment') throw notFound('不是付款申请');
      if (doc.createdBy !== req.actor.id && !(await hasRole(tx, req.actor, ['finance_reviewer'], doc))) throw forbidden('只有经办人或财务能补发票');
      // 重新授权在审的：旧账户、待批的新账户都要核
      const pending = reauthPending(doc) ? String((doc.payload.reauth as ReauthRecord).account) : '';
      const dup = await dupInvoice(tx, [String(doc.payload.payeeAccount), pending], invoiceNo, id);
      if (dup) throw conflict('GF_DUPLICATE_PAYMENT', `这张发票已经用在 ${dup} 上`);
      await tx`UPDATE gf_docs SET payload = payload || ${tx.json({ invoice: 'received', invoiceNo } as never)}, backfill_open = false, version = version + 1 WHERE id = ${id}`;
    });
    return paymentView(sql, await loadDoc(sql, id), req.actor);
  });
}
