// 迁移 1090、1091（docs/OLD_STOCK.md 第 7 节）：旧货入库与待补资料的升级与回滚。
// 拦的是：升级动了原有物料、单据；回滚把录进去的库存、新建的物料一起删掉；别的操作编号类型跟着回滚丢了；再升一次升不上去。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaBefore, TEST_DB } from './helpers';

const FILES = ['1090_old_stock.sql', '1091_old_stock_validate.sql'];
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));

const rollback = async (file: string) => sql.unsafe(await readFile(new URL(`../docs/rollback/${file.replace('.sql', '.down.sql')}`, import.meta.url), 'utf8'));
const types = async (table: string) => {
  const [r] = await sql<
    { def: string; valid: boolean }[]
  >`SELECT pg_get_constraintdef(oid) AS def, convalidated AS valid FROM pg_constraint WHERE conrelid = ${table}::regclass AND conname = ${`${table}_op_type_check`}`;
  return { valid: r!.valid, all: [...r!.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]!).sort() };
};
const mats = () => sql<{ code: string; stockMilli: number; active: boolean }[]>`SELECT code, stock_milli, active FROM materials ORDER BY id`;
const seedMaterial = async (code: string) => {
  const [m] = await sql<{ id: number }[]>`
    INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli) VALUES (${code}, ${code}, '', '瓶', '瓶', 1000) RETURNING id`;
  return Number(m!.id);
};
/** 旧货入库建的那一样 */
const seedOld = async (code: string, importId: number, key: string, active = true) => {
  const id = await seedMaterial(code);
  await sql`UPDATE materials SET old_stock_id = ${importId}, old_stock_key = ${key}, active = ${active} WHERE id = ${id}`;
  return id;
};

test('迁移 1090、1091 · 旧货入库', async ({ step }) => {
  let staffId = 0;
  /** 升级以后、去掉这次两类的名单：回滚完要和它一样（两张表的名单本来就不同） */
  const before = new Map<string, string[]>();
  await step('旧库：有物料、有操作编号；升级后都在，新列为空，约束都校验过', async () => {
    await schemaBefore(sql, FILES[0]!);
    const [s] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('keeper', '合成库管', 'clerk', 'x') RETURNING id`;
    staffId = Number(s!.id);
    await seedMaterial('OLD-1');
    await sql`INSERT INTO idempotency_keys (key, op_type, request_hash, staff_id, ref_id) VALUES (${randomUUID()}, 'consume', 'h', ${staffId}, 1)`;
    expect(await migrate(sql)).toEqual(expect.arrayContaining(FILES));
    expect(await sql`SELECT old_stock_id, old_stock_key, merged_into_id FROM materials`).toEqual([{ oldStockId: null, oldStockKey: null, mergedIntoId: null }]);
    for (const t of ['idempotency_keys', 'op_fences']) {
      const now = await types(t);
      expect(now.valid).toBe(true);
      expect(now.all).toEqual(expect.arrayContaining(['old_stock', 'material_merge', 'material_save']));
      before.set(
        t,
        now.all.filter((x) => x !== 'old_stock' && x !== 'material_merge'),
      );
    }
    const [open] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_constraint WHERE NOT convalidated AND conname ~ 'old_stock|merge'`;
    expect(open!.n).toBe(0);
  });
  await step('约束兜底：并走的不能还在用、不能并到自己；旧货入库的单只能是总仓的初始库存', async () => {
    const key = randomUUID();
    const [imp] = await sql<{ id: number }[]>`INSERT INTO old_stock_imports (client_key, row_count, new_count, doc_count, created_by) VALUES (${key}, 1, 1, 1, ${staffId}) RETURNING id`;
    const kept = await seedOld('02010001', imp!.id, '甲');
    const gone = await seedOld('LS-0001', imp!.id, '乙', false);
    await sql`UPDATE materials SET merged_into_id = ${kept} WHERE id = ${gone}`;
    await expect(sql`UPDATE materials SET active = true WHERE id = ${gone}`).rejects.toThrow('materials_merged_check');
    await expect(sql`UPDATE materials SET merged_into_id = id WHERE id = ${gone}`).rejects.toThrow('materials_merged_check');
    await expect(sql`UPDATE materials SET old_stock_key = NULL WHERE id = ${kept}`).rejects.toThrow('materials_old_stock_key_check');
    await expect(sql`DELETE FROM old_stock_imports`).rejects.toThrow();
    await sql`INSERT INTO material_merges (client_key, from_id, into_id, moved_milli, created_by) VALUES (${randomUUID()}, ${gone}, ${kept}, 3000, ${staffId})`;
    await sql`INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, warehouse_id, old_stock_id, created_by) VALUES ('QC-1', 'opening', 'draft', '2026-12-26', 1, ${imp!.id}, ${staffId})`;
    await expect(sql`UPDATE inv_docs SET doc_type = 'damage' WHERE doc_no = 'QC-1'`).rejects.toThrow('inv_docs_old_stock_kind_check');
    await sql`INSERT INTO idempotency_keys (key, op_type, request_hash, staff_id, ref_id) VALUES (${key}, 'old_stock', 'h', ${staffId}, ${imp!.id})`;
    await sql`INSERT INTO settings (key, value) VALUES ('inventory_old_stock', 'false'::jsonb)`;
  });
  await step('回滚：物料、单据都在，只丢旧货入库的记录；别的操作编号类型一个不少；再升一次也成', async () => {
    const list = await mats();
    await rollback(FILES[1]!);
    await rollback(FILES[0]!);
    expect(await mats()).toEqual(list);
    expect((await sql`SELECT doc_no FROM inv_docs`).map((d) => d.docNo)).toEqual(['QC-1']);
    expect(await sql`SELECT op_type FROM idempotency_keys`).toEqual([{ opType: 'consume' }]);
    expect(await sql`SELECT 1 FROM settings WHERE key = 'inventory_old_stock'`).toHaveLength(0);
    for (const t of ['idempotency_keys', 'op_fences']) expect((await types(t)).all).toEqual(before.get(t));
    expect(await sql`SELECT 1 FROM information_schema.tables WHERE table_name IN ('old_stock_imports', 'material_merges')`).toHaveLength(0);
    expect(await migrate(sql)).toEqual(FILES);
    expect((await types('op_fences')).all).toContain('old_stock');
  });
});
