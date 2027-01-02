// 餐饮第二步：桌台、开台（不洗浴客人的桌台账单）、桌台点单与退菜、转台、撤台、桌台结账。
//
// 钱只在账单明细里：桌台账单与手牌账单是同一张 bills 表（kind = 'table'），明细同样只追加、作废留痕；
// 结账走与手牌结账同一套收款处理（frontdesk/checkout.ts 的 recordCheckoutPayments），结账单、交班、日结、对账包同一口径；
// 反结账在 frontdesk/checkout.ts 的 voidCheckout 里一起处理（恢复开台与账单）。
// 加锁顺序：经办人的班次（结账，共享锁）→ 桌台（开台、转台，id 升序）→ 开台（id 升序）→ 账单 → 明细 → 沽清 → 出品单 → 会员。
// 8.1.15（块 B1，tables-v8115.ts）：桌台结账也先锁桌台（结账以后待清台），并台、拆台、清台、维修、恢复同一个顺序（桌台 → 开台）。

import { assertNoOpenPay } from './pay-conflict';
import { assertPaySettled } from './pay-settled';
import { processRefunds } from './pay-terminal';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PRICE_TIERS } from '@shared/catalog';
import type { CheckoutDetail } from '@shared/checkout';
import {
  MAX_BILL_LINE_QUANTITY,
  MAX_DISH_NOTE,
  MAX_TABLE_AREA,
  MAX_TABLE_MIN_SPEND,
  MAX_TABLE_NAME,
  MAX_TABLES_PER_CHECKOUT,
  type PendingDish,
  type TableCheckoutPreview,
  type TableSessionDetail,
  type TablesAdmin,
  type TablesBoard,
  type TableSessionBrief,
} from '@shared/dining';
import type { BillLine } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import type { Db, Tx } from '../db';
import { consumeDiscountGrant } from '../auth/grants';
import { guard, guardAny } from '../auth/guard';
import type { Deps, OpContext } from '../lib/context';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { withTx } from '../lib/tx';
import { cents, idParam, parse, positiveCents } from '../lib/validate';
import { loadSettings } from './settings';
import { withSpendQuota } from './spend-quota';
import { previewLots } from './wallet-lots';
import { spendRuleOf } from '@shared/spend-quota';
import { expireMemberBonus } from './bonus';
import { cancelKitchenItem, createKitchenItems, kitchenStationsOf, loadDiningRules, takeDishLimits, type KitchenLine } from './dining';
import { applyFruitFree } from './dining-meals';
import { authorizeLineVoid } from './dining-808';
import { lineDiscountInfoOf, lineDiscountsOf } from './frontdesk/line-discount-read';
import { absorbOverScan, assertSettled, getCheckout, Payment, recordCheckoutPayments, snapshotCheckoutItems, splitPayments } from './frontdesk/checkout';
import { assertNoRepeat, assertNotSettling, assertTableNotClosedBy, recentBillChanges, verifyPayPinsForOp, walletPinsOf, withoutPins } from './frontdesk';
import { computeTableDiscountPool, perkCoveredBaseCentsOf } from './frontdesk';
import { couponLines, memberCouponOptions, couponMomentOf } from './coupon-checkout';
import { assertCanFix, businessDate, hashRequest, loadFrontdeskRules, nextDocNo, runIdempotent, saveKey } from './frontdesk/common';
import { loadPricedItems, priceLine } from './pricing';
import { lockPaymentShift, openShiftOf } from './shifts';
import { ctxOf } from '../lib/context';
import { recordSaleUsage } from './stock-usage';
import { currentStoreId } from '../lib/store-context';
import { sharedRead } from '../lib/shared-read';
import { writeThen } from '../lib/write-then';
import { assertMergeGroupsComplete, assertNotMerged, assertSessionsStayed, assertTableUsable, lockTablesOfSessions, markTablesDirty, mergeInfoOf, withMergeGroups } from './tables-v8115';
import { assertOrderOutlets, assertStationOutlets, OrderNoteField, VoidBlameField } from './dining-order-v8115';
import { assertCanCustomAmount, customAudit, CustomDishesField, customFlagsOf, loadCustomStations, type CustomDishInput } from './custom-dishes';
import { DishLineFields, KitchenFlagFields, kitchenFlagsOf, kitchenPartsOf, limitLinesOf, planDishLines } from './dish-lines';
import { applyPriceMode, PriceModeFields } from './dish-price-mode';
import { applyTableCharges, assertShortfallKept, orderedShortfall, tableChargesOf } from './table-charges';
import { MAX_SERVICE_FEE_BP } from '@shared/table-charges';
import { lockAddonLines, pendingAddonsColumn, voidAddonLines, WithAddonsField } from './dish-addon-void';
import { pendingPartsColumn, servedWithHeldParts } from './part-hold';
import { markPaper } from './kitchen-screen';
import { buffetDrinksOf, tagTableLineIds, tagTableStats } from './tag-tables';
import type { TableState } from '@shared/dining-v8115';
import { assertRoomTypeUsable, roomTypesOf } from './tables-v8224';
import { activeBuffetAreas, assertNotBuffet, assertSameKindTable, sessionKindFor, zeroBuffetLines, type SessionKind } from './buffet-tables';
import { assertDishLocations } from './dish-locations';
import { assertNoDrinks } from './extra-charge';
import { assertZoneOpen, ensureZone, zoneOrder } from './dining-zones';
import { lineSkuCodeSql } from './product-sku-codes';

// ───────────────────────── 后台：桌台 ─────────────────────────

const TableInput = z.object({
  name: z.string('请填写桌号').trim().min(1, '请填写桌号').max(MAX_TABLE_NAME, `桌号最多 ${MAX_TABLE_NAME} 字`),
  area: z.string().trim().max(MAX_TABLE_AREA, `区域最多 ${MAX_TABLE_AREA} 字`).default(''),
  seats: z.number('座位数必须是整数').int('座位数必须是整数').min(1, '至少 1 个座位').max(99, '最多 99 个座位').default(4),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  active: z.boolean().default(true),
  /** 8.1.39：低消（分，0 为不设）、服务费比例（万分之几，0 为不收）；不带的不改（新建按 0） */
  minSpend: z.number('低消不正确').int('低消不正确').min(0, '低消不能是负数').max(MAX_TABLE_MIN_SPEND, '低消最多 ¥1,000,000').optional(),
  /** 8.2.4：空为跟门店默认（0 为这张桌不收） */
  serviceFeeBp: z.number('服务费比例不正确').int('服务费比例不正确').min(0, '服务费比例不能是负数').max(MAX_SERVICE_FEE_BP, '服务费最多 30%').nullable().optional(),
  /** 8.2.4：包房的房型（空为不是包房）；不带的不改（新建按不是包房） */
  roomTypeId: z.number('房型不正确').int('房型不正确').positive('房型不正确').nullable().optional(),
});

export async function tablesAdmin(db: Db): Promise<TablesAdmin> {
  const tables = await db<TablesAdmin['tables']>`
    SELECT t.id, t.name, t.area, t.seats, t.sort_order, t.active, t.min_spend::int AS min_spend, t.service_fee_bp, t.room_type_id,
           (SELECT count(*) FROM table_sessions s WHERE s.table_id = t.id)::int AS session_count
    FROM dining_tables t WHERE t.store_id = ${currentStoreId()} AND t.deleted_at IS NULL ORDER BY t.sort_order, t.id`;
  return { tables, roomTypes: await roomTypesOf(db) };
}

