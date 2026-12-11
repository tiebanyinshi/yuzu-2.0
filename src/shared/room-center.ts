// 房态中心（8.1.15，《浴族系统需求汇总》房态中心 1–4，见 docs/ROOM_CENTER_V8115.md）：
// 房间来自空间台账，按「房型」分页签；每间房五种状态里的一种——空闲、在用、待清、维修、已预订。
//   · 技师服务的房间（service）：点卡片登记手牌、项目、档次、技师、出单员、备注、开始时间（挂账 + 派钟 + 占房一步做完），
//     之后换房、续钟、并房、退房；
//   · 开单即占用的房间（party，派对房等）：沿用使用单（开单、结束计费、撤单）；
//   · 客房（hotel）：沿用入住单与原来的房态（入住、续住、换房、退房、打扫、维修）；
//   · 大厅类（hall）：没有业务单据，只有待清、维修两样手动的状态。
// 这里是页面与服务端共用的名称、状态口径与接口返回的形状。

import type { RoomWaitView } from './room-waits';
import type { PriceTier } from './catalog';
import type { CallType } from './technicians';
import type { RoomBoardRoom } from './rooms';
import { isTechnicianBusinessType, ROOM_BUSINESS_TYPE } from './spaces';
import type { UsageDetail } from './usages';
import type { OrderSwitch, RoomOrderSummary } from './room-orders';
import type { BookingKind, BookingSource, BookingStatus } from './bookings';
import type { RoomDepartment } from './room-center-rules';
import type { RoomCleanTaskView, RoomCreditView, RoomReminderView } from './room-center-1211';

export const ROOM_STATUSES = ['free', 'in_use', 'dirty', 'maintenance', 'booked'] as const;
export type RoomStatus = (typeof ROOM_STATUSES)[number];
export const ROOM_STATUS_LABELS: Record<RoomStatus, string> = { free: '空闲', in_use: '在用', dirty: '待清', maintenance: '维修', booked: '已预订' };

/**
 * 几样同时成立时显示哪一个：维修 > 在用 > 待清 > 已预订 > 空闲。
 * 维修的房间不该有人用（设维修时核对过），真有（两台终端同时操作）也照维修显示，提醒先处理；
 * 用着的房间不算待清（退房、下钟以后才是）；待清的房间今天有预订照样先显示待清——清洁完成之前不能开。
 */
export function roomStatusOf(f: { maintenance: boolean; inUse: boolean; dirty: boolean; booked: boolean }): RoomStatus {
  if (f.maintenance) return 'maintenance';
  if (f.inUse) return 'in_use';
  if (f.dirty) return 'dirty';
  return f.booked ? 'booked' : 'free';
}

export const ROOM_SOURCES = ['service', 'party', 'hotel', 'hall'] as const;
export type RoomSource = (typeof ROOM_SOURCES)[number];
export const ROOM_SOURCE_LABELS: Record<RoomSource, string> = {
  service: '技师服务的房间',
  party: '开单即占用的房间',
  hotel: '客房',
  hall: '大厅类',
};
export const ROOM_SOURCE_HINTS: Record<RoomSource, string> = {
  service: '点卡片登记手牌、项目与技师；之后换房、加钟、退房',
  party: '点卡片开单（使用单），结束时按时长计费',
  hotel: '照客房的入住单：入住、续住、换房、退房',
  hall: '没有业务单据，只标待清、维修',
};

/**
 * 一个空间按它的业态算哪一类（卡片能做什么跟着这个走，房型上选的「来源」保存时核对过与它一致）：
 * 「客房」是客房；技师服务类业态是技师服务的房间；后台设成「开单即占用」的业态是派对房一类；其余是大厅类。
 */
export function roomKindOf(businessType: string, usageTypes: readonly string[]): RoomSource {
  if (businessType === ROOM_BUSINESS_TYPE) return 'hotel';
  if (isTechnicianBusinessType(businessType)) return 'service';
  return usageTypes.includes(businessType) ? 'party' : 'hall';
}

/** 房型上选的来源与它管的业态对不对得上：对不上返回原因（保存时用，页面上也先提示） */
export function categoryProblem(source: RoomSource, businessTypes: readonly string[], directRooms = false): string | null {
  // 房型台账导入建的房型按房号直接管房间（迁移 910）：有直接指定的房间时可以一种业态都不管（服务端同一条，店主 2026-12-10 后台改细分房型的大类、板块）
  if (businessTypes.length === 0) return directRooms ? null : '请至少选一种业态';
  if (source === 'hotel') return businessTypes.length === 1 && businessTypes[0] === ROOM_BUSINESS_TYPE ? null : `「客房」这一类只管空间台账里的「${ROOM_BUSINESS_TYPE}」业态`;
  if (businessTypes.includes(ROOM_BUSINESS_TYPE)) return `「${ROOM_BUSINESS_TYPE}」业态按入住单算占用，只能放在来源是「客房」的房型里`;
  const tech = businessTypes.filter(isTechnicianBusinessType);
  if (source === 'service') {
    const rest = businessTypes.filter((t) => !isTechnicianBusinessType(t));
    return rest.length ? `「${rest.join('」「')}」不是技师服务类的业态，不能放在「技师服务的房间」里` : null;
  }
  return tech.length ? `「${tech.join('」「')}」是技师服务类的业态，要放在来源是「技师服务的房间」的房型里` : null;
}

