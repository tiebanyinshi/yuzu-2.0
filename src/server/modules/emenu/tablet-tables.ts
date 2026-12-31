// 电子菜单第 E3 批（docs/EMENU_MENUS.md 第 7 节，MU10、MU11、MU12、MU19、MU24）：平板每餐选菜单、选桌页。只读、不加锁。
//   · 这一餐能选哪几份菜单：启用、管这一餐的（两段之间算下一段）；
//   · 选桌页：这份菜单所在位置的桌（散台、自助桌；包房不在这里），每张桌空闲 / 用餐中 / 收银开的台 / 待清台。
//     用餐中按两样认：平板开的自助桌（table_sessions，kind = buffet）、手牌在这张桌下过单且客人还在店（emenu_orders + visits）。
//     收银开的收费台（kind = regular 的开台）平板上不能点（MU24）；手牌开台记到桌上在下一步（第 E3 批后半，要迁移）。

import { minuteOfDay } from '@shared/business-date';
import { MEAL_PERIOD_LABELS } from '@shared/dining-meals';
import { maskTag, tableGroupOf, tabletMealAt, tabletMenusFor, type TabletMenus, type TabletResume, type TabletTable, type TabletTables } from '@shared/emenu-menus';
import type { Db } from '../../db';
import type { Deps } from '../../lib/context';
import { conflict, notFound } from '../../lib/errors';
import { currentStoreId, DEFAULT_STORE_ID } from '../../lib/store-context';
import { loadDiningRules } from '../dining';
import { activeBuffetAreas } from '../buffet-tables';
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

/** 选桌页：这份菜单所在位置的桌与状态 */
export async function tabletTables(db: Db, menuId: number): Promise<TabletTables> {
  const menu = await tabletMenuById(db, menuId);
  // 出餐位置（与 menus.ts 的 menuZones 同一句；不引它：menus.ts 引菜品表、菜品表又引 core.ts，会转一圈）
  const zones = await db<{ id: number; name: string }[]>`
    SELECT id, name FROM dining_zones WHERE store_id = ${currentStoreId()} AND active AND name <> ${DISH_SHEET_ROOMS} ORDER BY sort_order, id`;
  const areas = (menu.allZones ? zones : zones.filter((z) => menu.zoneIds.includes(z.id))).map((z) => z.name);
  const buffet = new Set(await activeBuffetAreas(db));
  const store = currentStoreId();
  const rows = await db<TableRow[]>`
    SELECT id, name, area, state FROM dining_tables
     WHERE store_id = ${store} AND active AND deleted_at IS NULL AND room_type_id IS NULL AND state <> 'maintenance' AND area = ANY(${areas}::text[])
     ORDER BY sort_order, id`;
  if (rows.length === 0) return { menuId, tables: [] };
  const ids = rows.map((r) => Number(r.id));
  const sessions = await db<SessionRow[]>`
    SELECT s.id, s.table_id, s.kind, s.guests, s.opened_at, h.code AS tag_code, (v.status = 'open') AS tag_here,
           CASE WHEN s.kind = 'tag'
                THEN (SELECT count(*)::int FROM emenu_orders o WHERE o.visit_id = s.visit_id AND o.created_at >= s.opened_at)
                ELSE (SELECT count(*)::int FROM emenu_orders o WHERE o.table_session_id = s.id) END AS orders
      FROM table_sessions s
      LEFT JOIN visits v ON v.id = s.visit_id
      LEFT JOIN hand_tags h ON h.id = v.tag_id
     WHERE s.store_id = ${store} AND s.status = 'open' AND s.parked_at IS NULL AND s.table_id = ANY(${ids}::bigint[])
     ORDER BY s.shared, s.id`;
  const tagged = await taggedOrders(db);
  const tables = await tableRows(db, rows, buffet, tagged, sessions);
  return { menuId, tables };
}

type TableRow = { id: number; name: string; area: string; state: string };
type TaggedRow = { tableKey: string; visitId: number; code: string; guests: number; createdAt: string };
type SessionRow = { id: number; tableId: number; kind: string; guests: number; openedAt: string; orders: number; tagCode: string | null; tagHere: boolean | null };

/**
 * 手牌在这张桌下过单、客人还在店（12 小时内的单；桌名照下单时写的，不分大小写与首尾空格）。
 * 下单以后这张桌清过台（有开台撤了或结了）的不算：那是上一拨客人的单。不然清了台、客人回去泡澡还在店，
 * 这张桌又认回「用餐中」，下一拨客人开不了（店主 2026-12-15「清台不方便」）。
 * 下单以后这张手牌的开台从这张桌转走了的也不算：客人在新桌上，旧桌空出来了（试营业前排查，2026-12-31）
 */
