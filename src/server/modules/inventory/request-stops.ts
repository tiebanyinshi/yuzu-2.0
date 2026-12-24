// 申请后终止（店主 2026-12-23，docs/DEPT_ITEMS.md 第 4 节，迁移 1085）：已通过审核的需求单，部门不要了的那几行。
//   · 申请：提单人、部门主管、采购；没下单时有确认权的人自己申请就直接终止。
//   · 确认：没下单由部门主管或采购审核；已下单由采购问过供应商以后确认。申请人和部门主管在确认前可以撤回。
//   · 终止这一行「还没到的全部」：需求行记少要多少，采购单行把少到的记进 stopped_milli（数量、金额照原来的不改）；
//     合并采购的只减自己那一份；采购单里没有要到的东西了，跟着关闭。
//   · 已经付过钱、报销过、开过票的，通知财务跟进退款。
// 锁：操作编号 → 采购单（id 升序）→ 需求单 → 需求行（id 升序）→ 终止记录 → 供应商链接。收货、关单、供应商回复也先锁采购单，转采购单先锁需求单；补发先锁需求行，见 lockAll。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can } from '@shared/permissions';
import { formatQty } from '@shared/quantity';
import type { RequestStatus } from '@shared/requests';
import type { RequestStop, RequestStopLine, RequestStopPlan, RequestStops, RequestStopStage, RequestStopStatus } from '@shared/request-stops';
import { readSnapshot, type Db, type Tx } from '../../db';
import { guardAny } from '../../auth/guard';
import { permissionHolders } from '../../auth/holders';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { findErpOp, saveErpOp } from '../../lib/erp-op';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { setTxTimeouts } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { notify } from '../oa';
import { stopFigures } from '../request-reissue';
import { isHeadOf, myContext, visible } from '../requests';
import { sourcingHolds } from './common';
import { closePoLocked, lockPo } from './purchasing';
import { settleRequestHolds } from './holds';

// ───────────────────────── 谁能做 ─────────────────────────

interface Head {
  id: number;
  docNo: string;
  status: RequestStatus;
  departmentId: number;
  departmentName: string;
  requesterId: number;
  deptHeadId: number | null;
  reviewRoute: string;
}
const HEAD = (db: Db) => db`
  SELECT r.id, r.doc_no, r.status, r.department_id, d.name AS department_name, r.requester_id, r.dept_head_id, r.review_route
  FROM purchase_requests r JOIN departments d ON d.id = r.department_id`;

interface Ability {
  /** 提单人、部门主管、采购：能申请 */
  request: boolean;
  /** 部门主管、店主 */
  head: boolean;
  /** 还没下单的能确认 */
  unordered: boolean;
  /** 已下单的能确认 */
  ordered: boolean;
}

async function abilityOf(db: Db, actor: Actor, r: Head): Promise<Ability | null> {
  const me = await myContext(db, actor);
  const buyer = can(actor, 'purchase.manage') || can(actor, 'inventory.approve');
  if (!visible(me, actor, r) && !buyer) return null;
  const head = isHeadOf(me, actor, r);
  return {
    request: r.requesterId === actor.id || head || me.canReview || buyer,
    head, // 不用审批的申购没有人确认过，提单人自己也能直接终止（DA71）
    unordered: head || me.canReview || (r.reviewRoute === 'auto' && r.requesterId === actor.id),
    ordered: buyer,
  };
}

// ───────────────────────── 现在终止会怎样 ─────────────────────────

interface LineRow {
  lineId: number;
  lineNo: number;
  name: string;
  unit: string;
  qtyMilli: number;
  poLineId: number | null;
  poId: number | null;
  poNo: string | null;
  poStatus: string | null;
  baseQtyMilli: number | null;
  stoppedMilli: number | null;
  inventoryUnit: string | null;
  receivedMilli: number;
  openReceipt: string | null;
  sourcingNo: string | null;
  othersWaiting: number;
  poOpenMilli: number;
  poReceipts: number;
}

