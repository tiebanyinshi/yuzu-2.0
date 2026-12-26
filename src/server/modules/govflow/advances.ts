// C19 常设备用金只有一个部门账，开立复核不等于打款。临时借款按申请单逐笔独立清偿。
// 发起：操作号 → 门店 → 员工 → 单号 → 新事项 → 个人或部门咨询锁。审批：事项 → 轮次 → 人员与同一把咨询锁。
// 登记：操作号 → 原申请 → 员工 → 个人咨询锁；交接：接任者 → 部门申用锁 → 设置 → 打款（id 升序）。
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import type { GfNode, GfRole } from '@shared/govflow';
import { ADVANCE_LABELS, type AdvanceBoard, type AdvanceEvent, type AdvanceRow, type AdvanceAction } from '@shared/govflow-advances';
import { guard } from '../../auth/guard';
import { readSnapshot, type Db, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId, DEFAULT_STORE_ID } from '../../lib/store-context';
import { withTx } from '../../lib/tx';
import { dateSchema, parse, positiveCents } from '../../lib/validate';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { onDuplicate } from '../../lib/duplicate';
import { docByKey } from './doc-key';
import { advanceEntity, assertNotOffsetInvoice, assertLoanAvailable, loanFacts, lockBorrower, lockEmployeeForFunds, lockPettyDepartment } from '../advance-controls';
import { notify, NOT_EMPLOYEE_ROLES } from '../oa';
import { pettyBalances, pettyOccupied } from '../petty-uses';
import { assertExecutionAuthority, docScope, gfToday, insertDoc, latestFlow, loadDoc, loadMembers, registerHooks, rolesOf, submitFlow, type DocRow } from './engine';

const id = z.number().int().positive();
const common = { clientKey: z.uuid(), storeId: id, departmentId: id, amountCents: positiveCents('金额'), purpose: z.string().trim().min(2, '请写明用途').max(200) };
const Application = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('standing'), holderId: id }),
  z.strictObject({ ...common, kind: z.literal('loan'), dueOn: dateSchema('还款到期日') }),
]);
const eventFields = { clientKey: z.uuid(), storeId: id, evidence: z.string().trim().min(2, '请填写凭证号或复核说明').max(200) };
const Operation = z.discriminatedUnion('kind', [
  z.strictObject({ ...eventFields, kind: z.enum(['issue', 'cancel', 'release']), docId: id }),
  z.strictObject({ ...eventFields, kind: z.enum(['repay', 'writeoff']), docId: id, amountCents: positiveCents('金额') }),
  z.strictObject({ ...eventFields, kind: z.literal('handover'), departmentId: id, version: id, successorId: id, balanceCents: z.number().int() }),
]);
type OperationInput = z.infer<typeof Operation>;
const KEY_MISMATCH = '操作编号已用于其他请求，请核对原单';
const mismatch = () => conflict('IDEMPOTENCY_CONFLICT', KEY_MISMATCH);
const scopeError = () => conflict('GF_ACCOUNT_SCOPE', '门店或经营主体与原单不一致，请切回原门店');
const stale = () => conflict('VERSION_CONFLICT', '保管人或余额已变化，请刷新后重新核对交接金额');

