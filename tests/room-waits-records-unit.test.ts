// 排队等房：排队记录一行怎么写、留了房的那一行怎么提醒员工（店主 2026-12-18，docs/ROOM_WAITS.md 第 8 节，PW3–PW8）。秒级，纯函数。

import { describe, expect, it } from 'vitest';
import { WAIT_INFORM_ALERT_MINUTES, heldNotice, waitRecordSummary, waitResultText, whereText, type WaitStep } from '../src/shared/room-waits';

const TZ = 'Asia/Shanghai';
const T0 = Date.parse('2026-12-18T06:00:00Z'); // 门店 14:00
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

describe('留了房的那一行（PW5、PW7）', () => {
  const held = { status: 'held' as const, heldAt: at(0), informedAt: null, informedBy: null };

  it('还排着的不写', () => {
    expect(heldNotice({ ...held, status: 'waiting', heldAt: null }, T0, TZ)).toBeNull();
  });
  it('刚留出来：写还没通知客人，不变红', () => {
    expect(heldNotice(held, T0 + 30_000, TZ)).toEqual({ minutes: 0, text: '刚留出来，还没通知客人', late: false });
  });
  it(`留满 ${WAIT_INFORM_ALERT_MINUTES} 分钟还没通知：变红`, () => {
    expect(heldNotice(held, T0 + (WAIT_INFORM_ALERT_MINUTES - 1) * 60_000, TZ)).toMatchObject({ late: false, text: '已留 4 分钟，还没通知客人' });
    expect(heldNotice(held, T0 + WAIT_INFORM_ALERT_MINUTES * 60_000, TZ)).toMatchObject({ late: true, text: '已留 5 分钟，还没通知客人' });
  });
  it('通知过的写谁、几点（门店时区），不变红', () => {
    expect(heldNotice({ ...held, informedAt: at(3), informedBy: '合成前台' }, T0 + 20 * 60_000, TZ)).toEqual({ minutes: 20, text: '合成前台 14:03 已通知客人', late: false });
  });
  it('客人在哪：在房间、床位上写房号，不在的按手牌找', () => {
    expect(whereText('H201')).toBe('客人现在在 H201');
    expect(whereText(null)).toBe('客人不在房间、床位上，按手牌找');
  });
});

describe('排队记录一行（PW6、PW8）', () => {
  const base = { tagCode: 'Q001', itemName: '合成 SPA', position: 2, createdAt: at(0), endedAt: null as string | null };
  const step = (kind: WaitStep['kind'], min: number, room: string | null = null): WaitStep => ({ kind, at: at(min), room, staff: null });

  it('还排着：已等几分钟（到现在）', () => {
    expect(waitRecordSummary({ ...base, status: 'waiting', steps: [step('create', 0)] }, T0 + 12 * 60_000)).toMatchObject({
      text: '手牌 Q001 排第 2 位等「合成 SPA」，已等 12 分钟',
      result: '排着',
      room: '',
      waitedMinutes: 12,
    });
  });
  it('留了房：等到第一次留房为止；最后一次留房以后通知过才算通知了', () => {
    const steps = [step('create', 0), step('hold', 8, 'S301'), step('informed', 9, 'S301'), step('release', 10, 'S301'), step('hold', 15, 'S302')];
    const r = waitRecordSummary({ ...base, status: 'held', steps }, T0 + 30 * 60_000);
    expect(r).toMatchObject({ text: '手牌 Q001 排第 2 位等「合成 SPA」，等了 8 分钟留到 S301', result: '留了房，还没通知客人', room: 'S302', informed: false, waitedMinutes: 8 });
    const again = waitRecordSummary({ ...base, status: 'held', steps: [...steps, step('informed', 16, 'S302')] }, T0 + 30 * 60_000);
    expect(again).toMatchObject({ result: '留了房，已通知客人', informed: true });
  });
  it('进了房：房间写进的那间', () => {
    const steps = [step('create', 0), step('hold', 5, 'S301'), step('done', 7, 'S301')];
    expect(waitRecordSummary({ ...base, status: 'done', endedAt: at(7), steps }, T0 + 60 * 60_000)).toMatchObject({
      text: '手牌 Q001 排第 2 位等「合成 SPA」，等了 5 分钟留到 S301，进了 S301',
      result: '已进房',
      room: 'S301',
    });
  });
  it('没留到房就结束：等到结束为止', () => {
    expect(waitRecordSummary({ ...base, status: 'cancelled', endedAt: at(6), steps: [step('create', 0), step('cancelled', 6)] }, T0 + 60 * 60_000)).toMatchObject({
      text: '手牌 Q001 排第 2 位等「合成 SPA」，等了 6 分钟没留到房',
      result: '已取消',
      waitedMinutes: 6,
    });
  });
  it('结果几种写法', () => {
    expect(['waiting', 'held', 'done', 'cancelled', 'left'].map((s) => waitResultText(s as never, false))).toEqual(['排着', '留了房，还没通知客人', '已进房', '已取消', '已离店']);
  });
});