const lineRows = (db: Db, requestId: number) => db<LineRow[]>`
  SELECT l.id AS line_id, l.line_no, l.name, l.unit, l.qty_milli, p.po_line_id, p.po_id, p.po_no, p.po_status, p.base_qty_milli, p.stopped_milli, p.inventory_unit,
         coalesce((SELECT sum(dl.qty_milli) FROM inv_doc_lines dl JOIN inv_docs dd ON dd.id = dl.doc_id
                   WHERE dl.po_line_id = p.po_line_id AND dd.doc_type = 'receipt' AND dd.status = 'confirmed'), 0)::bigint AS received_milli,
         (SELECT dd.doc_no FROM inv_doc_lines dl JOIN inv_docs dd ON dd.id = dl.doc_id
          WHERE dl.po_line_id = p.po_line_id AND dd.doc_type = 'receipt' AND dd.status IN ('draft', 'submitted', 'returned') ORDER BY dd.id LIMIT 1) AS open_receipt,
         (SELECT e.doc_no FROM sourcing_line_requests sr JOIN sourcing_lines sl ON sl.id = sr.sourcing_line_id JOIN sourcing_events e ON e.id = sl.event_id
          WHERE sr.request_line_id = l.id AND ${sourcingHolds(db)} ORDER BY e.id DESC LIMIT 1) AS sourcing_no,
         (SELECT count(*) FROM purchase_order_line_requests x WHERE x.po_line_id = p.po_line_id AND x.request_line_id <> l.id
            AND NOT EXISTS (SELECT 1 FROM request_line_stops st WHERE st.request_line_id = x.request_line_id AND st.status = 'approved'))::int AS others_waiting,
         -- 整张采购单还要到多少、有没有收过货（决定要不要跟着关单）
         coalesce((SELECT sum(pl.base_qty_milli - pl.stopped_milli) FROM purchase_order_lines pl WHERE pl.po_id = p.po_id), 0)::bigint AS po_open_milli,
         (SELECT count(*) FROM inv_docs dd WHERE dd.purchase_order_id = p.po_id AND dd.status <> 'cancelled')::int AS po_receipts
  FROM purchase_request_lines l
  LEFT JOIN LATERAL (
    SELECT pl.id AS po_line_id, po.id AS po_id, po.doc_no AS po_no, po.status AS po_status, pl.base_qty_milli, pl.stopped_milli, pl.inventory_unit
    FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id
    WHERE x.request_line_id = l.id AND po.status <> 'cancelled' ORDER BY pl.id LIMIT 1
  ) p ON true
  WHERE l.request_id = ${requestId} ORDER BY l.line_no`;

interface Outcome {
  stage: RequestStopStage;
  row: LineRow;
  plan: RequestStopPlan | null;
  /** 现在不能确认的原因（plan 为空时才有） */
  blocked: string | null;
  /** 现在不能申请的原因 */
  noRequest: string | null;
}

