import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { arCreditLeft, type ArAccountOption } from '@shared/ar';
import { spendQuotaText, type SpendQuota } from '@shared/spend-quota';
import { BadgePercent, Plus, ShieldCheck, Ticket, TicketCheck, Trash2, UserRound, WalletCards } from 'lucide-react';
import { DISCOUNT_TARGET_LABELS, rateText } from '@shared/benefits';
import {
  CHECKOUT_METHOD_LABELS,
  COUPON_CODE_PATTERN,
  COUPON_PLATFORM_LABELS,
  COUPON_PLATFORMS,
  isManualEpay,
  isPosRef,
  MANUAL_EPAY_REF_REQUIRED,
  normalizeCouponCode,
  type CheckoutMethod,
  type CouponPlatform,
  type MemberDiscountOption,
} from '@shared/checkout';
import { formatStoreCouponCode, normalizeStoreCouponCode, STORE_COUPON_CODE_PATTERN, type CheckoutCouponOption } from '@shared/coupons';
import { fundsOf, spendable, splitWallet, type LotBalance } from '@shared/wallet-lots';
import type { CompanyChargeGrant, CompanyChargeGrantRequest, DiscountGrant, DiscountGrantRequest } from '@shared/grants';
import type { CompanyReason } from '@shared/dining-v8224';
import { companyGrantFits, CompanyPayRow, companyRequest } from './CompanyPayRow';
import { maskPhone, PAYMENT_METHODS } from '@shared/labels';
import { formatHkd, hkdDue, hkdWorth, rateText as hkdRateText } from '@shared/cashier-v8230';
import { DEFAULT_FRONTDESK_RULES, normalizeTagCode, type FrontdeskRules } from '@shared/frontdesk';
import { resolveDiscountPolicy, type WcpDiscountPolicy } from '@shared/line-discount';
import { checkoutRoundOff, checkoutServiceFee, withServiceFees, type RoundOffPlan, type ServiceFeePlan } from '@shared/frontdesk-billing';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { splitForDues } from '@shared/leave-wallet';
import type { TagDepositKind } from '@shared/tag-deposit';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { Money } from '../../components/Money';
import { Badge, Button, Input, Kbd, MoneyInput, Select } from '../../components/ui';
import { composing, openDialog } from '../../lib/keymap';
import type { PayTxView, VerificationView } from '@shared/integrations';
import { ScanPayButton, ScanRefundButton, usePayTerminalStatus, type PayScope } from '../pay/ScanPay';
import { VerifyButton } from '../pay/VoucherVerify';
import { AccountDialog } from '../receivables/AccountDialog';

// 结账收款（手牌结账与餐饮桌台结账共用）：可组合多种方式，收款合计等于应收才能结清。
// R1.2（店主 2026-10-29 签认）：「优惠 / 免单」由值班经理及以上当场授权（这几张手牌或这几桌、这个金额），
// 原因随授权填写，店员不能自行抹零；「其他」收款必须填备注；储值只能用本次结账客人里的会员。

/** 可以用储值支付的会员（本次结账客人里的会员），附余额 */
export interface PayMember {
  id: number;
  name: string;
  memberNo: string;
  principalBalance: number;
  bonusBalance: number;
  status: 'active' | 'frozen';
  /** 充值当日的储值额度（8.0.4 需求表 04）：当天没充值为空；结账前核对带来，服务端入账时再核对一遍 */
  spendQuota?: SpendQuota | null;
  /** 按每笔充值分批的各批余额（docs/WALLET_LOTS.md）；没启用时没有这一项，照总额算 */
  lots?: LotBalance[] | null;
  /** AW19：外出收预付——会员卡只付会员自己那张手牌的，最多付这么多（分）；照常结账、团员结账不带 */
  payCap?: number;
}

/** 选储值会员时的说明：没有会员时的提示与规则 */
export interface WalletHint {
  none: string;
  rule: string;
}
const VISIT_WALLET_HINT: WalletHint = { none: '本次结账的客人里没有会员。', rule: '只能用本次结账客人里的会员储值支付；同行朋友请合并到同一张结账单' };

/** 这位会员这次最多能用储值付多少：可用余额（本金 + 赠金），当天充过值的再按储值额度封顶（8.0.4），外出收预付再按他自己那张封顶（AW19） */
const walletCap = (m: PayMember) => Math.min(spendable(fundsOf(m)), m.spendQuota ? m.spendQuota.remaining : Number.MAX_SAFE_INTEGER, m.payCap ?? Number.MAX_SAFE_INTEGER);
/** AW19：外出收预付时会员卡这一笔超过他自己那张手牌的应收（服务端 AWAY_WALLET_OWN 同一条）；没超、照常结账为 null */
export const payCapProblem = (m: PayMember, cents: number): string | null =>
  m.payCap !== undefined && cents > m.payCap ? `会员卡只付会员自己那张手牌的，最多 ${formatYuan(m.payCap)}；其余请用别的方式付` : null;

/** 团员结账离场时挂的账、刷的会员卡转到这张单上的（CX100、CX103）：单位、会员、金额都照那时的整笔转，不能改、不能补齐、不能去掉 */
const isCarried = (r: Pick<PayRow, 'method' | 'deposit'>): boolean => !!r.deposit && (r.method === 'on_account' || r.method === 'wallet');

/** 能「补齐到应收」的一笔：金额能改（券、扫码到账、验过的券、优惠的金额不能随手改），补完以后大于 0 */
const fillable = (r: PayRow, cents: number | null, remaining: number | null) =>
  remaining !== null &&
  remaining !== 0 &&
  !['store_coupon', 'discount', 'company'].includes(r.method) &&
  !isCarried(r) &&
  !r.payTx &&
  !r.verification &&
  !r.holdId &&
  !r.collected &&
  (cents ?? 0) + remaining > 0;

/**
 * 收银台（SY7）：在收款明细里改了底部记下的一笔。现金改少了、客人给的没写：原来收的就是客人给的，差额当找零
 * （核对清单、完成页大字写「找零」，不会忘了退）；别的照改
 */
export function editedRow(r: PayRow, patch: Partial<PayRow>): Partial<PayRow> {
  if (patch.method && patch.method !== r.method) return { ...patch, via: undefined };
  if (patch.amount === undefined || r.method !== 'cash' || r.hkd || r.orig === undefined || r.tendered.trim()) return patch;
  const next = parseYuan(patch.amount);
  return next !== null && next < r.orig ? { ...patch, tendered: centsToInput(r.orig) } : patch;
}

export interface PayRow {
  id: number;
  method: CheckoutMethod;
  /** 金额（元，输入框原文） */
  amount: string;
  ref: string;
  member: PayMember | null;
  platform: CouponPlatform;
  code: string;
  dealName: string;
  /** 现金：客人实给的金额（只用于计算找零，不登记；8.2.30 收港元时是港元，要登记） */
  tendered: string;
  /** 现金（8.2.30）：收的是港元 */
  hkd: boolean;
  /** 优惠 / 免单：原因与当场授权（授权绑定这几张手牌或这几桌与金额，改了要重新授权）；公司承担（8.2.4）时 reason 是说明 */
  reason: string;
  grant: DiscountGrant | CompanyChargeGrant | null;
  /** 公司承担（8.2.4）的原因 */
  companyReason: CompanyReason;
  /** 券抵扣（v0.7.20）：选中的券（能抵多少由服务端按此刻的明细算好）；输入券码核对时的原文 */
  coupon: CheckoutCouponOption | null;
  couponInput: string;
  /** 挂账（8.0.7 A3）：协议单位与签单人 */
  accountId: number | null;
  signer: string;
  /** 扫码收款（8.0.21）：到账的那笔交易；有了以后金额、参考号锁定 */
  payTx: PayTxView | null;
  /** 收银台改版 CX54：这笔扫码原来是别的手牌（桌）的，挪来用的当场授权 */
  reuseGrantId?: string;
  /** 平台验券（8.0.21）：验过的那一次；有了以后平台、券码、项目、金额锁定 */
  verification: VerificationView | null;
  /** 优惠 / 免单（8.3.30 I17）：结账前记好的整单调整（记的时候已经授权）；有了以后金额锁定、不再要授权 */
  adjustmentId?: number | null;
  /** 团购券（8.3.34 I19）：收款前登记在账单上的那一张；平台、券码、项目、金额都锁定（抵多少由服务端按此刻的账单算） */
  holdId?: number | null;
  /**
   * 押金 / 预付抵扣：这一笔是哪一笔押着的押金抵的（押金单号）。收款方式跟着那笔押金，不能改：结账时押金按原方式退、
   * 这一笔按这里的方式记收款，改了就成了凭空的「退现金、收微信」（Codex #309 P1）
   */
  deposit?: string;
  /** 押着的这笔是押金还是预付：只用来定叫法（「押金抵扣」「预付抵扣」），不发给服务端 */
  depositKind?: TagDepositKind;
  /**
   * CX103：团员结账离场时刷会员卡付的那一笔（deposit 是押金单号）——离场时已经从他卡里扣过，这里只转到结账单：哪位会员、当时扣的本金赠金。
   * 这一行的 member 是空的，余额、当天额度、消费密码、「同一位会员合并为一笔」都不管它
   */
  leaveCard?: { memberId: number; principal: number; bonus: number };
  /**
   * 收银台（店主 2026-12-17，SY3）：收这一笔时按的那个按钮（人民币现金、POS机、第三方支付、会员卡……），结账区的分笔清单、核对清单照它叫；
   * 只在页面上用，不发给服务端（payments() 照字段一个个拼）。在收款明细里换了收款方式就不再算数
   */
  via?: string;
  /**
   * 收银台（SY7）：在底部记这一笔时的金额（分）。后来在收款明细里改了的，结账区写「原 ¥x → ¥y」；
   * 现金改少了，原来收的记成客人给的（差额当找零，不会忘了退）。只在页面上用，不发给服务端
   */
  orig?: number;
  /**
   * 收银台（SY7）：钱已经在机器上收到了（POS 刷了卡、收款机上到账了，记的时候输过单号）。金额锁住：
   * 要改先在机器上撤销、删掉这一笔重收，不能光改数字（改了账和实际收的就对不上）。只在页面上用
   */
  collected?: boolean;
}

