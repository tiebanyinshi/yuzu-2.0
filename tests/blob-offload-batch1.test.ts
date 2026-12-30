// 附件存到库外 S6 第 1 批（QM14，迁移 797，docs/BLOB_OFFLOAD.md 第 4.10 节、docs/BLOB_OFFLOAD_S3_S7.md 第 7 节）：
//   · 覆盖 oa_attachments.data（缩略图 thumb 留库）、erp_files.data（含合同扫描件直读与销项开票事务外落盘）、gf_files.content（含统一像素炸弹校验与先鉴权后读盘）；
//   · 覆盖分安全域独立开关（新域默认 off）、B4 跨域隔离、B7 事务外写、B8 兼容读、B9 卷不可用拒写 503 不回落、B10 逐次鉴权无短链；
//   · 覆盖 erp_files / gf_files 存储搬运守卫触发器（禁删、禁改业务列、禁伪造搬回字节）；
//   · 覆盖通用搬运器（blob-backfill / blob-pull-back 断点续传与无卷搬回旧副本）、S3 清单、S4 分域回退窗口与 797 拒退 → 搬回 → 干净回滚 → 重升。

import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile as fsReadFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { blobKey, FsBlobStore, setBlobStoreForTest } from '../src/server/lib/blob-store';
import { blobOffloadConfig, blobOffloadMode, blobSummary, queryBlobManifestObjects, runBlobVerify, setBlobOffloadMode, withBlobGcSharedLock } from '../src/server/modules/blobs';
import { runBlobGc, setBlobGcSettings } from '../src/server/modules/blob-gc';
import { backfillDomainBlobs, pullBackDomainBlobs } from '../src/server/modules/blob-moves';
import { preparePdfForTx, readFile as readErpFile, savePreparedPdfTx, storePdf } from '../src/server/modules/inventory/files';
import { enrollmentPhotos } from '../src/server/modules/oa/face-v2';
import { okShot, setupPeople, yuan, type People } from './govflow-helpers';
import { api, setup, TEST_DB, type TestContext } from './helpers';
import { sha256Hex as sha } from './blob-kit';

const ROLLBACK_797 = new URL('../docs/rollback/797_blob_offload_batch1.down.sql', import.meta.url);
const ROLLBACK_799 = new URL('../docs/rollback/799_blob_offload_purge_guards.down.sql', import.meta.url);

const fakePdf = (label: string) => Buffer.from(`%PDF-1.4\n% synthetic S6 batch1 ${label}\n${'x'.repeat(256)}\n%%EOF\n`, 'latin1');

/** 最小合法 JPEG 头（SOI + SOF0 16x16）+ 合成载荷 */
const fakeJpeg = (seed: string) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00]), Buffer.from(seed, 'utf8'), Buffer.from([0xff, 0xd9])]);

/** 最小 PNG 头（含可定制宽高的 IHDR），用于验证像素炸弹拦截 */
function fakePngWithDim(width: number, height: number, seed = 'ok'): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(13, 0);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), len, Buffer.from('IHDR', 'ascii'), ihdr, Buffer.alloc(4), Buffer.from(seed, 'utf8')]);
}

let ctx: TestContext;
let single: Sql;
let dir: string;
let store: FsBlobStore;
let people: People;

const rawGet = (url: string, cookie: string) => ctx.app.inject({ method: 'GET', url, headers: { cookie } });

beforeAll(async () => {
  ctx = await setup();
  single = createSql(TEST_DB, { max: 1 });
  dir = await mkdtemp(join(tmpdir(), 'yuzu-blob-s6-b1-'));
  store = new FsBlobStore({ kind: 'sim', dir });
  setBlobStoreForTest(ctx.config, store);
  people = await setupPeople(ctx);
});

afterAll(async () => {
  setBlobStoreForTest(ctx.config, null);
  await single.end({ timeout: 5 });
  await ctx.close();
  await rm(dir, { recursive: true, force: true });
});

describe('S6 第 1 批（迁移 797）：分安全域开关与向后兼容', () => {
  it('默认全部 off；切顶层 mode=write 只影响 training，新域 oa/erp/govflow 保持 off 且可独立切换', async () => {
    expect(await blobOffloadConfig(ctx.sql)).toEqual({
      mode: 'off',
      domains: { training: 'off', oa: 'off', erp: 'off', govflow: 'off', payroll: 'off', design: 'off', media: 'off' },
    });

    // 无卷 / 卷不可用时拒绝切 read / write
    await expect(setBlobOffloadMode(ctx.sql, null, 'write', ctx.ownerId, { domain: 'oa' })).rejects.toMatchObject({ code: 'BLOB_STORE_NOT_CONFIGURED' });
    store.faults.unavailable = true;
    await expect(setBlobOffloadMode(ctx.sql, store, 'read', ctx.ownerId, { domain: 'erp' })).rejects.toMatchObject({ code: 'BLOB_STORE_UNAVAILABLE' });
    store.faults.unavailable = false;

    // 切顶层 mode = write：training 沿用 write，新域绝不跟着偷偷开启 write
    expect(await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId)).toEqual({ before: 'off', after: 'write' });
    expect(await blobOffloadMode(ctx.sql)).toBe('write');
    expect(await blobOffloadMode(ctx.sql, 'training')).toBe('write');
    expect(await blobOffloadMode(ctx.sql, 'oa')).toBe('off');
    expect(await blobOffloadMode(ctx.sql, 'erp')).toBe('off');
    expect(await blobOffloadMode(ctx.sql, 'govflow')).toBe('off');

    // 单独切 oa = write，不影响 erp / govflow；切回顶层 off 不覆盖 oa
    expect(await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'oa' })).toEqual({ before: 'off', after: 'write' });
    expect(await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId)).toEqual({ before: 'write', after: 'off' });
    expect(await blobOffloadConfig(ctx.sql)).toEqual({
      mode: 'off',
      domains: { training: 'off', oa: 'write', erp: 'off', govflow: 'off', payroll: 'off', design: 'off', media: 'off' },
    });
    // 任一域非 off 时后台核对即生效
    expect(await runBlobVerify({ sql: ctx.sql, config: ctx.config })).not.toBeNull();

    // 复原 oa = off
    await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId, { domain: 'oa' });
    expect(await runBlobVerify({ sql: ctx.sql, config: ctx.config })).toBeNull();
  });
});

