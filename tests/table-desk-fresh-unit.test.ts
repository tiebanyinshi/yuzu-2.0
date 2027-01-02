// 桌台写完以后、看板还没刷新的那一小段（1 月 1 日内测复盘，2027-01-01）：结完账按 F9 说「还没结账」、清完台按回车说「待清台」、
// 转过去的桌按回车又问几位。拦的是：结账、清台、转台的结果没有先放进看板；拼台的桌只结、只转一张，把另一拨的单也弄没了。秒级，不连数据库。
import { expect } from 'vitest';
import { test } from './steps';
import type { TablesBoard } from '../src/shared/dining';
import type { TableActionResult } from '../src/shared/dining-v8115';
import { keepBill } from '../src/client/features/frontline/tableDeskBills';
import { withMoved, withSettled, withTableAction } from '../src/client/features/frontline/tableDeskFresh';

const AT = '2027-01-01T04:00:00.000Z';
const LATER = '2027-01-01T04:00:05.000Z';
const session = (id: number, tableId: number, mergedInto: number | null = null) => ({
  id,
  sessionNo: `T${id}`,
  tableId,
  guests: 2,
  guestLabel: '王先生',
  amount: 3800,
  lineCount: 1,
  pendingDishes: 1,
  mergedInto,
});
const shared = (id: number) => ({ id, sessionNo: `T${id}`, guests: 3, guestLabel: '李小姐', amount: 2000 });
const table = (id: number, x: Record<string, unknown> = {}) => ({
  id,
  name: `S${id}`,
  state: 'available',
  maintenanceReason: null,
  maintenanceUntil: null,
  stateSince: null,
  session: null,
  shared: [],
  ...x,
});
const board = (...tables: ReturnType<typeof table>[]) => ({ serverTime: AT, tables }) as unknown as TablesBoard;
const look = (b: TablesBoard) => b.tables.map((t) => [t.state, t.session?.id ?? null, ...(t.shared ?? []).map((x) => x.id)]);
const did = (kind: TableActionResult['kind'], tableId = 1, replayed = false): TableActionResult => ({ eventId: 1, tableId, kind, at: LATER, replayed });

test('结账：结掉的单先从看板上拿掉', async ({ step }) => {
  await step('只有这一张：转待清台，别的桌不动；规则关着的直接空出来', () => {
    const b = board(table(1, { session: session(5, 1) }), table(2, { session: session(6, 2) }));
    expect(look(withSettled(b, [5], true))).toEqual([
      ['dirty', null],
      ['available', 6],
    ]);
    expect(look(withSettled(b, [5], false))[0]).toEqual(['available', null]);
  });
  await step('并台的一组一起结：几张桌都转待清台', () => {
    const b = board(table(1, { session: session(5, 1) }), table(2, { session: session(6, 2, 5) }));
    expect(look(withSettled(b, [5, 6], true))).toEqual([
      ['dirty', null],
      ['dirty', null],
    ]);
  });
  await step('拼台的结一张：另一拨的单还在桌上；主单结了，拼台最早的那张顶上来', () => {
    const b = board(table(1, { session: session(5, 1), shared: [shared(7), shared(8)] }));
    expect(look(withSettled(b, [7], true))[0]!.slice(1)).toEqual([5, 8]);
    const main = withSettled(b, [5], true);
    expect(look(main)[0]!.slice(1)).toEqual([7, 8]);
    expect(main.tables[0]!.session).toMatchObject({ id: 7, tableId: 1, guests: 3, guestLabel: '李小姐', amount: 2000 });
  });
  await step('维修中的桌状态不动；看板上已经没有这张单的原样', () => {
    expect(look(withSettled(board(table(1, { state: 'maintenance', session: session(5, 1) })), [5], true))[0]).toEqual(['maintenance', null]);
    const b = board(table(1));
    expect(look(withSettled(b, [5], true))).toEqual(look(b));
  });
});

