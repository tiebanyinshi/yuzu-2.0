// 申购留货的人工处理（店主 2026-12-25 DA6、DA19，docs/DEPT_ASSETS.md 第 7 节）：怎么算留多少在 inventory/holds.ts，这里是
//   · 看：某样物料总仓有多少、留给了谁、每次怎么变的；
//   · 库管调给别的部门（写原因，被调的收到通知，少的转采购）、放掉备好没来领的；提单人说还要，重新排队；
//   · 每分钟：没算成的重算，备好几天没领的提醒一次；
//   · 提交前的测算（要不要审批、总仓有没有货）与单样的免审批天数。
// 加锁：操作编号的咨询锁（request_hold）→ 物料一行 → 留货。只读需求单、不锁它。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can } from '@shared/permissions';
import { formatQty } from '@shared/quantity';
import type { HoldBoard, HoldEntry, HoldEventView, RequestRoutePreview } from '@shared/request-route';
import { readSnapshot, type Db, type Tx } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps } from '../lib/context';
import { claimOp, saveErpOp } from '../lib/op-keys';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { eachIsolated } from '../lib/throttle';
import { setTxTimeouts } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { holdsToSettle, loadPurchaseRules, lockStock, notifyHoldCut, settleHolds, writeHoldEvent } from './inventory';
import { notify } from './oa';
import { requestLimits, routeOf } from './request-route';
import { resolveDepartment } from './requests';

interface Row {
  lineId: number;
  requestId: number;
  docNo: string;
  status: string;
  requesterId: number;
  requesterName: string;
  departmentId: number;
  departmentName: string;
  name: string;
  materialId: number;
  inventoryUnit: string;
  needMilli: number;
  heldMilli: number;
  packMilli: number;
  paused: 'released' | 'buy' | null;
  since: string | null;
  reminded: boolean;
}
const ROWS = (db: Db, where: ReturnType<Db>) => db<Row[]>`
  SELECT h.request_line_id AS line_id, h.request_id, r.doc_no, r.status, r.requester_id, s.display_name AS requester_name, r.department_id, d.name AS department_name,
         l.name, h.material_id, m.inventory_unit, h.need_milli, h.held_milli, h.pack_milli, h.paused, h.held_since AS since, h.reminded_at IS NOT NULL AS reminded
  FROM request_holds h JOIN purchase_request_lines l ON l.id = h.request_line_id JOIN purchase_requests r ON r.id = h.request_id
  JOIN departments d ON d.id = r.department_id JOIN staff s ON s.id = r.requester_id JOIN materials m ON m.id = h.material_id
  WHERE ${where} ORDER BY h.queue_no`;
const num = (r: Row): Row => ({
  ...r,
  lineId: Number(r.lineId),
  requestId: Number(r.requestId),
  requesterId: Number(r.requesterId),
  departmentId: Number(r.departmentId),
  materialId: Number(r.materialId),
  needMilli: Number(r.needMilli),
  heldMilli: Number(r.heldMilli),
  packMilli: Number(r.packMilli),
});

/** 一样物料：总仓多少、没留出去的多少、排队的各行、最近的变动 */
export async function holdBoard(db: Db, materialId: number): Promise<HoldBoard> {
  const [m] = await db<{ id: number; name: string; inventoryUnit: string; stockMilli: number }[]>`SELECT id, name, inventory_unit, stock_milli FROM materials WHERE id = ${materialId}`;
  if (!m) throw notFound('物料不存在');
  const rows = (await ROWS(db, db`h.material_id = ${materialId} AND h.need_milli > 0`)).map(num);
  const events = await db<HoldEventView[]>`
    SELECT e.id, e.kind, e.delta_milli, e.reason, e.created_at AS at, s.display_name AS actor_name, r.doc_no, d.name AS department_name
    FROM request_hold_events e LEFT JOIN staff s ON s.id = e.actor_id JOIN purchase_requests r ON r.id = e.request_id JOIN departments d ON d.id = r.department_id
    WHERE e.material_id = ${materialId} ORDER BY e.id DESC LIMIT 50`;
  return {
    materialId,
    name: m.name,
    inventoryUnit: m.inventoryUnit,
    stockMilli: Number(m.stockMilli),
    freeMilli: Number(m.stockMilli) - rows.reduce((s, r) => s + r.heldMilli, 0),
    lines: rows.map(({ requesterId: _r, status, ...r }): HoldEntry => ({ ...r, approved: status === 'approved' })),
    events: events.map((e) => ({ ...e, id: Number(e.id), deltaMilli: Number(e.deltaMilli) })),
  };
}

