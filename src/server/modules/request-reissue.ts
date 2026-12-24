// 到货补发（8.2.32 R1，店主 2026-11-29《yuzu ERP 采购链路优化 · 开发需求文档》，docs/V8232_PROCUREMENT.md 第 3 节）：
//   · 需求行的到货：对应的有效采购单行已生效收货的合格实收，分到这一行的部分——只算采购腿（申请 − 核库时从原有库存发的），
//     合并了几行需求的按先申请先给依次分（与 8.2.6 可发量同一个次序）；有哪一行的单位换不成库存单位的，几行都按「到货 / 下单」的比例分。
//   · 待补发 = min(到货 − 已补发，申请 − 已发配)：补发与发配都用 8.2.6 的发配记录 request_line_issues（不另建补发表）。
//   · 「去补发」与 8.2.6 的「补发物料」共用开领料单、记发配记录的代码（request-dispatch.ts 的 issueForLine），多记一条领料单来源 arrival_reissue。
// 加锁：操作编号的咨询锁（与「确认作废」串行，业务类型与「补发物料」同为 request_dispatch）→ 需求行一行（FOR UPDATE）
// → 领料单照库存单据原来的锁（单号 → 物料按 id 升序 → 部门小仓）。锁住需求行以后重新算待补发，两台电脑同时补同一行不会超发。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { IssueSource, ReissueLine, ReissueReceipt, ReissueResult } from '@shared/dispatch';
import { formatQty } from '@shared/quantity';
import { readSnapshot, type Db, type Fragment } from '../db';
import { guardAny } from '../auth/guard';
import type { Actor, Deps } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { setTxTimeouts } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { erpOpAbandoned } from './erp-ops';
import { requestLineHeldSql, requestLineIssuedSql, requestLineStoppedSql } from './inventory';
import { dispatchScope, dispatchSince, issueForLine, notifyIfDone } from './request-dispatch';

interface RawLine {
  lineId: number;
  lineNo: number;
  requestId: number;
  docNo: string;
  status: string;
  departmentId: number;
  departmentName: string;
  requesterId: number;
  requesterName: string;
  deliveryAddress: string;
  submittedAt: string;
  name: string;
  unit: string;
  appliedMilli: number;
  materialId: number | null;
  materialName: string | null;
  inventoryUnit: string | null;
  purchaseUnit: string | null;
  factorMilli: number | null;
  decimals: number | null;
  stockMilli: number | null;
  materialActive: boolean | null;
  poLineId: number | null;
  poId: number | null;
  poNo: string | null;
  orderedMilli: number | null;
  /** 采购单行上存的单位与换算：下单以后物料档案改了也不变 */
  poInventoryUnit: string | null;
  poPurchaseUnit: string | null;
  poFactorMilli: number | null;
  receivedMilli: number;
  stockLegMilli: number;
  reissuedMilli: number;
  issuedMilli: number;
  unsignedCount: number;
  /** 物料档案现在的采购单位、装箱数和采购单行上存的不一样（asOrdered 换成下单时的以后才有） */
  packChanged?: boolean;
  terminated: boolean;
  /** 在总仓给它留着多少（需求行的单位）；没排队的为空 */
  heldMilli: number | null;
  /** 这一行已经终止（docs/DEPT_ITEMS.md 第 4 节）：申请量里已经减掉终止的，不再等货 */
  stopped: boolean;
}

