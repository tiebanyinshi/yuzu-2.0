// 成本卡系统第一批（店主 2026-12-06，docs/COST_CARDS.md，PENDING_DECISIONS「成本卡系统」CC1–CC10）：ERP「供应链 → 成本卡」。
//
// · 原料货架 = ERP 物料（materials），单价用 effectiveCost()：移动平均成本，没入库过的按参考价起算——与库存成本、毛利看板同一口径（CC1）。
// · 建卡：从货架点物料填用量（也可从价目项目的配方带入，或不挂价目项目），服务端按此刻的单价算每行与合计，存成快照；前端传的金额不用。
// · 一键出单：勾选的卡（可跨板块，CC7）一起出，出单号 RCyyyymmdd-NNNN；只记成本、不扣库存（CC2）。出过单的卡不能作废（CC8）。
// · 写入带操作编号（记在卡、出单上），查回、确认作废走 ERP 那一套（业务类型 cost_card、cost_card_issue、cost_card_void，迁移 880）。
//
// 锁（docs/LOCKING.md「成本卡」）：
//   · 建卡：操作编号（咨询锁）→ 插入卡与行；不锁物料、不锁别的卡（单价是此刻读到的快照）。
//   · 出单：操作编号（咨询锁）→ 所选的卡按 id 升序 FOR UPDATE → 插入出单 → 回写卡的 issue_id。
//   · 作废：操作编号（咨询锁）→ 那张卡 FOR UPDATE（出过单的拒绝）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  BOARD_OF_DEPARTMENT,
  COST_BOARD_LABELS,
  COST_BOARDS,
  MAX_CARD_LINES,
  MAX_CARD_NAME,
  MAX_CARD_NOTE,
  MAX_ISSUE_CARDS,
  MAX_VOID_REASON,
  lineCostCents,
  totalChangeBp,
  type BoardCell,
  type CostBoard,
  type CostBoardReport,
  type CostCard,
  type CostCardDay,
  type CostCardHistory,
  type CostCardIssue,
  type CostCardOptions,
  type PriceChangeKind,
  type PriceHistory,
  type PriceRow,
} from '@shared/cost-cards';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import { formatQty } from '@shared/quantity';
import { guardAny } from '../auth/guard';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { csvReply, toCsv } from '../lib/csv';
import { checkDateRange } from '../lib/dates';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId } from '../lib/store-context';
import { nextDocNo, setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { erpOpAbandoned } from './erp-ops';
import { businessDate } from './frontdesk/index';
import { effectiveCost } from './inventory/index';

const PERMS = ['costcard.create', 'costcard.all'] as const;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const idOf = (params: unknown) => parse(z.object({ id: z.coerce.number().int().positive() }), params).id;

/** 物料还有没有成本：平均成本大于 0、按进价收过货（真的是 0），或有参考价可以起算（与 effectiveCost 同一判断） */
const costKnown = (db: Db) => db`(m.avg_cost_e4 > 0 OR NOT m.cost_estimated OR (m.ref_price_cents IS NOT NULL AND m.purchase_factor_milli > 0))`;

// ───────────────────────── 读 ─────────────────────────

async function boardOfActor(db: Db, actor: Actor): Promise<CostBoard | null> {
  if (!actor.position) return null;
  const [row] = await db<{ department: string }[]>`SELECT department FROM position_catalog WHERE key = ${actor.position}`;
  return row ? (BOARD_OF_DEPARTMENT[row.department] ?? null) : null;
}

export async function costCardOptions(db: Db, actor: Actor): Promise<CostCardOptions> {
  const materials = await db<{ id: number; code: string; name: string; category: string; unit: string; decimals: number; cost: number; known: boolean }[]>`
    SELECT m.id, m.code, m.name, m.category, m.inventory_unit AS unit, m.decimals, ${effectiveCost(db)} AS cost, ${costKnown(db)} AS known
    FROM materials m WHERE m.active ORDER BY m.category, m.code`;
  const recipes = await db<{ itemId: number; itemName: string; category: string; recipeId: number }[]>`
    SELECT i.id AS item_id, i.name AS item_name, i.category, r.id AS recipe_id
    FROM item_recipes r JOIN service_items i ON i.id = r.item_id
    WHERE r.status = 'active' AND i.active
    ORDER BY i.category, i.sort_order, i.id`;
  const lines = recipes.length
    ? await db<{ recipeId: number; materialId: number; qtyMilli: number; lossBp: number }[]>`
        SELECT recipe_id, material_id, qty_milli, loss_bp FROM item_recipe_lines WHERE recipe_id IN ${db(recipes.map((r) => Number(r.recipeId)))} ORDER BY id`
    : [];
  const people = await db<{ id: number; name: string; department: string }[]>`
    SELECT st.id, st.display_name AS name, pc.department
    FROM staff st JOIN position_catalog pc ON pc.key = st.position
    WHERE st.active AND NOT st.system AND pc.department IN ${db(Object.keys(BOARD_OF_DEPARTMENT))}
    ORDER BY st.display_name, st.id`;
  const byBoard = Object.fromEntries(COST_BOARDS.map((b) => [b, [] as { id: number; name: string }[]])) as CostCardOptions['people'];
  for (const p of people) {
    const board = BOARD_OF_DEPARTMENT[p.department];
    if (board) byBoard[board].push({ id: Number(p.id), name: p.name });
  }
  return {
    materials: materials.map((m) => ({
      id: Number(m.id),
      code: m.code,
      name: m.name,
      category: m.category,
      unit: m.unit,
      decimals: m.decimals,
      unitCostE4: m.known ? Number(m.cost) : null,
    })),
    recipes: recipes.map((r) => ({
      itemId: Number(r.itemId),
      itemName: r.itemName,
      category: r.category,
      recipeId: Number(r.recipeId),
      lines: lines.filter((l) => Number(l.recipeId) === Number(r.recipeId)).map((l) => ({ materialId: Number(l.materialId), qtyMilli: Number(l.qtyMilli), lossBp: l.lossBp })),
    })),
    people: byBoard,
    myBoard: await boardOfActor(db, actor),
    canAll: can(actor, 'costcard.all'),
    canEditPrice: can(actor, 'inventory.master'),
  };
}

async function loadCards(db: Db, where: ReturnType<Db>): Promise<CostCard[]> {
  const rows = await db<
    {
      id: number;
      cardNo: string;
      board: CostBoard;
      name: string;
      itemId: number | null;
      itemName: string | null;
      madeByName: string;
      note: string;
      businessDate: string;
      baseTotalCents: number;
      costIncomplete: boolean;
      createdById: number;
      createdBy: string;
      createdAt: string;
      issueId: number | null;
      issueNo: string | null;
      issuedAt: string | null;
      voidedAt: string | null;
      voidedBy: string | null;
      voidReason: string | null;
    }[]
  >`
    SELECT c.id, c.card_no, c.board, c.name, c.item_id, i.name AS item_name, c.made_by_name, c.note, c.business_date::text AS business_date,
           c.base_total_cents, c.cost_incomplete, c.created_by AS created_by_id, st.display_name AS created_by, c.created_at,
           c.issue_id, iss.issue_no, iss.issued_at, c.voided_at, vs.display_name AS voided_by, c.void_reason
    FROM cost_cards c
    JOIN staff st ON st.id = c.created_by
    LEFT JOIN service_items i ON i.id = c.item_id
    LEFT JOIN cost_card_issues iss ON iss.id = c.issue_id
    LEFT JOIN staff vs ON vs.id = c.voided_by
    WHERE c.store_id = ${currentStoreId()} AND ${where}
    ORDER BY c.id DESC`;
  const ids = rows.map((r) => Number(r.id));
  const lines = ids.length
    ? await db<
        {
          cardId: number;
          materialId: number;
          materialName: string;
          unit: string;
          qtyMilli: number;
          lossBp: number;
          unitCostE4: number;
          costKnown: boolean;
          lineCents: number;
          cur: number;
          curKnown: boolean;
        }[]
      >`
        -- 第二批：同时按物料现在的单价重算（与建单同一口径），卡上存的快照不动
        SELECT l.card_id, l.material_id, l.material_name, l.unit, l.qty_milli, l.loss_bp, l.unit_cost_e4, l.cost_known, l.line_cents,
               ${effectiveCost(db)} AS cur, ${costKnown(db)} AS cur_known
        FROM cost_card_lines l JOIN materials m ON m.id = l.material_id WHERE l.card_id IN ${db(ids)} ORDER BY l.id`
    : [];
  const lineRows = lines.map((l) => {
    const cur = l.curKnown ? Number(l.cur) : null;
    return {
      cardId: Number(l.cardId),
      line: {
        materialId: Number(l.materialId),
        materialName: l.materialName,
        unit: l.unit,
        qtyMilli: Number(l.qtyMilli),
        lossBp: l.lossBp,
        unitCostE4: Number(l.unitCostE4),
        costKnown: l.costKnown,
        lineCents: Number(l.lineCents),
        currentUnitCostE4: cur,
        currentLineCents: lineCostCents(Number(l.qtyMilli), l.lossBp, cur ?? 0),
      },
    };
  });
  return rows.map((r) => {
    const own = lineRows.filter((l) => l.cardId === Number(r.id)).map((l) => l.line);
    return {
      id: Number(r.id),
      cardNo: r.cardNo,
      board: r.board,
      name: r.name,
      itemId: r.itemId === null ? null : Number(r.itemId),
      itemName: r.itemName,
      madeByName: r.madeByName,
      note: r.note,
      businessDate: r.businessDate,
      baseTotalCents: Number(r.baseTotalCents),
      costIncomplete: r.costIncomplete,
      createdById: Number(r.createdById),
      createdBy: r.createdBy,
      createdAt: new Date(r.createdAt).toISOString(),
      issue: r.issueId === null ? null : { id: Number(r.issueId), issueNo: r.issueNo ?? '', issuedAt: new Date(r.issuedAt!).toISOString() },
      voided: r.voidedAt ? { at: new Date(r.voidedAt).toISOString(), by: r.voidedBy ?? '', reason: r.voidReason ?? '' } : null,
      currentTotalCents: own.reduce((n, l) => n + l.currentLineCents, 0),
      lines: own,
    };
  });
}

async function loadIssues(db: Db, where: ReturnType<Db>): Promise<CostCardIssue[]> {
  const rows = await db<{ id: number; issueNo: string; businessDate: string; cardCount: number; totalCents: number; issuedBy: string; issuedAt: string; boards: CostBoard[] | null }[]>`
    SELECT s.id, s.issue_no, s.business_date::text AS business_date, s.card_count, s.total_cents, st.display_name AS issued_by, s.issued_at,
           (SELECT array_agg(DISTINCT c.board) FROM cost_cards c WHERE c.issue_id = s.id) AS boards
    FROM cost_card_issues s JOIN staff st ON st.id = s.issued_by
    WHERE s.store_id = ${currentStoreId()} AND ${where}
    ORDER BY s.id DESC`;
  return rows.map((r) => ({
    id: Number(r.id),
    issueNo: r.issueNo,
    businessDate: r.businessDate,
    cardCount: r.cardCount,
    totalCents: Number(r.totalCents),
    issuedBy: r.issuedBy,
    issuedAt: new Date(r.issuedAt).toISOString(),
    boards: COST_BOARDS.filter((b) => r.boards?.includes(b)),
  }));
}

export async function costCardDay(db: Db, date: string): Promise<CostCardDay> {
  return { date, cards: await loadCards(db, db`c.business_date = ${date}`), issues: await loadIssues(db, db`s.business_date = ${date}`) };
}

export async function costCardHistory(db: Db, from: string, to: string): Promise<CostCardHistory> {
  checkDateRange(from, to);
  const days = await db<{ date: string; count: number; totalCents: number }[]>`
    SELECT business_date::text AS date, count(*)::int AS count, sum(base_total_cents)::bigint AS total_cents
    FROM cost_cards WHERE store_id = ${currentStoreId()} AND voided_at IS NULL AND business_date BETWEEN ${from} AND ${to}
    GROUP BY business_date ORDER BY business_date DESC`;
  return { from, to, days: days.map((d) => ({ date: d.date, count: d.count, totalCents: Number(d.totalCents) })) };
}

// ───────────────────────── 写 ─────────────────────────

const CardInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  board: z.enum(COST_BOARDS, '请选板块'),
  name: z.string().trim().min(1, '请填品名').max(MAX_CARD_NAME, `品名最多 ${MAX_CARD_NAME} 个字`),
  itemId: z.number().int().positive().nullable().default(null),
  sourceRecipeId: z.number().int().positive().nullable().default(null),
  madeByStaffId: z.number().int().positive().nullable().default(null),
  note: z.string().trim().max(MAX_CARD_NOTE, `备注最多 ${MAX_CARD_NOTE} 个字`).default(''),
  lines: z
    .array(
      z.object({
        materialId: z.number().int().positive(),
        qtyMilli: z.number().int().min(1, '用量要大于 0').max(1_000_000_000),
        lossBp: z.number().int().min(0).max(5000, '损耗率最多 50%').default(0),
      }),
    )
    .min(1, '请至少从货架上点一样原料')
    .max(MAX_CARD_LINES, `一张卡最多 ${MAX_CARD_LINES} 样原料`),
});

