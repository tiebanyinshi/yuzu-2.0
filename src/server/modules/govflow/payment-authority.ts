// B14/15/40。一个真实 gf_docs.biz_no、一轮三岗、一份授权。微信登记本身不授予执行权。
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { PAYMENT_CATEGORIES, PAYMENT_SEATS, type PaymentAuthorityView, type PaymentCategory, type WechatConsent } from '@shared/govflow-payment';
import { serialSpecialNodes } from '@shared/govflow-petty';
import { maskAccount } from '@shared/mask';
import type { Db, Tx } from '../../db';
import type { Actor, Deps } from '../../lib/context';
import { dateIn, storeTimeZone, todayIn } from '../../lib/dates';
import { currentStoreId } from '../../lib/store-context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { writeAudit } from '../../lib/audit';
import { hashRequest } from '../../lib/idempotency';
import { parse } from '../../lib/validate';
import { withTx } from '../../lib/tx';
import { notify } from '../oa/index';
import { applyWechatEvidence, deptHeadOf, docScope, insertDoc, latestFlow, loadDoc, loadMembers, registerHooks, rolesOf, submitFlow, type DocRow, type FlowRow } from './engine';
import { commitments, lockPaymentKey, recordEvent, replayEvent } from './payment-events';
import { assertNewSpecialAllowed, registerAuthorityControls, requiresContract } from './contract-tasks';

const key = z.uuid();
const id = z.number().int().positive();
const account = z
  .string()
  .trim()
  .regex(/^\d{6,30}$/, '请填 6–30 位收款账号');
const Draft = z
  .object({
    clientKey: key,
    title: z.string().trim().min(2).max(90),
    departmentId: id,
    category: z.enum(PAYMENT_CATEGORIES),
    paymentNode: z.string().trim().max(60).default(''),
    prepay: z.boolean().default(false),
    amountCents: id.max(100_000_000_000),
    reason: z.string().trim().min(2).max(500),
    payeeName: z.string().trim().min(1).max(80),
    payeeAccount: account,
    supplierId: id.nullable().default(null),
    contractDocId: id.nullable().default(null),
  })
  .strict();
type Scope = Omit<z.infer<typeof Draft>, 'clientKey'> & { entityId: number; accountName: string };
interface Authority {
  docId: number;
  supplierId: number | null;
  scope: Scope;
  revision: number;
  targetAccount: string | null;
  targetName: string | null;
  storeId: number;
}
const Consent = z.object({ seat: z.enum(PAYMENT_SEATS), staffId: id, at: z.iso.datetime({ offset: true }), opinion: z.literal('agree') }).strict();
const Channel = z.discriminatedUnion('channel', [
  z.object({ clientKey: key, bizNo: z.string().trim().min(1).max(64), channel: z.literal('oa') }).strict(),
  z.object({ clientKey: key, bizNo: z.string().trim().min(1).max(64), channel: z.literal('wechat'), confirmations: z.array(Consent).length(3) }).strict(),
  z
    .object({
      clientKey: key,
      bizNo: z.string().trim().min(1).max(64),
      channel: z.literal('verify'),
      nameConfirm: z.string().trim().min(1).max(80),
      accountConfirm: account.nullable(),
      amountCents: id,
      consentChecked: z.literal(true),
    })
    .strict(),
]);
const stale = () => conflict('GF_AUTH_STALE', '授权的主体、收款资料、用途或金额已变化，不能使用旧授权');
export async function storeEntityId(db: Db, lock = false) {
  const [store] = await db<{ entityId: number | null }[]>`SELECT entity_id FROM stores WHERE active AND id=${currentStoreId()} ${lock ? db`FOR SHARE` : db``}`;
  if (!store?.entityId) throw unprocessable('GF_ENTITY', '请先维护本门店经营主体');
  return store.entityId;
}

