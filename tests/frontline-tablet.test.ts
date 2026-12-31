// 新版平板点餐与上菜（src/client/features/frontline/tabletDeskModel.ts，docs/FRONTLINE_TABLET.md）的纯逻辑：
// 出品单按桌归成一行、「卡住了」怎么算、输入框敲的是什么、刷卡交给哪一步、人数与份数。秒级，不连数据库。
// 认读卡器、去重、恢复框里的字是共用部件 deskCard.ts 的事（tests/frontline-deskcard.test.ts）。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import type { KitchenItem, TablesBoard } from '../src/shared/dining';
import { DEFAULT_MEAL_PERIODS } from '../src/shared/dining-meals';
import {
  allStuck,
  buildRows,
  emptyNote,
  filterRows,
  matchRow,
  mealNow,
  parseGuests,
  parseInput,
  parseServeQty,
  rowKeyOf,
  rowOfTag,
  SERVE_LIMIT_MIN,
  servable,
  stepText,
  stuckOf,
  tableOf,
  tabletSwipeRoute,
  tagByDigits,
  tagInRow,
} from '../src/client/features/frontline/tabletDeskModel';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
let seq = 1;
const item = (over: Partial<KitchenItem> = {}): KitchenItem => ({
  id: seq,
  billLineId: seq++,
  orderNo: 'D001',
  visitId: 1,
  tagCode: 'A8062',
  zone: 'male',
  tableSessionId: null,
  tableName: null,
  guest: '散客',
  itemId: 1,
  name: '宫保鸡丁',
  quantity: 1,
  note: '',
  deliverTo: '',
  parts: [],
  status: 'queued',
  stationId: 1,
  stationName: '中厨',
  rushCount: 0,
  createdAt: ago(3),
  startedAt: null,
  doneAt: null,
  servedAt: null,
  postedByName: '演示',
  visitClosed: false,
  orderNote: '',
  deliverRoom: '',
  ...over,
});
type BoardTable = TablesBoard['tables'][number];
const table = (name: string, session: { id: number; guests: number } | null = null, area = '大厅'): BoardTable =>
  ({
    id: seq++,
    name,
    area,
    seats: 4,
    sortOrder: 0,
    active: true,
    state: 'available',
    session: session && {
      ...session,
      sessionNo: 'T1',
      tableId: 1,
      guestLabel: '',
      memberId: null,
      memberName: null,
      openedAt: ago(30),
      openedByName: '演示',
      amount: 0,
      lineCount: 0,
      pendingDishes: 0,
    },
  }) as unknown as BoardTable;

