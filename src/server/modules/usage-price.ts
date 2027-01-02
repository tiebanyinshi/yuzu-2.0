// 房间价格表 5e-3a（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 4.3 节、第 8 节第 5 条，PENDING_DECISIONS FJ10）：轰趴房的价只在价格表。
// 5e-3b（JG8、第 4.5 节）：电竞房、拼豆房按人按小时——价格表那一行是「按人按小时」的使用单记同一份快照，房里的手牌一人一段（usage-guests.ts）。
// 店主 2026-12-20（JG58、JG59）：开单即占用的房（棋牌房、轰趴房、台位、电竞房、拼豆房）收费完全照价格表，**不看「新房费计价」开关**；
//   规则页「派对房等」照价格表显示（usageRulePrices）。
//   · 价格表那一行是按小时、只卖套餐、按人按小时、不收的：开单那一刻记下这一行的收法快照（迁移 1008 的 price；只卖套餐另记选的档），
//     结束照快照算（与计费单同一份算法 @shared/room-fee-run-quote：按小时照第 4.2 节，只卖套餐选的档超了自动升档、只升不降），不收的不挂房费；
//   · 价格表里没有这间房、那一行还没设收法、或收法是按摩后计时 / 客房（不是开单计时收的）：照旧按价目表「轰趴房」那几档或业态计费；
//   · 改动以前开的（没快照）照旧收完，不中途改照价格表；规则页的计费自己改了价，照规则页收的整段按新价（JD13，usages.ts 的 repricedUsages 列给改价的人看）。
// 房间归价格表哪一行照价格表自己的归法（priceRowOfSpace）：按房号直接指定的在先，其次按业态归第一个管它的在用房型；台位只认直接指定的。
// 只读，不加锁；开单、结束在 usages.ts 各自的事务里调。
import { planText } from '@shared/room-groups';
import { feeRunQuoteOf, type FeeRunQuote } from '@shared/room-fee-run-quote';
import { ROOM_PRICE_MODE_LABELS, roomPriceQuote, type PlanQuote, type RoomPriceMode, type RoomPricePlanFull } from '@shared/room-price-plan';
import type { UsageRulePriceRow, UsageRulePrices } from '@shared/usages';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';
import { feePlansByCategory, feeSourceOf, pricePlansByCategory, priceRowsOfSpaces } from './room-fee-plans';
import { feeClock } from './room-fee-runs-core';

/** 使用单上的快照（space_usages.price）：开单那一刻价格表那一行 */
export interface UsagePriceSnapshot {
  plan: RoomPricePlanFull;
  /** 房费记哪项营业额（JG21） */
  department: string;
  /** 价格表那一行（房型）：明细带房型编码（JG27） */
  categoryId: number;
}

/** 开单即占用的房能照价格表收的收法（按摩后计时、客房不是开单计时收的，照旧） */
export const USAGE_PRICE_MODES: readonly RoomPriceMode[] = ['hourly', 'package', 'person', 'free'];

/** 这一行的收法开单即占用能不能照它收：只卖套餐要有档 */
export const usablePlan = (plan: RoomPricePlanFull | null | undefined): plan is RoomPricePlanFull =>
  !!plan && USAGE_PRICE_MODES.includes(plan.mode) && (plan.mode !== 'package' || plan.tiers.length > 0);

/** 快照照它挂房费（不收的不挂、结账不拦） */
export const chargedSnapshot = (s: { plan: { mode: string } } | null | undefined): boolean => !!s && s.plan.mode !== 'free';

/**
 * 这几间房现在开单照价格表收（JG59，不看「新房费计价」开关）：空间编号 → 那一行的快照。
 * 价格表那一行设了按小时、只卖套餐（有档）、按人按小时、不收的才在里面；别的照旧按价目表或业态计费
 */
