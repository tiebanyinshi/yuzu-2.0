// B 13、21、24、38。财务操作统一回执，所有可变前提在操作号查回以后判断。
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import type { Db, Tx } from '../../db';
import type { Deps } from '../../lib/context';
import { writeAudit } from '../../lib/audit';
import { conflict, forbidden } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { notify } from '../oa/index';
import { accountReviews, lockAccountProfiles, type AccountReview } from '../payments/index';
import { currentEntity, listContractTasks, resolveTask, checkContractTask, assertNewSpecialAllowed } from './contract-tasks';
import { loadMembers, rolesOf, type DocRow } from './engine';
import { contractOptions, linkContract, paymentEvidence } from './payment-performance';
export { lockPaymentSources, recheckPerformance } from './payment-performance';

export async function controlApplication(
  tx: Tx,
  contract: DocRow | null,
  input: { departmentId: number; specialId: number | null; category: string; paymentNode: string; amountCents: number; prepay: boolean },
  actorId: number,
) {
  if (input.specialId) {
    const required = !!contract || input.category === 'engineering' || input.category === 'rent' || (input.prepay && ['purchase', 'service'].includes(input.category));
    return { entityId: await checkContractTask(tx, input.specialId, input.departmentId, contract?.entityId ?? null, required), payload: {} };
  }
  if (!contract) return { entityId: null, payload: {} };
  const performance = await paymentEvidence(tx, contract, input, actorId);
  return { entityId: contract.entityId, payload: { performance, acceptanceBasis: performance.acceptanceId ? 'ERP 验收 #' + performance.acceptanceId : '' } };
}

export async function notifyErpReview(tx: Tx, source: number | { contractId: number }) {
  for (const row of await accountReviews(tx, typeof source === 'number' ? { supplierId: source } : source)) {
    if (row.reviewed) continue;
    const members = await loadMembers(tx, row.entityId, row.departmentId);
    await notify(tx, [...(members.finance_reviewer ?? []), ...(members.finance_chief ?? []), row.createdBy], {
      kind: 'system',
      title: '收款资料变更，请逐笔核对在途申请',
      body: row.requestNo + ' 暂停付款。先核实银行受理状态，停用旧文件，再由财务重核。',
      link: '/oa/gov?box=payments',
      ref: { type: 'gf_erp_review', id: row.requestId },
    });
  }
}
export async function accountChanged(tx: Tx, supplierId: number, change: DocRow) {
  const impacted = await tx<{ id: number; entityId: number | null; departmentId: number | null; createdBy: number; bizNo: string }[]>`
    SELECT id,entity_id,department_id,created_by,biz_no FROM gf_docs WHERE doc_type='payment' AND payload->>'supplierId'=${String(supplierId)}
      AND completed_at IS NULL AND withdrawn_at IS NULL ORDER BY id`;
  for (const d of impacted) {
    const people = await loadMembers(tx, d.entityId, d.departmentId);
    await notify(tx, [d.createdBy, ...(people.finance_reviewer ?? []), ...(people.finance_chief ?? []), ...(people.cashier ?? [])], {
      kind: 'system',
      title: '账户已变更，暂停原付款',
      body: d.bizNo + ' 旧授权已失效。请先核对银行在途，再发起重新授权。',
      link: '/oa/gov/' + d.id,
      ref: { type: 'gf_account_change', id: d.id },
    });
  }
  const affected = await tx<{ supplierId: number }[]>`
    INSERT INTO gf_erp_account_events (supplier_id,change_doc_id,changed_by)
    SELECT s.id,${change.id},${change.createdBy} FROM suppliers s JOIN gf_suppliers g ON g.id=${supplierId}
    WHERE s.credit_code=g.credit_code OR EXISTS(SELECT 1 FROM gf_payment_contracts l JOIN contracts c ON c.id=l.contract_id
      WHERE l.supplier_id=g.id AND c.supplier_id=s.id) RETURNING supplier_id`;
  for (const r of affected) await notifyErpReview(tx, r.supplierId);
  // 服务类直付没有 ERP 供应商编号，按财务已核对的合同映射逐份冻结。
  const direct = await tx<{ contractId: number }[]>`
    INSERT INTO gf_erp_account_events (contract_id,change_doc_id,changed_by)
    SELECT l.contract_id,${change.id},${change.createdBy} FROM gf_payment_contracts l JOIN contracts c ON c.id=l.contract_id
    WHERE l.supplier_id=${supplierId} AND c.supplier_id IS NULL RETURNING contract_id`;
  for (const contract of direct) await notifyErpReview(tx, contract);
}

export async function checkReauthorization(tx: Tx, doc: DocRow, starting = false) {
  const r = doc.payload.reauth as { account: string; supplierVersion?: number } | undefined;
  if (!r) return;
  if (starting && doc.payload.specialId) await assertNewSpecialAllowed(tx, doc.entityId, doc.departmentId);
  if (!doc.payload.supplierId) return null;
  // 此处已经持有付款单锁，禁止反向锁供应商。并发变更先锁供应商，再重标付款单；实付还会持供应商共享锁核对。
  const [s] = await tx<{ version: number; bankAccount: string; pendingChangeDocId: number | null; accountName: string }[]>`
    SELECT version,bank_account,pending_change_doc_id,account_name FROM gf_suppliers WHERE id=${Number(doc.payload.supplierId)}`;
  if (!s || s.pendingChangeDocId || r.supplierVersion !== s.version || s.bankAccount !== r.account) throw conflict('GF_ACCOUNT_CHANGED', '重新授权期间账户或档案又有变更，请退回后按新资料重新发起');
  return s.accountName;
}

