// 菜品理顺第 1 批「列表干净」（店主 2026-12-13，docs/DISH_UNIFY.md 第 3 节，docs/PENDING_DECISIONS.md LS6、LS12、LS13；迁移 927–928）：
//   · 要清理的菜：下架了、还没删的菜；只给能管价目的人（店主、店总）；
//   · 成批删除：菜下架并标删除；同一个编号重提只办一次；版本对不上、菜又上架了整批不做；
//   · 删掉的菜不在单子上，在「已删除的菜」里能恢复（恢复后是下架的）；升级 763 清掉的（LS17）不再列、不能恢复。
// 菜品 SKU 表第 3 批 3c（docs/DISH_SKU_MATRIX.md）起全品类价目表不再管菜：清理单不再列价目表条目，删菜也不动价目表
// （以前导进来的零点菜品那几行在价目表里本来就不显示，这里照旧留着、不记改价留痕）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DishCleanupList, DishCleanupResult } from '../src/shared/dishes';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { dishKit } from './dish-kit';

let ctx: TestContext;
let boss: string;
/** 以前导进来、还留在生效中价目表里的零点菜品那一行（3c 以前的样子） */
let oldEntryId = 0;

const { board, dishOf: dishNamed } = dishKit(() => ctx);
const cleanupList = async (token = boss) => (await api(ctx.app, token, 'GET', '/api/dining/dishes/cleanup')).body as DishCleanupList;
const cleanup = (body: Record<string, unknown>, token = boss) => api<DishCleanupResult>(ctx.app, token, 'POST', '/api/dining/dishes/cleanup', { clientKey: randomUUID(), dishes: [], ...body });
const takeOff = async (name: string) => {
  const d = await dishNamed(name);
  const r = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${d.id}/active`, { clientKey: randomUUID(), active: false, rev: d.rev });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return dishNamed(name);
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'boss', displayName: '店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  boss = await login(ctx.app, 'boss');
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '合成热菜' });
  expect(st.status, JSON.stringify(st.body)).toBe(200);
  const stationId = (st.body as { stations: { id: number; name: string }[] }).stations.find((s) => s.name === '合成热菜')!.id;
  for (const [name, price] of [
    ['皮蛋瘦肉粥', 3800],
    ['生滚牛肉粥', 3800],
    ['1', 100],
    ['2', 100],
  ] as const) {
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, category: '餐饮', slot: 'restaurant:餐饮', stationId, prices: { standard: price } });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  }
  // 3c 以前导进来的零点菜品：生效中的价目表里还留着「皮蛋瘦肉粥」那一行（直接写库做出这个样子）
  const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
  const [set] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成生效', ${owner!.id}, ${owner!.id}, now()) RETURNING id`;
  const [entry] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, section, category, name, price_mode, price_cents, active)
    VALUES (${set!.id}, 'dish', 'dish', '早餐', '生滚粥', '皮蛋瘦肉粥', 'single', 3800, true) RETURNING id`;
  oldEntryId = Number(entry!.id);
});
afterAll(async () => ctx?.close());

test('要清理的菜', async ({ step }) => {
  await step('只给能管价目的人；列出下架了、没删的菜，在卖的、删掉的不列', async () => {
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/dining/dishes/cleanup')).status).toBe(403);
    expect((await cleanup({ dishes: [{ id: 1, rev: '1' }] }, ctx.clerk)).status).toBe(403);

    const porridge = await takeOff('皮蛋瘦肉粥');
    const one = await takeOff('1');
    const two = await takeOff('2');
    const del = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${two.id}/delete`, { clientKey: randomUUID(), rev: two.rev });
    expect(del.status, JSON.stringify(del.body)).toBe(200);

    const list = await cleanupList();
    expect(list.quietDays).toBe(30);
    expect(list.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'dish', id: porridge.id, name: '皮蛋瘦肉粥', rev: porridge.rev, why: ['下架了'], lastSold: null, sold30: 0 }),
        expect.objectContaining({ kind: 'dish', id: one.id, name: '1', rev: one.rev }),
      ]),
    );
    // 价目表条目不再上单子；在卖的、删掉的菜也不在
    expect(list.rows.every((r) => r.kind === 'dish')).toBe(true);
    expect(list.rows.filter((r) => r.name === '皮蛋瘦肉粥')).toHaveLength(1);
    expect(list.rows.some((r) => r.name === '生滚牛肉粥')).toBe(false);
    expect(list.rows.some((r) => r.id === two.id)).toBe(false);
  });
  await step('版本对不上、菜又上架了：整批不做', async () => {
    const porridge = await dishNamed('皮蛋瘦肉粥');
    const live = await dishNamed('生滚牛肉粥');
    const stale = await cleanup({ dishes: [{ id: porridge.id, rev: '1' }] });
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
    const selling = await cleanup({
      dishes: [
        { id: porridge.id, rev: porridge.rev },
        { id: live.id, rev: live.rev },
      ],
    });
    expect(selling.status, JSON.stringify(selling.body)).toBe(409);
    expect((await dishNamed('皮蛋瘦肉粥')).deleted).toBe(false);
  });
  await step('成批删除：菜标删除；同一个编号重提只办一次；价目表里以前那一行不动、不记留痕；单子上不再有', async () => {
    const porridge = await dishNamed('皮蛋瘦肉粥');
    const one = await dishNamed('1');
    const body = {
      clientKey: randomUUID(),
      dishes: [
        { id: porridge.id, rev: porridge.rev },
        { id: one.id, rev: one.rev },
      ],
    };
    const r = await cleanup(body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ dishes: 2, replayed: false });
    const again = await cleanup(body);
    expect(again.body).toEqual({ dishes: 2, replayed: true });

    expect((await board()).dishes.find((d) => d.id === porridge.id)).toMatchObject({ deleted: true, active: false });
    const [entry] = await ctx.sql<{ active: boolean; deleted: boolean; version: number }[]>`
      SELECT active, deleted_at IS NOT NULL AS deleted, version FROM price_catalog_entries WHERE id = ${oldEntryId}`;
    expect(entry).toEqual({ active: true, deleted: false, version: 1 });
    expect(await ctx.sql`SELECT 1 FROM price_catalog_changes`).toHaveLength(0);
    expect((await cleanupList()).rows.some((row) => row.id === porridge.id || row.id === one.id)).toBe(false);
  });
  await step('恢复：回到菜品表，是下架的', async () => {
    const gone = (await board()).dishes.find((d) => d.name === '皮蛋瘦肉粥')!;
    const back = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${gone.id}/restore`, { clientKey: randomUUID(), rev: gone.rev });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.dish).toMatchObject({ deleted: false, active: false });
  });
  await step('结果待确认的清理单：按编号查回、作废也只给能管价目的人', async () => {
    const key = randomUUID();
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/dining/dishes/ops/${key}/abandon`, { type: 'cleanup' })).status).toBe(403);
    const ab = await api(ctx.app, boss, 'POST', `/api/dining/dishes/ops/${key}/abandon`, { type: 'cleanup' });
    expect(ab.status, JSON.stringify(ab.body)).toBe(200);
    expect(ab.body).toMatchObject({ found: false, abandoned: true });
    const late = await cleanup({ clientKey: key, dishes: [{ id: 999999, rev: '1' }] });
    expect(late.status).toBe(409);
  });
  await step('升级 763 清掉的（LS17）：「已删除的菜」不再列；恢复、上架都拒绝', async () => {
    const two = (await board()).dishes.find((d) => d.name === '2')!;
    expect(two).toMatchObject({ deleted: true });
    await ctx.sql`UPDATE service_items SET dish_purged_at = now() WHERE id = ${two.id}`;
    expect((await board()).dishes.some((d) => d.id === two.id)).toBe(false);
    const back = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${two.id}/restore`, { clientKey: randomUUID(), rev: two.rev });
    expect(back.status).toBe(404);
    expect(back.body.error.message).toContain('已经清理掉了');
    const on = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${two.id}/active`, { clientKey: randomUUID(), active: true, rev: two.rev });
    expect(on.status).toBe(404);
  });
});
