// 储值按每笔充值分开退（docs/WALLET_LOTS.md 第 5 节，迁移 1129）。算法在 @shared/lot-refunds，这里管取数、核对与入账。
//
//   · planLotRefund：算这次退哪几批、每批退多少、按什么方式退；带申请单编号的只算那张申请锁住的那几批，照提交时的退款设置；
//   · createLotRefundTx：出退储值单，当场授权与审批两条路都走它。退的本金与作废的赠金记「储值退回」，剩下的本金另记一条「退款结清转收入」；
//   · 合并搬来的批顺着找回最初那一笔：是充值就按那笔充值的收款方式退，退回明细写原充值单（发票、可开金额、累计退款都对得上）；
//   · 没启用时这里都不走，照旧用 member-refunds.ts 的老办法。
// 加锁：操作编号 → 经办人或所选钱箱的班次（共享锁）→ 会员一行 →（申请单一行）→ 充值单（id 升序，KEY SHARE，核对发票时）
//   → 授权一行 → 储值批次、赠金批次（id 升序）→ 券（id 升序）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDateOf } from '@shared/business-date';
import { PAYMENT_METHODS, type PaymentMethod } from '@shared/labels';
import {
  daysBetween,
  LOT_REFUND_MODES,
  lotRefundAmounts,
  type LotRefundLot,
  type LotRefundMode,
  type LotRefundPlan,
  type LotRefundPlanDetail,
  type LotRefundPolicy,
  type LotRefundPreview,
} from '@shared/lot-refunds';
import { otherStoreReason, REFUND_ROUTES, REFUND_SOURCES, type MemberRefundDetail, type RefundRoute, type RefundSource } from '@shared/member-refunds';
import { formatYuan } from '@shared/money';
import { guard } from '../auth/guard';
import { consumeMemberRefundGrant } from '../auth/grants';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { assertNotFenced } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId } from '../lib/store-context';
import { nextDocNo, setTxTimeouts } from '../lib/tx';
import { cents, idParam, parse, positiveCents } from '../lib/validate';
import { expireDueLots, takeForRefund } from './bonus';
import { voidRechargeCoupons } from './coupons';
import { erpOpAbandoned } from './erp-ops';
import { approvalNeeds } from './lot-refund-approval';
import { assertRefundLines, getMemberRefund, onlineRouteAvailable } from './member-refunds';
import { onRefundGrade, previewRefundGrade } from './membership';
import { loadSettings, type StoreSettings } from './settings';
import { lockPaymentShift, lockRefundShift, openShiftOf } from './shifts';
import { applyBalance, lockMember } from './wallet-core';
import { lotsEnabled, openLots, refundWalletLots, type WalletLot } from './wallet-lots';

/** 退款设置（设置键 wallet_refund_policy，读出来已补齐默认值） */
export const refundPolicyOf = (s: Pick<StoreSettings, 'walletRefundPolicy'>): LotRefundPolicy => s.walletRefundPolicy;

// ───────────────────────── 算 ─────────────────────────

/** 一批最初是哪一笔：退回明细、原收款方式、充值日期都按它 */
interface Root {
  lotId: number;
  source: RefundSource;
  id: number;
  docNo: string;
  date: string;
  method: PaymentMethod | null;
  channel: 'counter' | 'mp' | null;
}

type RootDoc = Pick<WalletLot, 'id' | 'source' | 'rechargeId' | 'openingId' | 'memberMergeId'>;

