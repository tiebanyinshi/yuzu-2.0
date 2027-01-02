// 电子菜单第 E2 批「菜单」（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 6、12 节，MU1、MU2、MU5、MU25、MU26、MU35）：
// 页面与服务端共用的类型与纯函数——
//   · 一份菜单 = 用在哪几个出餐位置、哪几个出餐时间（餐饮设置的四个餐段）的一套分类与页；
//   · 一道菜「这份菜单能卖」= SKU 表里它勾的出餐位置与菜单的位置有交集，并且勾的出餐时间与菜单的时间有交集（MU1）；
//   · 一键导入的排法（MU25）：分类照 SKU 表的先后；每类有主图的排「三菜 · 等宽」（三道一页）在前、没图的排「文字陈列」（十道一页）在后，
//     名字在平板上占两行的占两个位置；
//   · 平板现在用哪一份（E3 服务员每餐选菜单之前的过渡做法）：排在最前、启用、管现在这个餐段的那一份；没有管这一段的就用排在最前的那一份。

import { MEAL_PERIOD_KEYS, MEAL_PERIOD_LABELS, type MealPeriod, type MealPeriodKey } from './dining-meals';
import { DISH_SHEET_ROOMS } from './dish-sheet';
import { menuNameLines, tabletNameOf } from './dish-media-sheet';
import type { EmenuOrderedLine } from './emenu';

export const EMENU_MENU_MAX_NAME = 16;
export const EMENU_MENU_MAX_NAME_EN = 32;

export interface EmenuMenuAdmin {
  id: number;
  name: string;
  nameEn: string;
  /** 出餐位置：分区编号（这家店的分区；删了的读时跳过） */
  zoneIds: number[];
  /** 「其他包房」 */
  rooms: boolean;
  /** 位置全勾（以后新建的分区也算）：升级时建的「现在的菜单」 */
  allZones: boolean;
  /** 出餐时间：早 / 中 / 晚 / 宵夜，至少一个 */
  periods: MealPeriodKey[];
  sortOrder: number;
  active: boolean;
  version: number;
}

/** 菜单能勾的出餐位置：这家店在用的分区（不含叫「其他包房」的那一个）+「其他包房」一个勾（与 SKU 表的列一样） */
export interface EmenuMenuZone {
  id: number;
  name: string;
  buffet: boolean;
}

export const sortMealPeriods = (list: readonly string[]): MealPeriodKey[] => MEAL_PERIOD_KEYS.filter((k) => list.includes(k));

/** 「3楼自助 · 中、晚」：位置与时间的一句话 */
export function describeMenu(m: Pick<EmenuMenuAdmin, 'zoneIds' | 'rooms' | 'allZones' | 'periods'>, zones: readonly EmenuMenuZone[]): string {
  const places = m.allZones ? '全部位置' : [...zones.filter((z) => m.zoneIds.includes(z.id)).map((z) => z.name), ...(m.rooms ? [DISH_SHEET_ROOMS] : [])].join('、') || '没勾位置';
  const times = m.periods.length === MEAL_PERIOD_KEYS.length ? '全天' : m.periods.map((p) => MEAL_PERIOD_LABELS[p]).join('、');
  return `${places} · ${times}`;
}

/** 一道菜在 SKU 表里勾的位置与时间（行的样子，见 @shared/dish-sheet 的 DishSheetRow） */
export interface MenuFitRow {
  meals: readonly MealPeriodKey[];
  /** 勾了的出餐位置（分区名） */
  zones: readonly string[];
  rooms: boolean;
}

/** 这道菜这份菜单能不能卖（MU1）：位置有交集、时间有交集 */
export function menuSells(m: Pick<EmenuMenuAdmin, 'zoneIds' | 'rooms' | 'allZones' | 'periods'>, zones: readonly EmenuMenuZone[], row: MenuFitRow): boolean {
  if (!row.meals.some((p) => m.periods.includes(p))) return false;
  if (m.allZones) return row.zones.length > 0 || row.rooms;
  const names = new Set(zones.filter((z) => m.zoneIds.includes(z.id)).map((z) => z.name));
  return row.zones.some((z) => names.has(z)) || (m.rooms && row.rooms);
}

const inPeriod = (p: Pick<MealPeriod, 'start' | 'end'>, minute: number) => (p.start <= p.end ? minute >= p.start && minute < p.end : minute >= p.start || minute < p.end);

/** 现在是哪个餐段（不看这一段供不供餐、收不收餐费）；不在任何一段为 null */
export const mealKeyAt = (periods: readonly MealPeriod[], minute: number): MealPeriodKey | null => periods.find((p) => inPeriod(p, minute))?.key ?? null;

