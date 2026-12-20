// 价格表客房那几行改房号（店主 2026-12-18 截图：客房「豪华大床房」「舒享大床房」房号一直「待补充」，房号加不进去）。
// 原因：价格表与改房号只看房态页的空间清单（roomCategoriesAdmin 的 spaces），那里不列「客房」业态——写进去的客房其实建好了，
// 这一行却看不见、再改又说「从别的行移过来」。改成客房照客房的归法（hotelCategoryOf）归行，接上数据库走一遍：
//   · 客房那一行改房号：建好看得见、再改是「留着」；还没有客房房间的标出来，提醒去建（不挡保存）；
//   · 选了客房房型、建了客房房间以后不再提醒；挂着客房房间的不能在价格表停用、不能移到不按客房收的行，能移到别的客房行；
//   · 有人住的客房：价格表上标在用，不能移；
//   · 业态是「客房」的放不进不按客房收的行（放进去价格表、房态上都看不见）；
//   · 导入以表为准：表里没有、挂着客房房间的客房整份不写（只停空间，客房房间还在、还能入住）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { RoomCellPlan, RoomPriceImportPreview, RoomPriceTableView } from '../src/shared/room-groups';
import type { RoomsAdmin } from '../src/shared/rooms';
import { api, setup, type TestContext } from './helpers';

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
    expect(off.blocked).toEqual([{ code: 'K802', reason: 'K802 挂着客房房间「K802」，不能在这里停用：先在后台「房间 → 客房」里取消挂接或停用这间客房房间' }]);
    const refused = await apply(ids.豪华大床房, 'K801');
    expect(refused.status).toBe(409);

    const out = await preview(ids.足浴包房, 'F801、K802');
    expect(out.blocked).toEqual([{ code: 'K802', reason: 'K802 挂着客房房间「K802」，只能放在按客房收、业态是「客房」的行' }]);

    const moved = await apply(ids.舒享大床房, 'K802');
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.plan.move).toEqual([{ code: 'K802', from: '豪华大床房' }]);
    expect([rowOf(moved.body.table, ids.豪华大床房).rooms.map((x) => x.code), rowOf(moved.body.table, ids.舒享大床房).rooms.map((x) => x.code)]).toEqual([['K801'], ['K802']]);
    const [s] = await ctx.sql<{ businessType: string; roomCategoryId: number }[]>`SELECT business_type, room_category_id FROM spaces WHERE code = 'K802'`;
    expect([s!.businessType, Number(s!.roomCategoryId)]).toEqual(['客房', ids.舒享大床房]);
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
    expect(gone.blocked).toContainEqual({ code: 'K802', row: 0, reason: 'K802 挂着客房房间「K802」，表里没有它、以表为准要停用：先在后台「房间 → 客房」里取消挂接或停用这间客房房间，或把它写回表里' });
  });
});
