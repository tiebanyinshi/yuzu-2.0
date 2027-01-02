// 迁移 1203–1204 升级（采购登记的报价附截图，JD6）。拦两件事：
//   · 升级前的报价、已经定标的询价单一行不改，原来的报价都算没有截图；
//   · 回滚只去掉截图那一列，再升级干净。

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, runRollback, schemaBefore, upgradeSql } from './helpers';

const sql = upgradeSql();
const FILES = ['1203_sourcing_quote_images.sql', '1204_sourcing_quote_images_validate.sql'];

it('升级前的报价与定标不改，都算没有截图；截图最多 9 张；回滚再升级都干净', async () => {
  await schemaBefore(sql, FILES[0]!);
  const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '店主', 'owner', 'x') RETURNING id`;
  const [supplier] = await sql<{ id: number }[]>`INSERT INTO suppliers (code, name) VALUES ('S001', '老供应商') RETURNING id`;
  const [event] = await sql<{ id: number }[]>`
    INSERT INTO sourcing_events (doc_no, title, client_key, request_hash, created_by) VALUES ('XJ-UP', '升级前的询价单', ${randomUUID()}, 'x', ${staff!.id}) RETURNING id`;
  const [quote] = await sql<{ id: number }[]>`
    INSERT INTO sourcing_quotes (event_id, supplier_id, goods_cents, pay_terms, client_key, request_hash, created_by)
    VALUES (${event!.id}, ${supplier!.id}, 90000, '现付', ${randomUUID()}, 'x', ${staff!.id}) RETURNING id`;
  await sql`UPDATE sourcing_events SET status = 'awarded', awarded_quote_id = ${quote!.id}, award_reason = '单价最低', awarded_by = ${staff!.id}, awarded_at = now() WHERE id = ${event!.id}`;
  const events = () => sql`SELECT * FROM sourcing_events ORDER BY id`;
  const quotes = () => sql`SELECT * FROM sourcing_quotes ORDER BY id`;
  const [beforeEvents, beforeQuotes] = [await events(), await quotes()];

  expect(await migrate(sql)).toEqual(migrationsFrom(FILES[0]!));
  expect(await events()).toEqual(beforeEvents);
  expect(await quotes()).toEqual(beforeQuotes.map((q) => ({ ...q, imageIds: [] })));
  await expect(sql`UPDATE sourcing_quotes SET image_ids = ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]} WHERE id = ${quote!.id}`).rejects.toMatchObject({ constraint_name: 'sourcing_quotes_image_ids_check' });

  await sql`UPDATE sourcing_quotes SET image_ids = ${[7]} WHERE id = ${quote!.id}`;
  for (const f of [...FILES].reverse()) await runRollback(sql, f.replace('.sql', ''));
  expect(await events()).toEqual(beforeEvents);
  expect(await quotes()).toEqual(beforeQuotes);
  expect(await migrate(sql)).toEqual(FILES);
  expect(await quotes()).toEqual(beforeQuotes.map((q) => ({ ...q, imageIds: [] })));
});
