// 价格表客房那几行改房号（店主 2026-12-18 截图：客房「豪华大床房」「舒享大床房」房号一直「待补充」，房号加不进去）。
// 原因：价格表与改房号只看房态页的空间清单（roomCategoriesAdmin 的 spaces），那里不列「客房」业态——写进去的客房其实建好了，
// 这一行却看不见、再改又说「从别的行移过来」。改成客房照客房的归法（hotelCategoryOf）归行，接上数据库走一遍：
//   · 客房那一行改房号：建好看得见、再改是「留着」；还没有客房房间的标出来，提醒去建（不挡保存）；
//   · 选了客房房型、建了客房房间以后不再提醒；挂着客房房间的不能在价格表停用、不能移到不按客房收的行，能移到别的客房行；
//   · 有人住的客房：价格表上标在用，不能移；
//   · 组头改成别的业态：组里挂着客房房间的先取消挂接，整笔拒绝；
//   · 业态是「客房」的放不进不按客房收的行（放进去价格表、房态上都看不见）；
//   · 导入以表为准：表里没有、挂着客房房间的客房整份不写（只停空间，客房房间还在、还能入住）；
//   · 停用着、还挂着空间的客房房间一样挡（JG63）：原来只看在用的，放行以后每日自检「客房房间与空间台账挂接一致」变红；在「房间 → 客房」取消挂接以后就能停，
//     再写回来、再建，按原来那间恢复（房号按店唯一，历史入住单也挂在它上面）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { RoomCellPlan, RoomPriceImportPreview, RoomPriceTableView } from '../src/shared/room-groups';
import type { RoomsAdmin } from '../src/shared/rooms';
import { spaceChecks } from '../src/server/modules/spaces';
import { api, setup, type TestContext } from './helpers';
import { test } from './steps';

let ctx: TestContext;
let floor = 0;
let typeId = 0;
const ids: Record<'豪华大床房' | '舒享大床房' | '客房钟点' | '足浴包房', number> = { 豪华大床房: 0, 舒享大床房: 0, 客房钟点: 0, 足浴包房: 0 };
const head = { department: 'kangmei', dispatchTechnician: false, boardTab: '', productCategoryCode: '' } as const;
const hotelPlan = { mode: 'hotel', startPrice: 49900, startHours: 3, hourPrice: 9900, overnightPrice: 69900 } as const;

const table = async () => (await api<RoomPriceTableView>(ctx.app, ctx.owner, 'GET', '/api/admin/room-price-table')).body;
const rowOf = (t: RoomPriceTableView, id: number) => t.groups.flatMap((g) => g.rows).find((r) => r.categoryId === id)!;
const codesOf = async (id: number) => rowOf(await table(), id).rooms.map((r) => r.code);
const admin = async () => (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
const preview = async (id: number, rooms: string, extra: object = {}) =>
  (await api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${id}/rooms/preview`, { rooms, ...extra })).body;
const apply = async (id: number, rooms: string, extra: object = {}) => {
  const p = await preview(id, rooms, extra);
  return api<{ plan: RoomCellPlan; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${id}/rooms`, {
    rooms,
    ...extra,
    version: p.version,
    expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
  });
};
/** 挂着客房房间、要先取消挂接的那半句（停用着的不在清单里，写明在页面最底下） */
const UNLINK = '先在后台「房间 → 客房」里取消挂接（已经停用的在那一页最底下）';
const reasons = (p: RoomCellPlan) => p.blocked.map((b) => b.reason).join('；');

beforeAll(async () => {
  ctx = await setup();
  const rules = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/rooms/rules', { enabled: true, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 });
  expect(rules.status, JSON.stringify(rules.body)).toBe(200);
  const t = await api<RoomsAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/types', { name: '合成大床房', kind: 'daily', price: 69900 });
  expect(t.status, JSON.stringify(t.body)).toBe(200);
  typeId = t.body.types.find((x) => x.name === '合成大床房')!.id;
  const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L8', '合成八楼') RETURNING id`;
  floor = Number(f!.id);
  const hotel = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name: '客房', ...head, businessType: '客房' });
  expect(hotel.status, JSON.stringify(hotel.body)).toBe(200);
  const foot = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name: '足浴包房', ...head, businessType: '足浴' });
  const hourly = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800 };
  for (const [name, groupId, plan] of [
    ['豪华大床房', hotel.body.id, hotelPlan],
    ['舒享大床房', hotel.body.id, { ...hotelPlan, startPrice: 39900 }],
    ['客房钟点', hotel.body.id, hourly],
    ['足浴包房', foot.body.id, hourly],
  ] as const) {
    const r = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', { groupId, name, capacity: 2, remark: '', plan });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    ids[name] = r.body.id;
  }
  expect((await apply(ids.足浴包房, 'F801', { floorId: floor })).status).toBe(200);
});
afterAll(async () => ctx?.close());