/**
 * 手工登记的电子收款：扫码通道正常时不许手工登记微信、支付宝（CX74）；微信、支付宝、银行卡（没挂扫码收款的）必填参考号，4–32 位字母或数字（CX73，
 * 8.2.27 起敲成金额、多敲了空格的这里拦下）。押金 / 预付的抵扣行（带押金单号）不是新收的钱，两样都不管，与服务端 isDepositOffset 一样（CX13）。
 * #537 P1（2026-12-14 验收）：微信收的外出预付在结账时自动抵，这里没认抵扣行，要人改成原交易号才结得了。
 */
export function manualEpayProblem(r: Pick<PayRow, 'method' | 'ref' | 'payTx' | 'deposit'>, manualScanBlocked: boolean): string | null {
  if (r.deposit) return null;
  if (manualScanBlocked && (r.method === 'wechat' || r.method === 'alipay') && !r.payTx) return '扫码收款通道正常：微信、支付宝请点「扫码收款」扫客人的付款码';
  if (isManualEpay({ method: r.method, payTxId: r.payTx?.id }) && !isPosRef(r.ref)) return MANUAL_EPAY_REF_REQUIRED;
  return null;
}

let paySeq = 1;
const newRow = (method: CheckoutMethod, amount: number): PayRow => ({
  id: paySeq++,
  method,
  amount: amount > 0 ? centsToInput(amount) : '',
  ref: '',
  member: null,
  platform: 'meituan',
  code: '',
  dealName: '',
  tendered: '',
  hkd: false,
  reason: '',
  grant: null,
  companyReason: 'unwell',
  coupon: null,
  couponInput: '',
  accountId: null,
  signer: '',
  payTx: null,
  verification: null,
});

export const QUICK_METHODS: CheckoutMethod[] = ['wechat', 'alipay', 'cash', 'bank_card', 'other', 'wallet', 'coupon', 'store_coupon', 'discount', 'on_account', 'company'];

/** 结账用券（v0.7.20）：会员的券（结账核对里列出）与输入券码核对；没有时不显示「券抵扣」 */
interface CouponSource {
  options: CheckoutCouponOption[];
  /** 按券码核对（这次结账的手牌或桌台）；没有这张券返回 null */
  check: (code: string) => Promise<CheckoutCouponOption | null>;
}

/** 提交给服务端的一笔收款 */
export type PaymentBody =
  | { method: 'wallet'; memberId: number; amount: number; expectedSplit: { principal: number; bonus: number }; depositNo?: string }
  | { method: 'coupon'; platform: CouponPlatform; code: string; dealName: string; amount: number; verificationId?: number; holdId?: number }
  | { method: 'discount'; amount: number; grantId: string }
  | { method: 'discount'; amount: number; adjustmentId: number }
  | { method: 'store_coupon'; code: string; amount: number }
  | { method: 'member_discount'; memberId: number; benefitId: number; amount: number }
  | { method: 'count_card'; cardId: number; uses: number; amount: number }
  | { method: 'on_account'; accountId: number; signer: string; amount: number; depositNo?: string }
  | { method: 'company'; amount: number; reason: CompanyReason; note: string; grantId: string }
  | {
      method: Exclude<CheckoutMethod, 'wallet' | 'coupon' | 'discount' | 'store_coupon' | 'member_discount' | 'count_card' | 'on_account' | 'company'>;
      amount: number;
      ref: string;
      payTxId?: number;
      reuseGrantId?: string;
      hkd?: { tendered: number; ratePpm: number };
    };

/** 收银台规则里结账要用的（8.2.30 / 2026-12-27）：港元汇率、大额找零门槛与 WCP 四层级优惠配置 */
export function useCashRules(): { hkdRatePpm: number | null; bigChangeCents: number; discountPolicy: WcpDiscountPolicy; walletProof: boolean } {
  const q = useQuery({ queryKey: ['frontdesk', 'rules'], queryFn: () => api.get<FrontdeskRules>('/api/frontdesk/rules'), staleTime: 60_000, retry: false });
  return {
    hkdRatePpm: q.data?.hkdRatePpm ?? null,
    bigChangeCents: q.data?.bigChangeCents ?? DEFAULT_FRONTDESK_RULES.bigChangeCents,
    discountPolicy: resolveDiscountPolicy(q.data),
    // 储值付款要当场凭证（亮会员码结账）开没开：只用来决定什么时候请客人亮码，扣不扣由服务端核销说了算
    walletProof: q.data?.walletProofRequired ?? DEFAULT_FRONTDESK_RULES.walletProofRequired,
  };
}

/** 现金这一笔的找零（8.2.30）：人民币按实给 − 收款；港元按实给折成人民币 − 收款（找人民币）。没填实给或填错为 null */
export function cashChange(row: Pick<PayRow, 'tendered' | 'hkd'>, cents: number | null, ratePpm: number | null): { worth: number; change: number } | null {
  const given = parseYuan(row.tendered);
  if (given === null || cents === null || !row.tendered.trim()) return null;
  const worth = row.hkd ? (ratePpm === null ? null : hkdWorth(given, ratePpm)) : given;
  return worth === null ? null : { worth, change: worth - cents };
}

/** 储值行的会员换成结账核对里最新的那位（同一 id；没变的不换，免得无谓地重画）；members 还没取到时原样返回 */
export function refreshRowMembers(rows: PayRow[], members: readonly PayMember[] | null): PayRow[] {
  if (!members) return rows;
  let changed = false;
  const out = rows.map((r) => {
    if (!r.member) return r;
    const fresh = members.find((m) => m.id === r.member!.id);
    if (!fresh || JSON.stringify(fresh) === JSON.stringify(r.member)) return r;
    changed = true;
    return { ...r, member: fresh };
  });
  return changed ? out : rows;
}

/**
 * 收款登记的状态与核对：每笔的金额、储值扣款构成（余额不足、会员不在本次结账里）、团购券码、「其他」备注、
 * 现金实给、优惠原因与授权（grantFits：授权仍覆盖本次结账的对象与金额）。open 变为 true 时清空。
 */
/** 收款中账单在别处变了，自动带的几笔（整单调整、登记的团购券、押金抵扣）要怎么换（防并发 BK18，cashierDeskDue.ts 的 presetSync） */
export interface PresetSync {
  /** 去掉的几笔（行号） */
  drop: number[];
  /** 改金额的几笔（行号 → 分） */
  set: Map<number, number>;
  add: [CheckoutMethod, number, Partial<PayRow>][];
  /** 去掉的里面有在别处退掉的押金 */
  depositGone: boolean;
}

