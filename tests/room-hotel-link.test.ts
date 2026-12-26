// 店主 2026-12-15 第 2 批 2e（docs/ROOM_BILLING_1215.md 第 10 节、FJ23、FJ28）：客房这一类的房型挂客房房型、客房房间跟着房型走，接上数据库走一遍。
//   · 只有客房这一类的房型能选客房房型；一个客房房型只给一个在用的房型；改成别的种类时挂的清掉；带版本号；
//   · 第二个客房房型（大房间）可以一种业态都不管，房间按选的客房房型、按房号归进来；
//   · 归房型：移过去客房房型跟着改、空间记成按房号归它；挂的客房房型跟房型选的不一样的标「对不上」，移到它现在的房型就对上；
//     「客房」空间还没有客房房间的就地建；有人住、客房房型要改的整批拒绝；
//   · 在客房这一类的房型下批量建：同一个事务建空间和客房房间，建好就能入住；没选客房房型、客房功能没开的拒绝；
//   · 房态页按同一条归页签；旧设置换算按同一条把客房算进房型。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { FeeConvertPreview } from '../src/shared/room-fee-convert';
import type { RoomsAdmin } from '../src/shared/rooms';
import type { SpaceBatchResult, SpaceLedger } from '../src/shared/spaces';
import { api, setup, type TestContext } from './helpers';
import { roomKit, importSpaces } from './room-kit';

let ctx: TestContext;
const { spaceId, board } = roomKit(() => ctx);
const typeId: Record<'合成小房间' | '合成大房间' | '合成钟点', number> = { 合成小房间: 0, 合成大房间: 0, 合成钟点: 0 };

