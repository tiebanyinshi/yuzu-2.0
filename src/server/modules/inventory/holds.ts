// 申购先提交先留货（店主 2026-12-25 DA6，docs/DEPT_ASSETS.md 第 7 节，迁移 1117）。
//   · 一行申购一条 request_holds：排第几个（queue_no）、还差多少（need）、现在留着多少（held）。总仓结存仍是一个数，留货只是在它上面划出一块；
//   · 只有一个地方改它：settleHolds。提交、撤回、发货、收货、扣料、冲销……做完自己的事以后都调它，按这一刻的事实重算：
//       ① 每一行还差多少照需求单、领料单、终止记录现算，留着的不超过还差的；
//       ② 留出去的加起来比结存多（扣料、报损、盘亏把货用掉了）：从最后提交的往前减，并通知那个部门；
//       ③ 结存里还有没留出去的：从最先提交的往后补。
//   · 同一秒提交的两张单靠物料一行的锁排先后：锁住以后才取排队号，后拿到锁的看到的是前一张留过以后的数。
//   · 自动扣料、出品、结账不能因为留货失败：非 strict 的结算放在保存点里，出错只记日志，每分钟的 sweepHolds 会补上。
// 加锁：调用方已经锁住的单据（采购单、需求单、需求行……）→ 物料（按 id 升序）→ request_holds。锁住物料以后不再去锁任何需求单
// （读需求单不加锁；变动记录不建外键，见 1117 的注释），所以没有「先物料、后需求单」的路径。

import { formatQty } from '@shared/quantity';
import type { HoldEventKind } from '@shared/request-route';
import type { Db, Tx } from '../../db';
import { conflict } from '../../lib/errors';
import { notify } from '../oa';
import { requestLineIssuedSql, requestLineStoppedSql } from './common';
import { loadPurchaseRules } from './purchase-rules';

/** 需求行 l 现在留着多少（需求行的单位，往下取整） */
export const requestLineHeldSql = (db: Db) => db`coalesce((SELECT CASE WHEN hl.pack_milli = 1 THEN hl.held_milli ELSE hl.held_milli * 1000 / hl.pack_milli END
  FROM request_holds hl WHERE hl.request_line_id = l.id), 0)::bigint`;
/** 需求行 l 备好没来领、库管放掉了：还等着部门说要不要，不转采购 */
export const requestLineReleasedSql = (db: Db) => db`EXISTS (SELECT 1 FROM request_holds hp WHERE hp.request_line_id = l.id AND hp.paused = 'released' AND hp.need_milli > 0)`;
/** 物料 m 留给别人的合计（不算需求行 l 自己的） */
export const heldByOthersSql = (db: Db) => db`coalesce((SELECT sum(ho.held_milli) FROM request_holds ho
  WHERE ho.material_id = m.id AND ho.need_milli > 0 AND ho.request_line_id <> l.id), 0)::bigint`;
/** 物料 m 一共留出去多少 */
export const heldTotalSql = (db: Db) => db`coalesce((SELECT sum(ha.held_milli) FROM request_holds ha WHERE ha.material_id = m.id AND ha.need_milli > 0), 0)::bigint`;

export interface HoldLine {
  lineId: number;
  requestId: number;
  queueNo: number;
  needMilli: number;
  heldMilli: number;
  packMilli: number;
  paused: 'released' | 'buy' | null;
}

export interface HoldPlan {
  /** 每一行结算以后留多少 */
  held: Map<number, number>;
  /** 因为结存不够被减掉的（行 → 减了多少），从最后提交的往前 */
  shrunk: Map<number, number>;
}

const wholePacks = (milli: number, pack: number) => Math.floor(milli / pack) * pack;

/**
 * 算每一行该留多少（纯函数）：先把超过还差数量的放掉，再看够不够——不够从后往前减，有多的从前往后补。
 * 按箱申请的整箱留：剩下的不够一箱就不留，这一行照旧等着。keep 是这次发货的那张单：同样要减时最后才减它。
 */
