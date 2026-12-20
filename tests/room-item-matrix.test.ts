// 店主 2026-12-15（FJ24、FJ35，docs/ROOM_BILLING_1215.md 第 5 节）：「房间 → 项目与房间」接上数据库走一遍：
//   · 那张表一次存几个房型（能做的分类、首选的分类），只改送来的房型；首选的一定要能做；客房这类不设（店主 2026-12-18 RF136 起开单即占用的轰趴房、派对房能设）；只有能改经营规则的岗位能存；
//     房态看板的房间带上首选；房态规则卡、旧的单个房型接口保存不冲掉首选（旧接口把能做里去掉的首选一起去掉）。
//   · 单个项目的例外（项目的可用房型、房间）：只改这两列，名称、价格不动；不要技师的项目不设；停用的房间拒绝；只有能管消费项目的岗位能改。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import type { Catalog } from '../src/shared/types';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
const spaceId: Record<string, number> = {};
const item: Record<'foot' | 'spa' | 'water', number> = { foot: 0, spa: 0, water: 0 };
let footRoom = 0;
let spaRoom = 0;
let partyRoom = 0;
let hotelRoom = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F311,足浴,1,合成足浴一号,,合成 F311,',
  'L3,F,F312,足浴,1,合成足浴二号,,合成 F312,',
  'L3,S,S301,SPA,1,合成SPA一号,,合成 S301,',
  'L2,P,P201,派对房,,合成派对房,,合成 P201,',
].join('\r\n');

