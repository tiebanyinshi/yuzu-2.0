// 迁移 1092、1093（品牌部工作台与平板电子菜单优化 BQ1，店主 2026-12-24 拍板方案 A）：
// emenu_images_size_bytes_check 单张上限由 1 MB 放宽至 10 MB（10485760 字节），历史旧图不动。
// 升级与回滚验证：
//   · 升级前 1 MB 以内图片正常写入，超过 1 MB 被 emenu_images_size_bytes_check 拦住；
//   · 补跑 1092 + 1093 后约束校验通过，历史旧图字节原样保留，2 MB 与 10 MB 图片能写入并经两套图片接口原样读回，10 MB + 1 仍拒绝；
//   · 清理超 1 MB 测试行后，回滚脚本（先 1093、再 1092）收回至 1 MB 约束并清迁移记录，再次升级照常生效。
// 全部是合成数据。

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMENU_MAX_IMAGE_BYTES } from '../src/shared/emenu';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { api, schemaWhere, setup, TEST_DB } from './helpers';

const FILES = ['1092_emenu_image_limit.sql', '1093_emenu_image_limit_validate.sql'];
const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

/** 构造指定字节数的合法 PNG 头部数据（用于校验约束与 10 MB 接口直传） */
function syntheticPng(totalBytes: number, fillByte: number): Buffer {
  const buf = Buffer.alloc(totalBytes, fillByte);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x06, 0x00]).copy(buf, 0);
  return buf;
}

const sizeCheck = async () =>
  (
    await sql<{ expression: string; validated: boolean }[]>`
      SELECT pg_get_expr(conbin, conrelid) AS expression, convalidated AS validated FROM pg_constraint
      WHERE conrelid = 'emenu_images'::regclass AND conname = 'emenu_images_size_bytes_check'`
  )[0]!;

