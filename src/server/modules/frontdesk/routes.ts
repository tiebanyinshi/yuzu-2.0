import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ISO_DATE } from '@shared/business-date';
import { UNLOCK_PERMISSIONS } from '@shared/guest-pending';
import { can } from '@shared/permissions';
import { guard, guardAny } from '../../auth/guard';
import { MAX_OVERTIME_HOURLY_CENTS, VOID_PERMISSIONS } from '@shared/frontdesk-v8117';
import { readSnapshot, type Tx } from '../../db';
import { CABINET_PARITIES, MAX_BATCH_VISITS, MAX_CHECKIN_GUESTS, MAX_GROUP_CHECKOUT_VISITS, type FrontdeskRules } from '@shared/frontdesk';
import { INVOICE_QR_BASE_URL, INVOICE_QR_BASE_URL_MAX } from '@shared/sales-invoices';
import { paidMealsNowCovered } from '../dining-meals';
import { productWrite } from '../product-library-hook';
import { getVisitsBatch } from './visits-batch';
import { HKD_RATE_MAX_PPM, HKD_RATE_MIN_PPM } from '@shared/cashier-v8230';
import { TAG_DEPOSIT_SAFE_MAX_CENTS, validateTagDepositRules } from '@shared/tag-deposit';
import { MAX_COMP_LIMIT_CENTS, validateDiscountPolicy } from '@shared/line-discount';
import { MAX_SERVICE_FEE_BP } from '@shared/table-charges';
import { DESK_ACTIONS, MAX_DEVICE_NAME, MAX_PRESENCE_ITEMS, MAX_PRESENCE_TARGETS } from '@shared/desk-presence';
import { HOLD_ACTS, HOLD_KINDS, MAX_HOLD_CLAIMS } from '@shared/desk-hold';
import { MAX_REPEAT_MINUTES } from '@shared/repeat-order';
import { ROUND_OFF_MODES } from '@shared/frontdesk-billing';
import { MAX_MASSAGE_GIFT_EVERY, massageGiftBareOptions, type MassageGiftRules } from '@shared/cashier-gifts';
import { checkoutDaySummary } from '../settlement';
import type { Deps } from '../../lib/context';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { CHECKOUT_BODY_LIMIT, idParam, LARGE_GROUP_BODY_LIMIT, parse } from '../../lib/validate';
import { checkBackfillAt } from './backfill';
import { conflictStats } from './conflict-stats';
import { deskPresence } from './desk-presence';
import { moveLines, postCharges, voidLine, type PostInputData } from './bills';
import { splitLine } from './line-split';
import { discountLine, revokeLineDiscount } from './line-discounts';
import { waiveRoomFee } from './room-fee-waive';
import { collectDeposit, collectSplitDeposits, refundDeposit } from './tag-deposits';
import { awayLockVisit, awayUnlockVisit } from './away-lock';
import { lockBills, unlockBills } from './bill-lock';
import { createAdjustment, revokeAdjustment } from './bill-adjustments';
import { downgradeTicket, revokeTicketDowngrade } from './ticket-downgrade';
import { holdGroupBuy, removeGroupBuyHold } from './group-buy-holds';
import { discountTicket, revokeTicketDiscount } from './ticket-line-discount';
import { prepayQuote, prepayQuotesBatch } from './prepay';
import { resolveReadableDate } from '../ledger';
import { withInvoiceMarks } from '../sales-invoice-sources';
import { currentStoreId } from '../../lib/store-context';
import { refundShiftOptions } from '../shifts';
import { checkout, getCheckout, listCheckouts, previewCheckout, voidCheckout, type CheckoutInputData } from './checkout';
import { createRefund, getRefund, listRefunds, refundOptions, voidRefund, type RefundInputData } from './refunds';
import { couponByCode, couponMomentOf, couponLines, withTicketLines } from '../coupon-checkout';
import { previewTableCheckout } from '../tables';
import { listTicketTypes, saveTicketType, setVisitTicket, type TicketTypeInputData } from './tickets';
import { frontdeskChecks } from './checks';
import { businessDate, FRONTDESK_OPS, loadFrontdeskRules, mayAbandonOp } from './common';
import {
  batchCreate,
  deleteHandTag,
  generateTags,
  setTagService,
  importHandTags,
  listTagExceptions,
  listTags,
  lockHandTag,
  setTagCard,
  tagByCard,
  unlockHandTag,
  updateHandTag,
  type ImportInputData,
} from './tags';
import { registerIncidentRoutes } from './incidents';
import { registerKidsRoutes } from './kids';
import { registerRiskRoutes } from './risk';
import { registerGuestRoutes } from './guest';
import { registerGuestPendingRoutes } from './guest-pending';
import { registerRemarkRoutes } from './remarks';
import { registerGroupRoutes } from './group-reception';
import { registerTeamLeaveRoutes } from './team-leave';
import { bindVisitMember, lookupCashierMembers, memberByProof, MemberLookupQuery } from './cashier-member';
import { detachVisitMember } from './member-detach';
import { setPayBy } from './pay-by';
import { registerPayByLeaveRoutes } from './pay-by-leave';
import { registerPayPinRoutes } from './pay-pin';
import { registerWalletProofRoutes } from '../wallet-proof';
import { registerAwayRoutes } from './away-batch';
import { registerAwayHistoryRoutes } from './away-history';
import { registerOvertimeRoutes } from './overtime';
import { registerMasterTagRoutes } from './master-tags';
import { memberLockerGrades } from './vip';
import {
  abandonFrontdeskOp,
  cancelVisit,
  changeGroup,
  checkin,
  getBoard,
  getVisit,
  lookupFrontdeskOp,
  swapTag,
  withMemberMarks,
  type CheckinInputData,
  type GroupInputData,
  type SwapInputData,
} from './visits';
import { ctxOf } from '../../lib/context';
import { saveRuleSetting } from '../../lib/rule-settings';
import { sharedRead } from '../../lib/shared-read';

