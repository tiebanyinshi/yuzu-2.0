// 成本卡系统（店主 2026-12-06 第一批；2026-12-09 按店主样稿重做，docs/COST_CARDS.md 第 10 节，PENDING_DECISIONS「成本卡系统」CC15–CC22）。
//
// · 原料是成本卡自己的（cost_items）：四个板块各一份，外联部（costcard.price）新增、删除、改采购价；改价记一条换价流水（cost_item_prices）。
// · 建单：从自己板块的原料里点、填用量，服务端按此刻的采购价算每行与合计（建单时的合计记在卡上）；前端传的金额不用。
//   卡的「成本合计」按原料现在的采购价重算（改价后自动更新），迁移 883 以前按 ERP 物料建的旧卡不重算。
// · 一键出单：勾选的卡一起出，出单号 RCyyyymmdd-NNNN，记每张卡出单时按现价的成本（cost_card_issue_cards）；出过单的卡还能再出（样稿如此）。
// · 删除：作废那张卡（原因记「删除」）；只管自己板块的人只能删自己建的，「成本卡：全部」能删别人建的。
// · 转交：只剩出单表（cost_card_sends 的 issue_id）；「转交成本卡」店主 2026-12-10 去掉了，新的卡转交拒绝（原样重提的照旧返回原结果）。
// · 第三次开发（店主 2026-12-10，docs/COST_CARDS.md 第 11 节）：
//   - 按部门看卡：卡记建卡人的部门（cost_cards.dept）；只管板块的人只看本部门建的卡与自己建的，「成本卡：全部」与没有岗位的账号不限；
//   - 修改：原卡作废（原因记「修改」）、同一事务建一张改好的卡接替它（同一营业日、建卡人、部门与建单时刻照原卡，记谁改的）；
//   - 快捷成本卡（cost_card_quicks）：建单、修改时勾「设为快捷成本卡」，按板块 + 部门 + 品名记下那张卡，下次点它带出全部原料；同名再设换成新卡。
// · 第四次优化（店主 2026-12-14，docs/COST_CARDS.md 第 13 节）：快捷成本卡面板里能改原料与用量（另建一张随即作废的卡，快捷成本卡改指着它）。
// · 写入带操作编号，查回、确认作废走 ERP 那一套（cost_card、cost_card_issue、cost_card_void、cost_item、cost_item_price、cost_item_delete、cost_card_send、
//   cost_card_revise、cost_card_quick）。
// · 金额：一张卡超过 MAX_CARD_CENTS 的建不了、出不了单（验收 P1 cost-card-unsafe-integer-stored-cents），存下的金额都是精确整数。
//
// 锁（docs/LOCKING.md「成本卡」）：
//   · 建卡：操作编号（咨询锁）→ 用到的原料按 id 升序 FOR SHARE（与删除、改价串行）→ 单号计数 → 插入卡与行 →（设为快捷）快捷成本卡同名那一行（插入或换卡）。
//   · 修改卡：操作编号（咨询锁）→ 原卡一行 FOR UPDATE → 用到的原料按 id 升序 FOR SHARE → 单号计数 → 插入新卡与行 → 原卡作废 →（设为快捷）快捷成本卡。
//   · 移除快捷成本卡：操作编号（咨询锁）→ 那一行 FOR UPDATE。
//   · 修改快捷成本卡（第四次优化）：操作编号（咨询锁）→ 读那一行（不加锁）→ 用到的原料按 id 升序 FOR SHARE → 单号计数 → 插入新卡与行 → 作废
//     → 快捷成本卡那一行（UPDATE，带页面看到的卡再核对）。
//   · 改价、删除原料：操作编号（咨询锁）→ 那样原料一行 FOR UPDATE。
//   · 出单：操作编号（咨询锁）→ 所选的卡按 id 升序 FOR UPDATE → 读原料现价（不加锁）→ 单号计数 → 插入出单与明细。
//   · 删除卡：操作编号（咨询锁）→ 那张卡一行 FOR UPDATE。
//   · 转交（出单表）：操作编号（咨询锁）→ 插入一条记录，不锁别的行。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  COST_BOARD_LABELS,
  COST_BOARD_PERMISSION,
  COST_BOARDS,
  COST_UNITS,
  MAX_CARD_LINES,
  MAX_CARD_NAME,
  MAX_CARD_CENTS,
  MAX_ISSUE_CARDS,
  MAX_ITEM_NAME,
  MAX_PACK,
  MAX_PC_LABEL,
  MAX_PRICE_CENTS,
  MAX_QTY_MILLI,
  MAX_RECIPIENT,
  MAX_SIZE_MILLI,
  baseUnitOf,
  costBoardsOf,
  itemLineCents,
  itemLineCentsExact,
  itemRefCents,
  refUnitOf,
  totalChangeBp,
  type BoardCell,
  type CostBoard,
  type CostBoardReport,
  type CostCard,
  type CostCardDay,
  type CostCardIssue,
  type CostCardLine,
  type CostCardOptions,
  type CostItem,
  type CostPriceChange,
  type CostPriceResult,
  type CostQuick,
  type CostUnit,
} from '@shared/cost-cards';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import { departmentName, positionOf } from '@shared/positions';
import { guardAny } from '../auth/guard';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { csvReply, toCsv } from '../lib/csv';
import { checkDateRange } from '../lib/dates';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId } from '../lib/store-context';
import { hashedRef, openOp, submitOnce, type HashedRow } from '../lib/op-keys';
import { nextDocNo, setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { erpOpAbandoned } from './erp-ops';
import { businessDate } from './frontdesk/index';
import { effectiveCost } from './inventory/index';

const CARD_PERMS = ['costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily', 'costcard.all'] as const;
const PRICE_PERMS = ['costcard.price', 'costcard.all'] as const;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const idOf = (params: unknown) => parse(z.object({ id: z.coerce.number().int().positive() }), params).id;

/** 能建单、能看卡的板块 */
const boardsOf = (actor: Actor): CostBoard[] => costBoardsOf((p) => can(actor, p));
/** 看得到的原料：填单换价、管理者看四个板块，别的人看自己的板块 */
const itemBoardsOf = (actor: Actor): CostBoard[] => (can(actor, 'costcard.price') || can(actor, 'costcard.all') ? [...COST_BOARDS] : boardsOf(actor));

/** 一个人岗位所在的部门；没有岗位的（老账号、专用账号）为空 */
const deptOf = (actor: Actor): string | null => (actor.position ? positionOf(actor.position).department : null);
/** 只看哪个部门的卡（店主 2026-12-10「各部门成本卡与对应部门账号权限绑定」）：「成本卡：全部」与没有岗位的账号不限（空） */
const deptScopeOf = (actor: Actor): string | null => (can(actor, 'costcard.all') ? null : deptOf(actor));
/** 卡（别名 c）看不看得到：不限部门的都看得到；只管板块的人看本部门建的与自己建的（换过部门的人照旧看得到自己以前建的） */
function cardDeptCond(db: Db, actor: Actor) {
  const dept = deptScopeOf(actor);
  return dept === null ? db`true` : db`(c.dept = ${dept} OR c.created_by = ${actor.id})`;
}
/** 快捷成本卡（别名 q）看不看得到：板块能建单、部门对得上（不限部门的看所有部门的） */
function quickCond(db: Db, actor: Actor) {
  const boards = boardsOf(actor);
  if (!boards.length) return db`false`;
  const dept = deptScopeOf(actor);
  return dept === null ? db`q.board IN ${db(boards)}` : db`q.board IN ${db(boards)} AND q.dept = ${dept}`;
}

/** 一张卡超过上限（100 亿元）拒绝：存下的金额、一次出单的合计都在安全整数以内 */
function assertCardCents(total: bigint, name: string) {
  if (total > BigInt(MAX_CARD_CENTS)) throw unprocessable('CARD_TOO_LARGE', `「${name}」的成本超过 ${formatYuan(MAX_CARD_CENTS)} 了，请核对用量和原料的采购价、含量`);
}

/** 旧卡（迁移 883 以前按 ERP 物料建的）的物料现在有没有成本（与 effectiveCost 同一判断）；只给管理者看板用 */
const costKnown = (db: Db) => db`(m.avg_cost_e4 > 0 OR NOT m.cost_estimated OR (m.ref_price_cents IS NOT NULL AND m.purchase_factor_milli > 0))`;
/** 一行按原料现在的采购价的成本（分），与 itemLineCents 同一算法（整数，四舍五入；用量、采购价都有上限，乘积在 bigint 以内） */
const curLineSql = (db: Db) => db`((l.qty_milli * i.price_cents * 2 + i.size_milli) / (2 * i.size_milli))`;

// ───────────────────────── 读 ─────────────────────────

type ItemRow = { id: number; board: CostBoard; name: string; unit: CostUnit; pack: string; sizeMilli: number; pcLabel: string; priceCents: number; priceChangedAt: string };
const itemColumns = (db: Db) => db`i.id, i.board, i.name, i.unit, i.pack, i.size_milli, i.pc_label, i.price_cents, i.price_changed_at`;
const itemOf = (r: ItemRow): CostItem => ({
  id: Number(r.id),
  board: r.board,
  name: r.name,
  unit: r.unit,
  pack: r.pack,
  sizeMilli: Number(r.sizeMilli),
  pcLabel: r.pcLabel,
  priceCents: Number(r.priceCents),
  priceChangedAt: new Date(r.priceChangedAt).toISOString(),
});

export async function costCardOptions(deps: Deps, actor: Actor): Promise<CostCardOptions> {
  const { sql } = deps;
  const boards = itemBoardsOf(actor);
  const items = boards.length
    ? await sql<ItemRow[]>`
        SELECT ${itemColumns(sql)} FROM cost_items i
        WHERE i.store_id = ${currentStoreId()} AND i.deleted_at IS NULL AND i.board IN ${sql(boards)}
        ORDER BY i.board, i.id`
    : [];
  const scope = deptScopeOf(actor);
  return {
    today: await businessDate(sql, deps, new Date()),
    items: items.map(itemOf),
    quicks: await costQuicks(sql, actor),
    dept: scope === null ? null : { key: scope, name: departmentName(scope) },
  };
}

/** 看得到的快捷成本卡（按品名排），每张带那张卡的原料与用量；onlyId：只要这一张（修改以后回给页面） */
export async function costQuicks(db: Db, actor: Actor, onlyId?: number): Promise<CostQuick[]> {
  const rows = await db<{ id: number; board: CostBoard; dept: string | null; name: string; cardId: number; updatedBy: string; updatedAt: string }[]>`
    SELECT q.id, q.board, q.dept, q.name, q.card_id, st.display_name AS updated_by, q.updated_at
    FROM cost_card_quicks q JOIN staff st ON st.id = q.updated_by
    WHERE q.store_id = ${currentStoreId()} AND q.removed_at IS NULL AND ${quickCond(db, actor)} ${onlyId === undefined ? db`` : db`AND q.id = ${onlyId}`}
    ORDER BY q.board, q.name, q.id`;
  const cardIds = [...new Set(rows.map((r) => Number(r.cardId)))];
  const lines = cardIds.length
    ? await db<{ cardId: number; itemId: number; qtyMilli: number }[]>`SELECT card_id, item_id, qty_milli FROM cost_card_item_lines WHERE card_id IN ${db(cardIds)} ORDER BY id`
    : [];
  return rows.map((r) => ({
    id: Number(r.id),
    board: r.board,
    dept: r.dept,
    deptName: departmentName(r.dept),
    name: r.name,
    cardId: Number(r.cardId),
    lines: lines.filter((l) => Number(l.cardId) === Number(r.cardId)).map((l) => ({ itemId: Number(l.itemId), qtyMilli: Number(l.qtyMilli) })),
    updatedBy: r.updatedBy,
    updatedAt: new Date(r.updatedAt).toISOString(),
  }));
}

type ChangeRow = { id: number; itemId: number; fromCents: number; toCents: number; at: string; by: string };
const changeOf = (r: ChangeRow): CostPriceChange => ({
  id: Number(r.id),
  itemId: Number(r.itemId),
  fromCents: Number(r.fromCents),
  toCents: Number(r.toCents),
  at: new Date(r.at).toISOString(),
  by: r.by,
});

/** 换价流水（填单换价、价格浮动用）：在用的原料的每一次改价，按时间先后 */
export async function costPriceChanges(db: Db): Promise<CostPriceChange[]> {
  const rows = await db<ChangeRow[]>`
    SELECT p.id, p.item_id, p.from_cents, p.to_cents, p.changed_at AS at, st.display_name AS by
    FROM cost_item_prices p JOIN cost_items i ON i.id = p.item_id JOIN staff st ON st.id = p.changed_by
    WHERE i.store_id = ${currentStoreId()} AND i.deleted_at IS NULL
    ORDER BY p.changed_at, p.id`;
  return rows.map(changeOf);
}

/** 成本卡（给定板块里、没删的），按建单时间倒序；每行按原料现在的采购价重算 */
async function loadCards(db: Db, boards: readonly CostBoard[], where: ReturnType<Db>, includeSource = false): Promise<CostCard[]> {
  if (!boards.length) return [];
  const rows = await db<
    {
      id: number;
      cardNo: string;
      board: CostBoard;
      name: string;
      businessDate: string;
      createdById: number;
      createdBy: string;
      createdAt: string;
      dept: string | null;
      revisedBy: string | null;
      revisedAt: string | null;
      baseTotalCents: number;
      serviceItemId: number | null;
      sourceRecipeId: number | null;
      costIncomplete: boolean;
      oldIssuedAt: string | null;
      newIssuedAt: string | null;
    }[]
  >`
    SELECT c.id, c.card_no, c.board, c.name, c.business_date::text AS business_date, c.created_by AS created_by_id, st.display_name AS created_by,
           c.item_id AS service_item_id, c.source_recipe_id, c.cost_incomplete,
           c.created_at, c.dept, rv.display_name AS revised_by, c.revised_at, c.base_total_cents, iss.issued_at AS old_issued_at,
           -- 最近一次出单：修改出来的卡连它接替的原卡（一路往前）一起算
           (SELECT max(s.issued_at) FROM cost_card_issue_cards ic JOIN cost_card_issues s ON s.id = ic.issue_id
             WHERE ic.card_id IN (
               WITH RECURSIVE chain (id, prev) AS (
                 SELECT c.id, c.revises_id
                 UNION ALL
                 SELECT p.id, p.revises_id FROM cost_cards p JOIN chain ON p.id = chain.prev)
               SELECT chain.id FROM chain)) AS new_issued_at
    FROM cost_cards c
    JOIN staff st ON st.id = c.created_by
    LEFT JOIN staff rv ON rv.id = c.revised_by
    LEFT JOIN cost_card_issues iss ON iss.id = c.issue_id
    WHERE c.store_id = ${currentStoreId()} AND c.voided_at IS NULL AND c.board IN ${db(boards)} AND ${where}
    ORDER BY c.created_at DESC, c.id DESC`;
  const ids = rows.map((r) => Number(r.id));
  const itemLines = ids.length
    ? await db<(ItemRow & { cardId: number; qtyMilli: number; deleted: boolean })[]>`
        SELECT l.card_id, l.qty_milli, ${itemColumns(db)}, i.deleted_at IS NOT NULL AS deleted
        FROM cost_card_item_lines l JOIN cost_items i ON i.id = l.item_id
        WHERE l.card_id IN ${db(ids)} ORDER BY l.id`
    : [];
  const oldLines = ids.length
    ? await db<{ cardId: number; materialId: number; name: string; unit: string; qtyMilli: number; unitCostE4: number; lineCents: number }[]>`
        SELECT card_id, material_id, material_name AS name, unit, qty_milli, unit_cost_e4, line_cents FROM cost_card_lines WHERE card_id IN ${db(ids)} ORDER BY id`
    : [];
  const linesOf = new Map<number, CostCardLine[]>();
  const newCards = new Set<number>();
  const push = (cardId: number, line: CostCardLine) => linesOf.set(cardId, [...(linesOf.get(cardId) ?? []), line]);
  for (const l of itemLines) {
    const item = itemOf(l);
    const qtyMilli = Number(l.qtyMilli);
    newCards.add(Number(l.cardId));
    push(Number(l.cardId), {
      itemId: item.id,
      name: item.name,
      qtyMilli,
      qtyUnit: baseUnitOf(item),
      refCents: itemRefCents(item),
      refUnit: refUnitOf(item),
      subCents: itemLineCents(qtyMilli, item.priceCents, item.sizeMilli),
      deleted: l.deleted,
    });
  }
  for (const l of oldLines) {
    push(Number(l.cardId), {
      itemId: null,
      ...(includeSource ? { materialId: Number(l.materialId) } : {}),
      name: l.name,
      qtyMilli: Number(l.qtyMilli),
      qtyUnit: l.unit,
      // 每库存单位 1/10000 分 → 分，四舍五入
      refCents: Math.floor((Number(l.unitCostE4) * 2 + 10_000) / 20_000),
      refUnit: l.unit,
      subCents: Number(l.lineCents),
      deleted: false,
    });
  }
  const latest = (a: string | null, b: string | null) => (a && b ? (new Date(a) > new Date(b) ? a : b) : (a ?? b));
  return rows.map((r) => {
    const legacy = !newCards.has(Number(r.id));
    const lines = linesOf.get(Number(r.id)) ?? [];
    const billed = latest(r.oldIssuedAt, r.newIssuedAt);
    return {
      id: Number(r.id),
      cardNo: r.cardNo,
      board: r.board,
      name: r.name,
      businessDate: r.businessDate,
      createdById: Number(r.createdById),
      createdBy: r.createdBy,
      createdAt: new Date(r.createdAt).toISOString(),
      dept: r.dept,
      deptName: departmentName(r.dept),
      revisedBy: r.revisedBy,
      revisedAt: r.revisedAt ? new Date(r.revisedAt).toISOString() : null,
      baseTotalCents: Number(r.baseTotalCents),
      totalCents: legacy ? Number(r.baseTotalCents) : lines.reduce((n, l) => n + l.subCents, 0),
      legacy,
      ...(legacy && includeSource
        ? {
            source: {
              serviceItemId: r.serviceItemId === null ? null : Number(r.serviceItemId),
              recipeId: r.sourceRecipeId === null ? null : Number(r.sourceRecipeId),
              incomplete: r.costIncomplete,
            },
          }
        : {}),
      lines,
      billedAt: billed ? new Date(billed).toISOString() : null,
    };
  });
}

/** 某一天（营业日）的卡（看得到的板块与部门） */
export const costCardsOfDay = (db: Db, actor: Actor, date: string) =>
  loadCards(db, boardsOf(actor), db`c.business_date = ${date} AND ${cardDeptCond(db, actor)}`, can(actor, 'inventory.read') && can(actor, 'inventory.cost'));

/** 一段日期（营业日，最多 366 天）的卡（看得到的板块）：历史记录「导出表格」用 */
export function costCardsOfRange(db: Db, actor: Actor, from: string, to: string) {
  checkDateRange(from, to);
  return loadCards(db, boardsOf(actor), db`c.business_date BETWEEN ${from} AND ${to} AND ${cardDeptCond(db, actor)}`);
}

/** 历史记录的日期栏：有卡的每一天，自己建的、别人建的各几张与现价合计 */
export async function costCardDays(db: Db, actor: Actor): Promise<CostCardDay[]> {
  const boards = boardsOf(actor);
  if (!boards.length) return [];
  const rows = await db<{ date: string; mine: boolean; n: number; cents: number }[]>`
    SELECT c.business_date::text AS date, c.created_by = ${actor.id} AS mine, count(*)::int AS n,
           sum(CASE WHEN x.n > 0 THEN x.cents ELSE c.base_total_cents END)::bigint AS cents
    FROM cost_cards c
    LEFT JOIN LATERAL (
      SELECT count(*) AS n, coalesce(sum(${curLineSql(db)}), 0) AS cents
      FROM cost_card_item_lines l JOIN cost_items i ON i.id = l.item_id WHERE l.card_id = c.id
    ) x ON true
    WHERE c.store_id = ${currentStoreId()} AND c.voided_at IS NULL AND c.board IN ${db(boards)} AND ${cardDeptCond(db, actor)}
    GROUP BY 1, 2 ORDER BY 1 DESC`;
  const byDate = new Map<string, CostCardDay>();
  for (const r of rows) {
    const d = byDate.get(r.date) ?? { date: r.date, mineCount: 0, mineCents: 0, othersCount: 0, othersCents: 0 };
    if (r.mine) {
      d.mineCount += r.n;
      d.mineCents += Number(r.cents);
    } else {
      d.othersCount += r.n;
      d.othersCents += Number(r.cents);
    }
    byDate.set(r.date, d);
  }
  return [...byDate.values()];
}

// ───────────────────────── 原料：新增、换价、删除（填单换价） ─────────────────────────

const ItemInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  board: z.enum(COST_BOARDS, '请选所属板块'),
  name: z.string().trim().min(1, '请填写原料名称').max(MAX_ITEM_NAME, `原料名称最多 ${MAX_ITEM_NAME} 个字`),
  unit: z.enum(COST_UNITS, '请选计量单位'),
  pack: z.string().trim().min(1, '请填写采购单位').max(MAX_PACK, `采购单位最多 ${MAX_PACK} 个字`),
  sizeMilli: z.number().int().min(1, '请填写每采购单位含量').max(MAX_SIZE_MILLI, '每采购单位含量太大了'),
  priceCents: z.number().int().min(0, '请填写正确的采购价').max(MAX_PRICE_CENTS, '采购价太大了'),
  pcLabel: z.string().trim().max(MAX_PC_LABEL, `称呼最多 ${MAX_PC_LABEL} 个字`).default(''),
});

