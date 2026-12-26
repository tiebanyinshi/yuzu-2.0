// 按摩项目分类只列价目表的，其余停用（店主 2026-12-18「只列价目表的，其余停用」，XF7；docs/ITEM_ROOM_GROUPS.md 第 7 节）：
//   · 本店还没有生效的全品类价目表：照旧列全部在用技师项目，没有「不在价目表里」；
//   · 生效以后：「按摩项目分类」页与「项目与房间」的行只看价目表「按摩及助浴价格」里的项目（板块、价目表名称带上），
//     技师项目正式表另建的这种不在价目表里的单列（最近开单、是不是「开单即占用」在用的）；
//   · 「停用这几个」：要「管理消费项目」；已在价目表里的、开单即占用在用的拒绝且什么都不改；停用不删、记审计，重提不再记；
//   · 只有「管理消费项目」、没有「系统设置」的岗位（店总）：看得到、能停用，分类的加、改名、排先后、归类、删一样都改不了。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';
import type { PriceCatalogOverview, PriceImportPreview } from '../src/shared/price-catalog';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { Catalog } from '../src/shared/types';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';
import { priceWorkbook } from './price-workbook';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
}, 90_000);
afterAll(async () => ctx?.close());

const URL = '/api/admin/item-room-groups';
const view = async () => (await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'GET', URL)).body;
const stop = (itemIds: number[], cookie = ctx.owner) => api<ItemRoomGroupsAdmin>(ctx.app, cookie, 'POST', `${URL}/stop-outside`, { itemIds });
const active = async (id: number) => (await ctx.sql<{ active: boolean }[]>`SELECT active FROM service_items WHERE id = ${id}`)[0]!.active;
const outsideAudits = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'price_catalog' AND detail->>'action' = 'outside_stop'`)[0]!.n;
async function makeItem(name: string, category: string, technicianRequired = true) {
  const r = await api<Catalog>(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, durationMinutes: 60, technicianRequired, price: 19800 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.items.find((i) => i.name === name)!.id;
}
async function activate(xlsxBase64: string) {
  const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: '价目表.xlsx', xlsxBase64 })).body as PriceImportPreview & { digest: string };
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { fileName: '价目表.xlsx', xlsxBase64, previewDigest: p.digest, opKey: randomUUID() })).status).toBe(201);
  const ov = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog')).body as PriceCatalogOverview;
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: ov.draft!.id, opKey: randomUUID(), countReason: '用例：合成的表格' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

describe('按摩项目分类：只列价目表的，其余停用', () => {
  it('没有生效的价目表照旧全列；生效以后只列价目表里的，其余单列；停用要管理消费项目、锁里重算、不删、重提不重记', async () => {
    // 技师项目正式表另建的那种：价目表里没有
    const official = await makeItem('合成瑞典式舒压SPA', '合成SPA身体');
    // 被「开单即占用」规则当房费用着的技师项目：不停用
    const fee = await makeItem('合成包房按摩费', '合成包房');
    // 门店原有、名字只差一个空格：价目表切换生效时按名称对上（不改名），名称与价目表不一样
    const local = await makeItem('古法 中式', '合成康疗');
    const water = await makeItem('合成矿泉水', '合成零售', false);

    const before = await view();
    expect(before.priceList).toBeNull();
    expect(before.outside).toEqual([]);
    expect(before.items.map((i) => i.id)).toEqual(expect.arrayContaining([official, fee, local]));
    expect(before.items.map((i) => i.id)).not.toContain(water);
    expect((await stop([official])).status).toBe(409);

    await activate(priceWorkbook());
    await ctx.sql`
      INSERT INTO settings (key, value) VALUES ('usage_rules', ${ctx.sql.json({ businessTypes: ['派对房'], pricing: { 派对房: { feeItemId: fee, minMinutes: 60, stepMinutes: 30, openFeeItemId: null } } } as never)})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;

    const after = await view();
    expect(after.priceList).not.toBeNull();
    const listed = new Map(after.items.map((i) => [i.name, i]));
    // 价目表新建的：板块与名称照价目表
    expect(listed.get('瑜伽泰式')).toMatchObject({ section: '康疗', entryName: '瑜伽泰式' });
    expect(listed.get('十二经络疏通调理')).toMatchObject({ section: '中医' });
    // 门店原有、对上了的：名称不改，带上价目表里的名称
    expect(listed.get('古法 中式')).toMatchObject({ id: local, entryName: '古法中式', section: '康疗' });
    expect(after.items.map((i) => i.id)).not.toContain(official);
    expect(after.outside.map((i) => i.id).sort()).toEqual([official, fee].sort());
    expect(after.outside.find((i) => i.id === official)).toMatchObject({ kept: false, lastSoldAt: null, category: '合成SPA身体' });
    expect(after.outside.find((i) => i.id === fee)!.kept).toBe(true);
    // 「项目与房间」的行：价目表里的板块有，正式表另建的那一类没有
    const options = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body.itemCategoryOptions;
    expect(options).toEqual(expect.arrayContaining(['康疗', '中医']));
    expect(options).not.toContain('合成SPA身体');
    expect(options).not.toContain('合成包房');

    // 停用：前台岗位没有「管理消费项目」
    expect((await stop([official], ctx.clerk)).status).toBe(403);
    // 夹了一个已在价目表里的：整笔拒绝，一个都不停
    const mixed = await stop([official, listed.get('瑜伽泰式')!.id]);
    expect([mixed.status, code(mixed)]).toEqual([409, 'ITEM_OUTSIDE_CHANGED']);
    // 开单即占用在用的：拒绝
    const held = await stop([official, fee]);
    expect([held.status, code(held)]).toEqual([422, 'ITEM_OUTSIDE_KEPT']);
    expect(await active(official)).toBe(true);
    expect((await stop([999999])).status).toBe(404);
    expect(await outsideAudits()).toBe(0);

    const done = await stop([official]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.outside.map((i) => i.id)).toEqual([fee]);
    expect(await active(official)).toBe(false);
    // 不删：项目还在，名称、分类不动
    const [row] = await ctx.sql<{ name: string; category: string; dishDeletedAt: Date | null }[]>`SELECT name, category, dish_deleted_at FROM service_items WHERE id = ${official}`;
    expect(row).toMatchObject({ name: '合成瑞典式舒压SPA', category: '合成SPA身体', dishDeletedAt: null });
    expect(await outsideAudits()).toBe(1);
    // 原样重提：已停用的跳过，结果一样、不再记
    const again = await stop([official]);
    expect(again.status).toBe(200);
    expect(await outsideAudits()).toBe(1);
    // 价目表里的照旧在用
    expect(await active(listed.get('瑜伽泰式')!.id)).toBe(true);
    expect(await active(local)).toBe(true);
  });

  // XF4：看要系统设置或管理消费项目，改要系统设置；停用不在价目表里的要管理消费项目。默认岗位里店总正好只有后一项
  it('只有「管理消费项目」、没有「系统设置」的（店总）：看得到，分类一样都改不了，能停用不在价目表里的', async () => {
    // 接着上一条生效的价目表；单独跑这一条时自己切换生效
    if (!(await view()).priceList) await activate(priceWorkbook());
    await createStaff(ctx.sql, { username: 'boss', displayName: '店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
    const boss = await login(ctx.app, 'boss');
    const perms = (await api<{ permissions: string[] }>(ctx.app, boss, 'GET', '/api/auth/me')).body.permissions;
    expect([perms.includes('catalog.manage'), perms.includes('settings.manage')]).toEqual([true, false]);
    const stray = await makeItem('合成表外热石', '合成SPA身体');
    const added = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'POST', URL, { name: '合成权限分类' });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const group = added.body.groups.find((g) => g.name === '合成权限分类')!.id;

    // 看：店总与店主读到的一样；店员看不了
    const seen = await api<ItemRoomGroupsAdmin>(ctx.app, boss, 'GET', URL);
    expect(seen.status).toBe(200);
    expect(seen.body).toEqual(await view());
    expect(seen.body.outside.map((i) => i.id)).toContain(stray);
    expect((await api(ctx.app, ctx.clerk, 'GET', URL)).status).toBe(403);

    // 改：加、改名、排先后、归类、删，全部拒绝，什么都没变
    const before = await view();
    const tries = [
      ['POST', URL, { name: '合成店总想加的' }],
      ['PUT', `${URL}/${group}`, { name: '合成店总想改的', from: '合成权限分类' }],
      ['PUT', `${URL}/order`, { ids: before.groups.map((g) => g.id).reverse() }],
      ['PUT', `${URL}/items`, { itemIds: [stray], groupId: group }],
      ['POST', `${URL}/${group}/delete`, {}],
    ] as const;
    for (const [method, url, body] of tries) expect((await api(ctx.app, boss, method, url, body)).status, `${method} ${url}`).toBe(403);
    expect(await view()).toEqual(before);

    // 停用：能停，记的是店总
    const n = await outsideAudits();
    const done = await stop([stray], boss);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.outside.map((i) => i.id)).not.toContain(stray);
    expect(await active(stray)).toBe(false);
    expect(await outsideAudits()).toBe(n + 1);
    const [last] = await ctx.sql<{ username: string }[]>`
      SELECT s.username FROM audit_logs a JOIN staff s ON s.id = a.staff_id
      WHERE a.action = 'price_catalog' AND a.detail->>'action' = 'outside_stop' ORDER BY a.id DESC LIMIT 1`;
    expect(last!.username).toBe('boss');
  });
});
