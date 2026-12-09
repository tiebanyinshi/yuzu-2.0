/**
 * 前端线各页的地址（docs/FRONTLINE.md 第 5 节；新老页面合并：docs/FRONTLINE_MERGE.md）。
 *
 * 每页一格登记，两张路径表、「只留图标」名单都由它推导。换页的 PR 只改一格：
 *   · 前台、技师这几页：switched 改成 true——新版占原地址，/crm/new/* 跳回原地址；
 *   · 餐饮几页：改 diningTabs.ts 里那个页签的 impl。
 * 店主 2026-12-03（QM9、QM10）：旧版不留了，换上去就删。8.3.25 收掉了「原地址-old」那一套（oldPerm、oldDeleted、resumeOnNew、
 * 侧栏对 -old 的拦截）：-old 地址只剩 App.tsx 里一条规则——去掉 -old 跳回原地址，查询参数照带（oldAddressTarget）；
 * 「结果待确认」横幅去原地址（换了的就是新版）。
 * 新版页面里互相跳转、转回旧版处理，都从这里取地址，不在页面里另写。
 */
import { DINING_TABS, diningTabPath, type DiningTab, type DiningTabKey } from '../dining/diningTabs';

export type FrontlineKey =
  | 'frontdesk'
  | 'cashier'
  | 'order'
  | 'rooms'
  | 'clockroom'
  | 'leisure'
  | 'soldout'
  | 'complaints'
  | 'mealgate'
  | 'tables'
  | 'tablet'
  | 'kitchen'
  | 'locker'
  | 'pool'
  | 'screens'
  | 'bar';

/** 前台、技师这几页：合并（店主 2026-12-02，QM1） */
export interface MergePage {
  readonly kind: 'merge';
  readonly newAt: string;
  readonly orig: string;
  /** 新版换到原地址了没有（换了的旧版都删了，QM9）；没换的原地址照旧是旧版 */
  readonly switched: boolean;
}
/** 餐饮几页：换没换看 diningTabs.ts */
export interface DiningPageEntry {
  readonly kind: 'dining';
  readonly newAt: string;
  readonly tab: DiningTabKey;
}
/** 新版另开页签（吧台 D1、平板上菜 D2）：legacy 是「回旧版」去哪，可以跟着另一页走 */
export interface StayPage {
  readonly kind: 'stay';
  readonly newAt: string;
  readonly legacy: string | { readonly sameAs: FrontlineKey };
  /** 新版搬进了餐饮的这个页签（生来就是新版、没有 -old）：新版在 /crm/dining/<页签>，/crm/new/* 跳过去 */
  readonly inTab?: DiningTabKey;
}
/** 大屏的三块屏（上钟播报、上钟轮播、对客导览），各占旧版一页的原地址 */
export type ScreenKey = 'call' | 'rest' | 'guide';
/**
 * 大屏：旧版上钟播报、上钟轮播、对客导览三页合成的一页。店主 2026-12-04（QM15，改 QM1「不合并」）：也换，8.3.55 换过去、旧版删了——
 * 每块屏占旧版那一页的原地址，选哪块屏看地址（页面里换屏地址跟着换）；/crm/new/screens 跳到这台电脑上次看的那块
 */
export interface ScreensPageEntry {
  readonly kind: 'screens';
  readonly newAt: string;
  readonly orig: Readonly<Record<ScreenKey, string>>;
}
export type FrontlinePage = MergePage | DiningPageEntry | StayPage | ScreensPageEntry;
export type MergeKey = 'frontdesk' | 'cashier' | 'rooms' | 'clockroom' | 'leisure' | 'complaints' | 'locker' | 'pool';