const LINE_SQL = (db: Db, where: Fragment) => db<RawLine[]>`
  SELECT l.id AS line_id, l.line_no, r.id AS request_id, r.doc_no, r.status, r.department_id, d.name AS department_name,
         r.requester_id, rs.display_name AS requester_name, r.delivery_address, coalesce(r.submitted_at, r.created_at) AS submitted_at,
         l.name, l.unit, l.qty_milli - ${requestLineStoppedSql(db)} AS applied_milli, ${requestLineStoppedSql(db)} > 0 AS stopped,
         mt.id AS material_id, mt.name AS material_name, mt.inventory_unit, mt.purchase_unit, mt.purchase_factor_milli AS factor_milli, mt.decimals,
         mt.stock_milli, (mt.active AND mt.tracked) AS material_active,
         p.po_line_id, p.po_id, p.po_no, p.ordered_milli, p.po_inventory_unit, p.po_purchase_unit, p.po_factor_milli,
         coalesce((SELECT sum(dl.qty_milli) FROM inv_doc_lines dl JOIN inv_docs dd ON dd.id = dl.doc_id
                   WHERE dl.po_line_id = p.po_line_id AND dd.doc_type = 'receipt' AND dd.status = 'confirmed'), 0)::bigint AS received_milli,
         greatest(
           coalesce((SELECT sum(ls.issued_qty_milli) FROM request_line_stock ls JOIN inv_docs ld ON ld.id = ls.inv_doc_id AND ld.status = 'confirmed'
                     WHERE ls.request_line_id = l.id), 0),
           coalesce((SELECT sum(i.qty_milli) FROM request_line_issues i JOIN inv_docs v ON v.id = i.inv_doc_id
                     WHERE i.request_line_id = l.id AND v.status = 'confirmed' AND i.kind = 'stock'), 0))::bigint AS stock_leg_milli,
         coalesce((SELECT sum(i.qty_milli) FROM request_line_issues i JOIN inv_docs v ON v.id = i.inv_doc_id
                   WHERE i.request_line_id = l.id AND v.status = 'confirmed' AND i.kind = 'arrival'), 0)::bigint AS reissued_milli,
         ${requestLineIssuedSql(db)} AS issued_milli,
         (SELECT ${requestLineHeldSql(db)} FROM request_holds h WHERE h.request_line_id = l.id AND h.need_milli > 0) AS held_milli,
         (SELECT count(DISTINCT v.id) FROM request_line_issues i JOIN inv_docs v ON v.id = i.inv_doc_id
          WHERE i.request_line_id = l.id AND v.status = 'confirmed' AND v.doc_type = 'issue' AND v.warehouse_id IS NOT NULL AND v.dept_signed_at IS NULL)::int AS unsigned_count,
         EXISTS (SELECT 1 FROM request_terminations t WHERE t.request_id = r.id AND t.status = 'approved') AS terminated
  FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
  JOIN departments d ON d.id = r.department_id JOIN staff rs ON rs.id = r.requester_id
  LEFT JOIN LATERAL (
    SELECT pl.id AS po_line_id, po.id AS po_id, po.doc_no AS po_no, pl.base_qty_milli - pl.stopped_milli AS ordered_milli, pl.material_id,
           pl.inventory_unit AS po_inventory_unit, pl.purchase_unit AS po_purchase_unit, pl.factor_milli AS po_factor_milli
    FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id
    WHERE x.request_line_id = l.id AND po.status <> 'cancelled'
    ORDER BY pl.id LIMIT 1
  ) p ON true
  LEFT JOIN materials mt ON mt.id = coalesce(l.material_id, p.material_id)
  WHERE ${where}
  ORDER BY coalesce(r.submitted_at, r.created_at), l.id`;

/**
 * 下了单的按采购单行上存的单位与换算算（到货分配、补发出库、终止都用它）：订了多少就是照它算的，
 * 物料档案后来改了装箱数，也不能把先申请的那一份分给别的部门、少留或少发别人的（Issue #973）
 */
const asOrdered = (l: RawLine): RawLine =>
  l.poLineId === null
    ? l
    : {
        ...l,
        inventoryUnit: l.poInventoryUnit,
        purchaseUnit: l.poPurchaseUnit,
        factorMilli: l.poFactorMilli,
        packChanged: l.purchaseUnit !== l.poPurchaseUnit || Number(l.factorMilli) !== Number(l.poFactorMilli),
      };

const unitModeOf = (l: Pick<RawLine, 'unit' | 'inventoryUnit' | 'purchaseUnit' | 'factorMilli'>): ReissueLine['unitMode'] =>
  l.inventoryUnit && l.unit === l.inventoryUnit ? 'inventory' : l.purchaseUnit && l.unit === l.purchaseUnit && Number(l.factorMilli) > 0 ? 'purchase' : null;