export async function partyPlansOf(db: Db, spaceIds: readonly number[], tableTypes: readonly string[]): Promise<Map<number, UsagePriceSnapshot>> {
  const out = new Map<number, UsagePriceSnapshot>();
  const homes = await priceRowsOfSpaces(db, spaceIds, tableTypes);
  if (!homes.size) return out;
  const [prices, plans] = await Promise.all([pricePlansByCategory(db), feePlansByCategory(db)]);
  for (const [spaceId, categoryId] of homes) {
    const source = feeSourceOf(categoryId, prices, plans);
    if (source?.kind === 'price' && usablePlan(source.price.plan)) out.set(spaceId, { plan: source.price.plan, department: source.price.department, categoryId });
  }
  return out;
}

/**
 * 规则页「派对房等」照价格表显示（JG58）：开单即占用的每个业态，在用、可售的房归价格表哪几行、那几行怎么收；
 * 价格表里没有、或那一行收法不适用的房列出房号（照规则页的计费收）。只读
 */
export async function usageRulePrices(db: Db, businessTypes: readonly string[], tableTypes: readonly string[]): Promise<UsageRulePrices> {
  if (!businessTypes.length) return { types: [] };
  const spaces = await db<{ id: number; code: string; businessType: string }[]>`
    SELECT id, coalesce(bed_no, code) AS code, business_type FROM spaces
    WHERE active AND sellable AND deleted_at IS NULL AND store_id = ${currentStoreId()} AND business_type IN ${db([...businessTypes])}
    ORDER BY coalesce(bed_no, code)`;
  const homes = await priceRowsOfSpaces(
    db,
    spaces.map((s) => Number(s.id)),
    tableTypes,
  );
  const [prices, cats] = await Promise.all([
    pricePlansByCategory(db),
    homes.size
      ? db<{ id: number; name: string; groupName: string | null }[]>`
          SELECT c.id, c.name, g.name AS group_name FROM room_categories c LEFT JOIN room_groups g ON g.id = c.group_id AND g.deleted_at IS NULL
          WHERE c.id IN ${db([...new Set(homes.values())])}`
      : Promise.resolve([]),
  ]);
  const catOf = new Map(cats.map((c) => [Number(c.id), c]));
  return {
    types: businessTypes.map((type) => {
      const rows = new Map<number, UsageRulePriceRow>();
      const outside: string[] = [];
      for (const s of spaces.filter((x) => x.businessType === type)) {
        const categoryId = homes.get(Number(s.id));
        const plan = categoryId === undefined ? undefined : prices.get(categoryId)?.plan;
        if (categoryId === undefined || !usablePlan(plan)) {
          outside.push(s.code);
          continue;
        }
        const c = catOf.get(categoryId);
        const row = rows.get(categoryId) ?? { categoryId, group: c?.groupName ?? '', name: c?.name ?? '', mode: plan.mode, text: planText(plan), rooms: [] };
        row.rooms.push(s.code);
        rows.set(categoryId, row);
      }
      return { businessType: type, rows: [...rows.values()], outside };
    }),
  };
}

/** 开单那一问、页面上写的价格表收法：「按小时，起开 ¥188/2 小时，之后每小时 ¥88」 */
export const usagePlanView = (s: UsagePriceSnapshot) => ({ mode: s.plan.mode, label: ROOM_PRICE_MODE_LABELS[s.plan.mode], text: planText(s.plan) });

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

/**
 * 带快照的使用单（不是按人按小时的）到 at 这一刻应收多少：开单到 at；只卖套餐照选的档、超了升档，按小时照起开、之后每小时、封顶，不收的为 0。
 * tierHours 只有只卖套餐的才有。算不了返回原因
 */
export async function usagePriceQuote(db: Db, u: { price: UsagePriceSnapshot; tierHours: number | null; openedAt: string | Date; spaceCode: string }, at: Date): Promise<FeeRunQuote | string> {
  if (u.price.plan.mode === 'person') return '按人按小时的房按房里的每张手牌算';
  return feeRunQuoteOf(
    [{ at: new Date(u.openedAt).toISOString(), room: u.spaceCode, price: { plan: u.price.plan, department: u.price.department } }],
    u.tierHours === null ? null : { kind: 'package', hours: u.tierHours },
    at.getTime(),
    await feeClock(db),
  );
}
