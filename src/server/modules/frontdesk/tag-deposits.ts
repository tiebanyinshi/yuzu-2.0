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
import { MAX_TAG_DEPOSIT, TAG_DEPOSIT_METHOD_LABELS, TAG_DEPOSIT_METHODS, type TagDeposit, type TagDepositRefundKind } from '@shared/tag-deposit';
import { consumePrepayRefundGrant } from '../../auth/grants';
import type { Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { nextDocNo } from '../../lib/tx';
import { cents, parse } from '../../lib/validate';
import { processRefunds, refundLinkedDeposit } from '../pay-terminal';
import { lockPaymentShift, openShiftOf } from '../shifts';
import { consumeForDeposit, reverseForCheckout } from '../wallet';
import { assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, runIdempotent, saveKey } from './common';
import { getVisit } from './visits';
import { assertDepositNotLocking } from './away-lock';
import { assertPinInTx, PayPinField, verifyPayPinsForOp, type PinProofs } from './pay-pin';

export const CollectDepositInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    amount: cents('押金')
      .positive('押金必须大于 0')
      .max(MAX_TAG_DEPOSIT, `押金最多 ${formatYuan(MAX_TAG_DEPOSIT)}`),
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
  })
  .refine((v) => v.method !== 'wallet' || v.expectedSplit !== undefined, '缺少确认时的扣款构成，请重新核对')
  // 团队主牌预付要抵最后一起结账的应收：储值扣的结账时退回原卡、不抵，所以只收现金类（8.3.39）
  .refine((v) => v.kind !== 'group_master_prepay' || v.method !== 'wallet', '团队主牌预付不能用储值，请收现金、微信、支付宝或银行卡');

/**
 * 收银台改版 CX58（店主 2026-12-07）：几张手牌一起付的一笔预付（一起扫码、一起给的现金），按张拆成各自的预付 / 押金，
 * 同一个事务里一起记（拆到哪张、各多少由页面按各张此刻的应收算好）。储值只扣这张手牌上会员自己的，不能几张一起收
 */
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
          amount: cents('预付')
            .positive('每张都要大于 0')
            .max(MAX_TAG_DEPOSIT, `一张最多 ${formatYuan(MAX_TAG_DEPOSIT)}`),
        }),
      )
      .min(2, '至少两张手牌才拆')
      .max(30, '一次最多 30 张手牌'),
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
});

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
}

