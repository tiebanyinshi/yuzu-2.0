/**
 * 包房套餐（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》第 3、4 条，docs/DINING_ROOM_SETS.md 第 4 节）：
 * 包房套餐就是一道套餐（价目项目 + 套餐内容），另外记适合几个人（「最少～最多」，只是标注，RS6）。
 */
import { MAX_COMBO_ITEMS } from './dishes';

/** 适合几个人（1–99，最少不大于最多） */
export interface RoomSet {
  minGuests: number;
  maxGuests: number;
}

export const MAX_ROOM_SET_GUESTS = 99;
/** 包房套餐最多含几样（普通套餐 12 样；包房的桌菜多，放宽到 20，待确认 RS11） */
export const MAX_ROOM_SET_ITEMS = 20;
export const maxComboItems = (roomSet: RoomSet | null | undefined) => (roomSet ? MAX_ROOM_SET_ITEMS : MAX_COMBO_ITEMS);

/** 「6–8 人」；最少最多一样的写「6 人」 */
export const roomSetGuestsText = (r: RoomSet) => (r.minGuests === r.maxGuests ? `${r.minGuests} 人` : `${r.minGuests}–${r.maxGuests} 人`);

/** 人数范围的问题（没问题为 null） */
export function roomSetProblem(r: RoomSet): string | null {
  const ok = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_ROOM_SET_GUESTS;
  if (!ok(r.minGuests) || !ok(r.maxGuests)) return `人数要填 1–${MAX_ROOM_SET_GUESTS} 的整数`;
  if (r.minGuests > r.maxGuests) return '最少人数不能大于最多人数';
  return null;
}

/** 这桌人数不在范围里时的提示（RS6：只提示，不拦）；人数不知道（0）或在范围里为 null */
export const roomSetGuestsHint = (r: RoomSet, guests: number) => (guests > 0 && (guests < r.minGuests || guests > r.maxGuests) ? `这桌 ${guests} 位，套餐适合 ${roomSetGuestsText(r)}` : null);