/** 接待发牌的请求体上限：每位按 512 字节算（称呼、类别、预约技师都写满、按转义写也不到），另留 16 KB 给补录等其余字段 */
const CHECKIN_BODY_LIMIT = MAX_CHECKIN_GUESTS * 512 + 16 * 1024;

// 会员等级的口径、门槛与名称 v0.7.23 起归「会员规则」（membership.ts）；VIP 柜的当场授权开关 8.0.4 起归「会员权益 → VIP 柜」
// （vip-lockers.ts）。旧页面带来的这几项不再保存（zod 去掉多余的字段）
const floorPct = z.number('下限是 0–100 的整数').int('下限是 0–100 的整数').min(0, '下限不能小于 0').max(100, '下限最多 100（= 不能打折）');
const giftEvery = (who: string) =>
  z
    .number(`${who}每满多少要是整数（分）`)
    .int(`${who}每满多少要是整数（分）`)
    .min(100, `${who}每满多少至少 ¥1`)
    .max(MAX_MASSAGE_GIFT_EVERY, `${who}每满多少最多 ¥${MAX_MASSAGE_GIFT_EVERY / 100}`);
/** 裸票对到哪张门票（门票编码）；空、不带的为自动（店主 2026-12-13：裸票价跟门票价走） */
const giftBareCode = (hours: string) =>
  z
    .string(`${hours}裸票请选一张门票`)
    .trim()
    .max(32, `${hours}裸票的门票编码太长`)
    .nullish()
    .transform((v) => v || null);

const tierRuleInput = z.object({
  floorPct,
  maxAmountCents: z
    .number('单笔最高优惠金额要是整数（分）')
    .int('单笔最高优惠金额要是整数（分）')
    .min(0, '单笔最高优惠金额不能为负')
    .max(MAX_COMP_LIMIT_CENTS, `单笔最高优惠金额最多 ¥${MAX_COMP_LIMIT_CENTS / 100}`)
    .nullable(),
});

const DiscountPolicyInput = z
  .object({
    staff: tierRuleInput,
    dept_lead: tierRuleInput,
    gmo: tierRuleInput,
    president: z.object({ floorPct, maxAmountCents: z.null('总裁的单笔最高优惠金额固定为不限') }),
  })
  .superRefine((policy, ctx) => {
    const err = validateDiscountPolicy(policy);
    if (err) ctx.addIssue({ code: 'custom', message: err });
  });

const RulesFields = z.object({
  selfVoidMinutes: z.number().int().min(0, '分钟数不能为负').max(120, '最多 120 分钟'),
  lostTagFeeCents: z.number().int().min(0, '赔偿金额不能为负').max(10_000_00, '赔偿金额最多 10,000 元'),
  overtimeGraceMinutes: z.number().int().min(0, '宽限分钟数不能为负').max(120, '宽限最多 120 分钟'),
  // 8.1.17（BW-1）：超时加收每超 1 小时多少（分），0 = 不算价；只用来把「加收」的金额先填好
  overtimeSurchargeHourlyCents: z
    .number('金额必须是整数（分）')
    .int('金额必须是整数（分）')
    .min(0, '金额不能为负')
    .max(MAX_OVERTIME_HOURLY_CENTS, `每小时最多 ¥${MAX_OVERTIME_HOURLY_CENTS / 100}`),
  // 2026-12-27 收银台优惠权限重构（WCP 四层级 + 双封顶，每单总额统一池）
  discountPolicy: DiscountPolicyInput,
  // 8.2.1 手牌押金：收押金时先填好的金额（分），0 = 不预填；2026-12-28 同步解除 10 万硬上限，受技术防溢出上限与自定义单笔上限约束
  tagDepositDefaultCents: z.number('金额必须是整数（分）').int('金额必须是整数（分）').min(0, '金额不能为负').max(TAG_DEPOSIT_SAFE_MAX_CENTS, '押金默认金额过大'),
  // 8.3.28 I05；店主 2026-12-28（YJ1）取消 10 万硬上限：留空（null）= 不限金额，默认不限；填具体数须 ≥ ¥1 且不超过技术防溢出上限
  tagDepositMaxCents: z.number('金额必须是整数（分）').int('金额必须是整数（分）').min(100, '上限至少 ¥1').max(TAG_DEPOSIT_SAFE_MAX_CENTS, '上限金额过大').nullable(),
  // 8.2.30 港元现金：每 1 港元折多少人民币（百万分之一）；null = 不收港元
  hkdRatePpm: z
    .number('汇率不正确')
    .int('汇率不正确')
    .min(HKD_RATE_MIN_PPM, `汇率在 ${HKD_RATE_MIN_PPM / 1_000_000}–${HKD_RATE_MAX_PPM / 1_000_000} 之间`)
    .max(HKD_RATE_MAX_PPM, `汇率在 ${HKD_RATE_MIN_PPM / 1_000_000}–${HKD_RATE_MAX_PPM / 1_000_000} 之间`)
    .nullable(),
  // 8.2.30 大额找零：找零超过多少（分）要多确认一次
  bigChangeCents: z.number('金额必须是整数（分）').int('金额必须是整数（分）').min(1, '金额要大于 0').max(10_000_00, '最多 ¥10,000'),
  // 8.2.30 交班盲点：开了以后交班先填实点、再显示应有与差额
  shiftBlind: z.boolean('请选开或关'),
  // 收银台改版 CX74：扫码通道正常时不许手工登记微信 / 支付宝（默认开）
  manualScanPayBlock: z.boolean('请选开或关'),
  // 亮会员码结账 LM4：储值付款要客人当场亮会员码 / 刷会员卡 / 经理授权（默认关）
  walletProofRequired: z.boolean('请选开或关'),
  // 8.3.31 D2：解开结账锁单、门票一键降档要不要经理当场授权（默认都不要；降档累计超过一档照样要）
  billUnlockRequireAuth: z.boolean('请选开或关'),
  ticketDowngradeRequireAuth: z.boolean('请选开或关'),
  // 8.3.35 I20：结账单开票码的对外地址（客人手机能打开的柚子地址）；空 = 不打开票码。去掉结尾的斜杠
  invoiceQrBaseUrl: z
    .string('对外地址要填网址')
    .trim()
    .max(INVOICE_QR_BASE_URL_MAX, `对外地址最多 ${INVOICE_QR_BASE_URL_MAX} 个字符`)
    .refine((s) => s === '' || INVOICE_QR_BASE_URL.test(s), '对外地址要以 http:// 或 https:// 开头，不带问号、井号，例如 https://yuzu.example.com')
    .transform((s) => s.replace(/\/+$/, '')),
  // 8.3.36 I10，店主 2026-12-04 扩为三种：没设柜子类型的手牌按规则提示（VIP 柜为通柜，普通柜按单双号；none 不提示）
  cabinetParity: z.enum(CABINET_PARITIES, '请选柜子类型的提示规则'),
  // 门店需求 1205-00 / 1205-18：手牌结账的服务费（万分之几，0 = 不收，最多 30%）与自动抹零的档
  serviceFeeBp: z
    .number('服务费比例不正确')
    .int('服务费比例不正确')
    .min(0, '服务费比例不能为负')
    .max(MAX_SERVICE_FEE_BP, `服务费最多 ${MAX_SERVICE_FEE_BP / 100}%`),
  roundOff: z.enum(ROUND_OFF_MODES, '请选抹零的档'),
  // 防并发 BK7（店主 2026-12-22）：重复下单提醒往回看几分钟，0 = 关
  repeatOrderMinutes: z.number('分钟数要填整数').int('分钟数要填整数').min(0, '分钟数不能为负').max(MAX_REPEAT_MINUTES, `重复下单提醒最多往回看 ${MAX_REPEAT_MINUTES} 分钟`),
  // 防并发 BK12、BK13：正在操作标签（谁正在结账、加单）
  deskPresence: z.boolean('请选开或关'),
  // 防并发 BK19：先占住（房间、手牌）
  deskHold: z.boolean('请选开或关'),
  // 防并发 BK16：没加上的单一直提醒
  unplacedReminder: z.boolean('请选开或关'),
  // 按摩礼遇（店主 2026-12-12 至 12-13，AY15，docs/CASHIER_GIFTS.md）：开关、会员 / 非会员每满多少得一张（分）、12 / 24 小时裸票对到哪张门票（编码）
  massageGift: z.object({
    enabled: z.boolean('请选开或关'),
    memberEvery: giftEvery('会员'),
    guestEvery: giftEvery('非会员'),
    bare12hCode: giftBareCode('12 小时'),
    bare24hCode: giftBareCode('24 小时'),
  }),
});
const RulesPatchInput = RulesFields.partial();
const RulesInput = RulesFields.superRefine((r, ctx) => {
  const err = validateTagDepositRules(r.tagDepositDefaultCents, r.tagDepositMaxCents);
  if (err) ctx.addIssue({ code: 'custom', message: err, path: ['tagDepositMaxCents'] });
});

