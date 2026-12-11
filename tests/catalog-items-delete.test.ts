// 后台价目「消费项目」的删除 / 恢复（店主 2026-12-11《餐饮后台管理需求汇总》第 1 条，docs/PENDING_DECISIONS.md CY2、CY3）：
// 沿用菜品管理的删除标记，停用并隐藏，能恢复；对接了全品类价目表的不能在这里删；带页面看到的版本（rev），别人先改过的拒绝。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServiceItem } from '../src/shared/types';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

type Catalog = { items: ServiceItem[] };
const adminItems = async () => ((await api(ctx.app, ctx.owner, 'GET', '/api/catalog?all=1')).body as Catalog).items;
const createItem = async (name: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category: '小吃', price: 1800 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body as Catalog).items.find((i) => i.name === name)!;
};
const itemOf = async (id: number) => (await adminItems()).find((i) => i.id === id)!;
/** 删除 / 恢复：带这一项现在的版本（页面上看到的） */
const send = async (id: number, kind: 'delete' | 'restore', who: 'owner' | 'clerk' = 'owner') => api(ctx.app, ctx[who], 'POST', `/api/items/${id}/${kind}`, { rev: (await itemOf(id))?.rev ?? '1' });
const audits = (id: number) =>
  ctx.sql<{ action: string }[]>`SELECT action FROM audit_logs WHERE target_type = 'item' AND target_id = ${String(id)} AND action IN ('item_deleted', 'item_restored') ORDER BY id`;

describe('消费项目：删除与恢复（CY2、CY3）', () => {
  it('删除 = 停用并标记删除；后台列表照旧列出（带 deleted），收银的项目表不列；再删一次不重复记', async () => {
    const item = await createItem('删除试菜');
    expect(item).toMatchObject({ active: true, deleted: false });

    const r = await api(ctx.app, ctx.owner, 'POST', `/api/items/${item.id}/delete`, { rev: item.rev });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as Catalog).items.find((i) => i.id === item.id)).toMatchObject({ active: false, deleted: true });
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items.some((i: ServiceItem) => i.id === item.id)).toBe(false);
    const [row] = await ctx.sql<{ deletedBy: number | null; active: boolean }[]>`SELECT dish_deleted_by AS deleted_by, active FROM service_items WHERE id = ${item.id}`;
    expect(row).toMatchObject({ active: false, deletedBy: ctx.ownerId });

    // 原样重提（还是删除前看到的版本）：已经是删除的，不动、不再记
    const again = await api(ctx.app, ctx.owner, 'POST', `/api/items/${item.id}/delete`, { rev: item.rev });
    expect(again.status).toBe(200);
    expect((await audits(item.id)).map((a) => a.action)).toEqual(['item_deleted']);
  });

  it('恢复：去掉删除标记、仍是停用；之后在编辑框里启用照常', async () => {
    const item = await createItem('恢复试菜');
    await send(item.id, 'delete');
    const r = await send(item.id, 'restore');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as Catalog).items.find((i) => i.id === item.id)).toMatchObject({ active: false, deleted: false });
    expect((await audits(item.id)).map((a) => a.action)).toEqual(['item_deleted', 'item_restored']);

    const on = await api(ctx.app, ctx.owner, 'PUT', `/api/items/${item.id}`, { name: item.name, category: '小吃', price: 1800, active: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect((await adminItems()).find((i) => i.id === item.id)).toMatchObject({ active: true, deleted: false });
  });

  it('删除了的直接在编辑框里启用：删除标记跟着去掉（与菜品管理同一个约束）', async () => {
    const item = await createItem('启用即恢复');
    await send(item.id, 'delete');
    const on = await api(ctx.app, ctx.owner, 'PUT', `/api/items/${item.id}`, { name: item.name, category: '小吃', price: 1800, active: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect((await adminItems()).find((i) => i.id === item.id)).toMatchObject({ active: true, deleted: false });
  });

  it('对接了全品类价目表的不能在这里删（PRICE_LINKED），项目不变', async () => {
    const item = await createItem('对接试菜');
    await ctx.sql`INSERT INTO price_catalog_links (entry_key, item_id, created_by) VALUES (${`dish|1|测试|对接试菜-${randomUUID()}`}, ${item.id}, ${ctx.ownerId})`;
    const r = await send(item.id, 'delete');
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PRICE_LINKED');
    expect(r.body.error.message).toContain('全品类价目表');
    expect((await adminItems()).find((i) => i.id === item.id)).toMatchObject({ active: true, deleted: false });
    expect(await audits(item.id)).toEqual([]);
    await ctx.sql`DELETE FROM price_catalog_links WHERE item_id = ${item.id}`;
  });

  it('没有「管理充值套餐与消费项目」权限的拒绝；不存在的 404', async () => {
    const item = await createItem('权限试菜');
    expect((await send(item.id, 'delete', 'clerk')).status).toBe(403);
    expect((await send(item.id, 'restore', 'clerk')).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/items/99999999/delete', { rev: '1' })).status).toBe(404);
    // 不带版本的拒绝（页面一定带）
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/items/${item.id}/delete`, {})).status).toBe(400);
  });

  it('晚到的旧请求：删除时看到的版本之后别人恢复过、改过，拒绝（VERSION_CONFLICT），不把别人刚改的又改回去', async () => {
    const item = await createItem('乱序试菜');
    const seen = item.rev!;
    // 第一次删除成功；别人恢复、又启用（版本都变了）
    expect((await send(item.id, 'delete')).status).toBe(200);
    expect((await send(item.id, 'restore')).status).toBe(200);
    // 同一个页面那一笔删除（看到的还是最早的版本）晚到：拒绝，项目不动、不多记
    const late = await api(ctx.app, ctx.owner, 'POST', `/api/items/${item.id}/delete`, { rev: seen });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('VERSION_CONFLICT');
    expect(await itemOf(item.id)).toMatchObject({ deleted: false });
    // 保存过（版本变了）以后，拿保存前的版本去删也拒绝
    const before = (await itemOf(item.id)).rev!;
    await api(ctx.app, ctx.owner, 'PUT', `/api/items/${item.id}`, { name: item.name, category: '小吃', price: 1900 });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/items/${item.id}/delete`, { rev: before })).body.error?.code).toBe('VERSION_CONFLICT');
    expect((await audits(item.id)).map((a) => a.action)).toEqual(['item_deleted', 'item_restored']);
    // 拿现在的版本删照常
    expect((await send(item.id, 'delete')).status).toBe(200);
  });
});
