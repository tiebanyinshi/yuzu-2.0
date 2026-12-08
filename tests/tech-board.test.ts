// 回测整改 P09（回测 4-2，docs/YUZU_REQ_V820.md 第 10 节）：技师上钟轮播的数据——排钟顺序、在钟的项目与房间、房间所在区域、
// 下一位排钟；不列休息以外不在岗的；只读，「技师上钟轮播」「钟房」「上钟播报」任一项都能看，都没有的不行；新权限进了有「上钟播报」的岗位的建议权限。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClockroomBoard } from '../src/shared/clockroom';
import type { TechBoardView } from '../src/shared/tech-board';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let backoffice: string;
let foot = 0;
let roomId = 0;
const tech: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成足浴区,Sample Foot,合成样例'].join('\r\n');
const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,F,F312,足浴,4,合成足浴间,,合成 F312,'].join('\r\n');
const board = async (cookie = ctx.clerk) => api<TechBoardView>(ctx.app, cookie, 'GET', '/api/tech-board');
const state = (no: string, action: string, extra: Record<string, unknown> = {}) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action, ...extra });
const clock = async () => (await api<ClockroomBoard>(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'tbhq', displayName: '后勤', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  backoffice = await login(ctx.app, 'tbhq');
  for (const [kind, csv] of [
    ['zones', ZONES_CSV],
    ['spaces', SPACES_CSV],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  roomId = ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body.spaces as { id: number; code: string }[]).find((s) => s.code === 'F312')!.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'B', from: 1, to: 10, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 60, technicianRequired: true, price: 12800 });
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  for (const [no, name] of [
    ['21', '张小明'],
    ['22', '李婷'],
    ['23', '王芳'],
    ['24', '赵敏'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name, gender: 'female', grade: 'professional' });
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true, requireTechnician: false })).status).toBe(200);
  for (const no of ['21', '22', '23']) expect((await state(no, 'sign_in')).status).toBe(200);
  const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'B001', zone: 'female' }] });
  const d = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    quantity: 1,
    startNow: true,
    itemId: foot,
    expectedTotal: 12800,
    callType: 'rotation',
    visitId: v.body.visits[0].id,
    technicianId: tech['21'],
    spaceId: roomId,
  });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
});
afterAll(async () => ctx.close());

