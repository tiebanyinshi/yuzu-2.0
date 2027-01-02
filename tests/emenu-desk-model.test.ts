// 平板选桌页的判断与写操作（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2 节）：选哪个区域、哪份菜单，一张桌点了做什么，
// 拒绝写在哪，数字键盘；清台、改人数没回话时原样重提（不碰数据库，接口换成假的）。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TabletResume, TabletTable, TabletZone, TabletZones } from '../src/shared/emenu-menus';
import { deskView, diningText, errorPlace, fixedGuests, pressPad, sessionOfResume, sinceText, sortZones, tableActions, tableTap, zoneBlocked } from '../src/client/features/emenu/deskModel';
import { runDeskOp } from '../src/client/features/emenu/deskOps';
import { EMPTY_REMARK, loadAnyDeskOp, parkCart, parkedCount } from '../src/client/features/emenu/store';
import { api, ApiError, OfflineError, UncertainError } from '../src/client/lib/api';

const LUNCH = { key: 'lunch' as const, name: '午餐', until: 870 };
const DINNER = { key: 'dinner' as const, name: '晚餐', until: 1260 };
const menu = (id: number, name = `菜单${id}`) => ({ id, name, nameEn: '' });
const zone = (id: number, patch: Partial<TabletZone> = {}): TabletZone => ({ id, name: `${id} 区`, buffet: false, tables: 5, menus: [menu(1)], ...patch });
const data = (zones: TabletZone[], meal: TabletZones['meal'] = LUNCH): TabletZones => ({ meal, zones });
const table = (patch: Partial<TabletTable> = {}): TabletTable => ({ id: 9, name: 'A1', area: 'A', group: 'A', state: 'free', buffet: false, guests: null, tags: [], since: null, orders: 0, ...patch });

describe('选区域、选菜单', () => {
  it('上次选的排最前，别的先后不变', () => {
    expect(sortZones([zone(1), zone(2), zone(3)], 3).map((z) => z.id)).toEqual([3, 1, 2]);
    expect(sortZones([zone(1), zone(2)], null).map((z) => z.id)).toEqual([1, 2]);
  });

  it('没有桌、这一餐没有菜单的点不进去，写明原因', () => {
    expect(zoneBlocked(zone(1), LUNCH)).toBeNull();
    expect(zoneBlocked(zone(1, { tables: 0 }), LUNCH)).toBe('还没有能点的桌');
    expect(zoneBlocked(zone(1, { menus: [] }), LUNCH)).toBe('午餐没有能用的菜单');
    expect(zoneBlocked(zone(1, { menus: [] }), null)).toBe('现在没有能用的菜单');
  });

  it('只有一个区域又能点的直接进；两个就要选', () => {
    expect(deskView(data([zone(1)]), null, {}, false)).toMatchObject({ view: 'tables', zone: { id: 1 }, menu: { id: 1 } });
    expect(deskView(data([zone(1), zone(2)]), null, {}, false)).toEqual({ view: 'zones' });
    // 唯一的区域点不了：留在选区域，看得到原因
    expect(deskView(data([zone(1, { menus: [] })]), null, {}, false)).toEqual({ view: 'zones' });
  });

  it('记着的区域没了、没有桌了：回到选区域', () => {
    expect(deskView(data([zone(1), zone(2)]), 7, {}, false)).toEqual({ view: 'zones' });
    expect(deskView(data([zone(1), zone(2, { tables: 0 })]), 2, {}, false)).toEqual({ view: 'zones' });
  });

  it('一份菜单直接用；几份的问一次，记住这一餐选的', () => {
    const two = [zone(1), zone(2, { menus: [menu(7), menu(8)] })];
    expect(deskView(data(two), 1, {}, false)).toMatchObject({ view: 'tables', menu: { id: 1 } });
    expect(deskView(data(two), 2, {}, false)).toMatchObject({ view: 'menus', ended: null, current: null });
    expect(deskView(data(two), 2, { 2: { menuId: 8, meal: 'lunch' } }, false)).toMatchObject({ view: 'tables', menu: { id: 8 } });
    // 点了「换菜单」：再问一遍，标出正在用的
    expect(deskView(data(two), 2, { 2: { menuId: 8, meal: 'lunch' } }, true)).toMatchObject({ view: 'menus', ended: null, current: 8 });
    // 选过的那份停用了：重新问，不说上一餐结束
    expect(deskView(data(two), 2, { 2: { menuId: 5, meal: 'lunch' } }, false)).toMatchObject({ view: 'menus', ended: null, current: null });
  });

  it('到了下一餐：一份的自己换；几份的说上一餐已结束；一份都没有的留在这个区域说明', () => {
    const picks = { 2: { menuId: 8, meal: 'lunch' } };
    expect(deskView(data([zone(1), zone(2, { menus: [menu(9)] })], DINNER), 2, picks, false)).toMatchObject({ view: 'tables', menu: { id: 9 } });
    expect(deskView(data([zone(1), zone(2, { menus: [menu(8), menu(9)] })], DINNER), 2, picks, false)).toMatchObject({ view: 'menus', ended: '午餐已结束', current: null });
    expect(deskView(data([zone(1), zone(2, { menus: [] })], DINNER), 2, picks, false)).toMatchObject({ view: 'menus', zone: { menus: [] } });
  });
});

