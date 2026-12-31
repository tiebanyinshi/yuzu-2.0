/**
 * 团队接待（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节）：管家套餐、团队预订、按预订分批发牌、负责人签字。
 * 服务端与页面共用的类型、文案与签名笔画的格式。
 */

import { calendarDateOf, clockTextOf } from './business-date';
import { PRICE_TIERS, type PriceTier } from './catalog';
import { serviceFeeOf } from './frontdesk-billing';
import { formatYuan } from './money';
import { serviceFeeText } from './table-charges';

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

/**
 * 团队预订给人看的状态（1206-02，店主 2026-12-06「已经离场的团队状态还是接待中」）：接待中、已发张数到了预计人数、
 * 团里没人在店（都结了账）的算「已结束」。库里照旧记接待中——反结账、调大人数以后自动回到「接待中」，不另写库；
 * 与发卡台「没结束的团队」不再列它是同一个口径（1205-07，服务端 listBookings 的 allLeft）。没发齐的要手动结束
 */
export function groupBookingShownStatus(b: { status: GroupBookingStatus; issuedCount: number; expectedCount: number; openCount: number }): GroupBookingStatus {
  return b.status === 'in_progress' && b.issuedCount >= b.expectedCount && b.openCount === 0 ? 'completed' : b.status;
}

/** 没发齐、发过的人都走了（1206-02）：不自动结束（后面的人可能还会来），团队预订页给一个「结束」 */
export function groupBookingCanEnd(b: { status: GroupBookingStatus; issuedCount: number; expectedCount: number; openCount: number }): boolean {
  return b.status === 'in_progress' && b.issuedCount > 0 && b.issuedCount < b.expectedCount && b.openCount === 0;
}

export const GROUP_BOOKING_SOURCES = ['butler', 'walkin'] as const;
export type GroupBookingSource = (typeof GROUP_BOOKING_SOURCES)[number];
export const GROUP_BOOKING_SOURCE_LABELS: Record<GroupBookingSource, string> = { butler: '管家部', walkin: '现场' };

/**
 * 部分自付时主手牌付哪些。1206-10 起的套餐是一张清单（lines，每人一份）：清单里的份数挂主手牌，超出的自付；
 * 1206-10 以前建的套餐与预订没有清单，照旧按门票、项目、项目分类（自付的项目优先），走到结清为止
 */
export interface GroupCoverRules {
  coverTicket: boolean;
  includedItemIds: number[];
  includedCategories: string[];
  selfPayItemIds: number[];
  /** 套餐清单（1206-10）：有就按清单分，上面四项不看 */
  lines?: GroupQuotaLine[];
}

// ── 套餐清单（1206-10，店主 2026-12-06「照美团套餐那样：门票 + 项目，各带数量」；数量按每人一份，RE10） ──

export const MAX_PACKAGE_LINES = 30;
export const MAX_PACKAGE_QTY = 99;

/**
 * 套餐清单的一行：门票种类 × 数量，或具体项目（带档位）× 数量。name、unitCents 是存套餐时价目表上的（分；门票按 12 小时档），
 * 预订建的时候整份抄过去，之后改价目、改套餐都不影响已建的预订
 */
export interface GroupQuotaLine {
  kind: 'ticket' | 'item';
  /** 门票：票种编号；项目：项目编号 */
  refId: number;
  /** 项目的档位；门票为 null */
  tier: PriceTier | null;
  /**
   * 不按档位对（读的时候算，不存）：菜品 SKU 表第 3 批 3d（SM11）起菜只有一个售价，清单里存的档位（升级前的专业、优选）与以后点的「标准」
   * 照样算同一项、全额抵；升级前已挂的明细照原档位，也照样对得上。服务端 group-deal.ts 的 withDishAnyTier 给菜标上
   */
  anyTier?: boolean;
  /** 给人看的名字（多档项目带档位，例如「瑞典舒压（专业）」） */
  name: string;
  qty: number;
  unitCents: number;
}

