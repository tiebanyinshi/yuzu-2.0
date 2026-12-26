// 储值按每笔充值分开扣：批的读写（docs/WALLET_LOTS.md 第 2–4 节，迁移 1127）。算法在 @shared/wallet-lots，这里只管库。
//
//   · 店主在后台填了启用日期、到了那个营业日才分批；某位会员分好批（members.wallet_lots_at）以后一直按批走，
//     不再看日期——各店的营业日切换时间可以不同，只看日期会出现一家按批、一家按总额；
//   · 写余额的地方都在会员一行的锁里：先 readyLots（没分的当场分），记账以后同一事务里写批与变动；
//   · 赠金余额只在 bonus_lots.remaining，wallet_lot_id 指到它属于哪一批，这里不另存；
//   · 漏写一处也记不进去：提交时数据库核对「余额 = 各批之和」（触发器 members_wallet_lots_balance），对不上整笔回滚。
// 加锁：会员一行 → 储值批次（id 升序）→ 赠金批次。

import { businessDateOf } from '@shared/business-date';
import { formatYuan } from '@shared/money';
import { CARRY_AT, planLots, planRefill, type LotBalance, type LotPart, type LotSourceRow, type PlannedLot, type WalletLotSource } from '@shared/wallet-lots';
import type { Db, Tx } from '../db';
import type { Deps } from '../lib/context';
import { AppError, conflict } from '../lib/errors';
import { DEFAULT_STORE_ID } from '../lib/store-context';
import { eachIsolated } from '../lib/throttle';
import { loadSettings, type StoreSettings } from './settings';
import { lockMember, type LockedMember } from './wallet-core';

const mismatch = () => new AppError(500, 'WALLET_LOTS_MISMATCH', '储值批次与余额不一致，已阻止本次记账，请联系维护人员核对');
const refundedError = (what: string) => conflict('LOT_REFUNDED', `${what}：这笔消费花的那次充值已经退过款，撤销会让退款金额对不上；请先按实际情况处理`);
const heldError = (what: string) => conflict('LOT_HELD', `${what}：这位会员有储值正在办退款、锁着；先办完或撤回那张退款申请`);

/** 这个营业日起按批扣款了没有（设置「新扣款与退款规则的启用日期」，空 = 没启用） */
export const lotsEnabled = (settings: Pick<StoreSettings, 'walletLotsFrom'>, businessDate: string): boolean => settings.walletLotsFrom !== null && businessDate >= settings.walletLotsFrom;

// ───────────────────────── 读 ─────────────────────────

/** 一批与它此刻的余额 */
export interface WalletLot extends LotBalance {
  memberId: number;
  storeId: number;
  source: WalletLotSource;
  rechargeId: number | null;
  openingId: number | null;
  memberMergeId: number | null;
  originLotId: number | null;
  /** 起始本金 */
  startPrincipal: number;
  /** 启用以后花在这一批上的赠金 */
  bonusUsed: number;
  /** 时间都是 ISO 文字（db.ts 统一转的） */
  occurredAt: string;
  refundedAt: string | null;
  holdRequestId: number | null;
}

type LotRow = Omit<WalletLot, 'held'>;
const toLot = (r: LotRow): WalletLot => ({ ...r, held: r.holdRequestId !== null });

/** 赠金只算没到期的（到期的记账前先作废）；onlyOpen 只要还有余额的 */
async function readLots(db: Db, memberId: number, at: Date, onlyOpen: boolean): Promise<WalletLot[]> {
  const rows = await db<LotRow[]>`
    SELECT * FROM (
      SELECT l.id, l.member_id, l.store_id, l.source, l.recharge_id, l.opening_id, l.member_merge_id, l.origin_lot_id,
             l.principal AS start_principal, l.principal_left AS principal, l.bonus_used, l.occurred_at, l.refunded_at, l.hold_request_id,
             coalesce((SELECT sum(b.remaining) FROM bonus_lots b
                       WHERE b.wallet_lot_id = l.id AND b.remaining > 0 AND (b.expires_at IS NULL OR b.expires_at > ${at})), 0)::bigint AS bonus
      FROM wallet_lots l WHERE l.member_id = ${memberId}
    ) x ${onlyOpen ? db`WHERE principal + bonus > 0` : db``}
    ORDER BY occurred_at, id`;
  return rows.map(toLot);
}

interface SplitInput {
  sources: LotSourceRow[];
  bonusLots: { id: number; rechargeId: number | null; openingId: number | null; memberMergeId: number | null; remaining: number }[];
  principal: number;
  homeStoreId: number;
}