export function planHolds(stockMilli: number, lines: readonly HoldLine[], keepRequestId: number | null = null): HoldPlan {
  const held = new Map<number, number>();
  const shrunk = new Map<number, number>();
  const sorted = [...lines].sort((a, b) => a.queueNo - b.queueNo);
  for (const l of sorted) held.set(l.lineId, l.paused ? 0 : Math.min(l.heldMilli, l.needMilli));
  let over = [...held.values()].reduce((s, x) => s + x, 0) - Math.max(0, stockMilli);
  const fromLast = [...sorted].reverse();
  for (const l of [...fromLast.filter((x) => x.requestId !== keepRequestId), ...fromLast.filter((x) => x.requestId === keepRequestId)]) {
    if (over <= 0) break;
    const now = held.get(l.lineId)!;
    if (now <= 0) continue;
    const next = wholePacks(Math.max(0, now - over), l.packMilli);
    held.set(l.lineId, next);
    shrunk.set(l.lineId, now - next);
    over -= now - next;
  }
  let free = -over;
  for (const l of sorted) {
    if (free <= 0) break;
    // 刚被减过的不在同一次里补回去（整箱留多减出来的零头给后面能用的）
    if (l.paused || shrunk.has(l.lineId)) continue;
    const now = held.get(l.lineId)!;
    const gap = l.needMilli - now;
    if (gap <= 0) continue;
    const give = free >= gap ? gap : wholePacks(free, l.packMilli);
    if (give <= 0) continue;
    held.set(l.lineId, now + give);
    free -= give;
  }
  return { held, shrunk };
}

interface HoldRow extends HoldLine {
  materialId: number;
  oldNeedMilli: number;
  docNo: string;
  requesterId: number;
  departmentName: string;
  name: string;
  inventoryUnit: string;
}

