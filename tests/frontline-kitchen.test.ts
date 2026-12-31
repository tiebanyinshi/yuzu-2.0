// 前端线第三波 · 后厨出品新版（docs/FRONTLINE_KITCHEN.md）的纯逻辑：先做哪一道、超时、哪些档口上档口屏、传菜口一格一格、
// 卡住了的、F7 撤回这块屏最近一步、Tab 换档口、敲字筛。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import {
  cellMatches,
  compareRows,
  cookReached,
  deskDishes,
  deskStations,
  nextTab,
  passCells,
  passStuck,
  rowClock,
  rowMatches,
  stationRows,
  stationSummaries,
  statusWord,
  stuckList,
  undoPlan,
  whereOf,
  placeOf,
  type DeskRow,
  type UndoStep,
} from '../src/client/features/frontline/kitchenDeskModel';
import { canLookupCard, orderCardLookup } from '../src/client/features/frontline/orderDeskCard';
import { DEFAULT_DINING_RULES, type KitchenBoard, type KitchenItem, type MenuDish } from '../src/shared/dining';
import { queuedItem } from './kitchen-fixtures';

const NOW = new Date('2026-12-01T12:00:00+08:00').getTime();
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

let seq = 0;
function item(p: Partial<KitchenItem> = {}): KitchenItem {
  seq++;
  return queuedItem({ id: seq, orderNo: `CD${seq}`, visitId: 100 + seq, tagCode: `A80${String(seq).padStart(2, '0')}`, createdAt: minsAgo(5), ...p });
}
const row = (k: KitchenItem): DeskRow => ({ kind: 'item', k });
function dish(p: Partial<MenuDish> & { id: number; stationId: number }): MenuDish {
  return { name: `菜${p.id}`, category: '', price: 1000, outlet: 'restaurant', group: '餐饮', stationName: '中厨', remaining: null, ...p } as MenuDish;
}
function board(items: KitchenItem[], p: Partial<KitchenBoard> = {}): KitchenBoard {
  return {
    serverTime: new Date(NOW).toISOString(),
    businessDate: '2026-12-01',
    rules: { ...DEFAULT_DINING_RULES, trackServed: true, warnMinutes: 15 },
    stations: [
      { id: 1, name: '中厨', sortOrder: 1, active: true, itemCount: 2 },
      { id: 2, name: '水吧', sortOrder: 2, active: true, itemCount: 1 },
      { id: 3, name: '停用的', sortOrder: 3, active: false, itemCount: 0 },
      { id: 4, name: '新档口', sortOrder: 4, active: true, itemCount: 0 },
    ],
    items,
    dishes: [dish({ id: 11, stationId: 1 }), dish({ id: 12, stationId: 1 }), dish({ id: 13, stationId: 2, outlet: 'water', group: '手作饮料', stationName: '水吧' })],
    today: { orders: 3, dishes: 5, served: 1, cancelled: 0, avgMinutes: 9 },
    parts: [],
    ...p,
  };
}

test('先做哪一道（需求方第 1 条 A）', async ({ step: checkStep }) => {
  await checkStep('加急 → 被催 → 等得最久；等叫的排最后', () => {
    const old = item({ createdAt: minsAgo(20) });
    const fresh = item({ createdAt: minsAgo(2) });
    const rushed = item({ createdAt: minsAgo(3), rushCount: 2 });
    const urgent = item({ createdAt: minsAgo(1), urgent: true });
    const held = item({ createdAt: minsAgo(30), hold: true, urgent: true });
    const sorted = [held, fresh, old, rushed, urgent].map(row).sort(compareRows);
    expect(sorted.map((r) => (r.kind === 'item' ? r.k.id : 0))).toEqual([urgent.id, rushed.id, old.id, fresh.id, held.id]);
  });
  await checkStep('档口屏只列这个档口待做、在做的后厨菜；水吧果吧、做好了的不列', () => {
    const b = board([
      item({ status: 'queued' }),
      item({ status: 'cooking', startedAt: minsAgo(1) }),
      item({ status: 'done' }),
      item({ stationId: 1, outlet: 'water' }),
      item({ stationId: 1, outlet: 'fruit' }),
      item({ stationId: 4 }),
    ]);
    expect(stationRows(b, 1)).toHaveLength(2);
    expect(stationRows(b, 4)).toHaveLength(1);
  });
});