/** 一张需求单每一行现在终止会怎样：页面照着显示，确认时在锁里用同一份代码重算 */
async function outcomes(db: Db, requestId: number): Promise<Map<number, Outcome>> {
  const rows = await lineRows(db, requestId);
  const figures = await stopFigures(
    db,
    rows.map((r) => Number(r.lineId)),
  );
  const out = new Map<number, Outcome>();
  for (const row of rows) {
    const lineId = Number(row.lineId);
    const f = figures.get(lineId)!;
    const stage: RequestStopStage = row.poLineId === null ? 'unordered' : 'ordered';
    const no = (blocked: string, canRequest: boolean) => out.set(lineId, { stage, row, plan: null, blocked, noRequest: canRequest ? null : blocked });
    if (stage === 'unordered') {
      if (f.qtyMilli <= 0) no('已经全部从库存领用，不要的请用「退库」', false);
      else if (row.sourcingNo) no(`在询价单 ${row.sourcingNo} 里，请采购先撤销询价或去掉这一行`, true);
      else
        out.set(lineId, {
          stage,
          row,
          blocked: null,
          noRequest: null,
          plan: { stage, qtyMilli: f.qtyMilli, baseMilli: null, extraMilli: 0, inventoryUnit: null, po: null, closesPo: false, othersWaiting: 0 },
        });
      continue;
    }
    const po = { id: Number(row.poId), docNo: row.poNo! };
    if (row.poStatus === 'closed') {
      const closed = `采购单 ${po.docNo} 已经关闭，没到的不会再到，不用终止`;
      // 申请以后采购单才关闭的：照样能确认，只记需求行少要了多少，采购单不动
      const plan: RequestStopPlan = { stage, qtyMilli: f.qtyMilli, baseMilli: 0, extraMilli: 0, inventoryUnit: row.inventoryUnit, po, closesPo: false, othersWaiting: 0 };
      if (f.qtyMilli > 0) out.set(lineId, { stage, row, plan, blocked: null, noRequest: closed });
      else no(closed, false);
      continue;
    }
    if (row.poStatus !== 'approved') {
      no(`采购单 ${po.docNo} 还没确认，请采购先从那张单里去掉这一行，或确认以后再终止`, true);
      continue;
    }
    const left = Math.max(0, Number(row.baseQtyMilli) - Number(row.stoppedMilli) - Number(row.receivedMilli));
    if (left <= 0 || f.qtyMilli <= 0) no('已经到齐，不要的请用「退库」', false);
    else if (row.openReceipt) no(`收货单 ${row.openReceipt} 还没生效，请先处理完再确认终止`, true);
    else if (f.othersBaseMilli === null) no(`和别的部门合在 ${po.docNo} 的同一行里，单位换算不成一样，分不出各要多少；请采购改采购单`, true);
    else {
      const baseMilli = Math.max(0, left - f.othersBaseMilli);
      const extraMilli = f.openBaseMilli === null ? 0 : Math.max(0, baseMilli - f.openBaseMilli);
      out.set(lineId, {
        stage,
        row,
        blocked: null,
        noRequest: null,
        plan: {
          stage,
          qtyMilli: f.qtyMilli,
          baseMilli,
          extraMilli,
          inventoryUnit: row.inventoryUnit,
          po,
          closesPo: Number(row.poReceipts) === 0 && Number(row.poOpenMilli) - baseMilli <= 0,
          othersWaiting: Number(row.othersWaiting),
        },
      });
    }
  }
  return out;
}

interface StopRow {
  id: number;
  requestId: number;
  lineId: number;
  status: RequestStopStatus;
  reason: string;
  stage: RequestStopStage | null;
  qtyMilli: number | null;
  baseMilli: number | null;
  requestedBy: number;
  requestedByName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decideNote: string;
}
const stopRows = (db: Db, requestId: number) => db<StopRow[]>`
  SELECT st.id, st.request_id, st.request_line_id AS line_id, st.status, st.reason, st.stage, st.qty_milli, st.base_milli, st.requested_by, rq.display_name AS requested_by_name,
         st.requested_at, dc.display_name AS decided_by_name, st.decided_at, st.decide_note
  FROM request_line_stops st JOIN staff rq ON rq.id = st.requested_by LEFT JOIN staff dc ON dc.id = st.decided_by
  WHERE st.request_id = ${requestId} ORDER BY st.id DESC`;

const toStop = (s: StopRow): RequestStop => ({
  id: Number(s.id),
  lineId: Number(s.lineId),
  status: s.status,
  reason: s.reason,
  stage: s.stage,
  qtyMilli: s.qtyMilli === null ? null : Number(s.qtyMilli),
  baseMilli: s.baseMilli === null ? null : Number(s.baseMilli),
  requestedBy: { id: Number(s.requestedBy), name: s.requestedByName },
  requestedAt: s.requestedAt,
  decidedByName: s.decidedByName,
  decidedAt: s.decidedAt,
  decideNote: s.decideNote,
});