/** 锁住这几样物料（按 id 升序），返回总仓结存 */
export async function lockStock(tx: Tx, materialIds: readonly number[]): Promise<Map<number, number>> {
  const ids = [...new Set(materialIds)].sort((a, b) => a - b);
  if (!ids.length) return new Map();
  const rows = await tx<{ id: number; stockMilli: number }[]>`SELECT id, stock_milli FROM materials WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
  return new Map(rows.map((r) => [Number(r.id), Number(r.stockMilli)]));
}

/** 这几样物料上还没了结的留货，按这一刻的需求单、领料单、终止记录重算还差多少；touched 是刚动过、可能重新要货的行 */
async function loadHolds(tx: Db, materialIds: number[], touched: number[], enabled: boolean): Promise<HoldRow[]> {
  const rows = await tx<(Omit<HoldRow, 'needMilli' | 'packMilli'> & { oldPackMilli: number; leftMilli: number; unit: string; purchaseUnit: string; factorMilli: number })[]>`
    SELECT h.request_line_id AS line_id, h.request_id, h.material_id, h.queue_no, h.need_milli AS old_need_milli, h.held_milli, h.pack_milli AS old_pack_milli, h.paused,
           r.doc_no, r.requester_id, d.name AS department_name, l.name, l.unit,
           CASE WHEN r.status IN ('submitted', 'approved') THEN greatest(0, l.qty_milli - ${requestLineStoppedSql(tx)} - ${requestLineIssuedSql(tx)}) ELSE 0 END AS left_milli,
           m.inventory_unit, coalesce(op.purchase_unit, m.purchase_unit) AS purchase_unit, coalesce(op.factor_milli, m.purchase_factor_milli) AS factor_milli
    FROM request_holds h JOIN purchase_request_lines l ON l.id = h.request_line_id JOIN purchase_requests r ON r.id = h.request_id
    JOIN departments d ON d.id = r.department_id JOIN materials m ON m.id = h.material_id
    -- 下了单的照采购单行上存的装箱数换算，与物料发配记录同一个口径
    LEFT JOIN LATERAL (
      SELECT pl.purchase_unit, pl.factor_milli FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id
      JOIN purchase_orders po ON po.id = pl.po_id
      WHERE x.request_line_id = l.id AND po.status <> 'cancelled' AND pl.material_id = h.material_id ORDER BY pl.id LIMIT 1
    ) op ON true
    WHERE h.material_id IN ${tx(materialIds)} AND (h.need_milli > 0 ${touched.length ? tx`OR h.request_line_id IN ${tx(touched)}` : tx``})
    ORDER BY h.material_id, h.queue_no`;
  return rows.map((r) => {
    const left = enabled ? Number(r.leftMilli) : 0;
    const factor = Number(r.factorMilli);
    const byPack = r.unit !== r.inventoryUnit;
    const usable = !byPack || (r.unit === r.purchaseUnit && factor > 0);
    return {
      lineId: Number(r.lineId),
      requestId: Number(r.requestId),
      materialId: Number(r.materialId),
      queueNo: Number(r.queueNo),
      oldNeedMilli: Number(r.oldNeedMilli),
      heldMilli: Number(r.heldMilli),
      paused: r.paused,
      docNo: r.docNo,
      requesterId: Number(r.requesterId),
      departmentName: r.departmentName,
      name: r.name,
      inventoryUnit: r.inventoryUnit,
      needMilli: !usable ? 0 : byPack ? Number((BigInt(left) * BigInt(factor) + 999n) / 1000n) : left,
      packMilli: byPack && usable ? factor : 1,
    };
  });
}

export async function writeHoldEvent(
  tx: Tx,
  e: { lineId: number; requestId: number; materialId: number; kind: HoldEventKind; deltaMilli: number; afterMilli: number; reason?: string; actorId?: number | null },
) {
  await tx`
    INSERT INTO request_hold_events (request_line_id, request_id, material_id, kind, delta_milli, held_after_milli, reason, actor_id)
    VALUES (${e.lineId}, ${e.requestId}, ${e.materialId}, ${e.kind}, ${e.deltaMilli}, ${e.afterMilli}, ${(e.reason ?? '').slice(0, 200)}, ${e.actorId ?? null})`;
}

/** 告诉部门：给他们留的货少了多少、为什么 */
export async function notifyHoldCut(tx: Tx, cuts: { requesterId: number; requestId: number; docNo: string; name: string; unit: string; cutMilli: number }[], why: string) {
  const byRequest = new Map<number, typeof cuts>();
  for (const c of cuts) byRequest.set(c.requestId, [...(byRequest.get(c.requestId) ?? []), c]);
  for (const list of byRequest.values()) {
    const first = list[0]!;
    await notify(tx, [first.requesterId], {
      kind: 'system',
      title: `申购 ${first.docNo} 留的货少了`,
      body: `${list.map((c) => `「${c.name}」少留 ${formatQty(c.cutMilli)} ${c.unit}`).join('、')}。原因：${why}。少的部分转采购，到货按提交先后补给你们。`,
      link: `/erp/requests?request=${first.requestId}`,
    });
  }
}

export interface SettleOptions {
  /** 为什么重算：submit 刚提交；issue 刚发了货；free 单子撤回、退回、终止；stock 总仓的货变了 */
  cause: 'submit' | 'issue' | 'free' | 'stock';
  actorId?: number | null;
  /** 留给别人的货不够了就拒绝（库管自己开领料单、发货）；写了 takeReason 的照办，并记原因、通知 */
  strict?: boolean;
  takeReason?: string;
  /** 每分钟的补算自己一个事务：出错照抛，由任务记下来 */
  rethrow?: boolean;
  /** 刚动过的需求行：已经发齐的又冲销了、退回的又重新提交，也要重新看 */
  touched?: number[];
  /** 正在发货的那张单：不够时先减别人的（要写原因），最后才减它自己的 */
  keepRequestId?: number | null;
}

const STOCK_REASON = '总仓的货被扣料、报损或盘点用掉了';

async function settle(tx: Tx, materialIds: number[], o: SettleOptions): Promise<void> {
  const stock = await lockStock(tx, materialIds);
  const ids = [...stock.keys()];
  if (!ids.length) return;
  const rows = await loadHolds(tx, ids, o.touched ?? [], (await loadPurchaseRules(tx)).stockHoldEnabled);
  if (!rows.length) return;
  const cuts: { row: HoldRow; cutMilli: number }[] = [];
  const plans = ids.map((id) => {
    const lines = rows.filter((r) => r.materialId === id);
    const plan = planHolds(stock.get(id)!, lines, o.keepRequestId ?? null);
    for (const l of lines) if (plan.shrunk.has(l.lineId)) cuts.push({ row: l, cutMilli: plan.shrunk.get(l.lineId)! });
    return { lines, plan };
  });
  const others = cuts.filter((c) => c.row.requestId !== o.keepRequestId);
  if (o.strict && !o.takeReason && others.length) {
    const who = others.map((c) => `${c.row.departmentName}（${c.row.docNo}）的「${c.row.name}」${formatQty(c.cutMilli)} ${c.row.inventoryUnit}`);
    throw conflict('HOLD_TAKEN', `这样会用掉留给 ${who.slice(0, 3).join('、')}${who.length > 3 ? '等' : ''} 的货。确实急用的，写明原因再发，系统会通知对方`, {
      holds: others.map((c) => ({
        lineId: c.row.lineId,
        requestId: c.row.requestId,
        docNo: c.row.docNo,
        departmentName: c.row.departmentName,
        name: c.row.name,
        qtyMilli: c.cutMilli,
        unit: c.row.inventoryUnit,
      })),
    });
  }
  for (const { lines, plan } of plans) {
    for (const l of lines) {
      const after = plan.held.get(l.lineId)!;
      const shrunk = plan.shrunk.get(l.lineId) ?? 0;
      const afterCap = after + shrunk;
      if (afterCap < l.heldMilli) {
        await writeHoldEvent(tx, { ...l, kind: o.cause === 'issue' ? 'issue' : 'free', deltaMilli: afterCap - l.heldMilli, afterMilli: afterCap, actorId: o.actorId });
      }
      if (shrunk > 0) {
        await writeHoldEvent(tx, {
          ...l,
          kind: o.takeReason ? 'move_out' : 'shrink',
          deltaMilli: -shrunk,
          afterMilli: after,
          reason: o.takeReason ?? STOCK_REASON,
          actorId: o.actorId,
        });
      }
      if (afterCap > l.heldMilli) {
        const kind = o.cause === 'submit' && o.touched?.includes(l.lineId) ? 'take' : 'refill';
        await writeHoldEvent(tx, { ...l, kind, deltaMilli: afterCap - l.heldMilli, afterMilli: after, actorId: o.actorId });
      }
      if (after === l.heldMilli && l.needMilli === l.oldNeedMilli) continue;
      await tx`
        UPDATE request_holds SET need_milli = ${l.needMilli}, held_milli = ${after}, pack_milli = ${l.packMilli}, updated_at = now(),
               held_since = CASE WHEN ${after}::bigint = 0 THEN NULL WHEN ${after}::bigint > held_milli THEN now() ELSE held_since END,
               reminded_at = CASE WHEN ${after}::bigint = 0 OR ${after}::bigint > held_milli THEN NULL ELSE reminded_at END
        WHERE request_line_id = ${l.lineId}`;
    }
  }
  if (cuts.length) {
    await notifyHoldCut(
      tx,
      cuts.map((c) => ({ requesterId: c.row.requesterId, requestId: c.row.requestId, docNo: c.row.docNo, name: c.row.name, unit: c.row.inventoryUnit, cutMilli: c.cutMilli })),
      o.takeReason ? `库管调给别的部门急用（${o.takeReason}）` : STOCK_REASON,
    );
  }
}

/**
 * 按这一刻的事实重算这几样物料的留货。调用方的事已经在同一个事务里写完（单据状态、结存、发配记录）。
 * 没有人排队的物料直接返回，不加锁、不多查。非 strict 的不会让调用方失败。
 */
export async function settleHolds(tx: Tx, materialIds: readonly number[], o: SettleOptions): Promise<void> {
  const ids = [...new Set(materialIds.map(Number))].sort((a, b) => a - b);
  if (!ids.length) return;
  if (!o.touched?.length) {
    const [any] = await tx<{ n: number }[]>`SELECT 1 AS n FROM request_holds WHERE material_id IN ${tx(ids)} AND need_milli > 0 LIMIT 1`;
    if (!any) return;
  }
  if (o.strict || o.rethrow) return settle(tx, ids, o);
  try {
    await tx.savepoint((sp) => settle(sp, ids, o));
  } catch (error) {
    // 留货算不成不能拦住扣料、收货、冲销；每分钟的 sweepHolds 会再算一次
    console.error('留货没有重算成，下一分钟再算', error);
  }
}

/** 给这张申购留货（提交、退回后重新提交时）：选了物料、单位换得成库存单位的行排上队，有货的当场留下。已经排着队的不重排 */
export async function holdRequestLines(tx: Tx, requestId: number, actorId: number): Promise<void> {
  if (!(await loadPurchaseRules(tx)).stockHoldEnabled) return;
  const lines = await tx<{ id: number; materialId: number }[]>`
    SELECT l.id, l.material_id FROM purchase_request_lines l JOIN materials m ON m.id = l.material_id
    WHERE l.request_id = ${requestId} AND m.active AND m.tracked AND (l.unit = m.inventory_unit OR (l.unit = m.purchase_unit AND m.purchase_factor_milli > 0))
    ORDER BY l.line_no`;
  if (!lines.length) return;
  const materialIds = lines.map((l) => Number(l.materialId));
  await lockStock(tx, materialIds);
  const fresh: number[] = [];
  for (const l of lines) {
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO request_holds (request_line_id, request_id, material_id) VALUES (${l.id}, ${requestId}, ${l.materialId})
      ON CONFLICT (request_line_id) DO UPDATE SET queue_no = EXCLUDED.queue_no, material_id = EXCLUDED.material_id, paused = NULL, updated_at = now()
        WHERE request_holds.need_milli = 0
      RETURNING request_line_id AS id`;
    if (row) fresh.push(Number(row.id));
  }
  if (fresh.length) await settle(tx, materialIds, { cause: 'submit', actorId, touched: fresh });
}

