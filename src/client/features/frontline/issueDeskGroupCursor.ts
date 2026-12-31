import { useCallback, useEffect, useRef, useState } from 'react';
import type { IssueGroup } from './issueDeskModel';

/**
 * 发卡台「在店已登记」选中哪一组：记的是那一组有哪几位（来访编号），不是第几行。
 * 原来记第几行：别的机器发了新牌、清单往下移一行，选中的就成了另一组，接着按 Delete、+、F8 落到别人那一组（试营业前排查，2026-12-31）
 */
export interface GroupPick {
  /** 选中那一组的几位；还没选过为 null（最新一组） */
  visits: readonly number[] | null;
  /** 选的时候在第几行：那一组都走了，就停在原来那一行 */
  row: number;
}
export const pickRow = (groups: readonly IssueGroup[], row: number): GroupPick => ({ visits: groups[row]?.tags.map((t) => t.visit!.id) ?? null, row });
/** 现在在第几行；一组都没有时为 0 */
export function rowOf(groups: readonly IssueGroup[], p: GroupPick): number {
  const i = p.visits ? groups.findIndex((g) => g.tags.some((t) => p.visits!.includes(t.visit!.id))) : 0;
  return Math.max(0, Math.min(groups.length - 1, i >= 0 ? i : p.row));
}

export function useGroupCursor(groups: readonly IssueGroup[]) {
  const [at, setAt] = useState<GroupPick>({ visits: null, row: 0 });
  const list = useRef(groups);
  list.current = groups;
  // 冷打开时停在最新一组，从这时起就认定是它，别处再发新牌也不跳走
  useEffect(() => {
    if (groups.length) setAt((p) => (p.visits ? p : pickRow(groups, 0)));
  }, [groups]);
  return {
    row: rowOf(groups, at),
    pick: useCallback((row: number) => setAt(pickRow(list.current, row)), []),
    move: useCallback((by: 1 | -1) => setAt((p) => pickRow(list.current, Math.max(0, Math.min(list.current.length - 1, rowOf(list.current, p) + by)))), []),
    /** 刚发出去的这几位：清单还没取回来时先停在最上面，取回来就是他们那一组 */
    follow: useCallback((visits: readonly number[]) => setAt({ visits, row: 0 }), []),
    /** 找到这位在的那一组；不在清单里的不动 */
    show: useCallback((visitId: number) => {
      const i = list.current.findIndex((g) => g.tags.some((t) => t.visit?.id === visitId));
      if (i >= 0) setAt(pickRow(list.current, i));
    }, []),
  };
}
