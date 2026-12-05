// 附件存到库外 S6 第 2 批（QM14，迁移 798，docs/BLOB_OFFLOAD.md 第 4.11 节、docs/BLOB_OFFLOAD_S3_S7.md 第 7 节）：
//   · 覆盖 oa_payroll_files.ciphertext（安全域 payroll：仅密文放库外、按密文 SHA-256 寻址，iv/tag/key_id 留库，服务端解密，库外文件不含明文）；
//   · 覆盖 design_asset_versions.data（安全域 design：上传去重、兼容流式读、官网 /api/public/website/:name Range 206 / ETag 304 / 416 / HEAD）；
//   · 覆盖 emenu_images.data、studio_assets.data（主键 id 即 64 位 SHA-256，含设计包导出/导入与小程序 3 参 readStudioAssetFor 兼容读）、technician_photos.data（安全域 media 跨表去重）；
//   · 覆盖四张只追加表的存储搬运守卫触发器（禁删、禁改业务列、禁伪造搬回字节，不破坏 yuzu_design_append_only()）；
//   · 覆盖分域独立开关（新域默认 off）、B7 事务外写、B8 兼容读、B9 卷不可用拒写 503 不回落、B10 逐次鉴权与跨店隔离；
//   · 覆盖通用搬运器多表 media 断点续传（limit=1）、S3 清单、S4 跨表引用保护与 798 拒退 → 搬回 → 干净回滚 → 重升。

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile as fsReadFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PayrollBatchSummary, PayrollImportResult, PayslipTemplate } from '../src/shared/oa-payroll';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { blobKey, FsBlobStore, setBlobStoreForTest } from '../src/server/lib/blob-store';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { blobObjectRefTables, blobOffloadConfig, blobOffloadMode, blobSummary, queryBlobManifestObjects, setBlobOffloadMode } from '../src/server/modules/blobs';
import { runBlobGc, setBlobGcSettings } from '../src/server/modules/blob-gc';
import { backfillDomainBlobs, pullBackDomainBlobs } from '../src/server/modules/blob-moves';
import { createStaff } from '../src/server/modules/staff';
import { readStudioAssetFor } from '../src/server/modules/studio/published';
import { api, login, PASSWORD, setup, TEST_DB, type TestContext } from './helpers';

const ROLLBACK_798 = new URL('../docs/rollback/798_blob_offload_batch2.down.sql', import.meta.url);
const ROLLBACK_799 = new URL('../docs/rollback/799_blob_offload_purge_guards.down.sql', import.meta.url);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** 最小合法 PNG（含可定制宽高 IHDR 与种子载荷，满足 studio / emenu / design / technician 校验） */
function makePng(seed: string, width = 16, height = 16): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(13, 0);
  const seedBuf = Buffer.from(seed, 'utf8');
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), len, Buffer.from('IHDR', 'ascii'), ihdr, Buffer.alloc(4), seedBuf]);
}

const mp4Box = (type: string, payload: Buffer) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + payload.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, payload]);
};

function makeMp4(seed: string, size = 128): Buffer {
  const body = Buffer.alloc(size);
  for (let i = 0; i < size; i++) body[i] = (i * 17 + seed.charCodeAt(i % seed.length)) & 0xff;
  return Buffer.concat([mp4Box('ftyp', Buffer.from('isom\0\0\0\0isommp41', 'latin1')), mp4Box('moov', Buffer.alloc(16, 3)), mp4Box('mdat', body)]);
}

let ctx: TestContext;
let single: Sql;
let dir: string;
let store: FsBlobStore;
let store2Id: number;
let store2HrCookie: string;
let store2TechCookie: string;
let clerkCookie: string;
let empNo1: string;
let stdTpl: PayslipTemplate;
let tech1Id: number;

const rawGet = (url: string, cookie?: string, extraHeaders: Record<string, string> = {}) => ctx.app.inject({ method: 'GET', url, headers: { ...(cookie ? { cookie } : {}), ...extraHeaders } });

