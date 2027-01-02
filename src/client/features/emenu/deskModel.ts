// 平板选桌页的判断（不碰页面、不发请求，tests/emenu-desk-model.test.ts 逐条核对）：
// 先选哪个区域、这一餐用哪份菜单、一张桌点了做什么、拒绝的话写在哪一格、数字键盘怎么按。

import { MEAL_PERIOD_LABELS, type MealPeriodKey } from '@shared/dining-meals';
import type { TabletResume, TabletTable, TabletZone, TabletZones } from '@shared/emenu-menus';
import type { DeskState, TableSession } from './store';

export type DeskMenu = TabletZone['menus'][number];

// ───────────────────────── 选区域、选菜单 ─────────────────────────

/** 这个区域为什么点不进去；能点的为 null */
export function zoneBlocked(zone: TabletZone, meal: TabletZones['meal']): string | null {
  if (zone.tables === 0) return '还没有能点的桌';
  if (zone.menus.length === 0) return `${meal?.name ?? '现在'}没有能用的菜单`;
  return null;
}

/** 上次选的排最前，别的照门店系统给的先后 */
export const sortZones = (zones: readonly TabletZone[], lastId: number | null): TabletZone[] => [...zones.filter((z) => z.id === lastId), ...zones.filter((z) => z.id !== lastId)];

export type DeskView =
  | { view: 'zones' }
  /** ended：上一餐过了要重新选时写的那句（「午餐已结束」）；current：正在用的那份（点「换菜单」进来的） */
  | { view: 'menus'; zone: TabletZone; ended: string | null; current: number | null }
  | { view: 'tables'; zone: TabletZone; menu: DeskMenu };

/**
 * 现在该看哪一屏。zoneId 是这次进来选了哪个区域（没选为 null）；asking 是点了「换菜单」。
 * 一分钟重取一次，到了下一餐这里自己换：只有一份的直接配上，几份的重新问，一份都没有的写明
 */
export function deskView({ zones, meal }: TabletZones, zoneId: number | null, picks: DeskState['picks'], asking: boolean): DeskView {
  // 只有一个区域、它又能点：不让人多点一下
  const only = zones.length === 1 && !zoneBlocked(zones[0]!, meal) ? zones[0]! : null;
  const zone = zones.find((z) => z.id === zoneId && z.tables > 0) ?? only;
  if (!zone) return { view: 'zones' };
  if (zone.menus.length === 1) return { view: 'tables', zone, menu: zone.menus[0]! };
  const pick = picks[String(zone.id)];
  const same = pick !== undefined && pick.meal === meal?.key;
  const menu = same ? zone.menus.find((m) => m.id === pick.menuId) : undefined;
  if (menu && !asking) return { view: 'tables', zone, menu };
  const old = pick && !same ? MEAL_PERIOD_LABELS[pick.meal as MealPeriodKey] : undefined;
  return { view: 'menus', zone, ended: old ? `${old}已结束` : null, current: menu?.id ?? null };
}

// ───────────────────────── 桌 ─────────────────────────

/**
 * 点一张桌做什么：空桌填手牌和人数；用餐中的列能做的事；待清台的直接问清台；off 点不了。
 * 点了顶上的「清台」以后只认能清的桌（门店系统给了这次开台编号的）
 */
export function tableTap(t: Pick<TabletTable, 'state' | 'sessionId'>, clearing: boolean): 'seat' | 'actions' | 'clear' | 'off' {
  const clearable = t.sessionId !== undefined;
  if (clearing) return clearable && t.state !== 'free' ? 'clear' : 'off';
  if (t.state === 'free') return 'seat';
  if (t.state === 'dining') return 'actions';
  return t.state === 'dirty' && clearable ? 'clear' : 'off';
}

/** 点不了的桌写去哪办（清台模式里点不了的不写） */
export const offHint = (t: Pick<TabletTable, 'state'>): string => (t.state === 'cashier' ? '请在点单页点' : t.state === 'dirty' ? '在收银桌台页清台' : '');

/** 用餐中的桌能做的事。换手牌只在平板开的收费桌、这次开台还没下过单时有：下过单的菜已经记在原来那张手牌上 */
export const tableActions = (t: Pick<TabletTable, 'sessionId' | 'tablet' | 'buffet' | 'orders'>) => ({
  guests: t.sessionId !== undefined,
  tag: t.sessionId !== undefined && !!t.tablet && !t.buffet && t.orders === 0,
  clear: t.sessionId !== undefined,
});

/** 开着的桌人数照桌上记的，不让在手牌那一步改；没开的为 null，要填 */
export const fixedGuests = (t: Pick<TabletTable, 'sessionId' | 'guests'>): number | null => (t.sessionId !== undefined ? t.guests : null);

/** 坐了多久（nowMs 用门店系统的钟） */
export function sinceText(iso: string | null, nowMs: number): string {
  if (!iso) return '';
  const min = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 60_000));
  return min < 60 ? `${min} 分钟` : `${Math.floor(min / 60)} 小时 ${min % 60} 分`;
}

/** 卡片第二行：··60 · 3 位 · 45 分钟 · 2 单 */
export const diningText = (t: Pick<TabletTable, 'tags' | 'guests' | 'since' | 'orders'>, nowMs: number): string =>
  [t.tags.join('、'), t.guests ? `${t.guests} 位` : '', sinceText(t.since, nowMs), t.orders ? `${t.orders} 单` : ''].filter(Boolean).join(' · ');

/** 员工密码直进带出来的这一次点餐，和填手牌核对过的一样（tableInfo.ts 的 sessionOf） */
export const sessionOfResume = (table: Pick<TabletTable, 'id'>, info: TabletResume, tag: TabletResume['tags'][number], zone: string): TableSession => ({
  visitId: tag.visitId,
  tagCode: tag.code,
  tableId: table.id,
  tableName: info.tableName,
  buffet: info.buffet,
  zone,
  guests: info.guests ?? 1,
  tableOpen: true,
  seenAt: info.checkedAt,
  tableRevision: info.tableRevision,
});

// ───────────────────────── 拒绝了写在哪 ─────────────────────────

/** 桌变了、手牌已经下过单换不了、上一次没回话的刚确认：这个弹窗接着填也没用，关掉、刷新、写在选桌页上 */
const CLOSES = new Set(['TAG_LOCKED', 'SETTLED']);
const ABOUT_TAG = new Set(['VISIT_CLOSED', 'BILL_LOCKED']);

/** 门店系统的拒绝写在哪：密码那一格、手牌那一格、选桌页上（关掉弹窗），别的写在弹窗里 */
export function errorPlace(code: string): 'pin' | 'tag' | 'table' | 'form' {
  if (code.startsWith('PIN_')) return 'pin';
  if (CLOSES.has(code) || code.startsWith('TABLE_')) return 'table';
  return code.startsWith('TAG_') || ABOUT_TAG.has(code) ? 'tag' : 'form';
}

// ───────────────────────── 数字键盘 ─────────────────────────

export type PadKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'clear' | 'back';

/** 按一下以后这一格是什么。replace：快捷键填好的、刚点进来的人数，第一个数字盖掉原来的，不接在后面（3 位改 12 位不会变成 31） */
export function pressPad(value: string, key: PadKey, max: number, replace = false): string {
  if (key === 'clear') return '';
  if (key === 'back') return value.slice(0, -1);
  return (replace ? key : value + key).slice(0, max);
}
