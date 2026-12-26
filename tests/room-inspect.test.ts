// 房态「待查」与清房员、查房员两套（店主 2026-12-14 第二次，docs/CRM_ROOM_FLOW.md 第 50 节、docs/PENDING_DECISIONS.md RF65–RF70）的服务端用例：
//   待清 → 清洁完成 → 待查 → 查房完成 → 空闲（后台规则「清洁完成以后先待查」，默认开；关了照旧直接空闲；虫洞位不走待查）；
//   待查的房不能开（ROOM_INSPECT）；查房没过标回待清；
//   清房员、查房员各一张名单（互不相干），待清的只派清房员、待查的只派查房员，一键分配各分各的，
//   清洁完成 / 查房完成各自结束自己那一种的指派、记进各自今天的间数；房态变了以后挂着的另一种由事务里或每分钟的任务收掉。
// tests/helpers.ts 的 setup 把「待查」关着（之前的用例按清洁完成即空闲编写），这里先打开。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { RoomHistory } from '../src/shared/room-center';
import type { InspectorBoard } from '../src/shared/room-center-1211';
import { DEFAULT_ROOM_CENTER_RULES, normalizeRoomCenterRules } from '../src/shared/room-center-rules';
import { createStaff } from '../src/server/modules/staff';
import { sweepCleanTasks } from '../src/server/modules/room-clean';
import { api, setup, type TestContext } from './helpers';
import { roomKit, importSpaces } from './room-kit';
import { addItem, addTechnician } from './desk-kit';

let ctx: TestContext;
let foot = 0;
let techId = 0;
const { spaceId, board, room, on, act, roomRules: rules } = roomKit(() => ctx);
const who: Record<string, number> = {};

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,K,K701,SPA,2,合成双人甲,,合成 K701,',
  'L3,K,K702,SPA,1,合成单人甲,,合成 K702,',
  'L3,K,K703,SPA,1,合成单人乙,,合成 K703,',
  'L2,W,W701,虫洞,1,合成虫洞一号,,合成 W701,',
  'L2,T,T701,台球,4,合成台球一号,,合成 T701,',
].join('\r\n');

const ok = async (code: string, action: string, body: Record<string, unknown> = {}) => {
  const r = await act(code, action, body);
  expect(r.status, `${code} ${action} ${JSON.stringify(r.body)}`).toBe(200);
};
/** 标待清（空闲的）→ 待清 */
const dirty = async (code: string) => {
  if ((await room(code)).status !== 'dirty') await ok(code, 'dirty', { note: '' });
  expect((await room(code)).status).toBe('dirty');
};
const roster = async (duty: 'clean' | 'inspect') => {
  const r = await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/inspectors?duty=${duty}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as InspectorBoard;
};
const setRoster = async (duty: 'clean' | 'inspect', staffIds: number[]) => {
  const seen = (await roster(duty)).staff.filter((s) => s.inspector).map((s) => s.id);
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/inspectors', { clientKey: randomUUID(), duty, staffIds, seen });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as InspectorBoard;
};
const assign = (code: string, staffId: number) => api(ctx.app, ctx.clerk, 'POST', on(code, 'clean-assign'), { clientKey: randomUUID(), staffId });
const auto = (duty?: 'clean' | 'inspect') => api(ctx.app, ctx.clerk, 'POST', '/api/room-center/clean-assign/auto', { clientKey: randomUUID(), ...(duty ? { duty } : {}) });
const tasksOf = async (code: string) =>
  ctx.sql<{ kind: string; status: string; assigneeId: number }[]>`SELECT kind, status, assignee_id FROM room_clean_tasks WHERE space_id = ${spaceId[code]!} ORDER BY id`;

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 20, width: 3, zone: 'female' })).status).toBe(200);
  foot = await addItem(ctx, { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  techId = await addTechnician(ctx, { techNo: '01', name: '技师01', gender: 'female', grade: 'professional' });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techId}/state`, { action: 'sign_in' })).status).toBe(200);
  for (const [username, displayName] of [
    ['km-qing', '清房小青'],
    ['km-cha', '查房小查'],
  ] as const) {
    await createStaff(ctx.sql, { username, displayName, role: 'clerk', position: 'kangmei.staff', password: 'unused-Pass-1214', mustChangePassword: false });
    who[username] = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = ${username}`)[0]!.id);
  }
  // 技师到房核对手牌（默认开）与这里无关，关掉；「待查」打开（helpers 里关着）
  await rules({ tagCheck: false, inspectStep: true });
  // 店主 2026-12-15：台球设成开单即占用、选进台位（休闲娱乐页的台位，不在房态页上）
  const usage = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as { businessTypes: string[] };
  const u = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { ...usage, businessTypes: [...new Set([...usage.businessTypes, '台球'])], leisureTypes: ['台球'] });
  expect(u.status, JSON.stringify(u.body)).toBe(200);
});
afterAll(async () => ctx?.close());