/** 存着的清单（jsonb）读出来：格式不对的行不认；不是数组（旧套餐、没清单）为 null */
export const storedQuota = (raw: unknown): GroupQuotaLine[] | null =>
  Array.isArray(raw)
    ? raw.flatMap((x: Partial<GroupQuotaLine>) =>
        (x?.kind === 'ticket' || x?.kind === 'item') && Number(x.refId) > 0 && Number(x.qty) > 0
          ? [
              {
                kind: x.kind,
                refId: Number(x.refId),
                tier: (PRICE_TIERS as readonly string[]).includes(x.tier ?? '') ? x.tier! : null,
                qty: Number(x.qty),
                name: String(x.name ?? ''),
                unitCents: Number(x.unitCents ?? 0),
              },
            ]
          : [],
      )
    : null;

/** 清单的每人套餐价（分）= 各行 单价 × 数量 之和 */
export const quotaTotal = (lines: readonly Pick<GroupQuotaLine, 'qty' | 'unitCents'>[]) => lines.reduce((n, l) => n + l.qty * l.unitCents, 0);

/** 一行字写清套餐含什么：「含餐门票 ×1、瑞典舒压（专业）×1」 */
export const quotaText = (lines: readonly Pick<GroupQuotaLine, 'name' | 'qty'>[]) => lines.map((l) => `${l.name} ×${l.qty}`).join('、');

/** 这位团员账上的一笔（分账用）：门票按票种对，项目按项目编号对；手动金额等对不上的 refId 为 null */
export interface QuotaCharge {
  kind: 'ticket' | 'item';
  refId: number | null;
  tier: PriceTier | null;
  quantity: number;
  /** 折后金额（分） */
  amount: number;
}

/**
 * 按套餐清单算每一笔里主手牌付多少（分），其余自付（1206-10，每人一份；纯函数，tests/group-package-1206-unit.test.ts）。
 *   · 项目：同一个项目、同一个档位的，清单里的份数全额挂主；同一个项目换了档位（例如专业换优选）的，主手牌付清单上的单价、差价自付；
 *     标了 anyTier 的（菜只有一个售价，3d）不看档位，同一个项目就全额挂主；
 *   · 门票：同一个票种的全额挂主；换了票种的，主手牌付清单上那张票的单价、超出的自付；
 *   · 清单里没有的、份数用完了的，自付。按账上的先后顺序用份数，同一个档位的先用
 */