export const MERGE_PAGES: Readonly<Record<MergeKey, MergePage>> = {
  // 8.3.21 换过去（补齐的见 FRONTLINE_MERGE.md 第 3 节「发卡台」「收银台」；两页一起换：发卡台去掉的由收银台做）；8.3.23 旧版删了（QM9）
  frontdesk: { kind: 'merge', newAt: '/crm/new/frontdesk', orig: '/crm/frontdesk', switched: true },
  cashier: { kind: 'merge', newAt: '/crm/new/cashier', orig: '/crm/cashier', switched: true },
  // 8.3.23 换过去、旧版删了（店主 2026-12-03 QM9、QM10；新版不做的见 docs/FRONTLINE_ROOMS.md 第 6 节）。
  // 新版认得横幅带来的房间、使用单、房间动作、房态点单（第 2.10 节 R-12）
  rooms: { kind: 'merge', newAt: '/crm/new/rooms', orig: '/crm/room-center', switched: true },
  // 钟房与房态一起换（派钟、上下钟、加钟在新版房态里，FRONTLINE_MERGE.md 第 2 节），8.3.23 换过去、旧版删了（QM9、QM10）；
  // 新版认得横幅带来的技师「结果待确认」（停牌、复牌、休假、调排位，?resume=technician_state&t=）
  clockroom: { kind: 'merge', newAt: '/crm/new/clockroom', orig: '/crm/clockroom', switched: true },
  // 8.3.19 换过去（补齐的见 FRONTLINE_MERGE.md 第 3 节「休闲娱乐」「泡池」）；8.3.23 旧版删了（QM9）
  leisure: { kind: 'merge', newAt: '/crm/new/leisure', orig: '/crm/leisure', switched: true },
  // 8.3.18 换过去（店主 2026-12-02：这两页不用补，QM2）；8.3.23 旧版删了（QM9）
  complaints: { kind: 'merge', newAt: '/crm/new/complaints', orig: '/crm/complaints', switched: true },
  // 8.3.36（I10）起柜况并进发卡台的「柜况」页签：原地址照登记（-old、/crm/new/lockers 都先到这里），再跳到 LOCKER_TAB_PATH
  locker: { kind: 'merge', newAt: '/crm/new/lockers', orig: '/crm/lockers', switched: true },
  pool: { kind: 'merge', newAt: '/crm/new/pool', orig: '/crm/pool', switched: true },
};

/** 第二份文档需求 3（店主 2026-12-09）：休闲娱乐的房间（轰趴房、电竞房……按房态看），与「康美养生」（/crm/room-center）同一个页面、只看休闲娱乐部门 */
export const LEISURE_ROOMS_PATH = '/crm/leisure/rooms';

export const FRONTLINE_PAGES: Readonly<Record<FrontlineKey, FrontlinePage>> = {
  ...MERGE_PAGES,
  order: { kind: 'dining', newAt: '/crm/new/order', tab: 'order' },
  soldout: { kind: 'dining', newAt: '/crm/new/soldout', tab: 'limits' },
  mealgate: { kind: 'dining', newAt: '/crm/new/mealgate', tab: 'entry' },
  tables: { kind: 'dining', newAt: '/crm/new/tables', tab: 'tables' },
  kitchen: { kind: 'dining', newAt: '/crm/new/kitchen', tab: 'kitchen' },
  // 平板点餐与上菜：旧版是桌台、厨房出品两个页签里分着做的，回旧版先到厨房出品（上菜在那里）；8.3.20（D2）起是餐饮新页签「上菜」；
  // 8.3.24 起旧版厨房出品删了，页头不再有「旧版」（这一格照旧推导，记的是厨房出品的原地址）
  tablet: { kind: 'stay', newAt: '/crm/new/tablet', legacy: { sameAs: 'kitchen' }, inTab: 'serve' },
  // 大屏：8.3.55 换到旧版三页的原地址、旧版删了（店主 2026-12-04 QM15）；大堂导览屏的「大屏模式」/guide/screen 也删了，跳到 /crm/guide
  screens: { kind: 'screens', newAt: '/crm/new/screens', orig: { call: '/crm/announcer', rest: '/crm/tech-board', guide: '/crm/guide' } },
  // 吧台：旧版是餐饮页的取餐叫号页签（制作在厨房出品页签里按出品口看）；8.3.20（D1）起是餐饮新页签「吧台」，叫号屏不动
  bar: { kind: 'stay', newAt: '/crm/new/bar', legacy: '/crm/dining/pickup', inTab: 'bar' },
};

export interface DerivedPaths {
  /** 新版在哪：换了的是原地址，没换的是 /crm/new/*；大屏一页三个原地址，记 /crm/new/*（跳到这台电脑上次看的那块屏，看不到的换一块） */
  readonly FRONTLINE_PATHS: Readonly<Record<FrontlineKey, string>>;
  /** 旧版在哪：没换的是原地址；换了的旧版删了（QM9），也记原地址（大屏记上钟播报的）；另开页签的（吧台、平板上菜）是登记的那一页 */
  readonly LEGACY_PATHS: Readonly<Record<FrontlineKey, string>>;
  /** 侧栏只留图标的页（发卡台、收银台、点单那几个地址；没换的新旧都算） */
  readonly ICON_ONLY_PAGES: readonly string[];
}

