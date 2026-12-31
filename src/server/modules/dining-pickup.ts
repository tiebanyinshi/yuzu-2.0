// 8.2.19 水吧取餐叫号（docs/V82219_WATER_BAR.md；走场「奶茶、咖啡等点单后显示制作中 / 可取，排队叫号……客人扫小票二维码可看排号进度」）。
//   · 有水吧饮品的点单（挂到手牌上的入口都算）发一个当天的取餐号（门店、营业日从 1 起）与一个查进度的随机编号（小票二维码里）；
//   · 进度看这一单里水吧的出品单（果吧、餐厅菜另外送，不耽误叫号）：待做 / 制作中 = 制作中，已出餐 = 请取餐，已上菜 = 已取；
//   · 叫号屏（餐饮「取餐叫号」）列今天制作中、请取餐的号；客人扫码看自己的号、前面还有几单（不用登录，只能看这一单）。
//   · App、短信、公众号推送要另接账号，这一版没做（扫码看进度代替）。
// 加锁：发号在挂账的事务里、建完出品单以后，先取「当天取餐号」的咨询锁（同一店同一营业日串行）再取最大号 + 1。

import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { diningSlotOf } from '@shared/dining';
import type { PickupBoard, PickupProgress, PickupState } from '@shared/dining-meals';
import type { Db, Tx } from '../db';
import { guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { resolveItemOutlet } from './dining';
import { loadDiningOutlets } from './dining-v8139';
import { businessDate } from './frontdesk/index';

/** 这几道里哪些是水吧的饮品（按点单分类） */
export async function waterItemIds(tx: Tx, itemIds: number[]): Promise<Set<number>> {
  if (itemIds.length === 0) return new Set();
  const slots = await loadDiningOutlets(tx);
  const items = await tx<{ id: number; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null }[]>`
    SELECT i.id, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${tx([...new Set(itemIds)])}`;
  return new Set(
    items.filter((i) => diningSlotOf({ outlet: i.diningOutlet, group: i.diningGroup, category: i.category, stationName: i.stationName }, slots).outlet === 'water').map((i) => Number(i.id)),
  );
}

/** 这一单有水吧饮品的发一个取餐号；没有的不发。customWater：有送到水吧档口的临时项目，也算。挂账的事务里、建完出品单以后调用 */
export async function issuePickup(tx: Tx, a: { orderNo: string | null; visitId: number; date: string; at: Date; itemIds: number[]; customWater?: boolean }) {
  if (!a.orderNo || (!a.customWater && !(await waterItemIds(tx, a.itemIds)).size)) return;
  await tx`SELECT pg_advisory_xact_lock(hashtext(${`pickup:${currentStoreId()}:${a.date}`}))`;
  const [n] = await tx<{ next: number }[]>`
    SELECT coalesce(max(pickup_no), 0)::int + 1 AS next FROM pickup_tickets WHERE store_id = ${currentStoreId()} AND business_date = ${a.date}`;
  await tx`
    INSERT INTO pickup_tickets (order_no, visit_id, business_date, pickup_no, token, created_at)
    VALUES (${a.orderNo}, ${a.visitId}, ${a.date}, ${Math.min(9999, n!.next)}, ${randomUUID()}, ${a.at})`;
}

/** 一单的状态：全退了 = 已退；还有待做、制作中的 = 制作中；有已出餐的 = 请取餐；都上了 = 已取 */
const stateOf = (statuses: string[]): PickupState =>
  statuses.every((s) => s === 'cancelled') ? 'cancelled' : statuses.some((s) => s === 'queued' || s === 'cooking') ? 'making' : statuses.some((s) => s === 'done') ? 'ready' : 'served';

interface PickupItem {
  name: string;
  quantity: number;
  status: string;
}
interface TicketRow {
  storeId: number;
  pickupNo: number;
  orderNo: string;
  businessDate: string;
  items: PickupItem[];
}

/**
 * 这几单里要到水吧取的那几样（试营业前排查，2026-12-31）：取餐号只管水吧的饮品，同一单的果吧、餐厅菜另外送。原来按整单算，
 * 果吧没做好的叫不了号、叫号屏一直「制作中」；厨房屏停用时餐厅菜一出单就算已出餐，饮品取走了还一直「请取餐」。
 * 出品口与吧台制作屏同一个算法（resolveItemOutlet）。一样水吧的都没有的（下单以后后台改了点单分类）照整单算，免得这张号凭空没了
 */
async function pickupItemsOf(db: Db, orderNos: readonly string[]): Promise<Map<string, PickupItem[]>> {
  if (orderNos.length === 0) return new Map();
  const outlets = await loadDiningOutlets(db);
  const rows = await db<(PickupItem & { orderNo: string } & Parameters<typeof resolveItemOutlet>[0])[]>`
    SELECT k.order_no, l.name, k.quantity, k.status, k.item_id, ks.name AS station_name, ks.outlet AS station_outlet,
           si.dining_outlet AS item_outlet, si.dining_group AS item_group, si.category AS item_category, iss.name AS item_station
    FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id JOIN kitchen_stations ks ON ks.id = k.station_id
    LEFT JOIN service_items si ON si.id = k.item_id LEFT JOIN kitchen_stations iss ON iss.id = si.station_id
    WHERE k.order_no IN ${db([...orderNos])} ORDER BY k.id`;
  const all = new Map<string, { water: PickupItem[]; whole: PickupItem[] }>(orderNos.map((o) => [o, { water: [], whole: [] }]));
  for (const { orderNo, name, quantity, status, ...raw } of rows) {
    const o = all.get(orderNo)!;
    const item = { name, quantity: Number(quantity), status };
    o.whole.push(item);
    if (resolveItemOutlet(raw, outlets) === 'water') o.water.push(item);
  }
  return new Map([...all].map(([orderNo, o]) => [orderNo, o.water.length ? o.water : o.whole]));
}

const ticketState = (t: Pick<TicketRow, 'items'>): PickupState => stateOf(t.items.map((i) => i.status));

async function ticketsOf(db: Db, where: { token: string } | { storeId: number; date: string }): Promise<TicketRow[]> {
  const rows = await db<Omit<TicketRow, 'items'>[]>`
    SELECT p.store_id, p.pickup_no, p.order_no, p.business_date::text AS business_date FROM pickup_tickets p
    WHERE ${'token' in where ? db`p.token = ${where.token}` : db`p.store_id = ${where.storeId} AND p.business_date = ${where.date}`}
    ORDER BY p.pickup_no`;
  const items = await pickupItemsOf(
    db,
    rows.map((r) => r.orderNo),
  );
  return rows.map((r) => ({ ...r, storeId: Number(r.storeId), pickupNo: Number(r.pickupNo), items: items.get(r.orderNo)! }));
}

/** 客人扫码看的：自己的号、这一单的饮品与状态、前面还有几单在做 */
export async function pickupProgress(db: Db, token: string): Promise<PickupProgress> {
  const [t] = await ticketsOf(db, { token });
  if (!t) throw notFound('这个取餐码不存在，请向服务员确认');
  const state = ticketState(t);
  const ahead = state === 'making' ? (await ticketsOf(db, { storeId: t.storeId, date: t.businessDate })).filter((x) => x.pickupNo < t.pickupNo && ticketState(x) === 'making').length : 0;
  return { pickupNo: t.pickupNo, state, ahead, items: t.items };
}

/** 叫号屏：今天制作中、请取餐的号（已取、已退的不列） */
export async function pickupBoard(deps: Deps): Promise<PickupBoard> {
  const date = await businessDate(deps.sql, deps, new Date());
  const rows = await ticketsOf(deps.sql, { storeId: currentStoreId(), date });
  const making: number[] = [];
  const ready: number[] = [];
  for (const r of rows) {
    const s = ticketState(r);
    if (s === 'making') making.push(r.pickupNo);
    else if (s === 'ready') ready.push(r.pickupNo);
  }
  return { date, making, ready };
}

const CallInput = z.object({ clientKey: z.uuid('操作编号不正确，请刷新页面后重试') });
const CallParams = z.object({ orderNo: z.string().trim().min(1, '单号不正确').max(40, '单号不正确') });

/**
 * 吧台待取餐页 F2 叫号（水吧功能变更需求，店主 2026-12-17：叫号次数存下来）：记一次，返回这张取餐号到这一次为止一共叫了几次。
 * 带操作编号：同一个编号原样重提返回原来的次数（不多记），用在别的取餐号、别的店上拒绝。
 * 只有「请取餐」（做好了、还没取）的能叫；只是记一笔，不动出品单的状态。
 * 加锁：操作编号咨询锁 → 取餐号一行（FOR UPDATE，同一张号的叫号串行，次数不会两个一样）；不锁出品单（docs/LOCKING.md 餐饮一节）
 */
export async function callPickup(deps: Deps, orderNoRaw: string, raw: unknown, ctx: OpContext): Promise<{ calls: number; pickupNo: number }> {
  const { orderNo } = parse(CallParams, { orderNo: orderNoRaw });
  const { clientKey } = parse(CallInput, raw);
  const at = ctx.at ?? new Date();
  return withTx(deps.sql, async (tx) => {
    await lockOpKey(tx, `pickup_call:${clientKey}`);
    const [seen] = await tx<{ id: number; storeId: number; orderNo: string; pickupNo: number; ticketId: number }[]>`
      SELECT c.id, c.store_id, p.order_no, p.pickup_no, c.pickup_ticket_id AS ticket_id
      FROM pickup_calls c JOIN pickup_tickets p ON p.id = c.pickup_ticket_id WHERE c.client_key = ${clientKey}`;
    if (seen) {
      if (seen.orderNo !== orderNo || Number(seen.storeId) !== currentStoreId()) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的业务，请刷新页面后重新发起');
      const [n] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM pickup_calls WHERE pickup_ticket_id = ${seen.ticketId} AND id <= ${seen.id}`;
      return { calls: Number(n!.n), pickupNo: Number(seen.pickupNo) };
    }
    const [t] = await tx<{ id: number; pickupNo: number }[]>`
      SELECT id, pickup_no FROM pickup_tickets WHERE order_no = ${orderNo} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!t) throw notFound('这一单没有取餐号（果吧、桌台的单不叫号）');
    const items = (await pickupItemsOf(tx, [orderNo])).get(orderNo) ?? [];
    if (ticketState({ items }) !== 'ready') throw conflict('PICKUP_NOT_READY', '这一单不在「请取餐」（还没做好、已经取走或撤了），不用叫号；请刷新');
    await tx`INSERT INTO pickup_calls (store_id, pickup_ticket_id, client_key, staff_id, created_at) VALUES (${currentStoreId()}, ${t.id}, ${clientKey}, ${ctx.actor.id}, ${at})`;
    const [n] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM pickup_calls WHERE pickup_ticket_id = ${t.id}`;
    return { calls: Number(n!.n), pickupNo: Number(t.pickupNo) };
  });
}

export function registerPickupRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/dining/pickups', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async () => pickupBoard(deps));
  // 吧台待取餐页 F2 叫号：记一次（带操作编号），返回叫了几次
  app.post('/api/dining/pickups/:orderNo/call', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) => {
    const { orderNo } = parse(CallParams, req.params);
    return { ok: true, ...(await callPickup(deps, orderNo, req.body ?? {}, ctxOf(req))) };
  });
  // 客人扫小票二维码（不登录）：只认随机编号，只给这一单的号与进度
  app.get('/api/public/pickup/:token', async (req) => {
    const { token } = parse(z.object({ token: z.uuid('取餐码不正确') }), req.params);
    return pickupProgress(deps.sql, token);
  });
}
