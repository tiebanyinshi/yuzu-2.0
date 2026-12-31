/**
 * 收银台敲的不是手牌号、是桌号：散桌、包厢、水吧的餐费记在桌上，要到「桌台」那一页收（2026-12-31 试营业前排查）。
 * 收款岗位的侧栏没有「桌台」；餐厅服务员让客人到收银台报桌号，收银员在这里敲桌号回车就到那张桌，不用另外找页面。
 */
import type { TablesBoard } from '@shared/dining';
import { tagMatchRank, type BoardTag, type FrontdeskBoard } from '@shared/frontdesk';
import { api } from '../../lib/api';
import { FRONTLINE_PATHS } from './frontlinePaths';
import { matchTable } from './tableDeskModel';

type Say = (t: { tone: 'info' | 'error'; title: string; body?: string }) => unknown;

/** 收银台手里的手牌板（useBoard） */
export type DeskBoard = { data?: FrontdeskBoard; refetch: () => Promise<{ data?: FrontdeskBoard }> };
/**
 * 手牌板每 10 秒取一次：别的电脑刚发的、刚反结账的牌，这台还看不到（试营业前排查，2026-12-31：速查里写「空着，可以发」）。
 * 没对上时当场再取一次，现在有在店客人就给回来
 */
export const freshTag = async (board: DeskBoard, code: string): Promise<BoardTag | null> => (await board.refetch()).data?.tags.find((t) => t.code === code && t.visit) ?? null;

const tablesNow = () =>
  api.get<TablesBoard>('/api/dining/tables').then(
    (b) => b.tables,
    () => [],
  );

/**
 * 敲的正好是一张有客人的桌、手牌只是末位对得上（桌 A01 和手牌 A6001）：按桌号走。原来直接打开 A6001 的账，正在结账时还会把它加进
 * 这一组，一收就收到别人头上（试营业前排查，2026-12-31）。敲完整牌号、↓ 选过的、那张桌没客人的照旧是手牌
 */
export async function tagOrTable(q: string, tag: { code: string }, o: { navigate: (to: string) => unknown; toast: Say; asTag: () => void }): Promise<void> {
  if (!/^[A-Z]/.test(q) || tagMatchRank(tag.code, q) < 2) return o.asTag();
  const t = matchTable(q, await tablesNow());
  if (!t?.session) return o.asTag();
  o.navigate(`${FRONTLINE_PATHS.tables}?pick=${t.id}`);
  o.toast({ tone: 'info', title: `${t.name} 是桌号：到「桌台」收这一桌的餐费`, body: `按 F8 结账；要找手牌 ${tag.code}，回收银台敲完整的牌号` });
}

/** 有这张桌就过去（选中它），没有就照旧说没有这个牌号 */
export async function goTable(q: string, o: { navigate: (to: string) => unknown; toast: Say; none: { title: string; body: string } }): Promise<void> {
  const t = matchTable(q, await tablesNow());
  if (!t) return void o.toast({ tone: 'error', ...o.none });
  o.navigate(`${FRONTLINE_PATHS.tables}?pick=${t.id}`);
  o.toast({ tone: 'info', title: `${t.name} 是桌号：到「桌台」收这一桌的餐费`, body: t.session ? '按 F8 结账' : `${t.name} 现在没有客人` });
}