/** 需求行单位 → 库存单位（往上取整：容量按够发算）；换不了 null */
function toBase(l: RawLine, qty: number): number | null {
  const mode = unitModeOf(l);
  if (mode === 'inventory') return qty;
  if (mode === 'purchase') return Number((BigInt(qty) * BigInt(Number(l.factorMilli)) + 999n) / 1000n);
  return null;
}
/** 库存单位 → 需求行单位（往下取整：不多算到货） */
function fromBase(l: RawLine, base: number): number {
  if (unitModeOf(l) === 'purchase') return Number((BigInt(base) * 1000n) / BigInt(Number(l.factorMilli)));
  return base;
}

const purchaseLegOf = (l: RawLine) => Math.max(0, Number(l.appliedMilli) - Number(l.stockLegMilli));

/** 按采购单行分到货：先申请先给，每行最多分到自己的采购腿（需求行单位）；bases 记每行分到多少（库存单位，只有都换得成时有） */
function allocate(siblings: RawLine[], bases = new Map<number, number>()): Map<number, number> {
  const out = new Map<number, number>();
  const sorted = [...siblings].sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime() || Number(a.lineId) - Number(b.lineId));
  const received = Number(sorted[0]?.receivedMilli ?? 0);
  const ordered = Number(sorted[0]?.orderedMilli ?? 0);
  if (sorted.every((s) => unitModeOf(s) !== null)) {
    let left = received;
    for (const s of sorted) {
      const leg = purchaseLegOf(s);
      const give = Math.min(toBase(s, leg)!, Math.max(0, left));
      left -= give;
      bases.set(Number(s.lineId), give);
      out.set(Number(s.lineId), Math.min(leg, fromBase(s, give)));
    }
    return out;
  }
  // 有换不了单位的：按到货比例分
  const got = BigInt(Math.min(received, ordered));
  for (const s of sorted) out.set(Number(s.lineId), ordered > 0 ? Number((BigInt(purchaseLegOf(s)) * got) / BigInt(ordered)) : 0);
  return out;
}

const PENDING_STATUSES = new Set(['approved', 'issued']);

/** 读需求行的到货与补发（where 选目标行；合并下单的兄弟行另读一次用来分到货） */
export async function loadReissueLines(db: Db, where: Fragment): Promise<ReissueLine[]> {
  const targets = (await LINE_SQL(db, where)).map(asOrdered);
  const poLineIds = [
    ...new Set(
      targets
        .map((t) => t.poLineId)
        .filter((x): x is number => x !== null)
        .map(Number),
    ),
  ];
  if (!poLineIds.length) return targets.map((t) => build(t, 0, []));
  const siblings = (await LINE_SQL(db, db`l.id IN (SELECT x.request_line_id FROM purchase_order_line_requests x WHERE x.po_line_id IN ${db(poLineIds)})`)).map(asOrdered);
  const receipts = await db<(ReissueReceipt & { poLineId: number })[]>`
    SELECT DISTINCT dl.po_line_id, d.id, d.doc_no, d.doc_date::text AS doc_date, d.confirmed_at
    FROM inv_doc_lines dl JOIN inv_docs d ON d.id = dl.doc_id
    WHERE dl.po_line_id IN ${db(poLineIds)} AND d.doc_type = 'receipt' AND d.status = 'confirmed'
    ORDER BY d.confirmed_at, d.id`;
  const arrived = new Map<number, number>();
  for (const pl of poLineIds) for (const [k, v] of allocate(siblings.filter((s) => Number(s.poLineId) === pl))) arrived.set(k, v);
  return targets.map((t) =>
    build(
      t,
      arrived.get(Number(t.lineId)) ?? 0,
      receipts.filter((r) => Number(r.poLineId) === Number(t.poLineId)).map((r) => ({ id: Number(r.id), docNo: r.docNo, docDate: r.docDate })),
    ),
  );
}