beforeAll(async () => {
  ctx = await setup();
  single = createSql(TEST_DB, { max: 1 });
  dir = await mkdtemp(join(tmpdir(), 'yuzu-blob-s6-b2-'));
  store = new FsBlobStore({ kind: 'sim', dir });
  setBlobStoreForTest(ctx.config, store);

  // 创建分店 2，验证跨店隔离
  const [st2] = await ctx.sql<{ id: number }[]>`
    INSERT INTO stores (code, name, entity_id)
    SELECT 'S6B2', '二号分店', entity_id FROM stores WHERE id = 1
    RETURNING id`;
  store2Id = Number(st2!.id);

  // 普通员工（无 payroll.manage / studio.edit / technician.manage）
  await createStaff(ctx.sql, { username: 's6b2_clerk', displayName: '普通员工', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  clerkCookie = await login(ctx.app, 's6b2_clerk');

  // 工资表测试员工（总店）
  empNo1 = 'S6B2-001';
  const empRes = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/staff', {
    username: 's6b2_emp1',
    displayName: '张三工资样本',
    position: 'front.staff',
    password: PASSWORD,
  });
  expect(empRes.status, JSON.stringify(empRes.body)).toBe(201);
  await ctx.sql`
    INSERT INTO staff_profiles (staff_id, emp_no, hire_date, status)
    VALUES (${empRes.body.id}, ${empNo1}, '2026-01-01', 'active')
    ON CONFLICT (staff_id) DO UPDATE SET emp_no = EXCLUDED.emp_no, status = 'active'`;

  // 分店 2 的 HR 与技师管理员
  const hr2 = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/staff', {
    username: 's6b2_hr2',
    displayName: '二店人事',
    position: 'hr.lead',
    password: PASSWORD,
  });
  expect(hr2.status, JSON.stringify(hr2.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${hr2.body.id}`;
  await ctx.sql`DELETE FROM staff_stores WHERE staff_id = ${hr2.body.id}`;
  await ctx.sql`INSERT INTO staff_stores (staff_id, store_id) VALUES (${hr2.body.id}, ${store2Id})`;
  store2HrCookie = await login(ctx.app, 's6b2_hr2');

  const tm2 = await createStaff(ctx.sql, {
    username: 's6b2_tm2',
    displayName: '二店技师管',
    role: 'store_manager',
    password: PASSWORD,
    mustChangePassword: false,
  });
  await ctx.sql`DELETE FROM staff_stores WHERE staff_id = ${tm2}`;
  await ctx.sql`INSERT INTO staff_stores (staff_id, store_id) VALUES (${tm2}, ${store2Id})`;
  store2TechCookie = await login(ctx.app, 's6b2_tm2');

  const tplRes = await api<PayslipTemplate[]>(ctx.app, ctx.owner, 'GET', '/api/oa/payroll/templates');
  expect(tplRes.status).toBe(200);
  stdTpl = tplRes.body.find((t) => t.name === '标准工资条')!;
  expect(stdTpl).toBeDefined();

  // 总店合成技师
  const [t1] = await ctx.sql<{ id: number }[]>`
    INSERT INTO technicians (store_id, tech_no, name, gender, grade)
    VALUES (1, 'T898', '林技师', 'female', 'standard')
    RETURNING id`;
  tech1Id = Number(t1!.id);
});

afterAll(async () => {
  setBlobStoreForTest(ctx.config, null);
  await single.end({ timeout: 5 });
  await ctx.close();
  await rm(dir, { recursive: true, force: true });
});

function buildPayrollXlsx(netYuan: number, marker: string): Buffer {
  const header = ['工号', '姓名', '部门', ...stdTpl.fields.map((f) => f.label)];
  const row = [
    empNo1,
    '张三工资样本',
    '前厅部',
    ...stdTpl.fields.map((f) => {
      if (f.kind === 'text') return marker;
      return f.net ? netYuan : 100;
    }),
  ];
  return buildWorkbook([{ name: '工资表', widths: [], rows: [{ cells: header }, { cells: row }] }]);
}

describe('QM14 S6 第 2 批（迁移 798）：工资密文 / Design / 媒体图片', () => {
  it('默认全域 off，顶层 training 开 write 不影响 payroll / design / media；9 张引用表与外键一致', async () => {
    const fks = await ctx.sql<{ rel: string }[]>`
      SELECT conrelid::regclass::text AS rel FROM pg_constraint
      WHERE contype = 'f' AND confrelid = 'public.blob_objects'::regclass
        AND conrelid <> 'public.blob_gc_quarantine'::regclass
      ORDER BY 1`;
    expect(fks.map((r) => r.rel)).toEqual(
      blobObjectRefTables()
        .map((r) => r.table)
        .sort(),
    );
    expect(fks).toHaveLength(9);

    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId);
    const cfg = await blobOffloadConfig(ctx.sql);
    expect(cfg.domains.training).toBe('write');
    expect(cfg.domains.oa).toBe('off');
    expect(cfg.domains.erp).toBe('off');
    expect(cfg.domains.govflow).toBe('off');
    expect(cfg.domains.payroll).toBe('off');
    expect(cfg.domains.design).toBe('off');
    expect(cfg.domains.media).toBe('off');
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId);
  });

  it('payroll（oa_payroll_files.ciphertext）：仅密文落盘不含明文、iv/tag 留库、重提免写盘、服务端解密、跨店隔离、503 拒写、回填与搬回', async () => {
    // 1. payroll = off 时写库
    const b1 = await api<PayrollBatchSummary>(ctx.app, ctx.owner, 'POST', '/api/oa/payroll/batches', {
      month: '2026-10',
      title: 'S6B2-DB工资',
      templateId: stdTpl.id,
    });
    expect(b1.status, JSON.stringify(b1.body)).toBe(201);
    const xlsxDb = buildPayrollXlsx(8800, 'DB-PAYROLL-SECRET-1111');
    const imp1 = await api<PayrollImportResult>(ctx.app, ctx.owner, 'POST', `/api/oa/payroll/batches/${b1.body.id}/import`, {
      fileName: 'oct-db.xlsx',
      xlsxBase64: xlsxDb.toString('base64'),
    });
    expect(imp1.status, JSON.stringify(imp1.body)).toBe(200);
    const [dbRow] = await ctx.sql<{ storage: string; objectId: number | null; hasCt: boolean }[]>`
      SELECT storage, object_id, ciphertext IS NOT NULL AS has_ct FROM oa_payroll_files WHERE id = ${imp1.body.fileId}`;
    expect(dbRow).toEqual({ storage: 'db', objectId: null, hasCt: true });

    // 2. 开启 payroll = write，上传新批次 Excel
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'payroll' });
    expect(await blobOffloadMode(ctx.sql, 'payroll')).toBe('write');
    expect(await blobOffloadMode(ctx.sql, 'design')).toBe('off');

    const b2 = await api<PayrollBatchSummary>(ctx.app, ctx.owner, 'POST', '/api/oa/payroll/batches', {
      month: '2026-11',
      title: 'S6B2-EXT工资',
      templateId: stdTpl.id,
    });
    expect(b2.status, JSON.stringify(b2.body)).toBe(201);
    const marker = 'EXT-PAYROLL-PLAINTEXT-MARKER-424242';
    const xlsxExt = buildPayrollXlsx(12345, marker);
    const plainSha = sha(xlsxExt);

    const imp2 = await api<PayrollImportResult>(ctx.app, ctx.owner, 'POST', `/api/oa/payroll/batches/${b2.body.id}/import`, {
      fileName: 'nov-secret.xlsx',
      xlsxBase64: xlsxExt.toString('base64'),
    });
    expect(imp2.status, JSON.stringify(imp2.body)).toBe(200);

    const [extRow] = await ctx.sql<
      {
        storage: string;
        sha256: string;
        size: number;
        iv: Buffer;
        tag: Buffer;
        keyId: string;
        ciphertext: Buffer | null;
        objectKey: string;
        objectSha: string;
        objectSize: number;
      }[]
    >`
      SELECT f.storage, f.sha256, f.size, f.iv, f.tag, f.key_id, f.ciphertext,
             o.key AS object_key, o.sha256 AS object_sha, o.size_bytes::int AS object_size
      FROM oa_payroll_files f JOIN blob_objects o ON o.id = f.object_id WHERE f.id = ${imp2.body.fileId}`;
    expect(extRow!.storage).toBe('external');
    expect(extRow!.ciphertext).toBeNull();
    expect(extRow!.iv.length).toBe(12);
    expect(extRow!.tag.length).toBe(16);
    expect(extRow!.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(extRow!.sha256).toBe(plainSha);
    // 关键安全断言：库外 key 按密文 SHA-256 寻址，绝不用明文 SHA-256
    expect(extRow!.objectSha).not.toBe(plainSha);
    expect(extRow!.objectKey).toBe(blobKey('payroll', extRow!.objectSha));
    expect(extRow!.objectSize).toBe(xlsxExt.length);

    // 直接读磁盘对象文件：必须是纯 AES-256-GCM 密文，不含 PK zip 头、不含明文标记、不含 iv/tag/文件名
    const diskPath = join(dir, extRow!.objectKey);
    const diskBytes = await fsReadFile(diskPath);
    expect(diskBytes.length).toBe(xlsxExt.length);
    expect(sha(diskBytes)).toBe(extRow!.objectSha);
    expect(diskBytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
    expect(diskBytes.includes(Buffer.from(marker, 'utf8'))).toBe(false);
    expect(diskBytes.includes(Buffer.from('张三工资样本', 'utf8'))).toBe(false);
    expect(diskBytes.includes(Buffer.from('nov-secret.xlsx', 'utf8'))).toBe(false);
    expect(diskBytes.includes(extRow!.iv)).toBe(false);
    expect(diskBytes.includes(extRow!.tag)).toBe(false);

    // 3. 同一份 Excel 原样重提：复用既有 fileId，即使卷暂时卸载也不触发写盘
    setBlobStoreForTest(ctx.config, null);
    const replay = await api<PayrollImportResult>(ctx.app, ctx.owner, 'POST', `/api/oa/payroll/batches/${b2.body.id}/import`, {
      fileName: 'nov-secret.xlsx',
      xlsxBase64: xlsxExt.toString('base64'),
    });
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.fileId).toBe(imp2.body.fileId);

    // 4. 卷不可用时上传新文件：返回 503 BLOB_STORE_UNAVAILABLE，不回落库里（B9）
    const xlsxFail = buildPayrollXlsx(9999, 'SHOULD-FAIL-503');
    const failRes = await api<{ error: { code: string } }>(ctx.app, ctx.owner, 'POST', `/api/oa/payroll/batches/${b2.body.id}/import`, {
      fileName: 'fail.xlsx',
      xlsxBase64: xlsxFail.toString('base64'),
    });
    expect(failRes.status).toBe(503);
    expect(failRes.body.error.code).toBe('BLOB_STORE_UNAVAILABLE');
    setBlobStoreForTest(ctx.config, store);

    // 5. 服务端解密下载 + 跨店/无权限隔离 + 关开关仍兼容读
    const dl1 = await rawGet(`/api/oa/payroll/batches/${b2.body.id}/files/${imp2.body.fileId}`, ctx.owner);
    expect(dl1.statusCode).toBe(200);
    expect(dl1.rawPayload.equals(xlsxExt)).toBe(true);

    const auditBefore = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'blob_read_failed'`)[0]!.n;
    const dlClerk = await rawGet(`/api/oa/payroll/batches/${b2.body.id}/files/${imp2.body.fileId}`, clerkCookie);
    expect(dlClerk.statusCode).toBe(403);
    const dlOtherHr = await rawGet(`/api/oa/payroll/batches/${b2.body.id}/files/${imp2.body.fileId}`, store2HrCookie);
    expect(dlOtherHr.statusCode).toBe(404);
    const auditAfterUnauth = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'blob_read_failed'`)[0]!.n;
    expect(auditAfterUnauth).toBe(auditBefore);

    // 磁盘密文被篡改：报 BLOB_CORRUPT 并记审计，再恢复
    const tampered = Buffer.from(diskBytes);
    tampered[0] = tampered[0]! ^ 0xff;
    await writeFile(diskPath, tampered);
    const dlBad = await rawGet(`/api/oa/payroll/batches/${b2.body.id}/files/${imp2.body.fileId}`, ctx.owner);
    expect(dlBad.statusCode).toBe(500);
    expect((dlBad.json() as { error: { code: string } }).error.code).toBe('BLOB_CORRUPT');
    await writeFile(diskPath, diskBytes);

    // 6. 回填（把 b1 的 db 密文回填到库外，B13 保留旧列）
    const bf = await backfillDomainBlobs(ctx.sql, store, 'payroll', { staffId: ctx.ownerId });
    expect(bf.moved).toBe(1);
    expect(bf.remaining).toBe(0);
    expect(bf.failed).toEqual([]);
    expect(bf.verify?.problems).toEqual([]);
    const [b1After] = await ctx.sql<{ storage: string; hasCt: boolean; objectKey: string }[]>`
      SELECT f.storage, f.ciphertext IS NOT NULL AS has_ct, o.key AS object_key
      FROM oa_payroll_files f JOIN blob_objects o ON o.id = f.object_id WHERE f.id = ${imp1.body.fileId}`;
    expect(b1After!.storage).toBe('external');
    expect(b1After!.hasCt).toBe(true);
    const b1Disk = await fsReadFile(join(dir, b1After!.objectKey));
    expect(b1Disk.includes(Buffer.from('DB-PAYROLL-SECRET-1111', 'utf8'))).toBe(false);

    // 关开关后仍兼容读
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId, { domain: 'payroll' });
    const dlOff = await rawGet(`/api/oa/payroll/batches/${b2.body.id}/files/${imp2.body.fileId}`, ctx.owner);
    expect(dlOff.statusCode).toBe(200);
    expect(dlOff.rawPayload.equals(xlsxExt)).toBe(true);

    // 7. 搬回：b1 有旧副本可不挂卷搬回；b2 无旧副本需从卷拷回
    const pb1 = await pullBackDomainBlobs(ctx.sql, null, 'payroll', { staffId: ctx.ownerId, limit: 1 });
    expect(pb1.moved).toBe(1);
    expect(pb1.remaining).toBe(1);
    const pb2 = await pullBackDomainBlobs(ctx.sql, store, 'payroll', { staffId: ctx.ownerId });
    expect(pb2.moved).toBe(1);
    expect(pb2.remaining).toBe(0);
    expect(pb2.failed).toEqual([]);

    // 搬回后断卷仍能正确解密下载两份原件
    setBlobStoreForTest(ctx.config, null);
    expect((await rawGet(`/api/oa/payroll/batches/${b1.body.id}/files/${imp1.body.fileId}`, ctx.owner)).rawPayload.equals(xlsxDb)).toBe(true);
    expect((await rawGet(`/api/oa/payroll/batches/${b2.body.id}/files/${imp2.body.fileId}`, ctx.owner)).rawPayload.equals(xlsxExt)).toBe(true);
    setBlobStoreForTest(ctx.config, store);
  });

  it('design（design_asset_versions.data）：库外写、去重、Range 206 / ETag 304 / 416 / HEAD、权限、只追加守卫与搬运', async () => {
    const uploadDesign = (query: string, buf: Buffer, cookie = ctx.owner) =>
      ctx.app.inject({ method: 'POST', url: `/api/design/upload?${query}`, headers: { cookie, 'content-type': 'application/octet-stream' }, payload: buf });

    // 1. design = off 写 db 图片
    const imgDb = makePng('s6b2-design-db-1');
    const u1 = await uploadDesign('kind=image&name=DB图', imgDb);
    expect(u1.statusCode, u1.body).toBe(201);
    const asset1 = u1.json() as { id: number; versions: { id: number }[] };
    const v1Id = asset1.versions[0]!.id;

    // 2. 开启 design = write，上传 MP4 视频
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'design' });
    const vidExt = makeMp4('s6b2-hero', 240);
    const u2 = await uploadDesign('kind=video&name=首屏视频', vidExt);
    expect(u2.statusCode, u2.body).toBe(201);
    const asset2 = u2.json() as { id: number; versions: { id: number }[] };
    const v2Id = asset2.versions[0]!.id;
    const [v2Row] = await ctx.sql<{ storage: string; hasData: boolean; objectKey: string }[]>`
      SELECT v.storage, v.data IS NOT NULL AS has_data, o.key AS object_key
      FROM design_asset_versions v JOIN blob_objects o ON o.id = v.object_id WHERE v.id = ${v2Id}`;
    expect(v2Row).toEqual({ storage: 'external', hasData: false, objectKey: blobKey('design', sha(vidExt)) });

    // 同内容重提：断卷仍直接去重返回原 assetId
    setBlobStoreForTest(ctx.config, null);
    const dup = await uploadDesign('kind=video&name=首屏视频重提', vidExt);
    expect(dup.statusCode).toBe(201);
    expect((dup.json() as { id: number }).id).toBe(asset2.id);

    // 新内容断卷：503 BLOB_STORE_UNAVAILABLE
    const failU = await uploadDesign('kind=video&name=应失败', makeMp4('s6b2-fail', 80));
    expect(failU.statusCode).toBe(503);
    expect((failU.json() as { error: { code: string } }).error.code).toBe('BLOB_STORE_UNAVAILABLE');
    setBlobStoreForTest(ctx.config, store);

    // 未分配用途时普通员工不能读（404）
    expect((await rawGet(`/api/design/files/${v2Id}`, clerkCookie)).statusCode).toBe(404);
    // 店主可读整份
    const fullAdmin = await rawGet(`/api/design/files/${v2Id}`, ctx.owner);
    expect(fullAdmin.statusCode).toBe(200);
    expect(fullAdmin.rawPayload.equals(vidExt)).toBe(true);

    // 分配到官网首屏视频，验证公开接口 200 / 304 / Range 206 / 416 / HEAD（即使关掉开关仍兼容读）
    const asg = await api(ctx.app, ctx.owner, 'POST', '/api/design/slots/website.hero.video/assign', {
      versionId: v2Id,
      fromVersionId: null,
      opKey: randomUUID(),
      reason: 'S6B2 测试',
    });
    expect(asg.status, JSON.stringify(asg.body)).toBe(200);
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId, { domain: 'design' });

    const pubFull = await rawGet('/api/public/website/hero-video');
    expect(pubFull.statusCode).toBe(200);
    expect(pubFull.rawPayload.equals(vidExt)).toBe(true);
    const etag = String(pubFull.headers.etag);
    expect((await rawGet('/api/public/website/hero-video', undefined, { 'if-none-match': etag })).statusCode).toBe(304);

    const pubRange = await rawGet('/api/public/website/hero-video', undefined, { range: 'bytes=10-49' });
    expect(pubRange.statusCode).toBe(206);
    expect(pubRange.headers['content-range']).toBe(`bytes 10-49/${vidExt.length}`);
    expect(pubRange.rawPayload.equals(vidExt.subarray(10, 50))).toBe(true);

    const pubBadRange = await rawGet('/api/public/website/hero-video', undefined, { range: `bytes=${vidExt.length + 10}-` });
    expect(pubBadRange.statusCode).toBe(416);

    const pubHead = await ctx.app.inject({ method: 'HEAD', url: '/api/public/website/hero-video' });
    expect(pubHead.statusCode).toBe(200);
    expect(pubHead.headers.etag).toBe(etag);
    expect(pubHead.headers['accept-ranges']).toBe('bytes');

    // 对象缺失时 Range 返回 JSON 错误而非坏 MIME 头，且记审计
    const vidDisk = join(dir, v2Row!.objectKey);
    await unlink(vidDisk);
    const missRange = await rawGet('/api/public/website/hero-video', undefined, { range: 'bytes=0-15' });
    expect(missRange.statusCode).toBe(500);
    expect((missRange.json() as { error: { code: string } }).error.code).toBe('BLOB_MISSING');
    await writeFile(vidDisk, vidExt);

    // 守卫触发器：禁删、禁改业务列、禁伪造搬回字节
    await expect(ctx.sql`DELETE FROM design_asset_versions WHERE id = ${v2Id}`).rejects.toThrow(/禁止删除/);
    await expect(ctx.sql`UPDATE design_asset_versions SET mime = 'video/webm' WHERE id = ${v2Id}`).rejects.toThrow(/禁止修改/);
    const fakeBytes = Buffer.alloc(vidExt.length, 0xaa);
    await expect(ctx.sql`UPDATE design_asset_versions SET storage = 'db', object_id = NULL, data = ${fakeBytes} WHERE id = ${v2Id}`).rejects.toThrow(/仅允许合法的存储位置搬运/);

    // 回填 v1 + 确认两个都在库外
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'design' });
    const bf = await backfillDomainBlobs(ctx.sql, store, 'design', { staffId: ctx.ownerId });
    expect(bf.moved).toBe(1);
    expect(bf.remaining).toBe(0);
    expect(bf.verify?.problems).toEqual([]);
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId, { domain: 'design' });
    expect((await rawGet(`/api/design/files/${v1Id}`, ctx.owner)).rawPayload.equals(imgDb)).toBe(true);
  });

  it('media（emenu_images / studio_assets / technician_photos）：跨表去重、设计包、小程序 3 参 readStudioAssetFor、守卫、多表断点回填与 GC 保护', async () => {
    const dbEmenuPng = makePng('s6b2-media-db-emenu');
    const dbStudioPng = makePng('s6b2-media-db-studio');
    const dbTechPng = makePng('s6b2-media-db-tech');

    // 1. media = off 时三表各写 1 张到库内
    const emDb = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', {
      mime: 'image/png',
      data: dbEmenuPng.toString('base64'),
    });
    expect(emDb.status).toBe(201);
    const stDb = await api<{ id: string }>(ctx.app, ctx.owner, 'POST', '/api/studio/assets', {
      name: 'DB素材',
      data: dbStudioPng.toString('base64'),
    });
    expect(stDb.status).toBe(200);
    const tpDb = await api<{ photoUrl: string; photoVersion: number }>(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech1Id}/photo`, {
      version: 0,
      mime: 'image/png',
      data: dbTechPng.toString('base64'),
    });
    expect(tpDb.status, JSON.stringify(tpDb.body)).toBe(200);
    expect(tpDb.body.photoVersion).toBe(1);

    // 2. 开启 media = write，把「同一张 PNG」写入三张表 → 共用同一个 blob_objects 对象
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'media' });
    const sharedPng = makePng('s6b2-media-shared-ext');
    const sharedSha = sha(sharedPng);
    const sharedKey = blobKey('media', sharedSha);

    const emExt = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/images', {
      mime: 'image/png',
      data: sharedPng.toString('base64'),
    });
    expect(emExt.status).toBe(201);
    const stExt = await api<{ id: string }>(ctx.app, ctx.owner, 'POST', '/api/studio/assets', {
      name: 'EXT共用素材',
      data: sharedPng.toString('base64'),
    });
    expect(stExt.status).toBe(200);
    expect(stExt.body.id).toBe(sharedSha);
    const tpExt = await api<{ photoUrl: string; photoVersion: number }>(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech1Id}/photo`, {
      version: 1,
      mime: 'image/png',
      data: sharedPng.toString('base64'),
    });
    expect(tpExt.status, JSON.stringify(tpExt.body)).toBe(200);
    expect(tpExt.body.photoVersion).toBe(2);

    // 单调版本号重提 & 过期版本号拒绝
    const tpReplay = await api<{ photoVersion: number }>(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech1Id}/photo`, {
      version: 1,
      mime: 'image/png',
      data: sharedPng.toString('base64'),
    });
    expect(tpReplay.status).toBe(200);
    expect(tpReplay.body.photoVersion).toBe(2);
    const tpStale = await api<{ error: { code: string } }>(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech1Id}/photo`, {
      version: 0,
      mime: 'image/png',
      data: sharedPng.toString('base64'),
    });
    expect(tpStale.status).toBe(409);
    expect(tpStale.body.error.code).toBe('PHOTO_CHANGED');

    // 确认三张表均 storage='external'、data IS NULL 且指向同一个 object_id
    const [emRow] = await ctx.sql<{ storage: string; hasData: boolean; objectId: string }[]>`
      SELECT storage, data IS NOT NULL AS has_data, object_id::text FROM emenu_images WHERE id = ${emExt.body.id}`;
    const [stRow] = await ctx.sql<{ storage: string; hasData: boolean; objectId: string }[]>`
      SELECT storage, data IS NOT NULL AS has_data, object_id::text FROM studio_assets WHERE id = ${sharedSha}`;
    const techExtPhotoId = Number(tpExt.body.photoUrl.split('/').pop());
    const [tpRow] = await ctx.sql<{ storage: string; hasData: boolean; objectId: string }[]>`
      SELECT storage, data IS NOT NULL AS has_data, object_id::text FROM technician_photos WHERE id = ${techExtPhotoId}`;
    expect(emRow!.storage).toBe('external');
    expect(emRow!.hasData).toBe(false);
    expect(stRow!.storage).toBe('external');
    expect(stRow!.hasData).toBe(false);
    expect(tpRow!.storage).toBe('external');
    expect(tpRow!.hasData).toBe(false);
    expect(stRow!.objectId).toBe(emRow!.objectId);
    expect(tpRow!.objectId).toBe(emRow!.objectId);

    // 3. 卷不可用时三张表写新图全部 503 BLOB_STORE_UNAVAILABLE（B9）
    setBlobStoreForTest(ctx.config, null);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', { mime: 'image/png', data: makePng('fail-em').toString('base64') })).status).toBe(503);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/studio/assets', { name: 'fail', data: makePng('fail-st').toString('base64') })).status).toBe(503);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech1Id}/photo`, { version: 2, mime: 'image/png', data: makePng('fail-tp').toString('base64') })).status).toBe(503);
    setBlobStoreForTest(ctx.config, store);

    // 4. 全部读入口验证 + 小程序 3 参 readStudioAssetFor 兼容读（不改 src/server/modules/mp/）
    const mpDoc = { version: 1, screens: [{ id: 'home', nodes: [{ id: 'bg', type: 'image', asset: sharedSha }] }] };
    await ctx.sql`
      INSERT INTO studio_versions (surface, store_id, version, kind, doc, doc_hash, client_key, request_hash, published_by)
      VALUES ('mp', 1, 1, 'publish', ${ctx.sql.json(mpDoc as never)}, ${sha(Buffer.from(JSON.stringify(mpDoc)))}, ${randomUUID()}, 'req-s6b2', ${ctx.ownerId})`;

    // 关掉 media 开关后仍全部兼容读
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId, { domain: 'media' });
    expect((await rawGet(`/api/emenu/images/${emExt.body.id}`, ctx.owner)).rawPayload.equals(sharedPng)).toBe(true);
    expect((await rawGet(`/api/dining/dishes/images/${emExt.body.id}`, ctx.owner)).rawPayload.equals(sharedPng)).toBe(true);
    expect((await rawGet(`/api/studio/assets/${sharedSha}`, ctx.owner)).rawPayload.equals(sharedPng)).toBe(true);
    expect((await rawGet(`/api/technician-photos/${techExtPhotoId}`, ctx.owner)).rawPayload.equals(sharedPng)).toBe(true);
    // 跨店技师照片隔离：二店看不到总店照片
    expect((await rawGet(`/api/technician-photos/${techExtPhotoId}`, store2TechCookie)).statusCode).toBe(404);
    // 小程序 3 参只读发布素材兼容读（经 WeakMap 绑定自动取到 ctx.config）
    const mpAsset = await readStudioAssetFor(ctx.sql, 'mp', sharedSha);
    expect(mpAsset).not.toBeNull();
    expect(mpAsset!.mime).toBe('image/png');
    expect(mpAsset!.data.equals(sharedPng)).toBe(true);

    // 设计包导出（兼容读 external 素材）与导入（在 write 模式下把新图落盘）
    const stateRes = await api<{ draft: { rev: number; doc: { screens: Record<string, { nodes: Record<string, unknown>[] }> } } }>(ctx.app, ctx.owner, 'GET', '/api/studio/emenu');
    expect(stateRes.status).toBe(200);
    const expEmpty = await rawGet('/api/studio/emenu/pack', ctx.owner);
    expect(expEmpty.statusCode).toBe(200);
    const baseDoc = (expEmpty.json() as { doc: { screens: Record<string, { nodes: Record<string, unknown>[] }> } }).doc;
    const packPng = makePng('s6b2-studio-pack-ext');
    const packSha = sha(packPng);
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'media' });
    const impPack = await api<{ assets: number; added: number }>(ctx.app, ctx.owner, 'POST', '/api/studio/emenu/pack', {
      kind: 'yuzu-studio-pack',
      version: 1,
      surface: 'emenu',
      doc: baseDoc,
      assets: [{ id: packSha, name: '包内图', mime: 'image/png', data: packPng.toString('base64') }],
    });
    expect(impPack.status, JSON.stringify(impPack.body)).toBe(200);
    expect(impPack.body.added).toBe(1);
    const [pkRow] = await ctx.sql<{ storage: string; hasData: boolean }[]>`SELECT storage, data IS NOT NULL AS has_data FROM studio_assets WHERE id = ${packSha}`;
    expect(pkRow).toEqual({ storage: 'external', hasData: false });

    // 把 external 素材挂进草稿，验证设计包导出能兼容读出库外字节（即使关掉开关）
    const docWithExt = structuredClone(baseDoc);
    const firstScreen = Object.values(docWithExt.screens)[0]!;
    firstScreen.nodes.unshift({
      id: 's6b2_ext_img',
      type: 'image',
      name: '',
      rotate: 0,
      opacity: 1,
      hidden: false,
      locked: false,
      x: 0,
      y: 0,
      w: 16,
      h: 16,
      asset: packSha,
      fit: 'cover',
      radius: 0,
      fill: null,
    });
    const saveDraftRes = await api(ctx.app, ctx.owner, 'PUT', '/api/studio/emenu/draft', { rev: stateRes.body.draft.rev, doc: docWithExt });
    expect(saveDraftRes.status, JSON.stringify(saveDraftRes.body)).toBe(200);
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId, { domain: 'media' });
    const expWithExt = await rawGet('/api/studio/emenu/pack', ctx.owner);
    expect(expWithExt.statusCode).toBe(200);
    const exportedPack = expWithExt.json() as { assets: { id: string; data: string }[] };
    const foundPackAsset = exportedPack.assets.find((a) => a.id === packSha);
    expect(foundPackAsset).toBeDefined();
    expect(Buffer.from(foundPackAsset!.data, 'base64').equals(packPng)).toBe(true);
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId, { domain: 'media' });

    // 5. 三张表的只追加搬运守卫触发器：禁删、禁改业务列、禁伪造搬回字节
    const wrong = Buffer.alloc(sharedPng.length, 0x55);
    await expect(ctx.sql`DELETE FROM emenu_images WHERE id = ${emExt.body.id}`).rejects.toThrow(/禁止删除/);
    await expect(ctx.sql`UPDATE emenu_images SET mime = 'image/jpeg' WHERE id = ${emExt.body.id}`).rejects.toThrow(/禁止修改/);
    await expect(ctx.sql`UPDATE emenu_images SET storage = 'db', object_id = NULL, data = ${wrong} WHERE id = ${emExt.body.id}`).rejects.toThrow(/仅允许合法的存储位置搬运/);

    await expect(ctx.sql`DELETE FROM studio_assets WHERE id = ${sharedSha}`).rejects.toThrow(/禁止删除/);
    await expect(ctx.sql`UPDATE studio_assets SET name = '改名' WHERE id = ${sharedSha}`).rejects.toThrow(/禁止修改/);
    await expect(ctx.sql`UPDATE studio_assets SET storage = 'db', object_id = NULL, data = ${wrong} WHERE id = ${sharedSha}`).rejects.toThrow(/仅允许合法的存储位置搬运/);

    await expect(ctx.sql`DELETE FROM technician_photos WHERE id = ${techExtPhotoId}`).rejects.toThrow(/禁止删除/);
    await expect(ctx.sql`UPDATE technician_photos SET mime = 'image/jpeg' WHERE id = ${techExtPhotoId}`).rejects.toThrow(/禁止修改/);
    await expect(ctx.sql`UPDATE technician_photos SET storage = 'db', object_id = NULL, data = ${wrong} WHERE id = ${techExtPhotoId}`).rejects.toThrow(/仅允许合法的存储位置搬运/);

    // 6. 多表 media 断点回填（limit=1 跨 emenu_images → studio_assets(text PK) → technician_photos）
    const bf1 = await backfillDomainBlobs(ctx.sql, store, 'media', { staffId: ctx.ownerId, limit: 1 });
    expect(bf1.moved).toBe(1);
    expect(bf1.remaining).toBe(2);
    expect(bf1.verify).toBeNull();
    const bf2 = await backfillDomainBlobs(ctx.sql, store, 'media', { staffId: ctx.ownerId, limit: 1 });
    expect(bf2.moved).toBe(1);
    expect(bf2.remaining).toBe(1);
    expect(bf2.verify).toBeNull();
    const bf3 = await backfillDomainBlobs(ctx.sql, store, 'media', { staffId: ctx.ownerId });
    expect(bf3.moved).toBe(1);
    expect(bf3.remaining).toBe(0);
    expect(bf3.verify?.problems).toEqual([]);

    // 7. S3 清单 & S4 GC 保护（关闭回退窗口后仍因业务表引用而不收）
    const manifestObjs = await queryBlobManifestObjects(ctx.sql);
    expect(manifestObjs.some((o) => o.key === sharedKey)).toBe(true);
    await setBlobGcSettings(ctx.sql, store, { enabled: true, quarantineDays: 7, rollbackWindowDays: 1 }, ctx.ownerId);
    const gc = await runBlobGc(ctx.sql, store, { dryRun: true, domain: 'media', now: new Date(Date.now() + 86_400_000 * 40) });
    expect(gc.wouldQuarantine.some((x) => x.key === sharedKey)).toBe(false);
    expect(gc.skipped.some((x) => x.key === sharedKey && x.reason === 'referenced')).toBe(true);

    // blobSummary 统计准确
    const sum = await blobSummary(ctx.sql, ctx.config);
    expect(sum.tables.emenu.external).toBeGreaterThanOrEqual(2);
    expect(sum.tables.studio.external).toBeGreaterThanOrEqual(3);
    expect(sum.tables.technicianPhotos.external).toBeGreaterThanOrEqual(2);
    expect(sum.tables.design.external).toBeGreaterThanOrEqual(2);
  });

  it('798 回滚：仍有 external 时拒绝；全部搬回后干净回滚、仅清第 2 批开关且保留第 1 批设置，重跑迁移干净重升', async () => {
    const downSql = await fsReadFile(ROLLBACK_798, 'utf8');
    // 仍有 design / media 的 external 行 → 拒绝回滚
    await expect(single.unsafe(downSql)).rejects.toThrow(/blob-pull-back/);
    await single.unsafe('ROLLBACK').catch(() => undefined);

    // 额外设一个第 1 批 oa = read，确认回滚 798 不清第 1 批开关
    await setBlobOffloadMode(ctx.sql, store, 'read', ctx.ownerId, { domain: 'oa' });
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId, { domain: 'media' });
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId, { domain: 'design' });

    const pbDesign = await pullBackDomainBlobs(ctx.sql, store, 'design', { staffId: ctx.ownerId });
    expect(pbDesign.failed).toEqual([]);
    expect(pbDesign.remaining).toBe(0);

    const pbMedia = await pullBackDomainBlobs(ctx.sql, store, 'media', { staffId: ctx.ownerId });
    expect(pbMedia.failed).toEqual([]);
    expect(pbMedia.remaining).toBe(0);

    // 全部搬回后先回滚 799 再执行 798 回滚成功
    await single.unsafe(await fsReadFile(ROLLBACK_799, 'utf8'));
    await single.unsafe(downSql);

    // 验证 oa=read 保留，payroll/design/media 已从 settings.blob_offload.domains 移除
    const [setting] = await ctx.sql<{ value: { mode: string; domains?: Record<string, string> } }[]>`SELECT value FROM settings WHERE key = 'blob_offload'`;
    expect(setting!.value.domains?.oa).toBe('read');
    expect(setting!.value.domains?.payroll).toBeUndefined();
    expect(setting!.value.domains?.design).toBeUndefined();
    expect(setting!.value.domains?.media).toBeUndefined();

    // 验证原触发器已恢复（design_asset_versions_guard → yuzu_design_append_only，其余三表 → yuzu_forbid_mutation）
    const trigs = await ctx.sql<{ rel: string; fn: string }[]>`
      SELECT c.relname AS rel, p.proname AS fn
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal
        AND c.relname IN ('design_asset_versions','emenu_images','studio_assets','technician_photos')
      ORDER BY 1`;
    expect(trigs).toEqual([
      { rel: 'design_asset_versions', fn: 'yuzu_design_append_only' },
      { rel: 'emenu_images', fn: 'yuzu_forbid_mutation' },
      { rel: 'studio_assets', fn: 'yuzu_forbid_mutation' },
      { rel: 'technician_photos', fn: 'yuzu_forbid_mutation' },
    ]);

    // 重新迁移 798、799 干净通过
    expect(await migrate(ctx.sql)).toEqual(['798_blob_offload_batch2.sql', '799_blob_offload_purge_guards.sql']);
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId, { domain: 'oa' });
  });
});
