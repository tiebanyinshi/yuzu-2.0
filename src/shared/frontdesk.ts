// 前台：手牌、来访、同行组与共同账单。前后端共用的类型与中文名称。金额为分。
//
// 手牌账单只汇总消费明细，不是第二套会员钱包：本阶段（S2）挂账不收款、不扣会员余额。

import { toHalfWidth } from './halfwidth';
import { DEFAULT_MASSAGE_GIFT_RULES } from './cashier-gifts';
import { DEFAULT_REPEAT_MINUTES } from './repeat-order';
import type { BackfillMark } from './backfill';
import type { PriceTier } from './catalog';
import type { CheckoutDetail } from './checkout';
import type { VisitIncident } from './frontdesk-risk';
import type { MemberGradeBadge } from './membership';
import type { LineTechnician } from './technicians';
import type { LotBalance } from './wallet-lots';
import type { VoidTrail } from './doc-trail';

/** 宾客与手牌的分区：只分男宾、女宾（店主 2026-10-27 #27：儿童跟同性别家长用男宾或女宾的牌） */
export const ZONES = ['male', 'female'] as const;
export type Zone = (typeof ZONES)[number];
/** 库里可能出现的分区：child 只存在于 Batch 2.2 之前建的旧手牌与来访（见迁移 008），不能再登记 */
export type TagZone = Zone | 'child';
export const TAG_ZONES: readonly TagZone[] = ['male', 'female', 'child'];

export const ZONE_LABELS: Record<TagZone, { title: string; short: string }> = {
  male: { title: '男宾', short: '男' },
  female: { title: '女宾', short: '女' },
  child: { title: '儿童（旧分区）', short: '童' },
};

/** 柜型：普通柜（区号字母 + 数字，如 A8060）与 VIP 柜（纯数字，按等级使用） */
export const TAG_KINDS = ['normal', 'vip'] as const;
export type TagKind = (typeof TAG_KINDS)[number];
export const TAG_KIND_LABELS: Record<TagKind, string> = { normal: '普通柜', vip: 'VIP 柜' };
export const MAX_VIP_LEVEL = 9;

/** 区号：牌号的字母前缀（A8060 → A）；VIP 柜是纯数字，没有区号 */
export const tagArea = (code: string) => code.replace(/[0-9]/g, '');

export const BILL_SOURCES = ['bath', 'dining', 'therapist', 'room', 'other'] as const;
export type BillSource = (typeof BILL_SOURCES)[number];

export const BILL_SOURCE_LABELS: Record<BillSource, string> = {
  bath: '门票与洗浴项目',
  dining: '餐饮',
  therapist: '技师服务',
  room: '客房',
  other: '其他',
};

export const VISIT_STATUSES = ['open', 'settled', 'cancelled'] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

/**
 * 前台规则（店主 2026-10-27 已确认 15 分钟与丢牌 200 元；当场授权开关为默认值，待确认）。
 * 会员等级（原来的等级口径、各级门槛与名称）v0.7.23 起改由会员体系 v2 的「会员规则」管（档级 L0–L6，VIP 柜按档级对应，见 membership.ts）
 */
export interface FrontdeskRules {
  /** 店员可在多少分钟内自行作废本人刚登记的明细、撤销本人刚开的牌 */
  selfVoidMinutes: number;
  /** 丢牌赔偿（分），换牌时挂到客人账单；0 表示不收 */
  lostTagFeeCents: number;
  // VIP 柜的当场授权开关 8.0.4 起归「会员权益 → VIP 柜」（vip_locker_rules，见 @shared/membership 的 VipLockerRules）
  /** 门票跳档宽限分钟数（店主 ❓6，2026-10-29 签认 15 分钟：12 小时分界点之后 15 分钟内不跳档） */
  overtimeGraceMinutes: number;
  /**
   * 超时加收：在店超过 12 小时以后每超 1 小时加收多少（分，8.1.17 BW-1）；0 = 不算价（默认）。
   * 只用来在客人卡上点「加收」时把金额先填好，照旧要人确认、照旧的权限与授权，不自动收钱
   */
  overtimeSurchargeHourlyCents: number;
  /**
   * 收银台优惠权限（2026-12-27 重构，docs/CASHIER_DISCOUNT_WCP.md）：WCP 四层级（部门员工 / 部门负责人 / 总经办成员 / 总裁）的最低折扣与可选单笔最高金额；
   * 每单总额统一池（单项折/赠、门票折/赠、整单减免/打折合池核对）；在后台「收银台规则」改，按店隔离
   */
  discountPolicy: import('./line-discount').WcpDiscountPolicy;
  /** 手牌押金（8.2.1）：收押金时先填好的金额（分），可以改；0 = 不预填 */
  tagDepositDefaultCents: number;
  /** 一笔押金 / 预付最多多少（分，8.3.28 I05；店主 2026-12-28 YJ1 取消 10 万硬上限）：null = 不限金额（默认） */
  tagDepositMaxCents: number | null;
  /** 解开结账锁单要不要经理当场授权（8.3.31 D2，billUnlockRequireAuth）：默认不要，只要写原因 */
  billUnlockRequireAuth: boolean;
  /** 门票一键降档要不要经理当场授权（8.3.31 D2）：默认只有累计降超过一档才要；打开以后每降一档都要 */
  ticketDowngradeRequireAuth: boolean;
  /**
   * 港元现金（8.2.30，CM-2、CM-3）：每 1 港元折多少人民币（百万分之一，920000 = 0.92）；null = 不收港元（默认）。
   * 店长在后台「手牌与前台 → 收银台」改；结账时记下当时的汇率，以后改不影响已结的单
   */
  hkdRatePpm: number | null;
  /** 大额找零（8.2.30，CM-4）：现金找零超过多少（分）要多确认一次；找零超过应收的 2 倍也要确认 */
  bigChangeCents: number;
  /** 交班盲点（8.2.30，CM-9）：开了以后交班页先填实点、提交前不显示应有现金与差额；默认开（收银台改版 CX72，店主 2026-12-07） */
  shiftBlind: boolean;
  /**
   * 扫码通道正常时不许手工登记微信 / 支付宝（收银台改版 CX74，店主 2026-12-07）：结账（手牌、桌台）、充值时服务端也拦，
   * 通道故障（pay-terminal.ts 的 scanChannelFault）时自动放开；补录不管。默认开
   */
  manualScanPayBlock: boolean;
  /**
   * 储值付款要当场凭证（亮会员码结账，店主 2026-12-30 LM1–LM4）：开了以后，结账、收预付、会员工作台消费用储值付款，
   * 都要客人当场亮小程序会员码（扫了免消费密码）或刷实体会员卡；都没带的由值班经理核对手机后 4 位当场授权。
   * 服务端不带凭证不扣。默认开（店主 2026-12-30：功能开关默认开，docs/CONVENTIONS.md 第 1 节）；关着时一切照旧。
   * 门店系统没配小程序会员码时扫不了码，刷卡、经理授权照常（LM17）
   */
  walletProofRequired: boolean;
  /**
   * 结账单开票二维码（8.3.35 I20、D5）：客人手机能打开的柚子地址（例如 https://yuzu.example.com），扫码页是「地址 + /p/invoice/令牌」；
   * 空 = 不打开票码（默认：门店电脑用的局域网地址客人手机打不开，要店长在后台「手牌与前台 → 收银台」填对外的地址）
   */
  invoiceQrBaseUrl: string;
  /**
   * 柜子类型提示（8.3.36 I10，店主 2026-12-04 扩为上柜 / 下柜 / 通柜，2026-12-30 调整为单号上柜、双号下柜，迁移 1191）：
   * 手牌没单独设类型时，VIP 柜默认按通柜提示，普通柜按牌号末位单双号提示（odd_upper 单号上柜 / even_upper 双号上柜），
   * 默认 odd_upper（单号上柜、双号下柜）；none 不提示。只做提示，发牌不按它自动分
   */
  cabinetParity: CabinetParity;
  /**
   * 手牌结账的服务费（门店需求 1205-00，默认 0 = 不收，待店主确认）：万分之几（1000 = 10%），最多 30%；
   * 每位客人结账时记一行「服务费 10%」（算法见 @shared/frontdesk-billing）。桌台结账照旧用桌台自己的服务费
   */
  serviceFeeBp: number;
  /** 重复下单提醒（防并发 BK7，店主 2026-12-22）：几分钟内别人或另一处登录点过同样的就先问一句；0 = 关，默认 3 */
  repeatOrderMinutes: number;
  /** 正在操作标签（防并发 BK12、BK13）：显示谁正在给哪张手牌（哪一桌）结账、加单，别处正在结账时加单先问一句；默认开 */
  deskPresence: boolean;
  /** 先占住（防并发 BK19，店主 2026-12-23）：谁先选中一间房、一张手牌就先替谁占着，别人点到时当场说、能换一个也能接手；默认开 */
  deskHold: boolean;
  /** 没加上的单一直提醒（防并发 BK16）：加项目、点单、加钟被拒绝以后顶上一直列着，直到加上了或员工点「不用加了」；默认开 */
  unplacedReminder: boolean;
  /** 手牌结账自动抹零（门店需求 1205-18，默认不抹，待店主确认）：抹掉哪一档的零头，见 @shared/frontdesk-billing */
  roundOff: import('./frontdesk-billing').RoundOffMode;
  /**
   * 按摩礼遇（店主 2026-12-12 至 12-13，AY15，docs/CASHIER_GIFTS.md）：开关、会员 / 非会员每满多少得一张、12 / 24 小时裸票价（分）。
   * 升级前存的规则里没有这一项，按默认（开，¥1600 / ¥1800，¥499 / ¥599）
   */
  massageGift: import('./cashier-gifts').MassageGiftRules;
}

