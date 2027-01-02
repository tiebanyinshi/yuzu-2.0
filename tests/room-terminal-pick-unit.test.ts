// 包房终端选中的是哪一钟、框是给哪一钟的（内测复盘，2027-01-01；src/client/features/room-terminal/terminalPick.ts）：不换成同房另一位的。
import { describe, expect, it } from 'vitest';
import { askedSession, pickedSession } from '../src/client/features/room-terminal/terminalPick';

const on = (id: number) => ({ id, status: 'serving' as const });
const wait = (id: number) => ({ id, status: 'waiting' as const });

describe('包房终端选中的那一钟', () => {
  it('没选过：在钟上的在前，没有就第一张；没有钟为空', () => {
    expect(pickedSession([wait(1), on(2)], null)?.id).toBe(2);
    expect(pickedSession([wait(1), wait(2)], null)?.id).toBe(1);
    expect(pickedSession([], null)).toBeNull();
  });

  it('选中的那一钟结束了，同房还有别人在钟上：谁也不选，要人点左边', () => {
    expect(pickedSession([on(1), on(2)], 1)?.id).toBe(1);
    expect(pickedSession([on(2)], 1)).toBeNull();
    expect(pickedSession([wait(3), on(2)], 1)).toBeNull();
  });

  it('剩下的都还没上钟：照旧停在下一张（上钟要刷自己的工牌、核对手牌）', () => {
    expect(pickedSession([wait(3)], 1)?.id).toBe(3);
  });

  it('框是给哪一钟开的就是哪一钟；结束了就没有，不拿别人的顶上', () => {
    expect(askedSession([on(1), on(2)], 1)?.id).toBe(1);
    expect(askedSession([on(2)], 1)).toBeNull();
    expect(askedSession([], 1)).toBeNull();
  });
});
