// 后台「空间台账 → 房态房型」树状管理（店主 2026-12-10，docs/CRM_ROOM_FLOW.md 第 22 节）服务端：
// 台位的业态（台球、足球这些不归房型、休闲娱乐页「台位」里列）、改房号（983 只在这里放行，旧房号留作别名）、房间按房号归房型、大类改名与解散。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import type { UsageRules } from '../src/shared/usages';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
const id: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成娱乐区,Sample Fun,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S601,SPA,2,合成SPA 一,,合成 S601,',
  'L3,S,S602,SPA,2,合成SPA 二,,合成 S602,',
  'L3,T,T601,台球,4,合成台球 一,,合成 T601,',
  'L3,T,T602,台球,4,合成台球 二,,合成 T602,',
  'L3,F,F601,足球,6,合成足球,,合成 F601,',
  'L3,G,G601,密室,6,合成密室,,合成 G601,',
  'L3,P,P601,派对房,,合成派对房,,合成 P601,',
  'L3,H,H601,休息大厅,1,合成床位,,合成 H601,',
  'L3,K,K601,客房,2,合成客房,,合成 K601,',
].join('\r\n');

const admin = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as RoomCategoriesAdmin;
const ledger = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger;
const versionOf = async (spaceId: number) => (await ledger()).spaces.find((s) => s.id === spaceId)!.version;
const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const tables = (types: string[]) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-categories/table-types', { types });
const recode = async (spaceId: number, code: string, version?: number) =>
  api(ctx.app, ctx.owner, 'POST', `/api/admin/spaces/${spaceId}/recode`, { code, version: version ?? (await versionOf(spaceId)) });