/** 分批要的底数：进过钱的各笔、赠金批次、本金余额、开卡店（第一笔充值的门店，与门店结算一致） */
async function splitInput(db: Db, memberId: number): Promise<SplitInput> {
  const sources = await db<LotSourceRow[]>`
    SELECT 'recharge' AS source, r.id, r.store_id, r.created_at AS at, r.paid_amount AS amount,
           coalesce((SELECT sum(l.amount) FROM member_refund_lines l WHERE l.recharge_id = r.id), 0)::bigint AS refunded
    FROM recharges r WHERE r.member_id = ${memberId}
    UNION ALL
    SELECT 'opening', b.id, i.store_id, i.created_at, b.principal,
           coalesce((SELECT sum(l.amount) FROM member_refund_lines l WHERE l.opening_id = b.id), 0)::bigint
    FROM opening_balances b JOIN opening_imports i ON i.id = b.import_id
    WHERE b.member_id = ${memberId} AND b.status = 'active' AND b.principal + b.bonus > 0
    UNION ALL
    SELECT 'merge', g.id, g.store_id, g.created_at, g.principal,
           coalesce((SELECT sum(l.amount) FROM member_refund_lines l WHERE l.member_merge_id = g.id), 0)::bigint
    FROM member_merges g WHERE g.target_id = ${memberId} AND g.principal + g.bonus > 0`;
  const bonusLots = await db<SplitInput['bonusLots']>`
    SELECT id, recharge_id, opening_id, member_merge_id, remaining FROM bonus_lots WHERE member_id = ${memberId} ORDER BY id`;
  const [m] = await db<{ principal: number; homeStoreId: number | null }[]>`
    SELECT m.principal_balance AS principal, (SELECT r.store_id FROM recharges r WHERE r.member_id = m.id ORDER BY r.id LIMIT 1) AS home_store_id
    FROM members m WHERE m.id = ${memberId}`;
  return {
    sources,
    bonusLots,
    principal: m?.principal ?? 0,
    homeStoreId: m?.homeStoreId ?? DEFAULT_STORE_ID,
  };
}

const planOf = (i: SplitInput): PlannedLot[] => planLots(i.sources, i.principal, i.bonusLots, i.homeStoreId);

/** 还没分批的会员现算（不写库）：编号是负数 */
async function virtualLots(db: Db, memberId: number, at: Date, onlyOpen: boolean): Promise<WalletLot[]> {
  const input = await splitInput(db, memberId);
  const due = new Set((await db<{ id: number }[]>`SELECT id FROM bonus_lots WHERE member_id = ${memberId} AND remaining > 0 AND expires_at <= ${at}`).map((r) => r.id));
  const live = { ...input, bonusLots: input.bonusLots.map((b) => (due.has(b.id) ? { ...b, remaining: 0 } : b)) };
  return planOf(live)
    .map((p, i) => ({
      id: -(i + 1),
      memberId,
      storeId: p.storeId,
      source: p.source,
      rechargeId: p.source === 'recharge' ? p.sourceId : null,
      openingId: p.source === 'opening' ? p.sourceId : null,
      memberMergeId: p.source === 'merge' ? p.sourceId : null,
      originLotId: null,
      startPrincipal: p.principal,
      principal: p.principalLeft,
      bonus: p.bonus,
      bonusUsed: 0,
      occurredAt: p.occurredAt,
      refundedAt: null,
      holdRequestId: null,
      held: false,
    }))
    .filter((l) => !onlyOpen || l.principal + l.bonus > 0);
}

async function lotsAt(db: Db, memberId: number): Promise<string | null> {
  const [m] = await db<{ walletLotsAt: string | null }[]>`SELECT wallet_lots_at FROM members WHERE id = ${memberId}`;
  return m?.walletLotsAt ?? null;
}

/** 这位会员还有余额的各批，先充的在前（含锁着的，held）。还没分批的现算一份，不写库 */
export async function openLots(db: Db, memberId: number, at: Date = new Date()): Promise<WalletLot[]> {
  return (await lotsAt(db, memberId)) ? readLots(db, memberId, at, true) : virtualLots(db, memberId, at, true);
}

/** 给页面的：只带扣款预览要用的 */
export const lotBalances = (lots: readonly LotBalance[]): LotBalance[] => lots.map((l) => ({ id: l.id, principal: l.principal, bonus: l.bonus, ...(l.held ? { held: true } : {}) }));

/**
 * 会员资料带的各批余额（页面预览用）；没启用、这位也没分批时返回 null，页面照旧按总额算。
 * reversing：结账时会先撤销的储值消费（押着的储值押金先退回原卡再扣）——按撤销以后的给
 */