// ───────── 柜子类型（上柜 / 下柜 / 通柜）与空闲时长（8.3.36 I10，店主 2026-12-04 扩为三种，docs/CASHIER_V8326.md 第 25 节）─────────
export const CABINET_TIERS = ['upper', 'lower', 'full'] as const;
export type CabinetTier = (typeof CABINET_TIERS)[number];
export const CABINET_TIER_LABELS: Record<CabinetTier, string> = { upper: '上柜', lower: '下柜', full: '通柜' };
export const CABINET_PARITIES = ['none', 'odd_upper', 'even_upper'] as const;
export type CabinetParity = (typeof CABINET_PARITIES)[number];
export const CABINET_PARITY_LABELS: Record<CabinetParity, string> = {
  none: '不提示',
  odd_upper: '单号上柜、双号下柜（VIP 柜为通柜）',
  even_upper: '双号上柜、单号下柜（VIP 柜为通柜）',
};

/** 这张牌的柜子类型（上柜 / 下柜 / 通柜）：单张设了的照设的；没设的在开启规则时 VIP 柜为通柜，普通柜按牌号末位单双号；不提示或末位非数字为 null */
export function cabinetTierOf(t: { code: string; kind?: TagKind; cabinetTier: CabinetTier | null }, parity: CabinetParity): CabinetTier | null {
  if (t.cabinetTier) return t.cabinetTier;
  if (parity === 'none') return null;
  if (t.kind === 'vip') return 'full';
  const last = Number(t.code.slice(-1));
  if (!Number.isInteger(last)) return null;
  const odd = last % 2 === 1;
  return odd === (parity === 'odd_upper') ? 'upper' : 'lower';
}

/** 空了多少分钟（空闲的牌；在用的、从没发过的为 null） */
export function idleMinutesOf(t: { visit: unknown; lastReleasedAt: string | null }, nowMs: number): number | null {
  if (t.visit || !t.lastReleasedAt) return null;
  return Math.max(0, Math.floor((nowMs - new Date(t.lastReleasedAt).getTime()) / 60_000));
}

/**
 * 前台看板带给页面的规则：前台规则加上 VIP 柜的当场授权开关（8.0.4 起这个开关存在「会员权益 → VIP 柜」，
 * 看板只读带出来，发牌、换牌时页面据此决定能不能请人授权）
 */
export interface FrontdeskBoardRules extends FrontdeskRules {
  vipOverrideEnabled: boolean;
  /** VIP 柜只许等级够的会员用（1205-03，默认关：谁都能发、不用授权）；关着时页面不问授权 */
  vipMemberOnly: boolean;
}