const nameTaken = (e: unknown) => {
  const err = e as { code?: string; constraint_name?: string };
  return err.code === '23505' && err.constraint_name === 'cost_items_name_uq';
};

/** 新增原料：操作编号（咨询锁）→ 同编号建过的原样返回 → 确认作废过的拒绝 → 插入（同板块重名由唯一索引兜底） */
export async function createCostItem(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ item: CostItem; replayed: boolean }> {
  const input = parse(ItemInput, raw);
  const { clientKey, ...rest } = input;
  const body = { ...rest, pcLabel: rest.unit === 'pc' ? rest.pcLabel || '个' : '' };
  const requestHash = hashRequest(body);
  const find = async (db: Db) => {
    const [done] = await db<(ItemRow & { requestHash: string })[]>`SELECT ${itemColumns(db)}, i.request_hash FROM cost_items i WHERE i.client_key = ${clientKey}`;
    if (done && done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一样原料上了，请刷新页面后重新填写');
    return done ? itemOf(done) : null;
  };
  const { id: item, replayed } = await submitOnce(deps.sql, { key: clientKey, type: 'cost_item', find }, async (tx) => {
    const [row] = await tx<ItemRow[]>`
        INSERT INTO cost_items AS i (board, name, unit, pack, size_milli, pc_label, price_cents, client_key, request_hash, created_by)
        VALUES (${body.board}, ${body.name}, ${body.unit}, ${body.pack}, ${body.sizeMilli}, ${body.pcLabel}, ${body.priceCents}, ${clientKey}, ${requestHash}, ${ctx.actor.id})
        RETURNING ${itemColumns(tx)}`;
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'cost_item', targetType: 'cost_item', targetId: row!.id, detail: body, ip: ctx.ip });
    return itemOf(row!);
  }).catch((e) => {
    if (nameTaken(e)) throw conflict('ITEM_NAME_TAKEN', `「${COST_BOARD_LABELS[input.board]}」板块已经有「${input.name}」了`);
    throw e;
  });
  return { item, replayed };
}

const PriceInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  priceCents: z.number().int().min(0, '请输入正确的价格').max(MAX_PRICE_CENTS, '采购价太大了'),
  /** 改的人看到的原价：别人刚改过就拒绝，免得盖掉 */
  expectedPriceCents: z.number().int().min(0).max(MAX_PRICE_CENTS),
});

/** 改采购价：操作编号（咨询锁）→ 同编号改过的原样返回 → 那样原料 FOR UPDATE → 核对原价 → 追加换价流水、改原料 */
export async function changeCostItemPrice(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<CostPriceResult & { replayed: boolean }> {
  const input = parse(PriceInput, raw);
  const requestHash = hashRequest({ itemId: id, priceCents: input.priceCents, expectedPriceCents: input.expectedPriceCents });
  const find = (db: Db) =>
    hashedRef(db<HashedRow[]>`SELECT id, request_hash FROM cost_item_prices WHERE client_key = ${input.clientKey}`, requestHash, '这个操作编号已经用在另一次换价上了，请刷新页面后重新填写');
  return deps.sql.begin(async (tx) => {
    const done = await openOp(tx, input.clientKey, 'cost_item_price', find);
    const result = async (changeId: number, replayed: boolean) => {
      const [item] = await tx<ItemRow[]>`SELECT ${itemColumns(tx)} FROM cost_items i WHERE i.id = ${id}`;
      const [change] = await tx<ChangeRow[]>`
        SELECT p.id, p.item_id, p.from_cents, p.to_cents, p.changed_at AS at, st.display_name AS by
        FROM cost_item_prices p JOIN staff st ON st.id = p.changed_by WHERE p.id = ${changeId}`;
      const boards = boardsOf(ctx.actor);
      const [n] = boards.length
        ? await tx<{ n: number }[]>`
            SELECT count(DISTINCT c.id)::int AS n FROM cost_card_item_lines l JOIN cost_cards c ON c.id = l.card_id
            WHERE l.item_id = ${id} AND c.voided_at IS NULL AND c.board IN ${tx(boards)} AND ${cardDeptCond(tx, ctx.actor)}`
        : [{ n: 0 }];
      return { item: itemOf(item!), change: changeOf(change!), cards: n!.n, replayed };
    };
    if (done !== null) return result(done, true);
    const [it] = await tx<{ name: string; priceCents: number; deletedAt: string | null }[]>`
      SELECT name, price_cents, deleted_at FROM cost_items WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!it || it.deletedAt) throw notFound('这样原料不在了，请刷新');
    if (Number(it.priceCents) !== input.expectedPriceCents) throw conflict('PRICE_CHANGED', `「${it.name}」的价格刚被别人改成 ${formatYuan(Number(it.priceCents))} 了，请刷新后再改`);
    if (input.priceCents === input.expectedPriceCents) throw unprocessable('PRICE_SAME', '价格没有变');
    const [change] = await tx<{ id: number }[]>`
      INSERT INTO cost_item_prices (item_id, from_cents, to_cents, client_key, request_hash, changed_by)
      VALUES (${id}, ${input.expectedPriceCents}, ${input.priceCents}, ${input.clientKey}, ${requestHash}, ${ctx.actor.id}) RETURNING id`;
    await tx`UPDATE cost_items SET price_cents = ${input.priceCents}, price_changed_at = now() WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'cost_item_price',
      targetType: 'cost_item',
      targetId: id,
      detail: { name: it.name, fromCents: input.expectedPriceCents, toCents: input.priceCents },
      ip: ctx.ip,
    });
    return result(Number(change!.id), false);
  });
}