export async function previewLots(db: Db, timezone: string, memberId: number, at: Date = new Date(), reversing: readonly number[] = []): Promise<LotBalance[] | null> {
  const s = await loadSettings(db);
  // 启用日期没填的，不会有会员分过批（填了到日子就不能清空），不用再查
  if (s.walletLotsFrom === null) return null;
  const split = await lotsAt(db, memberId);
  if (!split && !lotsEnabled(s, businessDateOf(at, timezone, s.businessDayStartHour))) return null;
  const mine = reversing.length ? await db<{ id: number }[]>`SELECT id FROM consumptions WHERE id IN ${db([...reversing])} AND member_id = ${memberId} AND status = 'completed' ORDER BY id` : [];
  if (mine.length === 0) return lotBalances(await openLots(db, memberId, at));
  let lots = split ? await readLots(db, memberId, at, false) : await virtualLots(db, memberId, at, false);
  // 已经补回去的旧消费（库里还没写）：接着算下一笔时不能再占同一段空位
  const filled = new Map<number, number>();
  for (const { id } of mine) {
    const back = await planReversal(db, memberId, lots, id, at, filled);
    if (back.blocked) continue;
    const by = new Map(back.parts.map((p) => [p.lotId, p]));
    lots = lots.map((l) => {
      const p = by.get(l.id);
      return p ? { ...l, principal: l.principal + p.principal, bonus: l.bonus + p.liveBonus } : l;
    });
    if (back.kind === 'refill') for (const p of back.parts) filled.set(p.lotId, (filled.get(p.lotId) ?? 0) + p.principal);
    const extra = by.get(0);
    if (extra && !lots.some((l) => l.id === 0)) lots = [{ ...EMPTY_CARRY, memberId, principal: extra.principal, bonus: extra.liveBonus }, ...lots];
  }
  return lotBalances(lots.filter((l) => l.principal + l.bonus > 0));
}

const EMPTY_CARRY: WalletLot = {
  id: 0,
  memberId: 0,
  storeId: DEFAULT_STORE_ID,
  source: 'carry',
  rechargeId: null,
  openingId: null,
  memberMergeId: null,
  originLotId: null,
  startPrincipal: 0,
  principal: 0,
  bonus: 0,
  bonusUsed: 0,
  occurredAt: CARRY_AT,
  refundedAt: null,
  holdRequestId: null,
  held: false,
};

// ───────────────────────── 分批 ─────────────────────────

/** 确认这位会员分好批了，没分的当场分（调用方已锁会员一行）。只把余额分开放，余额一分不变 */
export async function ensureLots(tx: Tx, member: LockedMember, at: Date): Promise<LockedMember> {
  if (member.walletLotsAt) return member;
  const input = await splitInput(tx, member.id);
  if (input.principal !== member.principalBalance || input.bonusLots.reduce((s, b) => s + b.remaining, 0) !== member.bonusBalance) throw mismatch();
  for (const p of planOf(input)) {
    const [lot] = await tx<{ id: number }[]>`
      INSERT INTO wallet_lots (member_id, store_id, source, recharge_id, opening_id, member_merge_id, principal, principal_left, occurred_at, created_at)
      VALUES (${member.id}, ${p.storeId}, ${p.source}, ${p.source === 'recharge' ? p.sourceId : null}, ${p.source === 'opening' ? p.sourceId : null},
              ${p.source === 'merge' ? p.sourceId : null}, ${p.principal}, ${p.principalLeft}, ${p.occurredAt}, ${at})
      RETURNING id`;
    await tx`INSERT INTO wallet_lot_moves (lot_id, kind, principal_delta, bonus_delta, created_at) VALUES (${lot!.id}, 'open', ${p.principalLeft}, ${p.bonus}, ${at})`;
    if (p.bonusLotIds.length) await tx`UPDATE bonus_lots SET wallet_lot_id = ${lot!.id} WHERE id IN ${tx(p.bonusLotIds)}`;
  }
  await tx`UPDATE members SET wallet_lots_at = ${at} WHERE id = ${member.id}`;
  return { ...member, walletLotsAt: at.toISOString() };
}

/** 记账前（会员一行已锁）：到了启用日、还没分批的当场分；没启用的原样返回 */
export async function readyLots(tx: Tx, deps: Deps, member: LockedMember, at: Date): Promise<LockedMember> {
  if (member.walletLotsAt) return member;
  const s = await loadSettings(tx);
  return lotsEnabled(s, businessDateOf(at, deps.config.timezone, s.businessDayStartHour)) ? ensureLots(tx, member, at) : member;
}

