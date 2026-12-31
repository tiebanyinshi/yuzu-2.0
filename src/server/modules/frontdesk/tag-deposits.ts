// 手牌押金（8.2.1，docs/V8221_CASHIER.md 第 5 节；会议纪要「收银系统功能评审」二.2）：客人外出留牌、去别的区域时收押金。
//
//   · 收：现金、微信、支付宝、银行卡，或从这位客人自己的会员储值扣（记一张储值消费单「手牌押金 YJ…」）；
//   · 退：一键退（中途回来要退），现金类按原方式退，储值扣的按原单撤销、本金赠金原样退回原卡；
//   · 结账：这几张手牌上押着的押金在结账的事务里一起退掉（结账核对列出押金，页面按现金类押金先填好同样方式的收款，就是「抵扣」）；
//     撤销来访前要先退押金；
//   · 钱怎么记（照客房押金 room_deposits 的做法）：押金是负债，不算营业额；收、退都记经办人当班的班次（现金计入交班应有现金），
//     日结列「押金」一块；
//   · 都带操作编号（tag_deposit / tag_deposit_refund，先查编号、最后写编号前核对「确认作废」）、记审计；结果待确认照前台的做法。
// 加锁顺序（docs/LOCKING.md 第 1 节）：经办人的班次（共享锁）→ 来访（FOR UPDATE）→ 押金一行（退时 FOR UPDATE）→ 会员一行（储值扣、退）；
// 结账在会员（会员折扣里 id 升序已锁）之后、记收款之前按 id 升序锁这几张手牌押着的押金。两边都先锁来访，互相排队。

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import { GRANT_APPROVER_PERMISSION } from '@shared/grants';
import { isPosRef } from '@shared/checkout';
import { MAX_GROUP_CHECKOUT_VISITS, normalizeTagCode } from '@shared/frontdesk';
import {
  countsAtCheckout,
  DEPOSIT_REFUND_REF_REQUIRED,
  refundsByOrigin,
  TAG_DEPOSIT_METHOD_LABELS,
  TAG_DEPOSIT_METHODS,
  TAG_DEPOSIT_SAFE_MAX_CENTS,
  type HeldDepositMethod,
  type TagDeposit,
  type TagDepositRefundKind,
} from '@shared/tag-deposit';
import { consumePrepayRefundGrant } from '../../auth/grants';
import type { Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { nextDocNo } from '../../lib/tx';
import { cents, parse } from '../../lib/validate';
import { assertNoOpenPay } from '../pay-conflict';
import { processRefunds, refundLinkedDeposit } from '../pay-terminal';
import { lockPaymentShift, openShiftOf } from '../shifts';
import { consumeForDeposit, reverseForCheckout } from '../wallet';
import { assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, runIdempotent, saveKey } from './common';
import { getVisit } from './visits';
import { assertDepositNotLocking } from './away-lock';
import { assertWalletPayInTx, PayPinField, verifyPayPinsForOp, WalletProofField, type PinProofs } from './pay-pin';
import type { HkdPaid } from './checkout-payments';

/** 押金 / 预付单笔金额校验（整数分，仅受防溢出技术上限 TAG_DEPOSIT_SAFE_MAX_CENTS 约束；业务上限在事务内按 frontdesk_rules.tagDepositMaxCents 核对） */
const depositAmount = (label: string, positiveMsg = `${label}必须大于 0`) =>
  z.number(`${label}必须是数字`).int(`${label}必须精确到分`).positive(positiveMsg).max(TAG_DEPOSIT_SAFE_MAX_CENTS, `${label}过大`);

export const CollectDepositInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    amount: depositAmount('押金'),
    method: z.enum(TAG_DEPOSIT_METHODS, '请选择押金的收款方式'),
    reason: z.string('请写为什么收押金').trim().min(2, '请写为什么收押金（至少 2 个字）').max(64, '原因最多 64 字'),
    ref: z.string().trim().max(64, '收款备注最多 64 字').default(''),
    /** 储值扣：员工确认时看到的本金 / 赠金扣款构成 */
    expectedSplit: z.object({ principal: cents('扣本金'), bonus: cents('扣赠金') }).optional(),
    /** 8.3.28 I05：押金还是预付当前消费；8.3.39 I09：团队主牌预付（只收在团队的主手牌上、不能用储值）；谁付的 */
    kind: z.enum(['deposit', 'current_bill_prepay', 'group_master_prepay'], '押金种类不对').default('deposit'),
    payerNote: z.string().trim().max(64, '付款人备注最多 64 字').default(''),
    /** 收银台改版 CX61：储值扣的、会员设了消费密码时客人输的 6 位密码（不进请求摘要） */
    pin: PayPinField,
    /** 亮会员码结账 LM1：储值扣的、后台打开「储值付款要当场凭证」时这位会员的当场凭证编号（不进请求摘要） */
    proofId: WalletProofField,
  })
  .refine((v) => v.method !== 'wallet' || v.expectedSplit !== undefined, '缺少确认时的扣款构成，请重新核对')
  // 团队主牌预付要抵最后一起结账的应收：储值扣的结账时退回原卡、不抵，所以只收现金类（8.3.39）
  .refine((v) => v.kind !== 'group_master_prepay' || v.method !== 'wallet', '团队主牌预付不能用储值，请收现金、微信、支付宝或银行卡');

/**
 * 收银台改版 CX58（店主 2026-12-07）：几张手牌一起付的一笔预付（一起扫码、一起给的现金），按张拆成各自的预付 / 押金，
 * 同一个事务里一起记（拆到哪张、各多少由页面按各张此刻的应收算好）。储值只扣这张手牌上会员自己的，不能几张一起收
 */