export async function authority(db: Db, sourceId: number, lock = false) {
  const [a] = await db<Authority[]>`SELECT doc_id,supplier_id,scope,revision,target_account,target_name,store_id FROM gf_payment_authorities WHERE doc_id=${sourceId} ${lock ? db`FOR UPDATE` : db``}`;
  if (!a || a.storeId !== currentStoreId()) throw forbidden('当前门店没有这项付款授权');
  // 等到原授权的行锁后另起语句，才能看到并发撤销。核销不申请部门锁，也不重建缺少的任务。
  const [task] = await db<{ cancelled: boolean; required: boolean; entityId: number; departmentId: number; storeId: number }[]>`
    SELECT cancelled,required,entity_id,department_id,store_id FROM gf_contract_tasks WHERE authorization_id=${sourceId}`;
  if (task && (task.entityId !== a.scope.entityId || task.departmentId !== a.scope.departmentId || task.storeId !== a.storeId)) throw stale();
  if (lock && task?.cancelled) throw conflict('GF_SPECIAL_CANCELLED', '原授权已经撤销，不再允许付款或重新授权');
  return { ...a, cancelled: !!task?.cancelled, contractMissing: requiresContract(a.scope) && !task?.required };
}

function sourceMatches(d: DocRow, a: Authority) {
  return (
    d.payload.paymentAuthorization === true &&
    a.supplierId === a.scope.supplierId &&
    d.entityId === a.scope.entityId &&
    d.departmentId === a.scope.departmentId &&
    d.title === a.scope.title &&
    d.payload.category === a.scope.category &&
    d.payload.accountName === a.scope.accountName &&
    d.payload.payeeName === a.scope.payeeName &&
    d.payload.paymentNode === a.scope.paymentNode &&
    d.payload.prepay === a.scope.prepay &&
    d.payload.contractDocId === a.scope.contractDocId &&
    d.payload.supplierId === a.scope.supplierId &&
    d.amountCents === a.scope.amountCents &&
    !d.withdrawnAt &&
    !d.archivedAt
  );
}

async function originalAuthority(tx: Tx, d: DocRow) {
  const a = await authority(tx, d.id, true);
  if (a.revision !== 1 || !sourceMatches(d, a) || a.scope.entityId !== (await storeEntityId(tx))) throw stale();
  return a;
}

registerHooks('general', {
  lockedNodes: (d) => (d.payload.paymentAuthorization === true ? serialSpecialNodes() : null),
  beforeSubmit: async (tx, d) => {
    if (d.payload.paymentAuthorization !== true) return;
    const a = await originalAuthority(tx, d);
    await assertNewSpecialAllowed(tx, a.scope.entityId, a.scope.departmentId);
  },
  approved: async (tx, d, actor) => {
    if (d.payload.paymentAuthorization !== true) return;
    const a = await originalAuthority(tx, d);
    const flow = await latestFlow(tx, d.id);
    assertSerial(flow);
    const signs = await decisions(tx, flow.id);
    if (flow.status !== 'approved' || !signedInOrder(signs)) throw conflict('GF_NOT_APPROVED', '原授权须完成三岗顺签');
    // OA 由末签人完成审批。微信由独立出纳在原轮次核验，verify 事件在本钩子之后才写入。
    const last = signs[2]!;
    let at = last.createdAt;
    if (actor.id !== last.actorId) {
      const { wechat } = await proof(tx, flow.id);
      if (wechat.length !== 3 || signs.some((r, i) => r.actorId !== wechat[i]!.staffId || r.seat !== wechat[i]!.seat)) throw conflict('GF_SPECIAL_SIGNERS', '微信三岗签认与原授权不符');
      at = wechat[2]!.at;
    }
    await registerAuthorityControls(tx, d, a.scope, dateIn(at, storeTimeZone()));
  },
  beforeExecute: async (_tx, d) => {
    if (d.payload.paymentAuthorization === true) throw conflict('GF_STEP', '付款授权须逐笔登记实付，不能手工完成');
  },
});