/** 每分钟任务：启用以后把还没分批的会员分完，一位一个事务；返回这一次分了几位 */
export async function sweepWalletLots(deps: Deps, at: Date = new Date(), limit = 500): Promise<number> {
  const s = await loadSettings(deps.sql);
  if (!lotsEnabled(s, businessDateOf(at, deps.config.timezone, s.businessDayStartHour))) return 0;
  const due = await deps.sql<{ id: number }[]>`SELECT id FROM members WHERE wallet_lots_at IS NULL ORDER BY id LIMIT ${limit}`;
  let done = 0;
  await eachIsolated(
    due,
    async ({ id }) => {
      await deps.sql.begin(async (tx) => {
        await tx.unsafe("SET LOCAL lock_timeout = '5s'");
        const member = await lockMember(tx, id);
        if (member.walletLotsAt) return;
        await ensureLots(tx, member, at);
        done += 1;
      });
    },
    ({ id }) => `会员 ${id}`,
  );
  return done;
}

// ───────────────────────── 写：进来的 ─────────────────────────

/** 充值、期初：新建一批，返回编号（没分批的会员返回 null）。赠金批次由调用方建、带上这个编号 */
export async function addWalletLot(tx: Tx, member: LockedMember, o: { principal: number; bonus: number; at: Date } & ({ rechargeId: number } | { openingId: number })): Promise<number | null> {
  if (!member.walletLotsAt) return null;
  const kind = 'rechargeId' in o ? 'recharge' : 'opening';
  const [lot] = await tx<{ id: number }[]>`
    INSERT INTO wallet_lots (member_id, source, recharge_id, opening_id, principal, principal_left, occurred_at, created_at)
    VALUES (${member.id}, ${kind}, ${'rechargeId' in o ? o.rechargeId : null}, ${'openingId' in o ? o.openingId : null}, ${o.principal}, ${o.principal}, ${o.at}, ${o.at})
    RETURNING id`;
  await tx`INSERT INTO wallet_lot_moves (lot_id, kind, principal_delta, bonus_delta, created_at) VALUES (${lot!.id}, ${kind}, ${o.principal}, ${o.bonus}, ${o.at})`;
  return lot!.id;
}

/** 期初作废：这一批清零（期初之后没有别的余额变动，一定原封未动）。赠金批次由调用方清零 */
export async function voidOpeningLot(tx: Tx, member: LockedMember, o: { openingId: number; principal: number; bonus: number; at: Date }) {
  if (!member.walletLotsAt) return;
  const [lot] = await tx<{ id: number; principalLeft: number; holdRequestId: number | null }[]>`
    SELECT id, principal_left, hold_request_id FROM wallet_lots WHERE opening_id = ${o.openingId} FOR UPDATE`;
  if (!lot || lot.principalLeft !== o.principal) throw mismatch();
  if (lot.holdRequestId !== null) throw heldError('期初不能作废');
  await tx`UPDATE wallet_lots SET principal_left = 0 WHERE id = ${lot.id}`;
  await tx`INSERT INTO wallet_lot_moves (lot_id, kind, principal_delta, bonus_delta, created_at) VALUES (${lot.id}, 'opening_void', ${-o.principal}, ${-o.bonus}, ${o.at})`;
}

// ───────────────────────── 写：消费与撤销 ─────────────────────────

const byId = <T extends { lotId: number }>(parts: readonly T[]) => [...parts].sort((a, b) => a.lotId - b.lotId);

async function lockLots(tx: Tx, ids: readonly number[]) {
  if (ids.length === 0) return [];
  return tx<{ id: number; memberId: number; refundedAt: string | null; holdRequestId: number | null }[]>`
    SELECT id, member_id, refunded_at, hold_request_id FROM wallet_lots WHERE id IN ${tx([...ids])} ORDER BY id FOR UPDATE`;
}

/** 消费：各批减本金、记花掉的赠金与变动（赠金批次由 bonus.ts 按批扣） */
export async function takeFromWalletLots(tx: Tx, o: { memberId: number; consumptionId: number; parts: readonly LotPart[]; at: Date }) {
  const parts = byId(o.parts);
  const locked = await lockLots(
    tx,
    parts.map((p) => p.lotId),
  );
  if (locked.length !== parts.length || locked.some((l) => l.memberId !== o.memberId || l.holdRequestId !== null)) throw mismatch();
  for (const p of parts) {
    await tx`UPDATE wallet_lots SET principal_left = principal_left - ${p.principal}, bonus_used = bonus_used + ${p.bonus} WHERE id = ${p.lotId}`;
    await tx`
      INSERT INTO wallet_lot_moves (lot_id, kind, principal_delta, bonus_delta, bonus_used_delta, consumption_id, created_at)
      VALUES (${p.lotId}, 'consume', ${-p.principal}, ${-p.bonus}, ${p.bonus}, ${o.consumptionId}, ${o.at})`;
  }
}

/** 撤销一笔消费，各批补回多少。lotId 0 = 归 carry、那位会员还没有 carry */
interface ReversalPlan {
  kind: 'reversal' | 'refill';
  /** liveBonus：补回以后没到期、还能花的赠金（回到已到期批次的随即作废） */
  parts: { lotId: number; principal: number; bonus: number; liveBonus: number }[];
  blocked: 'refunded' | 'held' | null;
}

