// 技师项目与提成 12.08 第 2、3 批（docs/TECH_COMMISSION_1208.md 第 5、6 节）：
//   · 泡池准备期：泡池派钟（prep）先「准备中」并记准备截止（项目 → 区域 → 门店默认 10 分钟）；门店关了、不是泡池派的照旧马上上钟；
//     确认到岗 = 上钟，过了截止才到的（「提醒并标迟到」）标迟到；每分钟的任务对过了截止的处理一次：提醒（再叫一次号）、标迟到或自动上钟（从截止起计时）；
//     超时报表按准备截止算迟到；
//   · 项目的钟型、准备分钟能存能读，写错的拒绝；分类的数字快捷键整份覆盖，一个数字一个分类；
//   · 按正式表核对：已有项目改分类、时长、钟型、标「需要技师」、价格不动；没有的按正式表价格新建；核对后有改动的拒绝；同一编号原样重提不重复建。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TANGQI_ITEMS } from '@shared/tangqi-items';
import { sweepPrepOverdue } from '../src/server/modules/clockroom-prep';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let pool = 0; // 搓背：40 分钟，没设准备分钟
let quick = 0; // 修脚：设了 5 分钟准备
let tagNo = 0;
const tech: Record<string, number> = {};
let date = '';

type Session = { id: number; visitId: number; technicianId: number; status: string; prepUntil: string | null; prepLate?: boolean; startedAt: string | null };
const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body;
const sessionOf = async (visitId: number) => ((await board()).sessions as Session[]).find((s) => s.visitId === visitId)!;
const rowOf = async (id: number) =>
  (
    await ctx.sql<{ status: string; prepUntil: string | null; prepOverdueAt: string | null; prepLate: boolean; startedAt: string | null; createdAt: string }[]>`
    SELECT status, prep_until, prep_overdue_at, prep_late, started_at, created_at FROM technician_sessions WHERE id = ${id}`
  )[0]!;
const enter = async (zone: 'male' | 'female' = 'female') => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: [{ tagCode: `${zone === 'female' ? 'F' : 'M'}${String(tagNo).padStart(3, '0')}`, zone }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const dispatch = (body: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', { clientKey: randomUUID(), quantity: 1, startNow: true, callType: 'designated', ...body });
const rules = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', body);
/** 派完把这位技师的钟收掉（下一条用例用同一位） */
const release = async (sessionId: number) => {
  const s = await rowOf(sessionId);
  if (s.status === 'serving') expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`)).status).toBe(200);
  else if (s.status === 'waiting') expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/void`, { reason: '用例收拾' })).status).toBe(200);
};
/** 准备截止往前拨到 n 分钟以前（已经超时） */
const overdue = (sessionId: number, minutes: number) =>
  ctx.sql`UPDATE technician_sessions SET prep_until = now() - make_interval(mins => ${minutes}), created_at = now() - make_interval(mins => ${minutes + 10}) WHERE id = ${sessionId}`;
