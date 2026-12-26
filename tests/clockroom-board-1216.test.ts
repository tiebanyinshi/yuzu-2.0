// 技师板块第 1 批（docs/TECH_1216.md 第 3 节）：看板接口多给的轮次、上牌时刻、在牌上的分钟数、各工种缺技师，与「技师查询」（F8）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { checkinTag, seqTag, addTechnician } from './desk-kit';

let ctx: TestContext;
let foot: number;
let massage: number;
let tagNo = 0;
const tech: Record<string, number> = {};

type Tech = { id: number; techNo: string; rounds: { callType: string }[]; signedInAt: string | null; onBoardMinutes: number };
type Board = { technicians: Tech[]; sessions: { id: number; technicianId: number }[]; shortage: { kind: string; orders: number; idle: number; short: number }[]; pending: unknown[] };
const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as Board;
const techOf = async (no: string) => (await board()).technicians.find((t) => t.techNo === no)!;
const state = (no: string, action: string, reason?: string) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action, ...(reason ? { reason } : {}) });
const enter = async () => (await checkinTag(ctx, seqTag('J', ++tagNo), { zone: 'female' })).id;
const lookup = (no: string, cookie = ctx.clerk) => api(ctx.app, cookie, 'GET', `/api/clockroom/technicians/${tech[no]}/lookup`);

beforeAll(async () => {
  ctx = await setup();
  // 用例按「今天」查，点到白板那条又补一条 4 小时前的上牌：切换点挪到离现在最远的整点（至少 6 小时），整个文件不跨营业日（R40）
  await pinBusinessDayAwayFromNow(ctx);
  await createStaff(ctx.sql, { username: 'dispatch', displayName: '钟房', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'J', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  const add = async (body: Record<string, unknown>) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { technicianRequired: true, ...body });
    expect(r.status).toBe(200);
    return r.body.items.find((i: { name: string }) => i.name === body.name).id as number;
  };
  foot = await add({ name: '足疗', category: '足疗', price: 12800, durationMinutes: 60 });
  massage = await add({ name: '推拿', category: '推拿', price: 15800, durationMinutes: 60 });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/technician-admin/kinds', { kinds: ['足浴', '按摩'] })).status).toBe(200);
  for (const [no, kind, skills] of [
    ['21', '足浴', ['足疗']],
    ['22', '足浴', ['足疗']],
    ['23', '按摩', ['推拿']],
  ] as const) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional', skills, kind, phone: '13800001234' });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true, requireTechnician: false })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('看板：轮次、上牌时刻、在牌上的分钟数', async ({ step }) => {
  await step('上牌记下第一次上牌的时刻；没上过牌的为空、0 分钟、0 轮', async () => {
    expect((await state('21', 'sign_in')).status).toBe(200);
    expect((await state('22', 'sign_in')).status).toBe(200);
    const t = await techOf('21');
    expect(t.signedInAt).not.toBeNull();
    expect(t.onBoardMinutes).toBeGreaterThanOrEqual(0);
    expect(t.rounds).toEqual([]);
    expect(await techOf('23')).toMatchObject({ signedInAt: null, onBoardMinutes: 0, rounds: [] });
  });

  await step('上了钟的钟单一张一轮，按上钟方式记；派了没上钟的不算', async () => {
    const v = await enter();
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: v,
      itemId: foot,
      quantity: 1,
      technicianId: tech['21'],
      callType: 'designated',
      startNow: true,
      expectedTotal: 12800,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await techOf('21')).rounds.map((x) => x.callType)).toEqual(['designated']);
    const v2 = await enter();
    const w = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: v2,
      itemId: foot,
      quantity: 1,
      technicianId: tech['22'],
      callType: 'rotation',
      startNow: false,
      expectedTotal: 12800,
    });
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    expect((await techOf('22')).rounds).toEqual([]);
  });
});