/** 平板现在用哪一份菜单（E3 之前）：排在最前、启用、管现在这一段的；都不管这一段的用排在最前的启用的那份；没有启用的为 null */
export function tabletMenuOf<M extends Pick<EmenuMenuAdmin, 'id' | 'periods' | 'sortOrder' | 'active'>>(menus: readonly M[], now: MealPeriodKey | null): M | null {
  const live = menus.filter((m) => m.active).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  return (now ? live.find((m) => m.periods.includes(now)) : undefined) ?? live[0] ?? null;
}

// ───────────────────────── 平板每餐选菜单、选桌页（第 E3 批，docs/EMENU_MENUS.md 第 7 节，MU10、MU12、MU19） ─────────────────────────

/**
 * 平板上「这一餐」是哪一段：在某一段里就是那一段；两段之间的空当算下一段（午餐前半小时就能把平板备好）。
 * 一段都没有的为 null。until 是这一段到几点（一天里的第几分钟）
 */
export function tabletMealAt(periods: readonly Pick<MealPeriod, 'key' | 'start' | 'end'>[], minute: number): { key: MealPeriodKey; until: number } | null {
  if (periods.length === 0) return null;
  const hit = periods.find((p) => inPeriod(p, minute));
  if (hit) return { key: hit.key, until: hit.end };
  // 往后找最近开始的一段（跨过午夜也算）
  const ahead = (p: Pick<MealPeriod, 'start'>) => (p.start - minute + 1440) % 1440;
  const next = [...periods].sort((a, b) => ahead(a) - ahead(b))[0]!;
  return { key: next.key, until: next.end };
}