export const MAX_CATEGORY_NAME = 12;
/** 大类最多几个字（迁移 981 的 CHECK） */
export const MAX_CATEGORY_GROUP = 12;
export const MAX_CATEGORY_TYPES = 20;

/** 默认的房型（迁移 190 给每家店建了一份；一家店一条都没有时后台可以按这份重建） */
export const DEFAULT_ROOM_CATEGORIES: { name: string; source: RoomSource; businessTypes: string[]; sortOrder: number }[] = [
  { name: '按摩房', source: 'service', businessTypes: ['按摩', '踩背', '头疗'], sortOrder: 10 },
  { name: '足浴房', source: 'service', businessTypes: ['足浴', '投影足浴'], sortOrder: 20 },
  { name: 'SPA 房', source: 'service', businessTypes: ['SPA'], sortOrder: 30 },
  { name: '休息大厅', source: 'hall', businessTypes: ['休息大厅', '休息区', '休息厅'], sortOrder: 40 },
  { name: '宠物轰趴房', source: 'party', businessTypes: ['宠物轰趴房'], sortOrder: 50 },
  // 第二份文档需求 3（店主 2026-12-09）：娱乐室（棋牌房）归康美养生、派对房归休闲娱乐，默认分成两个房型（已经建好的店照旧，页签按部门写业态）
  { name: '派对房', source: 'party', businessTypes: ['派对房'], sortOrder: 60 },
  { name: '娱乐室', source: 'party', businessTypes: ['娱乐室'], sortOrder: 65 },
  { name: '客房', source: 'hotel', businessTypes: ['客房'], sortOrder: 70 },
];

/** 按默认建房型时：已经设成台位的业态不进房型（一种业态只能是房间或台位，店主 2026-12-10），一种都不剩的房型不建 */
export function defaultCategoriesWithout(tableTypes: readonly string[]): typeof DEFAULT_ROOM_CATEGORIES {
  return DEFAULT_ROOM_CATEGORIES.map((d) => ({ ...d, businessTypes: d.businessTypes.filter((t) => !tableTypes.includes(t)) })).filter((d) => d.businessTypes.length > 0);
}

/**
 * 没归到任何房型的空间：卡片的 categoryKey 写这个。店主 2026-12-10 起不再出「其他」页签（只在「全部」里），
 * 后台房型那里列出这些业态、就地归到一个房型
 */
export const OTHER_CATEGORY_KEY = 'other';

export interface RoomCategory {
  id: number;
  name: string;
  source: RoomSource;
  businessTypes: string[];
  sortOrder: number;
  active: boolean;
  /** 版本号：修改时原样带回，对不上（刚被改过）就拒绝 */
  version: number;
  /** 房间点单能力开关（8.2.37）：这个房型开放的；null 为默认（水吧果吧开，餐饮只足浴房开） */
  orderOutlets: OrderSwitch[] | null;
  /** 房间编号开头字母（8.3.11）：后台「批量建房间」默认的编码前缀；null = 按业态的默认 */
  codePrefix: string | null;
  /** 大类（店主 2026-12-10，迁移 981）：同一个大类的房型在房态页上合成一个页签；空 = 自己就是一个大类 */
  groupName: string;
  /** 板块（存在房型台账「CRM模块」那一列）：单独设了的；null = 没设，按「按部门划分」的业态分 */
  department: RoomDepartment | null;
}

export interface RoomCategoriesAdmin {
  categories: RoomCategory[];
  /** 单间的点单开关（8.2.37）：空间台账里在用的空间（客房不在这里），orderOutlets 为 null 跟房型；
   *  categoryId 是这间房在房态页上归的房型（按房号直接指定的优先，其次按业态；都没有为 null），后台「房间」「点单开关」按它列 */
  spaces: {
    spaceId: number;
    /** 显示的房号：床位有床位号的是床位号，否则是空间编码 */
    code: string;
    /** 空间编码（台账里的房号；后台树上「改房号」改的是它） */
    spaceCode: string;
    /** 休息大厅的床位号（迁移 773）；没设为 null */
    bedNo: string | null;
    name: string;
    businessType: string;
    /** 这间在房态页上归的房型；台位、没归到房型的为 null */
    categoryId: number | null;
    /** 按房号直接指定的房型（迁移 910，后台树上「归哪个房型」改的是它）；null = 按业态归 */
    roomCategoryId: number | null;
    /** 是台位（业态选进了台位，店主 2026-12-10）：不归房型，后台树上列在「休闲娱乐 → 台位」下 */
    table: boolean;
    orderOutlets: OrderSwitch[] | null;
  }[];
  /** 空间台账里用到的业态与每种有几间在用的空间 */
  businessTypes: { type: string; spaces: number }[];
  /** 后台设成「开单即占用」的业态（派对房一类） */
  usageTypes: string[];
  /** 有空间、却没归到任何在用房型的业态（房态页上只在「全部」里，没有页签） */
  unmapped: string[];
  /** 每个房型现在有几间房、在哪个板块（split = 没单独设板块、房间按业态分在了两边）；home 是这个房型本身算哪个板块（后台列在哪一栏） */
  placement: { id: number; rooms: number; department: RoomDepartment | 'split'; home: RoomDepartment }[];
  /** 「按部门划分」里归休闲娱乐的业态（新建房型时板块的默认按它猜） */
  leisureTypes: string[];
  /** 台位的业态（店主 2026-12-10：PS5、台球、乒乓球这些，休闲娱乐页「台位」里开台；后台「开单即占用」里选进台位的）：不是房间，不归房型、不进「还没归到房型」 */
  tableTypes: string[];
}