export async function getRequestStops(db: Db, actor: Actor, requestId: number): Promise<RequestStops> {
  const [r] = await db<Head[]>`${HEAD(db)} WHERE r.id = ${requestId}`;
  const me = r ? await abilityOf(db, actor, r) : null;
  if (!r || !me) throw notFound('需求单不存在');
  const plans = await outcomes(db, requestId);
  const stops = (await stopRows(db, requestId)).map(toStop);
  const lines = [...plans.values()].map((o): RequestStopLine => {
    const lineId = Number(o.row.lineId);
    const mine = stops.filter((s) => s.lineId === lineId);
    const live = mine.find((s) => s.status === 'pending' || s.status === 'approved') ?? null;
    const pending = live?.status === 'pending';
    return {
      lineId,
      lineNo: o.row.lineNo,
      name: o.row.name,
      unit: o.row.unit,
      qtyMilli: Number(o.row.qtyMilli),
      stop: live,
      past: mine.filter((s) => s !== live),
      plan: live?.status === 'approved' ? null : o.plan,
      blocked: live?.status === 'approved' ? null : pending ? o.blocked : o.noRequest,
      can: {
        request: r.status === 'approved' && !live && o.noRequest === null && me.request,
        direct: o.stage === 'unordered' && o.plan !== null && me.unordered,
        decide: pending && me[o.stage],
        withdraw: pending && (live.requestedBy.id === actor.id || me.head),
      },
    };
  });
  return { id: requestId, lines };
}

