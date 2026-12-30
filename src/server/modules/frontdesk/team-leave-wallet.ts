// 团员结账离场时刷会员卡（店主 2026-12-18 CX100「四种都照普通结账开，只收这位团员自己付的部分」；细节 CX103 待确认，docs/CASHIER_REVAMP.md 第 15.10 节）。
//   · 能刷的是这次一起离场的几位自己的卡，几张一起走时一位的卡能付这几张的合计（和普通结账合并结一样）；负责人先走的定金不收；
//   · 钱这时就从卡里扣，每张手牌写一张消费单、一笔带「照原方式转记」的预付；团队最后一起结账直接认这张消费单（tag-deposits.ts 的 settleCarried），
//     不撤销再扣，所以离场以后停用、改密码、余额花光、赠金到期都不拦整团结账；
//   · 权限、消费密码、停用、单笔上限、充值当日额度、扣款构成照普通结账核对；几张合着付的按整笔核对，再逐张扣（splitInOrder，与页面同一份）。
// 外出收款区收会员卡（AW19 待确认，docs/CASHIER_REVAMP.md 第 16.6 节）也在这里核对、锁会员、算扣款构成（takeAwayCards）：只付会员自己那张的，
// 记的是普通储值预付，不带「照原方式转记」。
// 加锁顺序（docs/LOCKING.md 第 1 节「团队接待」「几个人一起外出」）：来访 → 要刷卡的与要打折扣的会员（id 升序，一次锁齐）→ 外出时押过的储值预付（id 升序，退回原卡）
// → 当天的消费单号 → 协议单位 → 扫码交易 → 押金取号。消费单号要先占住：普通结账「会员卡加买单不离场」是先取消费单号、后取押金号，
// 这里一张张写时是先取押金号、后取消费单号，不先占住两边会互相等。

import { formatYuan } from '@shared/money';
import { splitInOrder } from '@shared/leave-wallet';
import { spendRuleOf } from '@shared/spend-quota';
import { allocateOwned, allocatePayments, TAG_DEPOSIT_SAFE_MAX_CENTS } from '@shared/tag-deposit';
import { z } from 'zod';
import type { Tx } from '../../db';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, unprocessable } from '../../lib/errors';
import { cents } from '../../lib/validate';
import { expireDueLots, expireMemberBonus } from '../bonus';
import { loadSettings } from '../settings';
import { assertWithinSpendQuota, spendQuotaOf } from '../spend-quota';
import { lockMember } from '../wallet-core';
import { lotBalances, openLots } from '../wallet-lots';
import { PayPinField, verifyPayPinsForOp, WalletProofField, type PinProofs } from './pay-pin';
import { holdDocNo, returnWalletPrepays } from './tag-deposits';

/** 会员卡付的一笔：格式与结账的储值支付一样；密码不进请求摘要 */
export const LeaveWalletPayment = z.object({
  method: z.literal('wallet'),
  memberId: z.number().int().positive('会员不正确'),
  amount: z.number('金额必须是数字').int('金额必须精确到分').positive('金额必须大于 0').max(TAG_DEPOSIT_SAFE_MAX_CENTS, '金额过大'),
  /** 员工确认时看到的扣款构成；一笔付几张的是各张按先后算出来的合计（splitInOrder） */
  expectedSplit: z.object({ principal: cents('扣本金'), bonus: cents('扣赠金') }, '缺少确认时的扣款构成，请重新核对'),
  pin: PayPinField,
  /** 亮会员码结账 LM1：后台打开「储值付款要当场凭证」时这位会员的当场凭证编号（不进请求摘要） */
  proofId: WalletProofField,
});
export type LeaveWalletPay = z.infer<typeof LeaveWalletPayment>;

const cardsOf = (payments: readonly { method: string }[] | undefined): LeaveWalletPay[] => (payments ?? []).filter((p): p is LeaveWalletPay => p.method === 'wallet');

/**
 * 事务外（与结账一样）：带了消费密码的先核对，错了记次数；到期的赠金先单独作废，入账时核对的余额不含它。
 * 同一编号已经入账的原样重提不再核对密码（verifyPayPinsForOp）。没有会员卡的什么都不做
 */