const admin = async () => (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
const ledger = async () => (await api<SpaceLedger>(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body;
const err = (r: { body: unknown }) => (r.body as { error?: { code: string; message: string } }).error;
const cat = async (name: string) => (await admin()).categories.find((c) => c.name === name)!;
const hotelRoom = async (roomNo: string) => (await admin()).hotel.rooms.find((r) => r.roomNo === roomNo);
const link = async (name: string, roomTypeId: number | null) => {
  const c = await cat(name);
  return api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${c.id}/hotel-room-type`, { roomTypeId, version: c.version });
};
const place = async (name: string, body: { roomIds?: number[]; spaceIds?: number[] }) =>
  api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${(await cat(name)).id}/hotel-rooms`, body);
const roomRow = async (roomNo: string) => {
  const [r] = await ctx.sql<{ id: number; roomTypeId: number; spaceId: number | null; roomCategoryId: number | null }[]>`
    SELECT r.id, r.room_type_id, r.space_id, s.room_category_id FROM rooms r LEFT JOIN spaces s ON s.id = r.space_id WHERE r.room_no = ${roomNo}`;
  return r ? { ...r, id: Number(r.id), roomTypeId: Number(r.roomTypeId), roomCategoryId: r.roomCategoryId === null ? null : Number(r.roomCategoryId) } : undefined;
};
const hotelRules = (enabled: boolean) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/rooms/rules', { enabled, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 9, width: 3, zone: 'male' })).status).toBe(200);
  expect((await hotelRules(true)).status).toBe(200);
  for (const [name, kind, price, blockMinutes] of [
    ['合成小房间', 'daily', 59900, undefined],
    ['合成大房间', 'daily', 69900, undefined],
    ['合成钟点', 'hourly', 39900, 180],
  ] as const) {
    const r = await api<RoomsAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/types', { name, kind, price, ...(blockMinutes ? { blockMinutes } : {}) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    typeId[name] = r.body.types.find((t) => t.name === name)!.id;
  }
  const zones = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成三楼,Sample L3,合成样例'].join('\r\n');
  const spaces = [
    '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
    'L3,H,H391,客房,2,合成客房 H391,,,',
    'L3,H,H392,客房,2,合成客房 H392,,,',
    'L3,H,H393,客房,2,合成客房 H393,,,',
    'L3,M,M391,足浴,2,合成足浴 M391,,,',
  ].join('\r\n');
  await importSpaces(ctx, { zones: zones, spaces: spaces });
  for (const s of (await ledger()).spaces) spaceId[s.code] = s.id;
  // H391、H392 有客房房间（小房间），H393 只有空间
  for (const code of ['H391', 'H392']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { floor: '3', roomTypeId: typeId['合成小房间'], spaceId: spaceId[code] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
});

describe('客房房型对上客房房价', () => {
  it('只有客房这一类能选；一个客房房型只给一个；带版本号；改成别的种类清掉', async () => {
    const before = await admin();
    expect(before.hotel.enabled).toBe(true);
    const hotel = before.categories.find((c) => c.name === '客房')!;
    expect(hotel).toMatchObject({ source: 'hotel', hotelRoomTypeId: null });
    // 没选客房房型：客房按业态归它，不算对不上；H393 还没有客房房间
    expect(before.hotel.rooms.filter((r) => r.roomNo.startsWith('H39'))).toEqual([
      expect.objectContaining({ roomNo: 'H391', categoryId: hotel.id, mismatch: false, inUse: false }),
      expect.objectContaining({ roomNo: 'H392', categoryId: hotel.id, mismatch: false }),
    ]);
    expect(before.hotel.bare).toEqual([{ spaceId: spaceId.H393, code: 'H393', categoryId: hotel.id }]);
    expect(before.placement.find((p) => p.id === hotel.id)?.rooms).toBe(3);

    expect(err(await link('足浴房', typeId['合成小房间']))?.code).toBe('CATEGORY_NOT_HOTEL');
    const ok = await link('客房', typeId['合成小房间']);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.categories.find((c) => c.name === '客房')).toMatchObject({ hotelRoomTypeId: typeId['合成小房间'], version: hotel.version + 1 });
    const stale = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${hotel.id}/hotel-room-type`, { roomTypeId: null, version: hotel.version });
    expect(err(stale)?.code).toBe('CATEGORY_STALE');
    const [audit] = await ctx.sql<{ detail: { change: string; summary: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'room_category' AND target_id = ${hotel.id} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ change: 'hotel_room_type', summary: '房型「客房」的客房房型：没选 → 合成小房间' });

    // 第二个客房房型：一种业态都不管也能建（房间按选的客房房型归进来）
    const made = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '合成大房', source: 'hotel', businessTypes: [], sortOrder: 9300 });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(err(await link('合成大房', typeId['合成小房间']))?.code).toBe('HOTEL_TYPE_TAKEN');
    expect((await link('合成大房', typeId['合成大房间'])).status).toBe(200);

    // 改成别的种类：挂的清掉（数据库也拦着）
    const tmp = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '合成临时', source: 'hotel', businessTypes: [], sortOrder: 9310 });
    expect(tmp.status).toBe(200);
    expect((await link('合成临时', typeId['合成钟点'])).status).toBe(200);
    const t = await cat('合成临时');
    const changed = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${t.id}`, {
      name: '合成临时',
      source: 'party',
      businessTypes: ['合成派对'],
      sortOrder: 9310,
      active: false,
      version: t.version,
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.categories.find((c) => c.id === t.id)?.hotelRoomTypeId).toBeNull();
    await expect(ctx.sql`UPDATE room_categories SET hotel_room_type_id = ${typeId['合成钟点']} WHERE id = ${t.id}`).rejects.toThrow(/room_categories_hotel_room_type_check/);
  });

  it('归房型：移过去客房房型跟着改；对不上的标出来、对上；没有房间的空间就地建；有人住拒绝', async () => {
    const small = await cat('客房');
    const big = await cat('合成大房');
    // H393 就地建客房房间（按「客房」选的小房间）
    const built = await place('客房', { spaceIds: [spaceId.H393!] });
    expect(built.status, JSON.stringify(built.body)).toBe(200);
    expect(built.body.hotel.bare).toEqual([]);
    expect(await roomRow('H393')).toMatchObject({ roomTypeId: typeId['合成小房间'], spaceId: spaceId.H393, roomCategoryId: small.id });
    // 再点一次结果一样：不多建
    expect((await place('客房', { spaceIds: [spaceId.H393!] })).status).toBe(200);
    expect(Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM rooms WHERE room_no = 'H393'`)[0]!.n)).toBe(1);
    // 不是客房的空间拒绝
    expect(err(await place('客房', { spaceIds: [spaceId.M391!] }))?.code).toBe('SPACE_NOT_HOTEL');

    // H391 移到大房：客房房型改成大房间，空间按房号归大房
    const h901 = (await roomRow('H391'))!;
    const moved = await place('合成大房', { roomIds: [h901.id] });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await roomRow('H391')).toMatchObject({ roomTypeId: typeId['合成大房间'], roomCategoryId: big.id });
    expect(moved.body.hotel.rooms.find((r) => r.roomNo === 'H391')).toMatchObject({ categoryId: big.id, mismatch: false, typeName: '合成大房间' });
    expect(moved.body.placement.find((p) => p.id === big.id)?.rooms).toBe(1);
    // 房态页：H391 在大房的页签，H392 在客房的
    const b = await board();
    expect(b.rooms.find((r) => r.code === 'H391')?.categoryKey).toBe(`c${big.id}`);
    expect(b.rooms.find((r) => r.code === 'H392')?.categoryKey).toBe(`c${small.id}`);
    expect(b.categories.find((c) => c.id === big.id)?.counts.total).toBe(1);

    // 在「房间 → 客房」把 H392 改成钟点：对不上；移到它现在的房型就对上
    const h902 = (await roomRow('H392'))!;
    const edit = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/rooms/rooms/${h902.id}`, { floor: '3', roomTypeId: typeId['合成钟点'], sortOrder: 0, active: true });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(await hotelRoom('H392')).toMatchObject({ categoryId: small.id, mismatch: true, typeName: '合成钟点' });
    expect((await place('客房', { roomIds: [h902.id] })).status).toBe(200);
    expect(await hotelRoom('H392')).toMatchObject({ categoryId: small.id, mismatch: false, typeName: '合成小房间' });

    // 有人住：客房房型要改的拒绝（入住单按入住时的房型收）；同一个房型里不改房型的照样能归
    const enter = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'K001', zone: 'male' }] });
    expect(enter.status, JSON.stringify(enter.body)).toBe(201);
    const stay = await api(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', { clientKey: randomUUID(), roomId: h901.id, tagCode: 'K001', guests: 1, expectedRate: 69900 });
    expect(stay.status, JSON.stringify(stay.body)).toBe(200);
    expect(await hotelRoom('H391')).toMatchObject({ inUse: true });
    const busy = await place('客房', { roomIds: [h901.id, h902.id] });
    expect(err(busy)).toMatchObject({ code: 'ROOM_IN_USE', message: expect.stringContaining('H391') });
    expect(await roomRow('H392')).toMatchObject({ roomCategoryId: small.id });
    expect((await place('合成大房', { roomIds: [h901.id] })).status).toBe(200);

    // 没选客房房型的房型不能归
    const bare = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '合成没挂', source: 'hotel', businessTypes: [], sortOrder: 9320 });
    expect(bare.status).toBe(200);
    expect(err(await place('合成没挂', { roomIds: [h902.id] }))?.code).toBe('HOTEL_TYPE_MISSING');
  });

  it('在客房这一类的房型下批量建：建空间同时建客房房间、能入住；没选客房房型、客房功能没开、不带房型都拒绝', async () => {
    const big = await cat('合成大房');
    const floorId = (await ledger()).floors.find((f) => f.code === 'L3')!.id;
    const body = (extra: Record<string, unknown>) => ({ businessType: '客房', add: 2, floorId, zoneId: null, prefix: 'HB', start: null, width: 3, namePrefix: '合成大房 ', capacity: 2, ...extra });
    expect(err(await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/batch', { ...body({}), preview: true }))?.code).toBe('SPACE_BATCH_HOTEL');
    expect(err(await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/batch', { ...body({ categoryId: (await cat('合成没挂')).id }), preview: true }))?.code).toBe('HOTEL_TYPE_MISSING');
    expect(err(await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/batch', { ...body({ businessType: '足浴', categoryId: big.id }), preview: true }))?.code).toBe('SPACE_BATCH_HOTEL');
    const preview = await api<SpaceBatchResult>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/batch', { ...body({ categoryId: big.id }), preview: true });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ create: 2, codesFirst: ['HB001', 'HB002'], taken: [] });

    // 客房功能关着：不建
    expect((await hotelRules(false)).status).toBe(200);
    const off = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/batch', {
      ...body({ categoryId: big.id }),
      start: preview.body.start,
      current: preview.body.current,
      clientKey: randomUUID(),
    });
    expect(err(off)?.code).toBe('HOTEL_OFF');
    expect(await roomRow('HB001')).toBeUndefined();
    expect((await hotelRules(true)).status).toBe(200);

    const saved = await api<SpaceBatchResult>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/batch', {
      ...body({ categoryId: big.id }),
      start: preview.body.start,
      current: preview.body.current,
      clientKey: randomUUID(),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.created).toBe(2);
    for (const code of ['HB001', 'HB002']) {
      expect(await roomRow(code)).toMatchObject({ roomTypeId: typeId['合成大房间'], roomCategoryId: big.id });
      expect(await hotelRoom(code)).toMatchObject({ categoryId: big.id, mismatch: false, inUse: false });
    }
    // 建好就能入住
    const enter = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'K002', zone: 'male' }] });
    expect(enter.status).toBe(201);
    const stay = await api(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', { clientKey: randomUUID(), roomId: (await roomRow('HB001'))!.id, tagCode: 'K002', guests: 1, expectedRate: 69900 });
    expect(stay.status, JSON.stringify(stay.body)).toBe(200);
    // 房号与已有的客房房间重了列出来
    const again = await api<SpaceBatchResult>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/batch', { ...body({ categoryId: big.id, start: 1 }), preview: true });
    expect(again.body.taken).toEqual(['HB001', 'HB002']);
  });

  it('旧设置换算按同一条把客房算进房型', async () => {
    const p = (await api<FeeConvertPreview>(ctx.app, ctx.owner, 'GET', '/api/admin/room-fee-plans/convert')).body;
    const row = (name: string) => p.rows.find((r) => r.name === name)!;
    expect(row('合成大房').result.olds).toEqual(['客房房型「合成大房间」：全天房每晚 ¥699：H391、HB001、HB002']);
    expect(row('客房').result.olds.join('；')).toContain('H392、H393');
  });
});
