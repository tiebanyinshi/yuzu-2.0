// 写完以后、看板还没刷新的那一小段（1 月 1 日内测复盘，2027-01-01）：按键认的是看板，看板上还没有刚发的牌、刚开的台、刚入住的房，
// 紧接着按的 F8、+、Delete 就落到上一位客人身上（+ 会把下一位并进别人那一组），开台后 F5、入住后 F6 说「没有」。
// 拦的是：写操作的结果没有先放进看板；看板已经是写完以后取的，又被旧结果盖回去。秒级，不连数据库。
import { expect } from 'vitest';
import { test } from './steps';
import type { TableSessionDetail, TablesBoard } from '../src/shared/dining';
import type { BoardTag, CheckinResult, FrontdeskBoard } from '../src/shared/frontdesk';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { StayDetail } from '../src/shared/rooms';
import type { UsageDetail } from '../src/shared/usages';
import { withCheckedIn, withIssued, withOpenedTable, withUsage } from '../src/client/features/frontline/deskFresh';
import { groupTags } from '../src/client/features/frontline/issueDeskModel';

const AT = '2027-01-01T04:00:00.000Z';
const LATER = '2027-01-01T04:00:05.000Z';
const visit = (id: number, groupId: number | null = null) => ({ id, groupId, groupNo: null, groupOpenCount: 1, checkedInAt: '2027-01-01T03:00:00.000Z', lineCount: 0, amountCents: 0 });
const tag = (code: string, v: ReturnType<typeof visit> | null = null) => ({ code, zone: 'male', visit: v }) as unknown as BoardTag;
const board = (...tags: BoardTag[]) => ({ serverTime: AT, tags }) as unknown as FrontdeskBoard;
const sent = (id: number, tagCode: string, groupId: number | null = null): CheckinResult['visits'][number] => ({
  id,
  visitNo: `V${id}`,
  tagCode,
  zone: 'male',
  billId: id,
  groupId,
  checkedInAt: LATER,
});
const WHO = () => ({ guestLabel: '王先生', guestCategory: '普通' });
const groupsOf = (b: FrontdeskBoard) => groupTags(b.tags).map((g) => g.tags.map((t) => t.code));

test('发牌：刚发的先放进看板', async ({ step }) => {
  await step('刚发的那张排在「在店已登记」最上面，牌不再算空牌', () => {
    const b = withIssued(board(tag('A1', visit(1)), tag('A2')), [sent(2, 'A2')], null, WHO);
    expect(groupsOf(b)).toEqual([['A2'], ['A1']]);
    expect(b.tags[1]!.visit).toMatchObject({ id: 2, billId: 2, guestLabel: '王先生', checkedInAt: LATER });
  });
  await step('一单几张是同一组', () => {
    expect(groupsOf(withIssued(board(tag('A1', visit(1)), tag('A2'), tag('A3')), [sent(2, 'A2', 9), sent(3, 'A3', 9)], null, WHO))).toEqual([['A2', 'A3'], ['A1']]);
  });
  await step('加人：被加入的那位原来是一个人来的，也算进同一组', () => {
    const b = withIssued(board(tag('A1', visit(1)), tag('A2'), tag('A3', visit(3))), [sent(2, 'A2', 9)], 1, WHO);
    expect(groupsOf(b)).toEqual([['A1', 'A2'], ['A3']]);
    expect(b.tags[0]!.visit!.groupOpenCount).toBe(2);
  });
  await step('看板已经是发牌以后取的：不盖回去（那张牌可能又换了人、已经取消）', () => {
    const fresh = { ...board(tag('A1', visit(1)), tag('A2')), serverTime: '2027-01-01T04:00:09.000Z' } as FrontdeskBoard;
    expect(withIssued(fresh, [sent(2, 'A2')], null, WHO)).toBe(fresh);
  });
  await step('那张牌上已经有人：不动', () => {
    const b = withIssued(board(tag('A2', visit(7))), [sent(2, 'A2')], null, WHO);
    expect(b.tags[0]!.visit!.id).toBe(7);
  });
});

test('开台：刚开的先放进桌台看板', async ({ step }) => {
  const detail = (id: number, x: Partial<TableSessionDetail> = {}) =>
    ({
      id,
      sessionNo: `T${id}`,
      status: 'open',
      tableId: 1,
      guests: 2,
      guestLabel: 'A1',
      member: null,
      openedAt: LATER,
      openedByName: '张',
      amount: 0,
      lines: [],
      pending: [],
      mergedInto: null,
      ...x,
    }) as unknown as TableSessionDetail;
  const tables = (session: unknown = null) =>
    ({
      serverTime: AT,
      tables: [
        { id: 1, name: 'S1', state: 'available', session, shared: [] },
        { id: 2, name: 'S2', state: 'available', session: null },
      ],
    }) as unknown as TablesBoard;
  await step('空桌变成这一次开台，别的桌不动', () => {
    const b = withOpenedTable(tables(), detail(5));
    expect(b.tables[0]!.session).toMatchObject({ id: 5, tableId: 1, guests: 2, lineCount: 0, pendingDishes: 0, memberId: null });
    expect(b.tables[1]!.session).toBeNull();
  });
  await step('拼台：原来那一拨还是主单，新的这张进拼台', () => {
    const b = withOpenedTable(tables({ id: 4 }), detail(5));
    expect(b.tables[0]!.session!.id).toBe(4);
    expect(b.tables[0]!.shared!.map((s) => s.id)).toEqual([5]);
    expect(withOpenedTable(b, detail(5)).tables[0]!.shared).toHaveLength(1);
  });
  await step('查回来时已经结了的不放回去', () => {
    const b = tables();
    expect(withOpenedTable(b, detail(5, { status: 'settled' }))).toBe(b);
  });
});

test('房态：刚入住、刚开单的先放进看板', async ({ step }) => {
  const rooms = () =>
    ({
      rooms: [
        { key: 'r1', status: 'free', hotel: { id: 1, status: 'vacant', stay: null }, usage: null },
        { key: 's2', spaceId: 2, status: 'free', hotel: null, usage: null, usageOpen: false },
      ],
    }) as unknown as RoomCenterBoard;
  await step('客房入住：这间变成在用、有入住单，F6 认得', () => {
    const b = withCheckedIn(rooms(), { id: 8, roomId: 1, status: 'open', tagCode: 'A1', memberName: null, guestLabel: '', checkedInAt: LATER, chargedAmount: 29900 } as unknown as StayDetail);
    expect(b.rooms[0]).toMatchObject({ status: 'in_use', hotel: { status: 'occupied', stay: { id: 8 } }, guestText: '手牌 A1', since: LATER, amount: 29900 });
    expect(b.rooms[1]!.status).toBe('free');
  });
  await step('计时房开单、换主手牌：这间带上使用单', () => {
    const b = withUsage(rooms(), { id: 6, spaceId: 2, status: 'open', visitId: 1, tagCode: 'A1', guests: 1, openedAt: LATER } as unknown as UsageDetail);
    expect(b.rooms[1]).toMatchObject({ status: 'in_use', usageOpen: true, usage: { id: 6 }, since: LATER });
  });
  await step('已经结束、撤了的不放回去', () => {
    const b = rooms();
    expect(withUsage(b, { id: 6, spaceId: 2, status: 'closed' } as unknown as UsageDetail)).toBe(b);
  });
});
