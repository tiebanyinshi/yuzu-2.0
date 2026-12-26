// 储值按每笔充值分开扣（docs/WALLET_LOTS.md 第 1–4 节）：每笔充值单独记本金与赠金，叫一「批」。
//
//   · 先充的先花，一批连本带赠花完再花下一批；同一批里本金、赠金怎么扣照后台的扣款顺序，用这一批自己的余额算；
//   · 能退的 = 这一批剩余本金 − 这一批花掉的赠金，最低 0；
//   · 切换到分批（planLots）只把现有余额分开放，合计一分不差；
//   · 都是纯函数、整数分，页面预览与服务端入账用同一份。没启用时（lots 为空）照旧按总额算。

import { splitDeduction, type DeductionResult, type DeductionRule, type WalletBalance } from './deduction';
import { attributeBalance } from './member-refunds';
import type { Cents } from './money';

/** 批的来源：充值、期初导入、会员合并转入、分批前算不到哪一笔的（排最早） */
export const WALLET_LOT_SOURCES = ['recharge', 'opening', 'merge', 'carry'] as const;
export type WalletLotSource = (typeof WALLET_LOT_SOURCES)[number];

/** 一批此刻还能花的本金与赠金。数组的先后就是花的先后（先充的在前） */
export interface LotBalance {
  /** 批的编号；还没写库、现算出来的是负数 */
  id: number;
  principal: Cents;
  bonus: Cents;
  /** 正在办退款、锁着的批：不能花 */
  held?: boolean;
}

/** 一位会员能花的储值：没分批时 lots 为空，照总额算 */
export interface WalletFunds extends WalletBalance {
  lots?: readonly LotBalance[] | null;
}

/** 从某一批扣了多少 */
export interface LotPart {
  lotId: number;
  principal: Cents;
  bonus: Cents;
}

export type LotSplitResult =
  | { ok: true; principal: Cents; bonus: Cents; parts: LotPart[] }
  /** held：锁着不能花的有多少（available 不含它） */
  | { ok: false; reason: 'insufficient'; available: Cents; shortfall: Cents; held: Cents };

/** 按批扣款：lots 先充的在前；锁着的批跳过。各批合计就是这笔消费的扣款构成 */
export function splitByLots(amount: Cents, lots: readonly LotBalance[], rule: DeductionRule): LotSplitResult {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('扣款金额必须为正整数（分）');
  const parts: LotPart[] = [];
  let left = amount;
  let available = 0;
  let held = 0;
  for (const lot of lots) {
    const total = lot.principal + lot.bonus;
    if (total <= 0) continue;
    if (lot.held) {
      held += total;
      continue;
    }
    available += total;
    if (left === 0) continue;
    const take = Math.min(left, total);
    const r = splitDeduction(take, { principal: lot.principal, bonus: lot.bonus }, rule);
    if (!r.ok) throw new Error('按批扣款超过了这一批的余额');
    parts.push({ lotId: lot.id, principal: r.principal, bonus: r.bonus });
    left -= take;
  }
  if (left > 0) return { ok: false, reason: 'insufficient', available, shortfall: left, held };
  return { ok: true, principal: parts.reduce((s, p) => s + p.principal, 0), bonus: parts.reduce((s, p) => s + p.bonus, 0), parts };
}

/** 一笔储值扣款的构成：分了批的按批算，没分的照旧按总额算（各页面的预览与服务端都走这里） */
export function splitWallet(amount: Cents, funds: WalletFunds, rule: DeductionRule): DeductionResult | LotSplitResult {
  return funds.lots ? splitByLots(amount, funds.lots, rule) : splitDeduction(amount, { principal: funds.principal, bonus: funds.bonus }, rule);
}

/** 此刻能花的合计：分了批的不算锁着的批 */
export const spendable = (f: WalletFunds): Cents => (f.lots ? f.lots.reduce((s, l) => s + (l.held ? 0 : l.principal + l.bonus), 0) : f.principal + f.bonus);

/** 会员资料 → 能花的储值 */
export const fundsOf = (m: { principalBalance: Cents; bonusBalance: Cents; lots?: readonly LotBalance[] | null }): WalletFunds => ({
  principal: m.principalBalance,
  bonus: m.bonusBalance,
  lots: m.lots ?? null,
});

/** 会员折扣分给一笔储值付款的部分（消费单的 discount_saved）：省的 × 储值付的 ÷ 折后应付，向下取整到分 */
export function discountShare(saved: Cents, walletPaid: Cents, payable: Cents): Cents {
  if (saved <= 0 || walletPaid <= 0 || payable <= 0) return 0;
  return Number((BigInt(saved) * BigInt(Math.min(walletPaid, payable))) / BigInt(payable));
}

// ───────────────────────── 退款 ─────────────────────────

export interface LotRefundPolicy {
  /** 花掉的赠金从退款里扣（客人原因默认扣，门店原因默认不扣） */
  deductBonusUsed: boolean;
  /** 要扣回的已享受折扣（分）；扣到退款为 0 为止 */
  clawback?: Cents;
}

