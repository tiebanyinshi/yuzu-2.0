// 按摩及助浴项目分类（MC2 / MC3 / MC4 / MC5 统一收口，店主 2026-12-31，docs/MASSAGE_CATEGORY_UNIFICATION.md）：
//   · 唯一真源 item_room_groups：加、改名/改属性、排先后、删空分类；只有系统设置能改分类，改单个项目归类支持 catalog.manage / settings.manage；
//   · 「项目与房间」矩阵行完全来自 venue_scope = 'room' 的唯一项目分类（按 category_id 关联，无「不限」隐式状态，浴区分类不进矩阵）；
//   · 项目归类与改名自动同步只读镜像 service_items.category（先留档 service_item_spec_history），不再允许把在用技师项目取消归类；
//   · 多店共享唯一分类 ID：改名后所有门店读取矩阵实时显示新名，并发改名由全局咨询锁串行并报原名冲突。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { Catalog } from '../src/shared/types';
import { api, login, setup, type TestContext, errCode as code } from './helpers';
import { checkinTag, seqTag, addTechnician } from './desk-kit';
import { importSpaces } from './room-kit';

let ctx: TestContext;
const spaceId: Record<string, number> = {};
const item: Record<'foot' | 'spa' | 'spa2' | 'water', number> = { foot: 0, spa: 0, spa2: 0, water: 0 };
const tech: Record<'01' | '02' | '03', number> = { '01': 0, '02': 0, '03': 0 };
let tagNo = 0;
let footRoom = 0;
let spaRoom = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F311,足浴,1,合成足浴一号,,合成 F311,',
  'L3,F,F312,足浴,1,合成足浴二号,,合成 F312,',
  'L3,S,S301,SPA,1,合成SPA一号,,合成 S301,',
].join('\r\n');