/** 顺着合并搬来的来源找到最初那一批，并带上这条链上的每一批（折扣要连合并以前的消费一起算） */
async function chainsOf(db: Db, lots: readonly WalletLot[]): Promise<Map<number, { root: RootDoc; chain: number[] }>> {
  const out = new Map(lots.map((l) => [l.id, { root: l as RootDoc, chain: [l.id] }]));
  const moved = lots.filter((l) => l.originLotId !== null).map((l) => l.id);
  if (!moved.length) return out;
  const rows = await db<(RootDoc & { lotId: number; originLotId: number | null })[]>`
    WITH RECURSIVE up AS (
      SELECT id AS lot_id, id, origin_lot_id FROM wallet_lots WHERE id IN ${db(moved)}
      UNION ALL
      SELECT up.lot_id, w.id, w.origin_lot_id FROM up JOIN wallet_lots w ON w.id = up.origin_lot_id
    )
    SELECT up.lot_id, up.origin_lot_id, w.id, w.source, w.recharge_id, w.opening_id, w.member_merge_id FROM up JOIN wallet_lots w ON w.id = up.id`;
  for (const lotId of moved) {
    const chain = rows.filter((r) => r.lotId === lotId);
    out.set(lotId, { root: chain.find((r) => r.originLotId === null)!, chain: chain.map((r) => r.id) });
  }
  return out;
}

async function rootsOf(db: Db, chains: ReadonlyMap<number, { root: RootDoc }>): Promise<Map<number, Root>> {
  const ids = (k: 'rechargeId' | 'openingId' | 'memberMergeId') => [0, ...[...chains.values()].flatMap((c) => (c.root[k] === null ? [] : [c.root[k]]))];
  const docs = await db<Omit<Root, 'lotId'>[]>`
    SELECT 'recharge' AS source, id, doc_no, to_char(business_date, 'YYYY-MM-DD') AS date, payment_method AS method, channel FROM recharges WHERE id IN ${db(ids('rechargeId'))}
    UNION ALL
    SELECT 'opening', b.id, b.doc_no, to_char(i.business_date, 'YYYY-MM-DD'), NULL, NULL
    FROM opening_balances b JOIN opening_imports i ON i.id = b.import_id WHERE b.id IN ${db(ids('openingId'))}
    UNION ALL
    SELECT 'merge', id, merge_no, to_char(business_date, 'YYYY-MM-DD'), NULL, NULL FROM member_merges WHERE id IN ${db(ids('memberMergeId'))}`;
  const by = new Map(docs.map((d) => [`${d.source}:${d.id}`, d]));
  return new Map(
    [...chains].map(([lotId, { root: r }]) => {
      const doc = by.get(`${r.source}:${r.rechargeId ?? r.openingId ?? r.memberMergeId}`);
      return [lotId, doc ? { ...doc, lotId } : { lotId, source: 'carry' as const, id: r.id, docNo: '更早的余额', date: '', method: null, channel: null }];
    }),
  );
}

/** 每一批上已经享受的折扣：没撤销的消费，按「落在这一批的 ÷ 消费总额」分摊 discount_saved，逐笔向下取整 */
async function discountsOf(db: Db, chains: ReadonlyMap<number, { chain: number[] }>, lotIds: readonly number[]): Promise<Map<number, number>> {
  const owner = new Map(lotIds.flatMap((id) => chains.get(id)!.chain.map((c) => [c, id] as const)));
  const out = new Map<number, number>();
  if (!owner.size) return out;
  const rows = await db<{ lotId: number; saved: number }[]>`
    SELECT mv.lot_id, sum(c.discount_saved * -(mv.principal_delta + mv.bonus_delta) / c.total_amount)::bigint AS saved
    FROM wallet_lot_moves mv JOIN consumptions c ON c.id = mv.consumption_id
    WHERE mv.kind = 'consume' AND c.status = 'completed' AND c.discount_saved > 0 AND mv.lot_id IN ${db([...owner.keys()])} GROUP BY mv.lot_id`;
  for (const r of rows) {
    const id = owner.get(r.lotId)!;
    out.set(id, (out.get(id) ?? 0) + r.saved);
  }
  return out;
}

