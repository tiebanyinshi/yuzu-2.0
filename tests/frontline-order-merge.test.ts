// 8.3.24 · 点单照旧版补的（docs/FRONTLINE_MERGE.md 第 4 节第 3 步、docs/FRONTLINE_ORDER.md 第 8 节）的纯逻辑：
// 常用口味点一下加上、再点去掉；离开再回来菜篮还在——记着的是谁的、过没过期、长得对不对，地址带了别的桌 / 客人不放回。
import { describe, expect, it } from 'vitest';
import { CART_KEEP_MS, hasNote, parseSaved, QUICK_NOTES, savedTargetOf, toggleNote, urlMatches, type CartLine, type SavedCart } from '../src/client/features/frontline/orderDeskCart';
import { MAX_DISH_NOTE, type DiningGuest } from '../src/shared/dining';

const NOW = new Date('2026-12-03T12:00:00+08:00').getTime();
const guest = (p: Partial<DiningGuest> = {}): DiningGuest => ({ visitId: 31, tagCode: 'A8061', zone: 'male', guest: '男宾', checkedInAt: '2026-12-03T02:00:00.000Z', pending: [], roomNo: null, ...p });
const line = (p: Partial<CartLine> = {}): CartLine => ({ key: 'k1', dishId: 11, quantity: 2, note: '', ...p });
const saved = (p: Partial<SavedCart> = {}): SavedCart => ({
  staffId: 7,
  at: NOW - 60_000,
  target: savedTargetOf({ kind: 'guest', g: guest() }),
  lines: [line()],
  orderNote: '赶时间',
  toRoom: false,
  ...p,
});
const params = (q: string) => new URLSearchParams(q);

describe('常用口味（照旧版点单页那一排）', () => {
  it('和旧版同一排；点一下加在后面，用「，」连起来；已经有的再点一下去掉', () => {
    expect(QUICK_NOTES).toEqual(['少辣', '不辣', '不要香菜', '不要葱', '少冰', '去冰', '热的']);
    expect(toggleNote('', '少辣', MAX_DISH_NOTE)).toBe('少辣');
    expect(toggleNote('少辣', '不要葱', MAX_DISH_NOTE)).toBe('少辣，不要葱');
    // 自己敲的用空格、顿号、逗号隔开的也认得（照旧版拆开再连）
    expect(toggleNote('多放醋 少辣、不要葱', '少辣', MAX_DISH_NOTE)).toBe('多放醋，不要葱');
    expect(hasNote('多放醋，少辣', '少辣')).toBe(true);
    expect(hasNote('不辣一点', '不辣')).toBe(false);
  });

  it('不超过口味备注的字数上限', () => {
    const long = '很'.repeat(MAX_DISH_NOTE - 1);
    expect(toggleNote(long, '不要香菜', MAX_DISH_NOTE)).toHaveLength(MAX_DISH_NOTE);
  });
});

describe('离开再回来菜篮还在：记着的读回来', () => {
  const raw = (s: unknown) => JSON.stringify(s);

  it('同一位、4 小时以内、长得对的读回来；整单备注、送到客房照旧', () => {
    const s = saved({ toRoom: true });
    expect(parseSaved(raw(s), 7, NOW)).toEqual(s);
  });

  it('换了账号、过了 4 小时、时间在以后、坏的、空菜篮的都当没有', () => {
    expect(parseSaved(raw(saved()), 8, NOW)).toBeNull();
    expect(parseSaved(raw(saved({ at: NOW - CART_KEEP_MS - 1 })), 7, NOW)).toBeNull();
    expect(parseSaved(raw(saved({ at: NOW + 60_000 })), 7, NOW)).toBeNull();
    expect(parseSaved('{坏的', 7, NOW)).toBeNull();
    expect(parseSaved(null, 7, NOW)).toBeNull();
    expect(parseSaved(raw(saved({ lines: [] })), 7, NOW)).toBeNull();
    expect(parseSaved(raw(saved({ lines: [line({ quantity: 0 })] })), 7, NOW)).toBeNull();
    expect(parseSaved(raw({ ...saved(), target: { kind: 'guest' } }), 7, NOW)).toBeNull();
    expect(parseSaved(raw({ ...saved(), orderNote: 3, toRoom: 'yes' }), 7, NOW)).toMatchObject({ orderNote: '', toRoom: false });
  });

  it('点给谁照原来怎么找的记：按牌号找的记牌号；按房号找的只记房号；桌记开台号', () => {
    expect(savedTargetOf({ kind: 'guest', g: guest() })).toEqual({ kind: 'guest', visitId: 31, tag: 'A8061', room: null, label: '手牌 A8061' });
    expect(savedTargetOf({ kind: 'guest', g: guest({ via: 'room', roomNo: '8201', deliverRoom: '8201' }) })).toEqual({ kind: 'guest', visitId: 31, tag: null, room: '8201', label: '手牌 A8061' });
    expect(savedTargetOf({ kind: 'guest', g: guest({ via: 'tag', deliverRoom: '8202' }) })).toMatchObject({ tag: 'A8061', room: '8202' });
    expect(savedTargetOf({ kind: 'table', sessionId: 9, name: 'A1', guests: 4, label: '' })).toEqual({ kind: 'table', sessionId: 9, label: '桌 A1' });
  });
});

describe('离开再回来菜篮还在：地址带了点给谁', () => {
  it('没带的照样放回；带的就是记着的那一位（同一桌、同一张牌）也放回', () => {
    expect(urlMatches(saved(), params(''))).toBe(true);
    expect(urlMatches(saved(), params('tag=A8061'))).toBe(true);
    const table = saved({ target: { kind: 'table', sessionId: 9, label: '桌 A1' } });
    expect(urlMatches(table, params('table=9'))).toBe(true);
    const byRoom = saved({ target: { kind: 'guest', visitId: 31, tag: null, room: '8201', label: '手牌 A8061' } });
    expect(urlMatches(byRoom, params('room=8201'))).toBe(true);
  });

  it('带了别的桌、别的牌、别的房号：不放回（不会把菜挂到别人头上）', () => {
    expect(urlMatches(saved(), params('tag=A8062'))).toBe(false);
    expect(urlMatches(saved(), params('table=9'))).toBe(false);
    expect(urlMatches(saved(), params('tag=A8061&room=8201'))).toBe(false);
    const table = saved({ target: { kind: 'table', sessionId: 9, label: '桌 A1' } });
    expect(urlMatches(table, params('table=10'))).toBe(false);
    expect(urlMatches(table, params('tag=A8061'))).toBe(false);
  });
});