describe('价格表客房那几行改房号', () => {
  it('建好看得见、再改是「留着」；还没有客房房间的标出来、提醒去建（不挡保存）', async () => {
    const p = await preview(ids.豪华大床房, 'K801、K802', { floorId: floor });
    expect([p.create, p.blocked]).toEqual([['K801', 'K802'], []]);
    expect(p.notes).toEqual([expect.stringMatching(/^K801、K802 还没有客房房间，前台还不能入住.*「豪华大床房」，先「选客房房型」，再点「建客房房间」$/)]);
    const r = await apply(ids.豪华大床房, 'K801、K802', { floorId: floor });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 原来：写进去了（200），这一行照旧「待补充」
    const row = rowOf(r.body.table, ids.豪华大床房);
    expect(row.rooms.map((x) => [x.code, x.noHotelRoom, x.inUse, x.capacity, x.floorId])).toEqual([
      ['K801', true, false, 2, floor],
      ['K802', true, false, 2, floor],
    ]);
    // 原来：再改说「从别的行移过来（原「」）」
    const again = await preview(ids.豪华大床房, 'K801、K802');
    expect([again.keep, again.move, again.create, again.disable]).toEqual([['K801', 'K802'], [], [], []]);
    // 房态房型那边也归在这一行（还没有客房房间）
    const a = await admin();
    expect(a.hotel.bare.filter((b) => b.code.startsWith('K8')).map((b) => [b.code, b.categoryId])).toEqual([
      ['K801', ids.豪华大床房],
      ['K802', ids.豪华大床房],
    ]);
    // 别的行看到的也对：移到别的行写的是从「豪华大床房」移过来
    expect((await preview(ids.舒享大床房, 'K802', { floorId: floor })).move).toEqual([{ code: 'K802', from: '豪华大床房' }]);
  });

  it('建了客房房间以后不再提醒；挂着客房房间的不能在这里停、不能移到不按客房收的行，能移到别的客房行', async () => {
    const c = (await admin()).categories.find((x) => x.id === ids.豪华大床房)!;
    const link = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${c.id}/hotel-room-type`, { roomTypeId: typeId, version: c.version });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    // 选了客房房型还没建：提醒里不再叫先选
    expect((await preview(ids.豪华大床房, 'K801、K802')).notes).toEqual([expect.stringMatching(/打开「豪华大床房」，点「建客房房间」$/)]);
    const bare = (await admin()).hotel.bare.filter((b) => b.code.startsWith('K8')).map((b) => b.spaceId);
    const built = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${c.id}/hotel-rooms`, { spaceIds: bare });
    expect(built.status, JSON.stringify(built.body)).toBe(200);
    expect(rowOf(await table(), ids.豪华大床房).rooms.map((x) => x.noHotelRoom)).toEqual([false, false]);
    expect((await preview(ids.豪华大床房, 'K801、K802')).notes).toEqual([]);

    const off = await preview(ids.豪华大床房, 'K801');
    expect(off.disable).toEqual(['K802']);
    expect(off.blocked).toEqual([{ code: 'K802', reason: `K802 挂着客房房间「K802」，不能在这里停用：${UNLINK}` }]);
    const refused = await apply(ids.豪华大床房, 'K801');
    expect(refused.status).toBe(409);

    const out = await preview(ids.足浴包房, 'F801、K802');
    expect(out.blocked).toEqual([{ code: 'K802', reason: `K802 挂着客房房间「K802」，只能放在按客房收、业态是「客房」的行；要放在这里，${UNLINK}` }]);

    const moved = await apply(ids.舒享大床房, 'K802');
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.plan.move).toEqual([{ code: 'K802', from: '豪华大床房' }]);
    expect([rowOf(moved.body.table, ids.豪华大床房).rooms.map((x) => x.code), rowOf(moved.body.table, ids.舒享大床房).rooms.map((x) => x.code)]).toEqual([['K801'], ['K802']]);
    const [s] = await ctx.sql<{ businessType: string; roomCategoryId: number }[]>`SELECT business_type, room_category_id FROM spaces WHERE code = 'K802'`;
    expect([s!.businessType, Number(s!.roomCategoryId)]).toEqual(['客房', ids.舒享大床房]);
  });

  it('组头改业态：组里有挂着客房房间的整笔拒绝，列出房号；组头与空间都不变', async () => {
    const g = (await table()).groups.find((x) => x.name === '客房')!;
    const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/groups/${g.id}`, { name: '客房', ...head, businessType: '足浴', version: g.version });
    // 原来：200，K801、K802 一起改成「足浴」，客房房间还在，客房那边就看不见它们了
    expect([r.status, (r.body as { error?: { code: string } }).error?.code], JSON.stringify(r.body)).toEqual([409, 'SPACE_HAS_ROOM']);
    expect((r.body as { error: { message: string } }).error.message).toContain('K801、K802 挂着客房房间，业态不能改成「足浴」');
    expect((await table()).groups.find((x) => x.name === '客房')!.businessType).toBe('客房');
    const types = await ctx.sql<{ businessType: string }[]>`SELECT DISTINCT business_type FROM spaces WHERE code IN ('K801', 'K802')`;
    expect(types.map((x) => x.businessType)).toEqual(['客房']);
  });

  it('有人住的客房：价格表标在用，不能移', async () => {
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'H', from: 1, to: 2, width: 3, zone: 'male' })).status).toBe(200);
    const enter = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'H001', zone: 'male' }] });
    expect(enter.status, JSON.stringify(enter.body)).toBe(201);
    const [room] = await ctx.sql<{ id: number }[]>`SELECT r.id FROM rooms r JOIN spaces s ON s.id = r.space_id WHERE s.code = 'K801'`;
    const stay = await api(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', { clientKey: randomUUID(), roomId: Number(room!.id), tagCode: 'H001', guests: 1, expectedRate: 69900 });
    expect(stay.status, JSON.stringify(stay.body)).toBe(200);
    expect(rowOf(await table(), ids.豪华大床房).rooms.map((x) => [x.code, x.inUse])).toEqual([['K801', true]]);
    const busy = await preview(ids.舒享大床房, 'K801、K802');
    expect(busy.blocked).toEqual([{ code: 'K801', reason: 'K801 有人在用，不能从「豪华大床房」移过来' }]);
  });

  it('业态是「客房」的放不进不按客房收的行；不挂客房房间的客房能停', async () => {
    const wrong = await preview(ids.客房钟点, 'K901', { floorId: floor });
    expect(reasons(wrong)).toBe('K901 的业态是「客房」，只能放在怎么收是「客房」的行：这一行放进来价格表、房态上都看不见');
    expect((await apply(ids.客房钟点, 'K901', { floorId: floor })).status).toBe(409);

    expect((await apply(ids.舒享大床房, 'K802、K803', { floorId: floor })).status).toBe(200);
    expect(await codesOf(ids.舒享大床房)).toEqual(['K802', 'K803']);
    const off = await apply(ids.舒享大床房, 'K802');
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.plan.disable).toEqual(['K803']);
    expect(await codesOf(ids.舒享大床房)).toEqual(['K802']);
  });

  it('床位照床位号认（与导入同一套）：留着的不当新建、不停用；写空间编码的说明改写床位号', async () => {
    await ctx.sql`
      INSERT INTO spaces (code, bed_no, floor_id, business_type, capacity, display_name, room_category_id)
      VALUES ('B811', 'L811', ${floor}, '足浴', 1, 'L811', ${ids.足浴包房})`;
    expect(await codesOf(ids.足浴包房)).toEqual(['F801', 'L811']);
    // 原来：L811 当新建，原来那张床位算停用
    const keep = await preview(ids.足浴包房, 'F801、L811');
    expect([keep.keep, keep.create, keep.disable, keep.blocked]).toEqual([['F801', 'L811'], [], [], []]);
    const drop = await preview(ids.足浴包房, 'F801');
    expect([drop.disable, drop.blocked]).toEqual([['L811'], []]);
    const byCode = await preview(ids.足浴包房, 'F801、L811、B811');
    expect(byCode.blocked).toEqual([{ code: 'B811', reason: expect.stringMatching(/房号 B811 是床位「L811」的空间编码.*写 L811.*换一个房号/) }]);
    expect((await apply(ids.足浴包房, 'F801、L811、B811')).status).toBe(409);
    // 单间设置清空显示名：写回床位号（原来写回空间编码 B811，价格表上多出一个显示名）
    const bed = rowOf(await table(), ids.足浴包房).rooms.find((x) => x.code === 'L811')!;
    const [sp] = await ctx.sql<{ version: number }[]>`SELECT version FROM spaces WHERE id = ${bed.spaceId}`;
    const cleared = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/spaces/${bed.spaceId}`, {
      displayName: '',
      capacity: 1,
      floorId: floor,
      zoneId: null,
      orderOutlets: null,
      version: Number(sp!.version),
    });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect((await ctx.sql`SELECT display_name FROM spaces WHERE id = ${bed.spaceId}`)[0]).toEqual({ displayName: 'L811' });
    // 停用再写回来：还是原来那张床位
    expect((await apply(ids.足浴包房, 'F801')).status).toBe(200);
    const back = await apply(ids.足浴包房, 'F801、L811');
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect([back.body.plan.restore, back.body.plan.create]).toEqual([['L811'], []]);
    expect(await ctx.sql`SELECT code, bed_no, active FROM spaces WHERE code IN ('B811', 'L811')`).toEqual([{ code: 'B811', bedNo: 'L811', active: true }]);
    expect((await apply(ids.足浴包房, 'F801')).status).toBe(200);
  });

  it('导入以表为准：表里没有、挂着客房房间的客房整份不写', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/room-price-table/export', headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    const body = { fileName: '房间价格表.xlsx', xlsxBase64: res.rawPayload.toString('base64') };
    const back = (await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', body)).body;
    // 导出带上了客房，导回差异为空（原来导出的客房行是「待补充」）
    expect([back.newRooms, back.movedRooms, back.disabledRooms], JSON.stringify(back.blocked)).toEqual([[], [], []]);
    const row = back.skus.find((s) => s.name === '舒享大床房')!.row;
    const gone = (await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { ...body, fixes: { [String(row)]: { 房号: '待补充' } } })).body;
    expect(gone.disabledRooms.map((r) => r.code)).toEqual(['K802']);
    expect(gone.ok).toBe(false);
    expect(gone.blocked).toContainEqual({ code: 'K802', row: 0, reason: `K802 挂着客房房间「K802」，表里没有它、以表为准要停用：${UNLINK}，或把它写回表里` });
    // 换到不按客房收的行也一样：原来预览放行，导入以后业态跟着变成「足浴」，客房房间还挂着
    const foot = back.skus.find((s) => s.name === '足浴包房')!.row;
    const moved = (
      await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', {
        ...body,
        fixes: { [String(row)]: { 房号: '待补充' }, [String(foot)]: { 房号: 'F801、K802' } },
      })
    ).body;
    expect([moved.movedRooms.map((r) => r.code), moved.ok]).toEqual([['K802'], false]);
    expect(moved.blocked).toContainEqual({ code: 'K802', row: foot, reason: expect.stringMatching(/^K802 挂着客房房间「K802」，只能放在怎么收是「客房」/) });
    // 换到别的客房行照常
    const big = back.skus.find((s) => s.name === '豪华大床房')!.row;
    const ok = (
      await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', {
        ...body,
        fixes: { [String(row)]: { 房号: '待补充' }, [String(big)]: { 房号: 'K801、K802' } },
      })
    ).body;
    expect(ok.blocked.filter((b) => b.code === 'K802')).toEqual([]);
  });
});

