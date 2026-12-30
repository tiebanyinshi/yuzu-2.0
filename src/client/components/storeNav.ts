// 门店主导航的入口：主导航按它显示；ERP 顶栏的「返回门店」也按它判断门店那边有没有能用的页面、回到哪一页。
// 库存、采购、货款、待办在 ERP 工作区（v0.7.3，用户菜单「进入 ERP」），不在这里。
//
// 8.1.15（《浴族系统需求汇总》系统整体，docs/YUZU_REQ_V8115.md 3.G）：按业务域分成七组——前台、餐饮、房态、技师、
// 会员、财务、设置；每一组下面是二级入口。主导航展开时是带分组标题的侧栏（分组能折起来），收起时是一列业务域的
// 图标，点一下弹出这一组的二级入口（src/client/components/StoreRail.tsx）。新页面在对应的组里末尾加一行。
// 店主 2026-12-14：「房态」组拆成康美养生、项目安排、休闲娱乐三组（各一个入口），一共九组。

import {
  Banknote,
  Bath,
  BedDouble,
  BriefcaseBusiness,
  CalendarCheck2,
  CalendarClock,
  ClipboardCheck,
  ConciergeBell,
  CupSoda,
  Gamepad2,
  HandCoins,
  HandHeart,
  Hourglass,
  IdCard,
  LayoutGrid,
  ListChecks,
  MapPinned,
  Megaphone,
  MessageSquareWarning,
  MonitorPlay,
  TabletSmartphone,
  Printer,
  ReceiptText,
  ScanSearch,
  Settings2,
  UsersRound,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import { CRM_SETTINGS_PERMISSIONS } from '@shared/admin';
import { deskEntries } from '@shared/frontdesk';
import type { Permission } from '@shared/permissions';
import { isEntBarStaff, sectionAllowed, sectionPageBlocked, type DeptSection, type SectionStaff } from '@shared/store-sections';
import { useCan, useSession } from '../lib/session';

type Session = ReturnType<typeof useSession>;

/** 新的退款规则到了启用日没有；会话里没带经营规则的（用例里只给权限的）按没启用 */
const lotRulesOn = (s: Session): boolean => !!s.rules?.walletLotsFrom && s.rules.walletLotsFrom <= s.today;

export interface StoreNavItem {
  to: string;
  label: string;
  icon: typeof UsersRound;
  /** 拥有其中任一权限即显示 */
  perm: Permission | Permission[];
  end?: boolean;
  /** 额外条件，例如「钟房」只在技师功能开启后显示、「餐饮」「客房」只在对应功能开启后显示 */
  when?: (session: Session) => boolean;
  /**
   * 对客页面（导览）：不算门店的工作页面。ERP 顶栏的「返回门店」不按它显示——所有岗位都能看导览，
   * 只用 ERP 的后勤照旧没有「返回门店」（v0.7.3 验收 E2）
   */
  guestFacing?: boolean;
  /**
   * 全店员工都能看的公示页（差评公示，店主 2026-12-09 KF3）：和导览一样不算门店的工作页面——
   * 只用 ERP 的后勤不会因为它多出「返回门店」，门户也不会把 CRM 落到它上面
   */
  noticeBoard?: boolean;
  /**
   * 按部门分的板块（店主 2026-12-15，@shared/store-sections）：康美养生、项目安排归康美部与保健部，餐饮归餐饮部与出品部，休闲娱乐归娱乐部；
   * 店主、店总、总经办这些看全部。只管侧栏显示不显示，地址的准入照旧按权限（康美部在房间里点单要进点单页）
   */
  section?: DeptSection;
}

/** 门店的工作页面（对客导览、全店公示不算）：ERP「返回门店」、门户的 CRM 落地页按它判断 */
export const isStoreWorkPage = (n: StoreNavItem) => !n.guestFacing && !n.noticeBoard;

export type StoreNavDomainKey = 'frontdesk' | 'dining' | 'kangmei' | 'arrange' | 'leisure' | 'technicians' | 'members' | 'finance' | 'settings';

export interface StoreNavDomain {
  key: StoreNavDomainKey;
  label: string;
  icon: typeof UsersRound;
  items: StoreNavItem[];
}

/** 房态中心里前台、钟房、收银那几样岗位的权限：有其中一样的不看客房功能开没开都有入口 */
const ROOM_CENTER_DESK_PERMISSIONS: readonly Permission[] = ['room.session', 'room.operate', 'technician.dispatch', 'frontdesk.checkout', 'dining.orderWater', 'dining.orderFruit'];

export function canSeeRooms(s: Session): boolean {
  return ROOM_CENTER_DESK_PERMISSIONS.some((p) => s.permissions.includes(p)) || (s.rooms && s.permissions.includes('room.housekeep'));
}

const STORE_NAV: StoreNavDomain[] = [
  {
    key: 'frontdesk',
    label: '前台',
    icon: ConciergeBell,
    items: [
      // 8.1.15（docs/DESKS_V8115.md）：原「前台」按业务环节拆成两个台——发卡台管入场（接待发牌、会员等级识别、换牌），
      // 收银台管离店结账（只读账单、预结账、结账、结账记录）。两个都按「查看在店手牌」显示，台里的操作照各自的权限
      // 8.1.15 前台 1 细化（YB2）：入口再按各自的权限分——有「接待发牌、挂账、换牌」的看得到发卡台，有「结账收款」的看得到收银台；
      // 两项都没有、只有查看的两个都看得到（进去只能看）。规则在 @shared/frontdesk 的 deskEntries
      { to: '/crm/frontdesk', label: '发卡台', icon: ConciergeBell, perm: 'frontdesk.read', when: (s) => deskEntries(s.permissions).issue },
      { to: '/crm/cashier', label: '收银台', icon: Banknote, perm: 'frontdesk.read', when: (s) => deskEntries(s.permissions).cashier },
      // 柜况（8.1.49，docs/LOCKERS_V8149.md）：店主 2026-12-27 权限收敛为 frontdesk.lockers（前厅部、总经办、技术支持部与总裁）。
      // 8.3.36（I10）起并进发卡台的「柜况」页签：看得到发卡台的由发卡台页头进，这里只给看不到发卡台的留一个入口
      { to: '/crm/frontdesk?tab=tags', label: '柜况', icon: LayoutGrid, perm: 'frontdesk.lockers', when: (s) => !deskEntries(s.permissions).issue },
      // 预约（v0.7.28 ③）：派对房等、客房电话预订的预约看板；小程序的预约在这里确认。
      // 店主 2026-12-14（TB5）：技师预约从这一页撤掉、只在技师组的「技师预约」，入口只要「预约」权限（只有「技师预约」的看不到这一项）
      { to: '/crm/bookings', label: '预约', icon: CalendarClock, perm: 'booking.manage' },
      // 团队预订（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节）：管家套餐与团队预订（录入、导入、改、取消）；发卡台按预订发牌在发卡台的「团队」页签
      { to: '/crm/group-bookings', label: '团队预订', icon: UsersRound, perm: 'group.manage' },
      // 客诉台账（8.2.3，docs/V8223_FRONTDESK.md 第 3 条）
      { to: '/crm/complaints', label: '客诉台账', icon: MessageSquareWarning, perm: 'frontdesk.complaints' },
    ],
  },
  {
    key: 'dining',
    label: '餐饮',
    icon: UtensilsCrossed,
    items: [
      // 8.0.8：看日结的（导出流水、经营总览）也能进来看「台账」；8.1.37：只有「餐饮台账」的也能进（Codex 审查 f260ca3）
      {
        to: '/crm/dining',
        label: '餐饮',
        icon: UtensilsCrossed,
        perm: ['dining.order', 'dining.kitchen', 'frontdesk.checkout', 'dining.ledger', 'ledger.export', 'report.executive'],
        when: (s) => s.dining,
        section: 'dining',
      },
      // 菜品管理（8.1.15）菜单配置第 1 批（MC23）起在「后台 → 餐饮」：只有菜品权限的从「CRM 设置」进，主导航不再单列「菜品」
    ],
  },
  // 店主 2026-12-14：原来「房态」组下的康美养生、项目安排、休闲娱乐各自单独成一组，「房态」这一组不要了
  // （docs/CRM_ROOM_FLOW.md 第 50 节）。一组只有一个入口时侧栏上直接是那一页的链接（StoreRail 的 single）
  {
    key: 'kangmei',
    label: '康美养生',
    icon: BedDouble,
    items: [
      // 房态中心（8.1.16，docs/ROOM_CENTER_V8115.md）：按房型看全部房间的状态，原来的「客房」页（房态看板、平面图、派对房）并进来（/rooms 跳过去）。
      // 不看客房功能开没开：技师服务的房间、派对房、大厅都在这里；能看房态中心的岗位（客房、钟房、收银）都有入口。
      // 只有「客房打扫、维修」的（后勤账号，库存、采购、财务也是后勤）照 8.1.15 以前的「客房」入口，客房功能开着才有：
      // 不然只用 ERP 的人都多出门店主导航与「返回门店」（FT11 补充，待确认）
      {
        // 第二份文档需求 3（店主 2026-12-09）：房态中心改名「康美养生」，只看康美的房间（休息大厅、按摩、足浴、娱乐室、SPA、客房）
        to: '/crm/room-center',
        label: '康美养生',
        icon: BedDouble,
        // 回测整改 P08：能在水吧、果吧下单的（康美部）也有入口，在「在用」的房间上点单
        perm: [...ROOM_CENTER_DESK_PERMISSIONS, 'room.housekeep'],
        when: canSeeRooms,
        section: 'kangmei',
      },
    ],
  },
  {
    key: 'arrange',
    label: '项目安排',
    icon: ListChecks,
    items: [
      // 项目安排（CRM 房态流程优化 P04 需求 12，店主 2026-12-08）：几位客人一张表、一次出单；与房态中心的登记同一组岗位（派钟 + 前台操作），技师功能开着才有。
      // 店主 2026-12-15（docs/CRM_ROOM_FLOW.md 第 55 节）：没有钟房派钟的康美部靠「项目安排」（room.arrange）也有这个入口，同样要「前台操作」
      {
        to: '/crm/room-arrange',
        label: '项目安排',
        icon: ListChecks,
        perm: ['technician.dispatch', 'room.arrange'],
        when: (s) => s.technicians && (s.permissions.includes('room.arrange') || (s.permissions.includes('technician.dispatch') && s.permissions.includes('frontdesk.operate'))),
        // 项目安排只排康美养生的房间：跟着康美养生按部门分
        section: 'kangmei',
      },
    ],
  },
  {
    key: 'leisure',
    label: '休闲娱乐',
    icon: Gamepad2,
    items: [
      // 休闲娱乐（8.2.20，docs/V82220_LEISURE.md）：网吧、桌球按台位刷手牌计时；有开单权限的岗位都有入口
      // 第二份文档需求 3：休闲娱乐板块（轰趴房、电竞房这些房间在页头「房间」，/crm/leisure/rooms）；没有开单权限、只看房态或打扫的岗位直接进「房间」
      // （两个入口谁看得到互斥，这一组侧栏上总是一个链接）
      // 店主 2026-12-15：台位页里收拾、报修台位（清洁完成、维修……）照房态要「客房打扫、维修」，只能打扫的岗位也进得去（从「房间」页头的「台位」过来）；
      // 侧栏照旧只给有开单权限的显示这一个（when），打扫的岗位侧栏上是「房间」那一个
      { to: '/crm/leisure', label: '休闲娱乐', icon: Gamepad2, perm: ['room.operate', 'room.housekeep'], when: (s) => s.permissions.includes('room.operate'), section: 'leisure' },
      {
        to: '/crm/leisure/rooms',
        label: '休闲娱乐',
        icon: Gamepad2,
        // 有开单权限的（room.operate）也进得了这一页（从「休闲娱乐」页头的「房间」过来），导航里不另显示（when）
        perm: ['room.operate', 'room.housekeep', 'technician.dispatch', 'frontdesk.checkout', 'dining.orderWater', 'dining.orderFruit'],
        when: (s) => !s.permissions.includes('room.operate') && (s.rooms || ROOM_CENTER_DESK_PERMISSIONS.some((p) => s.permissions.includes(p))),
        section: 'leisure',
      },
    ],
  },
  {
    key: 'technicians',
    label: '技师',
    icon: Hourglass,
    items: [
      { to: '/crm/clockroom', label: '钟房', icon: Hourglass, perm: 'technician.dispatch', when: (s) => s.technicians },
      // 上钟播报（回测整改 P03，回测 4-1）：从钟房里移出来，与钟房同级；权限单独授，排位员可以只有这一项
      { to: '/crm/announcer', label: '上钟播报', icon: Megaphone, perm: ['technician.announce', 'technician.dispatch'], when: (s) => s.technicians },
      // 泡池（8.2.27，docs/V82227_POOL.md）：男汤 / 女汤泡池区刷客人手牌、刷技师工牌派钟上钟（排在上钟播报后面：上钟播报与钟房紧挨着）
      // 店主 2026-12-16：男宾部、女宾部看泡池、不看钟房——没有「钟房派钟」的靠「泡池」（technician.pool）
      { to: '/crm/pool', label: '泡池', icon: Bath, perm: ['technician.dispatch', 'technician.pool'], when: (s) => s.technicians },
      // 回测整改 P09（回测 4-2）：技师上钟轮播，只读大屏；可单独授给值班经理、排位员。技师第 2 批（docs/TECH_1216.md 第 4、8 节）改名「候钟大屏」，地址、权限不变
      { to: '/crm/tech-board', label: '候钟大屏', icon: MonitorPlay, perm: ['technician.board', 'technician.dispatch', 'technician.announce'], when: (s) => s.technicians },
      // 技师预约（店主 2026-12-14《技师预约功能需求》，TB1–TB2）：原来在前台「预约」下面（/crm/bookings/technicians），挪到技师组、
      // 由保健部钟房录入；店主指定放在上钟轮播（今「候钟大屏」）与技师管理之间（不照「新页面加在组末尾」）。页面照旧（12.13 第 5 条，docs/TECH_1213.md 第 6 节），
      // 地址换成 /crm/tech-bookings：打开时侧栏停在技师组，不再落到前台组、不收成前台的一列图标
      { to: '/crm/tech-bookings', label: '技师预约', icon: CalendarClock, perm: 'booking.technician', when: (s) => s.technicians },
      // 技师管理（8.1.16 块 E，docs/TECHNICIANS_V8115.md）：技师名册、组别、班次与排班、休假；钟房的岗位能看、能替技师申请休假。
      // 技师板块第 5 批（JF18）：「技师榜单」页签移走，只有「技师上钟轮播」的不再进这一页（看上钟轮播；对客的榜单在后台「对客屏」与座位屏）
      { to: '/crm/technicians', label: '技师管理', icon: IdCard, perm: ['technician.manage', 'technician.dispatch'], when: (s) => s.technicians },
      // 包房终端（店主 2026-12-09，docs/ROOM_TERMINAL.md 第 6 节）：技师房平板的后台——在线、申请、呼叫、暂停、绑定。
      // 平时从「技师管理」页头进（技师组再多一项，1280 × 720 上主导航要滚动，DEVICES.md）；这里只给进不了技师管理但需看管包房与响应呼叫的岗位留一个入口
      // （店主 2026-12-30 收窄准入：去掉 frontdesk.operate / room.operate，仅保留钟房、名册维护与康美房态调度/项目安排，避免前厅/餐饮/男宾/女宾误露入口）。
      // 登记在这里，地址的准入（与 GET /api/room-terminals 同一组权限）与所在的组（技师）照旧
      {
        to: '/crm/room-terminals',
        label: '包房终端',
        icon: TabletSmartphone,
        perm: ['technician.dispatch', 'technician.manage', 'room.arrange', 'room.dispatch'],
        when: (s) => s.technicians && !canEnter('/crm/technicians', s.permissions),
      },
    ],
  },
  {
    key: 'members',
    label: '会员',
    icon: UsersRound,
    items: [
      { to: '/crm', label: '会员', icon: UsersRound, end: true, perm: 'member.read' },
      // 他店查询（v0.7.23，会员体系 v2）：另一家店的同事按手机号或会员号查会员的档阶（只读）；本店能看会员的岗位用会员工作台，不另显示
      { to: '/crm/lookup', label: '会员查询', icon: ScanSearch, perm: 'member.lookup', when: (s) => !s.permissions.includes('member.read') },
      { to: '/crm/customer', label: '客户部', icon: BriefcaseBusiness, perm: 'customer.read' },
      // 管家部（8.0.12）：管家的日常工作页面（管家会员、人工余额、协调预约与接待、拍单、交班）；后台是给店主、店总做设置与监管的，管家不进后台
      { to: '/crm/concierge', label: '管家', icon: HandHeart, perm: 'concierge.read' },
      // 差评公示 2026-12-15 起迁至 WCP 应用工作台（/admin/cs-reviews）与员工小程序，不再占 CRM 侧栏
    ],
  },
  {
    key: 'finance',
    label: '财务',
    icon: Wallet,
    items: [
      { to: '/crm/ledger', label: '流水', icon: ReceiptText, perm: 'ledger.readToday' },
      { to: '/crm/settlement', label: '日结', icon: CalendarCheck2, perm: 'ledger.readToday' },
      { to: '/crm/shift', label: '交班', icon: ClipboardCheck, perm: 'ledger.readToday' },
      // 退储值审批与每日核对（店主 2026-12-25）：新的退款规则启用以后才有；收银员要在这里办理批准过的，门店外壳也按这几项权限放行这个地址
      {
        to: '/crm/refund-requests',
        label: '退储值审批',
        icon: HandCoins,
        perm: ['member.refund', 'memberRefund.review', 'memberRefund.approve'],
        when: lotRulesOn,
      },
      // 看板 2026-11-10 起整合到后台「数据看板」（店主：统一在后台查看、管理）；门店的旧地址 /dashboard 跳过去
    ],
  },
  {
    key: 'settings',
    label: '设置',
    icon: Settings2,
    items: [
      // 设备（v0.7.21，RQ-001）：一屏看全部设备、本机终端
      { to: '/crm/devices', label: '设备', icon: Printer, perm: 'device.view' },
      // 对客导览（v0.7.19）：所有岗位默认能看（区域导览图、大屏轮播）
      { to: '/crm/guide', label: '导览', icon: MapPinned, perm: 'guide.view', guestFacing: true },
      // CRM 设置（店主 2026-11-24，docs/BOARDS.md：原来的「后台」拆进各板块，这里只进 CRM 的那些分区）：
      // 规则、价目、手牌池、会员、数据看板……；只有看板权限的岗位进去只看得到数据看板
      { to: '/admin', label: 'CRM 设置', icon: Settings2, perm: [...CRM_SETTINGS_PERMISSIONS] },
    ],
  },
];

const ALL_ITEMS = STORE_NAV.flatMap((d) => d.items.map((item) => ({ item, domain: d.key })));

/** 这位账号的权限进不进得了主导航里的某个页面（只看权限，不看功能开没开） */
function canEnter(to: string, permissions: readonly Permission[]): boolean {
  const item = ALL_ITEMS.find(({ item: n }) => n.to === to)?.item;
  return !!item && (Array.isArray(item.perm) ? item.perm : [item.perm]).some((p) => permissions.includes(p));
}

/** 一个入口管不管这个地址（会员工作台 / 只认它自己） */
function covers(item: StoreNavItem, pathname: string): boolean {
  if (item.to === '/crm') return pathname === '/crm' || pathname === '/crm/';
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

/**
 * 管这个地址的入口：几个都管时取地址最长的那个——子页面认自己的入口，/crm/leisure/rooms 不落到前面的 /crm/leisure 上
 * （两个入口要的权限不一样；Codex 审查 #354）。home：会员工作台（/crm）算不算
 */
function entryOf(pathname: string, home: boolean) {
  let best: (typeof ALL_ITEMS)[number] | null = null;
  for (const e of ALL_ITEMS) if ((home || e.item.to !== '/crm') && covers(e.item, pathname) && (!best || e.item.to.length > best.item.to.length)) best = e;
  return best;
}

/**
 * 地址属于门店主导航里的哪个页面（会员工作台 / 除外：它是门店首页）。
 * 没有这个页面权限的人打开它时，门店外壳回到首页（与看板、后台一致；测试服 E2E 报告）。
 */
export function storePageOf(pathname: string): StoreNavItem | null {
  return entryOf(pathname, false)?.item ?? null;
}

/**
 * 门店外壳的页面准入（AppShell）：地址落在主导航的某个页面上、这位账号没有那一页的任何一项权限，回首页；功能没开不算。
 * 店主 2026-12-16：男宾部、女宾部不进房态的几页，娱乐部不进康美养生、项目安排（@shared/store-sections 的 SECTION_PAGE_BLOCKED），有权限也回首页
 */
export function storePageDenied(pathname: string, can: (p: Permission) => boolean, staff?: SectionStaff | null): boolean {
  const page = storePageOf(pathname);
  if (!page) return false;
  if (page.section && staff && sectionPageBlocked(staff, page.section)) return true;
  return !(Array.isArray(page.perm) ? page.perm : [page.perm]).some((p) => can(p));
}

/** 地址属于哪个业务域（主导航里这一组标成当前、展开时默认打开）；不属于任何一组（改密码、网络与同步）为 null */
export function storeDomainOf(pathname: string): StoreNavDomainKey | null {
  return entryOf(pathname, true)?.domain ?? null;
}

/** 按部门分的板块（店主 2026-12-15）：会话里没带员工的（用例里只给权限的）不按部门分 */
const sectionShown = (n: StoreNavItem, session: Session) => !n.section || !session.staff || sectionAllowed(session.staff, n.section);

/** 按权限与功能开关筛过的主导航：去掉看不到的入口与空了的组（纯函数，便于用例直接核对）；娱乐部侧栏直观展示为「水吧果吧」 */
export function visibleStoreNav(can: (p: Permission) => boolean, session: Session): StoreNavDomain[] {
  const entBar = isEntBarStaff(session.staff);
  return STORE_NAV.map((d) => {
    const items = d.items
      .filter((n) => (Array.isArray(n.perm) ? n.perm : [n.perm]).some((p) => can(p)) && (!n.when || n.when(session)) && sectionShown(n, session))
      .map((n) => (entBar && n.to === '/crm/dining' ? { ...n, label: '水吧果吧', icon: CupSoda } : n));
    return entBar && d.key === 'dining' ? { ...d, label: '水吧果吧', icon: CupSoda, items } : { ...d, items };
  }).filter((d) => d.items.length > 0);
}

/** 当前账号在门店主导航里看得到的业务域与入口 */
export function useStoreNav(): StoreNavDomain[] {
  return visibleStoreNav(useCan(), useSession());
}

/**
 * 看得到的入口排成一列，按 8.1.15 分组以前的老顺序（发卡台、收银台、钟房、餐饮、客房〔8.1.16 起是房态中心〕、预约、会员……）。
 * ERP 顶栏的「返回门店」回到其中第一个能用的页面：分组以后各岗位回到哪一页照旧不变。
 */
const LEGACY_ORDER = [
  '/crm/frontdesk',
  '/crm/cashier',
  '/crm/frontdesk?tab=tags',
  '/crm/clockroom',
  '/crm/pool',
  '/crm/announcer',
  '/crm/tech-board',
  '/crm/tech-bookings',
  '/crm/dining',
  '/crm/room-center',
  '/crm/room-arrange',
  '/crm/leisure',
  '/crm/leisure/rooms',
  '/crm/bookings',
  '/crm/group-bookings',
  '/crm',
  '/crm/customer',
  '/crm/concierge',
  '/crm/ledger',
  '/crm/settlement',
  '/crm/shift',
  '/crm/refund-requests',
  '/crm/lookup',
  '/crm/guide',
  '/crm/devices',
  '/crm/dishes',
  '/admin',
];
const legacyRank = (to: string) => {
  const i = LEGACY_ORDER.indexOf(to);
  return i < 0 ? LEGACY_ORDER.length : i;
};

export function useStoreNavItems(): StoreNavItem[] {
  return useStoreNav()
    .flatMap((d) => d.items)
    .sort((a, b) => legacyRank(a.to) - legacyRank(b.to));
}
