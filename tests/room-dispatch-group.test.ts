// 组头「开房派不派技师」管派钟（店主 2026-12-18，docs/PENDING_DECISIONS.md JG57，docs/ROOM_PRICE_TABLE.md 第 7 节）：
// 价格表房间类型选了「派」的，业态不在 SPA、按摩……6 种里的房也能派钟——钟房选房列表、派钟与换房间、每日自检、空间台账改业态、
// 包房终端绑房间、平面图都照这一条；选「不派」的照旧派不了。组头改成「不派」、一行换到不派的组时，房里还有派不了钟的钟单整笔拒绝，
// 结账以后再改照常。全部是合成数据。

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { spaceKind, type FloorMapData } from '../src/shared/floormap';
import { takesSessions } from '../src/shared/room-center';
import type { RoomCellPlan, RoomPriceImportPreview, RoomPriceTableView } from '../src/shared/room-groups';
import type { TerminalBindOptions } from '../src/shared/room-terminal';
import type { SpaceLedger } from '../src/shared/spaces';
import { spaceChecks } from '../src/server/modules/spaces';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
let floorId = 0;
const tech: Record<string, number> = {};
const groupId: Record<string, number> = {};
const rowId: Record<string, number> = {};
let tagNo = 0;

const plan = { mode: 'massage', freeMinutes: 30, hourPrice: 8800 } as const;
const more = { openAsk: 'ask', freeForService: true, corkage: false, capacityBlock: false, orderOutlets: null, revenueItem: '' } as const;
const head = { department: 'kangmei', boardTab: '', productCategoryCode: '' } as const;
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const HEADER = ['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号'];
const MASSAGE = '按摩期间免费；按摩结束免费30分钟';
const csvOf = (rows: string[][]) => [['房间价格表'], HEADER, ...rows].map((r) => r.join(',')).join('\n');

const table = async () => (await api<RoomPriceTableView>(ctx.app, ctx.owner, 'GET', '/api/admin/room-price-table')).body;
const ledger = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger;
const space = async (c: string) => (await ledger()).spaces.find((s) => s.code === c)!;
const cell = async (id: number, rooms: string) => {
  const p = (await api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${id}/rooms/preview`, { rooms, floorId })).body;
  const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${id}/rooms`, {
    rooms,
    floorId,
    version: p.version,
    expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const saveGroup = async (name: string, patch: Record<string, unknown>) => {
  const g = (await table()).groups.find((x) => x.name === name)!;
  return api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/groups/${g.id}`, {
    name,
    ...head,
    dispatchTechnician: g.dispatchTechnician,
    businessType: g.businessType,
    version: g.version,
    ...patch,
  });
};
const moveRow = async (name: string, toGroup: string) => {
  const r = (await table()).groups.flatMap((g) => g.rows).find((x) => x.name === name)!;
  return api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${r.categoryId}`, {
    name,
    capacity: r.capacity,
    remark: r.remark,
    plan,
    more,
    groupId: groupId[toGroup],
    version: r.version,
    planVersion: r.planVersion,
  });
};
const enter = async () => {
  tagNo += 1;
  const tag = `F${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const dispatch = (body: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    quantity: 1,
    startNow: true,
    itemId: foot,
    tier: 'standard',
    expectedTotal: 19800,
    callType: 'designated',
    ...body,
  });
const clockSpaces = async () => ((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom/spaces')).body as { code: string }[]).map((s) => s.code);
const map = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/floormap')).body as FloorMapData;
const pay = async (visitId: number) => {
  const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: preview.totalAmount,
    payments: [{ method: 'cash', amount: preview.totalAmount }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const allChecksOk = async () => {
  for (const c of await spaceChecks(ctx.sql)) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L6', '合成六楼') RETURNING id`;
  floorId = Number(f!.id);
  // 泰式房：组头选「派」，业态「泰式」不在那 6 种里；棋牌房：组头「不派」
  for (const [name, dispatchTechnician, businessType] of [
    ['泰式房', true, '泰式'],
    ['棋牌房', false, '棋牌'],
  ] as const) {
    const g = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name, ...head, dispatchTechnician, businessType });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    groupId[name] = g.body.id;
    const r = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', { groupId: g.body.id, name: `${name} · 单人`, capacity: 1, remark: '', plan });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    rowId[name] = r.body.id;
  }
  await cell(rowId['泰式房']!, 'T601、T602');
  await cell(rowId['棋牌房']!, 'Q601');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 20, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  expect(item.status, JSON.stringify(item.body)).toBe(200);
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  for (const no of ['01', '02', '03']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of ['01', '02', '03']) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
});
afterAll(async () => ctx?.close());