/** 这一批退多少：out 退给客人，converted 剩下的本金转收入（含 clawback 扣回的折扣） */
export interface LotRefundable {
  out: Cents;
  converted: Cents;
  clawback: Cents;
}

/**
 * 一批能退多少：剩余本金 − 花掉的赠金（− 扣回的折扣），最低 0。out + converted = 剩余本金。
 * 应退为 0 的批不退（余额留着继续花），三个数都是 0
 */
export function lotRefundable(lot: { principalLeft: Cents; bonusUsed: Cents }, policy: LotRefundPolicy): LotRefundable {
  const base = Math.max(0, lot.principalLeft - (policy.deductBonusUsed ? lot.bonusUsed : 0));
  const clawback = Math.min(base, Math.max(0, policy.clawback ?? 0));
  const out = base - clawback;
  if (out <= 0) return { out: 0, converted: 0, clawback: 0 };
  return { out, converted: lot.principalLeft - out, clawback };
}

// ───────────────────────── 切换：把现有余额分成批 ─────────────────────────

/** 进过钱的一笔：充值、有效的期初、合并转入 */
export interface LotSourceRow {
  source: Exclude<WalletLotSource, 'carry'>;
  id: number;
  storeId: number;
  /** 入账时间（排先后） */
  at: string;
  /** 收的本金与切换前已经退过的 */
  amount: Cents;
  refunded: Cents;
}

export interface BonusLotRef {
  id: number;
  rechargeId: number | null;
  openingId: number | null;
  memberMergeId: number | null;
  remaining: Cents;
}

export interface PlannedLot {
  source: WalletLotSource;
  /** 充值单、期初明细、合并单的编号；carry 为空 */
  sourceId: number | null;
  storeId: number;
  occurredAt: string;
  /** 这一批起始本金：收的 − 切换前退过的 */
  principal: Cents;
  principalLeft: Cents;
  /** 归这一批的赠金批次（含用完的，之后撤销才回得来）与还剩多少 */
  bonusLotIds: number[];
  bonus: Cents;
}

/** carry 排最早 */
export const CARRY_AT = '1970-01-01T00:00:00.000Z';

/**
 * 把一位会员的余额分成批：剩余本金最近的充值先占（与退储值的 attributeBalance 同一个算法），分不完的记一批 carry；
 * 赠金批次按充值单、期初、合并单挂到对应的批，挂不到的（升级前的、恢复的）归 carry。返回按先后排好（先充的在前）
 */
export function planLots(sources: readonly LotSourceRow[], principalBalance: Cents, bonusLots: readonly BonusLotRef[], homeStoreId: number): PlannedLot[] {
  const newestFirst = attributeBalance(
    sources.map((s) => ({ ...s, docNo: '', date: '', method: null, channel: null, storeName: '' })),
    principalBalance,
  );
  const lots: PlannedLot[] = newestFirst
    .map((s) => ({
      source: s.source,
      sourceId: s.id,
      storeId: s.storeId,
      occurredAt: s.at,
      principal: Math.max(0, s.amount - s.refunded),
      principalLeft: s.remaining,
      bonusLotIds: [],
      bonus: 0,
    }))
    .reverse();
  const byDoc = new Map(lots.map((l) => [`${l.source}:${l.sourceId}`, l]));
  const left = principalBalance - lots.reduce((s, l) => s + l.principalLeft, 0);
  const carry: PlannedLot = { source: 'carry', sourceId: null, storeId: homeStoreId, occurredAt: CARRY_AT, principal: left, principalLeft: left, bonusLotIds: [], bonus: 0 };
  for (const b of bonusLots) {
    const key = b.rechargeId !== null ? `recharge:${b.rechargeId}` : b.openingId !== null ? `opening:${b.openingId}` : b.memberMergeId !== null ? `merge:${b.memberMergeId}` : '';
    const lot = byDoc.get(key) ?? carry;
    lot.bonusLotIds.push(b.id);
    lot.bonus += b.remaining;
  }
  return carry.principal > 0 || carry.bonusLotIds.length > 0 ? [carry, ...lots] : lots;
}

/** 撤销启用以前的消费时，一批还能补回多少（起始本金里启用以前花掉、还没补回的） */
export interface LotRoom {
  id: number;
  room: Cents;
  held?: boolean;
}

/**
 * 撤销启用以前的消费：没有分批记录，本金从最近一批起往前补，补满为止；补不下的（overflow）进 carry。
 * lots 先充的在前。要补的批锁着时返回 blocked，不绕过它补到更早的批
 */
export function planRefill(lots: readonly LotRoom[], principal: Cents): { parts: { lotId: number; principal: Cents }[]; overflow: Cents; blocked: number | null } {
  const parts: { lotId: number; principal: Cents }[] = [];
  let left = principal;
  for (const lot of [...lots].reverse()) {
    if (left === 0) break;
    const take = Math.min(left, Math.max(0, lot.room));
    if (take === 0) continue;
    if (lot.held) return { parts: [], overflow: 0, blocked: lot.id };
    parts.push({ lotId: lot.id, principal: take });
    left -= take;
  }
  return { parts, overflow: left, blocked: null };
}