export interface RoomCounts {
  total: number;
  free: number;
  inUse: number;
  dirty: number;
  maintenance: number;
  booked: number;
}
export const EMPTY_ROOM_COUNTS: RoomCounts = { total: 0, free: 0, inUse: 0, dirty: 0, maintenance: 0, booked: 0 };
/** 状态 → 数量里的哪一项 */
export const ROOM_COUNT_KEY: Record<RoomStatus, keyof RoomCounts> = { free: 'free', in_use: 'inUse', dirty: 'dirty', maintenance: 'maintenance', booked: 'booked' };

export interface RoomCategoryView {
  /** 页签的键：房型是 c<编号> */
  key: string;
  id: number | null;
  name: string;
  source: RoomSource;
  /** 大类的名字（没设的就是房型自己的名字）：房态页上同名的合成一个页签 */
  group: string;
  /** 这个房型在哪个板块（一间房都没有时页签放哪一页看它；有房间的照房间各自的） */
  department: RoomDepartment;
  counts: RoomCounts;
  /** 页签顶上的一句说明（客房功能没开、今天几张客房预约还没到店……）；没有为空 */
  hint: string | null;
}

/** 房间里的一张钟单（待上钟、上钟中，或这次登记里已经下钟的） */
export interface RoomSessionView {
  id: number;
  sessionNo: string;
  visitId: number;
  technicianId: number;
  techNo: string;
  techName: string;
  itemId: number;
  itemName: string;
  callType: CallType;
  clocks: number;
  minutes: number;
  status: 'waiting' | 'serving' | 'done';
  startedAt: string | null;
  /** 计划下钟时刻（上钟后才有） */
  plannedEnd: string | null;
  endedAt: string | null;
  /** 这张钟单有效明细的合计（分） */
  amount: number;
  /** 每钟的单价（续钟按它算；没有有效明细为 null） */
  unitPrice: number | null;
  /** 要技师到房核对手牌才能开始计时（8.2.37 第五项）；核对过的、不用核对的为 false */
  needsTagCheck: boolean;
}

/** 房间里的一位客人 */
export interface RoomGuestView {
  /** 登记单；钟房直接把钟派进这间房、没经房态中心登记的为 null（钟做完房间就转待清，不用退房） */
  registrationId: number | null;
  visitId: number;
  tagCode: string;
  /** 会员名或称呼；没有查看客人的权限时只有手牌号 */
  guest: string;
  /** 会员的档阶（「L3 观澜」）；散客、没定档的为 null */
  memberGradeLabel: string | null;
  sellerNo: string;
  sellerName: string;
  note: string;
  /** 客人过夜（重做第五批，PC25：按摩房、足浴房、SPA 房开单 / 续钟时选的） */
  overnight: boolean;
  /** 过夜的留夜确认单照片（福田店 FT-03，选填、开单时拍或开房以后补传）；没有为空数组 */
  overnightPhotos: RoomOvernightPhoto[];
  /** 登记的时刻（没有登记单的是钟单建的时刻） */
  since: string;
  /** 登记单的种类：普通、括单（技师自己约的客人）；钟房直接派进来的是普通 */
  kind: RegistrationKind;
  sessions: RoomSessionView[];
  /** 这次登记里几张钟单的金额合计 */
  amount: number;
  /** 这位客人手牌账单此刻的合计（都还没结；退房前预览用） */
  billAmount: number;
  /** 候排（8.2.37 第五项）：先开房、还没排技师——客人要做的项目；补排了技师或不是候排的为 null */
  pending: { itemId: number; itemName: string; tier: PriceTier | null; quantity: number } | null;
  /** 排队的钟（8.3.57 FL3，房2）：做完前一个接着做、还没派出去的，按排进去的先后 */
  queued: RoomQueuedClock[];
  /** 房态优化需求 6：开单时加入了 VIP 队列（候排补排技师时排在普通单前面）；vipLevel 是当时的会员等级（散客 0） */
  vip?: boolean;
  vipLevel?: number;
  /** 房态优化需求 3：这一单现在的提成人、扩钟人（只看房态的账号看不到，为空） */
  credits?: RoomCreditView[];
}

/** 排队的钟的派法：同一位技师接着做 / 到时候交给钟房按当时的轮钟派 */
export const QUEUE_MODES = ['same', 'rotation'] as const;
export type QueueMode = (typeof QUEUE_MODES)[number];
export const QUEUE_MODE_LABELS: Record<QueueMode, string> = { same: '同一位技师接着做', rotation: '到时候按轮钟派' };