/** 改单要整组换掉明细之前：先锁住新旧两边的物料（一次按 id 升序锁齐），把原来的留货撤掉。返回原来的物料，改完以后要再结算一次 */
export async function dropHolds(tx: Tx, requestId: number, nextMaterialIds: readonly number[], actorId: number): Promise<number[]> {
  const old = await tx<{ materialId: number }[]>`SELECT DISTINCT material_id FROM request_holds WHERE request_id = ${requestId}`;
  const oldIds = old.map((x) => Number(x.materialId));
  await lockStock(tx, [...oldIds, ...nextMaterialIds]);
  if (!oldIds.length) return [];
  const gone = await tx<{ lineId: number; materialId: number; heldMilli: number }[]>`
    DELETE FROM request_holds WHERE request_id = ${requestId} RETURNING request_line_id AS line_id, material_id, held_milli`;
  for (const g of gone) {
    if (Number(g.heldMilli) > 0) {
      await writeHoldEvent(tx, { lineId: Number(g.lineId), requestId, materialId: Number(g.materialId), kind: 'free', deltaMilli: -Number(g.heldMilli), afterMilli: 0, reason: '改单', actorId });
    }
  }
  return oldIds;
}

/** 单子撤回、退回、不采购、终止以后：把它留的货放出来，先补给后面排队的 */
export async function settleRequestHolds(tx: Tx, requestId: number, o: Omit<SettleOptions, 'touched'>): Promise<void> {
  const rows = await tx<{ lineId: number; materialId: number }[]>`SELECT request_line_id AS line_id, material_id FROM request_holds WHERE request_id = ${requestId}`;
  if (rows.length)
    await settleHolds(
      tx,
      rows.map((r) => Number(r.materialId)),
      { ...o, touched: rows.map((r) => Number(r.lineId)) },
    );
}