/**
 * 收款区一起收的一笔预付（团员结账离场 CX20 / CX89、锁牌外出 AW3：收钱方式「和普通买单一样」）：只收现金类，储值扣的结账时退回原卡、不抵。
 * payTxId：扫客人付款码收的那一笔（收银台扫码收款的交易）；入账时核对到账、没用过、方式与金额一致、是这几张牌扫的，记成被这次用掉，
 * 参考号记支付方单号。只有微信 / 支付宝能带；不带时不进请求摘要
 */
export const PrepayPayment = z
  .object({
    method: z.enum(['cash', 'wechat', 'alipay', 'bank_card'], '一起收的预付只收现金、微信、支付宝、银行卡'),
    amount: depositAmount('金额'),
    ref: z.string().trim().max(64, '收款备注最多 64 字').default(''),
    payTxId: z.number().int().positive().optional(),
  })
  .refine((p) => !p.payTxId || p.method === 'wechat' || p.method === 'alipay', { message: '扫码收的只能是微信或支付宝', path: ['payTxId'] });

export const SplitDepositInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    method: z.enum(TAG_DEPOSIT_METHODS, '请选择收款方式').refine((m) => m !== 'wallet', '几张手牌一起收不能用储值（储值只扣这张手牌上会员自己的），请分开收'),
    reason: z.string('请写为什么收').trim().min(2, '请写为什么收（至少 2 个字）').max(64, '原因最多 64 字'),
    ref: z.string().trim().max(64, '收款备注最多 64 字').default(''),
    kind: z.enum(['deposit', 'current_bill_prepay'], '押金种类不对').default('current_bill_prepay'),
    payerNote: z.string().trim().max(64, '付款人备注最多 64 字').default(''),
    items: z
      .array(
        z.object({
          visitId: z.number().int().positive(),
          amount: depositAmount('预付', '每张都要大于 0'),
        }),
      )
      .min(2, '至少两张手牌才拆')
      .max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`),
  })
  .refine((v) => new Set(v.items.map((i) => i.visitId)).size === v.items.length, '同一张手牌只能写一次');

/** 由一个操作编号推出来的另一个编号（押金一行一个；重提时算得一样） */
export const derivedKey = (key: string, salt: string) => {
  const h = createHash('sha256').update(`${key}:${salt}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
/** 拆开的几笔各自的编号（押金一行一个）：第一笔用操作编号，其余由它推出来 */
const splitKey = (key: string, i: number) => (i === 0 ? key : derivedKey(key, String(i)));

/** 几张手牌一起收、按张拆开记（CX58）；加锁顺序同收押金：班次（共享锁）→ 这几张来访（id 升序）。返回第一张手牌的来访 */
export async function collectSplitDeposits(deps: Deps, raw: unknown, ctx: OpContext) {
  const input = parse(SplitDepositInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'split', ...payload });
  const seenShift = await openShiftOf(deps.sql, ctx.actor.id);
  await runIdempotent(deps, { key, opType: 'tag_deposit', requestHash }, async (tx) => {
    const shiftId = await lockPaymentShift(tx, ctx.actor.id, seenShift);
    const at = ctx.at ?? new Date();
    const visits = await lockVisits(
      tx,
      input.items.map((i) => i.visitId),
    );
    let first = 0;
    for (const [i, item] of input.items.entries()) {
      const visit = visits.get(item.visitId);
      if (!visit) throw notFound('手牌的来访记录不存在，请刷新');
      assertOpen(visit);
      const id = await insertDeposit(tx, deps, {
        visit,
        input: { clientKey: key, amount: item.amount, method: input.method, reason: input.reason, ref: input.ref, kind: input.kind, payerNote: input.payerNote },
        key: splitKey(key, i),
        shiftId,
        at,
        ctx,
      });
      if (i === 0) first = id;
    }
    await saveKey(tx, key, 'tag_deposit', requestHash, first, ctx.actor.id);
    return first;
  });
  return getVisit(deps.sql, input.items[0]!.visitId, deps.config.timezone);
}

export const RefundDepositInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 收银台改版 CX09：手牌还在店时退预付要值班经理当场授权（经理退自己收的除外）；固定押金不用。不带时不进入请求摘要 */
  grantId: z.uuid('授权编号不对，请重新授权').optional(),
  /** DL3（店主 2026-12-16）：手工登记的微信、支付宝、银行卡收的，在 POS 机或商户后台原路退回以后登记的退款参考号。不带时不进入请求摘要 */
  refundRef: z.string().trim().max(64, '退款参考号最多 64 字').optional(),
});

/** DL3：要原路退的那一笔核对退款参考号（4–32 位字母或数字），返回收拾好的参考号；不用原路退的返回空串 */
function originRefOf(d: Pick<DepositRow, 'depositNo' | 'method' | 'payTxId'>, amount: number, ref: string | undefined): string {
  if (!refundsByOrigin(d)) return '';
  const r = normalizeTagCode(ref ?? '');
  if (isPosRef(r)) return r;
  throw unprocessable('DEPOSIT_REFUND_REF', `${d.depositNo}（${TAG_DEPOSIT_METHOD_LABELS[d.method]}）退 ${formatYuan(amount)}：${DEPOSIT_REFUND_REF_REQUIRED}`, {
    depositNo: d.depositNo,
    method: d.method,
    amount,
  });
}

