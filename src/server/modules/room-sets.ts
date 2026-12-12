// 包房套餐（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》第 3、4 条，docs/DINING_ROOM_SETS.md 第 4 节）：
//   · 包房套餐就是一道套餐（价目项目 + dish_combo_items），room_set_meals 只记哪道套餐是包房套餐、适合几个人（845）；
//   · 保存走菜品管理同一个接口（dishes.ts 的 createDishTx / updateDishTx），请求多一项 roomSet：不带的不改，null 为不再是包房套餐；
//   · 加锁（docs/LOCKING.md「菜品管理」）：在「菜品维护」咨询锁与这道菜那一行之后读改写 room_set_meals 这一行；点单只读、不加锁。
import { MAX_ROOM_SET_GUESTS, roomSetGuestsText, type RoomSet } from '@shared/room-sets';
import { z } from 'zod';
import type { Db, Tx } from '../db';

const guests = (what: string) => z.number(`请填写${what}`).int(`${what}要是整数`).min(1, `${what}至少 1 位`).max(MAX_ROOM_SET_GUESTS, `${what}最多 ${MAX_ROOM_SET_GUESTS} 位`);

/** 请求里的 roomSet：不带的不改，null 为不是包房套餐 */
export const RoomSetInput = z
  .object({ minGuests: guests('最少人数'), maxGuests: guests('最多人数') })
  .refine((r) => r.minGuests <= r.maxGuests, '最少人数不能大于最多人数')
  .nullable()
  .optional();

/** 包房套餐的人数范围（给定的几道，或全部） */
export async function loadRoomSets(db: Db, ids?: readonly number[]): Promise<Map<number, RoomSet>> {
  if (ids && ids.length === 0) return new Map();
  const rows = await db<{ itemId: number; minGuests: number; maxGuests: number }[]>`
    SELECT item_id, min_guests, max_guests FROM room_set_meals ${ids ? db`WHERE item_id IN ${db([...ids])}` : db``}`;
  return new Map(rows.map((r) => [r.itemId, { minGuests: r.minGuests, maxGuests: r.maxGuests }]));
}

const text = (r: RoomSet | null) => (r ? `包房套餐（适合 ${roomSetGuestsText(r)}）` : '不是');

/**
 * 写人数范围（事务里；「菜品维护」锁与这道菜已锁住）。cur 是现在的（新建的菜为 null），next 是要改成的（undefined 不改）。
 * 返回改了什么（没变为空）
 */
export async function writeRoomSet(tx: Tx, id: number, cur: RoomSet | null, next: RoomSet | null | undefined, staffId: number) {
  if (next === undefined || (cur?.minGuests === next?.minGuests && cur?.maxGuests === next?.maxGuests)) return [];
  if (next === null) await tx`DELETE FROM room_set_meals WHERE item_id = ${id}`;
  else {
    await tx`
      INSERT INTO room_set_meals (item_id, min_guests, max_guests, updated_by) VALUES (${id}, ${next.minGuests}, ${next.maxGuests}, ${staffId})
      ON CONFLICT (item_id) DO UPDATE SET min_guests = EXCLUDED.min_guests, max_guests = EXCLUDED.max_guests, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  }
  return [{ label: '包房套餐', before: text(cur), after: text(next) }];
}
