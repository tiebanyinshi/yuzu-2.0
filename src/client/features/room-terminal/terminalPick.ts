// 包房终端上选中的是哪一钟、弹出来的框是给哪一钟的（内测复盘，2027-01-01）：记的是钟单号。一间房里两位技师时，选中的那一钟在别处结束了，
// 原来悄悄换成同房另一位的：开着的框（加钟、下钟、暂停）跟着换人，确认就做到他那位客人身上，中间「恢复计时」一点就是他的。
import type { TerminalSession } from '@shared/room-terminal';

type Row = Pick<TerminalSession, 'id' | 'status'>;

/** 中间看的是哪一钟；选中的走了、同房还有别人在钟上的，不替人选（null，点左边再选） */
export function pickedSession<T extends Row>(sessions: readonly T[], selected: number | null): T | null {
  const mine = sessions.find((s) => s.id === selected);
  if (mine) return mine;
  const serving = sessions.find((s) => s.status === 'serving');
  // 剩下的都还没上钟：照旧停在第一张（上钟要刷自己的工牌、核对手牌，不会做到别人那一钟上）
  return serving && selected !== null ? null : (serving ?? sessions[0] ?? null);
}

/** 框是给哪一钟开的：开框时记下钟单号，那一钟结束了（或者不在这间房了）就没有了，框关上，不换成别人的 */
export const askedSession = <T extends Row>(sessions: readonly T[], sessionId: number): T | null => sessions.find((s) => s.id === sessionId && s.status === 'serving') ?? null;