function build(t: RawLine, arrivedMilli: number, receipts: ReissueReceipt[]): ReissueLine {
  const applied = Number(t.appliedMilli);
  const issued = Number(t.issuedMilli);
  const reissued = Number(t.reissuedMilli);
  const eligible = PENDING_STATUSES.has(t.status) && !t.terminated && t.materialId !== null && !!t.materialActive;
  const arrivedLeft = eligible ? Math.max(0, Math.min(arrivedMilli - reissued, applied - issued)) : 0;
  // 到货先补给先申请的（docs/DEPT_ASSETS.md 第 7 节）：货留给了排在前面的部门，这一行就还没有可补的
  const pending = t.heldMilli === null ? arrivedLeft : Math.min(arrivedLeft, Number(t.heldMilli));
  return {
    lineId: Number(t.lineId),
    lineNo: t.lineNo,
    requestId: Number(t.requestId),
    docNo: t.docNo,
    name: t.name,
    unit: t.unit,
    departmentId: Number(t.departmentId),
    departmentName: t.departmentName,
    requesterName: t.requesterName,
    deliveryAddress: t.deliveryAddress ?? '',
    materialId: t.materialId === null ? null : Number(t.materialId),
    materialName: t.materialName,
    inventoryUnit: t.inventoryUnit,
    unitMode: unitModeOf(t),
    factorMilli: t.factorMilli === null ? null : Number(t.factorMilli),
    packChanged: unitModeOf(t) === 'purchase' && !!t.packChanged,
    stockMilli: t.stockMilli === null ? null : Number(t.stockMilli),
    appliedMilli: applied,
    stockLegMilli: Number(t.stockLegMilli),
    arrivedMilli,
    reissuedMilli: reissued,
    issuedMilli: issued,
    pendingMilli: pending,
    po: t.poId === null ? null : { id: Number(t.poId), docNo: t.poNo!, lineId: Number(t.poLineId) },
    receipts,
    completed: issued > 0 && issued >= applied && Number(t.unsignedCount) === 0,
    unsignedCount: Number(t.unsignedCount),
  };
}

/** 终止一行要用的数（docs/DEPT_ITEMS.md 第 4 节）：已经拿到、分到的留着，其余的算还没到 */
export interface StopFigures {
  /** 需求行少要多少（需求行的单位）：申请 − 已经到了分给它的、已经发给它的 */
  qtyMilli: number;
  /** 这一行还没到的（库存单位）；单位换不成的为 null */
  openBaseMilli: number | null;
  /** 同一行采购单里别的需求行还没到的（库存单位）；没有别人要为 0；有换不成单位的为 null */
  othersBaseMilli: number | null;
}

export async function stopFigures(db: Db, lineIds: number[]): Promise<Map<number, StopFigures>> {
  const out = new Map<number, StopFigures>();
  if (!lineIds.length) return out;
  const targets = (await LINE_SQL(db, db`l.id IN ${db(lineIds)}`)).map(asOrdered);
  const poLineIds = [...new Set(targets.flatMap((t) => (t.poLineId === null ? [] : [Number(t.poLineId)])))];
  const siblings = poLineIds.length ? (await LINE_SQL(db, db`l.id IN (SELECT x.request_line_id FROM purchase_order_line_requests x WHERE x.po_line_id IN ${db(poLineIds)})`)).map(asOrdered) : [];
  const arrived = new Map<number, number>();
  const bases = new Map<number, number>();
  for (const pl of poLineIds)
    for (const [k, v] of allocate(
      siblings.filter((s) => Number(s.poLineId) === pl),
      bases,
    ))
      arrived.set(k, v);
  const openBase = (l: RawLine) => {
    const leg = toBase(l, purchaseLegOf(l));
    const got = bases.get(Number(l.lineId));
    return leg === null || got === undefined ? null : Math.max(0, leg - got);
  };
  for (const t of targets) {
    const keep = Math.max(Number(t.stockLegMilli) + (arrived.get(Number(t.lineId)) ?? 0), Number(t.issuedMilli));
    // 终止了的不再等货
    const others = siblings.filter((s) => t.poLineId !== null && Number(s.poLineId) === Number(t.poLineId) && Number(s.lineId) !== Number(t.lineId) && !s.stopped);
    const open = others.map(openBase);
    out.set(Number(t.lineId), {
      qtyMilli: Math.max(0, Number(t.appliedMilli) - keep),
      openBaseMilli: openBase(t),
      othersBaseMilli: open.some((x) => x === null) ? null : open.reduce<number>((s, x) => s + x!, 0),
    });
  }
  return out;
}