test('等了多久、超时（需求方第 2 条：档口屏照旧一个数）', async ({ step: checkStep }) => {
  await checkStep('待做写排了几分钟，下单超过后台分钟数标红；在做写做了几分钟', () => {
    expect(rowClock(row(item({ createdAt: minsAgo(4) })), NOW, 15)).toEqual({ text: '排了 4 分钟', late: false });
    expect(rowClock(row(item({ createdAt: minsAgo(16) })), NOW, 15)).toEqual({ text: '排了 16 分钟没开始', late: true });
    expect(rowClock(row(item({ status: 'cooking', createdAt: minsAgo(16), startedAt: minsAgo(3) })), NOW, 15)).toEqual({ text: '做了 3 分钟 · 下单 16 分钟', late: true });
  });
  await checkStep('等叫的不算超时', () => expect(rowClock(row(item({ hold: true, createdAt: minsAgo(40) })), NOW, 15)).toEqual({ text: '等叫 40 分钟', late: false }));
});

test('哪些档口上档口屏（需求方第 9 条 A）', async ({ step: checkStep }) => {
  await checkStep('只出水吧饮品的档口不上；停用的不上；一道菜没挂的新档口照样上', () => expect(deskStations(board([])).map((s) => s.name)).toEqual(['中厨', '新档口']));
  await checkStep('水吧档口里排着后厨的菜（手工临时项目）时照样上', () => expect(deskStations(board([item({ stationId: 2, outlet: null })])).map((s) => s.name)).toEqual(['中厨', '水吧', '新档口']));
  await checkStep('设置页签只列后厨的菜', () => expect(deskDishes(board([])).map((d) => d.id)).toEqual([11, 12]));
  await checkStep('总控：待做、在做、等叫、超时、压在传菜口', () => {
    const b = board([
      item({ createdAt: minsAgo(20) }),
      item({ hold: true }),
      item({ status: 'cooking', startedAt: minsAgo(1) }),
      item({ status: 'done', doneAt: minsAgo(4) }),
      item({ status: 'done', doneAt: minsAgo(1) }),
    ]);
    const s = stationSummaries(b, NOW).find((x) => x.station.id === 1)!;
    expect(s).toMatchObject({ queued: 1, cooking: 1, held: 1, late: 1, pressed: 1 });
  });
});

test('传菜口：一桌、一张手牌、一个房间一格（需求方第 8 条 A）', async ({ step: checkStep }) => {
  await checkStep('桌台、送房、手牌各一格；全做好了「可以走」；做好压 3 分钟以上标压单', () => {
    const t1 = item({ tableSessionId: 7, tableName: 'A1', visitId: null, tagCode: null, status: 'done', doneAt: minsAgo(4) });
    const t2 = item({ tableSessionId: 7, tableName: 'A1', visitId: null, tagCode: null, status: 'done', doneAt: minsAgo(1) });
    const room = item({ deliverRoom: '302', status: 'cooking' });
    const g1 = item({ visitId: 900, tagCode: 'A8001', status: 'done', doneAt: minsAgo(1) });
    const g2 = item({ visitId: 900, tagCode: 'A8001', status: 'queued' });
    const water = item({ visitId: 901, tagCode: 'A8002', outlet: 'water', status: 'done' });
    const cells = passCells(board([g1, g2, room, t1, t2, water]), NOW);
    expect(cells.map((c) => [c.label, c.allReady, c.pressed, c.items.length])).toEqual([
      ['桌 A1', true, true, 2],
      ['房 302', false, false, 1],
      ['手牌 A8001', false, false, 2],
    ]);
  });
  await checkStep('厨房屏停用（菜品 SKU 表第 2 批 2c，SM22）：出单就算出餐的不标压单、不算总控的压在传菜口', () => {
    const b = board([item({ status: 'done', doneAt: minsAgo(10), paper: true })]);
    expect(passCells(b, NOW)[0]!.pressed).toBe(false);
    expect(stationSummaries(b, NOW).find((x) => x.station.id === 1)!.pressed).toBe(0);
  });
  await checkStep('出餐即算上菜开着时不标压单', () => {
    const b = board([item({ status: 'done', doneAt: minsAgo(10) })], { rules: { ...DEFAULT_DINING_RULES, trackServed: false, warnMinutes: 15 } });
    expect(passCells(b, NOW)[0]!.pressed).toBe(false);
  });
  await checkStep('上一拨客人没划掉的（桌子给了别人、清好了台）不列、也不算卡住；只结了账、桌子还没清的照列', () => {
    const old = { tableSessionId: 7, tableName: 'A1', visitId: null, tagCode: null, status: 'done' as const, doneAt: minsAgo(9), visitClosed: true };
    const b = board([
      item({ ...old, tableReused: true }),
      item({ ...old, tableSessionId: 8, tableName: 'A2' }),
      item({ tagCode: 'A8009', visitClosed: true, tableCleared: true, createdAt: minsAgo(40) }),
    ]);
    expect(passCells(b, NOW).map((c) => c.label)).toEqual(['桌 A2']);
    expect(stuckList(b, NOW).map((s) => s.text)).toEqual(['桌 A2 宫保鸡丁 ×1']);
    // 总控的「压在传菜口」和传菜口一个数（试营业前排查，2026-12-31：原来把 A1 那道旧的也算进去、标红，传菜口却没有）
    expect(stationSummaries(b, NOW).find((x) => x.station.id === 1)!.pressed).toBe(1);
  });
  await checkStep('敲手牌号、桌号筛到那一格', () => {
    const cells = passCells(board([item({ visitId: 900, tagCode: 'A8001' }), item({ tableSessionId: 3, tableName: 'B04', visitId: null, tagCode: null })]), NOW);
    expect(cells.filter((c) => cellMatches(c, 'a8001')).map((c) => c.label)).toEqual(['手牌 A8001']);
    expect(cells.filter((c) => cellMatches(c, 'ｂ04')).map((c) => c.label)).toEqual(['桌 B04']);
  });
});