export const DEFAULT_FRONTDESK_RULES: FrontdeskRules = {
  selfVoidMinutes: 15,
  lostTagFeeCents: 20000,
  overtimeGraceMinutes: 15,
  overtimeSurchargeHourlyCents: 0,
  discountPolicy: {
    staff: { floorPct: 100, maxAmountCents: null },
    dept_lead: { floorPct: 90, maxAmountCents: null },
    gmo: { floorPct: 80, maxAmountCents: null },
    president: { floorPct: 0, maxAmountCents: null },
  },
  tagDepositDefaultCents: 10000,
  tagDepositMaxCents: null,
  billUnlockRequireAuth: false,
  ticketDowngradeRequireAuth: false,
  hkdRatePpm: null,
  bigChangeCents: 50000,
  shiftBlind: true,
  manualScanPayBlock: true,
  walletProofRequired: true,
  invoiceQrBaseUrl: '',
  cabinetParity: 'odd_upper',
  serviceFeeBp: 0,
  repeatOrderMinutes: DEFAULT_REPEAT_MINUTES,
  deskPresence: true,
  deskHold: true,
  unplacedReminder: true,
  roundOff: 'none',
  massageGift: DEFAULT_MASSAGE_GIFT_RULES,
};

/** 转单（v0.7.6）：一次最多把几条明细转到另一张手牌 */
export const MAX_MOVE_LINES = 20;

/**
 * 接待发牌（POST /api/frontdesk/checkins）一次最多几位。店主 2026-12-16「发卡台一次只能发 12 张手牌的限制要取消」：
 * 原来 12 位，现在发卡台散客一单、「团队」页签一批都一次提交（要么全发、要么全不发，发出去同一组）。
 * 500 = 团队预订的人数上限（group-reception.ts 的 MAX_GROUP_SIZE），一个团一批就发得完；只为挡住异常的大请求
 */
export const MAX_CHECKIN_GUESTS = 500;

/**
 * 收银台大团上限（店主 2026-12-31 对齐发卡台 500 人）：合并结账、结账核对、整单调整、结账锁单、批量外出、
 * 拆单预付、团员/代付离场、房费免除、当场授权（优惠/公司承担/解锁/挪用扫码/付款冲突）与 POS/扫码收款统一使用此上限。
 */
export const MAX_GROUP_CHECKOUT_VISITS = MAX_CHECKIN_GUESTS;

/**
 * 结账单收款与押金 / 预付抵扣总笔数上限（新收仍最多 10 笔；500 人大团每人可能有多笔押金 / 预付抵扣或团员离场转记）。
 */
export const MAX_CHECKOUT_PAYMENTS = MAX_GROUP_CHECKOUT_VISITS * 3 + 30;

/** 结账时确认未上钟钟单号上限（500 人大团每人挂多个钟单也能装下） */
export const MAX_CHECKOUT_UNSTARTED_SESSIONS = MAX_GROUP_CHECKOUT_VISITS * 10;

/**
 * 1 米以下儿童（店主 2026-12-17，docs/KIDS_REGISTRATION.md）：免票、不发手牌，只登记人数、分男童女童，
 * 记在带孩子的那位大人的牌上、跟着这张牌结账离店。一张牌上男童、女童各最多几位（只挡敲错，平时碰不到）
 */
export const MAX_KIDS_PER_VISIT = 9;
/** 记在一张牌上的 1 米以下儿童：男童、女童现在各几位 */
export interface VisitKids {
  boys: number;
  girls: number;
}
export const NO_KIDS: VisitKids = { boys: 0, girls: 0 };
/** 「男童 1 · 女童 2」；没有的那一项不写，都没有为空串 */
export const kidsLabel = (k: VisitKids | null | undefined): string => (k ? [k.boys ? `男童 ${k.boys}` : '', k.girls ? `女童 ${k.girls}` : ''].filter(Boolean).join(' · ') : '');
export const kidsCount = (k: VisitKids | null | undefined): number => (k ? k.boys + k.girls : 0);
/** 在店里减人数要说明的原因：敲错了、孩子先走了 */
export const KID_DROP_REASONS = ['mistake', 'left'] as const;
export type KidDropReason = (typeof KID_DROP_REASONS)[number];
export const KID_DROP_REASON_LABELS: Record<KidDropReason, string> = { mistake: '敲错了', left: '孩子先走了' };

/** 牌号：0–2 位大写字母前缀 + 1–5 位数字 */

export const TAG_CODE_PATTERN = /^[A-Z]{0,2}[0-9]{1,5}$/;

/**
 * 离场占位牌（1205-11，迁移 856）：团队成员先离场时手牌收回，那一次来访换到牌号「原牌号离」（A012离、A012离2……）的占位牌上，
 * 等团队一起结账。它不是实体手牌（停用、没有芯片号、发不出去）：发卡台、柜况的牌面上不画；收银台照旧列出（团里一起结账时要看得到）。
 * 只敲数字找手牌（收银台、平板点单）不认占位牌，免得敲 12 时把已离场的客人与新拿到 A012 的客人摆在一起让人选错
 */
export const TAG_PLACEHOLDER_MARK = '离';
export const isPlaceholderTag = (code: string) => code.includes(TAG_PLACEHOLDER_MARK);

// ───────── 手牌管理（店主 2026-11-24）：柜子的使用状态、按规则批量生成 ─────────

export const TAG_SERVICE_STATUSES = ['normal', 'paused', 'repair'] as const;
export type TagServiceStatus = (typeof TAG_SERVICE_STATUSES)[number];
export const TAG_SERVICE_LABELS: Record<TagServiceStatus, string> = { normal: '正常', paused: '暂停使用', repair: '维修中' };

/** 8.2.27 锁定的原因类别（docs/V82227_TAG_EXCEPTIONS.md）：挂失（客人弄丢）、未交回（结了账没还牌）；手动锁的不分类 */
export const TAG_LOCK_KINDS = ['lost', 'unreturned'] as const;
export type TagLockKind = (typeof TAG_LOCK_KINDS)[number];
export const TAG_LOCK_KIND_LABELS: Record<TagLockKind, string> = { lost: '挂失', unreturned: '未交回' };

/** 8.2.27 异常手牌清单的一行：挂失、未交回、手动锁定、暂停使用、维修中 */
export type TagExceptionKind = TagLockKind | 'locked' | 'paused' | 'repair';
export const TAG_EXCEPTION_LABELS: Record<TagExceptionKind, string> = { lost: '挂失', unreturned: '未交回', locked: '手动锁定', paused: '暂停使用', repair: '维修中' };
export interface TagException {
  tagId: number;
  code: string;
  zone: TagZone;
  kind: TagExceptionKind;
  reason: string | null;
  at: string | null;
  byName: string | null;
  /** 挂失、未交回时是哪位客人（那一次来访） */
  guest: { visitId: number; visitNo: string; name: string; checkedOutAt: string | null } | null;
}

/** 前台能不能把这张牌发出去：启用、没锁定、柜子正常、没人在用 */
export const tagIssuable = (t: Pick<HandTag, 'active' | 'locked' | 'serviceStatus'> & { visit?: unknown }) => t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit;