test('出品单按桌归成一行', async ({ step }) => {
  await step('桌台的按桌号、平板扫桌上码的按送到的桌、送客房的按房号、其余按手牌', () => {
    expect(rowKeyOf(item({ tableName: 'A01' }))).toMatchObject({ key: 't:A01', kind: 'table', label: 'A01' });
    expect(rowKeyOf(item({ deliverTo: 'B02' }))).toMatchObject({ key: 't:B02', kind: 'table', label: 'B02' });
    expect(rowKeyOf(item({ deliverRoom: '301' }))).toMatchObject({ key: 'r:301', kind: 'room', label: '房 301' });
    expect(rowKeyOf(item({ deliverTo: '房 T301' }))).toMatchObject({ key: 'r:T301', kind: 'room' });
    expect(rowKeyOf(item({ tagCode: 'A8099' }))).toMatchObject({ key: 'g:A8099', kind: 'tag', label: '手牌 A8099' });
  });
  await step('同一张桌的桌台点单与平板单合成一行；桌台开着没点菜的也列；只有退了的菜不列；排序固定', () => {
    const rows = buildRows(
      [
        item({ tableName: 'A01', status: 'done', doneAt: ago(1) }),
        item({ deliverTo: 'A01', tagCode: 'A8043' }),
        item({ tagCode: 'A8100', status: 'cancelled' }),
        item({ deliverTo: 'B01', status: 'served', servedAt: ago(1) }),
      ],
      [table('A01', { id: 9, guests: 3 }), table('A02', { id: 10, guests: 2 }), table('A03')],
      NOW,
      15,
    );
    expect(rows.map((r) => r.label)).toEqual(['A01', 'A02', 'B01']);
    const a01 = rows[0]!;
    expect(a01).toMatchObject({ guests: 3, sessionId: 9, area: '大厅' });
    expect(a01.open).toHaveLength(2);
    expect(a01.ready).toHaveLength(1);
    expect(a01.tags).toEqual(['A8062', 'A8043']);
    expect(rows[1]!.open).toHaveLength(0);
    expect(rows[2]!.tone).toBe('ok');
  });
  await step('结账离店的手牌、等叫、整单备注都记下；颜色：卡住了红、等叫或离店黄、在做蓝、上齐绿', () => {
    const [r] = buildRows([item({ deliverTo: 'A05', hold: true, visitClosed: true, orderNote: '少辣' })], [], NOW, 15);
    expect(r!.hold).toHaveLength(1);
    expect(r!.closedTags).toEqual(['A8062']);
    expect(r!.notes).toEqual(['少辣']);
    expect(r!.tone).toBe('warn');
    const [bad] = buildRows([item({ deliverTo: 'A06', createdAt: ago(20) })], [], NOW, 15);
    expect(bad!.tone).toBe('bad');
  });
  await step('客人结账走了：上过的、退了的不列（上一拨客人的），没上的照样列、提醒已结账离店', () => {
    const rows = buildRows(
      [
        item({ deliverTo: 'A07', status: 'served', visitClosed: true }),
        item({ deliverTo: 'A07', status: 'cancelled', visitClosed: true }),
        item({ deliverTo: 'A08', status: 'served', visitClosed: true }),
        item({ deliverTo: 'A08', visitClosed: true, tagCode: 'A8090' }),
      ],
      [],
      NOW,
      15,
    );
    expect(rows.map((r) => r.label)).toEqual(['A08']);
    expect(rows[0]!.items).toHaveLength(1);
    expect(rows[0]!.closedTags).toEqual(['A8090']);
  });
});

