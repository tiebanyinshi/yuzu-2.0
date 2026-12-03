/**
 * 前端线各页的地址（docs/FRONTLINE.md 第 5 节；新老页面合并：docs/FRONTLINE_MERGE.md）。
 *
 * 每页一格登记，两张路径表、-old 地址、「只留图标」名单都由它推导。换页的 PR 只改一格：
 *   · 前台、技师这几页：switched 改成 true——新版占原地址，旧版搬到「原地址-old」，/crm/new/* 跳回原地址；
 *   · 餐饮几页：改 diningTabs.ts 里那个页签的 impl。
 * 店主 2026-12-03（QM9）：旧版不留了。旧版删了的页 oldDeleted 设 true——「原地址-old」跳回原地址（查询参数照带），
 * 「结果待确认」横幅去原地址，侧栏不再拦 -old。
 * 新版页面里互相跳转、转回旧版处理，都从这里取地址，不在页面里另写。
 */
import type { Permission } from '@shared/permissions';
import { DINING_TABS, diningTabPath, oldImplPathOf, type DiningTab, type DiningTabKey } from '../dining/diningTabs';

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
  readonly switched: boolean;
  /** 旧版（「原地址-old」）的进入权限：照合并那天侧栏原入口的权限记下来，以后放宽新版的入口不会顺带放宽旧版 */
  readonly oldPerm: readonly Permission[];
  /** 「结果待确认」横幅去新版处理（新版认得横幅带来的 resume 以后才设） */
  readonly resumeOnNew?: boolean;
  /** 旧版删了（8.3.23 起，QM9）：「原地址-old」跳回原地址，横幅去原地址，不再算旧版地址 */
  readonly oldDeleted?: boolean;
}
/** 餐饮几页：换没换看 diningTabs.ts */
export interface DiningPageEntry {
  readonly kind: 'dining';
  readonly newAt: string;
  readonly tab: DiningTabKey;
}
/** 不合并（大屏）或新版另开页签（吧台 D1、平板上菜 D2）：legacy 是「回旧版」去哪，可以跟着另一页走 */
export interface StayPage {
  readonly kind: 'stay';
  readonly newAt: string;
  readonly legacy: string | { readonly sameAs: FrontlineKey };
  /** 新版搬进了餐饮的这个页签（生来就是新版、没有 -old）：新版在 /crm/dining/<页签>，/crm/new/* 跳过去 */
  readonly inTab?: DiningTabKey;
}
export type FrontlinePage = MergePage | DiningPageEntry | StayPage;
export type MergeKey = 'frontdesk' | 'cashier' | 'rooms' | 'clockroom' | 'leisure' | 'complaints' | 'locker' | 'pool';

export const MERGE_PAGES: Readonly<Record<MergeKey, MergePage>> = {
  // 8.3.21 换过去（补齐的见 FRONTLINE_MERGE.md 第 3 节「发卡台」「收银台」；两页一起换：发卡台去掉的由收银台做）；8.3.23 旧版删了（QM9）
  frontdesk: { kind: 'merge', newAt: '/crm/new/frontdesk', orig: '/crm/frontdesk', switched: true, oldPerm: ['frontdesk.read'], oldDeleted: true },
  cashier: { kind: 'merge', newAt: '/crm/new/cashier', orig: '/crm/cashier', switched: true, oldPerm: ['frontdesk.read'], oldDeleted: true },
  // 8.3.23 换过去、旧版删了（店主 2026-12-03 QM9、QM10；新版不做的见 docs/FRONTLINE_ROOMS.md 第 6 节）。
  // 新版认得横幅带来的房间、使用单、房间动作、房态点单（第 2.10 节 R-12）
  rooms: {
    kind: 'merge',
    newAt: '/crm/new/rooms',
    orig: '/crm/room-center',
    switched: true,
    resumeOnNew: true,
    oldPerm: ['room.operate', 'room.housekeep', 'technician.dispatch', 'frontdesk.checkout', 'dining.orderWater', 'dining.orderFruit'],
    oldDeleted: true,
  },
  // 钟房与房态一起换（派钟、上下钟、加钟在新版房态里，FRONTLINE_MERGE.md 第 2 节），8.3.23 换过去、旧版删了（QM9、QM10）；
  // 新版认得横幅带来的技师「结果待确认」（停牌、复牌、休假、调排位，?resume=technician_state&t=）
  clockroom: {
    kind: 'merge',
    newAt: '/crm/new/clockroom',
    orig: '/crm/clockroom',
    switched: true,
    oldPerm: ['technician.dispatch'],
    resumeOnNew: true,
    oldDeleted: true,
  },
  // 8.3.19 换过去（补齐的见 FRONTLINE_MERGE.md 第 3 节「休闲娱乐」「泡池」）；8.3.23 旧版删了（QM9）
  leisure: { kind: 'merge', newAt: '/crm/new/leisure', orig: '/crm/leisure', switched: true, oldPerm: ['room.operate'], oldDeleted: true },
  // 8.3.18 换过去（店主 2026-12-02：这两页不用补，QM2）；8.3.23 旧版删了（QM9）
  complaints: { kind: 'merge', newAt: '/crm/new/complaints', orig: '/crm/complaints', switched: true, oldPerm: ['frontdesk.complaints'], oldDeleted: true },
  locker: { kind: 'merge', newAt: '/crm/new/lockers', orig: '/crm/lockers', switched: true, oldPerm: ['frontdesk.read'], oldDeleted: true },
  pool: { kind: 'merge', newAt: '/crm/new/pool', orig: '/crm/pool', switched: true, oldPerm: ['technician.dispatch'], oldDeleted: true },
};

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
  // 大屏：不合并（QM1）；旧版是上钟播报、上钟轮播、导览三页，回旧版先到上钟播报
  screens: { kind: 'stay', newAt: '/crm/new/screens', legacy: '/crm/announcer' },
  // 吧台：旧版是餐饮页的取餐叫号页签（制作在厨房出品页签里按出品口看）；8.3.20（D1）起是餐饮新页签「吧台」，叫号屏不动
  bar: { kind: 'stay', newAt: '/crm/new/bar', legacy: '/crm/dining/pickup', inTab: 'bar' },
};

