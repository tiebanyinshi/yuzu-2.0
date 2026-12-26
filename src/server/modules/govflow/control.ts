// 47。操作编号 → 原事项 → 原轮次 → 直接授权。暂停不改原审批状态、已签席位或额度。
// 业务争议由 CFO 书面裁决。硬性拦截只走发起人补正、内控复核，裁决不得改为已批准。
import { z } from 'zod';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { CONTROL_ACTIONS, CONTROL_LABELS, CONTROL_STATES, type ControlAction, type ControlEvent, type ControlState, type ControlView } from '@shared/govflow-control';
import { recusedOf, seatsOf } from '@shared/govflow';
import type { Actor, Deps } from '../../lib/context';
import type { Db, Tx } from '../../db';
import { conflict, forbidden, unprocessable } from '../../lib/errors';
import { parse, idParam } from '../../lib/validate';
import { lockOpKey, assertNotFenced } from '../../lib/fences';
import { erpOpAbandoned } from '../erp-ops';
import { hashRequest } from '../../lib/idempotency';
import { writeAudit } from '../../lib/audit';
import { withTx } from '../../lib/tx';
import { notify } from '../oa/index';
import { docScope, gfToday, hooksOf, latestFlow, loadDoc, loadMembers, resumeControl, rolesOf, seatContext, type DocRow, type FlowRow } from './engine';
import { controlState } from './holds';

const ControlInput = z.object({
  action: z.enum(CONTROL_ACTIONS),
  version: z.number().int().positive(),
  flowId: z.number().int().positive(),
  level: z.number().int().positive(),
  clientKey: z.uuid(),
  reason: z.string().trim().min(2, '请写事实与处理意见').max(500),
  evidence: z.string().trim().min(2, '请写凭据编号或书面依据').max(500),
  requirement: z.string().trim().max(500).default(''),
  dueOn: z.iso.date().nullable().default(null),
});
type Input = z.infer<typeof ControlInput>;
const nextState: Record<ControlAction, ControlState> = {
  pause: 'dispute',
  hard: 'correction',
  return: 'correction',
  explain: 'dispute',
  supplement: 'review',
  condition: 'correction',
  uphold: 'correction',
  continue: 'cleared',
  verify: 'cleared',
  terminate: 'terminated',
};
type EventRow = Omit<ControlEvent, 'createdAt'> & { actorId: number; createdAt: Date };
async function history(db: Db, id: number) {
  const rows = await db<EventRow[]>`SELECT e.id,e.flow_id,e.level,e.action,e.state,e.actor_id,s.display_name AS actor_name,
    e.reason,e.evidence,e.requirement,e.due_on::text AS due_on,e.created_at
    FROM gf_control_events e JOIN staff s ON s.id=e.actor_id WHERE e.doc_id=${id} ORDER BY e.id`;
  return rows.map((r) => ({ ...r, id: Number(r.id), actorId: Number(r.actorId), flowId: Number(r.flowId), createdAt: new Date(r.createdAt).toISOString() }));
}

export async function controlAccess(db: Db, doc: DocRow, actor: Actor): Promise<boolean> {
  const roles = await rolesOf(db, actor.id, undefined, docScope(doc));
  if (roles.includes('internal_control')) return true;
  const state = await controlState(db, doc.id);
  if (!state) return false;
  if (roles.includes('cfo') && state.state !== 'cleared') return true;
  return (await db`SELECT 1 FROM gf_control_events WHERE doc_id=${doc.id} AND actor_id=${actor.id} LIMIT 1`).length > 0;
}

async function permissions(db: Db, doc: DocRow, flow: FlowRow, actor: Actor, events: Awaited<ReturnType<typeof history>>) {
  const actions: ControlAction[] = [];
  const current = events.at(-1);
  if (doc.completedAt || doc.archivedAt || doc.withdrawnAt || !['pending', 'approved'].includes(flow.status) || current?.state === 'terminated') return actions;
  const state = current?.state;
  if (actor.id === doc.createdBy) {
    if (state === 'dispute') actions.push('explain');
    if (state === 'correction') actions.push('supplement');
    return actions;
  }
  const ctx = await seatContext(db, doc, flow);
  if (recusedOf(ctx).has(actor.id)) return actions;
  const roles = await rolesOf(db, actor.id, undefined, docScope(doc));
  const activeEvents = events.slice(events.map((e) => e.state).lastIndexOf('cleared') + 1);
  const objector = activeEvents[0]?.actorId;
  const ic = roles.includes('internal_control') && !ctx.otherSigners?.includes(actor.id) && !activeEvents.some((e) => e.actorId === actor.id && ['condition', 'uphold'].includes(e.action));
  const cfo = roles.includes('cfo') && actor.id !== objector && !ctx.controlSigners?.includes(actor.id);
  if (!state || state === 'cleared') {
    if (ic) {
      actions.push('pause', 'hard');
      if (flow.status === 'pending' && seatsOf(flow.nodes[flow.currentLevel - 1]!).includes('internal_control')) actions.push('return');
    }
  } else {
    if (state === 'dispute' && cfo) actions.push('continue', 'condition', 'uphold');
    if (state === 'review' && ic) actions.push('verify', 'return');
    if (cfo && flow.status === 'pending') actions.push('terminate');
  }
  return actions;
}