async function draft(tx: Tx, actor: Actor, input: z.infer<typeof Draft>, ip: string) {
  const { clientKey, ...fields } = input;
  const requestHash = hashRequest({ ...fields, storeId: currentStoreId() });
  await lockPaymentKey(tx, clientKey);
  const [prior] = await tx<{ id: number; createdBy: number; requestHash: string; bizNo: string }[]>`SELECT id,biz_no,created_by,request_hash FROM gf_docs WHERE client_key=${clientKey}`;
  if (prior) {
    if (prior.createdBy !== actor.id || prior.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '同一编号不能登记另一事项');
    return { id: prior.id, bizNo: prior.bizNo };
  }
  const entityId = await storeEntityId(tx, true);
  const [dept] = await tx`SELECT id FROM departments WHERE id=${input.departmentId} AND active`;
  if (!dept) throw unprocessable('GF_DEPT', '部门不存在或已停用');
  let accountName = fields.payeeName;
  if (fields.contractDocId) {
    const c = await loadDoc(tx, fields.contractDocId, true);
    if (
      c.docType !== 'contract' ||
      (c.entityId !== null && c.entityId !== entityId) ||
      c.withdrawnAt ||
      c.payload.supersededBy ||
      (c.payload.supplierId && Number(c.payload.supplierId) !== fields.supplierId)
    )
      throw stale();
  }
  if (fields.supplierId) {
    const [supplier] = await tx<{ name: string; accountName: string; bankAccount: string; pendingChangeDocId: number | null }[]>`
     SELECT name,account_name,bank_account,pending_change_doc_id FROM gf_suppliers WHERE id=${fields.supplierId} FOR SHARE`;
    if (!supplier || supplier.pendingChangeDocId || supplier.bankAccount !== fields.payeeAccount || supplier.name !== fields.payeeName) throw stale();
    accountName = supplier.accountName;
  }
  const scope: Scope = { ...fields, entityId, accountName };
  await assertNewSpecialAllowed(tx, entityId, fields.departmentId);
  const docId = await insertDoc(
    tx,
    {
      docType: 'general',
      entityId,
      departmentId: fields.departmentId,
      title: fields.title,
      note: fields.reason,
      amountCents: fields.amountCents,
      clientKey,
      requestHash,
      flags: ['urgent'],
      payload: {
        paymentAuthorization: true,
        payeeName: fields.payeeName,
        accountName,
        accountMasked: maskAccount(fields.payeeAccount),
        category: fields.category,
        paymentNode: fields.paymentNode,
        prepay: fields.prepay,
        contractDocId: fields.contractDocId,
        supplierId: fields.supplierId,
      },
    },
    actor,
    todayIn(storeTimeZone()),
  );
  await tx`INSERT INTO gf_payment_authorities(doc_id,supplier_id,scope) VALUES (${docId},${fields.supplierId},${tx.json(scope)})`;
  await writeAudit(tx, { staffId: actor.id, action: 'gf_payment', targetType: 'gf_doc', targetId: docId, detail: { op: 'authority', amountCents: scope.amountCents }, ip });
  return { id: docId, bizNo: (await loadDoc(tx, docId)).bizNo };
}

async function proof(db: Db, flowId: number) {
  const rows = await db<
    { kind: string; detail: { confirmations?: WechatConsent[]; verifiedAt?: string } }[]
  >`SELECT kind,detail FROM gf_payment_events WHERE flow_id=${flowId} AND kind IN ('wechat','verify')`;
  return {
    wechat: rows.find((e) => e.kind === 'wechat')?.detail.confirmations ?? [],
    verified: rows.some((e) => e.kind === 'verify'),
    verifiedAt: rows.find((e) => e.kind === 'verify')?.detail.verifiedAt,
  };
}

async function decisions(db: Db, flowId: number) {
  return db<
    { seat: string; actorId: number; level: number; createdAt: string }[]
  >`SELECT seat,actor_id,level,created_at FROM gf_flow_actions WHERE flow_id=${flowId} AND action='approve' ORDER BY level`;
}

function signedInOrder(signs: { seat: string; actorId: number; level: number }[]) {
  return signs.length === PAYMENT_SEATS.length && signs.every((r, i) => r.level === i + 1 && r.seat === PAYMENT_SEATS[i]) && new Set(signs.map((r) => r.actorId)).size === PAYMENT_SEATS.length;
}

