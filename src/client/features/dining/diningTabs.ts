// 餐饮页签的登记表（新老页面合并第 0 步，docs/FRONTLINE_MERGE.md 第 4 节）：餐饮页的页签行、新版点单页头、
// 「结果待确认」横幅都从这里取地址。换页的 PR 只改一格：把那个页签的 impl 改成 'new'（新版占 /crm/dining/<key>，
// 旧版搬到 /crm/dining/<key>-old）；新版认得横幅带来的待确认以后再加 resumeOnNew。
// 店主 2026-12-03（QM9）：旧版不留了。旧版删了的页签 oldDeleted 设 true——<key>-old 跳回 /crm/dining/<key>（查询参数照带）。
// 纯 TS，不画东西、不引新版页面，侧栏（storeNav）、新版点单页也能引。
import { DISH_PERMISSIONS } from '@shared/dishes';
import type { Permission } from '@shared/permissions';

export type DiningTabKey = 'order' | 'entry' | 'tables' | 'serve' | 'kitchen' | 'bar' | 'pickup' | 'limits' | 'ledger' | 'dishes';
/** 原地址上现在是哪一版 */
export type DiningImpl = 'old' | 'new';

export interface DiningTab {
  readonly key: DiningTabKey;
  readonly label: string;
  readonly subtitle: string;
  readonly perms: readonly Permission[];
  readonly impl: DiningImpl;
  /** 旧版搬去的页签：只有会换新的五个（点单、餐厅入口、桌台、厨房出品、沽清）有；取餐叫号（D1 不动）、台账、菜品管理，
   * 和第 1 步新开的「上菜」「吧台」（D1、D2：生来就是新版，没有旧版可搬）没有 */
  readonly oldKey?: `${DiningTabKey}-old`;
  /** 「结果待确认」横幅去新版处理（D5：桌台换新以前必须是 true） */
  readonly resumeOnNew?: boolean;
  /** 旧版删了（8.3.23 起，QM9）：<页签>-old 还认得，跳回原地址；旧版地址、横幅都是原地址 */
  readonly oldDeleted?: boolean;
}

