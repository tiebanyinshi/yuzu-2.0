// 防并发第二期 BK12、BK13（店主 2026-12-22 原则「其他主要靠提醒」，docs/PENDING_DECISIONS.md「防并发」）：
//   正在操作标签（谁正在结账、加单）与「别处正在结账，还要加吗」。只提醒：标签关了、没报到，下单和结账照常。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HoldReply } from '../src/shared/desk-hold';
import { SETTLING_SEEN_HEADER, type DeskPresence } from '../src/shared/desk-presence';
import { DEFAULT_STORE_ID } from '../src/server/lib/store-context';
import { clearPresence } from '../src/server/modules/frontdesk/desk-presence';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { checkinTag, seqTag } from './desk-kit';

let ctx: TestContext;
let li: string;
let clerkElsewhere: string;
let tagNo = 0;
let scrub = 0;
let tea = 0;
let tableNo = 0;

type Reply = { status: number; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const send = async (cookie: string, url: string, payload: object, seen?: number[]): Promise<Reply> => {
  const res = await ctx.app.inject({ method: 'POST', url, headers: { cookie, ...(seen ? { [SETTLING_SEEN_HEADER]: seen.length ? seen.join(',') : '0' } : {}) }, payload });
  return { status: res.statusCode, body: res.json() };
};
const chargeBody = (clientKey: string = randomUUID()) => ({ clientKey, lines: [{ itemId: scrub, quantity: 1 }], expectedTotal: 6800 });
const charge = (cookie: string, visitId: number, seen?: number[], clientKey?: string) => send(cookie, `/api/frontdesk/visits/${visitId}/charges`, chargeBody(clientKey), seen);
const enter = async () => (await checkinTag(ctx, seqTag('P', ++tagNo))).id;
const openTable = async () => {
  tableNo += 1;
  const name = `P${tableNo}`;
  const made = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, seats: 4 });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const tableId = made.body.tables.find((t: { name: string }) => t.name === name).id;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 });
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body.id as number;
};
const activeLines = async (visitId: number) =>
  (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body.lines.filter((l: { status: string }) => l.status === 'active').length as number;

const pages = new Map<string, { page: string; seq: number }>();
const report = async (cookie: string, items: { action: string; visitIds?: number[]; sessionIds?: number[] }[], device = '') => {
  const p = pages.get(cookie) ?? { page: randomUUID(), seq: 0 };
  p.seq += 1;
  pages.set(cookie, p);
  const r = await api(ctx.app, cookie, 'POST', '/api/frontdesk/presence', { ...p, device, items });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { on: boolean; others: DeskPresence[] };
};
const settlingIn = (r: Reply): DeskPresence[] => {
  expect([r.status, r.body.error?.code], JSON.stringify(r.body)).toEqual([409, 'BILL_SETTLING']);
  return r.body.error.details.settling;
};

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  await createStaff(ctx.sql, { username: 'pli', displayName: '小李', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  li = await login(ctx.app, 'pli');
  clerkElsewhere = await login(ctx.app, 'clerk');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const add = async (body: Record<string, unknown>) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.items.find((i: { name: string }) => i.name === body.name).id as number;
  };
  scrub = await add({ name: '搓澡', category: '洗浴', price: 6800 });
  tea = await add({ name: '柠檬茶', category: '饮品', price: 1500 });
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '水吧' });
  await mapItems(ctx, [{ id: tea, stationId: st.body.stations.find((s: { name: string }) => s.name === '水吧').id }]);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());
beforeEach(() => {
  clearPresence(DEFAULT_STORE_ID);
  pages.clear();
});

