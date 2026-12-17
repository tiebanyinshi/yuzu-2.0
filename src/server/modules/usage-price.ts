// 房间价格表 5e-3a（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 4.3 节、第 8 节第 5 条，PENDING_DECISIONS FJ10）：轰趴房的价只在价格表。
// 5e-3b（JG8、第 4.5 节）：电竞房、拼豆房按人按小时——价格表那一行是「按人按小时」的使用单记同一份快照，房里的手牌一人一段（usage-guests.ts）。
//   · 门店打开「新房费计价」以后开的轰趴房（价格表那一行是「只卖套餐」的），开单时选一档，使用单记下那一刻的收法快照与选的档（迁移 1008）；
//   · 结束时照快照算：选的那一档，超了自动升档，只升不降（与计费单同一份算法 @shared/room-fee-run-quote，第 4.3 节）；
//   · 打开以前开的、开关关着开的照旧按价目表「轰趴房」那几档或业态计费收完（FJ47）。
// 只读，不加锁；开单、结束在 usages.ts 各自的事务里调。
import { newRoomFeeApplies } from '@shared/room-center-rules';
import { feeRunQuoteOf, type FeeRunQuote } from '@shared/room-fee-run-quote';
import { roomPriceQuote, type PlanQuote, type RoomPricePlanFull } from '@shared/room-price-plan';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';
import { loadRoomCenterRules } from './room-center-fees';
import { feePlansByCategory, feeSourceOf, pricePlansByCategory } from './room-fee-plans';
import { feeClock } from './room-fee-runs-core';

/** 使用单上的快照（space_usages.price）：开单那一刻价格表那一行 */
export interface UsagePriceSnapshot {
  plan: RoomPricePlanFull;
  /** 房费记哪项营业额（JG21） */
  department: string;
  /** 价格表那一行（房型）：明细带房型编码（JG27） */
  categoryId: number;
}

/**
 * 这几间房现在开单按不按价格表收（门店开关打开着、价格表那一行是「只卖套餐」）：空间编号 → 那一行的快照。
 * 房间归哪个房型照房态中心（台账按房号指定的，否则业态在里面的第一个启用房型）
 */
export async function partyPlansOf(db: Db, spaceIds: readonly number[], at: Date): Promise<Map<number, UsagePriceSnapshot>> {
  const out = new Map<number, UsagePriceSnapshot>();
  if (!spaceIds.length) return out;
  const rules = await loadRoomCenterRules(db);
  if (!rules.newRoomFee.enabled || !newRoomFeeApplies(rules, at)) return out;
  const rows = await db<{ id: number; categoryId: number | null }[]>`
    SELECT sp.id,
           coalesce((SELECT c.id FROM room_categories c WHERE c.id = sp.room_category_id AND c.active AND c.deleted_at IS NULL),
                    (SELECT c.id FROM room_categories c WHERE c.store_id = sp.store_id AND c.active AND c.deleted_at IS NULL AND sp.business_type = ANY(c.business_types)
                     ORDER BY c.sort_order, c.id LIMIT 1)) AS category_id
    FROM spaces sp WHERE sp.id IN ${db([...new Set(spaceIds)])} AND sp.store_id = ${currentStoreId()}`;
  if (!rows.some((r) => r.categoryId !== null)) return out;
  const [prices, plans] = await Promise.all([pricePlansByCategory(db), feePlansByCategory(db)]);
  for (const r of rows) {
    if (r.categoryId === null) continue;
    const source = feeSourceOf(Number(r.categoryId), prices, plans);
    // 只卖套餐（轰趴房，5e-3a）与按人按小时（电竞房、拼豆房，5e-3b）
    const plan = source?.kind === 'price' ? source.price.plan : null;
    if (plan && ((plan.mode === 'package' && plan.tiers.length > 0) || plan.mode === 'person') && source?.kind === 'price') {
      out.set(Number(r.id), { plan: source.price.plan, department: source.price.department, categoryId: Number(r.categoryId) });
    }
  }
  return out;
}

/** 预约到店开单没问档：照预约的时长取盖得住的最短一档，没有盖得住的取最长一档（待确认的默认做法） */
export function tierForMinutes(plan: RoomPricePlanFull, minutes: number): number {
  const tiers = [...plan.tiers].sort((a, b) => a.hours - b.hours);
  return (tiers.find((t) => t.hours * 60 >= minutes) ?? tiers.at(-1)!).hours;
}

/**
 * 按人按小时（5e-3b，JG8、第 4.5 节）：房里登记的每张手牌一段（从登记起算、移出停），按价格表那一行到 at 算，一段一行。
 * 算不了返回原因；返回的每一行带手牌号（band）
 */
export async function personPriceQuote(
  db: Db,
  plan: RoomPricePlanFull,
  bands: readonly { tagCode: string; joinedAt: string | Date; leftAt: string | Date | null }[],
  at: Date,
): Promise<PlanQuote | string> {
  return roomPriceQuote(
    plan,
    {
      mode: 'person',
      bands: bands.map((b) => ({ band: b.tagCode, startMs: new Date(b.joinedAt).getTime(), endMs: b.leftAt === null ? null : new Date(b.leftAt).getTime() })),
    },
    at.getTime(),
    await feeClock(db),
  );
}

/** 带快照的使用单到 at 这一刻应收多少（开单到 at，选的档、超了升档）；算不了返回原因 */
export async function usagePriceQuote(db: Db, u: { price: UsagePriceSnapshot; tierHours: number; openedAt: string | Date; spaceCode: string }, at: Date): Promise<FeeRunQuote | string> {
  return feeRunQuoteOf(
    [{ at: new Date(u.openedAt).toISOString(), room: u.spaceCode, price: { plan: u.price.plan, department: u.price.department } }],
    { kind: 'package', hours: u.tierHours },
    at.getTime(),
    await feeClock(db),
  );
}
