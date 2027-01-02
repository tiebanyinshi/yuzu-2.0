// 没下单的菜按「桌 + 手牌」留在平板上（电子菜单 MU23；店主 2027-01-02 起按手牌，docs/EMENU_BUFFET_DRINKS.md 第 2.3 节）：
// 同一张手牌再进这张桌才拿回来，别的手牌看不到、也不冲掉。升级前自助桌没有手牌（visitId 0）：清过台重新开的不给（#646 审查 P1）。
// 一单发出去、结果没确认的那份菜挂在那一单名下：确认没下成才放开，下成了就扔掉——不然同一张手牌再进来拿它再下一遍，客人付两次（#1278 审查 P1）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dropParked,
  EMPTY_REMARK,
  loadState,
  parkCart,
  parkedCount,
  PARKED_MS,
  removePending,
  savePending,
  saveState,
  takeParked,
  type CartLine,
  type PendingOrder,
} from '../src/client/features/emenu/store';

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

  describe('结果待确认的那份菜', () => {
    const HERE = { storeId: 1, staffId: 7 };
    const pendingOf = (key: string, over: Partial<PendingOrder> = {}): PendingOrder => ({
      key,
      body: {
        clientKey: key,
        visitId: 21,
        tagCode: 'A8060',
        tableName: 'A01',
        guests: 2,
        lines: [{ itemId: 9001, quantity: 2 }],
        avoid: [],
        serve: null,
        customNote: '',
        expectedTotal: 9600,
      },
      quantity: 2,
      createdAt: '2026-12-15T12:29:00Z',
      ...over,
    });
    /** 升级前的页面存下的这一次点餐：没有桌台编号 */
    const oldState = (session: Record<string, unknown> = {}) =>
      store.set(
        'yuzu.emenu.state.v1',
        JSON.stringify({ session: { visitId: 21, tagCode: 'A8060', tableName: 'A01', guests: 2, menuId: 7, ...session }, cart: [line], remark: EMPTY_REMARK, lang: 'zh', touchedAt: Date.now() }),
      );

    it('平板更新以后第一次打开，旧页面有一单没收到答复：那份菜不算没下单的；查回来下成了就扔掉，不能再下一遍', () => {
      oldState();
      expect(savePending(pendingOf('k1'))).toBe('saved');
      expect(loadState(0, HERE)).toBeNull();
      expect(parkedCount('A01')).toBe(0);
      expect(takeParked('A01', 21, null)).toBeNull();
      removePending('k1', true);
      expect(parkedCount('A01')).toBe(0);
      expect(takeParked('A01', 21, null)).toBeNull();
      expect(store.get('yuzu.emenu.parked.v1')).toBe('[]');
    });

    it('确认作废、明确拒绝的（没下成）才放开：同一张手牌再进来还在；别的单有结论不动它', () => {
      oldState();
      savePending(pendingOf('k2'));
      loadState(0, HERE);
      removePending('别的单', false);
      expect(takeParked('A01', 21, null)).toBeNull();
      removePending('k2', false);
      expect(parkedCount('A01')).toBe(2);
      expect(takeParked('A01', 21, null)).toEqual({ cart: [line], remark: EMPTY_REMARK });
    });

    it('没有待确认的单，或者那一单是别的桌、别的手牌的、断网补发的：照旧按桌和手牌留着，那一单下成了也不动', () => {
      const body = pendingOf('k').body;
      for (const [key, other] of [
        ['', null],
        ['k5', { body: { ...body, tableName: 'B1' } }],
        ['k6', { body: { ...body, visitId: 22 } }],
        ['k7', { body: { ...body, queuedAt: '2026-12-15T12:20:00Z' }, origin: HERE }],
      ] as const) {
        oldState();
        if (other) expect(savePending(pendingOf(key, other))).toBe('saved');
        expect(loadState(0, HERE)).toBeNull();
        expect(store.has('yuzu.emenu.state.v1')).toBe(false);
        expect(parkedCount('A01'), key).toBe(2);
        removePending(key, true);
        expect(takeParked('A01', 21, null)?.cart, key).toEqual([line]);
      }
    });

    it('待确认的那一单是别的账号的，这里处理不了：新页面存下的也挂在它名下、回选桌页；是自己的照旧接着点', () => {
      const session = { visitId: 21, tagCode: 'A8060', tableName: 'A01', guests: 2, tableId: 5, menuId: 7 };
      saveState({ session, cart: [line], remark: EMPTY_REMARK, lang: 'zh' });
      savePending(pendingOf('k3', { origin: { storeId: 1, staffId: 8 } }));
      expect(loadState(0, { storeId: 1, staffId: 8 })).toMatchObject({ session, cart: [line] });
      expect(loadState(0, HERE)).toBeNull();
      expect(parkedCount('A01')).toBe(0);
      expect(takeParked('A01', 21, null)).toBeNull();
      removePending('k3', true);
      expect(takeParked('A01', 21, null)).toBeNull();
    });

    it('升级前自助桌没有手牌的那份：桌还是那一次开台，填了手牌就给；清过台又开的扔掉。断网点餐的照旧接着点', () => {
      oldState({ visitId: 0, tagCode: '', tableName: 'Z1' });
      expect(loadState(0, HERE)).toBeNull();
      expect(parkedCount('Z1')).toBe(2);
      expect(takeParked('Z1', 33, '2026-12-15T12:00:00Z')?.cart).toEqual([line]);
      oldState({ visitId: 0, tagCode: '', tableName: 'Z1' });
      // 页面隔了半小时才更新：按最后一次点的时刻比，不按更新的时刻
      vi.setSystemTime(Date.now() + 30 * 60_000);
      loadState(0, HERE);
      expect(takeParked('Z1', 33, '2026-12-15T12:40:00Z')).toBeNull();
      expect(parkedCount('Z1')).toBe(0);
      oldState({ visitId: 0, tagCode: '', tableName: 'Z2', menuId: undefined });
      expect(loadState(0, HERE)).toMatchObject({ session: { visitId: 0, tableName: 'Z2', buffet: true }, cart: [line] });
    });

    it('清了台：挂着的也一起扔掉', () => {
      parkCart('A01', 21, [line], EMPTY_REMARK, { heldBy: 'k4' });
      dropParked('A01');
      removePending('k4', false);
      expect(takeParked('A01', 21, null)).toBeNull();
    });
  });
});
