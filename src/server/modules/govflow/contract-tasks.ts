// 24、38：后补从特批通过日算，分次付款、截图、发票均不能改变期限。
// 核对依次锁合同、供应商、原特批或付款授权、主体 + 部门、任务。只读在途和实付，不反锁付款单。
import { addWorkdays } from '@shared/govflow';
import { CONTRACT_REQUIRED_CENTS } from '@shared/govflow-payment';
import type { Db, Sql, Tx } from '../../db';
import { dateIn } from '../../lib/dates';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId, forEachStore } from '../../lib/store-context';
import { eachIsolated } from '../../lib/throttle';
import { withTx } from '../../lib/tx';
import { notify } from '../oa/index';
import { deptHeadOf, gfToday, latestFlow, loadDoc, loadMembers, rolesOf, type DocRow } from './engine';
import { commitments } from './payment-events';

interface Scope {
  entityId: number;
  departmentId: number;
}
interface Task extends Scope {
  specialId: number;
  authorizationId: number | null;
  supplierId: number | null;
  payeeName: string | null;
  accountName: string | null;
  specialNo: string;
  ownerId: number;
  approvedOn: string;
  dueOn: string;
  remindOn: string;
  remindedAt: string | null;
  lockedAt: string | null;
  resolvedAt: string | null;
  resolvedBy: number | null;
  contractDocId: number | null;
  unlockedAt: string | null;
  cancelled: boolean;
  required: boolean;
  amountCents: number;
  payeeAccount: string | null;
  docId: number | null;
}