test('清台、恢复、包房结单：桌台状态先改', async ({ step }) => {
  await step('待清台的清了、维修的恢复了：可以开台', () => {
    expect(withTableAction(board(table(1, { state: 'dirty' })), did('clear'), null, true).tables[0]).toMatchObject({ state: 'available', stateSince: LATER });
    expect(withTableAction(board(table(1, { state: 'maintenance', maintenanceReason: '灯坏了' })), did('restore'), null, true).tables[0]).toMatchObject({
      state: 'available',
      maintenanceReason: null,
    });
  });
  await step('自助桌、平板手牌开的台清台：这次开台一起结束；拼台的另一拨还在', () => {
    expect(look(withTableAction(board(table(1, { session: session(5, 1) })), did('clear'), 5, true))[0]).toEqual(['available', null]);
    expect(look(withTableAction(board(table(1, { session: session(5, 1), shared: [shared(7)] })), did('clear'), 5, true))[0]).toEqual(['available', 7]);
  });
  await step('包房结单：转待清台（规则关着的直接空出来）', () => {
    const b = board(table(1, { session: session(5, 1) }));
    expect(look(withTableAction(b, did('room_close'), 5, true))[0]).toEqual(['dirty', null]);
    expect(look(withTableAction(b, did('room_close'), 5, false))[0]).toEqual(['available', null]);
  });
  await step('维修、撤销结单、按原编号查回的：不动，等重取', () => {
    const b = board(table(1, { state: 'dirty' }));
    for (const r of [did('maintenance'), did('room_reopen'), did('clear', 1, true)]) expect(withTableAction(b, r, null, true)).toBe(b);
  });
});

test('转台：单子挪到新的桌', async ({ step }) => {
  await step('原来那桌空出来，新的那桌在用餐，菜钱、待上跟着过去', () => {
    const b = withMoved(board(table(1, { session: session(5, 1) }), table(2)), 5, 2);
    expect(look(b)).toEqual([
      ['available', null],
      ['available', 5],
    ]);
    expect(b.tables[1]!.session).toMatchObject({ id: 5, tableId: 2, amount: 3800, pendingDishes: 1 });
  });
  await step('拼台的只转这一张，另一拨留在原来那桌', () => {
    const b = board(table(1, { session: session(5, 1), shared: [shared(7)] }), table(2));
    expect(look(withMoved(b, 7, 2)).map((x) => x.slice(1))).toEqual([[5], [7]]);
    expect(look(withMoved(b, 5, 2)).map((x) => x.slice(1))).toEqual([[7], [5]]);
  });
  await step('看板已经是转完以后取的、或者没有这张单：不动', () => {
    const b = board(table(1), table(2, { session: session(5, 2) }));
    expect(withMoved(b, 5, 2)).toBe(b);
    expect(withMoved(b, 9, 1)).toBe(b);
  });
});

test('选中的那张单不在了：不拿同桌另一拨的单顶上', async ({ step }) => {
  const at = (main: number | null, ...rest: number[]) => board(table(1, { session: main === null ? null : session(main, 1), shared: rest.map(shared) })).tables[0]!;
  const pick = (id: number) => ({ kind: 'shared' as const, sessionId: id });
  await step('拼台的那张结了、转走了：谁也不选', () => {
    expect(keepBill(at(5), pick(7), null)).toBe('gone');
    expect(keepBill(at(5, 8), pick(7), null)).toBe('gone');
  });
  await step('主单结了，另一拨顶上来成了主单：也不跟过去', () => expect(keepBill(at(7), null, 5)).toBe('gone'));
  await step('还在的照旧选着；主单结了、它自己成了主单的接着跟它', () => {
    const p = pick(7);
    expect(keepBill(at(5, 7), p, null)).toBe(p);
    expect(keepBill(at(5, 7), null, 5)).toBeNull();
    expect(keepBill(at(7), p, null)).toBeNull();
  });
  await step('整桌都没单了：还选着这张空桌（接着按 F9 清台）；空桌刚开了台照常选着', () => {
    expect(keepBill(at(null), pick(7), null)).toBeNull();
    expect(keepBill(at(null), null, 5)).toBeNull();
    expect(keepBill(at(5), null, null)).toBeNull();
  });
});