export async function prepareLeaveCards(
  deps: Deps,
  op: { key: string; opType: 'team_leave' | 'tag_away_lock'; requestHash: string },
  payments: readonly { method: string }[] | undefined,
  at: Date,
): Promise<PinProofs | undefined> {
  const cards = cardsOf(payments);
  if (!cards.length) return undefined;
  const proofs = await verifyPayPinsForOp(deps, op, cards, at);
  for (const c of cards) await expireMemberBonus(deps, c.memberId, at);
  return proofs;
}

/**
 * 事务里（来访已锁、分账与要收的钱已对上，还没存折扣、没收钱）：核对这几张卡能不能付、锁好会员，算出每一段扣多少本金、多少赠金。
 * dues 是每张要收的（抹零以后，与 allocatePayments 同一个先后）；discountMembers 是这次要存会员折扣的几位（存的时候外键要锁他们，一起按 id 升序锁）。
 * 返回与 allocatePayments 的每一段对得上的构成，不是会员卡付的那一段为 undefined
 */
export async function takeLeaveCards(
  tx: Tx,
  deps: Deps,
  a: {
    payments: readonly { method: string; amount: number }[];
    dues: readonly number[];
    visits: readonly { id: number; memberId: number | null }[];
    discountMembers: readonly (number | undefined)[];
    master: boolean;
    shiftId: number | null;
    date: string;
    at: Date;
    ctx: OpContext;
  },
): Promise<CardSplit[]> {
  const cards = cardsOf(a.payments);
  if (!cards.length) return [];
  if (a.master) throw unprocessable('TEAM_LEAVE_WALLET_MASTER', '负责人先走的定金不能刷会员卡：请收现金、银行卡，或手工登记微信、支付宝');
  const guests = new Set(a.visits.map((v) => v.memberId));
  const outsider = cards.find((c) => !guests.has(c.memberId));
  if (outsider) {
    throw unprocessable('WALLET_MEMBER_NOT_IN_CHECKOUT', '只能刷这次一起结账离场的几位自己的会员卡；要刷同行别人的卡，把他也勾上一起走，或换别的方式付', { memberId: outsider.memberId });
  }
  await lockCardMembers(tx, [...cards.map((c) => c.memberId), ...a.discountMembers.filter((m): m is number => m !== undefined)]);
  await returnWalletPrepays(tx, deps, { visitIds: a.visits.map((v) => v.id), memberIds: cards.map((c) => c.memberId), shiftId: a.shiftId, date: a.date, at: a.at, ctx: a.ctx });
  const parts = allocatePayments(
    a.payments.map((p) => p.amount),
    a.dues,
  );
  return splitCards(tx, deps, { payments: a.payments, parts, date: a.date, at: a.at });
}

/** 每一段从卡里扣多少本金、多少赠金；不是会员卡付的那一段为 undefined */
type CardSplit = { principal: number; bonus: number } | undefined;

/** 几位会员按 id 升序一次锁齐（与别处锁几位会员同一个方向） */
const lockCardMembers = (tx: Tx, memberIds: readonly number[]) => tx`SELECT id FROM members WHERE id IN ${tx([...new Set(memberIds)].sort((x, y) => x - y))} ORDER BY id FOR UPDATE`;

/**
 * 会员已锁：每张卡按整笔核对停用、单笔上限、当天额度、余额与员工确认时看到的构成，算出每一段扣多少（parts 是几笔钱按张拆好的）；
 * 最后占住当天的消费单号
 */