interface DepositRow {
  id: number;
  depositNo: string;
  visitId: number;
  method: TagDeposit['method'];
  amount: number;
  memberId: number | null;
  consumptionId: number | null;
  status: 'held' | 'refunded';
  /** CX12：扫码先付的预付是哪笔扫码的钱（退钱原路退回付款人） */
  payTxId: number | null;
  /** CX100：照原方式转记（团员结账离场时用会员卡、挂账付的） */
  carried: boolean;
}

/** 收押金 */
export async function collectDeposit(deps: Deps, visitId: number, raw: unknown, ctx: OpContext) {
  const input = parse(CollectDepositInput, raw);
  if (input.method === 'wallet' && !can(ctx.actor, 'consume.create')) throw forbidden('当前岗位不能用会员储值收押金');
  const { clientKey: key, kind, payerNote, pin, proofId, ...payload } = input;
  // 种类、付款人备注是默认值时不进摘要：升级前没收到结果的那一笔原样重提，摘要照旧对得上；消费密码（CX61）、当场凭证编号不进摘要
  const requestHash = hashRequest({ visitId, ...payload, ...(kind !== 'deposit' ? { kind } : {}), ...(payerNote ? { payerNote } : {}) });
  // CX61：储值扣的先核对这张手牌上会员的消费密码（事务外）；入账时锁住会员以后再核对要不要
  const pinProofs = input.method === 'wallet' ? await depositPinProofs(deps, visitId, { pin, proofId }, ctx, { key, opType: 'tag_deposit', requestHash }) : undefined;
  const seenShift = await openShiftOf(deps.sql, ctx.actor.id);
  await runIdempotent(deps, { key, opType: 'tag_deposit', requestHash }, async (tx) => {
    const shiftId = await lockPaymentShift(tx, ctx.actor.id, seenShift);
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    if (kind === 'group_master_prepay') await assertTeamMaster(tx, visitId);
    const id = await insertDeposit(tx, deps, { visit, input, key, shiftId, at, ctx, pinProofs });
    await saveKey(tx, key, 'tag_deposit', requestHash, id, ctx.actor.id);
    return id;
  });
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

/**
 * 储值押金（CX61）：事务外核对这张手牌上此刻的会员带来的消费密码（收押金、锁牌外出收预售共用）；
 * 同一编号已经入账的原样重提不再核对（verifyPayPinsForOp）
 */
export async function depositPinProofs(
  deps: Deps,
  visitId: number,
  auth: { pin: string | undefined; proofId: string | undefined },
  ctx: OpContext,
  op: { key: string; opType: 'tag_deposit' | 'tag_away_lock'; requestHash: string },
): Promise<PinProofs | undefined> {
  const [v] = await deps.sql<{ memberId: number | null }[]>`SELECT member_id FROM visits WHERE id = ${visitId} AND store_id = ${currentStoreId()}`;
  if (!v?.memberId) return undefined;
  return verifyPayPinsForOp(deps, op, [{ memberId: Number(v.memberId), ...auth }], ctx.at ?? new Date());
}

/** 团队主牌预付（8.3.39 I09）只收在团队的主手牌上（主手牌先离场时收全团的预付） */
async function assertTeamMaster(tx: Tx, visitId: number) {
  const [g] = await tx<{ id: number }[]>`SELECT id FROM visit_groups WHERE master_visit_id = ${visitId} AND group_booking_id IS NOT NULL`;
  if (!g) throw unprocessable('NOT_TEAM_MASTER', '团队主牌预付只收在团队的主手牌上；成员先离场收「预付当前消费」');
}

/**
 * 在调用方的事务里收一笔押金（来访已锁、经办人的班次已加共享锁）：编号、储值扣、写押金、审计。返回押金编号。
 * 收押金本身与锁牌外出（8.2.7，锁之前先收预售）都用它；操作编号由调用方写
 */
export async function insertDeposit(
  tx: Tx,
  deps: Deps,
  a: {
    visit: { id: number; visitNo: string; tagId: number; memberId: number | null };
    input: Omit<z.output<typeof CollectDepositInput>, 'method'> & { method: HeldDepositMethod };
    key: string;
    shiftId: number | null;
    at: Date;
    ctx: OpContext;
    /** CX12：结账时替留下的手牌先付的——在哪张结账单里收的、用的是哪笔扫码的钱；CX89 团员结账离场自己扫码付的没有结账单（checkoutId 为 null） */
    link?: { checkoutId: number | null; payTxId: number | null };
    /** 收银台改版 CX61：事务外验过的消费密码（储值扣的、会员设了密码时必须有） */
    pinProofs?: PinProofs;
    /** CX95：团员结账时自动抹掉的零头（分），记在那次收的第一笔预付上；别的不带 */
    roundOff?: number;
    /** CX100：团员结账离场时收的是港元现金（调用方按 hkdOf 核对过）；amount 是折成人民币的收款额，一笔付几张牌的只有第一段带 */
    fx?: HkdPaid;
    /**
     * CX100：团员结账离场时挂账的协议单位（调用方 lockAccountForCharge 锁住、核对过额度），签单人写在 input.ref。
     * 一定「照原方式转记」：押着时占额度，团队最后一起结账时才成应收
     */
    arAccountId?: number;
    /**
     * CX103：团员结账离场时刷会员卡——扣哪位会员的（调用方已核对是这次离场几位里的、锁好了会员）、这一段享受的会员折扣。
     * 与挂账一样「照原方式转记」：钱现在就扣，团队最后一起结账时结账单直接认这张消费单，不再动储值账
     */
    leaveWallet?: { memberId: number; discountSaved: number };
    /** 防并发 BK4：结账替买单不离场的先付——结账已经连这几张一起核对过没处理的收款（经理放行的也在那里核销），这里不再查 */
    paySettled?: boolean;
  },
): Promise<number> {
  const { visit, input, key, shiftId, at, ctx, link, fx } = a;
  const roundOff = a.roundOff ?? 0;
  // 防并发 BK4：预付收的就是这张单的钱，别处还在收、或收了没入账的先处理；固定押金不是，照收
  if (input.kind !== 'deposit' && !a.paySettled) await assertNoOpenPay(tx, { visitIds: [visit.id], tableSessionIds: [] }, '收预付');
  // 防溢出技术上限兜底（即使内部调用方绕过 Zod 直接调 insertDeposit，也不落超安全整数上限的数）
  if (!Number.isInteger(input.amount) || input.amount <= 0 || input.amount > TAG_DEPOSIT_SAFE_MAX_CENTS) {
    throw unprocessable('DEPOSIT_AMOUNT_INVALID', '押金 / 预付金额不正确或超出系统允许范围');
  }
  // 门店设的单笔上限（店主 2026-12-28 YJ1 取消 10 万硬上限：默认 null = 不限金额；后台「收银台」手动填了上限时严格拦截）
  const max = (await loadFrontdeskRules(tx)).tagDepositMaxCents;
  if (max !== null && input.amount > max) throw unprocessable('DEPOSIT_TOO_LARGE', `一笔押金 / 预付最多 ${formatYuan(max)}（后台「收银台」设的上限）`);
  const date = await businessDate(tx, deps, at);
  const issueDepositNo = () => nextDocNo(tx, 'tag_deposit', 'YJ', date);
  let depositNo: string;
  const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
  let wallet: { memberId: number; consumptionId: number; split: { principal: number; bonus: number } } | null = null;
  if (input.method === 'wallet') {
    // 只能扣这张手牌上的会员自己的储值（不扣别人的卡，与结账用储值同一条）；团员结账离场的按调用方核对过的那位扣（CX103）
    const memberId = a.leaveWallet?.memberId ?? visit.memberId;
    if (!memberId) throw unprocessable('NO_MEMBER', '这张手牌上没有会员，不能从储值扣押金；请先在收银台记上会员，或改用现金、微信、支付宝、银行卡');
    const r = await consumeForDeposit(tx, deps, {
      memberId,
      amount: input.amount,
      expectedSplit: input.expectedSplit!,
      issueDepositNo,
      tagCode: tag!.code,
      businessDate: date,
      ctx,
      at,
      ...(a.leaveWallet ? { leave: { discountSaved: a.leaveWallet.discountSaved } } : {}),
    });
    // 钱包已锁住这位会员：核销当场凭证（亮会员码结账，后台开了才核对），再核对消费密码（CX61）
    await assertWalletPayInTx(tx, deps, { memberId, amount: input.amount, proofs: a.pinProofs, actor: ctx.actor, at, ip: ctx.ip });
    depositNo = r.depositNo;
    wallet = { memberId, consumptionId: r.consumptionId, split: r.split };
  } else {
    depositNo = await issueDepositNo();
  }
  const [row] = await tx<{ id: number }[]>`
      INSERT INTO tag_deposits (deposit_no, visit_id, method, amount, member_id, consumption_id, reason, ref, client_key, shift_id, business_date, staff_id, created_at, kind, payer_note,
                                pay_tx_id, paid_in_checkout_id, round_off, fx_currency, fx_tendered, fx_rate_ppm, fx_worth, fx_change, carried, ar_account_id)
      VALUES (${depositNo}, ${visit.id}, ${input.method}, ${input.amount}, ${wallet?.memberId ?? null}, ${wallet?.consumptionId ?? null}, ${input.reason}, ${input.ref},
              ${key}, ${shiftId}, ${date}, ${ctx.actor.id}, ${at}, ${input.kind}, ${input.payerNote}, ${link?.payTxId ?? null}, ${link?.checkoutId ?? null}, ${roundOff},
              ${fx ? 'HKD' : null}, ${fx?.tendered ?? null}, ${fx?.ratePpm ?? null}, ${fx?.worth ?? null}, ${fx?.change ?? null},
              ${a.arAccountId !== undefined || a.leaveWallet !== undefined}, ${a.arAccountId ?? null})
      RETURNING id`;
  await writeAudit(tx, {
    staffId: ctx.actor.id,
    action: 'tag_deposit_received',
    targetType: 'visit',
    targetId: visit.id,
    detail: {
      depositNo,
      visitNo: visit.visitNo,
      tagCode: tag!.code,
      method: input.method,
      amount: input.amount,
      reason: input.reason,
      kind: input.kind,
      ...(input.payerNote ? { payerNote: input.payerNote } : {}),
      ...(link ? { ...(link.checkoutId ? { paidInCheckoutId: link.checkoutId } : {}), ...(link.payTxId ? { payTxId: link.payTxId } : {}) } : {}),
      ...(wallet ? { memberId: wallet.memberId, split: wallet.split } : {}),
      ...(roundOff > 0 ? { roundOff } : {}),
      ...(fx ? { hkd: fx } : {}),
      ...(a.arAccountId !== undefined ? { arAccountId: a.arAccountId, signer: input.ref } : {}),
    },
    ip: ctx.ip,
    businessDate: date,
  });
  return row!.id;
}

/** 一键退押金 */
export async function refundDeposit(deps: Deps, depositId: number, raw: unknown, ctx: OpContext) {
  const { clientKey: key, grantId, refundRef } = parse(RefundDepositInput, raw);
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM tag_deposits WHERE id = ${depositId} AND store_id = ${currentStoreId()}`;
  if (!peek) throw notFound('押金记录不存在');
  const requestHash = hashRequest({ depositId, ...(grantId ? { grantId } : {}), ...(refundRef ? { refundRef } : {}) });
  const seenShift = await openShiftOf(deps.sql, ctx.actor.id);
  const payRefunds: number[] = [];
  await runIdempotent(deps, { key, opType: 'tag_deposit_refund', requestHash }, async (tx) => {
    payRefunds.length = 0; // 只认最后提交的那次
    const shiftId = await lockPaymentShift(tx, ctx.actor.id, seenShift);
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [peek.visitId])).get(peek.visitId)!;
    assertOpen(visit);
    const [d] = await tx<(DepositRow & { kind: string; staffId: number })[]>`
      SELECT id, deposit_no, visit_id, method, amount, member_id, consumption_id, status, kind, staff_id, pay_tx_id, carried FROM tag_deposits WHERE id = ${depositId} FOR UPDATE`;
    if (d!.status !== 'held') throw conflict('DEPOSIT_REFUNDED', `押金 ${d!.depositNo} 已经退过了，不会重复退`);
    // 团队先离场（8.3.39，Codex 审查与安全审查 0fc9eca）：放行用的现金类预付离场以后不能单独退，最后一起结账时照押金抵扣（结账的自动退照常）；
    //   · 这张手牌离场了：它押着的预付是它放行时收的；
    //   · 主手牌先离场了：团里押着的预付都算进了它放行时的全团应收。
    // 这张手牌的来访已锁，离场也要锁团里在店的每一张（含这张），两边排队；储值扣的不算放行的钱，照常退（照原方式转记的是放行的钱，也不能退）
    if (countsAtCheckout(d!) && (d!.kind === 'current_bill_prepay' || d!.kind === 'group_master_prepay')) {
      const [left] = await tx<{ leftAt: string | null; masterLeftAt: string | null }[]>`
        SELECT v.team_left_at AS left_at,
               (SELECT m.team_left_at FROM visit_groups g JOIN visits m ON m.id = g.master_visit_id WHERE g.id = v.group_id AND m.status = 'open') AS master_left_at
        FROM visits v WHERE v.id = ${d!.visitId}`;
      if (left?.leftAt) throw conflict('TEAM_LEFT', `这张手牌已先离场（团员离场或代付离场），预付 ${d!.depositNo} 等最后一起结账时抵扣，不能单独退`);
      if (left?.masterLeftAt) throw conflict('TEAM_LEFT', `团队的主手牌已先离场，预付 ${d!.depositNo} 算进了放行时的全团应收，等团队一起结账时抵扣，不能单独退`);
    }
    // 锁牌外出的预售（8.2.7）：牌还锁着不能单独退
    await assertDepositNotLocking(tx, d!.id, d!.depositNo);
    const date = await businessDate(tx, deps, at);
    // DL3：手工登记的微信、支付宝、银行卡整笔原路退回，登记退款参考号（扫码的提交以后自动原路退）
    const ref = originRefOf(d!, Number(d!.amount), refundRef);
    // 收银台改版 CX09（店主 2026-12-07）：手牌还在店时退预付要值班经理当场授权，值班经理以上退自己收的除外；固定押金照旧一键退
    let approval: { approverId: number; approverName: string } | null = null;
    if (d!.kind !== 'deposit') {
      const own = Number(d!.staffId) === ctx.actor.id && can(ctx.actor, GRANT_APPROVER_PERMISSION.prepay_refund);
      if (!own) {
        if (!grantId) throw unprocessable('GRANT_REQUIRED', `手牌还在店，退预付 ${d!.depositNo} 要值班经理、店总或店主授权`, { depositId: d!.id });
        approval = await consumePrepayRefundGrant(tx, { grantId, actor: ctx.actor, depositId: d!.id, usedRef: `tag_deposit:${d!.depositNo}` });
      }
    }
    const pr = await refundOne(tx, deps, d!, { kind: 'manual', shiftId, checkoutId: null, date, at, ctx, visitNo: visit.visitNo, approval, refundRef: ref });
    if (pr) payRefunds.push(pr);
    await saveKey(tx, key, 'tag_deposit_refund', requestHash, d!.id, ctx.actor.id);
    return d!.id;
  });
  // CX13：扫码先付的预付原路退回付款人，提交以后去支付方退（没退成的每分钟再退）
  if (payRefunds.length) await processRefunds(deps, payRefunds);
  return getVisit(deps.sql, peek.visitId, deps.config.timezone);
}

/** 退一笔押金；扫码先付的预付单独退时原路退回付款人（CX13），返回待退记录（结账时退的由 settleDepositsAtCheckout 按用掉多少另算） */
async function refundOne(
  tx: Tx,
  deps: Deps,
  d: DepositRow,
  o: {
    kind: TagDepositRefundKind;
    shiftId: number | null;
    checkoutId: number | null;
    date: string;
    at: Date;
    ctx: OpContext;
    visitNo: string;
    approval?: { approverId: number; approverName: string } | null;
    /** DL3：原路退回的退款参考号（结账时是多出的那部分）；不用原路退的为空串 */
    refundRef?: string;
    /** CX103：团员刷会员卡付的转到了结账单——离场时已经扣过，结账单直接认那张消费单，不退回原卡（没有撤销单） */
    toCheckout?: boolean;
  },
): Promise<number | null> {
  let reversalId: number | null = null;
  let payRefund: number | null = null;
  if (d.method === 'wallet' && !o.toCheckout) {
    const r = await reverseForCheckout(tx, deps, {
      consumptionId: d.consumptionId!,
      reason: `退手牌押金 ${d.depositNo}`,
      businessDate: o.date,
      ctx: o.ctx,
      at: o.at,
      mergedText: '这位会员已经并到别的会员名下，储值扣的押金退不回原卡；请联系店主处理',
    });
    reversalId = r.reversalId;
  }
  if (d.payTxId && o.kind !== 'checkout') {
    payRefund = await refundLinkedDeposit(tx, { txId: Number(d.payTxId), amountCents: Number(d.amount), staffId: o.ctx.actor.id, depositNo: d.depositNo, why: '退预付', date: o.date });
  }
  await tx`
    UPDATE tag_deposits SET status = 'refunded', refund_kind = ${o.kind}, refund_shift_id = ${o.shiftId}, refund_business_date = ${o.date},
                            refunded_by = ${o.ctx.actor.id}, refunded_at = ${o.at}, refund_reversal_id = ${reversalId}, checkout_id = ${o.checkoutId}
                            ${o.refundRef ? tx`, refund_ref = ${o.refundRef}` : tx``}
    WHERE id = ${d.id}`;
  await writeAudit(tx, {
    staffId: o.ctx.actor.id,
    action: 'tag_deposit_refunded',
    targetType: 'visit',
    targetId: d.visitId,
    detail: {
      depositNo: d.depositNo,
      visitNo: o.visitNo,
      method: d.method,
      amount: Number(d.amount),
      kind: o.kind,
      ...(o.checkoutId ? { checkoutId: o.checkoutId } : {}),
      ...(o.toCheckout ? { carried: true } : {}),
      ...(payRefund ? { originalRoute: true } : {}),
      ...(o.refundRef ? { originalRoute: true, refundRef: o.refundRef } : {}),
      ...(o.approval ? { approverId: o.approval.approverId, approverName: o.approval.approverName } : {}),
    },
    ip: o.ctx.ip,
    businessDate: o.date,
  });
  return payRefund;
}

/** 先占住当天某一种钱包单号那一行（号不动，照旧由写单子的那一步取）：一次写几种单子、先后和别处反着时，用它把取号的先后对齐 */
export const holdDocNo = (tx: Tx, type: 'consume' | 'reversal', date: string) => tx`
  INSERT INTO doc_counters (doc_type, business_date, last_no) VALUES (${type}, ${date}, 0)
  ON CONFLICT (doc_type, business_date) DO UPDATE SET last_no = doc_counters.last_no`;

/**
 * CX103 ⑤：外出时用储值押过预付、这次团员结账又刷同一张会员卡的，先把押着的退回原卡再扣（来访、会员已锁；按押金 id 升序）。
 * 页面核对的余额本来就是按退回以后给的，不先退会报余额不足，或者同时押两笔。钱没有离开这张卡，不用值班经理授权。
 * 照原方式转记的（已经离场的那几张）不动；没刷卡的会员押着的照旧留到团队最后一起结账时退
 */
export async function returnWalletPrepays(
  tx: Tx,
  deps: Deps,
  o: { visitIds: readonly number[]; memberIds: readonly number[]; shiftId: number | null; date: string; at: Date; ctx: OpContext },
): Promise<void> {
  const rows = await tx<(DepositRow & { visitNo: string })[]>`
    SELECT d.id, d.deposit_no, d.visit_id, d.method, d.amount, d.member_id, d.consumption_id, d.status, d.pay_tx_id, d.carried, v.visit_no
    FROM tag_deposits d JOIN visits v ON v.id = d.visit_id
    WHERE d.visit_id IN ${tx([...o.visitIds])} AND d.member_id IN ${tx([...o.memberIds])} AND d.method = 'wallet' AND d.status = 'held' AND NOT d.carried
    ORDER BY d.id FOR UPDATE OF d`;
  for (const d of rows) await refundOne(tx, deps, d, { kind: 'manual', shiftId: o.shiftId, checkoutId: null, date: o.date, at: o.at, ctx: o.ctx, visitNo: d.visitNo });
}

/** 收款里的一行押金抵扣；挂账的（CX100）带单位与签单人、会员卡的（CX103）带是哪位会员，要与那笔预付一样 */
interface DepositOffsetLine {
  depositNo: string;
  method: string;
  amount: number;
  accountId?: number;
  signer?: string;
  memberId?: number;
}

/** 照原方式转到结账单的一笔：挂账的说明写在应收上；会员卡的结账单收款行直接指着离场时那张消费单 */
export interface CarriedDeposit {
  note: string;
  wallet?: { memberId: number; consumptionId: number };
}

/**
 * CX100：团员结账离场时挂账、刷会员卡付的（照原方式转记）最后怎么办。带了抵扣行的整笔转：金额、单位与签单人（会员卡的是哪位会员）都要对得上。
 * 会员卡的（CX103）离场时已经扣过，这里只核对那张消费单还生效、数对得上，不锁会员、不写储值账——离场以后停用、改密码、余额花光、赠金到期都不拦。
 * 没带的：应收还够抵这一笔就拒绝（页面没带上，照旧收现金的话主手牌替他多付、协议单位或会员卡那边又没有账）；只有整单免单这样让应收不够抵时才许不带，
 * 整笔放掉——挂账的不生成应收，会员卡的退回原卡
 */
async function settleCarried(tx: Tx, rows: readonly DepositRow[], offsets: readonly DepositOffsetLine[], room: number): Promise<{ carried: Map<string, CarriedDeposit>; released: DepositRow[] }> {
  const carried = new Map<string, CarriedDeposit>();
  const mine = rows.filter((d) => d.carried);
  if (!mine.length) return { carried, released: [] };
  // 手牌号写实体手牌的（团员离场换到的占位牌叫「B8205离」，写它原来那张）
  const info = await tx<
    {
      depositNo: string;
      accountId: number | null;
      accountName: string | null;
      signer: string;
      memberName: string | null;
      spent: number | null;
      tagCode: string;
      masterCode: string | null;
    }[]
  >`
    SELECT d.deposit_no, d.ar_account_id AS account_id, a.name AS account_name, d.ref AS signer, m.name AS member_name,
           CASE WHEN k.status = 'completed' AND k.member_id = d.member_id THEN k.total_amount END AS spent,
           coalesce(o.code, t.code) AS tag_code, mt.code AS master_code
    FROM tag_deposits d LEFT JOIN ar_accounts a ON a.id = d.ar_account_id LEFT JOIN members m ON m.id = d.member_id LEFT JOIN consumptions k ON k.id = d.consumption_id
    JOIN visits v ON v.id = d.visit_id JOIN hand_tags t ON t.id = v.tag_id
    LEFT JOIN hand_tags o ON o.id = t.placeholder_of LEFT JOIN visit_groups g ON g.id = v.group_id
    LEFT JOIN visits mv ON mv.id = g.master_visit_id LEFT JOIN hand_tags mt ON mt.id = mv.tag_id
    WHERE d.id IN ${tx(mine.map((d) => d.id))}`;
  let left = room;
  const missing: { d: DepositRow; x: (typeof info)[number] }[] = [];
  for (const d of mine) {
    const x = info.find((i) => i.depositNo === d.depositNo)!;
    const f = offsets.find((r) => r.depositNo === d.depositNo);
    if (!f) {
      missing.push({ d, x });
      continue;
    }
    const amount = Number(d.amount);
    const card = d.method === 'wallet';
    if (f.amount !== amount) throw unprocessable('DEPOSIT_CHANGED', `预付 ${d.depositNo} 是${card ? '会员卡付' : '挂账'}的 ${formatYuan(amount)}，要整笔转，不能只抵一部分，请刷新后重新核对`);
    if (card) {
      if (f.memberId !== Number(d.memberId)) throw unprocessable('DEPOSIT_CHANGED', `预付 ${d.depositNo} 是会员「${x.memberName}」的卡付的，转记时不能换，请刷新后重新核对`);
      // 押着的消费单别处撤不掉（工作台、单独退都拦着）；真对不上说明账有问题，不能再往结账单上转
      if (Number(x.spent) !== amount) throw conflict('DEPOSIT_CHANGED', `预付 ${d.depositNo}（会员「${x.memberName}」${formatYuan(amount)}）离场时扣的那张消费单对不上，请联系店主核对`);
    } else if (f.accountId !== Number(x.accountId) || f.signer !== x.signer) {
      throw unprocessable('DEPOSIT_CHANGED', `预付 ${d.depositNo} 挂在「${x.accountName}」、签单人 ${x.signer}，转记时不能换，请刷新后重新核对`);
    }
    left -= f.amount;
    carried.set(d.depositNo, {
      note: `团员 ${x.tagCode}${x.masterCode ? ` · 主手牌 ${x.masterCode}` : ''}`.slice(0, 64),
      ...(card ? { wallet: { memberId: Number(d.memberId), consumptionId: Number(d.consumptionId) } } : {}),
    });
  }
  for (const { d, x } of missing) {
    if (Number(d.amount) <= left) {
      const how = d.method === 'wallet' ? `刷会员「${x.memberName}」的卡付` : `挂到「${x.accountName}」`;
      throw conflict('DEPOSIT_CARRY_REQUIRED', `手牌 ${x.tagCode} 团员结账时${how}的 ${formatYuan(Number(d.amount))}（预付 ${d.depositNo}）没算进来，请刷新后重新核对`, {
        depositNo: d.depositNo,
        amount: Number(d.amount),
      });
    }
  }
  return { carried, released: missing.map((m) => m.d) };
}

/**
 * 结账时把这几位客人押着的押金一起退掉（在结账的事务里：来访、账单、会员都已锁住，记收款之前调用；押金按 id 升序锁）。
 * 储值扣的先退回原卡，之后的储值支付按退回以后的余额扣（与结账核对给的余额一致）；团员结账刷会员卡付的不退、转到结账单。
 * 返回退了哪几笔、照原方式转了哪几笔（settleCarried）；应收不够抵、整笔放掉的会员卡那几笔这里不退，记完收款再退（cards，returnReleasedCards）
 */
export async function settleDepositsAtCheckout(
  tx: Tx,
  deps: Deps,
  o: {
    visitIds: number[];
    checkoutId: number;
    shiftId: number | null;
    date: string;
    at: Date;
    ctx: OpContext;
    /** CX13：收款里的押金抵扣行（押金编号 → 方式、金额）；没带的押金按整笔没用上算 */
    offsets?: readonly DepositOffsetLine[];
    /** CX100：扣掉优惠、券、次卡、抹零以后收款还要付多少——挂账、会员卡的抵扣行没带时，按它看够不够抵 */
    room: number;
    /** CX13：别人付的现金预付多出来、当面退时写的「退给谁」 */
    returnNote?: string;
    /** DL3：手工登记的微信、支付宝、银行卡收的多出来、原路退回时各笔的退款参考号 */
    refundRefs?: readonly { depositNo: string; ref: string }[];
  },
) {
  const rows = await tx<(DepositRow & { visitNo: string; payerNote: string })[]>`
    SELECT d.id, d.deposit_no, d.visit_id, d.method, d.amount, d.member_id, d.consumption_id, d.status, d.pay_tx_id, d.carried, d.payer_note, v.visit_no
    FROM tag_deposits d JOIN visits v ON v.id = d.visit_id
    WHERE d.visit_id IN ${tx(o.visitIds)} AND d.status = 'held' ORDER BY d.id FOR UPDATE OF d`;
  // 抵扣行要是这几张手牌押着的押金、方式一样、不超过押金
  const offsets = o.offsets ?? [];
  for (const f of offsets) {
    const d = rows.find((r) => r.depositNo === f.depositNo);
    if (!d) throw conflict('DEPOSIT_CHANGED', `押金 ${f.depositNo} 不在这次结账的手牌上，或已经退了，请刷新后重新核对`);
    if (d.method !== f.method) throw unprocessable('DEPOSIT_CHANGED', `押金 ${f.depositNo} 是${TAG_DEPOSIT_METHOD_LABELS[d.method]}收的，抵扣要用同样的方式`);
    if (f.amount > Number(d.amount)) throw unprocessable('DEPOSIT_CHANGED', `押金 ${f.depositNo} 只有 ${formatYuan(Number(d.amount))}，抵扣不能比它多`);
  }
  // CX100：照原方式转记的（团员结账离场时挂账、刷会员卡付的）整笔转到这张结账单，或者应收不够抵时整笔放掉
  const { carried, released } = await settleCarried(tx, rows, offsets, o.room);
  const refs = o.refundRefs ?? [];
  for (const r of refs) {
    const d = rows.find((x) => x.depositNo === r.depositNo);
    const surplus = d ? Number(d.amount) - (offsets.find((f) => f.depositNo === d.depositNo)?.amount ?? 0) : 0;
    if (!d || !refundsByOrigin(d) || surplus <= 0) throw conflict('DEPOSIT_CHANGED', `押金 ${r.depositNo} 这次没有要原路退的，请刷新后重新核对`);
  }
  // 放掉的会员卡：结账核对给的余额不含它（那时还不知道放不放），剩下的又刷同一张卡时要照那个余额扣，所以排到记完收款再退。
  // 别的储值预付都是先退（撤销单号）后扣（消费单号），这里先占住当天的撤销单号，先后才和它们一样
  const cards = released.filter((d) => d.method === 'wallet').map((d) => ({ ...d, visitNo: rows.find((r) => r.id === d.id)!.visitNo }));
  if (cards.length) await holdDocNo(tx, 'reversal', o.date);
  const payRefunds: number[] = [];
  const returned: { depositNo: string; amount: number; to: 'payer' | 'cash' | 'origin'; refundRef?: string }[] = [];
  for (const d of rows) {
    if (cards.some((c) => c.id === d.id)) continue;
    // 储值扣的退回原卡（或整笔转到结账单）、挂账的没有收过钱：都没有「多出来当面退」
    const used = offsets.find((f) => f.depositNo === d.depositNo)?.amount ?? 0;
    const surplus = d.method === 'wallet' || d.carried ? 0 : Number(d.amount) - used;
    // DL3：手工登记的微信、支付宝、银行卡收的，多出的部分在 POS 机或商户后台原路退回，登记退款参考号
    const refundRef = surplus > 0 ? originRefOf(d, surplus, refs.find((r) => r.depositNo === d.depositNo)?.ref) : '';
    await refundOne(tx, deps, d, {
      kind: 'checkout',
      shiftId: o.shiftId,
      checkoutId: o.checkoutId,
      date: o.date,
      at: o.at,
      ctx: o.ctx,
      visitNo: d.visitNo,
      refundRef,
      toCheckout: !!carried.get(d.depositNo)?.wallet,
    });
    if (surplus <= 0) continue;
    // CX13：扫码先付的，多出的原路退回付款人；DL3：手工登记的原路退回（上面登记了参考号）；别人付的现金多出的当面退，要写退给谁
    if (refundRef) {
      returned.push({ depositNo: d.depositNo, amount: surplus, to: 'origin', refundRef });
    } else if (d.payTxId) {
      payRefunds.push(await refundLinkedDeposit(tx, { txId: Number(d.payTxId), amountCents: surplus, staffId: o.ctx.actor.id, depositNo: d.depositNo, why: '预付比应收多', date: o.date }));
      returned.push({ depositNo: d.depositNo, amount: surplus, to: 'payer' });
    } else if (d.payerNote && offsets.length) {
      if (!o.returnNote) {
        throw unprocessable('DEPOSIT_RETURN_NOTE', `预付 ${d.depositNo}（${d.payerNote}）多出 ${formatYuan(surplus)} 要当面退，请写一句退给了谁`, { depositNo: d.depositNo, surplus });
      }
      returned.push({ depositNo: d.depositNo, amount: surplus, to: 'cash' });
    }
  }
  const brief = (d: DepositRow) => ({ depositNo: d.depositNo, method: d.method, amount: Number(d.amount) });
  return { deposits: rows.map(brief), payRefunds, returned, carried, released: released.map(brief), cards };
}

/** CX103：应收不够抵、整笔放掉的会员卡那几笔，记完收款再按原单撤销、退回原卡（会员在前面锁好了：都是这几张手牌上的会员，或付款时锁的） */
export async function returnReleasedCards(
  tx: Tx,
  deps: Deps,
  cards: readonly (DepositRow & { visitNo: string })[],
  o: { checkoutId: number; shiftId: number | null; date: string; at: Date; ctx: OpContext },
): Promise<void> {
  for (const d of cards) await refundOne(tx, deps, d, { ...o, kind: 'checkout', visitNo: d.visitNo });
}