/** 泰格衣柜锁硬件异常（供发卡台智能避障跳过离线/锁异常柜） */
export type BoardTagLockerFault = 'comm_fault' | 'lock_fault';

/**
 * 好柜：能发、而且锁没报故障。自动分牌先用好柜；好柜不够才轮到只是「离线」的（tagOfflineIssuable，按应急发），
 * 锁具异常的自动分牌一直不用（手工点选仍可应急覆写）
 */
export const tagAutoIssuable = (t: Pick<HandTag, 'active' | 'locked' | 'serviceStatus'> & { visit?: unknown; lockerFault?: BoardTagLockerFault | null }) => tagIssuable(t) && !t.lockerFault;

/** 能发、只是锁报「离线」：泰格网关一掉线整店都报离线，不能因此一张都分不出（试营业前排查，2026-12-31） */
export const tagOfflineIssuable = (t: Parameters<typeof tagAutoIssuable>[0]) => tagIssuable(t) && t.lockerFault === 'comm_fault';

/** 发不出去的原因（发牌、换牌时提示）；能发的为 null */
export function tagBlockedText(t: Pick<HandTag, 'code' | 'active' | 'locked' | 'lockReason' | 'serviceStatus' | 'serviceNote'>): string | null {
  if (!t.active) return `${t.code} 已停用`;
  if (t.locked) return `${t.code} 已锁定（${t.lockReason ?? ''}）`;
  if (t.serviceStatus !== 'normal') return `${t.code} ${TAG_SERVICE_LABELS[t.serviceStatus]}${t.serviceNote ? `（${t.serviceNote}）` : ''}`;
  return null;
}

/** 一次最多生成多少张 */
export const TAG_GENERATE_MAX = 500;

export interface TagGenerateRule {
  /** 前缀（区号）：0–2 个字母 */
  prefix: string;
  /** 起始号码 */
  start: number;
  /** 要几张 */
  count: number;
  /** 数字位数，不足补 0 */
  width: number;
  /** 尾数是这些数字的跳过（例如 4、7） */
  skipEndDigits: number[];
  /** 号码里含这些数字的跳过（任何一位） */
  skipAnyDigits: number[];
}

/**
 * 按规则生成牌号：从起始号码往后数，尾数 / 含有排除数字的跳过，已有的牌号（existing）跳过，凑够 count 张为止；
 * 号码用到位数能写下的最大值（width 位 9…9）还不够就停，返回实际生成的。页面预览与服务端用同一个。
 */
export function planTagCodes(rule: TagGenerateRule, existing: ReadonlySet<string>): { codes: string[]; skippedByRule: number; skippedExisting: string[]; exhausted: boolean } {
  const codes: string[] = [];
  const skippedExisting: string[] = [];
  let skippedByRule = 0;
  const max = 10 ** rule.width - 1;
  let n = rule.start;
  for (; n <= max && codes.length < rule.count; n++) {
    // 按补零以后的号码判断（「排除含有 0」时 001 也算含 0；Codex 审查 PR #189）
    const digits = String(n).padStart(rule.width, '0');
    if (rule.skipEndDigits.includes(Number(digits.at(-1))) || rule.skipAnyDigits.some((d) => digits.includes(String(d)))) {
      skippedByRule += 1;
      continue;
    }
    const code = `${rule.prefix}${digits}`;
    if (existing.has(code)) {
      skippedExisting.push(code);
      continue;
    }
    codes.push(code);
  }
  return { codes, skippedByRule, skippedExisting, exhausted: codes.length < rule.count };
}

export function normalizeTagCode(input: string): string {
  // 8.2.27：输入法全角时敲的「Ａ０２３」按 A023 认
  return toHalfWidth(input).trim().toUpperCase().replace(/\s+/g, '');
}

/** 牌号里的数字部分，用于「输入末位快速检索」；离场占位牌没有（只认完整牌号） */
export function tagDigits(code: string): string {
  return isPlaceholderTag(code) ? '' : code.replace(/[^0-9]/g, '');
}

/**
 * 输入与牌号的匹配程度：0 = 完全相同；1 = 数字完全相同（输入 23 对 A023）或字母前缀开头；
 * 2 = 数字结尾相同（输入 23 对 B123）；-1 = 不匹配。
 */
export function tagMatchRank(code: string, input: string): number {
  const q = normalizeTagCode(input);
  if (!q) return -1;
  if (code === q) return 0;
  if (isPlaceholderTag(code)) return -1;
  const qDigits = tagDigits(q);
  const qLetters = q.replace(/[0-9]/g, '');
  if (qLetters) {
    // 带字母：前缀相同，数字部分相同或结尾相同（A16 → A016）
    const letters = code.replace(/[0-9]/g, '');
    if (letters !== qLetters) return code.startsWith(q) ? 1 : -1;
    if (!qDigits) return 1;
    const d = tagDigits(code);
    if (Number(d) === Number(qDigits)) return 1;
    return d.endsWith(qDigits) ? 2 : -1;
  }
  const d = tagDigits(code);
  if (Number(d) === Number(qDigits)) return 1;
  return d.endsWith(qDigits) ? 2 : -1;
}

/**
 * 按输入匹配手牌：完全相同的牌号优先；否则按数字结尾匹配（输入 23 可找到 A023、B123）。
 * 结果按「完全匹配 → 数字完全相同 → 末位匹配」排序；同一档里普通柜在前、VIP 柜在后
 * （VIP 柜按等级使用，散客最常用的是普通柜）。
 */