describe('一张桌', () => {
  it('点了做什么', () => {
    expect(tableTap(table(), false)).toBe('seat');
    expect(tableTap(table({ state: 'dining' }), false)).toBe('actions');
    expect(tableTap(table({ state: 'cashier' }), false)).toBe('off');
    expect(tableTap(table({ state: 'dirty', sessionId: 5 }), false)).toBe('clear');
    expect(tableTap(table({ state: 'dirty' }), false)).toBe('off');
  });

  it('清台模式只认有开台编号的', () => {
    expect(tableTap(table(), true)).toBe('off');
    expect(tableTap(table({ state: 'dining', sessionId: 5 }), true)).toBe('clear');
    expect(tableTap(table({ state: 'dining' }), true)).toBe('off');
    expect(tableTap(table({ state: 'cashier' }), true)).toBe('off');
  });

  it('换手牌只在平板开的收费桌、还没下过单时有；自助桌能改人数、清台', () => {
    expect(tableActions({ sessionId: 5, tablet: true, buffet: false, orders: 0 })).toEqual({ guests: true, tag: true, clear: true });
    expect(tableActions({ sessionId: 5, tablet: true, buffet: false, orders: 1 })).toEqual({ guests: true, tag: false, clear: true });
    expect(tableActions({ sessionId: 5, buffet: true, orders: 0 })).toEqual({ guests: true, tag: false, clear: true });
    expect(tableActions({ buffet: false, orders: 2 })).toEqual({ guests: false, tag: false, clear: false });
  });

  it('人数：开着的照桌上记的，没开的要填', () => {
    expect(fixedGuests(table({ sessionId: 5, guests: 3 }))).toBe(3);
    expect(fixedGuests(table({ guests: 3 }))).toBeNull();
    expect(fixedGuests(table())).toBeNull();
  });

  it('卡片第二行', () => {
    const now = Date.parse('2027-01-02T12:00:00Z');
    expect(sinceText('2027-01-02T11:15:00Z', now)).toBe('45 分钟');
    expect(sinceText('2027-01-02T09:50:00Z', now)).toBe('2 小时 10 分');
    expect(sinceText('2027-01-02T12:00:30Z', now)).toBe('0 分钟');
    expect(diningText({ tags: ['··60', '··61'], guests: 3, since: '2027-01-02T11:15:00Z', orders: 2 }, now)).toBe('··60、··61 · 3 位 · 45 分钟 · 2 单');
    // 收银先开的自助桌：还没有手牌
    expect(diningText({ tags: [], guests: 2, since: null, orders: 0 }, now)).toBe('2 位');
  });

  it('员工密码直进：带上桌台编号、核对时刻、版本，和填手牌核对过的一样', () => {
    const info: TabletResume = { tableName: 'Z1', buffet: true, guests: null, tags: [], checkedAt: '2027-01-02T12:00:00.000Z', tableRevision: 'r1' };
    expect(sessionOfResume({ id: 9 }, info, { visitId: 3, code: 'A8060' }, '三楼自助')).toEqual({
      visitId: 3,
      tagCode: 'A8060',
      tableId: 9,
      tableName: 'Z1',
      buffet: true,
      zone: '三楼自助',
      guests: 1,
      tableOpen: true,
      seenAt: '2027-01-02T12:00:00.000Z',
      tableRevision: 'r1',
    });
  });
});

it('拒绝写在哪：密码格、手牌格、选桌页上、弹窗里', () => {
  expect(['PIN_INVALID', 'PIN_LOCKED', 'PIN_NO_PERMISSION'].map(errorPlace)).toEqual(['pin', 'pin', 'pin']);
  expect(['TAG_NOT_IN_STORE', 'TAG_AWAY_LOCKED', 'TAG_SEATED', 'TAG_AMBIGUOUS', 'TAG_CHANGED', 'VISIT_CLOSED', 'BILL_LOCKED'].map(errorPlace)).toEqual(Array(7).fill('tag'));
  expect(['TABLE_TAG_CHANGED', 'TABLE_CASHIER_OPENED', 'TABLE_DIRTY', 'TABLE_IS_ROOM', 'TAG_LOCKED', 'SETTLED'].map(errorPlace)).toEqual(Array(6).fill('table'));
  expect(['UNKNOWN', 'WAITING', 'UNSAVED', 'NOTHING_CHANGED'].map(errorPlace)).toEqual(Array(4).fill('form'));
});