async function validateConsents(tx: Tx, d: DocRow, f: FlowRow, signs: WechatConsent[]) {
  const head = await deptHeadOf(tx, d.departmentId);
  const ids = signs.map((s) => s.staffId);
  if (new Set(ids).size !== 3 || ids.some((n) => [d.createdBy, d.subjectStaffId, f.submittedBy].includes(n))) throw unprocessable('GF_SPECIAL_SELF', '三岗必须独立，发起人、事项本人和提交人回避');
  const existing = await decisions(tx, f.id);
  for (const [i, sign] of signs.entries()) {
    const time = Date.parse(sign.at);
    if (time > Date.now() || (i > 0 && time <= Date.parse(signs[i - 1]!.at))) throw unprocessable('GF_SPECIAL_TIME', '微信同意须按顺序发生，不能晚于现在');
    const members = await loadMembers(tx, d.entityId, d.departmentId, dateIn(sign.at, storeTimeZone()));
    if (sign.seat !== PAYMENT_SEATS[i] || (sign.seat === 'dept_head' ? head !== sign.staffId : !members[sign.seat]?.includes(sign.staffId)))
      throw unprocessable('GF_SPECIAL_CONFIRMERS', '请依次核对原部门负责人、财总、CFO 及当日有效授权');
    if (existing[i] && (existing[i]!.actorId !== sign.staffId || existing[i]!.seat !== sign.seat)) throw conflict('GF_SPECIAL_SIGNERS', '原单与微信确认人不一致');
  }
}

function assertSerial(f: FlowRow | null): asserts f is FlowRow {
  if (!f || !['pending', 'approved'].includes(f.status) || f.nodes.filter((n) => n.serialSpecial).length !== 3) throw conflict('GF_SPECIAL_FLOW', '只有原单在审或已批准的三岗顺签可以登记');
}