test('看板：各工种缺技师（JF2）', async ({ step }) => {
  await step('前台点了没派的单按会做的人归工种：按摩没人在牌上就缺 1；足浴的人都在忙也缺', async () => {
    const v = await enter();
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/charges`, {
      clientKey: randomUUID(),
      lines: [
        { itemId: massage, quantity: 1 },
        { itemId: foot, quantity: 1 },
      ],
      expectedTotal: 15800 + 12800,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const b = await board();
    expect(b.pending.length).toBe(2);
    expect(b.shortage).toEqual([expect.objectContaining({ kind: '足浴', orders: 1, idle: 0, short: 1 }), expect.objectContaining({ kind: '按摩', orders: 1, idle: 0, short: 1 })]);
    // 按摩的上牌、空闲了就不缺
    expect((await state('23', 'sign_in')).status).toBe(200);
    expect((await board()).shortage.find((s) => s.kind === '按摩')).toMatchObject({ idle: 1, short: 0 });
  });
});

test('技师查询（F8）', async ({ step }) => {
  await step('今天的班、每一钟、近 7 天出勤：今天在最后、几轮照钟单算', async () => {
    const r = await lookup('21');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.days).toHaveLength(7);
    expect(r.body.days[6]).toMatchObject({ date: r.body.businessDate, rounds: 1, rest: false, leave: false });
    expect(r.body.signedInAt).not.toBeNull();
    expect(r.body.clocks).toEqual([expect.objectContaining({ callType: 'designated', itemName: '足疗', status: 'serving' })]);
    expect(r.body.shift).toBeNull();
  });

  await step('打码电话同名册：只给能维护名册或看技师电话的；没这两样的钟房看不到', async () => {
    expect((await lookup('21', ctx.owner)).body.profile.phoneMasked).toBe('138 **** 1234');
    expect((await lookup('21')).body.profile.phoneMasked).toBeNull();
  });

  await step('今天休假的记成请假；没有钟房权限的不能查；不存在的技师 404', async () => {
    expect((await state('23', 'sign_out')).status).toBe(200);
    const leave = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech['23']}/state`, { action: 'leave', reason: '事假：家里有事', clientKey: randomUUID() });
    expect(leave.status, JSON.stringify(leave.body)).toBe(200);
    expect((await lookup('23')).body.days[6]).toMatchObject({ leave: true, rounds: 0 });
    const other = await login(ctx.app, 'dispatch');
    expect((await api(ctx.app, other, 'GET', `/api/clockroom/technicians/${tech['21']}/lookup`)).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom/technicians/999999/lookup')).status).toBe(404);
  });
});

test('只有「项目安排」或「泡池」的看板不带第 1 批加的客人与钟数（Codex P1，PR #729）', async ({ step }) => {
  const hire = async (username: string, position: string) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
    return login(ctx.app, username);
  };
  await step('钟房照常有候排、缺技师、轮次与上牌时刻', async () => {
    const full = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as Record<string, unknown> & Board;
    expect(full).toHaveProperty('awaiting');
    expect(full.shortage.length).toBeGreaterThan(0);
    expect(full.technicians.find((t) => t.techNo === '21')).toMatchObject({ rounds: [expect.objectContaining({ callType: 'designated' })] });
  });
  await step('康美部（项目安排）与男宾部（泡池）：候排的手牌、房间、项目，缺技师，每人的轮次、上牌时刻、在牌上的分钟数都不给', async () => {
    for (const [username, position] of [
      ['acc_kangmei', 'kangmei.staff'],
      ['acc_pool', 'male.staff'],
    ] as const) {
      const r = await api(ctx.app, await hire(username, position), 'GET', '/api/clockroom');
      expect(r.status, `${position} ${JSON.stringify(r.body)}`).toBe(200);
      expect(r.body, position).not.toHaveProperty('awaiting');
      expect(r.body, position).not.toHaveProperty('shortage');
      for (const t of r.body.technicians as Record<string, unknown>[]) {
        expect(t, position).not.toHaveProperty('rounds');
        expect(t, position).not.toHaveProperty('signedInAt');
        expect(t, position).not.toHaveProperty('onBoardMinutes');
      }
    }
  });
});