// 试营业前排查（2026-12-31）：原来只按桌名归，上一拨没划掉的菜并进新开的这一拨，新客人一坐下就显示「还差 n 道」
test('同一张桌换了客人：上一拨没划掉的菜不算新开的这一拨（按开台分）', async ({ step }) => {
  const names = (rows: ReturnType<typeof buildRows>) => rows.map((r) => [r.label, r.open.map((k) => k.name)]);
  const old = { status: 'done', doneAt: ago(60), createdAt: ago(60) } as const;
  await step('桌台开的台：上一拨结了账、又开给下一拨，只列现在这一拨的；转挂账走的（没结账、桌子已经给了别人）也不混进来', () => {
    const rows = buildRows(
      [
        item({ tableName: 'A01', tableSessionId: 8, name: '上一拨的鸡', visitClosed: true, ...old }),
        item({ tableName: 'A01', tableSessionId: 9, name: '这一拨的面' }),
        item({ tableName: 'A02', tableSessionId: 5, name: '转挂账的鱼', ...old }),
      ],
      [table('A01', { id: 9, guests: 2 }), table('A02', { id: 10, guests: 4 })],
      NOW,
      15,
    );
    expect(names(rows)).toEqual([
      ['A01', ['这一拨的面']],
      ['A02', []],
    ]);
    expect(rows[0]!.closedTags).toEqual([]);
    expect(allStuck(rows)).toEqual([]);
  });
  await step('拼台的几拨都坐在这张桌上：都列；桌台看板还没刷新、刚开的台点的菜也照样列', () => {
    const shared = { ...table('A01', { id: 9, guests: 2 }), shared: [{ id: 7, sessionNo: 'T2', guests: 1, guestLabel: '', amount: 0 }] };
    expect(names(buildRows([item({ tableName: 'A01', tableSessionId: 7, name: '拼台的粥' })], [shared], NOW, 15))).toEqual([['A01', ['拼台的粥']]]);
    expect(names(buildRows([item({ tableName: 'A01', tableSessionId: 12, name: '刚开台的面' })], [table('A01', { id: 9, guests: 2 })], NOW, 15))).toEqual([['A01', ['刚开台的面']]]);
  });
  await step('平板刷手牌开的台：同一次开台里客人先结了账，没上的照样列、写已结账离店；清了台、开给下一张手牌以后不再算', () => {
    const chicken = item({ deliverTo: 'A05', tagSessionId: 20, tagCode: 'A8061', name: '手牌的鸡', visitClosed: true, ...old });
    const [before] = buildRows([chicken], [table('A05', { id: 20, guests: 2 })], NOW, 15);
    expect(before!.open).toHaveLength(1);
    expect(before!.closedTags).toEqual(['A8061']);
    const cleared = { ...chicken, tableCleared: true };
    expect(names(buildRows([cleared, item({ deliverTo: 'A05', tagSessionId: 21, tagCode: 'A8062', name: '下一位的面' })], [table('A05', { id: 21, guests: 1 })], NOW, 15))).toEqual([
      ['A05', ['下一位的面']],
    ]);
    expect(buildRows([cleared], [table('A05')], NOW, 15)).toEqual([]);
  });
  await step('清了台但客人还在店：菜归到他的手牌一行，不并进那张桌', () => {
    const rows = buildRows([item({ deliverTo: 'A05', tagSessionId: 20, tagCode: 'A8061', name: '还没上的面', tableCleared: true })], [table('A05', { id: 22, guests: 3 })], NOW, 15);
    expect(names(rows)).toEqual([
      ['A05', []],
      ['手牌 A8061', ['还没上的面']],
    ]);
  });
  await step('没记是哪次开台的（坐在桌边用手牌点的）：客人结账走了、桌子后来又开给别人的不算；同一拨的照旧列', () => {
    const t = [table('A06', { id: 30, guests: 2 })]; // 30 分钟前开的台
    expect(names(buildRows([item({ deliverTo: 'A06', name: '早走的', visitClosed: true, ...old })], t, NOW, 15))).toEqual([['A06', []]]);
    expect(names(buildRows([item({ deliverTo: 'A06', name: '刚结账的', visitClosed: true, createdAt: ago(10) })], t, NOW, 15))).toEqual([['A06', ['刚结账的']]]);
    expect(names(buildRows([item({ deliverTo: 'A06', name: '先点后开台的', ...old })], t, NOW, 15))).toEqual([['A06', ['先点后开台的']]]);
  });
  await step('结了账、桌子还没清：没上的照样列；「结账后先待清台」开着、桌子已经清好的不再列', () => {
    const k = item({ tableName: 'A07', tableSessionId: 40, tagCode: null, name: '没上的汤', visitClosed: true, ...old });
    const dirty = { ...table('A07'), state: 'dirty' as const };
    expect(names(buildRows([k], [dirty], NOW, 15, true))).toEqual([['A07', ['没上的汤']]]);
    expect(buildRows([k], [dirty], NOW, 15, true)[0]).toMatchObject({ paid: true, closedTags: [] });
    expect(names(buildRows([k], [table('A07')], NOW, 15, false))).toEqual([['A07', ['没上的汤']]]);
    expect(buildRows([k], [table('A07')], NOW, 15, true)).toEqual([]);
  });
});

