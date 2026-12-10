// 包房技师终端（docs/ROOM_TERMINAL.md）不要数据库的部分：暂停计时怎么顺延计划下钟、手牌号打码、
// 终端本机「结果待确认」记录只认哪几种请求（本机存储谁都能改，认不得的不列、不发）、登录后哪些账号直接进终端。

import { describe, expect, it } from 'vitest';
import { pausedMsAt, plannedEndIso, plannedEndMs } from '../src/shared/clockroom';
import { maskTag } from '../src/shared/room-terminal';
import { extendBlocked, extendOp, ORDER_URL, orderBlocked, orderOp, terminalOpLabel } from '../src/client/features/room-terminal/terminalOps';
import { homeIsRoomTerminal } from '../src/client/lib/landing';
import { type Permission, permissionsOf, ROLES } from '../src/shared/permissions';

const KEY = '0f8fad5b-d9cb-469f-a165-70867728950e';
const T0 = Date.parse('2026-12-09T10:00:00.000Z');

describe('暂停计时顺延计划下钟', () => {
  it('没暂停过：上钟 + 计划分钟；没上钟为空', () => {
    expect(plannedEndMs({ startedAt: new Date(T0), minutes: 90 }, T0 + 5_000)).toBe(T0 + 90 * 60_000);
    expect(plannedEndIso({ startedAt: null, minutes: 90 }, T0)).toBeNull();
  });

  it('已结束的几次加上正在暂停的这一次（算到此刻）；本机时间比起点早时不算负的', () => {
    const paused = new Date(T0 + 30 * 60_000).toISOString();
    expect(pausedMsAt({ pausedSeconds: 120, pausedAt: null }, T0)).toBe(120_000);
    expect(pausedMsAt({ pausedSeconds: 120, pausedAt: paused }, T0 + 35 * 60_000)).toBe(120_000 + 5 * 60_000);
    expect(pausedMsAt({ pausedSeconds: 0, pausedAt: paused }, T0)).toBe(0);
    // 暂停中：此刻往后走，计划下钟跟着往后走（剩下的时间不变）
    const s = { startedAt: new Date(T0).toISOString(), minutes: 90, pausedSeconds: 60, pausedAt: paused };
    const a = plannedEndMs(s, T0 + 31 * 60_000)!;
    const b = plannedEndMs(s, T0 + 41 * 60_000)!;
    expect(b - a).toBe(10 * 60_000);
    expect(a - (T0 + 31 * 60_000)).toBe(b - (T0 + 41 * 60_000));
  });

  it('手牌号只露后两位', () => {
    expect(maskTag('F023')).toBe('••23');
    expect(maskTag('A1088')).toBe('•••88');
    expect(maskTag('12')).toBe('12');
  });
});

describe('终端本机记录只认这几种请求', () => {
  const ok = (url: string, body: Record<string, unknown>) => terminalOpLabel({ key: KEY, method: 'POST', url, body: { clientKey: KEY, ...body } });

  it('认得的：加钟、暂停、恢复、申请、呼叫；说明按内容生成', () => {
    expect(ok('/api/room-terminal/sessions/12/extend', { expectedTotal: 19800 })).toBe('加钟（钟单 #12，¥198.00）');
    expect(ok('/api/room-terminal/sessions/12/pause', { reason: '客人去洗手间' })).toBe('暂停计时（钟单 #12：客人去洗手间）');
    expect(ok('/api/room-terminal/sessions/12/resume', { pauseId: 7, note: '' })).toBe('恢复计时（钟单 #12）');
    expect(ok('/api/room-terminal/requests', { sessionId: 12, kind: 'void', reason: '客人临时有事', detail: '' })).toBe('申请退钟（钟单 #12：客人临时有事）');
    expect(ok('/api/room-terminal/calls', { target: 'bar', note: '续一壶茶' })).toBe('呼叫水吧（续一壶茶）');
  });

  it('认不得的：别的地址、多了字段、编号对不上、方法不对、类型不对', () => {
    expect(ok('/api/frontdesk/checkouts', { expectedTotal: 1 })).toBeNull();
    expect(ok('/api/room-terminal/sessions/12/extend', { expectedTotal: 19800, itemId: 3 })).toBeNull();
    expect(ok('/api/room-terminal/sessions/12/extend', { expectedTotal: -1 })).toBeNull();
    // 恢复计时要指明哪一次暂停（旧格式不带的不认）
    expect(ok('/api/room-terminal/sessions/12/resume', { note: '' })).toBeNull();
    expect(ok('/api/room-terminal/requests', { sessionId: 12, kind: 'refund', reason: '退钱', detail: '' })).toBeNull();
    expect(ok('/api/room-terminal/calls', { target: 'manager', note: '' })).toBeNull();
    expect(terminalOpLabel({ key: KEY, method: 'POST', url: '/api/room-terminal/calls', body: { clientKey: 'x', target: 'bar', note: '' } })).toBeNull();
    expect(terminalOpLabel({ key: KEY, method: 'PUT', url: '/api/room-terminal/calls', body: { clientKey: KEY, target: 'bar', note: '' } })).toBeNull();
  });
});