const KeyInput = z.object({ clientKey: z.uuid('操作编号不正确') });

/** 删除、移除的编号记在那一行自己身上（delete_key、remove_key、void_key）：查到的要正是这一行 */
async function sameRow(rows: PromiseLike<{ id: number }[]>, id: number, what: string): Promise<number | null> {
  const [done] = await rows;
  if (done && Number(done.id) !== id) throw conflict('IDEMPOTENCY_CONFLICT', `这个操作编号已经用在${what}上了，请刷新页面后重新操作`);
  return done ? id : null;
}

/** 删除原料（标记）：操作编号（咨询锁）→ 同编号删过的原样返回 → 那样原料 FOR UPDATE → 标记删除；引用它的卡照旧按删除前的采购价算 */
export async function deleteCostItem(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ id: number; replayed: boolean }> {
  const { clientKey } = parse(KeyInput, raw);
  const find = (db: Db) => sameRow(db<{ id: number }[]>`SELECT id FROM cost_items WHERE delete_key = ${clientKey}`, id, '删除另一样原料');
  return submitOnce(deps.sql, { key: clientKey, type: 'cost_item_delete', find }, async (tx) => {
    const [it] = await tx<{ name: string; deletedAt: string | null }[]>`SELECT name, deleted_at FROM cost_items WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!it) throw notFound('没有这样原料');
    if (it.deletedAt) throw conflict('ITEM_DELETED', `「${it.name}」已经删除了`);
    await tx`UPDATE cost_items SET deleted_at = now(), deleted_by = ${ctx.actor.id}, delete_key = ${clientKey} WHERE id = ${id}`;
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'cost_item_delete', targetType: 'cost_item', targetId: id, detail: { name: it.name }, ip: ctx.ip });
    return id;
  });
}

// ───────────────────────── 成本卡：建单、出单、删除、转交 ─────────────────────────

const LinesInput = z
  .array(z.object({ itemId: z.number().int().positive(), qtyMilli: z.number().int().min(0, '用量不对').max(MAX_QTY_MILLI, '用量太大了') }))
  .min(1, '还没选原料')
  .max(MAX_CARD_LINES, `一张卡最多 ${MAX_CARD_LINES} 样原料`);
const CardName = z.string().trim().min(1, '请填写品名').max(MAX_CARD_NAME, `品名最多 ${MAX_CARD_NAME} 个字`);

const CardInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  board: z.enum(COST_BOARDS, '请选板块'),
  name: CardName,
  lines: LinesInput,
  /** 设为快捷成本卡（第三次开发）：下次建单直接点它带出全部原料 */
  quick: z.boolean().default(false),
});

const ReviseInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  name: CardName,
  lines: LinesInput,
  quick: z.boolean().default(false),
});

function assertBoard(actor: Actor, board: CostBoard) {
  if (!can(actor, 'costcard.all') && !can(actor, COST_BOARD_PERMISSION[board])) throw forbidden(`没有「${COST_BOARD_LABELS[board]}」板块的成本卡权限`);
}

/** 只管板块的人只能动本部门的卡与自己建的（「成本卡：全部」、没有岗位的账号不限） */
function assertDept(actor: Actor, card: { dept: string | null; createdBy: number }) {
  const dept = deptScopeOf(actor);
  if (dept !== null && card.dept !== dept && Number(card.createdBy) !== actor.id) throw forbidden('这是别的部门的成本卡');
}

const reloadCard = async (db: Db, cardId: number) => (await loadCards(db, COST_BOARDS, db`c.id = ${cardId}`))[0]!;

/** 请求摘要：没勾快捷的与加这一项以前的写法一样（之前发出去、还没结论的请求原样重提照旧对得上） */
const withQuick = <T extends object>(body: T, quick: boolean) => (quick ? { ...body, quick } : body);

/** 锁住用到的原料（按 id 升序 FOR SHARE），按此刻的采购价算每行与合计；删了的、不是这个板块的、超过上限的拒绝 */
async function priceLines(tx: Db, board: CostBoard, name: string, input: readonly { itemId: number; qtyMilli: number }[]) {
  const ids = input.map((l) => l.itemId);
  if (new Set(ids).size !== ids.length) throw unprocessable('DUPLICATE_ITEM', '同一样原料在一张卡里只能出现一次');
  const items = await tx<{ id: number; board: CostBoard; name: string; priceCents: number; sizeMilli: number; deletedAt: string | null }[]>`
    SELECT id, board, name, price_cents, size_milli, deleted_at FROM cost_items
    WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR SHARE`;
  const byId = new Map(items.map((i) => [Number(i.id), i]));
  const lines = input.map((l) => {
    const it = byId.get(l.itemId);
    if (!it || it.deletedAt) throw unprocessable('ITEM_NOT_FOUND', `${it ? `「${it.name}」` : '有原料'}已经删除了，请刷新后重新点选`);
    if (it.board !== board) throw unprocessable('ITEM_BOARD', `「${it.name}」不是${COST_BOARD_LABELS[board]}板块的原料`);
    const priceCents = Number(it.priceCents);
    return { ...l, priceCents, cents: itemLineCentsExact(l.qtyMilli, priceCents, Number(it.sizeMilli)) };
  });
  const total = lines.reduce((n, l) => n + l.cents, 0n);
  assertCardCents(total, name);
  // 合计不超过上限，每一行也不超过，换成 number 不丢精度
  return { lines: lines.map((l) => ({ ...l, cents: Number(l.cents) })), total: Number(total) };
}

/** 插入一张卡与它的原料行（建卡、修改、导入共用），返回卡的 id */
export async function insertCard(
  tx: Db,
  card: { cardNo: string; board: CostBoard; name: string; date: string; total: number; clientKey: string; requestHash: string; createdBy: number; dept: string | null },
  lines: readonly { itemId: number; qtyMilli: number; priceCents: number; cents: number }[],
  revise?: { revisesId: number; revisedBy: number; createdAt: string },
): Promise<number> {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO cost_cards (card_no, board, name, business_date, base_total_cents, client_key, request_hash, created_by, dept, created_at, revises_id, revised_by, revised_at)
    VALUES (${card.cardNo}, ${card.board}, ${card.name}, ${card.date}, ${card.total}, ${card.clientKey}, ${card.requestHash}, ${card.createdBy}, ${card.dept},
            ${revise ? revise.createdAt : tx`now()`}, ${revise?.revisesId ?? null}, ${revise?.revisedBy ?? null}, ${revise ? tx`now()` : null})
    RETURNING id`;
  for (const l of lines) {
    await tx`
      INSERT INTO cost_card_item_lines (card_id, item_id, qty_milli, price_cents, line_cents)
      VALUES (${row!.id}, ${l.itemId}, ${l.qtyMilli}, ${l.priceCents}, ${l.cents})`;
  }
  return Number(row!.id);
}

/**
 * 设为快捷成本卡：同一板块、同一部门、同一品名在用的那一张换成这张卡，没有就新建一张（唯一索引兜底并发）。
 * 部门照卡（修改出来的卡照原卡），所以本部门的人下次都点得到
 */
export async function markQuick(tx: Db, card: { id: number; board: CostBoard; dept: string | null; name: string }, ctx: { actor: Pick<Actor, 'id'>; ip?: string }) {
  const [q] = await tx<{ id: number; created: boolean }[]>`
    INSERT INTO cost_card_quicks AS q (board, dept, name, card_id, created_by, updated_by)
    VALUES (${card.board}, ${card.dept}, ${card.name}, ${card.id}, ${ctx.actor.id}, ${ctx.actor.id})
    ON CONFLICT (store_id, board, coalesce(dept, ''), btrim(name)) WHERE removed_at IS NULL
    DO UPDATE SET card_id = EXCLUDED.card_id, updated_by = EXCLUDED.updated_by, updated_at = now()
    RETURNING q.id, (xmax = 0) AS created`;
  await writeAudit(tx, {
    staffId: ctx.actor.id,
    action: 'cost_card_quick',
    targetType: 'cost_card_quick',
    targetId: q!.id,
    detail: { name: card.name, board: card.board, dept: card.dept, cardId: card.id, replaced: !q!.created },
    ip: ctx.ip,
  });
}

export async function createCostCard(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ card: CostCard; replayed: boolean }> {
  const input = parse(CardInput, raw);
  assertBoard(ctx.actor, input.board);
  const { clientKey, quick, ...body } = input;
  const requestHash = hashRequest(withQuick(body, quick));
  const find = (db: Db) =>
    hashedRef(db<HashedRow[]>`SELECT id, request_hash FROM cost_cards WHERE client_key = ${clientKey}`, requestHash, '这个操作编号已经用在另一张成本卡上了，请刷新页面后重新填写');
  return deps.sql.begin(async (tx) => {
    const done = await openOp(tx, clientKey, 'cost_card', find);
    if (done !== null) return { card: await reloadCard(tx, done), replayed: true };
    const { lines, total } = await priceLines(tx, input.board, input.name, input.lines);
    const date = await businessDate(tx, deps, ctx.at ?? new Date());
    const cardNo = await nextDocNo(tx, 'cost_card', 'CB', date);
    const dept = deptOf(ctx.actor);
    const id = await insertCard(tx, { cardNo, board: input.board, name: input.name, date, total, clientKey, requestHash, createdBy: ctx.actor.id, dept }, lines);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'cost_card',
      targetType: 'cost_card',
      targetId: id,
      detail: { cardNo, board: input.board, name: input.name, totalCents: total, lines: lines.length, dept, quick },
      ip: ctx.ip,
    });
    if (quick) await markQuick(tx, { id, board: input.board, dept, name: input.name }, ctx);
    return { card: await reloadCard(tx, id), replayed: false };
  });
}

