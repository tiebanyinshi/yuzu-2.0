// 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 69 节）：F305「足浴包房」在康美养生开不了房，提示「不安排技师、不做康美项目」，没有只开房。
// 原因是价格表导入新的房间类型时业态先写成了房间类型名「足浴包房」（JG30），不是技师服务类，房态按大厅一类开。接上数据库走一遍：
//   · 业态「足浴包房」：价格表这一组提示改成「足浴」；房态上这间不是技师房、没有只开房，只开房接口拒绝；
//   · 在价格表改组头的业态为「足浴」（「新房费计价」开着、这一行按小时收）：提示没了，房间跟着改成足浴，这间能只开房，刷手牌开上，登记单 kind = room。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { RoomCellPlan, RoomGroupView, RoomPriceTableView } from '../src/shared/room-groups';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let groupId = 0;
let rowId = 0;
let floorId = 0;

const head = { name: '足浴包房', department: 'kangmei', dispatchTechnician: false, businessType: '足浴包房', boardTab: '', productCategoryCode: '' } as const;
const table = async () => (await api<RoomPriceTableView>(ctx.app, ctx.owner, 'GET', '/api/admin/room-price-table')).body;
const group = async () => (await table()).groups.find((g) => g.id === groupId) as RoomGroupView;
const room = async (code: string) => ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.code === code)!;
const errCode = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;
const rules = async (patch: Record<string, unknown>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const openRoom = async (code: string, tagCode: string) => {
  const r = await room(code);
  return api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${r.spaceId}/open-room`, { clientKey: randomUUID(), expectedVersion: r.version, tagCode });
};
const enter = async (tagCode: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (r.body.visits as { id: number }[])[0]!.id;
};

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 5, width: 3, zone: 'female' })).status).toBe(200);
  await rules({ tagCheck: false });
  const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L7', '合成七楼') RETURNING id`;
  floorId = Number(f!.id);
  // 照价格表导入新建房间类型的样子：业态先写房间类型名（JG30），派不派技师按名字猜（足浴包房不派）
  const g = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', head);
  expect(g.status, JSON.stringify(g.body)).toBe(200);
  groupId = g.body.id;
  const row = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', {
    groupId,
    name: '双人（情侣）包房',
    capacity: 2,
    remark: '',
    plan: { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800 },
  });
  expect(row.status, JSON.stringify(row.body)).toBe(200);
  rowId = row.body.id;
  const p = (await api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${rowId}/rooms/preview`, { rooms: 'F375', floorId })).body;
  const made = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${rowId}/rooms`, {
    rooms: 'F375',
    floorId,
    version: p.version,
    expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  // 门店打开「新房费计价」（只开房的前提，JG38），开的时刻放到一天前
  await rules({ newRoomFee: { enabled: true } });
  await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 day')::text)) WHERE key = 'room_center_rules'`;
});
afterAll(async () => ctx?.close());

test('足浴包房改对业态以后能只开房（第 69 节）', async ({ step }) => {
  await step('业态「足浴包房」：价格表这一组提示改成「足浴」', async () => {
    expect((await group()).businessTypeProblem).toBe('业态「足浴包房」不是技师服务类：这一组的房在门店里开不了房、做不了项目。要能开房、做足浴项目，业态改成「足浴」');
  });

  await step('房态上这间按大厅一类、没有只开房；只开房接口拒绝，什么都没记', async () => {
    const r = await room('F375');
    expect(r).toMatchObject({ kind: 'hall', businessType: '足浴包房', status: 'free' });
    expect(r.openOnly ?? false).toBe(false);
    await enter('K001');
    const no = await openRoom('F375', 'K001');
    expect([no.status, errCode(no)], JSON.stringify(no.body)).toEqual([422, 'OPEN_ONLY_KIND']);
    expect(await ctx.sql`SELECT id FROM room_registrations WHERE space_id = ${r.spaceId!}`).toHaveLength(0);
  });

  await step('在价格表改组头的业态为「足浴」：提示没了，组里的房跟着改', async () => {
    const g = await group();
    const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/groups/${groupId}`, { ...head, businessType: '足浴', version: g.version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await group()).businessTypeProblem).toBeNull();
    const [s] = await ctx.sql<{ businessType: string }[]>`SELECT business_type FROM spaces WHERE code = 'F375'`;
    expect(s!.businessType).toBe('足浴');
  });

  await step('这间成了技师房、能只开房：刷手牌开上，登记单是只开房、不挂项目', async () => {
    const r = await room('F375');
    expect(r).toMatchObject({ kind: 'service', status: 'free', openOnly: true });
    const ok = await openRoom('F375', 'K001');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [reg] = await ctx.sql<{ kind: string; sessionId: number | null }[]>`SELECT kind, session_id FROM room_registrations WHERE space_id = ${r.spaceId!} AND status = 'open'`;
    expect(reg).toMatchObject({ kind: 'room', sessionId: null });
    expect((await room('F375')).status).toBe('in_use');
  });
});
