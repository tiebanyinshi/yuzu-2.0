// 康美部的账户（FT-13）换房被拦时的说法（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 60 节；Codex 审查 P1），不要数据库：
// 房里客人与钟单号（ROOM_IN_USE）、预约的单号与客人（ROOM_BOOKED）、维修原因（ROOM_MAINTENANCE）、占用原因（ROOM_BLOCKED，第 70 节）、项目名称（ROOM_NOT_FOR_ITEM）不写，details 不带；
// 别的拦法原样（手牌号、房号、房型康美部本来看得到）；钟房、前厅的账户原样。连库的那一半在 tests/kangmei-room-dispatch.test.ts「换房」。
import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/server/lib/context';
import { AppError, conflict, unprocessable } from '../src/server/lib/errors';
import { refuseAsStatusOnly, statusOnlyRefusal } from '../src/server/modules/room-center-cards';

const km = { role: 'staff', position: 'kangmei.staff', duties: [] } as unknown as Actor;
const desk = { role: 'staff', position: 'front.staff', duties: [] } as unknown as Actor;

const leaky = [
  conflict('ROOM_IN_USE', 'S711 这个时段已有有效订单：ZD-SYN-1（王合成（手牌 K001），10:00–11:30）', { conflicts: [{ no: 'ZD-SYN-1', guest: '王合成' }] }),
  conflict('ROOM_BOOKED', 'S711 这个时段已有预约 YY-SYN-1（合成预约客，10:00–12:00），不能再排', { conflicts: [{ no: 'YY-SYN-1', guest: '合成预约客' }] }),
  conflict('ROOM_MAINTENANCE', 'S711 在维修（合成：空调漏水），不参与自动派房：要用请手动选这间，或换一间'),
  conflict('ROOM_BLOCKED', 'S711 占用中（合成：留给老板的朋友）：不能安排项目、开房、计费，取消占用以后才能用，请换一间'),
  unprocessable('ROOM_NOT_FOR_ITEM', '「合成全身康疗」只能在 SPA 房做，S711 不行'),
];

describe('康美部换房被拦时的说法', () => {
  it('五种会带出客人、预约、维修与占用原因、项目的拦法：照样拦（同一个代码、同一个状态），说法只写房号，不带 details', () => {
    for (const e of leaky) {
      const r = statusOnlyRefusal(e, 'S711 · 合成SPA 甲') as AppError;
      expect(r).toBeInstanceOf(AppError);
      expect([r.status, r.code]).toEqual([e.status, e.code]);
      expect(r.message.startsWith('S711 · 合成SPA 甲 ')).toBe(true);
      expect(r.message).not.toMatch(/ZD-SYN|YY-SYN|王合成|合成预约客|空调漏水|老板的朋友|合成全身康疗/);
      expect(r.details).toBeUndefined();
    }
  });

  it('别的拦法与不是业务错误的原样', () => {
    const full = conflict('ROOM_FULL', '已达房间人数上限：S711 核定 2 人，现在 2 位（手牌 K001、K002）');
    expect(statusOnlyRefusal(full, 'S711')).toBe(full);
    const crash = new Error('connection reset');
    expect(statusOnlyRefusal(crash, 'S711')).toBe(crash);
  });

  it('只对康美部的账户改说法；前厅、钟房的照旧全写', () => {
    const e = leaky[1]!;
    expect(() => refuseAsStatusOnly(desk, { label: 'S711' })(e)).toThrow(e);
    let thrown: unknown;
    try {
      refuseAsStatusOnly(km, { label: 'S711' })(e);
    } catch (x) {
      thrown = x;
    }
    expect(thrown).not.toBe(e);
    expect((thrown as AppError).code).toBe('ROOM_BOOKED');
    expect((thrown as AppError).message).not.toContain('YY-SYN-1');
  });
});