/** 一个排队的钟（已经挂在手牌上，前一个下钟时派） */
export interface RoomQueuedClock {
  id: number;
  itemName: string;
  quantity: number;
  /** 挂在手牌上的金额（分） */
  amount: number;
  mode: QueueMode;
  /** 同一位技师接着做时是哪位（排进去那一刻；前一个钟换了技师的，到时候派给最后做的那位） */
  techNo: string | null;
  techName: string | null;
  /** 排在哪一张钟单后面 */
  afterSessionNo: string | null;
  /** 到点了没派成的原因（技师下了牌、停牌……），下一分钟再试；可以「现在就派」或退掉 */
  holdReason: string | null;
  createdAt: string;
}

export interface RoomMaintenance {
  reason: string;
  /** 预计完成时间 */
  expectedAt: string;
  at: string;
  byName: string;
}

export interface RoomBookingView {
  id: number;
  bookingNo: string;
  guest: string;
  guests: number;
  startsAt: string;
  endsAt: string;
}

export interface RoomCard {
  /** s<空间编号>；客房是 r<房间编号>（客房的卡片来自客房的房态看板） */
  key: string;
  categoryKey: string;
  kind: RoomSource;
  /** 空间台账里的空间；没挂空间的客房房间为 null */
  spaceId: number | null;
  /** 房号（空间编码；客房是房号） */
  code: string;
  /** 显示名（品牌名） */
  name: string;
  floor: string;
  businessType: string;
  capacity: number | null;
  status: RoomStatus;
  /** 房态行的版本号：改状态、换房、退房、并房时带上看到的这个，对不上（刚被别人动过）就拒绝；客房不用 */
  version: number;
  /** 技师服务的房间里的客人（先登记的在前） */
  guests: RoomGuestView[];
  /** 派对房等开着的使用单 */
  usage: UsageDetail | null;
  /** 这个业态设了计费（派对房等；没设的结束不收房费） */
  usagePriced: boolean;
  /** 客房：房态看板上的那一间（入住、入住单、改房态的对话框直接用它） */
  hotel: RoomBoardRoom | null;
  maintenance: RoomMaintenance | null;
  /** 从什么时候起待清；不是待清为 null */
  dirtySince: string | null;
  dirtyNote: string;
  /** 待清的房间上次的客人有没有过夜（福田店 FT-04：查房的人可以先不查过夜客人的房间）；不是待清为 false */
  dirtyOvernight: boolean;
  /** 今天订了这间、还没到店的预约（最早的一张） */
  booking: RoomBookingView | null;
  /** 休息大厅的分区（福田店 FT-15）；不是床位或没分区的为 null */
  hallZone: { id: number; name: string } | null;
  /** 虫洞位（福田店 FT-18）：这个空间是不是虫洞位；在用的那一张使用单 */
  wormhole: { stay: { id: number; tagCode: string; gender: 'male' | 'female'; fee: number; openedAt: string } | null } | null;
  /** 并房：一起的几间（含自己；第一间是主房）；没并房为空 */
  merged: { spaceId: number; code: string }[];
  /** 卡片上的四样：客人、技师、从什么时候起算已用时长、金额（没人用为 null） */
  guestText: string | null;
  techText: string | null;
  since: string | null;
  amount: number | null;
  /** 在用时的小状态：待排钟（8.2.37 候排，还没排技师）/ 待上钟 / 服务中 / 已下钟（待退房）；别的为 null */
  phase: 'await' | 'waiting' | 'serving' | 'done' | null;
  /** 服务中的计划下钟时刻（几张钟里最晚的） */
  plannedEnd: string | null;
  /** CRM 房态 P02 需求 2：钟都做完了、到这个时刻自动按退房收尾转待清（倒计时）；不自动的（过夜、还有钟、后台关了）为 null */
  autoDirtyAt: string | null;
  /** CRM 房态 P02 需求 11：归哪个部门（板块）——房态中心只显示康美部的，休闲娱乐的在「休闲娱乐」看与开单 */
  department: RoomDepartment;
  /** 房态点单（回测整改 P07）：房里现在的客人从房态点了几单、多少钱（退掉的不算）；没点过为 null */
  orders: RoomOrderSummary | null;
  /** 房态优化需求 7：待清的房间交给了谁打扫（在做的那一条）；没指排、不是待清的为 null */
  /** 需求 7：待清的房间上谁在扫（没指派为 null） */
  cleanTask?: RoomCleanTaskView | null;
  /** 这间房开放的点单（8.2.37 第六项：房型 / 单间的开关；账号还要有对应的下单权限） */
  orderOutlets: OrderSwitch[];
}