const clientKey = z.uuid('缺少操作编号，请刷新页面后重试');
const Reason = z.string('请写原因').trim().min(2, '请写原因（至少 2 个字）').max(200, '原因最多 200 个字');
const ActInput = z.discriminatedUnion('action', [
  /** 调给另一行申购 */
  z.object({ action: z.literal('move'), clientKey, toLineId: z.number().int().positive(), qtyMilli: z.number().int().positive('数量要大于 0'), reason: Reason }),
  /** 备好没来领，放掉 */
  z.object({ action: z.literal('release'), clientKey, reason: Reason }),
  /** 放掉以后部门又要：重新排队 */
  z.object({ action: z.literal('requeue'), clientKey }),
]);

const setHeld = (tx: Tx, lineId: number, held: number) => tx`
  UPDATE request_holds SET held_milli = ${held}, updated_at = now(), reminded_at = NULL,
         held_since = CASE WHEN ${held}::bigint = 0 THEN NULL WHEN ${held}::bigint > held_milli THEN now() ELSE held_since END
  WHERE request_line_id = ${lineId}`;

export async function actOnHold(deps: Deps, lineId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ materialId: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(ActInput, raw);
  const keeper = can(actor, 'inventory.operate') || can(actor, 'request.stock');
  const op = { key, type: 'request_hold', requestHash: hashRequest({ lineId, ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await claimOp(tx, op);
    if (done !== null) return { materialId: done, replayed: true };
    const [at] = await tx<{ materialId: number }[]>`SELECT material_id FROM request_holds WHERE request_line_id = ${lineId}`;
    if (!at) throw notFound('这一行没有留货');
    const materialId = Number(at.materialId);
    await lockStock(tx, [materialId]);
    // 锁住物料以后再读：这期间可能刚发走、刚被扣料减掉
    const [row0] = await ROWS(tx, tx`h.request_line_id = ${lineId}`);
    const from = num(row0!);
    if (from.needMilli === 0) throw conflict('HOLD_CLOSED', `「${from.name}」已经发齐或撤回了，请刷新`);
    let detail: Record<string, unknown> = {};
    if (input.action === 'requeue') {
      if (from.requesterId !== actor.id && !keeper) {
        const [me] = await tx<{ ok: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM staff WHERE id = ${actor.id} AND department_id = ${from.departmentId}) OR EXISTS (SELECT 1 FROM departments WHERE id = ${from.departmentId} AND head_id = ${actor.id}) AS ok`;
        if (!me!.ok) throw forbidden('只能替自己部门的申购重新排队');
      }
      if (from.paused !== 'released') throw conflict('HOLD_NOT_RELEASED', '这一行没有被放掉，不用重新排队');
      await tx`UPDATE request_holds SET paused = NULL, queue_no = nextval('request_hold_queue_seq'), updated_at = now() WHERE request_line_id = ${lineId}`;
      await writeHoldEvent(tx, { ...from, kind: 'requeue', deltaMilli: 0, afterMilli: 0, actorId: actor.id });
      await settleHolds(tx, [materialId], { cause: 'submit', actorId: actor.id, touched: [lineId] });
    } else {
      if (!keeper) throw forbidden('只有库管能调整留货');
      if (from.heldMilli <= 0) throw conflict('HOLD_EMPTY', `「${from.name}」现在没有留着的货，请刷新`);
      if (input.action === 'release') {
        // 几天没领、提醒过一次以后才能放掉；急着给别人用的走「调给别的部门」
        if (from.status !== 'approved' || !from.reminded) {
          const { holdRemindDays } = await loadPurchaseRules(tx);
          throw conflict('HOLD_NOT_DUE', `备好 ${holdRemindDays} 天没来领、系统提醒过以后才能放掉；急用请调给要用的部门`);
        }
        await setHeld(tx, lineId, 0);
        await tx`UPDATE request_holds SET paused = 'released' WHERE request_line_id = ${lineId}`;
        await writeHoldEvent(tx, { ...from, kind: 'release', deltaMilli: -from.heldMilli, afterMilli: 0, reason: input.reason, actorId: actor.id });
        await notify(tx, [from.requesterId], {
          kind: 'system',
          title: `申购 ${from.docNo} 留的「${from.name}」放掉了`,
          body: `一直没来领：${input.reason}。还要的话打开申购点「还要，重新排队」；不要了请终止。`,
          link: `/erp/requests?request=${from.requestId}`,
        });
        await settleHolds(tx, [materialId], { cause: 'free', actorId: actor.id });
      } else {
        const [to0] = await ROWS(tx, tx`h.request_line_id = ${input.toLineId} AND h.material_id = ${materialId}`);
        const to = to0 ? num(to0) : null;
        if (!to || to.lineId === from.lineId) throw unprocessable('HOLD_TARGET', '请选同一样东西的另一张申购');
        const gap = to.needMilli - to.heldMilli;
        if (gap <= 0) throw conflict('HOLD_TARGET', `${to.departmentName}的「${to.name}」已经留够了`);
        if (input.qtyMilli > Math.min(from.heldMilli, gap))
          throw unprocessable(
            'HOLD_TOO_MUCH',
            `最多能调 ${formatQty(Math.min(from.heldMilli, gap))} ${from.inventoryUnit}（${from.departmentName}留着 ${formatQty(from.heldMilli)}，${to.departmentName}还差 ${formatQty(gap)}）`,
          );
        for (const x of [from, to])
          if (x.packMilli > 1 && input.qtyMilli % x.packMilli !== 0)
            throw unprocessable('HOLD_PACK', `${x.departmentName}是按整包装申请的，请调 ${formatQty(x.packMilli)} ${x.inventoryUnit} 的整数倍`);
        await setHeld(tx, from.lineId, from.heldMilli - input.qtyMilli);
        await tx`UPDATE request_holds SET paused = NULL WHERE request_line_id = ${to.lineId}`;
        await setHeld(tx, to.lineId, to.heldMilli + input.qtyMilli);
        await writeHoldEvent(tx, {
          ...from,
          kind: 'move_out',
          deltaMilli: -input.qtyMilli,
          afterMilli: from.heldMilli - input.qtyMilli,
          reason: `调给${to.departmentName}（${to.docNo}）：${input.reason}`,
          actorId: actor.id,
        });
        await writeHoldEvent(tx, {
          ...to,
          kind: 'move_in',
          deltaMilli: input.qtyMilli,
          afterMilli: to.heldMilli + input.qtyMilli,
          reason: `从${from.departmentName}（${from.docNo}）调来：${input.reason}`,
          actorId: actor.id,
        });
        await notifyHoldCut(
          tx,
          [{ requesterId: from.requesterId, requestId: from.requestId, docNo: from.docNo, name: from.name, unit: from.inventoryUnit, cutMilli: input.qtyMilli }],
          `库管调给${to.departmentName}急用（${input.reason}）`,
        );
        detail = { toLineId: to.lineId, qtyMilli: input.qtyMilli };
      }
      detail = { ...detail, reason: input.reason };
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'request_hold',
      targetType: 'purchase_request',
      targetId: from.requestId,
      detail: { op: input.action, docNo: from.docNo, lineId, ...detail },
      ip,
    });
    await saveErpOp(tx, op, materialId);
    return { materialId, replayed: false };
  });
}

/** 每分钟：没算成的重算（一样物料一个事务）；备好货超过设定天数没领的，一张申购提醒一次 */
export async function sweepHolds(deps: Pick<Deps, 'sql'>, now: Date = new Date()): Promise<{ settled: number; reminded: number }> {
  const { sql } = deps;
  const todo = await holdsToSettle(sql);
  await eachIsolated(
    todo,
    ({ materialId, touched }) =>
      sql.begin(async (tx) => {
        await setTxTimeouts(tx);
        await settleHolds(tx, [materialId], { cause: 'stock', rethrow: true, touched });
      }),
    ({ materialId }) => `物料 ${materialId} 的留货`,
  );
  const { holdRemindDays } = await loadPurchaseRules(sql);
  const cutoff = new Date(now.getTime() - holdRemindDays * 86_400_000);
  const due = await sql<{ requestId: number; materialIds: number[] }[]>`
    SELECT h.request_id, array_agg(DISTINCT h.material_id) AS material_ids FROM request_holds h JOIN purchase_requests r ON r.id = h.request_id
    WHERE h.need_milli > 0 AND h.held_milli > 0 AND h.reminded_at IS NULL AND h.held_since <= ${cutoff} AND r.status = 'approved'
    GROUP BY h.request_id ORDER BY h.request_id LIMIT 200`;
  let reminded = 0;
  await eachIsolated(
    due,
    (d) =>
      sql.begin(async (tx) => {
        await setTxTimeouts(tx);
        await lockStock(tx, d.materialIds.map(Number));
        const rows = (await ROWS(tx, tx`h.request_id = ${d.requestId} AND h.held_milli > 0 AND h.reminded_at IS NULL AND h.held_since <= ${cutoff} AND r.status = 'approved'`)).map(num);
        if (!rows.length) return;
        await tx`UPDATE request_holds SET reminded_at = now() WHERE request_line_id IN ${tx(rows.map((r) => r.lineId))}`;
        const first = rows[0]!;
        await notify(tx, [first.requesterId], {
          kind: 'system',
          title: `申购 ${first.docNo} 的货备好 ${holdRemindDays} 天了，请来领`,
          body: `${rows
            .slice(0, 5)
            .map((r) => `${r.name} ${formatQty(r.heldMilli)} ${r.inventoryUnit}`)
            .join('、')}${rows.length > 5 ? '等' : ''}。再不领，库管可以放给别的部门；不要了请终止。`,
          link: `/erp/requests?request=${first.requestId}`,
        });
        reminded += 1;
      }),
    (d) => `申购 ${d.requestId} 的没领提醒`,
  );
  return { settled: todo.length, reminded };
}

const PreviewInput = z.object({
  departmentId: z.number().int().positive().nullable().default(null),
  lines: z
    .array(
      z.object({
        materialId: z.number().int().positive().nullable(),
        qtyMilli: z.number().int().positive().max(1_000_000_000),
        unit: z.string().trim().min(1).max(8),
        name: z.string().max(40).default(''),
      }),
    )
    .min(1)
    .max(50),
});
const FreeDaysInput = z.object({ days: z.number().int().min(1, '至少 1 天').max(365, '最多 365 天').nullable() });

export function registerRequestHoldRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const read = guardAny('inventory.read', 'inventory.operate', 'request.stock');
  app.get('/api/inventory/holds/materials/:id', { preHandler: read }, async (req) => readSnapshot(sql, (tx) => holdBoard(tx, parse(idParam, req.params).id)));
  // 重新排队是提单人、本部门的人做的，在函数里核对
  app.post('/api/inventory/holds/:id/act', { preHandler: guardAny('request.create', 'inventory.operate', 'request.stock') }, async (req) =>
    actOnHold(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip),
  );
  /** 提交前看：要不要审批、总仓有没有货。只读，不留货；提交时在锁里照同一份代码重算 */
  app.post('/api/erp/requests/route-preview', { preHandler: guardAny('request.create') }, async (req): Promise<RequestRoutePreview> => {
    const input = parse(PreviewInput, req.body);
    return readSnapshot(sql, async (tx) => {
      const deptId = await resolveDepartment(tx, req.actor, input.departmentId);
      const { items, regular } = await requestLimits(tx, deps.config.timezone, deptId, input.lines);
      const r = routeOf(items, regular, (await loadPurchaseRules(tx)).approvalFreeDays > 0);
      return req.actor.role === 'owner' && r.route === 'gmo' ? { items, route: 'auto', note: '店主提的，不用审批' } : { ...r, items };
    });
  });
  /** 单样的免审批天数：空 = 照采购规则 */
  app.put('/api/inventory/materials/:id/request-free-days', { preHandler: guardAny('purchase.rules') }, async (req) => {
    const id = parse(idParam, req.params).id;
    const { days } = parse(FreeDaysInput, req.body);
    return sql.begin(async (tx) => {
      const [m] = await tx<{ before: number | null }[]>`SELECT request_free_days AS before FROM materials WHERE id = ${id} FOR UPDATE`;
      if (!m) throw notFound('物料不存在');
      await tx`UPDATE materials SET request_free_days = ${days}, updated_at = now() WHERE id = ${id}`;
      await writeAudit(tx, { staffId: req.actor.id, action: 'request_hold', targetType: 'material', targetId: id, detail: { op: 'free_days', before: m.before, after: days }, ip: req.ip });
      return { materialId: id, days };
    });
  });
}