async function taggedOrders(db: Db): Promise<TaggedRow[]> {
  const store = currentStoreId();
  return db<TaggedRow[]>`
    SELECT lower(btrim(o.table_name)) AS table_key, o.visit_id, h.code, o.guests, o.created_at
      FROM emenu_orders o
      JOIN visits v ON v.id = o.visit_id AND v.status = 'open'
      JOIN hand_tags h ON h.id = v.tag_id
     WHERE o.store_id = ${store} AND o.visit_id IS NOT NULL AND o.created_at > now() - interval '12 hours'
       AND NOT EXISTS (
         SELECT 1 FROM table_sessions s JOIN dining_tables d ON d.id = s.table_id
          WHERE d.store_id = ${store} AND lower(btrim(d.name)) = lower(btrim(o.table_name)) AND s.status <> 'open' AND s.closed_at >= o.created_at)
       AND NOT EXISTS (
         SELECT 1 FROM table_session_moves mv JOIN table_sessions s ON s.id = mv.session_id JOIN dining_tables d ON d.id = mv.from_table_id
          WHERE s.visit_id = o.visit_id AND s.kind = 'tag' AND lower(btrim(d.name)) = lower(btrim(o.table_name)) AND mv.created_at >= o.created_at)
     ORDER BY o.created_at, o.id`;
}

async function tableRows(_db: Db, rows: TableRow[], buffet: Set<string>, tagged: TaggedRow[], sessions: SessionRow[]): Promise<TabletTable[]> {
  return rows.map((r): TabletTable => {
    const id = Number(r.id);
    const base = { id, name: r.name, area: r.area, group: tableGroupOf(r.name), buffet: buffet.has(r.area), guests: null, tags: [], since: null, orders: 0 };
    const s = sessions.find((x) => Number(x.tableId) === id);
    if (s) {
      const since = new Date(s.openedAt).toISOString();
      // 自助桌（平板或收银开的）：选桌页也能清台（MU41），带着这次开台的编号
      if (s.kind === 'buffet') return { ...base, state: 'dining', guests: s.guests, since, orders: s.orders, sessionId: Number(s.id) };
      // 平板手牌开台（第 E3 批第三步）：客人在店是用餐中；手牌结账离店了是待清台（MU21）
      if (s.kind === 'tag') {
        const tags = s.tagCode ? [maskTag(s.tagCode)] : [];
        return { ...base, state: s.tagHere ? 'dining' : 'dirty', guests: s.guests, tags, since, orders: s.orders, tablet: true, sessionId: Number(s.id) };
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

/**
 * 选桌页点了用餐中的桌（MU7）：服务员输点单密码（不管后台开没开「点单密码」，MU10「服务员输点单密码解锁」），
 * 门店系统才给这张桌的手牌与来访——平板拿着它接着往那张牌上点（#615 安全审查 P1：列表不给）
 */
export async function tabletResume(db: Db, tableId: number): Promise<TabletResume> {
  const [t] = await db<TableRow[]>`
    SELECT id, name, area, state FROM dining_tables WHERE id = ${tableId} AND store_id = ${currentStoreId()} AND active AND deleted_at IS NULL AND room_type_id IS NULL`;
  if (!t) throw notFound('这张桌不存在，请刷新选桌页');
  const buffet = (await activeBuffetAreas(db)).includes(t.area);
  const key = t.name.trim().toLowerCase();
  const mine = (await taggedOrders(db)).filter((x) => x.tableKey === key);
  const [s] = await db<{ kind: string; guests: number; visitId: number | null; code: string | null; here: boolean | null }[]>`
    SELECT s.kind, s.guests, s.visit_id, h.code, (v.status = 'open') AS here
      FROM table_sessions s LEFT JOIN visits v ON v.id = s.visit_id LEFT JOIN hand_tags h ON h.id = v.tag_id
     WHERE s.table_id = ${tableId} AND s.status = 'open' AND s.parked_at IS NULL ORDER BY s.shared, s.id LIMIT 1`;
  // 平板手牌开台：就是开台时连上的那张手牌（离店了是待清台，不能接着点）
  if (s && s.kind === 'tag') {
    if (!s.here) throw conflict('TABLE_NOT_DINING', `桌 ${t.name} 的客人已经结账离店：请清台后再开台`);
    return { tableName: t.name, buffet: false, guests: s.guests, tags: [{ visitId: Number(s.visitId), code: s.code! }] };
  }
  if (s && s.kind !== 'buffet') throw conflict('TABLE_CASHIER_OPENED', `桌 ${t.name} 是收银开的收费台，平板上不能点：请在点单页点`);
  const tags = [...new Map(mine.map((x) => [Number(x.visitId), { visitId: Number(x.visitId), code: x.code }])).values()];
  if (!s && tags.length === 0) throw conflict('TABLE_NOT_DINING', `桌 ${t.name} 现在没有客人在用餐：请点空桌交给客人`);
  return { tableName: t.name, buffet, guests: s ? s.guests : (mine.at(-1)?.guests ?? null), tags };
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