/**
 * 撤销怎么回（只读）：启用以后的消费原样回到原来的批；启用以前的没有分批记录，本金从最近一批起往前补，补不下的进 carry，
 * 赠金回原来的赠金批次所属的批。退过款的批、锁着的批不能回
 */
async function planReversal(db: Db, memberId: number, lots: readonly WalletLot[], consumptionId: number, at: Date, filled: ReadonlyMap<number, number> = new Map()): Promise<ReversalPlan> {
  const byLot = new Map(lots.map((l) => [l.id, l]));
  const [c] = await db<{ principal: number; bonus: number }[]>`SELECT principal_amount AS principal, bonus_amount AS bonus FROM consumptions WHERE id = ${consumptionId}`;
  if (!c) throw mismatch();
  const bonusMoves = await db<{ walletLotId: number | null; rechargeId: number | null; openingId: number | null; memberMergeId: number | null; amount: number; live: boolean }[]>`
    SELECT b.wallet_lot_id, b.recharge_id, b.opening_id, b.member_merge_id, -m.amount AS amount, (b.expires_at IS NULL OR b.expires_at > ${at}) AS live
    FROM bonus_lot_moves m JOIN bonus_lots b ON b.id = m.lot_id WHERE m.consumption_id = ${consumptionId} AND m.kind = 'consume'`;
  const carryId = lots.find((l) => l.source === 'carry')?.id ?? 0;
  const lotOfBonus = (b: (typeof bonusMoves)[number]) =>
    b.walletLotId ??
    lots.find(
      (l) =>
        l.originLotId === null &&
        ((b.rechargeId !== null && l.rechargeId === b.rechargeId) || (b.openingId !== null && l.openingId === b.openingId) || (b.memberMergeId !== null && l.memberMergeId === b.memberMergeId)),
    )?.id ??
    carryId;
  const parts = new Map<number, ReversalPlan['parts'][number]>();
  const part = (lotId: number) => {
    const p = parts.get(lotId) ?? { lotId, principal: 0, bonus: 0, liveBonus: 0 };
    parts.set(lotId, p);
    return p;
  };
  const moves = await db<{ lotId: number; principal: number; createdAt: string }[]>`
    SELECT lot_id, -principal_delta AS principal, created_at FROM wallet_lot_moves WHERE consumption_id = ${consumptionId} AND kind = 'consume'`;
  const kind = moves.length ? 'reversal' : 'refill';
  if (moves.length) {
    for (const m of moves) part(m.lotId).principal += m.principal;
  } else {
    if (lots.some((l) => l.refundedAt !== null)) return { kind, parts: [], blocked: 'refunded' };
    const refill = planRefill(await refillRooms(db, memberId, lots, filled), c.principal);
    if (refill.blocked !== null) return { kind, parts: [], blocked: 'held' };
    for (const p of refill.parts) part(p.lotId).principal += p.principal;
    if (refill.overflow > 0) part(carryId).principal += refill.overflow;
  }
  for (const b of bonusMoves) {
    const p = part(lotOfBonus(b));
    p.bonus += b.amount;
    if (b.live) p.liveBonus += b.amount;
  }
  // 赠金批次上线以前（012）的消费没有批次记录：恢复成一个长期有效的赠金批次，归 carry
  if (bonusMoves.length === 0 && c.bonus > 0) {
    const p = part(carryId);
    p.bonus += c.bonus;
    p.liveBonus += c.bonus;
  }
  const touched = [...parts.keys()].flatMap((id) => (id === 0 ? [] : [byLot.get(id)]));
  if (touched.some((l) => !l)) throw mismatch();
  // 退款时把赠金留下的（退款设置「保留」），之后还能花这一批的赠金：退款以后才发生的消费照常能撤销
  const spentAt = moves[0]?.createdAt;
  const blocked = touched.some((l) => l!.refundedAt !== null && (!spentAt || spentAt <= l!.refundedAt)) ? 'refunded' : touched.some((l) => l!.held) ? 'held' : null;
  return { kind, parts: [...parts.values()].filter((p) => p.principal + p.bonus > 0), blocked };
}

/**
 * 每一批还有多少「启用以前花掉、没补回」的本金：起始本金 − 分批时接过来的 − 已经补回的。
 * 不能用「起始 − 剩余」：启用以后花掉的还可能各自撤销回来，占了它们的位置就会超过起始本金。合并搬来的不补（来源会员的旧消费不能撤销）
 */