export async function createCostCard(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ card: CostCard; replayed: boolean }> {
  const input = parse(CardInput, raw);
  const ids = input.lines.map((l) => l.materialId);
  if (new Set(ids).size !== ids.length) throw badRequest('同一样原料在一张卡里只能出现一次');
  const { clientKey, ...body } = input;
  const requestHash = hashRequest(body);
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, clientKey);
    const [done] = await tx<{ id: number; requestHash: string }[]>`SELECT id, request_hash FROM cost_cards WHERE client_key = ${clientKey}`;
    if (done) {
      if (done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一张成本卡上了，请刷新页面后重新填写');
      return { card: (await loadCards(tx, tx`c.id = ${done.id}`))[0]!, replayed: true };
    }
    await assertNotFenced(tx, clientKey, 'cost_card', erpOpAbandoned);
    if (input.itemId !== null) {
      const [item] = await tx<{ id: number }[]>`SELECT id FROM service_items WHERE id = ${input.itemId}`;
      if (!item) throw unprocessable('ITEM_NOT_FOUND', '挂的价目项目不存在，请刷新后重试');
    }
    if (input.sourceRecipeId !== null) {
      const [r] = await tx<{ itemId: number }[]>`SELECT item_id FROM item_recipes WHERE id = ${input.sourceRecipeId}`;
      if (!r) throw unprocessable('RECIPE_NOT_FOUND', '带入的配方不存在，请刷新后重试');
    }
    let madeByName = '';
    if (input.madeByStaffId !== null) {
      const [s] = await tx<{ name: string }[]>`SELECT display_name AS name FROM staff WHERE id = ${input.madeByStaffId}`;
      if (!s) throw unprocessable('STAFF_NOT_FOUND', '选的人不存在，请刷新后重试');
      madeByName = s.name;
    }
    const mats = await tx<{ id: number; name: string; unit: string; active: boolean; cost: number; known: boolean }[]>`
      SELECT m.id, m.name, m.inventory_unit AS unit, m.active, ${effectiveCost(tx)} AS cost, ${costKnown(tx)} AS known
      FROM materials m WHERE m.id IN ${tx(ids)}`;
    const byId = new Map(mats.map((m) => [Number(m.id), m]));
    const lines = input.lines.map((l) => {
      const m = byId.get(l.materialId);
      if (!m) throw unprocessable('MATERIAL_NOT_FOUND', '有原料已经不在货架上了，请刷新后重试');
      if (!m.active) throw unprocessable('MATERIAL_INACTIVE', `「${m.name}」已停用`);
      const unitCostE4 = Number(m.cost);
      return { ...l, name: m.name, unit: m.unit, unitCostE4, known: m.known, cents: lineCostCents(l.qtyMilli, l.lossBp, unitCostE4) };
    });
    const total = lines.reduce((n, l) => n + l.cents, 0);
    const date = await businessDate(tx, deps, ctx.at ?? new Date());
    const cardNo = await nextDocNo(tx, 'cost_card', 'CB', date);
    const [card] = await tx<{ id: number }[]>`
      INSERT INTO cost_cards (card_no, board, name, item_id, source_recipe_id, made_by_staff_id, made_by_name, note, business_date,
                              base_total_cents, cost_incomplete, client_key, request_hash, created_by)
      VALUES (${cardNo}, ${input.board}, ${input.name}, ${input.itemId}, ${input.sourceRecipeId}, ${input.madeByStaffId}, ${madeByName}, ${input.note}, ${date},
              ${total}, ${lines.some((l) => !l.known)}, ${clientKey}, ${requestHash}, ${ctx.actor.id})
      RETURNING id`;
    for (const l of lines) {
      await tx`
        INSERT INTO cost_card_lines (card_id, material_id, material_name, unit, qty_milli, loss_bp, unit_cost_e4, cost_known, line_cents)
        VALUES (${card!.id}, ${l.materialId}, ${l.name}, ${l.unit}, ${l.qtyMilli}, ${l.lossBp}, ${l.unitCostE4}, ${l.known}, ${l.cents})`;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'cost_card',
      targetType: 'cost_card',
      targetId: card!.id,
      detail: { cardNo, board: input.board, name: input.name, totalCents: total, lines: input.lines.length },
      ip: ctx.ip,
    });
    return { card: (await loadCards(tx, tx`c.id = ${card!.id}`))[0]!, replayed: false };
  });
}

const VoidInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  reason: z.string().trim().min(1, '请写作废原因').max(MAX_VOID_REASON, `原因最多 ${MAX_VOID_REASON} 个字`),
});

/**
 * 作废没出单的卡（带操作编号，Codex 审查 #266：回复丢了也能查回、原样重提或确认作废）：
 * 操作编号（咨询锁）→ 同编号已作废过的原样返回（换了卡或原因拒绝）→ 确认作废过的拒绝 → 那张卡 FOR UPDATE → 核对 → 写作废。
 */
export async function voidCostCard(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ card: CostCard; replayed: boolean }> {
  const { clientKey, reason } = parse(VoidInput, raw);
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, clientKey);
    const [done] = await tx<{ id: number; reason: string }[]>`SELECT id, void_reason AS reason FROM cost_cards WHERE void_key = ${clientKey}`;
    if (done) {
      if (Number(done.id) !== id || done.reason !== reason) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一次作废上了，请刷新页面后重新操作');
      return { card: (await loadCards(tx, tx`c.id = ${id}`))[0]!, replayed: true };
    }
    await assertNotFenced(tx, clientKey, 'cost_card_void', erpOpAbandoned);
    const [c] = await tx<{ createdBy: number; issueId: number | null; voidedAt: string | null; cardNo: string }[]>`
      SELECT created_by, issue_id, voided_at, card_no FROM cost_cards WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!c) throw notFound('没有这张成本卡');
    if (Number(c.createdBy) !== ctx.actor.id && !can(ctx.actor, 'costcard.all')) throw forbidden('只能作废自己建的卡；别人建的请管理者作废');
    if (c.voidedAt) throw conflict('CARD_VOIDED', '这张卡已经作废了');
    if (c.issueId !== null) throw conflict('CARD_ISSUED', '这张卡已经出单，不能作废');
    await tx`UPDATE cost_cards SET voided_at = now(), voided_by = ${ctx.actor.id}, void_reason = ${reason}, void_key = ${clientKey} WHERE id = ${id}`;
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'cost_card_void', targetType: 'cost_card', targetId: id, detail: { cardNo: c.cardNo, reason }, ip: ctx.ip });
    return { card: (await loadCards(tx, tx`c.id = ${id}`))[0]!, replayed: false };
  });
}

const IssueInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  cardIds: z.array(z.number().int().positive()).min(1, '请先勾选要出单的卡').max(MAX_ISSUE_CARDS, `一次最多出 ${MAX_ISSUE_CARDS} 张`),
});

export async function issueCostCards(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ issue: CostCardIssue; replayed: boolean }> {
  const input = parse(IssueInput, raw);
  const ids = [...new Set(input.cardIds)].sort((a, b) => a - b);
  const requestHash = hashRequest({ cardIds: ids });
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, input.clientKey);
    const [done] = await tx<{ id: number; requestHash: string }[]>`SELECT id, request_hash FROM cost_card_issues WHERE client_key = ${input.clientKey}`;
    if (done) {
      if (done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一次出单上了，请刷新页面后重新勾选');
      return { issue: (await loadIssues(tx, tx`s.id = ${done.id}`))[0]!, replayed: true };
    }
    await assertNotFenced(tx, input.clientKey, 'cost_card_issue', erpOpAbandoned);
    const cards = await tx<{ id: number; cardNo: string; total: number; issueId: number | null; voidedAt: string | null }[]>`
      SELECT id, card_no, base_total_cents AS total, issue_id, voided_at FROM cost_cards
      WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    if (cards.length !== ids.length) throw unprocessable('CARD_NOT_FOUND', '有卡已经不在了，请刷新后重新勾选');
    for (const c of cards) {
      if (c.voidedAt) throw conflict('CARD_CHANGED', `${c.cardNo} 已经作废，请刷新后重新勾选`);
      if (c.issueId !== null) throw conflict('CARD_CHANGED', `${c.cardNo} 已经出过单了，请刷新后重新勾选`);
    }
    const total = cards.reduce((n, c) => n + Number(c.total), 0);
    const date = await businessDate(tx, deps, ctx.at ?? new Date());
    const issueNo = await nextDocNo(tx, 'cost_card_issue', 'RC', date);
    const [issue] = await tx<{ id: number }[]>`
      INSERT INTO cost_card_issues (issue_no, business_date, card_count, total_cents, client_key, request_hash, issued_by)
      VALUES (${issueNo}, ${date}, ${cards.length}, ${total}, ${input.clientKey}, ${requestHash}, ${ctx.actor.id}) RETURNING id`;
    await tx`UPDATE cost_cards SET issue_id = ${issue!.id} WHERE id IN ${tx(ids)}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'cost_card_issue',
      targetType: 'cost_card_issue',
      targetId: issue!.id,
      detail: { issueNo, cardIds: ids, totalCents: total },
      ip: ctx.ip,
    });
    return { issue: (await loadIssues(tx, tx`s.id = ${issue!.id}`))[0]!, replayed: false };
  });
}

// ───────────────────────── 第二批：价格浮动与换价 ─────────────────────────

type PriceRowDb = {
  materialId: number;
  code: string;
  name: string;
  category: string;
  unit: string;
  purchaseUnit: string;
  purchaseFactorMilli: number;
  refPriceCents: number | null;
  cost: number;
  known: boolean;
  lastAt: string | null;
  lastOld: number | null;
  lastNew: number | null;
  changes30d: number;
};

function priceRow(r: PriceRowDb): PriceRow {
  return {
    materialId: Number(r.materialId),
    code: r.code,
    name: r.name,
    category: r.category,
    unit: r.unit,
    purchaseUnit: r.purchaseUnit,
    purchaseFactorMilli: Number(r.purchaseFactorMilli),
    refPriceCents: r.refPriceCents === null ? null : Number(r.refPriceCents),
    unitCostE4: r.known ? Number(r.cost) : null,
    lastChange: r.lastAt ? { at: new Date(r.lastAt).toISOString(), oldCostE4: r.lastOld === null ? null : Number(r.lastOld), newCostE4: r.lastNew === null ? null : Number(r.lastNew) } : null,
    changes30d: r.changes30d,
  };
}

/** 原料价格表：在用的物料、现在的单价、最近一次变价、近 30 天变了几次（变价 = 改参考价，或入库让单价变了；不含起点） */
export async function listPrices(db: Db, materialId?: number): Promise<PriceRow[]> {
  const rows = await db<PriceRowDb[]>`
    SELECT m.id AS material_id, m.code, m.name, m.category, m.inventory_unit AS unit, m.purchase_unit, m.purchase_factor_milli, m.ref_price_cents,
           ${effectiveCost(db)} AS cost, ${costKnown(db)} AS known,
           last.changed_at AS last_at, last.old_cost_e4 AS last_old, last.new_cost_e4 AS last_new,
           (SELECT count(*)::int FROM material_price_changes c
             WHERE c.material_id = m.id AND c.kind <> 'initial' AND (c.kind = 'ref_price' OR c.old_cost_e4 IS DISTINCT FROM c.new_cost_e4) AND c.changed_at > now() - interval '30 days') AS changes30d
    FROM materials m
    LEFT JOIN LATERAL (SELECT changed_at, old_cost_e4, new_cost_e4 FROM material_price_changes c
                       WHERE c.material_id = m.id AND c.kind <> 'initial' AND (c.kind = 'ref_price' OR c.old_cost_e4 IS DISTINCT FROM c.new_cost_e4)
                       ORDER BY c.changed_at DESC, c.id DESC LIMIT 1) last ON true
    WHERE ${materialId === undefined ? db`m.active` : db`m.id = ${materialId}`}
    ORDER BY m.category, m.code`;
  return rows.map(priceRow);
}

export async function priceHistory(db: Db, materialId: number): Promise<PriceHistory> {
  const [material] = await listPrices(db, materialId);
  if (!material) throw notFound('没有这样原料');
  const points = await db<{ at: string; kind: PriceChangeKind; costE4: number | null; oldCostE4: number | null; refCents: number | null; by: string | null }[]>`
    SELECT c.changed_at AS at, c.kind, c.new_cost_e4 AS cost_e4, c.old_cost_e4, c.new_ref_cents AS ref_cents, s.display_name AS by
    FROM material_price_changes c LEFT JOIN staff s ON s.id = c.changed_by
    WHERE c.material_id = ${materialId} ORDER BY c.changed_at, c.id LIMIT 500`;
  return {
    material,
    points: points.map((p) => ({
      at: new Date(p.at).toISOString(),
      kind: p.kind,
      costE4: p.costE4 === null ? null : Number(p.costE4),
      oldCostE4: p.oldCostE4 === null ? null : Number(p.oldCostE4),
      refCents: p.refCents === null ? null : Number(p.refCents),
      by: p.by,
    })),
  };
}

const PriceInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  /** 新的参考价（分，每采购单位）；空 = 去掉参考价 */
  refPriceCents: z.number().int().min(0).max(100_000_000_00).nullable(),
  /** 页面看到的参考价：对不上（别人先改了）拒绝 */
  expectedRefPriceCents: z.number().int().min(0).nullable(),
});

/**
 * 供应链改参考价（CC1：改参考价也记一条价格浮动——由物料表上的触发器记，这里 SET LOCAL 经办人与操作编号）。
 * 操作编号（咨询锁）→ 同编号改过的原样返回 → 物料一行（与物料档案的修改、收发同一把）。带页面看到的原价：
 * 现在已经是要改成的价按改好了算；不是原价也不是新价的拒绝（PRICE_CHANGED）。
 */
export async function setRefPrice(deps: Deps, materialId: number, raw: unknown, ctx: OpContext): Promise<PriceRow> {
  const b = parse(PriceInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    // 操作编号在前（Codex 审查 #278）：同一编号改过一次的原样返回，不再拿「现在的价」判断——
    // 否则 150 → 200 生效、回复丢了，别人又改回 150，重提会再写一次 200、盖掉别人后来的决定
    await lockOpKey(tx, b.clientKey);
    const [done] = await tx<{ materialId: number; ref: number | null }[]>`
      SELECT material_id, new_ref_cents AS ref FROM material_price_changes WHERE op_key = ${b.clientKey}`;
    if (done) {
      if (Number(done.materialId) !== materialId || (done.ref === null ? null : Number(done.ref)) !== b.refPriceCents)
        throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一次改价上了，请刷新页面后重新改');
      return;
    }
    await tx`SELECT set_config('yuzu.staff_id', ${String(ctx.actor.id)}, true), set_config('yuzu.op_key', ${b.clientKey}, true)`;
    const [m] = await tx<{ name: string; ref: number | null; active: boolean }[]>`
      SELECT name, ref_price_cents AS ref, active FROM materials WHERE id = ${materialId} FOR UPDATE`;
    if (!m) throw notFound('没有这样原料');
    const cur = m.ref === null ? null : Number(m.ref);
    if (cur === b.refPriceCents) return;
    if (cur !== b.expectedRefPriceCents) throw conflict('PRICE_CHANGED', `「${m.name}」的参考价刚被别人改过，请刷新后再改`);
    if (!m.active) throw unprocessable('MATERIAL_INACTIVE', `「${m.name}」已停用`);
    await tx`UPDATE materials SET ref_price_cents = ${b.refPriceCents}, updated_at = now() WHERE id = ${materialId}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'material_ref_price',
      targetType: 'material',
      targetId: materialId,
      detail: { name: m.name, from: cur, to: b.refPriceCents },
      ip: ctx.ip,
    });
  });
  return (await listPrices(deps.sql, materialId))[0]!;
}