interface Entry {
  kind: AdvanceEvent['kind'];
  entityId: number;
  departmentId: number;
  holderId: number;
  actorId: number;
  docId?: number;
  advanceId?: number;
  successorId?: number;
  amountCents: number;
  evidence: string;
}
async function record(tx: Tx, e: Entry, ip?: string) {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO gf_advance_events(entity_id,department_id,holder_id,actor_id,kind,doc_id,advance_id,successor_id,amount_cents,evidence,biz_date)
    VALUES(${e.entityId},${e.departmentId},${e.holderId},${e.actorId},${e.kind},${e.docId ?? null},${e.advanceId ?? null},${e.successorId ?? null},${e.amountCents},${e.evidence},${gfToday()})
    ON CONFLICT DO NOTHING RETURNING id`;
  if (!row) throw conflict('GF_ADVANCE_DUPLICATE', '该凭证、事项或部门已登记，请核对原单及流水');
  await writeAudit(tx, { staffId: e.actorId, action: 'gf_petty', targetType: 'gf_advance_event', targetId: row.id, detail: { ...e }, ip });
  await notify(tx, [e.holderId, ...(e.successorId ? [e.successorId] : [])], {
    kind: 'approval_result',
    title: ADVANCE_LABELS[e.kind],
    body: '请核对备用金与借款台账',
    link: '/oa/gov?box=advances',
    ref: { type: 'gf_advance_event', id: row.id },
  });
  return row.id;
}

async function requireChief(tx: Tx, actorId: number, entityId: number | null, departmentId: number, excluded: number[]) {
  if (excluded.includes(actorId) || !(await rolesOf(tx, actorId, undefined, { departmentId, entityId })).includes('finance_chief')) throw forbidden('须由本主体、本部门有效授权的财总独立复核');
}

async function assertAccountScope(tx: Tx, departmentId: number, entityId: number) {
  const [other] = await tx`SELECT 1 FROM gf_advance_events WHERE department_id=${departmentId} AND kind IN ('open','fund','handover')
     AND (entity_id<>${entityId} OR store_id<>${currentStoreId()}) LIMIT 1`;
  if (other) throw scopeError();
}

// 旧 ERP 设置路径：仅有 petty.manage 不能首次建账。已指定人员变更统一经过交接，不能清空再重设。
export async function reviewErpAccount(tx: Tx, departmentId: number, input: { version: number; custodianId: number | null; limitCents: number | null }, actorId: number, ip?: string) {
  const entityId = await advanceEntity(tx);
  if (input.custodianId) await lockEmployeeForFunds(tx, input.custodianId);
  await lockPettyDepartment(tx, departmentId);
  const [account] = await tx<{ version: number; custodianId: number | null }[]>`SELECT version,custodian_id FROM petty_accounts WHERE department_id=${departmentId} FOR UPDATE`;
  if ((account?.version ?? 0) !== input.version) throw stale();
  if (!input.custodianId) throw unprocessable('GF_CUSTODIAN_REQUIRED', '常设备用金必须明确保管人');
  await assertAccountScope(tx, departmentId, entityId);
  if (account?.custodianId) {
    if (account.custodianId !== input.custodianId) throw conflict('GF_HANDOVER_REQUIRED', '更换保管人请到业财法办理余额交接');
    return;
  }
  await requireChief(tx, actorId, entityId, departmentId, [input.custodianId]);
  await record(tx, { kind: 'open', entityId, departmentId, holderId: input.custodianId, actorId, amountCents: input.limitCents ?? 0, evidence: 'ERP 财总复核开立' }, ip);
}

const template = (doc: DocRow): GfNode[] => [
  { kind: 'dept_head', stage: 'review' },
  { kind: 'role', role: doc.payload.kind === 'standing' ? 'finance_chief' : 'finance_reviewer', stage: 'final' },
];

async function checkRequest(tx: Tx, doc: DocRow) {
  if (doc.payload.storeId !== currentStoreId() || doc.entityId !== (await advanceEntity(tx))) throw scopeError();
  const holder = await lockEmployeeForFunds(tx, doc.subjectStaffId!);
  if (holder.departmentId !== doc.departmentId) throw unprocessable('GF_ADVANCE_DEPT', '责任人不属于申请部门，请核对在职部门');
  const [dept] = await tx`SELECT id FROM departments WHERE id=${doc.departmentId} AND active FOR SHARE`;
  if (!dept) throw unprocessable('GF_DEPT', '申请部门已停用');
  if (doc.payload.kind === 'loan') {
    // 审批跨日仍按申请日校验，到期后在发放环节拦截，允许财总注销未领款的单据。
    if (!doc.dueOn || doc.dueOn < String(doc.payload.appliedOn)) throw unprocessable('GF_LOAN_DATE', '到期日不能早于申请日，请按实际用途重新申请');
    await assertLoanAvailable(tx, doc.subjectStaffId!);
  } else {
    await lockPettyDepartment(tx, doc.departmentId!);
    await assertAccountScope(tx, doc.departmentId!, doc.entityId!);
    const [a] = await tx`SELECT custodian_id FROM petty_accounts WHERE department_id=${doc.departmentId} FOR UPDATE`;
    if (a?.custodianId) throw conflict('GF_ALREADY_OPEN', '部门已开立备用金，请办理余额交接或使用原台账');
    const people = await loadMembers(tx, doc.entityId, doc.departmentId);
    if (!people.finance_chief?.some((id) => id !== doc.subjectStaffId && id !== doc.createdBy)) throw unprocessable('GF_NO_APPROVER', '请先配置能独立复核开立的财总');
  }
}

registerHooks('advance', {
  template,
  lockedNodes: template,
  ccRoles: [],
  beforeSubmit: checkRequest,
  async approved(tx, doc, actor) {
    await checkRequest(tx, doc);
    if (doc.payload.kind === 'standing') {
      const departmentId = doc.departmentId!,
        entityId = doc.entityId!,
        holderId = doc.subjectStaffId!;
      await requireChief(tx, actor.id, entityId, departmentId, [doc.createdBy, holderId]);
      const [a] = await tx`INSERT INTO petty_accounts(department_id,custodian_id,limit_cents,note,updated_by)
        VALUES(${departmentId},${holderId},${doc.amountCents},${String(doc.payload.purpose)},${actor.id})
        ON CONFLICT (department_id) DO UPDATE SET custodian_id=EXCLUDED.custodian_id,limit_cents=EXCLUDED.limit_cents,
          version=petty_accounts.version+1,updated_by=EXCLUDED.updated_by,updated_at=now()
          WHERE petty_accounts.custodian_id IS NULL RETURNING version`;
      if (!a) throw stale();
      await record(tx, { kind: 'open', entityId, departmentId, holderId, actorId: actor.id, docId: doc.id, amountCents: doc.amountCents!, evidence: doc.bizNo });
      await tx`UPDATE gf_docs SET exec_started_at=now(),exec_started_by=${actor.id},completed_at=now(),completed_by=${actor.id} WHERE id=${doc.id}`;
    } else {
      const people = await loadMembers(tx, doc.entityId, doc.departmentId);
      await notify(
        tx,
        (people.cashier ?? []).filter((id) => id !== doc.subjectStaffId),
        { kind: 'approval_result', title: '临时借款待发放', body: doc.bizNo, link: '/oa/gov?box=advances', ref: { type: 'gf_advance', id: doc.id } },
      );
    }
  },
  async beforeExecute(_tx, doc, step) {
    if (step !== 'archive' || !doc.completedAt) throw conflict('GF_ADVANCE_STEP', '请通过备用金与借款台账办理发放或结清');
  },
});

async function apply(deps: Deps, actor: Actor, input: z.infer<typeof Application>, ip?: string) {
  if (input.storeId !== currentStoreId()) throw scopeError();
  const requestHash = hashRequest(input);
  return withTx(deps.sql, async (tx) => {
    await lockOpKey(tx, input.clientKey);
    const existing = await docByKey(tx, { clientKey: input.clientKey, actorId: actor.id, requestHash, mismatch: KEY_MISMATCH });
    if (existing) return { docId: existing, replayed: true };
    const entityId = await advanceEntity(tx);
    const employee = await lockEmployeeForFunds(tx, actor.id);
    if (employee.departmentId !== input.departmentId) throw forbidden('请从本人所属部门发起申请');
    const standing = input.kind === 'standing';
    const holderId = standing ? input.holderId : actor.id;
    const holder = holderId === actor.id ? employee : await lockEmployeeForFunds(tx, holderId);
    const day = gfToday();
    const docId = await insertDoc(
      tx,
      {
        docType: 'advance',
        title: (standing ? '常设备用金开立 · ' : '临时借款 · ') + holder.displayName.slice(0, 60),
        note: input.purpose,
        departmentId: input.departmentId,
        entityId,
        amountCents: input.amountCents,
        subjectStaffId: holderId,
        dueOn: standing ? null : input.dueOn,
        payload: { kind: input.kind, holderName: holder.displayName, storeId: input.storeId, appliedOn: day, dueOn: standing ? null : input.dueOn, purpose: input.purpose },
        clientKey: input.clientKey,
        requestHash,
      },
      actor,
      day,
    );
    const doc = await loadDoc(tx, docId);
    await submitFlow(tx, doc, template(doc), actor);
    await writeAudit(tx, { staffId: actor.id, action: 'gf_doc', targetType: 'gf_doc', targetId: docId, detail: { op: input.kind, holderId }, ip });
    return { docId, replayed: false };
  });
}

interface LoanState {
  balanceCents: number;
  issued: boolean;
  released: boolean;
  cancelled: boolean;
  lastSettled: string | null;
}

function disposition(f: LoanState, dueOn: string, roles: GfRole[], self: boolean, today: string) {
  const actions: AdvanceAction[] = [];
  const overdue = dueOn < today;
  if (f.cancelled) return { status: '已取消发放', actions };
  if (!f.issued) {
    if (!self && roles.includes('cashier') && !overdue) actions.push('issue');
    if (!self && roles.includes('finance_chief')) actions.push('cancel');
    return { status: overdue ? '已过期，禁止发放' : '待出纳发放', actions };
  }
  if (f.balanceCents > 0) {
    if (!self && roles.includes('cashier')) actions.push('repay');
    if (!self && roles.includes('finance_reviewer')) actions.push('writeoff');
    return { status: overdue ? '逾期禁借' : '待还款或核销', actions };
  }
  if (f.lastSettled && f.lastSettled > dueOn && !f.released) {
    if (!self && roles.includes('finance_chief')) actions.push('release');
    return { status: '逾期已清，待财总复核', actions };
  }
  return { status: f.released ? '财总已解除禁借' : '已结清', actions };
}

async function handover(tx: Tx, input: Extract<OperationInput, { kind: 'handover' }>, actor: Actor, entityId: number, ip?: string) {
  const { departmentId, successorId } = input;
  const successor = await lockEmployeeForFunds(tx, successorId);
  if (successor.departmentId !== departmentId) throw unprocessable('GF_ADVANCE_DEPT', '请选择本部门在职接任者');
  await lockPettyDepartment(tx, departmentId);
  await assertAccountScope(tx, departmentId, entityId);
  const [a] = await tx<{ custodianId: number; version: number }[]>`SELECT custodian_id,version FROM petty_accounts WHERE department_id=${departmentId} FOR UPDATE`;
  if (!a?.custodianId || a.version !== input.version) throw stale();
  // 没有归属凭据的旧部门账只允许不限主体的财总核对后办理首次交接。
  const [known] = await tx`SELECT 1 FROM gf_advance_events WHERE department_id=${departmentId} AND kind IN ('open','fund','handover') LIMIT 1`;
  await requireChief(tx, actor.id, known ? entityId : null, departmentId, [a.custodianId, successorId]);
  if (a.custodianId === successorId) throw unprocessable('GF_HANDOVER_SELF', '交出人与接任者不能相同');
  // 同时挡住退回、确认报销、冲销和新增打款。只转保管责任，打款原经办人不变。
  await tx`SELECT id FROM petty_advances WHERE department_id=${departmentId} ORDER BY id FOR UPDATE`;
  const balance = (await pettyBalances(tx, departmentId)).get(departmentId) ?? 0;
  if (balance !== input.balanceCents) throw stale();
  await tx`UPDATE petty_accounts SET custodian_id=${successorId},version=version+1,updated_by=${actor.id},updated_at=now() WHERE department_id=${departmentId}`;
  return record(tx, { kind: 'handover', departmentId, holderId: a.custodianId, successorId, actorId: actor.id, amountCents: balance, evidence: input.evidence, entityId }, ip);
}

const emptyLoan: LoanState = { issued: false, balanceCents: 0, lastSettled: null, released: false, cancelled: false };

async function operate(deps: Deps, actor: Actor, input: OperationInput, ip?: string) {
  if (input.storeId !== currentStoreId()) throw scopeError();
  const op = { key: input.clientKey, type: 'gf_advance', requestHash: hashRequest(input), staffId: actor.id } as const;
  return withTx(deps.sql, async (tx) => {
    const done = await claimOp(tx, op, { mismatch: KEY_MISMATCH, sameStaff: true });
    if (done !== null) return { id: done, replayed: true };
    const entityId = await advanceEntity(tx);
    let eventId: number;
    if (input.kind === 'handover') {
      eventId = await handover(tx, input, actor, entityId, ip);
    } else {
      const d = await loadDoc(tx, input.docId, true);
      if (d.docType !== 'advance' || d.payload.kind !== 'loan' || !d.subjectStaffId || !d.departmentId || !d.dueOn || !d.amountCents) throw notFound('没有这张借款单');
      if (d.entityId !== entityId || d.payload.storeId !== input.storeId) throw scopeError();
      const holderId = d.subjectStaffId;
      if (holderId === actor.id) throw forbidden('本人借款须由其他人办理');
      const roles = await rolesOf(tx, actor.id, undefined, docScope(d));
      const role: GfRole = input.kind === 'issue' || input.kind === 'repay' ? 'cashier' : input.kind === 'writeoff' ? 'finance_reviewer' : 'finance_chief';
      if (!roles.includes(role)) throw forbidden('当前授权不能办理这张借款单');
      const originalFlow = await latestFlow(tx, d.id);
      if (d.withdrawnAt || originalFlow?.status !== 'approved') throw conflict('GF_NOT_APPROVED', '借款需先审批通过');
      if (input.kind === 'issue') {
        await assertExecutionAuthority(tx, d, originalFlow);
        await checkRequest(tx, d);
      } else await lockBorrower(tx, holderId);
      const [f = emptyLoan] = await tx<LoanState[]>`SELECT * FROM (${loanFacts(tx, holderId)}) f WHERE doc_id=${d.id}`;
      const { actions, status } = disposition(f, d.dueOn, roles, false, gfToday());
      if (!actions.includes(input.kind)) throw conflict('GF_LOAN_STATE', status + '，无法办理该操作');
      const amountCents = input.kind === 'issue' ? d.amountCents : 'amountCents' in input ? input.amountCents : 0;
      if ((input.kind === 'repay' || input.kind === 'writeoff') && amountCents > f.balanceCents) throw conflict('GF_LOAN_EXCESS', '登记金额超过未清余额，请核对在途还款');
      if (input.kind === 'writeoff') await checkInvoice(tx, input.evidence);
      eventId = await record(tx, { kind: input.kind, entityId, departmentId: d.departmentId, holderId, actorId: actor.id, docId: d.id, amountCents, evidence: input.evidence }, ip);
      const finish = input.kind === 'cancel' || ((input.kind === 'repay' || input.kind === 'writeoff') && amountCents === f.balanceCents);
      if (input.kind === 'cancel') {
        await tx`UPDATE gf_docs SET withdrawn_at=now(),withdrawn_by=${actor.id},version=version+1,updated_at=now() WHERE id=${d.id}`;
      } else {
        await tx`UPDATE gf_docs SET exec_started_at=coalesce(exec_started_at,now()),exec_started_by=coalesce(exec_started_by,${actor.id}),
          completed_at=CASE WHEN ${finish} THEN now() ELSE completed_at END,
          completed_by=CASE WHEN ${finish} THEN ${actor.id}::bigint ELSE completed_by END,
          version=version+1,updated_at=now() WHERE id=${d.id}`;
      }
      if (finish && input.kind !== 'cancel' && gfToday() > d.dueOn) {
        const members = await loadMembers(tx, d.entityId, d.departmentId);
        await notify(
          tx,
          (members.finance_chief ?? []).filter((x) => x !== holderId),
          { kind: 'approval_result', title: '逾期借款结清待复核', body: d.bizNo, link: '/oa/gov?box=advances', ref: { type: 'gf_advance', id: d.id } },
        );
      }
    }
    await saveErpOp(tx, op, eventId);
    return { id: eventId, replayed: false };
  });
}

async function checkInvoice(tx: Tx, evidence: string, docId?: number) {
  const invoice = await assertNotOffsetInvoice(tx, evidence);
  const [dup] = await tx`SELECT 1 FROM gf_docs d WHERE d.doc_type IN ('expense','petty_purchase')
    AND d.withdrawn_at IS NULL AND d.id<>${docId ?? 0}
    AND upper(regexp_replace(normalize(CASE WHEN d.doc_type='expense' THEN d.payload->>'invoiceNo' ELSE d.payload->'acceptance'->>'invoiceNo' END,NFKC),'[[:space:]]','','g'))=${invoice}
    AND coalesce((SELECT status FROM gf_flows WHERE doc_id=d.id ORDER BY round DESC LIMIT 1),'')<>'rejected'
    UNION ALL SELECT 1 FROM expense_claims WHERE status IN ('confirmed','submitted','returned') AND upper(regexp_replace(normalize(invoice_no,NFKC),'[[:space:]]','','g'))=${invoice} LIMIT 1`;
  if (dup) throw conflict('GF_DUPLICATE_CLAIM', '该发票已报销或冲抵，不能再次核销');
}

// 19、41。收货和补票都在原事务内提交一条冲抵流水。余额只看财务流水，待票期的占用只看尚未冲抵的收货单。
export async function closeReceipt(tx: Tx, docId: number, actorId: number) {
  const [r] = await tx<
    { advanceId: number; amountCents: number; invoiceNo: string }[]
  >`SELECT r.advance_id,r.amount_cents,o.invoice_no FROM gf_petty_receipts r JOIN gf_petty_offsets o USING(doc_id) WHERE r.doc_id=${docId}`;
  if (!r) throw conflict('GF_OFFSET_SOURCE', '原打款或发票缺失');
  await offsetPettyAdvance(tx, { ...r, docId, actorId });
}

// C41 在验收/补票事务更新 acceptance 后调用。传原 ERP 打款 id，未选则不自动找别的打款。
// 锁序：零采事项 → 发票 → 部门申用锁 → ERP 打款。按原事项唯一；不生成第二张报销或付款。
export async function offsetPettyAdvance(tx: Tx, input: { docId: number; advanceId?: number | null; amountCents: number; invoiceNo: string; actorId: number }) {
  const { docId, advanceId, actorId, amountCents } = input;
  if (advanceId == null) return null;
  const evidence = input.invoiceNo.trim();
  const d = await loadDoc(tx, docId, true);
  const a = d.payload.acceptance as { actualCents: number; invoiceNo: string; acceptorId: number; stockIn: boolean } | undefined;
  if (
    d.docType !== 'petty_purchase' ||
    !d.entityId ||
    !d.departmentId ||
    !d.completedAt ||
    d.withdrawnAt ||
    !a?.stockIn ||
    a.acceptorId === d.createdBy ||
    a.actualCents !== amountCents ||
    !Number.isSafeInteger(amountCents) ||
    amountCents <= 0 ||
    a.invoiceNo !== evidence ||
    evidence.length < 2 ||
    (await latestFlow(tx, docId))?.status !== 'approved'
  )
    throw conflict('GF_OFFSET_DOC', '请先完成独立验收入库，并核对原发票与实际金额');
  const [old] = await tx`SELECT id,amount_cents,advance_id,evidence,actor_id,store_id FROM gf_advance_events WHERE doc_id=${docId} AND kind='offset'`;
  if (old) {
    if (old.advanceId !== advanceId || old.amountCents !== amountCents || old.evidence !== evidence || old.actorId !== actorId || old.storeId !== currentStoreId()) throw mismatch();
    return Number(old.id);
  }
  if (actorId !== a.acceptorId && actorId !== d.createdBy && !(await rolesOf(tx, actorId, undefined, docScope(d))).some((r) => r === 'finance_reviewer' || r === 'finance_chief')) throw forbidden();
  if ((await advanceEntity(tx)) !== d.entityId) throw scopeError();
  await checkInvoice(tx, evidence, docId);
  await lockPettyDepartment(tx, d.departmentId);
  const [fund] = await tx`SELECT p.handler_id,p.amount_cents FROM petty_advances p
    JOIN gf_advance_events x ON x.advance_id=p.id AND x.kind='fund'
    WHERE p.id=${advanceId} AND p.department_id=${d.departmentId} AND p.status='active' AND x.entity_id=${d.entityId}
    AND x.store_id=${currentStoreId()} AND (p.handler_id=${d.createdBy} OR p.handler_id=(SELECT custodian_id FROM petty_accounts WHERE department_id=${d.departmentId})) FOR UPDATE OF p`;
  if (!fund) throw conflict('GF_OFFSET_SOURCE', '请核对原备用金的门店、主体、部门、经办人和打款状态，历史归属不明须先核对');
  const [remaining] = await tx<{ cents: number }[]>`SELECT ${Number(fund.amountCents)}::bigint
    - coalesce((SELECT sum(amount_cents) FROM expense_claims WHERE advance_id=${advanceId} AND status IN ('confirmed','submitted','returned')),0)
    - coalesce((SELECT sum(CASE WHEN kind='return' THEN amount_cents ELSE -amount_cents END) FROM petty_settlements WHERE advance_id=${advanceId} AND status='active'),0)
    - coalesce((SELECT sum(amount_cents) FROM gf_advance_events WHERE advance_id=${advanceId} AND kind='offset'),0) AS cents`;
  const available = ((await pettyBalances(tx, d.departmentId)).get(d.departmentId) ?? 0) - ((await pettyOccupied(tx, d.departmentId)).get(d.departmentId) ?? 0);
  if (amountCents > Math.min(remaining!.cents, available)) throw conflict('GF_OFFSET_EXCESS', '原打款或部门备用金可用余额不足');
  const [receipt] = await tx`SELECT 1 FROM gf_petty_receipts r JOIN gf_petty_offsets o USING(doc_id)
   WHERE r.doc_id=${docId} AND r.advance_id=${advanceId} AND r.store_id=${currentStoreId()} AND r.amount_cents=${amountCents}
   AND o.invoice_no=${evidence} AND o.created_by=${actorId}`;
  if (!receipt) throw conflict('GF_OFFSET_SOURCE', '必须关联原自购验收单和同一笔发票');
  return record(tx, { kind: 'offset', departmentId: d.departmentId, entityId: d.entityId, docId, advanceId, actorId, holderId: Number(fund.handlerId), amountCents, evidence });
}

async function board(db: Db, actor: Actor): Promise<AdvanceBoard> {
  const today = gfToday(),
    storeId = currentStoreId();
  const [store] = await db<{ entityId: number }[]>`SELECT entity_id FROM stores WHERE active AND id=${storeId}`;
  if (!store?.entityId) throw scopeError();
  const { entityId } = store;
  const [me] = await db<{ departmentId: number | null }[]>`SELECT department_id FROM staff WHERE id=${actor.id}`;
  const rows: AdvanceRow[] = [];
  const rolesByDept = new Map<number, GfRole[]>();
  async function scope(departmentId: number) {
    const roles = rolesByDept.get(departmentId) ?? (await rolesOf(db, actor.id, today, { entityId, departmentId }));
    rolesByDept.set(departmentId, roles);
    return roles;
  }
  const loans = await db<
    (LoanState &
      Pick<AdvanceRow, 'departmentId' | 'departmentName' | 'holderId' | 'holderName' | 'purpose' | 'bizNo' | 'appliedOn' | 'version' | 'canOpenDoc'> & {
        docId: number;
        amountCents: number;
        dueOn: string;
        flowStatus: string;
        withdrawn: boolean;
      })[]
  >`SELECT d.id AS doc_id,d.biz_no,d.department_id,dp.name AS department_name,d.subject_staff_id AS holder_id,
    h.display_name AS holder_name,d.note AS purpose,d.amount_cents,d.due_on,d.payload->>'appliedOn' AS applied_on,d.version,
    d.withdrawn_at IS NOT NULL AS withdrawn,d.subject_staff_id=${actor.id} AS can_open_doc,
    (SELECT status FROM gf_flows f WHERE f.doc_id=d.id ORDER BY round DESC LIMIT 1) AS flow_status,
    coalesce(l.balance_cents,0) AS balance_cents,l.last_settled,coalesce(l.issued,false) AS issued,
    coalesce(l.released,false) AS released,coalesce(l.cancelled,false) AS cancelled
    FROM gf_docs d JOIN staff h ON h.id=d.subject_staff_id JOIN departments dp ON dp.id=d.department_id
    LEFT JOIN (${loanFacts(db)}) l ON l.doc_id=d.id
    WHERE d.doc_type='advance' AND d.payload->>'kind'='loan' AND d.entity_id=${entityId} AND d.payload->>'storeId'=${String(storeId)}
    ORDER BY d.id DESC`;
  for (const l of loans) {
    const roles = await scope(l.departmentId);
    const self = l.holderId === actor.id;
    if (!self && !roles.some((r) => ['cashier', 'finance_reviewer', 'finance_chief', 'internal_control', 'cfo'].includes(r))) continue;
    const state = disposition(l, l.dueOn, roles, self, today);
    if (l.flowStatus !== 'approved' || (l.withdrawn && !l.cancelled)) {
      state.status = l.withdrawn ? '已撤回' : l.flowStatus === 'rejected' ? '已驳回' : l.flowStatus === 'returned' ? '已退回' : '审批中';
      state.actions = [];
    }
    rows.push({ ...l, ...state, events: [] });
  }
  const balances = await pettyBalances(db);
  const accounts = await db<(Omit<AdvanceRow, 'balanceCents' | 'status' | 'actions' | 'events'> & { legacy: boolean })[]>`
    SELECT a.department_id,dp.name AS department_name,a.custodian_id AS holder_id,h.display_name AS holder_name,a.version,
      a.limit_cents AS amount_cents,a.note AS purpose,d.id AS doc_id,coalesce(d.biz_no,'ERP') AS biz_no,
      d.payload->>'appliedOn' AS applied_on,NULL::date AS due_on,
      coalesce(${actor.id} IN (d.created_by,d.subject_staff_id),false) AS can_open_doc,
      NOT EXISTS(SELECT 1 FROM gf_advance_events x WHERE x.department_id=a.department_id AND x.kind IN ('open','fund','handover')) AS legacy
    FROM petty_accounts a JOIN staff h ON h.id=a.custodian_id JOIN departments dp ON dp.id=a.department_id
      LEFT JOIN gf_advance_events o ON o.department_id=a.department_id AND o.kind='open'
      LEFT JOIN gf_docs d ON d.id=o.doc_id
    WHERE NOT EXISTS(SELECT 1 FROM gf_advance_events e WHERE e.department_id=a.department_id
      AND e.kind IN ('open','fund','handover') AND (e.entity_id<>${entityId} OR e.store_id<>${storeId}))
    ORDER BY a.department_id`;
  for (const a of accounts) {
    const roles = a.legacy ? await rolesOf(db, actor.id, today, { entityId: null, departmentId: a.departmentId }) : await scope(a.departmentId);
    if (a.holderId !== actor.id && !roles.some((r) => ['cashier', 'finance_reviewer', 'finance_chief', 'internal_control', 'cfo'].includes(r))) continue;
    rows.push({
      ...a,
      balanceCents: balances.get(a.departmentId) ?? 0,
      status: a.legacy ? '原 ERP 保管中，交接前核对归属' : '保管中',
      actions: roles.includes('finance_chief') && a.holderId !== actor.id ? ['handover'] : [],
      events: [],
    });
  }
  const byLoan = new Map(rows.filter((r) => r.dueOn).map((r) => [r.docId, r]));
  const byAccount = new Map(rows.filter((r) => !r.dueOn).map((r) => [r.departmentId, r]));
  if (rows.length) {
    const history = await db<(AdvanceEvent & { departmentId: number })[]>`SELECT e.id,e.kind,e.biz_date,e.department_id,e.doc_id,e.advance_id,e.amount_cents,e.evidence,
      h.display_name AS holder_name,s.display_name AS successor_name,a.display_name AS actor_name,coalesce(p.status='voided',false) AS voided
      FROM gf_advance_events e JOIN staff h ON h.id=e.holder_id JOIN staff a ON a.id=e.actor_id LEFT JOIN staff s ON s.id=e.successor_id LEFT JOIN petty_advances p ON p.id=e.advance_id
      WHERE e.store_id=${storeId} AND e.entity_id=${entityId}
        AND (e.doc_id=ANY(${loans.filter((l) => byLoan.has(l.docId)).map((l) => l.docId)}::bigint[]) OR
          (e.kind IN ('open','handover','fund','offset') AND e.department_id=ANY(${[...byAccount.keys()]}::bigint[])))
      ORDER BY e.id DESC`;
    for (const e of history) {
      const row = ['open', 'handover', 'fund', 'offset'].includes(e.kind) ? byAccount.get(e.departmentId) : byLoan.get(e.docId);
      row?.events.push(e);
    }
  }
  const departments = new Set(rows.filter((r) => r.actions.includes('handover')).map((r) => r.departmentId));
  if (me?.departmentId) departments.add(me.departmentId);
  const candidates = departments.size
    ? await db<AdvanceBoard['candidates']>`SELECT s.id,s.department_id,s.display_name AS name FROM staff s
    WHERE s.department_id IN ${db([...departments])} AND s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES})
      AND NOT EXISTS(SELECT FROM staff_profiles p WHERE p.staff_id=s.id AND p.status='left')
      AND (s.role='owner' OR EXISTS(SELECT FROM staff_stores ss WHERE ss.staff_id=s.id AND ss.store_id=${storeId})
        OR (${storeId}=${DEFAULT_STORE_ID}::bigint AND NOT EXISTS(SELECT FROM staff_stores ss WHERE ss.staff_id=s.id)))
    ORDER BY s.display_name,s.id`
    : [];
  return { storeId, today, myDepartmentId: me?.departmentId ?? null, rows, candidates };
}

export function registerAdvanceRoutes(app: FastifyInstance, deps: Deps) {
  const signedIn = guard();
  const staffOnly: preHandlerAsyncHookHandler = async function (req, reply) {
    await signedIn.call(this, req, reply);
    if (NOT_EMPLOYEE_ROLES.includes(req.actor.role)) throw forbidden('仅限员工办理');
  };
  app.get('/api/gf/advances', { preHandler: staffOnly }, async (req) => readSnapshot(deps.sql, (tx) => board(tx, req.actor)));
  app.post('/api/gf/advances', { preHandler: staffOnly }, async (req) => {
    return apply(deps, req.actor, parse(Application, req.body), req.ip).catch(onDuplicate({ gf_docs_client_key_key: () => mismatch() }));
  });
  app.post('/api/gf/advances/operations', { preHandler: staffOnly }, async (req) => operate(deps, req.actor, parse(Operation, req.body), req.ip));
}
