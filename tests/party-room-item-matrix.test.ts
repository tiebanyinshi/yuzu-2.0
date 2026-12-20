// 店主 2026-12-18：「轰趴房要能做很多其他项目」（RF136，docs/CRM_ROOM_FLOW.md 第 72 节）。连数据库走一遍：
//   · 「项目与房间」能给轰趴房（开单即占用、业态带派对）存能做的项目；客房照旧不设；
//   · 轰趴房那一列没设过：照价目表的支持房型（RF124），开了房只进大堂按摩，价目表康疗的项目拒绝（ROOM_NOT_FOR_ITEM，说价目表）；
//   · 设过：照表——勾了康疗的康疗能登记（价目表不再管），没勾的大堂按摩拒绝（说表）；改回没设又照价目表；
//   · 技师服务的房间照旧：表上写了也越不过价目表。
// 价目表的板块直接写在合成项目上（catalog_category_code），不导入价目表。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
const item: Record<'kangliao' | 'lobby' | 'spa', number> = { kangliao: 0, lobby: 0, spa: 0 };
let partyRoom = 0;
let hotelRoom = 0;
let spaRoom = 0;
let tagNo = 0;

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L2,合成娱乐区,Sample Leisure,合成样例'].join('\r\n');
const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L2,P,P201,派对房,4,合成轰趴一号,,合成派对房 P201,', 'L2,S,S201,SPA,1,合成SPA 一号,,合成 SPA S201,'].join(
  '\r\n',
);

const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const enter = async () => {
  tagNo += 1;
  const tagCode = `F${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode };
};
const register = (code: string, itemId: number, tagCode: string, technicianId: number) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, 'register'), {
    clientKey: randomUUID(),
    itemId,
    tagCode,
    technicianId,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'now',
    expectedTotal: 19800,
    join: true,
  });
const matrix = (types: { categoryId: number; categories: string[] | null; preferred: string[] }[]) => api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', { types });
const regsIn = async (code: string) => {
  const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_registrations WHERE space_id = ${spaceId[code]!}`;
  return n!.n;
};
/** 技师空着（上一条登记的钟单下掉），下一条登记能接着派 */
const freeTechs = () => ctx.sql`UPDATE technician_sessions SET status = 'done', ended_at = now() WHERE status <> 'done' AND status <> 'cancelled'`;

beforeAll(async () => {
  ctx = await setup();
  for (const [kind, csv] of [
    ['zones', ZONES_CSV],
    ['spaces', SPACES_CSV],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  // 合成价目项目：板块照价目表（按摩及助浴价格），项目分类照板块
  const make = async (key: keyof typeof item, name: string, section: string) => {
    const res = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category: section, durationMinutes: 60, technicianRequired: true, price: 19800 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    item[key] = Number(res.body.items.find((i: { name: string }) => i.name === name).id);
    await ctx.sql`UPDATE service_items SET catalog_category_code = ${`massage.${section}`}, catalog_category_name = ${section} WHERE id = ${item[key]}`;
  };
  await make('kangliao', '合成全身推拿', '康疗');
  await make('lobby', '合成肩颈放松', '大堂按摩');
  await make('spa', '合成精油 SPA', 'SPA');
  for (const no of ['01', '02', '03', '04']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, tagCheck: false })).status).toBe(200);
  const cats = ((await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as RoomCategoriesAdmin).categories;
  partyRoom = cats.find((c) => c.name === '派对房')!.id;
  hotelRoom = cats.find((c) => c.source === 'hotel')!.id;
  spaRoom = cats.find((c) => c.businessTypes.includes('SPA'))!.id;
});
afterAll(async () => ctx?.close());

test('轰趴房能做哪些项目照「项目与房间」（店主 2026-12-18，RF136）', async ({ step }) => {
  const opener = await enter();
  await step('开了房、表上没设：照价目表（RF124），大堂按摩能登记，康疗拒绝并说价目表', async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', on('P201', 'usage'), { clientKey: randomUUID(), tagCode: opener.tagCode, guests: 4, note: '' })).status).toBe(200);
    const a = await enter();
    const ok = await register('P201', item.lobby, a.tagCode, tech['01']!);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await freeTechs();
    const b = await enter();
    const before = await regsIn('P201');
    const no = await register('P201', item.kangliao, b.tagCode, tech['02']!);
    expect(no.status, JSON.stringify(no.body)).toBe(422);
    expect(no.body.error).toMatchObject({ code: 'ROOM_NOT_FOR_ITEM', message: expect.stringContaining('价目表支持') });
    expect(await regsIn('P201')).toBe(before);
  });
  await step('客房照旧不设；轰趴房能存', async () => {
    const hotel = await matrix([{ categoryId: hotelRoom, categories: ['康疗'], preferred: [] }]);
    expect([hotel.status, (hotel.body as unknown as { error?: { code: string } }).error?.code]).toEqual([422, 'ROOM_CATEGORY_NO_ITEMS']);
    const r = await matrix([{ categoryId: partyRoom, categories: ['康疗', 'SPA'], preferred: [] }]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.itemCategories[String(partyRoom)]).toEqual(['康疗', 'SPA']);
  });
  await step('设过照表：康疗、SPA 能登记（价目表不再管轰趴房），没勾的大堂按摩拒绝并说表', async () => {
    await freeTechs();
    const c = await enter();
    const ok = await register('P201', item.kangliao, c.tagCode, tech['03']!);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await freeTechs();
    const d = await enter();
    const spa = await register('P201', item.spa, d.tagCode, tech['04']!);
    expect(spa.status, JSON.stringify(spa.body)).toBe(200);
    await freeTechs();
    const e = await enter();
    const before = await regsIn('P201');
    const no = await register('P201', item.lobby, e.tagCode, tech['01']!);
    expect(no.status, JSON.stringify(no.body)).toBe(422);
    expect(no.body.error.code).toBe('ROOM_NOT_FOR_ITEM');
    expect(no.body.error.message).toContain('「大堂按摩」的项目');
    expect(no.body.error.message).not.toContain('价目表支持');
    expect(await regsIn('P201')).toBe(before);
  });
  await step('改回没设：又照价目表，康疗拒绝、大堂按摩能登记', async () => {
    expect((await matrix([{ categoryId: partyRoom, categories: null, preferred: [] }])).status).toBe(200);
    await freeTechs();
    const f = await enter();
    const no = await register('P201', item.kangliao, f.tagCode, tech['02']!);
    expect([no.status, no.body.error?.code]).toEqual([422, 'ROOM_NOT_FOR_ITEM']);
    const ok = await register('P201', item.lobby, f.tagCode, tech['02']!);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
  await step('技师服务的房间照旧：SPA 房表上写了康疗也越不过价目表', async () => {
    expect((await matrix([{ categoryId: spaRoom, categories: ['康疗', 'SPA'], preferred: [] }])).status).toBe(200);
    await freeTechs();
    const g = await enter();
    const no = await register('S201', item.kangliao, g.tagCode, tech['03']!);
    expect(no.status, JSON.stringify(no.body)).toBe(422);
    expect(no.body.error).toMatchObject({ code: 'ROOM_NOT_FOR_ITEM', message: expect.stringContaining('价目表支持') });
  });
});