describe('迁移 1092、1093 · 电子菜单图片单张上限放宽至 10 MB', () => {
  // 拦的缺陷：约束未放宽或未 VALIDATE；升级改动旧图字节；10 MB 边界或超大值放行错误；回滚失败或无法重升
  it('旧库补跑放宽至 10 MB 并校验，旧图不动，回滚与再升级均成立', async () => {
    await schemaWhere(sql, (f) => !FILES.includes(f));
    const before = await sizeCheck();
    expect(before.expression).toContain('1048576');
    expect(before.expression).not.toContain('10485760');

    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_owner1092', '店主', 'owner', 'x') RETURNING id`;
    const oldPng = syntheticPng(256, 0x11);
    const oldSha = createHash('sha256').update(oldPng).digest('hex');
    const [oldRow] = await sql<{ id: number }[]>`
      INSERT INTO emenu_images (sha256, mime, data, size_bytes, created_by)
      VALUES (${oldSha}, 'image/png', ${oldPng}, ${oldPng.length}, ${staff!.id}) RETURNING id`;

    const midPng = syntheticPng(2 * 1024 * 1024, 0x22);
    const midSha = createHash('sha256').update(midPng).digest('hex');
    await expect(sql`INSERT INTO emenu_images (sha256, mime, data, size_bytes, created_by) VALUES (${midSha}, 'image/png', ${midPng}, ${midPng.length}, ${staff!.id})`).rejects.toThrow(
      /emenu_images_size_bytes_check/,
    );

    // 升级执行 1092 + 1093
    expect(await migrate(sql)).toEqual(FILES);
    const after = await sizeCheck();
    expect(after.validated).toBe(true);
    expect(after.expression).toContain('10485760');

    // 旧图数据原样保留
    const [oldRead] = await sql<{ data: Buffer; sizeBytes: number }[]>`SELECT data, size_bytes FROM emenu_images WHERE id = ${oldRow!.id}`;
    expect(oldRead!.sizeBytes).toBe(oldPng.length);
    expect(oldRead!.data.equals(oldPng)).toBe(true);

    // 2 MB 与恰好 10 MB 均可写入；10 MB + 1 拒绝
    const [midRow] = await sql<{ id: number }[]>`
      INSERT INTO emenu_images (sha256, mime, data, size_bytes, created_by)
      VALUES (${midSha}, 'image/png', ${midPng}, ${midPng.length}, ${staff!.id}) RETURNING id`;
    const maxPng = syntheticPng(EMENU_MAX_IMAGE_BYTES, 0x33);
    const maxSha = createHash('sha256').update(maxPng).digest('hex');
    const [maxRow] = await sql<{ id: number }[]>`
      INSERT INTO emenu_images (sha256, mime, data, size_bytes, created_by)
      VALUES (${maxSha}, 'image/png', ${maxPng}, ${maxPng.length}, ${staff!.id}) RETURNING id`;
    const overPng = syntheticPng(EMENU_MAX_IMAGE_BYTES + 1, 0x44);
    const overSha = createHash('sha256').update(overPng).digest('hex');
    await expect(sql`INSERT INTO emenu_images (sha256, mime, data, size_bytes, created_by) VALUES (${overSha}, 'image/png', ${overPng}, ${overPng.length}, ${staff!.id})`).rejects.toThrow(
      /emenu_images_size_bytes_check/,
    );

    // 有超过 1 MB 的图时回滚 1092 应报错拒绝、不丢数据
    await expect(sql.unsafe(await readFile(new URL('1092_emenu_image_limit.down.sql', ROLLBACK), 'utf8'))).rejects.toThrow();

    // 清理超 1 MB 测试行（先关只追加触发器再恢复）后回滚成功，且可再次升级回来
    await sql`ALTER TABLE emenu_images DISABLE TRIGGER emenu_images_append_only`;
    await sql`DELETE FROM emenu_images WHERE id IN (${midRow!.id}, ${maxRow!.id})`;
    await sql`ALTER TABLE emenu_images ENABLE TRIGGER emenu_images_append_only`;
    for (const m of ['1093_emenu_image_limit_validate', '1092_emenu_image_limit']) {
      await sql.unsafe(await readFile(new URL(`${m}.down.sql`, ROLLBACK), 'utf8'));
    }
    expect(await sql`SELECT version FROM schema_migrations WHERE version IN ${sql(FILES)}`).toEqual([]);
    await expect(sql`INSERT INTO emenu_images (sha256, mime, data, size_bytes, created_by) VALUES (${midSha}, 'image/png', ${midPng}, ${midPng.length}, ${staff!.id})`).rejects.toThrow(
      /emenu_images_size_bytes_check/,
    );

    expect(await migrate(sql)).toEqual(FILES);
    expect((await sizeCheck()).validated).toBe(true);
  });

  it('接口端到端：超过 1 MB 的高清原图经 /api/dining/dishes/images 与 /api/admin/emenu/images 原样存取，超 10 MB 拒绝', async () => {
    const ctx = await setup();
    try {
      const hdPng = syntheticPng(2 * 1024 * 1024 + 123, 0x55);
      const res1 = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/images', { mime: 'image/png', data: hdPng.toString('base64') });
      expect(res1.status, JSON.stringify(res1.body)).toBe(201);
      const res2 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', { mime: 'image/png', data: hdPng.toString('base64') });
      expect(res2.status).toBe(201);
      expect(res2.body.id).toBe(res1.body.id);

      const got = await ctx.app.inject({ method: 'GET', url: `/api/emenu/images/${res1.body.id}`, headers: { cookie: ctx.owner } });
      expect(got.statusCode).toBe(200);
      expect(got.rawPayload.length).toBe(hdPng.length);
      expect(got.rawPayload.equals(hdPng)).toBe(true);

      const tooBig = syntheticPng(EMENU_MAX_IMAGE_BYTES + 1, 0x66);
      const rejected = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/images', { mime: 'image/png', data: tooBig.toString('base64') });
      expect(rejected.status).toBe(422);
    } finally {
      await ctx.close();
    }
  });
});
