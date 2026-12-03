// 房态新版 8.3.22 照旧版补的（docs/FRONTLINE_MERGE.md 第 3 节「房态」、docs/FRONTLINE_ROOMS.md 第 2.10 节）的纯逻辑：
// 点单每样、整单写备注，派对房开单的人数，登记的开始时间，加钟换别的项目的档次与单价，点单记录里能撤的几行。
import { describe, expect, it } from 'vitest';
import type { BoardTechnician } from '../src/shared/clockroom';
import type { RoomOrderHistory, RoomOrderView } from '../src/shared/room-orders';
import type { TechnicianRules } from '../src/shared/technicians';
import type { ServiceItem } from '../src/shared/types';
import type { Permission } from '../src/shared/permissions';
import { MAX_USAGE_GUESTS } from '../src/shared/usages';
import {
  START_AGO_CHOICES,
  cartText,
  canVoidOrder,
  extendPrice,
  orderLinesOf,
  parseGuests,
  startModeOf,
  startProblem,
  startText,
  startedAtOf,
  voidableLines,
} from '../src/client/features/frontline/roomDeskMerge';

const item = (prices: ServiceItem['prices'], extra: Partial<ServiceItem> = {}) => ({ id: 9, name: '刮痧', price: prices[0]!.price, prices, ...extra }) as ServiceItem;
const tech = (grade: BoardTechnician['grade'], busy: BoardTechnician['busy'] = null) => ({ id: 3, techNo: '07', name: '小林', grade, busy }) as BoardTechnician;
const rules = (tierByGrade: boolean) => ({ enabled: true, requireTechnician: true, tierByGrade }) as TechnicianRules;
const canOnly =
  (...ps: Permission[]) =>
  (p: Permission) =>
    ps.includes(p);

describe('点单写备注（每样、整单）', () => {
  const lines = [
    { id: 1, name: '柠檬茶', price: 1800, qty: 2, note: '少冰' },
    { id: 2, name: '西瓜汁', price: 2200, qty: 1, note: '' },
  ];
  it('购物车的写法：有备注的在括号里', () => {
    expect(cartText(lines)).toBe('柠檬茶×2（少冰）、西瓜汁×1');
    expect(cartText([])).toBe('');
  });
  it('提交的明细：备注空着的不带 note（照旧版点单面板）', () => {
    expect(orderLinesOf(lines)).toEqual([
      { itemId: 1, quantity: 2, note: '少冰' },
      { itemId: 2, quantity: 1 },
    ]);
  });
});

describe('派对房开单的人数', () => {
  it('1 到上限的整数；认全角数字、后面带「人」「位」', () => {
    expect(parseGuests('1')).toBe(1);
    expect(parseGuests(' 12 ')).toBe(12);
    expect(parseGuests('６人')).toBe(6);
    expect(parseGuests('3 位')).toBe(3);
    expect(parseGuests(String(MAX_USAGE_GUESTS))).toBe(MAX_USAGE_GUESTS);
  });
  it('0、超过上限、小数、字母都不认', () => {
    for (const bad of ['0', String(MAX_USAGE_GUESTS + 1), '2.5', 'abc', '', '-1']) expect(parseGuests(bad)).toBeNull();
  });
});