const positive = z.number().int().positive();
const fields = { clientKey: z.uuid(), id: positive, reason: z.string().trim().min(2).max(200) };
const input = z.discriminatedUnion('op', [
  z.object({ ...fields, op: z.literal('link'), contractId: positive }),
  z.object({ ...fields, op: z.literal('attach'), contractId: positive }),
  z.object({ ...fields, op: z.literal('cancel') }),
  z.object({ ...fields, op: z.literal('unlock') }),
  z.object({ ...fields, op: z.literal('review'), stamp: z.string().min(1).max(120), confirmedUnpaid: z.literal(true) }),
]);
const stamp = (r: AccountReview) => hashRequest([r.requestId, r.requestVersion, r.eventId, r.verifiedAt, r.bankPayee, r.tail, r.bankName]);
async function review(tx: Tx, actorId: number, id: number, version: string) {
  await lockAccountProfiles(tx, [id]);
  await tx`SELECT id FROM payment_requests WHERE id=${id} FOR NO KEY UPDATE`;
  const [r] = await accountReviews(tx, { requestId: id });
  if (!r || r.entityId !== (await currentEntity(tx)) || r.createdBy === actorId || r.changedBy === actorId || !(await rolesOf(tx, actorId, undefined, r)).includes('finance_reviewer'))
    throw forbidden('请由本主体、部门的独立财务审核人复核');
  if (r.reviewed || r.pending || r.inBatch || !r.consistent || !r.verifiedAt || stamp(r) !== version) throw conflict('GF_ACCOUNT_REVIEW', '资料已变化、已复核或仍有批次占用，请核实银行结果并刷新');
  await tx`INSERT INTO gf_erp_account_reviews(request_id,event_id,reviewed_by,bank_verified_at)
    VALUES (${id},${r.eventId},${actorId},${r.verifiedAt}::timestamptz)`;
}
async function controls(db: Db, actorId: number) {
  const entityId = await currentEntity(db);
  const reviews = [];
  for (const r of await accountReviews(db, { entityId })) {
    if (r.reviewed || !(await rolesOf(db, actorId, undefined, r)).includes('finance_reviewer')) continue;
    const blocked = r.pending
      ? '变更在审'
      : r.inBatch
        ? '请先核实银行结果并处理原批次'
        : !r.consistent || !r.verifiedAt
          ? '请先核对两边账户并完成 ERP 复核'
          : r.createdBy === actorId || r.changedBy === actorId
            ? '本人回避，请交其他财务复核'
            : '';
    reviews.push({ id: r.requestId, no: r.requestNo, amountCents: r.amountCents, bankPayee: r.bankPayee, tail: r.tail, bankName: r.bankName, blocked, stamp: stamp(r) });
  }
  const contracts = [];
  const docs = await db<{ id: number; bizNo: string; title: string; departmentId: number; createdBy: number; performerId: number; linked: boolean }[]>`
    SELECT d.id,d.biz_no,d.title,d.department_id,d.created_by,d.performer_id,l.doc_id IS NOT NULL AS linked
    FROM gf_docs d LEFT JOIN gf_payment_contracts l ON l.doc_id=d.id WHERE d.doc_type='contract' AND d.withdrawn_at IS NULL
    AND d.entity_id=${entityId} AND d.exec_started_at IS NOT NULL AND d.payload ? 'signedAt' ORDER BY d.id DESC`;
  for (const d of docs) {
    if (!(await rolesOf(db, actorId, undefined, { entityId, departmentId: d.departmentId })).includes('finance_reviewer')) continue;
    contracts.push({ id: d.id, bizNo: d.bizNo, title: d.title, linked: d.linked, departmentId: d.departmentId });
  }
  return { staffId: actorId, storeId: currentStoreId(), tasks: await listContractTasks(db, actorId), contracts, reviews };
}

export function registerPaymentControls(app: FastifyInstance, deps: Deps, staffOnly: preHandlerAsyncHookHandler) {
  const options = { preHandler: staffOnly };
  app.get('/api/gf/payment-controls', options, (req) => controls(deps.sql, req.actor.id));
  app.get('/api/gf/payment-controls/contracts/:id', options, (req) => contractOptions(deps.sql, req.actor.id, parse(idParam, req.params).id));
  app.post('/api/gf/payment-controls', options, async (req) => {
    const body = parse(input, req.body);
    const actorId = req.actor.id;
    const hash = hashRequest({ body, actorId, store: currentStoreId() });
    return withTx(deps.sql, async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${'gf_payment_control:' + body.clientKey},0))`;
      const [old] = await tx<{ requestHash: string; actorId: number }[]>`SELECT request_hash,actor_id FROM gf_payment_control_ops WHERE client_key=${body.clientKey}`;
      if (old) {
        if (old.actorId !== actorId || old.requestHash !== hash) throw conflict('IDEMPOTENCY_CONFLICT', '操作编号已用于其他付款控制请求');
        return { ok: true, replayed: true };
      }
      if (body.op === 'link') await linkContract(tx, actorId, body.id, body.contractId);
      else if (body.op === 'review') await review(tx, actorId, body.id, body.stamp);
      else await resolveTask(tx, actorId, body.id, body.op, body.reason, body.op === 'attach' ? body.contractId : undefined);
      await tx`INSERT INTO gf_payment_control_ops(client_key,actor_id,request_hash,operation,reference_no,reason)
        VALUES(${body.clientKey},${actorId},${hash},${body.op},${body.id},${body.reason})`;
      await writeAudit(tx, {
        staffId: actorId,
        action: 'gf_payment',
        targetType: body.op === 'review' ? 'payment_request' : body.op === 'link' ? 'gf_doc' : 'gf_contract_task',
        targetId: body.id,
        detail: { op: body.op, reason: body.reason, contractId: 'contractId' in body ? body.contractId : null },
        ip: req.ip,
      });
      return { ok: true, replayed: false };
    });
  });
}