describe('卡住了（需求方 3 A：按每一步，能用现成数据算的就算）', () => {
  it('待做、制作中按下单 warnMinutes 分钟没出餐；等叫不算', () => {
    expect(stuckOf(item({ createdAt: ago(14) }), NOW, 15)).toBeNull();
    expect(stuckOf(item({ createdAt: ago(15) }), NOW, 15)?.text).toBe('下单 15 分钟还没开始做');
    expect(stuckOf(item({ status: 'cooking', createdAt: ago(20) }), NOW, 15)?.text).toBe('下单 20 分钟还没出餐');
    expect(stuckOf(item({ hold: true, createdAt: ago(40) }), NOW, 15)).toBeNull();
  });
  it(`出餐 ${SERVE_LIMIT_MIN} 分钟还没上（分次上的写已上几份）；上齐了、退了不算`, () => {
    expect(stuckOf(item({ status: 'done', doneAt: ago(4) }), NOW, 15)).toBeNull();
    expect(stuckOf(item({ status: 'done', doneAt: ago(6), quantity: 2, servedQty: 1 }), NOW, 15)?.text).toBe('出餐 6 分钟还没上（已上 1/2）');
    expect(stuckOf(item({ status: 'served', doneAt: ago(30) }), NOW, 15)).toBeNull();
    expect(stuckOf(item({ status: 'cancelled', createdAt: ago(30) }), NOW, 15)).toBeNull();
  });
  test('厨房屏停用和积压顺序', async ({ step }) => {
    await step('厨房屏停用（菜品 SKU 表第 2 批 2c，SM22）：出单就算出餐的不算「出餐几分钟还没上」', () => expect(stuckOf(item({ status: 'done', doneAt: ago(30), paper: true }), NOW, 15)).toBeNull());
    await step('全店卡住的按卡得久的排前面', () => {
      const rows = buildRows([item({ deliverTo: 'A01', createdAt: ago(16) }), item({ deliverTo: 'B01', status: 'done', doneAt: ago(9) }), item({ deliverTo: 'B01', createdAt: ago(30) })], [], NOW, 15);
      expect(allStuck(rows).map((s) => [s.row.label, s.minutes])).toEqual([
        ['B01', 30],
        ['A01', 16],
        ['B01', 9],
      ]);
    });
  });
});

test('划菜、步骤', async ({ step }) => {
  await step('只有已出餐、还有没上的份数才能划；步骤照柚子四步', () => {
    expect(servable(item({ status: 'done' }))).toBe(true);
    expect(servable(item({ status: 'done', quantity: 2, servedQty: 2 }))).toBe(false);
    expect(servable(item({ status: 'cooking' }))).toBe(false);
    expect(stepText(item({ hold: true }))).toBe('等叫');
    expect(stepText(item({ status: 'cooking' }))).toBe('制作中');
    expect(stepText(item({ status: 'done', quantity: 3, servedQty: 1 }))).toBe('已出餐 · 已上 1/3');
    expect(stepText(item({ status: 'served' }))).toBe('已上菜');
  });
  await step('上了几份：空着是全部，1 到剩余', () => {
    expect(parseServeQty('', 3)).toBe(3);
    expect(parseServeQty('2', 3)).toBe(2);
    expect(parseServeQty('4', 3)).toBeNull();
    expect(parseServeQty('0', 3)).toBeNull();
    expect(parseServeQty('两', 3)).toBeNull();
  });
  await step('人数：空着是手牌张数，1–99', () => {
    expect(parseGuests('', 3)).toBe(3);
    expect(parseGuests('5', 3)).toBe(5);
    expect(parseGuests('0', 3)).toBeNull();
    expect(parseGuests('100', 3)).toBeNull();
  });
});