// ───────────────────────── 第三批：管理者看板 ─────────────────────────

const emptyCells = () => Object.fromEntries(COST_BOARDS.map((b) => [b, { count: 0, cents: 0 }])) as Record<CostBoard, BoardCell>;

/** 日期段里的每一天（含首尾） */
function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

/**
 * 管理者看板（第三批，docs/COST_CARDS.md 第 9 节）：日期段内每天、每个板块的成本卡张数与成本（建单时的快照，作废的不算），
 * 环比前一天；已出单的成本；这段时间的卡按原料现价重算的合计。只读、不加锁。
 */
export async function costCardBoard(db: Db, from: string, to: string): Promise<CostBoardReport> {
  checkDateRange(from, to);
  const rows = await db<{ date: string; board: CostBoard; count: number; cents: number }[]>`
    SELECT business_date::text AS date, board, count(*)::int AS count, sum(base_total_cents)::bigint AS cents
    FROM cost_cards WHERE store_id = ${currentStoreId()} AND voided_at IS NULL AND business_date BETWEEN ${from} AND ${to}
    GROUP BY business_date, board`;
  const [issued] = await db<{ cents: number | null }[]>`
    SELECT sum(total_cents)::bigint AS cents FROM cost_card_issues WHERE store_id = ${currentStoreId()} AND business_date BETWEEN ${from} AND ${to}`;
  const lines = await db<{ qtyMilli: number; lossBp: number; cur: number; known: boolean }[]>`
    SELECT l.qty_milli, l.loss_bp, ${effectiveCost(db)} AS cur, ${costKnown(db)} AS known
    FROM cost_card_lines l JOIN cost_cards c ON c.id = l.card_id JOIN materials m ON m.id = l.material_id
    WHERE c.store_id = ${currentStoreId()} AND c.voided_at IS NULL AND c.business_date BETWEEN ${from} AND ${to}`;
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
    currentCents: lines.reduce((n, l) => n + lineCostCents(Number(l.qtyMilli), l.lossBp, l.known ? Number(l.cur) : 0), 0),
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

// ───────────────────────── 导出 ─────────────────────────

function cardsCsv(cards: CostCard[]): string {
  const rows: (string | number)[][] = [
    ['卡号', '日期', '板块', '品名', '价目项目', '做的人', '原料', '用量', '单位', '损耗%', '单价（元/单位）', '金额（元）', '卡合计（元）', '状态', '出单号', '建单人'],
  ];
  for (const c of cards) {
    const status = c.voided ? '已作废' : c.issue ? '已出单' : '未出单';
    for (const l of c.lines) {
      rows.push([
        c.cardNo,
        c.businessDate,
        COST_BOARD_LABELS[c.board],
        c.name,
        c.itemName ?? '',
        c.madeByName,
        l.materialName,
        formatQty(l.qtyMilli),
        l.unit,
        (l.lossBp / 100).toFixed(2),
        l.costKnown ? (l.unitCostE4 / 1_000_000).toFixed(4) : '未知',
        formatYuan(l.lineCents),
        formatYuan(c.baseTotalCents),
        status,
        c.issue?.issueNo ?? '',
        c.createdBy,
      ]);
    }
  }
  return toCsv(rows);
}

// ───────────────────────── 路由 ─────────────────────────

const DateQuery = z.object({ date: z.string().regex(ISO_DATE, '日期格式不对').optional() });
const RangeQuery = z.object({ from: z.string().regex(ISO_DATE, '日期格式不对'), to: z.string().regex(ISO_DATE, '日期格式不对') });
const ExportQuery = z.object({ from: z.string().regex(ISO_DATE, '日期格式不对'), to: z.string().regex(ISO_DATE, '日期格式不对'), issueId: z.coerce.number().int().positive().optional() });

export function registerCostCardRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const pre = { preHandler: guardAny(...PERMS) };
  const writePre = { preHandler: guardAny('costcard.create') };
  const dayOf = async (raw: unknown) => parse(DateQuery, raw ?? {}).date ?? (await businessDate(sql, deps, new Date()));

  app.get('/api/erp/cost-cards/options', pre, async (req) => costCardOptions(sql, req.actor!));
  app.get('/api/erp/cost-cards/day', pre, async (req) => costCardDay(sql, await dayOf(req.query)));
  app.get('/api/erp/cost-cards/history', pre, async (req) => {
    const q = parse(RangeQuery, req.query);
    return costCardHistory(sql, q.from, q.to);
  });
  app.get('/api/erp/cost-cards/export', pre, async (req, reply) => {
    const q = parse(ExportQuery, req.query);
    checkDateRange(q.from, q.to);
    const cards = await loadCards(sql, q.issueId ? sql`c.issue_id = ${q.issueId}` : sql`c.business_date BETWEEN ${q.from} AND ${q.to}`);
    return csvReply(reply, `成本卡-${q.from}${q.to === q.from ? '' : `至${q.to}`}.csv`, cardsCsv([...cards].reverse()));
  });
  // 第三批：管理者看板（成本卡「看板」页签与 ERP「库存 → 成本」共用；要「成本卡：全部」或「看成本」）
  const boardPre = { preHandler: guardAny('costcard.all', 'inventory.cost') };
  app.get('/api/erp/cost-cards/board', boardPre, async (req) => {
    const q = parse(RangeQuery, req.query);
    return costCardBoard(sql, q.from, q.to);
  });
  app.get('/api/erp/cost-cards/board/export', boardPre, async (req, reply) => {
    const q = parse(RangeQuery, req.query);
    return csvReply(reply, `成本卡看板-${q.from}至${q.to}.csv`, boardCsv(await costCardBoard(sql, q.from, q.to)));
  });
  // 第二批：原料价格（看：成本卡或供应链；改参考价：供应链）
  const pricePre = { preHandler: guardAny('costcard.create', 'costcard.all', 'inventory.master') };
  app.get('/api/erp/cost-cards/prices', pricePre, async () => listPrices(sql));
  app.get('/api/erp/cost-cards/prices/:id', pricePre, async (req) => priceHistory(sql, idOf(req.params)));
  app.put('/api/erp/cost-cards/prices/:id', { preHandler: guardAny('inventory.master') }, async (req) => setRefPrice(deps, idOf(req.params), req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards', writePre, async (req) => createCostCard(deps, req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/issues', writePre, async (req) => issueCostCards(deps, req.body, ctxOf(req)));
  app.post('/api/erp/cost-cards/:id/void', writePre, async (req) => voidCostCard(deps, idOf(req.params), req.body, ctxOf(req)));
}
