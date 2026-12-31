/**
 * 收银台敲的不是手牌号、是桌号：散桌、包厢、水吧的餐费记在桌上，要到「桌台」那一页收（2026-12-31 试营业前排查）。
 * 收款岗位的侧栏没有「桌台」；餐厅服务员让客人到收银台报桌号，收银员在这里敲桌号回车就到那张桌，不用另外找页面。
 */
import type { TablesBoard } from '@shared/dining';
import { api } from '../../lib/api';
import { FRONTLINE_PATHS } from './frontlinePaths';
import { matchTable } from './tableDeskModel';

type Say = (t: { tone: 'info' | 'error'; title: string; body?: string }) => unknown;

/** 有这张桌就过去（选中它），没有就照旧说没有这个牌号 */
export async function goTable(q: string, o: { navigate: (to: string) => unknown; toast: Say; none: { title: string; body: string } }): Promise<void> {
  const tables = await api.get<TablesBoard>('/api/dining/tables').then(
    (b) => b.tables,
    () => [],
  );
  const t = matchTable(q, tables);
  if (!t) return void o.toast({ tone: 'error', ...o.none });
  o.navigate(`${FRONTLINE_PATHS.tables}?pick=${t.id}`);
  o.toast({ tone: 'info', title: `${t.name} 是桌号：到「桌台」收这一桌的餐费`, body: t.session ? '按 F8 结账' : `${t.name} 现在没有客人` });
}