test('点到：整班下班的记录写出那一刻打白板的人（第 3.5 节「进日报」）', async ({ step }) => {
  type Roll = { mode: string; lines: { techNo: string; result: string }[]; whiteboard?: string[] };
  const today = ((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { businessDate: string }).businessDate;
  for (const no of ['31', '32']) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional', skills: ['足疗'], kind: '足浴' });
  }
  const s = await api(ctx.app, ctx.owner, 'POST', '/api/technician-admin/shifts', { name: '中班', startMinute: 720, endMinute: 1260 });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  const shiftId = (s.body.shifts as { id: number; name: string }[]).find((x) => x.name === '中班')!.id;
  const plan = await api(ctx.app, ctx.owner, 'PUT', `/api/technician-admin/schedule?from=${today}&days=1`, { cells: ['31', '32'].map((no) => ({ technicianId: tech[no], date: today, shiftId })) });
  expect(plan.status, JSON.stringify(plan.body)).toBe(200);
  const roll = (mode: 'on' | 'off', mark: string) =>
    api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/shift-${mode}`, { clientKey: randomUUID(), shiftId, marks: ['31', '32'].map((no) => ({ technicianId: tech[no], mark })) });

  await step('整班上班的记录不写白板', async () => {
    const on = await roll('on', 'on');
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect((on.body as Roll).whiteboard).toBeUndefined();
  });
  await step('31 号上牌满 4 小时一轮没做，整班下班时记成白板；32 号刚上牌不算', async () => {
    // 合成数据：钟房日志只追加，给 31 号补一条 4 小时前的上牌（营业日不变），在牌上就从那时算起
    await ctx.sql`
      INSERT INTO technician_events (technician_id, kind, detail, business_date, staff_id, created_at)
      SELECT technician_id, 'sign_in', '{}'::jsonb, business_date, staff_id, created_at - interval '4 hours'
      FROM technician_events WHERE technician_id = ${tech['31']!} AND kind = 'sign_in' AND business_date = ${today} LIMIT 1`;
    const off = await roll('off', 'off');
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect((off.body as Roll).lines.map((l) => [l.techNo, l.result])).toEqual([
      ['31', 'signed_out'],
      ['32', 'signed_out'],
    ]);
    expect((off.body as Roll).whiteboard).toEqual(['31 号 技师31']);
    // 点到页签再取一次（下了牌，看板上已经不是白板了，记录照那一刻算）
    const view = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom/shift-roll?mode=off')).body as { rolls: Roll[] };
    expect(view.rolls.find((x) => x.mode === 'off')!.whiteboard).toEqual(['31 号 技师31']);
  });
  await step('看板带上钟房提醒设置；白板改成 5 小时后，4 小时的不再算白板', async () => {
    const before = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { alerts: { whiteboardHours: number; acceptMinutes: number } };
    expect(before.alerts).toMatchObject({ whiteboardHours: 3, acceptMinutes: 5 });
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-alerts', { whiteboardHours: 5 })).status).toBe(200);
    expect(((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as typeof before).alerts.whiteboardHours).toBe(5);
    const view = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom/shift-roll?mode=off')).body as { rolls: Roll[] };
    expect(view.rolls.find((x) => x.mode === 'off')!.whiteboard).toEqual([]);
  });
});

test('看板的叫号到房时限与服务端起钟超时同一个口径（JF5）', async ({ step }) => {
  type Limits = { arriveMinutes: number; rules: { callLateMinutes: number }; alerts: { startMinutes: number } };
  const limits = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as Limits;
  await step('没开「开房派单占屏接钟」：照技师规则的叫号超时', async () => {
    const b = await limits();
    expect(b.arriveMinutes).toBe(b.rules.callLateMinutes);
  });
  await step('开了：照钟房提醒的起钟时限（服务端没开手机端的技师也按它算起钟超时）；关回去又照叫号超时', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { enabled: true, dispatchAcceptEnabled: true })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-alerts', { startMinutes: 12 })).status).toBe(200);
    const on = await limits();
    expect(on.alerts.startMinutes).toBe(12);
    expect(on.arriveMinutes).toBe(12);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { dispatchAcceptEnabled: false })).status).toBe(200);
    expect((await limits()).arriveMinutes).toBe(on.rules.callLateMinutes);
  });
});

test('到房的起算点与服务端同一个：接着前一钟派的从前一钟下钟算，重叫过的从重叫算（技师板块收尾）', async ({ step }) => {
  type S = { id: number; technicianId: number; status: string; createdAt: string; arriveFrom: string | null; mobileAcceptDeadline: string | null; mobileStartDeadline: string | null };
  const sessions = async () => ((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { sessions: S[] }).sessions;
  const dispatchAccept = (on: boolean) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { enabled: true, dispatchAcceptEnabled: on });
  let next!: S;
  await step('21 号还在钟上时再派一张（待上钟）：没开占屏接钟的店照派钟起算（叫号超时统计），手机端截止为空', async () => {
    const v = await enter();
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: v,
      itemId: foot,
      quantity: 1,
      technicianId: tech['21'],
      callType: 'designated',
      startNow: false,
      expectedTotal: 12800,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    next = (await sessions()).find((s) => s.technicianId === tech['21'] && s.status === 'waiting')!;
    expect(next.arriveFrom).toBe(next.createdAt);
    expect(next).toMatchObject({ mobileAcceptDeadline: null, mobileStartDeadline: null });
    expect((await sessions()).find((s) => s.technicianId === tech['21'] && s.status === 'serving')!.arriveFrom).toBeNull();
  });
  await step('开了占屏接钟：前一钟下钟以后从下钟那一刻起算（同服务端起钟超时）；关回去又照派钟', async () => {
    // 合成数据：把这张待上钟的派钟时刻往前挪 5 分钟，前一钟下钟一定在它之后
    await ctx.sql`UPDATE technician_sessions SET created_at = created_at - interval '5 minutes' WHERE id = ${next.id}`;
    const serving = (await sessions()).find((s) => s.technicianId === tech['21'] && s.status === 'serving')!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${serving.id}/finish`)).status).toBe(200);
    const [done] = await ctx.sql<{ endedAt: Date }[]>`SELECT ended_at FROM technician_sessions WHERE id = ${serving.id}`;
    expect((await dispatchAccept(true)).status).toBe(200);
    const on = (await sessions()).find((s) => s.id === next.id)!;
    expect(on.arriveFrom).toBe(new Date(done!.endedAt).toISOString());
    expect(Date.parse(on.arriveFrom!) - Date.parse(on.createdAt)).toBeGreaterThanOrEqual(5 * 60_000 - 1000);
    expect((await dispatchAccept(false)).status).toBe(200);
    const off = (await sessions()).find((s) => s.id === next.id)!;
    expect(off.arriveFrom).toBe(off.createdAt);
  });
  await step('重叫过的从最后一次叫号起算（开了占屏接钟）', async () => {
    const at = new Date(Date.now() + 60_000);
    await ctx.sql`
      INSERT INTO technician_calls (technician_id, session_id, kind, text, business_date, staff_id, created_at)
      VALUES (${tech['21']!}, ${next.id}, 'manual', '合成重叫', current_date, ${ctx.clerkId}, ${at})`;
    expect((await dispatchAccept(true)).status).toBe(200);
    expect((await sessions()).find((s) => s.id === next.id)!.arriveFrom).toBe(at.toISOString());
    expect((await dispatchAccept(false)).status).toBe(200);
  });
});