export async function currentEntity(db: Db) {
  const [row] = await db<{ entityId: number }[]>`SELECT entity_id FROM stores WHERE id=${currentStoreId()} AND active`;
  if (!row?.entityId) throw conflict('GF_ENTITY', '请先核对门店经营主体');
  return row.entityId;
}
async function scopeLock(tx: Tx, scope: Scope) {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${'gf_contract_task:' + scope.entityId + ':' + scope.departmentId},0))`;
}
export async function assertNewSpecialAllowed(tx: Tx, entityId: number | null, departmentId: number | null) {
  if (!departmentId) throw unprocessable('GF_SPECIAL_SCOPE', '新特批需要明确责任部门');
  const scope = { entityId: entityId ?? (await currentEntity(tx)), departmentId };
  await scopeLock(tx, scope);
  // 定时任务尚未运行也要阻断。拒绝事务回滚不改变超期事实。
  const [blocked] = await tx`SELECT id FROM gf_contract_tasks WHERE entity_id=${scope.entityId} AND department_id=${scope.departmentId}
    AND required AND unlocked_at IS NULL AND (locked_at IS NOT NULL OR (resolved_at IS NULL AND due_on < ${gfToday()}::date)) LIMIT 1`;
  if (blocked) throw conflict('GF_CONTRACT_DEPT_LOCK', '本部门后补合同逾期，暂停新增特批。补齐后请 CFO 复核解锁，原授权核销与正常付款仍可办理');
}

export async function signedContract(db: Db, doc: DocRow) {
  if (
    doc.docType !== 'contract' ||
    doc.withdrawnAt ||
    doc.payload.supersededBy ||
    !doc.execStartedAt ||
    typeof doc.payload.signedAt !== 'string' ||
    !(Date.parse(doc.payload.signedAt) <= Date.now()) ||
    (await latestFlow(db, doc.id))?.status !== 'approved'
  )
    throw conflict('GF_CONTRACT_UNSIGNED', '请先完成真实合同审批和签署，已撤回或已替换的合同不能使用');
}

async function deadlines(tx: Tx, day: string) {
  const days = await tx<{ day: string; kind: 'holiday' | 'workday' }[]>`SELECT day,kind FROM oa_holidays WHERE day>${day}::date`;
  const calendar = new Map(days.map((d) => [d.day, d.kind]));
  return { remind: addWorkdays(day, 4, calendar), due: addWorkdays(day, 5, calendar) };
}

interface PaymentScope extends Scope {
  amountCents: number;
  contractDocId: number | null;
  category: string;
  prepay: boolean;
}

// 与双人登记及核销的合同条件取并集。三岗在原授权上已知完整范围，按整笔上限一次判断。
export function requiresContract(s: PaymentScope) {
  return !!s.contractDocId || s.amountCents >= CONTRACT_REQUIRED_CENTS || s.category === 'engineering' || s.category === 'rent' || (s.prepay && ['purchase', 'service'].includes(s.category));
}

// 只在原事项末签通过的事务调用。调用方已锁住授权，重复引用、换户及分笔补证都不重开期限。
export async function registerAuthorityControls(tx: Tx, doc: DocRow, s: PaymentScope, day: string) {
  await assertNewSpecialAllowed(tx, s.entityId, s.departmentId);
  if (!requiresContract(s)) return;
  const { remind, due } = await deadlines(tx, day);
  await tx`INSERT INTO gf_contract_tasks (authorization_id,entity_id,department_id,owner_id,approved_on,remind_on,due_on,required)
    VALUES (${doc.id},${s.entityId},${s.departmentId},${doc.createdBy},${day},${remind},${due},true)`;
}

// 由特批登记在原事务调用。传入的部门、主体须来自已核对的授权，兼容旧入口从关联事项或登记人取。
export async function registerSpecialControls(tx: Tx, specialId: number, timezone: string, opts: { departmentId?: number | null; entityId?: number | null; contractRequired?: boolean } = {}) {
  const [s] = await tx<{ registeredBy: number; confirmedAt: string; amountCents: number; payeeAccount: string | null; departmentId: number | null; entityId: number | null; docType: string | null }[]>`
    SELECT s.registered_by,s.confirmed_at,s.amount_cents,s.payee_account,coalesce(d.department_id,u.department_id) AS department_id,d.entity_id,d.doc_type
    FROM gf_specials s JOIN staff u ON u.id=s.registered_by LEFT JOIN gf_docs d ON d.id=s.doc_id WHERE s.id=${specialId}`;
  if (!s) throw notFound('没有这笔特批');
  const departmentId = opts.departmentId ?? s.departmentId;
  const entityId = opts.entityId ?? s.entityId ?? (await currentEntity(tx));
  if (!departmentId || entityId !== (await currentEntity(tx))) throw unprocessable('GF_SPECIAL_SCOPE', '请核实特批所属经营主体与责任部门');
  await assertNewSpecialAllowed(tx, entityId, departmentId);
  const day = dateIn(s.confirmedAt, timezone);
  const { remind, due } = await deadlines(tx, day);
  const required = opts.contractRequired === true || s.docType === 'contract' || (!!s.payeeAccount && s.amountCents >= CONTRACT_REQUIRED_CENTS);
  if (required && !s.payeeAccount && s.docType !== 'contract') throw unprocessable('GF_CONTRACT_PAYEE', '后补合同须登记授权收款账号，或直接关联原合同');
  await tx`INSERT INTO gf_contract_tasks (id,legacy_id,entity_id,department_id,owner_id,approved_on,remind_on,due_on,required)
    VALUES (${specialId},${specialId},${entityId},${departmentId},${s.registeredBy},${day},${remind},${due},${required})`;
}

// 核销已有授权只核范围，不再检查部门能否新增。无历史映射的特批不得凭文字推定责任主体或期限。
export async function checkContractTask(tx: Tx, specialId: number, departmentId: number, entityId: number | null, required: boolean) {
  const [task] = await tx<Pick<Task, 'entityId' | 'departmentId' | 'cancelled' | 'required'>[]>`
    SELECT entity_id,department_id,cancelled,required FROM gf_contract_tasks WHERE legacy_id=${specialId} FOR UPDATE`;
  if (!task || task.departmentId !== departmentId || task.entityId !== (entityId ?? (await currentEntity(tx))) || task.entityId !== (await currentEntity(tx)))
    throw conflict('GF_SPECIAL_SCOPE', '特批责任部门或主体不符，历史单请先核对映射');
  if (task.cancelled) throw conflict('GF_SPECIAL_CANCELLED', '特批已撤销，不再允许核销');
  if (required && !task.required) await tx`UPDATE gf_contract_tasks SET required=true WHERE id=${specialId}`;
  return task.entityId;
}

// 供事项状态和归档共用。只看未核实的合同，绝不计作微信截图待补。
export async function openContractDue(db: Db, doc: DocRow) {
  const authorizationId = doc.payload.paymentAuthorization === true ? doc.id : Number(doc.payload.authorizationId ?? 0);
  const [row] = await db<{ due: string | null }[]>`SELECT min(t.due_on)::text AS due
    FROM gf_contract_tasks t LEFT JOIN gf_specials s ON s.id=t.legacy_id
    WHERE t.required AND t.resolved_at IS NULL AND
      (s.doc_id=${doc.id} OR t.legacy_id=${Number(doc.payload.specialId ?? 0)} OR t.authorization_id=${authorizationId})`;
  return row?.due ?? null;
}

const rows = (db: Db) => db`SELECT t.*, t.id AS special_id, coalesce(s.special_no,d.biz_no) AS special_no,
    coalesce(s.amount_cents,(a.scope->>'amountCents')::bigint) AS amount_cents,
    coalesce(s.payee_account,a.scope->>'payeeAccount') AS payee_account,
    coalesce(s.doc_id,(a.scope->>'contractDocId')::bigint) AS doc_id,
    a.supplier_id,a.scope->>'payeeName' AS payee_name,a.scope->>'accountName' AS account_name
  FROM gf_contract_tasks t LEFT JOIN gf_specials s ON s.id=t.legacy_id
  LEFT JOIN gf_payment_authorities a ON a.doc_id=t.authorization_id
  LEFT JOIN gf_docs d ON d.id=a.doc_id`;
async function lockedTask(tx: Tx, id: number) {
  const [scope] = await tx<Scope[]>`SELECT entity_id,department_id FROM gf_contract_tasks WHERE id=${id} AND required`;
  if (!scope) throw notFound('没有这笔后补合同任务');
  await scopeLock(tx, scope);
  const [t] = await tx<Task[]>`${rows(tx)} WHERE t.id=${id} FOR UPDATE OF t`;
  return t!;
}

async function remind(tx: Tx, t: Task, today: string) {
  if (t.resolvedAt || t.unlockedAt || t.lockedAt || today < t.remindOn) return;
  const late = today > t.dueOn;
  if (!late && t.remindedAt) return;
  const head = await deptHeadOf(tx, t.departmentId);
  const people = await loadMembers(tx, t.entityId, t.departmentId, today);
  const ids = [t.ownerId, ...(head ? [head] : []), ...(late ? [...(people.finance_chief ?? []), ...(people.cfo ?? [])] : [])];
  await tx`UPDATE gf_contract_tasks SET reminded_at=coalesce(reminded_at,now()),locked_at=${late ? tx`now()` : null} WHERE id=${t.specialId}`;
  await notify(tx, ids, {
    kind: 'system',
    title: late ? '后补合同逾期，责任部门暂停新增特批' : '后补合同即将到期',
    body: t.specialNo + ' 合同补齐期限 ' + t.dueOn + (late ? '。补齐后由 CFO 复核解锁。' : '。请完成签署并联系财务核对。'),
    link: '/oa/gov?box=payments',
    ref: { type: late ? 'gf_contract_lock' : 'gf_contract_due', id: t.specialId },
  });
  if (late) t.lockedAt = today;
}
export async function runContractReminders(sql: Sql, timezone: string, now: Date) {
  const day = dateIn(now, timezone);
  await forEachStore(sql, async (storeId) => {
    const tasks = await sql<{ specialId: number }[]>`SELECT id AS special_id FROM gf_contract_tasks WHERE store_id=${storeId} AND required AND resolved_at IS NULL
      AND locked_at IS NULL AND (due_on<${day}::date OR (remind_on<=${day}::date AND reminded_at IS NULL)) ORDER BY id`;
    await eachIsolated(
      tasks,
      (r) =>
        withTx(sql, async (tx) => {
          await remind(tx, await lockedTask(tx, r.specialId), day);
        }),
      (r) => '后补合同 ' + r.specialId,
    );
  });
}

async function validateProof(tx: Tx, t: Task, contract: DocRow) {
  await signedContract(tx, contract);
  // 供应商已在原授权前锁定。手填收款方后续入库也要同名、同户，不能拿共享账号的另一家公司销项。
  const [supplier] = await tx<{ id: number; name: string; accountName: string }[]>`SELECT id,name,account_name FROM gf_suppliers WHERE id=${Number(contract.payload.supplierId ?? 0)}
    AND status='active' AND pending_change_doc_id IS NULL AND name=${String(contract.payload.counterparty)}
    AND ${t.payeeAccount ? tx`bank_account=${t.payeeAccount}` : tx`${t.docId === contract.id}`}`;
  if (!supplier) throw conflict('GF_CONTRACT_PROOF', '请核对原合同相对方、供应商和授权收款账户');
  const source = t.authorizationId !== null ? tx`d.payload->>'authorizationId'=${String(t.authorizationId)}` : tx`d.payload->>'specialId'=${String(t.specialId)}`;
  const [wrong] = await tx`SELECT 1 FROM gf_docs d WHERE d.doc_type='payment' AND d.withdrawn_at IS NULL AND ${source}
    AND (coalesce(d.payload->>'payeeName','') NOT IN (${supplier.name},${supplier.accountName}) OR (d.payload->>'supplierId')::bigint<>${supplier.id} OR (d.payload->>'contractDocId')::bigint<>${contract.id}) LIMIT 1`;
  if (wrong || contract.departmentId !== t.departmentId || contract.entityId !== t.entityId || !(Number(contract.payload.taxInclusiveCents) >= t.amountCents))
    throw conflict('GF_CONTRACT_PROOF', '合同主体、部门、供应商账户或含税金额与原授权不符');
  if (t.authorizationId !== null) {
    if (
      (t.supplierId !== null && t.supplierId !== supplier.id) ||
      (t.payeeName !== supplier.name && t.payeeName !== supplier.accountName) ||
      t.accountName !== supplier.accountName ||
      (t.docId !== null && t.docId !== contract.id)
    )
      throw conflict('GF_CONTRACT_PROOF', '签约相对方、供应商或关联合同与原授权不符');
    return;
  }
  if (t.docId) {
    const original = await loadDoc(tx, t.docId);
    if (original.docType === 'contract' && original.id !== contract.id) throw conflict('GF_CONTRACT_PROOF', '应补齐原授权关联的合同');
  }
}

async function assertReviewer(tx: Tx, t: Pick<Task, 'entityId' | 'departmentId' | 'ownerId'>, actorId: number, unlock: boolean) {
  const role = unlock ? 'cfo' : 'finance_reviewer';
  if (t.entityId !== (await currentEntity(tx)) || t.ownerId === actorId || !(await rolesOf(tx, actorId, undefined, t)).includes(role))
    throw forbidden('后补核对或撤销由独立财务审核人办理，解锁另由 CFO 办理');
}

export async function resolveTask(tx: Tx, actorId: number, id: number, op: 'attach' | 'unlock' | 'cancel', reason: string, contractId?: number) {
  const [peek] = await tx<Pick<Task, 'contractDocId' | 'authorizationId' | 'entityId' | 'departmentId' | 'ownerId'>[]>`
    SELECT contract_doc_id,authorization_id,entity_id,department_id,owner_id FROM gf_contract_tasks WHERE id=${id} AND required`;
  if (!peek) throw notFound('没有这笔后补合同任务');
  // 先校验操作权限，避免按合同编号探查其他主体的签署状态。等待业务锁后再核一次。
  await assertReviewer(tx, peek, actorId, op === 'unlock');
  const cid = op === 'attach' ? contractId : op === 'unlock' ? peek.contractDocId : null;
  const contract = cid ? await loadDoc(tx, cid, true) : null;
  if (contract && (contract.entityId !== peek.entityId || contract.departmentId !== peek.departmentId)) throw conflict('GF_CONTRACT_PROOF', '合同主体或责任部门与原授权不符');
  if (contract?.docType === 'contract' && contract.payload.supplierId) await tx`SELECT id FROM gf_suppliers WHERE id=${Number(contract.payload.supplierId)} FOR SHARE`;
  if (peek.authorizationId !== null) await tx`SELECT doc_id FROM gf_payment_authorities WHERE doc_id=${peek.authorizationId} FOR UPDATE`;
  else await tx`SELECT id FROM gf_specials WHERE id=${id} FOR UPDATE`;
  const t = await lockedTask(tx, id);
  await assertReviewer(tx, t, actorId, op === 'unlock');
  await remind(tx, t, gfToday());
  if (op === 'unlock') {
    if (!t.lockedAt || !t.resolvedAt || t.unlockedAt || t.resolvedBy === actorId || (!t.cancelled && (!contract || contract.id !== t.contractDocId)))
      throw conflict('GF_CONTRACT_LOCK', '请先补齐合同或核实未付撤销，再由另一位 CFO 复核解锁');
    if (contract) await validateProof(tx, t, contract);
    await tx`UPDATE gf_contract_tasks SET unlocked_at=now(),unlocked_by=${actorId},unlock_reason=${reason} WHERE id=${id}`;
  } else {
    if (t.resolvedAt) throw conflict('GF_CONTRACT_RESOLVED', '这项任务已经处理');
    if (op === 'attach') {
      if (!contract || contract.createdBy === actorId) throw forbidden('请选择非本人发起的已签合同');
      await validateProof(tx, t, contract);
      const [used] = await tx`SELECT 1 FROM gf_contract_tasks WHERE contract_doc_id=${contract.id}`;
      if (used) throw conflict('GF_CONTRACT_PROOF', '该合同已经核对过另一笔特批');
    } else if (t.authorizationId !== null) {
      // 与分付申请、执行共用授权行锁。等锁后重读承诺，已退汇也保留实付事实。
      const used = await commitments(tx, t.authorizationId);
      if (used.paidCents || used.pendingCents) throw conflict('GF_CONTRACT_ACTIVE', '已有实付或在途事项，不能撤销后补任务');
    } else {
      const [active] = await tx`SELECT 1 FROM gf_docs d WHERE d.doc_type='payment' AND d.payload->>'specialId'=${String(id)}
        AND (EXISTS(SELECT 1 FROM gf_payouts WHERE doc_id=d.id) OR (d.withdrawn_at IS NULL AND
        (EXISTS(SELECT 1 FROM gf_flows WHERE doc_id=d.id AND status='approved') OR
        (SELECT status FROM gf_flows WHERE doc_id=d.id ORDER BY round DESC LIMIT 1) IS DISTINCT FROM 'rejected'))) LIMIT 1`;
      if (active || (t.docId && !(await loadDoc(tx, t.docId)).withdrawnAt)) throw conflict('GF_CONTRACT_ACTIVE', '已有实付或在途事项，不能撤销后补任务');
    }
    await tx`UPDATE gf_contract_tasks SET contract_doc_id=${contract?.id ?? null},resolved_at=now(),resolved_by=${actorId},
      resolution=${reason},cancelled=${op === 'cancel'} WHERE id=${id}`;
  }
  const members = await loadMembers(tx, t.entityId, t.departmentId);
  const head = await deptHeadOf(tx, t.departmentId);
  await notify(tx, [t.ownerId, ...(head ? [head] : []), ...(members.cfo ?? [])], {
    kind: 'system',
    title: t.specialNo + (op === 'unlock' ? ' 本笔限制已解除' : op === 'cancel' ? ' 未付特批已撤销' : ' 合同已核实'),
    body: op !== 'unlock' && t.lockedAt ? '仍需 CFO 复核解锁。' : '其他逾期事项仍分别限制。',
    link: '/oa/gov?box=payments',
    ref: { type: 'gf_contract_' + op, id },
  });
}

export async function listContractTasks(db: Db, actorId: number) {
  const items = await db<Task[]>`${rows(db)}
    WHERE t.entity_id=${await currentEntity(db)} AND t.required AND t.unlocked_at IS NULL AND (t.resolved_at IS NULL OR t.locked_at IS NOT NULL)
    ORDER BY t.due_on,t.id`;
  const result = [];
  for (const t of items) {
    const roles = await rolesOf(db, actorId, undefined, t);
    const finance = roles.includes('finance_reviewer');
    if (!finance && !roles.includes('finance_chief') && !roles.includes('cfo') && actorId !== t.ownerId && actorId !== (await deptHeadOf(db, t.departmentId))) continue;
    const late = !!t.lockedAt || t.dueOn < gfToday();
    result.push({
      specialId: t.specialId,
      specialNo: t.specialNo,
      departmentId: t.departmentId,
      ownerId: t.ownerId,
      amountCents: t.amountCents,
      approvedOn: t.approvedOn,
      dueOn: t.dueOn,
      late,
      contractDocId: t.contractDocId,
      cancelled: t.cancelled,
      canResolve: finance && actorId !== t.ownerId && !t.resolvedAt,
      canUnlock: roles.includes('cfo') && late && !!t.resolvedAt && actorId !== t.ownerId && actorId !== t.resolvedBy,
    });
  }
  return result;
}
