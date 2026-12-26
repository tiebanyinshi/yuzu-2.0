// 按摩项目分类（店主 2026-12-18：「每个项目能配置到对应的项目分类」「项目还可以调整项目分类，项目分类可以增加可以改名字」；
// docs/ITEM_ROOM_GROUPS.md，迁移 1022）接上数据库走一遍：
//   · 加、改名、排先后、删除，项目归哪一类；只有能改经营规则（系统设置）的岗位能改；
//   · 「项目与房间」的行：项目分类在前（没有项目的也列），没归类的项目照原来的分类接在后面；
//   · 排房按项目分类：登记时房型只做「足疗」的，归到「足疗」的项目能做（原来的分类是「足部疗愈」）、没归的 SPA 项目不能做；
//   · 改名时各店规则里那一行的设置跟着走，照原来的分类叫旧名字的项目一起归进来；页面上看到的原名对不上拒绝；
//     新名字是另一行（有没归类的项目照原来的分类在那一行）拒绝；
//   · 有在用项目的不能删；删了以后没有项目再照这个名字排房的，规则里一起去掉；
//   · 两家店同时改同一个分类的名字：一个改成、一个报原名对不上，两家店的设置都跟着改成的那个。
// 项目原来的分类（收银、提成、券按它）一直不动。全部是合成数据。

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
const assign = (itemIds: number[], groupId: number | null, cookie = ctx.owner) => api<ItemRoomGroupsAdmin>(ctx.app, cookie, 'PUT', `${URL}/items`, { itemIds, groupId });
const rename = async (name: string, to: string, from = name) => api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'PUT', `${URL}/${await groupId(name)}`, { name: to, from });
const matrix = (types: { categoryId: number; categories: string[] | null; preferred: string[] }[]) => api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', { types });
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
  // 这个文件看的是项目能不能进房，不看技师到房核对手牌
  const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false })).status).toBe(200);
  const cats = (await roomAdmin()).categories;
  footRoom = cats.find((c) => c.name === '足浴房')!.id;
  spaRoom = cats.find((c) => c.name === 'SPA房')?.id ?? cats.find((c) => c.businessTypes.includes('SPA'))!.id;
});
afterAll(async () => ctx?.close());