describe('S6 第 1 批：OA / ERP / GovFlow 兼容读、库外写、B4 隔离、触发器与通用搬运', () => {
  const sharedPdf = fakePdf('shared-across-domains');
  const sharedPdfSha = sha(sharedPdf);

  let oaDbId = 0;
  let oaExtId = 0;
  let oaFaceId = 0;
  let erpSupplierId = 0;
  let erpDbFileId = 0;
  let erpExtContractFileId = 0;
  let erpExtFileId = 0;
  let erpScanRowId = 0;
  let erpSalesFileId = 0;
  let gfDbFileId = 0;
  let gfExtSpecialId = 0;
  let gfExtShotFileId = 0;

  test('办公附件与业财法附件的断点回填', async ({ step }) => {
    await step('OA（oa_attachments）：默认写库；开 oa=write 后原图写库外、缩略图留库、幂等重提、去重、鉴权、503 不回落与人脸兼容读', async () => {
      const clerk1 = people.cookies.gf_clerk!;
      const clerk2 = people.cookies.gf_clerk2!;
      const clerk1Id = people.ids.gf_clerk!;

      // 1. oa=off 时照旧写库
      const dbPdf = fakePdf('oa-db-legacy');
      const rDb = await api(ctx.app, clerk1, 'POST', '/api/oa/attachments', {
        clientKey: randomUUID(),
        fileName: 'legacy.pdf',
        mime: 'application/pdf',
        data: dbPdf.toString('base64'),
      });
      expect(rDb.status, JSON.stringify(rDb.body)).toBe(201);
      oaDbId = rDb.body.id as number;
      const [dbRow] = await ctx.sql<{ storage: string; hasData: boolean; objectId: number | null }[]>`
      SELECT storage, data IS NOT NULL AS has_data, object_id FROM oa_attachments WHERE id = ${oaDbId}`;
      expect(dbRow).toEqual({ storage: 'db', hasData: true, objectId: null });

      // 2. 开 oa=write：上传原图 + 缩略图 → 原图落 oa/<p2>/<sha> 且 data=NULL，缩略图留库
      await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'oa' });
      const imgBuf = fakeJpeg('oa-ext-photo-1');
      const thumbBuf = fakeJpeg('oa-thumb-1');
      const ck = randomUUID();
      const rExt = await api(ctx.app, clerk1, 'POST', '/api/oa/attachments', {
        clientKey: ck,
        fileName: 'photo.jpg',
        mime: 'image/jpeg',
        data: imgBuf.toString('base64'),
        thumb: thumbBuf.toString('base64'),
      });
      expect(rExt.status, JSON.stringify(rExt.body)).toBe(201);
      oaExtId = rExt.body.id as number;
      const [extRow] = await ctx.sql<{ storage: string; hasData: boolean; hasThumb: boolean; objectId: number | null }[]>`
      SELECT storage, data IS NOT NULL AS has_data, thumb IS NOT NULL AS has_thumb, object_id FROM oa_attachments WHERE id = ${oaExtId}`;
      expect(extRow?.storage).toBe('external');
      expect(extRow?.hasData).toBe(false);
      expect(extRow?.hasThumb).toBe(true);
      expect(extRow?.objectId).not.toBeNull();
      expect((await stat(store.pathOf(blobKey('oa', sha(imgBuf))))).isFile()).toBe(true);

      // 同域相同内容不同 clientKey → 去重共用同一个 object_id
      const rDup = await api(ctx.app, clerk1, 'POST', '/api/oa/attachments', {
        clientKey: randomUUID(),
        fileName: 'photo-copy.jpg',
        mime: 'image/jpeg',
        data: imgBuf.toString('base64'),
      });
      expect(rDup.status).toBe(201);
      const [dupRow] = await ctx.sql<{ objectId: number }[]>`SELECT object_id FROM oa_attachments WHERE id = ${rDup.body.id as number}`;
      expect(Number(dupRow!.objectId)).toBe(Number(extRow!.objectId));

      // 上传一份跨安全域同字节 PDF（稍后与 erp / govflow 核对 B4 隔离）
      const rShared = await api(ctx.app, clerk1, 'POST', '/api/oa/attachments', {
        clientKey: randomUUID(),
        fileName: 'shared.pdf',
        mime: 'application/pdf',
        data: sharedPdf.toString('base64'),
      });
      expect(rShared.status).toBe(201);

      // 2b. 人脸 2.0 活体采集交帧（challenge/:id/frames）：oa=write 时保留的三帧与刷脸帧同样落 oa/<p2>/<sha> 且 data=NULL，卷不可用时 503 不回落（已判定的重提仍回 200）
      const mockFrame = (step: 'start' | 'end' | number, u: number) => ({
        step,
        data: Buffer.from(
          JSON.stringify({
            mock: {
              faces: [{ box: { x: 120, y: 160, w: 240, h: 300 }, score: 0.95, landmarks: [] }],
              main: { sharpness: 120, brightness: 130, pose: { u, v: 0.55 } },
            },
          }),
        ).toString('base64'),
      });
      const chRes = await api<{ id: string; actions: ('left' | 'right')[] }>(ctx.app, clerk1, 'POST', '/api/oa/face/challenge', { purpose: 'enroll' });
      expect(chRes.status, JSON.stringify(chRes.body)).toBe(200);
      const chFrames = [mockFrame('start', 0), ...chRes.body.actions.flatMap((act, idx) => [0.5, 1, 0.8].map((k) => mockFrame(idx, (act === 'left' ? 1 : -1) * 0.2 * k))), mockFrame('end', 0.01)];
      const submitFrames = await api(ctx.app, clerk1, 'POST', `/api/oa/face/challenge/${chRes.body.id}/frames`, { frames: chFrames });
      expect(submitFrames.status, JSON.stringify(submitFrames.body)).toBe(200);
      const [chRow] = await ctx.sql<{ detail: { photoIds?: number[] } }[]>`SELECT detail FROM oa_face_challenges WHERE id = ${chRes.body.id}`;
      const facePhotoIds = chRow?.detail?.photoIds ?? [];
      expect(facePhotoIds).toHaveLength(3);
      const facePhotoRows = await ctx.sql<{ id: number; storage: string; hasData: boolean; objectId: number | null; sha256: string }[]>`
        SELECT id, storage, data IS NOT NULL AS has_data, object_id, sha256 FROM oa_attachments WHERE id IN ${ctx.sql(facePhotoIds)} ORDER BY id`;
      expect(facePhotoRows).toHaveLength(3);
      for (const fr of facePhotoRows) {
        expect(fr.storage).toBe('external');
        expect(fr.hasData).toBe(false);
        expect(fr.objectId).not.toBeNull();
        expect((await stat(store.pathOf(blobKey('oa', fr.sha256)))).isFile()).toBe(true);
      }

      // 3. 卷不可用时：已提交的同一 clientKey / 已判定的人脸挑战仍能查回 200；新上传与新人脸交帧直接 503 BLOB_STORE_UNAVAILABLE 且绝不回落库里（B9）
      store.faults.unavailable = true;
      const replayFace = await api(ctx.app, clerk1, 'POST', `/api/oa/face/challenge/${chRes.body.id}/frames`, { frames: chFrames });
      expect(replayFace.status).toBe(200);
      const chFail = await api<{ id: string }>(ctx.app, clerk1, 'POST', '/api/oa/face/challenge', { purpose: 'punch' });
      expect(chFail.status).toBe(200);
      const failFace = await api(ctx.app, clerk1, 'POST', `/api/oa/face/challenge/${chFail.body.id}/frames`, {
        frames: [mockFrame('start', 0), mockFrame('end', 0.01)],
      });
      expect(failFace.status).toBe(503);
      expect(failFace.body.error.code).toBe('BLOB_STORE_UNAVAILABLE');
      const [chFailRow] = await ctx.sql<{ analyzedAt: Date | null; photoId: number | null }[]>`
        SELECT analyzed_at, photo_id FROM oa_face_challenges WHERE id = ${chFail.body.id}`;
      expect(chFailRow).toEqual({ analyzedAt: null, photoId: null });
      const replay = await api(ctx.app, clerk1, 'POST', '/api/oa/attachments', {
        clientKey: ck,
        fileName: 'photo.jpg',
        mime: 'image/jpeg',
        data: imgBuf.toString('base64'),
        thumb: thumbBuf.toString('base64'),
      });
      expect(replay.status).toBe(200);
      expect(replay.body.id).toBe(oaExtId);

      const conflictKey = await api(ctx.app, clerk1, 'POST', '/api/oa/attachments', {
        clientKey: ck,
        fileName: 'other.jpg',
        mime: 'image/jpeg',
        data: fakeJpeg('diff').toString('base64'),
      });
      expect(conflictKey.status).toBe(409);

      const failCk = randomUUID();
      const failUp = await api(ctx.app, clerk1, 'POST', '/api/oa/attachments', {
        clientKey: failCk,
        fileName: 'fail.pdf',
        mime: 'application/pdf',
        data: fakePdf('should-not-fallback').toString('base64'),
      });
      expect(failUp.status).toBe(503);
      expect(failUp.body.error.code).toBe('BLOB_STORE_UNAVAILABLE');
      const [noFallback] = await ctx.sql`SELECT 1 FROM oa_attachments WHERE client_key = ${failCk}`;
      expect(noFallback).toBeUndefined();
      store.faults.unavailable = false;

      // 4. 权限隔离（别人看未挂接附件回 404）+ 关掉 oa 开关后仍可兼容读原图与缩略图（响应头不变）
      await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId, { domain: 'oa' });
      expect((await rawGet(`/api/oa/attachments/${oaExtId}`, clerk2)).statusCode).toBe(404);
      const dl = await rawGet(`/api/oa/attachments/${oaExtId}`, clerk1);
      expect(dl.statusCode).toBe(200);
      expect(dl.headers['content-type']).toBe('image/jpeg');
      expect(dl.headers['x-content-type-options']).toBe('nosniff');
      expect(dl.headers['cache-control']).toBe('private, no-store');
      expect(String(dl.headers['content-disposition'])).toContain('inline;');
      expect(dl.rawPayload.equals(imgBuf)).toBe(true);

      const dlThumb = await rawGet(`/api/oa/attachments/${oaExtId}/thumb`, clerk1);
      expect(dlThumb.statusCode).toBe(200);
      expect(dlThumb.rawPayload.equals(thumbBuf)).toBe(true);

      // 5. 人脸录入已通过照片兼容读（enrollmentPhotos 读库外 JPEG；人脸 2.0 起补算特征用它）
      const [enroll] = await ctx.sql<{ id: number }[]>`
      INSERT INTO oa_face_enrollments (staff_id, status, reviewed_by, reviewed_at)
      VALUES (${clerk1Id}, 'approved', ${ctx.ownerId}, now()) RETURNING id`;
      oaFaceId = Number(enroll!.id);
      await ctx.sql`UPDATE oa_attachments SET ref_type = 'oa_face', ref_id = ${oaFaceId}, bound_at = now() WHERE id = ${oaExtId}`;
      const photos = await enrollmentPhotos(ctx.sql, ctx.config, oaFaceId, clerk1Id);
      expect(photos).toHaveLength(1);
      expect(photos![0]!.data.equals(imgBuf)).toBe(true);
    });
    await step('ERP（erp_files）：B4 跨域隔离、全部读入口（含合同扫描件与销项开票）、503 不回落与只追加守卫触发器', async () => {
      const [sup] = await ctx.sql<{ id: number }[]>`
      INSERT INTO suppliers (code, name, contracted) VALUES ('SUP-S6-001', '合成S6签约供应商', true) RETURNING id`;
      erpSupplierId = Number(sup!.id);

      // 1. erp=off 时写库
      const dbPdf = fakePdf('erp-db-legacy');
      const rDb = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/suppliers/${erpSupplierId}/contract-files`, {
        name: '旧合同',
        mime: 'application/pdf',
        data: dbPdf.toString('base64'),
      });
      expect(rDb.status, JSON.stringify(rDb.body)).toBe(201);
      const [dbRec] = await ctx.sql<{ id: number; storage: string; hasData: boolean }[]>`
      SELECT id, storage, data IS NOT NULL AS has_data FROM erp_files WHERE scope = 'supplier_contract' AND sha256 = ${sha(dbPdf)}`;
      expect(dbRec).toMatchObject({ storage: 'db', hasData: true });
      erpDbFileId = Number(dbRec!.id);

      // 2. 开 erp=write：上传与 OA 完全同字节的 sharedPdf → 各自独立域前缀与 blob_objects 行（B4）
      await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'erp' });
      const rExt = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/suppliers/${erpSupplierId}/contract-files`, {
        name: '新合同',
        mime: 'application/pdf',
        data: sharedPdf.toString('base64'),
      });
      expect(rExt.status, JSON.stringify(rExt.body)).toBe(201);
      const uploaded = (rExt.body as { id: number; name: string }[]).find((x) => x.name === '新合同')!;
      erpExtContractFileId = uploaded.id;

      const [extRec] = await ctx.sql<{ id: number; storage: string; hasData: boolean; objectId: number }[]>`
      SELECT id, storage, data IS NOT NULL AS has_data, object_id FROM erp_files WHERE scope = 'supplier_contract' AND sha256 = ${sharedPdfSha}`;
      expect(extRec?.storage).toBe('external');
      expect(extRec?.hasData).toBe(false);
      erpExtFileId = Number(extRec!.id);

      const b4Rows = await ctx.sql<{ domain: string; key: string }[]>`
      SELECT domain, key FROM blob_objects WHERE sha256 = ${sharedPdfSha} ORDER BY domain`;
      expect(b4Rows).toEqual([
        { domain: 'erp', key: blobKey('erp', sharedPdfSha) },
        { domain: 'oa', key: blobKey('oa', sharedPdfSha) },
      ]);
      expect((await stat(store.pathOf(blobKey('erp', sharedPdfSha)))).isFile()).toBe(true);

      // 同 scope 同摘要去重
      const dupRes = await storePdf(ctx.sql, ctx.config, 'supplier_contract', sharedPdf.toString('base64'), { id: ctx.ownerId } as never);
      expect(dupRes.id).toBe(erpExtFileId);

      // 3. 卷不可用 → 503 不回落库里（B9）
      store.faults.unavailable = true;
      const failPdf = fakePdf('erp-fail');
      const rFail = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/suppliers/${erpSupplierId}/contract-files`, {
        name: '失败合同',
        mime: 'application/pdf',
        data: failPdf.toString('base64'),
      });
      expect(rFail.status).toBe(503);
      expect(rFail.body.error.code).toBe('BLOB_STORE_UNAVAILABLE');
      expect(await ctx.sql`SELECT 1 FROM erp_files WHERE sha256 = ${sha(failPdf)}`).toHaveLength(0);
      store.faults.unavailable = false;

      // 4. 合同扫描件（/api/erp/contracts/files/:id，原直接读 e.data）兼容读库外 PDF
      const scanPdf = fakePdf('erp-contract-scan-ext');
      const scanStored = await storePdf(ctx.sql, ctx.config, 'contract_scan', scanPdf.toString('base64'), { id: ctx.ownerId } as never);
      const [contractRow] = await ctx.sql<{ id: number }[]>`
      INSERT INTO contracts (contract_no, category, title, supplier_id, counterparty, handler_id, draft, total_cents, created_by)
      VALUES ('HT-S6-SYN-001', 'purchase', '合成S6合同', ${erpSupplierId}, '合成S6签约供应商', ${ctx.ownerId}, '{}'::jsonb, 10000, ${ctx.ownerId}) RETURNING id`;
      const [cfRow] = await ctx.sql<{ id: number }[]>`
      INSERT INTO contract_files (contract_id, file_id, name, sort_no, added_by)
      VALUES (${Number(contractRow!.id)}, ${scanStored.id}, '扫描件', 1, ${ctx.ownerId}) RETURNING id`;
      erpScanRowId = Number(cfRow!.id);

      // 5. 销项开票事务外落盘辅助（preparePdfForTx + savePreparedPdfTx）+ forceDb 绝不在事务内写盘
      const salesPdf = fakePdf('erp-sales-invoice-ext');
      await withBlobGcSharedLock(ctx.sql, async (conn) => {
        const prepared = await preparePdfForTx(conn, ctx.config, 'sales_invoice', salesPdf.toString('base64'));
        expect(prepared.storage).toBe('external');
        const saved = await conn.begin((tx) => savePreparedPdfTx(tx, prepared, { id: ctx.ownerId } as never));
        expect(saved.registeredExternal).toBe(true);
        erpSalesFileId = saved.id;
      });
      const salesRead = await readErpFile(ctx.sql, ctx.config, erpSalesFileId, 'sales_invoice');
      expect(salesRead?.data.equals(salesPdf)).toBe(true);

      // forceDb=true 时即使 erp=write 且卷不可用也不碰对象存储
      store.faults.unavailable = true;
      const forceDbPdf = fakePdf('erp-force-db');
      const prepDb = await preparePdfForTx(ctx.sql, ctx.config, 'sales_invoice', forceDbPdf.toString('base64'), { forceDb: true });
      expect(prepDb.storage).toBe('db');
      store.faults.unavailable = false;

      // 6. 关掉 erp 开关后仍可下载，无权员工 403
      await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId, { domain: 'erp' });
      expect((await rawGet(`/api/inventory/supplier-contract-files/${erpExtContractFileId}/download`, people.cookies.gf_clerk!)).statusCode).toBe(403);
      const dlContract = await rawGet(`/api/inventory/supplier-contract-files/${erpExtContractFileId}/download`, ctx.owner);
      expect(dlContract.statusCode).toBe(200);
      expect(dlContract.headers['content-type']).toBe('application/pdf');
      expect(dlContract.rawPayload.equals(sharedPdf)).toBe(true);

      const dlScan = await rawGet(`/api/erp/contracts/files/${erpScanRowId}`, ctx.owner);
      expect(dlScan.statusCode).toBe(200);
      expect(dlScan.headers['content-type']).toBe('application/pdf');
      expect(String(dlScan.headers['content-disposition'])).toContain('inline;');
      expect(dlScan.rawPayload.equals(scanPdf)).toBe(true);

      // 7. yuzu_erp_files_guard 只追加守卫触发器：禁删、禁改业务列、禁回填篡改 data、禁搬回伪造字节
      await expect(ctx.sql`DELETE FROM erp_files WHERE id = ${erpDbFileId}`).rejects.toThrow(/禁止删除/);
      await expect(ctx.sql`UPDATE erp_files SET scope = 'receipt' WHERE id = ${erpDbFileId}`).rejects.toThrow(/禁止修改业务字段/);
      await expect(ctx.sql`UPDATE erp_files SET storage = 'external', object_id = ${extRec!.objectId}, data = NULL WHERE id = ${erpDbFileId}`).rejects.toThrow(/仅允许合法的存储位置搬运/);
      const forgedSameLen = Buffer.alloc(sharedPdf.length, 0x41);
      await expect(ctx.sql`UPDATE erp_files SET storage = 'db', object_id = NULL, data = ${forgedSameLen} WHERE id = ${erpExtFileId}`).rejects.toThrow(/仅允许合法的存储位置搬运/);
    });
    await step('GovFlow（gf_files）：统一像素炸弹拦截、两个入口库外写、先鉴权后读盘（越权不记审计）、触发器防篡改', async () => {
      const clerk1 = people.cookies.gf_clerk!;
      const clerk2 = people.cookies.gf_clerk2!;
      const makeSpecialBody = (extra: Record<string, unknown> = {}) => ({
        clientKey: randomUUID(),
        title: '合成特批',
        amountCents: yuan(300),
        reason: '合成紧急抢修',
        confirmerIds: [people.ids.gf_cfo!, people.ids.gf_ceo!],
        confirmedAt: new Date(Date.now() - 60_000).toISOString(),
        okScreenshot: okShot(randomUUID()),
        ...extra,
      });

      // 1. 像素炸弹 PNG（20000×20000）在登记入口被拦（422 GF_FILE_SIZE）
      const bombPng = fakePngWithDim(20_000, 20_000, 'bomb');
      const rBomb1 = await api(ctx.app, clerk1, 'POST', '/api/gf/specials', makeSpecialBody({ okScreenshot: { fileName: 'bomb.png', mime: 'image/png', base64: bombPng.toString('base64') } }));
      expect(rBomb1.status).toBe(422);
      expect(rBomb1.body.error.code).toBe('GF_FILE_SIZE');

      // 2. govflow=off 时写库
      const rDb = await api(ctx.app, clerk1, 'POST', '/api/gf/specials', makeSpecialBody({ okScreenshot: okShot('gf-db-shot') }));
      expect(rDb.status, JSON.stringify(rDb.body)).toBe(200);
      gfDbFileId = (rDb.body.files as { id: number }[])[0]!.id;

      // 补登入口同样拦像素炸弹
      const rBomb2 = await api(ctx.app, clerk1, 'POST', `/api/gf/specials/${rDb.body.id as number}/backfill`, {
        note: '测试',
        files: [{ purpose: 'need', fileName: 'bomb.png', mime: 'image/png', base64: bombPng.toString('base64') }],
      });
      expect(rBomb2.status).toBe(422);
      expect(rBomb2.body.error.code).toBe('GF_FILE_SIZE');

      // 3. 开 govflow=write：登记与补登均写库外（保留精确字节以支持 screenshotReusedIn）
      await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'govflow' });
      const shotBuf = fakePngWithDim(128, 64, 'gf-ext-ok-shot');
      const spCk = randomUUID();
      const spBody = makeSpecialBody({
        clientKey: spCk,
        okScreenshot: { fileName: 'ok.png', mime: 'image/png', base64: shotBuf.toString('base64') },
      });
      const rExt = await api(ctx.app, clerk1, 'POST', '/api/gf/specials', spBody);
      expect(rExt.status, JSON.stringify(rExt.body)).toBe(200);
      gfExtSpecialId = rExt.body.id as number;
      gfExtShotFileId = (rExt.body.files as { id: number }[])[0]!.id;
      const [shotRow] = await ctx.sql<{ storage: string; hasContent: boolean; objectId: number }[]>`
      SELECT storage, content IS NOT NULL AS has_content, object_id FROM gf_files WHERE id = ${gfExtShotFileId}`;
      expect(shotRow?.storage).toBe('external');
      expect(shotRow?.hasContent).toBe(false);

      // 卷不可用时：同一 clientKey 重提照常返回；新登记 503 不写库
      store.faults.unavailable = true;
      const spReplay = await api(ctx.app, clerk1, 'POST', '/api/gf/specials', spBody);
      expect(spReplay.status).toBe(200);
      expect(spReplay.body.id).toBe(gfExtSpecialId);

      const spFail = await api(ctx.app, clerk1, 'POST', '/api/gf/specials', makeSpecialBody({ okScreenshot: okShot('should-fail') }));
      expect(spFail.status).toBe(503);
      expect(spFail.body.error.code).toBe('BLOB_STORE_UNAVAILABLE');
      store.faults.unavailable = false;

      // 补登多文件（含与 oa/erp 同字节的 sharedPdf + 重复附件同批去重）
      const rBf = await api(ctx.app, clerk1, 'POST', `/api/gf/specials/${gfExtSpecialId}/backfill`, {
        note: '补登证据',
        files: [
          { purpose: 'need', fileName: 'need.pdf', mime: 'application/pdf', base64: sharedPdf.toString('base64') },
          { purpose: 'attachment', fileName: 'need-dup.pdf', mime: 'application/pdf', base64: sharedPdf.toString('base64') },
        ],
      });
      expect(rBf.status, JSON.stringify(rBf.body)).toBe(200);
      const bfRows = await ctx.sql<{ storage: string; hasContent: boolean; objectId: number }[]>`
      SELECT storage, content IS NOT NULL AS has_content, object_id FROM gf_files WHERE owner_id = ${gfExtSpecialId} AND purpose IN ('need', 'attachment')`;
      expect(bfRows).toHaveLength(2);
      expect(bfRows.every((r) => r.storage === 'external' && !r.hasContent)).toBe(true);
      expect(Number(bfRows[0]!.objectId)).toBe(Number(bfRows[1]!.objectId));

      // B4：三个安全域各有独立 blob_objects 行
      const allB4 = await ctx.sql<{ domain: string }[]>`SELECT domain FROM blob_objects WHERE sha256 = ${sharedPdfSha} ORDER BY domain`;
      expect(allB4.map((r) => r.domain)).toEqual(['erp', 'govflow', 'oa']);

      // 4. 关掉 govflow 开关后：先鉴权再读盘（删掉物理文件测试：无权人 403 且不记 blob_read_failed；有权人 500 BLOB_MISSING 且记审计）
      await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId, { domain: 'govflow' });
      const shotKey = blobKey('govflow', sha(shotBuf));
      const shotDiskPath = store.pathOf(shotKey);
      const savedShotBytes = await fsReadFile(shotDiskPath);
      await unlink(shotDiskPath);

      const beforeAudits = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'blob_read_failed' AND target_id = ${shotKey}`)[0]!.n;
      expect((await rawGet(`/api/gf/files/${gfExtShotFileId}`, clerk2)).statusCode).toBe(403);
      const afterUnauthAudits = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'blob_read_failed' AND target_id = ${shotKey}`)[0]!.n;
      expect(afterUnauthAudits).toBe(beforeAudits);

      const missingRes = await rawGet(`/api/gf/files/${gfExtShotFileId}`, clerk1);
      expect(missingRes.statusCode).toBe(500);
      expect(JSON.parse(missingRes.body).error.code).toBe('BLOB_MISSING');
      const afterAuthAudits = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'blob_read_failed' AND target_id = ${shotKey}`)[0]!.n;
      expect(afterAuthAudits).toBe(beforeAudits + 1);

      // 放回文件后正常下载（响应头 attachment + nosniff）
      await writeFile(shotDiskPath, savedShotBytes);
      const okDl = await rawGet(`/api/gf/files/${gfExtShotFileId}`, clerk1);
      expect(okDl.statusCode).toBe(200);
      expect(okDl.headers['x-content-type-options']).toBe('nosniff');
      expect(String(okDl.headers['content-disposition'])).toContain('attachment;');
      expect(okDl.rawPayload.equals(shotBuf)).toBe(true);

      // 5. yuzu_gf_files_guard 只追加守卫触发器：禁删、禁改业务列、禁伪造搬回字节
      await expect(ctx.sql`DELETE FROM gf_files WHERE id = ${gfDbFileId}`).rejects.toThrow(/禁止删除/);
      await expect(ctx.sql`UPDATE gf_files SET file_name = 'hack.png' WHERE id = ${gfDbFileId}`).rejects.toThrow(/禁止修改业务字段/);
      await expect(ctx.sql`UPDATE gf_files SET storage = 'db', object_id = NULL, content = ${Buffer.alloc(shotBuf.length, 0x22)} WHERE id = ${gfExtShotFileId}`).rejects.toThrow(
        /仅允许合法的存储位置搬运/,
      );
    });
    await step('通用搬运器（回填断点续传 / 保留旧列 / 搬回）、S3 清单、S4 分域回退窗口与 797 拒退→回滚→重升', async () => {
      // 1. 非 write 禁止回填
      await expect(backfillDomainBlobs(ctx.sql, store, 'oa', { staffId: ctx.ownerId })).rejects.toMatchObject({ code: 'BLOB_MODE_NOT_WRITE' });

      // 2. 分域开 write 并回填 oa / erp / govflow（支持 limit 断点续传，回填保留旧列 B13，搬完自动全量核对）
      for (const domain of ['oa', 'erp', 'govflow'] as const) {
        await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain });
        const r1 = await backfillDomainBlobs(ctx.sql, store, domain, { staffId: ctx.ownerId, limit: 1 });
        expect(r1.failed).toEqual([]);
        expect(r1.moved).toBeGreaterThanOrEqual(1);
        const r2 = await backfillDomainBlobs(ctx.sql, store, domain, { staffId: ctx.ownerId });
        expect(r2.failed).toEqual([]);
        expect(r2.remaining).toBe(0);
        expect(r2.verify?.problems).toEqual([]);
      }

      // 回填行旧列保留（B13）
      const [oaBackfilled] = await ctx.sql<{ storage: string; hasData: boolean }[]>`SELECT storage, data IS NOT NULL AS has_data FROM oa_attachments WHERE id = ${oaDbId}`;
      expect(oaBackfilled).toEqual({ storage: 'external', hasData: true });
      const [erpBackfilled] = await ctx.sql<{ storage: string; hasData: boolean }[]>`SELECT storage, data IS NOT NULL AS has_data FROM erp_files WHERE id = ${erpDbFileId}`;
      expect(erpBackfilled).toEqual({ storage: 'external', hasData: true });
      const [gfBackfilled] = await ctx.sql<{ storage: string; hasContent: boolean }[]>`SELECT storage, content IS NOT NULL AS has_content FROM gf_files WHERE id = ${gfDbFileId}`;
      expect(gfBackfilled).toEqual({ storage: 'external', hasContent: true });

      // blobSummary 统计与 S3 queryBlobManifestObjects 覆盖全部三域
      const sum = await blobSummary(ctx.sql, ctx.config);
      expect(sum.tables.oa.db).toBe(0);
      expect(sum.tables.oa.external).toBeGreaterThanOrEqual(3);
      expect(sum.tables.erp.db).toBe(0);
      expect(sum.tables.erp.external).toBeGreaterThanOrEqual(4);
      expect(sum.tables.govflow.db).toBe(0);
      expect(sum.tables.govflow.external).toBeGreaterThanOrEqual(4);

      const manifestObjs = await queryBlobManifestObjects(ctx.sql);
      const manifestDomains = new Set(manifestObjs.map((o) => o.domain));
      expect(manifestDomains.has('oa')).toBe(true);
      expect(manifestDomains.has('erp')).toBe(true);
      expect(manifestDomains.has('govflow')).toBe(true);

      // 3. S4 GC：业务引用全受保护；单独切 oa 开关只触发 oa 的 30 天回退窗口，不影响 erp 未引用对象
      await setBlobGcSettings(ctx.sql, store, { enabled: false, rollbackWindowDays: 30 }, ctx.ownerId);
      const unrefOa = Buffer.from('unref-oa-s6-test');
      const unrefErp = Buffer.from('unref-erp-s6-test');
      await store.put('oa', sha(unrefOa), unrefOa, unrefOa.length);
      await store.put('erp', sha(unrefErp), unrefErp, unrefErp.length);
      await ctx.sql`INSERT INTO blob_objects (domain, key, sha256, size_bytes) VALUES ('oa', ${blobKey('oa', sha(unrefOa))}, ${sha(unrefOa)}, ${unrefOa.length})`;
      await ctx.sql`INSERT INTO blob_objects (domain, key, sha256, size_bytes) VALUES ('erp', ${blobKey('erp', sha(unrefErp))}, ${sha(unrefErp)}, ${unrefErp.length})`;

      const future = new Date(Date.now() + 35 * 86400_000);
      // 模拟 35 天后单独切换 oa 域开关（此时 erp 已过 30 天窗口，oa 仍在窗口内）
      await ctx.sql`
      INSERT INTO audit_logs (staff_id, action, target_type, detail, created_at)
      VALUES (${ctx.ownerId}, 'settings_updated', 'settings', ${ctx.sql.json({ key: 'blob_offload', domain: 'oa', before: { mode: 'write' }, after: { mode: 'read' } })}, ${new Date(future.getTime() - 2 * 86400_000)})`;
      const gcReport = await runBlobGc(ctx.sql, store, { dryRun: true, now: future, staffId: ctx.ownerId });
      expect(gcReport.skipped.find((s) => s.key === blobKey('oa', sha(unrefOa)))?.reason).toBe('in_rollback_window');
      expect(gcReport.wouldQuarantine.some((w) => w.key === blobKey('erp', sha(unrefErp)))).toBe(true);
      expect(gcReport.skipped.find((s) => s.key === blobKey('erp', sharedPdfSha))?.reason).toBe('referenced');

      // 4. write 状态下禁止搬回
      await expect(pullBackDomainBlobs(ctx.sql, store, 'erp', { staffId: ctx.ownerId })).rejects.toMatchObject({ code: 'BLOB_MODE_IS_WRITE' });

      // 5. 仍有 external 行时，回滚脚本 797 拒绝执行
      const downSql = await fsReadFile(ROLLBACK_797, 'utf8');
      await expect(single.unsafe(downSql)).rejects.toThrow(/先 blob-pull-back/);
      await single`ROLLBACK`.catch(() => undefined);

      // 6. 切 read/off 后搬回：验证库内旧副本完好时不传 store（store=null）也能搬回
      await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId, { domain: 'oa' });
      const oaNoStore = await pullBackDomainBlobs(ctx.sql, null, 'oa', { staffId: ctx.ownerId });
      expect(oaNoStore.moved).toBeGreaterThanOrEqual(1); // oaDbId 原副本在库里，无卷直接搬回
      expect(oaNoStore.failed.some((f) => f.code === 'BLOB_STORE_UNAVAILABLE')).toBe(true); // 新写 data=NULL 的需挂卷

      // 挂卷补搬全部三域（erp / gf 的 trigger 会用 PG 内置 sha256() 复核搬回字节）
      const oaRest = await pullBackDomainBlobs(ctx.sql, store, 'oa', { staffId: ctx.ownerId });
      expect(oaRest.failed).toEqual([]);
      expect(oaRest.remaining).toBe(0);

      for (const domain of ['erp', 'govflow'] as const) {
        await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId, { domain });
        const pb = await pullBackDomainBlobs(ctx.sql, store, domain, { staffId: ctx.ownerId });
        expect(pb.failed).toEqual([]);
        expect(pb.remaining).toBe(0);
      }

      // 保留一个顶层 mode=read 验证 797 回滚只清 oa/erp/govflow，不动顶层 mode
      await setBlobOffloadMode(ctx.sql, store, 'read', ctx.ownerId);

      // 7. 全部搬回后先回滚 799 再执行 797 回滚脚本成功；旧列恢复 NOT NULL 与 yuzu_forbid_mutation()，数据完好
      await single.unsafe(await fsReadFile(ROLLBACK_799, 'utf8'));
      await single.unsafe(downSql);
      const leftCols = await ctx.sql<{ tableName: string; columnName: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('oa_attachments', 'erp_files', 'gf_files') AND column_name IN ('storage', 'object_id')`;
      expect(leftCols).toEqual([]);
      const [settingAfter] = await ctx.sql<{ value: { mode: string; domains?: unknown } }[]>`SELECT value FROM settings WHERE key = 'blob_offload'`;
      expect(settingAfter?.value).toEqual({ mode: 'read' });
      const [restoredPdf] = await ctx.sql<{ data: Buffer }[]>`SELECT data FROM erp_files WHERE id = ${erpExtFileId}`;
      expect(restoredPdf!.data.equals(sharedPdf)).toBe(true);
      await expect(ctx.sql`DELETE FROM erp_files WHERE id = ${erpExtFileId}`).rejects.toThrow();

      // 8. 重新升级 797 干净通过，接口照常可读
      await migrate(ctx.sql);
      const dlAfter = await rawGet(`/api/inventory/supplier-contract-files/${erpExtContractFileId}/download`, ctx.owner);
      expect(dlAfter.statusCode).toBe(200);
      expect(dlAfter.rawPayload.equals(sharedPdf)).toBe(true);
    });
  });
});