async function saveTable(deps: Deps, id: number | null, raw: unknown, ctx: OpContext) {
  const t = parse(TableInput, raw);
  await deps.sql.begin(async (tx) => {
    // 菜单配置第 2 批：区名不在分区列表里的补进列表（先取分区的锁，再锁桌台；与分区改名同一个先后）
    await ensureZone(tx, t.area, ctx.actor.id);
    // 8.2.4：挂的房型要是这家店的、在用的（原来就挂着的停用房型照留）
    if (t.roomTypeId) await assertRoomTypeUsable(tx, t.roomTypeId, id);
    const [dup] = await tx<{ id: number; deleted: boolean }[]>`
      SELECT id, deleted_at IS NOT NULL AS deleted FROM dining_tables WHERE lower(btrim(name)) = lower(${t.name}) AND id IS DISTINCT FROM ${id} AND store_id = ${currentStoreId()}`;
    // 删掉的桌（导入《桌台列表》以新表为准，迁移 680）桌号还占着：新建同一个桌号就是把原来那张恢复（按新填的写，清掉删除标记），改名撞上的请换一个
    if (dup?.deleted && id === null) {
      const [old] = await tx<{ id: number }[]>`SELECT id FROM dining_tables WHERE id = ${dup.id} FOR UPDATE`;
      await tx`
        UPDATE dining_tables SET name = ${t.name}, area = ${t.area}, seats = ${t.seats}, sort_order = ${t.sortOrder}, active = ${t.active}, updated_at = now(),
               min_spend = ${t.minSpend ?? 0}, service_fee_bp = ${t.serviceFeeBp ?? null}, room_type_id = ${t.roomTypeId ?? null}, deleted_at = NULL, deleted_by = NULL
        WHERE id = ${old!.id}`;
      await auditOp(tx, ctx, {
        action: 'dining_table_saved',
        targetType: 'dining_table',
        targetId: old!.id,
        detail: { summary: `新建桌台「${t.name}」（恢复以前删掉的同号桌）` },
      });
      return;
    }
    if (dup) throw conflict('TABLE_NAME_TAKEN', dup.deleted ? `桌号「${t.name}」以前删掉过（历史单据里还有），换一个桌号，或新建同号的桌把它恢复` : `已有桌台「${t.name}」`);
    if (id === null) {
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO dining_tables (name, area, seats, sort_order, active, created_by, min_spend, service_fee_bp, room_type_id)
        VALUES (${t.name}, ${t.area}, ${t.seats}, ${t.sortOrder}, ${t.active}, ${ctx.actor.id}, ${t.minSpend ?? 0}, ${t.serviceFeeBp ?? null}, ${t.roomTypeId ?? null}) RETURNING id`;
      await auditOp(tx, ctx, { action: 'dining_table_saved', targetType: 'dining_table', targetId: row!.id, detail: { summary: `新建桌台「${t.name}」` } });
      return;
    }
    const [cur] = await tx<{ name: string }[]>`SELECT name FROM dining_tables WHERE id = ${id} AND store_id = ${currentStoreId()} AND deleted_at IS NULL FOR UPDATE`;
    if (!cur) throw notFound('桌台不存在（或已删掉）');
    if (!t.active) {
      const [busy] = await tx<{ sessionNo: string }[]>`SELECT session_no FROM table_sessions WHERE table_id = ${id} AND status = 'open' AND parked_at IS NULL`;
      if (busy) throw conflict('TABLE_IN_USE', `桌台「${cur.name}」正在用餐（${busy.sessionNo}），结账或转台后才能停用`);
    }
    await tx`
      UPDATE dining_tables SET name = ${t.name}, area = ${t.area}, seats = ${t.seats}, sort_order = ${t.sortOrder}, active = ${t.active}, updated_at = now(),
             min_spend = coalesce(${t.minSpend ?? null}::bigint, min_spend)
             ${t.serviceFeeBp === undefined ? tx`` : tx`, service_fee_bp = ${t.serviceFeeBp}`}
             ${t.roomTypeId === undefined ? tx`` : tx`, room_type_id = ${t.roomTypeId}`}
      WHERE id = ${id}`;
    await auditOp(tx, ctx, {
      action: 'dining_table_saved',
      targetType: 'dining_table',
      targetId: id,
      detail: { summary: `修改桌台「${cur.name}」${cur.name !== t.name ? ` → 「${t.name}」` : ''}${t.active ? '' : '（停用）'}` },
    });
  });
}

// ───────────────────────── 看板、详情 ─────────────────────────

/** 桌台账单扣掉有效单项折扣（含免费水果自动折零）后的应收小计（分） */
const netTableBillAmountSql = (db: Db) => db`
  (b.amount_cents - coalesce((
    SELECT sum(d.list_amount - d.final_amount) FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id
    WHERE d.bill_id = b.id AND d.status = 'active' AND l.status = 'active'
  ), 0))::bigint`;

export async function tablesBoard(db: Db, deps: Deps): Promise<TablesBoard> {
  const now = new Date();
  // 停用的桌台还有没结的开台时照样显示，结完为止
  const rows = await db<(TablesBoard['tables'][number] & { sessionId: number | null })[]>`
    SELECT t.id, t.name, t.area, t.seats, t.sort_order, t.active, t.room_type_id, s.id AS session_id,
           t.state, t.maintenance_reason, t.maintenance_until, t.state_since
    FROM dining_tables t
    -- 一张桌一个格子：没拼台的那一张（拼台的先开的主单结了以后，按先开的拼台单）；8.1.39 转挂账的不算
    LEFT JOIN LATERAL (
      SELECT x.id FROM table_sessions x WHERE x.table_id = t.id AND x.status = 'open' AND x.parked_at IS NULL ORDER BY x.shared, x.id LIMIT 1
    ) s ON true
    WHERE (t.active OR s.id IS NOT NULL) AND t.store_id = ${currentStoreId()}
    ORDER BY t.sort_order, t.id`;
  // 拼台（8.1.39）：同一张桌上另外几拨客人的单
  const sharedRows = await db<{ tableId: number; id: number; sessionNo: string; guests: number; guestLabel: string; amount: number; kind: SessionKind }[]>`
    SELECT s.table_id, s.id, s.session_no, s.guests, s.guest_label, ${netTableBillAmountSql(db)} AS amount, s.kind
    FROM table_sessions s JOIN bills b ON b.id = s.bill_id
    WHERE s.status = 'open' AND s.parked_at IS NULL AND s.store_id = ${currentStoreId()}
      AND s.id NOT IN (SELECT y.id FROM table_sessions y WHERE y.table_id = s.table_id AND y.status = 'open' AND y.parked_at IS NULL ORDER BY y.shared, y.id LIMIT 1)
    ORDER BY s.id`;
  const ids = rows.flatMap((r) => (r.sessionId ? [r.sessionId] : []));
  const sessions = ids.length
    ? await db<NonNullable<TablesBoard['tables'][number]['session']>[]>`
        SELECT s.id, s.session_no, s.table_id, s.guests, s.guest_label, s.member_id, m.name AS member_name, s.opened_at, s.kind,
               st.display_name AS opened_by_name, ${netTableBillAmountSql(db)} AS amount, b.line_count,
               -- 分次上的减掉已经上过的份数，和上菜页「还差」同一个数（试营业前排查，2026-12-31）
               (SELECT coalesce(sum(k.quantity - k.served_qty), 0) FROM kitchen_items k
                WHERE k.table_session_id = s.id AND k.status IN ('queued', 'cooking', 'done'))::int AS pending_dishes, s.merged_into,
               -- 8.2.30 待催：最早一道下了单、还没出餐的菜（等叫的不算）
               (SELECT min(k.created_at) FROM kitchen_items k
                WHERE k.table_session_id = s.id AND k.status IN ('queued', 'cooking') AND NOT k.hold) AS oldest_waiting_at
        FROM table_sessions s JOIN bills b ON b.id = s.bill_id JOIN staff st ON st.id = s.opened_by LEFT JOIN members m ON m.id = s.member_id
        WHERE s.id IN ${db(ids)}`
    : [];
  // 平板刷手牌开的台：桌台账单是空的，点了几道、差几份数这一桌记在手牌上的（试营业前排查，2026-12-31）
  const tagged = await tagTableStats(
    db,
    sessions.filter((s) => s.kind === 'tag').map((s) => Number(s.id)),
  );
  const withTagDishes = (s: TableSessionBrief | undefined): TableSessionBrief | null => (s ? { ...s, ...tagged.get(Number(s.id)) } : null);
  return {
    serverTime: now.toISOString(),
    businessDate: await businessDate(db as Tx, deps, now),
    buffetAreas: await activeBuffetAreas(db),
    zones: await zoneOrder(db),
    tables: rows.map(({ sessionId, ...t }) => ({
      ...t,
      maintenanceUntil: t.maintenanceUntil ? new Date(t.maintenanceUntil).toISOString() : null,
      stateSince: t.stateSince ? new Date(t.stateSince).toISOString() : null,
      session: withTagDishes(sessions.find((s) => s.id === sessionId)),
      shared: sharedRows.filter((x) => x.tableId === t.id).map(({ tableId: _t, amount, ...x }) => ({ ...x, amount: Number(amount) })),
    })),
  };
}

export async function getTableSession(db: Db, id: number): Promise<TableSessionDetail> {
  const [s] = await db<
    (Omit<TableSessionDetail, 'lines' | 'moves' | 'member' | 'mergedInto' | 'merged'> & { memberId: number | null; memberNo: string | null; memberName: string | null; mergedInto: number | null })[]
  >`
    SELECT s.id, s.session_no, s.status, s.table_id, t.name AS table_name, t.area, s.guests, s.guest_label, s.member_id, m.member_no,
           m.name AS member_name, s.opened_at, st.display_name AS opened_by_name, s.closed_at, s.close_reason, s.bill_id, b.bill_no,
           ${netTableBillAmountSql(db)} AS amount, s.merged_into, s.parked_at, s.park_reason, s.park_kind, s.kind
    FROM table_sessions s JOIN dining_tables t ON t.id = s.table_id JOIN bills b ON b.id = s.bill_id JOIN staff st ON st.id = s.opened_by
    LEFT JOIN members m ON m.id = s.member_id
    WHERE s.id = ${id} AND s.store_id = ${currentStoreId()}`;
  if (!s) throw notFound('开台记录不存在');
  // 平板刷手牌开的台：桌台账单是空的，明细、没上的菜是这一桌记在手牌账单上的那几条（试营业前排查，2026-12-31）
  const tagLines = s.kind === 'tag' ? [0, ...(await tagTableLineIds(db, id))] : null;
  const [tagBill] = tagLines ? await db<{ billId: number }[]>`SELECT bill_id FROM bill_lines WHERE id IN ${db(tagLines)} LIMIT 1` : [];
  const billId = tagBill?.billId ?? s.billId;
  const rawLines = await db<BillLine[]>`
    SELECT l.id, l.source, l.item_id, l.tier, l.name, l.unit_price, l.quantity, l.amount, l.status, l.post_key, l.business_date,
           l.posted_by AS posted_by_id, p.display_name AS posted_by_name, l.posted_at, l.void_reason, vs.display_name AS voided_by_name,
           l.voided_at, NULL AS backfill, NULL AS technician, l.session_id, l.addon_of, ${lineSkuCodeSql(db, 'l')} AS sku_code,
           (SELECT json_build_object('status', k.status, 'note', k.note, 'orderNo', k.order_no) FROM kitchen_items k WHERE k.bill_line_id = l.id) AS kitchen
    FROM bill_lines l JOIN staff p ON p.id = l.posted_by LEFT JOIN staff vs ON vs.id = l.voided_by
    WHERE l.bill_id = ${billId} ${tagLines ? db`AND l.id IN ${db(tagLines)}` : db``} ORDER BY l.id`;
  const discounts = await lineDiscountInfoOf(db, billId);
  const lines: BillLine[] = rawLines.map((l) => ({ ...l, discount: discounts.get(Number(l.id)) ?? null }));
  // 8.1.17：写账单那一行的名字（多档的带档名）；带上它的加料（退菜时问要不要一起退）
  // 厨房屏停用（菜品 SKU 表第 2 批 2c，SM22）：在厨房做的菜出单就算已出餐，标出来，催菜打「催单」
  const pending: PendingDish[] = await markPaper(
    db,
    await db<PendingDish[]>`
      SELECT k.id, k.bill_line_id, k.item_id, l.name, k.quantity, k.note, k.status, k.rush_count, k.created_at,
             coalesce((SELECT d.final_amount FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' ORDER BY d.id DESC LIMIT 1), l.amount)::bigint AS amount,
             l.posted_by, l.posted_at,
             l.addon_of, ${pendingAddonsColumn(db)}, k.hold, k.urgent, k.takeaway, k.served_qty, ${pendingPartsColumn(db)}
      FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id
      WHERE ${tagLines ? db`k.bill_line_id IN ${db(tagLines)}` : db`k.table_session_id = ${id}`} AND (k.status IN ('queued', 'cooking', 'done') OR ${servedWithHeldParts(db)}) ORDER BY k.id`,
  );
  const amount = tagLines ? lines.reduce((sum, l) => sum + (l.status === 'active' ? (l.discount?.finalAmount ?? l.amount) : 0), 0) : s.amount;
  const moves = await db<TableSessionDetail['moves']>`
    SELECT ft.name AS from_table, tt.name AS to_table, mv.reason, st.display_name AS operator_name, mv.created_at AS at
    FROM table_session_moves mv JOIN dining_tables ft ON ft.id = mv.from_table_id JOIN dining_tables tt ON tt.id = mv.to_table_id
    JOIN staff st ON st.id = mv.operator_id WHERE mv.session_id = ${id} ORDER BY mv.id`;
  const { memberId, memberNo, memberName, mergedInto, ...rest } = s;
  // 自助桌另收费的酒水记在客人手牌上（MX6）：桌台账单里没有，单列给店员看
  const tagDrinks = s.kind === 'buffet' ? await buffetDrinksOf(db, id) : [];
  return {
    ...rest,
    amount,
    member: memberId ? { id: memberId, memberNo: memberNo!, name: memberName! } : null,
    lines,
    pending,
    moves,
    ...(await mergeInfoOf(db, s.id, mergedInto)),
    ...(tagDrinks.length ? { tagDrinks } : {}),
  };
}

// ───────────────────────── 开台、改人数、转台、撤台 ─────────────────────────

export interface LockedSession {
  id: number;
  sessionNo: string;
  billId: number;
  tableId: number;
  guests: number;
  memberId: number | null;
  status: string;
  openedBy: number;
  openedAt: string;
  /** 并台（8.1.15 块 B1）：并入的主台开台 */
  mergedInto: number | null;
  /** 转挂账（8.1.39）的时间；没转的为空 */
  parkedAt: Date | null;
  /** 餐厅第 4 批：转挂账的是哪一种——park 转挂账 / close 包房结单（结单时包房已经待清台） */
  parkKind: 'park' | 'close';
  /** 餐厅第 3 批：自助桌 / 收费台（开台时定，之后不变） */
  kind: SessionKind;
  /** 手牌开台：记菜的那位客人的来访；自助桌：第一张带手牌的单是谁点的（没有为空）；收费台为空 */
  visitId: number | null;
}

/** 开台按 id 升序加锁 */
export async function lockSessions(tx: Tx, ids: number[]): Promise<Map<number, LockedSession>> {
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  if (unique.length === 0) return new Map();
  const rows = await tx<LockedSession[]>`
    SELECT id, session_no, bill_id, table_id, guests, member_id, status, opened_by, opened_at, merged_into, parked_at, park_kind, kind, visit_id
    FROM table_sessions WHERE id IN ${tx(unique)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
  // 别家店的开台（8.0.22）：与不存在一样
  if (rows.length !== unique.length) throw notFound('开台记录不存在，请刷新后重试');
  return new Map(rows.map((r) => [r.id, r]));
}

export function assertSessionOpen(s: LockedSession) {
  if (s.status !== 'open') throw conflict('TABLE_CLOSED', `开台 ${s.sessionNo} 已${s.status === 'settled' ? '结账' : '撤台'}，不能再操作`);
}

/** 转挂账的单（8.1.39）、包房结单（餐厅第 4 批，ZB4）：桌台已经空出来了，不能再点菜、改人数、换台、撤台，只能结账（退菜照常） */
export function assertNotParked(s: LockedSession) {
  if (!s.parkedAt) return;
  if (s.parkKind === 'close') throw conflict('TABLE_PARKED', `开台 ${s.sessionNo} 已经结单，账单到收银台结；客人还要加菜，先在桌台页「撤销结单」`);
  throw conflict('TABLE_PARKED', `开台 ${s.sessionNo} 已经转挂账，桌台空出来了；挂账的单只能结账`);
}

async function assertDiningEnabled(db: Db) {
  if (!(await loadDiningRules(db)).enabled) throw unprocessable('DINING_DISABLED', '餐饮功能已关闭，请刷新页面');
}

/** 桌台点单下架（8.0.8，A05，F10）：不能再开台、加菜；已经开着的桌台照常查看、结账、退菜、撤台、转台 */
export async function assertTablesEnabled(db: Db) {
  if (!(await loadDiningRules(db)).tablesEnabled) {
    throw unprocessable('TABLES_DISABLED', '桌台点单已下架：所有消费请挂手牌点单（店主可在后台「餐饮」里重新打开桌台点单）');
  }
}

const guestFields = {
  guests: z.number('请填写用餐人数').int('人数必须是整数').min(1, '至少 1 人').max(99, '最多 99 人'),
  guestLabel: z.string().trim().max(16, '客人称呼最多 16 字').default(''),
  /** 登记会员（可以用这位会员的储值结账）；散客不带 */
  memberId: z
    .number()
    .int()
    .positive()
    .nullish()
    .transform((v) => v ?? undefined),
};
export const OpenTableInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  tableId: z.number('请选择桌台').int().positive('请选择桌台'),
  ...guestFields,
  /** 拼台（8.1.39，R2）：桌上已经有客人，另一拨客人另开一张单；不带时与升级前的请求完全相同 */
  share: z.literal(true).optional(),
});

async function assertMember(tx: Tx, memberId: number | undefined) {
  if (memberId === undefined) return;
  const [m] = await tx<{ id: number }[]>`SELECT id FROM members WHERE id = ${memberId}`;
  if (!m) throw notFound('会员不存在，请重新选择');
}

export async function openTable(deps: Deps, raw: unknown, ctx: OpContext): Promise<TableSessionDetail> {
  const input = parse(OpenTableInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest(payload);
  const run = await runIdempotent(deps, { key, opType: 'table_open', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    await assertDiningEnabled(tx);
    await assertTablesEnabled(tx);
    // ① 桌台：启用、空闲（部分唯一索引兜底）
    const t = await lockTableForOpen(tx, input.tableId);
    const [busy] = await tx<{ sessionNo: string }[]>`SELECT session_no FROM table_sessions WHERE table_id = ${t.id} AND status = 'open' AND parked_at IS NULL`;
    // 拼台（8.1.39，R2）：这张桌正在用餐，另一拨客人坐过来另开一张单；桌是空的不用拼
    if (input.share) {
      if (!busy) throw conflict('TABLE_NOT_SHARED', `桌台「${t.name}」现在是空的，直接开台就行，不用拼台`);
    } else {
      assertTableUsable(t, '开台');
      if (busy) throw conflict('TABLE_TAKEN', `桌台「${t.name}」正在用餐（${busy.sessionNo}），请换一张空桌，或者「拼台」`);
    }
    await assertMember(tx, input.memberId);
    const opened = await openSessionTx(tx, deps, t, { ...input, openKey: key }, { actor: ctx.actor, at });
    await saveKey(tx, key, 'table_open', requestHash, opened.id, ctx.actor.id);
    await auditOp(tx, ctx, {
      action: 'table_open',
      targetType: 'table_session',
      targetId: opened.id,
      detail: {
        sessionNo: opened.sessionNo,
        table: t.name,
        guests: input.guests,
        guestLabel: input.guestLabel,
        memberId: input.memberId ?? null,
        ...(input.share ? { shared: true } : {}),
        ...(opened.kind === 'buffet' ? { buffet: true } : {}),
      },
      businessDate: opened.date,
    });
    return opened.id;
  });
  return getTableSession(deps.sql, run.refId);
}

export interface TableForOpen {
  id: number;
  name: string;
  area: string;
  active: boolean;
  state: TableState;
  maintenanceReason: string | null;
}

/** 开台前锁住桌台（FOR UPDATE）并核对启用 */
export async function lockTableForOpen(tx: Tx, tableId: number): Promise<TableForOpen> {
  const [t] = await tx<TableForOpen[]>`
    SELECT id, name, area, active, state, maintenance_reason FROM dining_tables WHERE id = ${tableId} AND store_id = ${currentStoreId()} FOR UPDATE`;
  if (!t) throw notFound('桌台不存在，请刷新后重试');
  if (!t.active) throw conflict('TABLE_INACTIVE', `桌台「${t.name}」已停用，请换一张桌`);
  return t;
}

/**
 * 开一次台（桌台已锁、核对过能开）：建账单与开台；桌在自助餐区的是自助桌（餐厅第 3 批，ZB24）。
 * 菜单配置第 2 批：桌所在的分区停用了的拒绝（点单页开台、拼台、平板只填桌号自动开台都走这里；只读，不锁分区）。
 * 不写操作编号、不写审计：点单页的开台（table_open）与平板只填桌号时自动开台（随那一单的 table_post）各写各的
 */
export async function openSessionTx(
  tx: Tx,
  deps: Deps,
  t: TableForOpen,
  input: { guests: number; guestLabel: string; memberId?: number; share?: true; openKey: string; visitId?: number },
  ctx: { actor: { id: number }; at: Date },
): Promise<{ id: number; sessionNo: string; kind: SessionKind; date: string }> {
  await assertZoneOpen(tx, t, '开台');
  // 平板手牌开台（电子菜单第 E3 批，迁移 919）：带了手牌来访的、桌不在自助餐区的是手牌开台；自助餐区照旧是自助桌，
  // 带了手牌的也记下是谁（店主 2027-01-02 MX12，迁移 1205：另收费的酒水挂他的手牌）
  const byArea = await sessionKindFor(tx, t.area);
  const kind: SessionKind = input.visitId !== undefined && byArea === 'regular' ? 'tag' : byArea;
  const visitId = kind === 'regular' ? null : (input.visitId ?? null);
  const date = await businessDate(tx, deps, ctx.at);
  const billNo = await nextDocNo(tx, 'bill', 'ZD', date);
  const [bill] = await tx<{ id: number }[]>`
    INSERT INTO bills (bill_no, kind, business_date, opened_at) VALUES (${billNo}, 'table', ${date}, ${ctx.at}) RETURNING id`;
  const sessionNo = await nextDocNo(tx, 'table_session', 'KT', date);
  const [s] = await tx<{ id: number }[]>`
    INSERT INTO table_sessions (session_no, bill_id, table_id, guests, guest_label, member_id, business_date, opened_at, opened_by, open_key, shared, kind, visit_id)
    VALUES (${sessionNo}, ${bill!.id}, ${t.id}, ${input.guests}, ${input.guestLabel || (input.share ? '拼台' : '')}, ${input.memberId ?? null}, ${date}, ${ctx.at},
            ${ctx.actor.id}, ${input.openKey}, ${input.share === true}, ${kind}, ${visitId})
    RETURNING id`;
  return { id: s!.id, sessionNo, kind, date };
}

const UpdateInput = z.object(guestFields);

/** 改人数、称呼、登记的会员（用餐中） */
export async function updateTableSession(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<TableSessionDetail> {
  const input = parse(UpdateInput, raw);
  await withTx(deps.sql, async (tx) => {
    const s = (await lockSessions(tx, [id])).get(id)!;
    assertSessionOpen(s);
    assertNotParked(s);
    await assertMember(tx, input.memberId);
    const before = input.guests === s.guests ? null : await orderedShortfall(tx, s, deps.config.timezone);
    await tx`
      UPDATE table_sessions SET guests = ${input.guests}, guest_label = ${input.guestLabel}, member_id = ${input.memberId ?? null} WHERE id = ${id}`;
    // JD1：点了菜再把人数改小，低消会变中消的，要能返台的人来改
    const waived = assertShortfallKept(ctx.actor, before, before && (await orderedShortfall(tx, s, deps.config.timezone)), {
      change: `${s.guests} 位改成 ${input.guests} 位`,
      next: '来改（选这一桌按 F5）。这次的称呼、会员也没有存，只登记这两样的，人数不动再存一次',
    });
    await auditOp(tx, ctx, {
      action: 'table_update',
      targetType: 'table_session',
      targetId: id,
      detail: { sessionNo: s.sessionNo, guests: { from: s.guests, to: input.guests }, guestLabel: input.guestLabel, memberId: input.memberId ?? null, ...waived },
      businessDate: await businessDate(tx, deps, ctx.at ?? new Date()),
    });
  });
  return getTableSession(deps.sql, id);
}

const MoveInput = z.object({
  toTableId: z.number('请选择要转去的桌台').int().positive('请选择要转去的桌台'),
  reason: z.string('请填写转台原因').trim().min(2, '请填写转台原因（至少 2 个字）').max(100, '原因最多 100 字'),
});

/** 转台：账单跟着开台走；要转去的桌台必须启用、空闲 */
export async function moveTable(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<TableSessionDetail> {
  const input = parse(MoveInput, raw);
  await withTx(deps.sql, async (tx) => {
    const [peek] = await tx<{ tableId: number }[]>`SELECT table_id FROM table_sessions WHERE id = ${id} AND store_id = ${currentStoreId()}`;
    if (!peek) throw notFound('开台记录不存在');
    if (peek.tableId === input.toTableId) throw badRequest('已经在这张桌台上了');
    // ① 两张桌台按 id 升序加锁 → ② 开台；加锁后核对没有被其他终端转走
    const tables = await tx<{ id: number; name: string; area: string; active: boolean; state: TableState; maintenanceReason: string | null }[]>`
      SELECT id, name, area, active, state, maintenance_reason FROM dining_tables WHERE id IN ${tx([peek.tableId, input.toTableId])} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    const to = tables.find((t) => t.id === input.toTableId);
    if (!to) throw notFound('要转去的桌台不存在');
    const s = (await lockSessions(tx, [id])).get(id)!;
    assertSessionOpen(s);
    assertNotParked(s);
    if (s.tableId !== peek.tableId) throw conflict('SESSION_CHANGED', '这桌刚刚被其他终端转台了，请刷新后重试');
    if (!to.active) throw conflict('TABLE_INACTIVE', `桌台「${to.name}」已停用，请换一张桌`);
    assertTableUsable(to, '换台');
    // 菜单配置第 2 批：停用的分区里的桌不能换过去（只读，不锁分区）
    await assertZoneOpen(tx, to, '换台');
    // 餐厅第 3 批（ZB24）：自助桌只换到自助餐区、收费台只换到收费区
    await assertSameKindTable(tx, s.kind, to);
    const [busy] = await tx<{ sessionNo: string }[]>`SELECT session_no FROM table_sessions WHERE table_id = ${to.id} AND status = 'open' AND parked_at IS NULL`;
    if (busy) throw conflict('TABLE_TAKEN', `桌台「${to.name}」正在用餐（${busy.sessionNo}），请换一张空桌`);
    const before = await orderedShortfall(tx, s, deps.config.timezone);
    await tx`UPDATE table_sessions SET table_id = ${to.id} WHERE id = ${id}`;
    // JD1：点了菜再从包房换到大厅、低一档的包房，低消会少补的，要能返台的人来换
    const waived = assertShortfallKept(ctx.actor, before, before && (await orderedShortfall(tx, s, deps.config.timezone)), { change: `换到「${to.name}」`, next: '来换（选这一桌按 F6 转台）' });
    await tx`
      INSERT INTO table_session_moves (session_id, from_table_id, to_table_id, reason, operator_id)
      VALUES (${id}, ${peek.tableId}, ${to.id}, ${input.reason}, ${ctx.actor.id})`;
    const from = tables.find((t) => t.id === peek.tableId)!;
    await auditOp(tx, ctx, {
      action: 'table_move',
      targetType: 'table_session',
      targetId: id,
      detail: { sessionNo: s.sessionNo, from: from.name, to: to.name, reason: input.reason, ...waived },
      businessDate: await businessDate(tx, deps, ctx.at ?? new Date()),
    });
  });
  return getTableSession(deps.sql, id);
}

const CancelInput = z.object({
  reason: z.string('请填写撤台原因').trim().min(2, '请填写撤台原因（至少 2 个字）').max(200, '原因最多 200 字'),
});

/** 撤台：开错台、客人没点就走了；账单上还有有效明细时不能撤（先退菜或结账），时限与作废明细相同 */
export async function cancelTable(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<TableSessionDetail> {
  const { reason } = parse(CancelInput, raw);
  await withTx(deps.sql, async (tx) => {
    const at = ctx.at ?? new Date();
    const s = (await lockSessions(tx, [id])).get(id)!;
    assertSessionOpen(s);
    assertNotParked(s);
    await assertNotMerged(tx, s);
    const [bill] = await tx<{ lineCount: number; amountCents: number }[]>`SELECT line_count, amount_cents FROM bills WHERE id = ${s.billId} FOR UPDATE`;
    if (bill!.lineCount > 0) {
      throw conflict('BILL_UNSETTLED', `这桌还有 ${bill!.lineCount} 项没结的消费（${formatYuan(bill!.amountCents)}），不能撤台；请结账，或先退掉点错的菜`, {
        lineCount: bill!.lineCount,
        amountCents: bill!.amountCents,
      });
    }
    // 防并发 BK4：客人正在付、或收了没入账的钱要先了结，同撤销手牌
    await assertNoOpenPay(tx, { visitIds: [], tableSessionIds: [id] }, '撤台');
    assertCanFix(ctx.actor, s.openedBy, s.openedAt, await loadFrontdeskRules(tx), at, '这次开台');
    await tx`UPDATE bills SET status = 'cancelled', closed_at = ${at} WHERE id = ${s.billId}`;
    await tx`UPDATE table_sessions SET status = 'cancelled', closed_at = ${at}, closed_by = ${ctx.actor.id}, close_reason = ${reason} WHERE id = ${id}`;
    await auditOp(tx, ctx, {
      action: 'table_cancel',
      targetType: 'table_session',
      targetId: id,
      detail: { sessionNo: s.sessionNo, reason },
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return getTableSession(deps.sql, id);
}

// ───────────────────────── 点单、退菜 ─────────────────────────

export const TablePostInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    lines: z
      .array(
        z.object({
          itemId: z.number().int().positive(),
          quantity: z.number().int().min(1, '数量至少为 1').max(MAX_BILL_LINE_QUANTITY, `单项数量最多 ${MAX_BILL_LINE_QUANTITY}`),
          note: z
            .string()
            .trim()
            .max(MAX_DISH_NOTE, `口味备注最多 ${MAX_DISH_NOTE} 字`)
            .nullish()
            .transform((v) => v || undefined),
          /** 8.1.17（docs/DISHES_V8117.md）：规格（档）、做法、加料挂在哪一行主菜上；都不带时与升级前的请求完全相同（幂等摘要不变） */
          tier: z.enum(PRICE_TIERS, '规格不正确').optional(),
          ...DishLineFields,
          /** 8.1.39：时价 / 杂项填的价、称重的斤数与每斤单价；不带时与升级前的请求完全相同 */
          ...PriceModeFields,
          /** 8.3.46：下单时一起标等叫、加急、打包；没标的不带，与升级前的请求完全相同 */
          ...KitchenFlagFields,
        }),
      )
      .max(30, '一次最多点 30 项'),
    /** 员工确认时看到的本次合计；与服务端按当前价格计算的不一致时拒绝 */
    expectedTotal: positiveCents('本次合计'),
    /** 整单备注（8.1.15 块 B3）：写进这一单每道菜的出品单；不带时摘要与升级前一样 */
    orderNote: OrderNoteField,
    /** 临时项目（点单页 F6）：菜单上没有的，名称、单价、送到哪个档口；不带时与升级前的请求完全相同（幂等摘要不变） */
    customLines: CustomDishesField,
    /**
     * 自助桌点了另收费的酒水（店主 2027-01-02 MX14）：记到哪位客人的手牌上、页面上写的酒水合计（分）。
     * 不带时与升级前的请求完全相同（幂等摘要不变）；自助桌带酒水却没带的由 assertNoDrinks 拒绝（DRINK_TAG_REQUIRED）
     */
    visitId: z.number('请先刷客人的手牌').int().positive('请先刷客人的手牌').optional(),
    tagCode: z.string().trim().min(1, '请先刷客人的手牌').max(16).optional(),
    expectedPaid: cents('另收费酒水合计').optional(),
  })
  .refine((v) => v.lines.length + (v.customLines?.length ?? 0) > 0, { message: '请至少点一道菜', path: ['lines'] })
  .refine((v) => (v.visitId === undefined) === (v.tagCode === undefined), { message: '请重新刷客人的手牌', path: ['tagCode'] });

/** 给一桌点菜（挂到这桌的账单上）：只能点进厨房的菜与临时项目；同一个事务里扣沽清、建出品单 */
export async function postTableCharges(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<TableSessionDetail> {
  const input = parse(TablePostInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ sessionId: id, ...payload });
  await runIdempotent(deps, { key, opType: 'table_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    await assertTablesEnabled(tx);
    // ② 开台 → 账单（postSessionLinesTx 里）
    const s = (await lockSessions(tx, [id])).get(id)!;
    if (ctx.settlingSeen !== undefined) await assertTableNotClosedBy(tx, s, { at, timeZone: deps.config.timezone }, '这次没有加上');
    assertSessionOpen(s);
    assertNotParked(s);
    // 自助桌点了酒水（店主 2027-01-02 MX14）：和平板同一个拆法，自助菜品记这桌、¥0，酒水照原价记客人手牌（buffet-drinks.ts）
    const split = input.visitId === undefined ? null : await postTableSplit(tx, deps, s, { ...input, key, requestHash, visitId: input.visitId, tagCode: input.tagCode! }, { ...ctx, at });
    const posted =
      split ??
      (await postSessionLinesTx(
        tx,
        deps,
        s,
        { key, lines: input.lines, customLines: input.customLines, expectedTotal: input.expectedTotal, orderNote: input.orderNote },
        { ...ctx, at },
        // 8.1.15（块 B3）：按出品口逐行核对下单权限（重提时这里不再走：编号已有结果，照原样返回）
        { checkOutlets: true },
      ));
    await saveKey(tx, key, 'table_post', requestHash, s.id, ctx.actor.id);
    await auditOp(tx, ctx, {
      action: 'table_post',
      targetType: 'table_session',
      targetId: s.id,
      detail: {
        sessionNo: s.sessionNo,
        total: posted.total,
        lines: posted.lines.map((l) => `${l.name}×${l.quantity}${l.note ? `（${l.note}）` : ''}`),
        ...(posted.pricedOnSite.length ? { pricedOnSite: posted.pricedOnSite } : {}),
        // 临时项目逐行记金额与档口（与挂手牌的一样）
        ...(posted.manualLines.length ? { manualLines: posted.manualLines } : {}),
        ...(s.kind === 'buffet' ? { buffet: true } : {}),
        ...(split ? { drinks: { tag: split.tagCode, total: split.drinksTotal, orderNo: split.drinksOrderNo } } : {}),
      },
      businessDate: posted.date,
    });
    return s.id;
  });
  return getTableSession(deps.sql, id);
}

/** 点单页给自助桌加菜、带了手牌的：锁住这位客人，拆成两张账。buffet-drinks.ts 反过来引用本文件，用到时再取 */
async function postTableSplit(
  tx: Tx,
  deps: Deps,
  s: LockedSession,
  a: z.infer<typeof TablePostInput> & { key: string; requestHash: string; visitId: number; tagCode: string },
  ctx: OpContext & { at: Date },
) {
  if (s.kind !== 'buffet') throw badRequest('这张桌不是自助桌，酒水直接记在桌台账单上，不用刷手牌：请刷新后重新下单');
  const [t] = await tx<{ name: string }[]>`SELECT name FROM dining_tables WHERE id = ${s.tableId}`;
  const { lockDrinkGuest, postBuffetSplitTx } = await import('./buffet-drinks');
  const guest = await lockDrinkGuest(tx, a);
  return postBuffetSplitTx(tx, deps, { ...a, expectedPaid: a.expectedPaid, session: s, tableName: t!.name, guest, from: 'desk' }, ctx);
}

export type TableOrderLine = z.infer<typeof TablePostInput>['lines'][number];

/**
 * 给一次开台点菜的核心（调用方已锁好开台、核对过开着没转挂账）：账单 → 核对价格 → 明细 → 沽清 → 出品单。
 * 点单页（postTableCharges）与平板只填桌号的单（emenu/core.ts，餐厅第 3 批）都走这里；不写操作编号、不写审计。
 * 自助桌（ZB22、ZB23）：写完明细同一笔里折成 0「自助」。所以另收费的酒水一道都不收（MX6，assertNoDrinks）：带手牌的先拆单，没手牌的拒绝。
 * 临时项目（点单页 F6）：要「手动输入消费金额」权限；自助桌不经收银、收不到钱，不能点。
 * 菜单配置第 3a 批（MC11）：按这张桌所在分区核对能点哪些分类（menu-rules.ts；自助桌没设过的和以前一样只点餐厅的菜）
 */
export async function postSessionLinesTx(
  tx: Tx,
  deps: Deps,
  s: Pick<LockedSession, 'id' | 'billId' | 'kind' | 'tableId'>,
  input: { key: string; lines: TableOrderLine[]; customLines?: CustomDishInput[]; expectedTotal: number; orderNote?: string },
  ctx: Pick<OpContext, 'actor' | 'login' | 'repeatSeen' | 'settlingSeen'> & { at: Date },
  opts: { checkOutlets: boolean },
): Promise<{
  total: number;
  lines: { name: string; quantity: number; note: string }[];
  orderNo: string | null;
  pricedOnSite: Record<string, unknown>[];
  manualLines: ReturnType<typeof customAudit>;
  date: string;
}> {
  const key = input.key;
  const at = ctx.at;
  // 手牌开台（电子菜单第 E3 批，MU6）：桌台账单不记菜，菜记在那张手牌上（点单页给手牌点、平板接着点）
  if (s.kind === 'tag') throw conflict('TAG_TABLE', '这张桌是平板手牌开的台，菜记在客人的手牌上：请在点单页选这张手牌点，或在平板上接着点');
  const [bill] = await tx<{ status: string }[]>`SELECT status FROM bills WHERE id = ${s.billId} FOR UPDATE`;
  if (bill!.status !== 'open') throw conflict('BILL_CLOSED', '账单已结束，不能再点单');
  const items = await loadPricedItems(
    tx,
    input.lines.map((l) => l.itemId),
  );
  if (opts.checkOutlets) {
    await assertOrderOutlets(
      tx,
      ctx.actor,
      input.lines.map((l) => l.itemId),
    );
  }
  // 菜品 SKU 表第 2 批（SM28，docs/DISH_SKU_MATRIX.md）：按菜勾的出餐位置核对；换算前照旧按分类规则（MC11）。
  // 自助按开台时定的种类算（MC12：关掉开关后开着的自助桌照旧）
  const [table] = await tx<{ area: string }[]>`SELECT area FROM dining_tables WHERE id = ${s.tableId}`;
  await assertDishLocations(
    tx,
    { area: table?.area ?? '', buffet: s.kind === 'buffet' },
    input.lines.map((l) => l.itemId),
  );
  if (s.kind === 'buffet') {
    await assertNoDrinks(
      tx,
      input.lines.map((l) => l.itemId),
    );
  }
  // 8.1.39：售卖时段、档口时段按这一刻算
  const clock = { at, timeZone: deps.config.timezone };
  const stations = await kitchenStationsOf(
    tx,
    input.lines.map((l) => l.itemId),
    clock,
  );
  const customs = input.customLines ?? [];
  if (customs.length) {
    assertCanCustomAmount(ctx.actor);
    if (s.kind === 'buffet') throw unprocessable('BUFFET_CUSTOM', '自助桌的菜不收钱，临时项目记在这桌收不到：请到收银台「下单」记到客人的手牌上');
  }
  const customStations = await loadCustomStations(
    tx,
    customs.map((l) => l.stationId),
  );
  if (opts.checkOutlets) {
    assertStationOutlets(
      ctx.actor,
      customs.map((l) => ({ name: l.name, outlet: customStations.get(l.stationId)!.outlet })),
    );
  }
  const pricedOnSite: Record<string, unknown>[] = [];
  const priced = input.lines.map((l) => {
    const item = items.get(l.itemId);
    // 8.1.17（BW5）：按选的档计价（不带按默认档，与以前一样）
    const listed = priceLine(item, l.tier, l.quantity, '有菜已停用，请刷新后重新点');
    const stationId = stations.get(l.itemId) ?? null;
    if (stationId === null) throw unprocessable('DISH_NOT_KITCHEN', `「${item!.name}」不是点单的菜，桌台只能点进厨房的菜`);
    // 8.1.39：时价 / 杂项、称重按点的时候填的价、斤数计
    const mode = applyPriceMode(item!.priceMode, listed, l, { channel: false });
    if (mode.detail) pricedOnSite.push({ name: mode.line.name, ...mode.detail });
    return { ...mode.line, stationId, priceNote: mode.note };
  });
  // 8.1.17：做法（分组、加价、必选）与加料，与手牌点单同一个核对（dish-lines.ts）；加价按份加进单价
  const plans = await planDishLines(tx, input.lines, { strict: true, isDish: () => true, nameOf: (id) => items.get(id)?.name ?? '这道菜' });
  const dishes = priced.map((l, i) => {
    const unitPrice = l.unitPrice + plans[i]!.extra;
    return {
      ...l,
      itemId: l.itemId!,
      unitPrice,
      amount: unitPrice * l.quantity,
      note: [l.priceNote, plans[i]!.note].filter(Boolean).join('，'),
      addonOf: plans[i]!.addonOf,
      parts: plans[i]!.parts,
    };
  });
  // 临时项目排在菜的后面：没有菜品，不扣沽清、不折免费水果
  const lines = [
    ...dishes,
    ...customs.map((l) => {
      const quantity = l.quantity ?? 1;
      return { itemId: null, tier: null, name: l.name, unitPrice: l.amount, quantity, amount: l.amount * quantity, stationId: l.stationId, note: l.note ?? '', addonOf: null, parts: null };
    }),
  ];
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  if (total !== input.expectedTotal) {
    throw conflict('PRICE_CHANGED', '菜价刚刚有调整，本次合计与确认时不同，请核对后重新确认', { total });
  }
  // 别处正在给这一桌结账：加单先问一句（防并发 BK13）
  await assertNotSettling(tx, { sessionId: s.id, ctx });
  // 重复下单提醒（防并发 BK7）：别处刚给这桌点过同样的，先问一句
  await assertNoRepeat(tx, { billId: s.billId, where: '桌', lines: lines.map((l) => ({ ...l, source: 'dining' })), at, ctx });
  const date = await businessDate(tx, deps, at);
  // 沽清（明细之前）：今天还剩的份数不够整笔拒绝；套餐的子项各扣各的（8.1.17 BW7）
  const limited = dishes.length ? await takeDishLimits(tx, limitLinesOf(dishes), date, clock) : new Set<number>();
  // 8.3.46：下单时标的等叫、加急、打包（加料跟着主菜）
  const flags = [
    ...kitchenFlagsOf(
      input.lines,
      dishes.map((l) => l.addonOf),
    ),
    ...customs.map(customFlagsOf),
  ];
  const kitchen: KitchenLine[] = [];
  const written: { lineId: number; itemId: number; amount: number }[] = [];
  for (const [i, l] of lines.entries()) {
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at, addon_of, posted_login)
      VALUES (${s.billId}, 'dining', ${l.itemId}, ${l.tier}, ${l.name}, ${l.unitPrice}, ${l.quantity}, ${l.amount}, ${key}, ${date},
              ${ctx.actor.id}, ${at}, ${l.addonOf === null ? null : kitchen[l.addonOf]!.billLineId}, ${ctx.login ?? null})
      RETURNING id`;
    if (l.itemId !== null) written.push({ lineId: row!.id, itemId: l.itemId, amount: l.amount });
    kitchen.push({
      billLineId: row!.id,
      itemId: l.itemId,
      stationId: l.stationId,
      quantity: l.quantity,
      note: l.note,
      limitTaken: l.itemId !== null && limited.has(l.itemId),
      ...kitchenPartsOf(l.parts, limited),
      flags: flags[i]!,
    });
  }
  const orderNo = await createKitchenItems(tx, { visitId: null, tableSessionId: s.id, lines: kitchen, date, at, actor: ctx.actor, backfill: false, orderNote: input.orderNote });
  await tx`UPDATE bills SET amount_cents = amount_cents + ${total}, line_count = line_count + ${lines.length} WHERE id = ${s.billId}`;
  if (s.kind === 'buffet') {
    await zeroBuffetLines(tx, { billId: s.billId, lines: written, opKey: key, staffId: ctx.actor.id, date, at });
  } else {
    await applyFruitFree(tx, { billId: s.billId, date, at, opKey: key, staffId: ctx.actor.id, lines: written });
  }
  return { total, lines, orderNo, pricedOnSite, manualLines: customAudit(customs, customStations), date };
}

const VoidInput = z.object({
  reason: z.string().trim().min(2, '请填写退菜原因（至少 2 个字）').max(200, '原因最多 200 字'),
  /** 退超过小额上限的菜时值班经理及以上的当场授权（8.0.8，B02） */
  grantId: z.uuid('授权编号不正确').optional(),
  /** 退菜的责任岗位（8.1.15 块 B2：退菜时选，记在审计里，不改明细表） */
  blame: VoidBlameField,
  /** 退主菜时连同它的加料一起退（8.1.17 BW8） */
  withAddons: WithAddonsField,
  /**
   * 赠送（8.1.39，R14）：客户经理送的菜——菜照出（出品单不撤）、这一行不收钱（与退菜一样作废这一行），
   * 店员一律要值班经理及以上当场授权，不分金额、不看是不是自己点的（店主 2027-01-02 JD4），
   * 服务费按没赠送的菜算，自然不算它；台账记「赠送」。不带时与升级前一样
   */
  gift: z.literal(true).optional(),
});

/** 退菜：作废桌台账单的一条明细（规则与前台作废相同）；出品单改为已退，扣过沽清的按原份数加回 */
export async function voidTableLine(deps: Deps, lineId: number, raw: unknown, ctx: OpContext): Promise<TableSessionDetail> {
  const input = parse(VoidInput, raw);
  const [peek] = await deps.sql<{ sessionId: number }[]>`
    SELECT s.id AS session_id FROM bill_lines l JOIN table_sessions s ON s.bill_id = l.bill_id WHERE l.id = ${lineId}`;
  if (!peek) throw notFound('这桌的账单明细不存在');
  await withTx(deps.sql, async (tx) => {
    const at = ctx.at ?? new Date();
    const s = (await lockSessions(tx, [peek.sessionId])).get(peek.sessionId)!;
    assertSessionOpen(s);
    await tx`SELECT id FROM bills WHERE id = ${s.billId} FOR UPDATE`;
    const [line] = await tx<
      {
        id: number;
        name: string;
        source: string;
        quantity: number;
        amount: number;
        netAmount: number;
        status: string;
        postedBy: number;
        postedAt: string;
        voidedByName: string | null;
      }[]
    >`
      SELECT l.id, l.name, l.source, l.quantity, l.amount,
             coalesce((SELECT d.final_amount FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' ORDER BY d.id DESC LIMIT 1), l.amount)::bigint AS net_amount,
             l.status, l.posted_by, l.posted_at, vs.display_name AS voided_by_name
      FROM bill_lines l LEFT JOIN staff vs ON vs.id = l.voided_by WHERE l.id = ${lineId} FOR UPDATE OF l`;
    if (line!.status === 'voided') throw conflict('ALREADY_VOIDED', `这项明细已由${line!.voidedByName ?? '其他人'}作废，不会重复冲减`);
    // 8.1.17（BW8）：退主菜带加料——主菜那一行之后按 id 升序锁它没退的加料行
    const addons = input.withAddons ? await lockAddonLines(tx, line!.id) : [];
    // 8.0.8（B02）：小额直接退、经理、当场授权、本人 15 分钟内（未带授权编号时，已自动免单的水果按实收 0 核对小额门槛；带了授权编号按授权记的原价核销）
    const voidCheckAmount = input.grantId ? line!.amount : Number(line!.netAmount);
    if (input.gift && line!.source !== 'dining') throw conflict('GIFT_NOT_DISH', `「${line!.name}」不是点的菜，不能赠送`);
    const approval = await authorizeLineVoid(tx, { line: { ...line!, amount: voidCheckAmount }, actor: ctx.actor, at, grantId: input.grantId, what: '这项明细', gift: input.gift });
    const reason = input.gift ? `赠送：${input.reason}` : input.reason;
    await tx`
      UPDATE bill_lines SET status = 'voided', void_reason = ${reason}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${line!.id}`;
    await tx`UPDATE bills SET amount_cents = amount_cents - ${line!.amount}, line_count = line_count - 1 WHERE id = ${s.billId}`;
    // 赠送的菜照出，出品单不撤
    if (!input.gift) await cancelKitchenItem(tx, line!.id, `退菜：${input.reason}`, ctx.actor, at);
    await auditOp(tx, ctx, {
      action: 'table_void',
      targetType: 'table_session',
      targetId: s.id,
      detail: {
        sessionNo: s.sessionNo,
        lineId: line!.id,
        name: line!.name,
        quantity: line!.quantity,
        amount: line!.amount,
        reason: input.reason,
        blame: input.blame,
        ...(input.gift ? { gift: true } : {}),
        ...approval,
      },
      businessDate: await businessDate(tx, deps, at),
    });
    await voidAddonLines(tx, addons, {
      billId: s.billId,
      main: line!,
      mainApproval: approval,
      reason: input.reason,
      actor: ctx.actor,
      at,
      businessDate: await businessDate(tx, deps, at),
      ip: ctx.ip,
      audit: { action: 'table_void', targetType: 'table_session', targetId: s.id, detail: { sessionNo: s.sessionNo, blame: input.blame } },
    });
  });
  return getTableSession(deps.sql, peek.sessionId);
}

// ───────────────────────── 桌台结账 ─────────────────────────

const minutesBetween = (from: string | Date, to: Date) => Math.max(0, Math.floor((to.getTime() - new Date(from).getTime()) / 60_000));

/** 结账前核对（只读）：这几桌的明细、合计、登记的会员与还没上的菜 */
export async function previewTableCheckout(deps: Deps, sessionIds: number[], at = new Date()): Promise<TableCheckoutPreview> {
  // 并台（8.1.15 块 B1）：选了主台带上附台，选了附台带上主台，一组一起结
  const ids = await withMergeGroups(deps.sql, sessionIds);
  if (ids.length === 0) throw badRequest('请选择要结账的桌');
  if (ids.length > MAX_TABLES_PER_CHECKOUT) throw badRequest(`连同并台的桌一共 ${ids.length} 桌，一次最多合并结 ${MAX_TABLES_PER_CHECKOUT} 桌`);
  // 会员到期的赠金先作废，员工核对的余额与入账时一致
  const memberIds = await deps.sql<{ memberId: number }[]>`SELECT DISTINCT member_id FROM table_sessions WHERE id IN ${deps.sql(ids)} AND member_id IS NOT NULL`;
  for (const m of memberIds) await expireMemberBonus(deps, m.memberId, at);
  return deps.sql.begin('isolation level repeatable read read only', async (tx) => {
    const rows = await tx<
      {
        id: number;
        sessionNo: string;
        billId: number;
        status: string;
        tableName: string;
        guests: number;
        guestLabel: string;
        memberId: number | null;
        memberName: string | null;
        openedAt: string;
        amount: number;
        mergedInto: number | null;
        kind: SessionKind;
      }[]
    >`
      SELECT s.id, s.session_no, s.bill_id, s.status, t.name AS table_name, s.guests, s.guest_label, s.member_id, m.name AS member_name,
             s.opened_at, b.amount_cents AS amount, s.merged_into, s.kind
      FROM table_sessions s JOIN dining_tables t ON t.id = s.table_id JOIN bills b ON b.id = s.bill_id LEFT JOIN members m ON m.id = s.member_id
      WHERE s.id IN ${tx(ids)} AND s.store_id = ${currentStoreId()} ORDER BY t.sort_order, t.id`;
    if (rows.length !== ids.length) throw notFound('有开台记录不存在，请刷新后重试');
    const closed = rows.find((r) => r.status !== 'open');
    if (closed) {
      await assertTableNotClosedBy(tx, closed, { at: new Date(), timeZone: deps.config.timezone }, '请刷新后重新选择');
      throw conflict('TABLE_CLOSED', `桌台「${closed.tableName}」的这次开台已结束，请刷新后重新选择`);
    }
    assertNotBuffet(rows, '结账');
    // 8.1.39：结账时自动记的服务费、低消补足（反结账回来的）不列，按此刻重算
    const lines = await tx<{ id: number; billId: number; name: string; quantity: number; amount: number }[]>`
      SELECT l.id, l.bill_id, l.name, l.quantity, coalesce(d.final_amount, l.amount)::bigint AS amount
      FROM bill_lines l LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active'
      WHERE l.status = 'active' AND l.charge_kind IS NULL AND l.bill_id IN ${tx(rows.map((r) => r.billId))} ORDER BY l.id`;
    const charges = await tableChargesOf(tx, ids, deps.config.timezone);
    const memberRows = rows.some((r) => r.memberId)
      ? await tx<Omit<TableCheckoutPreview['members'][number], 'spendQuota'>[]>`
          SELECT id, name, member_no, status, principal_balance, bonus_balance FROM members
          WHERE id IN ${tx(rows.flatMap((r) => (r.memberId ? [r.memberId] : [])))} ORDER BY id`
      : [];
    // 充值当日的储值额度（8.0.4 需求表 04）
    const members: TableCheckoutPreview['members'] = await withSpendQuota(tx, memberRows, await businessDate(tx, deps, at), spendRuleOf(await loadSettings(tx)));
    // 按每笔充值分批的会员：带上各批余额（docs/WALLET_LOTS.md）；没启用时不带
    for (const m of members) {
      const lots = await previewLots(tx, deps.config.timezone, m.id);
      if (lots) m.lots = lots;
    }
    const dishes = await tx<TableCheckoutPreview['dishes']>`
      SELECT t.name AS table_name, i.name, k.quantity, k.status
      FROM kitchen_items k JOIN bill_lines i ON i.id = k.bill_line_id JOIN table_sessions s ON s.id = k.table_session_id JOIN dining_tables t ON t.id = s.table_id
      WHERE k.table_session_id IN ${tx(ids)} AND k.status IN ('queued', 'cooking', 'done') ORDER BY k.id`;
    const sessions = rows.map((r) => ({
      sessionId: r.id,
      sessionNo: r.sessionNo,
      billId: r.billId,
      tableName: r.tableName,
      guests: r.guests,
      guestLabel: r.guestLabel,
      memberId: r.memberId,
      memberName: r.memberName,
      openedAt: new Date(r.openedAt).toISOString(),
      lines: lines.filter((l) => l.billId === r.billId).map(({ billId: _b, ...l }) => l),
      // 8.1.39：菜钱（不算上次自动记的）；服务费、低消另列
      amount: charges.get(r.id)!.subtotal,
      charge: charges.get(r.id)!,
      mergedInto: r.mergedInto,
    }));
    const tablePool = (await computeTableDiscountPool(tx, deps.config.timezone, ids)).pool;
    // 这几桌登记的会员的券（v0.7.20）
    const day = await businessDate(tx, deps, at);
    const storeCoupons = await memberCouponOptions(
      tx,
      members.map((m) => m.id),
      await couponLines(
        tx,
        rows.map((r) => r.billId),
      ),
      day,
      couponMomentOf(day, at, deps.config.timezone),
      false,
      tablePool.hasManualDiscount,
    );
    // 合计含服务费、房费（8.2.4）；低消补足另算（收银勾了「补足低消」才加）
    return {
      sessions,
      totalAmount: sessions.reduce((sum, x) => sum + x.amount + x.charge.serviceFee + x.charge.roomFee, 0),
      minSpendShortfall: sessions.reduce((sum, x) => sum + x.charge.shortfall, 0),
      manualDiscountPool: tablePool,
      members,
      storeCoupons,
      pricedAt: at.toISOString(),
      dishes,
    };
  });
}

export const TableCheckoutInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  sessionIds: z.array(z.number().int().positive()).min(1, '请选择要结账的桌').max(MAX_TABLES_PER_CHECKOUT, `一次最多合并 ${MAX_TABLES_PER_CHECKOUT} 桌`),
  /** 员工确认时看到的应收合计；与服务端此刻计算的不一致时拒绝 */
  expectedTotal: cents('应收合计'),
  payments: z.array(Payment).max(10, '收款最多 10 笔').default([]),
  /** 收银台改版 CX52：页面看到的多扫金额（收款里扫码到账的比要收的多出来的），与服务端算的一致才结，多出的原路退回。平时不带（不进请求摘要） */
  scanRefund: z.number().int().positive().optional(),
  /** 防并发 BK5：还有没处理的扫码 / POS 钱、值班经理当场授权放行时带授权编号。不带时不进请求摘要 */
  payConflictGrantId: z.uuid('授权编号不正确，请重新授权').optional(),
  note: z.string().trim().max(200, '备注最多 200 字').default(''),
  /** 8.1.39：低消不够时收银确认「补足低消」（记一行低消补足）；不带时与升级前的请求完全相同（幂等摘要不变） */
  minSpendTopUp: z.literal(true).optional(),
});

/**
 * 桌台结账：一张结账单结清所选的几桌，账单与开台一起结束，桌台空出来。
 * 收款方式、储值（只能是这几桌登记的会员）、团购券、优惠授权（对象是这几桌）、先开班与手牌结账相同。
 */
export async function checkoutTables(deps: Deps, raw: unknown, ctx: OpContext): Promise<CheckoutDetail> {
  const input = parse(TableCheckoutInput, raw);
  const ids = [...new Set(input.sessionIds)];
  if (ids.length !== input.sessionIds.length) throw badRequest('同一桌不能重复结账');
  const { wallets, discounts, memberDiscounts, countCards } = splitPayments(input.payments, ctx.actor);
  // 会员折扣（v0.7.25）只在手牌结账时自动算，桌台结账不算（M48）
  if (memberDiscounts.length) throw badRequest('桌台结账不算会员折扣（会员折扣只在手牌结账时自动算）');
  // 次卡（v0.7.28）只在手牌结账时用（卡是会员的，桌台没有会员手牌）
  if (countCards.length) throw badRequest('桌台结账不能用次卡（次卡只在会员的手牌结账时用）');
  const { clientKey: key, ...payload } = input;
  // 收银台改版 CX61：储值的消费密码不进请求摘要；带了的先核对（事务外），入账时锁住会员以后再核对要不要（同手牌结账）
  const requestHash = hashRequest({ ...payload, payments: withoutPins(payload.payments) });
  const pinProofs = await verifyPayPinsForOp(deps, { key, opType: 'table_checkout', requestHash }, walletPinsOf(input.payments), ctx.at ?? new Date());
  // 收款开始处理时经办人所在的班次：入账前这个班次已交班则整笔拒绝（见 shifts.ts lockPaymentShift）
  const seenShift = await openShiftOf(deps.sql, ctx.actor.id);
  for (const w of wallets) await expireMemberBonus(deps, w.memberId, ctx.at ?? new Date());

  const overScanRefunds: number[] = [];
  const run = await runIdempotent(deps, { key, opType: 'table_checkout', requestHash }, async (tx) => {
    overScanRefunds.length = 0; // 只认最后提交的那次
    // ① 班次（共享锁）→ ② 桌台（8.1.15：结账以后待清台）→ ③ 开台 → 账单
    const shiftId = await lockPaymentShift(tx, ctx.actor.id, seenShift);
    const at = ctx.at ?? new Date();
    const seenTables = await lockTablesOfSessions(tx, ids);
    const locked = await lockSessions(tx, ids);
    for (const s of locked.values()) {
      await assertTableNotClosedBy(tx, s, { at, timeZone: deps.config.timezone }, '这次没有再结');
      assertSessionOpen(s);
    }
    // 餐厅第 3 批（ZB23）：自助桌不经收银，吃完清台
    assertNotBuffet([...locked.values()], '结账');
    // 防并发 BK4：这几桌还有别处在收、或收了没入账的钱，先处理掉再结
    await assertPaySettled(
      tx,
      { visitIds: [], tableSessionIds: ids },
      { usedTxIds: input.payments.flatMap((p) => ('payTxId' in p && p.payTxId ? [p.payTxId] : [])), grantId: input.payConflictGrantId, actor: ctx.actor, key },
    );
    assertSessionsStayed(seenTables, locked.values());
    // 并台（8.1.15 块 B1）：附台不能单独结，主台带着附台一起结
    await assertMergeGroupsComplete(tx, [...locked.values()]);
    // 储值只能由这几桌登记的会员支付，不能扣不在这张结账单上的会员（串单）
    const guests = new Set([...locked.values()].map((s) => s.memberId));
    const outsider = wallets.find((w) => !guests.has(w.memberId));
    if (outsider) {
      throw unprocessable('WALLET_MEMBER_NOT_IN_CHECKOUT', '只能用这几桌登记的会员储值支付；要用会员储值，请先在这桌登记会员', { memberId: outsider.memberId });
    }
    const billIds = [...locked.values()].map((s) => s.billId).sort((a, b) => a - b);
    await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR UPDATE`;
    // 8.1.39：服务费、低消补足按此刻的菜钱记进账单（反结账回来的先作废重算）；低消不够又没勾补足的拒绝
    const charged = await applyTableCharges(tx, {
      sessions: [...locked.values()].map((s) => ({ id: s.id, billId: s.billId })),
      topUp: input.minSpendTopUp === true,
      key,
      date: await businessDate(tx, deps, at),
      at,
      staffId: ctx.actor.id,
      timeZone: deps.config.timezone,
    });
    const rows = await tx<{ id: number; billId: number; amount: number; guests: number; openedAt: string; tableName: string }[]>`
      SELECT s.id, s.bill_id, b.amount_cents AS amount, s.guests, s.opened_at, t.name AS table_name
      FROM table_sessions s JOIN bills b ON b.id = s.bill_id JOIN dining_tables t ON t.id = s.table_id
      WHERE s.id IN ${tx(ids)} ORDER BY t.name`;
    const lineDiscount = await lineDiscountsOf(tx, billIds);
    const total = rows.reduce((sum, r) => sum + Number(r.amount), 0);
    const due = total - lineDiscount.total;
    if (due !== input.expectedTotal) {
      const changes = await recentBillChanges(tx, billIds, ctx, { at, timeZone: deps.config.timezone });
      throw conflict('PRICE_CHANGED', `应收合计刚刚变为 ${formatYuan(due)}（${changes || '这几桌的明细有变化'}），请核对后重新确认`, { total: due });
    }
    const scan = absorbOverScan(input.payments, due, input.scanRefund);
    const payments = scan.payments;
    const paid = assertSettled(payments, due) + lineDiscount.total;
    const d0 = discounts[0];
    // 整单调整（8.3.30）只挂在手牌上，桌台结账照旧当场授权
    if (d0 && !d0.grantId) throw badRequest('桌台结账的优惠 / 免单要当场授权');
    const date = await businessDate(tx, deps, at);
    const checkoutNo = await nextDocNo(tx, 'checkout', 'JZ', date);
    const [c] = await tx<{ id: number }[]>`
      INSERT INTO checkouts (checkout_no, client_key, total_amount, paid_amount, note, business_date, operator_id, created_at, shift_id)
      VALUES (${checkoutNo}, ${key}, ${total}, ${paid}, ${input.note}, ${date}, ${ctx.actor.id}, ${at}, ${shiftId})
      RETURNING id`;
    const checkoutId = c!.id;
    for (const r of rows) {
      await tx`
        INSERT INTO checkout_bills (checkout_id, bill_id, visit_id, table_session_id, amount, stay_minutes, guests)
        VALUES (${checkoutId}, ${r.billId}, NULL, ${r.id}, ${r.amount}, ${minutesBetween(r.openedAt, at)}, ${r.guests})`;
    }
    const tables = rows.map((r) => r.tableName);
    const memberIds = [...guests].filter((m): m is number => m !== null);
    const recorded = await recordCheckoutPayments(tx, deps, {
      checkoutId,
      checkoutNo,
      payments,
      discount: null,
      tagCodes: [],
      tables,
      billIds,
      memberIds,
      date,
      at,
      ctx,
      companyScope: { visitIds: [], tableSessionIds: ids },
      scanOver: scan.scanOver,
      overScanRefunds,
      pinProofs,
      hasManualDiscount: discounts.length > 0,
    });
    // 2026-12-27：桌台结账优惠核销在券落定后按扣除同享券覆盖原价后的最终基数核对 WCP 四层级双封顶（最后锁授权凭据）
    let discount: { approverId: number; approverName: string; reason: string; grantId: string } | null = null;
    if (d0 && d0.grantId) {
      const perkCoveredBaseCents = await perkCoveredBaseCentsOf(tx, billIds, recorded.storeCouponLineIds);
      const unheldCouponTotal = payments.reduce((n, p) => n + (p.method === 'coupon' && p.holdId === undefined ? p.amount : 0), 0);
      const { pool } = await computeTableDiscountPool(tx, deps.config.timezone, ids, { perkCoveredBaseCents, extraGroupBuyCents: unheldCouponTotal });
      discount = {
        ...(await consumeDiscountGrant(tx, {
          grantId: d0.grantId,
          actor: ctx.actor,
          visitIds: [],
          tableSessionIds: ids,
          amount: d0.amount,
          baseCents: pool.baseCents,
          totalManualDiscountCents: pool.lineUsedCents + d0.amount,
          usedRef: `checkout:${key}`,
        })),
        grantId: d0.grantId,
      };
      await tx`
        INSERT INTO checkout_payments (checkout_id, method, amount, ref, approved_by, grant_id)
        VALUES (${checkoutId}, 'discount', ${d0.amount}, ${discount.reason}, ${discount.approverId}, ${discount.grantId})`;
    }
    if (lineDiscount.total > 0) {
      await tx`
        INSERT INTO checkout_payments (checkout_id, method, amount, ref)
        VALUES (${checkoutId}, 'line_discount', ${lineDiscount.total}, ${`单项折扣 ${lineDiscount.lineIds.size} 项`})`;
    }
    await snapshotCheckoutItems(tx, checkoutId);
    // 扣库存（8.0.20）：不进厨房的明细按用料记「该扣多少」（与手牌结账同一个做法）
    await recordSaleUsage(tx, checkoutId, billIds, date);
    // 结清：账单与开台结束，桌台空出来
    await tx`UPDATE bills SET status = 'settled', closed_at = ${at} WHERE id IN ${tx(billIds)}`;
    await tx`UPDATE table_sessions SET status = 'settled', closed_at = ${at}, closed_by = ${ctx.actor.id} WHERE id IN ${tx(ids)}`;
    // 8.1.15（块 B1）：桌台先待清台（餐饮规则可以关：关了结账后直接可用，与原来一样）。
    // 转挂账、包房结单的单早就不占桌了（结单时包房已经标过待清台）：之后清过台、开给下一拨客人的不再标回待清台（试营业前排查，2026-12-31：转挂账的原来漏了）
    await markTablesDirty(tx, [...new Set([...locked.values()].filter((s) => !s.parkedAt).map((s) => s.tableId))], at);
    await saveKey(tx, key, 'table_checkout', requestHash, checkoutId, ctx.actor.id);
    await auditOp(tx, ctx, {
      action: 'frontdesk_checkout',
      targetType: 'checkout',
      targetId: checkoutId,
      detail: {
        docNo: checkoutNo,
        tags: [],
        tables,
        total,
        ...(charged.serviceFee || charged.topUp ? { serviceFee: charged.serviceFee, minSpendTopUp: charged.topUp } : {}),
        ...(charged.roomFee ? { roomFee: charged.roomFee } : {}),
        payments: payments.map((p) => ({ method: p.method, amount: p.amount })),
        ...(discount ? { discount: { amount: discounts[0]!.amount, reason: discount.reason, approverId: discount.approverId, approverName: discount.approverName } } : {}),
        ...(lineDiscount.total ? { lineDiscount: { amount: lineDiscount.total, lineIds: [...lineDiscount.lineIds] } } : {}),
        ...(scan.scanOver.size ? { scanRefund: input.scanRefund } : {}),
      },
      businessDate: date,
    });
    return checkoutId;
  });
  // CX52：多扫自动原路退回的，提交以后去支付方退（没退成的每分钟再退）
  if (overScanRefunds.length) await processRefunds(deps, overScanRefunds);
  return getCheckout(deps.sql, run.refId);
}

// ───────────────────────── 路由 ─────────────────────────

export function registerTableRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;

  // 后台「餐饮」：桌台（能管理价目的岗位）
  app.get('/api/admin/dining/tables', { preHandler: guardAny('settings.manage', 'catalog.manage') }, async () => tablesAdmin(sql));
  const then = writeThen(deps, () => tablesAdmin(sql));
  app.post('/api/admin/dining/tables', { preHandler: guard('catalog.manage') }, then.create(saveTable));
  app.put('/api/admin/dining/tables/:id', { preHandler: guard('catalog.manage') }, then.byId(saveTable));

  // 桌台看板与详情：点单、厨房、收银都要看
  app.get('/api/dining/tables', { preHandler: guardAny('dining.order', 'dining.kitchen', 'frontdesk.checkout') }, async () => sharedRead(sql, 'tables', () => tablesBoard(sql, deps)));
  app.get('/api/dining/tables/sessions/:id', { preHandler: guardAny('dining.order', 'frontdesk.checkout') }, async (req) => getTableSession(sql, parse(idParam, req.params).id));

  // 开台、改人数、转台、撤台、点单、退菜：与前台挂账一样还要「前台挂账」权限（结果待确认按前台的操作编号查回、作废）
  const orderGuard = guard('dining.order', 'frontdesk.operate');
  app.post('/api/dining/tables/open', { preHandler: orderGuard }, async (req) => openTable(deps, req.body, ctxOf(req)));
  app.put('/api/dining/tables/sessions/:id', { preHandler: orderGuard }, async (req) => updateTableSession(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/dining/tables/sessions/:id/move', { preHandler: orderGuard }, async (req) => moveTable(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/dining/tables/sessions/:id/cancel', { preHandler: orderGuard }, async (req) => cancelTable(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/dining/tables/sessions/:id/orders', { preHandler: orderGuard }, async (req) => postTableCharges(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/dining/tables/lines/:id/void', { preHandler: orderGuard }, async (req) => voidTableLine(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));

  // 桌台结账：与前台结账同一权限
  app.get('/api/dining/tables/checkout-preview', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { ids } = parse(z.object({ ids: z.string('请选择要结账的桌') }), req.query ?? {});
    const list = ids
      .split(',')
      .map((x) => Number(x))
      .filter((x) => Number.isInteger(x) && x > 0);
    if (list.length === 0 || list.length > MAX_TABLES_PER_CHECKOUT) throw badRequest('请选择要结账的桌');
    return previewTableCheckout(deps, list);
  });
  app.post('/api/dining/tables/checkout', { preHandler: guard('frontdesk.checkout') }, async (req) => checkoutTables(deps, req.body, ctxOf(req)));
}
