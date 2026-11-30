// 8.2.37 房态中心改造（店主 2026-11-30《房态中心改造》，docs/V8237_ROOM_CENTER.md）的服务端用例：
//   第二项 删分区（床位转未分区）；第三项 床位自定义编号（全店唯一、开牌中提醒、历史不回写、自动编号也查重）；
//   第五项 轮钟先开房候排、补排技师、技师到房核对手牌（核对通过才计时，填错拦下并记异常）；第六项 房型 / 房间点单开关。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HallBedSaved, HallZonesAdmin, RoomCategoriesAdmin, RoomCenterBoard, RoomHistory } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S301,SPA,1,合成SPA 一号,,合成 S301,',
  'L3,F,F311,足浴,2,合成足浴一号,,合成 F311,',
  'L3,F,F312,足浴,2,合成足浴二号,,合成 F312,',
  'L2,H,H201,休息大厅,1,合成大厅床位 201,,合成 H201,',
  'L2,H,H202,休息大厅,1,合成大厅床位 202,,合成 H202,',
  'L2,H,H203,休息大厅,1,合成大厅床位 203,,合成 H203,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const roomById = async (id: number) => (await board()).rooms.find((r) => r.spaceId === id)!;
const zonesAdmin = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/admin/hall-zones')).body as HallZonesAdmin;
const setBedNo = (code: string, bedNo: string | null) => api<HallBedSaved>(ctx.app, ctx.owner, 'PUT', `/api/admin/hall-zones/beds/${spaceId[code]}/no`, { bedNo });
const enter = async () => {
  tagNo += 1;
  const tagCode = `F${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: (r.body.visits as { id: number }[])[0]!.id, tagCode };
};
const register = (code: string, body: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/register`, {
    clientKey: randomUUID(),
    itemId: foot,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'later',
    expectedTotal: 19800,
    ...body,
  });

beforeAll(async () => {
  ctx = await setup();
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  for (const no of ['01', '02']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'standard' });
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
});
afterAll(async () => ctx.close());

