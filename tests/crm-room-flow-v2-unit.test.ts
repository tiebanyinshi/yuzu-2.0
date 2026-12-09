// CRM 房态第二份文档（店主 2026-12-09《房态优化需求开发文档》，docs/CRM_ROOM_FLOW.md 第 13–16 节）页面的纯逻辑，不要数据库：
// 需求 4 卡片上的技师状态（待上钟 → 已上钟 N 分钟）、需求 8 人数只写几位。
import { describe, expect, it } from 'vitest';
import type { RoomCard as Room, RoomSessionView } from '../src/shared/room-center';
import { doneTechNos, occupancyText, techStatusOf } from '../src/client/features/frontline/roomDeskCrm';

const T0 = Date.parse('2026-12-09T10:00:00Z');
const MIN = 60_000;
const sess = (id: number, techNo: string, p: Partial<RoomSessionView> = {}) => ({ id, techNo, status: 'waiting', startedAt: null, plannedEnd: null, needsTagCheck: false, ...p }) as RoomSessionView;
const room = (...guests: RoomSessionView[][]) => ({ guests: guests.map((sessions) => ({ sessions })) }) as unknown as Room;

describe('需求 4 卡片上的技师状态', () => {
  it('派了没上「S401 待上钟」，上了钟「S401 已上钟 N 分钟」（按上钟时刻、往下取整），做完的不列', () => {
    const r = room(
      [sess(1, 'S401'), sess(2, 'S402', { status: 'serving', startedAt: new Date(T0 - 12.7 * MIN).toISOString(), plannedEnd: new Date(T0 + 78 * MIN).toISOString() })],
      [sess(3, 'S403', { status: 'done' })],
    );
    const list = techStatusOf(r, T0);
    expect(list.map((t) => t.text)).toEqual(['S401 待上钟', 'S402 已上钟 12 分钟']);
    expect(list.map((t) => t.left)).toEqual([null, 78]);
    // 时间往前走，已上钟的分钟数跟着走；超了计划下钟为负
    expect(techStatusOf(r, T0 + 90 * MIN)[1]).toMatchObject({ text: 'S402 已上钟 102 分钟', left: -12 });
  });

  it('要技师到房核对的标出来；钟都做完了只列做过的技师（同一位只写一次）', () => {
    expect(techStatusOf(room([sess(1, 'S401', { needsTagCheck: true })]), T0)[0]!.needsCheck).toBe(true);
    const done = room([sess(1, 'S401', { status: 'done' }), sess(2, 'S401', { status: 'done' })], [sess(3, 'S405', { status: 'done' })]);
    expect(techStatusOf(done, T0)).toEqual([]);
    expect(doneTechNos(done)).toEqual(['S401', 'S405']);
  });
});

describe('需求 8 人数只写几位', () => {
  it('在用的写「N 位」（不写几人房），空着的写几人间，没填的不写', () => {
    const r = (status: Room['status'], capacity: number | null, n: number) => ({ status, capacity, guests: Array.from({ length: n }, () => ({})) }) as unknown as Room;
    expect(occupancyText(r('in_use', 2, 1))).toBe('1 位');
    expect(occupancyText(r('in_use', null, 3))).toBe('3 位');
    expect(occupancyText(r('free', 2, 0))).toBe('2 人间');
    expect(occupancyText(r('free', null, 0))).toBeNull();
  });
});