const diningNow = (tab: DiningTabKey, dining: readonly DiningTab[]) => (dining.find((x) => x.key === tab)!.impl === 'new' ? diningTabPath(tab) : null);

/** 纯函数：给一份登记（用例里把某一格翻过来核对）推导出地址表 */
export function derivePaths(pages: Readonly<Record<FrontlineKey, FrontlinePage>>, dining: readonly DiningTab[] = DINING_TABS): DerivedPaths {
  const keys = Object.keys(pages) as FrontlineKey[];
  const front = {} as Record<FrontlineKey, string>;
  const legacy = {} as Record<FrontlineKey, string>;
  for (const k of keys) {
    const p = pages[k];
    if (p.kind === 'merge') {
      front[k] = p.switched ? p.orig : p.newAt;
      legacy[k] = p.orig;
    } else if (p.kind === 'dining') {
      front[k] = diningNow(p.tab, dining) ?? p.newAt;
      legacy[k] = diningTabPath(p.tab);
    } else if (p.kind === 'screens') {
      front[k] = p.newAt;
      legacy[k] = p.orig.call;
    } else front[k] = p.inTab ? diningTabPath(p.inTab) : p.newAt;
  }
  for (const k of keys) {
    const p = pages[k];
    if (p.kind === 'stay') legacy[k] = typeof p.legacy === 'string' ? p.legacy : legacy[p.legacy.sameAs];
  }
  const icon = new Set<string>();
  for (const k of ['frontdesk', 'cashier', 'order'] as const) icon.add(front[k]);
  for (const k of ['frontdesk', 'cashier'] as const) icon.add(legacy[k]);
  return { FRONTLINE_PATHS: front, LEGACY_PATHS: legacy, ICON_ONLY_PAGES: [...icon] };
}

export const { FRONTLINE_PATHS, LEGACY_PATHS, ICON_ONLY_PAGES } = derivePaths(FRONTLINE_PAGES);

/** 发卡台的「柜况」页签（8.3.36 I10，PRD I10：柜况不再单独一页）：/crm/frontdesk?tab=tags */
export const LOCKER_TAB = 'tags';
export const LOCKER_TAB_PATH = `${FRONTLINE_PATHS.frontdesk}?tab=${LOCKER_TAB}`;
/** 发卡台的「团队」页签（8.3.38 I09，团队接待与散客发牌分开）：/crm/frontdesk?tab=groups */
export const GROUP_TAB = 'groups';
export const GROUP_TAB_PATH = `${FRONTLINE_PATHS.frontdesk}?tab=${GROUP_TAB}`;

/** 这一页换到原地址了没有（侧栏「新版」一栏不再列换过去的页） */
export function isSwitched(key: FrontlineKey, pages: Readonly<Record<FrontlineKey, FrontlinePage>> = FRONTLINE_PAGES, dining: readonly DiningTab[] = DINING_TABS): boolean {
  const p = pages[key];
  if (p.kind === 'merge') return p.switched;
  if (p.kind === 'dining') return dining.find((t) => t.key === p.tab)?.impl === 'new';
  if (p.kind === 'screens') return true;
  return !!p.inTab;
}

const SCREENS = FRONTLINE_PAGES.screens as ScreensPageEntry;
/** 大屏每块屏的地址（旧版那一页的原地址） */
export const SCREEN_PATHS: Readonly<Record<ScreenKey, string>> = SCREENS.orig;
/** 地址是大屏的哪块屏（末尾带 / 的也认）；/crm/new/screens 与别的地址为 null */
export function screenAt(pathname: string): ScreenKey | null {
  const path = pathname.replace(/\/+$/, '');
  return (Object.keys(SCREEN_PATHS) as ScreenKey[]).find((k) => SCREEN_PATHS[k] === path) ?? null;
}

/**
 * 「原地址-old」（8.3.18–8.3.24 新老页面合并时旧版的地址，书签、站内通知、交接说明里还有）去掉 -old 是哪个地址：
 * /crm/<页>-old、/crm/dining/<页签>-old 都认，不按页登记；不是这种地址的为 null（/crm/cashier-requests、/crm/frontdesk-older 不算）
 */
export function oldAddressTarget(pathname: string): string | null {
  const m = /^(\/crm\/(?:dining\/)?[a-z][a-z-]*)-old\/?$/.exec(pathname);
  return m ? m[1]! : null;
}
