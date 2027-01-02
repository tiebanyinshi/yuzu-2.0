// 收银台敲牌号找在店手牌：对上的几张、选中哪一张（从 CashierDeskPage.tsx 拆出来：页面不超过 1500 行，docs/GOVERNANCE.md）。
import { useEffect, useMemo } from 'react';
import { matchTags, type BoardTag } from '@shared/frontdesk';
import { useLatestOnly } from './deskLatest';
import { useRowPick } from './deskRowPick';

/**
 * 选中的记的是哪张牌，不是第几个（内测复盘，2027-01-01）：手牌板 10 秒一取，多一张、少一张也对得上的，原来回车就打开了旁边那张。
 * 选中的那张离场了就谁也不选，要人再选一次。
 * opening：敲的、滴的牌这台还没看到，当场重取一次手牌板再打开；取回来以前又打开了别的、又敲了牌号，就不切回先敲的那张
 */
export function useTagPick(inStore: BoardTag[], q: string) {
  const matches = useMemo(() => (q ? matchTags(inStore, q) : []), [inStore, q]);
  const pick = useRowPick(
    matches.map((t) => t.code),
    { scope: q, gone: 'none' },
  );
  const opening = useLatestOnly();
  useEffect(() => {
    if (q) opening.drop();
  }, [q, opening]);
  const primary: BoardTag | undefined = matches[pick.row];
  /** 滴卡打进来的字恢复掉以后，选中的也恢复成滴卡前的那张（等敲的字先画回来：选中的是跟着敲的字记的） */
  const restore = (code: string | null) => void (code && window.setTimeout(() => pick.pickKey(code)));
  return { matches, primary, cursor: pick.row, move: pick.move, restore, opening };
}
export type TagPick = ReturnType<typeof useTagPick>;