export async function controlView(db: Db, doc: DocRow, flow: FlowRow | null, actor: Actor, names: Map<number, string>): Promise<ControlView> {
  const events = await history(db, doc.id);
  const state = events.at(-1)?.state;
  const actions = flow ? await permissions(db, doc, flow, actor, events) : [];
  const responsible = state === 'correction' ? (names.get(doc.createdBy) ?? '原发起人') : state === 'review' ? '内控' : state === 'dispute' ? 'CFO' : '';
  return { actions, history: events.map(({ actorId: _id, ...r }) => r), responsible, paused: !!state && state !== 'cleared' };
}

async function record(tx: Tx, id: number, actor: Actor, input: Input) {
  const digest = hashRequest({ id, ...input });
  await lockOpKey(tx, input.clientKey);
  const [prior] = await tx`SELECT actor_id,request_hash FROM gf_control_events WHERE client_key=${input.clientKey}`;
  if (prior) {
    if (Number(prior.actorId) !== actor.id || prior.requestHash !== digest) throw conflict('IDEMPOTENCY_CONFLICT', '该编号已用于另一项处理');
    return;
  }
  await assertNotFenced(tx, input.clientKey, 'gf_act', erpOpAbandoned);
  if ((await tx`SELECT 1 FROM gf_flow_actions WHERE client_key=${input.clientKey} UNION ALL SELECT 1 FROM idempotency_keys WHERE key=${input.clientKey}`).length)
    throw conflict('IDEMPOTENCY_CONFLICT', '操作编号已使用');
  const doc = await loadDoc(tx, id, 'control');
  const flow = await latestFlow(tx, id, true);
  if (!flow || doc.version !== input.version || flow.id !== input.flowId || flow.currentLevel !== input.level) throw conflict('GF_MOVED', '原审批位置或异议已变化，请刷新');
  await tx`SELECT m.id FROM gf_role_members m JOIN staff s ON s.id=m.staff_id WHERE m.staff_id=${actor.id} AND m.revoked_at IS NULL ORDER BY m.id FOR SHARE OF m,s`;
  const events = await history(tx, id);
  if (!(await permissions(tx, doc, flow, actor, events)).includes(input.action)) throw forbidden('当前状态或授权不允许此操作，强制条件必须补正并由内控复核');
  const state = nextState[input.action];
  if (state === 'correction' && (!input.dueOn || input.dueOn < gfToday() || input.requirement.length < 2)) throw unprocessable('GF_CORRECTION', '请注明具体补正要求及不早于今天的截止日');
  if (state !== 'correction' && input.dueOn) throw unprocessable('GF_CORRECTION', '只有退回补正或附条件处理可设期限');
  if (input.action === 'verify' && events.at(-1)?.action !== 'supplement') throw conflict('GF_CORRECTION', '须先提交补正依据');
  const current = events.slice(events.map((e) => e.state).lastIndexOf('cleared') + 1);
  await tx`INSERT INTO gf_control_events(doc_id,flow_id,level,action,state,actor_id,reason,evidence,requirement,due_on,client_key,request_hash)
    VALUES(${id},${flow.id},${flow.currentLevel},${input.action},${state},${actor.id},${input.reason},${input.evidence},${input.requirement},${input.dueOn},${input.clientKey},${digest})`;
  await tx`INSERT INTO idempotency_keys(key,op_type,request_hash,ref_id,staff_id) VALUES(${input.clientKey},'gf_act',${digest},${id},${actor.id})`;
  if (state === 'cleared') {
    await resumeControl(tx, doc, flow, current[0]!.actorId, actor.id);
  } else if (state === 'terminated') {
    await tx`UPDATE gf_flows SET status='rejected',finished_at=now(),finished_by=${actor.id} WHERE id=${flow.id}`;
    await hooksOf(doc.docType).ended?.(tx, doc, 'rejected', actor);
  }
  await tx`UPDATE gf_docs SET version=version+1,updated_at=now() WHERE id=${id}`;
  await writeAudit(tx, {
    staffId: actor.id,
    action: 'gf_act',
    targetType: 'gf_doc',
    targetId: id,
    detail: { op: 'control', action: input.action, state, flowId: flow.id, level: input.level, clientKey: input.clientKey },
  });
  const members = await loadMembers(tx, doc.entityId, doc.departmentId);
  const recused = recusedOf({ initiatorId: doc.createdBy, subjectStaffId: doc.subjectStaffId, submittedBy: flow.submittedBy });
  const reviewers = state === 'dispute' ? members.cfo : state === 'review' ? members.internal_control : [];
  const targetIds = [...new Set([doc.createdBy, ...(reviewers ?? []).filter((i) => !recused.has(i) && !(state === 'dispute' && i === (current[0]?.actorId ?? actor.id)))])];
  await notify(tx, targetIds, {
    kind: 'approval_todo',
    title: `内控处理 · ${CONTROL_LABELS[input.action]}`,
    body: `${doc.bizNo} 第 ${input.level} 级 · ${CONTROL_STATES[state]}${input.dueOn ? ' · 截止 ' + input.dueOn : ''}`,
    link: `/oa/gov/${id}`,
    ref: { type: 'gf_doc', id },
  });
}
export function registerControl(app: FastifyInstance, deps: Deps, staffOnly: preHandlerAsyncHookHandler, detail: (d: Deps, a: Actor, id: number) => Promise<unknown>) {
  app.post('/api/gf/docs/:id/control', { preHandler: staffOnly }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(ControlInput, req.body);
    await withTx(deps.sql, async (tx) => {
      await record(tx, id, req.actor, input);
    });
    return detail(deps, req.actor, id);
  });
}