async function refillRooms(db: Db, memberId: number, lots: readonly WalletLot[], filled: ReadonlyMap<number, number>) {
  const ids = lots.filter((l) => l.source !== 'carry' && l.originLotId === null).map((l) => l.id);
  const opened = ids.some((id) => id > 0)
    ? await db<{ lotId: number; base: number }[]>`
        SELECT m.lot_id, sum(m.principal_delta)::bigint AS base FROM wallet_lot_moves m JOIN wallet_lots l ON l.id = m.lot_id
        WHERE l.member_id = ${memberId} AND m.kind IN ('open', 'refill', 'recharge', 'opening') GROUP BY m.lot_id`
    : [];
  const base = new Map(opened.map((o) => [o.lotId, o.base]));
  return lots
    .filter((l) => ids.includes(l.id))
    .map((l) => {
      const taken = base.get(l.id);
      return { id: l.id, room: l.startPrincipal - (taken === undefined ? l.principal : taken + (filled.get(l.id) ?? 0)), held: l.held };
    });
}

/** 撤销消费：先核对能不能回（退过款的、锁着的拒绝），再各批补回。返回赠金要归哪一批（没有批次记录的旧消费恢复用） */
export async function restoreWalletLots(tx: Tx, member: LockedMember, o: { consumptionId: number; reversalId: number; at: Date }): Promise<{ carryLotId: number | null }> {
  if (!member.walletLotsAt) return { carryLotId: null };
  const lots = await readLots(tx, member.id, o.at, false);
  const plan = await planReversal(tx, member.id, lots, o.consumptionId, o.at);
  if (plan.blocked === 'refunded') throw refundedError('不能撤销');
  if (plan.blocked === 'held') throw heldError('不能撤销');
  const carry = lots.find((l) => l.source === 'carry')?.id ?? (plan.parts.some((p) => p.lotId === 0) ? await newCarry(tx, member.id, o.at) : null);
  const parts = byId(plan.parts.map((p) => (p.lotId === 0 ? { ...p, lotId: carry! } : p)));
  await lockLots(
    tx,
    parts.map((p) => p.lotId),
  );
  for (const p of parts) {
    const used = plan.kind === 'reversal' ? p.bonus : 0;
    // 旧消费补到 carry 的：起始本金跟着加
    const grow = plan.kind === 'refill' && p.lotId === carry ? p.principal : 0;
    await tx`
      UPDATE wallet_lots SET principal = principal + ${grow}, principal_left = principal_left + ${p.principal}, bonus_used = bonus_used - ${used} WHERE id = ${p.lotId}`;
    await tx`
      INSERT INTO wallet_lot_moves (lot_id, kind, principal_delta, bonus_delta, bonus_used_delta, consumption_id, reversal_id, created_at)
      VALUES (${p.lotId}, ${plan.kind}, ${p.principal}, ${p.bonus}, ${-used}, ${o.consumptionId}, ${o.reversalId}, ${o.at})`;
  }
  return { carryLotId: carry };
}

async function newCarry(tx: Tx, memberId: number, at: Date): Promise<number> {
  const { homeStoreId } = await splitInput(tx, memberId);
  const [lot] = await tx<{ id: number }[]>`
    INSERT INTO wallet_lots (member_id, store_id, source, principal, principal_left, occurred_at, created_at)
    VALUES (${memberId}, ${homeStoreId}, 'carry', 0, 0, ${CARRY_AT}, ${at}) RETURNING id`;
  return lot!.id;
}

// ───────────────────────── 写：到期、合并 ─────────────────────────

/** 赠金到期作废：按批记变动（不算花掉的） */
export async function expireWalletLots(tx: Tx, member: LockedMember, o: { expiryId: number; lots: readonly { walletLotId: number | null; amount: number }[]; at: Date }) {
  if (!member.walletLotsAt) return;
  const sums = new Map<number, number>();
  for (const l of o.lots) {
    if (l.walletLotId === null) throw mismatch();
    sums.set(l.walletLotId, (sums.get(l.walletLotId) ?? 0) + l.amount);
  }
  for (const [lotId, amount] of [...sums].sort((a, b) => a[0] - b[0])) {
    await tx`INSERT INTO wallet_lot_moves (lot_id, kind, principal_delta, bonus_delta, expiry_id, created_at) VALUES (${lotId}, 'expire', 0, ${-amount}, ${o.expiryId}, ${o.at})`;
  }
}

/**
 * 合并：来源会员还有余额的每一批搬成目标会员的一批，保留收款门店、先后与花掉的赠金。返回「来源的批 → 目标的批」，赠金批次照它搬。
 * 来源有锁着的批时不能合并
 */