describe('标签', () => {
  it('打开手牌时别处看得到谁在哪台机器上结账；做完就没了', async () => {
    const v = await enter();
    await report(ctx.clerk, [{ action: 'settle', visitIds: [v] }], '收银台1');
    expect(await report(li, [])).toMatchObject({ on: true, others: [{ by: '测试店员', device: '收银台1', sameStaff: false, action: 'settle', visitIds: [v] }] });
    expect((await report(clerkElsewhere, [])).others).toMatchObject([{ sameStaff: true }]);
    expect((await report(ctx.clerk, [])).others).toEqual([]);
    expect((await report(li, [])).others).toEqual([]);
  });

  it('没登录、没有前台与餐饮权限的看不到；内容不对的拒绝', async () => {
    const body = { page: randomUUID(), seq: 1, items: [] };
    expect((await ctx.app.inject({ method: 'POST', url: '/api/frontdesk/presence', payload: body })).statusCode).toBe(401);
    for (const bad of [
      { ...body, page: 'x' },
      { ...body, seq: 0 },
      { ...body, items: [{ action: 'steal' }] },
      { ...body, device: '一二三四五六七八九十一二三' },
      { ...body, items: Array(7).fill({ action: 'add', visitIds: [1] }) },
    ])
      expect((await api(ctx.app, li, 'POST', '/api/frontdesk/presence', bad)).status, JSON.stringify(bad)).toBe(400);
  });
});

describe('别处正在结账时加单', () => {
  it('先问一句，这次没入账；看过了还是要加就只加一份', async () => {
    const v = await enter();
    await report(ctx.clerk, [{ action: 'settle', visitIds: [v] }], '收银台1');
    const ask = await charge(li, v, []);
    const settling = settlingIn(ask);
    expect(settling).toMatchObject([{ by: '测试店员', device: '收银台1', action: 'settle' }]);
    expect(ask.body.error.message).toBe('测试店员 · 收银台1 正在给这张手牌结账，这次没有加：确定还要加请再提交一次');
    expect(await activeLines(v)).toBe(0);
    const go = await charge(li, v, [settling[0]!.id]);
    expect(go.status, JSON.stringify(go.body)).toBe(200);
    expect(await activeLines(v)).toBe(1);
  });

  it('看过一个人以后又有一个人开始结账：再问一次', async () => {
    const v = await enter();
    await report(ctx.clerk, [{ action: 'settle', visitIds: [v] }]);
    const first = settlingIn(await charge(li, v, []));
    await report(clerkElsewhere, [{ action: 'settle', visitIds: [v] }]);
    expect(settlingIn(await charge(li, v, [first[0]!.id]))).toHaveLength(2);
  });

  it('自己这处在结账、别处只是在加单、打开着、安排项目，结的是别的手牌：都不问', async () => {
    const [v, other] = [await enter(), await enter()];
    await report(ctx.clerk, [{ action: 'settle', visitIds: [v] }]);
    expect((await charge(ctx.clerk, v, [])).status).toBe(200);
    await report(ctx.clerk, [
      { action: 'settle', visitIds: [other] },
      { action: 'add', visitIds: [v] },
      { action: 'view', visitIds: [v] },
      { action: 'plan', visitIds: [v] },
    ]);
    expect((await report(li, [])).others.map((o: { action: string }) => o.action).sort()).toEqual(['add', 'plan', 'settle', 'view']);
    expect((await charge(li, v, [])).status).toBe(200);
  });

  it('没带请求头的（客人自助、旧页面、断网补单）照常入账', async () => {
    const v = await enter();
    await report(ctx.clerk, [{ action: 'settle', visitIds: [v] }]);
    expect((await charge(li, v)).status).toBe(200);
  });

  it('已经入账的原样重提：拿回原结果，不因为别处开始结账就说没加', async () => {
    const v = await enter();
    const key = randomUUID();
    const first = await charge(li, v, [], key);
    expect(first.status).toBe(200);
    await report(ctx.clerk, [{ action: 'settle', visitIds: [v] }]);
    const again = await charge(li, v, [], key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await activeLines(v)).toBe(1);
  });

  it('桌台也一样：正在给这一桌结账时点单先问', async () => {
    const sid = await openTable();
    await report(ctx.clerk, [{ action: 'settle', sessionIds: [sid] }]);
    const order = (seen?: number[]) => send(li, `/api/dining/tables/sessions/${sid}/orders`, { clientKey: randomUUID(), lines: [{ itemId: tea, quantity: 1 }], expectedTotal: 1500 }, seen);
    const ask = await order([]);
    const [p] = settlingIn(ask);
    expect(ask.body.error.message).toContain('正在给这一桌结账');
    expect((await order([p!.id])).status).toBe(200);
  });
});