/** 这一餐能选的菜单：启用、管这一餐的，按排序（只有一份时平板直接选上） */
export function tabletMenusFor<M extends Pick<EmenuMenuAdmin, 'id' | 'periods' | 'sortOrder' | 'active'>>(menus: readonly M[], meal: MealPeriodKey | null): M[] {
  if (!meal) return [];
  return menus.filter((m) => m.active && m.periods.includes(meal)).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

/**
 * 工作台预览「按时间自动」（设计师 2026-12-17）：照选桌页的口径——这一餐（两段之间算下一段）能选的菜单里排在最前的；
 * 这一餐一份都没有、或餐饮设置一段都没有的，用排在最前的启用的那份；一份启用的都没有为 null。
 * （tabletMenuOf 只认「正在某一餐里」，两餐之间退到排在最前的那份，与平板选桌页不一致，预览不用它）
 */
export function previewMenuOf<M extends Pick<EmenuMenuAdmin, 'id' | 'periods' | 'sortOrder' | 'active'>>(
  menus: readonly M[],
  periods: readonly Pick<MealPeriod, 'key' | 'start' | 'end'>[],
  minute: number,
): M | null {
  const meal = tabletMealAt(periods, minute);
  return tabletMenusFor(menus, meal?.key ?? null)[0] ?? tabletMenuOf(menus, null);
}

/** 选桌页顶上的分区：桌号的首字母（大写）；不是字母开头的归「其他」 */
export const TABLE_GROUP_OTHER = '其他';
export function tableGroupOf(name: string): string {
  const c = name.trim().charAt(0).toUpperCase();
  return /^[A-Z]$/.test(c) ? c : TABLE_GROUP_OTHER;
}

/** 有哪些分区：字母按 A–Z，「其他」排最后 */
export function tableGroups(names: readonly string[]): string[] {
  const set = new Set(names.map(tableGroupOf));
  const letters = [...set].filter((g) => g !== TABLE_GROUP_OTHER).sort();
  return set.has(TABLE_GROUP_OTHER) ? [...letters, TABLE_GROUP_OTHER] : letters;
}

/** 平板这一餐能选的菜单（GET /api/emenu/menus） */
export interface TabletMenus {
  /** 这一餐（两段之间算下一段）；餐饮设置一段都没有的为 null */
  meal: { key: MealPeriodKey; name: string; until: number } | null;
  menus: { id: number; name: string; nameEn: string }[];
}

/**
 * 选桌页上一张桌（GET /api/emenu/tables?menu=）：
 * free 空闲；dining 用餐中（平板接着点）；cashier 收银开的收费台（平板上不能点，MU24）；dirty 待清台
 */
export type TabletTableState = 'free' | 'dining' | 'cashier' | 'dirty';
export interface TabletTable {
  id: number;
  name: string;
  area: string;
  /** 首字母分区 */
  group: string;
  state: TabletTableState;
  /** 在自助位置（手牌可以不填） */
  buffet: boolean;
  /**
   * 用餐中：几位（取最近一单写的）、哪几张手牌、从几点起、下过几单。手牌只给末两位（「··61」）：完整的牌号与来访
   * 能往那张牌上记账，列表谁拿着平板都看得到（#615 安全审查 P1），要接着点走 resume（服务员输点单密码）
   */
  guests: number | null;
  tags: string[];
  since: string | null;
  orders: number;
  /** 平板手牌开的台（第 E3 批第三步）：选桌页能改人数、换手牌、清台 */
  tablet?: boolean;
  /**
   * 选桌页能清台的那次开台（平板手牌开的台；自助桌不管谁开的，店主 2026-12-16 MU41）：清台带着它（换了一拨客人的拒绝）。
   * 收银开的收费台、按手牌单认出来的用餐中没有
   */
  sessionId?: number;
}
export interface TabletTables {
  /** 按菜单列的（?menu=，升级时还开着的旧页面）：哪一份 */
  menuId?: number;
  /** 按位置列的（?zone=，店主 2027-01-02 起的选桌页）：哪个位置 */
  zone?: { id: number; name: string; buffet: boolean };
  tables: TabletTable[];
}

// ───────────────────────── 平板免密选区（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2 节） ─────────────────────────

/** 选区域（GET /api/emenu/zones）：启用、有桌的出餐位置（包房不在这里），各带这一餐能用的菜单 */
export interface TabletZone {
  id: number;
  name: string;
  /** 自助位置：酒水另收费、别的菜 ¥0 */
  buffet: boolean;
  /** 能点的桌几张 */
  tables: number;
  /** 这一餐这个位置能用的菜单：一份直接用，几份让服务员选，一份都没有的点不进去 */
  menus: TabletMenus['menus'];
}
export interface TabletZones {
  /** 这一餐（两段之间算下一段）；餐饮设置一段都没有的为 null */
  meal: TabletMenus['meal'];
  zones: TabletZone[];
}

/**
 * 填好手牌以后的核对（GET /api/emenu/guest/verify?tag=&tableId=）：只读，不开台。只回「在店、是哪张、这张桌能用」，
 * 不带消费（平板在客人手上，谁都能试手牌号，MX5）
 */
export interface TabletSeatCheck {
  visitId: number;
  tagCode: string;
  tableId: number;
  tableName: string;
  buffet: boolean;
  /** 这张桌现在开着（人数照它记的）；没开的下单那一刻才开（MX3） */
  open: boolean;
  /** 开着的这张桌记的人数；没开的为 null */
  guests: number | null;
  /** 核对的这一刻（门店系统的钟）与桌台版本：下单时原样带回（seenAt、tableRevision），这之后清过台、换过台的不记 */
  checkedAt: string;
  tableRevision: string;
}

/** 已下单（POST /api/emenu/ordered、resume 里带的那一份）：输过点单密码才给（MX5） */
export interface TabletOrdered {
  /** 门店系统给的这一刻（「截至 18:30」） */
  at: string;
  /** 自助桌：这次开台点的自助菜品（都是 ¥0）；收费区的桌为 null */
  table: { name: string; lines: EmenuOrderedLine[] } | null;
  /** 记在这张手牌上的餐饮（别处点的也在，DC11）：照价与要付的 */
  tag: { visitId: number; tagCode: string; lines: EmenuOrderedLine[]; total: number; due: number };
}

/** 选桌页点了用餐中的桌（POST /api/emenu/tables/:id/resume，服务员输点单密码）：接着给哪张手牌点 */
export interface TabletResume {
  tableName: string;
  buffet: boolean;
  guests: number | null;
  /** 这次开台点过单、还在店的手牌（自助桌可能有几张，也可能还没记过，空着的接着填手牌）；各带已下单 */
  tags: { visitId: number; code: string; ordered?: TabletOrdered }[];
  /** 核对的这一刻与桌台版本：和填手牌核对给的一样，下单时原样带回 */
  checkedAt: string;
  tableRevision: string;
}

/** 平板开台（POST /api/emenu/tables/:id/open，第 E3 批第三步）：开好的这次台；收费区的桌连着手牌，自助餐区的没有 */
export interface TabletOpened {
  sessionId: number;
  tableName: string;
  guests: number;
  buffet: boolean;
  tag: { visitId: number; code: string } | null;
}

/** 手牌在选桌页上只露末两位 */
export const maskTag = (code: string) => `··${code.slice(-2)}`;

// ───────────────────────── 一键导入、补进的排法（MU25） ─────────────────────────

export const IMAGE_PAGE_LAYOUT = 'trio_row' as const;
export const TEXT_PAGE_LAYOUT = 'list_text' as const;
export const IMAGE_PAGE_SLOTS = 3;
export const TEXT_PAGE_SLOTS = 10;
/** 文字陈列一列 5 行：两行的名字不从一列的最后一行起（免得第二行跑到下一列） */
export const TEXT_COLUMN_ROWS = 5;

/** 名字在平板上占几行（文字陈列按中文名算；最多两行，再长的照两行排，进「要处理」提醒写短名） */
export const textRowsOf = (d: { name: string; menuName: string }): 1 | 2 => (menuNameLines(tabletNameOf(d.name, d.menuName)) >= 2 ? 2 : 1);

export interface PlacedDish {
  dishId: number;
  /** 有主图（排图文页） */
  image: boolean;
  rows: 1 | 2;
}

/** 排成页：有图的三道一页「三菜 · 等宽」在前，没图的「文字陈列」在后（两行的名字占两个位置，后一个位置空着） */
export function layOutPages(dishes: readonly PlacedDish[]): { layout: typeof IMAGE_PAGE_LAYOUT | typeof TEXT_PAGE_LAYOUT; dishIds: (number | null)[] }[] {
  const pages: { layout: typeof IMAGE_PAGE_LAYOUT | typeof TEXT_PAGE_LAYOUT; dishIds: (number | null)[] }[] = [];
  const withImage = dishes.filter((d) => d.image);
  for (let i = 0; i < withImage.length; i += IMAGE_PAGE_SLOTS) pages.push({ layout: IMAGE_PAGE_LAYOUT, dishIds: withImage.slice(i, i + IMAGE_PAGE_SLOTS).map((d) => d.dishId) });
  let cur: (number | null)[] = [];
  const flush = () => {
    while (cur.length && cur.at(-1) === null) cur.pop();
    if (cur.length) pages.push({ layout: TEXT_PAGE_LAYOUT, dishIds: cur });
    cur = [];
  };
  for (const d of dishes.filter((x) => !x.image)) {
    if (d.rows === 2) {
      // 不从一列的最后一行起：空一格挪到下一列（或下一页）
      if (cur.length % TEXT_COLUMN_ROWS === TEXT_COLUMN_ROWS - 1) cur.push(null);
      if (cur.length + 2 > TEXT_PAGE_SLOTS) flush();
      cur.push(d.dishId, null);
    } else {
      if (cur.length + 1 > TEXT_PAGE_SLOTS) flush();
      cur.push(d.dishId);
    }
    if (cur.length >= TEXT_PAGE_SLOTS) flush();
  }
  flush();
  return pages;
}

// ───────────────────────── 待上平板、要处理（MU5、MU26） ─────────────────────────

/** SKU 表里这份菜单能卖、还没在这份菜单任何一页上的菜 */
export interface MenuPendingDish {
  itemId: number;
  name: string;
  /** SKU 表的分类（补进去接到同名分类后面，没有就照它建） */
  group: string;
  image: boolean;
  /** 英文还缺的（不空的不能补进，灰着写「缺英文：去补」，MU13） */
  englishGaps: string[];
}

export type MenuTodoKind = 'english' | 'swap' | 'long' | 'unsellable' | 'legacy';

export interface MenuTodo {
  kind: MenuTodoKind;
  itemId: number | null;
  /** 菜名或分类名 */
  name: string;
  /** 给人看的一句：「缺英文名、介绍英文」「有图了，还在文字页」 */
  detail: string;
  /** legacy：以前按价目表「板块·分类」建的分类编号（设计师确认后停用） */
  categoryId?: number;
}

export const MENU_TODO_LABELS: Record<MenuTodoKind, string> = {
  english: '英文不齐（平板英文模式下缺的那项不显示）',
  swap: '有图了，还在文字页',
  long: '名字两行放不下',
  unsellable: 'SKU 表改了，这份菜单哪里都不能卖（平板上已不显示）',
  legacy: '以前「待上平板」按价目表建的「板块·分类」',
};

export interface MenuWork {
  menuId: number;
  /** 一键导入能导的（英文齐的，MU13）与英文不齐、导不进的道数（只在空菜单上有意义） */
  importable: number;
  blocked: number;
  pending: MenuPendingDish[];
  todos: MenuTodo[];
}

/** 以前按价目表「板块·分类」建的分类名（「午餐·面食」），MU35：不自动删，标出来让设计师确认 */
export const isLegacySectionCategory = (name: string): boolean => /^(早餐|午餐|晚餐|夜宵|水吧|果吧|零点)·/.test(name);