const PRESENCE_ROLES = [
  'frontdesk.read',
  'frontdesk.checkout',
  'dining.order',
  'dining.kitchen',
  'room.operate',
  'room.housekeep',
  'technician.dispatch',
  'room.arrange',
  'room.dispatch',
  'room.session',
  // 预约、客诉、会员充值也先占住（BK29）
  'booking.manage',
  'booking.technician',
  'frontdesk.complaints',
  'recharge.create',
] as const;
const PresenceTargets = z.array(z.number().int().positive()).max(MAX_PRESENCE_TARGETS).default([]);
const PresenceInput = z.object({
  page: z.uuid('页面编号不对'),
  seq: z.number().int().positive(),
  device: z.string().trim().max(MAX_DEVICE_NAME).default(''),
  items: z
    .array(z.object({ action: z.enum(DESK_ACTIONS), visitIds: PresenceTargets, sessionIds: PresenceTargets }))
    .max(MAX_PRESENCE_ITEMS)
    .default([]),
  // 先占住（BK19）：旧页面不带，当作没占
  holds: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        kind: z.enum(HOLD_KINDS),
        act: z.enum(HOLD_ACTS),
        keys: z.array(z.string().min(1).max(60)).max(MAX_CHECKIN_GUESTS),
        party: z.number().int().positive().nullable(),
        seats: z.number().int().min(0).nullable(),
        auto: z.boolean(),
        take: z.boolean(),
      }),
    )
    .max(MAX_HOLD_CLAIMS)
    .default([]),
});

/** 按摩礼遇选的裸票（保存时核对）：编码要对到一张能当这一档裸票的门票；之后那张票停用了，结账按自动取的减（massageGiftBareOf 的 stale） */
async function assertGiftBareTickets(tx: Tx, g: Pick<MassageGiftRules, 'bare12hCode' | 'bare24hCode'>) {
  if (!g.bare12hCode && !g.bare24hCode) return;
  const tickets = await listTicketTypes(tx);
  for (const [hours, code] of [
    [12, g.bare12hCode],
    [24, g.bare24hCode],
  ] as const) {
    if (code && !massageGiftBareOptions(tickets, hours).some((t) => t.itemCode === code)) {
      throw badRequest(`${hours} 小时裸票选的门票（编码 ${code}）不是在用的、不含餐的 ${hours} 小时票，请重新选择`);
    }
  }
}