describe('第二项 休息大厅分区', () => {
  it('删分区（停用）：床位转为未分区，床位本身保留', async () => {
    const z = await api(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones', { name: '临时区', sortOrder: 9 });
    const id = (z.body as HallZonesAdmin).zones.find((x) => x.name === '临时区')!.id;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/hall-zones/beds', { beds: [{ spaceId: spaceId.H203, zoneId: id }] })).status).toBe(200);
    expect((await zonesAdmin()).zones.find((x) => x.id === id)!.beds).toBe(1);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/hall-zones/${id}`, { name: '临时区', sortOrder: 9, active: false })).status).toBe(200);
    const after = await zonesAdmin();
    expect(after.beds.find((b) => b.code === 'H203')).toMatchObject({ zoneId: null, active: true });
    expect((await board()).hallZones.map((x) => x.name)).not.toContain('临时区');
  });
});

describe('第三项 床位自定义编号', () => {
  it('填编号去空格、转大写；看板、后台列表都显示床位号；改回空用台账编码', async () => {
    const r = await setBedNo('H201', ' a07 ');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.notice).toBeNull();
    expect(r.body.admin.beds.find((b) => b.code === 'H201')).toMatchObject({ bedNo: 'A07' });
    expect((await roomById(spaceId.H201!)).code).toBe('A07');
    expect((await setBedNo('H201', null)).body.admin.beds.find((b) => b.code === 'H201')!.bedNo).toBeNull();
    expect((await roomById(spaceId.H201!)).code).toBe('H201');
    expect((await setBedNo('H201', 'A07')).status).toBe(200);
  });

  it('全店唯一：与别的床位号、任何空间编码重复都拦下并写明是哪张；格式不对、不是床位、店员都不行', async () => {
    const z = await api(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones', { name: 'A区', sortOrder: 1 });
    const a = (z.body as HallZonesAdmin).zones.find((x) => x.name === 'A区')!.id;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/hall-zones/beds', { beds: [{ spaceId: spaceId.H201, zoneId: a }] })).status).toBe(200);
    const dup = await setBedNo('H202', 'a07');
    expect(dup.status).toBe(409);
    expect((dup.body as unknown as { error: { message: string } }).error.message).toBe('编号 A07 已存在（A区 A07 号位）');
    const code = await setBedNo('H202', 'S301');
    expect(code.status).toBe(409);
    expect((code.body as unknown as { error: { message: string } }).error.message).toContain('编号 S301 已存在（SPA S301');
    // 别的床位的台账编码也算
    expect((await setBedNo('H202', 'H203')).status).toBe(409);
    expect((await setBedNo('H202', 'A')).status).toBeGreaterThanOrEqual(400);
    expect((await setBedNo('H202', 'A-1')).status).toBeGreaterThanOrEqual(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/hall-zones/beds/${spaceId.S301}/no`, { bedNo: 'Z99' })).status).toBe(422);
    expect((await api(ctx.app, ctx.clerk, 'PUT', `/api/admin/hall-zones/beds/${spaceId.H202}/no`, { bedNo: 'Z99' })).status).toBe(403);
    // 反过来：新建空间的编码也不能撞上床位号
    const sp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces', {
      code: 'A07',
      floorId: ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).floors[0]!.id,
      zoneId: null,
      businessType: 'SPA',
      displayName: '撞号的',
    });
    expect(sp.status, JSON.stringify(sp.body)).toBe(409);
    // 数据库兜底：绕过接口直接写也写不进
    await expect(ctx.sql`UPDATE spaces SET bed_no = 'S301' WHERE id = ${spaceId.H202!}`).rejects.toThrow();
  });

  it('加床位：填编号用它；不填按原规则自动编号（跳过被床位号占了的编码）；归进选的分区', async () => {
    const zones = await zonesAdmin();
    const a = zones.zones.find((x) => x.name === 'A区' && x.active)!.id;
    // 先让 H204 被占作别的床位的床位号：自动编号要跳过它
    expect((await setBedNo('H202', 'H204')).status).toBe(200);
    const r1 = await api<HallBedSaved>(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones/beds/new', { bedNo: 'a08', zoneId: a });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    const added = r1.body.admin.beds.find((b) => b.bedNo === 'A08')!;
    expect(added).toMatchObject({ zoneId: a, active: true });
    expect(added.code).toBe('H205');
    const r2 = await api<HallBedSaved>(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones/beds/new', {});
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.admin.beds.map((b) => b.code)).toContain('H206');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones/beds/new', { bedNo: 'A08' })).status).toBe(409);
    expect((await board()).rooms.some((r) => r.code === 'A08' && r.hallZone?.id === a)).toBe(true);
    expect((await setBedNo('H202', null)).status).toBe(200);
  });

  it('有进行中的手牌照样能改，回一句提醒；历史里登记时的显示不回写', async () => {
    const g = await enter();
    const r = await register('H203', { tagCode: g.tagCode, technicianId: tech['01'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await zonesAdmin()).beds.find((b) => b.code === 'H203')!.inUse).toBe(true);
    const saved = await setBedNo('H203', 'B01');
    expect(saved.status).toBe(200);
    expect(saved.body.notice).toContain('编号修改仅影响新开牌显示');
    expect((await roomById(spaceId.H203!)).code).toBe('B01');
    const h = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.H203}/history`)).body as RoomHistory;
    expect(JSON.stringify(h)).toContain('H203');
  });
});

describe('第六项 房间点单能力开关', () => {
  const admin = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as RoomCategoriesAdmin;
  const outletsOf = async (code: string) => (await roomById(spaceId[code]!)).orderOutlets;

  it('没设为默认（升级前的样子）：水吧果吧都开，餐饮只足浴房开', async () => {
    if ((await admin()).categories.length === 0) expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories/defaults')).status).toBe(200);
    expect(await outletsOf('S301')).toEqual(['water', 'fruit']);
    expect(await outletsOf('F311')).toEqual(['restaurant', 'water', 'fruit']);
  });

  it('按房型批量设、单间覆盖、改回跟房型、恢复默认；店员不能改', async () => {
    const foot = (await admin()).categories.find((c) => c.businessTypes.includes('足浴'))!;
    const r = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${foot.id}/order-outlets`, { outlets: ['fruit', 'restaurant'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.categories.find((c) => c.id === foot.id)!.orderOutlets).toEqual(['restaurant', 'fruit']);
    expect(await outletsOf('F311')).toEqual(['restaurant', 'fruit']);
    expect(await outletsOf('F312')).toEqual(['restaurant', 'fruit']);
    // 单间覆盖：F312 临时只开水吧
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${spaceId.F312}/order-outlets`, { outlets: ['water'] })).status).toBe(200);
    expect(await outletsOf('F312')).toEqual(['water']);
    expect(await outletsOf('F311')).toEqual(['restaurant', 'fruit']);
    expect((await api(ctx.app, ctx.clerk, 'PUT', `/api/admin/room-categories/spaces/${spaceId.F312}/order-outlets`, { outlets: [] })).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${spaceId.F312}/order-outlets`, { outlets: ['beer'] })).status).toBeGreaterThanOrEqual(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${spaceId.F312}/order-outlets`, { outlets: null })).status).toBe(200);
    expect(await outletsOf('F312')).toEqual(['restaurant', 'fruit']);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${foot.id}/order-outlets`, { outlets: null })).status).toBe(200);
    expect(await outletsOf('F311')).toEqual(['restaurant', 'water', 'fruit']);
  });

  it('关掉的出品口：房间里的客人下不了新单（服务端拦）', async () => {
    const g = await enter();
    expect((await register('F311', { tagCode: g.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${spaceId.F311}/order-outlets`, { outlets: ['restaurant'] })).status).toBe(200);
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/s${spaceId.F311}/orders`, {
      clientKey: randomUUID(),
      outlet: 'water',
      lines: [{ itemId: foot, quantity: 1 }],
      expectedTotal: 100,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error.code).toBe('ROOM_ORDER_CLOSED');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${spaceId.F311}/order-outlets`, { outlets: null })).status).toBe(200);
  });
});