/** 等确认的终止有几条（ERP 导航的待办数字） */
export async function pendingStopCount(db: Db): Promise<number> {
  const [c] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM request_line_stops WHERE status = 'pending'`;
  return c!.n;
}

// ───────────────────────── 申请、同意、不同意、撤回 ─────────────────────────

const clientKey = z.uuid('缺少操作编号，请刷新页面后重试');
const ids = z.number().int().positive();
const CreateInput = z.object({
  clientKey,
  reason: z.string('请写终止原因').trim().min(2, '请写终止原因（至少 2 个字）').max(200, '终止原因最多 200 个字'),
  lineIds: z.array(ids).min(1, '请选要终止的物品').max(200),
});
const ActInput = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('approve'),
    clientKey,
    note: z.string().trim().max(200, '说明最多 200 个字').default(''),
    items: z
      .array(
        z.object({
          stopId: ids,
          /** 页面上看到的「采购单少到多少」：和现在的不一样就不办，请人重新看过 */
          expectedBaseMilli: z.number().int().min(0).nullable(),
          expectedQtyMilli: z.number().int().positive(),
          /** 多订的那部分照收，不一起终止 */
          keepExtra: z.boolean().default(false),
        }),
      )
      .min(1)
      .max(200),
  }),
  z.object({
    action: z.literal('decline'),
    clientKey,
    note: z.string('请写不同意的原因').trim().min(2, '请写不同意的原因（至少 2 个字）').max(200),
    items: z
      .array(z.object({ stopId: ids }))
      .min(1)
      .max(200),
  }),
  z.object({
    action: z.literal('withdraw'),
    clientKey,
    items: z
      .array(z.object({ stopId: ids }))
      .min(1)
      .max(200),
  }),
]);

const link = (requestId: number) => `/erp/requests?request=${requestId}`;
const poIdsOf = async (db: Db, requestId: number) =>
  (
    await db<{ id: number }[]>`
      SELECT DISTINCT po.id FROM purchase_request_lines l JOIN purchase_order_line_requests x ON x.request_line_id = l.id
      JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id
      WHERE l.request_id = ${requestId} AND po.status <> 'cancelled' ORDER BY po.id`
  ).map((p) => Number(p.id));

/**
 * 按次序锁住：关联的采购单 → 需求单 → 需求行 → 这张单的终止记录。锁住以后关联变了（刚好有人转单、撤单）就请人重来。
 * 需求单用 NO KEY UPDATE：补发是先锁需求行、再写引用需求单的来源记录（外键要 KEY SHARE），用 FOR UPDATE 会互相等
 */
async function lockAll(tx: Tx, requestId: number) {
  const before = await poIdsOf(tx, requestId);
  const pos = new Map<number, Awaited<ReturnType<typeof lockPo>>>();
  for (const id of before) pos.set(id, await lockPo(tx, id));
  await tx`SELECT id FROM purchase_requests WHERE id = ${requestId} FOR NO KEY UPDATE`;
  await tx`SELECT id FROM purchase_request_lines WHERE request_id = ${requestId} ORDER BY id FOR UPDATE`;
  await tx`SELECT id FROM request_line_stops WHERE request_id = ${requestId} ORDER BY id FOR UPDATE`;
  if ((await poIdsOf(tx, requestId)).join() !== before.join()) throw conflict('STOP_CHANGED', '这张需求单的采购单刚变过，请刷新后再操作');
  const [r] = await tx<Head[]>`${HEAD(tx)} WHERE r.id = ${requestId}`;
  return { r, pos };
}

/** 这张采购单可能已经花出去钱的依据；没有返回空 */
async function paidTraces(tx: Tx, poId: number, poLineId: number): Promise<string[]> {
  const [t] = await tx<{ claimed: boolean; self: boolean; petty: boolean; invoiced: boolean; contract: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM expense_claims c WHERE c.status IN ('submitted', 'returned', 'confirmed') AND c.purchase_order_id = po.id
                     AND (NOT EXISTS (SELECT 1 FROM expense_claim_lines cl WHERE cl.claim_id = c.id)
                          OR EXISTS (SELECT 1 FROM expense_claim_lines cl WHERE cl.claim_id = c.id AND cl.po_line_id = ${poLineId}))) AS claimed,
           po.purchase_method = 'self' AS self,
           EXISTS (SELECT 1 FROM petty_uses u WHERE u.purchase_order_id = po.id AND u.status = 'active') AS petty,
           EXISTS (SELECT 1 FROM supplier_invoice_lines il JOIN supplier_invoices i ON i.id = il.invoice_id WHERE il.purchase_order_id = po.id AND i.status = 'valid') AS invoiced,
           EXISTS (SELECT 1 FROM payment_requests q JOIN contract_payouts o ON o.payment_request_id = q.id WHERE q.contract_id = po.contract_id AND o.status = 'confirmed') AS contract
    FROM purchase_orders po WHERE po.id = ${poId}`;
  if (!t) return [];
  return [t.claimed && '已经报销', t.self && '部门自购', t.petty && '用过备用金', t.invoiced && '已经登记发票', t.contract && '挂的合同付过款'].filter((x): x is string => !!x);
}

const lineText = (o: Outcome, qtyMilli: number) => `「${o.row.name}」${formatQty(qtyMilli)} ${o.row.unit}`;