describe('输入框敲的是什么', () => {
  const rows = buildRows([item({ deliverTo: 'A05', tagCode: 'A8062' }), item({ tagCode: 'B8279' })], [table('A05'), table('B01')], NOW, 15);
  const names = ['A05', 'B01', 'B10'];
  test('桌号匹配、空桌与筛选结果', async ({ step }) => {
    await step('桌号（大小写、少写 0 都行）选中那一行', () => {
      expect(matchRow('a5', rows)?.label).toBe('A05');
      expect(parseInput('A05', rows, names)).toMatchObject({ kind: 'row' });
    });
    await step('「桌号 手牌 手牌」是平板开台', () => expect(parseInput('b1 A8062 8095', rows, names)).toEqual({ kind: 'seat', table: 'B01', tags: ['A8062', '8095'] }));
    await step('手牌（全号或只敲数字）找它的菜在哪一行；没有菜的也认成手牌', () => {
      expect(rowOfTag('8062', rows)?.label).toBe('A05');
      expect(parseInput('A8062', rows, names)).toMatchObject({ kind: 'tag', code: 'A8062' });
      expect(parseInput('B8279', rows, names)).toMatchObject({ kind: 'tag', row: { label: '手牌 B8279' } });
      expect(parseInput('A8999', rows, names)).toMatchObject({ kind: 'tag', row: null });
    });
    await step('只敲数字找到的行，提示里写全号；开台只敲数字的按出品单里的手牌补全号（唯一一张才认）', () => {
      expect(parseInput('8062', rows, names)).toMatchObject({ kind: 'tag', code: 'A8062', row: { label: 'A05' } });
      expect(tagInRow('8062', rows[0]!)).toBe('A8062');
      expect(tagByDigits('8062', rows)).toBe('A8062');
      expect(tagByDigits('8999', rows)).toBeNull();
      const twin = buildRows([item({ tagCode: 'A8062' }), item({ tagCode: 'B8062' })], [], NOW, 15);
      expect(tagByDigits('8062', twin)).toBeNull();
    });
    await step('只敲一张空桌的桌号（没点菜、表里没有这一行）：在这一桌平板开台', () => expect(parseInput('b1', rows, names)).toEqual({ kind: 'seat', table: 'B01', tags: [] }));
    await step('别的按筛出来的；都对不上为 none', () => {
      expect(filterRows(rows, '手牌').map((r) => r.label)).toEqual(['手牌 B8279']);
      expect(parseInput('zzz', rows, names)).toEqual({ kind: 'none' });
    });
    await step('桌号只认一张：a1 对不上 B01，b1 认 B01；10 号桌不和 1 号混', () => {
      expect(tableOf('a1', names)).toBeNull();
      expect(tableOf('b1', names)).toBe('B01');
      expect(tableOf('b10', names)).toBe('B10');
    });
    await step('表里一行都没显示：敲了字说「没有对得上」（一张有菜的桌都没有时补半句），没敲字才写空状态', () => {
      expect(emptyNote(0, '')).toEqual({ kind: 'none' });
      expect(emptyNote(0, '   ')).toEqual({ kind: 'none' });
      expect(emptyNote(0, ' zzz ')).toEqual({ kind: 'nomatch', text: '没有对得上「zzz」的桌：现在还没有点菜的桌（空桌按 F2 平板开台）' });
      expect(emptyNote(rows.length, 'zzz')).toEqual({ kind: 'nomatch', text: '没有对得上「zzz」的桌（是空桌的话按 F2 平板开台）' });
      expect(filterRows([], 'zzz')).toEqual([]);
    });
  });
});

test('餐段与刷卡', async ({ step }) => {
  await step('表头写现在是哪一餐（柚子默认餐段）', () => {
    expect(mealNow(DEFAULT_MEAL_PERIODS, 12 * 60)?.label).toBe('午餐');
    expect(mealNow(DEFAULT_MEAL_PERIODS, 16 * 60)).toBeNull();
  });
  await step('刷卡：问手牌时填进去；问别的、正在提交时不读；平时找桌', () => {
    expect(tabletSwipeRoute({ askTitle: '平板开台 · A05', askingTags: true, busy: null })).toEqual({ kind: 'fill' });
    expect(tabletSwipeRoute({ askTitle: '退菜原因 · A05', askingTags: false, busy: null })).toMatchObject({ kind: 'busy', text: expect.stringContaining('正在「退菜原因 · A05」这一步，刷卡没有读') });
    expect(tabletSwipeRoute({ askTitle: null, askingTags: false, busy: '给 A05 划菜' })).toMatchObject({ kind: 'busy', text: expect.stringContaining('正在给 A05 划菜') });
    expect(tabletSwipeRoute({ askTitle: null, askingTags: false, busy: null })).toEqual({ kind: 'find' });
  });
});