const calls = async (sessionId: number) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM technician_calls WHERE session_id = ${sessionId} AND kind = 'manual'`)[0]!.n;
const minutesAfter = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000);

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const add = async (body: Record<string, unknown>) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { technicianRequired: true, ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.items.find((i: { name: string }) => i.name === body.name).id as number;
  };
  pool = await add({ name: '泡池搓背', category: '助浴', durationMinutes: 40, clockKind: 'single', price: 8800 });
  quick = await add({ name: '泡池修脚', category: '足疗采耳', durationMinutes: 30, prepMinutes: 5, price: 6800 });
  for (const no of ['71', '72']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of ['71', '72']) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  date = (await board()).businessDate;
}, 90_000);
afterAll(async () => ctx.close());

describe('泡池准备期（第 2 批）', () => {
  it('默认开、10 分钟、超时提醒并标迟到；分钟写错的拒绝', async () => {
    const r = (await board()).rules;
    expect(r).toMatchObject({ prepEnabled: true, prepMinutes: 10, prepMaleMinutes: null, prepFemaleMinutes: null, prepOverdue: 'late' });
    expect((await rules({ prepMinutes: 0 })).status).toBe(400);
    expect((await rules({ prepMinutes: 61 })).status).toBe(400);
    expect((await rules({ prepFemaleMinutes: 1.5 })).status).toBe(400);
    expect((await rules({ prepOverdue: 'nope' })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/technicians/clockroom-rules', { prepMinutes: 8 })).status).toBe(403);
  });

  it('泡池派钟先准备中、记准备截止（门店默认 → 区域 → 项目）；不带 prep 的照旧马上上钟', async () => {
    // 门店默认 10 分钟
    const a = await enter();
    const r = await dispatch({ visitId: a, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = await sessionOf(a);
    expect(s.status).toBe('waiting');
    expect(s.startedAt).toBeNull();
    const row = await rowOf(s.id);
    expect(minutesAfter(row.createdAt, row.prepUntil!)).toBe(10);
    expect(Date.parse(s.prepUntil!)).toBe(Date.parse(row.prepUntil!));
    expect((await board()).technicians.find((t: { id: number }) => t.id === tech['71']).busy).not.toBeNull();
    await release(s.id);

    // 女宾区设了 7 分钟：没设准备分钟的项目按区域
    expect((await rules({ prepFemaleMinutes: 7 })).status).toBe(200);
    const b = await enter();
    await dispatch({ visitId: b, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    const sb = await rowOf((await sessionOf(b)).id);
    expect(minutesAfter(sb.createdAt, sb.prepUntil!)).toBe(7);
    await release((await sessionOf(b)).id);
    // 男宾区没设：照门店默认
    const m = await enter('male');
    await dispatch({ visitId: m, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    const sm = await rowOf((await sessionOf(m)).id);
    expect(minutesAfter(sm.createdAt, sm.prepUntil!)).toBe(10);
    await release((await sessionOf(m)).id);
    // 项目自己设了 5 分钟：项目优先
    const c = await enter();
    await dispatch({ visitId: c, itemId: quick, technicianId: tech['71'], expectedTotal: 6800, prep: true });
    const sc = await rowOf((await sessionOf(c)).id);
    expect(minutesAfter(sc.createdAt, sc.prepUntil!)).toBe(5);
    await release((await sessionOf(c)).id);
    expect((await rules({ prepFemaleMinutes: null })).status).toBe(200);

    // 不是泡池派的（钟房、收银台、房态）：照旧马上上钟
    const d = await enter();
    await dispatch({ visitId: d, itemId: pool, technicianId: tech['71'], expectedTotal: 8800 });
    const sd = await sessionOf(d);
    expect(sd.status).toBe('serving');
    expect(sd.prepUntil).toBeNull();
    await release(sd.id);

    // 门店关了准备期：泡池派的也马上上钟
    expect((await rules({ prepEnabled: false })).status).toBe(200);
    const e = await enter();
    await dispatch({ visitId: e, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    expect((await sessionOf(e)).status).toBe('serving');
    await release((await sessionOf(e)).id);
    expect((await rules({ prepEnabled: true })).status).toBe(200);
  });

  it('确认到岗 = 上钟：截止前到的不标迟到；过了截止才到的标迟到，超时报表也算一次', async () => {
    const a = await enter();
    await dispatch({ visitId: a, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    const sa = await sessionOf(a);
    const started = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sa.id}/start`);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const ra = await rowOf(sa.id);
    expect(ra.status).toBe('serving');
    expect(ra.prepLate).toBe(false);
    await release(sa.id);

    const b = await enter();
    await dispatch({ visitId: b, itemId: pool, technicianId: tech['72'], expectedTotal: 8800, prep: true });
    const sb = await sessionOf(b);
    await overdue(sb.id, 3);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sb.id}/start`)).status).toBe(200);
    expect((await rowOf(sb.id)).prepLate).toBe(true);
    expect(((await board()).sessions as Session[]).find((x) => x.id === sb.id)!.prepLate).toBe(true);
    await release(sb.id);
    // 超时报表：准备期派的按准备截止算（72 迟到一次，71 截止前到的不算）
    const rep = (await api(ctx.app, ctx.owner, 'GET', `/api/reports/technicians/timeouts?from=${date}&to=${date}`)).body;
    const late = (no: string) => rep.rows.find((r: { techNo: string }) => r.techNo === no)?.prepLate ?? 0;
    expect(late('72')).toBe(1);
    expect(late('71')).toBe(0);
  });

  it('每分钟的任务：「提醒并标迟到」再叫一次号、标迟到，只处理一次；「只提醒」不标；「自动上钟」从截止起计时', async () => {
    // 提醒并标迟到（默认）
    const a = await enter();
    await dispatch({ visitId: a, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    const sa = await sessionOf(a);
    const before = await calls(sa.id);
    // 还没到截止的不动
    await sweepPrepOverdue({ sql: ctx.sql, config: ctx.config });
    expect((await rowOf(sa.id)).prepOverdueAt).toBeNull();
    await overdue(sa.id, 2);
    await sweepPrepOverdue({ sql: ctx.sql, config: ctx.config });
    const ra = await rowOf(sa.id);
    expect(ra.status).toBe('waiting');
    expect(ra.prepOverdueAt).not.toBeNull();
    expect(ra.prepLate).toBe(true);
    expect(await calls(sa.id)).toBe(before + 1);
    const [ev] = await ctx.sql<{ detail: { reason: string } }[]>`SELECT detail FROM technician_events WHERE session_id = ${sa.id} AND kind = 'call' ORDER BY id DESC LIMIT 1`;
    expect(ev!.detail.reason).toContain('提醒并标迟到');
    // 再跑一次不重复叫
    await sweepPrepOverdue({ sql: ctx.sql, config: ctx.config });
    expect(await calls(sa.id)).toBe(before + 1);
    await release(sa.id);

    // 只提醒：叫号，不标迟到
    expect((await rules({ prepOverdue: 'remind' })).status).toBe(200);
    const b = await enter();
    await dispatch({ visitId: b, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    const sb = await sessionOf(b);
    await overdue(sb.id, 2);
    await sweepPrepOverdue({ sql: ctx.sql, config: ctx.config });
    const rb = await rowOf(sb.id);
    expect(rb.prepOverdueAt).not.toBeNull();
    expect(rb.prepLate).toBe(false);
    expect(await calls(sb.id)).toBe(1);
    // 只提醒的规则下过了截止才到岗也不标
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sb.id}/start`)).status).toBe(200);
    expect((await rowOf(sb.id)).prepLate).toBe(false);
    await release(sb.id);

    // 自动上钟：从截止那一刻起计时，不再叫号
    expect((await rules({ prepOverdue: 'start' })).status).toBe(200);
    const c = await enter();
    await dispatch({ visitId: c, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    const sc = await sessionOf(c);
    await overdue(sc.id, 4);
    const due = (await rowOf(sc.id)).prepUntil!;
    await sweepPrepOverdue({ sql: ctx.sql, config: ctx.config });
    const rc = await rowOf(sc.id);
    expect(rc.status).toBe('serving');
    expect(Date.parse(rc.startedAt!)).toBe(Date.parse(due));
    expect(await calls(sc.id)).toBe(0);
    await release(sc.id);
    expect((await rules({ prepOverdue: 'late' })).status).toBe(200);
  });

  it('自动上钟中途断了整笔回滚，不留「标了超时却没上钟」的钟单，下一分钟照样从截止起上钟（验收 pool-prep-autostart-lost-after-worker-interruption）', async () => {
    expect((await rules({ prepOverdue: 'start' })).status).toBe(200);
    const c = await enter();
    await dispatch({ visitId: c, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    const sc = await sessionOf(c);
    await overdue(sc.id, 4);
    const due = (await rowOf(sc.id)).prepUntil!;
    // 模拟上钟那一步中途断掉（进程被杀、连接断开）：数据库把这张钟单改成上钟时报错
    const id = Number(sc.id);
    await ctx.sql.unsafe(`CREATE OR REPLACE FUNCTION test_break_prep_start() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated interruption'; END $$`);
    await ctx.sql.unsafe(
      `CREATE TRIGGER test_break_prep_start BEFORE UPDATE ON technician_sessions FOR EACH ROW WHEN (NEW.id = ${id} AND NEW.status = 'serving') EXECUTE FUNCTION test_break_prep_start()`,
    );
    try {
      await expect(sweepPrepOverdue({ sql: ctx.sql, config: ctx.config })).rejects.toThrow(/simulated interruption/);
      const mid = await rowOf(sc.id);
      expect(mid.status).toBe('waiting');
      expect(mid.prepOverdueAt).toBeNull(); // 没留下超时标记：下一分钟还扫得到
    } finally {
      await ctx.sql.unsafe(`DROP TRIGGER IF EXISTS test_break_prep_start ON technician_sessions`);
      await ctx.sql.unsafe(`DROP FUNCTION IF EXISTS test_break_prep_start()`);
    }
    await sweepPrepOverdue({ sql: ctx.sql, config: ctx.config });
    const rc = await rowOf(sc.id);
    expect(rc.status).toBe('serving');
    expect(rc.prepOverdueAt).not.toBeNull();
    expect(Date.parse(rc.startedAt!)).toBe(Date.parse(due));
    await release(sc.id);
    expect((await rules({ prepOverdue: 'late' })).status).toBe(200);
  });

  it('两家店：一家店的自动上钟一直写不进去，不耽误另一家店（验收 v8.4.56 双店对照）', async () => {
    expect((await rules({ prepOverdue: 'start' })).status).toBe(200);
    const [b] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('PS2', '泡池乙店', 1) RETURNING id`;
    const storeB = Number(b!.id);
    // 本店（编号小，每分钟先跑）：这张一直上不了钟
    const a = await enter();
    await dispatch({ visitId: a, itemId: pool, technicianId: tech['71'], expectedTotal: 8800, prep: true });
    const sa = await sessionOf(a);
    await overdue(sa.id, 4);
    // 乙店：一张正常过了截止的（在本店派出来再挪到乙店；乙店没有自己的钟房规则，照本店的「自动上钟」）
    const c = await enter();
    await dispatch({ visitId: c, itemId: pool, technicianId: tech['72'], expectedTotal: 8800, prep: true });
    const sc = await sessionOf(c);
    await overdue(sc.id, 3);
    const due = (await rowOf(sc.id)).prepUntil!;
    await ctx.sql`UPDATE technician_sessions SET store_id = ${storeB} WHERE id = ${sc.id}`;
    const id = Number(sa.id);
    await ctx.sql.unsafe(`CREATE OR REPLACE FUNCTION test_break_prep_start() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated store failure'; END $$`);
    await ctx.sql.unsafe(
      `CREATE TRIGGER test_break_prep_start BEFORE UPDATE ON technician_sessions FOR EACH ROW WHEN (NEW.id = ${id} AND NEW.status = 'serving') EXECUTE FUNCTION test_break_prep_start()`,
    );
    try {
      // 本店连续两轮都失败（照样把错误交给任务记日志），乙店第一轮就上钟、从截止起计时
      await expect(sweepPrepOverdue({ sql: ctx.sql, config: ctx.config })).rejects.toThrow(/simulated store failure/);
      const rc = await rowOf(sc.id);
      expect(rc.status).toBe('serving');
      expect(Date.parse(rc.startedAt!)).toBe(Date.parse(due));
      await expect(sweepPrepOverdue({ sql: ctx.sql, config: ctx.config })).rejects.toThrow(/simulated store failure/);
      const ra = await rowOf(sa.id);
      expect(ra.status).toBe('waiting');
      expect(ra.prepOverdueAt).toBeNull();
      expect((await rowOf(sc.id)).status).toBe('serving');
    } finally {
      await ctx.sql.unsafe(`DROP TRIGGER IF EXISTS test_break_prep_start ON technician_sessions`);
      await ctx.sql.unsafe(`DROP FUNCTION IF EXISTS test_break_prep_start()`);
      await ctx.sql`UPDATE technician_sessions SET store_id = 1 WHERE id = ${sc.id}`;
      await ctx.sql`UPDATE stores SET active = false WHERE id = ${storeB}`;
    }
    // 故障去掉以后本店那张也上钟（下一分钟照样扫到）
    await sweepPrepOverdue({ sql: ctx.sql, config: ctx.config });
    expect((await rowOf(sa.id)).status).toBe('serving');
    await release(sa.id);
    await release(sc.id);
    expect((await rules({ prepOverdue: 'late' })).status).toBe(200);
  });

  it('作废了的准备中钟单不再处理', async () => {
    const a = await enter();
    await dispatch({ visitId: a, itemId: pool, technicianId: tech['72'], expectedTotal: 8800, prep: true });
    const sa = await sessionOf(a);
    await release(sa.id);
    await ctx.sql`UPDATE technician_sessions SET prep_until = now() - interval '5 minutes' WHERE id = ${sa.id}`;
    await sweepPrepOverdue({ sql: ctx.sql, config: ctx.config });
    expect((await rowOf(sa.id)).prepOverdueAt).toBeNull();
  });
});

