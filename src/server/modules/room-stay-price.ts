// 房间价格表 5e-3c（店主 2026-12-16 JG7、FJ44，docs/ROOM_PRICE_TABLE.md 第 4.4 节、第 8 节第 7 条）：客房的价只在价格表。
//   · 门店打开「新房费计价」以后入住、价格表那一行按客房收（mode = hotel）的房：入住时选钟点或过夜，入住单记下这一刻的收法快照（迁移 1011）；
//   · 过夜：照原来的全天房（rate = 过夜价；FJ44 的 12:00 退房、12–18 半天、18 点以后再一晚不变，夜审照旧）；
//   · 钟点：入住挂钟点价（几小时一段），之后照快照算（超时宽限后每小时，加到过夜价改按过夜，次日 12:00 以后照 FJ44），退房、预览补差额；
//   · 客房不打会员价（JG7、JG40）：带快照的不取 room_type_member_prices；打开以前入住的、开关关着入住的照旧收完。
// 只读，不加锁；入住、退房在 rooms.ts 各自的事务里调。
import type { RoomDue, RoomKind } from '@shared/rooms';
import { newRoomFeeApplies } from '@shared/room-center-rules';
import { roomPriceQuote, type RoomPricePlanFull } from '@shared/room-price-plan';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';
import { loadRoomCenterRules } from './room-center-fees';
import { feePlansByCategory, feeSourceOf, pricePlansByCategory } from './room-fee-plans';
import { feeClock } from './room-fee-runs-core';

export type HotelStayChoice = 'clock' | 'night';

/** 入住单上的快照（room_stays.price） */
export interface HotelPriceSnapshot {
  plan: RoomPricePlanFull;
  department: string;
  categoryId: number;
  stay: HotelStayChoice;
}

/**
 * 这间客房现在入住按不按价格表收：开关打开着、房间归的价格表那一行是客房（hotel）。返回那一行（不含钟点 / 过夜）。
 * 房间归哪一行：空间按房号指定的房型，否则客房房型连着的那一行（room-hotel-link.ts 同一个口径）
 */
export async function hotelPriceOf(db: Db, roomId: number, at: Date): Promise<Omit<HotelPriceSnapshot, 'stay'> | null> {
  const rules = await loadRoomCenterRules(db);
  if (!rules.newRoomFee.enabled || !newRoomFeeApplies(rules, at)) return null;
  const [row] = await db<{ categoryId: number | null }[]>`
    SELECT coalesce(
             (SELECT c.id FROM spaces sp JOIN room_categories c ON c.id = sp.room_category_id
              WHERE sp.id = r.space_id AND c.active AND c.deleted_at IS NULL AND c.source = 'hotel'),
             (SELECT c.id FROM room_categories c WHERE c.hotel_room_type_id = r.room_type_id AND c.active AND c.deleted_at IS NULL ORDER BY c.id LIMIT 1)
           ) AS category_id
    FROM rooms r WHERE r.id = ${roomId} AND r.store_id = ${currentStoreId()}`;
  if (!row || row.categoryId === null) return null;
  const source = feeSourceOf(Number(row.categoryId), await pricePlansByCategory(db), await feePlansByCategory(db));
  if (source?.kind !== 'price' || source.price.plan.mode !== 'hotel') return null;
  return { plan: source.price.plan, department: source.price.department, categoryId: Number(row.categoryId) };
}

/** 入住单的种类、房价、一段几分钟：过夜照全天房（过夜价），钟点照钟点房（钟点价 / 几小时一段） */
export function hotelStayTerms(p: Pick<HotelPriceSnapshot, 'plan' | 'stay'>): { kind: RoomKind; rate: number; blockMinutes: number | null } {
  return p.stay === 'night' ? { kind: 'daily', rate: p.plan.overnightPrice!, blockMinutes: null } : { kind: 'hourly', rate: p.plan.startPrice!, blockMinutes: p.plan.startHours! * 60 };
}

/** 能不能选：钟点要有钟点价与小时、过夜要有过夜价 */
export function hotelStayOffers(plan: RoomPricePlanFull): { stay: HotelStayChoice; rate: number; hours: number | null }[] {
  return [
    ...(plan.startPrice && plan.startHours ? [{ stay: 'clock' as const, rate: plan.startPrice, hours: plan.startHours }] : []),
    ...(plan.overnightPrice ? [{ stay: 'night' as const, rate: plan.overnightPrice, hours: null }] : []),
  ];
}

/**
 * 钟点入住到 at 这一刻还要补挂多少（照快照算的应收 − 已经挂过的，含作废过的：作废是前台有意的更正，不再补）。
 * 补的记成下一段（block），金额就是差额；应收只增不减，没差额返回空
 */
export async function clockStayDues(
  db: Db,
  stay: { id: number; checkedInAt: string | Date; price: HotelPriceSnapshot },
  at: Date,
  afterNoon: (overnightPrice: number) => number,
): Promise<RoomDue[] | string> {
  const q = roomPriceQuote(stay.price.plan, { mode: 'hotel', stay: 'clock', checkInMs: new Date(stay.checkedInAt).getTime() }, at.getTime(), await feeClock(db));
  if (typeof q === 'string') return q;
  // 转成过夜以后过了次日 12:00：照全天房接着算（12–18 半天、18 点以后再一晚、之后每晚，FJ44；Codex #788），由调用方按客房退房规则给
  const total = q.amount + (q.restFromMs !== null && at.getTime() > q.restFromMs ? afterNoon(stay.price.plan.overnightPrice!) : 0);
  const [c] = await db<{ amount: number; lastBlock: number | null }[]>`
    SELECT coalesce(sum(amount), 0)::int AS amount, max(block_no) AS last_block FROM room_stay_charges WHERE stay_id = ${stay.id}`;
  const diff = total - Number(c?.amount ?? 0);
  if (diff <= 0) return [];
  return [{ kind: 'block', nightDate: null, blockNo: Number(c?.lastBlock ?? 0) + 1, amount: diff }];
}
