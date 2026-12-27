// 迁移 1147、1148（docs/OLD_STOCK.md 第 3、7 节）：旧货出库的升级与回滚。
// 拦的是：升级后领料单还记不上是旧货出库；放得太宽，别的单据也能记；回滚把领料单或别的操作编号类型一起删了；再升一次升不上去。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaBefore, TEST_DB } from './helpers';

const FILES = ['1147_old_stock_out.sql', '1148_old_stock_out_validate.sql'];
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));

const rollback = async (file: string) => sql.unsafe(await readFile(new URL(`../docs/rollback/${file.replace('.sql', '.down.sql')}`, import.meta.url), 'utf8'));
const TABLES = ['idempotency_keys', 'op_fences'];
const types = async (table: string) => {
  const [r] = await sql<
    { def: string; valid: boolean }[]
  >`SELECT pg_get_constraintdef(oid) AS def, convalidated AS valid FROM pg_constraint WHERE conrelid = ${table}::regclass AND conname = ${`${table}_op_type_check`}`;
  return { valid: r!.valid, all: [...r!.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]!).sort() };
};
const docs = () => sql<{ docNo: string; docType: string; oldStock: boolean }[]>`SELECT doc_no, doc_type, old_stock_id IS NOT NULL AS old_stock FROM inv_docs ORDER BY id`;

test('迁移 1147、1148 · 旧货出库', async ({ step }) => {
  let staffId = 0;
  let importId = 0;
  let dept = { id: 0, warehouseId: 0 };
  const before = new Map<string, string[]>();
  const upgraded = new Map<string, string[]>();
  const issue = (docNo: string, over: { warehouseId?: number | null; type?: string } = {}) => sql`
    INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, warehouse_id, department_id, old_stock_id, created_by)
    VALUES (${docNo}, ${over.type ?? 'issue'}, 'draft', '2026-12-20', ${over.warehouseId === undefined ? dept.warehouseId : over.warehouseId}, ${dept.id}, ${importId}, ${staffId})`;
  await step('旧库：有旧货入库的单、有操作编号；升级后都在，约束都校验过', async () => {
    await schemaBefore(sql, FILES[0]!);
    const [s] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('keeper', '合成库管', 'clerk', 'x') RETURNING id`;
    staffId = Number(s!.id);
    const [d] = await sql<{ id: number; warehouseId: number }[]>`SELECT d.id, w.id AS warehouse_id FROM departments d JOIN warehouses w ON w.department_id = d.id WHERE d.name = '餐饮部'`;
    dept = { id: Number(d!.id), warehouseId: Number(d!.warehouseId) };
    const key = randomUUID();
    const [imp] = await sql<{ id: number }[]>`INSERT INTO old_stock_imports (client_key, row_count, new_count, doc_count, created_by) VALUES (${key}, 1, 0, 1, ${staffId}) RETURNING id`;
    importId = Number(imp!.id);
    await sql`INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, warehouse_id, old_stock_id, created_by) VALUES ('QC-1', 'opening', 'draft', '2026-12-26', 1, ${importId}, ${staffId})`;
    await sql`INSERT INTO idempotency_keys (key, op_type, request_hash, staff_id, ref_id) VALUES (${key}, 'old_stock', 'h', ${staffId}, ${importId})`;
    await expect(issue('LL-0')).rejects.toThrow('inv_docs_old_stock_kind_check');
    for (const t of TABLES) before.set(t, (await types(t)).all);
    expect(await migrate(sql)).toEqual(expect.arrayContaining(FILES));
    for (const t of TABLES) {
      const now = await types(t);
      expect(now.valid).toBe(true);
      // 原来的一种不少、不多一份，加上 old_stock_out；后面的迁移还会再加别的（1160 的 guest_handled）
      expect(now.all.filter((x) => before.get(t)!.includes(x))).toEqual(before.get(t));
      expect(now.all.filter((x) => x === 'old_stock_out')).toHaveLength(1);
      upgraded.set(t, now.all);
    }
    const [open] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_constraint WHERE NOT convalidated AND conname ~ 'old_stock|op_type'`;
    expect(open!.n).toBe(0);
  });
  await step('约束：领到部门小仓的领料单能记，总仓的、没进小仓的、别的单据不能', async () => {
    await issue('LL-1');
    await expect(issue('LL-2', { warehouseId: 1 })).rejects.toThrow('inv_docs_old_stock_kind_check');
    await expect(issue('LL-3', { warehouseId: null })).rejects.toThrow('inv_docs_old_stock_kind_check');
    await expect(issue('BS-1', { type: 'damage' })).rejects.toThrow('inv_docs_old_stock_kind_check');
    await sql`INSERT INTO idempotency_keys (key, op_type, request_hash, staff_id, ref_id) VALUES (${randomUUID()}, 'old_stock_out', 'h', ${staffId}, ${importId})`;
  });
  await step('回滚：单据都在，领料单变回普通的；旧货入库的记录、别的操作编号类型不动；再升一次也成', async () => {
    await rollback(FILES[1]!);
    await rollback(FILES[0]!);
    expect(await docs()).toEqual([
      { docNo: 'QC-1', docType: 'opening', oldStock: true },
      { docNo: 'LL-1', docType: 'issue', oldStock: false },
    ]);
    expect(await sql`SELECT op_type FROM idempotency_keys`).toEqual([{ opType: 'old_stock' }]);
    for (const t of TABLES) expect((await types(t)).all).toEqual(upgraded.get(t)!.filter((x) => x !== 'old_stock_out'));
    expect(await migrate(sql)).toEqual(FILES);
    expect((await types('op_fences')).all).toContain('old_stock_out');
  });
});