describe('项目钟型、准备分钟与分类快捷键（第 3 批）', () => {
  it('钟型与准备分钟能存能读；写错的拒绝；没传的保持原样', async () => {
    const items = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/catalog?all=1')).body;
    const p = (await items()).items.find((i: { id: number }) => i.id === pool);
    expect(p).toMatchObject({ clockKind: 'single', prepMinutes: null });
    expect((await items()).items.find((i: { id: number }) => i.id === quick)).toMatchObject({ clockKind: null, prepMinutes: 5 });
    const put = (body: Record<string, unknown>) =>
      api(ctx.app, ctx.owner, 'PUT', `/api/items/${pool}`, { name: '泡池搓背', category: '助浴', durationMinutes: 40, price: 8800, technicianRequired: true, ...body });
    expect((await put({ clockKind: 'triple' })).status).toBe(400);
    expect((await put({ prepMinutes: 0 })).status).toBe(400);
    expect((await put({ prepMinutes: 61 })).status).toBe(400);
    expect((await put({ clockKind: 'double', prepMinutes: 12 })).status).toBe(200);
    expect((await items()).items.find((i: { id: number }) => i.id === pool)).toMatchObject({ clockKind: 'double', prepMinutes: 12 });
    // 没传的不动
    expect((await put({})).status).toBe(200);
    expect((await items()).items.find((i: { id: number }) => i.id === pool)).toMatchObject({ clockKind: 'double', prepMinutes: 12 });
    expect((await put({ clockKind: null, prepMinutes: null })).status).toBe(200);
    expect((await items()).items.find((i: { id: number }) => i.id === pool)).toMatchObject({ clockKind: null, prepMinutes: null });
    expect((await put({ clockKind: 'single' })).status).toBe(200);
  });

  it('分类快捷键：整份覆盖、一个数字一个分类；店员不能改；收银台读得到', async () => {
    const put = (body: unknown, cookie = ctx.owner) => api(ctx.app, cookie, 'PUT', '/api/admin/catalog/category-keys', body);
    expect((await put({ 助浴: '1', 足疗采耳: '1' })).status).toBe(400);
    expect((await put({ 助浴: '0' })).status).toBe(400);
    expect((await put({ 助浴: '1' }, ctx.clerk)).status).toBe(403);
    const ok = await put({ 助浴: '2', 足疗采耳: '1' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.categoryKeys).toEqual({ 助浴: '2', 足疗采耳: '1' });
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/catalog')).body.categoryKeys).toEqual({ 助浴: '2', 足疗采耳: '1' });
    // 整份覆盖：清空
    expect((await put({})).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/catalog')).body.categoryKeys).toEqual({});
  });
});

describe('按正式表核对（第 3 批）', () => {
  type Plan = {
    rows: { name: string; action: string; itemId: number | null; changes: string[] }[];
    counts: { same: number; update: number; create: number; skip: number };
    planHash: string;
    lastApplied: unknown;
  };
  const plan = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/admin/catalog/official')).body as Plan;
  const apply = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'POST', '/api/admin/catalog/official', body);

  it('已有的改分类、时长、钟型，价格不动；没有的按正式表价格新建；缺数据的不处理；摘要对不上拒绝；同一编号原样重提不重复建', async () => {
    const swedish = TANGQI_ITEMS.find((o) => o.name === '瑞典式深度舒压SPA')!;
    // 系统里已有、名称多了空格、分类时长不对、没标需要技师、价格是店里的
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '瑞典式 深度舒压SPA', category: '按摩', durationMinutes: 60, prices: { professional: 50000, premium: 60000 } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const id = r.body.items.find((i: { name: string }) => i.name === '瑞典式 深度舒压SPA').id as number;

    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/catalog/official')).status).toBe(403);
    const p = await plan();
    expect(p.rows).toHaveLength(TANGQI_ITEMS.length);
    const row = p.rows.find((x) => x.name === swedish.name)!;
    expect(row).toMatchObject({ action: 'update', itemId: id });
    expect(row.changes.join('；')).toContain('时长 60 分钟 → 70 分钟');
    expect(row.changes.join('；')).toContain('标「需要技师」');
    // 正式表缺时长、价格的不处理
    expect(p.rows.find((x) => x.name.includes('伊索清颜修面护理'))!.action).toBe('skip');
    expect(p.counts.create).toBeGreaterThan(0);

    // 摘要对不上（核对后有人改过）拒绝，什么都不改
    const stale = await apply({ clientKey: randomUUID(), planHash: '0'.repeat(64) });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('OFFICIAL_PLAN_STALE');
    const firstKey = randomUUID();
    const first = await apply({ clientKey: firstKey, planHash: p.planHash });
    expect(first.status).toBe(200);
    expect(first.body.replayed).toBe(false);
    const [item] = await ctx.sql<{ name: string; category: string; durationMinutes: number; clockKind: string; technicianRequired: boolean }[]>`
      SELECT name, category, duration_minutes, clock_kind, technician_required FROM service_items WHERE id = ${id}`;
    expect(item).toEqual({ name: swedish.name, category: 'SPA身体', durationMinutes: 70, clockKind: 'single', technicianRequired: true });
    // 价格不动
    const prices = await ctx.sql<{ tier: string; price: number }[]>`SELECT tier, price FROM service_item_prices WHERE item_id = ${id} ORDER BY tier`;
    expect(Object.fromEntries(prices.map((x) => [x.tier, x.price]))).toEqual({ premium: 60000, professional: 50000 });
    // 新建的按正式表的价格
    const lomi = TANGQI_ITEMS.find((o) => o.name === '夏威夷海浪式Lomilomi')!;
    const [created] = await ctx.sql<{ id: number; note: string; durationMinutes: number; clockKind: string }[]>`
      SELECT id, note, duration_minutes, clock_kind FROM service_items WHERE name = ${lomi.name}`;
    expect(created).toMatchObject({ durationMinutes: 90, clockKind: 'double' });
    expect(created!.note).toContain('价格待定');
    const lp = await ctx.sql<{ tier: string; price: number }[]>`SELECT tier, price FROM service_item_prices WHERE item_id = ${created!.id} ORDER BY tier`;
    expect(Object.fromEntries(lp.map((x) => [x.tier, x.price]))).toEqual({ premium: lomi.premium, professional: lomi.professional });

    // 套用以后再核对：没有要改、要新建的
    const after = await plan();
    expect(after.counts.update + after.counts.create).toBe(0);
    expect(after.lastApplied).not.toBeNull();
    const total = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM service_items`)[0]!.n;
    const n = await total();
    // 没收到回话原样再点（同一编号、同一摘要）：拿回第一次的结果，不重复建
    const key = randomUUID();
    const again = await apply({ clientKey: key, planHash: after.planHash });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ updated: 0, created: 0, replayed: false });
    const replay = await apply({ clientKey: key, planHash: after.planHash });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    // 隔了别人的一次套用才原样重提第一次（页面刷新后从本机记录里按原内容重提）：照样拿回第一次的结果，不当成新的、不按旧摘要拒绝
    const late = await apply({ clientKey: firstKey, planHash: p.planHash });
    expect(late.status).toBe(200);
    expect(late.body).toMatchObject({ replayed: true, updated: first.body.updated, created: first.body.created });
    // 同一编号换了摘要：明确拒绝
    const reused = await apply({ clientKey: key, planHash: p.planHash });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('CLIENT_KEY_REUSED');
    expect(await total()).toBe(n);
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'item_saved' AND target_type = 'catalog'`;
    expect(audit!.n).toBe(2);
  });
});