const admin = async () => (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
const matrix = (types: { categoryId: number; categories: string[] | null; preferred: string[] }[], cookie = ctx.owner) =>
  api<RoomCategoriesAdmin>(ctx.app, cookie, 'PUT', '/api/admin/room-item-matrix', { types });
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const catalogItem = async (id: number) => ((await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog?all=1')).body as Catalog).items.find((i) => i.id === id)!;

beforeAll(async () => {
  ctx = await setup();
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  const make = async (name: string, category: string, technicianRequired = true) => {
    const res = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, durationMinutes: 60, technicianRequired, price: 19800 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return Number(res.body.items.find((i: { name: string }) => i.name === name).id);
  };
  item.foot = await make('合成足疗', '足部疗愈');
  item.spa = await make('合成精油 SPA', 'SPA身体');
  item.water = await make('合成矿泉水', '零售', false);
  const cats = (await admin()).categories;
  footRoom = cats.find((c) => c.name === '足浴房')!.id;
  spaRoom = cats.find((c) => c.name === 'SPA房')?.id ?? cats.find((c) => c.businessTypes.includes('SPA'))!.id;
  partyRoom = cats.find((c) => c.name === '派对房')!.id;
  hotelRoom = cats.find((c) => c.source === 'hotel')!.id;
});
afterAll(async () => ctx?.close());

describe('项目与房间那张表', () => {
  it('一次存几个房型；只改送来的；首选的一定要能做；客房不设、派对房能设（RF136）；只有能改经营规则的岗位能存；看板的房间带上首选', async () => {
    expect((await matrix([{ categoryId: footRoom, categories: ['足部疗愈'], preferred: ['足部疗愈'] }], ctx.clerk)).status).toBe(403);
    // 店主 2026-12-18（RF136）：开单即占用的轰趴房、派对房也能设（设过的照表）；改回没设（照价目表）
    const party = await matrix([{ categoryId: partyRoom, categories: ['足部疗愈'], preferred: [] }]);
    expect(party.status, JSON.stringify(party.body)).toBe(200);
    expect(party.body.itemCategories[String(partyRoom)]).toEqual(['足部疗愈']);
    const back = await matrix([{ categoryId: partyRoom, categories: null, preferred: [] }]);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.itemCategories[String(partyRoom)]).toBeUndefined();
    const hotel = await matrix([{ categoryId: hotelRoom, categories: ['足部疗愈'], preferred: [] }]);
    expect([hotel.status, code(hotel)]).toEqual([422, 'ROOM_CATEGORY_NO_ITEMS']);
    const off = await matrix([{ categoryId: footRoom, categories: ['足部疗愈'], preferred: ['SPA身体'] }]);
    expect([off.status, code(off)]).toEqual([422, 'PREFERRED_NOT_ALLOWED']);
    expect((await matrix([{ categoryId: 999999, categories: null, preferred: [] }])).status).toBe(404);
    expect((await matrix([])).status).toBe(400);
    expect(
      (
        await matrix([
          { categoryId: footRoom, categories: null, preferred: [] },
          { categoryId: footRoom, categories: null, preferred: [] },
        ])
      ).status,
    ).toBe(400);
    // 存不了的一格都没存上
    expect((await admin()).itemCategories).toEqual({});

    const saved = await matrix([
      { categoryId: footRoom, categories: ['足部疗愈', '足部疗愈'], preferred: ['足部疗愈'] },
      // 没设能做（不限）也能设首选
      { categoryId: spaRoom, categories: null, preferred: ['SPA身体'] },
    ]);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.itemCategories).toEqual({ [String(footRoom)]: ['足部疗愈'] });
    expect(saved.body.itemPreferred).toEqual({ [String(footRoom)]: ['足部疗愈'], [String(spaRoom)]: ['SPA身体'] });
    // 只送足浴房：SPA 房的首选照旧
    const again = await matrix([{ categoryId: footRoom, categories: ['足部疗愈', 'SPA身体'], preferred: ['足部疗愈'] }]);
    expect(again.body.itemPreferred[String(spaRoom)]).toEqual(['SPA身体']);
    expect(again.body.itemCategories[String(footRoom)]).toEqual(['足部疗愈', 'SPA身体']);

    const b = (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
    expect(b.rooms.find((r) => r.code === 'F311')).toMatchObject({ itemCategories: ['足部疗愈', 'SPA身体'], preferredCategories: ['足部疗愈'] });
    expect(b.rooms.find((r) => r.code === 'S301')).toMatchObject({ itemCategories: null, preferredCategories: ['SPA身体'] });
  });

  it('房态规则卡保存不冲掉首选；旧的单个房型接口把能做里去掉的首选一起去掉', async () => {
    const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect(rc.itemPreferred[String(footRoom)]).toEqual(['足部疗愈']);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, itemPreferred: {}, revokeMinutes: 16 })).status).toBe(200);
    expect((await admin()).itemPreferred[String(footRoom)]).toEqual(['足部疗愈']);
    const old = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${footRoom}/item-categories`, { categories: ['SPA身体'] });
    expect(old.status, JSON.stringify(old.body)).toBe(200);
    expect(old.body.itemPreferred[String(footRoom)]).toBeUndefined();
    // 改回不限、去掉首选：两样都不记
    const back = await matrix([{ categoryId: footRoom, categories: null, preferred: [] }]);
    expect(back.body.itemCategories[String(footRoom)]).toBeUndefined();
    expect(back.body.itemPreferred[String(footRoom)]).toBeUndefined();
  });
});

describe('单个项目的例外（项目的可用房型、房间）', () => {
  const put = (id: number, body: unknown, cookie = ctx.owner) => api<Catalog>(ctx.app, cookie, 'PUT', `/api/items/${id}/rooms`, body);
  it('只改这两列，名称、价格不动；都清空 = 跟分类；不要技师的不设；停用、没有的拒绝；只有能管消费项目的岗位能改', async () => {
    const before = await catalogItem(item.foot);
    expect((await put(item.foot, { roomCategoryIds: [footRoom], roomSpaceIds: [] }, ctx.clerk)).status).toBe(403);
    const r = await put(item.foot, { roomCategoryIds: [footRoom], roomSpaceIds: [spaceId.S301!] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await catalogItem(item.foot);
    expect([after.roomCategoryIds, after.roomSpaceIds]).toEqual([[footRoom], [spaceId.S301]]);
    // 版本号（rev）跟着变：别人拿着旧版本删除、恢复会被拒；别的字段不动
    expect(after.rev).not.toBe(before.rev);
    expect({ ...after, roomCategoryIds: [], roomSpaceIds: [], rev: '' }).toEqual({ ...before, roomCategoryIds: [], roomSpaceIds: [], rev: '' });
    const water = await put(item.water, { roomCategoryIds: [footRoom], roomSpaceIds: [] });
    expect([water.status, code(water)]).toEqual([422, 'ITEM_NO_ROOMS']);
    expect((await put(999999, { roomCategoryIds: [], roomSpaceIds: [] })).status).toBe(404);
    expect((await put(item.foot, { roomCategoryIds: [], roomSpaceIds: [999999] })).status).toBe(400);
    expect((await put(item.foot, { roomCategoryIds: [footRoom] })).status).toBe(400);
    expect((await put(item.foot, { roomCategoryIds: [], roomSpaceIds: [] })).status).toBe(200);
    expect({ ...(await catalogItem(item.foot)), rev: '' }).toEqual({ ...before, rev: '' });
  });
});
