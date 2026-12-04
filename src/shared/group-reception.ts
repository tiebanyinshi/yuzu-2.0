/**
 * 团队接待（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节）：管家套餐、团队预订、按预订分批发牌、负责人签字。
 * 服务端与页面共用的类型、文案与签名笔画的格式。
 */

/** 团队怎么买单：全部挂主手牌 / 部分挂主、其余自付 */
export const GROUP_PAY_MODES = ['all_master', 'partial_self'] as const;
export type GroupPayMode = (typeof GROUP_PAY_MODES)[number];
export const GROUP_PAY_MODE_LABELS: Record<GroupPayMode, string> = {
  all_master: '全部挂主手牌',
  partial_self: '部分挂主、其余自付',
};

export const GROUP_BOOKING_STATUSES = ['reserved', 'in_progress', 'completed', 'cancelled'] as const;
export type GroupBookingStatus = (typeof GROUP_BOOKING_STATUSES)[number];
export const GROUP_BOOKING_STATUS_LABELS: Record<GroupBookingStatus, string> = {
  reserved: '预订着',
  in_progress: '接待中',
  completed: '已结束',
  cancelled: '已取消',
};

export const GROUP_BOOKING_SOURCES = ['butler', 'walkin'] as const;
export type GroupBookingSource = (typeof GROUP_BOOKING_SOURCES)[number];
export const GROUP_BOOKING_SOURCE_LABELS: Record<GroupBookingSource, string> = { butler: '管家部', walkin: '现场' };

/** 部分自付时主手牌付哪些（门票、项目、项目分类；自付的项目优先） */
export interface GroupCoverRules {
  coverTicket: boolean;
  includedItemIds: number[];
  includedCategories: string[];
  selfPayItemIds: number[];
}
export const EMPTY_COVER_RULES: GroupCoverRules = { coverTicket: true, includedItemIds: [], includedCategories: [], selfPayItemIds: [] };

/** 这一项由主手牌付吗（部分自付时；全部挂主的都由主手牌付）。门票看 coverTicket；没有项目编号的（手动金额）自付 */
export function masterCovers(rules: GroupCoverRules, line: { ticket: boolean; itemId: number | null; category: string | null }): boolean {
  if (line.ticket) return rules.coverTicket;
  if (line.itemId === null) return false;
  if (rules.selfPayItemIds.includes(line.itemId)) return false;
  return rules.includedItemIds.includes(line.itemId) || (line.category !== null && rules.includedCategories.includes(line.category));
}

export const MAX_GROUP_SIZE = 500;
export const MAX_IMPORT_ROWS = 200;
export const GROUP_PACKAGE_CODE_PATTERN = /^[A-Za-z0-9_-]{1,16}$/;
export const GROUP_PHONE_PATTERN = /^[0-9+ -]{0,20}$/;

/** 签名笔画：SVG path 的 d，只许 M、L、数字、空格、小数点（不存整段 SVG，页面自己套外框画） */
export const SIGNATURE_PATH_PATTERN = /^[ML0-9 .]+$/;
export const MAX_SIGNATURE_PATH = 131_072;
export const SIGNATURE_SIZE = { minW: 50, maxW: 2000, minH: 30, maxH: 1000 } as const;

export interface GroupPackage {
  id: number;
  code: string;
  name: string;
  ticketTypeId: number | null;
  ticketTypeName: string | null;
  defaultPayMode: GroupPayMode;
  rules: GroupCoverRules;
  perPersonPriceCents: number | null;
  note: string;
  active: boolean;
  updatedAt: string;
  updatedByName: string;
}

export interface GroupSignature {
  id: number;
  signerName: string;
  signerRole: 'team_leader' | 'payer' | 'guest';
  path: string;
  width: number;
  height: number;
  terms: string;
  signedAt: string;
  operatorName: string;
}

/** 这个团已发的一张牌 */
export interface GroupIssuedVisit {
  visitId: number;
  visitNo: string;
  tagCode: string;
  zone: 'male' | 'female' | 'child';
  status: 'open' | 'settled' | 'cancelled';
  guestLabel: string;
  memberName: string | null;
  master: boolean;
  checkedInAt: string;
}

export interface GroupBookingSummary {
  id: number;
  bookingNo: string;
  businessDate: string;
  teamName: string;
  leaderName: string;
  leaderPhone: string;
  expectedCount: number;
  /** 已发几张（撤销的不算） */
  issuedCount: number;
  /** 还在店几张 */
  openCount: number;
  packageId: number | null;
  packageName: string | null;
  ticketTypeId: number | null;
  ticketTypeName: string | null;
  payMode: GroupPayMode;
  rules: GroupCoverRules;
  specialRequirements: string;
  source: GroupBookingSource;
  status: GroupBookingStatus;
  signed: boolean;
  butlerName: string | null;
  createdAt: string;
}

export interface GroupBookingDetail extends GroupBookingSummary {
  visitGroupId: number | null;
  groupNo: string | null;
  masterTagCode: string | null;
  visits: GroupIssuedVisit[];
  signatures: GroupSignature[];
  closeReason: string | null;
}

/** 选项：项目与分类（编辑套餐的「主手牌付哪些」用） */
export interface GroupPackageOptions {
  items: { id: number; name: string; category: string }[];
  categories: string[];
  ticketTypes: { id: number; name: string }[];
}

/** 还能发几张 */
export const remainingOf = (b: Pick<GroupBookingSummary, 'expectedCount' | 'issuedCount'>) => Math.max(0, b.expectedCount - b.issuedCount);

/** 签字时给负责人看的确认内容（服务端按当时的预订生成，页面照着显示） */
export function signatureTerms(b: Pick<GroupBookingSummary, 'bookingNo' | 'teamName' | 'leaderName' | 'expectedCount' | 'payMode' | 'packageName' | 'specialRequirements'>): string {
  const lines = [
    `团队「${b.teamName}」（预订号 ${b.bookingNo}）`,
    `负责人：${b.leaderName}`,
    `人数：${b.expectedCount} 人`,
    `买单方式：${GROUP_PAY_MODE_LABELS[b.payMode]}`,
    ...(b.packageName ? [`套餐：${b.packageName}`] : []),
    ...(b.specialRequirements ? [`特殊要求：${b.specialRequirements}`] : []),
    b.payMode === 'all_master' ? '本人确认：团队成员在店的消费都记在主手牌上，由主手牌离场时统一结清。' : '本人确认：套餐内的项目记在主手牌上统一结清，套餐外的由成员各自结清。',
  ];
  return lines.join('\n');
}