/** 收押金 */
export async function collectDeposit(deps: Deps, visitId: number, raw: unknown, ctx: OpContext) {
  const input = parse(CollectDepositInput, raw);
  if (input.method === 'wallet' && !can(ctx.actor, 'consume.create')) throw forbidden('当前岗位不能用会员储值收押金');
  const { clientKey: key, kind, payerNote, pin, ...payload } = input;
  // 种类、付款人备注是默认值时不进摘要：升级前没收到结果的那一笔原样重提，摘要照旧对得上；消费密码不进摘要（CX61）
  const requestHash = hashRequest({ visitId, ...payload, ...(kind !== 'deposit' ? { kind } : {}), ...(payerNote ? { payerNote } : {}) });
  // CX61：储值扣的先核对这张手牌上会员的消费密码（事务外）；入账时锁住会员以后再核对要不要
  const pinProofs = input.method === 'wallet' ? await depositPinProofs(deps, visitId, pin, ctx, { key, opType: 'tag_deposit', requestHash }) : undefined;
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
  pin: string | undefined,
  ctx: OpContext,
  op: { key: string; opType: 'tag_deposit' | 'tag_away_lock'; requestHash: string },
): Promise<PinProofs | undefined> {
  const [v] = await deps.sql<{ memberId: number | null }[]>`SELECT member_id FROM visits WHERE id = ${visitId} AND store_id = ${currentStoreId()}`;
  if (!v?.memberId) return undefined;
  return verifyPayPinsForOp(deps, op, [{ memberId: Number(v.memberId), pin }], ctx.at ?? new Date());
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
    input: z.output<typeof CollectDepositInput>;
    key: string;
    shiftId: number | null;
    at: Date;
    ctx: OpContext;
    /** CX12：结账时替留下的手牌先付的——在哪张结账单里收的、用的是哪笔扫码的钱 */
    link?: { checkoutId: number; payTxId: number | null };
    /** 收银台改版 CX61：事务外验过的消费密码（储值扣的、会员设了密码时必须有） */
    pinProofs?: PinProofs;
  },
): Promise<number> {
  const { visit, input, key, shiftId, at, ctx, link } = a;
  // 门店设的单笔上限（8.3.28 I05：默认 ¥100,000，后台「收银台」可调低）
  const max = Math.min(MAX_TAG_DEPOSIT, (await loadFrontdeskRules(tx)).tagDepositMaxCents);
  if (input.amount > max) throw unprocessable('DEPOSIT_TOO_LARGE', `一笔押金 / 预付最多 ${formatYuan(max)}（后台「收银台」设的上限）`);
  const date = await businessDate(tx, deps, at);
  const depositNo = await nextDocNo(tx, 'tag_deposit', 'YJ', date);
  const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
  let wallet: { memberId: number; consumptionId: number; split: { principal: number; bonus: number } } | null = null;
  if (input.method === 'wallet') {
    // 只能扣这张手牌上的会员自己的储值（不扣别人的卡，与结账用储值同一条）
    if (!visit.memberId) throw unprocessable('NO_MEMBER', '这张手牌上没有会员，不能从储值扣押金；请先在收银台记上会员，或改用现金、微信、支付宝、银行卡');
    const r = await consumeForDeposit(tx, deps, { memberId: visit.memberId, amount: input.amount, expectedSplit: input.expectedSplit!, depositNo, tagCode: tag!.code, businessDate: date, ctx, at });
    // CX61：钱包已锁住这位会员，再核对消费密码
    await assertPinInTx(tx, visit.memberId, a.pinProofs);
    wallet = { memberId: visit.memberId, consumptionId: r.consumptionId, split: r.split };
  }
  const [row] = await tx<{ id: number }[]>`
      INSERT INTO tag_deposits (deposit_no, visit_id, method, amount, member_id, consumption_id, reason, ref, client_key, shift_id, business_date, staff_id, created_at, kind, payer_note,
                                pay_tx_id, paid_in_checkout_id)
      VALUES (${depositNo}, ${visit.id}, ${input.method}, ${input.amount}, ${wallet?.memberId ?? null}, ${wallet?.consumptionId ?? null}, ${input.reason}, ${input.ref},
              ${key}, ${shiftId}, ${date}, ${ctx.actor.id}, ${at}, ${input.kind}, ${input.payerNote}, ${link?.payTxId ?? null}, ${link?.checkoutId ?? null})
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
      ...(link ? { paidInCheckoutId: link.checkoutId, ...(link.payTxId ? { payTxId: link.payTxId } : {}) } : {}),
      ...(wallet ? { memberId: wallet.memberId, split: wallet.split } : {}),
    },
    ip: ctx.ip,
    businessDate: date,
  });
  return row!.id;
}

/** 一键退押金 */
export async function refundDeposit(deps: Deps, depositId: number, raw: unknown, ctx: OpContext) {
  const { clientKey: key, grantId } = parse(RefundDepositInput, raw);
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM tag_deposits WHERE id = ${depositId} AND store_id = ${currentStoreId()}`;
  if (!peek) throw notFound('押金记录不存在');
  const requestHash = hashRequest({ depositId, ...(grantId ? { grantId } : {}) });
  const seenShift = await openShiftOf(deps.sql, ctx.actor.id);
  const payRefunds: number[] = [];
  await runIdempotent(deps, { key, opType: 'tag_deposit_refund', requestHash }, async (tx) => {
    payRefunds.length = 0; // 只认最后提交的那次
    const shiftId = await lockPaymentShift(tx, ctx.actor.id, seenShift);
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [peek.visitId])).get(peek.visitId)!;
    assertOpen(visit);
    const [d] = await tx<(DepositRow & { kind: string; staffId: number })[]>`
      SELECT id, deposit_no, visit_id, method, amount, member_id, consumption_id, status, kind, staff_id, pay_tx_id FROM tag_deposits WHERE id = ${depositId} FOR UPDATE`;
    if (d!.status !== 'held') throw conflict('DEPOSIT_REFUNDED', `押金 ${d!.depositNo} 已经退过了，不会重复退`);
    // 团队先离场（8.3.39，Codex 审查与安全审查 0fc9eca）：放行用的现金类预付离场以后不能单独退，最后一起结账时照押金抵扣（结账的自动退照常）；
    //   · 这张手牌离场了：它押着的预付是它放行时收的；
    //   · 主手牌先离场了：团里押着的预付都算进了它放行时的全团应收。
    // 这张手牌的来访已锁，离场也要锁团里在店的每一张（含这张），两边排队；储值扣的不算放行的钱，照常退
    if (d!.method !== 'wallet' && (d!.kind === 'current_bill_prepay' || d!.kind === 'group_master_prepay')) {
      const [left] = await tx<{ leftAt: string | null; masterLeftAt: string | null }[]>`
        SELECT v.team_left_at AS left_at,
               (SELECT m.team_left_at FROM visit_groups g JOIN visits m ON m.id = g.master_visit_id WHERE g.id = v.group_id AND m.status = 'open') AS master_left_at
        FROM visits v WHERE v.id = ${d!.visitId}`;
      if (left?.leftAt) throw conflict('TEAM_LEFT', `这张手牌已团队先离场，预付 ${d!.depositNo} 是放行时收的，等团队一起结账时抵扣，不能单独退`);
      if (left?.masterLeftAt) throw conflict('TEAM_LEFT', `团队的主手牌已先离场，预付 ${d!.depositNo} 算进了放行时的全团应收，等团队一起结账时抵扣，不能单独退`);
    }
    // 锁牌外出的预售（8.2.7）：牌还锁着不能单独退
    await assertDepositNotLocking(tx, d!.id, d!.depositNo);
    const date = await businessDate(tx, deps, at);
    // 收银台改版 CX09（店主 2026-12-07）：手牌还在店时退预付要值班经理当场授权，值班经理以上退自己收的除外；固定押金照旧一键退
    let approval: { approverId: number; approverName: string } | null = null;
    if (d!.kind !== 'deposit') {
      const own = Number(d!.staffId) === ctx.actor.id && can(ctx.actor, GRANT_APPROVER_PERMISSION.prepay_refund);
      if (!own) {
        if (!grantId) throw unprocessable('GRANT_REQUIRED', `手牌还在店，退预付 ${d!.depositNo} 要值班经理、店总或店主授权`, { depositId: d!.id });
        approval = await consumePrepayRefundGrant(tx, { grantId, actor: ctx.actor, depositId: d!.id, usedRef: `tag_deposit:${d!.depositNo}` });
      }
    }
    const pr = await refundOne(tx, deps, d!, { kind: 'manual', shiftId, checkoutId: null, date, at, ctx, visitNo: visit.visitNo, approval });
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
  },
): Promise<number | null> {
  let reversalId: number | null = null;
  let payRefund: number | null = null;
  if (d.method === 'wallet') {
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
      ...(payRefund ? { originalRoute: true } : {}),
      ...(o.approval ? { approverId: o.approval.approverId, approverName: o.approval.approverName } : {}),
    },
    ip: o.ctx.ip,
    businessDate: o.date,
  });
  return payRefund;
}

