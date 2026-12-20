// 8.2.37 房态中心改造（店主 2026-11-30《房态中心改造》，docs/V8237_ROOM_CENTER.md）的服务端用例：
//   第二项 删分区（床位转未分区）；第三项 床位自定义编号（全店唯一、开牌中提醒、历史不回写、自动编号也查重）；
//   第五项 轮钟先开房候排、补排技师、技师到房核对手牌（核对通过才计时，填错拦下并记异常）；第六项 房型 / 房间点单开关。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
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
  for (const no of ['01', '02', '03', '04', '05']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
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

test('第三项 床位自定义编号', async ({ step }) => {
  await step('填编号去空格、转大写；看板、后台列表都显示床位号；改回空用台账编码', async () => {
    const r = await setBedNo('H201', ' a07 ');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.notice).toBeNull();
    expect(r.body.admin.beds.find((b) => b.code === 'H201')).toMatchObject({ bedNo: 'A07' });
    expect((await roomById(spaceId.H201!)).code).toBe('A07');
    expect((await setBedNo('H201', null)).body.admin.beds.find((b) => b.code === 'H201')!.bedNo).toBeNull();
    expect((await roomById(spaceId.H201!)).code).toBe('H201');
    expect((await setBedNo('H201', 'A07')).status).toBe(200);
  });
  await step('全店唯一：与别的床位号、任何空间编码重复都拦下并写明是哪张；格式不对、不是床位、店员都不行', async () => {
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
  await step('加床位：填编号用它；不填按原规则自动编号（跳过被床位号占了的编码）；归进选的分区', async () => {
    const zones = await zonesAdmin();
    const a = zones.zones.find((x) => x.name === 'A区' && x.active)!.id;
    // 先让 H204 被占作别的床位的床位号：自动编号要跳过它
    expect((await setBedNo('H202', 'H204')).status).toBe(200);
    const r1 = await api<HallBedSaved>(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones/beds/new', { bedNo: 'a08', zoneId: a, clientKey: randomUUID() });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    const added = r1.body.admin.beds.find((b) => b.bedNo === 'A08')!;
    expect(added).toMatchObject({ zoneId: a, active: true });
    expect(added.code).toBe('H205');
    // 很长的自定义编号（H999999999）不把台账编码的起始序号带偏（Codex 审查 #85）
    expect((await setBedNo('H201', 'H999999999')).status).toBe(200);
    // 同一个操作编号重提：得到同一个结果，不多建（结果没收到时页面原样重提，Codex 审查 #85）
    const k2 = randomUUID();
    const r2 = await api<HallBedSaved>(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones/beds/new', { clientKey: k2 });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.admin.beds.map((b) => b.code)).toContain('H206');
    const again = await api<HallBedSaved>(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones/beds/new', { clientKey: k2 });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.admin.beds.length).toBe(r2.body.admin.beds.length);
    expect(again.body.admin.beds.map((b) => b.code)).not.toContain('H207');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones/beds/new', { clientKey: k2, bedNo: 'B99' })).status).toBe(409);
    expect((await setBedNo('H201', null)).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones/beds/new', { bedNo: 'A08', clientKey: randomUUID() })).status).toBe(409);
    // 店主 2026-12-14：房态上的分区按床位号的排（A08 → A0排），不再是后台建的分区
    expect((await board()).rooms.find((r) => r.code === 'A08')!.hallZone).toEqual({ id: 'A0', name: 'A0排' });
    // 按数量建（房型里设床位数）：自动编号同样跳过被床位号占了的编码，照样编够（Codex 审查 #85）
    expect((await setBedNo('H202', 'H207')).status).toBe(200);
    const ledger = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger;
    const lobby = ledger.spaces.find((x) => x.code === 'H201')!;
    const current = ledger.spaces.filter((x) => x.businessType === '休息大厅' && x.active).length;
    const pv = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/batch', {
      businessType: '休息大厅',
      target: current + 2,
      floorId: lobby.floorId,
      zoneId: null,
      prefix: 'H',
      width: 3,
      preview: true,
    });
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body).toMatchObject({ create: 2, codesFirst: ['H208', 'H209'], taken: [] });
    expect((await setBedNo('H202', null)).status).toBe(200);
  });
  await step('有进行中的手牌照样能改，回一句提醒；历史里登记时的显示不回写', async () => {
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

test('第六项 房间点单能力开关', async ({ step }) => {
  const admin = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as RoomCategoriesAdmin;
  const outletsOf = async (code: string) => (await roomById(spaceId[code]!)).orderOutlets;

  await step('没设为默认（店主 2026-12-19 迁移 1033）：仅足浴房、客房与轰趴房默认开全出品口，SPA 等其余房型默认关闭点单', async () => {
    if ((await admin()).categories.length === 0) expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories/defaults')).status).toBe(200);
    expect(await outletsOf('S301')).toEqual([]);
    expect(await outletsOf('F311')).toEqual(['restaurant', 'water', 'fruit']);
  });
  await step('按房型批量设、单间覆盖、改回跟房型、恢复默认；店员不能改', async () => {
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
  await step('关掉的出品口：房间里的客人下不了新单（服务端拦）', async () => {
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

test('第五项 轮钟先开房候排 + 技师到房核对手牌', async ({ step }) => {
  const sessionOf = async (code: string) => (await roomById(spaceId[code]!)).guests.flatMap((g) => g.sessions)[0]!;
  const arrive = (id: number, tagCode: string) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${id}/arrive`, { tagCode });

  await step('到房核对默认开：开房只能「稍后上钟」；钟单待上钟、要核对，钟房不能直接上钟', async () => {
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as { tagCheck: boolean; awaitTechAlertMinutes: number };
    expect(rules).toMatchObject({ tagCheck: true, awaitTechAlertMinutes: 30 });
    const g = await enter();
    const now = await register('F312', { tagCode: g.tagCode, technicianId: tech['03'], start: 'now' });
    expect(now.status).toBe(422);
    expect(now.body.error.code).toBe('TAG_CHECK_REQUIRED');
    expect((await register('F312', { tagCode: g.tagCode, technicianId: tech['03'] })).status).toBe(200);
    const s = await sessionOf('F312');
    expect(s).toMatchObject({ status: 'waiting', needsTagCheck: true, startedAt: null });
    const start = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/start`);
    expect(start.status).toBe(409);
    expect(start.body.error.code).toBe('TAG_CHECK_REQUIRED');
    const clock = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { sessions: { id: number; needsTagCheck: boolean }[] };
    expect(clock.sessions.find((x) => x.id === s.id)!.needsTagCheck).toBe(true);
  });
  await step('手牌填错：拦下、不开始计时、记异常（前台看得到，标已处理后消失）；填对：这一刻开始计时，历史里有「到房核对」', async () => {
    const s = await sessionOf('F312');
    const g = (await roomById(spaceId.F312!)).guests[0]!;
    const wrong = await arrive(s.id, 'F059');
    expect(wrong.status).toBe(409);
    expect(wrong.body.error.code).toBe('TAG_MISMATCH');
    expect((await sessionOf('F312')).status).toBe('waiting');
    const alerts = (await board()).tagAlerts;
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ expectedTag: g.tagCode, enteredTag: 'F059', techNo: '03' });
    // 不允许默认带入：空的、格式不对的拒绝
    expect((await arrive(s.id, '')).status).toBe(400);
    const ok = await arrive(s.id, g.tagCode.toLowerCase());
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const after = await sessionOf('F312');
    expect(after).toMatchObject({ status: 'serving', needsTagCheck: false });
    expect(after.startedAt).not.toBeNull();
    // 已经开始了的再核对：拒绝
    expect((await arrive(s.id, g.tagCode)).status).toBe(409);
    const h = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.F312}/history`)).body as RoomHistory;
    expect(h.rows.some((r) => r.kind === 'tag_check')).toBe(true);
    const handled = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/tag-alerts/${alerts[0]!.id}/handle`, { note: '技师看错了牌号' });
    expect(handled.status, JSON.stringify(handled.body)).toBe(200);
    expect((handled.body as RoomCenterBoard).tagAlerts).toHaveLength(0);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/tag-alerts/${alerts[0]!.id}/handle`, {})).status).toBe(409);
    const [rows] = await ctx.sql<{ n: number; bad: number }[]>`SELECT count(*)::int AS n, count(*) FILTER (WHERE NOT ok)::int AS bad FROM room_tag_checks WHERE session_id = ${s.id}`;
    expect(rows).toEqual({ n: 2, bad: 1 });
  });
  await step('全员上钟也能开房：选「暂不指定技师」（轮钟）房间进待排钟，不挂账；点钟、带了技师的拒绝', async () => {
    const g = await enter();
    expect((await register('S301', { tagCode: g.tagCode, awaitTech: true, callType: 'designated' })).status).toBe(400);
    expect((await register('S301', { tagCode: g.tagCode, awaitTech: true, callType: 'rotation', technicianId: tech['02'] })).status).toBe(400);
    const r = await register('S301', { tagCode: g.tagCode, awaitTech: true, callType: 'rotation' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const room = await roomById(spaceId.S301!);
    expect(room).toMatchObject({ status: 'in_use', phase: 'await', techText: '待排钟' });
    expect(room.guests[0]).toMatchObject({ tagCode: g.tagCode, sessions: [], pending: { itemId: foot, itemName: '足疗', quantity: 1 } });
    expect(room.since).not.toBeNull();
    const v = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${g.visitId}`)).body as { bill: { amountCents: number } };
    expect(v.bill.amountCents).toBe(0);
    // 这位客人照样能在别处消费、在房里点单（账单不受「暂无技师」影响）——别的房间登记仍拦（一位客人只登记在一间）
    expect((await register('H202', { tagCode: g.tagCode, awaitTech: true, callType: 'rotation' })).body.error.code).toBe('GUEST_REGISTERED');
    // 候排时加项目：拦下，先补排技师（否则加出来的钟挂不到这次登记上，Codex 审查 #85）
    const add = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S301}/add-item`, {
      clientKey: randomUUID(),
      visitId: g.visitId,
      itemId: foot,
      tier: 'standard',
      technicianId: tech['01'],
      callType: 'designated',
      start: 'later',
      expectedTotal: 19800,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(409);
    expect(add.body.error.code).toBe('AWAITING_TECH');
  });
  await step('补排技师：挂账派钟，钟单补到登记单上，之后照样要到房核对；不能补两次', async () => {
    const room = await roomById(spaceId.S301!);
    const guest = room.guests[0]!;
    const body = { registrationId: guest.registrationId, technicianId: tech['04'], callType: 'designated', expectedTotal: 19800 };
    const r = await api<RoomCenterBoard>(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S301}/assign`, { clientKey: randomUUID(), ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = r.body.rooms.find((x) => x.spaceId === spaceId.S301)!;
    expect(after.phase).toBe('waiting');
    expect(after.guests[0]!.pending).toBeNull();
    expect(after.guests[0]!.sessions[0]).toMatchObject({ techNo: '04', status: 'waiting', needsTagCheck: true, amount: 19800 });
    const v = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${guest.visitId}`)).body as { bill: { amountCents: number } };
    expect(v.bill.amountCents).toBe(19800);
    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S301}/assign`, { clientKey: randomUUID(), ...body });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_ASSIGNED');
    const h = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.S301}/history`)).body as RoomHistory;
    expect(h.rows.map((x) => x.kind)).toEqual(expect.arrayContaining(['register', 'assign']));
    const [reg] = await ctx.sql<{ sessionId: number | null }[]>`SELECT session_id FROM room_registrations WHERE id = ${guest.registrationId!}`;
    expect(reg!.sessionId).toBe(after.guests[0]!.sessions[0]!.id);
    // 登记单的钟单补上以后不能再改（数据库护栏）
    await expect(ctx.sql`UPDATE room_registrations SET session_id = NULL WHERE id = ${guest.registrationId!}`).rejects.toThrow();
  });
  await step('候排的直接退房：不收钱、客人离开房间；关掉到房核对以后开房照旧可以马上开始', async () => {
    const g = await enter();
    expect((await register('H202', { tagCode: g.tagCode, awaitTech: true, callType: 'rotation' })).status).toBe(200);
    expect((await roomById(spaceId.H202!)).phase).toBe('await');
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.H202}/checkout-preview`)).body as { unpaidTotal: number; version: number };
    expect(p.unpaidTotal).toBe(0);
    const out = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.H202}/checkout`, { clientKey: randomUUID(), expectedVersion: p.version, seenUnpaid: 0, inHouse: true });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect((await roomById(spaceId.H202!)).guests).toHaveLength(0);
    const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false })).status).toBe(200);
    expect((await board()).tagCheck).toBe(false);
    const g2 = await enter();
    const bed = (await board()).rooms.find((x) => x.code === 'A08')!;
    const now = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${bed.spaceId}/register`, {
      clientKey: randomUUID(),
      tagCode: g2.tagCode,
      itemId: foot,
      tier: 'standard',
      quantity: 1,
      technicianId: tech['05'],
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 19800,
    });
    expect(now.status, JSON.stringify(now.body)).toBe(200);
    expect((await roomById(bed.spaceId!)).guests[0]!.sessions[0]).toMatchObject({ needsTagCheck: false });
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: true })).status).toBe(200);
  });
});