/** 终止一行（锁都拿到了）：记下少要多少、采购单行少到多少，没有要到的东西了就关采购单 */
async function apply(tx: Tx, stopId: number, o: Outcome, keepExtra: boolean, note: string, reason: string, r: Head, pos: Awaited<ReturnType<typeof lockAll>>['pos'], actor: Actor) {
  const p = o.plan!;
  const base = p.baseMilli === null ? null : p.baseMilli - (keepExtra ? p.extraMilli : 0);
  await tx`
    UPDATE request_line_stops SET status = 'approved', stage = ${p.stage}, qty_milli = ${p.qtyMilli}, base_milli = ${base}, po_line_id = ${o.row.poLineId},
           decided_by = ${actor.id}, decided_at = now(), decide_note = ${note} WHERE id = ${stopId}`;
  if (!p.po || base === null) return;
  if (base > 0) {
    await tx`UPDATE purchase_order_lines SET stopped_milli = stopped_milli + ${base} WHERE id = ${o.row.poLineId}`;
    // 发给供应商的链接里存着原来的数量与金额：与改版一样都作废，要的话重新发（锁顺序同供应商回复：采购单 → 链接）
    await tx`UPDATE supplier_links SET voided_by = ${actor.id}, voided_at = now() WHERE purchase_order_id = ${p.po.id} AND voided_at IS NULL`;
    if (p.closesPo && Number(o.row.poOpenMilli) - base <= 0) {
      await closePoLocked(tx, pos.get(p.po.id)!, `部门终止：${r.docNo} ${reason}`.slice(0, 200), 'demand_cancelled', actor);
    } else await tx`UPDATE purchase_orders SET updated_at = now() WHERE id = ${p.po.id}`;
  }
  const traces = await paidTraces(tx, p.po.id, Number(o.row.poLineId));
  if (!traces.length) return;
  const finance = new Set([...(await permissionHolders(tx, 'expense.manage', { storeId: currentStoreId() })), ...(await permissionHolders(tx, 'payable.manage', { storeId: currentStoreId() }))]);
  finance.delete(actor.id);
  await notify(tx, [...finance], {
    kind: 'system',
    title: `采购单 ${p.po.docNo} 有东西终止，请跟进退款`,
    body: `${r.departmentName}不要${lineText(o, p.qtyMilli)}了（${r.docNo}）。这张采购单${traces.join('、')}，请和采购核对要不要退钱、冲报销。`,
    link: `/purchasing?po=${p.po.id}`,
    ref: { type: 'request_stop', id: stopId },
  });
}