it('数字键盘：接着按、退格、清空、到头不再加；人数第一个数字盖掉原来的', () => {
  expect(pressPad('80', '6', 16)).toBe('806');
  expect(pressPad('806', 'back', 16)).toBe('80');
  expect(pressPad('806', 'clear', 16)).toBe('');
  expect(pressPad('123456', '7', 6)).toBe('123456');
  expect(pressPad('3', '1', 2, true)).toBe('1');
  expect(pressPad('1', '2', 2)).toBe('12');
});

describe('清台、改人数的结果待确认', () => {
  const post = vi.spyOn(api, 'post');
  const bodies = () => post.mock.calls.map(([url, body]) => ({ url, ...(body as Record<string, unknown>) }) as Record<string, unknown>);
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    post.mockReset();
  });

  it('清好了：删掉记录，这张桌留着没下单的菜也扔掉；密码不存在平板上', async () => {
    parkCart('A1', 3, [{ itemId: 1, dishId: 1, quantity: 2 }], EMPTY_REMARK);
    post.mockImplementation(async () => {
      expect(JSON.stringify(loadAnyDeskOp('clear'))).not.toContain('246810');
      return { tableName: 'A1' };
    });
    expect(await runDeskOp('clear', 9, { sessionId: 5 }, '246810')).toEqual({ ok: true });
    expect(loadAnyDeskOp('clear')).toBeNull();
    expect(parkedCount('A1')).toBe(0);
  });

  it('没回话：留着，同样的再按一次用同一个编号；这时密码错也不能当没清', async () => {
    post.mockRejectedValueOnce(new UncertainError('timeout'));
    expect(await runDeskOp('clear', 9, { sessionId: 5 }, '246810')).toMatchObject({ ok: false, code: 'UNKNOWN' });
    const key = loadAnyDeskOp('clear')!.key;
    post.mockRejectedValueOnce(new ApiError(403, 'PIN_INVALID', '点单密码不正确'));
    expect(await runDeskOp('clear', 9, { sessionId: 5 }, '000000')).toMatchObject({ ok: false, code: 'PIN_INVALID' });
    expect(loadAnyDeskOp('clear')?.key).toBe(key);
    post.mockResolvedValueOnce({ tableName: 'A1' });
    expect(await runDeskOp('clear', 9, { sessionId: 5 }, '246810')).toEqual({ ok: true });
    expect(bodies().map((b) => b.clientKey)).toEqual([key, key, key]);
  });

  it('要做别的之前先把没确认的那一份原样重提；确认生效了就停下来让人看一眼', async () => {
    post.mockRejectedValueOnce(new UncertainError('network'));
    await runDeskOp('edit', 9, { sessionId: 5, guests: 3 }, '246810');
    const key = loadAnyDeskOp('edit')!.key;
    post.mockRejectedValueOnce(new UncertainError('network'));
    expect(await runDeskOp('edit', 10, { sessionId: 6, guests: 4 }, '246810')).toMatchObject({ code: 'WAITING' });
    post.mockResolvedValueOnce({ tableName: 'A1' });
    expect(await runDeskOp('edit', 10, { sessionId: 6, guests: 4 }, '246810')).toMatchObject({ code: 'SETTLED' });
    expect(bodies().every((b) => b.url === '/api/emenu/tables/9/edit' && b.clientKey === key && b.guests === 3)).toBe(true);
    expect(loadAnyDeskOp('edit')).toBeNull();
  });

  it('没确认的那一份明确没做成：接着做这一次的，用新编号', async () => {
    post.mockRejectedValueOnce(new UncertainError('server'));
    await runDeskOp('clear', 9, { sessionId: 5 }, '246810');
    post.mockRejectedValueOnce(new ApiError(409, 'TABLE_CHANGED', '这张桌已经清过了')).mockResolvedValueOnce({ tableName: 'A2' });
    expect(await runDeskOp('clear', 10, { sessionId: 6 }, '246810')).toEqual({ ok: true });
    const [first, again, next] = bodies();
    expect(again).toEqual(first);
    expect(next).toMatchObject({ url: '/api/emenu/tables/10/clear', sessionId: 6 });
    expect(next!.clientKey).not.toBe(first!.clientKey);
  });

  it('断着网没发出去、头一次就被拒绝：不留记录', async () => {
    post.mockRejectedValueOnce(new OfflineError());
    expect(await runDeskOp('clear', 9, { sessionId: 5 }, '246810')).toMatchObject({ code: 'OFFLINE' });
    post.mockRejectedValueOnce(new ApiError(403, 'PIN_INVALID', '点单密码不正确'));
    expect(await runDeskOp('clear', 9, { sessionId: 5 }, '000000')).toMatchObject({ code: 'PIN_INVALID' });
    expect(loadAnyDeskOp('clear')).toBeNull();
  });

  it('平板存不下记录：不发', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    expect(await runDeskOp('clear', 9, { sessionId: 5 }, '246810')).toMatchObject({ code: 'UNSAVED' });
    expect(post).not.toHaveBeenCalled();
  });
});
