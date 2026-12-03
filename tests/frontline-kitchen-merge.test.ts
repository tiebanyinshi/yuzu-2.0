// 8.3.23 · 后厨出品照旧版补的（docs/FRONTLINE_MERGE.md 第 4 节第 2 步、docs/FRONTLINE_KITCHEN.md 第 7 节）的纯逻辑：
// 「全部档口」、新单高亮、传菜口 F6 上菜上哪几道、只出水吧果吧饮品的档口提示去吧台、这台屏记着「全部档口」。
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  barStations,
  deskStations,
  deskTabs,
  everyRows,
  FRESH_MS,
  loadTab,
  nextTab,
  passCells,
  rowFresh,
  saveTab,
  servableIn,
  serveChoices,
  servePicked,
  STATION_PREF,
  type DeskRow,
} from '../src/client/features/frontline/kitchenDeskModel';
import { ticketFresh } from '../src/client/features/frontline/barDeskModel';
import { DEFAULT_DINING_RULES, type KitchenBoard, type KitchenItem, type KitchenPartItem, type MenuDish } from '../src/shared/dining';

const NOW = new Date('2026-12-03T12:00:00+08:00').getTime();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const minsAgo = (m: number) => ago(m * 60_000);

let seq = 0;
function item(p: Partial<KitchenItem> = {}): KitchenItem {
  seq++;
  return {
    id: seq,
    billLineId: seq,
    orderNo: `CD${seq}`,
    visitId: 100 + seq,
    tagCode: `A81${String(seq).padStart(2, '0')}`,
    zone: 'male',
    tableSessionId: null,
    tableName: null,
    guest: '散客',
    itemId: 11,
    name: '宫保鸡丁',
    quantity: 1,
    note: '',
    deliverTo: '',
    parts: [],
    status: 'queued',
    stationId: 1,
    stationName: '中厨',
    rushCount: 0,
    createdAt: minsAgo(5),
    startedAt: null,
    doneAt: null,
    servedAt: null,
    postedByName: '店员',
    visitClosed: false,
    outlet: 'restaurant',
    orderNote: '',
    deliverRoom: '',
    ...p,
  };
}
function part(p: Partial<KitchenPartItem>): KitchenPartItem {
  seq++;
  return {
    id: seq,
    kitchenItemId: 900,
    orderNo: 'CD-9000',
    comboName: '午市套餐',
    name: '凉拌木耳',
    swappedFrom: null,
    quantity: 1,
    stationId: 5,
    stationName: '凉菜',
    status: 'queued',
    tagCode: 'A8199',
    tableName: null,
    guest: '散客',
    note: '',
    orderNote: '',
    createdAt: minsAgo(3),
    startedAt: null,
    doneAt: null,
    visitClosed: false,
    hold: false,
    ...p,
  };
}
const dish = (id: number, stationId: number, outlet: MenuDish['outlet'] = 'restaurant'): MenuDish =>
  ({ id, name: `菜${id}`, category: '', price: 1000, outlet, group: '', stationId, stationName: '', remaining: null }) as MenuDish;
function board(items: KitchenItem[], p: Partial<KitchenBoard> = {}): KitchenBoard {
  return {
    serverTime: new Date(NOW).toISOString(),
    businessDate: '2026-12-03',
    rules: { ...DEFAULT_DINING_RULES, trackServed: true, warnMinutes: 15 },
    stations: [
      { id: 1, name: '中厨', sortOrder: 1, active: true, itemCount: 1 },
      { id: 2, name: '水吧', sortOrder: 2, active: true, itemCount: 1 },
      { id: 3, name: '停用的', sortOrder: 3, active: false, itemCount: 0 },
      { id: 5, name: '凉菜', sortOrder: 5, active: true, itemCount: 1 },
      { id: 6, name: '果吧', sortOrder: 6, active: true, itemCount: 1 },
      { id: 7, name: '停用的水吧', sortOrder: 7, active: false, itemCount: 1 },
    ],
    items,
    dishes: [dish(11, 1), dish(13, 2, 'water'), dish(14, 5), dish(15, 6, 'fruit'), dish(16, 7, 'water')],
    today: { orders: 0, dishes: 0, served: 0, cancelled: 0, avgMinutes: null },
    parts: [],
    ...p,
  };
}
const idOf = (r: DeskRow) => (r.kind === 'item' ? `i${r.k.id}` : `p${r.p.id}`);

describe('「全部档口」（照旧版厨房出品的「全部档口」）', () => {
  it('后厨所有档口排着的菜放在一张表里，先后照一个档口里的排法；停用了的档口还没做完的照样列；水吧果吧、做好了的不列', () => {
    const old = item({ stationId: 5, stationName: '凉菜', createdAt: minsAgo(20) });
    const urgent = item({ stationId: 1, urgent: true, createdAt: minsAgo(1) });
    const cooking = item({ stationId: 1, status: 'cooking', startedAt: minsAgo(2), createdAt: minsAgo(6) });
    const offStation = item({ stationId: 3, stationName: '停用的', createdAt: minsAgo(8) });
    const b = board([old, urgent, cooking, offStation, item({ status: 'done' }), item({ outlet: 'water', stationId: 2 }), item({ status: 'served' }), item({ status: 'cancelled' })]);
    expect(everyRows(b).map(idOf)).toEqual([`i${urgent.id}`, `i${old.id}`, `i${offStation.id}`, `i${cooking.id}`]);
  });

  it('套餐在别的档口出的子项单也列；只出饮品的档口的子项单不列（那是吧台的）', () => {
    const cold = part({ stationId: 5 });
    const drink = part({ stationId: 2, stationName: '水吧' });
    const done = part({ stationId: 5, status: 'done' });
    expect(everyRows(board([], { parts: [cold, drink, done] })).map(idOf)).toEqual([`p${cold.id}`]);
  });

  it('两个档口以上才有「全部档口」页签（只有一个时就是它，照旧版）；Tab 依次换', () => {
    const b = board([]);
    const desk = deskStations(b);
    expect(desk.map((s) => s.id)).toEqual([1, 5]);
    const tabs = deskTabs(desk);
    expect(tabs).toEqual(['all', 'every', 1, 5, 'cfg']);
    expect(nextTab(tabs, 'all', 1)).toBe('every');
    expect(nextTab(tabs, 'every', 1)).toBe(1);
    expect(nextTab(tabs, 1, -1)).toBe('every');
    expect(deskTabs(desk.slice(0, 1))).toEqual(['all', 1, 'cfg']);
  });
});

