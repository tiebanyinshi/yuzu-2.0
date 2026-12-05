// 附件存到库外 S7 · 清旧列守卫与按批清理（QM14，迁移 799，docs/BLOB_OFFLOAD.md 第 4.12 节、docs/BLOB_OFFLOAD_S3_S7.md 第 8 节）：
//   · 覆盖第 1 层触发器守卫：8 张单列 bytea 表严禁 INSERT storage='external' 且带字节；放行 B13 回填与 oa_attachments.bindAttachments；
//     6 张只追加表仍禁 DELETE/改业务列/换 object_id/改字节，仅放行 external → external 置空旧列与封口后 db → external 同步置空；
//   · 覆盖安全门禁：--dry-run 离线预览、非 write 拒绝、回退窗口拦截（含缩短至 3 天与 --skip-rollback-window 审计留痕）、
//     backed_up_at 未备份拦截、对象缺失/损坏/非 stored 保留旧副本、卷不可用中止、工资条密文库内外一致性核对；
//   · 覆盖全部 7 域 / 9 张表按批清理与断点续跑（--limit + --batch-size，每批 1 条审计），storage='db' 行与 oa_attachments.thumb / payroll iv+tag 绝不触碰；
//   · 覆盖清列后兼容读、training & design Range 206、工资条服务端解密、--validate 挂并核验 8 条 CHECK 约束与 blob_purge_seals（幂等）；
//   · 覆盖封口后守卫拦住非法写入、封口后 blob-pull-back 无损搬回与再 blob-backfill 同步置空、blob_gc 锁并发互斥、799 回滚与干净重升。

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile as fsReadFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PayrollBatchSummary, PayrollImportResult, PayslipTemplate } from '../src/shared/oa-payroll';
import { newTrainingUploadKey, TRAINING_CHUNK_BYTES } from '../src/shared/training';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import type { Actor } from '../src/server/lib/context';
import { blobKey, FsBlobStore, setBlobStoreForTest } from '../src/server/lib/blob-store';
import { buildWorkbook } from '../src/server/lib/xlsx';
import {
  BLOB_OFFLOAD_DOMAINS,
  blobSummary,
  externalNoDataConstraintName,
  hasExternalNoDataConstraint,
  isDomainPurgeSealed,
  setBlobOffloadMode,
  withBlobGcSharedLock,
} from '../src/server/modules/blobs';
import { runBlobGc, setBlobGcSettings } from '../src/server/modules/blob-gc';
import { backfillDomainBlobs, BYTEA_DOMAIN_SPECS, pullBackDomainBlobs } from '../src/server/modules/blob-moves';
import { purgeDomainDbCopies } from '../src/server/modules/blob-purge';
import { bindAttachments } from '../src/server/modules/oa/attachments';
import { readFile as readErpFile, storePdf } from '../src/server/modules/inventory/files';
import { okShot, setupPeople, yuan } from './govflow-helpers';
import { api, setup, TEST_DB, type TestContext } from './helpers';

const ROLLBACK_799 = new URL('../docs/rollback/799_blob_offload_purge_guards.down.sql', import.meta.url);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const fakePdf = (label: string) => Buffer.from(`%PDF-1.4\n% synthetic S7 ${label}\n${'z'.repeat(1024)}\n%%EOF\n`, 'latin1');

function syntheticPdf(n: number, seed: number): Buffer {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  b.write('%PDF-1.4\n', 0, 'latin1');
  return b;
}

const fakeJpeg = (seed: string) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00]), Buffer.from(seed, 'utf8'), Buffer.from([0xff, 0xd9])]);

function makePng(seed: string, width = 16, height = 16): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(13, 0);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), len, Buffer.from('IHDR', 'ascii'), ihdr, Buffer.alloc(4), Buffer.from(seed, 'utf8')]);
}

const mp4Box = (type: string, payload: Buffer) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + payload.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, payload]);
};

const makeMp4 = (seed: string) =>
  Buffer.concat([mp4Box('ftyp', Buffer.from('isom\0\0\0\0isommp41', 'latin1')), mp4Box('moov', Buffer.alloc(16, 3)), mp4Box('mdat', Buffer.from(`S7-video-${seed}-${'v'.repeat(4096)}`, 'utf8'))]);

let ctx: TestContext;
let single: Sql;
let dir: string;
let store: FsBlobStore;
let techKeepId: number;
let techPurgeId: number;
let techKeepPhotoId: number;
let techPurgePhotoId: number;
let stdTpl: PayslipTemplate;
let ownerActor: Actor;
let empDisplayName = '林岚';
const EMP_NO = 'S7-EMP-001';

// 跨用例保留的代表样本，验证清列前后读 / Range / 解密 / 搬回 / 再回填
let trainingMultiBytes: Buffer;
let trainingMultiFileId: number;
let trainingKeepSha: string;
let trainingPurgeSha: string;
let oaKeepId: number;
let oaPurge1Id: number;
let oaPurge2Id: number;
let oaPurge1Bytes: Buffer;
let oaThumbBytes: Buffer;
let erpKeepId: number;
let erpPurge1Id: number;
let erpPurge1Bytes: Buffer;
let gfKeepId: number;
let gfPurge1Id: number;
let gfPurge1Bytes: Buffer;
let payrollBatchKeepId: number;
let payrollBatchPurgeId: number;
let payrollFileKeepId: number;
let payrollFilePurgeId: number;
let payrollPurgeXlsx: Buffer;
let designKeepVerId: number;
let designPurgeVerId: number;
let designPurgeVid: Buffer;
let emenuKeepId: number;
let emenuPurgeId: number;
let studioKeepId: string;
let studioPurgeId: string;
let studioPurgePng: Buffer;