async function channel(tx: Tx, actor: Actor, input: z.infer<typeof Channel>, ip: string) {
  const kind = input.channel;
  const prior = await replayEvent(tx, input.clientKey, actor.id, kind, input);
  if (prior) return { id: prior, bizNo: input.bizNo };
  const entity = await storeEntityId(tx, true);
  const [src] = await tx<{ id: number }[]>`SELECT id FROM gf_docs WHERE biz_no=${input.bizNo}`;
  if (!src) throw notFound('请选真实的紧急付款或零采事项编号');
  let d = await loadDoc(tx, src.id, true);
  const petty = d.docType === 'petty_purchase' && d.payload.serialSpecial === true;
  if (d.entityId !== entity || d.withdrawnAt || d.archivedAt || (!petty && d.payload.paymentAuthorization !== true)) throw stale();
  if (kind !== 'verify' && actor.id !== d.createdBy) throw forbidden('只有原事项经办人能登记授权');
  const a = petty ? null : await authority(tx, d.id, true);
  if (a && (a.revision !== 1 || !sourceMatches(d, a))) throw stale();
  let f = await latestFlow(tx, d.id, true);
  if (!f && a && kind !== 'verify') {
    f = await submitFlow(tx, d, serialSpecialNodes(), actor, { wechatEvidence: kind === 'wechat' });
    d = await loadDoc(tx, d.id);
  }
  assertSerial(f);
  const before = await proof(tx, f.id);
  const result = { id: d.id, bizNo: d.bizNo };
  const [same] = await tx<{ detail: { confirmations?: WechatConsent[] } }[]>`SELECT detail FROM gf_payment_events WHERE flow_id=${f.id} AND kind=${kind}`;
  if (kind === 'verify') {
    const roles = await rolesOf(tx, actor.id, undefined, docScope(d));
    if (!roles.includes('cashier') || [d.createdBy, d.subjectStaffId, f.submittedBy, ...before.wechat.map((s) => s.staffId)].includes(actor.id)) throw forbidden('请由未参与授权的出纳独立核验');
    if (!before.wechat.length) throw conflict('GF_SPECIAL_FLOW', '没有微信授权待核验');
    if (input.nameConfirm !== (a?.scope.accountName ?? d.payload.supplierName) || input.accountConfirm !== (a?.scope.payeeAccount ?? null) || input.amountCents !== d.amountCents)
      throw conflict('GF_ACCOUNT_MISMATCH', '请核对原件中的户名、账号和授权金额');
    if (same) return result;
    await validateConsents(tx, d, f, before.wechat);
    if (f.status === 'pending') await applyWechatEvidence(tx, d, f, actor, before.wechat);
    await notify(
      tx,
      before.wechat.map((sign) => sign.staffId).sort((a, b) => a - b),
      {
        kind: 'system',
        title: '微信同意已核验登记',
        body: `${d.bizNo} 已记录您的微信确认，如有出入请及时联系财务核对`,
        link: `/oa/gov/${d.id}`,
        ref: { type: 'gf_wx_signed', id: f.id },
      },
    );
  } else if (same) {
    if (
      kind === 'wechat' &&
      !input.confirmations.every((s, i) => {
        const r = same.detail.confirmations?.[i];
        return r?.seat === s.seat && r.staffId === s.staffId && r.at === s.at && r.opinion === s.opinion;
      })
    )
      throw conflict('GF_SPECIAL_SIGNERS', '同一轮已经登记过其他微信签认');
    return result;
  } else if (kind === 'wechat') {
    if (a && (await commitments(tx, d.id)).paidCents > 0) throw conflict('GF_EXECUTED', '已经实付，不能事后补批准');
    await validateConsents(tx, d, f, input.confirmations);
    const members = await loadMembers(tx, d.entityId, d.departmentId);
    const cash = (members.cashier ?? []).filter((n) => n !== actor.id && n !== d.subjectStaffId && !input.confirmations.some((s) => s.staffId === n));
    if (!cash.length) throw unprocessable('GF_NO_APPROVER', '缺少可独立核验的出纳');
    await notify(tx, cash, { kind: 'system', title: '微信三岗确认待核验', body: `${d.bizNo} 请独立核验原件、用途和收款资料`, link: '/oa/gov?box=payments', ref: { type: 'gf_wx_verify', id: d.id } });
  }
  await recordEvent(tx, d.id, actor.id, kind, kind === 'wechat' ? { confirmations: input.confirmations } : { bizNo: d.bizNo, ...(kind === 'verify' ? { verifiedAt: new Date().toISOString() } : {}) }, {
    key: input.clientKey,
    input,
    flowId: f.id,
    ip,
  });
  await tx`UPDATE gf_docs SET version=version+1,updated_at=now() WHERE id=${d.id}`;
  return result;
}