/**
 * 修改成本卡（历史记录里的「修改」，店主 2026-12-10）：已生效的卡不改，原卡作废（原因记「修改」）、同一事务建一张改好的卡接替它。
 * 新卡与原卡同一营业日、同一板块，建卡人、部门与建单时刻照原卡，另记谁改的、什么时候；按此刻的采购价算。
 * 原卡设成了快捷成本卡的，快捷成本卡跟着换成改好的卡（品名照旧）；勾了「设为快捷成本卡」的再按新品名设一张（同名的换成这张）。
 * 操作编号（咨询锁）→ 同编号改过的原样返回 → 没被确认作废 → 原卡 FOR UPDATE（删了的、改过的、旧卡拒绝；自己建的或「全部」才能改）
 * → 原料 FOR SHARE → 单号计数 → 插入新卡 → 原卡作废 → 快捷成本卡（跟着换、设为快捷）
 */
export async function reviseCostCard(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ card: CostCard; replayed: boolean }> {
  const input = parse(ReviseInput, raw);
  const { clientKey, quick, ...body } = input;
  const requestHash = hashRequest(withQuick({ revises: id, ...body }, quick));
  const find = (db: Db) =>
    hashedRef(db<HashedRow[]>`SELECT id, request_hash FROM cost_cards WHERE client_key = ${clientKey}`, requestHash, '这个操作编号已经用在另一张成本卡上了，请刷新页面后重新修改');
  return deps.sql.begin(async (tx) => {
    const done = await openOp(tx, clientKey, 'cost_card_revise', find);
    if (done !== null) return { card: await reloadCard(tx, done), replayed: true };
    const [old] = await tx<
      {
        board: CostBoard;
        name: string;
        cardNo: string;
        businessDate: string;
        createdBy: number;
        createdAt: string;
        dept: string | null;
        voidedAt: string | null;
        voidReason: string | null;
        legacy: boolean;
      }[]
    >`
      SELECT c.board, c.name, c.card_no, c.business_date::text AS business_date, c.created_by, c.created_at, c.dept, c.voided_at, c.void_reason,
             NOT EXISTS (SELECT 1 FROM cost_card_item_lines l WHERE l.card_id = c.id) AS legacy
      FROM cost_cards c WHERE c.id = ${id} AND c.store_id = ${currentStoreId()} FOR UPDATE`;
    if (!old) throw notFound('没有这张成本卡');
    assertBoard(ctx.actor, old.board);
    assertDept(ctx.actor, old);
    if (Number(old.createdBy) !== ctx.actor.id && !can(ctx.actor, 'costcard.all')) throw forbidden('只能修改自己建的成本卡');
    if (old.voidedAt) throw conflict('CARD_VOIDED', old.voidReason === '修改' ? `「${old.name}」刚被修改过了，请刷新后在新的那张上改` : `「${old.name}」已经删除了`);
    if (old.legacy) throw conflict('CARD_LEGACY', '这是上一版按 ERP 物料建的卡，不能修改');
    const { lines, total } = await priceLines(tx, old.board, input.name, input.lines);
    const cardNo = await nextDocNo(tx, 'cost_card', 'CB', old.businessDate);
    const newId = await insertCard(tx, { cardNo, board: old.board, name: input.name, date: old.businessDate, total, clientKey, requestHash, createdBy: Number(old.createdBy), dept: old.dept }, lines, {
      revisesId: id,
      revisedBy: ctx.actor.id,
      createdAt: old.createdAt,
    });
    await tx`UPDATE cost_cards SET voided_at = now(), voided_by = ${ctx.actor.id}, void_reason = '修改', void_key = ${clientKey} WHERE id = ${id}`;
    const followed = await tx<{ id: number }[]>`
      UPDATE cost_card_quicks SET card_id = ${newId}, updated_by = ${ctx.actor.id}, updated_at = now()
      WHERE card_id = ${id} AND removed_at IS NULL RETURNING id`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'cost_card_revise',
      targetType: 'cost_card',
      targetId: newId,
      detail: { revises: id, fromCardNo: old.cardNo, cardNo, fromName: old.name, name: input.name, totalCents: total, lines: lines.length, quick, quicksFollowed: followed.map((q) => Number(q.id)) },
      ip: ctx.ip,
    });
    if (quick) await markQuick(tx, { id: newId, board: old.board, dept: old.dept, name: input.name }, ctx);
    return { card: await reloadCard(tx, newId), replayed: false };
  });
}

