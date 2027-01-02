// 电子菜单第 E3 批（docs/EMENU_MENUS.md 第 7 节，MU10、MU12、MU19、MU24），店主 2027-01-02 改成先选区域（docs/EMENU_BUFFET_DRINKS.md）：
// 平板选区域、选桌页。只读、不加锁，不用密码，所以手牌只露末两位，不带谁点了什么。
//   · 选区域：启用、有桌的位置（包房不在这里），各带这一餐能用的菜单（两段之间算下一段）；
//   · 选桌页：这个位置的桌，每张桌空闲 / 用餐中 / 收银开的台 / 待清台。
//     用餐中按两样认：开着的自助桌、手牌开台（table_sessions），手牌在这张桌下过单且客人还在店（2027-01-02 以前下的单，那时不一定开台）。
//     收银开的收费台（kind = regular 的开台）平板上不能点（MU24）；
//   · 桌台版本（tableRevisionOf）：核对手牌以后这张桌清过台、换过台没有，下单时复核。

import { minuteOfDay } from '@shared/business-date';
import { MEAL_PERIOD_LABELS } from '@shared/dining-meals';
import { maskTag, tableGroupOf, tabletMealAt, tabletMenusFor, type TabletMenus, type TabletTable, type TabletTables, type TabletZones } from '@shared/emenu-menus';
import type { Db } from '../../db';
import type { Deps } from '../../lib/context';
import { conflict, notFound } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId, DEFAULT_STORE_ID } from '../../lib/store-context';
import { loadDiningRules } from '../dining';
import { activeBuffetAreas, type SessionKind } from '../buffet-tables';
import { tableZoneOf } from '../menu-rules';
import { DISH_SHEET_ROOMS } from '@shared/dish-sheet';
import { loadMenus } from './tablet-menu';

/** 这家店的菜单；一份都没建的店照旧用本店那一份（与 tabletMenuId 一样，只读） */
async function storeMenus(db: Db) {
  const mine = await loadMenus(db);
  return mine.length === 0 && currentStoreId() !== DEFAULT_STORE_ID ? loadMenus(db, DEFAULT_STORE_ID) : mine;
}

/** 这一餐（两段之间算下一段） */
export async function tabletMeal(db: Db, deps: Deps, now = new Date()) {
  const { mealPeriods } = await loadDiningRules(db);
  return tabletMealAt(mealPeriods, minuteOfDay(now, deps.config.timezone));
}

/** 这一餐能选的菜单（MU10：只列现在这个时间段用得上的） */
export async function tabletMenus(db: Db, deps: Deps, now = new Date()): Promise<TabletMenus> {
  const meal = await tabletMeal(db, deps, now);
  const menus = tabletMenusFor(await storeMenus(db), meal?.key ?? null);
  return {
    meal: meal ? { ...meal, name: MEAL_PERIOD_LABELS[meal.key] } : null,
    menus: menus.map((m) => ({ id: m.id, name: m.name, nameEn: m.nameEn })),
  };
}

/** 这份菜单（本店的；没建菜单的店用本店那一份）；不是的当不存在 */
export async function tabletMenuById(db: Db, id: number) {
  const menu = (await storeMenus(db)).find((m) => m.id === id);
  if (!menu) throw notFound('这份菜单不存在，请重新选菜单');
  return menu;
}

/** 出餐位置（与 menus.ts 的 menuZones 同一句；不引它：menus.ts 引菜品表、菜品表又引 core.ts，会转一圈） */
const tabletZoneRows = (db: Db) => db<{ id: number; name: string }[]>`
    SELECT id, name FROM dining_zones WHERE store_id = ${currentStoreId()} AND active AND name <> ${DISH_SHEET_ROOMS} ORDER BY sort_order, id`;

const coversZone = (m: { allZones: boolean; zoneIds: readonly number[] }, zoneId: number) => m.allZones || m.zoneIds.includes(zoneId);

/** 平板能点的桌：启用、没删、不是包房、没在维修 */
const usableTables = (db: Db) => db`active AND deleted_at IS NULL AND room_type_id IS NULL AND state <> 'maintenance'`;

