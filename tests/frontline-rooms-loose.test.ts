// 房态里「没有房间的钟」（QM13，店主 2026-12-04 定 A；docs/FRONTLINE_ROOMS.md 第 2.11 节）的纯逻辑：
// 列哪些钟（没有房间、房间卡片里看不到、不是泡池技师的；在钟上的在前），能排进哪些房间（空着的，加客人已经在、没经房态登记的那间）。
import { describe, expect, it } from 'vitest';
import type { BoardSession, BoardTechnician, ClockroomBoard } from '../src/shared/clockroom';
import type { RoomCard } from '../src/shared/room-center';
import { looseLabel, looseSessions, roomsForLoose } from '../src/client/features/frontline/roomDeskLoose';

const session = (id: number, x: Partial<BoardSession> = {}) =>
  ({
    id,
    sessionNo: `S${id}`,
    technicianId: 3,
    techNo: '07',
    techName: '小林',
    visitId: 70 + id,
    tagCode: `A${id}`,
    itemName: '足疗',
    minutes: 60,
    status: 'waiting',
    createdAt: `2026-12-04T10:0${id}:00.000Z`,
    plannedEnd: null,
    space: null,
    spaceVersion: 0,
    needsTagCheck: false,
    ...x,
  }) as BoardSession;
const tech = (id: number, kind = '') => ({ id, techNo: String(id), kind }) as BoardTechnician;
const board = (sessions: BoardSession[], technicians = [tech(3), tech(4, '男汤搓背')]) => ({ sessions, technicians }) as unknown as ClockroomBoard;
const room = (key: string, x: Partial<RoomCard> = {}) => ({ key, kind: 'service', spaceId: Number(key.slice(1)), code: key, name: '', status: 'free', guests: [], ...x }) as RoomCard;
const guestIn = (visitId: number, registrationId: number | null, sessions: { id: number }[] = []) => ({ visitId, registrationId, tagCode: 'X', sessions }) as unknown as RoomCard['guests'][number];

describe('没有房间的钟（QM13）', () => {
  it('只列没有房间、房间卡片里看不到、不是泡池技师的钟；在钟上的在前，再按派的先后', () => {
    const list = looseSessions(
      board([session(1), session(2, { space: { id: 9, code: 'Q1', displayName: '' } }), session(3, { status: 'serving' }), session(4, { technicianId: 4 }), session(5), session(6)]),
      // 6 号钟没有房间，但客人登记在这间、这张钟单算在登记里：房间卡片里看得到，不列
      [room('s9', { status: 'in_use', guests: [guestIn(76, 11, [{ id: 6 }])] })],
    );
    expect(list.map((s) => s.id)).toEqual([3, 1, 5]);
    expect(looseSessions(undefined, [])).toEqual([]);
  });

  it('能排进的房间：客人已经在、没经房态登记的那间在前，再是空着的；客人登记了的那间、有别人的、待清的不列', () => {
    const s = session(1, { visitId: 71 });
    const rooms = [
      room('s1'),
      room('s2', { status: 'in_use', guests: [guestIn(71, null, [{ id: 8 }])] }),
      room('s3', { status: 'in_use', guests: [guestIn(71, 12)] }),
      room('s4', { status: 'in_use', guests: [guestIn(99, null)] }),
      room('s5', { status: 'dirty' }),
      room('s6', { status: 'booked' }),
      room('h7', { kind: 'hotel' }),
    ];
    expect(roomsForLoose(rooms, s).map((r) => r.key)).toEqual(['s2', 's1', 's6']);
  });

  it('一行的写法：手牌在最前面（滴客人的手牌就选这一个钟）', () => {
    expect(looseLabel(session(1))).toBe('手牌 A1 · 07 号 小林 · 足疗 60 分钟');
  });
});