// 频率限制在所有接口前由 onRequest 统一执行（lib/protect.ts：按会话/IP 每分钟上限）
export async function mandateView(db: Db, d: DocRow, actor: Actor): Promise<PaymentAuthorityView> {
  const petty = d.docType === 'petty_purchase';
  const a = petty ? null : await authority(db, d.id);
  const scope = a?.scope;
  const f = await latestFlow(db, d.id);
  const p = f ? await proof(db, f.id) : { wechat: [], verified: false };
  const labels = await db<{ displayName: string; id: number }[]>`SELECT id,display_name FROM staff WHERE id=ANY(${p.wechat.map((s) => s.staffId)}::bigint[])`;
  const amounts = await commitments(db, d.id);
  const reasons = [petty ? '零采特批' : scope!.reason];
  if (d.flags.includes('urgent')) reasons.push('紧急');
  if (d.payload.overDaily) reasons.push('部门日限');
  if (d.payload.overMonthly) reasons.push('部门月限');
  if (d.payload.purchaseDept === 'special') reasons.push('采购部门日限');
  if (d.payload.supplierRoute === 'special') reasons.push('供应商日限');
  const revision = a?.revision ?? 1;
  const approved = f?.status === 'approved' && (!p.wechat.length || p.verified) && !d.withdrawnAt && !a?.cancelled && !a?.contractMissing;
  return {
    id: d.id,
    bizNo: d.bizNo,
    petty,
    departmentId: d.departmentId!,
    title: d.title,
    category: scope?.category ?? 'purchase',
    accountName: scope?.accountName ?? String(d.payload.supplierName),
    prepay: scope?.prepay ?? false,
    paymentNode: scope?.paymentNode ?? '',
    contractDocId: scope?.contractDocId ?? null,
    supplierId: scope?.supplierId ?? null,
    payeeName: scope?.payeeName ?? String(d.payload.supplierName),
    accountMasked: scope ? maskAccount(scope.payeeAccount) : '',
    reasons,
    amountCents: d.amountCents!,
    ...amounts,
    availableCents: approved && revision === 1 && !petty ? Math.max(0, d.amountCents! - amounts.paidCents - amounts.pendingCents) : 0,
    revision,
    owner: d.createdBy === actor.id,
    approved,
    wechat: p.wechat.map((s) => ({ ...s, name: labels.find((r) => r.id === s.staffId)?.displayName ?? '#' + s.staffId })),
    verified: p.verified,
    canVerify:
      p.wechat.length > 0 &&
      !a?.cancelled &&
      !p.verified &&
      revision === 1 &&
      [d.createdBy, d.subjectStaffId, ...p.wechat.map((s) => s.staffId)].every((n) => n !== actor.id) &&
      (await rolesOf(db, actor.id, undefined, docScope(d))).includes('cashier'),
  };
}

async function listMandates(db: Db, actor: Actor): Promise<PaymentAuthorityView[]> {
  const entity = await storeEntityId(db);
  const rows = await db<{ id: number }[]>`SELECT d.id FROM gf_docs d LEFT JOIN gf_payment_authorities a ON a.doc_id=d.id
    WHERE d.entity_id=${entity} AND d.withdrawn_at IS NULL AND d.archived_at IS NULL AND
     (a.store_id=${currentStoreId()} OR (d.doc_type='petty_purchase' AND d.payload->>'serialSpecial'='true'))
     AND (d.created_by=${actor.id} OR EXISTS (SELECT FROM gf_payment_events e WHERE e.doc_id=d.id AND e.kind='wechat' AND e.store_id=${currentStoreId()}
        AND NOT EXISTS (SELECT FROM gf_payment_events v WHERE v.flow_id=e.flow_id AND v.kind='verify')))
     AND coalesce((SELECT status FROM gf_flows WHERE doc_id=d.id ORDER BY round DESC LIMIT 1),'draft') IN ('draft','pending','approved')
     ORDER BY d.id DESC LIMIT 200`;
  const result: PaymentAuthorityView[] = [];
  for (const { id } of rows) {
    const d = await loadDoc(db, id);
    if (d.createdBy !== actor.id && !(await rolesOf(db, actor.id, undefined, docScope(d))).includes('cashier')) continue;
    const row = await mandateView(db, d, actor);
    if (row.owner || row.canVerify) result.push(row);
  }
  return result;
}

export function registerAuthorityRoutes(app: FastifyInstance, deps: Deps, staffOnly: preHandlerAsyncHookHandler) {
  const path = '/api/gf/payment-authorizations';
  app.post(path + '/draft', { preHandler: staffOnly }, async (req) => {
    const data = parse(Draft, req.body);
    return withTx(deps.sql, async (tx) => {
      return draft(tx, req.actor, data, req.ip);
    });
  });
  app.post(path, { preHandler: staffOnly }, async (req) => {
    const data = parse(Channel, req.body);
    return withTx(deps.sql, async (tx) => {
      return channel(tx, req.actor, data, req.ip);
    });
  });
  // 频率限制已由全局 onRequest（lib/protect.ts）统一执行
  app.get(path, { preHandler: staffOnly }, async (req) => listMandates(deps.sql, req.actor));
}