/** 选区域（店主 2027-01-02 MX1）：启用、有桌的位置，各带这一餐这个位置能用的菜单 */
export async function tabletZones(db: Db, deps: Deps, now = new Date()): Promise<TabletZones> {
  const meal = await tabletMeal(db, deps, now);
  const menus = tabletMenusFor(await storeMenus(db), meal?.key ?? null);
  const buffet = new Set(await activeBuffetAreas(db));
  const counts = await db<{ area: string; n: number }[]>`
    SELECT area, count(*)::int AS n FROM dining_tables WHERE store_id = ${currentStoreId()} AND ${usableTables(db)} GROUP BY area`;
  const tablesIn = new Map(counts.map((c) => [c.area, c.n]));
  return {
    meal: meal ? { ...meal, name: MEAL_PERIOD_LABELS[meal.key] } : null,
    zones: (await tabletZoneRows(db))
      .filter((z) => tablesIn.has(z.name))
      .map((z) => ({
        id: Number(z.id),
        name: z.name,
        buffet: buffet.has(z.name),
        tables: tablesIn.get(z.name)!,
        menus: menus.filter((m) => coversZone(m, Number(z.id))).map((m) => ({ id: m.id, name: m.name, nameEn: m.nameEn })),
      })),
  };
}

/** 开台时核对桌在不在服务员选的这份菜单管的位置（页面停在旧菜单上、后台刚改了菜单的位置） */
export async function assertMenuCovers(db: Db, menuId: number, t: { name: string; area: string }): Promise<void> {
  const menu = await tabletMenuById(db, menuId);
  const [zone] = await db<{ id: number }[]>`SELECT id FROM dining_zones WHERE store_id = ${currentStoreId()} AND active AND name = ${t.area}`;
  if (!menu.allZones && !(zone && coversZone(menu, Number(zone.id)))) {
    throw conflict('TABLE_NOT_IN_MENU', `桌「${t.name}」不在「${menu.name}」管的位置，请换一份菜单或换一张桌`, { field: 'table' });
  }
}

/** 选桌页：一个位置的桌与状态（?zone=）；?menu= 是这份菜单所在位置的桌，留给升级时还开着的旧页面 */
export async function tabletTables(db: Db, by: { zoneId: number } | { menuId: number }): Promise<TabletTables> {
  const zones = await tabletZoneRows(db);
  const buffet = new Set(await activeBuffetAreas(db));
  if ('menuId' in by) {
    const menu = await tabletMenuById(db, by.menuId);
    return {
      menuId: by.menuId,
      tables: await tablesIn(
        db,
        zones.filter((z) => coversZone(menu, Number(z.id))).map((z) => z.name),
        buffet,
      ),
    };
  }
  const zone = zones.find((z) => Number(z.id) === by.zoneId);
  if (!zone) throw notFound('这个区域不存在或已停用，请重新选区域');
  return { zone: { id: Number(zone.id), name: zone.name, buffet: buffet.has(zone.name) }, tables: await tablesIn(db, [zone.name], buffet) };
}

async function tablesIn(db: Db, areas: string[], buffet: Set<string>): Promise<TabletTable[]> {
  const store = currentStoreId();
  const rows = await db<TableRow[]>`
    SELECT id, name, area, state FROM dining_tables
     WHERE store_id = ${store} AND ${usableTables(db)} AND area = ANY(${areas}::text[])
     ORDER BY sort_order, id`;
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const sessions = await db<SessionRow[]>`
    SELECT s.id, s.table_id, s.kind, s.guests, s.opened_at, h.code AS tag_code, (v.status = 'open') AS tag_here,
           CASE WHEN s.kind = 'tag'
                -- 同一张手牌在自助桌上点的（两样都记的单）不算在这张桌上
                THEN (SELECT count(*)::int FROM emenu_orders o WHERE o.visit_id = s.visit_id AND o.table_session_id IS NULL AND o.created_at >= s.opened_at)
                ELSE (SELECT count(*)::int FROM emenu_orders o WHERE o.table_session_id = s.id) END AS orders
      FROM table_sessions s
      LEFT JOIN visits v ON v.id = s.visit_id
      LEFT JOIN hand_tags h ON h.id = v.tag_id
     WHERE s.store_id = ${store} AND s.status = 'open' AND s.parked_at IS NULL AND s.table_id = ANY(${ids}::bigint[])
     ORDER BY s.shared, s.id`;
  const atBuffet = await buffetTags(
    db,
    sessions.filter((s) => s.kind === 'buffet').map((s) => Number(s.id)),
  );
  return tableRows(rows, buffet, await taggedOrders(db), sessions, atBuffet);
}

type TableRow = { id: number; name: string; area: string; state: string };
type TaggedRow = { tableKey: string; visitId: number; code: string; guests: number; createdAt: string };
type SessionRow = { id: number; tableId: number; kind: string; guests: number; openedAt: string; orders: number; tagCode: string | null; tagHere: boolean | null };
type TagAt = { sessionId: number; visitId: number; code: string };

/**
 * 自助桌这次开台是哪几张手牌在用（在店的）：平板下过单的、点单页记过酒水的、开台时记下的那一张，按先后
 */
