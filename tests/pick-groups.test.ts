// 选物料、选供应商用的大类小类（店主 2026-12-27，GET /api/inventory/pick-groups/:kind）：谁能取、给什么不给什么、供应商怎么归类。
import { afterAll, beforeAll, expect } from 'vitest';
import type { PickGroupsBrief } from '../src/shared/pick-groups';
import { test } from './steps';
import { api, hireStaff, setup, type TestContext } from './helpers';

const URL = '/api/inventory/pick-groups';
let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

test('选物料、选供应商用的大类小类', async ({ step }) => {
  const staff = await hireStaff(ctx, 'pick_front', 'front.staff');
  const get = async (kind: 'materials' | 'suppliers') => {
    const r = await api<PickGroupsBrief>(ctx.app, staff.cookie, 'GET', `${URL}/${kind}`);
    expect(r.status).toBe(200);
    return (id: number) => {
      const found = r.body.items.find((i) => i.id === id);
      return found && { ...found, groups: found.groups.map((g) => `${r.body.groups[g]!.major}/${r.body.groups[g]!.minor}`) };
    };
  };
  const [veg, bath] = await ctx.sql<
    { id: number; major: string; name: string }[]
  >`SELECT DISTINCT ON (major_name) id, major_name AS major, name FROM material_categories WHERE active ORDER BY major_name, code LIMIT 2`;
  const insert = async (code: string, over: { category?: string; categoryId?: number; supplierId?: number; barcode?: string; former?: string[]; active?: boolean } = {}) =>
    Number(
      (
        await ctx.sql<{ id: number }[]>`
          INSERT INTO materials (code, name, category, category_id, default_supplier_id, barcode, former_codes, active, inventory_unit, purchase_unit, purchase_factor_milli)
          VALUES (${code}, ${`选择${code}`}, ${over.category ?? ''}, ${over.categoryId ?? null}, ${over.supplierId ?? null}, ${over.barcode ?? null}, ${over.former ?? []}, ${over.active ?? true}, '个', '个', 1000)
          RETURNING id`
      )[0]!.id,
    );
  const supplier = async (code: string, categories: string) =>
    Number((await ctx.sql<{ id: number }[]>`INSERT INTO suppliers (code, name, categories) VALUES (${code}, ${`供应商${code}`}, ${categories}) RETURNING id`)[0]!.id);

  await step('普通在职员工就能取；没登录、包房平板这类专用账号不能', async () => {
    for (const kind of ['materials', 'suppliers']) {
      expect((await api(ctx.app, staff.cookie, 'GET', `${URL}/${kind}`)).status).toBe(200);
      expect((await api(ctx.app, null, 'GET', `${URL}/${kind}`)).status).toBe(401);
    }
    const [was] = await ctx.sql<{ role: string }[]>`SELECT role FROM staff WHERE id = ${staff.id}`;
    await ctx.sql`UPDATE staff SET role = 'room_terminal' WHERE id = ${staff.id}`;
    expect((await api(ctx.app, staff.cookie, 'GET', `${URL}/materials`)).status).toBe(403);
    await ctx.sql`UPDATE staff SET role = ${was!.role} WHERE id = ${staff.id}`;
  });
  await step('物料：归了小类的照分类表，没归的照原来的文字；停用的也给；旧编码、条形码只用来搜', async () => {
    const sorted = await insert('PG-1', { category: `${veg!.major}/${veg!.name}`, categoryId: veg!.id, barcode: '6900000000017', former: ['OLD-1'] });
    const text = await insert('PG-2', { category: '旧大类/旧小类', active: false });
    const none = await insert('PG-3');
    const of = await get('materials');
    expect(of(sorted)).toEqual({ id: sorted, groups: [`${veg!.major}/${veg!.name}`], keys: '6900000000017 OLD-1' });
    expect(of(text)).toEqual({ id: text, groups: ['旧大类/旧小类'] });
    expect(of(none)).toEqual({ id: none, groups: ['/'] });
  });
  await step('供应商：写了的供货品类，加上常用供应商是它的在用物料；一样都没有的算没分类；不带名称、联系人', async () => {
    const both = await supplier('PGS-1', `${veg!.name}、别的`);
    const goods = await supplier('PGS-2', '');
    const none = await supplier('PGS-3', '');
    await insert('PG-4', { categoryId: bath!.id, category: `${bath!.major}/${bath!.name}`, supplierId: both });
    await insert('PG-5', { categoryId: bath!.id, category: `${bath!.major}/${bath!.name}`, supplierId: goods });
    await insert('PG-6', { categoryId: bath!.id, category: `${bath!.major}/${bath!.name}`, supplierId: none, active: false });
    const of = await get('suppliers');
    expect(of(both)!.groups.sort()).toEqual([`${bath!.major}/${bath!.name}`, `${veg!.major}/${veg!.name}`, '别的/'].sort());
    expect(of(goods)).toEqual({ id: goods, groups: [`${bath!.major}/${bath!.name}`], keys: 'PGS-2' });
    expect(of(none)!.groups).toEqual(['/']);
  });
});
