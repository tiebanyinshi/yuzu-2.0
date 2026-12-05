// 餐饮页签的登记表（新老页面合并第 0 步，docs/FRONTLINE_MERGE.md 第 4 节）：餐饮页的页签行、「结果待确认」横幅都从这里取地址。
// 店主 2026-12-03（QM9、QM10）：旧版不留了，换上去的页签旧版直接删；8.3.25 桌台换完，五个会换新的页签都是新版，
// 「<页签>-old」那一套（oldKey、resumeOnNew、oldDeleted）收掉了：-old 地址由 App.tsx 的一条规则跳回原地址（查询参数照带）。
// 纯 TS，不画东西、不引新版页面，地址登记（frontlinePaths.ts）、横幅也能引。
import { DISH_PERMISSIONS } from '@shared/dishes';
import type { Permission } from '@shared/permissions';

export type DiningTabKey = 'order' | 'entry' | 'tables' | 'serve' | 'kitchen' | 'bar' | 'pickup' | 'overview' | 'limits' | 'ledger' | 'dishes';
/** 这个页签画的是哪一种：new 是前端线的新版整页（frontline/*DeskPage），old 是餐饮页自己的页签（取餐叫号、台账、菜品管理，不换） */
export type DiningImpl = 'old' | 'new';

export interface DiningTab {
  readonly key: DiningTabKey;
  readonly label: string;
  readonly subtitle: string;
  readonly perms: readonly Permission[];
  readonly impl: DiningImpl;
}

export const DINING_TABS: readonly DiningTab[] = [
  // 8.3.24 换成新版、旧版删了（餐饮第 3 步，FRONTLINE_MERGE.md 第 4 节；QM9、QM10）；新版认得横幅带来的桌台点单「结果待确认」
  {
    key: 'order',
    label: '点单',
    perms: ['dining.order'],
    subtitle: '找到手牌客人或用餐中的桌，点的菜记在客人或这桌的账上（结账时一起结），同时送到厨房',
    impl: 'new',
  },
  // 8.2.8：所有进餐厅的人刷手牌登记进餐（含餐抵扣、裸票时段价）
  {
    key: 'entry',
    label: '餐厅入口',
    perms: ['dining.orderRestaurant'],
    subtitle: '刷手牌登记进餐：含餐的这一餐抵扣成 0，裸票按时段价记在手牌上；登记了的客人点餐厅的菜不另收，最后在前台结账',
    // 8.3.20 换成新版（餐饮第 1 步，FRONTLINE_MERGE.md 第 4 节）；8.3.23 旧版删了（QM9）
    impl: 'new',
  },
  // 8.3.25 换成新版、旧版删了（餐饮第 4 步，FRONTLINE_TABLES.md 第 7 节；QM9、QM10）：新版认得横幅带来的桌台五类「结果待确认」
  //（开台、结账、改状态、并台、返台，D5）；「桌台账单」模式与待办数在新版页头
  {
    key: 'tables',
    label: '桌台',
    perms: ['dining.order', 'frontdesk.checkout'],
    subtitle: '不洗浴的客人在桌台上用餐：点空闲的桌开台，点用餐中的桌看明细、点单、结账',
    impl: 'new',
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
  // 店主 2026-12-05「厨房要怎么完善」（docs/KITCHEN_OVERVIEW.md）：一屏看后厨各档口、水吧果吧、自助餐、员工食堂此刻怎样（只读）
  {
    key: 'overview',
    label: '后厨总览',
    perms: ['dining.kitchen', 'dining.order'],
    subtitle: '后厨各档口在做几份、等了多久，水吧果吧在做与待取，自助餐与员工食堂这一餐进了几位；点区块进对应的台',
    impl: 'old',
  },
  // 8.3.20 换成新版（餐饮第 1 步）：照新版的规矩（需求方 12-01 定）有点单权限的也能看，改要厨房出品；8.3.23 旧版删了（QM9）
  {
    key: 'limits',
    label: '沽清',
    perms: ['dining.kitchen', 'dining.order'],
    subtitle: '今天某道菜还剩几份；沽清（卖完）后点单页不能再点，退菜按原份数加回',
    impl: 'new',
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

/** 页签的地址（页签行、「结果待确认」横幅去的都是它：换了的就是新版） */
export const diningTabPath = (key: DiningTabKey) => `/crm/dining/${key}`;

/** 这位账号能进的页签（照登记表的先后） */
export const usableDiningTabs = (can: (p: Permission) => boolean, tabs: readonly DiningTab[] = DINING_TABS) => tabs.filter((t) => t.perms.some((p) => can(p)));
