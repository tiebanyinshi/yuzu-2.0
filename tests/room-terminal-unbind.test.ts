// 房间停用、删除时包房终端一起解绑（房间价格表 5e-3d，JG32）。
// 拦这几样：价格表把房间停掉 / 整张导入删掉房间、空间台账停用 / 删除以后，终端还绑着这间房（终端照旧能看、能提交，房态上也还挂着）；
// 解绑没记审计、没写是哪个入口；别的房间的终端被一起解绑；停用以后设备又绑回这间房。
// 房号、终端号都是合成的。

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCellPlan, RoomPriceImportPreview, RoomPriceTableView } from '../src/shared/room-groups';
import type { TerminalView } from '../src/shared/room-terminal';
import type { SpaceLedger } from '../src/shared/spaces';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let floor = 0;
let rowId = 0;
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;

const HEADER = ['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号'];
const csvOf = (rooms: string) => [['房间价格表'], HEADER, ['足浴', '双人足浴包房', '2', '4', '188/2小时', '88', '799/12H', '', rooms]].map((r) => r.join(',')).join('\n');
const importRooms = async (rooms: string) => {
  const p = (await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: '房间价格.csv', csv: csvOf(rooms), floorId: floor })).body;
  expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
  const r = await api<{ table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import', {
    fileName: '房间价格.csv',
    csv: csvOf(rooms),
    floorId: floor,
    digest: p.digest,
    clientKey: randomUUID(),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.table;
};
const setRowRooms = async (rooms: string) => {
  const p = (await api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${rowId}/rooms/preview`, { rooms })).body;
  const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${rowId}/rooms`, {
    rooms,
    version: p.version,
    expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const spaceOf = async (c: string) => (await ctx.sql<{ id: number; active: boolean }[]>`SELECT id, active FROM spaces WHERE code = ${c}`)[0]!;
/** 后台按账号绑一台（旧做法，设备钥匙为空） */
const bindLegacy = async (username: string, room: string) => {
  const staffId = await createStaff(ctx.sql, { username, displayName: `终端 ${room}`, role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
  const [t] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_terminals (staff_id, space_id, note, created_by) VALUES (${staffId}, ${(await spaceOf(room)).id}, '合成', ${ctx.ownerId}) RETURNING id`;
  return Number(t!.id);
};
const terminalRow = async (id: number) => (await ctx.sql<{ active: boolean; endedBy: number | null }[]>`SELECT active, ended_by FROM room_terminals WHERE id = ${id}`)[0]!;
const unbindAudits = async (id: number) =>
  ctx.sql<{ reason: string; staffId: number }[]>`
    SELECT detail->>'reason' AS reason, staff_id FROM audit_logs WHERE action = 'room_terminal_unbind' AND target_id = ${String(id)} ORDER BY id`;

beforeAll(async () => {
  ctx = await setup();
  const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L9', '合成九楼') RETURNING id`;
  floor = Number(f!.id);
  const table = await importRooms('U301—U304');
  rowId = table.groups.flatMap((g) => g.rows).find((r) => r.name === '双人足浴包房')!.categoryId;
});
afterAll(async () => ctx?.close());

describe('房间停用、删除时终端一起解绑（5e-3d）', () => {
  it('价格表把房间停掉：设备上绑的那台解绑，终端看不到这间房，也绑不回去；别的房间的终端不动', async () => {
    const key = randomBytes(32).toString('base64url');
    await createStaff(ctx.sql, { username: 'rtu301', displayName: '终端 U301', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
    const device = `${await login(ctx.app, 'rtu301')}; yuzu_room_terminal=${key}`;
    const bound = await api(ctx.app, device, 'POST', '/api/room-terminal/bind', { deviceKey: key, spaceId: (await spaceOf('U301')).id });
    expect(bound.status, JSON.stringify(bound.body)).toBe(200);
    expect((await api<TerminalView>(ctx.app, device, 'GET', '/api/room-terminal')).body).toMatchObject({ terminal: { byDevice: true } });
    const [t] = await ctx.sql<{ id: number }[]>`SELECT id FROM room_terminals WHERE active AND space_id = ${(await spaceOf('U301')).id}`;
    const other = await bindLegacy('rtu302', 'U302');

    await setRowRooms('U302—U304');
    expect((await spaceOf('U301')).active).toBe(false);
    expect(await terminalRow(Number(t!.id))).toEqual({ active: false, endedBy: ctx.ownerId });
    expect(await unbindAudits(Number(t!.id))).toEqual([{ reason: '价格表停用房间', staffId: ctx.ownerId }]);
    expect((await terminalRow(other)).active).toBe(true);
    expect((await api<TerminalView>(ctx.app, device, 'GET', '/api/room-terminal')).body.terminal).toBeNull();
    const again = await api(ctx.app, device, 'POST', '/api/room-terminal/bind', { deviceKey: randomBytes(32).toString('base64url'), spaceId: (await spaceOf('U301')).id });
    expect([again.status, code(again)]).toEqual([422, 'NOT_TECHNICIAN_ROOM']);
  });

  it('价格表整张导入删掉房间：那间的终端解绑，记「价格表导入删房间」', async () => {
    const t = await bindLegacy('rtu304', 'U304');
    await importRooms('U302、U303');
    expect((await spaceOf('U304')).active).toBe(false);
    expect((await terminalRow(t)).active).toBe(false);
    expect((await unbindAudits(t)).map((a) => a.reason)).toEqual(['价格表导入删房间']);
  });

  it('空间台账停用一间：终端解绑；改别的字段不动终端', async () => {
    const t = await bindLegacy('rtu303', 'U303');
    const ledger = async () => (await api<SpaceLedger>(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body.spaces.find((s) => s.code === 'U303')!;
    const put = async (patch: Record<string, unknown>) => {
      const s = await ledger();
      const { floorId, zoneId, businessType, capacity, areaCentiM2, displayName, nameEn, sellable, sourceLabel, note, active, version } = s;
      const body = { floorId, zoneId, businessType, capacity, areaCentiM2, displayName, nameEn, sellable, sourceLabel, note, active, version, ...patch };
      const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/spaces/${s.id}`, body);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    await put({ note: '合成备注' });
    expect((await terminalRow(t)).active).toBe(true);
    await put({ active: false });
    expect((await terminalRow(t)).active).toBe(false);
    expect((await unbindAudits(t)).map((a) => a.reason)).toEqual(['空间台账停用']);
  });

  it('兜底：房间已停用、终端那一行还在用（这次以前停的旧数据），终端当没绑', async () => {
    await ctx.sql`INSERT INTO spaces (code, floor_id, business_type, display_name, active, created_by) VALUES ('U398', ${floor}, '足浴', 'U398', true, ${ctx.ownerId})`;
    const t = await bindLegacy('rtu398', 'U398');
    const cookie = await login(ctx.app, 'rtu398');
    expect((await api<TerminalView>(ctx.app, cookie, 'GET', '/api/room-terminal')).body.terminal).toMatchObject({ id: t, byDevice: false });
    await ctx.sql`UPDATE spaces SET active = false WHERE code = 'U398'`;
    expect((await api<TerminalView>(ctx.app, cookie, 'GET', '/api/room-terminal')).body.terminal).toBeNull();
    expect((await terminalRow(t)).active).toBe(true);
  });

  it('删除停用的空间：以前停用、还绑着的终端补上解绑；已经解绑的不再记', async () => {
    await ctx.sql`INSERT INTO spaces (code, floor_id, business_type, display_name, active, created_by) VALUES ('U399', ${floor}, '足浴', 'U399', false, ${ctx.ownerId})`;
    const stale = await bindLegacy('rtu399', 'U399');
    const pick = async (c: string) => (await ctx.sql<{ id: number; version: number }[]>`SELECT id, version FROM spaces WHERE code = ${c}`).map((r) => ({ id: Number(r.id), version: r.version }))[0]!;
    const [u301] = await ctx.sql<{ id: number }[]>`SELECT id FROM room_terminals WHERE space_id = ${(await spaceOf('U301')).id}`;
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/delete', { spaces: [await pick('U399'), await pick('U301'), await pick('U398')] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await terminalRow(stale)).active).toBe(false);
    expect((await unbindAudits(stale)).map((a) => a.reason)).toEqual(['空间台账删除']);
    expect((await unbindAudits(Number(u301!.id))).map((a) => a.reason)).toEqual(['价格表停用房间']);
  });
});
