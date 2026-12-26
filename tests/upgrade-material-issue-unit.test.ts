// 升级用例：物料加品牌、领用单位、领用换算（迁移 1153–1154，docs/ERP_V11.md 第 4.4 节）。
// 老物料升上来三列是空的、照库存单位领，别的一样没变；约束拦得住领用单位空着却写了换算的；回滚脚本能撤干净、能再升一次。
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaBefore, TEST_DB } from './helpers';

let sql: Sql;
const FROM = '1153_material_issue_unit.sql';
beforeAll(async () => {
  sql = createSql(TEST_DB, { max: 1 });
  await schemaBefore(sql, FROM);
  await sql`INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli, ref_price_cents) VALUES ('UP-ISSUE', '升级前的水', '', '瓶', '箱', 24000, 3600)`;
}, 120_000);
afterAll(async () => sql.end({ timeout: 5 }));

it('升上来不改老物料；约束有效；能回滚、能再升', async () => {
  const [before] = await sql`SELECT * FROM materials WHERE code = 'UP-ISSUE'`;
  await migrate(sql);
  const [after] = await sql`SELECT * FROM materials WHERE code = 'UP-ISSUE'`;
  expect(after).toEqual({ ...before, brand: '', issueUnit: '', issueFactorMilli: 1000 });
  await expect(sql`UPDATE materials SET issue_factor_milli = 5000 WHERE code = 'UP-ISSUE'`).rejects.toThrow('materials_issue_unit_check');
  await expect(sql`UPDATE materials SET issue_unit = '箱', issue_factor_milli = 0 WHERE code = 'UP-ISSUE'`).rejects.toThrow('materials_issue_unit_check');
  await sql`UPDATE materials SET issue_unit = '箱', issue_factor_milli = 24000 WHERE code = 'UP-ISSUE'`;
  const pending = await sql`SELECT conname FROM pg_constraint WHERE conrelid = 'materials'::regclass AND conname IN ('materials_brand_check', 'materials_issue_unit_check') AND NOT convalidated`;
  expect(pending).toHaveLength(0);
  for (const f of ['1154_material_issue_unit_validate', '1153_material_issue_unit']) await sql.unsafe(readFileSync(`docs/rollback/${f}.down.sql`, 'utf8'));
  const [down] = await sql`SELECT * FROM materials WHERE code = 'UP-ISSUE'`;
  expect(down).toEqual(before);
  await migrate(sql);
  expect((await sql`SELECT issue_factor_milli FROM materials WHERE code = 'UP-ISSUE'`)[0]).toEqual({ issueFactorMilli: 1000 });
});