export function usePayRows(opts: {
  open: boolean;
  total: number | null;
  /** 本次结账可用储值的会员；核对数据还没取到时为 null（不核对会员是否在本次结账里） */
  members: PayMember[] | null;
  grantFits: (grant: DiscountGrant | null, cents: number) => boolean;
  /** 补录纸质单：不能用会员储值 */
  backfill: boolean;
  /** 对象的叫法（「手牌」「桌台」），用于提示授权要重新做 */
  scopeName: string;
  locked: boolean;
  onEdit: () => void;
  /** 结账核对里最新的券（能抵多少）：选中的券金额变了时提示重新选 */
  coupons?: CheckoutCouponOption[] | null;
  /**
   * 会员折扣（v0.7.25，只有手牌结账）：结账核对给出的省得最多的一种。没选券、优惠 / 免单时自动带上（算进已收、不能单独去掉）；
   * 选了券或优惠 / 免单就不用（二选一，M45）
   */
  memberDiscount?: MemberDiscountOption | null;
  /**
   * 次卡（v0.7.28，只有手牌结账）：结账对话框里选的几张卡这次抵多少（同一个算法分配好的）；用了次卡就不打会员折扣、
   * 不能再用券与优惠 / 免单（二选一）。problem 是分配不下（例如选的次数多于能抵的份数）
   */
  countCard?: { amount: number; payments: Extract<PaymentBody, { method: 'count_card' }>[]; problem: string | null } | null;
  /**
   * 自动抹零（门店需求 1205-18，只有手牌结账）：结账核对给的档与能记的行；按收款里的会员折扣、次卡、券、团购券、优惠算这次抹多少
   * （@shared/frontdesk-billing，与结账同一个算法），还差 = 应收 − 抹零 − 已收
   */
  roundOff?: RoundOffPlan | null;
  /**
   * 服务费（门店需求 1205-00，只有手牌结账；店主 2026-12-07 CX03 一律折后）：结账核对给的比例与每位客人的计费基数；
   * 按收款里的会员折扣、券、次卡、团购券、优惠扣完以后算（@shared/frontdesk-billing，与结账同一个算法），加进要收的。
   * total 是不含服务费的应收 − 单项打折；还差 = total + 服务费 − 抹零 − 已收
   */
  serviceFee?: ServiceFeePlan | null;
  /**
   * 收银台改版 CX12（买单不离场按手牌）：同一次收款里替留下的几张先付的全额，加进要收的（不算服务费、不抹零）；
   * 服务端从现金、银行卡、微信、支付宝那几笔里取出来，各记一笔预付
   */
  extra?: number;
  /** CX95：押着的团员预付上记的、团员结账时已抹掉的零头合计（waivedOf），算进这次的抹零 */
  waived?: number;
  /**
   * CX103：团员结账时每张手牌这次收多少（合计就是 total）——一笔会员卡付几张的，服务端按张先后一张一张扣，扣款构成也照这样算
   * （按比例扣的店，整笔算会差几分）。普通结账不传
   */
  cards?: readonly number[] | null;
}) {
  const session = useSession();
  const cashRules = useCashRules();
  // 收银台改版 CX74：扫码通道正常、后台开关开着时不能手工登记微信 / 支付宝（服务端也拦；补录不管）
  const terminal = usePayTerminalStatus(opts.open && !opts.backfill);
  const manualScanBlocked = !opts.backfill && terminal.data?.manualAllowed === false;
  const [rows, setRows] = useState<PayRow[]>([]);
  /** 正在请值班经理授权的那一笔（优惠 / 免单、公司承担）；收银台在结账区按回车也能打开（店主 2026-12-17 SY5，整单免掉在收款时授权） */
  const [authorizing, setAuthorizing] = useState<number | null>(null);
  /** 防并发 BK5：还有没处理的扫码 / POS 钱、值班经理授权先结账的授权编号（结账时带上） */
  const [conflictGrant, setConflictGrant] = useState<string | null>(null);
  useResetOnOpen(opts.open, () => {
    setRows([]);
    setAuthorizing(null);
    setConflictGrant(null);
  });
  // 储值那几笔记的是加上那一刻的会员快照；结账核对重取以后（例如收款途中「去充值」充完值）换成最新的余额与额度，
  // 不然补齐的上限、余额不足的提示和发给服务端的本金 / 赠金构成都还按充值前的算，重提一直被拒（收银台排查 2026-12-05）
  useEffect(() => setRows((list) => refreshRowMembers(list, opts.members)), [opts.members]);

  const rowCents = rows.map((r) => parseYuan(r.amount));
  const countCard = opts.countCard && opts.countCard.payments.length > 0 ? opts.countCard : null;
  const hasDiscountRow = rows.some((r) => r.method === 'discount');
  const hasCouponRow = rows.some((r) => r.method === 'store_coupon');
  // 2026-12-27：会员折扣仍与店内券、次卡严格二选一；有结账优惠（discount）时仅开启 stackable 的会员折扣可同单保留
  const memberDiscount = opts.memberDiscount && !hasCouponRow && !countCard && (!hasDiscountRow || opts.memberDiscount.stackable === true) ? opts.memberDiscount : null;
  const paid = rowCents.reduce<number>((s, c) => s + (c ?? 0), 0) + (memberDiscount?.amount ?? 0) + (countCard?.amount ?? 0);
  const benefitPays = [
    ...(memberDiscount ? [{ method: 'member_discount', amount: memberDiscount.amount }] : []),
    ...(countCard ? [{ method: 'count_card', amount: countCard.amount }] : []),
    ...rows.map((r, i) => ({ method: r.method, amount: rowCents[i] ?? 0 })),
  ];
  const serviceFee = checkoutServiceFee(opts.serviceFee, benefitPays);
  const billDue = opts.total === null ? null : opts.total + serviceFee.amount;
  const roundOff = billDue === null ? 0 : checkoutRoundOff(billDue, benefitPays, withServiceFees(opts.roundOff, serviceFee.byVisit), opts.waived ?? 0).amount;
  const due = billDue === null ? null : billDue + (opts.extra ?? 0);
  const remaining = due === null ? null : due - roundOff - paid;
  // 收银台改版 CX52：多收的不超过扫码到账的那几笔时，是「多扫」：照样能结，多出的结账时自动原路退回（服务端核对同一个数）
  const scanPaid = rows.reduce((n, r, i) => (r.payTx ? n + Math.max(0, rowCents[i] ?? 0) : n), 0);
  const overScan = remaining !== null && remaining < 0 && -remaining <= scanPaid ? -remaining : 0;
  const splitOf = (r: PayRow, cents: number | null) => {
    if (!r.member || !cents || cents <= 0) return null;
    const [funds, rule] = [fundsOf(r.member), session.rules.deductionRule];
    return opts.cards ? splitForDues(rowCents, rows.indexOf(r), opts.cards, funds, rule) : splitWallet(cents, funds, rule);
  };
  const rowProblem = (r: PayRow, i: number): string | null => {
    const c = rowCents[i];
    // 8.3.26 I15 Bug 3：储值这一笔填的是 0、会员停用或余额 / 额度扣不了时，先说真实原因（原来只报「请填写金额」）
    if (r.method === 'wallet' && r.member && (c === null || c === undefined || c <= 0)) {
      if (r.member.status !== 'active') return '会员已停用';
      if (r.member.payCap === 0) return '他自己那张没有要收的，请用别的方式付';
      if (walletCap(r.member) <= 0) return r.member.spendQuota && r.member.principalBalance + r.member.bonusBalance > 0 ? '今日充值可用额度已用完，请用别的方式付' : '储值余额为 ¥0，请用别的方式付';
    }
    if (c === null || c === undefined || c <= 0) return '请填写金额';
    if (r.method === 'wallet' && !r.leaveCard) {
      if (opts.backfill) return '补录的结账不能用会员储值，请按纸质单上的实际收款方式登记';
      if (!r.member) return '请选择会员';
      // 改了勾选的手牌（桌）后，原来选的会员可能已不在本次结账里
      if (opts.members && !opts.members.some((m) => m.id === r.member!.id)) return '这位会员不在本次结账的客人里，请重新选择';
      if (r.member.status !== 'active') return '会员已停用';
      const over = payCapProblem(r.member, c);
      if (over) return over;
      const s = splitOf(r, c);
      if (s && !s.ok) return `余额不足，还差 ¥${(s.shortfall / 100).toFixed(2)}`;
      // 充值当日的储值额度（8.0.4 需求表 04，HY02）：同一位会员几行储值合起来算，超了拦下并提示剩余额度
      const q = r.member.spendQuota;
      if (q) {
        const used = rows.reduce((sum, x, j) => (x.method === 'wallet' && x.member?.id === r.member!.id ? sum + (rowCents[j] ?? 0) : sum), 0);
        if (used > q.remaining)
          return `超过今天的储值额度：剩余 ${formatYuan(q.remaining)}（充值前余额 ${formatYuan(q.priorBalance)} + 今日充值 ${formatYuan(q.recharged)} × ${q.pct}%），其余请用别的方式付`;
      }
    }
    if (r.method === 'coupon' && !COUPON_CODE_PATTERN.test(normalizeCouponCode(r.code))) return '请填写完整券码';
    if (r.method === 'on_account') {
      if (!r.accountId) return '请选择协议单位';
      if (!r.signer.trim()) return '请写签单人';
      // CX100：团员结账离场时挂的、转到这张单上的几笔不算这次新挂的
      if (!r.deposit && rows.filter((x) => x.method === 'on_account' && !x.deposit).length > 1) return '一张结账单只能挂一笔账，请合并金额';
    }
    if (r.method === 'other' && !r.ref.trim()) return '「其他」收款请在备注里写明收的是什么';
    const epay = manualEpayProblem(r, manualScanBlocked);
    if (epay) return epay;
    if (r.method === 'cash' && r.hkd) {
      // 港元（8.2.30）：实给的港元要登记（交班按港元对实点），折成人民币要够这笔
      const rate = cashRules.hkdRatePpm;
      if (rate === null) return '门店没有设港元汇率，不能收港元';
      if (!r.tendered.trim()) return '请填客人实给的港元';
      const x = cashChange(r, c, rate);
      if (!x || parseYuan(r.tendered)! <= 0) return '客人实给的港元不正确';
      if (x.change < 0) return `港元不够：这笔至少要 ${formatHkd(hkdDue(c, rate))}`;
    } else if (r.method === 'cash' && r.tendered.trim()) {
      // 「客人实给」只用来算找零，不登记；填了却少于这笔现金，说明现金没收够（测试服 E2E 报告 BUG-2）
      const given = parseYuan(r.tendered);
      if (given === null) return '客人实给的金额不正确';
      if (given < c) return `客人实给少于这笔现金，还差 ¥${((c - given) / 100).toFixed(2)}；请核对现金或改收款方式`;
    }
    if (r.method === 'company') {
      if (r.companyReason === 'other' && r.reason.trim().length < 2) return '公司承担选「其他」请写说明（至少 2 个字）';
      if (rows.filter((x) => x.method === 'company').length > 1) return '公司承担一张结账单只能登记一笔，请合并金额';
      if (!companyGrantFits(r, c, opts.grantFits)) return r.grant ? `${opts.scopeName}、金额或原因改了，请按当前内容重新授权` : '请值班经理、店总或店主当场授权';
    }
    if (r.method === 'discount') {
      if (r.reason.trim().length < 2) return '请填写优惠原因（至少 2 个字），例如：抹零、投诉补偿';
      if (!r.adjustmentId && !opts.grantFits(r.grant as DiscountGrant | null, c)) {
        return r.grant ? `${opts.scopeName}或金额改了，请按当前内容重新授权` : '请有授权权限的部门负责人、总经办成员或总裁当场授权';
      }
      if (rows.some((x) => x.method === 'store_coupon' && !x.coupon?.stackable)) return '该券未开启「可与其他优惠同享」，不能和优惠 / 免单同时用';
      if (countCard) return '次卡不能和优惠 / 免单同时用，请二选一';
    }
    return null;
  };
  // 券抵扣（v0.7.20）：要先选券（金额由服务端算好、不能改）；每单最多 1 张；结账核对刷新后这张券能抵的变了要重新选
  const couponProblem = (r: PayRow): string | null => {
    if (!r.coupon) return '请选一张券，或输入券码核对';
    if (!r.coupon.usable) return r.coupon.reason ?? '这张券现在不能用';
    if (hasDiscountRow && !r.coupon.stackable) return '本单已有优惠 / 免单，该券未开启「可与其他优惠同享」';
    const latest = opts.coupons?.find((o) => o.code === r.coupon!.code);
    if (latest && (latest.amount !== r.coupon.amount || !latest.usable)) {
      return latest.usable ? `账单有变化，这张券现在能抵 ${formatYuan(latest.amount)}，请重新选一次` : (latest.reason ?? '这张券现在不能用');
    }
    if (rows.filter((x) => x.method === 'store_coupon').length > 1) return '每张结账单最多用 1 张券';
    if (countCard) return '次卡不能和券同时用，请二选一';
    return null;
  };
  const problems = rows.map((r, i) => (r.method === 'store_coupon' ? couponProblem(r) : rowProblem(r, i)));
  const walletMembers = rows.filter((r) => r.method === 'wallet' && r.member).map((r) => r.member!.id);
  const dupWallet = new Set(walletMembers).size !== walletMembers.length;

  const edit = (fn: () => void) => {
    if (opts.locked) return;
    opts.onEdit();
    fn();
  };
  const addRow = (method: CheckoutMethod) =>
    edit(() => {
      // 券抵扣的金额等选了券再定
      const row = newRow(method, method === 'store_coupon' ? 0 : Math.max(0, remaining ?? 0));
      if (method === 'wallet') {
        // 8.3.26 I15：先挑还能扣的会员（停用、余额 ¥0、额度用完的排后面，选上了 rowProblem 会说原因）
        const unused = opts.members?.filter((x) => !rows.some((r) => r.member?.id === x.id)) ?? [];
        const m = unused.find((x) => x.status === 'active' && walletCap(x) > 0) ?? unused[0];
        if (m) {
          row.member = m;
          // 混合支付（8.1.44）：储值默认扣到余额（与当天的储值额度）为止，剩下的再点别的方式补，默认就是还差的部分
          row.amount = centsToInput(Math.max(0, Math.min(remaining ?? 0, walletCap(m))));
        }
      }
      setRows((list) => [...list, row]);
    });
  /**
   * 带好内容的一笔（8.0.21：预付的渠道订单默认带一行团购券）。带回来的会员卡那笔记着退出收款时的会员：换成这一趟的
   * （外出收预付和结账给的余额不是同一个口径，AW19）
   */
  const addPreset = (method: CheckoutMethod, amount: number, patch: Partial<PayRow>) => setRows((list) => refreshRowMembers([...list, { ...newRow(method, amount), ...patch }], opts.members));
  /** 自动带的几笔跟着账单换（防并发 BK18）：不是员工改的，不清结账的报错 */
  const syncPresets = (r: PresetSync) =>
    setRows((list) => [
      ...list.filter((x) => !r.drop.includes(x.id)).map((x) => (r.set.has(x.id) ? { ...x, amount: centsToInput(r.set.get(x.id)!) } : x)),
      ...r.add.map(([method, amount, patch]) => ({ ...newRow(method, amount), ...patch })),
    ]);
  const update = (id: number, patch: Partial<PayRow>) => edit(() => setRows((list) => list.map((r) => (r.id === id ? { ...r, ...editedRow(r, patch) } : r))));
  /** CX53：已扫码到账的不能删（只能「退回这笔」，退了以后用 dropRefunded 去掉） */
  const remove = (id: number) => edit(() => setRows((list) => list.filter((x) => x.id !== id || !!x.payTx)));
  const dropRefunded = (id: number) => edit(() => setRows((list) => list.filter((x) => x.id !== id)));
  /** 这一笔补齐到应收（8.1.44 混合支付）：把还差的加到这一笔上，或把多收的从这一笔里减掉 */
  const fill = (id: number) =>
    edit(() =>
      setRows((list) =>
        list.map((r, i) => {
          if (r.id !== id || remaining === null) return r;
          let cents = Math.max(0, (rowCents[i] ?? 0) + remaining);
          // 8.3.26 I15 Bug 5：储值补齐也不超过这位会员这次能扣的（余额与当天额度，同一会员别的储值行已用的扣掉）
          if (r.method === 'wallet' && r.member) {
            const others = list.reduce((sum, x, j) => (j !== i && x.method === 'wallet' && x.member?.id === r.member!.id ? sum + Math.max(0, rowCents[j] ?? 0) : sum), 0);
            cents = Math.min(cents, Math.max(0, walletCap(r.member) - others));
          }
          return { ...r, amount: centsToInput(cents) };
        }),
      ),
    );
  /** 授权弹窗签发后记到那一笔上（不经过 edit：授权时表单没有锁） */
  const setGrant = (id: number, grant: DiscountGrant | CompanyChargeGrant) => setRows((list) => list.map((r) => (r.id === id ? { ...r, grant } : r)));

  /** 按登记的收款生成提交内容（调用前 ok 必须为 true） */
  const payments = (): PaymentBody[] => [
    ...(memberDiscount ? [{ method: 'member_discount' as const, memberId: memberDiscount.memberId, benefitId: memberDiscount.benefitId, amount: memberDiscount.amount }] : []),
    ...(countCard?.payments ?? []),
    ...rows.map((r, i): PaymentBody => {
      const amount = rowCents[i]!;
      if (r.method === 'wallet' && r.leaveCard) {
        const { memberId, principal, bonus } = r.leaveCard;
        return { method: 'wallet' as const, memberId, amount, expectedSplit: { principal, bonus }, depositNo: r.deposit };
      }
      if (r.method === 'wallet') {
        const s = splitOf(r, amount);
        return { method: 'wallet' as const, memberId: r.member!.id, amount, expectedSplit: s && s.ok ? { principal: s.principal, bonus: s.bonus } : { principal: amount, bonus: 0 } };
      }
      if (r.method === 'coupon') {
        if (r.holdId) return { method: 'coupon' as const, platform: r.platform, code: r.code, dealName: r.dealName, amount, holdId: r.holdId };
        if (r.verification)
          return { method: 'coupon' as const, platform: r.verification.platform, code: r.verification.code, dealName: r.verification.dealName, amount, verificationId: r.verification.id };
        return { method: 'coupon' as const, platform: r.platform, code: normalizeCouponCode(r.code), dealName: r.dealName.trim(), amount };
      }
      if (r.method === 'discount') return r.adjustmentId ? { method: 'discount' as const, amount, adjustmentId: r.adjustmentId } : { method: 'discount' as const, amount, grantId: r.grant!.grantId };
      if (r.method === 'company') return { method: 'company' as const, amount, reason: r.companyReason, note: r.reason.trim(), grantId: r.grant!.grantId };
      if (r.method === 'store_coupon') return { method: 'store_coupon' as const, code: r.coupon!.code, amount };
      if (r.method === 'on_account') return { method: 'on_account' as const, accountId: r.accountId!, signer: r.signer.trim(), amount, ...(r.deposit ? { depositNo: r.deposit } : {}) };
      const method = r.method as Exclude<CheckoutMethod, 'wallet' | 'coupon' | 'discount' | 'store_coupon' | 'member_discount' | 'count_card' | 'on_account' | 'company'>;
      if (r.payTx) return { method, amount, ref: r.payTx.providerTradeNo ?? '', payTxId: r.payTx.id, ...(r.reuseGrantId ? { reuseGrantId: r.reuseGrantId } : {}) };
      if (r.method === 'cash' && r.hkd && cashRules.hkdRatePpm !== null) return { method, amount, ref: r.ref.trim(), hkd: { tendered: parseYuan(r.tendered)!, ratePpm: cashRules.hkdRatePpm } };
      // CX13：押金 / 预付的抵扣行带押金编号（服务端按它算每笔用掉多少、多出的退给谁）
      return { method, amount, ref: r.ref.trim(), ...(r.deposit ? { depositNo: r.deposit } : {}) };
    }),
  ];

  return {
    rows,
    rowCents,
    paid,
    remaining,
    /** CX52：多扫的金额（分，没有为 0）；结账时带上 scanRefund，多出的原路退回 */
    overScan,
    /** 收齐了：正好收齐，或只是多扫（多扫的结账时原路退回） */
    settled: remaining === 0 || overScan > 0,
    /** 这次自动抹掉的零头（分，没开或没抹为 0） */
    roundOff,
    /** 这次的服务费（按登记的优惠扣完以后算；没开为 0）与要收的（total + 服务费，没取到核对为 null） */
    serviceFee: { amount: serviceFee.amount, base: serviceFee.base },
    due,
    problems,
    dupWallet,
    hasDiscount: rows.some((r) => r.method === 'discount'),
    hasStoreCoupon: rows.some((r) => r.method === 'store_coupon'),
    /** 自动带上的会员折扣（选了券、优惠时为空）与能享的那一种 */
    memberDiscount,
    memberDiscountOffered: opts.memberDiscount ?? null,
    /** 用了次卡（v0.7.28）：不能再加券、优惠 / 免单 */
    hasCountCard: countCard !== null,
    /** 每笔都填好了、没有重复的储值会员，次卡分配得下 */
    ok: problems.every((x) => x === null) && !dupWallet && !countCard?.problem,
    methods: [
      ...new Set([
        ...(memberDiscount ? [CHECKOUT_METHOD_LABELS.member_discount] : []),
        ...(countCard ? [CHECKOUT_METHOD_LABELS.count_card] : []),
        ...rows.map((r) => CHECKOUT_METHOD_LABELS[r.method]),
      ]),
    ],
    splitOf,
    grantFits: opts.grantFits,
    locked: opts.locked,
    addRow,
    addPreset,
    syncPresets,
    update,
    fill,
    remove,
    dropRefunded,
    setGrant,
    authorizing,
    setAuthorizing,
    conflictGrant,
    setConflictGrant,
    payments,
  };
}