// 先占住（BK19，店主 2026-12-23「可以接手 按方案开工」）：跟着同一次报到走；怎么算占上在 desk-holds-unit.test.ts，这里核对接口、权限、开关
describe('先占住房间、手牌', () => {
  const page = { li: randomUUID(), clerk: randomUUID() };
  let seq = 0;
  const hold = async (cookie: string, p: string, holds: object[]) => {
    seq += 1;
    const r = await api(ctx.app, cookie, 'POST', '/api/frontdesk/presence', { page: p, seq, device: '', items: [], holds });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as HoldReply & { others: DeskPresence[] };
  };
  const room = (over: object = {}) => ({ id: randomUUID(), kind: 'room', act: 'open', keys: ['s1'], party: 1, seats: 1, auto: false, take: false, ...over });

  it('前台先选中的房间，别处当场拿到是谁；接手以后前台下一次报到就知道', async () => {
    const mine = room();
    expect(await hold(ctx.clerk, page.clerk, [mine])).toMatchObject({ holdOn: true, holds: [], clashes: [] });
    const other = room();
    expect((await hold(li, page.li, [other])).clashes).toEqual([{ claim: other.id, key: 's1', taken: false, by: expect.objectContaining({ kind: 'room', act: 'open', sameStaff: false }) }]);
    expect((await hold(li, page.li, [room({ take: true })])).clashes).toEqual([]);
    expect((await hold(ctx.clerk, page.clerk, [mine])).clashes[0]).toMatchObject({ claim: mine.id, taken: true });
    await hold(ctx.clerk, page.clerk, []);
    await hold(li, page.li, []);
  });

  it('退出登录：占着的房间、正在操作标签马上放开，不等 45 秒', async () => {
    const temp = await login(ctx.app, 'pli');
    const v = await enter();
    const mine = room();
    seq += 1;
    await api(ctx.app, temp, 'POST', '/api/frontdesk/presence', { page: randomUUID(), seq, device: '', items: [{ action: 'settle', visitIds: [v], sessionIds: [] }], holds: [mine] });
    const before = await hold(ctx.clerk, page.clerk, []);
    expect(before.holds).toHaveLength(1);
    expect(before.others).toHaveLength(1);
    expect((await api(ctx.app, temp, 'POST', '/api/auth/logout')).status).toBe(200);
    expect(await hold(ctx.clerk, page.clerk, [])).toMatchObject({ holds: [], others: [] });
  });

  it('同一个浏览器换了账号：这个页面原来占着的跟着过去，不当成别处', async () => {
    const mine = room();
    await hold(ctx.clerk, page.clerk, [mine]);
    expect(await hold(li, page.clerk, [mine])).toMatchObject({ holds: [], clashes: [] });
    expect((await hold(ctx.clerk, randomUUID(), [])).holds).toMatchObject([{ keys: ['s1'], by: '小李' }]);
    await hold(li, page.clerk, []);
  });

  it('旧页面不带占位照旧报到；一次报太多、编号不对的不收', async () => {
    expect((await report(li, [])).others).toEqual([]);
    for (const holds of [Array.from({ length: 41 }, () => room()), [room({ kind: '没有这一类' })], [room({ act: '没有这种做法' })], [room({ keys: [''] })]])
      expect((await api(ctx.app, li, 'POST', '/api/frontdesk/presence', { page: page.li, seq: 9_999, items: [], holds })).status).toBe(400);
  });

  it('桌台、技师（第 2 步 BK24、BK25）：点到别处占着的写着谁；轮钟轮到的让给点名的', async () => {
    await hold(ctx.clerk, page.clerk, [room({ kind: 'table', act: 'seat', keys: ['990001'] }), room({ kind: 'tech', act: 'assign', keys: ['990002'], auto: true })]);
    const seen = await hold(li, page.li, []);
    expect(seen.holds).toMatchObject([
      { kind: 'table', act: 'seat', keys: ['990001'], auto: false },
      { kind: 'tech', act: 'assign', keys: ['990002'], auto: true },
    ]);
    const got = await hold(li, page.li, [room({ kind: 'table', act: 'shift', keys: ['990001'] }), room({ kind: 'tech', act: 'assign', keys: ['990002'] })]);
    expect(got.clashes).toMatchObject([{ key: '990001', taken: false, by: { act: 'seat' } }]);
    await hold(li, page.li, []);
    await hold(ctx.clerk, page.clerk, []);
  });

  it('预约、排队、客诉、会员充值（第 3 步 BK29）：同一条第二处当场知道，接手以后第一处收到；只有充值权限的客户经理也报得上', async () => {
    const one = (kind: string, act: string, over: object = {}) => room({ kind, act, keys: ['990003'], party: null, seats: null, ...over });
    const first = [one('booking', 'handle'), one('wait', 'handle'), one('complaint', 'handle'), one('member', 'recharge')];
    expect((await hold(ctx.clerk, page.clerk, first)).clashes).toEqual([]);
    // 编号一样、种类不一样的不算同一条
    const got = await hold(li, page.li, [one('booking', 'handle')]);
    expect(got.clashes).toMatchObject([{ key: '990003', taken: false, by: { kind: 'booking', act: 'handle' } }]);
    await hold(li, page.li, [one('member', 'recharge', { take: true })]);
    expect((await hold(ctx.clerk, page.clerk, first)).clashes).toMatchObject([{ claim: first[3]!.id, taken: true, by: { kind: 'member', act: 'recharge' } }]);
    await hold(li, page.li, []);
    await createStaff(ctx.sql, { username: 'pam', displayName: '客户经理', role: 'account_manager', password: PASSWORD, mustChangePassword: false });
    const manager = await login(ctx.app, 'pam');
    await hold(ctx.clerk, page.clerk, []);
    await hold(ctx.clerk, page.clerk, [one('member', 'recharge')]);
    expect((await hold(manager, randomUUID(), [one('member', 'recharge')])).clashes).toMatchObject([{ taken: false, by: { kind: 'member' } }]);
    clearPresence(DEFAULT_STORE_ID);
    await hold(ctx.clerk, page.clerk, []);
  });

  it('后台关掉「先占住」：不占也不拦，正在操作标签照旧', async () => {
    await hold(ctx.clerk, page.clerk, [room()]);
    const off = await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { deskHold: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(await hold(li, page.li, [room()])).toMatchObject({ holdOn: false, holds: [], clashes: [], on: true });
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { deskHold: true })).status).toBe(200);
    // 关掉的时候记着的都清了：重新打开从头算
    expect((await hold(li, page.li, [room()])).clashes).toEqual([]);
    await hold(li, page.li, []);
  });
});

describe('后台关掉', () => {
  it('不留标签、不问；重新打开以后照旧', async () => {
    const set = (deskPresence: boolean) => api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { deskPresence });
    const v = await enter();
    await report(ctx.clerk, [{ action: 'settle', visitIds: [v] }]);
    expect((await set(false)).status).toBe(200);
    try {
      // 关掉以前留下的标签也不再问
      expect((await charge(li, v, [])).status).toBe(200);
      expect(await report(li, [])).toEqual({ on: false, others: [], holdOn: true, holds: [], clashes: [] });
    } finally {
      expect((await set(true)).status).toBe(200);
    }
    expect((await report(li, [])).others).toEqual([]);
    await report(ctx.clerk, [{ action: 'settle', visitIds: [v] }]);
    settlingIn(await charge(li, v, []));
  });
});
