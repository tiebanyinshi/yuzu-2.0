// 休闲娱乐刷手牌「开哪一台」（试营业前排查，2026-12-31）：TQ01 21:00 有人约，20:34 刷手牌开台，第一个仍是 TQ01「最近的空台（推荐）」，也不写有预约。
//   · 快到预约的（与开台前问「确认占用」同一个口径）排到后面、不推荐、写几点有预约，照样能选；
//   · 收拾好的在前，待清、待查的在后，别处正在开的最后；离预约还远的照常推荐，也写几点有预约。
// 秒级，不连数据库（src/client/features/frontline/leisureDeskModel.ts）。

import { expect } from 'vitest';
import { test } from './steps';
import type { RoomCard } from '../src/shared/room-center';
import { bookedSoon, openPickPrompt, openPicks, type DeskStatus, type Space } from '../src/client/features/frontline/leisureDeskModel';

// 门店时间 2027-01-01 20:34
const NOW = Date.parse('2027-01-01T12:34:00Z');
const table = (id: number) => ({ id, code: `TQ0${id}`, displayName: `台球 ${id} 号`, businessType: '台球', capacity: 4, floorCode: 'L3', priced: true, pricing: null, usage: null }) as Space;
const booked = (startsAt: string, endsAt: string) => ({ booking: { id: 1, bookingNo: 'YY1', guest: '合成客人', guests: 2, startsAt, endsAt } }) as RoomCard;
/** 门店时间 21:00–23:00 */
const AT_21 = booked('2027-01-01T13:00:00Z', '2027-01-01T15:00:00Z');
/** 门店时间 22:30–23:30 */
const AT_2230 = booked('2027-01-01T14:30:00Z', '2027-01-01T15:30:00Z');

const picks = (ids: number[], o: { rooms?: Record<number, RoomCard>; status?: Record<number, DeskStatus>; held?: Record<number, string>; refused?: number[]; now?: number } = {}) =>
  openPicks(ids.map(table), {
    room: (s) => o.rooms?.[s.id],
    status: (s) => o.status?.[s.id] ?? 'free',
    held: (s) => o.held?.[s.id],
    refused: (s) => !!o.refused?.includes(s.id),
    now: o.now ?? NOW,
  });
const shown = (list: ReturnType<typeof picks>) => list.map((x) => `${x.space.code} ${x.sub}`);

test('开哪一台：快到预约的排后面、不推荐、写几点有预约', async ({ step }) => {
  await step('走店碰到的：TQ01 21:00 有预约，20:34 开台推荐 TQ02，TQ01 排到最后、照样能选', () => {
    const list = picks([1, 2, 3], { rooms: { 1: AT_21 } });
    expect(shown(list)).toEqual(['TQ02 最近的空台（推荐）', 'TQ03 空闲', 'TQ01 21:00 有预约']);
    expect(openPickPrompt(list)).toBe('开哪一台？回车开第一台（最近的空台）');
  });
  await step('与开台前问「确认占用」同一个口径：差 1 小时整不算快到，差 59 分就算；预约时间过了、客人还没到店的也算', () => {
    const at = (now: string) => picks([1, 2], { rooms: { 1: AT_21 }, now: Date.parse(now) }).map((x) => x.space.code);
    for (const [now, soon] of [
      ['2027-01-01T12:00:00Z', false],
      ['2027-01-01T12:01:00Z', true],
      ['2027-01-01T13:10:00Z', true],
      ['2027-01-01T15:00:00Z', false],
    ] as const) {
      expect(bookedSoon(AT_21, Date.parse(now)), now).toBe(soon);
      expect(at(now), now).toEqual(soon ? ['TQ02', 'TQ01'] : ['TQ01', 'TQ02']);
    }
  });
  await step('离预约还远的照常推荐，也写几点有预约；预约已经过完的不写', () => {
    expect(shown(picks([1, 2], { rooms: { 1: AT_2230, 2: AT_2230 } }))).toEqual(['TQ01 最近的空台（推荐），22:30 有预约', 'TQ02 22:30 有预约']);
    expect(shown(picks([1], { rooms: { 1: AT_21 }, now: Date.parse('2027-01-01T15:30:00Z') }))).toEqual(['TQ01 最近的空台（推荐）']);
  });
  await step('门店系统刚说过有预约、页面上还没看到的（刚约的）一样排后面', () => {
    expect(shown(picks([1, 2], { refused: [1] }))).toEqual(['TQ02 最近的空台（推荐）', 'TQ01 一小时内有预约']);
  });
});

test('开哪一台：待清、待查、别处正在开的', async ({ step }) => {
  await step('收拾好的 → 待清、待查 → 快到预约的 → 别处正在开的；先后之外照原来的台号顺序', () => {
    const list = picks([1, 2, 3, 4, 5, 6], { rooms: { 1: AT_21, 4: AT_21 }, status: { 2: 'dirty', 3: 'inspect', 4: 'dirty' }, held: { 5: '收银台 1 正在开' } });
    expect(shown(list)).toEqual(['TQ06 最近的空台（推荐）', 'TQ02 待清，还没收拾', 'TQ03 待查', 'TQ01 21:00 有预约', 'TQ04 21:00 有预约，待清，还没收拾', 'TQ05 收银台 1 正在开']);
  });
  await step('只剩快到预约的：不写推荐，那一句先说清会再问一次', () => {
    const list = picks([1, 2], { rooms: { 1: AT_21, 2: AT_21 } });
    expect(shown(list)).toEqual(['TQ01 21:00 有预约', 'TQ02 21:00 有预约']);
    expect(openPickPrompt(list)).toBe('开哪一台？回车开第一台（空台都快到预约的时间了，会先问一句）');
  });
  await step('空台超过 9 台：后面的敲台号', () => {
    expect(openPickPrompt(picks([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBe('开哪一台？回车开第一台（最近的空台）；后面的敲台号');
  });
});