describe('技师上钟轮播（P09）', () => {
  it('排钟顺序、在钟的项目、房间与区域、下一位；没上牌的不列；不带客人信息', async () => {
    const r = await board();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const b = r.body;
    expect(b.techs.map((t) => t.techNo)).not.toContain('24');
    const serving = b.techs.find((t) => t.techNo === '21')!;
    expect(serving.status).toBe('serving');
    expect(b.techs.filter((t) => t.status === 'idle').map((t) => t.techNo)).toEqual(['22', '23']);
    // 队列里的按位置排在前面
    const positions = b.techs.filter((t) => t.position !== null).map((t) => t.position!);
    expect(positions).toEqual([...positions].sort((x, y) => x - y));
    expect(b.next).toEqual({ techNo: '22', name: '李婷' });
    expect(b.sessions).toHaveLength(1);
    expect(b.sessions[0]).toMatchObject({ technicianId: tech['21'], itemName: '足疗', status: 'serving', room: 'F312', area: '三层', minutes: 60, clocks: 1 });
    expect(b.items).toEqual(['足疗']);
    expect(b.areas).toEqual(['三层']); // 空间没挂区域的写楼层
    expect(JSON.stringify(b)).not.toContain('B001');
  });

  it('只读：钟房的岗位能看；都没有的看不到；新权限进了有「上钟播报」的岗位的建议权限', async () => {
    expect((await board(backoffice)).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/tech-board', {})).status).toBe(404);
    const rows = await ctx.sql<{ positionKey: string }[]>`
      SELECT a.position_key FROM position_suggestions a
      WHERE a.permission = 'technician.announce'
        AND NOT EXISTS (SELECT 1 FROM position_suggestions b WHERE b.position_key = a.position_key AND b.permission = 'technician.board')`;
    expect(rows).toEqual([]);
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_suggestions WHERE permission = 'technician.board'`;
    expect(n!.n).toBeGreaterThan(0);
  });
});

// 8.3.44（docs/FRONTLINE_CLOCKROOM_API.md 第 6、7 项，docs/FRONTLINE_SCREENS_API.md 第 2、4–7 项）
describe('钟房与大屏补的接口（8.3.44）', () => {
  it('派了没到房：大屏带最新叫号（手牌、项目、第一次叫的时刻）与每张钟单第一次叫号的时刻；在钟上、派了没到的不能暂离、下牌；重叫已到房的拒绝', async () => {
    const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'B002', zone: 'female' }] });
    const d = await api<ClockroomBoard>(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      quantity: 1,
      startNow: false,
      itemId: foot,
      expectedTotal: 12800,
      callType: 'rotation',
      visitId: v.body.visits[0].id,
      technicianId: tech['22'],
      spaceId: roomId,
    });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const w = d.body.sessions.find((s) => s.technicianId === tech['22'])!;
    expect(w.status).toBe('waiting');
    const dispatchCall = d.body.calls.find((c) => c.sessionId === w.id)!;
    expect(dispatchCall).toMatchObject({ kind: 'dispatch', sessionStatus: 'waiting', arrivedAt: null });

    const b = (await board()).body;
    expect(b.sessions.find((s) => s.id === w.id)!.calledAt).toBe(new Date(dispatchCall.at).toISOString());
    expect(b.latestCall).toMatchObject({ sessionId: w.id, text: dispatchCall.text, recalled: false, itemName: '足疗', tagCode: 'B002', room: 'F312' });
    expect(b.latestCall!.firstCalledAt).toBe(new Date(dispatchCall.at).toISOString());

    // 重叫：最新叫号写重叫，第一次叫的时刻不变
    const again = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/calls', { technicianId: tech['22'], sessionId: w.id });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const b2 = (await board()).body;
    expect(b2.latestCall).toMatchObject({ sessionId: w.id, recalled: true, firstCalledAt: b.latestCall!.firstCalledAt });

    // 钟房第 6 项：派了没到房的、在钟上的，暂离、下牌都拦（以前只拦休假、停牌）
    for (const no of ['22', '21']) {
      for (const action of ['rest', 'sign_out']) {
        const r = await state(no, action, action === 'rest' ? { reason: '用餐' } : {});
        expect(r.status, `${no} ${action}`).toBe(409);
        expect(r.body.error.code).toBe('TECHNICIAN_BUSY');
      }
    }
    expect((await clock()).technicians.find((t) => t.id === tech['21'])).toMatchObject({ state: 'on', away: null });

    // 到房上钟：最新叫号清掉；播报记录里这一张写已到房、到房时刻
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${w.id}/start`, {})).status).toBe(200);
    expect((await board()).body.latestCall).toBeNull();
    const started = (await clock()).calls.filter((c) => c.sessionId === w.id);
    expect(started.length).toBe(2);
    for (const c of started) expect(c).toMatchObject({ sessionStatus: 'serving', arrivedAt: expect.any(String) });
    // 大屏第 2 项：已经到房的带着钟单重叫拒绝，不记叫号
    const no = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/calls', { technicianId: tech['22'], sessionId: w.id });
    expect(no.status).toBe(409);
    expect(no.body.error.code).toBe('CALL_NOT_WAITING');
    expect((await clock()).calls.filter((c) => c.sessionId === w.id)).toHaveLength(2);

    // 下钟以后播报记录照旧看得到到房的时刻（大屏第 4 项）
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${w.id}/finish`, {})).status).toBe(200);
    const done = (await clock()).calls.filter((c) => c.sessionId === w.id);
    expect(done.map((c) => c.sessionStatus)).toEqual(['done', 'done']);
    expect(done[0]!.arrivedAt).toBe(started[0]!.arrivedAt);
  });

  it('暂离中的技师带回来排第几位（照后台「暂离回来排哪」）、原因、几点开始的', async () => {
    expect((await state('24', 'sign_in')).status).toBe(200);
    const before = (await clock()).technicians.find((t) => t.id === tech['23'])!;
    expect(before.state).toBe('on');
    expect((await state('23', 'rest', { reason: '用餐' })).status).toBe(200);
    // 默认「排到队尾」：回来排在本工种在岗的人后面
    const onCount = (await clock()).technicians.filter((t) => t.state === 'on').length;
    const away = (await clock()).technicians.find((t) => t.id === tech['23'])!;
    expect(away).toMatchObject({ state: 'rest', position: null, away: { position: onCount + 1, reason: '用餐' } });
    expect(Date.parse(away.away!.since!)).toBeGreaterThan(Date.now() - 60_000);
    // 改成「回到原位」：写原来的位置（排在后上牌的 24 号前面）
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', { backToEnd: false })).status).toBe(200);
    const kept = (await clock()).technicians.find((t) => t.id === tech['23'])!;
    expect(kept.away!.position).toBe(before.position);
    expect((await state('23', 'back')).status).toBe(200);
    expect((await clock()).technicians.find((t) => t.id === tech['23'])).toMatchObject({ state: 'on', position: before.position, away: null });
    await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', { backToEnd: true });
  });
});