describe('登录后直接进包房终端的账号', () => {
  const canOf = (role: (typeof ROLES)[number]) => {
    const set = new Set(permissionsOf({ position: null, role, duties: [] }));
    return (p: Permission) => set.has(p);
  };
  it('「包房终端」账号进终端（首页与门户都直接带过去，不停在门户）', () => {
    expect(homeIsRoomTerminal(canOf('room_terminal'))).toBe(true);
  });
  it('别的岗位都不会被带进终端：店主虽然有这项权限，照旧进会员工作台', () => {
    for (const role of ROLES.filter((r) => r !== 'room_terminal')) expect(homeIsRoomTerminal(canOf(role)), role).toBe(false);
  });
});

// 重点观察：上一笔加钟没确认不能再加；来源 PR #355 Codex 第 1 轮 P1
describe('上一笔加钟没确认，不能再加一笔', () => {
  const idle = { counting: false, sending: false, pending: [] };
  it('倒计时里、正在发都不能再加', () => {
    expect(extendBlocked(12, idle)).toBe(false);
    expect(extendBlocked(12, { ...idle, counting: true })).toBe(true);
    expect(extendBlocked(12, { ...idle, sending: true })).toBe(true);
  });
  it('本机还有这张钟没确认的加钟：不能再加；别的钟的、别的操作不挡', () => {
    expect(extendBlocked(12, { ...idle, pending: [extendOp(12, 19800, 1)] })).toBe(true);
    expect(extendBlocked(12, { ...idle, pending: [extendOp(13, 19800, 1)] })).toBe(false);
    expect(extendBlocked(12, { ...idle, pending: [{ url: '/api/room-terminal/sessions/12/pause' }] })).toBe(false);
  });
});

describe('茶水点单（第 2 批）的本机记录与「没确认不能再点」', () => {
  const KEY2 = '9a3e7a5c-3b1f-4b8c-8a6f-2d1c4e5f6a7b';
  const order = (body: Record<string, unknown>) => terminalOpLabel({ key: KEY2, method: 'POST', url: ORDER_URL, body: { clientKey: KEY2, ...body } });
  const line = { itemId: 3, quantity: 2 };
  it('认得的：出品口、几样几份、整单备注选填；说明按内容生成', () => {
    expect(order({ outlet: 'water', lines: [line, { itemId: 4, quantity: 1 }], expectedTotal: 5400 })).toBe('茶水点单（水吧 3 份，¥54.00）');
    expect(order({ outlet: 'fruit', lines: [line], orderNote: '少冰', expectedTotal: 0 })).toBe('茶水点单（果吧 2 份，¥0.00）');
    expect(orderOp('water', [line], '', 3600, 1).body).toEqual({ clientKey: expect.any(String), outlet: 'water', lines: [line], expectedTotal: 3600 });
    expect(orderOp('water', [line], '快一点', 3600, 1).summary).toBe('茶水点单（水吧 2 份，¥36.00）');
  });
  it('认不得的：带房间、单行备注、别的出品口、份数不对、空的、合计不对', () => {
    expect(order({ outlet: 'water', lines: [line], expectedTotal: 3600, roomKey: 's2' })).toBeNull();
    expect(order({ outlet: 'water', lines: [{ ...line, note: '少冰' }], expectedTotal: 3600 })).toBeNull();
    expect(order({ outlet: 'restaurant', lines: [line], expectedTotal: 3600 })).toBeNull();
    expect(order({ outlet: 'water', lines: [{ itemId: 3, quantity: 0 }], expectedTotal: 0 })).toBeNull();
    expect(order({ outlet: 'water', lines: [{ itemId: 3, quantity: 100 }], expectedTotal: 0 })).toBeNull();
    expect(order({ outlet: 'water', lines: [], expectedTotal: 0 })).toBeNull();
    expect(order({ outlet: 'water', lines: [line], expectedTotal: -1 })).toBeNull();
    expect(order({ outlet: 'water', lines: [line], expectedTotal: 3600, orderNote: 'x'.repeat(61) })).toBeNull();
  });
  it('正在发、或本机还有没确认的点单：不能再点；加钟之类的不挡', () => {
    expect(orderBlocked({ sending: false, pending: [] })).toBe(false);
    expect(orderBlocked({ sending: true, pending: [] })).toBe(true);
    expect(orderBlocked({ sending: false, pending: [orderOp('water', [line], '', 3600, 1)] })).toBe(true);
    expect(orderBlocked({ sending: false, pending: [extendOp(12, 19800, 1)] })).toBe(false);
  });
});