describe('只出水吧、果吧饮品的档口：提示去吧台', () => {
  it('启用的、只挂饮品的档口列出来（去吧台）；停用的不列；一道菜都没挂的新档口还在档口屏', () => {
    const b = board([], { stations: [...board([]).stations, { id: 8, name: '新档口', sortOrder: 8, active: true, itemCount: 0 }] });
    expect(barStations(b).map((s) => s.name)).toEqual(['水吧', '果吧']);
    expect(deskStations(b).map((s) => s.name)).toEqual(['中厨', '凉菜', '新档口']);
  });

  it('只挂饮品的档口上还压着后厨的临时项目：留在档口屏做完，不提示去吧台', () => {
    const b = board([item({ stationId: 2, stationName: '水吧', itemId: null, outlet: 'restaurant' })]);
    expect(deskStations(b).map((s) => s.name)).toContain('水吧');
    expect(barStations(b).map((s) => s.name)).toEqual(['果吧']);
  });
});

describe('新单高亮（照旧版：下单 60 秒内）', () => {
  it('下单 60 秒内算新单，满 60 秒不算；和吧台同一个时长', () => {
    const r = (ms: number): DeskRow => ({ kind: 'item', k: item({ createdAt: ago(ms) }) });
    expect(FRESH_MS).toBe(60_000);
    expect(rowFresh(r(59_000), NOW)).toBe(true);
    expect(rowFresh(r(60_000), NOW)).toBe(false);
    expect(rowFresh({ kind: 'part', p: part({ createdAt: ago(10_000) }) }, NOW)).toBe(true);
    expect(ticketFresh({ state: 'queued', createdAt: ago(59_000) }, NOW)).toBe(true);
    expect(ticketFresh({ state: 'queued', createdAt: ago(60_000) }, NOW)).toBe(false);
  });
});

describe('传菜口 F6 上菜（照旧版「待上菜」的「上菜」）', () => {
  const cellOf = (items: KitchenItem[]) => passCells(board(items), NOW)[0]!;

  it('只上做好了、还没上齐的；一道的直接上（不问）', () => {
    const done = item({ visitId: 50, tagCode: 'A8150', status: 'done', doneAt: minsAgo(1) });
    const c = cellOf([done, item({ visitId: 50, tagCode: 'A8150', status: 'cooking', startedAt: minsAgo(1) })]);
    expect(c.items).toHaveLength(2);
    expect(servableIn(c).map((k) => k.id)).toEqual([done.id]);
    expect(serveChoices(c)).toEqual([]);
    expect(servableIn(cellOf([item({ tagCode: 'A8151' })]))).toEqual([]);
  });

  it('几道的就地问：第一项「全部 n 道」，再一道一道；写还剩几份、已上了几份', () => {
    const a = item({ visitId: 52, tagCode: 'A8152', name: '宫保鸡丁', quantity: 3, servedQty: 1, status: 'done', doneAt: minsAgo(2) });
    const b = item({ visitId: 52, tagCode: 'A8152', name: '麻婆豆腐', status: 'done', doneAt: minsAgo(1) });
    const c = cellOf([a, b]);
    const opts = serveChoices(c);
    expect(opts.map((o) => o.label)).toEqual(['全部 2 道', '宫保鸡丁 ×2', '麻婆豆腐 ×1']);
    expect(opts[0]!.sub).toBe('宫保鸡丁 ×2、麻婆豆腐 ×1');
    expect(opts[1]!.sub).toBe('已上 1 份 · 中厨');
    expect(servePicked(c, 'all').map((k) => k.id)).toEqual([a.id, b.id]);
    expect(servePicked(c, `#${b.id}`).map((k) => k.id)).toEqual([b.id]);
    expect(servePicked(c, '#0')).toEqual([]);
  });
});

describe('这台屏记着看哪个（与旧版同一个键；「全部档口」另记一个）', () => {
  afterEach(() => vi.unstubAllGlobals());
  const fakeStorage = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
  };

  it('记「全部档口」不占旧版的键；记档口时清掉「全部档口」；总控两样都不记；设置不改记着的', () => {
    const s = fakeStorage();
    vi.stubGlobal('localStorage', s);
    expect(loadTab()).toBe('all');
    saveTab('every');
    expect(s.m.get(STATION_PREF)).toBeUndefined();
    expect(loadTab()).toBe('every');
    saveTab(5);
    expect(s.m.get(STATION_PREF)).toBe('5');
    expect(loadTab()).toBe(5);
    saveTab('cfg');
    expect(loadTab()).toBe(5);
    saveTab('all');
    expect(s.m.size).toBe(0);
    expect(loadTab()).toBe('all');
  });

  it('旧版记着的档口照样认；存储用不了当总控', () => {
    const s = fakeStorage();
    s.m.set(STATION_PREF, '2');
    vi.stubGlobal('localStorage', s);
    expect(loadTab()).toBe(2);
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(loadTab()).toBe('all');
    expect(() => saveTab('every')).not.toThrow();
  });
});