describe('按摩项目分类', () => {
  it('加项目分类：只有系统设置能改；同名拒绝；「项目与房间」里项目分类在前、没归类的照原来的分类接在后面', async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', URL, { name: '合成足疗' })).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'PUT', `${URL}/items`, { itemIds: [item.foot], groupId: null })).status).toBe(403);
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
    const options = (await roomAdmin()).itemCategoryOptions;
    expect(options.indexOf('合成足疗')).toBeGreaterThanOrEqual(0);
    expect(options.indexOf('合成足疗')).toBeLessThan(options.indexOf('合成足部疗愈'));
    expect(options).toContain('合成SPA身体');
  });

  it('项目归到项目分类：排房照项目分类，原来的分类不动；不要技师的不归', async () => {
    const foot = await groupId('合成足疗');
    const notTech = await assign([item.water], foot);
    expect([notTech.status, code(notTech)]).toEqual([422, 'ITEM_GROUP_NOT_TECH']);
    expect((await assign([item.foot], 999999)).status).toBe(404);
    const before = await catalogItem(item.foot);
    const r = await assign([item.foot, item.foot], foot);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.groups.find((g) => g.id === foot)!.items).toBe(1);
    // 重提结果一样
    expect((await assign([item.foot], foot)).status).toBe(200);
    const after = await catalogItem(item.foot);
    expect([after.roomGroupId, after.roomGroup, after.category]).toEqual([foot, '合成足疗', before.category]);
    // 没有项目再照「足部疗愈」排房：那一行不列了
    expect((await roomAdmin()).itemCategoryOptions).not.toContain('合成足部疗愈');

    // 足浴房只做「足疗」：归进去的足疗能做（原来的分类是足部疗愈），没归的 SPA 不能做
    expect((await matrix([{ categoryId: footRoom, categories: ['合成足疗'], preferred: ['合成足疗'] }])).status).toBe(200);
    const spa = await register('F311', await enter(), item.spa, tech['01']);
    expect([spa.status, code(spa)]).toEqual([422, 'ROOM_NOT_FOR_ITEM']);
    expect((spa.body as { error: { message: string } }).error.message).toContain('「合成SPA身体」的项目');
    const ok = await register('F311', await enter(), item.foot, tech['01']);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('改名：规则里的设置跟着走；页面看到的原名对不上拒绝；新名字是另一行的拒绝；照原来的分类叫旧名的项目一起归进来', async () => {
    const stale = await rename('合成足疗', '合成足部养生', '合成别的名字');
    expect([stale.status, code(stale)]).toEqual([409, 'VERSION_CONFLICT']);
    // 另一行：两个 SPA 项目没归类、照原来的分类在「合成SPA身体」那一行
    const taken = await rename('合成足疗', '合成SPA身体');
    expect([taken.status, code(taken)]).toEqual([409, 'ITEM_GROUP_NAME_IN_USE']);
    const r = await rename('合成足疗', '合成足部养生');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 已经是新名字的重提照样成功
    expect((await rename('合成足部养生', '合成足部养生', '合成足疗')).status).toBe(200);
    const after = await roomAdmin();
    expect(after.itemCategories[String(footRoom)]).toEqual(['合成足部养生']);
    expect(after.itemPreferred[String(footRoom)]).toEqual(['合成足部养生']);
    expect((await catalogItem(item.foot)).roomGroup).toBe('合成足部养生');
    expect((await register('F312', await enter(), item.foot, tech['02'])).status).toBe(200);

    // 与没归类的项目同名的项目分类：并成一行；改名时那两个 SPA 项目一起归进来，SPA 房的首选跟着改
    expect((await api(ctx.app, ctx.owner, 'POST', URL, { name: '合成SPA身体' })).status).toBe(200);
    expect((await matrix([{ categoryId: spaRoom, categories: null, preferred: ['合成SPA身体'] }])).status).toBe(200);
    const moved = await rename('合成SPA身体', '合成SPA疗愈');
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.items.filter((i) => i.id === item.spa || i.id === item.spa2).map((i) => i.groupId)).toEqual([await groupId('合成SPA疗愈'), await groupId('合成SPA疗愈')]);
    const now = await roomAdmin();
    expect(now.itemPreferred[String(spaRoom)]).toEqual(['合成SPA疗愈']);
    expect(now.itemCategoryOptions).not.toContain('合成SPA身体');
    expect((await catalogItem(item.spa)).category).toBe('合成SPA身体');
    const audit = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'item_room_group_saved'`;
    expect(audit[0]!.n).toBeGreaterThanOrEqual(4);
  });

  it('排先后；有在用项目的不能删；删了以后没有项目再照这个名字排房的，规则里一起去掉', async () => {
    const ids = (await groups()).groups.map((g) => g.id);
    const partial = await api(ctx.app, ctx.owner, 'PUT', `${URL}/order`, { ids: ids.slice(1) });
    expect([partial.status, code(partial)]).toEqual([409, 'ITEM_GROUPS_CHANGED']);
    const reordered = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'PUT', `${URL}/order`, { ids: [...ids].reverse() });
    expect(reordered.status, JSON.stringify(reordered.body)).toBe(200);
    expect(reordered.body.groups.map((g) => g.id)).toEqual([...ids].reverse());
    const options = (await roomAdmin()).itemCategoryOptions;
    expect(options.indexOf('合成SPA疗愈')).toBeLessThan(options.indexOf('合成足部养生'));

    const spa = await groupId('合成SPA疗愈');
    const busy = await api(ctx.app, ctx.owner, 'POST', `${URL}/${spa}/delete`, {});
    expect([busy.status, code(busy)]).toEqual([409, 'ITEM_GROUP_HAS_ITEMS']);
    // 两个 SPA 项目改回照原来的分类，再删
    expect((await assign([item.spa, item.spa2], null)).status).toBe(200);
    const gone = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'POST', `${URL}/${spa}/delete`, {});
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(gone.body.groups.map((g) => g.name)).not.toContain('合成SPA疗愈');
    // 重提照样成功
    expect((await api(ctx.app, ctx.owner, 'POST', `${URL}/${spa}/delete`, {})).status).toBe(200);
    const after = await roomAdmin();
    expect(after.itemPreferred[String(spaRoom)]).toBeUndefined();
    expect(after.itemCategoryOptions).toContain('合成SPA身体');
    expect((await catalogItem(item.spa)).roomGroup).toBeNull();
  });

  // 分类全公司一份，改名要系统设置（店主专属）：用店主的两份登录、各进一家店来模拟两家店同时改
  it('两家店同时改同一个项目分类的名字：先到的改成，后到的报原名对不上；两家店的设置都跟着改成的那个名字', async () => {
    const from = '合成足部养生';
    const id = await groupId(from);
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '合成分店主体' });
    const store = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'FD', name: '合成分店', entityId: entity.body.id });
    expect(store.status, JSON.stringify(store.body)).toBe(201);
    const storeId = Number(store.body.id);
    // 店主在分店另开一份登录
    const branch = await login(ctx.app, 'owner');
    expect((await api(ctx.app, branch, 'POST', '/api/auth/store', { storeId })).status).toBe(200);
    // 分店自己设过「项目与房间」，也提到这个分类（按名字存，房型编号是分店自己的）
    await ctx.sql`
      INSERT INTO store_settings (store_id, key, value)
      VALUES (${storeId}, 'room_center_rules', ${ctx.sql.json({ itemCategories: { '990001': [from, '合成SPA身体'] }, itemPreferred: { '990001': [from] } })})`;

    const to = ['合成足疗甲', '合成足疗乙'];
    const put = (cookie: string, name: string) => api<ItemRoomGroupsAdmin>(ctx.app, cookie, 'PUT', `${URL}/${id}`, { name, from });
    // 先拿住这把锁，等两边都排到锁后面再放：两边一定是同时改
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
    // 分类只改成一个名字，项目还在这一类
    const names = (await groups()).groups.map((g) => g.name);
    expect(names.filter((n) => [from, ...to].includes(n))).toEqual([won]);
    expect((await catalogItem(item.foot)).roomGroup).toBe(won);
    // 两家店的设置都是改成的那个名字，别的分类不动
    const hq = await roomAdmin();
    expect([hq.itemCategories[String(footRoom)], hq.itemPreferred[String(footRoom)]]).toEqual([[won], [won]]);
    const [fd] = await ctx.sql<{ value: { itemCategories: Record<string, string[]>; itemPreferred: Record<string, string[]> } }[]>`
      SELECT value FROM store_settings WHERE store_id = ${storeId} AND key = 'room_center_rules'`;
    expect(fd!.value).toMatchObject({ itemCategories: { '990001': [won, '合成SPA身体'] }, itemPreferred: { '990001': [won] } });
  });
});