export async function buffetTags(db: Db, sessionIds: number[]): Promise<TagAt[]> {
  if (sessionIds.length === 0) return [];
  const rows = await db<TagAt[]>`
    SELECT x.session_id, x.visit_id, h.code
      FROM (SELECT session_id, visit_id, min(at) AS at FROM (
              SELECT id AS session_id, visit_id, opened_at AS at FROM table_sessions WHERE id = ANY(${sessionIds}::bigint[]) AND visit_id IS NOT NULL
              UNION ALL
              SELECT table_session_id, visit_id, created_at FROM emenu_orders WHERE table_session_id = ANY(${sessionIds}::bigint[]) AND visit_id IS NOT NULL
              UNION ALL
              SELECT buffet_session_id, visit_id, created_at FROM kitchen_items WHERE buffet_session_id = ANY(${sessionIds}::bigint[])
            ) u GROUP BY session_id, visit_id) x
      JOIN visits v ON v.id = x.visit_id AND v.status = 'open' JOIN hand_tags h ON h.id = v.tag_id
     ORDER BY x.at, x.visit_id`;
  return rows.map((r) => ({ sessionId: Number(r.sessionId), visitId: Number(r.visitId), code: r.code }));
}

/**
 * 手牌在这张桌下过单、客人还在店（12 小时内的单；桌名照下单时写的，不分大小写与首尾空格）。自助桌的单记在开台上，不在这里认。
 * 下单以后这张桌清过台（有开台撤了或结了）的不算：那是上一拨客人的单。不然清了台、客人回去泡澡还在店，
 * 这张桌又认回「用餐中」，下一拨客人开不了（店主 2026-12-15「清台不方便」）。
 * 下单以后这张手牌的开台从这张桌转走了的也不算：客人在新桌上，旧桌空出来了（试营业前排查，2026-12-31）
 */
export async function taggedOrders(db: Db): Promise<TaggedRow[]> {
  const store = currentStoreId();
  return db<TaggedRow[]>`
    SELECT lower(btrim(o.table_name)) AS table_key, o.visit_id, h.code, o.guests, o.created_at
      FROM emenu_orders o
      JOIN visits v ON v.id = o.visit_id AND v.status = 'open'
      JOIN hand_tags h ON h.id = v.tag_id
     WHERE o.store_id = ${store} AND o.visit_id IS NOT NULL AND o.table_session_id IS NULL AND o.created_at > now() - interval '12 hours'
       AND NOT EXISTS (
         SELECT 1 FROM table_sessions s JOIN dining_tables d ON d.id = s.table_id
          WHERE d.store_id = ${store} AND lower(btrim(d.name)) = lower(btrim(o.table_name)) AND s.status <> 'open' AND s.closed_at >= o.created_at)
       AND NOT EXISTS (
         SELECT 1 FROM table_session_moves mv JOIN table_sessions s ON s.id = mv.session_id JOIN dining_tables d ON d.id = mv.from_table_id
          WHERE s.visit_id = o.visit_id AND s.kind = 'tag' AND lower(btrim(d.name)) = lower(btrim(o.table_name)) AND mv.created_at >= o.created_at)
     ORDER BY o.created_at, o.id`;
}

function tableRows(rows: TableRow[], buffet: Set<string>, tagged: TaggedRow[], sessions: SessionRow[], atBuffet: TagAt[]): TabletTable[] {
  return rows.map((r): TabletTable => {
    const id = Number(r.id);
    const base = { id, name: r.name, area: r.area, group: tableGroupOf(r.name), buffet: buffet.has(r.area), guests: null, tags: [], since: null, orders: 0 };
    const s = sessions.find((x) => Number(x.tableId) === id);
    if (s) {
      const since = new Date(s.openedAt).toISOString();
      const sessionId = Number(s.id);
      // 自助桌（平板或收银开的）：选桌页也能清台（MU41），带着这次开台的编号；几张手牌同桌都写末两位（MX12）
      if (s.kind === 'buffet') {
        const tags = atBuffet.filter((t) => t.sessionId === sessionId).map((t) => maskTag(t.code));
        return { ...base, buffet: true, state: 'dining', guests: s.guests, tags, since, orders: s.orders, sessionId };
      }
      // 平板手牌开台（第 E3 批第三步）：客人在店是用餐中；手牌结账离店了是待清台（MU21）
      if (s.kind === 'tag') {
        const tags = s.tagCode ? [maskTag(s.tagCode)] : [];
        return { ...base, buffet: false, state: s.tagHere ? 'dining' : 'dirty', guests: s.guests, tags, since, orders: s.orders, tablet: true, sessionId };
      }
      return { ...base, state: 'cashier', guests: s.guests, since };
    }
    const mine = tagged.filter((t) => t.tableKey === r.name.trim().toLowerCase());
    if (mine.length > 0) {
      const tags = [...new Map(mine.map((t) => [Number(t.visitId), maskTag(t.code)])).values()];
      return { ...base, state: 'dining', guests: mine.at(-1)!.guests, tags, since: new Date(mine[0]!.createdAt).toISOString(), orders: mine.length };
    }
    return { ...base, state: r.state === 'dirty' ? 'dirty' : 'free' };
  });
}