/** 已经记进这次收款的扫码 / POS 交易（防并发 BK3，开始下一笔时带给服务端） */
export const attachedTxIdsOf = (rows: readonly PayRow[]) => rows.flatMap((r) => (r.payTx ? [r.payTx.id] : []));

/** 收款区：添加收款方式的按钮、每笔收款的编辑、请值班经理授权优惠的弹窗 */
export function PaymentsSection({
  pay,
  total,
  members,
  canWallet,
  walletHint,
  authorize,
  coupons,
  scanScope,
  adders = true,
}: {
  pay: ReturnType<typeof usePayRows>;
  total: number | null;
  /** CX54：这次结的手牌或桌台（扫码时记下，没入账的钱只回这几张） */
  scanScope?: PayScope;
  members: PayMember[];
  /** 可以用储值支付（有会员消费权限、不是补录） */
  canWallet: boolean;
  walletHint?: WalletHint;
  /** 优惠授权：申请的对象与弹窗里的说明 */
  authorize: (amount: number, reason: string) => { request: DiscountGrantRequest; lines: string[] };
  /** 结账用券（v0.7.20）；不传时不显示「券抵扣」 */
  coupons?: CouponSource;
  /**
   * 上面那排加收款方式的按钮（带 ⌥1–⌥9）。收银台不要（店主 2026-12-17，SY2）：收款方式只在底部结账区选（⌥ 数字同一套），
   * 这里只改已经记下的几笔；桌台结账照旧
   */
  adders?: boolean;
}) {
  /** 挂账（8.0.7）：有「挂账」权限、应收与挂账模块开着、有在用的协议单位时才显示 */
  const can = useCan();
  const arAccounts = useQuery({
    queryKey: ['frontdesk', 'ar-accounts'],
    queryFn: () => api.get<ArAccountOption[]>('/api/ar-accounts/options'),
    enabled: can('frontdesk.onAccount'),
    staleTime: 60_000,
  });
  /** 正在请值班经理授权优惠的那一笔（状态在 usePayRows 里，收银台结账区按回车也能打开） */
  const { authorizing, setAuthorizing } = pay;
  const authRow = pay.rows.find((r) => r.id === authorizing) ?? null;
  const authCents = authRow ? pay.rowCents[pay.rows.indexOf(authRow)] : null;
  const auth = authRow && authCents ? authorize(authCents, authRow.method === 'company' ? '公司承担' : authRow.reason.trim()) : null;
  const methods = QUICK_METHODS.filter((m) => (m !== 'wallet' || canWallet) && (m !== 'store_coupon' || !!coupons) && (m !== 'on_account' || (arAccounts.data?.length ?? 0) > 0));
  // 8.2.27（收银 demo「键盘走完收款」）：⌥ / Alt + 1–9 加第几种收款方式（按钮上写着），金额默认还差的部分，光标落到这一笔的金额上；
  // 数字键本身留给金额输入。点的是按钮本身，停用（例如应收还没取到）的按不动
  const section = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!adders) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || composing(e) || !/^(Digit|Numpad)[1-9]$/.test(e.code)) return;
      const root = section.current;
      const dialog = root?.closest('[role="dialog"]');
      // 只管自己所在的对话框是最上面那一个的时候
      if (!root || (dialog && openDialog() !== dialog)) return;
      const b = root.querySelector<HTMLButtonElement>(`button[data-paykey="${e.code.slice(-1)}"]`);
      e.preventDefault();
      e.stopPropagation();
      if (!b || b.disabled) return;
      b.click();
      // 新加的那一笔在列表最后：光标放到它的金额框
      requestAnimationFrame(() => root.querySelector<HTMLInputElement>('ul > li:last-child input')?.focus());
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [adders]);
  return (
    <div ref={section} className="rounded-lg border border-line bg-paper/50 p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[13px] font-bold text-ink-2">收款</span>
        {!adders && (
          <span className="text-[12.5px] text-ink-3" data-testid="pay-adders-off">
            在底部选收款方式（⌥ 数字同一套）；这里只改已经记下的几笔
          </span>
        )}
        {(adders ? methods : []).map((m, i) => (
          <Button
            key={m}
            size="sm"
            variant="secondary"
            icon={m === 'discount' ? <BadgePercent className="size-3.5" /> : m === 'store_coupon' ? <TicketCheck className="size-3.5" /> : <Plus className="size-3.5" />}
            // 应收合计取回之前不能选（店主 2026-10-30 定）：网络慢时先点了，新加的一笔没有默认金额
            // 券（v0.7.20）：每单最多 1 张，不与优惠 / 免单同时用
            disabled={
              pay.locked ||
              total === null ||
              (m === 'discount' && (pay.hasDiscount || pay.hasStoreCoupon || pay.hasCountCard)) ||
              (m === 'store_coupon' && (pay.hasStoreCoupon || pay.hasDiscount || pay.hasCountCard))
            }
            onClick={() => pay.addRow(m)}
            data-testid={`pay-add-${m}`}
            data-paykey={i < 9 ? i + 1 : undefined}
          >
            {CHECKOUT_METHOD_LABELS[m]}
            {i < 9 && <Kbd className="ml-1 h-5 min-w-5 text-[12px]">⌥{i + 1}</Kbd>}
          </Button>
        ))}
      </div>
      {pay.memberDiscountOffered && <MemberDiscountRow offered={pay.memberDiscountOffered} applied={!!pay.memberDiscount} />}
      {pay.rows.length === 0 ? (
        <p className="mt-3 text-[13px] text-ink-3" data-testid="pay-hint">
          {total === null
            ? '正在取应收合计，取到后才能选收款方式。'
            : total === 0
              ? '应收为 0（例如儿童免票），不用登记收款，直接确认结清。'
              : adders
                ? '点上面的收款方式添加一笔，金额默认为还差的部分；可组合多种方式。'
                : '还没记收款：在底部选收款方式、回车记一笔；分开收就先敲这一笔的金额。'}
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {pay.rows.map((r, i) => (
            <PayRowEditor
              key={r.id}
              row={r}
              cents={pay.rowCents[i] ?? null}
              problem={pay.problems[i] ?? null}
              members={members}
              split={pay.splitOf(r, pay.rowCents[i] ?? null)}
              locked={pay.locked}
              granted={
                r.method === 'discount' ? pay.grantFits(r.grant as DiscountGrant | null, pay.rowCents[i] ?? 0) : r.method === 'company' && companyGrantFits(r, pay.rowCents[i] ?? 0, pay.grantFits)
              }
              onChange={(patch) => pay.update(r.id, patch)}
              onAuthorize={() => setAuthorizing(r.id)}
              onRemove={() => pay.remove(r.id)}
              onDropRefunded={() => pay.dropRefunded(r.id)}
              scanCap={pay.remaining === null ? null : (pay.rowCents[i] ?? 0) + pay.remaining}
              scanScope={scanScope && { ...scanScope, attachedTxIds: attachedTxIdsOf(pay.rows) }}
              onFill={fillable(r, pay.rowCents[i] ?? null, pay.remaining) ? () => pay.fill(r.id) : undefined}
              walletHint={walletHint}
              coupons={coupons}
              arAccounts={arAccounts.data ?? []}
            />
          ))}
        </ul>
      )}
      {authRow && auth && authRow.method === 'company' && authCents ? (
        <AuthorizeDialog<CompanyChargeGrantRequest>
          open
          request={companyRequest(auth.request, authCents, authRow.companyReason, authRow.reason.trim())}
          lines={[...auth.lines.slice(0, 1), `公司承担 ${formatYuan(authCents)} · ${authRow.reason.trim() || '（没写说明）'}`]}
          onClose={() => setAuthorizing(null)}
          onGranted={(grant) => {
            pay.setGrant(authRow.id, grant);
            setAuthorizing(null);
          }}
        />
      ) : authRow && auth ? (
        <AuthorizeDialog<DiscountGrantRequest>
          open
          request={auth.request}
          lines={auth.lines}
          onClose={() => setAuthorizing(null)}
          onGranted={(grant) => {
            pay.setGrant(authRow.id, grant);
            setAuthorizing(null);
          }}
        />
      ) : null}
      {pay.dupWallet && <p className="mt-2 text-[12.5px] font-semibold text-clay">同一位会员的储值支付请合并为一笔</p>}
    </div>
  );
}