describe('卡住了（需求方第 2 条 A）', () => {
  it('做好压 3 分钟以上、下单超时没做好的列出来；等叫的、水吧的不列', () => {
    const b = board([
      item({ status: 'done', doneAt: minsAgo(5), name: '口水鸡' }),
      item({ createdAt: minsAgo(20), name: '麻婆豆腐' }),
      item({ createdAt: minsAgo(20), hold: true }),
      item({ createdAt: minsAgo(20), outlet: 'water' }),
    ]);
    expect(stuckList(b, NOW).map((s) => s.sub.split('（')[0]!.split(' ·')[0])).toEqual(['做好 5 分钟还没上', '下单 20 分钟还没做好']);
  });
});

test('F7 撤回这块屏最近一步（需求方第 6 条 A）', async ({ step: checkStep }) => {
  const step = (action: 'start' | 'done', kind: 'item' | 'part' = 'item'): UndoStep => ({ stationId: 1, kind, id: 1, name: '宫保鸡丁', qty: 2, where: '手牌 A8001', action, at: NOW });
  await checkStep('开始做：在做才撤，回到待做', () => {
    expect(undoPlan(step('start'), { status: 'cooking' }, true)).toEqual({ calls: [{ from: 'cooking', servedQty: 0 }] });
    expect(undoPlan(step('start'), { status: 'done' }, true)).toHaveProperty('reason');
  });
  await checkStep('做好：已出餐的撤一下；先上了几份的不撤', () => {
    expect(undoPlan(step('done'), { status: 'done', servedQty: 0 }, true)).toEqual({ calls: [{ from: 'done', servedQty: 0 }] });
    expect(undoPlan(step('done'), { status: 'done', servedQty: 1 }, true)).toEqual({ reason: '宫保鸡丁（手牌 A8001）已经先上了 1 份，在上菜页撤回划菜' });
  });
  await checkStep('要划菜（默认，需求方第 3 条 B）：已上是服务员划的菜，不撤，写原因', () =>
    expect(undoPlan(step('done'), { status: 'served', servedQty: 2 }, true)).toEqual({ reason: '宫保鸡丁（手牌 A8001）已经上桌了（服务员划了菜），没撤；撤回划菜在上菜页做' }),
  );
  await checkStep('开着「出餐即算上菜」：已上是做好时自动记的，撤两下（先撤上菜、再撤出餐）', () => {
    expect(undoPlan(step('done'), { status: 'served', servedQty: 0 }, false)).toEqual({
      calls: [
        { from: 'served', servedQty: 0 },
        { from: 'done', servedQty: 0 },
      ],
    });
  });
  await checkStep('退了的、不在屏上的不撤', () => {
    expect(undoPlan(step('done'), { status: 'cancelled' }, true)).toEqual({ reason: '宫保鸡丁（手牌 A8001）已经退了，撤不回' });
    expect(undoPlan(step('done'), null, false)).toHaveProperty('reason');
  });
});