/** 移除快捷成本卡（标记）：操作编号（咨询锁）→ 同编号移除过的原样返回 → 没被确认作废 → 那一行 FOR UPDATE → 看得到才能移除 */
export async function removeCostQuick(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ id: number; replayed: boolean }> {
  const { clientKey } = parse(KeyInput, raw);
  const find = (db: Db) => sameRow(db<{ id: number }[]>`SELECT id FROM cost_card_quicks WHERE remove_key = ${clientKey}`, id, '移除另一张快捷成本卡');
  return submitOnce(deps.sql, { key: clientKey, type: 'cost_card_quick', find }, async (tx) => {
    const [q] = await tx<{ name: string; removedAt: string | null; visible: boolean }[]>`
      SELECT q.name, q.removed_at, ${quickCond(tx, ctx.actor)} AS visible FROM cost_card_quicks q WHERE q.id = ${id} AND q.store_id = ${currentStoreId()} FOR UPDATE`;
    if (!q || !q.visible) throw notFound('没有这张快捷成本卡');
    if (q.removedAt) throw conflict('QUICK_REMOVED', `快捷成本卡「${q.name}」已经移除了`);
    await tx`UPDATE cost_card_quicks SET removed_at = now(), removed_by = ${ctx.actor.id}, remove_key = ${clientKey} WHERE id = ${id}`;
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'cost_card_quick_remove', targetType: 'cost_card_quick', targetId: id, detail: { name: q.name }, ip: ctx.ip });
    return id;
  });
}

/** 修改快捷成本卡时新建的那张卡随即作废的原因（同导入：卡本身不算进哪一天的成本，只给快捷成本卡带原料；fences.ts 查回按它认） */
export const QUICK_EDIT_VOID_REASON = '修改快捷成本卡';

const QuickEditInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  /** 页面打开修改时快捷成本卡指着的那张卡：别人先改了（换了卡）、移除了就拒绝，免得盖掉 */
  cardId: z.number().int().positive(),
  lines: LinesInput,
});

/**
 * 修改快捷成本卡（店主 2026-12-14「成本卡第四次优化」，docs/COST_CARDS.md 第 13 节）：在快捷成本卡面板里点「修改」，原料与用量改好以后保存。
 * 原来那张卡不动（可能是某一天真实建的卡，已生效的单据只追加）：按此刻的采购价另建一张卡随即作废（原因「修改快捷成本卡」，
 * 不算进哪一天的成本、不进当日汇总与看板，同导入），快捷成本卡改指着它；品名、板块、部门照快捷成本卡，建卡人是改的人。
 * 操作编号（咨询锁）→ 同编号改过的原样返回 → 没被确认作废 → 读快捷成本卡（看得到、没移除、还指着页面看到的那张卡）
 * → 原料按 id 升序 FOR SHARE → 单号计数 → 插入新卡与原料行 → 作废 → 快捷成本卡那一行（UPDATE 时再核对一遍：读完以后别人改了、移除了整笔拒绝）。
 * 顺序与建卡、导入一样（原料 → 单号 → 卡 → 快捷成本卡），不与它们成环。
 */
export async function updateCostQuick(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ quick: CostQuick | null; cardId: number; replayed: boolean }> {
  const input = parse(QuickEditInput, raw);
  const { clientKey, ...body } = input;
  const requestHash = hashRequest({ quick: id, ...body });
  const changed = (name: string) => conflict('QUICK_CHANGED', `快捷成本卡「${name}」刚被别人改过或移除了，这次没有保存；请刷新后重新修改`);
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, clientKey);
    const [done] = await tx<{ id: number; requestHash: string; voidReason: string | null }[]>`SELECT id, request_hash, void_reason FROM cost_cards WHERE client_key = ${clientKey}`;
    if (done) {
      if (done.requestHash !== requestHash || done.voidReason !== QUICK_EDIT_VOID_REASON) {
        throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在别的修改上了，请刷新页面后重新修改');
      }
      return { quick: (await costQuicks(tx, ctx.actor, id))[0] ?? null, cardId: Number(done.id), replayed: true };
    }
    await assertNotFenced(tx, clientKey, 'cost_card_quick', erpOpAbandoned);
    const [q] = await tx<{ board: CostBoard; dept: string | null; name: string; cardId: number; removedAt: string | null; visible: boolean }[]>`
      SELECT q.board, q.dept, q.name, q.card_id, q.removed_at, ${quickCond(tx, ctx.actor)} AS visible
      FROM cost_card_quicks q WHERE q.id = ${id} AND q.store_id = ${currentStoreId()}`;
    if (!q || !q.visible) throw notFound('没有这张快捷成本卡');
    if (q.removedAt || Number(q.cardId) !== input.cardId) throw changed(q.name);
    const { lines, total } = await priceLines(tx, q.board, q.name, input.lines);
    const date = await businessDate(tx, deps, ctx.at ?? new Date());
    const cardNo = await nextDocNo(tx, 'cost_card', 'CB', date);
    const cardId = await insertCard(tx, { cardNo, board: q.board, name: q.name, date, total, clientKey, requestHash, createdBy: ctx.actor.id, dept: q.dept }, lines);
    await tx`UPDATE cost_cards SET voided_at = now(), voided_by = ${ctx.actor.id}, void_reason = ${QUICK_EDIT_VOID_REASON}, void_key = ${randomUUID()} WHERE id = ${cardId}`;
    // 锁住快捷成本卡这一行时再核对：读完以后别人设了同名的快捷成本卡、改了、移除了，都对不上，整笔回滚
    const [moved] = await tx<{ id: number }[]>`
      UPDATE cost_card_quicks SET card_id = ${cardId}, updated_by = ${ctx.actor.id}, updated_at = now()
      WHERE id = ${id} AND card_id = ${input.cardId} AND removed_at IS NULL RETURNING id`;
    if (!moved) throw changed(q.name);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'cost_card_quick_update',
      targetType: 'cost_card_quick',
      targetId: id,
      detail: { name: q.name, board: q.board, dept: q.dept, fromCardId: input.cardId, cardId, cardNo, totalCents: total, lines: lines.length },
      ip: ctx.ip,
    });
    return { quick: (await costQuicks(tx, ctx.actor, id))[0] ?? null, cardId, replayed: false };
  });
}

