// 重点观察：演示库存初始化中断后的拍照门槛与重试；到期 2027-01-16；来源 PR #133
import { afterAll, beforeAll, expect, it } from 'vitest';
import { demoData, seedInventoryDemo } from '../src/server/seed-inventory';
import { setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());

it('中断整批回滚，并发重试只完成一次，保留自定义收货照片门槛', async () => {
  const { sql, config } = ctx;
  await sql`INSERT INTO settings (key, value) VALUES ('receipt_photos_min', '3') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  const rule = () => sql`SELECT value FROM settings WHERE key = 'receipt_photos_min'`;
  await sql`CREATE FUNCTION interrupt_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '模拟收货中断'; END; $$`;
  await sql`CREATE TRIGGER interrupt_receipt BEFORE INSERT ON inv_docs FOR EACH ROW WHEN (NEW.doc_type = 'receipt') EXECUTE FUNCTION interrupt_receipt()`;
  await expect(seedInventoryDemo(sql, config)).rejects.toThrow('模拟收货中断');
  expect((await rule())[0]?.value).toBe(3);
  expect(await sql`SELECT id FROM materials WHERE is_synthetic`).toHaveLength(0);
  expect(await sql`SELECT id FROM inv_docs WHERE is_synthetic`).toHaveLength(0);
  await sql`DROP TRIGGER interrupt_receipt ON inv_docs`;
  const retries = await Promise.all([seedInventoryDemo(sql, config), seedInventoryDemo(sql, config)]);
  expect(retries.filter((r) => r.skipped)).toHaveLength(1);
  expect((await rule())[0]?.value).toBe(3);
  expect(await sql`SELECT id FROM inv_docs WHERE is_synthetic AND doc_type = 'receipt'`).toHaveLength(demoData().receipts.length);
});