export async function createRequestStops(deps: Deps, requestId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(CreateInput, raw);
  const lineIds = [...new Set(input.lineIds)].sort((a, b) => a - b);
  const op = { key, type: 'request_stop', requestHash: hashRequest({ op: 'request_stop_create', requestId, reason: input.reason, lineIds }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await findErpOp(tx, op);
    if (done !== null) return { id: done, replayed: true };
    const { r, pos } = await lockAll(tx, requestId);
    const me = r ? await abilityOf(tx, actor, r) : null;
    if (!r || !me) throw notFound('需求单不存在');
    if (!me.request) throw forbidden('只有提单人、部门主管或采购能申请终止');
    if (r.status !== 'approved') throw conflict('INVALID_STATE', '只有已通过审核的需求单用「终止」；还没通过的请撤回');
    const live = new Set((await stopRows(tx, requestId)).filter((s) => s.status === 'pending' || s.status === 'approved').map((s) => Number(s.lineId)));
    const waiting = { unordered: [] as string[], ordered: [] as string[] };
    let direct = 0;
    let firstId = 0;
    for (const lineId of lineIds) {
      // 直接终止会改同一张单里别的行的数，逐行重算
      const o = (await outcomes(tx, requestId)).get(lineId);
      if (!o) throw unprocessable('REQUEST_LINE_NOT_FOUND', '需求单的行不存在，请刷新后重试');
      if (live.has(lineId)) throw conflict('STOP_EXISTS', `「${o.row.name}」已经申请过终止，请刷新`);
      if (o.noRequest !== null) throw conflict('STOP_NOT_ALLOWED', `「${o.row.name}」${o.noRequest}`);
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO request_line_stops (request_id, request_line_id, reason, requested_by) VALUES (${requestId}, ${lineId}, ${input.reason}, ${actor.id}) RETURNING id`;
      firstId ||= Number(row!.id);
      if (o.stage === 'unordered' && o.plan && me.unordered) {
        await apply(tx, Number(row!.id), o, false, '', input.reason, r, pos, actor);
        direct += 1;
      } else waiting[o.stage === 'unordered' && !o.row.sourcingNo ? 'unordered' : 'ordered'].push(lineText(o, Number(o.row.qtyMilli)));
    }
    // 终止了的不再留货，放出来先补给后面排队的
    if (direct > 0) await settleRequestHolds(tx, requestId, { cause: 'free', actorId: actor.id });
    const ask = async (people: number[], what: string[]) =>
      notify(
        tx,
        people.filter((p) => p !== actor.id),
        {
          kind: 'system',
          title: `${r.departmentName}申请终止 ${what.length} 样，待确认`,
          body: `${r.docNo}：${what.slice(0, 5).join('、')}${what.length > 5 ? '等' : ''}。原因：${input.reason}。`,
          link: link(requestId),
          ref: { type: 'request_stop', id: firstId },
        },
      );
    if (waiting.unordered.length) {
      const heads = await tx<{ id: number }[]>`
        SELECT s.id FROM staff s WHERE s.active AND s.id IN (SELECT head_id FROM departments WHERE id = ${r.departmentId} UNION SELECT ${r.deptHeadId}::bigint)`;
      await ask(heads.length ? heads.map((h) => Number(h.id)) : await permissionHolders(tx, 'request.review', { storeId: currentStoreId() }), waiting.unordered);
    }
    if (waiting.ordered.length) await ask(await permissionHolders(tx, 'purchase.manage', { storeId: currentStoreId() }), waiting.ordered);
    // 别人（主管、采购）直接终止的，告诉提单人
    if (direct > 0 && r.requesterId !== actor.id) {
      await notify(tx, [r.requesterId], {
        kind: 'system',
        title: `需求单 ${r.docNo} 终止了 ${direct} 样`,
        body: `原因：${input.reason}。`,
        link: link(requestId),
        ref: { type: 'request_stop', id: firstId },
      });
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'request_stop',
      targetType: 'purchase_request',
      targetId: requestId,
      detail: { op: 'create', docNo: r.docNo, lineIds, direct, reason: input.reason },
      ip,
    });
    await saveErpOp(tx, op, requestId);
    return { id: requestId, replayed: false };
  });
}

export async function actRequestStops(deps: Deps, requestId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(ActInput, raw);
  if (new Set(input.items.map((i) => i.stopId)).size !== input.items.length) throw badRequest('同一条终止申请只能出现一次');
  const op = { key, type: 'request_stop', requestHash: hashRequest({ op: 'request_stop_act', requestId, ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await findErpOp(tx, op);
    if (done !== null) return { id: done, replayed: true };
    const { r, pos } = await lockAll(tx, requestId);
    const me = r ? await abilityOf(tx, actor, r) : null;
    if (!r || !me) throw notFound('需求单不存在');
    const stops = new Map((await stopRows(tx, requestId)).map((s) => [Number(s.id), s]));
    const seen = await outcomes(tx, requestId);
    const picked = [...input.items]
      .sort((a, b) => a.stopId - b.stopId)
      .map((item) => {
        const s = stops.get(item.stopId);
        if (!s) throw notFound('终止申请不存在，请刷新');
        return { item, s, o: seen.get(Number(s.lineId))! };
      });
    // 先核对谁能办，再看状态、数字
    for (const { s, o } of picked) {
      if (input.action === 'withdraw' ? Number(s.requestedBy) !== actor.id && !me.head : !me[o.stage]) {
        throw forbidden(input.action === 'withdraw' ? '只有申请人或部门主管能撤回' : o.stage === 'ordered' ? '已经下单的由采购确认' : '还没下单的由部门主管或采购审核确认');
      }
      if (s.status !== 'pending') throw conflict('INVALID_STATE', `「${o.row.name}」的终止申请已经处理过，请刷新`);
    }
    if (input.action === 'approve') {
      const items = new Map(input.items.map((i) => [i.stopId, i]));
      for (const { s, o } of picked) {
        const i = items.get(Number(s.id))!;
        if (!o.plan) throw conflict('STOP_BLOCKED', `「${o.row.name}」${o.blocked}`);
        if (o.plan.baseMilli !== i.expectedBaseMilli || o.plan.qtyMilli !== i.expectedQtyMilli) throw conflict('STOP_CHANGED', `「${o.row.name}」的到货或采购刚变过，请核对新的数量再确认`);
      }
      for (const { s, o } of picked) {
        // 前一行终止以后数会变（同一行采购单里的两行需求），逐行按最新的算
        const now = picked.length === 1 ? o : (await outcomes(tx, requestId)).get(Number(s.lineId))!;
        if (!now.plan) throw conflict('STOP_BLOCKED', `「${now.row.name}」${now.blocked}`);
        await apply(tx, Number(s.id), now, items.get(Number(s.id))!.keepExtra, input.note, s.reason, r, pos, actor);
      }
      await settleRequestHolds(tx, requestId, { cause: 'free', actorId: actor.id });
    } else {
      for (const { s } of picked) {
        await tx`
          UPDATE request_line_stops SET status = ${input.action === 'decline' ? 'declined' : 'withdrawn'}, decided_by = ${actor.id}, decided_at = now(),
                 decide_note = ${input.action === 'decline' ? input.note : ''} WHERE id = ${Number(s.id)}`;
      }
    }
    if (input.action !== 'withdraw') {
      const names = picked.map((p) => `「${p.o.row.name}」`);
      const what = `${names.slice(0, 5).join('、')}${names.length > 5 ? '等' : ''}`;
      const people = new Set([...picked.map((p) => Number(p.s.requestedBy)), r.requesterId]);
      people.delete(actor.id);
      await notify(tx, [...people], {
        kind: 'system',
        title: input.action === 'approve' ? `需求单 ${r.docNo} 终止了 ${picked.length} 样` : `需求单 ${r.docNo} 没同意终止`,
        body: input.action === 'approve' ? `${what}还没到的不再到了。${input.note}` : `${what}照常采购。原因：${input.note}`,
        link: link(requestId),
        ref: { type: 'request_stop', id: Number(picked[0]!.s.id) },
      });
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'request_stop',
      targetType: 'purchase_request',
      targetId: requestId,
      detail: { op: input.action, docNo: r.docNo, stopIds: picked.map((p) => Number(p.s.id)) },
      ip,
    });
    await saveErpOp(tx, op, requestId);
    return { id: requestId, replayed: false };
  });
}

export function registerRequestStopRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 谁能看、能办按需求单逐张核对，这里先拦掉和采购需求无关的岗位
  const anyone = guardAny('request.create', 'request.review', 'request.stock', 'purchase.manage', 'inventory.approve');
  const idOf = (req: { params: unknown }) => parse(idParam, req.params).id;
  // 写成以后回读：这期间本人被调了部门、看不到这张单了，也不能回 404（页面会当成没写成）
  const afterWrite = async (actor: Actor, id: number): Promise<RequestStops | { id: number }> => {
    try {
      return await getRequestStops(sql, actor, id);
    } catch (e) {
      if (e instanceof AppError && e.status === 404) return { id };
      throw e;
    }
  };
  app.get('/api/erp/requests/:id/stops', { preHandler: anyone }, async (req) => readSnapshot(sql, (tx) => getRequestStops(tx, req.actor, idOf(req))));
  app.post('/api/erp/requests/:id/stops', { preHandler: anyone }, async (req, reply) => {
    const r = await createRequestStops(deps, idOf(req), req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return { stops: await afterWrite(req.actor, r.id), replayed: r.replayed };
  });
  app.post('/api/erp/requests/:id/stops/act', { preHandler: anyone }, async (req) => {
    const r = await actRequestStops(deps, idOf(req), req.body, req.actor, req.ip);
    return { stops: await afterWrite(req.actor, r.id), replayed: r.replayed };
  });
}