/** 退款前先拦住：没结账的、储值付的押金没退的（退了款再撤销、再扣都会对不上） */
async function memberBlocked(db: Db, memberId: number): Promise<string | null> {
  const [m] = await db<{ mergedIntoNo: string | null; tags: string | null; tables: string | null; rooms: string | null; deposits: string | null }[]>`
    SELECT t.member_no AS merged_into_no,
      (SELECT string_agg(DISTINCT h.code, '、') FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.member_id = m.id AND v.status = 'open') AS tags,
      (SELECT string_agg(DISTINCT d.name, '、') FROM table_sessions s JOIN dining_tables d ON d.id = s.table_id WHERE s.member_id = m.id AND s.status = 'open') AS tables,
      (SELECT string_agg(DISTINCT r.room_no, '、') FROM room_stays s JOIN rooms r ON r.id = s.room_id JOIN visits v ON v.id = s.visit_id
       WHERE v.member_id = m.id AND s.status = 'open') AS rooms,
      (SELECT string_agg(d.deposit_no, '、') FROM tag_deposits d WHERE d.member_id = m.id AND d.consumption_id IS NOT NULL AND d.status = 'held') AS deposits
    FROM members m LEFT JOIN members t ON t.id = m.merged_into_id WHERE m.id = ${memberId}`;
  if (!m) throw notFound('会员不存在');
  if (m.mergedIntoNo) return `这位会员已合并到 ${m.mergedIntoNo}，余额已经转过去，请到那位会员那里退`;
  if (m.tags) return `这位会员还有没结账的手牌 ${m.tags}，先结账再退`;
  if (m.tables) return `这位会员还有没结账的桌台 ${m.tables}，先结账再退`;
  if (m.rooms) return `这位会员还有没退房的客房 ${m.rooms}，先退房结账再退`;
  if (m.deposits) return `这位会员有用储值付的押金没退（${m.deposits}），先退押金再退`;
  return null;
}

/**
 * 算这次怎么退（只读；入账时在会员锁里再算一遍）。
 * requestId：办理申请单时带上，只算那张申请锁住的那几批——提交以后新充的不算进来，它自己锁住的也不当成「正在审批」；
 * policy：照提交时存下的退款设置算，不带就用现在的
 */
export async function planLotRefund(
  db: Db,
  deps: Deps,
  memberId: number,
  o: { mode: LotRefundMode; reasonName: string },
  x: { at: Date; requestId?: number; policy?: LotRefundPolicy },
): Promise<LotRefundPlanDetail> {
  const settings = await loadSettings(db);
  const policy = x.policy ?? refundPolicyOf(settings);
  const reason = policy.reasons.find((r) => r.name === o.reasonName);
  if (!reason) throw unprocessable('REFUND_REASON_UNKNOWN', `退款原因「${o.reasonName}」已经不在退款设置里，请重新选`);
  const today = businessDateOf(x.at, deps.config.timezone, settings.businessDayStartHour);
  const all = await openLots(db, memberId, x.at);
  const storeId = currentStoreId();
  const mine = all.filter((l) => l.storeId === storeId && l.principal > 0 && (x.requestId === undefined ? !l.held : l.holdRequestId === x.requestId));
  const chains = await chainsOf(db, mine);
  const roots = await rootsOf(db, chains);
  const inWindow = mine.filter((l) => policy.clawbackDays !== null && roots.get(l.id)!.source === 'recharge' && daysBetween(roots.get(l.id)!.date, today) <= policy.clawbackDays);
  const discounts = await discountsOf(
    db,
    chains,
    inWindow.map((l) => l.id),
  );
  const amounts = lotRefundAmounts(
    mine.map((l) => ({ lotId: l.id, principalLeft: l.principal, bonusUsed: l.bonusUsed, bonusLeft: l.bonus, clawback: discounts.get(l.id) ?? 0 })),
    // 申请单锁住的就是要退的那几批，不再重新挑「最近一笔」
    x.requestId === undefined ? o.mode : 'all',
    reason.kind,
    policy,
  );
  const lots: LotRefundLot[] = amounts.map((a) => {
    const lot = mine.find((l) => l.id === a.lotId)!;
    const root = roots.get(a.lotId)!;
    return {
      ...a,
      rechargeId: root.source === 'recharge' ? root.id : null,
      docNo: root.docNo,
      date: root.date,
      paid: lot.startPrincipal,
      spent: lot.startPrincipal - lot.principal + lot.bonusUsed,
      principalLeft: lot.principal,
    };
  });
  const sum = (k: 'out' | 'converted' | 'clawback' | 'bonusVoid') => lots.reduce((s, l) => s + l[k], 0);
  const elsewhere = await elsewhereOf(db, all, storeId);
  const pendingRequest = all.some((l) => l.held && l.holdRequestId !== (x.requestId ?? null));
  const nothing = lots.length
    ? null
    : mine.length
      ? '本店充的储值，花掉的已经超过充的钱，没有可退的；余额可以继续花'
      : elsewhere.length
        ? otherStoreReason(0, elsewhere, formatYuan)
        : '这位会员没有可退的储值';
  const rechargeIds = lots.flatMap((l) => (l.rechargeId === null ? [] : [l.rechargeId]));
  const [coupons] =
    policy.coupons === 'void' && rechargeIds.length
      ? await db<{ n: number }[]>`SELECT count(*)::int AS n FROM coupons c JOIN coupon_issues i ON i.id = c.issue_id WHERE i.recharge_id IN ${db(rechargeIds)} AND c.status = 'available'`
      : [];
  return {
    mode: o.mode,
    reasonKind: reason.kind,
    reasonName: reason.name,
    bonusDeducted: policy.bonusUsed[reason.kind] === 'deduct',
    lots,
    lines: lots.map((l) => {
      const { lotId: _lot, ...root } = roots.get(l.lotId)!;
      return { ...root, amount: l.out, rechargedOn: root.source === 'recharge' ? root.date : null };
    }),
    out: sum('out'),
    converted: sum('converted'),
    clawback: sum('clawback'),
    bonusVoid: sum('bonusVoid'),
    blocked: (await memberBlocked(db, memberId)) ?? (pendingRequest ? '这位会员有正在审批的退储值申请，先办完或撤回那一张' : null) ?? nothing,
    left: all.reduce((s, l) => s + l.principal + l.bonus, 0) - sum('out') - sum('converted') - sum('bonusVoid'),
    coupons: coupons?.n ?? 0,
    elsewhere,
  };
}