export async function mergeWalletLots(tx: Tx, source: LockedMember, target: LockedMember, o: { mergeId: number; at: Date }): Promise<ReadonlyMap<number, number> | null> {
  if (!source.walletLotsAt && !target.walletLotsAt) return null;
  if (!source.walletLotsAt || !target.walletLotsAt) throw mismatch();
  const lots = await readLots(tx, source.id, o.at, true);
  if (lots.some((l) => l.held)) throw heldError('不能合并');
  await lockLots(
    tx,
    lots.map((l) => l.id),
  );
  const map = new Map<number, number>();
  for (const l of lots) {
    const [n] = await tx<{ id: number }[]>`
      INSERT INTO wallet_lots (member_id, store_id, source, member_merge_id, origin_lot_id, principal, principal_left, bonus_used, occurred_at, created_at)
      VALUES (${target.id}, ${l.storeId}, 'merge', ${o.mergeId}, ${l.id}, ${l.startPrincipal}, ${l.principal}, ${l.bonusUsed}, ${l.occurredAt}, ${o.at}) RETURNING id`;
    await tx`UPDATE wallet_lots SET principal_left = 0, bonus_used = 0 WHERE id = ${l.id}`;
    await tx`
      INSERT INTO wallet_lot_moves (lot_id, kind, principal_delta, bonus_delta, bonus_used_delta, member_merge_id, created_at)
      VALUES (${l.id}, 'merge_out', ${-l.principal}, ${-l.bonus}, ${-l.bonusUsed}, ${o.mergeId}, ${o.at}),
             (${n!.id}, 'merge_in', ${l.principal}, ${l.bonus}, ${l.bonusUsed}, ${o.mergeId}, ${o.at})`;
    map.set(l.id, n!.id);
  }
  return map;
}

// ───────────────────────── 写：退款 ─────────────────────────

/** 退掉这几批：剩余本金清零（退给客人的记 refund、转收入的记 settle），记下退过款。赠金批次由调用方按批扣 */
export async function refundWalletLots(
  tx: Tx,
  o: { memberId: number; refundId: number; requestId: number | null; lots: readonly { lotId: number; out: number; converted: number; bonusVoid: number }[]; at: Date },
) {
  const lots = byId(o.lots);
  const locked = await lockLots(
    tx,
    lots.map((l) => l.lotId),
  );
  if (locked.length !== lots.length || locked.some((l) => l.memberId !== o.memberId || l.holdRequestId !== o.requestId)) throw mismatch();
  for (const l of lots) {
    await tx`UPDATE wallet_lots SET principal_left = principal_left - ${l.out + l.converted}, refunded_at = ${o.at} WHERE id = ${l.lotId}`;
    await tx`
      INSERT INTO wallet_lot_moves (lot_id, kind, principal_delta, bonus_delta, member_refund_id, created_at)
      VALUES (${l.lotId}, 'refund', ${-l.out}, ${-l.bonusVoid}, ${o.refundId}, ${o.at})`;
    if (l.converted > 0) {
      await tx`
        INSERT INTO wallet_lot_moves (lot_id, kind, principal_delta, bonus_delta, member_refund_id, created_at)
        VALUES (${l.lotId}, 'settle', ${-l.converted}, 0, ${o.refundId}, ${o.at})`;
    }
  }
}

/** 一张退储值单退了哪几笔：充了多少、花了多少（按退款那一刻算）、退多少；合并搬来的写最初那一笔的单号 */
export async function refundedLotsOf(db: Db, refundId: number) {
  return db<{ docNo: string; date: string; paid: number; spent: number; out: number; converted: number; bonusVoid: number }[]>`
    WITH RECURSIVE mv AS (
      SELECT lot_id, min(id) AS first_id, -sum(principal_delta) FILTER (WHERE kind = 'refund') AS paid_out, coalesce(-sum(principal_delta) FILTER (WHERE kind = 'settle'), 0) AS converted,
             -sum(bonus_delta) AS bonus_void
      FROM wallet_lot_moves WHERE member_refund_id = ${refundId} GROUP BY lot_id
    ), up AS (
      SELECT l.id AS lot_id, l.id, l.origin_lot_id FROM wallet_lots l JOIN mv ON mv.lot_id = l.id
      UNION ALL
      SELECT up.lot_id, w.id, w.origin_lot_id FROM up JOIN wallet_lots w ON w.id = up.origin_lot_id
    )
    SELECT coalesce(rc.doc_no, ob.doc_no, mg.merge_no, '更早的余额') AS doc_no,
           coalesce(to_char(coalesce(rc.business_date, oi.business_date, mg.business_date), 'YYYY-MM-DD'), '') AS date,
           l.principal AS paid,
           (l.principal - mv.paid_out - mv.converted
             + (SELECT coalesce(sum(u.bonus_used_delta), 0) FROM wallet_lot_moves u WHERE u.lot_id = l.id AND u.id < mv.first_id))::bigint AS spent,
           mv.paid_out::bigint AS out, mv.converted::bigint AS converted, mv.bonus_void::bigint AS bonus_void
    FROM mv JOIN wallet_lots l ON l.id = mv.lot_id
    JOIN up ON up.lot_id = l.id AND up.origin_lot_id IS NULL JOIN wallet_lots root ON root.id = up.id
    LEFT JOIN recharges rc ON rc.id = root.recharge_id
    LEFT JOIN opening_balances ob ON ob.id = root.opening_id LEFT JOIN opening_imports oi ON oi.id = ob.import_id
    LEFT JOIN member_merges mg ON mg.id = root.member_merge_id
    ORDER BY l.occurred_at, l.id`;
}

