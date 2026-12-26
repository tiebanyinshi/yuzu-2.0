// 菜品管理集成用例共用的几步：看菜品表、按名字取一道菜、照样改一道菜。都走接口。

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { slotKey } from '../src/shared/dining';
import type { DishesBoard, DishRow } from '../src/shared/dishes';
import { api, type TestContext } from './helpers';

/** ctx 在 beforeAll 里才建好，所以给取它的函数 */
export function dishKit(ctx: () => TestContext) {
  const board = async (cookie = ctx().owner, query = '') => {
    const r = await api<DishesBoard>(ctx().app, cookie, 'GET', `/api/dining/dishes${query}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const dishOf = async (name: string) => {
    const d = (await board()).dishes.find((x) => x.name === name);
    if (!d) throw new Error(`菜品表里没有「${name}」`);
    return d;
  };
  /** 编辑框照这道菜现在的样子要交的内容 */
  const fieldsOf = (d: DishRow) => ({
    name: d.name,
    category: d.category,
    slot: slotKey(d),
    stationId: d.stationId,
    imageId: d.imageId,
    methods: d.methods,
    addons: d.addons.map((a) => a.itemId),
    combo: d.combo.map((c) => ({ itemId: c.itemId, quantity: c.quantity })),
  });
  /** 改一道菜的几项，别的照旧（不带加料、套餐内容） */
  const updateDish = (d: DishRow, patch: Record<string, unknown>) =>
    api(ctx().app, ctx().owner, 'PUT', `/api/dining/dishes/${d.id}`, { clientKey: randomUUID(), rev: d.rev, ...fieldsOf(d), addons: [], combo: [], ...patch });
  const create = (body: Record<string, unknown>) => api(ctx().app, ctx().owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), ...body });
  return { board, dishOf, fieldsOf, updateDish, create };
}