/**
 * 核库时有货却定了转采购的行、只领了一部分的行：剩下的照原来买，不再占总仓的货，等它自己的采购到货。
 * 领走的就是留着的全部（总仓只有这么多）的不算，照样排着队。物料在这里锁住，之后由 settleHolds 接着算
 */
export async function parkBoughtHolds(tx: Tx, lines: readonly { lineId: number; issuedMilli: number }[], actorId: number): Promise<void> {
  const issued = new Map(lines.map((l) => [l.lineId, l.issuedMilli]));
  const read = () => tx<{ lineId: number; requestId: number; materialId: number; heldMilli: number }[]>`
    SELECT request_line_id AS line_id, request_id, material_id, held_milli FROM request_holds WHERE request_line_id IN ${tx([...issued.keys()])} AND held_milli > 0`;
  await lockStock(
    tx,
    (await read()).map((r) => Number(r.materialId)),
  );
  for (const r of await read()) {
    const out = issued.get(Number(r.lineId))!;
    const held = Number(r.heldMilli);
    if (held <= out) continue;
    await tx`UPDATE request_holds SET paused = 'buy', held_milli = 0, held_since = NULL, reminded_at = NULL, updated_at = now() WHERE request_line_id = ${r.lineId}`;
    const line = { lineId: Number(r.lineId), requestId: Number(r.requestId), materialId: Number(r.materialId), actorId };
    if (out > 0) await writeHoldEvent(tx, { ...line, kind: 'issue', deltaMilli: -out, afterMilli: held - out });
    await writeHoldEvent(tx, { ...line, kind: 'free', deltaMilli: out - held, afterMilli: 0, reason: '核库定了转采购' });
  }
}