/** 删除成本卡（作废，原因记「删除」）：操作编号（咨询锁）→ 同编号删过的原样返回 → 那张卡 FOR UPDATE → 核对板块与经办人 → 写作废 */
export async function deleteCostCard(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ id: number; replayed: boolean }> {
  const { clientKey } = parse(KeyInput, raw);
  const find = (db: Db) => sameRow(db<{ id: number }[]>`SELECT id FROM cost_cards WHERE void_key = ${clientKey}`, id, '删除另一张卡');
  return submitOnce(deps.sql, { key: clientKey, type: 'cost_card_void', find }, async (tx) => {
    const [c] = await tx<{ board: CostBoard; createdBy: number; dept: string | null; issueId: number | null; voidedAt: string | null; voidReason: string | null; cardNo: string; name: string }[]>`
      SELECT board, created_by, dept, issue_id, voided_at, void_reason, card_no, name FROM cost_cards WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!c) throw notFound('没有这张成本卡');
    assertBoard(ctx.actor, c.board);
    assertDept(ctx.actor, c);
    if (Number(c.createdBy) !== ctx.actor.id && !can(ctx.actor, 'costcard.all')) throw forbidden('只能删除自己建的成本卡');
    if (c.voidedAt) throw conflict('CARD_VOIDED', c.voidReason === '修改' ? '这张卡刚被修改过了，请刷新后在新的那张上操作' : '这张卡已经删除了');
    // 迁移 883 以前那一版出过单的旧卡：出单回写在卡上，不能删
    if (c.issueId !== null) throw conflict('CARD_ISSUED', '这张旧卡已经出过单，不能删除');
    await tx`UPDATE cost_cards SET voided_at = now(), voided_by = ${ctx.actor.id}, void_reason = '删除', void_key = ${clientKey} WHERE id = ${id}`;
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'cost_card_void', targetType: 'cost_card', targetId: id, detail: { cardNo: c.cardNo, name: c.name, reason: '删除' }, ip: ctx.ip });
    return id;
  });
}

const IssueInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  cardIds: z.array(z.number().int().positive()).min(1, '先勾选要出单的成本卡').max(MAX_ISSUE_CARDS, `一次最多出 ${MAX_ISSUE_CARDS} 张`),
});

async function loadIssue(db: Db, issueId: number): Promise<CostCardIssue> {
  const [s] = await db<{ id: number; issueNo: string; issuedAt: string; totalCents: number }[]>`
    SELECT id, issue_no, issued_at, total_cents FROM cost_card_issues WHERE id = ${issueId}`;
  const cards = await db<{ cardId: number; cents: number; lineCount: number }[]>`
    SELECT card_id, cents, line_count FROM cost_card_issue_cards WHERE issue_id = ${issueId} ORDER BY card_id`;
  return {
    id: Number(s!.id),
    issueNo: s!.issueNo,
    issuedAt: new Date(s!.issuedAt).toISOString(),
    totalCents: Number(s!.totalCents),
    cards: cards.map((c) => ({ cardId: Number(c.cardId), cents: Number(c.cents), lineCount: c.lineCount })),
  };
}

/** 一键出单：操作编号（咨询锁）→ 同编号出过的原样返回 → 所选的卡按 id 升序 FOR UPDATE → 按现价算每张卡 → 单号计数 → 插入出单与明细 */
export async function issueCostCards(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ issue: CostCardIssue; replayed: boolean }> {
  const input = parse(IssueInput, raw);
  const ids = [...new Set(input.cardIds)].sort((a, b) => a - b);
  const requestHash = hashRequest({ cardIds: ids });
  const find = (db: Db) =>
    hashedRef(db<HashedRow[]>`SELECT id, request_hash FROM cost_card_issues WHERE client_key = ${input.clientKey}`, requestHash, '这个操作编号已经用在另一次出单上了，请刷新页面后重新勾选');
  return deps.sql.begin(async (tx) => {
    const done = await openOp(tx, input.clientKey, 'cost_card_issue', find);
    if (done !== null) return { issue: await loadIssue(tx, done), replayed: true };
    const locked = await tx<{ id: number; board: CostBoard; name: string; voidedAt: string | null; voidReason: string | null; dept: string | null; createdBy: number }[]>`
      SELECT id, board, name, voided_at, void_reason, dept, created_by FROM cost_cards WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    if (locked.length !== ids.length) throw unprocessable('CARD_NOT_FOUND', '有卡已经不在了，请刷新后重新勾选');
    for (const c of locked) {
      assertBoard(ctx.actor, c.board);
      assertDept(ctx.actor, c);
      if (c.voidedAt) throw conflict('CARD_CHANGED', `「${c.name}」${c.voidReason === '修改' ? '刚被修改过了' : '已经删除了'}，请刷新后重新勾选`);
    }
    // 每张卡按原料现价精确算（大整数），超过上限的拒绝；没超过的换成 number 不丢精度
    const exact = await tx<{ cardId: number; qtyMilli: number; priceCents: number; sizeMilli: number }[]>`
      SELECT l.card_id, l.qty_milli, i.price_cents, i.size_milli FROM cost_card_item_lines l JOIN cost_items i ON i.id = l.item_id WHERE l.card_id IN ${tx(ids)}`;
    const exactOf = new Map<number, bigint>();
    for (const l of exact) exactOf.set(Number(l.cardId), (exactOf.get(Number(l.cardId)) ?? 0n) + itemLineCentsExact(Number(l.qtyMilli), Number(l.priceCents), Number(l.sizeMilli)));
    for (const c of locked) {
      const cents = exactOf.get(Number(c.id));
      if (cents !== undefined) assertCardCents(cents, c.name);
    }
    const cards = (await loadCards(tx, COST_BOARDS, tx`c.id IN ${tx(ids)}`)).sort((a, b) => a.id - b.id).map((c) => (c.legacy ? c : { ...c, totalCents: Number(exactOf.get(c.id) ?? 0n) }));
    const total = cards.reduce((n, c) => n + c.totalCents, 0);
    const date = await businessDate(tx, deps, ctx.at ?? new Date());
    const issueNo = await nextDocNo(tx, 'cost_card_issue', 'RC', date);
    const [issue] = await tx<{ id: number }[]>`
      INSERT INTO cost_card_issues (issue_no, business_date, card_count, total_cents, client_key, request_hash, issued_by)
      VALUES (${issueNo}, ${date}, ${cards.length}, ${total}, ${input.clientKey}, ${requestHash}, ${ctx.actor.id}) RETURNING id`;
    for (const c of cards) {
      await tx`INSERT INTO cost_card_issue_cards (issue_id, card_id, cents, line_count) VALUES (${issue!.id}, ${c.id}, ${c.totalCents}, ${c.lines.length})`;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'cost_card_issue',
      targetType: 'cost_card_issue',
      targetId: issue!.id,
      detail: { issueNo, cardIds: ids, totalCents: total },
      ip: ctx.ip,
    });
    return { issue: await loadIssue(tx, Number(issue!.id)), replayed: false };
  });
}

const SendInput = z
  .object({
    clientKey: z.uuid('操作编号不正确'),
    cardId: z.number().int().positive().nullable().default(null),
    issueId: z.number().int().positive().nullable().default(null),
    channel: z.enum(['mail', 'wx'], '请选发送方式'),
    recipient: z.string().trim().min(1, '请填写收件人').max(MAX_RECIPIENT, `收件人最多 ${MAX_RECIPIENT} 个字`),
  })
  .refine((v) => (v.cardId === null) !== (v.issueId === null), '要转交哪一张卡或哪一次出单');