/** 一批需求行的到货与补发（需求单详情、采购单详情、收货单详情用；按需求行编号） */
export async function reissueByLines(db: Db, lineIds: number[]): Promise<Map<number, ReissueLine>> {
  if (!lineIds.length) return new Map();
  const rows = await loadReissueLines(db, db`l.id IN ${db(lineIds)}`);
  return new Map(rows.map((r) => [r.lineId, r]));
}

/** 库管待办「到货待补发」：发配记录范围里（8.2.6 以来提交的需求单）有待补发的行，先申请的在前 */
export async function pendingReissues(db: Db): Promise<ReissueLine[]> {
  const since = await dispatchSince(db);
  const rows = await loadReissueLines(
    db,
    db`${dispatchScope(db, since)} AND r.status IN ('approved', 'issued')
       AND EXISTS (SELECT 1 FROM purchase_order_line_requests x JOIN inv_doc_lines dl ON dl.po_line_id = x.po_line_id
                   JOIN inv_docs dd ON dd.id = dl.doc_id WHERE x.request_line_id = l.id AND dd.doc_type = 'receipt' AND dd.status = 'confirmed')`,
  );
  return rows.filter((r) => r.pendingMilli > 0);
}

/**
 * 单据详情的采购链路：收货单 → 这张单收货行对应的采购单行合并的需求行（含到货待补发）；
 * 领料单 → 来源（没有来源记录的老单与台账导入的按手工开的看）。
 */
export async function docProcurement(db: Db, docId: number, docType: string): Promise<{ requests: ReissueLine[]; issueSource: IssueSource | null }> {
  if (docType === 'receipt') {
    const ids = await db<{ id: number }[]>`
      SELECT DISTINCT x.request_line_id AS id FROM inv_doc_lines dl JOIN purchase_order_line_requests x ON x.po_line_id = dl.po_line_id
      WHERE dl.doc_id = ${docId}`;
    const lines = await reissueByLines(
      db,
      ids.map((r) => Number(r.id)),
    );
    return { requests: [...lines.values()].sort((a, b) => a.requestId - b.requestId || a.lineNo - b.lineNo), issueSource: null };
  }
  const [src] = await db<{ type: IssueSource['type']; requestId: number | null; requestNo: string | null; receiptId: number | null; receiptNo: string | null }[]>`
    SELECT s.source_type AS type, r.id AS request_id, r.doc_no AS request_no, rk.id AS receipt_id, rk.doc_no AS receipt_no
    FROM inv_issue_sources s LEFT JOIN purchase_requests r ON r.id = s.request_id LEFT JOIN inv_docs rk ON rk.id = s.receipt_doc_id
    WHERE s.inv_doc_id = ${docId}`;
  return {
    requests: [],
    issueSource: src
      ? {
          type: src.type,
          request: src.requestId === null ? null : { id: Number(src.requestId), docNo: src.requestNo! },
          receipt: src.receiptId === null ? null : { id: Number(src.receiptId), docNo: src.receiptNo! },
        }
      : { type: 'manual', request: null, receipt: null },
  };
}

// ───────────────────────── 去补发 ─────────────────────────

const ReissueInput = z.object({
  clientKey: z.uuid('缺少操作编号，请刷新页面后重试'),
  /** 这次补多少（需求行的单位）：默认待补发，只能改小 */
  qtyMilli: z.number('请填写这次补发的数量').int().positive('补发数量要大于 0').max(1_000_000_000),
  /** 需求行的单位换不成库存单位时：实际出库多少（库存单位） */
  stockQtyMilli: z.number().int().positive('出库数量要大于 0').max(1_000_000_000).optional(),
  /** 从哪张收货单进来的（收货单详情的「去补发」）；不给就记这一行采购单最后一张生效的收货单 */
  receiptId: z.number().int().positive().optional(),
  note: z.string().trim().max(100).default(''),
  /** 会用掉留给别人的货时写的原因 */
  takeHeldReason: z.string().trim().min(2, '请写为什么要用别人留的货（至少 2 个字）').max(200).optional(),
});