export interface RoomCenterBoard {
  serverTime: string;
  businessDate: string;
  categories: RoomCategoryView[];
  /** 全部房型合起来的数量（总览用） */
  total: RoomCounts;
  rooms: RoomCard[];
  /** 台位（店主 2026-12-10）：PS5、台球、乒乓球这些不是房间——不在 rooms 里（康美养生、休闲娱乐房间、项目安排都不列），
   *  单独给休闲娱乐页「台位」看维修、待清与预订；哪些业态算台位是后台「开单即占用」里选进台位的（一键建时自动加上） */
  tables: RoomCard[];
  /** 当天的预约单（8.1.44，《前台系统开发》「房态显示当天预约单」）：技师、派对房、客房三种，取消的不列；只为点单来看的为空 */
  todayBookings: RoomCenterBooking[];
  /** 福田店整改：后台设的三个时限（分钟）——换技师（FT-06）、撤房（FT-09）、下钟后免房费（FT-10） */
  limits: { swapTechMinutes: number; revokeMinutes: number; freeAfterClockOffMinutes: number };
  /** 休息大厅的分区（FT-15，后台设的；开单选床位按分区列） */
  hallZones: { id: number; name: string }[];
  /** 虫洞的费用项目（FT-18，后台「房态中心规则」里设的）；没设的为 null（不收费） */
  wormholeFee: { itemId: number; name: string; price: number } | null;
  /** 零售与杂项能挂的分类（FT-17，后台「房态中心规则」里设的） */
  goodsCategories: string[];
  /** 只看房态与手牌号（福田店 FT-13：康美部的账户）：卡片上没有项目、技师、金额、客人姓名，房间详情里没有历史与动作 */
  statusOnly: boolean;
  /** 8.2.37 第五项：技师到房核对手牌开着没有（后台「房态中心规则」）；候排超过几分钟提醒前台 */
  tagCheck: boolean;
  awaitTechAlertMinutes: number;
  /** CRM 房态 P01 需求 3：登记、同房加人、换房按房间核定人数拦（后台「房态中心规则」，默认开） */
  capacityCheck: boolean;
  /** CRM 房态 P02 需求 2、9：下钟后几分钟自动转待清（0 不自动）；点钟只选当班空闲的 */
  autoDirtyMinutes: number;
  designatedIdleOnly: boolean;
  /** 到房核对的异常（手牌填错了、还没处理的），前台与管理端看 */
  tagAlerts: RoomTagAlert[];
  /** 排队等房（1206-05）：还排着的、留了房的客人，按排队先后 */
  waits: RoomWaitView[];
  /** 房态优化需求 2：还没结束的客人提醒（到点待处理的、还没到点的），按提醒时刻；只看房态的账号为空 */
  reminders?: RoomReminderView[];
  /** 房态优化需求 6：VIP 队列的规则（后台「房态中心规则」） */
  vipQueue?: { enabled: boolean; byGrade: boolean; alertMinutes: number };
  /** 房态优化需求 10：不加入自动排房的房间（空间编号） */
  autoExcluded?: number[];
}

/** 技师到房核对手牌的一条异常（8.2.37 第五项：填的手牌号与钟单的客人对不上） */
export interface RoomTagAlert {
  id: number;
  spaceId: number | null;
  room: string;
  sessionNo: string;
  techNo: string;
  techName: string;
  expectedTag: string;
  enteredTag: string;
  staffName: string;
  at: string;
}

/** 房态页上的一张预约（只读；改、到店、取消在预约看板） */
export interface RoomCenterBooking {
  id: number;
  bookingNo: string;
  kind: BookingKind;
  status: BookingStatus;
  source: BookingSource;
  startsAt: string;
  endsAt: string;
  /** 客房电话预订保留到几点；别的为 null */
  holdUntil: string | null;
  /** 客人：会员名或登记的称呼；看不到客人信息的岗位写「客人」 */
  guest: string;
  guests: number;
  /** 约的什么：「足疗 · 8 号 小王」「P01 大包」「豪华大床房」 */
  target: string;
  /** 到店后的手牌、开的单（钟单、入住单、使用单）；还没有为 null */
  arrivalTagCode: string | null;
  serviceNo: string | null;
}

export const ROOM_EVENT_KINDS = [
  'register',
  'move_out',
  'move_in',
  'checkout',
  'extend',
  'merge',
  'unmerge',
  'dirty',
  'cleaned',
  'maintenance',
  'restore',
  // 福田店整改（2026-11-26，迁移 470）
  'revoke',
  'backfill',
  'room_fee',
  // 福田店整改批次 4（迁移 471）
  'add_item',
  'goods',
  'wormhole_in',
  'wormhole_out',
  'assign',
  'tag_check',
  // 8.3.57（迁移 830）：排队的钟（FL3，房2）、改已做完的安排（FL4，房5）
  'queue',
  'amend',
  // 房态功能优化（店主 2026-12-11，迁移 985）：设提醒、提醒处理完 / 取消、提成人 / 扩钟人、指派清扫
  'remind',
  'remind_end',
  'credit',
  'clean_assign',
] as const;
export type RoomEventKind = (typeof ROOM_EVENT_KINDS)[number];
export const ROOM_EVENT_LABELS: Record<RoomEventKind, string> = {
  register: '登记',
  move_out: '换房（换出）',
  move_in: '换房（换入）',
  checkout: '退房',
  extend: '加钟',
  merge: '并房',
  unmerge: '拆并',
  dirty: '标为待清',
  cleaned: '清洁完成',
  maintenance: '维修',
  restore: '恢复',
  revoke: '撤房',
  backfill: '补单',
  room_fee: '房费',
  add_item: '加项目',
  goods: '零售 / 杂项',
  wormhole_in: '虫洞入住',
  wormhole_out: '虫洞离开',
  assign: '补排技师',
  tag_check: '到房核对',
  queue: '排队的钟',
  amend: '改安排',
  remind: '设提醒',
  remind_end: '提醒处理',
  credit: '提成人 / 扩钟人',
  clean_assign: '指派清扫',
};

/** 登记单的种类（福田店整改 FT-07 括单、FT-19 补单；8.3.57 FL5 休息：休息大厅床位上休息、不带项目的客人） */
export const REGISTRATION_KINDS = ['normal', 'bracket', 'backfill', 'rest'] as const;
export type RegistrationKind = (typeof REGISTRATION_KINDS)[number];

