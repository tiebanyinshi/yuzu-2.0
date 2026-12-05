// 重点观察：有物料覆盖或 SKU 导入记录时，回退应能重新启用只追加保护；到期 2027-01-19；来源 PR #203
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createSql } from '../src/server/db';
import { api, setup, TEST_DB } from './helpers';
import { UPGRADE_TEST_TIMEOUT } from './upgrade-timeout';

it(
  '有导入记录时按顺序回退，保留物料和原导入记录，再次启用只追加保护',
  async () => {
    const ctx = await setup();
    const db = createSql(TEST_DB, { max: 1 });
    try {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
        code: 'ROLL8360',
        name: '回退用物料',
        inventoryUnit: '个',
        purchaseUnit: '个',
        purchaseFactorMilli: 1000,
      });
      expect(r.status).toBe(201);
      const rows = await db<{ id: number; kind: string }[]>`
      INSERT INTO erp_imports (kind,file_name,file_sha256,row_count,created_by)
      SELECT k, '测试.csv', repeat('a',64), 1, ${ctx.ownerId}
      FROM unnest(ARRAY['materials','materials_replace','mall_skus']) k RETURNING id,kind`;
      const id = (kind: string) => rows.find((row) => row.kind === kind)!.id;
      await db`UPDATE materials SET import_id=${id('materials_replace')} WHERE code='ROLL8360'`;
      for (const file of ['835_mall_sku_import_validate', '834_mall_sku_import', '833_material_import_replace_validate', '832_material_import_replace']) {
        await db.unsafe(await readFile(new URL(`../docs/rollback/${file}.down.sql`, import.meta.url), 'utf8'));
      }
      expect(await db`SELECT code, import_id FROM materials WHERE code='ROLL8360'`).toEqual([{ code: 'ROLL8360', importId: null }]);
      expect(await db`SELECT kind FROM erp_imports WHERE id IN ${db(rows.map((r) => r.id))}`).toEqual([{ kind: 'materials' }]);
      await expect(db`DELETE FROM erp_imports WHERE id=${id('materials')}`).rejects.toThrow(/只追加/);
    } finally {
      await db.end({ timeout: 5 });
      await ctx.close();
    }
  },
  UPGRADE_TEST_TIMEOUT,
);
