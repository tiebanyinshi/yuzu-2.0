// 工作台「预览」的条件（设计师 2026-12-17，docs/EMENU_STUDIO_1217.md）：看哪份菜单、门店的几点、菜怎么显示、语言与字号。
// 条件写在预览链接上（/emenu?studio=<码>&menu=…&at=…），预览码只管那一刻的草稿：改条件不用重新生成码，电脑上、真平板上看到的一样。
// 页面与服务端共用。

import type { EmenuMenu, EmenuSpecView } from '../emenu';
import { previewMenuOf } from '../emenu-menus';
import type { StudioMenuList } from './api';

/** 菜怎么显示：all 全部能点（看完成稿）；live 照选的时间（出餐时间、水吧果吧供应时间按选的钟点，沽清、下架照现在的） */
export type StudioPreviewDishes = 'all' | 'live';

export interface StudioPreviewView {
  /** 看哪份菜单；null：按时间自动（平板这一餐会用的那份） */
  menu: number | null;
  /** 门店的钟点（一天里第几分钟，门店时区）；null：现在 */
  at: number | null;
  dishes: StudioPreviewDishes;
  /** 语言、字号档：跟工作台画布顶上的「中/EN」「原样/放大」；没写的照后台「电子菜单 → 设置」 */
  lang: 'zh' | 'en' | null;
  size: 'design' | 'big' | null;
}

/** 一天里第几分钟 → 「07:05」 */
export const studioClockText = (minute: number): string => `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** 「7:05」「07:05」→ 一天里第几分钟；不是钟点的为 null */
export function parseStudioClock(text: string | null | undefined): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((text ?? '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** 从预览链接读条件：认不出的一项按默认（不报错，链接是人抄的、扫的） */
export function readStudioPreviewView(search: URLSearchParams): StudioPreviewView {
  const menu = Number(search.get('menu'));
  const lang = search.get('lang');
  const size = search.get('size');
  return {
    menu: Number.isInteger(menu) && menu > 0 ? menu : null,
    at: parseStudioClock(search.get('at')),
    dishes: search.get('dishes') === 'live' ? 'live' : 'all',
    lang: lang === 'zh' || lang === 'en' ? lang : null,
    size: size === 'design' || size === 'big' ? size : null,
  };
}

/** 查询串里的钟点照写「17:30」（冒号在查询串里不用转义），链接、二维码人看得懂 */
const query = (q: URLSearchParams) => q.toString().replace(/%3A/g, ':');

/** 条件 → 链接上的查询串（不含 studio=<码>；默认的几项不写） */
function studioPreviewParams(view: StudioPreviewView): URLSearchParams {
  const q = new URLSearchParams();
  if (view.menu !== null) q.set('menu', String(view.menu));
  if (view.at !== null) q.set('at', studioClockText(view.at));
  if (view.dishes === 'live') q.set('dishes', 'live');
  if (view.lang) q.set('lang', view.lang);
  if (view.size) q.set('size', view.size);
  return q;
}

/** 预览页（平板菜单）的地址：/emenu?studio=<码>&… */
export function studioPreviewPath(code: string, view: StudioPreviewView): string {
  const rest = query(studioPreviewParams(view));
  return `/emenu?studio=${encodeURIComponent(code)}${rest ? `&${rest}` : ''}`;
}

/** 预览页取菜单的地址：/api/studio/preview/<码>/menu?…（菜单、时间、菜品三项；语言、字号只在页面上用） */
export function studioPreviewMenuPath(code: string, view: StudioPreviewView): string {
  const q = new URLSearchParams();
  if (view.menu !== null) q.set('menu', String(view.menu));
  if (view.at !== null) q.set('at', studioClockText(view.at));
  q.set('dishes', view.dishes);
  return `/api/studio/preview/${encodeURIComponent(code)}/menu?${query(q)}`;
}

/**
 * 「按时间自动」在这个钟点会用哪份：与选桌页同一个口径（两餐之间算下一餐）。列表按「启用的在前、排序」来，序号就是排序；
 * 列表没带每份菜单管哪几餐（旧服务端）时为 null
 */
export function studioPreviewAutoMenu(list: StudioMenuList | null | undefined, minute: number): { id: number; name: string } | null {
  if (!list || !list.menus.every((m) => m.periods)) return null;
  const menus = list.menus.map((m, i) => ({ id: m.id, name: m.name, active: m.active, periods: m.periods!, sortOrder: i }));
  const hit = previewMenuOf(menus, list.meals ?? [], minute);
  return hit ? { id: hit.id, name: hit.name } : null;
}

/** 预览的「时间」是哪一项：现在、某一餐（正好是那一餐开始的时刻）、自定义钟点 */
export type StudioPreviewTime = 'now' | 'custom' | `meal:${string}`;
export function studioPreviewTimeOf(at: number | null, meals: StudioMenuList['meals']): StudioPreviewTime {
  if (at === null) return 'now';
  const meal = (meals ?? []).find((p) => p.start === at);
  return meal ? `meal:${meal.key}` : 'custom';
}

const orderable = (s: EmenuSpecView): EmenuSpecView => {
  const { opensAt: _opensAt, ...rest } = s;
  const options = rest.options
    ? {
        ...rest.options,
        addons: rest.options.addons.map((a) => ({ ...a, state: 'ok' as const, remaining: null })),
        ...(rest.options.swaps ? { swaps: rest.options.swaps.map((p) => ({ ...p, state: 'ok' as const, choices: p.choices.map((c) => ({ ...c, state: 'ok' as const })) })) } : {}),
      }
    : undefined;
  return { ...rest, state: 'ok', remaining: null, ...(options ? { options } : {}) };
};

/**
 * 「全部能点」：页上排的每道菜（连同做法加料、套餐可换的）都按能点、不限量画——看完成稿用。
 * 只在工作台预览里用；预览里照旧不能下单
 */
export function allOrderableMenu(menu: EmenuMenu): EmenuMenu {
  return {
    ...menu,
    categories: menu.categories.map((c) => ({
      ...c,
      open: true,
      pages: c.pages.map((p) => ({ ...p, dishes: p.dishes.map((d) => (d ? { ...d, specs: d.specs.map(orderable) } : null)) })),
    })),
  };
}