describe('规则：清洁完成以后先待查（默认开）', () => {
  it('默认开；老的规则（没有这一项）读出来按开', () => {
    expect(DEFAULT_ROOM_CENTER_RULES.inspectStep).toBe(true);
    expect(normalizeRoomCenterRules({}).inspectStep).toBe(true);
    expect(normalizeRoomCenterRules({ inspectStep: false }).inspectStep).toBe(false);
  });
});

test('待清 → 待查 → 空闲（店主 2026-12-14）', async ({ step }) => {
  await step('清洁完成转待查：看板计数、卡片带清洁完成的时刻；待查的不能开房；查房完成转空闲；房间历史写清', async () => {
    await dirty('K701');
    await ok('K701', 'cleaned');
    const b = await board();
    const r = b.rooms.find((x) => x.code === 'K701')!;
    expect(b.inspectStep).toBe(true);
    expect(r.status).toBe('inspect');
    expect(r.inspectSince).toBeTruthy();
    expect(b.total.inspect).toBeGreaterThanOrEqual(1);
    expect(b.categories.reduce((n, c) => n + c.counts.inspect, 0)).toBe(b.total.inspect);
    // 待查的房不能开
    const tag = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'F001', zone: 'female' }] });
    expect(tag.status, JSON.stringify(tag.body)).toBe(201);
    const reg = await api(ctx.app, ctx.clerk, 'POST', on('K701', 'register'), {
      clientKey: randomUUID(),
      tagCode: 'F001',
      itemId: foot,
      technicianId: techId,
      tier: 'standard',
      quantity: 1,
      callType: 'designated',
      sellerNo: '',
      note: '',
      start: 'now',
      expectedTotal: 19800,
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(409);
    expect(reg.body.error.code).toBe('ROOM_INSPECT');
    // 不是待查的不能点查房完成；待查的再点清洁完成也不行
    expect((await act('K702', 'inspected')).body.error.code).toBe('ROOM_NOT_INSPECT');
    expect((await act('K701', 'cleaned')).body.error.code).toBe('ROOM_NOT_DIRTY');
    await ok('K701', 'inspected');
    expect((await room('K701')).status).toBe('free');
    const h = (await api(ctx.app, ctx.clerk, 'GET', on('K701', 'history'))).body as RoomHistory;
    const texts = JSON.stringify(h);
    expect(texts).toContain('转待查');
    expect(texts).toContain('查房完成');
  });
  await step('查房没过标回待清：待查 → 待清；再清洁完成又是待查', async () => {
    await dirty('K702');
    await ok('K702', 'cleaned');
    expect((await room('K702')).status).toBe('inspect');
    await ok('K702', 'dirty', { note: '毛巾没换' });
    const r = await room('K702');
    expect(r.status).toBe('dirty');
    expect(r.dirtyNote).toBe('毛巾没换');
    await ok('K702', 'cleaned');
    expect((await room('K702')).status).toBe('inspect');
    await ok('K702', 'inspected');
    expect((await room('K702')).status).toBe('free');
  });
  await step('虫洞位不走待查；规则关了清洁完成直接空闲', async () => {
    await dirty('W701');
    await ok('W701', 'cleaned');
    expect((await room('W701')).status).toBe('free');
    await rules({ inspectStep: false });
    expect((await board()).inspectStep).toBe(false);
    await dirty('K703');
    await ok('K703', 'cleaned');
    expect((await room('K703')).status).toBe('free');
    await rules({ inspectStep: true });
  });
  await step('台位（店主 2026-12-15）：在台位页收拾，清洁完成直接空闲、不走待查；标待清、维修、恢复照房态的接口', async () => {
    const b = await board();
    expect(b.inspectStep).toBe(true);
    expect(b.tables.map((t) => t.code)).toContain('T701');
    expect(b.rooms.map((r) => r.code)).not.toContain('T701');
    await dirty('T701');
    await ok('T701', 'cleaned');
    expect((await room('T701')).status).toBe('free');
    const h = JSON.stringify((await api(ctx.app, ctx.clerk, 'GET', on('T701', 'history'))).body as RoomHistory);
    expect(h).not.toContain('转待查');
    await ok('T701', 'maintenance', { reason: '台呢破了', expectedAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect((await room('T701')).status).toBe('maintenance');
    await ok('T701', 'restore', { note: '' });
    expect((await room('T701')).status).toBe('free');
  });
});