const assign = async (spaceId: number, categoryId: number | null, version?: number) =>
  api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${spaceId}/category`, { categoryId, version: version ?? (await versionOf(spaceId)) });
const category = async (name: string) => (await admin()).categories.find((c) => c.name === name)!;
const newCategory = async (body: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { sortOrder: 9000, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body as RoomCategoriesAdmin).categories.find((c) => c.name === body.name)!;
};

beforeAll(async () => {
  ctx = await setup();
  for (const [kind, csv] of [
    ['zones', ZONES_CSV],
    ['spaces', SPACES_CSV],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  for (const s of (await ledger()).spaces) id[s.code] = s.id;
});
afterAll(async () => ctx.close());

describe('台位的业态（店主 2026-12-10：台球、足球这些的数据「全没有了」）', () => {
  it('选进台位：不归房型、不算「还没归到房型」、房态接口列在 tables；开单即占用里顺手加上；清空以后回到「还没归到房型」', async () => {
    const before = await admin();
    expect(before.tableTypes).toEqual([]);
    expect(before.unmapped).toEqual(expect.arrayContaining(['台球', '足球']));

    const r = await tables(['台球', '足球']);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body as RoomCategoriesAdmin;
    expect(d.tableTypes).toEqual(['台球', '足球']);
    expect(d.unmapped).not.toContain('台球');
    expect(d.unmapped).not.toContain('足球');
    expect(d.spaces.find((s) => s.spaceId === id.T601)).toMatchObject({ table: true, categoryId: null, spaceCode: 'T601', bedNo: null, roomCategoryId: null });
    expect(d.spaces.find((s) => s.spaceId === id.S601)).toMatchObject({ table: false });
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
    expect(rules.businessTypes).toEqual(expect.arrayContaining(['台球', '足球']));
    expect(rules.leisureTypes).toEqual(['台球', '足球']);
    const b = await board();
    expect(b.tables.map((t) => t.code)).toEqual(expect.arrayContaining(['T601', 'T602', 'F601']));
    expect(b.rooms.map((t) => t.code)).not.toContain('T601');

    // 清空：回到「还没归到房型」，开单即占用里的业态留着（计费照旧）
    const cleared = (await tables([])).body as RoomCategoriesAdmin;
    expect(cleared.tableTypes).toEqual([]);
    expect(cleared.unmapped).toEqual(expect.arrayContaining(['台球', '足球']));
    expect(((await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules).businessTypes).toContain('台球');
    expect((await tables(['台球', '足球'])).status).toBe(200);
  });

  it('客房、技师服务类、大厅类、还在房型里的、有房间按房号归在房型里的不能设；店总以下没有权限', async () => {
    for (const [t, code] of [
      ['客房', 'TABLE_TYPE'],
      ['足浴', 'TABLE_TYPE'],
      ['休息大厅', 'TABLE_TYPE'],
      ['派对房', 'TABLE_TYPE_IN_CATEGORY'],
    ] as const) {
      const r = await tables(['台球', '足球', t]);
      expect(r.body.error.code, `${t}：${JSON.stringify(r.body)}`).toBe(code);
    }
    // 密室还没归到房型；按房号直接归进一个房型以后就不能再设成台位
    const fun = await newCategory({ name: 'E桌游房', source: 'party', businessTypes: ['桌游'] });
    expect((await assign(id.G601!, fun.id)).status).toBe(200);
    const r = await tables(['台球', '足球', '密室']);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toContain('G601');
    expect((await assign(id.G601!, null)).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/room-categories/table-types', { types: ['台球'] })).status).toBe(403);
    expect((await admin()).tableTypes).toEqual(['台球', '足球']);
  });

  it('房型里不能加台位的业态；台位不能按房号归房型', async () => {
    const fun = await category('E桌游房');
    const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${fun.id}`, {
      name: fun.name,
      source: fun.source,
      businessTypes: [...fun.businessTypes, '台球'],
      sortOrder: fun.sortOrder,
      active: true,
      version: fun.version,
    });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('CATEGORY_TYPE_IS_TABLE');
    const t = await assign(id.T601!, fun.id);
    expect(t.body.error.code).toBe('SPACE_IS_TABLE');
  });

  it('「客房 → 客房规则」保存时新设成台位的同样核对（店主 2026-12-10：两个入口也拦）；原来就是台位的不挡', async () => {
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
    const withTypes = (types: string[]) => ({ ...rules, businessTypes: [...new Set([...rules.businessTypes, ...types])] });
    // 派对房还在房型「派对房」里
    const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { ...withTypes(['派对房']), leisureTypes: [...(rules.leisureTypes ?? []), '派对房'] });
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error.code).toBe('TABLE_TYPE_IN_CATEGORY');
    expect(((await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules).leisureTypes).toEqual(['台球', '足球']);
    // 只改别的、台位照旧：通过
    const same = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', rules);
    expect(same.status, JSON.stringify(same.body)).toBe(200);
    expect((await admin()).tableTypes).toEqual(['台球', '足球']);
  });
});

describe('改房号（空间编码，迁移 983）', () => {
  it('改好：房态马上用新房号，旧房号记成「旧名」别名，留痕；原样再交一次（版本号旧了）拒绝', async () => {
    const v = await versionOf(id.S601!);
    const r = await recode(id.S601!, 'S691', v);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const { ledger: l, notes } = r.body as { ledger: SpaceLedger; notes: string[] };
    const s = l.spaces.find((x) => x.id === id.S601)!;
    expect(s.code).toBe('S691');
    expect(s.version).toBe(v + 1);
    expect(s.aliases).toEqual(expect.arrayContaining([expect.objectContaining({ alias: 'S601', kind: 'legacy', active: true })]));
    expect(notes).toEqual([]);
    expect((await board()).rooms.map((x) => x.code)).toContain('S691');
    const [audit] = await ctx.sql<{ detail: { from: string; to: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'space_saved' AND target_id = ${String(id.S601)} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ from: 'S601', to: 'S691' });
    const again = await recode(id.S601!, 'S691', v);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('SPACE_STALE');
  });

  it('房号被别的空间、别的床位号占了、和现在一样、客房、已停用的都拒绝；没权限的拒绝', async () => {
    expect((await recode(id.S602!, 'S691')).body.error.code).toBe('SPACE_CODE_TAKEN');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/hall-zones/beds/${id.H601}/no`, { bedNo: 'BX01' })).status).toBe(200);
    const bed = await recode(id.S602!, 'BX01');
    expect(bed.body.error.code).toBe('SPACE_CODE_TAKEN');
    expect(bed.body.error.message).toContain('床位号');
    expect((await recode(id.S602!, 'S602')).body.error.code).toBe('SPACE_CODE_SAME');
    expect((await recode(id.K601!, 'K691')).body.error.code).toBe('SPACE_HAS_ROOM');
    expect((await recode(id.S602!, 's6-02')).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/admin/spaces/${id.S602}/recode`, { code: 'S692', version: await versionOf(id.S602!) })).status).toBe(403);
    // 床位：卡片上显示的是床位号，改编码回一句提醒
    const r = await recode(id.H601!, 'H691');
    expect(r.status).toBe(200);
    expect((r.body as { notes: string[] }).notes.join('')).toContain('BX01');
  });

  it('别的地方照旧不能改编码（触发器只在改房号的那个事务里放行），也不能删', async () => {
    await expect(ctx.sql`UPDATE spaces SET code = 'S699' WHERE id = ${id.S602!}`).rejects.toThrow('空间编码建好后不能改');
    await expect(ctx.sql`DELETE FROM spaces WHERE id = ${id.S602!}`).rejects.toThrow();
    expect((await ledger()).spaces.find((s) => s.id === id.S602)!.code).toBe('S602');
  });
});

