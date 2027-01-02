import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 清单里选中哪一行：记的是那一行是谁（钟单号、明细号、账单号），不是第几行。
 * 清单会自己变（别的机器做完一条、技师在手机上点了到岗、桌上又加了菜）：记第几行，选中的就悄悄换成了别的一条，
 * 接着按回车、F4 就做到别人那一条上（内测复盘，2027-01-01；发卡台同类问题见 issueDeskGroupCursor.ts）
 */
export type RowKey = string | number;
export interface RowPick {
  /** 选中的那一条；还没选过为 null（第一行） */
  key: RowKey | null;
  /** 最后一次见到它在第几行 */
  row: number;
}
/** 选中的那一条不在清单里了：none = 谁也不选，要人再选一次（回车直接就做的清单）；stay = 停在原来那一行（回车只是打开、或者还会再问一句的） */
export type WhenGone = 'none' | 'stay';

export const FIRST: RowPick = { key: null, row: 0 };
const clamp = (n: number, row: number) => Math.max(0, Math.min(n - 1, row));

/** 现在在第几行；没选中（清单空着，或者选中的那条走了）为 -1 */
export function rowAt(keys: readonly RowKey[], p: RowPick, gone: WhenGone): number {
  if (!keys.length) return -1;
  if (p.key === null) return 0;
  const i = keys.indexOf(p.key);
  return i >= 0 ? i : gone === 'none' ? -1 : clamp(keys.length, p.row);
}

/** 清单变了以后记成什么：认定现在这一条；走了的留着原来在第几行；清单空了从头来 */
export function settle(keys: readonly RowKey[], p: RowPick, gone: WhenGone): RowPick {
  if (!keys.length) return p.key === null ? p : FIRST;
  const row = rowAt(keys, p, gone);
  if (row < 0 || (p.key === keys[row] && p.row === row)) return p;
  return { key: keys[row]!, row };
}

/** ↑ ↓：没选中时，↓ 到顶上来的那一条、↑ 到它上面一条；wrap = 到头了绕回去 */
export function step(keys: readonly RowKey[], p: RowPick, gone: WhenGone, by: 1 | -1, wrap = false): RowPick {
  if (!keys.length) return FIRST;
  const at = rowAt(keys, p, gone);
  const to = at >= 0 ? at + by : by === 1 ? p.row : p.row - 1;
  const row = wrap && at >= 0 ? (to + keys.length) % keys.length : clamp(keys.length, to);
  return { key: keys[row]!, row };
}

/** scope 变了（换了页签、换了桌）就从第一行重新来 */
export function useRowPick(keys: readonly RowKey[], { scope = null, gone, wrap }: { scope?: RowKey | null; gone: WhenGone; wrap?: boolean }) {
  const [at, setAt] = useState<RowPick & { scope: RowKey | null }>({ ...FIRST, scope });
  const live = useRef({ keys, scope, gone, wrap });
  live.current = { keys, scope, gone, wrap };
  const cur: RowPick = at.scope === scope ? at : FIRST;
  const change = useCallback((to: (p: RowPick) => RowPick) => {
    const { scope: now } = live.current;
    setAt((p) => {
      const was = p.scope === now ? p : FIRST;
      const next = to(was);
      return next === p ? p : { key: next.key, row: next.row, scope: now };
    });
  }, []);
  const sig = keys.join();
  // 第一次看到清单就认定第一行是谁，从这时起别处加了、少了都跟着它走
  useEffect(() => change((p) => settle(live.current.keys, p, live.current.gone)), [sig, scope, change]);
  return {
    /** 第几行；没选中为 -1 */
    row: rowAt(keys, cur, gone),
    pick: useCallback((row: number) => change((p) => (live.current.keys[row] === undefined ? p : { key: live.current.keys[row]!, row })), [change]),
    /** 按是哪一条选；清单里暂时还没有的（刚办出来、还没取回来）先记着，见到以前没选中（配 gone: 'none'） */
    pickKey: useCallback((key: RowKey) => change((p) => ({ key, row: live.current.keys.indexOf(key) >= 0 ? live.current.keys.indexOf(key) : p.row })), [change]),
    move: useCallback((by: 1 | -1) => change((p) => step(live.current.keys, p, live.current.gone, by, live.current.wrap)), [change]),
  };
}
