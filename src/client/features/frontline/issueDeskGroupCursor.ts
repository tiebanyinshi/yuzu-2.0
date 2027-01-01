import { useCallback, useEffect, useRef, useState } from 'react';
import type { IssueGroup } from './issueDeskModel';

/**
 * 发卡台「在店已登记」选中哪一组：记的是那一组有哪几位（来访编号），不是第几行。
 * 原来记第几行：别的机器发了新牌、清单往下移一行，选中的就成了另一组，接着按 Delete、+、F8 落到别人那一组（试营业前排查，2026-12-31）
 */
export interface GroupPick {
  /** 选中那一组的几位；还没选过为 null（最新一组） */
  visits: readonly number[] | null;
  /** 选的时候在第几行：那一组都走了，就停在原来那一行；-1 = 刚发出去、还没在清单里见过，见到以前谁也不选 */
  row: number;
}
export const pickRow = (groups: readonly IssueGroup[], row: number): GroupPick => ({ visits: groups[row]?.tags.map((t) => t.visit!.id) ?? null, row });
/** 刚发出去的这几位。清单里还没有他们时不能退回别的行：那是上一位客人，接着按 F8、+、Delete 就落到他身上（内测复盘，2027-01-01） */
export const followed = (visits: readonly number[]): GroupPick => ({ visits, row: -1 });
/** 没选中哪一组就按了 F8、+、Delete */
export const PICK_FIRST = { tone: 'info', title: '还没选中哪一组', body: '按 ↑ ↓ 或点一下右边「在店已登记」那一组，再按一次' } as const;
/** 现在在第几行；一组都没有时为 0；刚发的还没进清单时为 -1（没选中） */
export function rowOf(groups: readonly IssueGroup[], p: GroupPick): number {
  const i = p.visits ? groups.findIndex((g) => g.tags.some((t) => p.visits!.includes(t.visit!.id))) : 0;
  if (i < 0 && p.row < 0) return -1;
  return Math.max(0, Math.min(groups.length - 1, i >= 0 ? i : p.row));
}

export function useGroupCursor(groups: readonly IssueGroup[]) {
  const [at, setAt] = useState<GroupPick>({ visits: null, row: 0 });
  const list = useRef(groups);
  list.current = groups;
  // 冷打开时停在最新一组，从这时起就认定是它，别处再发新牌也不跳走；刚发的在清单里见到了，也从这时起记住在第几行
  useEffect(() => {
    if (groups.length) setAt((p) => (p.visits && (p.row >= 0 || rowOf(groups, p) < 0) ? p : pickRow(groups, rowOf(groups, p))));
  }, [groups]);
  return {
    row: rowOf(groups, at),
    pick: useCallback((row: number) => setAt(pickRow(list.current, row)), []),
    move: useCallback((by: 1 | -1) => setAt((p) => pickRow(list.current, Math.max(0, Math.min(list.current.length - 1, rowOf(list.current, p) + by)))), []),
    /** 选中刚发出去的这几位那一组 */
    follow: useCallback((visits: readonly number[]) => setAt(followed(visits)), []),
    /** 找到这位在的那一组；不在清单里的不动 */
    show: useCallback((visitId: number) => {
      const i = list.current.findIndex((g) => g.tags.some((t) => t.visit?.id === visitId));
      if (i >= 0) setAt(pickRow(list.current, i));
    }, []),
  };
}