/** 这张桌现在开着的那一次开台（转挂账的不算，拼台时是先开的那一张）；没有为 null */
export async function openSessionAt(db: Db, tableId: number): Promise<{ id: number; kind: SessionKind; guests: number; visitId: number | null } | null> {
  const [s] = await db<{ id: number; kind: SessionKind; guests: number; visitId: number | null }[]>`
    SELECT id, kind, guests, visit_id FROM table_sessions WHERE table_id = ${tableId} AND status = 'open' AND parked_at IS NULL ORDER BY shared, id LIMIT 1`;
  return s ? { ...s, id: Number(s.id), visitId: s.visitId === null ? null : Number(s.visitId) } : null;
}

/** 平板菜单按桌显示时这张桌的出餐位置：开着的台按开台时定的种类算自助（MC12），没开的按分区现在的设置 */
export async function tablePlaceOf(db: Db, tableName: string): Promise<{ area: string; buffet: boolean }> {
  const zone = (await tableZoneOf(db, tableName)) ?? { area: '', buffet: false };
  const [t] = await db<{ id: number }[]>`SELECT id FROM dining_tables WHERE store_id = ${currentStoreId()} AND name = ${tableName} AND active`;
  const open = t ? await openSessionAt(db, Number(t.id)) : null;
  return open && open.kind !== 'regular' ? { ...zone, buffet: open.kind === 'buffet' } : zone;
}

/**
 * 桌台版本：清台与核对可能落在同一毫秒，等桌锁的操作也可能更早取到时间，只比时刻不够。以已结束的开台和换入、换出记录区分。
 * 只开台不算换客（服务员可以先开）。核对时先取版本再读当前开台，下单时持桌锁复核（#332）
 */
export async function tableRevisionOf(db: Db, tableId: number, checkedAt: string): Promise<string> {
  const [history] = await db`SELECT count(*) AS closed, max(id) AS last_closed,
    (SELECT max(id) FROM table_session_moves WHERE from_table_id = ${tableId}) AS last_move,
    (SELECT max(id) FROM table_session_moves WHERE to_table_id = ${tableId}) AS last_arrival
    FROM table_sessions WHERE table_id = ${tableId} AND closed_at IS NOT NULL`;
  return hashRequest([tableId, checkedAt, history!.closed, history!.lastClosed, history!.lastMove, history!.lastArrival]);
}

/** 这一餐的点单最晚还能在下一餐开始后多久下完（MU10：正在点的客人照旧点完这一单；与平板上没下单的菜留 3 小时一样） */
const FINISH_WINDOW_MS = 3 * 60 * 60 * 1000;

/**
 * 下单按哪一份菜单核对（MU10）：平板带了服务员选的菜单（menuId）就用它——要是本店的、启用的、管这一餐的；
 * 到了下一餐，这张桌是上一餐交给客人的（menuSince 在 3 小时内、那时这份菜单管那一餐）照旧收这一单。旧平板不带：照以前自动挑的那份
 */
export async function orderMenuId(db: Db, deps: Deps, menuId: number | undefined, menuSince: string | undefined, at: Date, fallback: () => Promise<number | null>): Promise<number> {
  if (menuId === undefined) return (await fallback()) ?? 0;
  const menu = await tabletMenuById(db, menuId);
  if (!menu.active) throw conflict('MENU_STOPPED', `「${menu.name}」刚停用了，请服务员重新选这一餐的菜单`);
  const meal = await tabletMeal(db, deps, at);
  if (meal && menu.periods.includes(meal.key)) return menu.id;
  const since = menuSince ? new Date(menuSince) : null;
  if (since && since <= at && at.getTime() - since.getTime() <= FINISH_WINDOW_MS) {
    const then = await tabletMeal(db, deps, since);
    if (then && menu.periods.includes(then.key)) return menu.id;
  }
  throw conflict('MENU_ENDED', `「${menu.name}」不管${meal ? MEAL_PERIOD_LABELS[meal.key] : '现在这个时间'}了，请服务员选这一餐的菜单`);
}
