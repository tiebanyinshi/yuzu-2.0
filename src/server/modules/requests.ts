// 部门采购需求单与图片（v0.7.8，飞书需求 RQ-005 第二步，见 docs/REQUISITIONS.md）。
//
// · 部门申购只能给员工档案里的所属部门提需求，能改、撤回自己的单（审核前）；采购（request.review）看全部、审核。
// · 新产品（不在物料档案里的）必须有参考链接和至少一张图片（12 条自检第 12 条）。
// · 通过之后内容不能再改；转采购单在采购单的接口里每一行带 requestLineIds（同一物料的几行需求可以合并成一行），
//   下单 / 到货 / 退货按采购单与收货单算。
// · 图片：浏览器压缩后上传，服务端核对文件头与大小，按内容摘要只存一份。
// 加锁顺序：采购单 → 需求单（转采购单时锁需求单，见 purchasing.ts）。
// 8.1.10 核库转领用（request-stock.ts）：提交、主管确认以后选了物料、总仓有结存的进「待核库」，核完才能审核通过；
// 已经从库存领用的行不能再改、整单不能退回修改；全部领用的变成「已转领用」。

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { formatAmount } from '@shared/money';
import { can } from '@shared/permissions';
import { formatQty } from '@shared/quantity';
import {
  imageUrl,
  MAX_IMAGE_BYTES,
  REQUEST_STATUS_LABELS,
  MAX_LINE_IMAGES,
  REQUEST_PRIORITIES,
  type OpenRequestLine,
  type PurchaseRequest,
  type PurchaseRequestSummary,
  type RequestLineProgress,
  type RequestMeta,
  type RequestPriority,
  type RequestsList,
  type RequestLineStock,
  type RequestStatus,
  type StockCheckState,
  stockCheckOpen,
  type MallCustomKind,
  type MallCustomSpec,
} from '@shared/requests';
import { isUniqueViolation, readSnapshot, type Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { writeAudit } from '../lib/audit';
import { toCsv, CSV_TYPE, attachment } from '../lib/csv';
import type { Actor, Deps } from '../lib/context';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { idParam, parse } from '../lib/validate';
import { erpOpAbandoned } from './erp-ops';
import { FixItemsInput, recordFixItems } from './mall-fix';
import { currentStoreId as activeRequestStore } from '../lib/store-context';
import { closeDraftsOfRequest, closeDraftsOnSubmit, DraftRef } from './request-drafts';
import { loadExpenseRules } from './expenses';
import { docDateSchema, logApproval, requestLineIssuedSql, requestLineStopLiveSql, requestLineStoppedSql, sourcingHolds } from './inventory/common';
import { clockIn, todayIn } from '../lib/dates';
import { shiftDate } from '@shared/labels';
import { loadPurchaseRules } from './inventory/purchase-rules';
import { nextDocNo, setTxTimeouts } from '../lib/tx';
import { hashRequest } from '../lib/idempotency';
import { CENTRAL_STOCK_SQL, centralStockOf, clearStockDecisions, closeOpenStockCheck, enterStockCheck, hasIssuedLines, LINE_STOCK_SQL, lineStockOf } from './request-stock';
import { seesRequestPricesNow } from './requester-prices';
import { reissueByLines } from './request-reissue';
import { applyRoute, decideRoute } from './request-route';
import { approvalBrief, closeApproval } from './approvals';
import { dropHolds, requestLineHeldSql, requestLineReleasedSql, settleHolds, settleRequestHolds } from './inventory';
import type { RequestLineHold } from '@shared/request-route';

const id = z.number().int().positive();
const ReasonInput = z.object({ reason: z.string().trim().min(2, '请填写原因（至少 2 个字）').max(200) });
/** 退回（8.2.6）：商城来的需求单要逐项标「本次必补」（docs/MALL_V826.md） */
const ReturnInput = ReasonInput.extend({ fixItems: FixItemsInput.default([]) });

// ───────────────────────── 谁在看 ─────────────────────────

export async function myContext(db: Db, actor: Actor) {
  const [me] = await db<{ departmentId: number | null; departmentName: string | null }[]>`
    SELECT s.department_id, d.name AS department_name FROM staff s LEFT JOIN departments d ON d.id = s.department_id WHERE s.id = ${actor.id}`;
  // 我当主管的部门（8.0.17，LC1）：这些部门的需求单我都看得到、要确认的由我确认
  const heads = await db<{ id: number }[]>`SELECT id FROM departments WHERE head_id = ${actor.id} ORDER BY id`;
  return {
    departmentId: me?.departmentId ?? null,
    departmentName: me?.departmentName ?? null,
    canReview: can(actor, 'request.review'),
    canCreate: can(actor, 'request.create'),
    headOf: heads.map((h) => Number(h.id)),
    // 核库（8.1.10，CK14）：库管看全部需求单（只读），待核库的由他核
    canStock: can(actor, 'request.stock'),
  };
}

/** 看得到这张需求单：审核的人、核库的库管看全部；部门申购看本部门的与自己提的 */
export function visible(me: Awaited<ReturnType<typeof myContext>>, actor: Actor, r: { departmentId: number; requesterId: number; deptHeadId?: number | null }) {
  return (
    me.canReview ||
    me.canStock ||
    r.requesterId === actor.id ||
    (me.departmentId !== null && r.departmentId === me.departmentId) ||
    // 部门主管（8.0.17）：我当主管的部门的、提交时记着要我确认的
    me.headOf.includes(r.departmentId) ||
    (r.deptHeadId != null && Number(r.deptHeadId) === actor.id)
  );
}

// ───────────────────────── 读取 ─────────────────────────

/** 需求行的进度：对应的有效采购单行（撤回的不算）、已生效的收货与退供应商数量 */
const PROGRESS_SQL = (db: Db) => db`
  (SELECT json_build_object(
            'poId', po.id, 'docNo', po.doc_no, 'status', po.status, 'supplierName', coalesce(s.name, '自购 · ' || po.self_channel),
            'orderedMilli', pl.base_qty_milli - pl.stopped_milli, 'inventoryUnit', pl.inventory_unit,
            'mergedLines', (SELECT count(*) FROM purchase_order_line_requests y WHERE y.po_line_id = pl.id),
            'receivedMilli', coalesce((SELECT sum(il.qty_milli) FROM inv_doc_lines il JOIN inv_docs d ON d.id = il.doc_id
                                       WHERE il.po_line_id = pl.id AND d.doc_type = 'receipt' AND d.status = 'confirmed'), 0),
            'returnedMilli', coalesce((SELECT sum(rl.qty_milli) FROM inv_doc_lines rl JOIN inv_docs rd ON rd.id = rl.doc_id
                                       JOIN inv_doc_lines src ON src.id = rl.source_line_id
                                       WHERE src.po_line_id = pl.id AND rd.doc_type = 'supplier_return' AND rd.status = 'confirmed'), 0),
            'rejectedMilli', coalesce((SELECT sum(il.rejected_milli) FROM inv_doc_lines il JOIN inv_docs d ON d.id = il.doc_id
                                       WHERE il.po_line_id = pl.id AND d.doc_type = 'receipt' AND d.status = 'confirmed'), 0),
            'redeliverMilli', coalesce((SELECT sum(il.redeliver_milli) FROM inv_doc_lines il JOIN inv_docs d ON d.id = il.doc_id
                                       WHERE il.po_line_id = pl.id AND d.doc_type = 'receipt' AND d.status = 'confirmed'), 0))
     FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id
     JOIN purchase_orders po ON po.id = pl.po_id LEFT JOIN suppliers s ON s.id = po.supplier_id
     WHERE x.request_line_id = l.id AND po.status <> 'cancelled'
     ORDER BY pl.id LIMIT 1)`;

/**
 * 需求行的询价单（v0.7.30：从需求单发起询价）：还占着它的那张（询价中；同一时刻最多一张，接口里锁需求单核对、自检兜底），
 * 或者它所在的没撤回的采购单就是从这张询价单转出的（已下单，显示询价单号）。转出以后从采购单上解开的不算（sourcingHolds）。
 */
const SOURCING_SQL = (db: Db) => db`
  (SELECT json_build_object('id', e.id, 'docNo', e.doc_no)
     FROM sourcing_line_requests sr JOIN sourcing_lines sl ON sl.id = sr.sourcing_line_id
     JOIN sourcing_events e ON e.id = sl.event_id
     WHERE sr.request_line_id = l.id
       AND (${sourcingHolds(db)}
            OR EXISTS (SELECT 1 FROM purchase_order_line_requests ox JOIN purchase_order_lines ol ON ol.id = ox.po_line_id
                       JOIN purchase_orders op ON op.id = ol.po_id
                       WHERE ox.request_line_id = l.id AND op.sourcing_event_id = e.id AND op.status <> 'cancelled'))
     ORDER BY e.id DESC LIMIT 1)`;

interface RawProgress {
  poId: number;
  docNo: string;
  status: string;
  supplierName: string;
  orderedMilli: number;
  inventoryUnit: string;
  mergedLines: number;
  receivedMilli: number;
  returnedMilli: number;
  rejectedMilli: number;
  redeliverMilli: number;
}

/** line：这一行要了多少、终止了多少（需求行的单位）。一点没到就终止的是 stopped；从库存领过、没下单就终止的按已领用算 */
function progressOf(p: RawProgress | null, s: { id: number; docNo: string } | null, line: { qtyMilli: number; stoppedMilli: number }): RequestLineProgress {
  const sourcing = s ? { id: Number(s.id), docNo: s.docNo } : null;
  const stoppedMilli = Number(line.stoppedMilli);
  const stopped = stoppedMilli > 0 && stoppedMilli >= Number(line.qtyMilli) ? ('stopped' as const) : null;
  if (!p)
    return {
      po: null,
      orderedMilli: 0,
      receivedMilli: 0,
      returnedMilli: 0,
      rejectedMilli: 0,
      redeliverMilli: 0,
      inventoryUnit: null,
      mergedLines: 0,
      sourcing,
      stoppedMilli,
      state: stopped ?? (stoppedMilli > 0 ? 'issued' : sourcing ? 'sourcing' : 'none'),
    };
  const received = Number(p.receivedMilli);
  const ordered = Number(p.orderedMilli);
  return {
    po: { id: p.poId, docNo: p.docNo, status: p.status, supplierName: p.supplierName },
    sourcing,
    orderedMilli: ordered,
    receivedMilli: received,
    returnedMilli: Number(p.returnedMilli),
    rejectedMilli: Number(p.rejectedMilli ?? 0),
    redeliverMilli: Number(p.redeliverMilli ?? 0),
    inventoryUnit: p.inventoryUnit,
    mergedLines: Number(p.mergedLines),
    // 采购单关闭后没到齐的不再到：不再挂在「已下单 / 部分到货」（测试服回归报告，店主确认）
    stoppedMilli,
    // 合并采购的行里自己到过一部分、其余终止了：不再等，算到齐（别的部门的还在路上）
    state: stopped ?? (received >= ordered || (stoppedMilli > 0 && received > 0 && Number(p.mergedLines) > 1) ? 'received' : p.status === 'closed' ? 'closed' : received <= 0 ? 'ordered' : 'partial'),
  };
}

/** 普通员工看得到的需求单：自己提的、本部门的、要自己确认的、自己当主管的部门的（与 visible() 一样；列表与采购商城的增量同步共用） */
export const REQUESTER_OR_DEPT = (db: Db, v: { staffId: number; departmentId: number | null }) => db`
  (r.requester_id = ${v.staffId} OR r.department_id = ${v.departmentId ?? 0}
   OR r.dept_head_id = ${v.staffId}
   OR r.department_id IN (SELECT hd2.id FROM departments hd2 WHERE hd2.head_id = ${v.staffId}))`;

/**
 * 一批需求单各行的进度状态（与详情 getRequest 的算法一样：有效采购单、到货、关单、询价、整行从库存领用）。
 * 采购商城的列表、批量查状态用它合出显示状态，不再只按「到齐的行数」猜（Codex 审查：部分到货、采购单关闭在列表上看错）
 */
export async function lineStates(db: Db, requestIds: number[]): Promise<Map<number, RequestLineProgress['state'][]>> {
  const out = new Map<number, RequestLineProgress['state'][]>();
  if (!requestIds.length) return out;
  const rows = await db<{ requestId: number; qtyMilli: number; stoppedMilli: number; progress: RawProgress | null; sourcing: { id: number; docNo: string } | null; stock: RequestLineStock | null }[]>`
    SELECT l.request_id, l.qty_milli, ${requestLineStoppedSql(db)} AS stopped_milli, ${PROGRESS_SQL(db)} AS progress, ${SOURCING_SQL(db)} AS sourcing, ${LINE_STOCK_SQL(db)} AS stock
    FROM purchase_request_lines l WHERE l.request_id IN ${db(requestIds)} ORDER BY l.request_id, l.line_no`;
  for (const l of rows) {
    const progress = progressOf(l.progress, l.sourcing, l);
    const stock = lineStockOf(l.stock);
    const issuedAll = !!stock?.issueDoc && !stock.issueDoc.voided && stock.issuedQtyMilli >= Number(l.qtyMilli);
    const state = issuedAll && !progress.po ? ('issued' as const) : progress.state;
    const id = Number(l.requestId);
    out.set(id, [...(out.get(id) ?? []), state]);
  }
  return out;
}

/** 需求单进度最后一次变的时刻（SQL 表达式，r 是 purchase_requests）：需求单本身、审批流水、采购单、收货退货单、询价单、核库与核库领用单（作废也算）、解开采购单关联的记号、终止里最晚的 */
export const PROGRESS_AT_SQL = (db: Db) => db`GREATEST(
      r.updated_at,
      (SELECT max(a.created_at) FROM approval_logs a WHERE a.doc_kind = 'purchase_request' AND a.doc_id = r.id),
      (SELECT max(po.updated_at) FROM purchase_request_lines l JOIN purchase_order_line_requests x ON x.request_line_id = l.id
         JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id WHERE l.request_id = r.id),
      (SELECT max(d.updated_at) FROM purchase_request_lines l JOIN purchase_order_line_requests x ON x.request_line_id = l.id
         JOIN inv_doc_lines il ON il.po_line_id = x.po_line_id JOIN inv_docs d ON d.id = il.doc_id WHERE l.request_id = r.id),
      (SELECT max(rd.updated_at) FROM purchase_request_lines l JOIN purchase_order_line_requests x ON x.request_line_id = l.id
         JOIN inv_doc_lines src ON src.po_line_id = x.po_line_id JOIN inv_doc_lines rl ON rl.source_line_id = src.id
         JOIN inv_docs rd ON rd.id = rl.doc_id WHERE l.request_id = r.id),
      (SELECT max(e.updated_at) FROM purchase_request_lines l JOIN sourcing_line_requests sr ON sr.request_line_id = l.id
         JOIN sourcing_lines sl ON sl.id = sr.sourcing_line_id JOIN sourcing_events e ON e.id = sl.event_id WHERE l.request_id = r.id),
      (SELECT max(GREATEST(s.decided_at, s.answered_at)) FROM request_line_stock s WHERE s.request_id = r.id),
      (SELECT max(d.updated_at) FROM request_line_stock s JOIN inv_docs d ON d.id = s.inv_doc_id WHERE s.request_id = r.id),
      (SELECT max(m.at) FROM purchase_request_progress_marks m WHERE m.request_id = r.id),
      (SELECT max(st.decided_at) FROM request_line_stops st WHERE st.request_id = r.id AND st.status = 'approved')
    )`;

/** 待审核不含还在核库的（8.1.10：核完才能审核）；待核库是待审核里还在核库、等部门确认替代的。列表与导出共用（导出的筛选与列表一样，Codex 审查 b3ca67a） */
/** 优先级排序（8.1.31 三档）：紧急 → 较急 → 普通 */
const PRIORITY_RANK = (db: Db, col: ReturnType<Db>) => db`(CASE ${col} WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END)`;

const STOCK_FILTER = (db: Db, f: { status?: RequestStatus; stock?: boolean }) =>
  f.stock ? db`AND r.status = 'submitted' AND r.stock_check IN ('pending', 'confirming')` : f.status === 'submitted' ? db`AND r.stock_check NOT IN ('pending', 'confirming')` : db``;

/**
 * 「待转采购单」的需求行（l 是需求行、r 是它的需求单）：需求单已通过，这一行没在有效的采购单里（撤回的不算）、没被询价单占着，
 * 也没整行从库存领用、补发齐、留好货（docs/DEPT_ASSETS.md 第 7 节），没在等终止确认。待转采购单的行（openLines）、列表上每张单的 openLineIds、「待转采购单」筛选用同一个条件（8.3.8）。
 */
const OPEN_LINE = (db: Db) => db`r.status = 'approved'
      AND ${UNORDERED_LINE(db)}
      AND NOT ${requestLineStopLiveSql(db)}
      AND NOT EXISTS (SELECT 1 FROM sourcing_line_requests sr JOIN sourcing_lines sl ON sl.id = sr.sourcing_line_id
                      JOIN sourcing_events e ON e.id = sl.event_id
                      WHERE sr.request_line_id = l.id AND ${sourcingHolds(db)})`;

/** 还要买（没终止）、还没在有效的采购单里的行（询价中的也算）：一行都没有了才是「已转采购单」（Codex 审查 b4ab05b：询价中的行不算转完） */
const UNORDERED_LINE = (db: Db) => db`NOT EXISTS (SELECT 1 FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id
                      JOIN purchase_orders po ON po.id = pl.po_id
                      WHERE x.request_line_id = l.id AND po.status <> 'cancelled')
      AND ${requestLineIssuedSql(db)} + ${requestLineHeldSql(db)} < l.qty_milli
      AND NOT ${requestLineReleasedSql(db)}
      AND ${requestLineStoppedSql(db)} = 0`;

/** 「待转采购单」筛选（8.3.8）：已通过、还有待转的行的需求单（里面的 l 遮住外层导出时的行） */
const CONVERT_FILTER = (db: Db, convert: boolean | undefined) =>
  convert ? db`AND r.status = 'approved' AND EXISTS (SELECT 1 FROM purchase_request_lines l WHERE l.request_id = r.id AND ${OPEN_LINE(db)})` : db``;

/** 按单号 / 商城单号（不管大小写与分隔符）或物品名称搜（8.2.12 R1）：列表与导出同一个条件 */
const SEARCH_FILTER = (db: Db, q: string | undefined) => {
  if (!q) return db``;
  const qNorm = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const qLike = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return db`AND (${qNorm.length >= 3 ? db`regexp_replace(upper(r.doc_no || ' ' || coalesce(r.external_no, '')), '[^A-Z0-9 ]', '', 'g') LIKE ${`%${qNorm}%`} OR` : db``}
                 EXISTS (SELECT 1 FROM purchase_request_lines sl WHERE sl.request_id = r.id AND sl.name ILIKE ${qLike}))`;
};

export async function summaries(
  db: Db,
  f: {
    ids?: number[];
    /** 采购商城（8.1.31）：按商城单号、来源、更新时间筛 */
    externalNos?: string[];
    source?: 'mall';
    updatedSince?: string;
    status?: RequestStatus;
    /** 待核库（8.1.10）：待审核里还在核库、等部门确认替代的 */
    stock?: boolean;
    /** 待转采购单（8.3.8）：已通过、还有待转的行的 */
    convert?: boolean;
    /** 采购商城（8.1.31）：status 只按状态筛，不套 ERP 待审核队列「不含核库中」的口径 */
    plainStatus?: boolean;
    departmentId?: number;
    requesterOrDept?: { staffId: number; departmentId: number | null };
    from?: string;
    to?: string;
    timezone?: string;
    /** 按单号 / 商城单号（不管大小写与分隔符）或物品名称搜（8.2.12 R1） */
    q?: string;
  },
) {
  // 截单（03）：今天还不能通过的（最早可通过日期在今天以后）；截单关了以后都能通过（按现在的规则）
  const today = f.timezone && (await loadPurchaseRules(db)).cutoffEnabled ? todayIn(f.timezone) : null;
  return db<
    (Omit<PurchaseRequestSummary, 'department' | 'requester' | 'deptConfirm' | 'stockCheck' | 'openLineIds'> & {
      openLineIds: (number | string)[];
      stockCheck: StockCheckState;
      departmentId: number;
      departmentName: string;
      requesterId: number;
      requesterName: string;
      deptConfirm: 'none' | 'pending' | 'confirmed';
      deptHeadId: number | null;
      deptHeadName: string | null;
      deptConfirmedByName: string | null;
      deptConfirmedAt: string | null;
    })[]
  >`
    SELECT r.id, r.doc_no, r.status, r.need_by, r.created_at, r.department_id, d.name AS department_name, r.requester_id, s.display_name AS requester_name,
           r.priority, r.submitted_at, r.approvable_on, r.source, r.external_no, r.updated_at,
           r.dept_confirm, r.dept_head_id, hd.display_name AS dept_head_name, cf.display_name AS dept_confirmed_by_name, r.dept_confirmed_at,
           r.stock_check, r.stock_check_since, r.review_route, r.route_note,
           (r.status = 'submitted' AND r.approvable_on IS NOT NULL AND ${today}::date IS NOT NULL AND r.approvable_on > ${today}::date) AS locked_today,
           (SELECT count(*)::int FROM purchase_request_lines l WHERE l.request_id = r.id) AS line_count,
           coalesce((SELECT string_agg(l.name, '、' ORDER BY l.line_no) FROM purchase_request_lines l WHERE l.request_id = r.id AND l.line_no <= 3), '') AS summary,
           -- 整行终止的（一点没到）不算下单、到货；到过一部分再终止的算到齐
           (SELECT count(*)::int FROM purchase_request_lines l WHERE l.request_id = r.id AND ${requestLineStoppedSql(db)} < l.qty_milli AND EXISTS (
              SELECT 1 FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id
              WHERE x.request_line_id = l.id AND po.status <> 'cancelled')) AS ordered_lines,
           (SELECT count(*)::int FROM purchase_request_lines l WHERE l.request_id = r.id AND ${requestLineStoppedSql(db)} < l.qty_milli AND EXISTS (
              SELECT 1 FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id
              WHERE x.request_line_id = l.id AND po.status <> 'cancelled'
                AND (SELECT coalesce(sum(il.qty_milli), 0) FROM inv_doc_lines il JOIN inv_docs dd ON dd.id = il.doc_id
                     WHERE il.po_line_id = pl.id AND dd.doc_type = 'receipt' AND dd.status = 'confirmed')
                    -- 合并采购的行里自己到过一部分、其余终止了的：到过就算到齐（与 progressOf 一样）
                    >= CASE WHEN ${requestLineStoppedSql(db)} > 0 AND (SELECT count(*) FROM purchase_order_line_requests y WHERE y.po_line_id = pl.id) > 1
                            THEN least(1, pl.base_qty_milli - pl.stopped_milli) ELSE pl.base_qty_milli - pl.stopped_milli END)) AS received_lines,
           -- 待转采购单的行（8.3.8）：列表行、详情上的「转采购单」带这些行
           coalesce((SELECT array_agg(l.id ORDER BY l.line_no) FROM purchase_request_lines l WHERE l.request_id = r.id AND ${OPEN_LINE(db)}), '{}') AS open_line_ids,
           (SELECT count(*)::int FROM purchase_request_lines l WHERE l.request_id = r.id AND ${UNORDERED_LINE(db)}) AS unordered_lines,
           (SELECT count(*)::int FROM request_line_stops st WHERE st.request_id = r.id AND st.status = 'approved') AS stopped_lines,
           (SELECT count(*)::int FROM request_line_stops st WHERE st.request_id = r.id AND st.status = 'pending') AS pending_stops
    FROM purchase_requests r JOIN departments d ON d.id = r.department_id JOIN staff s ON s.id = r.requester_id
    LEFT JOIN staff hd ON hd.id = r.dept_head_id LEFT JOIN staff cf ON cf.id = r.dept_confirmed_by
    WHERE TRUE
      ${f.ids ? db`AND r.id IN ${db(f.ids)}` : db``}
      ${f.externalNos ? db`AND r.external_no IN ${db(f.externalNos)}` : db``}
      ${f.source ? db`AND r.source = ${f.source}` : db``}
      ${f.updatedSince ? db`AND r.updated_at >= ${f.updatedSince}` : db``}
      ${f.status ? db`AND r.status = ${f.status}` : db``}
      ${f.plainStatus ? db`` : STOCK_FILTER(db, f)}
      ${CONVERT_FILTER(db, f.convert)}
      ${f.departmentId ? db`AND r.department_id = ${f.departmentId}` : db``}
      ${f.from && f.timezone ? db`AND (r.created_at AT TIME ZONE ${f.timezone})::date >= ${f.from}` : db``}
      ${f.to && f.timezone ? db`AND (r.created_at AT TIME ZONE ${f.timezone})::date <= ${f.to}` : db``}
      ${f.requesterOrDept ? db`AND ${REQUESTER_OR_DEPT(db, f.requesterOrDept)}` : db``}
      ${SEARCH_FILTER(db, f.q)}
    ${
      f.stock
        ? // 待核库：待核库的在前，进待核库早的在前
          db`ORDER BY (r.stock_check = 'pending') DESC, r.stock_check_since, r.id`
        : f.status === 'submitted'
          ? // 待审核（CG02）：紧急在前 → 期望到货日期早的在前（没填的排后）→ 提交早的在前（与 @shared/requests 的 reviewOrder 一样）
            db`ORDER BY ${PRIORITY_RANK(db, db`r.priority`)}, r.need_by ASC NULLS LAST, r.submitted_at, r.id`
          : db`ORDER BY r.created_at DESC, r.id DESC`
    }
    LIMIT 500`;
}

export const toSummary = (r: Awaited<ReturnType<typeof summaries>>[number]): PurchaseRequestSummary => {
  const { departmentId, departmentName, requesterId, requesterName, deptConfirm, deptHeadId, deptHeadName, deptConfirmedByName, deptConfirmedAt, openLineIds, ...rest } = r;
  return {
    ...rest,
    openLineIds: openLineIds.map(Number),
    department: { id: departmentId, name: departmentName },
    requester: { id: requesterId, name: requesterName },
    deptConfirm: {
      state: deptConfirm,
      head: deptHeadId != null && deptConfirm !== 'none' ? { id: Number(deptHeadId), name: deptHeadName ?? '' } : null,
      confirmedByName: deptConfirmedByName,
      confirmedAt: deptConfirmedAt,
    },
  };
};

/** 能不能替这张单做主管确认 / 主管退回：店主、提交时记着的主管、这个部门现在的主管 */
export const isHeadOf = (me: Awaited<ReturnType<typeof myContext>>, actor: Actor, r: { departmentId: number; deptHeadId: number | null }) =>
  actor.role === 'owner' || (r.deptHeadId != null && Number(r.deptHeadId) === actor.id) || me.headOf.includes(r.departmentId);

export async function listRequests(
  db: Db,
  actor: Actor,
  f: { status?: RequestStatus; stock?: boolean; convert?: boolean; departmentId?: number; from?: string; to?: string; timezone?: string; q?: string },
): Promise<RequestsList> {
  const me = await myContext(db, actor);
  const rows = await summaries(db, { ...f, requesterOrDept: me.canReview || me.canStock ? undefined : { staffId: actor.id, departmentId: me.departmentId } });
  return { requests: rows.map(toSummary), me: { ...me, seesPrices: await seesRequestPricesNow(db, actor) } };
}

export async function getRequest(db: Db, actor: Actor, requestId: number, timezone?: string): Promise<PurchaseRequest> {
  const me = await myContext(db, actor);
  const [row] = await summaries(db, { ids: [requestId], timezone });
  if (!row || !visible(me, actor, { departmentId: row.departmentId, requesterId: row.requesterId, deptHeadId: row.deptHeadId })) throw notFound('需求单不存在');
  const canDeptConfirm = row.status === 'submitted' && row.deptConfirm === 'pending' && isHeadOf(me, actor, row);
  // 核库（8.1.10）：库管核待核库的；替代由提单人、这个部门的主管或店主答复
  const canStockCheck = me.canStock && row.status === 'submitted' && row.stockCheck === 'pending';
  const canAnswerSubstitute = row.status === 'submitted' && row.stockCheck === 'confirming' && (row.requesterId === actor.id || isHeadOf(me, actor, row));
  const [extra] = await db<
    {
      note: string;
      overReason: string;
      pettySource?: PurchaseRequest['pettySource'];
      reviewedByName: string | null;
      reviewedAt: string | null;
      reason: string | null;
      isSynthetic: boolean;
      stockCheckedByName: string | null;
      stockCheckedAt: string | null;
      mall: PurchaseRequest['mall'];
    }[]
  >`
    SELECT r.note,r.petty_source, r.over_reason, rb.display_name AS reviewed_by_name, r.reviewed_at, r.reason, r.is_synthetic, sc.display_name AS stock_checked_by_name, r.stock_checked_at,
           CASE WHEN r.source = 'mall' THEN json_build_object(
             'externalNo', r.external_no, 'contactName', r.contact_name,
             'store', CASE WHEN st.id IS NULL THEN NULL ELSE json_build_object('id', st.id, 'name', st.name) END,
             'entity', CASE WHEN le.id IS NULL THEN NULL ELSE json_build_object('id', le.id, 'name', le.name) END,
             'budgetProject', r.budget_project, 'deliveryAddress', r.delivery_address, 'paymentIntent', r.payment_intent) END AS mall
    FROM purchase_requests r LEFT JOIN staff rb ON rb.id = r.reviewed_by LEFT JOIN staff sc ON sc.id = r.stock_checked_by
    LEFT JOIN stores st ON st.id = r.store_id LEFT JOIN legal_entities le ON le.id = r.entity_id
    WHERE r.id = ${requestId}`;
  const lines = await db<
    (Omit<PurchaseRequest['lines'][number], 'progress' | 'stock' | 'centralStock' | 'reissue'> & {
      progress: RawProgress | null;
      hold: RequestLineHold | null;
      sourcing: { id: number; docNo: string } | null;
      stoppedMilli: number;
      stock: RequestLineStock | null;
      centralRaw: { stockMilli: number; inventoryUnit: string; purchaseUnit: string; factorMilli: number } | null;
    })[]
  >`
    SELECT l.id, l.line_no, l.material_id, m.name AS material_name, l.name, l.purpose, l.qty_milli, l.unit, l.link, l.details,
           l.ref_price_cents, l.note, l.applicant, l.channel,
           CASE WHEN r.source = 'mall' THEN json_build_object(
             'skuCode', l.mall_sku_code, 'priceVersion', l.price_version, 'brandModel', l.brand_model, 'expectedCategory', l.expected_category,
             'reasonText', l.reason_text, 'freightCents', l.freight_cents, 'taxRateBp', l.tax_rate_bp,
             'customKind', l.custom_kind, 'customSpec', l.custom_spec) END AS mall,
           CASE WHEN l.supplier_id IS NULL THEN NULL ELSE json_build_object('id', sp.id, 'name', sp.name) END AS supplier, l.supplier_info,
           coalesce((SELECT json_agg(json_build_object('id', i.image_id, 'url', '/api/erp/images/' || i.image_id) ORDER BY i.sort_no)
                     FROM purchase_request_line_images i WHERE i.request_line_id = l.id), '[]'::json) AS images,
           ${PROGRESS_SQL(db)} AS progress, ${SOURCING_SQL(db)} AS sourcing, ${requestLineStoppedSql(db)} AS stopped_milli,
           ${LINE_STOCK_SQL(db)} AS stock, ${CENTRAL_STOCK_SQL(db)} AS central_raw,
           (SELECT json_build_object('heldMilli', ${requestLineHeldSql(db)}, 'paused', h.paused, 'since', h.held_since)
              FROM request_holds h WHERE h.request_line_id = l.id AND h.need_milli > 0) AS hold
    FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
    LEFT JOIN materials m ON m.id = l.material_id LEFT JOIN suppliers sp ON sp.id = l.supplier_id
    WHERE l.request_id = ${requestId} ORDER BY l.line_no`;
  const approvals = await db<PurchaseRequest['approvals']>`
    SELECT a.id, a.action, s.display_name AS actor_name, a.reason, a.created_at
    FROM approval_logs a JOIN staff s ON s.id = a.actor_id WHERE a.doc_kind = 'purchase_request' AND a.doc_id = ${requestId} ORDER BY a.id`;
  // 总仓结存只在还没结束的需求单上给（现在的结存，CK9、CK17）
  const live = row.status === 'submitted' || row.status === 'returned';
  // 到货与补发（8.2.32 R1）：下了采购单的行
  const reissue = await reissueByLines(
    db,
    lines.filter((l) => l.progress).map((l) => Number(l.id)),
  );
  return {
    ...toSummary(row),
    ...extra!,
    ...(extra?.pettySource && !(await seesRequestPricesNow(db, actor)) && Number(row.requesterId) !== actor.id ? { pettySource: null } : {}),
    canDeptConfirm,
    canStockCheck,
    canAnswerSubstitute,
    // 超过免审批天数、由总经办批的（docs/DEPT_ASSETS.md 第 7 节）：审批走到哪了
    overApproval: row.reviewRoute === 'gmo' ? await approvalBrief(db, 'purchase_request', requestId) : null,
    lines: lines.map(({ sourcing, centralRaw, stoppedMilli, ...l }) => {
      const stock = lineStockOf(l.stock);
      const progress = progressOf(l.progress, sourcing, { qtyMilli: l.qtyMilli, stoppedMilli });
      // 整行从库存领用、没下采购单的：进度是「已领用」
      const issuedAll = !!stock?.issueDoc && !stock.issueDoc.voided && stock.issuedQtyMilli >= Number(l.qtyMilli);
      return {
        ...l,
        stock,
        centralStock: live ? centralStockOf(centralRaw, l.unit) : null,
        progress: issuedAll && !progress.po ? { ...progress, state: 'issued' as const } : progress,
        reissue: reissue.get(Number(l.id)) ?? null,
      };
    }),
    approvals,
  };
}

/** 已通过、还没下单、也没被询价单占着的需求行（转采购单、发起询价用；ids 给了就只取这些） */
export async function openLines(db: Db, ids?: number[]): Promise<OpenRequestLine[]> {
  const rows = await db<(Omit<OpenRequestLine, 'department'> & { departmentId: number; departmentName: string })[]>`
    SELECT l.id, r.id AS request_id, r.doc_no AS request_no, r.department_id, d.name AS department_name, s.display_name AS requester_name,
           l.material_id, m.name AS material_name, l.name, l.purpose, l.qty_milli, l.unit, l.link, l.details, l.ref_price_cents,
           r.priority, r.need_by, r.submitted_at, l.applicant, l.channel,
           CASE WHEN l.supplier_id IS NULL THEN NULL ELSE json_build_object('id', sp.id, 'name', sp.name) END AS supplier, l.supplier_info,
           coalesce((SELECT json_agg(json_build_object('id', i.image_id, 'url', '/api/erp/images/' || i.image_id) ORDER BY i.sort_no)
                     FROM purchase_request_line_images i WHERE i.request_line_id = l.id), '[]'::json) AS images,
           ${requestLineIssuedSql(db)} AS issued_qty_milli, ${requestLineHeldSql(db)} AS held_qty_milli,
           -- 商城需求选定的成交方案（8.1.51）：转采购单时带上供应商与含税单价
           (SELECT json_build_object('supplierId', q.supplier_id, 'supplierName', q.supplier_name, 'unitPriceCents', q.unit_price_cents,
                                     'taxRateBp', q.tax_rate_bp, 'leadDays', q.lead_days)
              FROM mall_request_quotes q WHERE q.line_id = l.id AND q.status = 'selected') AS plan
    FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
    JOIN departments d ON d.id = r.department_id JOIN staff s ON s.id = r.requester_id
    LEFT JOIN materials m ON m.id = l.material_id LEFT JOIN suppliers sp ON sp.id = l.supplier_id
    -- 整行从库存领用、补发齐了的不再转采购（8.1.10；8.2.6 起补发也算）：条件与列表的 openLineIds 同一份（OPEN_LINE）
    WHERE ${OPEN_LINE(db)}
      ${ids ? db`AND l.id IN ${db(ids)}` : db``}
    ORDER BY ${PRIORITY_RANK(db, db`r.priority`)}, r.need_by ASC NULLS LAST, r.submitted_at, r.id, l.line_no
    LIMIT 500`;
  return rows.map(({ departmentId, departmentName, ...r }) => ({
    ...r,
    issuedQtyMilli: Number(r.issuedQtyMilli),
    heldQtyMilli: Number(r.heldQtyMilli),
    department: { id: departmentId, name: departmentName },
  }));
}

/** 提需求单要用的选项。物料只列库存物料里在用的（采购单只能下这些） */
export async function requestMeta(db: Db, actor: Actor): Promise<RequestMeta> {
  const me = await myContext(db, actor);
  const rules = await loadExpenseRules(db);
  const departments = await db<RequestMeta['departments']>`SELECT id, name FROM departments WHERE active ORDER BY sort_order, id`;
  const materials = await db<RequestMeta['materials']>`
    SELECT id, code, name, category, specification, purchase_unit, inventory_unit FROM materials WHERE active AND tracked ORDER BY code`;
  const purchase = await loadPurchaseRules(db);
  // 申请人选供应商用（2026-12-09 需求 5）：只给在用供应商的编号与名称，不带价格、账户
  const suppliers = await db<RequestMeta['suppliers']>`SELECT id, code, name FROM suppliers WHERE active ORDER BY code, id`;
  return {
    purposes: rules.purposes,
    departments,
    materials,
    suppliers,
    me: { ...me, seesPrices: await seesRequestPricesNow(db, actor) },
    cutoff: { enabled: purchase.cutoffEnabled, time: purchase.cutoffTime },
  };
}

// ───────────────────────── 提交与修改 ─────────────────────────

const LineInput = z.object({
  materialId: id.nullable().default(null),
  name: z.string().trim().min(1, '请填写产品名').max(40, '产品名最多 40 个字'),
  purpose: z.string().trim().min(1, '请选择用途').max(20),
  qtyMilli: z.number().int().positive('数量必须大于 0').max(1_000_000_000),
  unit: z.string().trim().min(1, '请填写单位').max(8, '单位最多 8 个字'),
  link: z.string().trim().max(500, '链接最多 500 个字').default(''),
  details: z.string().trim().max(200, '详情最多 200 个字').default(''),
  refPriceCents: z.number().int().min(0).max(100_000_000).nullable().default(null),
  note: z.string().trim().max(100).default(''),
  imageIds: z.array(id).max(MAX_LINE_IMAGES, `每一行最多 ${MAX_LINE_IMAGES} 张图片`).default([]),
  /**
   * 供应商（店主 2026-12-09《ERP 供应链模块优化》需求 5，docs/ERP_SUPPLY_1209.md 第 9 节）：申请人自己写，随需求单走到审核、询价、转采购单。
   * 档案里有的选 supplierId；档案里没有的写一段供应商信息（名称、联系人、电话）。都是选填（待确认 ES7）
   */
  supplierId: id.nullable().default(null),
  supplierInfo: z.string().trim().max(100, '供应商信息最多 100 个字').default(''),
});

const BodyInput = z.object({
  departmentId: id.nullable().default(null),
  needBy: docDateSchema.nullable().default(null),
  /** 采购优先级（02，CG02）：紧急 / 普通，默认普通 */
  priority: z.enum(REQUEST_PRIORITIES).default('normal'),
  note: z.string().trim().max(200).default(''),
  /** 超过免审批天数时写的原因（DA7）；没超的不用写 */
  overReason: z.string().trim().max(200, '原因最多 200 个字').optional(),
  lines: z.array(LineInput).min(1, '至少一行').max(50, '一张需求单最多 50 行'),
});
const CreateInput = BodyInput.extend({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });

/** 采购商城带来的行（8.1.31）：意向供应商与商城的几项，写进同一张需求单 */
export interface MallLineExtra {
  pettyUnitCents: number | null;
  supplierId: number | null;
  mallSkuCode: string;
  priceVersion: string;
  brandModel: string;
  expectedCategory: string;
  reasonText: string;
  freightCents: number | null;
  taxRateBp: number | null;
  customKind: MallCustomKind | null;
  customSpec: MallCustomSpec | null;
}
/** 写进需求单的一行：填单的（供应商两项可带）、商城与导入的（意向供应商在 MallLineExtra 里，没有供应商信息） */
export type LineWrite = Omit<z.infer<typeof LineInput>, 'supplierId' | 'supplierInfo'> & Partial<MallLineExtra> & { supplierInfo?: string };

/**
 * 校验明细行。商城来的（mall）：新产品不要求链接与图片（店主 2026-11-24 定：自主申请不强制），意向供应商要存在、在用
 */
export async function validateLines(db: Db, lines: LineWrite[], opts: { mall?: boolean } = {}) {
  const rules = await loadExpenseRules(db);
  const matIds = [...new Set(lines.map((l) => l.materialId).filter((x): x is number => x !== null))];
  const mats = matIds.length
    ? new Map((await db<{ id: number; name: string; active: boolean; tracked: boolean }[]>`SELECT id, name, active, tracked FROM materials WHERE id IN ${db(matIds)}`).map((m) => [m.id, m]))
    : new Map<number, { id: number; name: string; active: boolean; tracked: boolean }>();
  const imageIds = [...new Set(lines.flatMap((l) => l.imageIds))];
  // 只能挂需求单、采购单用的图片（v0.7.31 迁移 079：合同扫描件另存，挂不上）
  const images = imageIds.length ? new Set((await db<{ id: number }[]>`SELECT id FROM erp_images WHERE id IN ${db(imageIds)} AND scope = 'general'`).map((r) => Number(r.id))) : new Set<number>();
  for (const l of lines) {
    if (!rules.purposes.includes(l.purpose)) throw unprocessable('PURPOSE_INVALID', `用途只能从固定选项里选：${rules.purposes.join('、')}`);
    if (l.materialId !== null) {
      const m = mats.get(l.materialId);
      if (!m || !m.active || !m.tracked) throw unprocessable('MATERIAL_INACTIVE', '选的物料不存在、已停用或不是库存物料');
    } else if (!opts.mall) {
      // 新产品：图片与链接为必填（12 条自检第 12 条）
      if (!/^https?:\/\/\S+$/i.test(l.link)) throw unprocessable('LINK_REQUIRED', `「${l.name}」是新产品，请填写参考链接（http 或 https 开头）`);
      if (l.imageIds.length === 0) throw unprocessable('IMAGE_REQUIRED', `「${l.name}」是新产品，请至少上传一张图片`);
    }
    if (l.link && !/^https?:\/\/\S+$/i.test(l.link)) throw unprocessable('LINK_INVALID', `「${l.name}」的链接要以 http 或 https 开头`);
    if (new Set(l.imageIds).size !== l.imageIds.length) throw badRequest('同一张图片在一行里只能出现一次');
    for (const i of l.imageIds) if (!images.has(i)) throw unprocessable('IMAGE_NOT_FOUND', '有图片没有上传成功，请重新上传');
  }
  const supplierIds = [...new Set(lines.map((l) => l.supplierId ?? null).filter((x): x is number => x !== null))];
  if (supplierIds.length) {
    const ok = new Set((await db<{ id: number }[]>`SELECT id FROM suppliers WHERE id IN ${db(supplierIds)} AND active`).map((r) => Number(r.id)));
    for (const sid of supplierIds) if (!ok.has(sid)) throw unprocessable('SUPPLIER_INACTIVE', '选的供应商不存在或已停用');
  }
}

export async function writeLines(tx: Db, requestId: number, lines: LineWrite[]) {
  let lineNo = 0;
  for (const l of lines) {
    lineNo += 1;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO purchase_request_lines (request_id, line_no, material_id, name, purpose, qty_milli, unit, link, details, ref_price_cents, note,
                                          supplier_id, supplier_info, mall_sku_code, price_version, brand_model, expected_category, reason_text, freight_cents, tax_rate_bp,
                                          custom_kind, custom_spec, petty_unit_cents)
      VALUES (${requestId}, ${lineNo}, ${l.materialId}, ${l.name}, ${l.purpose}, ${l.qtyMilli}, ${l.unit}, ${l.link}, ${l.details}, ${l.refPriceCents}, ${l.note},
              ${l.supplierId ?? null}, ${l.supplierInfo ?? ''}, ${l.mallSkuCode ?? ''}, ${l.priceVersion ?? ''}, ${l.brandModel ?? ''}, ${l.expectedCategory ?? ''}, ${l.reasonText ?? ''},
              ${l.freightCents ?? null}, ${l.taxRateBp ?? null}, ${l.customKind ?? null}, ${l.customSpec ? tx.json(l.customSpec as never) : null}, ${l.pettyUnitCents ?? null})
      RETURNING id`;
    let sort = 0;
    for (const imageId of l.imageIds) {
      sort += 1;
      await tx`INSERT INTO purchase_request_line_images (request_line_id, sort_no, image_id) VALUES (${row!.id}, ${sort}, ${imageId})`;
    }
  }
}

/** 需求单记在哪个部门：部门申购只能是员工档案里的所属部门；店主或审核的人可以替任何部门提 */
export async function resolveDepartment(db: Db, actor: Actor, wanted: number | null) {
  const me = await myContext(db, actor);
  const free = actor.role === 'owner' || me.canReview;
  const deptId = free ? (wanted ?? me.departmentId) : me.departmentId;
  if (!deptId) throw unprocessable('DEPARTMENT_REQUIRED', free ? '请选择部门' : '你的员工档案里还没有填所属部门，请店主在后台员工里补上');
  if (!free && wanted !== null && wanted !== me.departmentId) throw forbidden('只能给自己的部门提需求单');
  const [d] = await db<{ active: boolean }[]>`SELECT active FROM departments WHERE id = ${deptId}`;
  if (!d?.active) throw unprocessable('DEPARTMENT_INVALID', '部门不存在或已停用');
  return deptId;
}

/**
 * 部门主管确认（8.0.17，LC1、LC11、LC12）：这次提交要不要主管先确认、由谁确认。提交时算好记在单上（之后改规则、换主管不影响已经提交的单）。
 *   · 规则「不要」、部门没设主管或主管停用了：不用确认；
 *   · 「估价达到询价门槛的」：各行「参考价 × 数量」之和（没填参考价的行不算）达到采购规则里的询价门槛才要；门槛是 0 就都不要；
 *   · 提单人就是主管、或店主提的：算已确认。
 */
export async function deptConfirmFor(
  db: Db,
  deptId: number,
  actor: Actor,
  lines: { qtyMilli: number; refPriceCents: number | null }[],
  /** 采购商城来的（8.1.31，店主 2026-11-24 定「全部需求单都审」）：不看规则与金额，部门有主管就要他确认 */
  always = false,
): Promise<{ state: 'none' | 'pending' | 'confirmed'; headId: number | null }> {
  const rules = await loadPurchaseRules(db);
  if (rules.deptConfirm === 'off' && !always) return { state: 'none', headId: null };
  const [d] = await db<{ headId: number | null; headActive: boolean | null }[]>`
    SELECT d.head_id, h.active AS head_active FROM departments d LEFT JOIN staff h ON h.id = d.head_id WHERE d.id = ${deptId}`;
  if (!d?.headId || !d.headActive) return { state: 'none', headId: null };
  if (rules.deptConfirm === 'threshold' && !always) {
    const estimate = lines.reduce((sum, l) => sum + (l.refPriceCents === null ? 0 : Math.round((l.qtyMilli * l.refPriceCents) / 1000)), 0);
    if (rules.quoteThresholdCents <= 0 || estimate < rules.quoteThresholdCents) return { state: 'none', headId: null };
  }
  const headId = Number(d.headId);
  return { state: actor.id === headId || actor.role === 'owner' ? 'confirmed' : 'pending', headId };
}

// 03 零采转正式需求必须经过现有主管环节。原申请人、代填人和店主都不能替本人确认。
async function formalConfirm(db: Db, deptId: number, actor: Actor, requesterId: number, lines: LineWrite[]) {
  const { headId } = await deptConfirmFor(db, deptId, actor, lines, true);
  if (!headId || headId === requesterId || headId === actor.id) throw conflict('PETTY_HEAD_REQUIRED', '请先配置在岗且独立的部门主管，保留草稿后再提交。');
  return { state: 'pending' as const, headId };
}

/**
 * 每日截单（03，CG03）：截单时间以后（含，门店时区）提交的需求单，最早第二天才能通过；截单前提交或没开截单的为空（随时能审）。
 * 提交时算好记在单上，之后改截单时间不影响已经提交的单。
 */
export async function approvableOnFor(db: Db, timezone: string, at: Date = new Date()): Promise<string | null> {
  const rules = await loadPurchaseRules(db);
  if (!rules.cutoffEnabled) return null;
  return clockIn(timezone, at) >= rules.cutoffTime ? shiftDate(todayIn(timezone), 1) : null;
}

/**
 * 看不到价的人提的行（店主 2026-12-13，shared/request-prices.ts）：填单页上没有「参考单价」可填，行上空着的参考单价由系统补——
 * 改单时沿用原单上同一样东西（同物料、同名、同单位）的参考单价，再不然取物料档案的参考价（按采购单位，单位对得上才取）；都没有就空着。
 * 主管确认的金额门槛、之后的询价与转采购单照样有数可依。看得到价的人填什么是什么，不动。
 * 请求的摘要在这之前按页面原样提交的内容算，原样重提认得出来。
 */
async function withRefPrices<T extends { materialId: number | null; name: string; unit: string; refPriceCents: number | null }>(tx: Db, actor: Actor, lines: T[], requestId?: number): Promise<T[]> {
  if (lines.every((l) => l.refPriceCents !== null) || (await seesRequestPricesNow(tx, actor))) return lines;
  const old = requestId
    ? await tx<{ materialId: number | null; name: string; unit: string; refPriceCents: number }[]>`
        SELECT material_id, name, unit, ref_price_cents FROM purchase_request_lines WHERE request_id = ${requestId} AND ref_price_cents IS NOT NULL ORDER BY line_no`
    : [];
  const matIds = [...new Set(lines.map((l) => l.materialId).filter((x): x is number => x !== null))];
  const mats = matIds.length
    ? new Map(
        (
          await tx<{ id: number; unit: string; refPriceCents: number }[]>`
          SELECT id, purchase_unit AS unit, ref_price_cents FROM materials WHERE id IN ${tx(matIds)} AND ref_price_cents IS NOT NULL`
        ).map((m) => [Number(m.id), m]),
      )
    : new Map<number, { id: number; unit: string; refPriceCents: number }>();
  return lines.map((l) => {
    if (l.refPriceCents !== null) return l;
    const at = old.findIndex((o) => (o.materialId === null ? null : Number(o.materialId)) === l.materialId && o.name === l.name && o.unit === l.unit);
    // 原单上的一行只沿用一次（同一样东西拆成两行的各对各的）
    const kept = at >= 0 ? old.splice(at, 1)[0]! : null;
    const m = l.materialId === null ? undefined : mats.get(l.materialId);
    const price = kept ? Number(kept.refPriceCents) : m && m.unit === l.unit ? Number(m.refPriceCents) : null;
    return price === null ? l : { ...l, refPriceCents: price };
  });
}

/** 后加的、取默认值的字段不进摘要（2026-12-09 需求 5 的供应商两项）：升级前提交、「结果待确认」的需求单升级后原样重提照样认得出 */
const lineForHash = (l: z.infer<typeof LineInput>) => ({ ...l, supplierId: l.supplierId ?? undefined, supplierInfo: l.supplierInfo || undefined });

export async function createRequest(deps: Deps, raw: unknown, actor: Actor, ip?: string) {
  const input = parse(CreateInput, raw);
  // 这一页的草稿（供应链二次整改 03）：提交成功时在同一个事务里关掉。另外解析，不算进原请求的摘要——
  // 升级前记在本机的「结果待确认」没有这一项，原样重提时摘要要与当时的一样
  const { draftKey } = parse(DraftRef, raw);
  const requestHash = hashRequest({ ...input, clientKey: undefined, lines: input.lines.map(lineForHash) });
  const findExisting = async (db: Db) => {
    const [row] = await db<{ opType: string; requestHash: string; refId: number }[]>`SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${input.clientKey}`;
    if (!row) return null;
    if (row.opType !== 'purchase_request' || row.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一张不同的单据，请刷新页面后重新填写');
    return row.refId;
  };
  let requestId: number;
  let replayed = false;
  try {
    const r = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockOpKey(tx, input.clientKey);
      const existing = await findExisting(tx);
      if (existing) return { id: existing, replayed: true };
      await assertNotFenced(tx, input.clientKey, 'purchase_request', erpOpAbandoned);
      const deptId = await resolveDepartment(tx, actor, input.departmentId);
      await validateLines(tx, input.lines);
      const lines = await withRefPrices(tx, actor, input.lines);
      const docNo = await nextDocNo(tx, 'purchase_request', 'XQ', todayIn(deps.config.timezone));
      const approvableOn = await approvableOnFor(tx, deps.config.timezone);
      const [source] = draftKey
        ? await tx<
            { pettySource: NonNullable<PurchaseRequest['pettySource']>; closed: boolean }[]
          >`SELECT petty_source,closed_at IS NOT NULL AS closed FROM erp_drafts WHERE key=${draftKey} AND staff_id=${actor.id} AND petty_source IS NOT NULL FOR UPDATE`
        : [];
      const route = await decideRoute(tx, deps.config.timezone, { departmentId: deptId, actor, lines, overReason: input.overReason, note: input.note, allowed: !source });
      const confirm = source
        ? await formalConfirm(tx, deptId, actor, actor.id, lines)
        : route.route === 'standard'
          ? await deptConfirmFor(tx, deptId, actor, lines)
          : { state: 'none' as const, headId: null };
      if (source?.closed) throw conflict('DRAFT_CLOSED', '零采草稿已提交或已删除，请查回原单。');
      if (source) {
        const [store] = await tx`SELECT 1 FROM stores WHERE id=${activeRequestStore()} AND id=${source.pettySource.storeId} AND entity_id=${source.pettySource.entityId} AND active`;
        if (!store || source.pettySource.departmentId !== deptId) throw conflict('PETTY_SOURCE_CHANGED', '门店、主体或承担部门与转入的零采不一致，请核对。');
      }
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO purchase_requests (doc_no, department_id, requester_id, need_by, note, status, client_key, priority, approvable_on,
                                       dept_confirm, dept_head_id, dept_confirmed_by, dept_confirmed_at,petty_source)
        VALUES (${docNo}, ${deptId}, ${actor.id}, ${input.needBy}, ${input.note}, 'submitted', ${input.clientKey}, ${input.priority}, ${approvableOn},
                ${confirm.state}, ${confirm.headId}, ${confirm.state === 'confirmed' ? actor.id : null}, ${confirm.state === 'confirmed' ? tx`now()` : null},${source ? tx.json(source.pettySource as never) : null})
        RETURNING id`;
      await writeLines(tx, row!.id, lines);
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'purchase_request', ${requestHash}, ${row!.id}, ${actor.id})`;
      await logApproval(tx, 'purchase_request', row!.id, 'create', actor.id);
      await logApproval(tx, 'purchase_request', row!.id, 'submit', actor.id);
      // 先留货，再照定好的路走：不用审批的直接通过、超量的交总经办、其余照旧（主管确认、核库、采购审核）
      await applyRoute(tx, deps.config.timezone, Number(row!.id), actor, route);
      await closeDraftsOnSubmit(tx, actor.id, { draftKey });
      await writeAudit(tx, { staffId: actor.id, action: 'purchase_request', targetType: 'purchase_request', targetId: row!.id, detail: { docNo, lines: input.lines.length }, ip });
      return { id: row!.id, replayed: false };
    });
    requestId = r.id;
    replayed = r.replayed;
  } catch (error) {
    if (isUniqueViolation(error, 'idempotency_keys_pkey') || isUniqueViolation(error, 'purchase_requests_client_key_key')) {
      const existing = await findExisting(deps.sql);
      if (!existing) throw error;
      requestId = existing;
      replayed = true;
    } else throw error;
  }
  return { request: await getRequest(deps.sql, actor, requestId, deps.config.timezone), replayed };
}

export async function lockRequest(tx: Db, requestId: number) {
  const [r] = await tx<
    {
      id: number;
      status: RequestStatus;
      requesterId: number;
      departmentId: number;
      docNo: string;
      approvableOn: string | null;
      priority: RequestPriority;
      reviewRoute: PurchaseRequestSummary['reviewRoute'];
      deptConfirm: 'none' | 'pending' | 'confirmed';
      deptHeadId: number | null;
      stockCheck: StockCheckState;
      source: PurchaseRequestSummary['source'];
      fromPetty: boolean;
      /** 退回 / 不采购 / 撤回的原因（终止申购记「终止：」开头） */
      reason: string | null;
    }[]
  >`
    SELECT id, status, requester_id, department_id, doc_no, approvable_on, priority, dept_confirm, dept_head_id, stock_check, source, reason, review_route, petty_source IS NOT NULL AS from_petty
    FROM purchase_requests WHERE id = ${requestId} FOR UPDATE`;
  if (!r) throw notFound('需求单不存在');
  return r;
}

/** 提交后、退回后由提单人修改（整单替换明细），改完回到待审核 */
export async function updateRequest(deps: Deps, requestId: number, raw: unknown, actor: Actor, ip?: string) {
  const input = parse(BodyInput, raw);
  const { draftKey } = parse(DraftRef, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const r = await lockRequest(tx, requestId);
    if (r.requesterId !== actor.id && actor.role !== 'owner') throw forbidden('只能改自己提的需求单');
    if (r.status !== 'submitted' && r.status !== 'returned') throw conflict('INVALID_STATE', '需求单已结束审核，不能再改');
    // 采购商城来的单：明细带着 SKU、价格版本、意向供应商与商城的几项，ERP 的填单页改不了这些（改了会丢）——
    // 不在这里改；退回的撤回以后在商城里重新提
    if (r.source === 'mall') throw conflict('MALL_EDIT_IN_SHOP', '采购商城提的需求单不能在这里改：退回的请撤回，再到「采购商城 → 我的采购需求」按原单再提一张');
    if (input.departmentId !== null && input.departmentId !== r.departmentId) throw badRequest('需求单的部门不能改，请撤回后重新提');
    // 核库（8.1.10）：已经有行从库存领用的不能再改（数据库守卫兜底）；没领用的核库结果随明细一起换掉，改完重新看要不要核库
    if (await hasIssuedLines(tx, requestId)) throw conflict('STOCK_ISSUED_LOCKED', '这张需求单已经有行从库存领用，不能再改；剩下的不要了可以撤回');
    await validateLines(tx, input.lines);
    // 看不到价的人改单：原来的参考单价页面没带回来，删行之前先照原单补上
    const lines = await withRefPrices(tx, actor, input.lines, requestId);
    await clearStockDecisions(tx, requestId);
    // 改单算重新提交：原来留的货放掉、重新排队（docs/DEPT_ASSETS.md 第 7 节）
    const nextMaterials = lines.flatMap((l) => (l.materialId === null ? [] : [l.materialId]));
    const freed = await dropHolds(tx, requestId, nextMaterials, actor.id);
    await closeApproval(tx, 'purchase_request', requestId, actor);
    const route = await decideRoute(tx, deps.config.timezone, {
      departmentId: r.departmentId,
      actor,
      lines,
      overReason: input.overReason,
      note: input.note,
      allowed: !r.fromPetty,
      exceptRequestId: requestId,
    });
    await tx`DELETE FROM purchase_request_line_images WHERE request_line_id IN (SELECT id FROM purchase_request_lines WHERE request_id = ${requestId})`;
    await tx`DELETE FROM purchase_request_lines WHERE request_id = ${requestId}`;
    await writeLines(tx, requestId, lines);
    // 修改、退回后再提交都算重新提交：提交时间与截单后的最早可通过日期按这一次算（03）
    const approvableOn = await approvableOnFor(tx, deps.config.timezone);
    // 主管确认（8.0.17）：重新提交按这一次的内容与现在的规则、主管重新算；原来确认过的要重新确认
    const confirm = r.fromPetty
      ? await formalConfirm(tx, r.departmentId, actor, r.requesterId, lines)
      : route.route === 'standard'
        ? await deptConfirmFor(tx, r.departmentId, actor, lines)
        : { state: 'none' as const, headId: null };
    await tx`
      UPDATE purchase_requests SET need_by = ${input.needBy}, note = ${input.note}, priority = ${input.priority}, status = 'submitted', reason = NULL,
             submitted_at = now(), approvable_on = ${approvableOn}, updated_at = now(),
             dept_confirm = ${confirm.state}, dept_head_id = ${confirm.headId},
             dept_confirmed_by = ${confirm.state === 'confirmed' ? actor.id : null}, dept_confirmed_at = ${confirm.state === 'confirmed' ? tx`now()` : null}
      WHERE id = ${requestId}`;
    await logApproval(tx, 'purchase_request', requestId, r.status === 'returned' ? 'submit' : 'revise', actor.id);
    await applyRoute(tx, deps.config.timezone, requestId, actor, route);
    // 这次不要了的那几样，放出来的先补给后面排队的
    await settleHolds(tx, freed, { cause: 'free', actorId: actor.id });
    // 改好提交了：这张需求单的修改草稿（自己的）关掉
    await closeDraftsOnSubmit(tx, actor.id, { draftKey, requestId });
  });
  await writeAudit(deps.sql, { staffId: actor.id, action: 'purchase_request', targetType: 'purchase_request', targetId: requestId, detail: { action: 'update' }, ip });
  return getRequest(deps.sql, actor, requestId, deps.config.timezone);
}

export async function actOnRequest(deps: Deps, requestId: number, action: 'approve' | 'return' | 'reject' | 'cancel' | 'dept-confirm' | 'dept-return', raw: unknown, actor: Actor, ip?: string) {
  const reason = action === 'approve' || action === 'dept-confirm' ? '' : parse(ReasonInput, raw).reason;
  const fixItems = action === 'return' ? parse(ReturnInput, raw).fixItems : [];
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const r = await lockRequest(tx, requestId);
    switch (action) {
      // 部门主管确认 / 退回（8.0.17，LC1、LC13）：与审核一样只锁需求单一行。能做的人：店主、提交时记着的主管、这个部门现在的主管
      case 'dept-confirm':
      case 'dept-return': {
        const me = await myContext(tx, actor);
        if (!isHeadOf(me, actor, r)) throw forbidden('只有这个部门的主管（或店主）能做主管确认');
        if (
          r.fromPetty &&
          (actor.id === r.requesterId ||
            actor.id !== r.deptHeadId ||
            !(await tx`SELECT 1 FROM departments d JOIN staff h ON h.id=d.head_id WHERE d.id=${r.departmentId} AND h.active AND h.id=${actor.id}`)[0])
        )
          throw forbidden('零采转入单由在岗且独立的原主管确认，主管有变请重新提交');
        if (action === 'dept-confirm') {
          if (r.deptConfirm === 'confirmed') return;
          if (r.status !== 'submitted' || r.deptConfirm !== 'pending') throw conflict('INVALID_STATE', '这张需求单现在不用主管确认');
          await tx`UPDATE purchase_requests SET dept_confirm = 'confirmed', dept_confirmed_by = ${actor.id}, dept_confirmed_at = now(), updated_at = now() WHERE id = ${requestId}`;
          await logApproval(tx, 'purchase_request', requestId, 'approve', actor.id, '部门主管确认');
          // 主管确认以后看要不要核库（8.1.10，CK13）
          await enterStockCheck(tx, requestId);
          return;
        }
        if (r.status === 'returned') return;
        if (r.status !== 'submitted' || r.deptConfirm !== 'pending') throw conflict('INVALID_STATE', '只有等主管确认的需求单可以由主管退回');
        await tx`UPDATE purchase_requests SET status = 'returned', reason = ${`主管退回：${reason}`}, updated_at = now() WHERE id = ${requestId}`;
        await logApproval(tx, 'purchase_request', requestId, 'return', actor.id, `主管退回：${reason}`);
        return settleRequestHolds(tx, requestId, { cause: 'free', actorId: actor.id });
      }
      case 'approve':
        if (!can(actor, 'request.review')) throw forbidden('当前账号不能审核需求单');
        if (r.status === 'approved') return;
        if (r.fromPetty && actor.id === r.requesterId) throw forbidden('不能审核自己从零采转入的需求');
        if (r.status !== 'submitted') throw conflict('INVALID_STATE', '只有待审核的需求单可以通过');
        if (r.reviewRoute === 'gmo') throw conflict('OVER_LIMIT_APPROVAL', '这张申购超过免审批天数，由总经办在「审批」里批，不用采购审核');
        // 主管确认（8.0.17，LC1）：要主管先确认的，确认以前不能通过（可以退回或定为不采购）
        if (r.deptConfirm === 'pending') {
          const [h] = r.deptHeadId ? await tx<{ name: string }[]>`SELECT display_name AS name FROM staff WHERE id = ${r.deptHeadId}` : [];
          throw conflict('DEPT_CONFIRM_REQUIRED', `这张需求单要部门主管${h ? `（${h.name}）` : ''}先确认，确认以后才能审核通过（可以先退回或定为不采购）`, { headId: r.deptHeadId });
        }
        // 核库（8.1.10，CK14）：库管核完（替代等部门答复完）才能通过
        if (stockCheckOpen(r.stockCheck)) {
          throw conflict(
            'STOCK_CHECK_PENDING',
            r.stockCheck === 'pending'
              ? '这张需求单在等库管核库（看总仓有没有货），核完以后才能审核通过（可以先定为不采购）'
              : '这张需求单在等部门确认库管提议的替代品，答复以后才能审核通过（可以先定为不采购）',
          );
        }
        // 每日截单（03，CG03）：截单后提交的当天不能通过（退回、不采购不受限）；截单关了以后不再拦（按现在的规则）
        if (r.approvableOn && r.approvableOn > todayIn(deps.config.timezone) && (await loadPurchaseRules(tx)).cutoffEnabled) {
          throw conflict('CUTOFF_LOCKED', `这张需求单是截单以后提交的，今天不能审核通过，${r.approvableOn} 起可以通过（可以先退回或定为不采购）`, { approvableOn: r.approvableOn });
        }
        await tx`UPDATE purchase_requests SET status = 'approved', reviewed_by = ${actor.id}, reviewed_at = now(), reason = NULL, updated_at = now() WHERE id = ${requestId}`;
        await closeDraftsOfRequest(tx, requestId);
        return logApproval(tx, 'purchase_request', requestId, 'approve', actor.id);
      case 'return':
        if (!can(actor, 'request.review')) throw forbidden('当前账号不能审核需求单');
        if (r.status === 'returned') return;
        if (r.status !== 'submitted') throw conflict('INVALID_STATE', '只有待审核的需求单可以退回');
        // 核库（8.1.10）：核库没完的不退回；已经有行领用的不能退回修改（领用的行不能再改）
        if (stockCheckOpen(r.stockCheck)) throw conflict('STOCK_CHECK_PENDING', '这张需求单还在核库，核完以后才能退回（可以先定为不采购）');
        if (await hasIssuedLines(tx, requestId)) throw conflict('STOCK_ISSUED_LOCKED', '这张需求单已经有行从库存领用，不能退回修改；剩下的可以通过或定为不采购');
        // 商城来的（8.2.6，需求变更文档 v0.2 §4.5）：不允许只写一句整体意见，至少标一项「本次必补」
        if (r.source === 'mall' && !fixItems.length) throw unprocessable('FIX_ITEMS_REQUIRED', '商城提的需求单退回时要逐项标「本次必补」（至少一项），部门照着补');
        const marked = await recordFixItems(tx, requestId, fixItems, actor.id);
        await tx`UPDATE purchase_requests SET status = 'returned', reason = ${reason}, updated_at = now() WHERE id = ${requestId}`;
        await logApproval(tx, 'purchase_request', requestId, 'return', actor.id, marked ? `${reason}（${marked}）`.slice(0, 500) : reason);
        await closeApproval(tx, 'purchase_request', requestId, actor);
        return settleRequestHolds(tx, requestId, { cause: 'free', actorId: actor.id });
      case 'reject':
        if (!can(actor, 'request.review')) throw forbidden('当前账号不能审核需求单');
        if (r.status === 'rejected') return;
        if (r.status !== 'submitted' && r.status !== 'returned') throw conflict('INVALID_STATE', '只有待审核或退回的需求单可以定为不采购');
        await closeOpenStockCheck(tx, requestId);
        await tx`UPDATE purchase_requests SET status = 'rejected', reviewed_by = ${actor.id}, reviewed_at = now(), reason = ${reason}, updated_at = now() WHERE id = ${requestId}`;
        await closeDraftsOfRequest(tx, requestId);
        await logApproval(tx, 'purchase_request', requestId, 'cancel', actor.id, `不采购：${reason}`);
        await closeApproval(tx, 'purchase_request', requestId, actor);
        return settleRequestHolds(tx, requestId, { cause: 'free', actorId: actor.id });
      case 'cancel':
        if (r.requesterId !== actor.id && actor.role !== 'owner') throw forbidden('只能撤回自己提的需求单');
        if (r.status === 'cancelled') return;
        if (r.status !== 'submitted' && r.status !== 'returned') throw conflict('INVALID_STATE', '需求单已结束审核，不能撤回');
        await closeOpenStockCheck(tx, requestId);
        await tx`UPDATE purchase_requests SET status = 'cancelled', reason = ${reason}, updated_at = now() WHERE id = ${requestId}`;
        await closeDraftsOfRequest(tx, requestId);
        await logApproval(tx, 'purchase_request', requestId, 'cancel', actor.id, reason);
        await closeApproval(tx, 'purchase_request', requestId, actor);
        return settleRequestHolds(tx, requestId, { cause: 'free', actorId: actor.id });
    }
  });
  await writeAudit(deps.sql, { staffId: actor.id, action: 'purchase_request', targetType: 'purchase_request', targetId: requestId, detail: { action, reason }, ip });
  return getRequest(deps.sql, actor, requestId, deps.config.timezone);
}

// ───────────────────────── 图片 ─────────────────────────

export const ImageInput = z.object({
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp'], '只能上传 JPEG、PNG、WebP 图片'),
  data: z.string().min(16).max(1_500_000),
});

export function sniffImage(buf: Buffer): string | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

/** 存一张图片（按内容去重）。scope：general 需求单、采购单的行；contract 合同扫描件（v0.7.31 迁移 079，两处各存一份、互不相通） */
export async function saveImage(db: Db, raw: unknown, actor: Actor, scope: 'general' | 'contract' | 'quote' = 'general') {
  const input = parse(ImageInput, raw);
  const buf = Buffer.from(input.data, 'base64');
  if (buf.length === 0) throw badRequest('图片内容为空');
  if (buf.length > MAX_IMAGE_BYTES) throw unprocessable('IMAGE_TOO_LARGE', '图片压缩后仍超过 1 MB，请换一张或裁小一点');
  const kind = sniffImage(buf);
  if (!kind || kind !== input.mime) throw unprocessable('IMAGE_INVALID', '文件不是有效的 JPEG、PNG 或 WebP 图片');
  const sha = createHash('sha256').update(buf).digest('hex');
  const [row] = await db<{ id: number }[]>`
    INSERT INTO erp_images (sha256, mime, data, size_bytes, created_by, scope) VALUES (${sha}, ${kind}, ${buf}, ${buf.length}, ${actor.id}, ${scope})
    ON CONFLICT (scope, sha256) DO NOTHING RETURNING id`;
  const imageId = row?.id ?? (await db<{ id: number }[]>`SELECT id FROM erp_images WHERE scope = ${scope} AND sha256 = ${sha}`)[0]!.id;
  return { id: imageId, url: imageUrl(imageId) };
}

/**
 * 读一张需求单、采购单用的图片（采购商城的图片接口也走这里，8.1.31）。
 * 数据隔离（v0.7.30，A9）：只有「部门申购」的账号只能看自己上传的、本部门与自己提的需求单里的图片（编号是连续的，不能靠猜）；
 * 自己草稿里的图片也能看（供应链二次整改 03：同一张图别人先传过时，草稿恢复也要看得到）。
 * 合同扫描件不经这里给（v0.7.31 迁移 079）：只经合同的接口看，要「查看合同」、合同模块开着
 */
export async function readImageFor(db: Db, actor: Actor, imageId: number): Promise<{ mime: string; data: Buffer }> {
  if (!can(actor, 'request.review') && !can(actor, 'inventory.read') && !can(actor, 'expense.read')) {
    const me = await myContext(db, actor);
    const [mine] = await db<{ ok: boolean }[]>`
      SELECT true AS ok FROM erp_images i
      WHERE i.id = ${imageId}
        AND (i.created_by = ${actor.id} OR EXISTS (
          SELECT 1 FROM purchase_request_line_images li JOIN purchase_request_lines l ON l.id = li.request_line_id
          JOIN purchase_requests r ON r.id = l.request_id
          WHERE li.image_id = i.id AND (r.requester_id = ${actor.id} OR r.department_id = ${me.departmentId ?? 0}))
          OR EXISTS (SELECT 1 FROM erp_drafts d WHERE d.staff_id = ${actor.id} AND d.closed_at IS NULL AND i.id = ANY(d.image_ids)))`;
    if (!mine) throw notFound('图片不存在');
  }
  const [img] = await db<{ mime: string; data: Buffer }[]>`SELECT mime, data FROM erp_images WHERE id = ${imageId} AND scope = 'general'`;
  if (!img) throw notFound('图片不存在');
  return img;
}

// ───────────────────────── 自检 ─────────────────────────

export async function requestChecks(db: Db) {
  const bad = await db<{ docNo: string; why: string }[]>`
    SELECT min(r.doc_no) AS doc_no, '同一行需求对应了不止一行有效的采购单' AS why
    FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id
    JOIN purchase_request_lines l ON l.id = x.request_line_id JOIN purchase_requests r ON r.id = l.request_id
    WHERE po.status <> 'cancelled' GROUP BY x.request_line_id HAVING count(*) > 1
    UNION ALL
    SELECT r.doc_no, '采购单行的物料与需求行不一致'
    FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id
    JOIN purchase_request_lines l ON l.id = x.request_line_id JOIN purchase_requests r ON r.id = l.request_id
    WHERE po.status <> 'cancelled' AND l.material_id IS NOT NULL AND l.material_id <> pl.material_id
    UNION ALL
    SELECT r.doc_no, '采购单行关联的需求单没有通过'
    FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id
    JOIN purchase_request_lines l ON l.id = x.request_line_id JOIN purchase_requests r ON r.id = l.request_id
    WHERE po.status <> 'cancelled' AND r.status <> 'approved'
    UNION ALL
    -- 终止（docs/DEPT_ITEMS.md 第 4 节）：采购单行少到的数量就是这一行已确认的终止之和
    SELECT po.doc_no, '采购单行已终止的数量与终止记录对不上'
    FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id
    LEFT JOIN (SELECT po_line_id, sum(base_milli) AS base FROM request_line_stops WHERE status = 'approved' AND po_line_id IS NOT NULL GROUP BY po_line_id) st ON st.po_line_id = pl.id
    WHERE pl.stopped_milli <> coalesce(st.base, 0)
    UNION ALL
    SELECT r.doc_no, '新产品「' || l.name || '」没有链接或图片' FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
    -- 集采导入的不要求链接和图片（8.0.1 CG06）；部门表格导入的（sheet）只收物料档案里的，之后在页面上改成新产品的照样要；
    -- 采购商城的自主申请也不要求（8.1.31，店主 2026-11-24 定）
    WHERE l.material_id IS NULL AND r.source NOT IN ('import', 'mall')
      AND (l.link = '' OR NOT EXISTS (SELECT 1 FROM purchase_request_line_images i WHERE i.request_line_id = l.id))`;
  const [n] = await db<{ requests: number; images: number; bytes: number }[]>`
    SELECT (SELECT count(*)::int FROM purchase_requests) AS requests, (SELECT count(*)::int FROM erp_images) AS images,
           (SELECT coalesce(sum(size_bytes), 0)::bigint FROM erp_images) AS bytes`;
  return [
    {
      key: 'purchase_requests',
      label: '需求单与采购单一致',
      ok: bad.length === 0,
      detail: bad.length
        ? bad.map((b) => `${b.docNo} ${b.why}`).join('；')
        : `需求单 ${n!.requests} 张：每一行需求最多对应一行有效的采购单，物料一致；新产品都有链接和图片（集采导入、采购商城的不要求；图片 ${n!.images} 张，共 ${(Number(n!.bytes) / 1024 / 1024).toFixed(1)} MB）`,
    },
  ];
}

// ───────────────────────── 导出（v0.7.9） ─────────────────────────

const EXPORT_LIMIT = 20_000;
const PROGRESS_LABELS: Record<RequestLineProgress['state'], string> = {
  none: '未下单',
  sourcing: '询价中',
  ordered: '已下单',
  partial: '部分到货',
  received: '已到货',
  closed: '采购单已关闭',
  issued: '已领用',
  stopped: '已终止',
};

/** 需求单导出：每一行需求一行，带下单 / 到货 / 退货与采购单号。能导出的是有「导出费用」权限的人（店主、对账付款、成本核算、负责人），导出全部部门 */
async function requestsCsv(
  db: Db,
  timezone: string,
  f: { from: string; to: string; status?: RequestStatus; stock?: boolean; convert?: boolean; departmentId?: number; q?: string },
  /** 导出的人看不看得到价（店主 2026-12-13，shared/request-prices.ts）：看不到的没有「参考单价」这一列 */
  seesPrices = true,
) {
  const [n] = await db<{ count: number }[]>`
    SELECT count(*)::int AS count FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
    WHERE (r.created_at AT TIME ZONE ${timezone})::date BETWEEN ${f.from} AND ${f.to}
      ${f.status ? db`AND r.status = ${f.status}` : db``} ${STOCK_FILTER(db, f)} ${CONVERT_FILTER(db, f.convert)} ${f.departmentId ? db`AND r.department_id = ${f.departmentId}` : db``} ${SEARCH_FILTER(db, f.q)}`;
  if (n!.count > EXPORT_LIMIT) throw unprocessable('EXPORT_TOO_LARGE', `这段时间有 ${n!.count} 行需求，一次最多导出 ${EXPORT_LIMIT} 行，请缩短日期范围`);
  const rows = await db<
    {
      docNo: string;
      /** 门店时区的提交时间（与按提交日期筛选同一时区，v0.7.9 审查修正：原来按 UTC 写） */
      createdLocal: string;
      departmentName: string;
      requesterName: string;
      status: RequestStatus;
      needBy: string | null;
      lineNo: number;
      name: string;
      materialName: string | null;
      purpose: string;
      qtyMilli: number;
      unit: string;
      refPriceCents: number | null;
      link: string;
      details: string;
      note: string;
      imageCount: number;
      progress: RawProgress | null;
      sourcing: { id: number; docNo: string } | null;
      /** 从库存领用的数量（这一行的单位，8.1.10） */
      issuedMilli: number;
      /** 终止了的数量（这一行的单位） */
      stoppedMilli: number;
    }[]
  >`
    SELECT r.doc_no, to_char(r.created_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD HH24:MI') AS created_local,
           d.name AS department_name, s.display_name AS requester_name, r.status, r.need_by,
           l.line_no, l.name, m.name AS material_name, l.purpose, l.qty_milli, l.unit, l.ref_price_cents, l.link, l.details, l.note,
           (SELECT count(*)::int FROM purchase_request_line_images i WHERE i.request_line_id = l.id) AS image_count,
           ${PROGRESS_SQL(db)} AS progress, ${SOURCING_SQL(db)} AS sourcing,
           ${requestLineIssuedSql(db)} AS issued_milli, ${requestLineStoppedSql(db)} AS stopped_milli
    FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
    JOIN departments d ON d.id = r.department_id JOIN staff s ON s.id = r.requester_id
    LEFT JOIN materials m ON m.id = l.material_id
    WHERE (r.created_at AT TIME ZONE ${timezone})::date BETWEEN ${f.from} AND ${f.to}
      ${f.status ? db`AND r.status = ${f.status}` : db``} ${STOCK_FILTER(db, f)} ${CONVERT_FILTER(db, f.convert)} ${f.departmentId ? db`AND r.department_id = ${f.departmentId}` : db``} ${SEARCH_FILTER(db, f.q)}
    ORDER BY r.created_at, r.id, l.line_no`;
  const out: (string | number)[][] = [
    [
      '需求单号',
      '提交时间',
      '部门',
      '提单人',
      '状态',
      '需要日期',
      '行号',
      '产品名',
      '物料',
      '用途',
      '数量',
      '单位',
      '参考单价（元）',
      '参考链接',
      '详情 / 规格',
      '备注',
      '图片张数',
      '进度',
      '采购单号',
      '供应商',
      '下单数量',
      '到货数量',
      '退货数量',
      '库存单位',
      '已领用数量',
      '已终止数量',
    ],
  ];
  for (const r of rows) {
    const issued = Number(r.issuedMilli);
    const p0 = progressOf(r.progress, r.sourcing, r);
    const p = !p0.po && issued > 0 && issued >= Number(r.qtyMilli) ? { ...p0, state: 'issued' as const } : p0;
    out.push([
      r.docNo,
      r.createdLocal,
      r.departmentName,
      r.requesterName,
      REQUEST_STATUS_LABELS[r.status],
      r.needBy ?? '',
      r.lineNo,
      r.name,
      r.materialName ?? '新产品',
      r.purpose,
      formatQty(Number(r.qtyMilli)).replace(/,/g, ''),
      r.unit,
      r.refPriceCents === null ? '' : formatAmount(Number(r.refPriceCents)).replace(/,/g, ''),
      r.link,
      r.details,
      r.note,
      r.imageCount,
      PROGRESS_LABELS[p.state],
      p.po?.docNo ?? '',
      p.po?.supplierName ?? '',
      p.po ? formatQty(p.orderedMilli).replace(/,/g, '') : '',
      p.po ? formatQty(p.receivedMilli).replace(/,/g, '') : '',
      p.po ? formatQty(p.returnedMilli).replace(/,/g, '') : '',
      p.inventoryUnit ?? '',
      issued > 0 ? formatQty(issued).replace(/,/g, '') : '',
      p.stoppedMilli > 0 ? formatQty(p.stoppedMilli).replace(/,/g, '') : '',
    ]);
  }
  const priceCol = out[0]!.indexOf('参考单价（元）');
  return toCsv(seesPrices ? out : out.map((row) => row.filter((_cell, i) => i !== priceCol)));
}

// ───────────────────────── 路由 ─────────────────────────

const ListQuery = z.object({
  status: z.enum(['submitted', 'returned', 'approved', 'rejected', 'cancelled', 'issued']).optional(),
  /** 待核库（8.1.10） */
  stock: z.enum(['open']).optional(),
  /** 待转采购单（8.3.8）：已通过、还有待转的行的需求单 */
  convert: z.enum(['open']).optional(),
  departmentId: z.coerce.number().int().positive().optional(),
  // 按提交日期筛选（v0.7.9）
  from: docDateSchema.optional(),
  to: docDateSchema.optional(),
  /** 8.2.12（R1）：单号、商城单号或物品名称 */
  q: z.string().trim().max(64).optional(),
});
const ExportQuery = ListQuery.extend({ from: docDateSchema, to: docDateSchema });
const IdsQuery = z.object({
  ids: z
    .string()
    .regex(/^\d+(,\d+)*$/)
    .optional(),
});
const keyParam = z.object({ key: z.uuid('操作编号格式不正确') });

export function registerRequestRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const docId = (req: { params: unknown }) => parse(idParam, req.params).id;
  // 核库的库管（8.1.10）也能看需求单（只读）
  const anyRequest = guardAny('request.create', 'request.review', 'request.stock');

  app.get('/api/erp/requests', { preHandler: anyRequest }, async (req) => {
    const { stock, convert, ...q } = parse(ListQuery, req.query);
    return readSnapshot(sql, (tx) => listRequests(tx, req.actor, { ...q, stock: stock === 'open', convert: convert === 'open', timezone: deps.config.timezone }));
  });
  app.get('/api/erp/requests/open-lines', { preHandler: guardAny('request.review') }, async (req) => {
    const { ids } = parse(IdsQuery, req.query);
    return openLines(sql, ids ? ids.split(',').map(Number) : undefined);
  });
  app.get('/api/erp/requests/by-key/:key', { preHandler: anyRequest }, async (req) => {
    const { key } = parse(keyParam, req.params);
    const [row] = await sql<{ id: number }[]>`SELECT id FROM purchase_requests WHERE client_key = ${key}`;
    if (!row) throw notFound('没有找到这次提交');
    return getRequest(sql, req.actor, row.id, deps.config.timezone);
  });
  // 自检看的是全店的需求单（含别的部门的单号与产品名）：只给审核的人（v0.7.30 数据隔离，A9）
  app.get('/api/erp/requests/checks', { preHandler: guardAny('request.review') }, async () => readSnapshot(sql, requestChecks));
  // 导出需求单（v0.7.9）：与报销、台账同一个导出权限（店主、对账付款、成本核算、负责人）
  app.get('/api/erp/requests/export', { preHandler: guard('expense.export') }, async (req, reply) => {
    const f = parse(ExportQuery, req.query);
    if (f.from > f.to) throw badRequest('开始日期不能晚于结束日期');
    const { stock, convert, ...q } = f;
    const csv = await readSnapshot(sql, async (tx) => requestsCsv(tx, deps.config.timezone, { ...q, stock: stock === 'open', convert: convert === 'open' }, await seesRequestPricesNow(tx, req.actor)));
    await writeAudit(sql, { staffId: req.actor.id, action: 'export', targetType: 'purchase_requests', detail: f, ip: req.ip });
    attachment(reply, `采购需求单_${f.from}_${f.to}.csv`, CSV_TYPE);
    return csv;
  });
  app.get('/api/erp/requests/meta', { preHandler: anyRequest }, async (req) => readSnapshot(sql, (tx) => requestMeta(tx, req.actor)));
  app.get('/api/erp/requests/:id', { preHandler: anyRequest }, async (req) => readSnapshot(sql, (tx) => getRequest(tx, req.actor, docId(req), deps.config.timezone)));
  app.post('/api/erp/requests', { preHandler: guardAny('request.create') }, async (req, reply) => {
    const r = await createRequest(deps, req.body, req.actor, req.ip);
    if (!r.replayed) reply.code(201);
    return r;
  });
  app.put('/api/erp/requests/:id', { preHandler: guardAny('request.create') }, async (req) => updateRequest(deps, docId(req), req.body, req.actor, req.ip));
  for (const action of ['approve', 'return', 'reject'] as const) {
    app.post(`/api/erp/requests/:id/${action}`, { preHandler: guardAny('request.review') }, async (req) => actOnRequest(deps, docId(req), action, req.body, req.actor, req.ip));
  }
  app.post('/api/erp/requests/:id/cancel', { preHandler: guardAny('request.create') }, async (req) => actOnRequest(deps, docId(req), 'cancel', req.body, req.actor, req.ip));
  // 部门主管确认 / 退回（8.0.17）：是不是这张单的主管在函数里核对
  for (const action of ['dept-confirm', 'dept-return'] as const) {
    app.post(`/api/erp/requests/:id/${action}`, { preHandler: anyRequest }, async (req) => actOnRequest(deps, docId(req), action, req.body, req.actor, req.ip));
  }

  // 图片：上传（压缩后的 Base64，单张不超过 1 MB）与查看（要登录、要有需求单或库存采购的查看权限）
  // 收货验收拍照（8.3.13 ERP V1.1 FR-07）：登记收货的仓管（inventory.operate）也能先传图、再随收货单一起交
  // 商品图（2026-12-09 需求 1 挪进物料档案）：有「物料档案维护」的能在编辑物料时传新图，与保存商品图同一个权限（Antigravity 审查）
  app.post('/api/erp/images', { preHandler: guardAny('request.create', 'request.review', 'purchase.manage', 'inventory.operate', 'inventory.master'), bodyLimit: 1_600_000 }, async (req, reply) => {
    const img = await saveImage(sql, req.body, req.actor);
    reply.code(201);
    return img;
  });
  app.get('/api/erp/images/:id', { preHandler: guardAny('request.create', 'request.review', 'inventory.read', 'expense.read') }, async (req, reply) => {
    const img = await readImageFor(sql, req.actor, docId(req));
    reply.header('content-type', img.mime).header('cache-control', 'private, max-age=31536000, immutable');
    return reply.send(img.data);
  });
}