// ───────────────────────── 退款审批锁批 ─────────────────────────

/** 退款申请锁住这几批（调用方已锁会员一行）：不能消费、不能撤销回来、不能合并。已被别的申请锁住、退过款的拒绝 */
export async function holdLots(tx: Tx, lotIds: readonly number[], requestId: number): Promise<void> {
  const ids = [...new Set(lotIds)];
  const locked = await lockLots(tx, ids);
  if (locked.length !== ids.length || new Set(locked.map((l) => l.memberId)).size > 1) throw mismatch();
  if (locked.some((l) => l.holdRequestId !== null && l.holdRequestId !== requestId)) throw heldError('不能再提交');
  if (locked.some((l) => l.refundedAt !== null)) throw conflict('LOT_REFUNDED', '这笔充值已经退过款，不能再退');
  if (ids.length) await tx`UPDATE wallet_lots SET hold_request_id = ${requestId} WHERE id IN ${tx(ids)}`;
}

/** 申请驳回、撤回或办完：解开这张申请锁住的批 */
export async function releaseLots(tx: Tx, requestId: number): Promise<void> {
  const locked = await tx<{ id: number }[]>`SELECT id FROM wallet_lots WHERE hold_request_id = ${requestId} ORDER BY id FOR UPDATE`;
  if (locked.length) await tx`UPDATE wallet_lots SET hold_request_id = NULL WHERE id IN ${tx(locked.map((l) => l.id))}`;
}

// ───────────────────────── 自检 ─────────────────────────

/** 储值批次的自检（2 项）：分好批的会员余额 = 各批之和、有剩余的赠金都挂到批；每一批 = 各笔变动之和 */
export async function walletLotChecks(db: Db): Promise<{ label: string; ok: boolean; detail: string }[]> {
  const [a] = await db<{ n: number; bad: number; principal: number }[]>`
    SELECT count(*)::int AS n, coalesce(sum(m.principal_balance), 0)::bigint AS principal,
           count(*) FILTER (WHERE m.principal_balance <> coalesce(l.p, 0) OR m.bonus_balance <> coalesce(b.linked, 0) OR coalesce(b.loose, 0) > 0)::int AS bad
    FROM members m
    LEFT JOIN (SELECT member_id, sum(principal_left) AS p FROM wallet_lots GROUP BY member_id) l ON l.member_id = m.id
    LEFT JOIN (SELECT member_id, sum(remaining) FILTER (WHERE wallet_lot_id IS NOT NULL) AS linked, sum(remaining) FILTER (WHERE wallet_lot_id IS NULL) AS loose
               FROM bonus_lots GROUP BY member_id) b ON b.member_id = m.id
    WHERE m.wallet_lots_at IS NOT NULL`;
  const [c] = await db<{ n: number; bad: number }[]>`
    SELECT count(*)::int AS n, count(*) FILTER (WHERE l.principal_left <> coalesce(mv.p, 0) OR l.bonus_used <> coalesce(mv.u, 0) OR coalesce(b.r, 0) <> coalesce(mv.b, 0))::int AS bad
    FROM wallet_lots l
    LEFT JOIN (SELECT lot_id, sum(principal_delta) AS p, sum(bonus_delta) AS b, sum(bonus_used_delta) AS u FROM wallet_lot_moves GROUP BY lot_id) mv ON mv.lot_id = l.id
    LEFT JOIN (SELECT wallet_lot_id, sum(remaining) AS r FROM bonus_lots WHERE wallet_lot_id IS NOT NULL GROUP BY wallet_lot_id) b ON b.wallet_lot_id = l.id`;
  return [
    {
      label: '储值批次：会员余额 = 各批剩余之和，赠金都挂到批上',
      ok: a!.bad === 0,
      detail: a!.bad ? `${a!.bad} 位会员的余额与各批对不上` : a!.n ? `${a!.n} 位已分批，本金合计 ${formatYuan(a!.principal)}` : '还没有会员分批（没启用）',
    },
    {
      label: '储值批次：每一批的余额 = 各笔变动之和',
      ok: c!.bad === 0,
      detail: c!.bad ? `${c!.bad} 批的余额与变动对不上` : `共 ${c!.n} 批，逐批核对一致`,
    },
  ];
}
