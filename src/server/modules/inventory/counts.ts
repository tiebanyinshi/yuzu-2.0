// 部门按位置盘点（店主 2026-12-25 放行，docs/DEPT_ASSETS.md 第 5.1 节，迁移 1108）：
//   · 一个小仓同时只有一次没提交的盘点，按位置一处一处走，没标位置的排最后；中途退出、换人、换设备都接着它盘。
//   · 每处只列放在那里的东西。对的不用填，点「其余都对」时页面把每一样和看到的应有数一起带上来，服务端逐样核对——
//     没走到、没点过「盘完」的位置一律不算盘过，不会当成一致。
//   · 记下点数那一刻的账面与最后一条流水：之后这样东西有收发，只重数这一样。
//   · 提交时按差异开盘点单、账上没有的开初始库存单，记账、审批、冲销都走原来的（docs.ts）；对得上的也留一行记录。
// 锁：操作编号的咨询锁（与「确认作废」串行）→ 盘点一行（FOR UPDATE，同一次盘点的写入都串行）→ 提交时再照库存单据原来的
// 单号 → 物料（id 升序）→ 部门小仓。领一处不带操作编号：重复领结果一样。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  COUNT_DOC_LINES,
  COUNT_MAX_LINES,
  expectedAt,
  NO_PLACE,
  VIRTUAL_SPOT,
  type CountAsset,
  type CountGroup,
  type CountOverviewRow,
  type CountDetail,
  type CountHow,
  type CountItem,
  type CountOutcome,
  type CountResult,
  type CountResultRow,
  type CountSpot,
  type CountSpotDetail,
  type CountStatus,
  type CountSummary,
  type DeptCounts,
} from '@shared/dept-count';
import { COUNT_REASONS, isBigVariance, type CountReason, type InvDocStatus, type InvDocType } from '@shared/inventory';
import type { ManageMode } from '@shared/material-categories';
import { can } from '@shared/permissions';
import { fitsDecimals, lineAmountCents } from '@shared/quantity';
import { readSnapshot, type Db, type Tx } from '../../db';
import { guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { idParam, parse } from '../../lib/validate';
import { manageModeSql } from './categories';
import { assetCountStatus, closeCountAssets, loadCountAssets, markCountAssets, missingAssets, resolveMissing } from './count-assets';
import { deptStocktakeWindow, stocktakeProgress } from './cycles';
import { setTxTimeouts } from '../../lib/tx';
import { canOperateDept, loadInventorySettings, nextDocNo } from './common';
import { visibleDepartments } from './dept-stock';
import { listPlaces, putMaterialsAt } from './places';
import { createCountDocs, type CountDocDraft } from './docs';

/** 大类名称（查询里 materials 是 m、material_categories 是 mc） */
const MAJOR = (db: Db) => db`coalesce(mc.major_name, nullif(split_part(m.category, '/', 1), ''), '没归类')`;
const VIRTUAL_NAME = '软件、会员、账号';
/** 一处的编号：没标位置 0、虚拟资产 -1（与 stock_count_spots_spot_uq 一致） */
const SPOT_KEY = (db: Db) => db`(CASE WHEN x.virtual_spot THEN -1 ELSE coalesce(x.place_id, 0) END)`;
const NO_PLACE_NAME = '没标位置的';

// ───────────────────────── 读取 ─────────────────────────

interface CountRow {
  id: number;
  countNo: string;
  warehouseId: number;
  departmentId: number;
  departmentName: string;
  status: CountStatus;
  withAssets: boolean;
  startedByName: string;
  startedAt: string;
  submittedByName: string | null;
  submittedAt: string | null;
  cancelReason: string;
}

const SELECT = (db: Db) => db`
  SELECT c.id, c.count_no, c.warehouse_id, w.department_id, d.name AS department_name, c.status, c.with_assets, s.display_name AS started_by_name, c.started_at,
         b.display_name AS submitted_by_name, c.submitted_at, c.cancel_reason
  FROM stock_counts c JOIN warehouses w ON w.id = c.warehouse_id JOIN departments d ON d.id = w.department_id
  JOIN staff s ON s.id = c.started_by LEFT JOIN staff b ON b.id = c.submitted_by`;

async function toSummaries(db: Db, rows: CountRow[]): Promise<CountSummary[]> {
  const done = rows.filter((r) => r.status === 'submitted').map((r) => r.id);
  const tallies = done.length
    ? await db<{ countId: number; outcome: CountOutcome; n: number }[]>`
        SELECT count_id, outcome, count(*)::int AS n FROM stock_count_results WHERE count_id IN ${db(done)} GROUP BY count_id, outcome`
    : [];
  return rows.map((r) => {
    const tally: Record<CountOutcome, number> = { same: 0, diff: 0, opening: 0, left: 0 };
    for (const t of tallies) if (t.countId === r.id) tally[t.outcome] = t.n;
    return {
      id: r.id,
      countNo: r.countNo,
      status: r.status,
      withAssets: r.withAssets,
      startedByName: r.startedByName,
      startedAt: r.startedAt,
      submittedByName: r.submittedByName,
      submittedAt: r.submittedAt,
      cancelReason: r.cancelReason,
      tally: r.status === 'submitted' ? tally : null,
    };
  });
}

/** 谁能盘：本部门的人、店主；财务成本岗可以给任何部门盘（与盘点单一样，docs.ts assertCanOperate） */
const canCount = async (db: Db, actor: Actor, c: { departmentId: number; warehouseId: number }) => can(actor, 'deptStock.audit') || (await canOperateDept(db, actor, c.departmentId, c.warehouseId));

async function findCount(db: Db, actor: Actor, id: number): Promise<CountRow> {
  const [c] = await db<CountRow[]>`${SELECT(db)} WHERE c.id = ${id} AND c.store_id = ${currentStoreId()}`;
  if (!c || !(await visibleDepartments(db, actor)).some((d) => d.warehouseId === c.warehouseId)) throw notFound('盘点不存在，或者不是你能看的部门');
  return c;
}

/** 写之前：锁住盘点一行，核对能不能盘、还在不在盘 */
async function lockCount(tx: Tx, actor: Actor, id: number): Promise<CountRow> {
  await tx`SELECT id FROM stock_counts WHERE id = ${id} FOR UPDATE`;
  const c = await findCount(tx, actor, id);
  if (!(await canCount(tx, actor, c))) throw forbidden('只有本部门的人可以盘点');
  if (c.status !== 'open') throw conflict('COUNT_CLOSED', c.status === 'submitted' ? `这次盘点 ${c.submittedByName ?? ''} 已经提交了` : '这次盘点已经取消了');
  return c;
}

interface Mat {
  id: number;
  code: string;
  name: string;
  specification: string;
  category: string;
  /** 大类名称：没归类的取文字分类的前一段 */
  major: string;
  inventoryUnit: string;
  decimals: number;
  bookMilli: number;
  lastMoveId: number | null;
  mode: ManageMode;
  refPriceCents: number | null;
  factorMilli: number;
}
interface Entry {
  materialId: number;
  placeId: number;
  countedMilli: number;
  how: CountHow;
  bookMilli: number;
  bookMoveId: number | null;
  byName: string;
}
interface SpotRow {
  placeId: number;
  claimedBy: number | null;
  claimedByName: string | null;
  claimedAt: string | null;
  doneByName: string | null;
  doneAt: string | null;
  version: number;
}
interface Board {
  /** 在用的位置，按盘点路线排 */
  places: { id: number; name: string; note: string }[];
  mats: Map<number, Mat>;
  /** 每样东西现在标在哪几处（只算在用的位置）；没标的不在里面 */
  placed: Map<number, { placeId: number; parMilli: number | null }[]>;
  entries: Map<number, Map<number, Entry>>;
  spots: Map<number, SpotRow>;
  assets: CountAsset[];
}

/**
 * 这次盘点此刻的样子。要盘的 = 账上有结存的，加上这次已经点过的；extra 是这次请求要补进来的。
 * 台面日耗品领到就算用掉、没有结存，停用的和候选的物料开不了单据，都不在里面。
 */
async function loadBoard(db: Db, c: CountRow, extra: number[] = []): Promise<Board> {
  const places = await listPlaces(db, c.warehouseId);
  const mats = await db<Mat[]>`
    SELECT m.id, m.code, m.name, m.specification, m.category, ${MAJOR(db)} AS major, m.inventory_unit, m.decimals, coalesce(ws.stock_milli, 0) AS book_milli, ws.last_move_id,
           ${manageModeSql(db)} AS mode, m.ref_price_cents, m.purchase_factor_milli AS factor_milli
    FROM materials m LEFT JOIN material_categories mc ON mc.id = m.category_id
    LEFT JOIN warehouse_stock ws ON ws.material_id = m.id AND ws.warehouse_id = ${c.warehouseId}
    WHERE m.tracked AND m.active AND NOT m.counter_use
      AND (ws.stock_milli > 0 OR m.id IN (SELECT material_id FROM stock_count_entries WHERE count_id = ${c.id}) OR m.id = ANY(${extra}::bigint[]))
    ORDER BY m.category, m.code`;
  const placed = await db<{ materialId: number; placeId: number; parMilli: number | null }[]>`
    SELECT mp.material_id, mp.place_id, mp.par_milli FROM material_places mp JOIN warehouse_places p ON p.id = mp.place_id
    WHERE mp.warehouse_id = ${c.warehouseId} AND p.active ORDER BY p.sort_no, p.id`;
  const entries = await db<Entry[]>`
    SELECT e.material_id, coalesce(e.place_id, 0) AS place_id, e.counted_milli, e.how, e.book_milli, e.book_move_id, s.display_name AS by_name
    FROM stock_count_entries e JOIN staff s ON s.id = e.counted_by WHERE e.count_id = ${c.id}`;
  const spots = await db<SpotRow[]>`
    SELECT ${SPOT_KEY(db)} AS place_id, x.claimed_by, a.display_name AS claimed_by_name, x.claimed_at, b.display_name AS done_by_name, x.done_at, x.version
    FROM stock_count_spots x LEFT JOIN staff a ON a.id = x.claimed_by LEFT JOIN staff b ON b.id = x.done_by WHERE x.count_id = ${c.id}`;
  const board: Board = {
    places,
    mats: new Map(mats.map((m) => [m.id, m])),
    placed: new Map(),
    entries: new Map(),
    spots: new Map(spots.map((s) => [Number(s.placeId), s])),
    assets: await loadCountAssets(db, c),
  };
  for (const p of placed) board.placed.set(p.materialId, [...(board.placed.get(p.materialId) ?? []), { placeId: p.placeId, parMilli: p.parMilli }]);
  for (const e of entries) {
    const at = board.entries.get(e.materialId) ?? new Map<number, Entry>();
    at.set(Number(e.placeId), { ...e, placeId: Number(e.placeId) });
    board.entries.set(e.materialId, at);
  }
  return board;
}

/** 这样东西要在哪几处点：标了位置的是那几处，没标的归「没标位置」 */
const placesOf = (b: Board, materialId: number) => b.placed.get(materialId) ?? [{ placeId: NO_PLACE, parMilli: null }];
const entryAt = (b: Board, materialId: number, placeId: number) => b.entries.get(materialId)?.get(placeId) ?? null;
/** 点过，而且点完以后没有收发 */
const freshAt = (b: Board, m: Mat, placeId: number) => {
  const e = entryAt(b, m.id, placeId);
  return e && e.bookMoveId === m.lastMoveId ? e : null;
};
/** 要不要盘：账上有，或者在它现在放的地方点过 */
const inScope = (b: Board, m: Mat) => m.bookMilli > 0 || placesOf(b, m.id).some((p) => entryAt(b, m.id, p.placeId));
const itemsAt = (b: Board, placeId: number) => [...b.mats.values()].filter((m) => inScope(b, m) && placesOf(b, m.id).some((p) => p.placeId === placeId));
const expectedOf = (b: Board, m: Mat, placeId: number) =>
  expectedAt(
    placesOf(b, m.id).map((p) => ({ ...p, counted: freshAt(b, m, p.placeId)?.countedMilli ?? null })),
    placeId,
    m.bookMilli,
  );
/** 归到这一处的设备、虚拟资产（扫到的别人的只在扫到的那一处看得到） */
const assetsAt = (b: Board, spotId: number) => b.assets.filter((a) => a.spotId === spotId);
const placeName = (b: Board, placeId: number) => (placeId === VIRTUAL_SPOT ? VIRTUAL_NAME : placeId === NO_PLACE ? NO_PLACE_NAME : (b.places.find((p) => p.id === placeId)?.name ?? '停用的位置'));

/** 盘点路线：在用的位置，最后是没标位置的（一样都没有、也没人盘过时不列；一个位置都没设的总有它） */
function spotList(b: Board): CountSpot[] {
  const spotOf = (p: { id: number; name: string; note: string }): CountSpot => {
    const row = b.spots.get(p.id);
    const items = itemsAt(b, p.id);
    const assets = assetsAt(b, p.id).filter((a) => a.mine);
    const done = !!row?.doneAt;
    return {
      placeId: p.id,
      name: p.name,
      note: p.note,
      items: items.length + assets.length,
      done,
      doneByName: row?.doneByName ?? null,
      doneAt: row?.doneAt ?? null,
      claimedBy: row?.claimedBy ? { id: row.claimedBy, name: row.claimedByName ?? '', at: row.claimedAt! } : null,
      recount: done ? items.filter((m) => !freshAt(b, m, p.id)).length + assets.filter((a) => !a.mark).length : 0,
      version: row?.version ?? 0,
    };
  };
  const list = b.places.map(spotOf);
  const rest = spotOf({ id: NO_PLACE, name: b.places.length ? NO_PLACE_NAME : '全部东西', note: '' });
  if (rest.items > 0 || rest.done || b.places.length === 0) list.push(rest);
  const virtual = spotOf({ id: VIRTUAL_SPOT, name: VIRTUAL_NAME, note: '' });
  if (virtual.items > 0 || virtual.done) list.push(virtual);
  return list;
}

const toItem = (b: Board, m: Mat, placeId: number): CountItem => {
  const e = entryAt(b, m.id, placeId);
  return {
    materialId: m.id,
    code: m.code,
    name: m.name,
    specification: m.specification,
    category: m.category,
    inventoryUnit: m.inventoryUnit,
    decimals: m.decimals,
    bookMilli: m.bookMilli,
    expectedMilli: expectedOf(b, m, placeId),
    others: placesOf(b, m.id)
      .filter((p) => p.placeId !== placeId)
      .map((p) => ({ name: placeName(b, p.placeId), countedMilli: freshAt(b, m, p.placeId)?.countedMilli ?? null })),
    counted: e ? { milli: e.countedMilli, how: e.how, byName: e.byName } : null,
    stale: !!e && e.bookMoveId !== m.lastMoveId,
  };
};

export async function deptCounts(db: Db, actor: Actor, departmentId: number, today: string): Promise<DeptCounts> {
  const d = (await visibleDepartments(db, actor)).find((x) => x.id === departmentId);
  if (!d) throw forbidden('只能看自己所属部门的盘点');
  const rows = await db<CountRow[]>`${SELECT(db)} WHERE c.warehouse_id = ${d.warehouseId} ORDER BY c.id DESC LIMIT 13`;
  const all = await toSummaries(db, rows);
  return {
    open: all.find((c) => c.status === 'open') ?? null,
    recent: all.filter((c) => c.status !== 'open').slice(0, 12),
    canCount: await canCount(db, actor, { departmentId, warehouseId: d.warehouseId }),
    assets: (await assetCountStatus(db, [departmentId], today)).get(departmentId)!,
  };
}

export async function getCount(db: Db, actor: Actor, id: number): Promise<CountDetail> {
  const c = await findCount(db, actor, id);
  return {
    ...(await toSummaries(db, [c]))[0]!,
    warehouse: { id: c.warehouseId, name: `${c.departmentName}小仓` },
    department: { id: c.departmentId, name: c.departmentName },
    spots: c.status === 'open' ? spotList(await loadBoard(db, c)) : [],
    canCount: await canCount(db, actor, c),
  };
}

export async function getCountSpot(db: Db, actor: Actor, id: number, placeId: number): Promise<CountSpotDetail> {
  const c = await findCount(db, actor, id);
  if (c.status !== 'open') throw conflict('COUNT_CLOSED', '这次盘点已经结束了');
  const b = await loadBoard(db, c);
  const spot = spotList(b).find((s) => s.placeId === placeId);
  if (!spot) throw notFound('这个位置停用了，请回到盘点路线');
  return { spot, items: itemsAt(b, placeId).map((m) => toItem(b, m, placeId)), assets: assetsAt(b, placeId) };
}

// ───────────────────────── 结果 ─────────────────────────

interface Tallied {
  counted: { m: Mat; countedMilli: number }[];
  left: Mat[];
  leftSpots: CountSpot[];
  doneSpots: number;
  recount: CountResult['recount'];
  digest: string;
}

/** 各处加起来：每一处都有人点过「盘完」、点完没有收发的才算盘过 */
function tally(b: Board): Tallied {
  const spots = spotList(b);
  const done = new Set(spots.filter((s) => s.done).map((s) => s.placeId));
  const t: Omit<Tallied, 'digest'> = { counted: [], left: [], leftSpots: spots.filter((s) => !s.done), doneSpots: done.size, recount: [] };
  for (const m of b.mats.values()) {
    if (!inScope(b, m)) continue;
    const at = placesOf(b, m.id);
    const redo = at.filter((p) => done.has(p.placeId) && !freshAt(b, m, p.placeId));
    for (const p of redo) t.recount.push({ placeId: p.placeId, placeName: placeName(b, p.placeId), materialId: m.id, name: m.name });
    if (at.some((p) => !done.has(p.placeId))) t.left.push(m);
    else if (redo.length === 0) t.counted.push({ m, countedMilli: at.reduce((n, p) => n + freshAt(b, m, p.placeId)!.countedMilli, 0) });
  }
  for (const a of b.assets.filter((x) => x.mine && !x.mark && done.has(x.spotId))) t.recount.push({ placeId: a.spotId, placeName: placeName(b, a.spotId), materialId: null, name: a.name });
  const digest = hashRequest({
    assets: b.assets.map((a) => [a.kind, a.id, a.mark?.state ?? null]),
    counted: t.counted.map((x) => [x.m.id, x.m.bookMilli, x.m.lastMoveId, x.countedMilli]),
    left: t.left.map((m) => m.id),
    leftSpots: t.leftSpots.map((s) => s.placeId),
    recount: t.recount.map((r) => [r.placeId, r.materialId]),
  });
  return { ...t, digest };
}

/** 账上没有的：这个仓从没有过它的流水（或者只有冲销掉的初始库存），补进来走初始库存；用完了账面是 0 的走盘点 */
async function neverStocked(db: Db, warehouseId: number, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const had = await db<{ materialId: number }[]>`
    SELECT DISTINCT sm.material_id FROM stock_moves sm JOIN inv_docs d ON d.id = sm.doc_id
    WHERE sm.warehouse_id = ${warehouseId} AND sm.material_id IN ${db(ids)} AND NOT (d.doc_type = 'opening' AND d.status = 'voided')`;
  const has = new Set(had.map((r) => r.materialId));
  return new Set(ids.filter((id) => !has.has(id)));
}

interface Judged {
  m: Mat;
  countedMilli: number;
  outcome: Exclude<CountOutcome, 'left'>;
  big: boolean;
}

async function judge(db: Db, c: { warehouseId: number }, t: Tallied): Promise<Judged[]> {
  const settings = await loadInventorySettings(db);
  const fresh = await neverStocked(
    db,
    c.warehouseId,
    t.counted.filter((x) => x.m.bookMilli === 0 && x.countedMilli > 0).map((x) => x.m.id),
  );
  return t.counted.map(({ m, countedMilli }) => {
    const diff = countedMilli - m.bookMilli;
    const outcome = diff === 0 ? 'same' : fresh.has(m.id) ? 'opening' : 'diff';
    const cents = m.refPriceCents === null ? null : lineAmountCents(Math.abs(diff), m.refPriceCents, m.factorMilli);
    return { m, countedMilli, outcome, big: outcome === 'diff' && isBigVariance(m.bookMilli, diff, cents, settings, m.mode) };
  });
}

/** 按大类数一遍；设备、虚拟资产各算一类 */
function groupsOf(mats: { major: string; outcome: CountOutcome }[], assets: CountAsset[]): CountGroup[] {
  const by = new Map<string, CountGroup>();
  const add = (name: string, k: 'same' | 'diff' | 'left') => {
    const g = by.get(name) ?? { name, total: 0, same: 0, diff: 0, left: 0 };
    g.total += 1;
    g[k] += 1;
    by.set(name, g);
  };
  for (const m of mats) add(m.major, m.outcome === 'opening' ? 'diff' : m.outcome);
  for (const a of assets.filter((x) => x.mine || x.mark?.state !== 'here'))
    add(a.kind === 'fixed' ? '设备' : '虚拟资产', !a.mark || a.mark.state === 'left' ? 'left' : a.mark.state === 'here' ? 'same' : 'diff');
  return [...by.values()];
}

const toRow = (m: Mat, x: { outcome: CountOutcome; countedMilli: number | null; big: boolean }): CountResultRow => ({
  materialId: m.id,
  code: m.code,
  name: m.name,
  specification: m.specification,
  inventoryUnit: m.inventoryUnit,
  decimals: m.decimals,
  outcome: x.outcome,
  bookMilli: m.bookMilli,
  countedMilli: x.countedMilli,
  mode: m.mode,
  big: x.big,
  doc: null,
  reason: null,
  reasonNote: '',
});

export async function getCountResult(db: Db, actor: Actor, id: number): Promise<CountResult> {
  const c = await findCount(db, actor, id);
  if (c.status === 'open') {
    const b = await loadBoard(db, c);
    const t = tally(b);
    const judged = await judge(db, c, t);
    return {
      assets: b.assets,
      groups: groupsOf([...judged.map((j) => ({ major: j.m.major, outcome: j.outcome as CountOutcome })), ...t.left.map((m) => ({ major: m.major, outcome: 'left' as const }))], b.assets),
      same: judged.filter((j) => j.outcome === 'same').length,
      rows: [...judged.filter((j) => j.outcome !== 'same').map((j) => toRow(j.m, j)), ...t.left.map((m) => toRow(m, { outcome: 'left', countedMilli: null, big: false }))],
      leftSpots: t.leftSpots.map((s) => ({ placeId: s.placeId, name: s.name, items: s.items })),
      recount: t.recount,
      digest: t.digest,
    };
  }
  const rows = await db<
    (Mat & {
      outcome: CountOutcome;
      countedMilli: number | null;
      docId: number | null;
      docNo: string;
      docType: InvDocType;
      docStatus: InvDocStatus;
      reason: CountReason | null;
      reasonNote: string | null;
    })[]
  >`
    SELECT m.id, m.code, m.name, m.specification, m.category, ${MAJOR(db)} AS major, m.inventory_unit, m.decimals, r.book_milli, ${manageModeSql(db)} AS mode, m.ref_price_cents,
           m.purchase_factor_milli AS factor_milli, r.outcome, r.counted_milli, d.id AS doc_id, d.doc_no, d.doc_type, d.status AS doc_status, l.diff_reason AS reason, l.diff_note AS reason_note
    FROM stock_count_results r JOIN materials m ON m.id = r.material_id LEFT JOIN material_categories mc ON mc.id = m.category_id
    LEFT JOIN inv_docs d ON d.id = r.doc_id LEFT JOIN inv_doc_lines l ON l.doc_id = d.id AND l.material_id = m.id
    WHERE r.count_id = ${id} ORDER BY m.category, m.code`;
  const assets = await loadCountAssets(db, c);
  return {
    assets: assets.filter((a) => a.mark),
    groups: groupsOf(
      rows,
      assets.filter((a) => a.mark),
    ),
    same: rows.filter((r) => r.outcome === 'same').length,
    rows: rows
      .filter((r) => r.outcome !== 'same')
      .map((r) => ({
        ...toRow(r, { outcome: r.outcome, countedMilli: r.countedMilli, big: false }),
        doc: r.docId === null ? null : { id: r.docId, docNo: r.docNo, docType: r.docType, status: r.docStatus },
        reason: r.reason,
        reasonNote: r.reasonNote ?? '',
      })),
    leftSpots: [],
    recount: [],
    digest: '',
  };
}

/** 各部门盘到哪、差在哪一类：看得到所有小仓的岗位 */
export async function countOverview(db: Db, actor: Actor, timeZone: string): Promise<CountOverviewRow[]> {
  if (!can(actor, 'deptStock.audit')) throw forbidden('只有看得到所有小仓的岗位能看总览');
  const depts = await visibleDepartments(db, actor);
  if (depts.length === 0) return [];
  const today = todayIn(timeZone);
  const progress = await stocktakeProgress(
    db,
    depts.map((d) => ({ id: d.warehouseId, name: d.name, kind: 'department' as const, departmentId: d.id })),
    await deptStocktakeWindow(db, timeZone),
  );
  const assets = await assetCountStatus(
    db,
    depts.map((d) => d.id),
    today,
  );
  const counts = await db<(CountRow & { submittedOn: string | null })[]>`
    SELECT DISTINCT ON (y.warehouse_id, y.status) y.*, z.submitted_on::text AS submitted_on FROM (${SELECT(db)}
      WHERE c.status <> 'cancelled' AND c.warehouse_id IN ${db(depts.map((d) => d.warehouseId))}) y JOIN stock_counts z ON z.id = y.id
    ORDER BY y.warehouse_id, y.status, y.id DESC`;
  const out: CountOverviewRow[] = [];
  for (const d of depts) {
    const p = progress.find((x) => x.warehouseId === d.warehouseId)!;
    const open = counts.find((c) => c.warehouseId === d.warehouseId && c.status === 'open');
    const last = counts.find((c) => c.warehouseId === d.warehouseId && c.status === 'submitted');
    const spots = open ? spotList(await loadBoard(db, open)) : [];
    out.push({
      department: { id: d.id, name: d.name },
      stock: { required: p.required, counted: p.counted, done: p.done },
      open: open ? { id: open.id, startedByName: open.startedByName, startedAt: open.startedAt, spots: spots.length, done: spots.filter((s) => s.done && s.recount === 0).length } : null,
      last: last ? { id: last.id, on: last.submittedOn!, groups: (await getCountResult(db, actor, last.id)).groups } : null,
      assets: assets.get(d.id)!,
    });
  }
  return out;
}

// ───────────────────────── 开始、领一处、存一处 ─────────────────────────

const clientKey = z.uuid('缺少操作编号，请刷新页面后重试');
const placeIdSchema = z.coerce.number().int().min(VIRTUAL_SPOT);
const milli = (label: string) => z.number(`请填写${label}`).int().min(0, `${label}不能是负数`).max(1_000_000_000_000, `${label}过大`);

const StartInput = z.object({ clientKey, departmentId: z.number('请选择部门').int().positive(), /** 一起盘设备和虚拟资产；不带的按这一期盘过没有定 */ withAssets: z.boolean().optional() });

/** 开始盘点；这个仓已经有一次正在盘的，直接接着那一次（两个人同时点开始也只有一次） */
export async function startCount(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(StartInput, raw);
  const op = { key, type: 'stock_count', requestHash: hashRequest({ op: 'start', ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await claimOp(tx, op);
    if (done !== null) return { id: done, replayed: true };
    const d = (await visibleDepartments(tx, actor)).find((x) => x.id === input.departmentId);
    if (!d || !(await canCount(tx, actor, { departmentId: d.id, warehouseId: d.warehouseId }))) throw forbidden('只有本部门的人可以盘点');
    const withAssets = input.withAssets ?? (await assetCountStatus(tx, [d.id], todayIn(deps.config.timezone))).get(d.id)!.due;
    const countNo = await nextDocNo(tx, 'stock_count', 'PC', todayIn(deps.config.timezone));
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO stock_counts (store_id, count_no, warehouse_id, started_by, with_assets) VALUES (${currentStoreId()}, ${countNo}, ${d.warehouseId}, ${actor.id}, ${withAssets})
      ON CONFLICT (warehouse_id) WHERE status = 'open' DO NOTHING RETURNING id`;
    let id = row?.id ?? null;
    if (id !== null) await writeAudit(tx, { staffId: actor.id, action: 'stock_count', targetType: 'stock_count', targetId: id, detail: { op: 'start', countNo, withAssets }, ip });
    else {
      const [open] = await tx<{ id: number }[]>`SELECT id FROM stock_counts WHERE warehouse_id = ${d.warehouseId} AND status = 'open'`;
      if (!open) throw conflict('COUNT_CLOSED', '上一次盘点刚刚提交，请刷新后再开始');
      id = open.id;
    }
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

/** 这一处的那一行（没有就建），并核对位置还在用 */
async function spotRow(tx: Tx, c: CountRow, placeId: number) {
  if (placeId > 0) {
    const [p] = await tx`SELECT 1 FROM warehouse_places WHERE id = ${placeId} AND warehouse_id = ${c.warehouseId} AND active`;
    if (!p) throw conflict('COUNT_SPOT_GONE', '这个位置停用了，请回到盘点路线');
  }
  await tx`INSERT INTO stock_count_spots (count_id, place_id, virtual_spot, version) VALUES (${c.id}, ${placeId > 0 ? placeId : null}, ${placeId === VIRTUAL_SPOT}, 0) ON CONFLICT DO NOTHING`;
  const [s] = await tx<{ id: number; claimedBy: number | null; claimedByName: string | null; version: number }[]>`
    SELECT x.id, x.claimed_by, a.display_name AS claimed_by_name, x.version FROM stock_count_spots x LEFT JOIN staff a ON a.id = x.claimed_by
    WHERE x.count_id = ${c.id} AND ${SPOT_KEY(tx)} = ${placeId}`;
  return s!;
}

const ClaimInput = z.object({ takeover: z.boolean().default(false) });

/** 领一处：一人盘一处。别人正在盘的，点了「我来接着盘」（takeover）才换成自己。重复领结果一样，所以不带操作编号 */
export async function claimSpot(deps: Deps, id: number, placeId: number, raw: unknown, actor: Actor): Promise<void> {
  const { takeover } = parse(ClaimInput, raw ?? {});
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const s = await spotRow(tx, await lockCount(tx, actor, id), placeId);
    if (s.claimedBy === actor.id) return;
    if (s.claimedBy !== null && !takeover) throw conflict('COUNT_SPOT_TAKEN', `${s.claimedByName ?? '别人'}正在盘这一处`);
    await tx`UPDATE stock_count_spots SET claimed_by = ${actor.id}, claimed_at = now(), version = version + 1 WHERE id = ${s.id}`;
  });
}

/** 一件设备、一条虚拟资产看到的样子（写在这里：count-assets 经通知绕回来，加载时还没有它） */
const AssetInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fixed'), id: z.number().int().positive(), state: z.enum(['here', 'missing', 'broken']), note: z.string().trim().max(100, '说明最多 100 个字').default('') }),
  z.object({ kind: z.literal('virtual'), id: z.number().int().positive(), state: z.enum(['here', 'unused']), note: z.string().trim().max(100, '说明最多 100 个字').default('') }),
]);
export type CountAssetInput = z.infer<typeof AssetInput>;

const SaveInput = z.object({
  clientKey,
  /** 打开这一处时看到的版本：别的设备改过就不收 */
  version: z.number().int().min(0),
  /** true = 盘完了；false = 先存着，下次接着盘 */
  done: z.boolean(),
  lines: z
    .array(
      z.object({
        materialId: z.number().int().positive(),
        countedMilli: milli('实际数量'),
        how: z.enum(['fill', 'match']),
        /** 点数时页面上看到的账面 */
        bookMilli: z.number().int().min(0),
        /** 这里有、原来没列出来的：位置同时记上 */
        add: z.boolean().default(false),
      }),
    )
    .max(COUNT_MAX_LINES, `一处最多 ${COUNT_MAX_LINES} 样`),
  /** 已经不在这里的：去掉这个位置，东西归到别的位置或「没标位置」再点 */
  removed: z.array(z.number().int().positive()).max(COUNT_MAX_LINES).default([]),
  /** 设备、虚拟资产：看到的、点了的 */
  assets: z.array(AssetInput).max(COUNT_MAX_LINES).default([]),
});

/** 存一处。「盘完」时这一处现有的每一样都要有数：填的，或者看着应有数点了对的；页面没列出来的不替他算对 */
export async function saveSpot(deps: Deps, id: number, placeId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(SaveInput, raw);
  const ids = input.lines.map((l) => l.materialId);
  if (new Set([...ids, ...input.removed]).size !== ids.length + input.removed.length) throw badRequest('同一样东西在一处只能有一个数');
  if (!input.done && input.lines.some((l) => l.how === 'match')) throw badRequest('先存着的时候只存填过的数');
  if (placeId <= NO_PLACE && input.removed.length > 0) throw badRequest('没标位置的东西找不到，请把实际数填成 0');
  const op = { key, type: 'stock_count', requestHash: hashRequest({ op: 'spot', id, placeId, ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const replay = await claimOp(tx, op);
    if (replay !== null) return { id: replay, replayed: true };
    const c = await lockCount(tx, actor, id);
    const s = await spotRow(tx, c, placeId);
    if (s.claimedBy !== null && s.claimedBy !== actor.id) throw conflict('COUNT_SPOT_TAKEN', `${s.claimedByName ?? '别人'}已经接着盘这一处了，你填的没有存`);
    if (s.version !== input.version) throw conflict('COUNT_SPOT_CHANGED', '这一处刚在别的设备上存过，已经换成最新的，请核对后再点一次');

    if (placeId === VIRTUAL_SPOT && input.lines.length > 0) throw badRequest('这一处只盘软件、会员、账号');
    if (input.assets.length > 0 && !c.withAssets) throw badRequest('这次盘点不盘设备和虚拟资产');

    const adds = input.lines.filter((l) => l.add).map((l) => l.materialId);
    if (placeId > 0 && adds.length + input.removed.length > 0) {
      // 去掉的和加上的一起按编号锁（putMaterialsAt 每次只锁自己那几样），不和别的单据互相等
      await tx`SELECT id FROM materials WHERE id IN ${tx([...adds, ...input.removed])} ORDER BY id FOR KEY SHARE`;
      const at = { warehouseId: c.warehouseId, placeId, actorId: actor.id };
      await putMaterialsAt(tx, { ...at, materialIds: input.removed, mode: 'remove' });
      await putMaterialsAt(tx, { ...at, materialIds: adds, mode: 'add' });
    }
    await markCountAssets(tx, c, placeId, input.assets, actor);
    const b = await loadBoard(tx, c, ids);
    const stale: Mat[] = [];
    const gone: number[] = [];
    const opener = await canOperateDept(tx, actor, c.departmentId, c.warehouseId);
    for (const l of input.lines) {
      const m = b.mats.get(l.materialId);
      if (!m || !placesOf(b, m.id).some((p) => p.placeId === placeId) || (!l.add && !inScope(b, m))) {
        gone.push(l.materialId);
        continue;
      }
      if (!fitsDecimals(l.countedMilli, m.decimals)) throw badRequest(`「${m.name}」最多 ${m.decimals} 位小数（单位：${m.inventoryUnit}）`);
      if (l.bookMilli !== m.bookMilli || (l.how === 'match' && expectedOf(b, m, placeId) !== l.countedMilli)) stale.push(m);
      if (l.add && m.lastMoveId === null && !opener) throw forbidden(`「${m.name}」账上没有，要由本部门的人补进来`);
    }
    if (gone.length > 0) {
      const names = await tx<{ name: string }[]>`SELECT name FROM materials WHERE id IN ${tx(gone)}`;
      throw conflict('COUNT_STALE', `「${names.map((n) => n.name).join('、')}」已经不在这一处了（换了位置、停用了，或者没标位置的已经标上），已换成最新的，请核对后再点一次`, { materialIds: gone });
    }
    if (stale.length > 0) {
      throw conflict('COUNT_STALE', `盘的时候「${stale.map((m) => m.name).join('、')}」的数变了，请重数${stale.length > 1 ? '这几样' : '这一样'}`, { materialIds: stale.map((m) => m.id) });
    }
    for (const l of input.lines) {
      const m = b.mats.get(l.materialId)!;
      await tx`
        INSERT INTO stock_count_entries (count_id, place_id, material_id, counted_milli, how, book_milli, book_move_id, counted_by)
        VALUES (${id}, ${placeId || null}, ${m.id}, ${l.countedMilli}, ${l.how}, ${m.bookMilli}, ${m.lastMoveId}, ${actor.id})
        ON CONFLICT (count_id, (coalesce(place_id, 0)), material_id) DO UPDATE SET counted_milli = excluded.counted_milli, how = excluded.how, book_milli = excluded.book_milli,
          book_move_id = excluded.book_move_id, counted_by = excluded.counted_by, counted_at = now()`;
    }
    if (input.done) {
      const given = new Set(ids);
      const missing = itemsAt(b, placeId).filter((m) => !given.has(m.id) && !freshAt(b, m, placeId));
      const unseen = assetsAt(b, placeId).filter((a) => a.mine && !a.mark);
      if (missing.length + unseen.length > 0) {
        throw conflict('COUNT_SPOT_INCOMPLETE', `这一处还有「${[...missing, ...unseen].map((m) => m.name).join('、')}」没点，请看过以后再点一次`, { materialIds: missing.map((m) => m.id) });
      }
    }
    await tx`
      UPDATE stock_count_spots SET claimed_by = NULL, claimed_at = NULL, version = version + 1
        ${input.done ? tx`, done_by = ${actor.id}, done_at = now()` : tx``} WHERE id = ${s.id}`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'stock_count',
      targetType: 'stock_count',
      targetId: id,
      detail: {
        op: input.done ? 'spot' : 'spot_save',
        countNo: c.countNo,
        placeId,
        filled: input.lines.filter((l) => l.how === 'fill').length,
        matched: input.lines.filter((l) => l.how === 'match').length,
        added: adds,
        removed: input.removed,
        assets: input.assets.length,
      },
      ip,
    });
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

// ───────────────────────── 提交、不盘了 ─────────────────────────

const SubmitInput = z.object({
  clientKey,
  /** 核对差异那一页的摘要：之后又有变化就不提交 */
  digest: z.string().min(1).max(128),
  /** 勾过「这几处这次不盘」的位置 */
  leaveOut: z.array(z.number().int().min(VIRTUAL_SPOT)).max(500).default([]),
  reasons: z
    .array(z.object({ materialId: z.number().int().positive(), reason: z.enum(COUNT_REASONS, '请选差异原因'), note: z.string().trim().max(100, '差异说明最多 100 字').default('') }))
    .max(COUNT_MAX_LINES)
    .default([]),
  /** 有确认权限的人提交时一并确认 */
  approveNow: z.boolean().default(false),
});

const chunk = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** 大差异和小差异分开开单：小的提交就生效，不陪着大的等审批 */
function draftsOf(c: CountRow, judged: Judged[], reasons: Map<number, { reason: CountReason; note: string }>): CountDocDraft[] {
  const note = `按位置盘点 ${c.countNo}`;
  const line = (j: Judged) => {
    const r = reasons.get(j.m.id);
    // 没写原因的小差异：消耗的算用掉了；耐用的、商品不会「用掉」，记不明差异
    return {
      materialId: j.m.id,
      countedMilli: j.countedMilli,
      expectedBookMilli: j.m.bookMilli,
      diffReason: r?.reason ?? (j.m.mode === 'consume' ? ('consumed' as const) : ('unknown' as const)),
      diffNote: r?.note ?? '',
    };
  };
  const diffs = judged.filter((j) => j.outcome === 'diff');
  return [
    ...[diffs.filter((j) => !j.big), diffs.filter((j) => j.big)].flatMap((list) => chunk(list, COUNT_DOC_LINES).map((x): CountDocDraft => ({ docType: 'count', note, lines: x.map(line) }))),
    ...chunk(
      judged.filter((j) => j.outcome === 'opening'),
      COUNT_DOC_LINES,
    ).map((x): CountDocDraft => ({ docType: 'opening', note, lines: x.map((j) => ({ materialId: j.m.id, qtyMilli: j.countedMilli })) })),
  ];
}

export async function submitCount(deps: Deps, id: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(SubmitInput, raw);
  const op = { key, type: 'stock_count', requestHash: hashRequest({ op: 'submit', id, ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const replay = await claimOp(tx, op);
    if (replay !== null) return { id: replay, replayed: true };
    const c = await lockCount(tx, actor, id);
    const b = await loadBoard(tx, c);
    const t = tally(b);
    if (t.recount.length > 0)
      throw conflict('COUNT_STALE', `盘完以后「${[...new Set(t.recount.map((r) => r.name))].join('、')}」又有变化，请重数以后再提交`, { materialIds: t.recount.flatMap((r) => r.materialId ?? []) });
    if (t.digest !== input.digest) throw conflict('COUNT_STALE', '核对之后又有变化，已经换成最新的，请再看一眼');
    if (!t.leftSpots.every((s) => input.leaveOut.includes(s.placeId))) throw unprocessable('COUNT_SPOTS_LEFT', `还有「${t.leftSpots.map((s) => s.name).join('、')}」没盘；这次不盘的请勾选确认`);
    if (t.doneSpots === 0) throw unprocessable('COUNT_EMPTY', '一处都还没盘，不能提交');
    const judged = await judge(tx, c, t);
    const reasons = new Map(input.reasons.map((r) => [r.materialId, r]));
    const short = judged.filter((j) => j.big && (reasons.get(j.m.id)?.note ?? '').length < 2);
    if (short.length > 0)
      throw unprocessable('COUNT_REASON_REQUIRED', `「${short.map((j) => j.m.name).join('、')}」差得多，请选原因并写说明（至少 2 个字）`, { materialIds: short.map((j) => j.m.id) });
    if (input.approveNow && !can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认这类单据，请提交给负责人');

    const docs = await createCountDocs(
      tx,
      deps,
      {
        warehouseId: c.warehouseId,
        docs: draftsOf(c, judged, reasons),
        materialIds: judged.map((j) => j.m.id),
        approveNow: input.approveNow,
        recheck: async () => {
          // 物料锁住了：算差异到锁住之间有收发的（对得上的也算）整次不提交
          if (tally(await loadBoard(tx, c)).digest !== t.digest) throw conflict('COUNT_STALE', '提交的时候又有收发，已经换成最新的，请再看一眼');
        },
      },
      actor,
    );
    const docOf = new Map(docs.flatMap((d) => d.materialIds.map((mid) => [mid, d.id] as const)));
    const rows = [
      ...judged.map((j) => ({
        countId: id,
        materialId: j.m.id,
        outcome: j.outcome as CountOutcome,
        bookMilli: j.m.bookMilli,
        countedMilli: j.countedMilli as number | null,
        docId: docOf.get(j.m.id) ?? null,
      })),
      ...t.left.map((m) => ({ materialId: m.id, outcome: 'left' as CountOutcome, bookMilli: m.bookMilli, countedMilli: null, docId: null })),
    ];
    // 只盘了设备、虚拟资产的没有东西要记
    if (rows.length > 0)
      await tx`
      INSERT INTO stock_count_results (count_id, material_id, outcome, book_milli, counted_milli, doc_id)
      SELECT ${id}, * FROM unnest(${rows.map((r) => r.materialId)}::bigint[], ${rows.map((r) => r.outcome)}::text[], ${rows.map((r) => r.bookMilli)}::bigint[],
                                  ${rows.map((r) => r.countedMilli)}::bigint[], ${rows.map((r) => r.docId)}::bigint[])`;
    await closeCountAssets(tx, c, b.assets, actor);
    await tx`UPDATE stock_counts SET status = 'submitted', submitted_by = ${actor.id}, submitted_at = now(), submitted_on = ${todayIn(deps.config.timezone)} WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'stock_count',
      targetType: 'stock_count',
      targetId: id,
      detail: { op: 'submit', countNo: c.countNo, counted: judged.length, left: t.left.length, leftPlaces: t.leftSpots.map((s) => s.placeId), docs: docs.map((d) => d.docNo) },
      ip,
    });
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

const CancelInput = z.object({ clientKey, reason: z.string('请写原因').trim().min(2, '请写原因（至少 2 个字）').max(200, '原因最多 200 个字') });

/** 不盘了：点过的数作废，库存不动；想盘再开始一次 */
export async function cancelCount(deps: Deps, id: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; replayed: boolean }> {
  const { clientKey: key, ...input } = parse(CancelInput, raw);
  const op = { key, type: 'stock_count', requestHash: hashRequest({ op: 'cancel', id, ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const replay = await claimOp(tx, op);
    if (replay !== null) return { id: replay, replayed: true };
    const c = await lockCount(tx, actor, id);
    await tx`UPDATE stock_counts SET status = 'cancelled', cancelled_by = ${actor.id}, cancelled_at = now(), cancel_reason = ${input.reason} WHERE id = ${id}`;
    await writeAudit(tx, { staffId: actor.id, action: 'stock_count', targetType: 'stock_count', targetId: id, detail: { op: 'cancel', countNo: c.countNo, reason: input.reason }, ip });
    await saveErpOp(tx, op, id);
    return { id, replayed: false };
  });
}

// ───────────────────────── 路由 ─────────────────────────

export function registerCountRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const anyDept = { preHandler: guardAny('deptStock.operate', 'deptStock.audit') };
  const idOf = (req: { params: unknown }) => parse(idParam, req.params).id;
  const spotOf = (req: { params: unknown }) => parse(idParam.extend({ placeId: placeIdSchema }), req.params);
  const reply = async (actor: Actor, r: { id: number; replayed: boolean }) => ({ count: await readSnapshot(sql, (tx) => getCount(tx, actor, r.id)), replayed: r.replayed });

  app.get('/api/erp/dept-count/departments/:id', anyDept, async (req) => readSnapshot(sql, (tx) => deptCounts(tx, req.actor, idOf(req), todayIn(deps.config.timezone))));
  app.get('/api/erp/dept-count/overview', anyDept, async (req) => readSnapshot(sql, (tx) => countOverview(tx, req.actor, deps.config.timezone)));
  // 盘点里找不到的设备：管资产的人查（库管不一定有部门小仓的权限，所以按资产的权限）
  app.get('/api/erp/dept-count/missing', { preHandler: guardAny('asset.manage') }, async () => missingAssets(sql));
  app.post('/api/erp/dept-count/missing/:id/resolve', { preHandler: guardAny('asset.manage') }, async (req) => {
    const r = await resolveMissing(deps, idOf(req), req.body, req.actor, req.ip);
    return { count: { id: r.countId }, replayed: r.replayed };
  });
  // 扫码、输编号找一件设备：不管哪个部门的都认得，只给名称和部门，不给原值
  app.get('/api/erp/dept-count/find-asset', anyDept, async (req) => {
    const { no } = parse(z.object({ no: z.string().trim().min(1, '请扫码或输入编号').max(40) }), req.query);
    const [a] = await sql<{ id: number; no: string; name: string; status: string; departmentId: number | null; departmentName: string | null; keeper: string; location: string }[]>`
      SELECT a.id, a.asset_no AS no, a.name, a.status, a.department_id, d.name AS department_name, a.keeper, a.location
      FROM asset_cards a LEFT JOIN departments d ON d.id = a.department_id WHERE a.asset_no = ${no.toUpperCase()}`;
    if (!a) throw notFound(`没有编号是「${no}」的设备`);
    if (a.status === 'scrapped') throw conflict('INVALID_STATE', `「${a.name}」已经报废了`);
    return a;
  });
  app.get('/api/erp/dept-count/:id', anyDept, async (req) => readSnapshot(sql, (tx) => getCount(tx, req.actor, idOf(req))));
  app.get('/api/erp/dept-count/:id/result', anyDept, async (req) => readSnapshot(sql, (tx) => getCountResult(tx, req.actor, idOf(req))));
  app.get('/api/erp/dept-count/:id/spots/:placeId', anyDept, async (req) => {
    const { id, placeId } = spotOf(req);
    return readSnapshot(sql, (tx) => getCountSpot(tx, req.actor, id, placeId));
  });
  app.post('/api/erp/dept-count', anyDept, async (req, res) => {
    const r = await startCount(deps, req.body, req.actor, req.ip);
    res.code(r.replayed ? 200 : 201);
    return reply(req.actor, r);
  });
  app.post('/api/erp/dept-count/:id/spots/:placeId/claim', anyDept, async (req) => {
    const { id, placeId } = spotOf(req);
    await claimSpot(deps, id, placeId, req.body, req.actor);
    return readSnapshot(sql, (tx) => getCountSpot(tx, req.actor, id, placeId));
  });
  app.post('/api/erp/dept-count/:id/spots/:placeId/save', anyDept, async (req) => {
    const { id, placeId } = spotOf(req);
    return reply(req.actor, await saveSpot(deps, id, placeId, req.body, req.actor, req.ip));
  });
  app.post('/api/erp/dept-count/:id/submit', anyDept, async (req) => reply(req.actor, await submitCount(deps, idOf(req), req.body, req.actor, req.ip)));
  app.post('/api/erp/dept-count/:id/cancel', anyDept, async (req) => reply(req.actor, await cancelCount(deps, idOf(req), req.body, req.actor, req.ip)));
}