// 不写 as const：impl 要能在换页时改成 'new'
export const DINING_TABS: readonly DiningTab[] = [
  // 8.3.24 换成新版、旧版删了（餐饮第 3 步，FRONTLINE_MERGE.md 第 4 节；QM9、QM10）；新版认得横幅带来的桌台点单「结果待确认」
  {
    key: 'order',
    label: '点单',
    perms: ['dining.order'],
    subtitle: '找到手牌客人或用餐中的桌，点的菜记在客人或这桌的账上（结账时一起结），同时送到厨房',
    impl: 'new',
    oldKey: 'order-old',
    resumeOnNew: true,
    oldDeleted: true,
  },
  // 8.2.8：所有进餐厅的人刷手牌登记进餐（含餐抵扣、裸票时段价）
  {
    key: 'entry',
    label: '餐厅入口',
    perms: ['dining.orderRestaurant'],
    subtitle: '刷手牌登记进餐：含餐的这一餐抵扣成 0，裸票按时段价记在手牌上；登记了的客人点餐厅的菜不另收，最后在前台结账',
    // 8.3.20 换成新版（餐饮第 1 步，FRONTLINE_MERGE.md 第 4 节）；8.3.23 旧版删了（QM9）
    impl: 'new',
    oldKey: 'entry-old',
    oldDeleted: true,
  },
  {
    key: 'tables',
    label: '桌台',
    perms: ['dining.order', 'frontdesk.checkout'],
    subtitle: '不洗浴的客人在桌台上用餐：点空闲的桌开台，点用餐中的桌看明细、点单、结账',
    impl: 'old',
    oldKey: 'tables-old',
  },
  // 8.3.20（D2）：平板点餐与上菜的新版，只给有点单权限的；生来就是新版（8.3.24 起旧版厨房出品删了，页头不再有「旧版」）
  { key: 'serve', label: '上菜', perms: ['dining.order'], subtitle: '平板上看这一桌、这位客人的菜做到哪了，做好的上菜', impl: 'new' },
  // 8.3.24 换成新版、旧版删了（餐饮第 2 步；QM9、QM10）：档口屏、传菜口
  {
    key: 'kitchen',
    label: '厨房出品',
    perms: ['dining.kitchen', 'dining.order'],
    subtitle: '档口屏：开始做、做好、撤回一步；传菜口：一桌一格，做好的上菜；5 秒刷新',
    impl: 'new',
    oldKey: 'kitchen-old',
    oldDeleted: true,
  },
  // 8.3.20（D1）：水吧、果吧的制作与取餐（新版吧台）；取餐叫号屏照旧在下一个页签，水吧门口的电视不动
  { key: 'bar', label: '吧台', perms: ['dining.kitchen', 'dining.order'], subtitle: '水吧、果吧的单：做好出餐、按取餐号取走，撤回一步', impl: 'new' },
  // 8.2.19：水吧取餐叫号屏（制作中 / 请取餐）；D1：水吧门口的电视照旧开这里，不换
  {
    key: 'pickup',
    label: '取餐叫号',
    perms: ['dining.kitchen', 'dining.order'],
    subtitle: '水吧今天制作中、请取餐的号（5 秒刷新），可以放在水吧门口的大屏上；客人扫小票二维码也能看自己的进度',
    impl: 'old',
  },
  // 8.3.20 换成新版（餐饮第 1 步）：照新版的规矩（需求方 12-01 定）有点单权限的也能看，改要厨房出品；8.3.23 旧版删了（QM9）
  {
    key: 'limits',
    label: '沽清',
    perms: ['dining.kitchen', 'dining.order'],
    subtitle: '今天某道菜还剩几份；沽清（卖完）后点单页不能再点，退菜按原份数加回',
    impl: 'new',
    oldKey: 'limits-old',
    oldDeleted: true,
  },
  {
    key: 'ledger',
    label: '台账',
    perms: ['dining.ledger', 'ledger.export', 'report.executive'],
    subtitle: '按营业日、分类、状态列出每道菜（手牌、桌台、小程序扫码点餐），合计只算有效的，可导出',
    impl: 'old',
  },
  { key: 'dishes', label: '菜品管理', perms: DISH_PERMISSIONS, subtitle: '全部菜品在一张表里：新增、编辑、上下架、做法、加料、套餐、改价（留改价记录），Excel 导出与导入', impl: 'old' },
];

export function diningTab(key: DiningTabKey, tabs: readonly DiningTab[] = DINING_TABS): DiningTab {
  const t = tabs.find((x) => x.key === key);
  if (!t) throw new Error(`没有登记的餐饮页签：${key}`);
  return t;
}

/** 页签的原地址（页签行、新版点单页头链的都是它：换了以后就是新版） */
export const diningTabPath = (key: DiningTabKey) => `/crm/dining/${key}`;

/** 这个页签的旧版现在在哪：换了的去 -old，没换的就是原地址；旧版删了的没有旧版，记原地址 */
export const oldImplPathOf = (t: DiningTab) => (t.impl === 'new' && t.oldKey && !t.oldDeleted ? `/crm/dining/${t.oldKey}` : diningTabPath(t.key));

/** 「结果待确认」横幅去哪处理：新版认得了（resumeOnNew）才去原地址，否则去旧版（旧版删了的，旧版就记的原地址） */
export const diningResumePath = (key: DiningTabKey, tabs: readonly DiningTab[] = DINING_TABS) => {
  const t = diningTab(key, tabs);
  return t.impl === 'new' && t.resumeOnNew ? diningTabPath(key) : oldImplPathOf(t);
};

/** 地址里的页签认成哪一个：<key> 或登记过的 <key>-old；别的（含没有旧版的 pickup-old）认不出 */
export function resolveDiningTab(param: string, tabs: readonly DiningTab[] = DINING_TABS): { tab: DiningTab; old: boolean } | null {
  const byKey = tabs.find((t) => t.key === param);
  if (byKey) return { tab: byKey, old: false };
  const byOld = tabs.find((t) => t.oldKey === param);
  return byOld ? { tab: byOld, old: true } : null;
}

/** 这位账号能进的页签（照登记表的先后） */
export const usableDiningTabs = (can: (p: Permission) => boolean, tabs: readonly DiningTab[] = DINING_TABS) => tabs.filter((t) => t.perms.some((p) => can(p)));
