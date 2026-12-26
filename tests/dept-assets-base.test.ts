// 部门资产的底座（迁移 1097、1098，docs/DEPT_ASSETS.md 第 2 节）：内置分类、管法怎么取、位置只能放在自己那个仓。

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CATEGORY_CODE_RE,
  categoryText,
  effectiveManageMode,
  majorCodeOf,
  MANAGE_MODE_HINTS,
  MANAGE_MODE_LABELS,
  MANAGE_MODES,
  takesConsumption,
  takesDamage,
} from '../src/shared/material-categories';
import { listMaterialCategories, manageModesOf } from '../src/server/modules/inventory/categories';
import { matchesMaterial } from '../src/client/features/inventory/inputs';
import type { Material } from '../src/shared/inventory';
import { setup, type TestContext } from './helpers';

let ctx: TestContext;
let staffId = 0;
beforeAll(async () => {
  ctx = await setup();
  const [s] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff ORDER BY id LIMIT 1`;
  staffId = Number(s!.id);
});
afterAll(async () => {
  await ctx?.close();
});

const newMaterial = async (code: string, extra: { categoryCode?: string; mode?: string } = {}) => {
  const [m] = await ctx.sql<{ id: number }[]>`
    INSERT INTO materials (code, name, inventory_unit, purchase_unit, purchase_factor_milli, category_id, manage_mode)
    VALUES (${code}, ${`底座 ${code}`}, '个', '个', 1000,
            (SELECT id FROM material_categories WHERE code = ${extra.categoryCode ?? null}), ${extra.mode ?? null})
    RETURNING id`;
  return Number(m!.id);
};

describe('物品分类与管法', () => {
  it('内置 12 个大类、122 个小类；同一个大类编码只有一个名字；四种管法都用上', async () => {
    const list = await listMaterialCategories(ctx.sql);
    expect(list).toHaveLength(122);
    const majors = new Map<string, Set<string>>();
    for (const c of list) majors.set(majorCodeOf(c.code), (majors.get(majorCodeOf(c.code)) ?? new Set()).add(c.majorName));
    expect(list.every((c) => CATEGORY_CODE_RE.test(c.code))).toBe(true);
    expect(majors.size).toBe(12);
    expect([...majors.values()].every((names) => names.size === 1)).toBe(true);
    expect(new Set(list.map((c) => c.manageMode))).toEqual(new Set(MANAGE_MODES));
    expect(MANAGE_MODES.map((m) => MANAGE_MODE_LABELS[m])).toEqual(['消耗', '耐用', '商品', '布草']);
    expect(MANAGE_MODES.every((m) => MANAGE_MODE_HINTS[m].length > 0)).toBe(true);
    // 物料的文字分类最多 16 个字：内置的写成「大类/小类」都放得下
    expect(Math.max(...list.map((c) => categoryText(c).length))).toBeLessThanOrEqual(16);
  });

  it('实际管法：单独改的 → 小类的 → 消耗；数据库里算的和前后端共用的规则一样', async () => {
    const plain = await newMaterial('DA-1');
    const tool = await newMaterial('DA-2', { categoryCode: '0811' });
    const broom = await newMaterial('DA-3', { categoryCode: '0701', mode: 'durable' });
    const modes = await manageModesOf(ctx.sql, [plain, tool, broom, broom, 999_999_999]);
    expect(modes).toEqual(
      new Map([
        [plain, 'consume'],
        [tool, 'durable'],
        [broom, 'durable'],
      ]),
    );
    expect(effectiveManageMode(null, null)).toBe('consume');
    expect(effectiveManageMode(null, 'goods')).toBe('goods');
    expect(effectiveManageMode('durable', 'consume')).toBe('durable');
    expect(MANAGE_MODES.filter(takesConsumption)).toEqual(['consume']);
    expect(MANAGE_MODES.filter(takesDamage)).toEqual(['consume', 'durable', 'goods']);
    expect(await manageModesOf(ctx.sql, [])).toEqual(new Map());
  });
});

describe('仓里的位置', () => {
  it('东西只能放在自己那个仓的位置上；在用的位置不能重名；来货先放的一处只能有一个', async () => {
    const { sql } = ctx;
    const [d] = await sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('底座测试部') RETURNING id`;
    const [w] = await sql<{ id: number }[]>`SELECT id FROM warehouses WHERE department_id = ${d!.id}`;
    const wh = Number(w!.id);
    const place = async (warehouseId: number, name: string) => {
      const [p] = await sql<{ id: number }[]>`
        INSERT INTO warehouse_places (warehouse_id, name, created_by) VALUES (${warehouseId}, ${name}, ${staffId}) RETURNING id`;
      return Number(p!.id);
    };
    const a = await place(wh, '更衣区');
    const b = await place(wh, '库房');
    await expect(place(wh, '库房')).rejects.toThrow(/warehouse_places_active_name_uq/);
    await sql`UPDATE warehouse_places SET active = false WHERE id = ${b}`;
    const b2 = await place(wh, '库房');
    const central = await place(1, '货架一');

    const m = await newMaterial('DA-4');
    const put = (placeId: number, receive: boolean) =>
      sql`INSERT INTO material_places (warehouse_id, material_id, place_id, par_milli, receive_here, updated_by) VALUES (${wh}, ${m}, ${placeId}, 10000, ${receive}, ${staffId})`;
    await put(a, true);
    await expect(put(b2, true)).rejects.toThrow(/material_places_receive_uq/);
    await put(b2, false);
    await expect(put(central, false)).rejects.toThrow(/material_places_place_fkey/);
  });
});

describe('选料的搜索', () => {
  const m = { code: '04060012', barcode: null, name: '一次性拖鞋', specification: '', category: '客用消耗品/一次性浴用及穿戴品', location: '' } as unknown as Material;
  it('中文、编码、拼音首字母都能搜；几段都要对得上', () => {
    for (const q of ['拖鞋', '0406', 'tx', 'YCX', '拖鞋 0406']) expect(matchesMaterial(m, q), q).toBe(true);
    for (const q of ['tuoxie', '拖鞋 0303', 'mj']) expect(matchesMaterial(m, q), q).toBe(false);
  });
});
