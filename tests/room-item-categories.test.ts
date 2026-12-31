// 店主 2026-12-15 需求 4：房型能做哪几类康美项目（docs/CRM_ROOM_FLOW.md 第 54 节），接上数据库走一遍：
//   · 后台给房型设能做的项目分类（只有能改经营规则的岗位；客房这类不能设，派对房店主 2026-12-18 RF136 起能设），房态看板的房间带上；房态中心规则那张卡保存不会把它冲掉；
//   · 设了的房型：登记、加项目、排队的钟、补单、钟房派钟、钟单补选房间、换项目、换房，做不了的项目都拒绝（ROOM_NOT_FOR_ITEM），
//     续钟只能加正在做的项目（店主 2026-12-15 做法二，另选项目一律 EXTEND_SAME_ITEM_ONLY），原来做着的照旧能续；
//     能做的照常；项目自己配了可用房间的照项目的；没设的房型不限（升级前一样）。
// 拦的是：以前只有登记、换房核对项目的可用房间，休息大厅、足浴房什么项目都能下；加项目、续钟、补单、钟房派钟完全不核对。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import { api, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addTechnician } from './desk-kit';
import { roomKit, importSpaces } from './room-kit';

let ctx: TestContext;
const { spaceId, board, room, on, registerRoom } = roomKit(() => ctx);
const item: Record<'lobby' | 'foot' | 'spa' | 'special', number> = { lobby: 0, foot: 0, spa: 0, special: 0 };
const tech: Record<'01' | '02' | '03' | '04', number> = { '01': 0, '02': 0, '03': 0, '04': 0 };
let tagNo = 0;
let footRoom = 0;
let spaRoom = 0;
let hallRoom = 0;
let partyRoom = 0;
let hotelRoom = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F311,足浴,1,合成足浴一号,,合成 F311,',
  'L3,F,F312,足浴,1,合成足浴二号,,合成 F312,',
  'L3,F,F313,足浴,1,合成足浴三号,,合成 F313,',
  'L3,S,S301,SPA,1,合成SPA一号,,合成 S301,',
  'L3,S,S302,SPA,1,合成SPA二号,,合成 S302,',
  'L2,H,H201,休息大厅,1,合成大厅床位 201,,合成 H201,',
  'L2,H,H202,休息大厅,1,合成大厅床位 202,,合成 H202,',
  'L2,P,P201,派对房,,合成派对房,,合成 P201,',
].join('\r\n');

const enter = () => checkinTag(ctx, seqTag('K', ++tagNo), { zone: 'female' });
const register = (code: string, tagCode: string, itemId: number, technicianId = tech['01']) => registerRoom(code, { tagCode, itemId, technicianId, expectedTotal: 19800 });
const sessionOf = async (code: string) => (await room(code)).guests[0]!.sessions[0]!;
const setCategories = (categoryId: number, categories: string[], cookie = ctx.owner) =>
  api<RoomCategoriesAdmin>(ctx.app, cookie, 'PUT', `/api/admin/room-categories/${categoryId}/item-categories`, { categories });
const refused = (r: { status: number; body: { error?: { code: string; message: string } } }, category: string) => {
  expect(r.status, JSON.stringify(r.body)).toBe(422);
  expect(r.body.error!.code).toBe('ROOM_NOT_FOR_ITEM');
  expect(r.body.error!.message).toContain(`「${category}」的项目`);
};

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  const make = async (name: string, category: string, extra: Record<string, unknown> = {}) => {
    const res = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, durationMinutes: 60, technicianRequired: true, price: 19800, ...extra });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return Number(res.body.items.find((i: { name: string }) => i.name === name).id);
  };
  item.lobby = await make('合成肩颈放松', '大堂按摩');
  item.foot = await make('合成足疗', '足部疗愈');
  item.spa = await make('合成精油 SPA', 'SPA身体');
  // 项目自己配了可用房间（F313）：照项目的，不看房型能做的分类
  item.special = await make('合成特供护理', 'SPA身体', { roomSpaceIds: [spaceId.F313] });
  for (const no of ['01', '02', '03', '04'] as const) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  // 这个文件看的是项目能不能进房，不看技师到房核对手牌
  const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false })).status).toBe(200);
  const cats = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body.categories;
  footRoom = cats.find((c) => c.name === '足浴房')!.id;
  spaRoom = cats.find((c) => c.businessTypes.includes('SPA'))!.id;
  hallRoom = cats.find((c) => c.name === '休息大厅')!.id;
  partyRoom = cats.find((c) => c.name === '派对房')!.id;
  hotelRoom = cats.find((c) => c.source === 'hotel')!.id;
});
afterAll(async () => ctx?.close());

