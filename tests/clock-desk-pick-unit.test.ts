// 钟房看板、技师牌选中的是哪一位（内测复盘，2027-01-01；src/client/features/frontline/clockDeskPick.ts）：清单自己变了不滑到排第一的技师身上。
import { describe, expect, it } from 'vitest';
import { techAt, type Asked, type Picked, type PickView } from '../src/client/features/frontline/clockDeskPick';

const [A, B, C] = [{ id: 1 }, { id: 2 }, { id: 3 }] as const;
const all = [A, B, C];
const board: PickView = { filter: 'board|all', text: '' };
/** 照页面那样一次次画出来：记下上一次选中的是谁 */
function desk() {
  let was: Picked | null = null;
  let asked: Asked = null;
  let at = board;
  return {
    pick: (id: number) => void (asked = { id }),
    look: (next: Partial<PickView>) => void (at = { ...at, ...next }),
    see: (list: readonly { id: number }[], from: readonly { id: number }[] = all) => {
      const sel = techAt(list, from, at, asked, was);
      was = { ...at, asked, id: sel?.id ?? null };
      return sel?.id ?? null;
    },
  };
}

describe('选中的是哪一位', () => {
  it('没选过停在第一位；第一位走了、先后换了，还是原来那一位', () => {
    const d = desk();
    expect(d.see([])).toBeNull();
    expect(d.see([A, B, C])).toBe(1);
    expect(d.see([B, A, C])).toBe(1);
    expect(d.see([B, C]), '看板上不列没当班的：选中的还是他').toBe(1);
  });

  it('点选的那一位下了牌、不在清单里了：还是他', () => {
    const d = desk();
    d.pick(2);
    expect(d.see([A, B, C])).toBe(2);
    expect(d.see([A, C])).toBe(2);
    // 做完回来再点名选他一次（「刚刚」写着他）也还是他
    d.pick(2);
    expect(d.see([A, C])).toBe(2);
    d.pick(3);
    expect(d.see([A, C])).toBe(3);
  });

  it('点名选了一位没当班的（提醒条里点的）：认他，不落到第一位', () => {
    const d = desk();
    d.see([A, B]);
    d.pick(3);
    expect(d.see([A, B])).toBe(3);
  });

  it('换了页签、筛选才从第一位来；选中的还在新清单里的跟过去', () => {
    const d = desk();
    d.pick(2);
    d.see([A, B, C]);
    d.look({ filter: 'board|足疗' });
    expect(d.see([C, B])).toBe(2);
    d.look({ filter: 'board|按摩' });
    expect(d.see([C, A])).toBe(3);
  });

  it('敲字筛出来的取第一位；他下了牌还是他；清掉敲的字回到点选的那一位', () => {
    const d = desk();
    d.pick(1);
    d.see([A, B, C]);
    d.look({ text: '2' });
    expect(d.see([B])).toBe(2);
    expect(d.see([]), '敲着工号给他下了牌').toBe(2);
    d.look({ text: '' });
    expect(d.see([A, C])).toBe(1);
    d.look({ text: '没有这个人' });
    expect(d.see([])).toBeNull();
    d.look({ text: '3' });
    expect(d.see([C])).toBe(3);
  });

  it('敲着工号给他下了牌（做完点名选他），清掉敲的字也还是他', () => {
    const d = desk();
    d.look({ text: '2' });
    expect(d.see([B])).toBe(2);
    d.pick(2);
    expect(d.see([])).toBe(2);
    d.look({ text: '' });
    expect(d.see([A, C])).toBe(2);
  });

  it('名单里也没有他了（停用）：从第一位来', () => {
    const d = desk();
    d.pick(2);
    d.see([A, B, C]);
    expect(d.see([A, C], [A, C])).toBe(1);
  });
});