export async function reissueLine(deps: Deps, lineId: number, raw: unknown, actor: Actor, ip?: string): Promise<ReissueResult> {
  const input = parse(ReissueInput, raw);
  const requestHash = hashRequest({ op: 'request_reissue', lineId, ...input, clientKey: undefined, takeHeldReason: undefined });
  const docId = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, input.clientKey);
    const [done] = await tx<{ opType: string; requestHash: string; refId: number }[]>`
      SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${input.clientKey}`;
    if (done) {
      if (done.opType !== 'request_dispatch' || done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一笔内容不同的补发');
      return Number(done.refId);
    }
    await assertNotFenced(tx, input.clientKey, 'request_dispatch', erpOpAbandoned);
    // 锁这一行需求：两个人同时补发，后来的按前一笔发完以后的待补发核对
    const [locked] = await tx<{ id: number }[]>`SELECT id FROM purchase_request_lines WHERE id = ${lineId} FOR UPDATE`;
    if (!locked) throw notFound('这一行申请不存在');
    const [raw0] = await LINE_SQL(tx, tx`l.id = ${lineId}`);
    const [line] = await loadReissueLines(tx, tx`l.id = ${lineId}`);
    if (!raw0 || !line) throw notFound('这一行申请不存在');
    if (raw0.terminated || raw0.status === 'rejected' || raw0.status === 'cancelled') throw conflict('REQUEST_ENDED', `需求单 ${line.docNo} 已终止，不再补发`);
    if (line.materialId === null || !raw0.materialActive) throw unprocessable('NO_MATERIAL', `「${line.name}」还没对应到在用的库存物料，定了以后才能从总仓发`);
    if (line.pendingMilli <= 0) throw conflict('REISSUE_NONE', `「${line.name}」没有到货待补发的数量（到货 ${formatQty(line.arrivedMilli)}、已补发 ${formatQty(line.reissuedMilli)} ${line.unit}）`);
    if (input.qtyMilli > line.pendingMilli) throw unprocessable('REISSUE_EXCEEDS', `「${line.name}」最多补发 ${formatQty(line.pendingMilli)} ${line.unit}（到货待补发）`);
    const receipt = input.receiptId ? line.receipts.find((r) => r.id === input.receiptId) : line.receipts.at(-1);
    if (!receipt) throw unprocessable('RECEIPT_MISMATCH', input.receiptId ? '这张收货单不是这一行采购单的（或还没生效）' : '这一行的采购单还没有生效的收货单');
    const doc = await issueForLine(
      tx,
      deps,
      { ...asOrdered(raw0), materialId: line.materialId },
      {
        qtyMilli: input.qtyMilli,
        stockQtyMilli: input.stockQtyMilli,
        kind: 'arrival',
        docNote: `需求单 ${line.docNo} 第 ${line.lineNo} 行采购到货补发（收货单 ${receipt.docNo}）${input.note ? `：${input.note}` : ''}`,
        recordNote: input.note,
        source: { type: 'arrival_reissue', receiptDocId: receipt.id },
        audit: { via: 'reissue', receiptNo: receipt.docNo, pendingAfter: line.pendingMilli - input.qtyMilli },
        takeReason: input.takeHeldReason,
      },
      actor,
      ip,
    );
    await notifyIfDone(tx, raw0, line.appliedMilli - line.issuedMilli - input.qtyMilli, doc.docNo);
    await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'request_dispatch', ${requestHash}, ${doc.id}, ${actor.id})`;
    return doc.id;
  });
  return readSnapshot(deps.sql, async (db) => {
    const [d] = await db<{ id: number; docNo: string }[]>`SELECT id, doc_no FROM inv_docs WHERE id = ${docId}`;
    const [line] = await loadReissueLines(db, db`l.id = ${lineId}`);
    return { doc: { id: Number(d!.id), docNo: d!.docNo }, line: line! };
  });
}

export function registerRequestReissueRoutes(app: FastifyInstance, deps: Deps) {
  // 与 8.2.6「补发物料」同一组权限：看要库存查看 / 库存经办 / 核库，补发要库存经办或核库
  const read = guardAny('inventory.read', 'inventory.operate', 'request.stock');
  const write = guardAny('inventory.operate', 'request.stock');
  app.get('/api/inventory/reissue', { preHandler: read }, async () => readSnapshot(deps.sql, async (db) => ({ lines: await pendingReissues(db) })));
  app.post('/api/inventory/dispatch/lines/:id/reissue', { preHandler: write }, async (req) => reissueLine(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip));
}