/**
 * 结账时把这几位客人押着的押金一起退掉（在结账的事务里：来访、账单、会员都已锁住，记收款之前调用；押金按 id 升序锁）。
 * 储值扣的先退回原卡，之后的储值支付按退回以后的余额扣（与结账核对给的余额一致）。返回退了哪几笔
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
    offsets?: readonly { depositNo: string; method: string; amount: number }[];
    /** CX13：别人付的预付多出来、当面退现金时写的「退给谁」 */
    returnNote?: string;
  },
) {
  const rows = await tx<(DepositRow & { visitNo: string; payerNote: string })[]>`
    SELECT d.id, d.deposit_no, d.visit_id, d.method, d.amount, d.member_id, d.consumption_id, d.status, d.pay_tx_id, d.payer_note, v.visit_no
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
  const payRefunds: number[] = [];
  const returned: { depositNo: string; amount: number; to: 'payer' | 'cash' }[] = [];
  for (const d of rows) {
    await refundOne(tx, deps, d, { kind: 'checkout', shiftId: o.shiftId, checkoutId: o.checkoutId, date: o.date, at: o.at, ctx: o.ctx, visitNo: d.visitNo });
    if (d.method === 'wallet') continue;
    const used = offsets.find((f) => f.depositNo === d.depositNo)?.amount ?? 0;
    const surplus = Number(d.amount) - used;
    if (surplus <= 0) continue;
    // CX13：扫码先付的，多出的原路退回付款人；别人付的现金类多出的当面退，要写退给谁
    if (d.payTxId) {
      payRefunds.push(await refundLinkedDeposit(tx, { txId: Number(d.payTxId), amountCents: surplus, staffId: o.ctx.actor.id, depositNo: d.depositNo, why: '预付比应收多', date: o.date }));
      returned.push({ depositNo: d.depositNo, amount: surplus, to: 'payer' });
    } else if (d.payerNote && offsets.length) {
      if (!o.returnNote) {
        throw unprocessable('DEPOSIT_RETURN_NOTE', `预付 ${d.depositNo}（${d.payerNote}）多出 ${formatYuan(surplus)} 要当面退，请写一句退给了谁`, { depositNo: d.depositNo, surplus });
      }
      returned.push({ depositNo: d.depositNo, amount: surplus, to: 'cash' });
    }
  }
  return { deposits: rows.map((d) => ({ depositNo: d.depositNo, method: d.method, amount: Number(d.amount) })), payRefunds, returned };
}