describe('登记的开始时间', () => {
  const NOW = new Date('2026-12-03T14:30:00+08:00').getTime();
  it('可选的几分钟前照旧版登记框', () => {
    expect([...START_AGO_CHOICES]).toEqual([5, 10, 15, 20, 30]);
  });
  it('到房核对开着、先开房候排的一律稍后上钟', () => {
    expect(startModeOf('now', { tagCheck: false, awaitTech: false })).toBe('now');
    expect(startModeOf('at', { tagCheck: true, awaitTech: false })).toBe('later');
    expect(startModeOf('now', { tagCheck: false, awaitTech: true })).toBe('later');
  });
  it('「这一单」一行的写法', () => {
    expect(startText('at', 10, NOW, { tagCheck: false, awaitTech: false })).toBe('已经开始了 · 10 分钟前，按 14:20 开始计时');
    expect(startText('now', 10, NOW, { tagCheck: false, awaitTech: false })).toContain('现在开始');
    expect(startText('later', 10, NOW, { tagCheck: false, awaitTech: false })).toContain('稍后上钟');
    expect(startText('now', 10, NOW, { tagCheck: true, awaitTech: false })).toContain('核对手牌');
    expect(startText('now', 10, NOW, { tagCheck: false, awaitTech: true })).toContain('候排');
  });
  it('技师还在钟上的不能补记开始时间；别的没问题', () => {
    const busy = tech('standard', { sessionId: 1, status: 'serving' } as BoardTechnician['busy']);
    expect(startProblem('at', busy)).toBe('07 号还在钟上，这一钟要等钟，不能补记开始时间');
    expect(startProblem('now', busy)).toBeNull();
    expect(startProblem('at', tech('standard'))).toBeNull();
    expect(startProblem('at', null)).toBeNull();
  });
  it('提交的开始时刻按服务器的钟往前推；不是「已经开始了」不带', () => {
    expect(startedAtOf('at', 15, NOW)).toBe(new Date(NOW - 15 * 60_000).toISOString());
    expect(startedAtOf('now', 15, NOW)).toBeUndefined();
    expect(startedAtOf('later', 15, NOW)).toBeUndefined();
  });
});

describe('加钟换别的项目：档次与单价（照旧版加钟框）', () => {
  const three = item([
    { tier: 'standard', price: 9800 },
    { tier: 'professional', price: 12800 },
    { tier: 'premium', price: 16800 },
  ]);
  it('价格跟技师等级走：按这位技师的等级取价，提交时不带档次', () => {
    expect(extendPrice(three, tech('professional'), rules(true), null)).toEqual({ tier: 'professional', unit: 12800, sendTier: undefined });
  });
  it('不跟等级：用选的那一档，没选用第一档；提交时带档次', () => {
    expect(extendPrice(three, tech('professional'), rules(false), 'premium')).toEqual({ tier: 'premium', unit: 16800, sendTier: 'premium' });
    expect(extendPrice(three, tech('professional'), rules(false), null)).toEqual({ tier: 'standard', unit: 9800, sendTier: 'standard' });
  });
  it('只有一档的项目跟不跟等级都带这一档', () => {
    const one = item([{ tier: 'standard', price: 9900 }]);
    expect(extendPrice(one, tech('premium'), rules(true), null)).toEqual({ tier: 'standard', unit: 9900, sendTier: 'standard' });
  });
  it('技师的等级在价目表上没有这一档：单价为空（页面拦下）', () => {
    const dual = item([
      { tier: 'professional', price: 12800 },
      { tier: 'premium', price: 16800 },
    ]);
    expect(extendPrice(dual, tech('standard'), rules(true), null).unit).toBeNull();
  });
});

describe('点单记录里能撤的几行（照旧版点单记录）', () => {
  const line = (lineId: number, status: 'posted' | 'voided') => ({
    lineId,
    name: `菜${lineId}`,
    quantity: 1,
    unitPrice: 1000,
    amount: 1000,
    note: '',
    status,
    voidReason: null,
    voidedByName: null,
    voidedAt: null,
  });
  const order = (id: number, outlet: RoomOrderView['outlet'], visitOpen: boolean, lines: RoomOrderView['lines']) => ({ id, outlet, visitOpen, tagCode: 'A801', lines }) as RoomOrderView;
  const h = {
    orders: [order(2, 'water', true, [line(21, 'posted'), line(22, 'voided')]), order(1, 'fruit', true, [line(11, 'posted')]), order(0, 'water', false, [line(1, 'posted')])],
  } as RoomOrderHistory;
  it('前台挂账能撤所有出品口的；客人已结账的、已经退掉的不列', () => {
    expect(voidableLines(h, canOnly('frontdesk.operate')).map((x) => x.l.lineId)).toEqual([21, 11]);
  });
  it('只有水吧退菜权限的只列水吧的', () => {
    expect(voidableLines(h, canOnly('dining.voidWater')).map((x) => x.l.lineId)).toEqual([21]);
    expect(canVoidOrder({ outlet: 'fruit' }, canOnly('dining.voidWater'))).toBe(false);
  });
  it('都没有权限：一行也不列', () => {
    expect(voidableLines(h, canOnly())).toEqual([]);
  });
});