/**
 * 会员折扣（v0.7.25）：自动带上、不能单独去掉；选了券或优惠 / 免单就不用（二选一），这里写明两边的取舍
 */
function MemberDiscountRow({ offered, applied }: { offered: MemberDiscountOption; applied: boolean }) {
  // 同行优惠（v0.7.26）：写明打的是哪几位同行
  const whom = offered.companions?.length ? ` ${offered.companions.join('、')}` : '';
  const what = `${offered.memberName} · ${offered.stateLabel} ${rateText(offered.rate)} · ${offered.name}（${DISCOUNT_TARGET_LABELS[offered.target]}${whom}）`;
  return applied ? (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-yuzu/40 bg-yuzu-soft/40 px-3 py-2" data-testid="member-discount">
      <Badge tone="yuzu">会员折扣</Badge>
      <span className="text-[13px] font-semibold text-ink-2">{what}</span>
      <Money cents={-offered.amount} signed className="ml-auto text-[15px] font-bold text-yuzu-deep" />
      <p className="w-full text-[12px] text-ink-3">结账时自动用省得最多的一种；客人要用券或经理授权优惠时二选一（会员折扣就不用了）。</p>
    </div>
  ) : (
    <p className="mt-3 rounded-lg bg-paper px-3 py-2 text-[12.5px] text-ink-3" data-testid="member-discount-off">
      已改用券或优惠 / 免单，会员折扣「{what}」省 {formatYuan(offered.amount)} 不用了（二选一）；去掉券或优惠就恢复会员折扣。
    </p>
  );
}