test('停用着、还挂着空间的客房房间（JG63）', async ({ step }) => {
  type Err = { error: { code: string; message: string } };
  let room = { id: 0, roomNo: '', floor: '', roomTypeId: 0, sortOrder: 0 };
  const roomsAdmin = async () => (await api<RoomsAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/rooms')).body;
  const roomNow = async (id = room.id) => (await roomsAdmin()).rooms.find((r) => r.id === id)!;
  const put = (body: object, id = room.id) => {
    const { id: _id, ...base } = room;
    return api<Err>(ctx.app, ctx.owner, 'PUT', `/api/admin/rooms/rooms/${id}`, { ...base, ...body });
  };
  const spaceIdOf = async (code: string) => Number((await ctx.sql<{ id: number }[]>`SELECT id FROM spaces WHERE code = ${code}`)[0]!.id);
  const spaceNow = async (code: string) => (await ctx.sql`SELECT active, business_type FROM spaces WHERE code = ${code}`)[0];
  /** 每日自检「客房房间与空间台账挂接一致」那一条：挂着空间的客房房间，空间要是在用的「客房」 */
  const linksOk = async () => (await spaceChecks(ctx.sql))[1]!.ok;
  const importPreview = async (fixes: (row: (name: string) => string) => object) => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/room-price-table/export', headers: { cookie: ctx.owner } });
    const body = { fileName: '房间价格表.xlsx', xlsxBase64: res.rawPayload.toString('base64') };
    const skus = (await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', body)).body.skus;
    const row = (name: string) => String(skus.find((x) => x.name === name)!.row);
    return (await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { ...body, fixes: fixes(row) })).body;
  };

  await step('准备：豪华大床房加一间 K805，建客房房间以后停用；停用不带挂接，还挂着空间', async () => {
    expect((await apply(ids.豪华大床房, 'K801、K805', { floorId: floor })).status).toBe(200);
    const built = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${ids.豪华大床房}/hotel-rooms`, { spaceIds: [await spaceIdOf('K805')] });
    expect(built.status, JSON.stringify(built.body)).toBe(200);
    const r = (await roomsAdmin()).rooms.find((x) => x.roomNo === 'K805')!;
    room = { id: r.id, roomNo: r.roomNo, floor: r.floor, roomTypeId: r.roomTypeId, sortOrder: r.sortOrder };
    expect((await put({ active: false })).status).toBe(200);
    expect(await roomNow()).toMatchObject({ active: false, spaceCode: 'K805' });
    expect(await linksOk()).toBe(true);
  });

  await step('价格表去掉 K805：挡下，写明去哪取消挂接；空间没停，自检照旧是好的', async () => {
    const off = await preview(ids.豪华大床房, 'K801');
    expect(off.disable).toEqual(['K805']);
    expect(off.blocked).toEqual([{ code: 'K805', reason: `K805 挂着客房房间「K805」，不能在这里停用：${UNLINK}` }]);
    const refused = await apply(ids.豪华大床房, 'K801');
    expect([refused.status, (refused.body as unknown as Err).error?.code]).toEqual([409, 'ROOM_CELL_BLOCKED']);
    expect(await spaceNow('K805')).toMatchObject({ active: true, businessType: '客房' });
    expect(await linksOk()).toBe(true);
  });

  await step('挪到不按客房收的行：一样挡', async () => {
    const out = await preview(ids.足浴包房, 'F801、K805');
    expect(out.blocked).toEqual([{ code: 'K805', reason: expect.stringMatching(/^K805 挂着客房房间「K805」，只能放在按客房收/) }]);
  });

  await step('留着 K805：照旧提醒这间还不能入住（停用着的不算有客房房间）', async () => {
    expect((await preview(ids.豪华大床房, 'K801、K805')).notes).toEqual([expect.stringMatching(/^K805 还没有客房房间，前台还不能入住/)]);
  });

  await step('价格表导入：以表为准停用、换到足浴包房，两种都整份不写', async () => {
    // 第二张表（房间设置）里还写着 K805，另有一句「不在价格表里」，这里只看挂着客房房间那一句
    const linked = (p: RoomPriceImportPreview) => p.blocked.filter((b) => b.code === 'K805' && b.reason.includes('挂着客房房间')).map((b) => b.reason);
    const gone = await importPreview((row) => ({ [row('豪华大床房')]: { 房号: 'K801' } }));
    expect(gone.disabledRooms.map((r) => r.code)).toEqual(['K805']);
    expect([gone.ok, linked(gone)]).toEqual([false, [`K805 挂着客房房间「K805」，表里没有它、以表为准要停用：${UNLINK}，或把它写回表里`]]);
    const moved = await importPreview((row) => ({ [row('豪华大床房')]: { 房号: 'K801' }, [row('足浴包房')]: { 房号: 'F801、K805' } }));
    expect(moved.movedRooms.map((r) => r.code)).toEqual(['K805']);
    expect([moved.ok, linked(moved)]).toEqual([false, [`K805 挂着客房房间「K805」，只能放在怎么收是「客房」、业态是「客房」的行：${UNLINK}，或把它写回客房那一行`]]);
  });

  await step('取消挂接：不写原因拒绝；写了原因就取消，房号留着、还是停用；刚被启用的不动它', async () => {
    const noReason = await put({ stopped: true, active: false, spaceId: null });
    expect([noReason.status, noReason.body.error.code]).toEqual([422, 'LINK_REASON_REQUIRED']);
    // K802 在用：拿着旧页面点「取消挂接」的，不能把在用的停掉
    const k802 = (await roomsAdmin()).rooms.find((r) => r.roomNo === 'K802')!;
    const stale = await put({ roomNo: 'K802', stopped: true, active: false, spaceId: null, linkReason: '客房房间已停用' }, k802.id);
    expect([stale.status, stale.body.error?.code]).toEqual([409, 'ROOM_ACTIVE']);
    expect(await roomNow(k802.id)).toEqual(k802);
    const done = await put({ stopped: true, active: false, spaceId: null, linkReason: '客房房间已停用' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await roomNow()).toMatchObject({ roomNo: 'K805', active: false, spaceId: null });
  });

  await step('取消以后价格表能去掉 K805：空间停用，自检照旧是好的', async () => {
    const off = await apply(ids.豪华大床房, 'K801');
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.plan.disable).toEqual(['K805']);
    expect(await spaceNow('K805')).toMatchObject({ active: false });
    expect(await linksOk()).toBe(true);
  });

  await step('写回 K805、再建客房房间：按原来那间恢复，不另建一间；一起建的新房号 K806 是新的一间', async () => {
    expect((await apply(ids.豪华大床房, 'K801、K805、K806', { floorId: floor })).status).toBe(200);
    const sid = await spaceIdOf('K805');
    const built = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${ids.豪华大床房}/hotel-rooms`, { spaceIds: [await spaceIdOf('K806'), sid] });
    expect(built.status, JSON.stringify(built.body)).toBe(200);
    const fresh = (await roomsAdmin()).rooms.find((r) => r.roomNo === 'K806')!;
    expect([fresh.active, fresh.spaceCode, fresh.id === room.id]).toEqual([true, 'K806', false]);
    expect(await roomNow()).toMatchObject({ roomNo: 'K805', active: true, spaceId: sid });
    expect((await roomsAdmin()).rooms.filter((r) => r.roomNo === 'K805').map((r) => r.id)).toEqual([room.id]);
    expect(await linksOk()).toBe(true);
  });

  await step('再停用、取消一次，在「客房」里新建房间选这个空间：同样按原来那间恢复，记「恢复房间」', async () => {
    expect((await put({ active: false })).status).toBe(200);
    expect((await put({ stopped: true, active: false, spaceId: null, linkReason: '客房房间已停用' })).status).toBe(200);
    const sid = await spaceIdOf('K805');
    const made = await api<Err>(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { roomNo: '', floor: '8', roomTypeId: typeId, sortOrder: 30, spaceId: sid });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(await roomNow()).toMatchObject({ roomNo: 'K805', active: true, spaceId: sid, floor: '8', sortOrder: 30 });
    expect((await roomsAdmin()).rooms.filter((r) => r.roomNo === 'K805').map((r) => r.id)).toEqual([room.id]);
    const [log] = await ctx.sql<{ detail: { summary: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'room_saved' AND target_id = ${String(room.id)} ORDER BY id DESC LIMIT 1`;
    expect(log!.detail.summary).toBe('恢复房间「K805」，挂接空间 K805');
  });

  await step('停用了的客房房型不能拿来恢复：与新建一样拒绝，那间照旧停着、没挂上', async () => {
    expect((await put({ active: false })).status).toBe(200);
    expect((await put({ stopped: true, active: false, spaceId: null, linkReason: '客房房间已停用' })).status).toBe(200);
    await ctx.sql`UPDATE room_types SET active = false WHERE id = ${typeId}`;
    const made = await api<Err>(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { roomNo: '', floor: '8', roomTypeId: typeId, sortOrder: 30, spaceId: await spaceIdOf('K805') });
    expect([made.status, made.body.error?.code]).toEqual([409, 'ROOM_TYPE_INACTIVE']);
    expect(await roomNow()).toMatchObject({ active: false, spaceId: null });
    await ctx.sql`UPDATE room_types SET active = true WHERE id = ${typeId}`;
  });

  await step('新建别的房号：K805 停着没挂空间也不拿它来用', async () => {
    expect((await apply(ids.豪华大床房, 'K801、K805、K806、K807', { floorId: floor })).status).toBe(200);
    const made = await api<RoomsAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { roomNo: '', floor: '8', roomTypeId: typeId, sortOrder: 40, spaceId: await spaceIdOf('K807') });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body.rooms.find((r) => r.roomNo === 'K807')!.id).not.toBe(room.id);
    expect(await roomNow()).toMatchObject({ roomNo: 'K805', active: false, spaceId: null });
  });
});