async function splitCards(
  tx: Tx,
  deps: Deps,
  a: { payments: readonly { method: string; amount: number }[]; parts: readonly { payment: number; amount: number }[]; date: string; at: Date },
): Promise<CardSplit[]> {
  const settings = await loadSettings(tx);
  const cards = cardsOf(a.payments);
  const { parts } = a;
  const out: CardSplit[] = parts.map(() => undefined);
  for (const [i, p] of a.payments.entries()) {
    const card = cards.find((c) => c === p);
    if (!card) continue;
    const member = await expireDueLots(tx, deps, await lockMember(tx, card.memberId), a.at);
    if (member.status !== 'active') throw unprocessable('MEMBER_FROZEN', `会员「${member.name}」已停用，不能用储值支付`);
    if (card.amount > settings.maxConsumeCents) {
      throw unprocessable('OVER_LIMIT', `储值支付 ${formatYuan(card.amount)} 超过单笔消费上限 ${formatYuan(settings.maxConsumeCents)}，请改用其他方式`, { limit: settings.maxConsumeCents });
    }
    assertWithinSpendQuota(await spendQuotaOf(tx, member.id, a.date, spendRuleOf(settings)), card.amount, member.name);
    const mine = parts.flatMap((x, n) => (x.payment === i ? [{ n, amount: x.amount }] : []));
    const split = splitInOrder(
      mine.map((x) => x.amount),
      { principal: member.principalBalance, bonus: member.bonusBalance, lots: member.walletLotsAt ? lotBalances(await openLots(tx, member.id, a.at)) : null },
      settings.deductionRule,
    );
    if (!split.ok) {
      const held = 'held' in split && split.held > 0 ? `（另有 ${formatYuan(split.held)} 正在办退款、锁着不能用）` : '';
      throw unprocessable('INSUFFICIENT_BALANCE', `会员「${member.name}」余额不足，还差 ${formatYuan(split.shortfall)}${held}`, {
        memberId: member.id,
        available: split.available,
        shortfall: split.shortfall,
      });
    }
    if (card.expectedSplit.principal !== split.principal || card.expectedSplit.bonus !== split.bonus) {
      throw conflict('SPLIT_CHANGED', `会员「${member.name}」的余额或扣款规则刚刚有变化，本金 / 赠金的扣款构成与确认时不同，请重新核对`, {
        memberId: member.id,
        split: { principal: split.principal, bonus: split.bonus },
        rule: settings.deductionRule,
        balance: { principal: member.principalBalance, bonus: member.bonusBalance },
      });
    }
    for (const [j, x] of mine.entries()) out[x.n] = split.parts[j];
  }
  // 先占住今天的消费单号那一行（见开头「加锁顺序」）；号照旧由写消费单的那一步取
  await holdDocNo(tx, 'consume', a.date);
  return out;
}

/**
 * 外出收款区（AW19，事务里：来访、锁牌记录已锁，各张应收已对上）：会员卡只付会员自己那张的，别的几笔付剩下的（allocateOwned）。
 * 有会员卡的锁好会员、核对、占住消费单号；没有的只拆，什么都不锁。返回每一段给第几张、用第几笔、多少，会员卡的带扣款构成
 */
export async function takeAwayCards(
  tx: Tx,
  deps: Deps,
  a: { payments: readonly { method: string; amount: number }[]; cards: readonly { tagCode: string; due: number; memberId: number | null }[]; date: string; at: Date },
): Promise<{ card: number; payment: number; amount: number; split: CardSplit }[]> {
  const cards = cardsOf(a.payments);
  const got = allocateOwned(
    a.payments.map((p) => ({ amount: p.amount, memberId: cards.find((c) => c === p)?.memberId })),
    a.cards,
  );
  if (!got.ok) {
    const card = cards.find((c) => c === a.payments[got.payment])!;
    if (got.card === null) throw unprocessable('WALLET_MEMBER_NOT_IN_CHECKOUT', '外出收预付只能刷这次一起外出的几位自己的会员卡；别人的换别的方式付', { memberId: card.memberId });
    throw unprocessable(
      'AWAY_WALLET_OWN',
      `会员卡只付会员自己那张手牌的预付：手牌 ${a.cards[got.card]!.tagCode} 最多 ${formatYuan(got.own)}，这笔 ${formatYuan(card.amount)} 多了；别人的那份换别的方式付`,
      { memberId: card.memberId, own: got.own },
    );
  }
  if (!cards.length) return got.parts.map((p) => ({ ...p, split: undefined }));
  await lockCardMembers(
    tx,
    cards.map((c) => c.memberId),
  );
  const splits = await splitCards(tx, deps, { payments: a.payments, parts: got.parts, date: a.date, at: a.at });
  return got.parts.map((p, i) => ({ ...p, split: splits[i] }));
}