const URL = '/api/admin/item-room-groups';
const groups = async () => (await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'GET', URL)).body;
const groupId = async (name: string) => (await groups()).groups.find((g) => g.name === name)!.id;
const roomAdmin = async () => (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
const catalogItem = async (id: number) => ((await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog?all=1')).body as Catalog).items.find((i) => i.id === id)!;
const assign = (itemIds: number[], gid: number | null, cookie = ctx.owner) => api<ItemRoomGroupsAdmin>(ctx.app, cookie, 'PUT', `${URL}/items`, { itemIds, groupId: gid });
const rename = async (name: string, to: string, from = name) => api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'PUT', `${URL}/${await groupId(name)}`, { name: to, from });
const matrix = (types: { categoryId: number; categoryIds: number[]; preferredIds: number[] }[]) => api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', { types });
const enter = async () => (await checkinTag(ctx, seqTag('G', ++tagNo), { zone: 'female' })).tagCode;
const register = (room: string, tagCode: string, itemId: number, technicianId: number) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[room]}/register`, {
    clientKey: randomUUID(),
    tagCode,
    itemId,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    technicianId,
    sellerNo: 'clerk',
    note: '',
    start: 'now',
    expectedTotal: 19800,
  });

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 20, width: 3, zone: 'female' })).status).toBe(200);
  const make = async (name: string, category: string, technicianRequired = true) => {
    const res = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, durationMinutes: 60, technicianRequired, price: 19800 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return Number(res.body.items.find((i: { name: string }) => i.name === name).id);
  };
  item.foot = await make('合成足疗', '合成足部疗愈');
  item.spa = await make('合成精油 SPA', '合成SPA身体');
  item.spa2 = await make('合成背部 SPA', '合成SPA身体');
  item.water = await make('合成矿泉水', '合成零售', false);
  for (const no of ['01', '02', '03'] as const) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false })).status).toBe(200);
  const cats = (await roomAdmin()).categories;
  footRoom = cats.find((c) => c.name === '足浴房')!.id;
  spaRoom = cats.find((c) => c.name === 'SPA房')?.id ?? cats.find((c) => c.businessTypes.includes('SPA'))!.id;
});
afterAll(async () => ctx?.close());

describe('按摩项目分类', () => {
  it('加项目分类：只有系统设置能改；同名拒绝；「项目与房间」只列 venue_scope = room 的唯一项目分类', async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', URL, { name: '合成足疗' })).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'PUT', `${URL}/items`, { itemIds: [item.foot], groupId: 1 })).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'POST', URL, { name: '  ' })).status).toBe(400);
    const added = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'POST', URL, { name: ' 合成足疗 ' });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.groups.map((g) => g.name)).toContain('合成足疗');
    const dup = await api(ctx.app, ctx.owner, 'POST', URL, { name: '合成足疗' });
    expect([dup.status, code(dup)]).toEqual([409, 'ITEM_GROUP_NAME_TAKEN']);
    // 列出的是在用、要技师的项目；矿泉水不列
    const listed = (await groups()).items.map((i) => i.id);
    expect(listed).toEqual(expect.arrayContaining([item.foot, item.spa, item.spa2]));
    expect(listed).not.toContain(item.water);
    // 房厅矩阵行完全来自 item_room_groups（venue_scope = 'room'）
    const options = (await roomAdmin()).itemCategoryOptions;
    expect(options).toContain('合成足疗');
    expect(options).toContain('合成SPA身体');
  });

  it('项目归到项目分类：排房照唯一分类 ID，只读镜像 category 同步刷新；不要技师的与取消归类均拒绝', async () => {
    const foot = await groupId('合成足疗');
    const notTech = await assign([item.water], foot);
    expect([notTech.status, code(notTech)]).toEqual([422, 'ITEM_GROUP_NOT_TECH']);
    expect((await assign([item.foot], 999999)).status).toBe(404);
    // MC3：不允许将在用技师项目取消归类（groupId = null）
    expect((await assign([item.foot], null)).status).toBe(400);
    const r = await assign([item.foot, item.foot], foot);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.groups.find((g) => g.id === foot)!.items).toBe(1);
    expect((await assign([item.foot], foot)).status).toBe(200);
    const after = await catalogItem(item.foot);
    expect([after.roomGroupId, after.roomGroup, after.category]).toEqual([foot, '合成足疗', '合成足疗']);

    // 足浴房矩阵仅勾选「合成足疗」：归进去的足疗能做，其他分类的 SPA 不能做
    expect((await matrix([{ categoryId: footRoom, categoryIds: [foot], preferredIds: [foot] }])).status).toBe(200);
    const spa = await register('F311', await enter(), item.spa, tech['01']);
    expect([spa.status, code(spa)]).toEqual([422, 'ROOM_NOT_FOR_ITEM']);
    const ok = await register('F311', await enter(), item.foot, tech['01']);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('改名：按唯一 ID 联动矩阵与只读镜像；页面看到的原名对不上拒绝；同名冲突拒绝', async () => {
    const foot = await groupId('合成足疗');
    const stale = await rename('合成足疗', '合成足部养生', '合成别的名字');
    expect([stale.status, code(stale)]).toEqual([409, 'VERSION_CONFLICT']);
    const taken = await rename('合成足疗', '合成SPA身体');
    expect([taken.status, code(taken)]).toEqual([409, 'ITEM_GROUP_NAME_TAKEN']);
    const r = await rename('合成足疗', '合成足部养生');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await rename('合成足部养生', '合成足部养生', '合成足疗')).status).toBe(200);
    const after = await roomAdmin();
    expect(after.itemCategoryIds[String(footRoom)]).toEqual([foot]);
    expect(after.itemPreferredIds[String(footRoom)]).toEqual([foot]);
    expect(after.itemCategories[String(footRoom)]).toEqual(['合成足部养生']);
    expect(after.itemPreferred[String(footRoom)]).toEqual(['合成足部养生']);
    expect((await catalogItem(item.foot)).roomGroup).toBe('合成足部养生');
    expect((await catalogItem(item.foot)).category).toBe('合成足部养生');
    expect((await register('F312', await enter(), item.foot, tech['02'])).status).toBe(200);

    // 另一分类「合成SPA身体」改名为「合成SPA疗愈」：SPA 房首选自动呈现新名，镜像同步更新且历史规格表已留档
    const spaG = await groupId('合成SPA身体');
    expect((await matrix([{ categoryId: spaRoom, categoryIds: [spaG], preferredIds: [spaG] }])).status).toBe(200);
    const moved = await rename('合成SPA身体', '合成SPA疗愈');
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.items.filter((i) => i.id === item.spa || i.id === item.spa2).map((i) => i.groupId)).toEqual([spaG, spaG]);
    const now = await roomAdmin();
    expect(now.itemPreferredIds[String(spaRoom)]).toEqual([spaG]);
    expect(now.itemPreferred[String(spaRoom)]).toEqual(['合成SPA疗愈']);
    expect((await catalogItem(item.spa)).category).toBe('合成SPA疗愈');
    const audit = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'item_room_group_saved'`;
    expect(audit[0]!.n).toBeGreaterThanOrEqual(3);
  });

  it('排先后；有在用项目的不能删；把项目转到别的分类后再删空分类', async () => {
    const ids = (await groups()).groups.map((g) => g.id);
    const partial = await api(ctx.app, ctx.owner, 'PUT', `${URL}/order`, { ids: ids.slice(1) });
    expect([partial.status, code(partial)]).toEqual([409, 'ITEM_GROUPS_CHANGED']);
    const reordered = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'PUT', `${URL}/order`, { ids: [...ids].reverse() });
    expect(reordered.status, JSON.stringify(reordered.body)).toBe(200);
    expect(reordered.body.groups.map((g) => g.id)).toEqual([...ids].reverse());
    const reorderedNames = reordered.body.groups.map((g) => g.name);
    const options = (await roomAdmin()).itemCategoryOptions;
    expect(options.indexOf(reorderedNames[0]!)).toBeLessThan(options.indexOf(reorderedNames[1]!));

    const spa = await groupId('合成SPA疗愈');
    const foot = await groupId('合成足部养生');
    const busy = await api(ctx.app, ctx.owner, 'POST', `${URL}/${spa}/delete`, {});
    expect([busy.status, code(busy)]).toEqual([409, 'ITEM_GROUP_HAS_ITEMS']);
    // 将两个 SPA 项目转移至「合成足部养生」后删除空分类
    expect((await assign([item.spa, item.spa2], foot)).status).toBe(200);
    const gone = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'POST', `${URL}/${spa}/delete`, {});
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(gone.body.groups.map((g) => g.name)).not.toContain('合成SPA疗愈');
    expect((await api(ctx.app, ctx.owner, 'POST', `${URL}/${spa}/delete`, {})).status).toBe(200);
    const after = await roomAdmin();
    expect(after.itemPreferredIds[String(spaRoom)] ?? []).not.toContain(spa);
    expect((await catalogItem(item.spa)).roomGroup).toBe('合成足部养生');
  });

  // 分类全公司一份，按唯一 ID 关联：两家店同时改名由全局咨询锁串行，先到成功、后到报版本冲突；两家店读取矩阵均自动显示新名
  it('两家店同时改同一个项目分类的名字：先到的改成，后到的报原名对不上；两家店按 ID 读取均为新名', async () => {
    const from = '合成足部养生';
    const id = await groupId(from);
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '合成分店主体' });
    const store = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'FD', name: '合成分店', entityId: entity.body.id });
    expect(store.status, JSON.stringify(store.body)).toBe(201);
    const storeId = Number(store.body.id);
    const branch = await login(ctx.app, 'owner');
    expect((await api(ctx.app, branch, 'POST', '/api/auth/store', { storeId })).status).toBe(200);
    // 分店自己设过「项目与房间」（按唯一 ID 存）
    await ctx.sql`
      INSERT INTO store_settings (store_id, key, value)
      VALUES (${storeId}, 'room_center_rules', ${ctx.sql.json({ itemCategoryIds: { '990001': [id] }, itemPreferredIds: { '990001': [id] } })})`;

    const to = ['合成足疗甲', '合成足疗乙'];
    const put = (cookie: string, name: string) => api<ItemRoomGroupsAdmin>(ctx.app, cookie, 'PUT', `${URL}/${id}`, { name, from });
    const conn = await ctx.sql.reserve();
    let both: Promise<Awaited<ReturnType<typeof put>>[]>;
    try {
      await conn.unsafe('BEGIN');
      await conn`SELECT pg_advisory_xact_lock(hashtext('item_room_groups'))`;
      both = Promise.all([put(ctx.owner, to[0]!), put(branch, to[1]!)]);
      for (let i = 0; ; i++) {
        const [w] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'advisory'`;
        if (w!.n >= 2) break;
        if (i > 200) throw new Error('两边的改名没有都排到锁后面');
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      await conn.unsafe('ROLLBACK');
      conn.release();
    }
    const results = await both;
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = to[results.findIndex((r) => r.status === 200)]!;
    const lost = results.find((r) => r.status === 409)!;
    expect(code(lost)).toBe('VERSION_CONFLICT');
    expect((lost.body as unknown as { error: { message: string } }).error.message).toContain(`刚被改成「${won}」了`);
    const names = (await groups()).groups.map((g) => g.name);
    expect(names.filter((n) => [from, ...to].includes(n))).toEqual([won]);
    expect((await catalogItem(item.foot)).roomGroup).toBe(won);
    // 总店与分店经接口读取均实时映射为新名（分店 store_settings 存 ID，无需改名写多店配置）
    const hq = await roomAdmin();
    expect([hq.itemCategories[String(footRoom)], hq.itemPreferred[String(footRoom)]]).toEqual([[won], [won]]);
    const fdAdmin = (await api<RoomCategoriesAdmin>(ctx.app, branch, 'GET', '/api/admin/room-categories')).body;
    expect([fdAdmin.itemCategories['990001'], fdAdmin.itemPreferred['990001']]).toEqual([[won], [won]]);
  });
});