/**
 * 房间动作（换房、退房、并房、拆并、维修、恢复、标待清、清洁完成）带的操作编号记下的那一条房间事件（8.1.16）：
 * 「结果待确认」时按编号查回的就是它（页面查回以后重新取看板）
 */
export interface RoomActionResult {
  eventId: number;
  spaceId: number;
  kind: RoomEventKind;
  at: string;
  replayed: boolean;
}

/** 房间历史的一行：房态中心自己的事件，加上这间房里的钟单（派钟、上钟、下钟）与使用单（开单、结束），按时间倒排 */
export interface RoomHistoryRow {
  /** 事件是 e<编号>，钟单、使用单推出来的各有前缀（只用来当列表的 key） */
  key: string;
  at: string;
  /** 「登记」「换房（换入）」「上钟」「结束使用」…… */
  label: string;
  text: string;
  staffName: string;
  /** 记在房态中心事件里的才有（用来着色） */
  kind: RoomEventKind | null;
}

export interface RoomHistory {
  spaceId: number;
  code: string;
  name: string;
  rows: RoomHistoryRow[];
}

/** 登记表单的选项之外，另两样要问服务端的：手牌上的客人、出单员的工号 */
export interface RoomGuestLookup {
  visitId: number;
  tagCode: string;
  zone: 'male' | 'female' | 'child';
  guest: string;
  memberGradeLabel: string | null;
  billAmount: number;
  /** 这位客人已经登记在哪间房（要先退房或换房）；没有为 null */
  registeredIn: string | null;
  /** 入场时刻（1205-13） */
  checkedInAt: string;
  /** CRM 房态 P03 需求 4：刷手牌后的客人信息面板（只读；只看这次在店的单） */
  profile: RoomGuestProfile;
}

/** 一类消费的合计：金额（分）、件数、最近一笔的时刻；没有为 0 / null */
export interface RoomGuestSpend {
  amount: number;
  count: number;
  lastAt: string | null;
}

/** 需求 4：手牌、姓名之外的几样——性别（按入场的区）、联系方式（会员的手机号，打码）、这次在店的消费（餐饮娱乐、按摩项目两类）、前台登记的备注（原样） */
export interface RoomGuestProfile {
  gender: string;
  phone: string | null;
  dining: RoomGuestSpend;
  massage: RoomGuestSpend;
  remark: string;
}

export interface RoomSellerLookup {
  no: string;
  name: string;
}

/** 退房前的预览：这间房里每位客人的账（都挂在手牌上，离店时在收银台结） */
export interface RoomCheckoutPreview {
  spaceId: number;
  code: string;
  version: number;
  guests: {
    registrationId: number;
    visitId: number;
    tagCode: string;
    guest: string;
    /** 这次登记里的钟单明细合计 */
    roomAmount: number;
    /** 手牌账单此刻的合计（没结） */
    billAmount: number;
    lines: { name: string; quantity: number; amount: number; technician: string | null }[];
    /** 还没下钟的钟单（要先下钟或取消派钟才能退房） */
    running: { sessionId: number; sessionNo: string; techNo: string; techName: string; status: 'waiting' | 'serving' }[];
  }[];
  /** 几位客人手牌账单的合计（退房时带回来核对：看过预览以后账又变了要重新看） */
  unpaidTotal: number;
  /**
   * 房费（福田店 FT-10 / FT-17）：这间房按时间计费时，按现在退房要收多少（退房时按那一刻重算，记在先登记的那位客人的手牌上）；
   * 这个业态没设计费为 null
   */
  roomFee: {
    amount: number;
    minutes: number;
    chargedMinutes: number;
    startsAt: string | null;
    freeMinutes: number;
    capped: boolean;
    tagCode: string;
    /** 店主 2026-12-11 追加第 2、3 条：catalog 按导入的房间价格（从开房起算）/ rule 按规则里的房费设置 */
    mode?: 'catalog' | 'rule';
    /** 价怎么写（「¥399 / 2 小时起，超时 ¥199 / 1 小时」） */
    priceText?: string;
    /** 起步价含多少分钟、超出规定时间多少分钟（过了宽限；没超为 0） */
    includedMinutes?: number | null;
    overMinutes?: number;
    /** 这一段里先在收银台结了账的客人已经收过的房费（分）；amount 已经扣掉它，只补差 */
    alreadyCharged?: number;
  } | null;
}

export const MAX_ROOM_NOTE = 100;
export const MAX_MAINTENANCE_REASON = 100;
export const MAX_SELLER_NO = 32;
/** 「项目安排」一次出单最多几行（CRM 房态 P04 需求 12；与房态中心一次安排几位同一个数，防敲错） */
export const ROOM_BATCH_MAX = 12;
/** 开始时间可以补记到多久以前（分钟）：客人已经做了一会儿才来登记 */
export const MAX_START_BACKDATE_MINUTES = 120;
/** 预计完成时间最远到多少天以后 */
export const MAX_MAINTENANCE_DAYS = 365;

export type RoomStartMode = 'now' | 'at' | 'later';
export const ROOM_START_LABELS: Record<RoomStartMode, string> = { now: '现在开始', at: '已经开始了', later: '稍后上钟' };

