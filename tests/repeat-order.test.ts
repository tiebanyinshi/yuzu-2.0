// 防并发第一期 BK7（店主 2026-12-22，docs/PENDING_DECISIONS.md「防并发」）：重复下单提醒。
//   几分钟内别人、或另一处登录给同一张手牌（一桌）点过同样的，先回 409 REPEAT_ORDER；带着看过的明细再提交才入账。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPEAT_SEEN_HEADER, type RepeatLine } from '../src/shared/repeat-order';
import { postCharges } from '../src/server/modules/frontdesk/bills';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { checkinTag, seqTag } from './desk-kit';

let ctx: TestContext;
let li: string;
let clerkElsewhere: string;
let tagNo = 0;
const item: Record<string, number> = {};
const tech: Record<string, number> = {};

type Reply = { status: number; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
/** 页面那样提交：带「给员工看过的明细」请求头；seen 不给 = 旧页面、客人自助，不带 */
const send = async (cookie: string, url: string, payload: object, seen?: number[]): Promise<Reply> => {
  const res = await ctx.app.inject({ method: 'POST', url, headers: { cookie, ...(seen ? { [REPEAT_SEEN_HEADER]: seen.length ? seen.join(',') : '0' } : {}) }, payload });
  return { status: res.statusCode, body: res.json() };
};
const PRICE: Record<string, number> = { 搓澡: 6800, 修脚: 5800, 柠檬茶: 1500 };
const charge = (cookie: string, visitId: number, name: string, seen?: number[], extra: Record<string, unknown> = {}) =>
  send(cookie, `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId: item[name], quantity: 1 }], expectedTotal: PRICE[name], ...extra }, seen);
const enter = async () => (await checkinTag(ctx, seqTag('R', ++tagNo))).id;
const linesOf = async (visitId: number, name: string) =>
  ((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body.lines as { id: number; name: string; status: string }[]).filter((l) => l.name === name && l.status === 'active');
const repeatsIn = (r: Reply): RepeatLine[] => {
  expect([r.status, r.body.error?.code], JSON.stringify(r.body)).toEqual([409, 'REPEAT_ORDER']);
  return r.body.error.details.repeats;
};
const setMinutes = async (repeatOrderMinutes: number) => api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { repeatOrderMinutes });

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  await createStaff(ctx.sql, { username: 'rli', displayName: '小李', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  li = await login(ctx.app, 'rli');
  clerkElsewhere = await login(ctx.app, 'clerk');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '水吧' });
  const add = async (body: Record<string, unknown>) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    item[body.name as string] = r.body.items.find((i: { name: string }) => i.name === body.name).id;
  };
  await add({ name: '搓澡', category: '洗浴', price: PRICE['搓澡'] });
  await add({ name: '修脚', category: '洗浴', price: PRICE['修脚'] });
  await add({ name: '柠檬茶', category: '饮品', price: PRICE['柠檬茶'] });
  await add({ name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, prices: { standard: 19800, professional: 23800, premium: 29800 } });
  await mapItems(ctx, [{ id: item['柠檬茶']!, stationId: st.body.stations.find((s: { name: string }) => s.name === '水吧').id }]);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true })).status).toBe(200);
  for (const [no, grade] of [
    ['01', 'professional'],
    ['02', 'premium'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade, allItems: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/sign-in-all')).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

describe('手牌：别人刚点过同样的，先问一句', () => {
  it('第二个人先看到是谁、几分钟前点的，这一次没入账；确认以后只多加一份', async () => {
    const v = await enter();
    expect((await charge(ctx.clerk, v, '搓澡', [])).status).toBe(200);
    const ask = await charge(li, v, '搓澡', []);
    const [first] = await linesOf(v, '搓澡');
    expect(repeatsIn(ask)).toEqual([{ lineId: first!.id, name: '搓澡', quantity: 1, by: '测试店员', sameStaff: false, minutesAgo: 0 }]);
    expect(ask.body.error.message).toContain('测试店员 刚刚点过搓澡 ×1');
    expect(await linesOf(v, '搓澡')).toHaveLength(1);
    expect((await charge(li, v, '搓澡', [first!.id])).status).toBe(200);
    expect(await linesOf(v, '搓澡')).toHaveLength(2);
  });

  it('两人同时按下：只有一个直接成，另一个一定被问', async () => {
    const v = await enter();
    const rs = await Promise.all([charge(ctx.clerk, v, '搓澡', []), charge(li, v, '搓澡', [])]);
    expect(rs.map((r) => r.status).sort(), JSON.stringify(rs.map((r) => r.body.error))).toEqual([200, 409]);
    expect(await linesOf(v, '搓澡')).toHaveLength(1);
  });

  it('问的这几秒里又有人点了同样的：再问一次，连新的一起列出来', async () => {
    const v = await enter();
    await charge(ctx.clerk, v, '搓澡', []);
    const seen = repeatsIn(await charge(li, v, '搓澡', [])).map((r) => r.lineId);
    await charge(clerkElsewhere, v, '搓澡');
    const again = repeatsIn(await charge(li, v, '搓澡', seen)).map((r) => r.lineId);
    expect(again).toHaveLength(2);
    expect(again[0]).toBe(seen[0]);
    expect((await charge(li, v, '搓澡', again)).status).toBe(200);
    expect(await linesOf(v, '搓澡')).toHaveLength(3);
  });

  it('同一个人在同一处再加不问；同一个账号在另一处登录要问，写明是另一处', async () => {
    const v = await enter();
    for (let i = 0; i < 2; i += 1) expect((await charge(ctx.clerk, v, '修脚', [])).status).toBe(200);
    expect(repeatsIn(await charge(clerkElsewhere, v, '修脚', [])).map((r) => [r.by, r.sameStaff])).toEqual([
      ['测试店员', true],
      ['测试店员', true],
    ]);
  });

  it('别的手牌、别的项目、已经作废的、过了时间的都不问；没带请求头的（客人自助、旧页面）照常入账', async () => {
    const [v, w] = [await enter(), await enter()];
    await charge(ctx.clerk, v, '搓澡', []);
    expect((await charge(li, w, '搓澡', [])).status).toBe(200);
    expect((await charge(li, v, '修脚', [])).status).toBe(200);
    expect((await charge(li, v, '搓澡')).status).toBe(200);
    for (const l of await linesOf(v, '搓澡')) expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${l.id}/void`, { reason: '点错了' })).status).toBe(200);
    expect((await charge(li, v, '搓澡', [])).status).toBe(200);

    const x = await enter();
    const [clerk] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'clerk'`;
    const actor = { id: Number(clerk!.id), username: 'clerk', displayName: '测试店员', role: 'clerk' as const, duties: [], mustChangePassword: false };
    const at = (minutes: number) => ({ actor, at: new Date(Date.now() - minutes * 60_000) });
    const deps = { sql: ctx.sql, config: ctx.config };
    await postCharges(deps, x, { clientKey: randomUUID(), lines: [{ itemId: item['搓澡']!, quantity: 1 }], expectedTotal: 6800 }, at(3.5));
    expect((await charge(li, x, '搓澡', [])).status).toBe(200);
    await postCharges(deps, x, { clientKey: randomUUID(), lines: [{ itemId: item['修脚']!, quantity: 2 }], expectedTotal: 11600 }, at(2.5));
    expect(repeatsIn(await charge(li, x, '修脚', [])).map((r) => [r.quantity, r.minutesAgo])).toEqual([[2, 2]]);
  });

  it('确认以后没收到回话：原样重提拿回原来那一笔，不再问、不多加', async () => {
    const v = await enter();
    await charge(ctx.clerk, v, '搓澡', []);
    const [first] = await linesOf(v, '搓澡');
    const clientKey = randomUUID();
    expect((await charge(li, v, '搓澡', [first!.id], { clientKey })).status).toBe(200);
    expect((await charge(li, v, '搓澡', [], { clientKey })).status).toBe(200);
    expect(await linesOf(v, '搓澡')).toHaveLength(2);
  });

  it('临时项目按名称和金额认', async () => {
    const v = await enter();
    const custom = (who: string, name: string, amount: number) =>
      send(who, `/api/frontdesk/visits/${v}/charges`, { clientKey: randomUUID(), lines: [], customLines: [{ name, amount }], expectedTotal: amount }, []);
    expect((await custom(ctx.owner, '赔毛巾', 2000)).status).toBe(200);
    const boss = await login(ctx.app, 'owner');
    expect((await custom(boss, '赔毛巾', 3000)).status).toBe(200);
    expect(repeatsIn(await custom(boss, '赔毛巾', 2000)).map((r) => r.name)).toEqual(['赔毛巾']);
  });

  it('后台可以关、可以改时长；乱填的不收', async () => {
    const v = await enter();
    await charge(ctx.clerk, v, '搓澡', []);
    for (const bad of [-1, 31, 1.5]) expect((await setMinutes(bad)).status).toBe(400);
    expect((await setMinutes(0)).status).toBe(200);
    expect((await charge(li, v, '搓澡', [])).status).toBe(200);
    expect((await setMinutes(3)).status).toBe(200);
    repeatsIn(await charge(li, v, '搓澡', []));
  });
});

describe('技师的钟、桌台', () => {
  it('前台刚挂过、钟房又派同一个项目：技师等级不同也问；加钟只和同一张钟单刚加的钟比', async () => {
    const v = await enter();
    const dispatch = (who: string, no: string, expectedTotal: number, seen?: number[]) =>
      send(
        who,
        '/api/clockroom/dispatch',
        { clientKey: randomUUID(), visitId: v, itemId: item['足疗'], quantity: 1, technicianId: tech[no], callType: 'rotation', startNow: true, expectedTotal },
        seen,
      );
    const a = await dispatch(ctx.clerk, '01', 23800, []);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(repeatsIn(await dispatch(li, '02', 29800, [])).map((r) => r.name)).toEqual(['足疗（专业）']);
    const s = a.body.sessions.find((x: { visitId: number }) => x.visitId === v);
    const extend = (who: string, seen?: number[]) => send(who, `/api/clockroom/sessions/${s.id}/extend`, { clientKey: randomUUID(), quantity: 1, expectedTotal: 23800 }, seen);
    const one = await extend(li, []);
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    const asked = repeatsIn(await extend(ctx.clerk, []));
    expect(asked.map((r) => r.by)).toEqual(['小李']);
    expect(
      (
        await extend(
          ctx.clerk,
          asked.map((r) => r.lineId),
        )
      ).status,
    ).toBe(200);
  });

  it('桌台：别人刚给这桌点过同样的也问，确认以后只多一份', async () => {
    const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'A1', area: '大厅', seats: 4 });
    const opened = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: t.body.tables[0].id, guests: 2 });
    const id = opened.body.id as number;
    const order = (who: string, seen?: number[]) =>
      send(who, `/api/dining/tables/sessions/${id}/orders`, { clientKey: randomUUID(), lines: [{ itemId: item['柠檬茶'], quantity: 1 }], expectedTotal: 1500 }, seen);
    const first = await order(ctx.clerk, []);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect((await order(ctx.clerk, [])).status).toBe(200);
    const ask = await order(li, []);
    const asked = repeatsIn(ask);
    expect(ask.body.error.message).toContain('这张桌');
    expect(asked).toHaveLength(2);
    const done = await order(
      li,
      asked.map((r) => r.lineId),
    );
    expect([done.status, done.body.amount]).toEqual([200, 4500]);
  });
});