test('共用的判断（takesSessions、平面图 spaceKind）', async ({ step }) => {
  await step('组头派技师的房也算能派钟、平面图算技师房；不派的照业态算，那 6 种照旧能派（只加不减）', () => {
    expect(takesSessions('泰式', false, true)).toBe(true);
    expect(takesSessions('泰式', false)).toBe(false);
    expect(takesSessions('泰式', false, false)).toBe(false);
    expect(takesSessions('按摩', false, false)).toBe(true);
    expect(spaceKind('泰式', [], true)).toBe('technician');
    expect(spaceKind('泰式', [])).toBe('other');
    expect(spaceKind('客房', [], true)).toBe('room');
    // 开单即占用的业态（棋牌、轰趴）组头选了「派」照旧按使用单显示，开单、结束使用、取消不丢（#854 审查）
    expect(spaceKind('棋牌', ['棋牌'], true)).toBe('usage');
    expect(spaceKind('棋牌', ['棋牌'], false)).toBe('usage');
  });
});

test('组头选了「派」技师的房能派钟', async ({ step }) => {
  await step('建好的房照组头的业态；钟房选房列表有泰式房的两间、没有棋牌房', async () => {
    expect([(await space('T601')).businessType, (await space('Q601')).businessType]).toEqual(['泰式', '棋牌']);
    const list = await clockSpaces();
    expect(list).toEqual(expect.arrayContaining(['T601', 'T602']));
    expect(list).not.toContain('Q601');
  });
  await step('派进 T601 照常；派进棋牌房 Q601 拒绝；自检不报', async () => {
    const a = await enter();
    const t601 = await space('T601');
    const r = await dispatch({ visitId: a, technicianId: tech['01'], spaceId: t601.id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const b = await enter();
    const bad = await dispatch({ visitId: b, technicianId: tech['02'], spaceId: (await space('Q601')).id });
    expect(code(bad)).toBe('SPACE_NOT_SERVICE');
    await allChecksOk();
  });
  await step('平面图：T601 服务中、T602 空闲（技师房）、Q601 照「其他」', async () => {
    const m = await map();
    const kinds = Object.fromEntries(m.spaces.filter((s) => ['T601', 'T602', 'Q601'].includes(s.code)).map((s) => [s.code, spaceKind(s.businessType, m.usageTypes, s.groupDispatch)]));
    expect(kinds).toEqual({ T601: 'technician', T602: 'technician', Q601: 'other' });
    expect(m.sessions.some((s) => s.spaceId === m.spaces.find((x) => x.code === 'T601')!.id && s.status === 'serving')).toBe(true);
  });
  await step('空间台账改 T601 的业态：组头派技师，改成别的业态照样派得了钟，房里有钟也能改', async () => {
    const s = await space('T601');
    const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/spaces/${s.id}`, {
      floorId: s.floorId,
      zoneId: s.zoneId,
      businessType: '泰式按摩',
      capacity: s.capacity,
      areaCentiM2: s.areaCentiM2,
      displayName: s.displayName,
      nameEn: s.nameEn,
      sellable: s.sellable,
      sourceLabel: s.sourceLabel,
      note: s.note,
      active: s.active,
      version: s.version,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await allChecksOk();
  });
});

test('改成「不派」：房里有派不了钟的钟单整笔拒绝，结账以后照常', async ({ step }) => {
  await step('组头改成不派：T601 有钟，整笔拒绝，组头不变', async () => {
    const r = await saveGroup('泰式房', { dispatchTechnician: false });
    expect([r.status, code(r)]).toEqual([409, 'ROOM_GROUP_HAS_SESSIONS']);
    expect((await table()).groups.find((g) => g.name === '泰式房')!.dispatchTechnician).toBe(true);
  });
  await step('这一行换到不派的棋牌房组：一样拒绝，行还在原来的组', async () => {
    const r = await moveRow('泰式房 · 单人', '棋牌房');
    expect([r.status, code(r)]).toEqual([409, 'ROOM_GROUP_HAS_SESSIONS']);
    expect((await table()).groups.find((g) => g.name === '泰式房')!.rows.map((x) => x.name)).toEqual(['泰式房 · 单人']);
  });
  await step('导入（以表为准）把这一行挪到不派的棋牌房组：有人在用的房不能换组，整份拒绝、什么都不改', async () => {
    const csv = csvOf([
      ['棋牌房', '泰式房 · 单人', '1', '2', MASSAGE, '88', '499', '', 'T601、T602'],
      ['', '棋牌房 · 单人', '1', '1', MASSAGE, '88', '499', '', 'Q601'],
    ]);
    const p = await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: '房间价格.csv', csv });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import', { fileName: '房间价格.csv', csv, digest: p.body.digest, clientKey: randomUUID() });
    expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([422, 'IMPORT_INVALID']);
    expect((await table()).groups.find((g) => g.name === '泰式房')!.rows.map((x) => x.name)).toEqual(['泰式房 · 单人']);
  });
  await step('结账以后改成不派照常；钟房列表没有了 T601、T602，派进去拒绝；自检不报', async () => {
    const t601 = await space('T601');
    const s = ((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body.sessions as { visitId: number; space: { id: number } | null }[]).find((x) => x.space?.id === t601.id)!;
    await pay(s.visitId);
    const r = await saveGroup('泰式房', { dispatchTechnician: false });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const list = await clockSpaces();
    expect(list).not.toContain('T601');
    expect(list).not.toContain('T602');
    const c = await enter();
    expect(code(await dispatch({ visitId: c, technicianId: tech['01'], spaceId: (await space('T602')).id }))).toBe('SPACE_NOT_SERVICE');
    await allChecksOk();
  });
  await step('棋牌房改成派：Q601 能派钟了', async () => {
    expect((await saveGroup('棋牌房', { dispatchTechnician: true })).status).toBe(200);
    expect(await clockSpaces()).toContain('Q601');
    const d = await enter();
    const r = await dispatch({ visitId: d, technicianId: tech['02'], spaceId: (await space('Q601')).id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await allChecksOk();
  });
});

test('包房终端：组头派技师的房能绑，不派的不能', async ({ step }) => {
  await step('绑房间的清单有 Q601（棋牌房改成派了）、没有 T602（泰式房改成不派了）；绑 T602 拒绝，绑 Q601 照常', async () => {
    await createStaff(ctx.sql, { username: 'rt0601', displayName: '包房终端号', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
    const key = randomBytes(32).toString('base64url');
    const rt = `${await login(ctx.app, 'rt0601')}; yuzu_room_terminal=${key}`;
    const opts = (await api<TerminalBindOptions>(ctx.app, rt, 'GET', '/api/room-terminal/rooms')).body;
    const codes = opts.types.flatMap((t) => t.rooms.map((r) => r.code));
    expect(codes).toContain('Q601');
    expect(codes).not.toContain('T602');
    expect(code(await api(ctx.app, rt, 'POST', '/api/room-terminal/bind', { deviceKey: key, spaceId: (await space('T602')).id }))).toBe('NOT_TECHNICIAN_ROOM');
    const ok = await api(ctx.app, rt, 'POST', '/api/room-terminal/bind', { deviceKey: key, spaceId: (await space('Q601')).id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
});

test('空间台账改业态：按业态归房型的房，照改完的业态核对派不派技师（#854 审查）', async ({ step }) => {
  // 这时棋牌房组头选了「派」。台账里新建的 Q609 没直接指定房型，按业态「棋牌」归到棋牌房这一行
  await step('Q609 按业态归到棋牌房、能派钟，派进去一张', async () => {
    await ctx.sql`UPDATE room_categories SET business_types = ARRAY['棋牌'] WHERE id = ${rowId['棋牌房']!}`;
    const c = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces', { code: 'Q609', floorId, businessType: '棋牌', displayName: 'Q609' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const [row] = await ctx.sql<{ roomCategoryId: number | null }[]>`SELECT room_category_id FROM spaces WHERE code = 'Q609'`;
    expect(row!.roomCategoryId).toBeNull();
    expect(await clockSpaces()).toContain('Q609');
    const v = await enter();
    const r = await dispatch({ visitId: v, technicianId: tech['03'], spaceId: (await space('Q609')).id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });
  await step('改成「茶室」（不归哪个房型、也不是那 6 种）：改完就派不了钟，房里有钟单整笔拒绝，业态不变；自检不报', async () => {
    const s = await space('Q609');
    const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/spaces/${s.id}`, {
      floorId: s.floorId,
      zoneId: s.zoneId,
      businessType: '茶室',
      capacity: s.capacity,
      areaCentiM2: s.areaCentiM2,
      displayName: s.displayName,
      nameEn: s.nameEn,
      sellable: s.sellable,
      sourceLabel: s.sourceLabel,
      note: s.note,
      active: s.active,
      version: s.version,
    });
    expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([409, 'SPACE_HAS_SESSIONS']);
    expect((await space('Q609')).businessType).toBe('棋牌');
    await allChecksOk();
  });
});