async function elsewhereOf(db: Db, lots: readonly WalletLot[], storeId: number) {
  const sums = new Map<number, number>();
  for (const l of lots) if (l.storeId !== storeId && l.principal > 0) sums.set(l.storeId, (sums.get(l.storeId) ?? 0) + l.principal);
  if (!sums.size) return [];
  const stores = await db<{ id: number; name: string }[]>`SELECT id, name FROM stores WHERE id IN ${db([...sums.keys()])} ORDER BY id`;
  return stores.map((s) => ({ storeId: s.id, storeName: s.name, amount: sums.get(s.id)! }));
}

// ───────────────────────── 入账 ─────────────────────────

export interface LotRefundLineInput {
  source: RefundSource;
  id: number;
  method: PaymentMethod;
  amount: number;
  ref: string;
  route: RefundRoute;
}

/**
 * 出退储值单（在调用方的事务里；调用方已按「班次 → 会员一行」锁好，核对过授权或申请单）。返回退储值单 id。
 * transfer：公司账户转账（不能原路退的），每行记「其他」与银行流水号，不核对原收款方式，不记班次；不带就照原收款方式退，要带 lines
 */
export async function createLotRefundTx(
  tx: Tx,
  deps: Deps,
  o: {
    memberId: number;
    input: { mode: LotRefundMode; reasonName: string; note: string; expectedOut: number; clientKey: string; requestHash: string; lines?: LotRefundLineInput[]; transfer?: { ref: string } };
    approval: { approverId: number; approverName: string };
    requestId: number | null;
    policy?: LotRefundPolicy;
    shiftId: number | null;
    ctx: OpContext;
    at: Date;
  },
): Promise<number> {
  const { input, at, ctx, memberId } = o;
  const locked = await expireDueLots(tx, deps, await lockMember(tx, memberId), at);
  if (!locked.walletLotsAt) throw unprocessable('LOTS_NOT_ENABLED', '新的退款规则还没启用，请照原来的办法退储值');
  const plan = await planLotRefund(tx, deps, memberId, input, { at, requestId: o.requestId ?? undefined, policy: o.policy });
  if (plan.blocked) throw unprocessable('REFUND_NOT_AVAILABLE', plan.blocked);
  if (plan.out !== input.expectedOut) {
    throw conflict('REFUND_PLAN_CHANGED', `应退的钱现在是 ${formatYuan(plan.out)}（余额刚刚有变化），请重新核对`, { out: plan.out });
  }
  const lines = await linesOf(tx, plan, input);
  const settings = await loadSettings(tx);
  const date = businessDateOf(at, deps.config.timezone, settings.businessDayStartHour);
  const refundNo = await nextDocNo(tx, 'member_refund', 'TC', date);
  const reason = (input.note ? `${plan.reasonName}：${input.note}` : plan.reasonName).slice(0, 200);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO member_refunds (refund_no, member_id, principal, bonus, reason, operator_id, approved_by, shift_id, business_date, created_at, client_key, request_hash,
                                mode, reason_kind, reason_name, converted, clawback)
    VALUES (${refundNo}, ${memberId}, ${plan.out}, ${plan.bonusVoid}, ${reason}, ${ctx.actor.id}, ${o.approval.approverId}, ${o.shiftId}, ${date}, ${at}, ${input.clientKey},
            ${input.requestHash}, ${plan.mode}, ${plan.reasonKind}, ${plan.reasonName}, ${plan.converted}, ${plan.clawback})
    RETURNING id`;
  const refundId = row!.id;
  for (const l of lines) {
    await tx`
      INSERT INTO member_refund_lines (refund_id, source, recharge_id, opening_id, member_merge_id, wallet_lot_id, method, amount, ref, route)
      VALUES (${refundId}, ${l.source}, ${l.source === 'recharge' ? l.id : null}, ${l.source === 'opening' ? l.id : null}, ${l.source === 'merge' ? l.id : null},
              ${l.source === 'carry' ? l.id : null}, ${l.method}, ${l.amount}, ${l.ref}, ${l.route})`;
  }
  const entry = { docNo: refundNo, memberRefundId: refundId, businessDate: date, operatorId: ctx.actor.id, at };
  const paid = await applyBalance(tx, locked, { principal: -plan.out, bonus: -plan.bonusVoid }, { ...entry, entryType: 'refund' });
  if (plan.converted > 0) await applyBalance(tx, paid, { principal: -plan.converted, bonus: 0 }, { ...entry, entryType: 'refund_settle' });
  await refundWalletLots(tx, { memberId, refundId, lots: plan.lots, requestId: o.requestId, at });
  for (const l of [...plan.lots].sort((a, b) => a.lotId - b.lotId)) await takeForRefund(tx, { memberId, refundId, amount: l.bonusVoid, rechargeIds: [], at, walletLotId: l.lotId });
  const rechargeIds = plan.lots.flatMap((l) => (l.rechargeId === null ? [] : [l.rechargeId]));
  const coupons = plan.coupons > 0 ? await voidRechargeCoupons(tx, { rechargeIds, reason: `退储值 ${refundNo}`, staffId: ctx.actor.id, at, date }) : 0;
  const grade = await onRefundGrade(tx, { memberId, refundId, refundNo, today: date, staffId: ctx.actor.id });
  await writeAudit(tx, {
    staffId: ctx.actor.id,
    action: 'member_refund',
    targetType: 'member',
    targetId: memberId,
    detail: {
      docNo: refundNo,
      memberName: locked.name,
      principal: plan.out,
      bonus: plan.bonusVoid,
      converted: plan.converted,
      clawback: plan.clawback,
      mode: plan.mode,
      reason,
      approverId: o.approval.approverId,
      approverName: o.approval.approverName,
      lots: plan.lots.map((l) => ({ docNo: l.docNo, paid: l.paid, spent: l.spent, out: l.out, converted: l.converted, bonusVoid: l.bonusVoid })),
      lines: lines.map(({ source, id, method, amount, ref }) => ({ source, id, method, amount, ref })),
      ...(coupons ? { coupons } : {}),
      ...(o.requestId === null ? {} : { requestId: o.requestId }),
      ...(grade ? { grade } : {}),
    },
    ip: ctx.ip,
    businessDate: date,
  });
  return refundId;
}

/** 退回明细：转账的每行记「其他」；原路退的要与此刻算出来的逐行一致、方式不能换 */
async function linesOf(tx: Tx, plan: LotRefundPlan, input: { lines?: LotRefundLineInput[]; transfer?: { ref: string } }): Promise<LotRefundLineInput[]> {
  const { transfer, lines } = input;
  if (transfer) {
    if (transfer.ref.trim().length < 2) throw badRequest('请填银行流水号');
    return plan.lines.map((l) => ({ source: l.source, id: l.id, method: 'other', amount: l.amount, ref: transfer.ref.trim(), route: 'manual' }));
  }
  if (!lines?.length) throw badRequest('请核对退回的明细');
  await assertRefundLines(tx, plan.lines, lines);
  return lines;
}

// ───────────────────────── 当场授权退 ─────────────────────────

const LotRefundBody = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  mode: z.enum(LOT_REFUND_MODES, '请选择退最近一笔还是全部结清'),
  reasonName: z.string('请选择退款原因').trim().min(1, '请选择退款原因').max(40, '退款原因最多 40 个字'),
  note: z.string().trim().max(150, '说明最多 150 个字').default(''),
  /** 页面核对时看到的：退给客人的、转收入的、作废的赠金 */
  expectedOut: positiveCents('退的钱'),
  expectedConverted: cents('转收入'),
  expectedBonusVoid: cents('作废的赠金'),
  lines: z
    .array(
      z.object({
        source: z.enum(REFUND_SOURCES, '退的是哪一笔不正确，请刷新后重试'),
        id: z.number('退的是哪一笔不正确，请刷新后重试').int().positive(),
        method: z.enum(PAYMENT_METHODS, '请选择退款方式'),
        amount: positiveCents('退的金额'),
        ref: z.string().trim().max(64, '退款单号最多 64 字').default(''),
        route: z.enum(REFUND_ROUTES, '退款方式不正确，请刷新后重试').default('manual'),
      }),
    )
    .min(1, '请核对退回的明细')
    .max(60, '退回的明细最多 60 行'),
  refundShiftId: z.number('钱箱班次不正确').int().positive().nullish(),
  grantId: z.uuid('请先请店主或店总当场授权'),
});

/** 店主或店总当场授权的退储值；要走审批的（金额、不能原路退、开过发票）拒绝。同一编号重提返回原来那张 */
export async function createLotRefund(deps: Deps, memberId: number, raw: unknown, ctx: OpContext): Promise<{ refund: MemberRefundDetail; replayed: boolean }> {
  const { clientKey: key, grantId, ...input } = parse(LotRefundBody, raw);
  const hasCash = input.lines.some((l) => l.method === 'cash');
  const drawer = input.refundShiftId ?? undefined;
  if (drawer !== undefined && !hasCash) throw unprocessable('REFUND_SHIFT_NOT_CASH', '这次没有退现金，不用选钱箱；扫码、银行卡退的记到你当班的交班表');
  const requestHash = hashRequest({ memberId, lots: true, ...input });
  const replay = async (db: Db) => {
    const [p] = await db<{ id: number; requestHash: string }[]>`SELECT id, request_hash FROM member_refunds WHERE client_key = ${key}`;
    if (!p) return null;
    if (p.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔退储值，请刷新页面后重新办理');
    return p.id;
  };
  const seenShift = drawer === undefined ? await openShiftOf(deps.sql, ctx.actor.id) : null;
  try {
    const out = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await assertNotFenced(tx, key, 'member_refund', erpOpAbandoned);
      const prior = await replay(tx);
      if (prior !== null) return { id: prior, replayed: true };
      const shiftId = drawer === undefined ? await lockPaymentShift(tx, ctx.actor.id, seenShift) : await lockRefundShift(tx, drawer);
      const at = ctx.at ?? new Date();
      const locked = await expireDueLots(tx, deps, await lockMember(tx, memberId), at);
      if (!locked.walletLotsAt) throw unprocessable('LOTS_NOT_ENABLED', '新的退款规则还没启用，请照原来的办法退储值');
      const plan = await planLotRefund(tx, deps, memberId, input, { at });
      if (plan.blocked) throw unprocessable('REFUND_NOT_AVAILABLE', plan.blocked);
      if (plan.out !== input.expectedOut || plan.converted !== input.expectedConverted || plan.bonusVoid !== input.expectedBonusVoid) {
        throw conflict('REFUND_PLAN_CHANGED', `应退的钱现在是 ${formatYuan(plan.out)}（余额或退款设置刚刚有变化），请重新核对`, { out: plan.out });
      }
      const needs = await approvalNeeds(tx, deps, memberId, plan, at);
      if (needs.length) throw unprocessable('REFUND_NEEDS_APPROVAL', `这次要走审批：${needs.map((n) => n.text).join('；')}`, { needs });
      const approval = await consumeMemberRefundGrant(tx, { grantId, actor: ctx.actor, scope: { memberId, amount: plan.out }, usedRef: `member_refund:${key}`, otherApprover: true });
      const id = await createLotRefundTx(tx, deps, { memberId, input: { ...input, clientKey: key, requestHash }, approval, requestId: null, shiftId, ctx, at });
      return { id, replayed: false };
    });
    return { refund: await getMemberRefund(deps.sql, out.id), replayed: out.replayed };
  } catch (error) {
    if (isUniqueViolation(error, 'member_refunds_client_key_key')) {
      const id = await replay(deps.sql);
      if (id !== null) return { refund: await getMemberRefund(deps.sql, id), replayed: true };
    }
    throw error;
  }
}

// ───────────────────────── 接口 ─────────────────────────

const PreviewQuery = z.object({ mode: z.enum(LOT_REFUND_MODES).default('latest'), reasonName: z.string().trim().max(40).optional() });

/** 退储值页面打开时读的：没启用返回 enabled = false，页面照旧用老办法 */
export async function lotRefundPreview(deps: Deps, memberId: number, raw: unknown, at = new Date()): Promise<LotRefundPreview> {
  const q = parse(PreviewQuery, raw ?? {});
  const db = deps.sql;
  const settings = await loadSettings(db);
  const today = businessDateOf(at, deps.config.timezone, settings.businessDayStartHour);
  const [m] = await db<{ split: boolean }[]>`SELECT wallet_lots_at IS NOT NULL AS split FROM members WHERE id = ${memberId}`;
  if (!m) throw notFound('会员不存在');
  if (!m.split && !lotsEnabled(settings, today)) return { enabled: false };
  const { reasons } = refundPolicyOf(settings);
  const plan = await planLotRefund(db, deps, memberId, { mode: q.mode, reasonName: q.reasonName ?? reasons[0]!.name }, { at });
  const refunded = new Map(plan.lots.flatMap((l) => (l.rechargeId === null ? [] : [[l.rechargeId, l.out] as const])));
  return {
    enabled: true,
    plan,
    reasons,
    needs: plan.blocked ? [] : await approvalNeeds(db, deps, memberId, plan, at),
    grade: plan.blocked ? null : await previewRefundGrade(db, memberId, refunded, today),
    onlineRoute: await onlineRouteAvailable(db),
  };
}

export function registerLotRefundRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/members/:id/lot-refund-plan', { preHandler: guard('member.refund') }, async (req) => lotRefundPreview(deps, parse(idParam, req.params).id, req.query));
  app.post('/api/members/:id/lot-refunds', { preHandler: guard('member.refund') }, async (req) => createLotRefund(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
}
