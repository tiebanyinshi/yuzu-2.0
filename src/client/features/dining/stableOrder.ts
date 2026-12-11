// 菜品管理：上下架以后这一道留在原处（店主 2026-12-11《餐饮后台管理需求汇总》第 3 条，docs/PENDING_DECISIONS.md CY6）。
// 服务端的菜品表按「上架的在前」排：点了「上架」这一道挪到前面去，浏览器跟着它滚，页面就跳上去了。
// 这一页开着的时候按第一次取到的先后排，后来新出现的（新增、导入）排在最后；排序、导入以后调 rebase，等数据取回来再按服务端的先后重排。
// 刷新页面、换到别的页再回来也是按服务端的先后。

import { useCallback, useMemo, useState } from 'react';

/** 按 base 里记的先后排；base 里没有的按原来的先后排在最后 */
export function stableSort<T extends { id: number }>(rows: readonly T[], base: ReadonlyMap<number, number> | null): T[] {
  if (!base) return [...rows];
  return rows
    .map((r, i) => ({ r, k: base.get(r.id) ?? base.size + i }))
    .sort((a, b) => a.k - b.k)
    .map((x) => x.r);
}

/** ready：数据已经取到（第一次取到时记下先后） */
export function useStableOrder<T extends { id: number }>(rows: readonly T[], ready: boolean): { rows: T[]; rebase: () => void } {
  const [base, setBase] = useState<ReadonlyMap<number, number> | null>(null);
  // 渲染时按数据补记一次（React 允许的「由数据推出来的状态」写法，只在 base 还没有时记）
  if (base === null && ready) setBase(new Map(rows.map((r, i) => [r.id, i])));
  const sorted = useMemo(() => stableSort(rows, base), [rows, base]);
  const rebase = useCallback(() => setBase(null), []);
  return { rows: sorted, rebase };
}