export function registerFrontdeskRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;

  // ── 状态板与手牌账单 ──
  // 8.1.15：手牌板带会员的档阶与手上能用的券（发卡台认身份、收银台提醒），同一个只读快照里补
  app.get('/api/frontdesk/board', { preHandler: guard('frontdesk.read') }, async () =>
    sharedRead(sql, 'frontdesk', () => readSnapshot(sql, async (tx) => withMemberMarks(tx, await getBoard(tx, deps.config), await businessDate(tx, deps, new Date())))),
  );

  // 正在操作标签与先占住（防并发 BK12、BK19）：页面开着时每 10 秒（看房态、发牌的每 3 秒）报到一次，回别处正在做的、占着的。
  // 不写库，只有页面自己报的几个编号；能看手牌、点单、看房态的岗位都能报
  app.post('/api/frontdesk/presence', { preHandler: guardAny(...PRESENCE_ROLES), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => deskPresence(sql, ctxOf(req), parse(PresenceInput, req.body)));

  // 收银台中栏连续账单（8.3.26 I22）：一次取同组几张手牌的详情（按入参顺序），带会员此刻能用的储值（I14 / I15）；
  // includeHistory=0 时不给操作记录（切到「操作记录」页签再按单张取）
  app.get('/api/frontdesk/visits/batch', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { ids, includeHistory } = parse(
      z.object({
        ids: z
          .string('请选择手牌')
          .transform((s) => [...new Set(s.split(',').map(Number))])
          .pipe(z.array(z.number().int().positive('手牌编号不正确')).min(1, '请选择手牌').max(MAX_BATCH_VISITS, `一次最多 ${MAX_BATCH_VISITS} 张手牌`)),
        includeHistory: z.enum(['0', '1']).default('0'),
      }),
      req.query,
    );
    return readSnapshot(sql, (tx) => getVisitsBatch(tx, deps, ids, includeHistory === '1'));
  });

  app.get('/api/frontdesk/visits/:id', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return readSnapshot(sql, (tx) => getVisit(tx, id, deps.config.timezone));
  });

  // 结果待确认时：GET 只查回；POST abandon 作废这笔（之后原请求即使到达也不会生效）。type 为页面记录的原业务类型
  const OpKey = z.object({ key: z.uuid('操作编号格式不正确') });
  app.get('/api/frontdesk/ops/:key', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { key } = parse(OpKey, req.params);
    const { type } = parse(z.object({ type: z.enum(FRONTDESK_OPS).optional() }), req.query ?? {});
    return lookupFrontdeskOp(sql, key, deps.config.timezone, type);
  });

  // 作废要有原业务本身的权限（与原接口一致），例如没有结账收款权限的人不能作废别人正在进行的结账
  app.post('/api/frontdesk/ops/:key/abandon', { preHandler: guard() }, async (req) => {
    const { key } = parse(OpKey, req.params);
    const { type } = parse(z.object({ type: z.enum(FRONTDESK_OPS, '缺少原操作的业务类型') }), req.body ?? {});
    if (!mayAbandonOp(type, (p) => can(req.actor, p))) throw forbidden('作废这笔要有原业务的权限，请由有权限的员工处理');
    return abandonFrontdeskOp(deps, key, type, ctxOf(req));
  });

  // ── 接待、换牌、同行、撤销 ──
  // 店主 2026-12-16 取消一次 12 位的限制：一次最多 MAX_CHECKIN_GUESTS 位，每位带满称呼、预约技师、类别也要放得下（全局 64 KB 不够）
  app.post('/api/frontdesk/checkins', { preHandler: guard('frontdesk.operate'), bodyLimit: CHECKIN_BODY_LIMIT }, async (req, reply) => {
    const result = await checkin(deps, req.body as CheckinInputData, ctxOf(req));
    reply.status(result.replayed ? 200 : 201);
    return result;
  });

  app.post('/api/frontdesk/visits/:id/swap', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return swapTag(deps, id, req.body as SwapInputData, ctxOf(req));
  });

  // 8.1.44（《前台系统开发》同行人组建与拆分结算）：收银台买单时也能把分批到的客人组成同行、或把不一起结的拆出去，有结账权限就行
  app.post('/api/frontdesk/visits/:id/group', { preHandler: guardAny('frontdesk.operate', 'frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return changeGroup(deps, id, req.body as GroupInputData, ctxOf(req));
  });

  // 8.1.44：买单时查会员（余额、充没充过值）、把会员记到手牌上（现场建档走 POST /api/members）
  app.get('/api/frontdesk/member-lookup', { preHandler: guard('member.read') }, async (req) => lookupCashierMembers(sql, parse(MemberLookupQuery, req.query).q));
  // 收银台改版 CX60：发卡台接待时刷卡、扫码认出会员
  app.get('/api/frontdesk/member-proof', { preHandler: guard('member.read') }, async (req) => memberByProof(deps, req.query));
  app.post('/api/frontdesk/visits/:id/member', { preHandler: guardAny('frontdesk.operate', 'frontdesk.checkout') }, async (req) =>
    bindVisitMember(deps, parse(idParam, req.params).id, req.body, ctxOf(req)),
  );
  // 收银台改版 ⑦：撤下会员（CX66，两个台同一个接口）、代付存到服务端（CX49）、消费密码（CX61、CX63、CX65）
  app.post('/api/frontdesk/visits/:id/member/detach', { preHandler: guardAny('frontdesk.operate', 'frontdesk.checkout') }, async (req) =>
    detachVisitMember(deps, parse(idParam, req.params).id, req.body, ctxOf(req)),
  );
  app.post('/api/frontdesk/visits/:id/pay-by', { preHandler: guard('frontdesk.checkout') }, async (req) => setPayBy(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  registerPayPinRoutes(app, deps);
  registerWalletProofRoutes(app, deps);

  app.post('/api/frontdesk/visits/:id/cancel', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return cancelVisit(deps, id, req.body, ctxOf(req));
  });

  // ── 挂账与更正 ──
  app.post('/api/frontdesk/visits/:id/charges', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    // 8.1.17（BW-3）：发卡台「加项目」里进厨房的菜按出品口的下单权限核对（与点单页同一个函数）
    // 收银台补单（8.2.33、1206-01；2026-12-16 收银台一律只记账）：只有这里认 noKitchen、techNone
    return postCharges(deps, id, req.body as PostInputData, ctxOf(req), { outlets: true, supplement: true });
  });

  // 8.1.17（BW-4）：康美部能退水吧、果吧的菜——有任一项「退菜：某出品口」的也进得来，逐行按出品口核对（dining-v8117.ts）
  app.post('/api/frontdesk/lines/:id/void', { preHandler: guardAny('frontdesk.operate', ...VOID_PERMISSIONS) }, async (req) => {
    const { id } = parse(idParam, req.params);
    return voidLine(deps, id, req.body, ctxOf(req));
  });

  // 单项打折（8.2.1，docs/V8221_CASHIER.md）：收银的人给一行打折、恢复原价；超过自己那一档的下限带当场授权
  app.post('/api/frontdesk/lines/:id/discount', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return discountLine(deps, id, req.body, ctxOf(req));
  });
  app.post('/api/frontdesk/lines/:id/discount/revoke', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return revokeLineDiscount(deps, id, req.body, ctxOf(req));
  });
  // 店主 2026-12-15 需求 2：免房费（已达过夜标准）——这间房客人的按摩到了今日过夜标准，房费那一行记一条收 0 的折扣
  app.post('/api/frontdesk/room-fees/waive', { preHandler: guard('frontdesk.checkout'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => waiveRoomFee(deps, req.body, ctxOf(req)));
  // 手牌押金（8.2.1）：收、一键退；两个台都能办
  app.post('/api/frontdesk/visits/:id/deposits', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return collectDeposit(deps, id, req.body, ctxOf(req));
  });
  // 收银台改版 CX58：几张手牌一起付的一笔预付按张拆开记
  app.post('/api/frontdesk/deposits/split', { preHandler: guard('frontdesk.operate'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => collectSplitDeposits(deps, req.body, ctxOf(req)));
  app.post('/api/frontdesk/deposits/:id/refund', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return refundDeposit(deps, id, req.body, ctxOf(req));
  });
  // 预付当前消费的建议金额（8.3.28 I05）：口径同结账核对的这一张手牌，减去已押着的押金 / 预付
  // also：这次一起结的另外几张（收银需求 07）——按这几张一起结账算一次（Codex #306：会员折扣一张结账单只用一种，不能每张算好再相加）
  const PrepayAlso = z.object({
    also: z
      .string()
      .optional()
      .transform((s) => (s ? s.split(',').map(Number) : []))
      .pipe(z.array(z.number().int().positive('手牌编号不正确')).max(MAX_GROUP_CHECKOUT_VISITS - 1, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`)),
  });
  const PrepayAlsoBody = z.object({
    also: z
      .array(z.number().int().positive('手牌编号不正确'))
      .max(MAX_GROUP_CHECKOUT_VISITS - 1, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`)
      .default([]),
  });
  const PrepayQuotesBody = z.object({
    visitIds: z.array(z.number().int().positive('手牌编号不正确')).min(1, '请选择手牌').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`),
  });
  app.get('/api/frontdesk/visits/:id/prepay-quote', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { also } = parse(PrepayAlso, req.query);
    return prepayQuote(deps, id, new Date(), undefined, also);
  });
  // 大团（> 30 张）走 POST 规避 GET URL 长度上限
  app.post('/api/frontdesk/visits/:id/prepay-quote', { preHandler: guard('frontdesk.read'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { also } = parse(PrepayAlsoBody, req.body ?? {});
    return prepayQuote(deps, id, new Date(), undefined, also);
  });
  // 批量取多张手牌各自的预付建议金额（F2 批量外出、F8 拆单、买单不离场一次取完，避免并发风暴触发 429/503）
  app.post('/api/frontdesk/prepay-quotes', { preHandler: guard('frontdesk.read'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => {
    const { visitIds } = parse(PrepayQuotesBody, req.body ?? {});
    return { quotes: await prepayQuotesBatch(deps, visitIds, new Date()) };
  });
  // 锁牌外出（8.2.7）：先收预售再锁（限时最多 4 小时；8.3.28 起可以不限时、当前消费 ¥0 可以不收）、客人回来解锁；在收银台办
  app.post('/api/frontdesk/visits/:id/away-lock', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await awayLockVisit(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
  app.post('/api/frontdesk/visits/:id/away-unlock', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await awayUnlockVisit(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
  // 结账锁单（8.3.27 I04）：客人核对过预打单后锁住这次要结的几张手牌，锁着不能挂账、转单、作废、打折、改票种；结账自动解开
  app.post('/api/frontdesk/visits/bill-lock', { preHandler: guard('frontdesk.checkout'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) =>
    getVisit(sql, await lockBills(deps, req.body, ctxOf(req)), deps.config.timezone),
  );
  app.post('/api/frontdesk/visits/bill-unlock', { preHandler: guard('frontdesk.checkout'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) =>
    getVisit(sql, await unlockBills(deps, req.body, ctxOf(req)), deps.config.timezone),
  );
  // 整单调整（8.3.30 I17）：记（当场授权）、撤销（本人或有更正权限的人）；都返回挂的那张手牌的详情
  app.post('/api/frontdesk/bill-adjustments', { preHandler: guard('frontdesk.checkout'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) =>
    getVisit(sql, await createAdjustment(deps, req.body, ctxOf(req)), deps.config.timezone),
  );
  app.post('/api/frontdesk/bill-adjustments/:id/revoke', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await revokeAdjustment(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
  // 门票一键降档、撤销最近的那一档（8.3.31 I16）
  app.post('/api/frontdesk/visits/:id/ticket-downgrade', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await downgradeTicket(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
  app.post('/api/frontdesk/ticket-downgrades/:id/revoke', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await revokeTicketDowngrade(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
  // 门票打折 / 赠送 / 改价、恢复原价（8.3.32 I16）
  app.post('/api/frontdesk/visits/:id/ticket-discount', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await discountTicket(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
  app.post('/api/frontdesk/visits/:id/ticket-discount/revoke', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await revokeTicketDiscount(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
  // 团购券收款前登记、撤掉（8.3.34 I19）
  app.post('/api/frontdesk/visits/:id/group-buys', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await holdGroupBuy(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
  app.post('/api/frontdesk/group-buys/:id/remove', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await removeGroupBuyHold(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });

  // 转单（v0.7.6）：挂错手牌的明细转到另一位在店客人的手牌上（操作编号；权限与作废明细相同）
  app.post('/api/frontdesk/lines/move', { preHandler: guard('frontdesk.operate') }, async (req) => moveLines(deps, req.body, ctxOf(req)));
  // 拆项（房态功能优化需求 5）：一行拆成两行，拆出来的再单独退、转、打折；权限与转单一样
  app.post('/api/frontdesk/lines/:id/split', { preHandler: guard('frontdesk.operate') }, async (req) => splitLine(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));

  // ── 票种与门票 ──
  app.get('/api/frontdesk/ticket-types', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { all } = parse(z.object({ all: z.string().optional() }), req.query ?? {});
    return listTicketTypes(sql, all === '1');
  });

  app.post('/api/frontdesk/ticket-types', { preHandler: guard('catalog.manage'), ...productWrite(deps, '新建票种') }, async (req) =>
    saveTicketType(sql, null, req.body as TicketTypeInputData, ctxOf(req)),
  );

  app.put('/api/frontdesk/ticket-types/:id', { preHandler: guard('catalog.manage'), ...productWrite(deps, '改票种') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return saveTicketType(sql, id, req.body as TicketTypeInputData, ctxOf(req));
  });

  app.post('/api/frontdesk/visits/:id/ticket', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await setVisitTicket(deps, id, req.body, ctxOf(req));
    // 照价收过、现在的票却含的那几餐不自动退，带回去给收银台提示一句
    const paidMeals = await paidMealsNowCovered(deps, id);
    return { ...(await getVisit(sql, id, deps.config.timezone)), ...(paidMeals ? { paidMeals } : {}) };
  });

  // ── 结账 ──
  const VisitIds = z.object({
    ids: z
      .string('请选择手牌')
      .transform((s) => s.split(',').map(Number))
      .pipe(z.array(z.number().int().positive('手牌编号不正确')).min(1).max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`)),
  });
  const PreviewBody = z.object({
    visitIds: z.array(z.number().int().positive('手牌编号不正确')).min(1, '请选择手牌').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`),
    at: z.iso.datetime({ offset: true, message: '实际时间格式不正确' }).optional(),
    massageGift: z.union([z.boolean(), z.enum(['on', 'off'])]).optional(),
  });
  // at：补录纸质单时按实际离店时间计价（需要补录权限，时间范围与补录相同）；massageGift=off：收银员点了「不用按摩礼遇」（AY7）
  app.get('/api/frontdesk/checkout-preview', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { ids, at, massageGift } = parse(
      VisitIds.extend({ at: z.iso.datetime({ offset: true, message: '实际时间格式不正确' }).optional(), massageGift: z.enum(['on', 'off']).optional() }),
      req.query,
    );
    // 5e-4a（JG45）：补录的不算「退房并结账」（补录不能同时退房）
    return previewCheckout(deps, ids, at ? checkBackfillAt(new Date(at), req.actor) : undefined, undefined, { massageGift: massageGift !== 'off', roomCheckout: !at });
  });
  // 大团（> 30 张）核对走 POST，彻底规避浏览器与反代 GET URL 长度上限
  app.post('/api/frontdesk/checkout-preview', { preHandler: guard('frontdesk.read'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => {
    const { visitIds, at, massageGift } = parse(PreviewBody, req.body ?? {});
    return previewCheckout(deps, visitIds, at ? checkBackfillAt(new Date(at), req.actor) : undefined, undefined, {
      massageGift: massageGift !== false && massageGift !== 'off',
      roomCheckout: !at,
    });
  });

  app.post('/api/frontdesk/checkouts', { preHandler: guard('frontdesk.checkout'), bodyLimit: CHECKOUT_BODY_LIMIT }, async (req) => checkout(deps, req.body as CheckoutInputData, ctxOf(req)));

  // 结账时输入券码核对（v0.7.20）：手牌结账按所选手牌（含此刻的门票），桌台结账按所选的桌；能不能用、能抵多少
  app.post('/api/frontdesk/checkout-coupon', { preHandler: guard('frontdesk.checkout'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => {
    const input = parse(
      z.object({
        visitIds: z.array(z.number().int().positive()).max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`).default([]),
        tableSessionIds: z.array(z.number().int().positive()).max(30).default([]),
        code: z.string('请填写券码').max(40, '券码不正确'),
        // 按摩礼遇（AY7）：收银员点了「不用按摩礼遇」时为 false，减过礼遇的门票才能用券
        massageGift: z.boolean().default(true),
        // 2026-12-27：收银台已添加结账「优惠 / 免单」时传 true，用于核对非同享券不可叠加
        hasBillDiscount: z.boolean().default(false),
      }),
      req.body ?? {},
    );
    if (input.visitIds.length > 0 === input.tableSessionIds.length > 0) throw badRequest('请选择要结账的手牌或桌台');
    const at = new Date();
    let stayCheckout = false;
    let hasManualDiscount = input.hasBillDiscount;
    let billIds: number[];
    let memberIds: number[];
    let lines;
    if (input.visitIds.length) {
      // 5e-4a（JG52 待确认）：这次能一步「退房并结账」的，认客房房费的券带提醒
      const pre = await previewCheckout(deps, input.visitIds, at, undefined, { massageGift: input.massageGift, roomCheckout: true });
      stayCheckout = (pre.rooms ?? []).some((r) => r.due != null);
      hasManualDiscount = hasManualDiscount || (pre.manualDiscountPool?.hasManualDiscount ?? false);
      billIds = pre.visits.map((v) => v.billId);
      memberIds = pre.members.map((m) => m.id);
      lines = withTicketLines(
        await couponLines(sql, billIds),
        // 打过折的门票（8.3.32）、按摩礼遇减过的门票（AY13）、团员离场时折过的门票（CX104）不再用券
        pre.visits.flatMap((v) =>
          v.ticket && !v.ticket.discount && !v.ticket.gift && !v.ticket.leaveCut ? [{ visitId: v.visitId, typeId: v.ticket.typeId, name: v.ticket.name, amount: v.ticket.amount }] : [],
        ),
      );
    } else {
      const pre = await previewTableCheckout(deps, input.tableSessionIds, at);
      hasManualDiscount = hasManualDiscount || (pre.manualDiscountPool?.hasManualDiscount ?? false);
      billIds = pre.sessions.map((x) => x.billId);
      memberIds = pre.members.map((m) => m.id);
      lines = await couponLines(sql, billIds);
    }
    const date = await businessDate(sql, deps, at);
    const option = await couponByCode(sql, input.code, memberIds, lines, date, couponMomentOf(date, at, deps.config.timezone), stayCheckout, hasManualDiscount);
    return option ? { found: true, option } : { found: false };
  });

  // 结账记录可以切换营业日（过了营业日切换点仍能找到前一晚的单来反结账）；查看之前的营业日需要历史营业日权限
  // 8.2.27（收银 demo「POS 交易号当天重复要确认」）：今天（营业日）没反结账的结账单里，银行卡收款用过这个参考号的有几笔；只读，前台提醒用
  app.get('/api/frontdesk/payment-ref-check', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { ref } = parse(z.object({ ref: z.string().trim().min(4).max(20) }), req.query ?? {});
    const date = await businessDate(sql, deps, new Date());
    const rows = await sql<{ checkoutNo: string }[]>`
      SELECT c.checkout_no FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
      WHERE c.business_date = ${date} AND c.status = 'completed' AND c.store_id = ${currentStoreId()}
        AND p.method = 'bank_card' AND upper(p.ref) = upper(${ref})
      ORDER BY c.id`;
    return { count: rows.length, checkoutNos: rows.map((r) => r.checkoutNo) };
  });

  app.get('/api/frontdesk/checkouts', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { date } = parse(z.object({ date: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD').optional() }), req.query ?? {});
    const day = await resolveReadableDate(deps, req, date);
    return sharedRead(sql, `checkouts:${day}`, async () => withInvoiceMarks(sql, 'checkout', await listCheckouts(sql, day), (c) => c.id));
  });

  // 结账记录的合计（8.0.8，A02）：与日结同一个口径，另列没开班时收的结账；同一个快照里读
  app.get('/api/frontdesk/checkouts/summary', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { date } = parse(z.object({ date: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD').optional() }), req.query ?? {});
    const day = await resolveReadableDate(deps, req, date);
    return readSnapshot(sql, (tx) => checkoutDaySummary(tx, day));
  });

  app.get('/api/frontdesk/checkouts/:id', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const [detail] = await withInvoiceMarks(sql, 'checkout', [await getCheckout(sql, id)], (c) => c.id);
    return detail;
  });

  // 反结账退现金可以选的钱箱（跨钱箱退款，v0.7.1）：此刻当班的班次与建议的默认
  app.get('/api/frontdesk/checkouts/:id/refund-shifts', { preHandler: guard('frontdesk.checkoutVoid') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return refundShiftOptions(sql, id, req.actor.id);
  });

  app.post('/api/frontdesk/checkouts/:id/void', { preHandler: guard('frontdesk.checkoutVoid') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return voidCheckout(deps, id, req.body, ctxOf(req));
  });

  // ── 退款单（v0.7.20，离店后部分退款）──
  // 开退款单前的核对：每项、每种方式还能退多少，退现金可以选的钱箱
  // 8.2.30：没有「开退款单」权限的收银员提交退款申请前也要看能退多少（只读）
  app.get('/api/frontdesk/checkouts/:id/refund-options', { preHandler: guardAny('frontdesk.refund', 'frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const options = await readSnapshot(sql, (tx) => refundOptions(tx, id, req.actor));
    return { ...options, drawers: await refundShiftOptions(sql, id, req.actor.id) };
  });

  app.post('/api/frontdesk/checkouts/:id/refunds', { preHandler: guard('frontdesk.refund') }, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const refund = await createRefund(deps, id, req.body as RefundInputData, ctxOf(req));
    reply.status(201);
    return refund;
  });

  // 某个营业日开的退款单（结账记录页），查看之前的营业日需要历史营业日权限
  app.get('/api/frontdesk/refunds', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { date } = parse(z.object({ date: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD').optional() }), req.query ?? {});
    return listRefunds(sql, await resolveReadableDate(deps, req, date));
  });

  app.get('/api/frontdesk/refunds/:id', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getRefund(sql, id);
  });

  app.post('/api/frontdesk/refunds/:id/void', { preHandler: guard('frontdesk.refund') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return voidRefund(deps, id, req.body, ctxOf(req));
  });

  // 会员的档阶与能用几级 VIP 柜（发牌时核对 VIP 柜）
  app.get('/api/frontdesk/members/:id/grade', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const grade = (await memberLockerGrades(sql, [id], await businessDate(sql, deps, new Date()))).get(id);
    if (!grade) throw notFound('会员不存在');
    return grade;
  });

  // ── 手牌池 ──
  app.get('/api/frontdesk/tags', { preHandler: guard('frontdesk.read') }, async () => listTags(sql));

  // 芯片号 → 牌号与现在的状态（8.1.15）：发牌时刷卡带出牌号；这张卡没绑手牌时 found 为 false
  app.get('/api/frontdesk/tags/by-card', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { uid } = parse(z.object({ uid: z.string('请刷卡或填写芯片号').max(64, '芯片号不正确') }), req.query ?? {});
    return tagByCard(sql, uid);
  });

  // 给手牌绑芯片号 / 解绑（cardUid 为 null）
  app.put('/api/frontdesk/tags/:id/card', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return setTagCard(deps, id, req.body, ctxOf(req));
  });

  app.post('/api/frontdesk/tags/import', { preHandler: guard('frontdesk.tags') }, async (req) => importHandTags(sql, req.body as ImportInputData, { staffId: req.actor.id, ip: req.ip, via: 'web' }));

  app.post('/api/frontdesk/tags/batch', { preHandler: guard('frontdesk.tags') }, async (req) => batchCreate(deps, req.body, ctxOf(req)));

  // 手牌管理（店主 2026-11-24）：按规则批量生成（预览 / 建）、删除、柜子标暂停使用 / 维修中
  app.post('/api/frontdesk/tags/generate', { preHandler: guard('frontdesk.tags') }, async (req) => generateTags(deps, req.body, ctxOf(req)));
  app.post('/api/frontdesk/tags/:id/delete', { preHandler: guard('frontdesk.tags') }, async (req) => deleteHandTag(deps, parse(idParam, req.params).id, ctxOf(req)));
  app.post('/api/frontdesk/tags/:id/service', { preHandler: guard('frontdesk.tags') }, async (req) => {
    await setTagService(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return { ok: true };
  });

  // 手牌待处理（8.2.27 叫异常手牌）：挂失、未交回、锁定、暂停、维修（docs/V82227_TAG_EXCEPTIONS.md）
  app.get('/api/frontdesk/tag-exceptions', { preHandler: guard('frontdesk.read') }, async () => ({ tags: await listTagExceptions(sql) }));

  app.post('/api/frontdesk/tags/:id/lock', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await lockHandTag(deps, id, req.body, ctxOf(req));
    return { ok: true };
  });

  app.post('/api/frontdesk/tags/:id/unlock', { preHandler: guardAny(...UNLOCK_PERMISSIONS) }, async (req) => {
    const { id } = parse(idParam, req.params);
    await unlockHandTag(deps, id, req.body, ctxOf(req));
    return { ok: true };
  });

  app.put('/api/frontdesk/tags/:id', { preHandler: guard('frontdesk.tags') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await updateHandTag(deps, id, req.body, ctxOf(req));
    return { ok: true };
  });

  // ── 规则与自检 ──
  app.get('/api/frontdesk/rules', { preHandler: guard('frontdesk.read') }, async () => loadFrontdeskRules(sql));
  // 防并发每周冲突统计（BK31）：最近几周提前拦下、到提交才被退回各多少次
  app.get('/api/frontdesk/conflict-stats', { preHandler: guard('frontdesk.read') }, async (req) =>
    conflictStats(sql, parse(z.object({ weeks: z.coerce.number('周数不正确').int('周数不正确').min(1, '至少看一周').max(12, '最多看十二周').default(4) }), req.query).weeks),
  );

  // 只改提交的字段，其余沿用当前规则；合并后整体校验（v0.7.22：在锁里读当前规则再合并，两人同时改不同字段不会互相覆盖）
  app.put('/api/frontdesk/rules', { preHandler: guard('settings.manage') }, async (req) => {
    const patch = parse(RulesPatchInput, req.body);
    await saveRuleSetting<FrontdeskRules & { tagDepositMaxV2?: boolean }>(
      sql,
      'frontdesk_rules',
      loadFrontdeskRules,
      async (before, tx) => {
        const after = parse(RulesInput, { ...before, ...patch });
        if (patch.massageGift) await assertGiftBareTickets(tx, after.massageGift);
        // 写入内部标记 tagDepositMaxV2：区分旧版自动写入的 10_000_000 与新版显式保存的 10_000_000；loadFrontdeskRules 读取时剔除，不暴露给页面
        return { ...after, tagDepositMaxV2: true };
      },
      ctxOf(req),
    );
    return loadFrontdeskRules(sql);
  });

  app.get('/api/frontdesk/checks', { preHandler: guard('frontdesk.read') }, async () => readSnapshot(sql, frontdeskChecks));

  // ── 8.1.15：发牌前风控（黑名单、未结离店、重复到店、预约）与发牌后的异常处置 ──
  registerRiskRoutes(app, deps);
  registerIncidentRoutes(app, deps);
  registerKidsRoutes(app, deps);
  // 8.1.44：前台备注（同组 / 单人，记经办人与时间）
  registerRemarkRoutes(app, deps);
  // 团队接待（8.3.38 I09）：管家套餐、团队预订、签字；按预订发牌走接待发牌（/api/frontdesk/checkins 带 groupBookingId）
  registerGroupRoutes(app, deps);
  // 团队成员先离场（8.3.39 I09）：分账、离场、收银台「团队待结」
  registerTeamLeaveRoutes(app, deps);
  // 代付离场（店主 2026-12-16）：被代付的手牌不付钱先离场，账记到付钱的那张，手牌当场收回再发
  registerPayByLeaveRoutes(app, deps);
  // 收银台改版 ⑤b：外出清单、几个人一起外出（CX31、CX32），取消本次超时提醒（CX37）
  registerAwayRoutes(app, deps);
  registerAwayHistoryRoutes(app, deps);
  registerOvertimeRoutes(app, deps);
  // 客人待处理、手牌待处理（店主 2026-12-27，docs/GUEST_PENDING.md）：点「已处理」、两个「已处理」页签
  registerGuestPendingRoutes(app, deps);
  // 8.2.3：客人类别与偏好、全店刷手牌看的那一条、客诉台账、补单的出单员
  registerGuestRoutes(app, deps);
  // 万能卡手牌分类、全锁柜权限与独立实时操作日志（店主 2026-12-21）
  registerMasterTagRoutes(app, deps);
}