/** 已用时长：「35 分」「1 小时 20 分」 */
export function elapsedText(sinceIso: string, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - new Date(sinceIso).getTime()) / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} 小时${m ? ` ${m} 分` : ''}` : `${m} 分`;
}

/**
 * 康美部的账户（福田店 FT-13）：岗位是康美部的、或带「康美部」职责的（店主、店总除外）。房态中心对他们只给房态与客人的手牌号，
 * 项目、技师、金额、客人姓名、预约、房间历史都不给
 */
export const isRoomStatusOnly = (a: { role: string; position?: string | null; duties: readonly string[] }): boolean =>
  a.role !== 'owner' && a.role !== 'store_manager' && (!!a.position?.startsWith('kangmei.') || a.duties.includes('kangmei'));

const NOT_LOBBY = /电竞|网吧|网咖|游戏|机位|台球|桌球|斯诺克|乒乓|KTV|棋牌|麻将/i;
/**
 * 休息大厅一类（重做第五批，PC24）：不能同房加人、不能并房。按业态认：带「大厅」「大堂」「休息区」「休息厅」的；
 * 名字里带电竞、游戏、台球这类娱乐字眼的不算（店主 2026-12-11：「大厅电竞」是放在大厅里的电竞机位、按台计时，不是休息床位）
 */
export const isLobbyBusinessType = (businessType: string): boolean => /大厅|大堂|休息区|休息厅/.test(businessType) && !NOT_LOBBY.test(businessType);

/** 登记时问「客人是否过夜」的房间（重做第五批，PC25）：技师服务的房间里按摩、足浴、SPA 这几类（休息大厅不问） */
export const asksOvernight = (kind: RoomSource, businessType: string): boolean => kind === 'service' && !isLobbyBusinessType(businessType);

/**
 * 过夜客人的「留夜确认单」照片（福田店 FT-03 起叫留宿确认单，店主 2026-12-11 照门店的叫法改成留夜确认单）：
 * 选填、不挡开单；开单时就能拍，也能开房以后在房间详情里补传。挂在登记单上，挂上的不删
 */
export const NIGHT_SLIP = '留夜确认单';
/** 一位客人最多几张 */
export const NIGHT_SLIP_MAX = 6;
/** 开房以后多久以内能补传（小时；退了房也算） */
export const NIGHT_SLIP_HOURS = 72;

/** 一张留夜确认单照片（看板上每位客人的 overnightPhotos） */
export interface RoomOvernightPhoto {
  id: number;
  url: string;
  thumbUrl: string | null;
}

/** 房态中心搜索（重做第五批，PC26）：房号、房间名、客人手牌号、客人姓名，不分大小写、包含就算 */
export function matchesRoomSearch(r: Pick<RoomCard, 'code' | 'name' | 'guests' | 'guestText' | 'hotel'>, q: string): boolean {
  const k = q.replace(/\s+/g, '').toLowerCase();
  if (!k) return true;
  const hit = (s: string | null | undefined) => !!s && s.replace(/\s+/g, '').toLowerCase().includes(k);
  return hit(r.code) || hit(r.name) || hit(r.guestText) || r.guests.some((g) => hit(g.tagCode) || hit(g.guest)) || hit(r.hotel?.stay?.tagCode) || hit(r.hotel?.stay?.guestLabel);
}

/**
 * 房态中心的排序与过夜筛选（8.1.40，docs/V8140_B.md 第 1、2 节）：只在页面上排、筛，接口不变。
 * 「从小到大」就是原来的顺序（楼层、房号）；「从大到小」按房号倒排（数字按数值比，A102 在 A99 前面）。
 */
export type RoomOrder = 'asc' | 'desc';
export const ROOM_ORDER_LABELS: Record<RoomOrder, string> = { asc: '房号从小到大', desc: '房号从大到小' };

/**
 * 房态优化需求 8（店主 2026-12-11《房态功能优化需求开发文档》）：房间卡片按哪一样排——房号、房型名称、房态。
 * 只排页面上的卡片（作用于当前页签与筛选的结果），不改房间数据与房态口径。房号是原来的那一样（R-18）
 */
export const ROOM_SORT_KEYS = ['code', 'type', 'status'] as const;
export type RoomSortKey = (typeof ROOM_SORT_KEYS)[number];
export const ROOM_SORT_KEY_LABELS: Record<RoomSortKey, string> = { code: '房号', type: '房型', status: '房态' };
/** 方向按钮上的字：房号、房型「从小到大 / 从大到小」照原来的写法；房态是看板上状态小块的先后（空闲在前）与反过来 */
export function roomOrderLabel(key: RoomSortKey, order: RoomOrder): string {
  if (key === 'code') return ROOM_ORDER_LABELS[order];
  if (key === 'type') return order === 'asc' ? '房型 A→Z' : '房型 Z→A';
  return order === 'asc' ? '房态：空闲在前' : '房态：维修在前';
}

/** 这间房里有过夜的客人 */
export const isOvernightRoom = (r: { guests: readonly { overnight: boolean }[] }): boolean => r.guests.some((g) => g.overnight);

/** 按房态排的先后：能排房的在前（空闲、已预订），再是在用、待清、维修 */
const STATUS_SORT: readonly RoomStatus[] = ['free', 'booked', 'in_use', 'dirty', 'maintenance'];
const byCode = (a: { code: string }, b: { code: string }) => a.code.localeCompare(b.code, 'zh-Hans-CN', { numeric: true });

/**
 * 排房间卡片。key 不带是房号（8.1.40 原来的做法）：「从小到大」就是看板原来的顺序（楼层、房号），「从大到小」按房号倒排。
 * 房型（需求 8）：按房型名称排（中文按拼音，带数字的按数值），同一房型里照房号从小到大；倒过来只倒房型的先后。
 * 房态：按状态小块的先后（空闲、已预订、在用、待清、维修），同一状态里照房号从小到大；倒过来只倒状态的先后。
 * typeName：这间房的房型名称（页面按看板的房型给，没归房型的写业态）
 */
export function arrangeRooms<T extends { code: string; status?: RoomStatus; guests: readonly { overnight: boolean }[] }>(
  rooms: readonly T[],
  opts: { order: RoomOrder; overnightOnly: boolean; key?: RoomSortKey; typeName?: (r: T) => string },
): T[] {
  const list = opts.overnightOnly ? rooms.filter(isOvernightRoom) : [...rooms];
  const key = opts.key ?? 'code';
  const sign = opts.order === 'desc' ? -1 : 1;
  if (key === 'code') {
    if (opts.order === 'desc') list.sort((a, b) => -byCode(a, b));
    return list;
  }
  if (key === 'type') {
    const name = opts.typeName ?? (() => '');
    return list.sort((a, b) => sign * name(a).localeCompare(name(b), 'zh-Hans-CN', { numeric: true }) || byCode(a, b));
  }
  const rank = (r: T) => (r.status ? STATUS_SORT.indexOf(r.status) : STATUS_SORT.length);
  return list.sort((a, b) => sign * (rank(a) - rank(b)) || byCode(a, b));
}

/** 后台的休息大厅分区与床位（福田店 FT-15） */
export interface HallZonesAdmin {
  zones: { id: number; name: string; sortOrder: number; active: boolean; beds: number }[];
  /**
   * 休息大厅一类的空间（床位）与它在哪个分区。code 是空间编码（建好不能改）；bedNo 是自定义的床位号（8.2.37，没填为 null，显示空间编码）；
   * inUse：有进行中的手牌（改床位号只影响以后显示，历史单据不回写）
   */
  beds: { spaceId: number; code: string; bedNo: string | null; name: string; businessType: string; active: boolean; zoneId: number | null; inUse: boolean }[];
}

/**
 * 床位号（8.2.37，店主 2026-11-30《房态中心改造》第三项）：2～10 位字母或数字，去首尾空格、转大写；全店唯一，也不能与任何空间的编码重复。
 * 不填用空间编码（原来的自动编号）
 */
export const BED_NO_RE = /^[0-9A-Z]{2,10}$/;
export const normalizeBedNo = (v: string): string => v.trim().toUpperCase();
/** 床位显示的编号：自定义的床位号，没有就是空间编码 */
export const bedLabel = (b: { code: string; bedNo: string | null }): string => b.bedNo ?? b.code;
/** 改床位号的结果：最新的分区与床位；notice 为提醒（有进行中的手牌时） */
export interface HallBedSaved {
  admin: HallZonesAdmin;
  notice: string | null;
}

// ───────────────────────── 安排记录、改已做完的安排（8.3.57 FL4，房4 / 房5） ─────────────────────────

/** 改已做完的安排：改技师、改项目、改钟数、改为不收费、恢复收费 */
export const AMEND_KINDS = ['technician', 'item', 'clocks', 'free', 'restore'] as const;
export type AmendKind = (typeof AMEND_KINDS)[number];
export const AMEND_KIND_LABELS: Record<AmendKind, string> = { technician: '改技师', item: '改项目', clocks: '改钟数', free: '改为不收费', restore: '恢复收费' };

/** 安排记录的一行：今天营业日的一张钟单 */
export interface ArrangementRecord {
  sessionId: number;
  sessionNo: string;
  visitId: number;
  tagCode: string;
  /** 在哪间房（钟房派钟没选房间的为 null） */
  room: string | null;
  itemId: number;
  itemName: string;
  /** 这张钟单第一条明细的价格档（没有明细的为 null） */
  tier: PriceTier | null;
  technicianId: number;
  techNo: string;
  techName: string;
  callType: CallType;
  clocks: number;
  status: 'waiting' | 'serving' | 'done' | 'cancelled' | 'rejected';
  startedAt: string | null;
  endedAt: string | null;
  /** 这张钟单有效明细的合计（分）；改为不收费、退掉的是 0 */
  amount: number;
  /** 恢复收费时照挂的金额（最近一次一起作废的那几条的合计，分）；不能恢复收费的为 null */
  restoreAmount: number | null;
  /** 改成了哪一张（改技师、项目、钟数以后原来那张不再算）；没改过为 null */
  replacedBy: string | null;
  /** 现在能做的修改（客人已离店、账单锁了、改成了别的、还没做完的为空） */
  allowed: AmendKind[];
  /** 不能改的原因（能改时为 null） */
  blocked: string | null;
  amendments: { kind: AmendKind; reason: string; byName: string; at: string; amountBefore: number; amountAfter: number }[];
}