export async function reservePayment(
  tx: Tx,
  bizNo: string,
  actor: Actor,
  input: {
    title: string;
    category: PaymentCategory;
    prepay: boolean;
    paymentNode: string;
    departmentId: number;
    contractDocId: number | null;
    amountCents: number;
    supplierId: number | null;
    payeeName: string;
    payeeAccount: string;
  },
) {
  const [source] = await tx<{ id: number }[]>`SELECT id FROM gf_docs WHERE biz_no=${bizNo} AND payload->>'paymentAuthorization'='true'`;
  if (!source) throw unprocessable('GF_SPECIAL', '未找到真实付款业务号，零采请在原单核销');
  const a = await authority(tx, source.id, true);
  const d = await loadDoc(tx, a.docId);
  const f = await latestFlow(tx, a.docId);
  if (f?.status !== 'approved') throw conflict('GF_NOT_APPROVED', '三岗签齐后才能使用授权');
  if (a.contractMissing) throw stale();
  const rows = await decisions(tx, f.id);
  if (!signedInOrder(rows)) throw conflict('GF_NOT_APPROVED', '原授权须完成三岗顺签');
  if (rows.some((r) => r.actorId === actor.id)) throw unprocessable('GF_SPECIAL_SELF', '付款发起人不能是特批确认人');
  if (actor.id !== d.createdBy) throw forbidden('请从本人发起的付款授权逐笔申请');
  const p = await proof(tx, f.id);
  if (p.wechat.length && !p.verified) throw conflict('GF_NOT_APPROVED', '微信原件须先由出纳核验');
  const s = a.scope;
  if (s.payeeAccount !== input.payeeAccount) throw conflict('GF_SPECIAL_ACCOUNT', '换账户必须重新授权');
  if (
    a.revision !== 1 ||
    !sourceMatches(d, a) ||
    s.entityId !== (await storeEntityId(tx)) ||
    s.departmentId !== input.departmentId ||
    s.title !== input.title ||
    s.category !== input.category ||
    s.prepay !== input.prepay ||
    s.paymentNode !== input.paymentNode ||
    s.payeeName !== input.payeeName ||
    s.supplierId !== input.supplierId ||
    s.contractDocId !== input.contractDocId
  )
    throw stale();
  const used = await commitments(tx, d.id);
  if (used.paidCents + used.pendingCents + input.amountCents > s.amountCents) throw conflict('GF_SPECIAL_EXCEEDED', '累计实付与在途超过授权上限，请重新特批');
  return { id: d.id, entityId: s.entityId, accountName: s.accountName, revision: a.revision, flowId: f.id };
}

export async function checkEmergency(db: Db, d: DocRow, lock = false) {
  const p = d.payload;
  const a = await authority(db, Number(p.authorizationId), lock);
  const src = await loadDoc(db, a.docId);
  const f = await latestFlow(db, a.docId);
  const s = a.scope;
  if (
    a.cancelled ||
    a.contractMissing ||
    !sourceMatches(src, a) ||
    src.bizNo !== p.specialNo ||
    f?.status !== 'approved' ||
    p.authorizationFlowId !== f.id ||
    d.entityId !== s.entityId ||
    s.entityId !== (await storeEntityId(db)) ||
    s.departmentId !== d.departmentId ||
    d.title !== `付款：${s.title}` ||
    s.category !== p.category ||
    s.prepay !== p.prepay ||
    s.paymentNode !== p.paymentNode ||
    s.supplierId !== p.supplierId ||
    s.contractDocId !== p.contractDocId ||
    !d.amountCents ||
    d.amountCents > s.amountCents
  )
    throw stale();
  const [reservation] = await db<{ detail: { sourceId: number; amountCents: number } }[]>`SELECT detail FROM gf_payment_events WHERE doc_id=${d.id} AND kind='reserve'`;
  if (reservation?.detail.sourceId !== a.docId || d.amountCents !== reservation.detail.amountCents) throw stale();
  if (
    a.revision !== p.authorizationRevision ||
    (a.revision === 1 ? s.payeeAccount !== p.payeeAccount || s.payeeName !== p.payeeName || s.accountName !== p.accountName : a.targetAccount !== p.payeeAccount || a.targetName !== p.accountName)
  )
    throw conflict('GF_ACCOUNT_CHANGED', '原授权剩余部分已失效，请重新取得三岗授权');
  const signatures = await decisions(db, f.id);
  const evidence = await proof(db, f.id);
  if (!signedInOrder(signatures) || (evidence.wechat.length && !evidence.verified)) throw conflict('GF_NOT_APPROVED', '三岗签署或微信核验未完成');
  const used = await commitments(db, a.docId);
  if (used.pendingCents + used.paidCents > s.amountCents) throw conflict('GF_SPECIAL_EXCEEDED', '实付和在途超过授权上限');
  return { wechat: evidence.wechat.length > 0, verifiedAt: evidence.verifiedAt, signers: signatures.map((r) => r.actorId) };
}