async function uploadTraining(bytes: Buffer, fileName: string): Promise<{ fileId: number; sha256: string }> {
  const folders = (await api(ctx.app, ctx.owner, 'GET', '/api/training/folders')).body as { folders: { id: number; kind: string }[] };
  const pub = folders.folders.find((f) => f.kind === 'public')!;
  const start = await api<{ uploadId: number; chunkCount: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads', {
    clientKey: newTrainingUploadKey(),
    fileName,
    mime: 'application/pdf',
    sizeBytes: bytes.length,
  });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  for (let seq = 0; seq < start.body.chunkCount; seq++) {
    const part = bytes.subarray(seq * TRAINING_CHUNK_BYTES, (seq + 1) * TRAINING_CHUNK_BYTES);
    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/uploads/${start.body.uploadId}/chunks/${seq}`, { data: part.toString('base64') });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  }
  const done = await api<{ fileId: number }>(ctx.app, ctx.owner, 'POST', `/api/admin/training/uploads/${start.body.uploadId}/complete`, {
    folderId: pub.id,
    fileId: null,
    title: '',
  });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return { fileId: done.body.fileId, sha256: sha(bytes) };
}

async function rawGet(url: string, cookie?: string, extraHeaders?: Record<string, string>) {
  return ctx.app.inject({
    method: 'GET',
    url,
    headers: { ...(cookie ? { cookie } : {}), ...extraHeaders },
  });
}

function makePayrollXlsx(netYuan: number, marker: string): Buffer {
  const header = ['工号', '姓名', '部门', ...stdTpl.fields.map((f) => f.label)];
  const row = [EMP_NO, empDisplayName, '前厅部', ...stdTpl.fields.map((f) => (f.kind === 'text' ? marker : f.net ? netYuan : 100))];
  return buildWorkbook([{ name: '工资表', widths: [], rows: [{ cells: header }, { cells: row }] }]);
}

const uploadDesign = (query: string, buf: Buffer, cookie = ctx.owner) =>
  ctx.app.inject({ method: 'POST', url: `/api/design/upload?${query}`, headers: { cookie, 'content-type': 'application/octet-stream' }, payload: buf });

async function markAllBackedUp() {
  await ctx.sql`UPDATE blob_objects SET backed_up_at = now() WHERE backed_up_at IS NULL`;
}

beforeAll(async () => {
  ctx = await setup();
  single = createSql(TEST_DB, { max: 1 });
  dir = await mkdtemp(join(tmpdir(), 'yuzu-s7-blobs-'));
  store = new FsBlobStore({ kind: 'sim', dir });
  setBlobStoreForTest(ctx.config, store);
  const [ownerRow] = await ctx.sql<{ username: string; displayName: string }[]>`SELECT username, display_name FROM staff WHERE id = ${ctx.ownerId}`;
  empDisplayName = ownerRow!.displayName;
  ownerActor = { id: ctx.ownerId, username: ownerRow!.username, displayName: empDisplayName, role: 'owner', duties: [], mustChangePassword: false };

  await ctx.sql`
    INSERT INTO staff_profiles (staff_id, emp_no, hire_date, status)
    VALUES (${ctx.ownerId}, ${EMP_NO}, '2026-01-01', 'active')
    ON CONFLICT (staff_id) DO UPDATE SET emp_no = EXCLUDED.emp_no, status = 'active'`;

  const tplRes = await api<PayslipTemplate[]>(ctx.app, ctx.owner, 'GET', '/api/oa/payroll/templates');
  expect(tplRes.status).toBe(200);
  stdTpl = tplRes.body.find((t) => t.name === '标准工资条')!;
  expect(stdTpl).toBeDefined();

  // 准备两位技师用于 technician_photos
  const [t1] = await ctx.sql<{ id: number }[]>`
    INSERT INTO technicians (store_id, tech_no, name, gender, grade)
    VALUES (1, 'S7T1', '技师甲', 'female', 'standard') RETURNING id`;
  const [t2] = await ctx.sql<{ id: number }[]>`
    INSERT INTO technicians (store_id, tech_no, name, gender, grade)
    VALUES (1, 'S7T2', '技师乙', 'female', 'standard') RETURNING id`;
  techKeepId = Number(t1!.id);
  techPurgeId = Number(t2!.id);
});

afterAll(async () => {
  setBlobStoreForTest(ctx.config, null);
  await single.end({ timeout: 5 });
  await ctx.close();
  await rm(dir, { recursive: true, force: true });
});

describe('QM14 S7 · 迁移 799 守卫与按批清理库内旧副本', () => {
  it('① 初始迁移干净且无未封口约束；第 1 层触发器拦截 8 张单列 bytea 表 INSERT external 带字节', async () => {
    expect(await migrate(ctx.sql)).toEqual([]);
    for (const d of BLOB_OFFLOAD_DOMAINS) {
      expect(await isDomainPurgeSealed(ctx.sql, d)).toBe(false);
    }
    for (const specs of Object.values(BYTEA_DOMAIN_SPECS)) {
      for (const s of specs) {
        expect(await hasExternalNoDataConstraint(ctx.sql, s.table)).toEqual({ exists: false, validated: false });
      }
    }

    // 建一个临时 blob_objects 行测试 8 张表的 INSERT external + 非空字节全部被 799 第 1 层触发器拦下
    const payload = makePng('s7-illegal-insert');
    const h = sha(payload);
    const [objOa] = await ctx.sql<{ id: number }[]>`
      INSERT INTO blob_objects (domain, key, sha256, size_bytes) VALUES ('oa', ${blobKey('oa', h)}, ${h}, ${payload.length}) RETURNING id`;
    const oid = Number(objOa!.id);

    await expect(ctx.sql`
      INSERT INTO oa_attachments (client_key, uploaded_by, file_name, mime, size_bytes, sha256, data, storage, object_id)
      VALUES (${randomUUID()}, ${ctx.ownerId}, 'bad.png', 'image/png', ${payload.length}, ${h}, ${payload}, 'external', ${oid})
    `).rejects.toThrow(/禁止同时保留 data 字节/);

    await expect(ctx.sql`
      INSERT INTO erp_files (scope, sha256, mime, size_bytes, data, created_by, storage, object_id)
      VALUES ('supplier_contract', ${h}, 'application/pdf', ${payload.length}, ${payload}, ${ctx.ownerId}, 'external', ${oid})
    `).rejects.toThrow(/禁止同时保留 data 字节/);

    await expect(ctx.sql`
      INSERT INTO gf_files (owner_type, owner_id, purpose, file_name, mime, size_bytes, sha256, content, uploaded_by, storage, object_id)
      VALUES ('special', 999999, 'ok_shot', 'bad.png', 'image/png', ${payload.length}, ${h}, ${payload}, ${ctx.ownerId}, 'external', ${oid})
    `).rejects.toThrow(/禁止同时保留 content 字节/);

    const tmpBatch = await api<PayrollBatchSummary>(ctx.app, ctx.owner, 'POST', '/api/oa/payroll/batches', {
      month: '2026-09',
      title: 'S7守卫临时批次',
      templateId: stdTpl.id,
    });
    expect(tmpBatch.status, JSON.stringify(tmpBatch.body)).toBe(201);
    await expect(ctx.sql`
      INSERT INTO oa_payroll_files (batch_id, file_name, size, sha256, key_id, iv, tag, ciphertext, row_count, uploaded_by, storage, object_id)
      VALUES (${tmpBatch.body.id}, 'bad.xlsx', ${payload.length}, ${h}, '0123456789abcdef', ${Buffer.alloc(12, 1)}, ${Buffer.alloc(16, 2)}, ${payload}, 1, ${ctx.ownerId}, 'external', ${oid})
    `).rejects.toThrow(/禁止同时保留 ciphertext 字节/);
    await ctx.sql`DELETE FROM oa_payslips WHERE batch_id = ${tmpBatch.body.id}`;
    await ctx.sql`DELETE FROM oa_payroll_batches WHERE id = ${tmpBatch.body.id}`;

    const [da] = await ctx.sql<{ id: number }[]>`
      INSERT INTO design_assets (kind, name, created_by) VALUES ('image', 'S7测试素材', ${ctx.ownerId}) RETURNING id`;
    await expect(ctx.sql`
      INSERT INTO design_asset_versions (asset_id, version_no, sha256, mime, size_bytes, data, created_by, storage, object_id)
      VALUES (${Number(da!.id)}, 1, ${h}, 'image/png', ${payload.length}, ${payload}, ${ctx.ownerId}, 'external', ${oid})
    `).rejects.toThrow(/禁止同时保留 data 字节/);
    await ctx.sql`DELETE FROM design_assets WHERE id = ${Number(da!.id)}`;

    await expect(ctx.sql`
      INSERT INTO emenu_images (sha256, mime, size_bytes, data, created_by, storage, object_id)
      VALUES (${h}, 'image/png', ${payload.length}, ${payload}, ${ctx.ownerId}, 'external', ${oid})
    `).rejects.toThrow(/禁止同时保留 data 字节/);

    await expect(ctx.sql`
      INSERT INTO studio_assets (id, mime, size_bytes, name, data, uploaded_by, storage, object_id)
      VALUES (${h}, 'image/png', ${payload.length}, 'bad', ${payload}, ${ctx.ownerId}, 'external', ${oid})
    `).rejects.toThrow(/禁止同时保留 data 字节/);

    await expect(ctx.sql`
      INSERT INTO technician_photos (store_id, sha256, mime, size_bytes, data, created_by, storage, object_id)
      VALUES (1, ${h}, 'image/png', ${payload.length}, ${payload}, ${ctx.ownerId}, 'external', ${oid})
    `).rejects.toThrow(/禁止同时保留 data 字节/);

    await ctx.sql`DELETE FROM blob_objects WHERE id = ${oid}`;
  });

  it('② 7 域 9 表均写入 db 样本并部分回填（保留 B13 旧副本与未回填 db 行），验证 oa bindAttachments 照常工作', async () => {
    // 1) training：1 份保留在 db，1 份跨 2 块（4 MB + 333 B）用于回填后清列与 Range 206 验证
    const tKeep = await uploadTraining(syntheticPdf(2048, 71), 's7-keep.pdf');
    trainingKeepSha = tKeep.sha256;
    trainingMultiBytes = syntheticPdf(TRAINING_CHUNK_BYTES + 333, 72);
    const tPurge = await uploadTraining(trainingMultiBytes, 's7-purge-multi.pdf');
    trainingMultiFileId = tPurge.fileId;
    trainingPurgeSha = tPurge.sha256;
    // 确保按 sha256 排序知道哪个先被 limit=1 回填：直接都先回填再把 tKeep 搬回，精确留 1 个 db + 1 个 external(带旧块)
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'training' });
    expect((await backfillDomainBlobs(ctx.sql, store, 'training', { staffId: ctx.ownerId })).failed).toEqual([]);
    await ctx.sql`UPDATE training_blobs SET storage = 'db', object_id = NULL WHERE sha256 = ${trainingKeepSha}`;

    // 2) oa：3 份在 db（含 JPEG 缩略图），回填其中 2 份（oaPurge1/2），保留 oaKeep 在 db
    oaThumbBytes = fakeJpeg('s7-oa-thumb');
    oaPurge1Bytes = fakeJpeg('s7-oa-purge-1');
    const rOa1 = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/oa/attachments', {
      clientKey: randomUUID(),
      fileName: 'p1.jpg',
      mime: 'image/jpeg',
      data: oaPurge1Bytes.toString('base64'),
      thumb: oaThumbBytes.toString('base64'),
    });
    const rOa2 = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/oa/attachments', {
      clientKey: randomUUID(),
      fileName: 'p2.jpg',
      mime: 'image/jpeg',
      data: fakeJpeg('s7-oa-purge-2').toString('base64'),
      thumb: oaThumbBytes.toString('base64'),
    });
    const rOa3 = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/oa/attachments', {
      clientKey: randomUUID(),
      fileName: 'keep.png',
      mime: 'image/png',
      data: makePng('s7-oa-keep', 24, 24).toString('base64'),
    });
    expect([rOa1.status, rOa2.status, rOa3.status]).toEqual([201, 201, 201]);
    oaPurge1Id = rOa1.body.id;
    oaPurge2Id = rOa2.body.id;
    oaKeepId = rOa3.body.id;
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'oa' });
    const bfOa = await backfillDomainBlobs(ctx.sql, store, 'oa', { staffId: ctx.ownerId, limit: 2 });
    expect(bfOa).toMatchObject({ moved: 2, failed: [], remaining: 1 });
    // 回填后、清列前绑定业务单据（UPDATE ref_type/ref_id/bound_at）必须正常通过第 1 层守卫
    await ctx.sql.begin(async (tx) => {
      await bindAttachments(tx, [oaPurge1Id], ownerActor, { type: 'sseven_test', id: 1001 });
    });

    // 3) erp：2 份 PDF，回填 1 份，保留 1 份 db
    erpPurge1Bytes = fakePdf('erp-purge-1');
    const e1 = await storePdf(ctx.sql, ctx.config, 'supplier_contract', erpPurge1Bytes.toString('base64'), ownerActor);
    const e2 = await storePdf(ctx.sql, ctx.config, 'supplier_contract', fakePdf('erp-keep').toString('base64'), ownerActor);
    erpPurge1Id = e1.id;
    erpKeepId = e2.id;
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'erp' });
    expect((await backfillDomainBlobs(ctx.sql, store, 'erp', { staffId: ctx.ownerId, limit: 1 })).moved).toBe(1);
    // 封口前禁止 db → external 直接置空 data（保护 B13 双读期）
    const [erpObj] = await ctx.sql<{ id: number }[]>`SELECT id FROM blob_objects WHERE domain = 'erp' LIMIT 1`;
    await expect(ctx.sql`UPDATE erp_files SET storage = 'external', object_id = ${Number(erpObj!.id)}, data = NULL WHERE id = ${erpKeepId}`).rejects.toThrow(/仅允许合法的存储位置搬运/);

    // 4) govflow：2 份截图，回填 1 份，保留 1 份 db
    const people = await setupPeople(ctx);
    const clerkCookie = people.cookies.gf_clerk!;
    const makeSpecial = (title: string, seed: string, amt: number) => ({
      clientKey: randomUUID(),
      title,
      amountCents: yuan(amt),
      reason: 'S7测试',
      confirmerIds: [people.ids.gf_cfo!, people.ids.gf_ceo!],
      confirmedAt: new Date(Date.now() - 60_000).toISOString(),
      okScreenshot: okShot(seed),
    });
    const gf1 = await api<{ id: number; files: { id: number }[] }>(ctx.app, clerkCookie, 'POST', '/api/gf/specials', makeSpecial('S7清理样本', 's7-gf-purge', 100));
    const gf2 = await api<{ id: number; files: { id: number }[] }>(ctx.app, clerkCookie, 'POST', '/api/gf/specials', makeSpecial('S7保留样本', 's7-gf-keep', 200));
    expect(gf1.status, JSON.stringify(gf1.body)).toBe(200);
    expect(gf2.status, JSON.stringify(gf2.body)).toBe(200);
    gfPurge1Id = gf1.body.files[0]!.id;
    gfKeepId = gf2.body.files[0]!.id;
    const [gfRaw] = await ctx.sql<{ content: Buffer }[]>`SELECT content FROM gf_files WHERE id = ${gfPurge1Id}`;
    gfPurge1Bytes = gfRaw!.content;
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'govflow' });
    expect((await backfillDomainBlobs(ctx.sql, store, 'govflow', { staffId: ctx.ownerId, limit: 1 })).moved).toBe(1);

    // 5) payroll：2 份工资表密文，回填 1 份，保留 1 份 db
    const b1 = await api<PayrollBatchSummary>(ctx.app, ctx.owner, 'POST', '/api/oa/payroll/batches', {
      month: '2026-10',
      title: 'S7清理工资表',
      templateId: stdTpl.id,
    });
    const b2 = await api<PayrollBatchSummary>(ctx.app, ctx.owner, 'POST', '/api/oa/payroll/batches', {
      month: '2026-11',
      title: 'S7保留工资表',
      templateId: stdTpl.id,
    });
    expect([b1.status, b2.status]).toEqual([201, 201]);
    payrollBatchPurgeId = b1.body.id;
    payrollBatchKeepId = b2.body.id;
    payrollPurgeXlsx = makePayrollXlsx(8800, 'S7-SECRET-TOKEN');
    const imp1 = await api<PayrollImportResult>(ctx.app, ctx.owner, 'POST', `/api/oa/payroll/batches/${payrollBatchPurgeId}/import`, {
      fileName: 's7-purge.xlsx',
      xlsxBase64: payrollPurgeXlsx.toString('base64'),
    });
    const imp2 = await api<PayrollImportResult>(ctx.app, ctx.owner, 'POST', `/api/oa/payroll/batches/${payrollBatchKeepId}/import`, {
      fileName: 's7-keep.xlsx',
      xlsxBase64: makePayrollXlsx(9200, 'S7-KEEP').toString('base64'),
    });
    expect([imp1.status, imp2.status], JSON.stringify([imp1.body, imp2.body])).toEqual([200, 200]);
    payrollFilePurgeId = imp1.body.fileId;
    payrollFileKeepId = imp2.body.fileId;
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'payroll' });
    expect((await backfillDomainBlobs(ctx.sql, store, 'payroll', { staffId: ctx.ownerId, limit: 1 })).moved).toBe(1);

    // 6) design：2 份（1 视频用于 Range 206 验证回填，1 图片保留 db）
    designPurgeVid = makeMp4('s7-design-vid');
    const d1 = await uploadDesign('kind=video&name=S7清理视频', designPurgeVid);
    const d2 = await uploadDesign('kind=image&name=S7保留图片', makePng('s7-design-keep'));
    expect([d1.statusCode, d2.statusCode], `${d1.body} / ${d2.body}`).toEqual([201, 201]);
    designPurgeVerId = (d1.json() as { versions: { id: number }[] }).versions[0]!.id;
    designKeepVerId = (d2.json() as { versions: { id: number }[] }).versions[0]!.id;
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'design' });
    expect((await backfillDomainBlobs(ctx.sql, store, 'design', { staffId: ctx.ownerId, limit: 1 })).moved).toBe(1);

    // 7) media（3 张表各 2 份：1 份回填，1 份保留 db）
    const em1 = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', {
      mime: 'image/png',
      data: makePng('s7-em-purge').toString('base64'),
    });
    const em2 = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', {
      mime: 'image/png',
      data: makePng('s7-em-keep').toString('base64'),
    });
    studioPurgePng = makePng('s7-st-purge');
    const st1 = await api<{ id: string }>(ctx.app, ctx.owner, 'POST', '/api/studio/assets', { name: 'S7清理', data: studioPurgePng.toString('base64') });
    const st2 = await api<{ id: string }>(ctx.app, ctx.owner, 'POST', '/api/studio/assets', { name: 'S7保留', data: makePng('s7-st-keep').toString('base64') });
    const tp1 = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${techPurgeId}/photo`, {
      version: 0,
      mime: 'image/png',
      data: makePng('s7-tp-purge').toString('base64'),
    });
    const tp2 = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${techKeepId}/photo`, {
      version: 0,
      mime: 'image/png',
      data: makePng('s7-tp-keep').toString('base64'),
    });
    expect([em1.status, em2.status, st1.status, st2.status, tp1.status, tp2.status]).toEqual([201, 201, 200, 200, 200, 200]);
    emenuPurgeId = em1.body.id;
    emenuKeepId = em2.body.id;
    studioPurgeId = st1.body.id;
    studioKeepId = st2.body.id;
    const [tpRows] = [await ctx.sql<{ id: number; sha256: string }[]>`SELECT id, sha256 FROM technician_photos ORDER BY id`];
    techPurgePhotoId = Number(tpRows[0]!.id);
    techKeepPhotoId = Number(tpRows[1]!.id);
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'media' });
    expect((await backfillDomainBlobs(ctx.sql, store, 'media', { staffId: ctx.ownerId })).failed).toEqual([]);
    // 精确把三张表的 keep 行改回 db（保留旧副本原样）
    await ctx.sql`UPDATE emenu_images SET storage = 'db', object_id = NULL WHERE id = ${emenuKeepId}`;
    await ctx.sql`UPDATE studio_assets SET storage = 'db', object_id = NULL WHERE id = ${studioKeepId}`;
    await ctx.sql`UPDATE technician_photos SET storage = 'db', object_id = NULL WHERE id = ${techKeepPhotoId}`;

    // blobSummary 应准确统计待清旧副本份数与字节数
    const sum = await blobSummary(ctx.sql, ctx.config);
    expect(sum.training.externalWithDbCopy).toBe(1);
    expect(Number(sum.training.externalDbCopyBytes)).toBe(trainingMultiBytes.length);
    expect(sum.tables.oa.externalWithDbCopy).toBe(2);
    expect(sum.purgeSeals).toEqual([]);
  });

  it('③ 安全门禁：dry-run、非 write 拒绝、回退窗口（含缩短至 3 天与跳过标记）、backed_up_at、损坏/缺失/隔离与卷不可用保护', async () => {
    // 1. 非 write 模式下 dry-run 照常预览且不写审计；真实清理被拒 BLOB_MODE_NOT_WRITE
    await setBlobOffloadMode(ctx.sql, store, 'read', ctx.ownerId, { domain: 'oa' });
    const dryOff = await purgeDomainDbCopies(ctx.sql, null, 'oa', { staffId: ctx.ownerId, dryRun: true });
    expect(dryOff.dryRun).toBe(true);
    expect(dryOff.remaining).toBe(2);
    expect(dryOff.dbUntouched).toBe(1);
    expect(dryOff.wouldPurge).toBe(0); // 尚未 backed_up_at
    expect(dryOff.failed.map((f) => f.code)).toEqual(['BLOB_NOT_BACKED_UP', 'BLOB_NOT_BACKED_UP']);
    expect(dryOff.rollbackBlockedUntil).not.toBeNull();
    await expect(purgeDomainDbCopies(ctx.sql, store, 'oa', { staffId: ctx.ownerId, skipRollbackWindow: true })).rejects.toMatchObject({ code: 'BLOB_MODE_NOT_WRITE' });
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'oa' });

    // 2. 默认 30 天回退窗口拦截；缩短为 3 天后，第 2 天仍拦，第 4 天放行
    await expect(purgeDomainDbCopies(ctx.sql, store, 'oa', { staffId: ctx.ownerId })).rejects.toMatchObject({ code: 'BLOB_IN_ROLLBACK_WINDOW' });
    await setBlobGcSettings(ctx.sql, store, { rollbackWindowDays: 3 }, ctx.ownerId);
    const day2 = new Date(Date.now() + 2 * 86400_000);
    const day4 = new Date(Date.now() + 4 * 86400_000);
    await expect(purgeDomainDbCopies(ctx.sql, store, 'oa', { staffId: ctx.ownerId, now: day2 })).rejects.toMatchObject({ code: 'BLOB_IN_ROLLBACK_WINDOW' });

    // 3. 第 4 天过了回退窗口，但 backed_up_at 为空 → 默认跳过并保留库内旧副本
    const unbacked = await purgeDomainDbCopies(ctx.sql, store, 'oa', { staffId: ctx.ownerId, now: day4 });
    expect(unbacked.purged).toBe(0);
    expect(unbacked.remaining).toBe(2);
    expect(unbacked.failed.every((f) => f.code === 'BLOB_NOT_BACKED_UP')).toBe(true);

    // 标为已进备份目标
    await markAllBackedUp();

    // 4. dry-run（requireBackedUp 默认 true）现在预览 2 份可清
    const dryOk = await purgeDomainDbCopies(ctx.sql, null, 'oa', { staffId: ctx.ownerId, dryRun: true, now: day4 });
    expect(dryOk.wouldPurge).toBe(2);
    expect(dryOk.wouldClearBytes).toBeGreaterThan(oaPurge1Bytes.length);
    expect(dryOk.failed).toEqual([]);

    // 5. 未配置 store 或卷不可用 → 拒绝
    await expect(purgeDomainDbCopies(ctx.sql, null, 'oa', { staffId: ctx.ownerId, now: day4 })).rejects.toMatchObject({ code: 'BLOB_STORE_NOT_CONFIGURED' });
    store.faults.unavailable = true;
    await expect(purgeDomainDbCopies(ctx.sql, store, 'oa', { staffId: ctx.ownerId, now: day4 })).rejects.toMatchObject({ code: 'BLOB_STORE_UNAVAILABLE' });
    delete store.faults.unavailable;

    // 6. 损坏 oaPurge1 的库外文件 → oaPurge1 跳过（BLOB_CORRUPT）且库内 data 完好，oaPurge2 正常清理，--validate 拒封口
    const oaKey1 = blobKey('oa', sha(oaPurge1Bytes));
    const oaPath1 = store.pathOf(oaKey1);
    const tampered = Buffer.from(oaPurge1Bytes);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    await writeFile(oaPath1, tampered);

    const partial = await purgeDomainDbCopies(ctx.sql, store, 'oa', {
      staffId: ctx.ownerId,
      skipRollbackWindow: true,
      validate: true,
    });
    expect(partial.purged).toBe(1);
    expect(partial.failed).toEqual([{ ref: `oa_attachments#${oaPurge1Id}`, code: 'BLOB_CORRUPT' }]);
    expect(partial.remaining).toBe(1);
    expect(partial.dbUntouched).toBe(1);
    expect(partial.validated).toBe(false);

    // 验证跳过窗口留痕在审计 detail 中
    const [oaAudit] = await ctx.sql<{ detail: { skippedRollbackWindow: boolean; batchRows: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'blob_db_copies_purged' AND target_id = 'oa/oa_attachments' ORDER BY id DESC LIMIT 1`;
    expect(oaAudit?.detail).toMatchObject({ skippedRollbackWindow: true, batchRows: 1 });

    // 验证 oaPurge1 旧副本仍完好，oaPurge2 已清 data 但 thumb 仍保留，oaKeep 原样在 db
    const oaStates = await ctx.sql<{ id: number; storage: string; hasData: boolean; hasThumb: boolean }[]>`
      SELECT id, storage, data IS NOT NULL AS has_data, thumb IS NOT NULL AS has_thumb
      FROM oa_attachments WHERE id IN (${oaPurge1Id}, ${oaPurge2Id}, ${oaKeepId}) ORDER BY id`;
    expect(oaStates).toEqual([
      { id: oaPurge1Id, storage: 'external', hasData: true, hasThumb: true },
      { id: oaPurge2Id, storage: 'external', hasData: false, hasThumb: true },
      { id: oaKeepId, storage: 'db', hasData: true, hasThumb: false },
    ]);

    // 7. 删掉 oaPurge1 文件 → BLOB_MISSING 同样保留；恢复后把 blob_objects.status 改成 quarantined → BLOB_OBJECT_NOT_STORED 同样保留
    await unlink(oaPath1);
    const missRes = await purgeDomainDbCopies(ctx.sql, store, 'oa', { staffId: ctx.ownerId, now: day4 });
    expect(missRes.failed).toEqual([{ ref: `oa_attachments#${oaPurge1Id}`, code: 'BLOB_MISSING' }]);
    await writeFile(oaPath1, oaPurge1Bytes);
    await ctx.sql`UPDATE blob_objects SET status = 'quarantined' WHERE key = ${oaKey1}`;
    const qRes = await purgeDomainDbCopies(ctx.sql, store, 'oa', { staffId: ctx.ownerId, now: day4 });
    expect(qRes.failed).toEqual([{ ref: `oa_attachments#${oaPurge1Id}`, code: 'BLOB_OBJECT_NOT_STORED' }]);
    await ctx.sql`UPDATE blob_objects SET status = 'stored' WHERE key = ${oaKey1}`;

    // 8. 恢复完好后验证 oa_attachments 已清行不能被反向写入字节
    await expect(ctx.sql`UPDATE oa_attachments SET data = ${oaPurge1Bytes} WHERE id = ${oaPurge2Id}`).rejects.toThrow(/禁止新写、回填或篡改 data 字节/);
    // 但已清行的 bindAttachments（不改 data）仍正常通过
    await ctx.sql.begin(async (tx) => {
      await bindAttachments(tx, [oaPurge2Id], ownerActor, { type: 'sseven_test', id: 1002 });
    });

    // 9. payroll 密文库内外不一致时拒绝清理（还原后再清）
    const [pfOrig] = await ctx.sql<{ ciphertext: Buffer; objectId: number }[]>`SELECT ciphertext, object_id FROM oa_payroll_files WHERE id = ${payrollFilePurgeId}`;
    const badCipher = Buffer.from(pfOrig!.ciphertext);
    badCipher[0] = badCipher[0]! ^ 0xff;
    // 先验证第 1 层触发器本身也挡住了直接篡改 external 行 ciphertext
    await expect(ctx.sql`UPDATE oa_payroll_files SET ciphertext = ${badCipher} WHERE id = ${payrollFilePurgeId}`).rejects.toThrow(/禁止新写、回填或篡改 ciphertext 字节/);
    // 模拟库外对象文件被改坏
    const [pfObj] = await ctx.sql<{ key: string }[]>`SELECT key FROM blob_objects WHERE id = ${pfOrig!.objectId}`;
    const pfDisk = store.pathOf(pfObj!.key);
    await writeFile(pfDisk, badCipher);
    const badPfRes = await purgeDomainDbCopies(ctx.sql, store, 'payroll', { staffId: ctx.ownerId, now: day4 });
    expect(badPfRes.purged).toBe(0);
    expect(badPfRes.failed).toEqual([{ ref: `oa_payroll_files#${payrollFilePurgeId}`, code: 'BLOB_CORRUPT' }]);
    await writeFile(pfDisk, pfOrig!.ciphertext);
  });

  it('④ 全 7 域 9 表按批断点清理、每批记审计、--validate 封口核验（幂等），db 行零触碰且读 / Range / 解密照旧', async () => {
    const afterWindow = new Date(Date.now() + 10 * 86400_000);

    // 1. media 跨 3 张表按 limit=1, batchSize=1 断点续跑，共 3 批 3 条审计；前 2 次 --validate 拒封口，第 3 次成功
    const m1 = await purgeDomainDbCopies(ctx.sql, store, 'media', { staffId: ctx.ownerId, limit: 1, batchSize: 1, validate: true, now: afterWindow });
    expect(m1).toMatchObject({ purged: 1, batches: 1, remaining: 2, dbUntouched: 3, validated: false });
    const m2 = await purgeDomainDbCopies(ctx.sql, store, 'media', { staffId: ctx.ownerId, limit: 1, batchSize: 1, validate: true, now: afterWindow });
    expect(m2).toMatchObject({ purged: 1, batches: 1, remaining: 1, dbUntouched: 3, validated: false });
    const m3 = await purgeDomainDbCopies(ctx.sql, store, 'media', {
      staffId: ctx.ownerId,
      batchSize: 1,
      validate: true,
      note: 'S7-media-window',
      now: afterWindow,
    });
    expect(m3).toMatchObject({ purged: 1, batches: 1, remaining: 0, dbUntouched: 3, validated: true, alreadySealed: false });

    const [mediaAudits] = await ctx.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_logs WHERE action = 'blob_db_copies_purged' AND detail->>'domain' = 'media'`;
    expect(mediaAudits!.n).toBe(3);

    // 幂等重跑 --validate
    const mIdem = await purgeDomainDbCopies(ctx.sql, store, 'media', { staffId: ctx.ownerId, validate: true, now: afterWindow });
    expect(mIdem).toMatchObject({ purged: 0, remaining: 0, validated: true, alreadySealed: true });

    // 2. 清理并封口其余 6 个域
    for (const domain of ['training', 'oa', 'erp', 'govflow', 'payroll', 'design'] as const) {
      const r = await purgeDomainDbCopies(ctx.sql, store, domain, {
        staffId: ctx.ownerId,
        batchSize: 2,
        validate: true,
        note: `S7-${domain}`,
        now: afterWindow,
      });
      expect(r.failed, `${domain} failed: ${JSON.stringify(r.failed)}`).toEqual([]);
      expect(r.unavailable).toBeNull();
      expect(r.remaining).toBe(0);
      expect(r.dbUntouched).toBeGreaterThanOrEqual(1);
      expect(r.validated).toBe(true);
      expect(r.alreadySealed).toBe(false);
      if (domain === 'training') {
        expect(r.purged).toBe(1);
        expect(r.deletedChunks).toBe(2);
        expect(r.clearedBytes).toBe(trainingMultiBytes.length);
      }
    }

    // 3. 验证全部 7 域已登记 blob_purge_seals，全部 8 张单列 bytea 表 CHECK 约束已 VALIDATE
    for (const d of BLOB_OFFLOAD_DOMAINS) {
      expect(await isDomainPurgeSealed(ctx.sql, d)).toBe(true);
    }
    for (const specs of Object.values(BYTEA_DOMAIN_SPECS)) {
      for (const s of specs) {
        expect(await hasExternalNoDataConstraint(ctx.sql, s.table), s.table).toEqual({ exists: true, validated: true });
      }
    }

    // 4. 验证 storage='db' 的行全部完好，storage='external' 的行库内旧副本全部为空
    const [trKeepChunks] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_blob_chunks WHERE sha256 = ${trainingKeepSha}`;
    const [trPurgeChunks] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_blob_chunks WHERE sha256 = ${trainingPurgeSha}`;
    expect(trKeepChunks!.n).toBe(1);
    expect(trPurgeChunks!.n).toBe(0);

    const [pfPurged] = await ctx.sql<{ hasCipher: boolean; hasIv: boolean; hasTag: boolean }[]>`
      SELECT ciphertext IS NOT NULL AS has_cipher, iv IS NOT NULL AS has_iv, tag IS NOT NULL AS has_tag
      FROM oa_payroll_files WHERE id = ${payrollFilePurgeId}`;
    expect(pfPurged).toEqual({ hasCipher: false, hasIv: true, hasTag: true });
    const [pfKept] = await ctx.sql<{ hasCipher: boolean }[]>`SELECT ciphertext IS NOT NULL AS has_cipher FROM oa_payroll_files WHERE id = ${payrollFileKeepId}`;
    expect(pfKept).toEqual({ hasCipher: true });

    // 5. 清列后兼容读、Range 206、工资条服务端解密全部照旧
    const trFull = await rawGet(`/api/training/files/${trainingMultiFileId}/content`, ctx.owner);
    expect(trFull.statusCode).toBe(200);
    expect(sha(trFull.rawPayload)).toBe(trainingPurgeSha);
    const trRange = await rawGet(`/api/training/files/${trainingMultiFileId}/content`, ctx.owner, {
      range: `bytes=${TRAINING_CHUNK_BYTES - 5}-${TRAINING_CHUNK_BYTES + 10}`,
    });
    expect(trRange.statusCode).toBe(206);
    expect(trRange.rawPayload.equals(trainingMultiBytes.subarray(TRAINING_CHUNK_BYTES - 5, TRAINING_CHUNK_BYTES + 11))).toBe(true);

    const oaDl = await rawGet(`/api/oa/attachments/${oaPurge1Id}`, ctx.owner);
    expect(oaDl.statusCode).toBe(200);
    expect(oaDl.rawPayload.equals(oaPurge1Bytes)).toBe(true);
    const oaThumbDl = await rawGet(`/api/oa/attachments/${oaPurge1Id}/thumb`, ctx.owner);
    expect(oaThumbDl.statusCode).toBe(200);
    expect(oaThumbDl.rawPayload.equals(oaThumbBytes)).toBe(true);

    const erpDl = await readErpFile(ctx.sql, ctx.config, erpPurge1Id, 'supplier_contract', { staffId: ctx.ownerId, via: 's7.test' });
    expect(erpDl?.data.equals(erpPurge1Bytes)).toBe(true);

    const gfDl = await rawGet(`/api/gf/files/${gfPurge1Id}`, ctx.owner);
    expect(gfDl.statusCode).toBe(200);
    expect(gfDl.rawPayload.equals(gfPurge1Bytes)).toBe(true);

    const pfDl = await rawGet(`/api/oa/payroll/batches/${payrollBatchPurgeId}/files/${payrollFilePurgeId}`, ctx.owner);
    expect(pfDl.statusCode).toBe(200);
    expect(pfDl.rawPayload.equals(payrollPurgeXlsx)).toBe(true);

    const desFull = await rawGet(`/api/design/files/${designPurgeVerId}`, ctx.owner);
    expect(desFull.statusCode).toBe(200);
    expect(desFull.rawPayload.equals(designPurgeVid)).toBe(true);
    // 挂到官网槽位并核对公开路由 Range 206 在清列后照常工作
    const asg = await api(ctx.app, ctx.owner, 'POST', '/api/design/slots/website.hero.video/assign', {
      versionId: designPurgeVerId,
      fromVersionId: null,
      opKey: randomUUID(),
      reason: 'S7 Range 206 验证',
    });
    expect(asg.status, JSON.stringify(asg.body)).toBe(200);
    const desRange = await rawGet('/api/public/website/hero-video', undefined, { range: 'bytes=12-63' });
    expect(desRange.statusCode).toBe(206);
    expect(desRange.rawPayload.equals(designPurgeVid.subarray(12, 64))).toBe(true);

    const stDl = await rawGet(`/api/studio/assets/${studioPurgeId}`, ctx.owner);
    expect(stDl.statusCode).toBe(200);
    expect(stDl.rawPayload.equals(studioPurgePng)).toBe(true);

    const sum = await blobSummary(ctx.sql, ctx.config);
    expect(sum.purgeSeals).toHaveLength(7);
    expect(sum.training.externalWithDbCopy).toBe(0);
    expect(sum.tables.oa.externalWithDbCopy).toBe(0);
    expect(sum.tables.emenu.externalWithDbCopy).toBe(0);
    expect(sum.tables.studio.externalWithDbCopy).toBe(0);
    expect(sum.tables.technicianPhotos.externalWithDbCopy).toBe(0);
  });

  it('⑤ 封口后守卫拦住违规写入；blob-pull-back 无损搬回与再 blob-backfill 同步置空；GC 锁互斥；799 回滚与干净重升', async () => {
    // 1. 封口后：单列 bytea 表 CHECK 约束拦住 db → external 保留非空字节
    const [oaObj] = await ctx.sql<{ id: number }[]>`SELECT id FROM blob_objects WHERE domain = 'oa' LIMIT 1`;
    await expect(ctx.sql`UPDATE oa_attachments SET storage = 'external', object_id = ${Number(oaObj!.id)} WHERE id = ${oaKeepId}`).rejects.toThrow(
      new RegExp(externalNoDataConstraintName('oa_attachments')),
    );
    // 只追加表同样仍禁删、禁换 object_id、禁回写 data
    await expect(ctx.sql`DELETE FROM erp_files WHERE id = ${erpPurge1Id}`).rejects.toThrow(/禁止删除/);
    await expect(ctx.sql`UPDATE erp_files SET data = ${erpPurge1Bytes} WHERE id = ${erpPurge1Id}`).rejects.toThrow(/仅允许合法的存储位置搬运/);

    // 2. 封口后：training 触发器拦住往 external 行插块，以及带块切 external
    await expect(ctx.sql`INSERT INTO training_blob_chunks (sha256, seq, data) VALUES (${trainingPurgeSha}, 0, ${Buffer.from('bad')})`).rejects.toThrow(/已完成 S7 封口/);
    const [trObj] = await ctx.sql<{ id: number }[]>`SELECT id FROM blob_objects WHERE domain = 'training' AND sha256 = ${trainingPurgeSha}`;
    await expect(ctx.sql`UPDATE training_blobs SET storage = 'external', object_id = ${Number(trObj!.id)} WHERE sha256 = ${trainingKeepSha}`).rejects.toThrow(/已完成 S7 封口/);

    // 3. 封口后 blob-pull-back（切 off 后从库外无损拷回库内）+ 再 blob-backfill（切 write 后同步清旧副本，满足封口约束）
    //    单独核对 training 封口后搬回：仅调 1 次 store.get（事务外 pg_temp 暂存，零二次读盘），且结束后临时表已清理
    await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId, { domain: 'training' });
    const origGet = store.get.bind(store);
    let trainingGetCalls = 0;
    const countedStore = Object.assign(Object.create(Object.getPrototypeOf(store) as object), store, {
      async get(key: string, size?: number) {
        trainingGetCalls++;
        return origGet(key, size);
      },
    }) as FsBlobStore;
    const trPb = await pullBackDomainBlobs(ctx.sql, countedStore, 'training', { staffId: ctx.ownerId });
    expect(trPb.failed).toEqual([]);
    expect(trPb.remaining).toBe(0);
    expect(trPb.moved).toBe(1);
    expect(trainingGetCalls).toBe(1);
    const [tmpLeft] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_class WHERE relname = '_yuzu_training_pullback_stage'`;
    expect(tmpLeft!.n).toBe(0);

    for (const domain of ['oa', 'erp', 'payroll', 'media'] as const) {
      await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId, { domain });
      const pb = await pullBackDomainBlobs(ctx.sql, store, domain, { staffId: ctx.ownerId });
      expect(pb.failed, `${domain} pullBack failed: ${JSON.stringify(pb.failed)}`).toEqual([]);
      expect(pb.remaining).toBe(0);
      expect(pb.moved).toBeGreaterThanOrEqual(1);
    }

    // 搬回后不挂卷也能读（以 training、erp、payroll 为代表）
    const trAfterPb = await rawGet(`/api/training/files/${trainingMultiFileId}/content`, ctx.owner);
    expect(trAfterPb.statusCode).toBe(200);
    expect(sha(trAfterPb.rawPayload)).toBe(trainingPurgeSha);
    expect((await readErpFile(ctx.sql, ctx.config, erpPurge1Id, 'supplier_contract', { staffId: ctx.ownerId, via: 's7.pb' }))?.data.equals(erpPurge1Bytes)).toBe(true);
    const pfAfterPb = await rawGet(`/api/oa/payroll/batches/${payrollBatchPurgeId}/files/${payrollFilePurgeId}`, ctx.owner);
    expect(pfAfterPb.statusCode).toBe(200);
    expect(pfAfterPb.rawPayload.equals(payrollPurgeXlsx)).toBe(true);

    // 封口状态下再切 write 并 blob-backfill：自动同步置空旧副本（包含原本未回填的 keep 行），审计带 purgedDbCopy: true
    for (const domain of ['training', 'oa', 'erp', 'payroll', 'media'] as const) {
      await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain });
      const reBf = await backfillDomainBlobs(ctx.sql, store, domain, { staffId: ctx.ownerId });
      expect(reBf.failed, `${domain} re-backfill failed: ${JSON.stringify(reBf.failed)}`).toEqual([]);
      expect(reBf.remaining).toBe(0);
      expect(reBf.verify?.problems).toEqual([]);
    }
    const [trLeft] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_blob_chunks`;
    expect(trLeft!.n).toBe(0);
    const [oaLeft] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_attachments WHERE storage = 'external' AND data IS NOT NULL`;
    expect(oaLeft!.n).toBe(0);
    const [erpLeft] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM erp_files WHERE storage = 'external' AND data IS NOT NULL`;
    expect(erpLeft!.n).toBe(0);
    const [stLeft] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM studio_assets WHERE storage = 'external' AND data IS NOT NULL`;
    expect(stLeft!.n).toBe(0);

    // 4. 并发互斥：持 blob_gc 共享锁期间 runBlobGc 立即跳过（skippedLocked: true）
    const gcDuringLock = await withBlobGcSharedLock(ctx.sql, async () => runBlobGc(ctx.sql, store, { dryRun: true }));
    expect(gcDuringLock.skippedLocked).toBe(true);

    // 5. 799 回滚（即便已有已封口约束与已清空的 external 行，也能干净回滚回 798 且不影响读取）→ 重跑迁移干净恢复
    await single.unsafe(await fsReadFile(ROLLBACK_799, 'utf8'));
    const [hasSeals] = await ctx.sql<{ ok: boolean }[]>`SELECT to_regclass('public.blob_purge_seals') IS NOT NULL AS ok`;
    expect(hasSeals?.ok).toBe(false);
    expect(await hasExternalNoDataConstraint(ctx.sql, 'oa_attachments')).toEqual({ exists: false, validated: false });
    expect(await hasExternalNoDataConstraint(ctx.sql, 'erp_files')).toEqual({ exists: false, validated: false });
    // 回滚 799 后已清空 data 的 external 行照旧可读（S6 兼容读）
    expect((await rawGet(`/api/oa/attachments/${oaPurge1Id}`, ctx.owner)).rawPayload.equals(oaPurge1Bytes)).toBe(true);
    expect((await rawGet(`/api/studio/assets/${studioPurgeId}`, ctx.owner)).rawPayload.equals(studioPurgePng)).toBe(true);
    // 重升 799 干净通过
    expect(await migrate(ctx.sql)).toEqual(['799_blob_offload_purge_guards.sql']);
    expect(await migrate(ctx.sql)).toEqual([]);
    // 确认未使用未用变量告警
    expect([emenuKeepId, emenuPurgeId, studioKeepId, techKeepPhotoId, techPurgePhotoId, designKeepVerId, gfKeepId, payrollBatchKeepId].every(Boolean)).toBe(true);
  });
});