describe('后台：房型能做的项目分类', () => {
  it('MC4 显式矩阵：未配置的房型默认不能做（[]）；只有能改经营规则的岗位能设，客房不能设（派对房 RF136 起能设）', async () => {
    const before = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
    expect(before.itemCategories).toEqual({});
    expect(before.itemCategoryOptions).toEqual(expect.arrayContaining(['大堂按摩', '足部疗愈', 'SPA身体']));
    expect((await setCategories(footRoom, ['大堂按摩'], ctx.clerk)).status).toBe(403);
    // MC4：不再接受 null（不限）
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${partyRoom}/item-categories`, { categories: null })).status).toBe(400);
    // 店主 2026-12-18（RF136）：开单即占用的派对房、轰趴房也能设；清空为 []
    const party = await setCategories(partyRoom, ['大堂按摩']);
    expect(party.status, JSON.stringify(party.body)).toBe(200);
    expect((await setCategories(partyRoom, [])).body.itemCategories[String(partyRoom)]).toEqual([]);
    const hotel = await setCategories(hotelRoom, ['大堂按摩']);
    expect(hotel.status).toBe(422);
    expect((hotel.body as unknown as { error: { code: string } }).error.code).toBe('ROOM_CATEGORY_NO_ITEMS');
    const saved = await setCategories(footRoom, ['大堂按摩', '足部疗愈', '足部疗愈']);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.itemCategories).toEqual({ [String(partyRoom)]: [], [String(footRoom)]: ['大堂按摩', '足部疗愈'] });
    expect((await setCategories(hallRoom, ['大堂按摩'])).body.itemCategories[String(hallRoom)]).toEqual(['大堂按摩']);
    // 房态看板的房间带上显式允许列表；未配的房型默认为 []（不能做），配好 SPA 房后为 ['SPA身体']
    const b0 = await board();
    expect(b0.rooms.find((r) => r.code === 'F311')!.itemCategories).toEqual(['大堂按摩', '足部疗愈']);
    expect(b0.rooms.find((r) => r.code === 'H201')!.itemCategories).toEqual(['大堂按摩']);
    expect(b0.rooms.find((r) => r.code === 'S301')!.itemCategories).toEqual([]);
    expect((await setCategories(spaRoom, ['SPA身体'])).status).toBe(200);
    expect((await board()).rooms.find((r) => r.code === 'S301')!.itemCategories).toEqual(['SPA身体']);
    // 房态中心规则那张卡保存（不带这一项）不冲掉
    const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, itemCategories: {} })).status).toBe(200);
    expect((await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body.itemCategories[String(footRoom)]).toEqual(['大堂按摩', '足部疗愈']);
  });
});

test('设了的房型只做勾的那几类（每个入口都核对）', async ({ step }) => {
  await step('登记：足浴房不做 SPA、休息大厅只做大堂项目；能做的照常；没设的 SPA 房不限；项目配了可用房间的照项目的', async () => {
    const [a, b, c, d, e] = [await enter(), await enter(), await enter(), await enter(), await enter()];
    refused(await register('F311', a.tagCode, item.spa), 'SPA身体');
    refused(await register('H201', a.tagCode, item.foot), '足部疗愈');
    const none = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_registrations WHERE visit_id = ${a.visitId}`;
    expect(none[0]!.n).toBe(0);
    expect((await register('F311', a.tagCode, item.foot)).status).toBe(200);
    expect((await register('H201', b.tagCode, item.lobby, tech['02'])).status).toBe(200);
    expect((await register('S301', c.tagCode, item.spa, tech['03'])).status).toBe(200);
    // 特供护理是 SPA身体，但项目自己配了 F313：在 F313 能做，在别的足浴房不行（说的是项目的可用房间）
    const other = await register('F312', d.tagCode, item.special, tech['04']);
    expect(other.body.error.code).toBe('ROOM_NOT_FOR_ITEM');
    expect(other.body.error.message).toContain('只在配好的房型、房间里做');
    expect((await register('F313', e.tagCode, item.special, tech['04'])).status).toBe(200);
  });
  await step('加项目、排队的钟、补单：足浴房里的客人加 SPA 都拒绝，大堂项目照常；续钟只能加正在做的项目', async () => {
    const r = await room('F311');
    const g = r.guests[0]!;
    const s = g.sessions[0]!;
    const add = (itemId: number) =>
      api(ctx.app, ctx.clerk, 'POST', on('F311', 'add-item'), {
        clientKey: randomUUID(),
        visitId: g.visitId,
        itemId,
        tier: 'standard',
        technicianId: tech['02'],
        callType: 'designated',
        expectedTotal: 19800,
      });
    refused(await add(item.spa), 'SPA身体');
    const extendOther = await api(ctx.app, ctx.clerk, 'POST', on('F311', 'extend'), { clientKey: randomUUID(), sessionId: s.id, itemId: item.spa, quantity: 1, expectedTotal: 19800 });
    expect(extendOther.status, JSON.stringify(extendOther.body)).toBe(422);
    expect(extendOther.body.error.code).toBe('EXTEND_SAME_ITEM_ONLY');
    refused(
      await api(ctx.app, ctx.clerk, 'POST', on('F311', 'queue-item'), {
        clientKey: randomUUID(),
        visitId: g.visitId,
        afterSessionId: s.id,
        itemId: item.spa,
        quantity: 1,
        mode: 'same',
        expectedTotal: 19800,
      }),
      'SPA身体',
    );
    const backfill = {
      tagCode: g.tagCode,
      itemId: item.spa,
      tier: 'standard',
      technicianId: tech['03'],
      callType: 'designated',
      sellerNo: 'clerk',
      startedAt: new Date(Date.now() - 3_600_000).toISOString(),
      expectedTotal: 19800,
    };
    refused(await api(ctx.app, ctx.owner, 'POST', on('F312', 'backfill'), { clientKey: randomUUID(), ...backfill }), 'SPA身体');
    // 被拒的一样也没挂上（只有登记的那一钟）
    const lines = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines WHERE bill_id = (SELECT bill_id FROM visits WHERE id = ${g.visitId}) AND status = 'active'`;
    expect(lines[0]!.n).toBe(1);
    // 大堂项目这间房能做，但续钟也只能加正在做的足疗（大堂项目按加项目另挂）；原来做着的足疗照旧能续
    expect((await api(ctx.app, ctx.clerk, 'POST', on('F311', 'extend'), { clientKey: randomUUID(), sessionId: s.id, itemId: item.lobby, quantity: 1, expectedTotal: 19800 })).body.error.code).toBe(
      'EXTEND_SAME_ITEM_ONLY',
    );
    expect((await api(ctx.app, ctx.clerk, 'POST', on('F311', 'extend'), { clientKey: randomUUID(), sessionId: s.id, quantity: 1, expectedTotal: 19800 })).status).toBe(200);
  });
  await step('钟房派钟进房间、钟单补选房间、换项目：做不了的都拒绝（整间换房本来就只能换同一个房型）', async () => {
    const g = await enter();
    const dispatch = (spaceIdOrNull: number | null, itemId: number, technicianId: number) =>
      api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
        clientKey: randomUUID(),
        visitId: g.visitId,
        itemId,
        technicianId,
        quantity: 1,
        callType: 'designated',
        ...(spaceIdOrNull ? { spaceId: spaceIdOrNull } : {}),
        expectedTotal: 19800,
      });
    refused(await dispatch(spaceId.F312!, item.spa, tech['04']), 'SPA身体');
    // 不选房间派出去，再在钟房补选：补到足浴房不行，补到没设的 SPA 房可以
    const loose = await dispatch(null, item.spa, tech['04']);
    expect(loose.status, JSON.stringify(loose.body)).toBe(200);
    const [sess] = await ctx.sql<{ id: number }[]>`
      SELECT s.id FROM technician_sessions s JOIN bill_lines l ON l.session_id = s.id WHERE l.bill_id = (SELECT bill_id FROM visits WHERE id = ${g.visitId}) AND l.status = 'active'`;
    refused(await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sess!.id}/space`, { spaceId: spaceId.F312, expectedVersion: 0 }), 'SPA身体');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sess!.id}/space`, { spaceId: spaceId.S302, expectedVersion: 0 })).status).toBe(200);
    // 足浴房里做足疗的换成 SPA：拒绝
    const s = await sessionOf('F311');
    refused(await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/change`, { clientKey: randomUUID(), itemId: item.spa, quantity: 1, expectedTotal: 19800 }), 'SPA身体');
  });
  await step('给足浴房显式勾上「SPA身体」：足浴房才能下 SPA（MC4 取消不限）', async () => {
    expect((await setCategories(footRoom, ['大堂按摩', '足部疗愈', 'SPA身体'])).body.itemCategories[String(footRoom)]).toEqual(['大堂按摩', '足部疗愈', 'SPA身体']);
    expect((await room('F312')).itemCategories).toEqual(['大堂按摩', '足部疗愈', 'SPA身体']);
    const g = await enter();
    // 技师都在钟上：候排（先开房、不排技师）
    const r = await api(ctx.app, ctx.clerk, 'POST', on('F312', 'register'), {
      clientKey: randomUUID(),
      tagCode: g.tagCode,
      itemId: item.spa,
      tier: 'standard',
      quantity: 1,
      callType: 'rotation',
      awaitTech: true,
      sellerNo: 'clerk',
      note: '',
      start: 'later',
      expectedTotal: 19800,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });
});