test('清房员、查房员两套（店主 2026-12-14）', async ({ step }) => {
  await step('两张名单各设各的；一键分配必须说分哪一套', async () => {
    const qing = who['km-qing']!;
    const cha = who['km-cha']!;
    expect((await auto()).status).toBe(400);
    expect((await setRoster('clean', [qing])).duty).toBe('clean');
    expect((await setRoster('inspect', [cha])).duty).toBe('inspect');
    expect((await roster('clean')).staff.filter((s) => s.inspector).map((s) => s.id)).toEqual([qing]);
    expect((await roster('inspect')).staff.filter((s) => s.inspector).map((s) => s.id)).toEqual([cha]);
    // 不带 duty 的是查房员那一套（684 以来的名单）
    const plain = (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center/inspectors')).body as InspectorBoard;
    expect(plain.duty).toBe('inspect');
    const audits = await ctx.sql<{ detail: { duty: string; inspectors: string[] } }[]>`SELECT detail FROM audit_logs WHERE action = 'room_inspectors_set' ORDER BY id`;
    expect(audits.map((a) => [a.detail.duty, a.detail.inspectors])).toEqual([
      ['clean', ['清房小青']],
      ['inspect', ['查房小查']],
    ]);
  });
  await step('待清的只派清房员、待查的只派查房员；清洁完成、查房完成各自结束、各记各的', async () => {
    const qing = who['km-qing']!;
    const cha = who['km-cha']!;
    await dirty('K701');
    expect((await assign('K701', cha)).body.error.code).toBe('NOT_INSPECTOR');
    expect((await assign('K701', qing)).status).toBe(200);
    expect((await room('K701')).cleanTask).toMatchObject({ kind: 'clean', assigneeId: qing, mode: 'manual' });
    // 清洁完成：打扫那一条完成，房间待查、还没派查房员
    await ok('K701', 'cleaned');
    let r = await room('K701');
    expect(r.status).toBe('inspect');
    expect(r.cleanTask).toBeNull();
    expect(await tasksOf('K701')).toEqual([{ kind: 'clean', status: 'done', assigneeId: qing }]);
    expect((await roster('clean')).staff.find((s) => s.id === qing)).toMatchObject({ doneRooms: 1, doneBeds: 2, openRooms: 0 });
    // 待查的：派清房员不行；一键分配查房员那一套
    expect((await assign('K701', qing)).body.error.code).toBe('NOT_INSPECTOR');
    expect((await auto('clean')).body).toMatchObject({ assigned: 0 });
    const a = await auto('inspect');
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body).toMatchObject({ assigned: 1, staff: 1 });
    r = await room('K701');
    expect(r.cleanTask).toMatchObject({ kind: 'inspect', assigneeId: cha, mode: 'auto' });
    expect((await roster('inspect')).staff.find((s) => s.id === cha)).toMatchObject({ openRooms: 1, openBeds: 2 });
    // 查房完成：查房那一条完成，记进查房员今天查完的
    await ok('K701', 'inspected');
    expect((await room('K701')).status).toBe('free');
    expect((await tasksOf('K701')).map((t) => [t.kind, t.status])).toEqual([
      ['clean', 'done'],
      ['inspect', 'done'],
    ]);
    expect((await roster('inspect')).staff.find((s) => s.id === cha)).toMatchObject({ doneRooms: 1, doneBeds: 2, openRooms: 0 });
    expect((await roster('clean')).staff.find((s) => s.id === cha)).toMatchObject({ doneRooms: 0 });
    // 记录查询：两条都在，写清是打扫还是查房。记录按日历日查、营业日零点到切换时刻之间还是昨天（R40）：前后各放一天
    const today = (await api(ctx.app, ctx.clerk, 'GET', '/api/business-day')).body.today as string;
    const day = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const rec = await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/records/list?kind=clean&from=${day(-1)}&to=${day(1)}&space=${spaceId.K701}`);
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    const actions = (rec.body.rows as { action: string; result: string }[]).map((x) => [x.action, x.result]);
    expect(actions).toEqual(
      expect.arrayContaining([
        ['手动指派 · 打扫', '已完成'],
        ['一键分配 · 查房', '已完成'],
      ]),
    );
  });
  await step('台位不进一键分配（店主 2026-12-15）：待清的台位不派清房员，清房员的单子上也没有它', async () => {
    await setRoster('clean', [who['km-qing']!]);
    await dirty('T701');
    const a = await auto('clean');
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(await tasksOf('T701')).toEqual([]);
    expect((await room('T701')).cleanTask).toBeNull();
    await ok('T701', 'cleaned');
    expect((await room('T701')).status).toBe('free');
  });
  await step('查房没过标回待清：手上的查房那一条收掉（没查就结束），再派清房员', async () => {
    const qing = who['km-qing']!;
    const cha = who['km-cha']!;
    await dirty('K702');
    await ok('K702', 'cleaned');
    expect((await assign('K702', cha)).status).toBe(200);
    await ok('K702', 'dirty', { note: '地没拖干净' });
    const r = await room('K702');
    expect(r.status).toBe('dirty');
    expect(r.cleanTask).toBeNull();
    expect((await tasksOf('K702')).at(-1)).toMatchObject({ kind: 'inspect', status: 'dropped' });
    expect((await auto('clean')).body).toMatchObject({ assigned: 1 });
    expect((await room('K702')).cleanTask).toMatchObject({ kind: 'clean', assigneeId: qing });
  });
  await step('别的路径让房间不再待查（挂着查房的那一条还在）：每分钟的任务收掉房态对不上的那一种', async () => {
    const cha = who['km-cha']!;
    await ok('K702', 'cleaned');
    expect((await assign('K702', cha)).status).toBe(200);
    // 直接改库模拟别的路径把房间变成待清（查房那一条还挂着）
    await ctx.sql`UPDATE space_room_states SET inspect_at = NULL, dirty_at = now() WHERE space_id = ${spaceId.K702!}`;
    expect((await room('K702')).status).toBe('dirty');
    expect(await sweepCleanTasks(ctx)).toBe(1);
    expect((await tasksOf('K702')).at(-1)).toMatchObject({ kind: 'inspect', status: 'dropped' });
    // 再跑一次：没有要收的
    expect(await sweepCleanTasks(ctx)).toBe(0);
  });
});