export interface DerivedPaths {
  /** 新版在哪：换了的是原地址，没换的是 /crm/new/* */
  readonly FRONTLINE_PATHS: Readonly<Record<FrontlineKey, string>>;
  /** 旧版在哪：换了的是 -old，没换的是原地址；旧版删了的没有旧版，记原地址 */
  readonly LEGACY_PATHS: Readonly<Record<FrontlineKey, string>>;
  /** 合并页「原地址 → 原地址-old」（不管换没换都在，侧栏的权限拦截认它）；旧版删了的不在（-old 只是跳回原地址） */
  readonly OLD_ADDRESSES: ReadonlyMap<string, MergePage>;
  /** 侧栏只留图标的页（发卡台、收银台、点单那几个地址；没换的新旧都算） */
  readonly ICON_ONLY_PAGES: readonly string[];
}

const diningPaths = (tab: DiningTabKey, dining: readonly DiningTab[]) => {
  const t = dining.find((x) => x.key === tab)!;
  return { now: t.impl === 'new' ? `/crm/dining/${t.key}` : null, old: oldImplPathOf(t) };
};

/** 纯函数：给一份登记（用例里把某一格翻过来核对）推导出地址表 */
export function derivePaths(pages: Readonly<Record<FrontlineKey, FrontlinePage>>, dining: readonly DiningTab[] = DINING_TABS): DerivedPaths {
  const keys = Object.keys(pages) as FrontlineKey[];
  const front = {} as Record<FrontlineKey, string>;
  const legacy = {} as Record<FrontlineKey, string>;
  for (const k of keys) {
    const p = pages[k];
    if (p.kind === 'merge') {
      front[k] = p.switched ? p.orig : p.newAt;
      legacy[k] = p.switched && !p.oldDeleted ? `${p.orig}-old` : p.orig;
    } else if (p.kind === 'dining') {
      const d = diningPaths(p.tab, dining);
      front[k] = d.now ?? p.newAt;
      legacy[k] = d.old;
    } else front[k] = p.inTab ? diningTabPath(p.inTab) : p.newAt;
  }
  for (const k of keys) {
    const p = pages[k];
    if (p.kind === 'stay') legacy[k] = typeof p.legacy === 'string' ? p.legacy : legacy[p.legacy.sameAs];
  }
  const old = new Map<string, MergePage>();
  for (const k of keys) {
    const p = pages[k];
    if (p.kind === 'merge' && !p.oldDeleted) old.set(p.orig, p);
  }
  const icon = new Set<string>();
  for (const k of ['frontdesk', 'cashier', 'order'] as const) icon.add(front[k]);
  for (const k of ['frontdesk', 'cashier'] as const) {
    const p = pages[k];
    if (p.kind === 'merge') {
      icon.add(p.orig);
      if (!p.oldDeleted) icon.add(`${p.orig}-old`);
    }
  }
  return { FRONTLINE_PATHS: front, LEGACY_PATHS: legacy, OLD_ADDRESSES: old, ICON_ONLY_PAGES: [...icon] };
}

export const { FRONTLINE_PATHS, LEGACY_PATHS, OLD_ADDRESSES, ICON_ONLY_PAGES } = derivePaths(FRONTLINE_PAGES);

/** 这一页换到原地址了没有（侧栏「新版」一栏不再列换过去的页） */
export function isSwitched(key: FrontlineKey, pages: Readonly<Record<FrontlineKey, FrontlinePage>> = FRONTLINE_PAGES, dining: readonly DiningTab[] = DINING_TABS): boolean {
  const p = pages[key];
  if (p.kind === 'merge') return p.switched;
  if (p.kind === 'dining') return dining.find((t) => t.key === p.tab)?.impl === 'new';
  return !!p.inTab;
}

/** 「结果待确认」横幅去哪处理：换了而且新版认得了（resumeOnNew）才去原地址，否则去旧版；旧版删了的去原地址（新版） */
export function frontlineResumePath(key: 'frontdesk' | 'cashier' | 'rooms' | 'clockroom', pages: Readonly<Record<MergeKey, MergePage>> = MERGE_PAGES): string {
  const p = pages[key];
  return p.switched && !p.resumeOnNew && !p.oldDeleted ? `${p.orig}-old` : p.orig;
}

/** 旧版地址「原地址-old」对应的合并页（侧栏的权限拦截用）；不是 -old 的为 null */
export function mergePageOfOld(pathname: string): MergePage | null {
  for (const [orig, page] of OLD_ADDRESSES) {
    const old = `${orig}-old`;
    if (pathname === old || pathname.startsWith(`${old}/`)) return page;
  }
  return null;
}