/** 记一条转交：操作编号（咨询锁）→ 同编号记过的原样返回 → 没被确认作废 → 核对看得到 → 插入 */
export async function recordCostCardSend(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ id: number; replayed: boolean }> {
  const { clientKey, ...body } = parse(SendInput, raw);
  const requestHash = hashRequest(body);
  const find = (db: Db) =>
    hashedRef(db<HashedRow[]>`SELECT id, request_hash FROM cost_card_sends WHERE client_key = ${clientKey}`, requestHash, '这个操作编号已经用在另一次转交上了，请刷新页面后重新发送');
  return submitOnce(deps.sql, { key: clientKey, type: 'cost_card_send', find }, async (tx) => {
    // 「转交成本卡」店主 2026-12-10 去掉了（第三次开发第 5 条）：以前记上的照旧原样返回（上面），新的不再记
    if (body.cardId !== null) throw unprocessable('CARD_SEND_REMOVED', '「转交成本卡」已经去掉了，需要时请导出或打印');
    const [s] = await tx<{ issuedBy: number }[]>`SELECT issued_by FROM cost_card_issues WHERE id = ${body.issueId} AND store_id = ${currentStoreId()}`;
    if (!s) throw notFound('没有这次出单');
    if (Number(s.issuedBy) !== ctx.actor.id && !can(ctx.actor, 'costcard.all')) throw forbidden('只能转交自己出的单');
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO cost_card_sends (card_id, issue_id, channel, recipient, client_key, request_hash, sent_by)
      VALUES (${body.cardId}, ${body.issueId}, ${body.channel}, ${body.recipient}, ${clientKey}, ${requestHash}, ${ctx.actor.id}) RETURNING id`;
    return Number(row!.id);
  });
}

// ───────────────────────── 管理者看板（ERP「库存 → 成本」用） ─────────────────────────

const emptyCells = () => Object.fromEntries(COST_BOARDS.map((b) => [b, { count: 0, cents: 0 }])) as Record<CostBoard, BoardCell>;

/** 日期段里的每一天（含首尾） */
function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

/**
 * 管理者看板：日期段内每天、每个板块的成本卡张数与成本（建单时的合计，删除的不算），环比前一天；已出单的成本；
 * 这段时间的卡按原料现价重算的合计（新卡按成本卡原料的采购价，旧卡按 ERP 物料现在的单价）。只读、不加锁。
 */
export async function costCardBoard(db: Db, from: string, to: string): Promise<CostBoardReport> {
  checkDateRange(from, to);
  const rows = await db<{ date: string; board: CostBoard; count: number; cents: number }[]>`
    SELECT business_date::text AS date, board, count(*)::int AS count, sum(base_total_cents)::bigint AS cents
    FROM cost_cards WHERE store_id = ${currentStoreId()} AND voided_at IS NULL AND business_date BETWEEN ${from} AND ${to}
    GROUP BY business_date, board`;
  const [issued] = await db<{ cents: number | null }[]>`
    SELECT sum(total_cents)::bigint AS cents FROM cost_card_issues WHERE store_id = ${currentStoreId()} AND business_date BETWEEN ${from} AND ${to}`;
  // 旧卡一行：用量含损耗（向上取整到千分之一）× 每库存单位 1/10000 分 → 分，四舍五入（与第一批建卡同一算法；numeric 乘、除以 10 的幂都是精确的）
  const [cur] = await db<{ newCents: number; oldCents: number }[]>`
    SELECT
      (SELECT coalesce(sum(${curLineSql(db)}), 0) FROM cost_card_item_lines l JOIN cost_items i ON i.id = l.item_id JOIN cost_cards c ON c.id = l.card_id
        WHERE c.store_id = ${currentStoreId()} AND c.voided_at IS NULL AND c.business_date BETWEEN ${from} AND ${to})::bigint AS new_cents,
      (SELECT coalesce(sum(CASE WHEN ${costKnown(db)}
                                THEN floor(((l.qty_milli * (10000 + l.loss_bp) + 9999) / 10000)::numeric * ${effectiveCost(db)} / 10000000 + 0.5)
                                ELSE 0 END), 0)
        FROM cost_card_lines l JOIN cost_cards c ON c.id = l.card_id JOIN materials m ON m.id = l.material_id
        WHERE c.store_id = ${currentStoreId()} AND c.voided_at IS NULL AND c.business_date BETWEEN ${from} AND ${to})::bigint AS old_cents`;
  const byDate = new Map<string, Record<CostBoard, BoardCell>>();
  for (const r of rows) {
    const cells = byDate.get(r.date) ?? emptyCells();
    cells[r.board] = { count: r.count, cents: Number(r.cents) };
    byDate.set(r.date, cells);
  }
  const totals = emptyCells();
  let prev: number | null = null;
  const days = eachDay(from, to).map((date) => {
    const byBoard = byDate.get(date) ?? emptyCells();
    const totalCents = COST_BOARDS.reduce((n, b) => n + byBoard[b].cents, 0);
    const count = COST_BOARDS.reduce((n, b) => n + byBoard[b].count, 0);
    for (const b of COST_BOARDS) totals[b] = { count: totals[b].count + byBoard[b].count, cents: totals[b].cents + byBoard[b].cents };
    const changeBp = prev === null ? null : totalChangeBp(prev, totalCents);
    prev = totalCents;
    return { date, byBoard, totalCents, count, changeBp };
  });
  return {
    from,
    to,
    days,
    totals,
    totalCents: days.reduce((n, d) => n + d.totalCents, 0),
    count: days.reduce((n, d) => n + d.count, 0),
    issuedCents: Number(issued?.cents ?? 0),
    currentCents: Number(cur?.newCents ?? 0) + Number(cur?.oldCents ?? 0),
  };
}

function boardCsv(r: CostBoardReport): string {
  const rows: (string | number)[][] = [['日期', ...COST_BOARDS.flatMap((b) => [`${COST_BOARD_LABELS[b]}张数`, `${COST_BOARD_LABELS[b]}成本（元）`]), '合计张数', '合计成本（元）', '比前一天']];
  for (const d of r.days) {
    rows.push([
      d.date,
      ...COST_BOARDS.flatMap((b) => [d.byBoard[b].count, formatYuan(d.byBoard[b].cents)]),
      d.count,
      formatYuan(d.totalCents),
      d.changeBp === null ? '' : `${(d.changeBp / 100).toFixed(1)}%`,
    ]);
  }
  rows.push(['合计', ...COST_BOARDS.flatMap((b) => [r.totals[b].count, formatYuan(r.totals[b].cents)]), r.count, formatYuan(r.totalCents), '']);
  return toCsv(rows);
}

// ───────────────────────── 路由 ─────────────────────────

const CardsQuery = z.union([
  z.object({ date: z.string().regex(ISO_DATE, '日期格式不对') }),
  z.object({ from: z.string().regex(ISO_DATE, '日期格式不对'), to: z.string().regex(ISO_DATE, '日期格式不对') }),
]);
const RangeQuery = z.object({ from: z.string().regex(ISO_DATE, '日期格式不对'), to: z.string().regex(ISO_DATE, '日期格式不对') });

export function registerCostCardRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const anyPre = { preHandler: guardAny(...CARD_PERMS, 'costcard.price') };
  const cardPre = { preHandler: guardAny(...CARD_PERMS) };
  const pricePre = { preHandler: guardAny(...PRICE_PERMS) };

  app.get('/api/erp/cost-cards/options', anyPre, async (req) => costCardOptions(deps, req.actor!));
  app.get('/api/erp/cost-cards/cards', cardPre, async (req) => {
    const q = parse(CardsQuery, req.query);
    return 'date' in q ? costCardsOfDay(sql, req.actor!, q.date) : costCardsOfRange(sql, req.actor!, q.from, q.to);
  });
  app.get('/api/erp/cost-cards/days', cardPre, async (req) => costCardDays(sql, req.actor!));
  app.get('/api/erp/cost-cards/prices', pricePre, async () => costPriceChanges(sql));
  app.post('/api/erp/cost-cards', cardPre, async (req) => createCostCard(deps, req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/issues', cardPre, async (req) => issueCostCards(deps, req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/sends', cardPre, async (req) => recordCostCardSend(deps, req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/:id/delete', cardPre, async (req) => deleteCostCard(deps, idOf(req.params), req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/:id/revise', cardPre, async (req) => reviseCostCard(deps, idOf(req.params), req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/quicks/:id/remove', cardPre, async (req) => removeCostQuick(deps, idOf(req.params), req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/quicks/:id/update', cardPre, async (req) => updateCostQuick(deps, idOf(req.params), req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/items', pricePre, async (req) => createCostItem(deps, req.body, ctxOf(req)));
  app.put('/api/erp/cost-cards/items/:id/price', pricePre, async (req) => changeCostItemPrice(deps, idOf(req.params), req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/items/:id/delete', pricePre, async (req) => deleteCostItem(deps, idOf(req.params), req.body, ctxOf(req)));
  // 管理者看板（ERP「库存 → 成本」用；要「成本卡：全部」或「看成本」）
  const boardPre = { preHandler: guardAny('costcard.all', 'inventory.cost') };
  app.get('/api/erp/cost-cards/board', boardPre, async (req) => {
    const q = parse(RangeQuery, req.query);
    return costCardBoard(sql, q.from, q.to);
  });
  app.get('/api/erp/cost-cards/board/export', boardPre, async (req, reply) => {
    const q = parse(RangeQuery, req.query);
    return csvReply(reply, `成本卡看板-${q.from}至${q.to}.csv`, boardCsv(await costCardBoard(sql, q.from, q.to)));
  });
}