/** 采购单收了货：核库时定了转采购、等自己货到的行重新排队（要在结算之前调，已锁住物料）。只管这张收货单上到了的采购单行，没到的照旧等 */
export async function resumeBoughtHolds(tx: Tx, receiptId: number): Promise<void> {
  await tx`
    UPDATE request_holds h SET paused = NULL, updated_at = now()
    WHERE h.paused = 'buy' AND h.request_line_id IN (
      SELECT x.request_line_id FROM purchase_order_line_requests x JOIN inv_doc_lines dl ON dl.po_line_id = x.po_line_id WHERE dl.doc_id = ${receiptId} AND dl.qty_milli > 0)`;
}

/**
 * 按采购单收货、直接进部门小仓的（部门入库、收货时选了部门小仓）：货没经过总仓，那几行申购已经给到部门了，生效时要记一笔。
 * 在取好单号以后、写收货明细之前调：明细的外键会给物料加共享锁，之后再锁申购行就和发货（先锁申购行再锁物料）互相等。
 * 顺序：采购单 → 需求单 → 需求行，都按 id 升序。返回这几个部门的申购行
 */
export async function lockDirectLines(tx: Tx, poIds: readonly number[], warehouseIds: readonly number[]): Promise<number[]> {
  if (!poIds.length || !warehouseIds.length) return [];
  const [dept] = await tx`SELECT 1 FROM warehouses WHERE id IN ${tx([...warehouseIds])} AND kind = 'department' LIMIT 1`;
  if (!dept) return [];
  await tx`SELECT id FROM purchase_orders WHERE id IN ${tx([...poIds])} ORDER BY id FOR UPDATE`;
  const rows = await tx<{ id: number; requestId: number }[]>`
    SELECT DISTINCT l.id, l.request_id FROM purchase_order_lines pl JOIN purchase_order_line_requests x ON x.po_line_id = pl.id
    JOIN purchase_request_lines l ON l.id = x.request_line_id JOIN purchase_requests r ON r.id = l.request_id
    JOIN warehouses w ON w.department_id = r.department_id AND w.id IN ${tx([...warehouseIds])}
    WHERE pl.po_id IN ${tx([...poIds])}`;
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id)).sort((a, b) => a - b);
  await tx`SELECT id FROM purchase_requests WHERE id IN ${tx([...new Set(rows.map((r) => Number(r.requestId)))])} ORDER BY id FOR KEY SHARE`;
  await tx`SELECT id FROM purchase_request_lines WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
  return ids;
}

/**
 * 直接进了部门小仓的，给那几行申购记一笔发配（指向这张收货单，先申请先给）：不再排队占总仓的货、不再列成待发，
 * 「在路上」也不和部门现有的重复算。收货单冲销了这一笔就不算。单位换不成库存单位的不记，由库管看着办
 */
export async function recordDirectReceipt(tx: Tx, docId: number, lineIds: number[], actorId: number): Promise<void> {
  const rows = await tx<
    { id: number; requestId: number; departmentId: number; unit: string; leftMilli: number; poLineId: number; gotMilli: number; inventoryUnit: string; purchaseUnit: string; factorMilli: number }[]
  >`
    SELECT l.id, l.request_id, r.department_id, l.unit, greatest(0, l.qty_milli - ${requestLineStoppedSql(tx)} - ${requestLineIssuedSql(tx)}) AS left_milli,
           pl.id AS po_line_id, (SELECT sum(dl.qty_milli) FROM inv_doc_lines dl WHERE dl.doc_id = ${docId} AND dl.po_line_id = pl.id) AS got_milli,
           pl.inventory_unit, pl.purchase_unit, pl.factor_milli
    FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
    JOIN purchase_order_line_requests x ON x.request_line_id = l.id JOIN purchase_order_lines pl ON pl.id = x.po_line_id
    JOIN purchase_orders po ON po.id = pl.po_id JOIN inv_docs d ON d.purchase_order_id = po.id
    WHERE l.id IN ${tx(lineIds)} AND d.id = ${docId} AND r.status IN ('approved', 'issued')
    ORDER BY coalesce(r.submitted_at, r.created_at), l.id`;
  const got = new Map(rows.map((r) => [Number(r.poLineId), Number(r.gotMilli ?? 0)]));
  // 同一行申购分在两行采购单上的，合成一条
  const gives = new Map<number, { row: (typeof rows)[number]; qty: number }>();
  for (const r of rows) {
    const factor = r.unit === r.inventoryUnit ? 1000 : r.unit === r.purchaseUnit ? Number(r.factorMilli) : 0;
    const have = got.get(Number(r.poLineId))!;
    if (factor <= 0 || have <= 0) continue;
    const before = gives.get(Number(r.id))?.qty ?? 0;
    const qty = Math.min(Number(r.leftMilli) - before, Number((BigInt(have) * 1000n) / BigInt(factor)));
    if (qty <= 0) continue;
    got.set(Number(r.poLineId), have - Number((BigInt(qty) * BigInt(factor) + 999n) / 1000n));
    gives.set(Number(r.id), { row: r, qty: before + qty });
  }
  for (const { row, qty } of gives.values()) {
    await tx`
      INSERT INTO request_line_issues (request_line_id, request_id, department_id, inv_doc_id, qty_milli, kind, note, created_by)
      VALUES (${row.id}, ${row.requestId}, ${row.departmentId}, ${docId}, ${qty}, 'arrival', '直接送到部门', ${actorId})`;
  }
}

/**
 * 每分钟：留货和结存对不上的、和申购对不上的重算（上次没算成的、开关关了的、结存从别处变了的）。一样物料一个事务。
 * 和申购对不上：撤回、退回、终止、发货时没算成，单子已经不要了，留着的货还占着——结存那边看不出来，照单子现在的情况比一遍。
 * 发齐了的行（need = 0）平常不看；它的领料单（或直接送到部门的收货单）冲销过的也比一遍：冲销时没算成的话那一行又差着了，
 * 别处都当它发齐了，不在这里找回来就再也排不上。这些行放在 touched 里，结算时才会把它们算进去。
 */
export async function holdsToSettle(db: Db): Promise<{ materialId: number; touched: number[] }[]> {
  const off = !(await loadPurchaseRules(db)).stockHoldEnabled;
  const rows = await db<{ id: number }[]>`
    SELECT m.id FROM materials m JOIN (
      SELECT material_id, sum(held_milli) AS held, min(CASE WHEN held_milli < need_milli AND paused IS NULL THEN least(pack_milli, need_milli - held_milli) END) AS want
      FROM request_holds WHERE need_milli > 0 GROUP BY material_id) h ON h.material_id = m.id
    WHERE ${off} OR h.held > m.stock_milli OR (h.want IS NOT NULL AND m.stock_milli - h.held >= h.want)
    ORDER BY m.id LIMIT 500`;
  const todo = new Map<number, number[]>(rows.map((r) => [Number(r.id), []]));
  if (!off) {
    const open = (await db<{ id: number }[]>`SELECT DISTINCT material_id AS id FROM request_holds WHERE need_milli > 0`).map((r) => Number(r.id));
    const voided = await db<{ lineId: number; materialId: number }[]>`
      SELECT DISTINCT h.request_line_id AS line_id, h.material_id FROM inv_docs v JOIN request_line_issues i ON i.inv_doc_id = v.id
      JOIN request_holds h ON h.request_line_id = i.request_line_id WHERE v.status = 'voided' AND h.need_milli = 0`;
    const materialIds = [...new Set([...open, ...voided.map((v) => Number(v.materialId))])];
    const lineIds = voided.map((v) => Number(v.lineId));
    const lines = materialIds.length ? await loadHolds(db, materialIds, lineIds, true) : [];
    for (const h of lines) if (h.needMilli !== h.oldNeedMilli) todo.set(h.materialId, [...(todo.get(h.materialId) ?? []), h.lineId]);
  }
  return [...todo].map(([materialId, touched]) => ({ materialId, touched })).sort((a, b) => a.materialId - b.materialId);
}

/** 自检：留出去的不超过总仓结存 */
export async function holdChecks(db: Db): Promise<{ key: string; label: string; ok: boolean; detail: string }> {
  const bad = await db<{ name: string; held: number; stockMilli: number }[]>`
    SELECT m.name, h.held, m.stock_milli FROM materials m
    JOIN (SELECT material_id, sum(held_milli)::bigint AS held FROM request_holds GROUP BY material_id) h ON h.material_id = m.id
    WHERE h.held > m.stock_milli ORDER BY m.id`;
  return {
    key: 'request_holds',
    label: '申购留货：每样物料留出去的不超过总仓结存',
    ok: bad.length === 0,
    detail: bad.length ? bad.map((b) => `「${b.name}」留了 ${formatQty(Number(b.held))}，总仓只有 ${formatQty(Number(b.stockMilli))}`).join('；') : '一致',
  };
}