describe('房间按房号归房型', () => {
  it('归到来源对得上的房型、房态与后台跟着变；改回按业态归；版本号旧了、来源对不上、客房、停用的房型都拒绝', async () => {
    const massage = await category('按摩房');
    const spa = await category('SPA 房');
    const v = await versionOf(id.S602!);
    const r = await assign(id.S602!, massage.id, v);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as RoomCategoriesAdmin).spaces.find((s) => s.spaceId === id.S602)).toMatchObject({ categoryId: massage.id, roomCategoryId: massage.id });
    expect((await versionOf(id.S602!)) > v).toBe(true);
    expect((await assign(id.S602!, spa.id, v)).body.error.code).toBe('SPACE_STALE');
    expect((await assign(id.S602!, (await category('派对房')).id)).body.error.code).toBe('CATEGORY_TYPES');
    expect((await assign(id.S602!, (await category('客房')).id)).body.error.code).toBe('CATEGORY_TYPES');
    expect((await assign(id.K601!, massage.id)).body.error.code).toBe('SPACE_IS_HOTEL');

    const back = await assign(id.S602!, null);
    expect(back.status).toBe(200);
    expect((back.body as RoomCategoriesAdmin).spaces.find((s) => s.spaceId === id.S602)).toMatchObject({ categoryId: spa.id, roomCategoryId: null });
  });

  it('派对房按房号归到别的休闲房型；那个房型停用以后不能再归进去', async () => {
    const fun = await category('E桌游房');
    expect((await assign(id.P601!, fun.id)).status).toBe(200);
    expect((await board()).rooms.find((x) => x.code === 'P601')!.categoryKey).toBe(`c${fun.id}`);
    expect((await assign(id.P601!, null)).status).toBe(200);
    const off = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${fun.id}`, {
      name: fun.name,
      source: fun.source,
      businessTypes: fun.businessTypes,
      sortOrder: fun.sortOrder,
      active: false,
      version: (await category('E桌游房')).version,
    });
    expect(off.status).toBe(200);
    expect((await assign(id.P601!, fun.id)).body.error.code).toBe('CATEGORY_INACTIVE');
  });
});

describe('大类改名、解散', () => {
  it('同一个大类的几个房型一起改；带着的版本号对不上、少了一个都拒绝；解散以后各自一个大类', async () => {
    const a = await newCategory({ name: 'E甲房', source: 'party', businessTypes: ['E甲'], groupName: 'E大类' });
    const b = await newCategory({ name: 'E乙房', source: 'party', businessTypes: ['E乙'], groupName: 'E大类' });
    const rename = (to: string, cats: { id: number; version: number }[]) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-categories/groups', { from: 'E大类', to, categories: cats });
    expect((await rename('E新大类', [{ id: a.id, version: a.version }])).body.error.code).toBe('CATEGORY_STALE');
    expect(
      (
        await rename('E新大类', [
          { id: a.id, version: a.version },
          { id: b.id, version: b.version + 1 },
        ])
      ).body.error.code,
    ).toBe('CATEGORY_STALE');
    const r = await rename('E新大类', [
      { id: a.id, version: a.version },
      { id: b.id, version: b.version },
    ]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body as RoomCategoriesAdmin;
    expect(d.categories.filter((c) => c.groupName === 'E新大类').map((c) => c.name)).toEqual(['E甲房', 'E乙房']);
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/room-categories/groups', { from: 'E新大类', to: '', categories: [] })).status).toBe(403);

    const [a2, b2] = [d.categories.find((c) => c.id === a.id)!, d.categories.find((c) => c.id === b.id)!];
    const gone = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-categories/groups', {
      from: 'E新大类',
      to: '',
      categories: [
        { id: a2.id, version: a2.version },
        { id: b2.id, version: b2.version },
      ],
    });
    expect(gone.status).toBe(200);
    expect((gone.body as RoomCategoriesAdmin).categories.filter((c) => c.id === a.id || c.id === b.id).map((c) => c.groupName)).toEqual(['', '']);
  });
});

describe('页签的先后（店主 2026-12-12：需求 8 的排序是房态页签的先后）', () => {
  const order = (ids: number[], who = ctx.owner) => api(ctx.app, who, 'PUT', '/api/admin/room-categories/order', { ids });
  const sorted = (d: RoomCategoriesAdmin) => [...d.categories].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);

  it('照页签的新先后改那几个房型的「排序」，大类里的挨着；别的房型位置不动；改到的版本号加 1；先后没变不写；看板跟着排', async () => {
    const x1 = await newCategory({ name: 'G甲房', source: 'party', businessTypes: ['G甲'], groupName: 'G大类', sortOrder: 9100 });
    const y = await newCategory({ name: 'G乙房', source: 'party', businessTypes: ['G乙'], sortOrder: 9200 });
    const x2 = await newCategory({ name: 'G丙房', source: 'party', businessTypes: ['G丙'], groupName: 'G大类', sortOrder: 9300 });
    const before = sorted(await admin()).map((c) => c.id);

    const r = await order([y.id, x1.id, x2.id]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = r.body as RoomCategoriesAdmin;
    const ids = sorted(after).map((c) => c.id);
    expect(ids.filter((i) => [x1.id, y.id, x2.id].includes(i))).toEqual([y.id, x1.id, x2.id]);
    // 别的房型照原来的先后；排序整份是 10、20、30……
    expect(ids.filter((i) => ![x1.id, y.id, x2.id].includes(i))).toEqual(before.filter((i) => ![x1.id, y.id, x2.id].includes(i)));
    expect(sorted(after).map((c) => c.sortOrder)).toEqual(sorted(after).map((_, i) => (i + 1) * 10));
    const now = (id: number) => after.categories.find((c) => c.id === id)!;
    expect(now(y.id).version).toBe(y.version + 1);
    // 看板（房态页）的页签照新的先后：G乙房在 G甲房前面
    const keys = (await board()).categories.map((c) => c.key);
    expect(keys.indexOf(`c${y.id}`)).toBeLessThan(keys.indexOf(`c${x1.id}`));

    // 同一份再存一次：什么都不改（版本号不动）
    const again = (await order([y.id, x1.id, x2.id])).body as RoomCategoriesAdmin;
    expect(again.categories.find((c) => c.id === y.id)!.version).toBe(now(y.id).version);
  });

  it('前台没有这个权限；重复的、店里没有的房型拒绝', async () => {
    const y = await category('G乙房');
    expect((await order([y.id], ctx.clerk)).status).toBe(403);
    const dup = await order([y.id, y.id]);
    expect(dup.status).toBe(422);
    expect(dup.body.error.code).toBe('TAB_ORDER_DUPLICATE');
    const gone = await order([y.id, 99_999_999]);
    expect(gone.status).toBe(409);
    expect(gone.body.error.code).toBe('CATEGORY_STALE');
    expect((await order([])).status).toBe(400);
  });
});