// 仅供紧急付款换户的发起、退回重提与末签。付款单在调用方已锁定，先锁原事项再锁授权，
// 避免写 invalidate 事件的外键反向等待正在核验微信的原事项。已授权核销和补证不走此处。
export async function lockReauthorization(tx: Tx, d: DocRow) {
  const src = await loadDoc(tx, Number(d.payload.authorizationId), true);
  const a = await authority(tx, Number(d.payload.authorizationId), true);
  if (
    a.contractMissing ||
    !sourceMatches(src, a) ||
    src.entityId !== (await storeEntityId(tx)) ||
    d.entityId !== src.entityId ||
    d.departmentId !== src.departmentId ||
    d.title !== `付款：${src.title}` ||
    d.payload.category !== a.scope.category ||
    d.payload.prepay !== a.scope.prepay ||
    d.payload.paymentNode !== a.scope.paymentNode ||
    d.payload.supplierId !== a.scope.supplierId ||
    d.payload.contractDocId !== a.scope.contractDocId
  )
    throw stale();
  await assertNewSpecialAllowed(tx, src.entityId, src.departmentId);
  return { authority: a, source: src };
}

export async function invalidateForAccount(tx: Tx, d: DocRow, actorId: number, account: string, accountName: string, reason: string) {
  const { authority: a, source: src } = await lockReauthorization(tx, d);
  if (a.revision > 1 && a.targetAccount === account && a.targetName === accountName) return a.revision;
  const revision = a.revision + 1;
  await tx`UPDATE gf_payment_authorities SET revision=${revision},target_account=${account},target_name=${accountName} WHERE doc_id=${a.docId}`;
  await recordEvent(tx, a.docId, actorId, 'invalidate', { revision, reason, paymentId: d.id, account: maskAccount(account) });
  await notify(tx, [src.createdBy], { kind: 'system', title: '原授权余款已停用', body: `${src.bizNo} 换户，请逐单重新授权`, link: `/oa/gov/${d.id}`, ref: { type: 'gf_pay_stale', id: a.docId } });
  return revision;
}

export async function invalidateSupplier(tx: Tx, supplierId: number, actorId: number) {
  // 同样先取原事项的外键锁，供应商行已由变更流程锁住。
  await tx`SELECT d.id FROM gf_docs d JOIN gf_payment_authorities a ON d.id=a.doc_id WHERE a.supplier_id=${supplierId} ORDER BY d.id FOR KEY SHARE OF d`;
  const rows = await tx<Authority[]>`SELECT * FROM gf_payment_authorities WHERE supplier_id=${supplierId} ORDER BY doc_id FOR UPDATE`;
  for (const a of rows) {
    await tx`UPDATE gf_payment_authorities SET revision=revision+1,target_account=NULL,target_name=NULL WHERE doc_id=${a.docId}`;
    await recordEvent(tx, a.docId, actorId, 'invalidate', { reason: '供应商收款资料变更', revision: a.revision + 1 }, { storeId: a.storeId });
    const src = await loadDoc(tx, a.docId);
    await notify(tx, [src.createdBy], {
      kind: 'system',
      title: '供应商收款资料变更',
      body: `${src.bizNo} 原授权剩余已失效，请逐单重签`,
      link: '/oa/gov?box=payments',
      ref: { type: 'gf_pay_stale', id: a.docId },
    });
  }
}