/** 手工收款行能互相改的收款方式（CX50） */
const MANUAL_METHODS: readonly CheckoutMethod[] = ['cash', 'wechat', 'alipay', 'bank_card'];

function PayRowEditor({
  row,
  cents,
  problem,
  members,
  split,
  locked,
  granted,
  onChange,
  onAuthorize,
  onRemove,
  onDropRefunded,
  scanCap,
  scanScope,
  onFill,
  walletHint = VISIT_WALLET_HINT,
  coupons,
  arAccounts = [],
}: {
  row: PayRow;
  cents: number | null;
  problem: string | null;
  members: PayMember[];
  split: ReturnType<ReturnType<typeof usePayRows>['splitOf']>;
  locked: boolean;
  /** 优惠 / 免单、公司承担（8.2.4）：授权仍覆盖这几张手牌（这几桌）与金额（公司承担还有原因） */
  granted: boolean;
  onChange: (patch: Partial<PayRow>) => void;
  onAuthorize: () => void;
  onRemove: () => void;
  /** 已扫码到账的退回以后从收款里去掉（CX53） */
  onDropRefunded: () => void;
  /** CX51：这一笔扫码最多能收多少（这一笔 + 还差） */
  scanCap: number | null;
  scanScope?: PayScope;
  /** 收款合计还不等于应收时：把这一笔补齐（加上还差的或减去多收的）；不能补的不传 */
  onFill?: () => void;
  /** 选储值会员时的说明（手牌结账与桌台结账不同） */
  walletHint?: WalletHint;
  coupons?: CouponSource;
  /** 挂账能选的协议单位（8.0.7） */
  arAccounts?: ArAccountOption[];
}) {
  const cashRules = useCashRules();
  const rate = cashRules.hkdRatePpm;
  const change = row.method === 'cash' ? cashChange(row, cents, rate) : null;
  const account = arAccounts.find((a) => a.id === row.accountId) ?? null;
  const carried = isCarried(row);
  // 2026-12-04 收银需求 06：挂账要选协议单位，没有的时候就地新建（有「应收与挂账」管理权限的），没权限的写明找谁建
  const canNewAccount = useCan()('ar.manage');
  const [newAccount, setNewAccount] = useState(false);
  return (
    <li className={cn('rounded-lg border bg-card p-3', problem ? 'border-clay/40' : 'border-line')} data-testid={`pay-row-${row.method}`}>
      <div className="flex flex-wrap items-center gap-2">
        {/* 手工收款行（现金、微信、支付宝、POS机）收款方式是下拉，记错了能改（收银台改版 CX50）；扫码到账的、收港元的、押金抵扣的不能改 */}
        {MANUAL_METHODS.includes(row.method) && !row.payTx && !row.hkd && !row.deposit ? (
          <Select
            value={row.method}
            onChange={(e) => onChange({ method: e.target.value as CheckoutMethod, ref: '', tendered: '' })}
            disabled={locked}
            fullWidth={false}
            className="h-10 w-[120px]"
            aria-label="收款方式"
            data-testid="pay-row-method"
          >
            {MANUAL_METHODS.map((m) => (
              <option key={m} value={m}>
                {CHECKOUT_METHOD_LABELS[m]}
              </option>
            ))}
          </Select>
        ) : (
          <Badge tone={row.method === 'wallet' ? 'pine' : row.method === 'coupon' || row.method === 'discount' || row.method === 'store_coupon' ? 'yuzu' : 'neutral'} className="h-7 px-3 text-[13px]">
            {row.method === 'wallet' ? (
              <WalletCards className="size-3.5" />
            ) : row.method === 'coupon' ? (
              <Ticket className="size-3.5" />
            ) : row.method === 'discount' ? (
              <BadgePercent className="size-3.5" />
            ) : row.method === 'store_coupon' ? (
              <TicketCheck className="size-3.5" />
            ) : null}
            {CHECKOUT_METHOD_LABELS[row.method]}
          </Badge>
        )}
        <div className="w-[150px]">
          <MoneyInput
            value={row.amount}
            onChange={(e) => onChange({ amount: e.target.value })}
            // 券抵扣的金额由服务端按此刻的明细算好，不能改；扫码到账、验过券的金额也不能改；收银台在 POS、收款机上已经收到的也不能改（SY7）
            disabled={locked || row.method === 'store_coupon' || !!row.payTx || !!row.verification || !!row.adjustmentId || !!row.holdId || !!row.collected || carried}
            title={row.collected ? `已经在${row.via ?? '机器'}上收了：要改金额先在机器上撤销，再删掉这一笔重收` : undefined}
            aria-label={`${CHECKOUT_METHOD_LABELS[row.method]}金额`}
            className="h-10"
          />
        </div>
        {(row.method === 'wechat' || row.method === 'alipay') &&
          (row.payTx ? (
            <span className="flex items-center gap-1" data-testid="scan-pay-attached">
              <Badge tone="pine">已扫码到账</Badge>
              <ScanRefundButton tx={row.payTx} disabled={locked} onRefunded={onDropRefunded} />
            </span>
          ) : (
            <ScanPayButton
              provider={row.method}
              amountCents={cents}
              purpose="checkout"
              disabled={locked}
              maxCents={scanCap}
              scope={scanScope}
              onPaid={(tx, reuseGrantId) => onChange({ payTx: tx, reuseGrantId, amount: centsToInput(tx.amountCents), ref: tx.providerTradeNo ?? '' })}
            />
          ))}
        {(PAYMENT_METHODS as readonly string[]).includes(row.method) && (
          <Input
            fullWidth={false}
            readOnly={!!row.payTx || !!row.deposit}
            value={row.ref}
            onChange={(e) => onChange({ ref: e.target.value })}
            placeholder={
              row.method === 'cash' ? '备注（选填）' : row.method === 'other' ? '写明收的是什么（必填）' : row.method === 'bank_card' ? 'POS 参考号（必填，能查重）' : '支付单号后几位（必填）'
            }
            maxLength={64}
            disabled={locked}
            className="h-10 min-w-0 flex-1 basis-32"
            aria-label="收款备注"
          />
        )}
        {row.method === 'bank_card' && <PosRefCheck refText={row.ref} />}
        {row.method === 'coupon' && (
          <>
            <Select
              fullWidth={false}
              value={row.platform}
              onChange={(e) => onChange({ platform: e.target.value as CouponPlatform })}
              disabled={locked || !!row.verification || !!row.holdId}
              className="h-10 w-[120px]"
              aria-label="团购平台"
            >
              {COUPON_PLATFORMS.map((pl) => (
                <option key={pl} value={pl}>
                  {COUPON_PLATFORM_LABELS[pl]}
                </option>
              ))}
            </Select>
            <Input
              fullWidth={false}
              value={row.code}
              onChange={(e) => onChange({ code: e.target.value.toUpperCase() })}
              onBlur={() => onChange({ code: normalizeCouponCode(row.code) })}
              placeholder="完整券码"
              disabled={locked || !!row.verification || !!row.holdId}
              className="num h-10 min-w-0 flex-1 basis-40 font-semibold tracking-wide"
              aria-label="完整券码"
              data-testid="coupon-code"
            />
            {/* 平台验券（8.0.21）：美团、抖音验券即核销；没配置时不显示，照旧手输 */}
            {row.holdId ? (
              <Badge tone="pine">已登记</Badge>
            ) : row.verification ? (
              <span className="flex items-center gap-1" data-testid="voucher-attached">
                <Badge tone="pine">已验券</Badge>
                {!locked && (
                  <Button size="sm" variant="ghost" onClick={() => onChange({ verification: null })}>
                    不用这一张
                  </Button>
                )}
              </span>
            ) : (
              <VerifyButton
                platform={row.platform}
                code={normalizeCouponCode(row.code)}
                disabled={locked}
                onVerified={(v) => onChange({ verification: v, platform: v.platform, code: v.code, dealName: v.dealName, amount: centsToInput(v.faceCents) })}
              />
            )}
          </>
        )}
        <span className="flex-1" />
        {onFill && (
          <Button size="sm" variant="ghost" onClick={onFill} disabled={locked} data-testid={`pay-fill-${row.method}`}>
            补齐到应收
          </Button>
        )}
        <button
          type="button"
          aria-label="移除这笔收款"
          onClick={onRemove}
          disabled={locked || !!row.holdId || !!row.payTx || carried}
          title={
            row.holdId
              ? '登记在账单上的团购券，要不用先在账单上撤掉它'
              : row.payTx
                ? '已扫码到账的不能删，要退给客人点「退回这笔」'
                : carried
                  ? row.method === 'wallet'
                    ? '团员离场时已经从会员卡扣过，跟着这张单转过来，不能去掉'
                    : '团员结账时挂的账，跟着这张单转成应收，不能去掉'
                  : undefined
          }
          className="tap relative flex size-9 items-center justify-center rounded-md text-ink-3 hover:bg-clay-soft hover:text-clay disabled:opacity-40"
        >
          <Trash2 className="size-4" />
        </button>
      </div>

      {row.method === 'coupon' && (
        <Input
          value={row.dealName}
          onChange={(e) => onChange({ dealName: e.target.value })}
          placeholder="团购项目（选填，例如「不含餐 12 小时」）"
          maxLength={48}
          disabled={locked || !!row.verification || !!row.holdId}
          className="mt-2 h-9 text-[13px]"
          aria-label="团购项目"
        />
      )}

      {carried && (
        <p className="mt-2 text-[12.5px] text-ink-3" data-testid={row.method === 'wallet' ? 'wallet-carried' : 'on-account-carried'}>
          {row.ref}
        </p>
      )}
      {row.method === 'on_account' && !carried && (
        // 挂账（8.0.7 A3）：选协议单位、写签单人；算营业额不算实收，回款在 ERP「应收与挂账」登记
        <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="on-account-row">
          <Select
            fullWidth={false}
            value={row.accountId ?? ''}
            onChange={(e) => onChange({ accountId: Number(e.target.value) || null })}
            disabled={locked}
            className="h-9 min-w-[180px] text-[13px]"
            aria-label="协议单位"
            data-testid="on-account-unit"
          >
            <option value="">选协议单位</option>
            {arAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </Select>
          {canNewAccount && (
            <Button variant="secondary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setNewAccount(true)} disabled={locked} data-testid="on-account-new">
              新建协议单位
            </Button>
          )}
          {!arAccounts.length && !canNewAccount && (
            <span className="text-[12px] font-semibold text-clay" data-testid="on-account-none">
              还没有协议单位：请财务在 ERP「应收与挂账 → 协议单位」新增后再挂
            </span>
          )}
          <AccountDialog
            fromCheckout
            editing={newAccount ? 'new' : null}
            onClose={() => setNewAccount(false)}
            onSaved={(a) => {
              if (a) onChange({ accountId: a.id });
            }}
          />
          <Input
            fullWidth={false}
            value={row.signer}
            onChange={(e) => onChange({ signer: e.target.value })}
            placeholder="签单人（必填）"
            maxLength={20}
            disabled={locked}
            className="h-9 w-40 text-[13px]"
            aria-label="签单人"
            data-testid="on-account-signer"
          />
          {account && (
            <span className="text-[12px] text-ink-3">
              没结清 {formatYuan(account.outstandingCents)}
              {(account.heldCents ?? 0) > 0 && ` · 团员结账挂着 ${formatYuan(account.heldCents!)}`}
              {account.creditLimitCents !== null ? ` · 额度 ${formatYuan(account.creditLimitCents)}，还能挂 ${formatYuan(arCreditLeft(account)!)}` : ' · 不限额'}
            </span>
          )}
        </div>
      )}

      {row.method === 'store_coupon' && coupons && (
        <StoreCouponPicker
          row={row}
          source={coupons}
          locked={locked}
          onPick={(c) => onChange({ coupon: c, amount: c && c.usable ? centsToInput(c.amount) : '' })}
          onInput={(v) => onChange({ couponInput: v })}
        />
      )}

      {row.method === 'company' && (
        <CompanyPayRow
          reason={row.companyReason}
          note={row.reason}
          granted={granted}
          approverName={row.grant?.approverName ?? null}
          locked={locked}
          canAuthorize={!!cents && cents > 0 && (row.companyReason !== 'other' || row.reason.trim().length >= 2)}
          // 原因、说明随授权一起记下：改了要重新授权
          onChange={(patch) => onChange({ ...patch, grant: null })}
          onAuthorize={onAuthorize}
        />
      )}

      {row.method === 'discount' && (
        // 优惠 / 免单：员工填原因，值班经理及以上在弹窗里输入自己的账号密码授权；店员不能自行抹零
        <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="discount-row">
          <Input
            fullWidth={false}
            value={row.reason}
            // 原因随授权一起记下：改了原因要重新授权
            onChange={(e) => onChange({ reason: e.target.value, grant: null })}
            placeholder="优惠原因（必填），例如：抹零、投诉补偿"
            maxLength={64}
            disabled={locked || !!row.adjustmentId}
            className="h-9 min-w-0 flex-1 basis-48 text-[13px]"
            aria-label="优惠原因"
          />
          {row.adjustmentId ? (
            // 8.3.30 结账前记好的整单调整：记的时候已经授权
            <span data-testid="discount-granted">
              <Badge tone="pine" className="h-8 px-3 text-[12.5px]">
                <ShieldCheck className="size-3.5" /> 整单调整已授权
              </Badge>
            </span>
          ) : granted && row.grant ? (
            <span data-testid="discount-granted">
              <Badge tone="pine" className="h-8 px-3 text-[12.5px]">
                <ShieldCheck className="size-3.5" /> {row.grant.approverName}已授权
              </Badge>
            </span>
          ) : (
            <Button
              size="sm"
              variant="primary"
              icon={<ShieldCheck className="size-3.5" />}
              disabled={locked || !cents || cents <= 0 || row.reason.trim().length < 2}
              onClick={onAuthorize}
              data-testid="discount-authorize"
            >
              请授权人授权
            </Button>
          )}
        </div>
      )}

      {row.method === 'cash' && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3" data-testid="cash-row">
          {(rate !== null || row.hkd) && (
            // 港元现金（8.2.30）：门店设了汇率才能选；找零给人民币
            <span className="inline-flex overflow-hidden rounded-md border border-line" role="group" aria-label="收的币种">
              {(['人民币', '港元'] as const).map((label, i) => (
                <button
                  key={label}
                  type="button"
                  disabled={locked}
                  aria-pressed={row.hkd === (i === 1)}
                  onClick={() => onChange({ hkd: i === 1, tendered: '' })}
                  className={cn('h-8 px-2.5 text-[12.5px]', row.hkd === (i === 1) ? 'bg-pine text-white' : 'bg-card text-ink-2')}
                  data-testid={i === 1 ? 'cash-hkd' : 'cash-cny'}
                >
                  {label}
                </button>
              ))}
            </span>
          )}
          {row.hkd ? '客人实给港元' : '客人实给'}
          <div className="w-[120px]">
            <MoneyInput
              value={row.tendered}
              onChange={(e) => onChange({ tendered: e.target.value })}
              className="h-8 text-[13px]"
              aria-label={row.hkd ? '客人实给港元' : '客人实给现金'}
              data-testid="cash-tendered"
            />
          </div>
          {row.hkd && rate !== null && cents !== null && cents > 0 && (
            <span className="num" data-testid="cash-hkd-due">
              这笔折 {formatHkd(hkdDue(cents, rate))}（汇率 {hkdRateText(rate)}）
            </span>
          )}
          {change && change.change >= 0 && (
            <span className="font-semibold text-ink-2">
              找零 <Money cents={change.change} size="key" className="text-pine" />
              {row.hkd ? '（找人民币）' : '（找零不用登记）'}
            </span>
          )}
        </div>
      )}

      {row.method === 'wallet' &&
        !carried &&
        (row.member ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-pine-tint px-3 py-2 text-[12.5px]">
            <UserRound className="size-3.5 text-pine" />
            <span className="font-bold text-ink">{row.member.name}</span>
            <span className="num text-ink-3">{row.member.memberNo}</span>
            <span className="text-ink-2">
              本金 <Money cents={row.member.principalBalance} /> · 赠金 <Money cents={row.member.bonusBalance} />
            </span>
            {split?.ok && (
              <span className="font-semibold text-pine" data-testid="wallet-split">
                将扣本金 <Money cents={split.principal} /> · 赠金 <Money cents={split.bonus} />
              </span>
            )}
            {row.member.spendQuota && (
              <span className="w-full text-[12px] font-semibold text-ember" data-testid="wallet-spend-quota">
                {spendQuotaText(row.member.spendQuota)}
              </span>
            )}
            <span className="flex-1" />
            {members.length > 1 && (
              <Select
                fullWidth={false}
                value={String(row.member.id)}
                onChange={(e) => onChange({ member: members.find((m) => m.id === Number(e.target.value)) ?? row.member })}
                disabled={locked}
                className="h-8 w-[130px] text-[12.5px]"
                aria-label="换一位会员"
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            )}
            <Button size="sm" variant="ghost" disabled={locked} onClick={() => onChange({ member: null })}>
              换人
            </Button>
          </div>
        ) : (
          // 只能用本次结账客人里的会员储值（服务端同样核对）；会员替朋友付，把朋友的手牌合并进本次结账
          <div className="mt-2" data-testid="wallet-members">
            <p className="text-[12.5px] text-ink-3">
              {members.length ? '选择付款会员：' : walletHint.none}
              {walletHint.rule}
            </p>
            {members.length > 0 && (
              <ul className="mt-1 space-y-0.5">
                {members.map((m) => (
                  <MemberPick key={m.id} m={m} onPick={() => onChange({ member: m })} />
                ))}
              </ul>
            )}
          </div>
        ))}
      {problem && <p className="mt-1.5 text-[12.5px] font-semibold text-clay">{problem}</p>}
      {row.collected && (
        <p className="mt-1.5 text-[12.5px] text-ink-3" data-testid="pay-row-collected">
          已经在{row.via ?? '机器'}上收了，金额不能改：要改先在机器上撤销，再删掉这一笔重收
        </p>
      )}
    </li>
  );
}