export function matchTags<T extends { code: string; kind?: TagKind }>(tags: T[], input: string): T[] {
  const vipLast = (t: T) => (t.kind === 'vip' ? 1 : 0);
  return tags
    .map((t) => ({ t, r: tagMatchRank(t.code, input) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || vipLast(a.t) - vipLast(b.t) || a.t.code.length - b.t.code.length || a.t.code.localeCompare(b.t.code))
    .map((x) => x.t);
}

/**
 * 只有能唯一确定时才返回手牌：完全相同的牌号、唯一的数字完全相同、或唯一的候选。
 * 多张候选时返回 null，由员工明确选择，避免把实际拿到的 A026 记成 A016。
 */
export function uniqueTagMatch<T extends { code: string }>(tags: T[], input: string): T | null {
  const ranked = tags.map((t) => ({ t, r: tagMatchRank(t.code, input) })).filter((x) => x.r >= 0);
  const exact = ranked.filter((x) => x.r === 0);
  if (exact.length === 1) return exact[0]!.t;
  const numeric = ranked.filter((x) => x.r === 1);
  if (numeric.length === 1) return numeric[0]!.t;
  if (numeric.length === 0 && ranked.length === 1) return ranked[0]!.t;
  return null;
}

// ───────────── 接口返回 ─────────────

export interface HandTag {
  id: number;
  code: string;
  zone: TagZone;
  kind: TagKind;
  /** VIP 柜等级；普通柜为 null */
  vipLevel: number | null;
  locked: boolean;
  lockReason: string | null;
  active: boolean;
  isSynthetic: boolean;
  /** 手牌柜的使用状态（店主 2026-11-24 手牌管理）：正常 / 暂停使用 / 维修中；不是「正常」的前台发不出 */
  serviceStatus: TagServiceStatus;
  serviceNote: string | null;
}

/** 在店手牌状态板上的一张卡片 */
export interface BoardTag extends HandTag {
  visit: BoardVisit | null;
  /** 柜子类型（上柜 / 下柜 / 通柜，8.3.36 I10、店主 2026-12-04 扩为三种）：后台设的，没设为 null（页面按规则提示，见 cabinetTierOf） */
  cabinetTier: CabinetTier | null;
  /** 最后一次空出来的时刻（8.3.36 I10，空闲的牌才有）：客人离场、取消来访、换走的最晚那一次；在用的、从没发过的为 null */
  lastReleasedAt: string | null;
  /** 泰格衣柜锁实时硬件异常（comm_fault 通讯离线 / lock_fault 锁具异常）：发卡台自动选牌跳过故障柜，手工点选提示警告 */
  lockerFault?: BoardTagLockerFault | null;
  /** 本店接了衣柜同步才返回，供发牌时重新判断是否已过期。 */
  lockerReport?: import('./lockers').LockerReport;
  /** 维修 / 暂停记录的版本，防止把后来另报的维修一并恢复。 */
  serviceVersion?: string;
  /** 上一位用过、还没打扫（只读，柜况页打扫完点掉）：自动分牌排在打扫过的后面，取到时提示一句，不拦发牌（试营业前排查，2026-12-31） */
  needsCleaning?: boolean;
}

export interface BoardVisit {
  id: number;
  visitNo: string;
  billId: number;
  checkedInAt: string;
  memberId: number | null;
  memberName: string | null;
  /** 会员手机号后 4 位：前台按手机尾号找在店客人（不下发完整手机号） */
  memberPhoneTail: string | null;
  guestLabel: string;
  groupId: number | null;
  groupNo: string | null;
  /** 同行组当前在店人数（含自己） */
  groupOpenCount: number;
  amountCents: number;
  lineCount: number;
  /**
   * 会员等级识别（8.1.15，docs/DESKS_V8115.md 第 3 节）：会员的档阶（「L3 观澜」；体验身份另见客人卡），散客、没定档的为 null；
   * 手上此刻能用的券几张、其中签赠几张——发卡台的手牌板与收银台的待结账清单都按它标出来
   */
  memberGradeLabel: string | null;
  coupons: number;
  gifts: number;
  /** 临时外出（8.1.15，docs/FRONTDESK_RISK_V8115.md）：从几点起；牌照旧占着，不能发给别人。没外出为 null */
  awaySince: string | null;
  /** 锁牌外出（8.2.7）：锁到几点；没锁、不限时外出为 null（看 awayLocked） */
  awayLockUntil: string | null;
  /** 锁牌外出锁着（8.3.28 起有不限时外出，锁着不一定有到期时刻） */
  awayLocked?: boolean;
  /** 这次来访上没处理完的异常待办（上报、未结离店）几条 */
  openTodos: number;
  /** 值班经理取消过的超时提醒到第几小时（收银台改版 CX37）；没有为 0，升级前的服务端没有这一项 */
  overtimeDismissedHours?: number;
  /** 前台备注（8.1.44）：这位客人与他所在同行组上没撤下的备注带的标签（去重，如「客诉」），收银台清单上标出来 */
  remarkTags: string[];
  /** 客人类别（8.2.3，docs/V8223_FRONTDESK.md）：普通、港客、外宾、儿童……（默认类别手牌上不标） */
  guestCategory: string;
  /** 记在这张牌上的 1 米以下儿童（店主 2026-12-17）；升级前的服务端没有这一项 */
  kids?: VisitKids;
  /** 客人待处理（店主 2026-12-27，@shared/guest-pending）要用的三项：押着的押金与预付合计、最近一次处理「挂账多」时的挂账、没处理完的上报与未结离店 */
  prepaidCents?: number;
  debtAckCents?: number | null;
  pendingIncidents?: import('./guest-pending').PendingIncident[];
}

export interface FrontdeskBoard {
  tags: BoardTag[];
  stats: {
    inStore: number;
    inStoreByZone: Record<TagZone, number>;
    free: number;
    locked: number;
    /** 挂失、未交回还没找回的（「手牌待处理」上的数字，店主 2026-12-27）；升级前的服务端没有这一项 */
    toRecover?: number;
    /** 标了「暂停使用 / 维修中」的（不含锁定、在店） */
    outOfService: number;
    unsettledCents: number;
    groups: number;
    /** 在店的 1 米以下儿童（记在在店的牌上，不占牌、不算在 inStore 里；店主 2026-12-17）；升级前的服务端没有这一项 */
    kids?: VisitKids;
  };
  rules: FrontdeskBoardRules;
  /** 发牌前风控开没开（8.1.15；关着时发牌与以前一样）、全店没处理完的异常待办几条（发卡台顶上的「异常待办」） */
  risk: { enabled: boolean; openTodos: number };
  /** 已经离店、上报或未结离店还没人处理的（「客人待处理」里接着列，店主 2026-12-27）；升级前的服务端没有这一项 */
  pendingLeft?: import('./guest-pending').PendingLeft[];
  /** 服务器当前时间，页面据此计算在店时长，避免终端时钟不准 */
  serverTime: string;
}

export interface BillLine extends VoidTrail {
  id: number;
  source: BillSource;
  itemId: number | null;
  /** 所选价格档；手动输入金额、丢牌赔偿等明细为 null */
  tier: PriceTier | null;
  name: string;
  unitPrice: number;
  quantity: number;
  amount: number;
  status: 'active' | 'voided';
  postKey: string;
  businessDate: string;
  postedById: number;
  postedByName: string;
  /** 经办人的工号（员工档案，8.2.1 账单明细把经办人放到前面）；没建档案的为 null */
  postedByEmpNo?: string | null;
  /** 经办人手机尾号 4 位；没登记的为 null */
  postedByPhoneTail?: string | null;
  /** 手动定的价（8.2.1 改价标记）：手动金额、时价 / 杂项、称重的明细 */
  manualPrice?: boolean;
  /** 这一行的单项折扣（8.2.1）；没打折的为 null。amount 照旧是原价 */
  discount?: import('./line-discount').LineDiscountInfo | null;
  postedAt: string;
  /** 按实际时间补录的明细（R1.9）：纸质单号、实际时间与补录人；平时为 null */
  backfill: BackfillMark | null;
  /** 做这项服务的技师与点钟 / 轮钟（v0.7.0）；没有指定技师时为 null */
  technician: LineTechnician | null;
  /** 进厨房的菜（餐饮）：出品状态与口味备注；其他明细为 null */
  kitchen: { status: 'queued' | 'cooking' | 'done' | 'served' | 'cancelled'; note: string; orderNo: string } | null;
  /** 钟房派的钟、加的钟（v0.7.1）所属的钟单；其他明细为 null（v0.7.6 起返回，转单时用来判断能不能转） */
  sessionId: number | null;
  /** 加料挂在哪一行主菜上（8.1.17 BW8，退主菜时问要不要一起退）；不是加料、老的明细为 null */
  addonOf?: number | null;
  /** 商品库的 SKU 编码（店主 2026-12-11，docs/PRODUCT_LIBRARY.md）：对不上的（服务费、房费）、还没编码的为 null；升级前的服务端没有这一项 */
  skuCode?: string | null;
  /**
   * 店主 2026-12-15 需求 2：房态中心按时间记的房费那一行（哪张登记单的）——不能赠送、打折、改价，按摩到了今日过夜标准可以「免房费」；
   * 别的明细为 null，升级前的服务端没有这一项
   */
  roomFee?: { registrationId: number } | null;
}

export interface VisitMember {
  id: number;
  memberNo: string;
  name: string;
  /** 没留手机号的（匿名卡，8.1.15）为 null */
  phone: string | null;
  gender: 'female' | 'male' | null;
  status: 'active' | 'frozen';
  /** 仅供前台查看；S2 挂账不会扣减 */
  principalBalance: number;
  bonusBalance: number;
  /** 按每笔充值分批的各批余额（docs/WALLET_LOTS.md）；没启用时没有这一项 */
  lots?: LotBalance[] | null;
  /** 收银台改版 CX61：消费密码设没设、今天锁没锁、还能错几次（储值付款、储值押金要输）；升级前的服务端没有这一项 */
  payPin?: { set: boolean; locked: boolean; remaining: number };
}

export interface GroupMate {
  visitId: number;
  visitNo: string;
  tagCode: string;
  zone: TagZone;
  status: VisitStatus;
  memberName: string | null;
  guestLabel: string;
  amountCents: number;
  lineCount: number;
  checkedInAt: string;
  /** 收银台改版 CX49：由哪张来访代付（只认在店的）；没有为 null，升级前的服务端没有这一项 */
  payByVisitId?: number | null;
  /** CX79（店主 2026-12-12）：团队的主手牌；升级前的服务端没有这一项 */
  master?: boolean;
  /** CX79：已办团员离场（团员离场、负责人先离场），等主手牌最后一起结；升级前的服务端没有这一项 */
  teamLeft?: boolean;
}

export interface VisitHistoryEvent {
  at: string;
  /** 8.3.27 加 refund（退款单）、request（收银申请）、lock（锁牌外出、结账锁单）；8.3.30 加 adjust（整单调整） */
  kind: 'checkin' | 'swap' | 'join' | 'leave' | 'post' | 'void' | 'close' | 'ticket' | 'reopen' | 'incident' | 'discount' | 'deposit' | 'guest' | 'refund' | 'request' | 'lock' | 'adjust' | 'kids';
  text: string;
  operatorName: string;
  /**
   * 能在操作记录里点「撤销」的（8.3.30 I17）：单项打折（按明细撤）、整单调整（按这一条撤）。
   * revocable 只看状态（还有效、账单没结）；是不是本人由页面按 operatorId 判断，服务端撤销时再核对（本人或有更正权限的人）
   */
  undo?: { target: 'line_discount' | 'bill_adjustment' | 'ticket_downgrade' | 'ticket_discount'; id: number; operatorId: number; revocable: boolean; why: string };
}

/** 整单调整（8.3.30 I17，docs/CASHIER_V8326.md 第 13 节）：结账前的整单打折、整单减免（含抹零），记的时候已经授权；金额单位分 */
export interface BillAdjustmentView {
  id: number;
  /** 一起结的几张手牌（来访编号升序）；结账时要结的必须正好是这几张 */
  visitIds: number[];
  kind: 'bill_discount' | 'bill_waiver';
  /** 整单打折：收原价的万分之几（9000 = 九折） */
  rateBp: number | null;
  /** 记的时候的应收（已扣单项打折） */
  base: number;
  amount: number;
  reason: string;
  operatorId: number;
  operatorName: string;
  approverName: string;
  createdAt: string;
}

/**
 * 会员此刻能用的储值（8.3.26 I14 / I15，收银台中栏会员条与「可一次扣清 / 还差」）：口径与结账一致——
 * 已到期还没作废的赠金不算、这张手牌押着的储值押金结账时退回原卡要加回；当天充过值的另有储值额度（spendQuota.remaining 封顶）
 */
export interface MemberAvailable {
  principal: number;
  bonus: number;
  /** principal + bonus */
  total: number;
  spendQuota: import('./spend-quota').SpendQuota | null;
  /** AW19：押着的储值押金、预付不退时的当天额度（外出收预付用，那时不退）；升级前的服务端没有这一项 */
  quotaHeld?: import('./spend-quota').SpendQuota | null;
  /** 这次能用储值付的上限：total 与当天额度取小 */
  cap: number;
}
/** 批量取手牌详情（GET /api/frontdesk/visits/batch，8.3.26 I22）：每张带会员此刻能用的储值；includeHistory=0 时 history 为空 */
export type VisitBatchItem = VisitDetail & { memberAvailable: MemberAvailable | null };
/**
 * 单次批量取手牌详情接口（GET /api/frontdesk/visits/batch）每批最多几张：
 * 收银台大团业务上限已放开至 MAX_GROUP_CHECKOUT_VISITS（500），但单次详情读取仍按 30 张分片，
 * 由前端自动按每批 ≤ 30 分片按需请求，既避免 GET URL 超长也不压垮单次读取。
 */
export const MAX_BATCH_VISITS = 30;

/** 结账锁单（8.3.27 I04）的状态 */
export interface BillLock {
  lockedAt: string;
  lockedByName: string;
  reason: string | null;
  /** 团队成员先离场锁住的（8.3.39）：不能单独解锁，最后一起结账时自动解开（收银台排查 2026-12-05：页面据此不送去解锁） */
  teamLeft?: boolean;
}

export interface VisitDetail {
  id: number;
  visitNo: string;
  status: VisitStatus;
  zone: TagZone;
  guestLabel: string;
  businessDate: string;
  checkedInAt: string;
  checkedInById: number;
  checkedInByName: string;
  closedAt: string | null;
  closeReason: string | null;
  tag: HandTag;
  member: VisitMember | null;
  /** 会员的档阶与能用几级 VIP 柜（散客为 null），用于换牌到 VIP 柜时核对 */
  memberGrade: MemberGradeBadge | null;
  /** 开牌时档级不够、经当场授权使用 VIP 柜的授权人 */
  vipOverrideByName: string | null;
  /** 按实际时间补录的接待（R1.9）：纸质单号、实际时间与补录人；平时为 null */
  backfill: BackfillMark | null;
  /** 临时外出（8.1.15）：从几点起；没外出为 null */
  awaySince: string | null;
  /** 发牌时这位会员名下有没处理完的「未结离店」、经当场授权才发的：授权人、时间、原因；平时为 null */
  riskApproval: { byName: string; at: string; reason: string } | null;
  /** 这次来访上登记的异常（提醒、加收、上报、外出、返回、未结离店），按时间先后 */
  incidents: VisitIncident[];
  /** 前台备注（8.1.44）：这位客人的单人备注与所在同行组的同组备注（含撤下的），按时间先后 */
  remarks: import('./frontdesk-remarks').VisitRemark[];
  /** 客人类别与偏好（8.2.3）：会员的偏好跟着会员走，散客的跟着这次来访 */
  guest: import('./frontdesk-v8223').GuestProfile;
  /** 收银台本手牌人工优惠统一池（2026-12-27，仅在店有效）：单项打折/赠送、门票打折/赠送按与服务端同一基数与已用总额展示额度 */
  manualDiscountPool?: import('./line-discount').ManualDiscountPool | null;
  /** 票种与按当前时刻计算的门票（Batch 3 之前开的牌没有票种，结账时补选） */
  ticket: {
    typeId: number;
    name: string;
    price12h: number;
    price24h: number;
    /** 票种的时长（店主 2026-12-07）：12 / 24 小时票；两档的为 null，升级前的服务端没有这一项 */
    hours?: import('./checkout').TicketHours | null;
    segments: number;
    tierLabel: string;
    amount: number;
    nextJumpAt: string;
    nextAmount: number;
    /** 反结账后重结：门票计到第一次结账的时刻，不再随时间跳档；平时为 null */
    endAt: string | null;
    /** 会员的浴票延迟（v0.7.25 续）：多给几分钟不跳档（在店的按门店当前营业日，已结账的按结账单记下的）；没有为 null */
    extension: Omit<import('./checkout').TicketExtension, 'version'> | null;
    /** 一键降档（8.3.31 I16）：降了几档（0 不降、-1 降一档……）与按在店时长算出的档数（segments 是降完的）；升级前的服务端没有这两项 */
    segmentsDelta?: number;
    rawSegments?: number;
    /** 门票打折 / 赠送 / 改价（8.3.32 I16）：在店客人门票上有效的那条，按此刻的门票算；没有为 null，升级前的服务端没有这一项 */
    discount?: import('./ticket-discount').TicketDiscountView | null;
    /** 1206-06 / 07 / 08 按实际定票种：每张票、为什么、随票餐费（结账时另记一行）；升级前的服务端没有这一项 */
    pick?: import('./ticket-pick').TicketPickView;
  } | null;
  /** 已结账离店时的结账单 */
  checkout: { id: number; checkoutNo: string; status: 'completed' | 'voided' } | null;
  /** discountCents：有效明细上单项打折折掉的合计（8.2.1）；amountCents 照旧是原价合计 */
  bill: { id: number; billNo: string; status: VisitStatus; amountCents: number; lineCount: number; discountCents?: number };
  /** 手牌押金（8.2.1，含已退的） */
  deposits?: import('./tag-deposit').TagDeposit[];
  /** 锁牌外出（8.2.7）：此刻锁着的那一把（含锁之前收的预售）；没锁为 null */
  awayLock?: import('./away-lock').AwayLock | null;
  /** 值班经理取消过的超时提醒到第几小时（收银台改版 CX37：取消的是这一张浴票的提醒，下一张照旧标红）；没有为 0，升级前的服务端没有这一项 */
  overtimeDismissedHours?: number;
  /** 最近一次处理「挂账多」时的挂账（已减预付，店主 2026-12-27 客人待处理）；没处理过为 null，升级前的服务端没有这一项 */
  debtAckCents?: number | null;
  /** 结账锁单（8.3.27 I04）：锁着的时间、谁锁的、原因；没锁为 null。锁着不能挂账、转单、作废、打折、改票种 */
  billLock?: BillLock | null;
  lines: BillLine[];
  group: { id: number; groupNo: string; status: 'open' | 'closed'; mates: GroupMate[]; openAmountCents: number } | null;
  /** 收银台改版 CX66：会员是谁、什么时候、怎么挂上的（撤下会员 15 分钟的规矩按它）；没有会员为 null，升级前的服务端没有这一项 */
  memberAttach?: import('./member-pin').VisitMemberAttach | null;
  /** 收银台改版 CX49：这张由哪张手牌代付（两张都在店才有）；自己付为 null，升级前的服务端没有这一项 */
  payBy?: { visitId: number; tagCode: string } | null;
  /** 收银台改版 CX49：这张替哪几张代付（在店的）；left：已代付离场（店主 2026-12-16），这张结账时一定一起结 */
  paysFor?: { visitId: number; tagCode: string; left?: boolean }[];
  /** 记在这张牌上的 1 米以下儿童（店主 2026-12-17）：免票、不发牌，跟着这张牌离店；升级前的服务端没有这一项 */
  kids?: VisitKids;
  history: VisitHistoryEvent[];
  serverTime: string;
}

/** 改票种的返回：来访详情，另带照价收过、现在的票却含的那几餐（不自动退，页面提示一句）；没有的不带 */
export type VisitTicketChanged = VisitDetail & { paidMeals?: import('./dining-meals').PaidMealsCovered };

/** 代付离场（店主 2026-12-16，docs/CASHIER_REVAMP.md 第 20 节）：勾的一张的核对 */
export interface PayByLeaveItem {
  visitId: number;
  tagCode: string;
  /** 付钱的那张（在店的）；没设代付为 null */
  payerVisitId: number | null;
  payerTagCode: string | null;
  /** 记到付钱的那张的（分）：这张此刻结要付多少，扣掉它自己押着的押金、预付 */
  amount: number;
  /** 这张自己押着的押金、预付（分），付钱的那张结账时照押金抵扣 */
  prepaid: number;
  /** 走不了的原因（空 = 能走） */
  blockers: string[];
}

/** 代付离场：勾的这几张一起的核对 */
export interface PayByLeavePlan {
  items: PayByLeaveItem[];
  /** 合计记到付钱的那几张的（分） */
  amount: number;
  /** 各张的拦截与整笔的拦截（去重）；有一条就整笔不办 */
  blockers: string[];
}

/** 按操作编号查回 / 作废的结果 */
export type FrontdeskOpLookup =
  | { found: false; abandoned: boolean }
  | { found: true; type: 'checkin'; checkin: CheckinResult }
  | {
      found: true;
      type:
        | 'bill_post'
        | 'tag_swap'
        | 'line_move'
        | 'visit_incident'
        | 'line_discount'
        | 'tag_deposit'
        | 'tag_deposit_refund'
        | 'tag_away_lock'
        | 'tag_away_unlock'
        | 'meal_entry'
        | 'bill_lock'
        | 'bill_unlock'
        | 'bill_adjustment'
        | 'bill_adjustment_revoke'
        | 'ticket_downgrade'
        | 'ticket_downgrade_revoke'
        | 'ticket_discount'
        | 'ticket_discount_revoke'
        | 'group_buy_hold'
        | 'group_buy_hold_remove'
        | 'team_leave'
        | 'group_master'
        | 'member_detach'
        | 'visit_pay_by'
        | 'visit_pay_by_leave'
        | 'team_preauth'
        | 'overtime_dismiss'
        | 'guest_handled'
        | 'visit_kids';
      visit: VisitDetail;
    }
  | { found: true; type: 'checkout' | 'table_checkout'; checkout: CheckoutDetail }
  | { found: true; type: 'table_open' | 'table_post' | 'table_return'; session: import('./dining').TableSessionDetail }
  | { found: true; type: 'room_checkin' | 'room_extend' | 'room_deposit' | 'room_refund' | 'room_close'; stay: import('./rooms').StayDetail }
  | { found: true; type: 'usage_open' | 'usage_end' | 'usage_cancel' | 'usage_guest'; usage: import('./usages').UsageDetail }
  | { found: true; type: 'checkout_refund'; refund: import('./checkout').RefundDetail }
  /** 收银申请（8.2.30）：提交、批准反结账申请的编号都查回这张申请 */
  | { found: true; type: 'cashier_request' | 'cashier_void_approve'; request: import('./cashier-v8230').CashierRequestView }
  | { found: true; type: 'booking_create' | 'booking_change'; booking: import('./bookings').BookingDetail }
  /** 技师停牌、复牌、休假（8.0.8），手机端接钟、起钟、下钟：查回那位技师，页面按最新的钟房看板显示；以前手机端记成钟单号的旧行分不清，为 null（#976） */
  | { found: true; type: 'technician_state'; technicianId: number | null }
  /** 桌台动作（8.1.15）：清台、维修、恢复、并台、拆台——编号记下的那一条桌台记录 */
  | { found: true; type: 'table_state' | 'table_merge'; action: import('./dining-v8115').TableActionResult }
  /** 房态中心的房间动作（8.1.16）：维修、恢复、标待清、清洁完成、换房、退房、并房、拆并——编号记下的那一条房间事件 */
  | { found: true; type: 'space_state' | 'space_dispatch'; action: import('./room-center').RoomActionResult }
  /**
   * 点单页下单（挂账）从餐饮这边查回、作废（8.1.15，`/api/dining/ops`）：只说生效了、记在哪次来访上，不给整张账单——
   * 康美部只有点单权限，看不到前台的账（Codex 审查 f6327a4）
   */
  | { found: true; type: 'dining_order'; visitId: number }
  /** 餐厅入口登记进餐（8.2.8，`/api/dining/meal-entry-ops`）：只说登上了、记在哪次来访上（平板没有前台读的权限） */
  | { found: true; type: 'meal_entered'; visitId: number }
  /** 房态点单（回测整改 P07，`/api/room-center/order-ops`）：生效了、记在哪次来访上 */
  | { found: true; type: 'room_order'; visitId: number }
  /** 房态与项目安排挂账（`/api/room-center/bill-ops`，迁移 1033）：生效了、记在哪次来访上，不暴露整张前台账单 */
  | { found: true; type: 'room_bill'; visitId: number }
  /** 排队等房（1206-05，`/api/room-center/wait-ops`）：排上了、是哪次来访（排着、留了房还是已经结束看房态中心看板） */
  | { found: true; type: 'room_wait'; visitId: number };

export interface CheckinResult {
  replayed: boolean;
  /** billId 起的三项（2027-01-01）：发卡台发完先把这几位放进看板，不等下一次取（client deskFresh.ts） */
  visits: { id: number; visitNo: string; tagCode: string; zone: TagZone; billId: number; groupId: number | null; checkedInAt: string }[];
  groupNo: string | null;
  /** 这次发牌顺带标成「已到店」的预约（8.1.15 发牌前风控；没有为空） */
  arrivedBookings: { bookingNo: string; tagCode: string }[];
}

/**
 * 两个台的入口谁看得到（8.1.15 前台 1 细化，YB2）：有「接待发牌、挂账、换牌」的看得到发卡台，有「结账收款」的看得到收银台，
 * 两项都有的两个都看得到；两项都没有、只有查看的两个都能进去看（不能操作）。连查看都没有的都看不到。
 */
export function deskEntries(permissions: readonly string[]): { issue: boolean; cashier: boolean } {
  const read = permissions.includes('frontdesk.read');
  const operate = permissions.includes('frontdesk.operate');
  const checkout = permissions.includes('frontdesk.checkout');
  return { issue: read && (operate || !checkout), cashier: read && (checkout || !operate) };
}

export interface FrontdeskCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}