export function quotaCover(quota: readonly GroupQuotaLine[], charges: readonly QuotaCharge[]): number[] {
  const left = quota.map((q) => q.qty);
  return charges.map((c) => {
    if (c.refId === null || c.amount <= 0 || c.quantity <= 0) return 0;
    const exact = (q: GroupQuotaLine) => q.refId === c.refId && (c.kind === 'ticket' || q.anyTier === true || q.tier === c.tier);
    const near = (q: GroupQuotaLine) => (c.kind === 'ticket' ? true : q.refId === c.refId);
    const order = [...quota.keys()].filter((i) => quota[i]!.kind === c.kind && near(quota[i]!)).sort((a, b) => Number(!exact(quota[a]!)) - Number(!exact(quota[b]!)));
    let units = c.quantity;
    let fullUnits = 0;
    let capped = 0;
    for (const i of order) {
      if (units === 0) break;
      const u = Math.min(left[i]!, units);
      if (u === 0) continue;
      left[i]! -= u;
      units -= u;
      if (exact(quota[i]!)) fullUnits += u;
      else capped += Math.min(quota[i]!.unitCents * u, Math.floor((c.amount * u) / c.quantity));
    }
    const full = fullUnits === c.quantity ? c.amount : Math.floor((c.amount * fullUnits) / c.quantity);
    return Math.min(c.amount, full + capped);
  });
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
  /** 清单套餐（1206-10）的 rules.lines 是按现在的价目表算的（名字、单价）；建预订时服务端照这一份抄 */
  rules: GroupCoverRules;
  /** 清单套餐为每人套餐价（清单合计，按现在的价目表）；旧套餐是录的每人参考价 */
  perPersonPriceCents: number | null;
  /** 每人优惠价（分，店主 2026-12-11，迁移 874）；null = 没设，按门市价（含服务费，见 packageListCents）。只有清单套餐有 */
  dealPriceCents: number | null;
  /** 是清单套餐（1206-10）；旧套餐重新编辑保存以后变成清单 */
  listed: boolean;
  /** 前台规则的服务费比例（万分之几，店主 2026-12-13）：清单套餐的门市价 = 清单合计 + 服务费。升级前的服务端没有，当 0 */
  serviceFeeBp?: number;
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
  /** 团队成员已先离场（挂主离场，等团队一起结账；1205-06 起先离场的不能设成主手牌） */
  leftEarly: boolean;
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
  /**
   * 每人成交价（分，店主 2026-12-11，迁移 874）：建预订时照套餐优惠价抄（没设的抄门市价 = 清单合计 + 服务费，店主 2026-12-13），管家能改；
   * 没选清单套餐的为 null。这一期只写进确认单、团队卡片，结账照旧按账单算
   */
  dealPriceCents: number | null;
  /** 保底人数：实到少于它按它算；null = 不设 */
  minCount: number | null;
  /** 附加优惠（包房、PS5 之类），一行一句话；写进确认单，结账由收银员照确认单手动处理 */
  extras: string[];
  /** 前台规则的服务费比例（万分之几，店主 2026-12-13）：门市价 = 记下的清单合计 + 服务费。升级前的服务端没有，当 0 */
  serviceFeeBp?: number;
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

/** 选项：编辑套餐清单用的项目（各档价格）与票种（1206-10） */
export interface GroupPackageOptions {
  /** price：项目单价（分；2026-12-04 收银需求 04 按价位区分按摩等项目）；prices：各档价格（1206-10，按标准、专业、优选排）；要技师的项目档位叫「专业 / 资深」 */
  items: { id: number; name: string; category: string; price: number; technicianRequired?: boolean; prices?: { tier: PriceTier; price: number }[] }[];
  categories: string[];
  /** price12h：12 小时档的价（分，1206-10 清单按它算） */
  ticketTypes: { id: number; name: string; price12h?: number }[];
  /** 前台规则的服务费比例（万分之几，店主 2026-12-13）：编辑框的门市价 = 清单合计 + 服务费。升级前的服务端没有，当 0 */
  serviceFeeBp?: number;
}

/** 还能发几张 */
export const remainingOf = (b: Pick<GroupBookingSummary, 'expectedCount' | 'issuedCount'>) => Math.max(0, b.expectedCount - b.issuedCount);

// ── 每人优惠价、成交价与总价确认单（店主 2026-12-11，docs/GROUP_DEAL_PRICE.md，PENDING_DECISIONS TD1 起） ──

/** 附加优惠最多几行、每行最多几个字 */
export const MAX_GROUP_EXTRAS = 10;
export const MAX_GROUP_EXTRA_LEN = 40;

/**
 * 清单套餐的每人门市价（店主 2026-12-13「原价应该包含服务费，团队套餐是一口价」）= 清单合计 + 服务费（前台规则的比例，按现在的比例）。
 * 优惠价、成交价是含服务费的一口价（TD5），门市价也含服务费才能比；不收服务费（比例 0、升级前的服务端没给比例）就是清单合计
 */
export function packageListCents(sumCents: number, bp: number | undefined): number {
  return sumCents + serviceFeeOf(sumCents, bp ?? 0);
}

/** 门市价怎么来的：「清单合计 ¥946.00 + 服务费 10% ¥94.60」；不收服务费为 null */
export function packageListText(sumCents: number, bp: number | undefined): string | null {
  const fee = serviceFeeOf(sumCents, bp ?? 0);
  return fee > 0 ? `清单合计 ${formatYuan(sumCents)} + ${serviceFeeText(bp ?? 0)} ${formatYuan(fee)}` : null;
}

/** 「6.9 折」：成交价 / 门市价，四舍五入到一位小数；没打折（成交价不低于门市价）或门市价为 0 时为 null */
export function discountRateText(dealCents: number, listCents: number): string | null {
  if (listCents <= 0 || dealCents >= listCents) return null;
  const tenths = Math.round((dealCents * 100) / listCents);
  return `${tenths % 10 === 0 ? tenths / 10 : (tenths / 10).toFixed(1)} 折`;
}

/** 这张预订的报价（分）：门市价 = 预订记下的清单合计 + 服务费（店主 2026-12-13）；没有成交价（没选清单套餐）为 null */
export interface BookingQuote {
  /** 每人门市价（清单合计 + 服务费，packageListCents） */
  listCents: number;
  /** 门市价里的服务费（不收为 0） */
  feeCents: number;
  /** 每人成交价 */
  dealCents: number;
  /** 每人省多少（成交价高于门市价时为 0） */
  saveCents: number;
  /** 「6.9 折」；没打折为 null */
  rateText: string | null;
  expectedCount: number;
  minCount: number | null;
  /** 按几人算预计总价：max(预计人数, 保底人数) */
  billedCount: number;
  /** 预计总价 = 成交价 × max(预计人数, 保底人数) */
  estimateCents: number;
  /** 最低总价 = 成交价 × 保底人数；没设保底为 null */
  minimumCents: number | null;
}

export function bookingQuote(b: Pick<GroupBookingSummary, 'dealPriceCents' | 'minCount' | 'expectedCount' | 'rules' | 'serviceFeeBp'>): BookingQuote | null {
  if (b.dealPriceCents === null || !b.rules.lines) return null;
  const sum = quotaTotal(b.rules.lines);
  const listCents = packageListCents(sum, b.serviceFeeBp);
  const billedCount = Math.max(b.expectedCount, b.minCount ?? 0);
  return {
    listCents,
    feeCents: listCents - sum,
    dealCents: b.dealPriceCents,
    saveCents: Math.max(0, listCents - b.dealPriceCents),
    rateText: discountRateText(b.dealPriceCents, listCents),
    expectedCount: b.expectedCount,
    minCount: b.minCount,
    billedCount,
    estimateCents: b.dealPriceCents * billedCount,
    minimumCents: b.minCount === null ? null : b.dealPriceCents * b.minCount,
  };
}

/** 一句话写清每人价：「每人 ¥660.00（门市价 ¥946.00，7 折）」；没打折的只写一个价 */
export function dealPriceText(dealCents: number, listCents: number): string {
  const rate = discountRateText(dealCents, listCents);
  return rate ? `每人 ${formatYuan(dealCents)}（门市价 ${formatYuan(listCents)}，${rate}）` : `每人 ${formatYuan(dealCents)}`;
}

/** 确认单的内容（页面照它画成图片，测试照它核对文字）：抬头、逐行的「项 · 内容」、附加优惠、结算说明、落款 */
export interface ConfirmationSheet {
  storeName: string;
  title: string;
  rows: { label: string; value: string; strong?: boolean }[];
  extras: string[];
  notes: string[];
  footer: string;
}

export function confirmationSheet(
  b: Pick<
    GroupBookingSummary,
    | 'bookingNo'
    | 'businessDate'
    | 'teamName'
    | 'leaderName'
    | 'leaderPhone'
    | 'expectedCount'
    | 'packageName'
    | 'payMode'
    | 'rules'
    | 'dealPriceCents'
    | 'minCount'
    | 'extras'
    | 'specialRequirements'
    | 'serviceFeeBp'
  >,
  o: { storeName: string; operatorName: string; generatedAt: string },
): ConfirmationSheet {
  const q = bookingQuote(b);
  const rows: ConfirmationSheet['rows'] = [
    { label: '预订号', value: b.bookingNo },
    { label: '日期', value: b.businessDate },
    { label: '团队', value: b.teamName },
    { label: '负责人', value: `${b.leaderName}${b.leaderPhone ? ` · ${b.leaderPhone}` : ''}` },
    { label: '套餐', value: b.packageName ?? '没选套餐' },
  ];
  if (b.rules.lines?.length) rows.push({ label: '每人含', value: quotaText(b.rules.lines) });
  if (q) {
    // 店主 2026-12-13：门市价含服务费，与含服务费的成交价一起比
    rows.push({ label: '每人门市价', value: `${formatYuan(q.listCents)}${q.feeCents > 0 ? '（含服务费）' : ''}` });
    rows.push({ label: '每人成交价', value: `${formatYuan(q.dealCents)}${q.saveCents > 0 ? `（每人省 ${formatYuan(q.saveCents)}${q.rateText ? `，${q.rateText}` : ''}）` : ''}`, strong: true });
  }
  rows.push({ label: '人数', value: `预计 ${b.expectedCount} 人${b.minCount !== null && q ? ` · 保底 ${b.minCount} 人` : ''}` });
  if (q) {
    rows.push({ label: '预计总价', value: `${formatYuan(q.estimateCents)}（${formatYuan(q.dealCents)} × ${q.billedCount} 人）`, strong: true });
    if (q.minimumCents !== null) rows.push({ label: '最低总价', value: `${formatYuan(q.minimumCents)}（按保底 ${q.minCount} 人）` });
  }
  rows.push({ label: '买单方式', value: GROUP_PAY_MODE_LABELS[b.payMode] });
  if (b.specialRequirements) rows.push({ label: '特殊要求', value: b.specialRequirements });
  const notes = q
    ? [q.minCount !== null ? `按实到人数结算，不少于保底 ${q.minCount} 人。` : '按实到人数结算。', '套餐每人一份，价格已含服务费；没用完的部分不退。', '套餐外的消费按门市价另计。']
    : ['按实际消费结算。'];
  return {
    storeName: o.storeName,
    title: '团队预订确认单',
    rows,
    extras: b.extras,
    notes,
    footer: `生成于 ${o.generatedAt} · 经办 ${o.operatorName}`,
  };
}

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

/**
 * 团队成员先离场的分账（8.3.39 I09，docs/CASHIER_V8326.md 第 31 节）：这张手牌此刻的账单哪些由主手牌付、哪些自付。
 * 全部挂主的都由主手牌付；主手牌自己的都算主手牌的。金额都是单项打折以后的（分）；团购券、整单调整在最后一起结账时照常算
 */
export interface TeamSplitLine {
  /** 账单明细编号；门票（按此刻计的那一张）为 null */
  lineId: number | null;
  name: string;
  /** 折后金额 */
  amount: number;
  payer: 'master' | 'self';
}

export interface TeamSplitMember {
  visitId: number;
  tagCode: string;
  guestLabel: string;
  master: boolean;
  /** 先离场了（还在团里等最后一起结账） */
  left: boolean;
}

export interface TeamSplit {
  visitId: number;
  tagCode: string;
  groupId: number;
  bookingNo: string;
  /**
   * 团队套餐按成交价收（店主 2026-12-11 TD7）：每人成交价（分）；不是、升级前的服务端为 null / 没有。
   * 有的团员不能「本人全部自己结清」（TD8），套餐由主手牌最后一起结
   */
  dealPrice?: number | null;
  teamName: string;
  payMode: GroupPayMode;
  /** 这张是主手牌 */
  master: boolean;
  masterTagCode: string | null;
  /** 已经离场的时刻（没离场为 null） */
  leftAt: string | null;
  /**
   * CX97（店主 2026-12-16）：反结账重结、还没离场的——门票已按第一次结账那一刻计（不随离场往后挪），团员结账时离场时刻也记成它。
   * 别的（没反结账过、已经离场的）为 null；升级前的服务端没有
   */
  ticketFixedAt?: string | null;
  lines: TeamSplitLine[];
  /** 主手牌付的、自付的合计（折后；自付的含 selfFee） */
  masterAmount: number;
  selfAmount: number;
  /**
   * 自付里含的服务费（分，CX94 店主 2026-12-14：自己付的那几行的服务费自己付，团员结账时一起收；也在 lines 里一行 payer 'self'）。
   * 不收服务费、全部挂主的为 0；升级前的服务端没有
   */
  selfFee?: number;
  /**
   * CX100：登记在这张牌上的团购券抵他自己付的多少（分，挂主的不用团员的券抵）；needPrepay 已扣掉它。
   * selfAmount 是扣券以前的（服务费按扣完券的算）。没有券、主手牌为 0，升级前的服务端没有
   */
  groupBuyAmount?: number;
  /**
   * CX104：团员结账打的会员折扣（按他本人的档阶、只打他自己付的那几行里省得最多的一种）；needPrepay 已扣掉它，券抵的是折完剩下的。
   * selfAmount 是打折以前的（服务费按折完的算）。已离场的是离场时存的那一份。没有能打的、主手牌为 null，升级前的服务端没有
   */
  memberDiscount?: import('./leave-discount').LeaveMemberDiscount | null;
  /** 登记着的几张各抵他自己付的多少（按登记先后；主手牌的不在这里算） */
  groupBuys?: { holdId: number; code: string; amount: number }[];
  /** 这张牌上押着的预付（结账时抵应收的：现金类与挂账；储值扣的结账时退回原卡，不算） */
  prepaid: number;
  /** CX95：团员结账时已抹掉的零头（记在押着的预付上，分）；needPrepay 已扣掉它。没有为 0，升级前的服务端没有 */
  prepaidRoundOff?: number;
  /** 主手牌先离场：全团此刻应收（在店的牌一起算，单项打折、团购券扣过）与全团押着的预付 */
  teamDue: number | null;
  teamPrepaid: number | null;
  /** 离场前还要收的预付（部分自付：自付减已预付、减已抹的零头；主手牌：全团应收减全团已预付）；0 = 可以直接离场。抹零以前的数（这次抹多少看 TeamLeavePlan.roundOffs） */
  needPrepay: number;
  /** 收预付时用的种类：成员收「预付当前消费」，主手牌收「团队主牌预付」 */
  prepayKind: 'current_bill_prepay' | 'group_master_prepay';
  /** 不能离场的原因（有就不能办，按顺序说第一条） */
  /**
   * 主手牌先走：在店还没选票种的成员手牌（收银台排查 2026-12-05 #11）。他们的门票不在 teamDue 里，照 CQ15 由最后结账的人补；
   * 只为提示收银员，不拦。不是主手牌、升级前的服务端没有这一项
   */
  noTicketTags?: string[];
  blockers: string[];
  members: TeamSplitMember[];
  /**
   * 收银台改版 CX23：主手牌（负责人）先走时定金怎么估（主手牌才有；升级前的服务端没有）：全团此刻应收，套餐团再比「套餐价 × 人数」，取大的。
   * needPrepay = 估的数 − 团里已押的现金类预付；收银员可以往上改、不能往下改
   */
  estimate?: TeamPrepayEstimate | null;
  /** 收银台改版 CX24：负责人已先离场的团——挂主的合计与定金 + 预授权（没离场的、升级前的服务端为空） */
  exposure?: TeamExposure | null;
}

/** CX104：他自己付的减掉会员折扣（团购券、已预付、抹零以前）；账单上「本人应付」的大字写它，省多少写在下面 */
export const selfNetOf = (s: Pick<TeamSplit, 'selfAmount' | 'memberDiscount'>): number => s.selfAmount - (s.memberDiscount?.amount ?? 0);

/**
 * 收银台按勾选结账（店主 2026-12-12 CX78、CX80，`docs/CASHIER_REVAMP.md` 第 12.7 节）：勾的几张团员一起离场的核对
 * （GET /api/frontdesk/team-leave-plan?ids=…，服务端离场时在锁里同一个算法再算一遍）。一张时与 team-split 同一个数
 */
export interface TeamLeavePlan {
  /** 按勾的先后，每张的分账（口径同 team-split） */
  splits: TeamSplit[];
  /**
   * 这次每张要收的（分），与 splits 同序。一般就是各张的 needPrepay；主手牌已先走、部分自付的团，每张照单张的口径按全团还差的封顶，
   * 几张合起来也只补到全团还差的（前一张收了，后一张就少补）
   */
  pays: number[];
  /** pays 合计：自付还差的（抹零以前） */
  needPrepay: number;
  /**
   * CX95（店主 2026-12-14 验收：团员应付 ¥12.10、抹零到元，该收 ¥12）：这次按门店的自动抹零每张抹掉多少（与 splits 同序；几张合起来抹一次零，
   * 零头按张记，leaveRoundOffs）。roundOff 是合计；collect = needPrepay − roundOff 是这次真收的钱。升级前的服务端没有（当 0）
   */
  roundOffs?: number[];
  roundOff?: number;
  collect?: number;
  /** 转给主手牌、自己付的合计（分） */
  masterAmount: number;
  selfAmount: number;
  /** CX100：这几张的团购券一共抵了自己付的多少（分）；升级前的服务端没有 */
  groupBuyAmount?: number;
  /** CX104：这几张打的会员折扣一共省了多少（分，各打各的）；升级前的服务端没有 */
  memberDiscountAmount?: number;
  /** 不能一起离场的原因（每张的写明牌号；整笔的：跨团、勾了主手牌、勾的是最后还在店的几位） */
  blockers: string[];
}

/**
 * CX78、CX79：按勾的几张定 F12 走哪条——团员离场（leave）还是照常结账（pay）。plan 为 null（有一张不在团里）照常结账；
 * 跨团、勾了主手牌、勾的里面有已经离场的、勾的就是团里最后还在店的几位，都照常结账（主手牌最后结、整团一起结由结账那边拦）
 */
export function leaveRouteOf(plan: Pick<TeamLeavePlan, 'splits'> | null): 'leave' | 'pay' {
  const splits = plan?.splits ?? [];
  if (splits.length === 0) return 'pay';
  if (new Set(splits.map((s) => s.groupId)).size > 1) return 'pay';
  if (splits.some((s) => s.master || s.leftAt)) return 'pay';
  const ids = new Set(splits.map((s) => s.visitId));
  return splits[0]!.members.some((m) => !m.left && !ids.has(m.visitId)) ? 'leave' : 'pay';
}

/**
 * CX97（店主 2026-12-16）：团员结账以后门票停在哪儿。平常是「门票停在此刻」；反结账重结的门票已按第一次结账那一刻计（不往后挪），
 * 写出那一刻（门店时区「月-日 时:分」；日子按自然日，零点切换，不按营业日；timeZone 页面传 displayTimeZone()）。几张一起、有的反结账重结有的没有，两样都写
 */
export function leaveTicketText(splits: readonly Pick<TeamSplit, 'tagCode' | 'ticketFixedAt'>[], timeZone: string): string {
  const fixed = splits.filter((s): s is typeof s & { ticketFixedAt: string } => !!s.ticketFixedAt);
  if (fixed.length === 0) return '门票停在此刻';
  const at = (iso: string) => `${calendarDateOf(new Date(iso), timeZone).slice(5)} ${clockTextOf(new Date(iso), timeZone)}`;
  if (fixed.length === splits.length && fixed.length === 1) return `门票按第一次结账 ${at(fixed[0]!.ticketFixedAt)} 计`;
  const list = fixed.map((s) => `${s.tagCode} ${at(s.ticketFixedAt)}`).join('、');
  return fixed.length === splits.length ? `门票按第一次结账计（${list}）` : `门票停在此刻（反结账重结的按第一次结账计：${list}）`;
}

/**
 * CX80：主手牌已先走、部分自付的团，几张一起离场时每张这次补多少——各张自付还差的（selfNeeds），按先后从全团还差的（gap）里扣，
 * 扣完的后面几张就不用补（与一张一张办、前一张收完后一张重算是同一个数）
 */
export function capByTeamGap(selfNeeds: readonly number[], gap: number): number[] {
  let left = Math.max(0, gap);
  return selfNeeds.map((n) => {
    const p = Math.min(Math.max(0, n), left);
    left -= p;
    return p;
  });
}

/** CX23：主手牌先走的定金估算（分） */
export interface TeamPrepayEstimate {
  /** 全团此刻应收（在店的都算，口径同结账） */
  teamDue: number;
  /** 套餐每人价（清单套餐是清单合计；按成交价收的是每人成交价，2026-12-11 TD7）；没选套餐或套餐没写每人价为 null */
  perPerson: number | null;
  /** 人数：这个团发过的牌（撤销的不算，先走的也算）；按成交价收、设了保底人数的不少于保底人数 */
  headcount: number;
  /** 估的数：teamDue 与 perPerson × headcount 取大的 */
  amount: number;
}

/**
 * CX24（店主 2026-12-07）：负责人走后团员照旧能挂主，挂主超过定金或预授权额时只预警、不拦（页面提醒 + 站内通知值班经理，每个团一次）。
 * 金额都是分
 */
export interface TeamExposure {
  /** 团里挂主的合计：全部挂主的团是全团此刻应收；部分自付的团是在店各张里主手牌付的部分之和 */
  masterCovered: number;
  /** 押着的定金（团队主牌预付，现金类；全部挂主的团连团员押着的「预付当前消费」一起算） */
  deposit: number;
  /** 有效的预授权：已登记还没到期的按登记金额、已完成的按做单金额 */
  preauth: number;
  /** 超出多少（0 = 没超） */
  over: number;
  /** 已经通知过值班经理（每个团只通知一次） */
  notified: boolean;
}

/** CX24 预警一句话（页面、通知共用） */
export const exposureText = (e: TeamExposure) =>
  `挂主合计 ${formatYuan(e.masterCovered)}，定金 ${formatYuan(e.deposit)}${e.preauth ? ` + 预授权 ${formatYuan(e.preauth)}` : ''}，超出 ${formatYuan(e.over)}`;

/** 有人先离场、还没一起结账的团（收银台结账中加牌用；页头的「团队待结」横幅 CX93 去掉了） */
export interface TeamPendingItem {
  groupId: number;
  bookingNo: string;
  teamName: string;
  leftCount: number;
  openCount: number;
  masterVisitId: number | null;
  masterTagCode: string | null;
  /** 还在店（没离场）的第一张，点了打开它 */
  firstStayingVisitId: number | null;
}

/**
 * 团队手牌的套餐与备注（2026-12-04 收银需求 10：团队手牌入场后，下单、买单的地方都看得到完整的团队套餐和备注）。
 * GET /api/frontdesk/visits/:id/team；不是按团队预订发的牌为 null
 */
export interface VisitTeamCard extends Pick<GroupBookingSummary, 'bookingNo' | 'teamName' | 'leaderName' | 'leaderPhone' | 'packageName' | 'ticketTypeName' | 'payMode' | 'specialRequirements'> {
  bookingId: number;
  /** 套餐的说明（套餐里写的） */
  packageNote: string;
  /** 套餐每人参考价（分；只给报价参考，结账照单算）；清单套餐是这张预订记下的清单合计（门市价另加服务费，见 serviceFeeBp） */
  perPersonPriceCents: number | null;
  /** 前台规则的服务费比例（万分之几，店主 2026-12-13）：清单套餐的门市价 = 清单合计 + 服务费。升级前的服务端没有，当 0 */
  serviceFeeBp?: number;
  /** 这张预订的每人成交价（分，店主 2026-12-11）；没选清单套餐、升级前的服务端为 null */
  dealPriceCents?: number | null;
  /** 保底人数（店主 2026-12-11）；没设、升级前的服务端为 null */
  minCount?: number | null;
  /** 这张预订记下的套餐清单（1206-10）；1206-10 以前的预订为 null，照下面四项 */
  quota: GroupQuotaLine[] | null;
  /** 部分挂主时主手牌付哪些：门票、分类、单个项目；自付的单个项目 */
  coverTicket: boolean;
  coveredCategories: string[];
  coveredItems: string[];
  selfPayItems: string[];
  masterTagCode: string | null;
  /** 这张就是主手牌 */
  isMaster: boolean;
}

/** 一句话说清谁付什么（收银台、点单页的团队卡片用） */
export function teamPayText(t: Pick<VisitTeamCard, 'payMode' | 'coverTicket' | 'coveredCategories' | 'coveredItems' | 'selfPayItems' | 'masterTagCode'> & { quota?: VisitTeamCard['quota'] }): string {
  const master = t.masterTagCode ? `主手牌 ${t.masterTagCode}` : '主手牌';
  if (t.payMode === 'all_master') return `全部挂${master}`;
  if (t.quota) return `套餐里的份数挂${master}，超出的、套餐里没有的各自付`;
  const covered = [...(t.coverTicket ? ['门票'] : []), ...t.coveredCategories, ...t.coveredItems];
  return `${covered.length ? `${covered.join('、')}挂${master}` : `没有挂${master}的`}；${t.selfPayItems.length ? `${t.selfPayItems.join('、')}与` : ''}其余自付`;
}

/**
 * 按分类、单价分档（2026-12-04 收银需求 04：门店按摩分专业、普通几个档位，价格不一样，套餐要按价格区分并固定）：
 * 同一分类里同一个单价的算一档，分类内按价格从低到高
 */
export function priceTiers<T extends { category: string; price: number }>(items: readonly T[]): { category: string; price: number; items: T[] }[] {
  const tiers: { category: string; price: number; items: T[] }[] = [];
  for (const i of [...items].sort((a, b) => a.category.localeCompare(b.category, 'zh') || a.price - b.price)) {
    const last = tiers[tiers.length - 1];
    if (last && last.category === i.category && last.price === i.price) last.items.push(i);
    else tiers.push({ category: i.category, price: i.price, items: [i] });
  }
  return tiers;
}

/** 选了整个分类挂主、分类里却有几个价位的：按分类挂主会把贵的那一档也挂上（套餐金额会有误差），提醒改成按价位挑项目 */
export function mixedPriceCategories(items: readonly { category: string; price: number }[], categories: readonly string[]): { category: string; prices: number[] }[] {
  return categories.map((c) => ({ category: c, prices: [...new Set(items.filter((i) => i.category === c).map((i) => i.price))].sort((a, b) => a - b) })).filter((x) => x.prices.length > 1);
}