function MemberPick({ m, onPick }: { m: { name: string; memberNo: string; principalBalance: number; bonusBalance: number; phone?: string }; onPick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onPick} className="flex w-full items-center gap-3 rounded-md px-3 py-1.5 text-left text-[13px] hover:bg-card">
        <span className="min-w-0 flex-1 truncate font-semibold">{m.name}</span>
        {m.phone && <span className="num text-ink-3">{maskPhone(m.phone)}</span>}
        <span className="num text-ink-3">
          余额 <Money cents={m.principalBalance + m.bonusBalance} />
        </span>
      </button>
    </li>
  );
}

/**
 * 券抵扣（v0.7.20）：会员的券（本次结账客人里的会员，能用的在前、写明能抵多少；不能用的写原因），或输入无记名券的券码核对。
 * 能抵多少由服务端按此刻的明细算好，结账时再核对一遍（变了会提示重新选）
 */
function StoreCouponPicker({
  row,
  source,
  locked,
  onPick,
  onInput,
}: {
  row: PayRow;
  source: CouponSource;
  locked: boolean;
  onPick: (c: CheckoutCouponOption | null) => void;
  onInput: (v: string) => void;
}) {
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const code = normalizeStoreCouponCode(row.couponInput);
  const check = async () => {
    setChecking(true);
    setNote(null);
    try {
      const found = await source.check(code);
      if (!found) setNote('没有这张券，请核对券码');
      else if (!found.usable) setNote(found.reason ?? '这张券现在不能用');
      else onPick(found);
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };
  if (row.coupon) {
    const c = row.coupon;
    return (
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-yuzu-tint px-3 py-2 text-[12.5px]" data-testid="store-coupon-picked">
        <TicketCheck className="size-3.5 text-yuzu-deep" />
        <span className="font-bold text-ink">{c.templateName}</span>
        {c.gift && <GiftTag gift={c.gift} />}
        <span className="num text-ink-3">{formatStoreCouponCode(c.code)}</span>
        <span className="text-ink-2">{c.summary}</span>
        {c.gift && (
          <span className="text-ink-2" data-testid="store-coupon-gift">
            授权 {c.gift.authorizerName} · {c.gift.channel}
          </span>
        )}
        {c.memberName && <span className="text-ink-3">会员 {c.memberName}</span>}
        <span className="text-ink-3">有效期到 {c.validTo}</span>
        <span className="font-semibold text-pine">
          抵 <Money cents={c.amount} />
        </span>
        {c.stayHint && (
          <span className="font-semibold text-ember-deep" data-testid="store-coupon-stay-hint">
            {c.stayHint}
          </span>
        )}
        <span className="flex-1" />
        <Button size="sm" variant="ghost" disabled={locked} onClick={() => onPick(null)}>
          换一张
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-2 space-y-2" data-testid="store-coupon-options">
      {source.options.length > 0 ? (
        <ul className="space-y-1">
          {source.options.map((o) => (
            <li key={o.couponId}>
              <button
                type="button"
                disabled={locked || !o.usable}
                onClick={() => onPick(o)}
                className={cn(
                  'flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md border px-3 py-1.5 text-left text-[12.5px]',
                  o.usable ? 'border-line bg-card hover:border-line-strong' : 'cursor-not-allowed border-dashed border-line bg-paper-2/50 text-ink-3',
                )}
                data-testid={`store-coupon-${o.code}`}
              >
                <span className="font-bold">{o.templateName}</span>
                {o.gift && <GiftTag gift={o.gift} />}
                <span className="min-w-0 flex-1 truncate text-ink-3">
                  {o.summary}
                  {o.memberName ? ` · ${o.memberName}` : ''} · 到 {o.validTo}
                  {o.gift ? ` · 授权 ${o.gift.authorizerName} · ${o.gift.channel}${o.gift.reason ? ` · ${o.gift.reason}` : ''}` : ''}
                </span>
                {o.stayHint && (
                  <span className="text-[12px] font-semibold text-ember-deep" data-testid={`store-coupon-stay-hint-${o.code}`}>
                    {o.stayHint}
                  </span>
                )}
                {o.usable ? (
                  <span className="font-semibold text-pine">
                    抵 <Money cents={o.amount} />
                  </span>
                ) : (
                  <span className="text-[12px]">{o.reason}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12.5px] text-ink-3">本次结账的客人里没有可用的会员券；无记名券请输入券码。</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          fullWidth={false}
          value={row.couponInput}
          onChange={(e) => {
            setNote(null);
            onInput(e.target.value.toUpperCase());
          }}
          placeholder="无记名券：输入 12 位券码"
          maxLength={20}
          disabled={locked}
          className="num h-9 min-w-0 flex-1 basis-44 font-semibold tracking-wide"
          aria-label="券码"
          data-testid="store-coupon-code"
        />
        <Button size="sm" variant="secondary" loading={checking} disabled={locked || !STORE_COUPON_CODE_PATTERN.test(code)} onClick={() => void check()} data-testid="store-coupon-check">
          核对券码
        </Button>
      </div>
      {note && <p className="text-[12.5px] font-semibold text-clay">{note}</p>}
    </div>
  );
}

/** 签赠券（8.1.9）：在券名旁标「签赠 · 板块」，列表上另写授权人、渠道、事由——选哪一张就是哪种券、谁授权的 */
function GiftTag({ gift }: { gift: NonNullable<CheckoutCouponOption['gift']> }) {
  return <span className="rounded bg-lake/10 px-1.5 py-px text-[12px] font-semibold whitespace-nowrap text-lake">签赠 · {gift.segment}</span>;
}

/**
 * 8.2.27（收银 demo「同一个交易号当天重复要确认」）：银行卡填了参考号，查今天有没有别的单用过——多半是同一笔刷了两次单、
 * 或者抄错了参考号。只提醒，不拦（同一张卡分两次刷，参考号也不同）
 */
function PosRefCheck({ refText }: { refText: string }) {
  const ref = normalizeTagCode(refText);
  const ok = isPosRef(ref);
  const q = useQuery({
    queryKey: ['frontdesk', 'payment-ref', ref],
    queryFn: () => api.get<{ count: number; checkoutNos: string[] }>(`/api/frontdesk/payment-ref-check?ref=${encodeURIComponent(ref)}`),
    enabled: ok,
    staleTime: 10_000,
  });
  if (!ok || !q.data?.count) return null;
  return (
    <span className="w-full text-[12.5px] font-semibold text-clay" role="alert" data-testid="pos-ref-dup">
      今天已有 {q.data.count} 笔银行卡收款用过参考号 {ref}（结账单 {q.data.checkoutNos.map((n) => n.slice(-4)).join('、')}），请核对是不是同一笔刷了两次
    </span>
  );
}
