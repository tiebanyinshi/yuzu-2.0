// 后台「休息大厅分区与床位」的多选（店主 2026-12-11：「后台设置需要支持多选给这些床位分区（即第几排）」，docs/CRM_ROOM_FLOW.md 第 31 节）。
// 不带界面：按住 Shift 点选一段、按床位号的「排」一次选一排（L101～L109 = L1 排，床位号字母后第一位数字是第几排，第 29 节）。

import { bedLabel } from '@shared/room-center';

type Bed = { spaceId: number; code: string; bedNo: string | null };

/** 床位号的「排」：字母 + 第一位数字（L101 → L1、A205 → A2）；只有字母、数字不到两位的（S1、BED）为 null */
export function bedRowOf(b: Pick<Bed, 'code' | 'bedNo'>): string | null {
  const m = /^([A-Z]+\d)\d/.exec(bedLabel(b));
  return m ? m[1]! : null;
}

/** 按排分组（照床位的顺序，排名按第一次出现的先后）；分不出两排的不给（只有一排时「全选」就够） */
export function bedRows(beds: readonly Bed[]): { row: string; ids: number[] }[] {
  const rows = new Map<string, number[]>();
  for (const b of beds) {
    const row = bedRowOf(b);
    if (row) rows.set(row, [...(rows.get(row) ?? []), b.spaceId]);
  }
  return rows.size >= 2 ? [...rows].map(([row, ids]) => ({ row, ids })) : [];
}

/**
 * 点了一张床位的勾：没按 Shift 只切这一张；按住 Shift 把上次点的那张到这一张之间（照列表顺序，含两头）都设成这一张点完的样子。
 * 上次点的那张不在列表里了（刷新后没了）按没按 Shift 算
 */
export function toggleBeds(beds: readonly Pick<Bed, 'spaceId'>[], picked: ReadonlySet<number>, id: number, anchor: number | null, shift: boolean): Set<number> {
  const next = new Set(picked);
  const on = !picked.has(id);
  const from = anchor === null ? -1 : beds.findIndex((b) => b.spaceId === anchor);
  const to = beds.findIndex((b) => b.spaceId === id);
  const ids = shift && from >= 0 && to >= 0 ? beds.slice(Math.min(from, to), Math.max(from, to) + 1).map((b) => b.spaceId) : [id];
  for (const x of ids) {
    if (on) next.add(x);
    else next.delete(x);
  }
  return next;
}