test('结果不确定、重新取一次时算不算已经按上了', async ({ step: checkStep }) => {
  await checkStep('开始做：在做才算', () => {
    expect(cookReached('item', 'start', 'cooking', true)).toBe(true);
    expect(cookReached('item', 'start', 'queued', true)).toBe(false);
  });
  await checkStep('一道菜做好：要划菜时做好了（或服务员已划）算；开着出餐即算上菜时已上才算', () => {
    expect(cookReached('item', 'done', 'done', true)).toBe(true);
    expect(cookReached('item', 'done', 'served', true)).toBe(true);
    expect(cookReached('item', 'done', 'done', false)).toBe(false);
    expect(cookReached('item', 'done', 'served', false)).toBe(true);
  });
  await checkStep('套餐子项单没有已上：做好了就算，开关开没开都一样', () => {
    expect(cookReached('part', 'done', 'done', true)).toBe(true);
    expect(cookReached('part', 'done', 'done', false)).toBe(true);
    expect(cookReached('part', 'done', 'cooking', false)).toBe(false);
  });
  await checkStep('状态写成店员看的字：已上写「已上」', () => {
    expect(statusWord('served')).toBe('已上');
    expect(statusWord('done')).toBe('做好了');
  });
});

test('传菜口右栏「卡住了（这个传菜口）」', async ({ step: checkStep }) => {
  await checkStep('只列压在传菜口的，下单超时的不列', () => {
    const b = board([item({ status: 'done', doneAt: minsAgo(4), name: '叉烧' }), item({ createdAt: minsAgo(20), name: '麻婆豆腐' })]);
    expect(passStuck(stuckList(b, NOW)).map((s) => s.text)).toEqual([expect.stringContaining('叉烧')]);
  });
  await checkStep('开着出餐即算上菜：没有压单', () => {
    const b = board([item({ status: 'done', doneAt: minsAgo(4) })]);
    b.rules = { ...b.rules, trackServed: false };
    expect(passStuck(stuckList(b, NOW))).toEqual([]);
  });
});

test('换档口、筛、送到哪里', async ({ step: checkStep }) => {
  await checkStep('Tab 总控 → 各档口 → 设置 → 总控，Shift+Tab 往回', () => {
    const tabs = ['all', 1, 4, 'cfg'] as const;
    expect(nextTab(tabs, 'all', 1)).toBe(1);
    expect(nextTab(tabs, 'cfg', 1)).toBe('all');
    expect(nextTab(tabs, 'all', -1)).toBe('cfg');
  });
  await checkStep('菜名首字母、手牌号、桌号都能筛，全角按半角', () => {
    const r = row(item({ name: '麻婆豆腐', tagCode: 'A8061' }));
    expect(rowMatches(r, 'mpdf')).toBe(true);
    expect(rowMatches(r, 'ａ8061')).toBe(true);
    expect(rowMatches(r, 'gbjd')).toBe(false);
  });
  await checkStep('送到哪里：桌号、房号、手牌号', () => {
    expect(whereOf({ tableName: 'A1', tagCode: null })).toBe('桌 A1');
    expect(whereOf({ tableName: null, tagCode: 'A8001', deliverRoom: '302' })).toBe('房 302');
    expect(whereOf({ tableName: null, tagCode: 'A8001' })).toBe('手牌 A8001');
    // 手牌点的菜送到桌的：厨房要看得到桌号（和厨房单一样写「A05 桌 · 手牌」）；送房的只写房号
    expect(placeOf({ tableName: null, tagCode: 'A8001', deliverTo: 'A05' })).toBe('A05 桌 · 手牌 A8001');
    expect(placeOf({ tableName: null, tagCode: 'A8001', deliverTo: '房 302', deliverRoom: '302' })).toBe('房 302');
    expect(placeOf({ tableName: 'A1', tagCode: null })).toBe('桌 A1');
  });
});

test('认刷卡：出品部厨师、吧台员也能按芯片号查（8.3.46）', async ({ step: checkStep }) => {
  const only = (perms: string[]) => (p: string) => perms.includes(p);
  await checkStep('任一出品口的点单权限、「厨房出品」或前台权限都能查', () => {
    for (const p of ['dining.kitchen', 'dining.orderRestaurant', 'dining.orderWater', 'dining.orderFruit', 'frontdesk.read']) expect(canLookupCard(only([p]))).toBe(true);
    expect(canLookupCard(only(['dining.ledger']))).toBe(false);
  });
  await checkStep('都没有的：扫了印着牌号的码照样当牌号，芯片号写明是权限的事', async () => {
    const lookup = orderCardLookup(only([]));
    await expect(lookup('A8001')).resolves.toEqual({ found: false, cardUid: 'A8001' });
    await expect(lookup('E2ECA901')).rejects.toThrow('你的岗位查不了芯片号');
  });
});
