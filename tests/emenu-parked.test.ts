// 没下单的菜按「桌 + 手牌」留在平板上（电子菜单 MU23；店主 2027-01-02 起按手牌，docs/EMENU_BUFFET_DRINKS.md 第 2.3 节）：
// 同一张手牌再进这张桌才拿回来，别的手牌看不到、也不冲掉。断网点餐没有手牌（visitId 0）：清过台重新开的不给（#646 审查 P1）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropParked, EMPTY_REMARK, parkCart, parkedCount, PARKED_MS, takeParked, type CartLine } from '../src/client/features/emenu/store';

const line: CartLine = { itemId: 9001, dishId: 1, quantity: 2 };

describe('没下单的菜按桌留在平板上（MU23）', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T12:30:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('同一拨客人（同一张手牌、开台早于存下）接着点：拿回来，拿了就去掉', () => {
    parkCart('A01', 21, [line], EMPTY_REMARK);
    expect(takeParked('a01 ', 21, '2026-12-15T12:00:00Z')).toEqual({ cart: [line], remark: EMPTY_REMARK });
    expect(takeParked('A01', 21, '2026-12-15T12:00:00Z')).toBeNull();
  });

  it('自助桌清过台又开了一拨（都没有手牌）：这次开台在存下以后，不给、扔掉', () => {
    parkCart('B1', 0, [line], EMPTY_REMARK);
    expect(takeParked('B1', 0, '2026-12-15T12:40:00Z')).toBeNull();
    expect(takeParked('B1', 0, '2026-12-15T12:00:00Z')).toBeNull();
  });

  it('认手牌：换了手牌、过了 3 小时不给；桌还没开台（不知道开台时刻）、清过台重新坐下的同一张手牌照给', () => {
    parkCart('A02', 21, [line], EMPTY_REMARK);
    expect(takeParked('A02', 22, '2026-12-15T12:00:00Z')).toBeNull();
    expect(takeParked('A02', 21, null)).toEqual({ cart: [line], remark: EMPTY_REMARK });
    parkCart('A02', 21, [line], EMPTY_REMARK);
    expect(takeParked('A02', 21, '2026-12-15T12:40:00Z')).toEqual({ cart: [line], remark: EMPTY_REMARK });
    // 断网点餐没有手牌，不知道开台时刻的不给
    parkCart('A02', 0, [line], EMPTY_REMARK);
    expect(takeParked('A02', 0, null)).toBeNull();
    parkCart('A02', 21, [line], EMPTY_REMARK);
    vi.setSystemTime(Date.now() + PARKED_MS + 1);
    expect(takeParked('A02', 21, '2026-12-15T12:00:00Z')).toBeNull();
  });

  it('同一张自助桌几张手牌各留各的；选桌页写这张桌一共几道；清了台都扔掉', () => {
    parkCart('Z1', 21, [line], EMPTY_REMARK);
    parkCart('Z1', 22, [{ ...line, quantity: 3 }], EMPTY_REMARK);
    parkCart('Z2', 23, [line], EMPTY_REMARK);
    expect(parkedCount('z1')).toBe(5);
    expect(takeParked('Z1', 22, null)?.cart).toEqual([{ ...line, quantity: 3 }]);
    expect(parkedCount('Z1')).toBe(2);
    dropParked('Z1');
    expect(parkedCount('Z1')).toBe(0);
    expect(parkedCount('Z2')).toBe(2);
  });

  it('同一张桌再存一次盖掉上一份；存空的就是去掉', () => {
    parkCart('A03', 21, [line], EMPTY_REMARK);
    parkCart('A03', 21, [], EMPTY_REMARK);
    expect(takeParked('A03', 21, '2026-12-15T12:00:00Z')).toBeNull();
  });
});
