// 出单机配置表（店主 2026-12-19，#874、#977；docs/HARDWARE.md 第 4.2 节，@shared/printer-config、printer-config-import.ts）：
//   · 迁移 1094–1096 的回滚脚本能把两条操作类型约束与两处注释退回去；
//   · 模板：两张表、十二列、一条示例；原样导回去什么都不写；选错入口两边互相指路，不会把配置表当统计表登记；
//   · 导入：新登记、按编号或 MAC 更新、不变、没填 IP 跳过；改地址的那台排着的打印任务记失败，只改 MAC、备注的不动；再导一次没有要改的；
//   · 预览以后别人改过（含正排在锁后面时）整份拒绝；操作编号原样重提回第一次的结果、换内容拒绝、作废过的拒绝；
//   · 绑出品档口、上级档口：与设备同一个事务，中途等不到锁什么都不留；没有餐饮设置权限的不能绑。
// 全部是合成数据：IP、MAC、编号都是编的。

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DiningAdmin } from '../src/shared/dining';
import type { Device } from '../src/shared/devices';
import { PRINTER_CONFIG_COLUMNS, type PrinterConfigKey, type PrinterConfigPreview, type PrinterConfigResult } from '../src/shared/printer-config';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let duty: string;

const HEAD = PRINTER_CONFIG_COLUMNS.map((c) => c.header);
type Line = Partial<Record<PrinterConfigKey, string | number>>;
const book = (lines: Line[], fileName = '出单机配置表.xlsx') => ({
  fileName,
  xlsxBase64: buildWorkbook([
    { name: '出单机配置表', widths: HEAD.map(() => 14), rows: [{ cells: HEAD }, ...lines.map((l) => ({ cells: PRINTER_CONFIG_COLUMNS.map((c) => l[c.key] ?? null) }))] },
    { name: '填写说明', widths: [60], rows: [{ cells: ['一、一行一台网口小票打印机'] }] },
  ]).toString('base64'),
});
type File = ReturnType<typeof book>;
const mac = (n: number) => `AA-BB-CC-DD-EE-${n.toString(16).toUpperCase().padStart(2, '0')}`;

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const PREVIEW = '/api/devices/config-import/preview';
const APPLY = '/api/devices/config-import';
const preview = async (file: File, cookie = ctx.owner) => {
  const r = await api<PrinterConfigPreview>(ctx.app, cookie, 'POST', PREVIEW, file);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const apply = (file: File, planHash: string, clientKey: string = randomUUID(), extra: Record<string, unknown> = {}, cookie = ctx.owner) =>
  api<PrinterConfigResult>(ctx.app, cookie, 'POST', APPLY, { ...file, planHash, clientKey, ...extra });
/** 预览、没有问题、写入 */
const importAll = async (file: File) => {
  const p = await preview(file);
  expect(p.issues).toEqual([]);
  const r = await apply(file, p.planHash);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const devices = async () => (await api<Device[]>(ctx.app, ctx.owner, 'GET', '/api/devices')).body;
const byCode = async (c: string) => (await devices()).find((d) => d.code === c)!;
const register = async (c: string, patch: Record<string, unknown> = {}) => {
  const r = await api<Device>(ctx.app, ctx.owner, 'POST', '/api/devices', { clientKey: randomUUID(), code: c, name: `${c} 出单机`, kind: 'printer', area: '收银', connection: 'network', ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const edit = async (c: string, patch: Record<string, unknown>) => {
  const d = await byCode(c);
  const r = await api<Device>(ctx.app, ctx.owner, 'PUT', `/api/devices/${d.id}`, { ...d, ...patch, expectedVersion: d.version });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
/** 直接插一张等恢复的打印任务（不真去连打印机） */
const waitingJob = async (deviceId: number) =>
  Number(
    (
      await ctx.sql<{ id: number }[]>`
        INSERT INTO device_jobs (device_id, kind, status, client_key, created_by, doc_ref, doc_label, payload, first_waited_at, wait_code)
        VALUES (${deviceId}, 'checkout_slip', 'waiting', ${randomUUID()}, ${ctx.ownerId}, 'checkout:1', '结账单', ${Buffer.from('x')}, now(), 'DEVICE_OFFLINE') RETURNING id`
    )[0]!.id,
  );
const jobOf = async (id: number) => (await ctx.sql<{ status: string; errorCode: string | null }[]>`SELECT status, error_code FROM device_jobs WHERE id = ${id}`)[0]!;
const opCount = async (key: string) => (await ctx.sql`SELECT 1 FROM idempotency_keys WHERE key = ${key}`).length;
/** 等到有 n 条请求排在锁后面 */
const waitLocked = async (n: number, event: string | null = null) => {
  for (let i = 0; ; i++) {
    const [w] = await ctx.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND (${event}::text IS NULL OR wait_event = ${event})`;
    if (w!.n >= n) return;
    if (i > 200) throw new Error('请求没排到锁后面');
    await new Promise((r) => setTimeout(r, 25));
  }
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
});
afterAll(async () => {
  await ctx?.close();
});

// 放在最前面：导过一次就有 device_config 的操作编号，回滚脚本会照规矩中止
test('迁移 1094–1096 的回滚脚本能退回去', async () => {
  const down = (f: string) => readFileSync(new URL(`../docs/rollback/${f}.down.sql`, import.meta.url), 'utf8');
  const undo = new Error('演练完退回');
  await expect(
    ctx.sql.begin(async (tx) => {
      const checkOf = async (t: string) => (await tx<{ def: string }[]>`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = ${`${t}_op_type_check`}`)[0]!.def;
      const guests = async () => (await tx<{ x: string }[]>`SELECT obj_description('space_usage_guests'::regclass) AS x`)[0]!.x;
      const options = async () =>
        (
          await tx<{ x: string }[]>`
            SELECT col_description('devices'::regclass, attnum) AS x FROM pg_attribute WHERE attrelid = 'devices'::regclass AND attname = 'options'`
        )[0]!.x;
      for (const t of ['idempotency_keys', 'op_fences']) expect(await checkOf(t)).toContain("'device_config'");
      expect(await guests()).toContain('棋牌房、轰趴房登记的客人，不挂房费');
      expect(await options()).toContain('网卡 MAC');
      await tx.unsafe(down('1096_usage_guests_comment'));
      await tx.unsafe(down('1095_device_config_op_validate'));
      await tx.unsafe(down('1094_device_config_op'));
      for (const t of ['idempotency_keys', 'op_fences']) {
        const def = await checkOf(t);
        expect(def).not.toContain("'device_config'");
        for (const kept of ['request_stop', 'space_import']) expect(def).toContain(`'${kept}'`);
      }
      expect(await guests()).not.toContain('棋牌房、轰趴房登记的客人，不挂房费');
      expect(await options()).toBe('纸宽、标签语言与尺寸（打印机、标签机）');
      expect((await tx`SELECT 1 FROM schema_migrations WHERE version LIKE '1094%' OR version LIKE '1095%' OR version LIKE '1096%'`).length).toBe(0);
      throw undo;
    }),
  ).rejects.toBe(undo);
});

test('模板与选错入口', async ({ step }) => {
  let template: File;
  await step('下载的模板：两张表、十二列、最后一列就叫「备注」、只有一条示例', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/devices/config-import/template', headers: { cookie: ctx.owner } });
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['content-disposition'])).toContain(encodeURIComponent('出单机配置表.xlsx'));
    template = { fileName: '出单机配置表.xlsx', xlsxBase64: r.rawPayload.toString('base64') };
    const wb = readXlsx(r.rawPayload);
    expect(wb.sheets.map((s) => s.name)).toEqual(['出单机配置表', '填写说明']);
    const rowOf = (n: number) => [...(wb.sheets[0]!.rows.get(n)?.values() ?? [])].map((c) => c.value);
    expect(rowOf(1)).toEqual(HEAD);
    expect(rowOf(1).at(-1)).toBe('备注');
    expect([...wb.sheets[0]!.rows.keys()]).toEqual([1, 2]);
    expect(rowOf(2)).toContain('后厨1号出单机（示例）');
    for (const cookie of [duty, ctx.clerk]) expect((await api(ctx.app, cookie, 'GET', '/api/devices/config-import/template')).status).toBe(403);
  });
  await step('忘删示例行、原样导回去：跳过那一行，什么都不写', async () => {
    // 采购清单里真有 PRN-HC-01 这个编号：示例行要是当真，会把它的 IP 改成示例的
    await register('PRN-HC-01', { area: '后厨', host: '192.168.1.8' });
    const p = await preview(template);
    expect(p.rows.map((r) => [r.action, r.skipReason])).toEqual([['skip', '示例行，不导入']]);
    expect([p.createCount, p.updateCount, p.issues]).toEqual([0, 0, []]);
    const r = await apply(template, p.planHash);
    expect([r.status, code(r)]).toEqual([422, 'IMPORT_NOTHING']);
    expect((await byCode('PRN-HC-01')).host).toBe('192.168.1.8');
  });
  await step('配置表选进「按表格导入」：拦下来指去这边，一台都不登记', async () => {
    const before = (await devices()).length;
    const file = book([{ code: 'PRN-HC-07', name: '凉菜出单机', brand: '爱普生', model: 'TM-T83III', mac: mac(7), ip: '192.168.1.57' }]);
    for (const url of ['/api/devices/sheet-import/preview', '/api/devices/sheet-import']) {
      const r = await api(ctx.app, ctx.owner, 'POST', url, { ...file, areas: { 出单机配置表: '后厨' }, ...(url.endsWith('preview') ? {} : { planHash: 'a'.repeat(64), clientKey: randomUUID() }) });
      expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([422, 'IMPORT_WRONG_SHEET']);
    }
    expect((await devices()).length).toBe(before);
  });
  await step('反过来：统计表选进这边、认不出表头的、行数太多的都写明原因', async () => {
    const wrong = await api(ctx.app, ctx.owner, 'POST', PREVIEW, { fileName: '统计表.csv', csv: '序号,设备名称,品牌,型号,台数\r\n1,小票机,爱普生,TM-T83III,2' });
    expect([wrong.status, code(wrong)]).toEqual([422, 'IMPORT_WRONG_SHEET']);
    const none = await api(ctx.app, ctx.owner, 'POST', PREVIEW, { fileName: 'x.csv', csv: '名字,数\r\n小票机,1' });
    expect([none.status, code(none)]).toEqual([422, 'IMPORT_COLUMNS']);
    const many = await api(ctx.app, ctx.owner, 'POST', PREVIEW, book(Array.from({ length: 201 }, (_, i) => ({ name: `第 ${i} 台` }))));
    expect([many.status, code(many)]).toEqual([422, 'IMPORT_TOO_MANY']);
  });
});

test('导入设备', async ({ step }) => {
  // PRN-SY-01 换地址，PRN-SY-02 一样，PRN-SY-03 只改 MAC、备注；还有一台没编号的新登记，一台没填 IP
  let file: File;
  let firstHash = '';
  const key = randomUUID();
  let result: PrinterConfigResult;
  let jobs: number[] = [];

  await step('预览什么都不写：新登记、更新、不变、跳过分清楚', async () => {
    await register('PRN-SY-01', { host: '192.168.1.21', port: 9100, note: '收银台左边' });
    await register('PRN-SY-02', { host: '192.168.1.22', port: 9100, options: { mac: mac(2) } });
    await register('PRN-SY-03', { host: '192.168.1.23', port: 9100 });
    await ctx.sql`UPDATE devices SET status = 'online' WHERE code IN ('PRN-SY-01', 'PRN-SY-03')`;
    file = book([
      { code: 'prn-sy-01', mac: 'aa:bb:cc:dd:ee:01', ip: '192.168.1.31' },
      { code: 'PRN-SY-02', mac: mac(2), ip: '192.168.1.22' },
      { code: 'PRN-SY-03', mac: mac(3), ip: '192.168.1.23', note: '换了网卡' },
      { name: '吧台出单机', brand: '爱普生', model: 'M352A', area: '水吧', mac: mac(4), ip: '192.168.1.34', paper: '80mm' },
      { code: 'PRN-SY-09', name: '还没装的' },
    ]);
    const before = await devices();
    const p = await preview(file);
    expect(p.issues).toEqual([]);
    expect(p.rows.map((r) => [r.action, r.code, r.dropsJobs])).toEqual([
      ['update', 'PRN-SY-01', true],
      ['same', 'PRN-SY-02', false],
      ['update', 'PRN-SY-03', false],
      ['create', 'PRN-SB-01', false],
      ['skip', 'PRN-SY-09', false],
    ]);
    expect([p.createCount, p.updateCount, p.sameCount, p.skipCount, p.bindCount]).toEqual([1, 2, 1, 1, 0]);
    expect(await devices()).toEqual(before);
    firstHash = p.planHash;
  });

  await step('写入：新登记的按网口直连，更新的版本加一、换地址的回到未知，空着的备注没动；排着的单只有换地址的那台记失败', async () => {
    const [a, b] = [await byCode('PRN-SY-01'), await byCode('PRN-SY-03')];
    jobs = [await waitingJob(a.id), await waitingJob(b.id)];
    const r = await apply(file, firstHash, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    result = r.body;
    expect(result).toMatchObject({ replayed: false, created: ['PRN-SB-01'], updated: ['PRN-SY-01', 'PRN-SY-03'], bound: 0 });
    expect(await byCode('PRN-SY-01')).toMatchObject({ host: '192.168.1.31', port: 9100, version: a.version + 1, status: 'unknown', note: '收银台左边', options: { paperWidth: 80, mac: mac(1) } });
    expect(await byCode('PRN-SY-03')).toMatchObject({ version: b.version + 1, status: 'online', note: '换了网卡', options: { mac: mac(3) } });
    const created = await byCode('PRN-SB-01');
    expect(created).toMatchObject({
      name: '吧台出单机',
      kind: 'printer',
      brand: '爱普生',
      model: 'TM-T83III',
      area: '水吧',
      connection: 'network',
      host: '192.168.1.34',
      port: 9100,
      enabled: true,
      catalogKey: 'tmt83',
    });
    expect(created.options).toEqual({ paperWidth: 80, mac: mac(4) });
    expect(await jobOf(jobs[0]!)).toEqual({ status: 'failed', errorCode: 'DEVICE_CHANGED' });
    expect(await jobOf(jobs[1]!)).toEqual({ status: 'waiting', errorCode: null });
    const [audit] = await ctx.sql<{ detail: { summary: string; clientKey: string; created: string[]; updated: string[] } }[]>`SELECT detail FROM audit_logs WHERE id = ${result.id}`;
    expect(audit!.detail).toMatchObject({ clientKey: key, created: ['PRN-SB-01'], updated: ['PRN-SY-01', 'PRN-SY-03'] });
    expect(audit!.detail.summary).toContain('按出单机配置表导入（出单机配置表.xlsx）：新登记 1 台');
    expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'device_updated' AND target_id IN (${a.id}, ${b.id}) AND detail->'after'->>'fileName' = '出单机配置表.xlsx'`).length).toBe(2);
  });

  await step('同一份再导：编号空着的按 MAC 认到刚登记的那台，全部不变', async () => {
    const p = await preview(file);
    expect(p.rows.map((r) => r.action)).toEqual(['same', 'same', 'same', 'same', 'skip']);
    expect(p.rows[3]).toMatchObject({ code: 'PRN-SB-01', matchedByMac: true });
    const r = await apply(file, p.planHash);
    expect([r.status, code(r)]).toEqual([422, 'IMPORT_NOTHING']);
  });

  await step('原样重提回第一次的结果（这时再预览已经没有要改的）；换内容拒绝；查回认得出、写过的不能作废', async () => {
    const replay = await apply(file, firstHash, key);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body).toEqual({ ...result, replayed: true });
    const other = await apply({ ...file, fileName: '另一份.xlsx' }, firstHash, key);
    expect([other.status, code(other)]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${key}?type=device_config`)).body).toEqual({ found: true, abandoned: false, refId: result.id });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${key}/abandon`, { type: 'device_config' })).body).toMatchObject({ found: true, abandoned: false });
    expect((await byCode('PRN-SY-01')).version).toBe(2);
    // 用在单台登记上的编号：不当成这次导入
    const single = randomUUID();
    expect(
      (await api(ctx.app, ctx.owner, 'POST', '/api/devices', { clientKey: single, code: 'PSV-HC-01', name: '打印服务器', kind: 'print_server', area: '后厨', connection: 'network' })).status,
    ).toBe(200);
    const misuse = await apply(file, firstHash, single);
    expect([misuse.status, code(misuse)]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
  });

  await step('只更新、一台都不新登记的一份：编号照样查得回、重提回第一次的结果', async () => {
    const f = book([{ code: 'PRN-SY-02', ip: '192.168.1.42' }]);
    const p = await preview(f);
    const k = randomUUID();
    const r = await apply(f, p.planHash, k);
    expect(r.body).toMatchObject({ replayed: false, created: [], updated: ['PRN-SY-02'] });
    expect((await apply(f, p.planHash, k)).body).toEqual({ ...r.body, replayed: true });
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${k}?type=device_config`)).body).toMatchObject({ found: true, refId: r.body.id });
    // MAC 空着：原来登记的还在
    expect((await byCode('PRN-SY-02')).options.mac).toBe(mac(2));
  });

  await step('预览以后别人改过其中一台：整份不写', async () => {
    const f = book([
      { code: 'PRN-SY-01', ip: '192.168.1.51' },
      { code: 'PRN-SY-02', ip: '192.168.1.52' },
    ]);
    const p = await preview(f);
    await edit('PRN-SY-02', { note: '刚改过' });
    const r = await apply(f, p.planHash);
    expect([r.status, code(r)]).toEqual([409, 'IMPORT_CHANGED']);
    expect((await byCode('PRN-SY-01')).host).toBe('192.168.1.31');
  });

  await step('排在锁后面的那会儿别人改了：醒来重算，拒绝，不按旧的盖回去', async () => {
    const f = book([{ code: 'PRN-SY-01', ip: '192.168.1.51' }]);
    const p = await preview(f);
    const d = await byCode('PRN-SY-01');
    const conn = await ctx.sql.reserve();
    try {
      await conn.unsafe('BEGIN');
      await conn`UPDATE devices SET note = '别人刚改的', version = version + 1 WHERE id = ${d.id}`;
      const pending = apply(f, p.planHash);
      await waitLocked(1);
      await conn.unsafe('COMMIT');
      const r = await pending;
      expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([409, 'IMPORT_CHANGED']);
    } finally {
      await conn.unsafe('ROLLBACK').catch(() => {});
      conn.release();
    }
    expect(await byCode('PRN-SY-01')).toMatchObject({ host: '192.168.1.31', note: '别人刚改的', version: d.version + 1 });
  });

  await step('同一编号、两份内容并发：一笔成、一笔明确拒绝', async () => {
    const a = book([{ code: 'PRN-SY-01', ip: '192.168.1.61' }]);
    const b = book([{ code: 'PRN-SY-01', ip: '192.168.1.62' }]);
    const [pa, pb] = [await preview(a), await preview(b)];
    const k = randomUUID();
    const conn = await ctx.sql.reserve();
    await conn.unsafe('BEGIN');
    await conn`SELECT pg_advisory_xact_lock(hashtextextended(${k}, 0))`;
    const both = Promise.all([apply(a, pa.planHash, k), apply(b, pb.planHash, k)]);
    try {
      await waitLocked(2, 'advisory');
    } finally {
      await conn.unsafe('ROLLBACK');
      conn.release();
    }
    const results = await both;
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(code(results.find((r) => r.status === 409)!)).toBe('IDEMPOTENCY_CONFLICT');
    expect((await byCode('PRN-SY-01')).host).toBe(results[0]!.status === 200 ? '192.168.1.61' : '192.168.1.62');
  });

  await step('作废过的编号拒绝；别家店提交的拒绝；有一处不对整份不写；只有「维护设备」能导', async () => {
    const f = book([{ name: '新的一台', mac: mac(20), ip: '192.168.1.70' }]);
    const p = await preview(f);
    const k = randomUUID();
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${k}/abandon`, { type: 'device_config', summary: '出单机配置表' })).body).toMatchObject({ found: false, abandoned: true });
    const dead = await apply(f, p.planHash, k);
    expect([dead.status, code(dead)]).toEqual([409, 'OP_ABANDONED']);
    const other = await apply(f, p.planHash, randomUUID(), { storeId: 999 });
    expect([other.status, code(other)]).toEqual([409, 'STORE_MISMATCH']);
    const before = (await devices()).length;
    const bad = book([
      { name: '新的一台', mac: mac(20), ip: '192.168.1.70' },
      { name: '写错的', mac: mac(21), ip: '192.168.1.700' },
    ]);
    const bp = await preview(bad);
    expect(bp.issues).toEqual([{ sheet: '出单机配置表', row: 3, message: '「写错的」：当前 IP「192.168.1.700」不对：要写成 192.168.1.50 这样' }]);
    const r = await apply(bad, bp.planHash);
    expect([r.status, code(r)]).toEqual([422, 'IMPORT_INVALID']);
    expect((await devices()).length).toBe(before);
    for (const cookie of [duty, ctx.clerk]) {
      expect((await api(ctx.app, cookie, 'POST', PREVIEW, f)).status).toBe(403);
      expect((await apply(f, p.planHash, randomUUID(), {}, cookie)).status).toBe(403);
    }
  });
});

test('绑出品档口与上级档口', async ({ step }) => {
  const station: Record<string, number> = {};
  const admin = async () => (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.stations;
  const at = async (name: string) => (await admin()).find((s) => s.name === name)!;
  const putStation = (name: string, patch: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station[name]}`, { name, ...patch });

  // 这一组自己登记的三台，单独跑也行
  for (const n of [1, 2, 3]) await register(`PRN-BD-0${n}`, { area: '后厨', host: `192.168.2.2${n}`, port: 9100, options: { mac: mac(60 + n) } });

  await step('新登记和绑定在同一份里：几个档口共用刚建的那台，挂到同一个上级；没写到的不变', async () => {
    for (const name of ['后厨总', '热菜', '凉菜', '面点']) {
      const r = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      station[name] = r.body.stations.find((s) => s.name === name)!.id;
    }
    const rest = (await admin()).filter((s) => !['热菜', '凉菜'].includes(s.name));
    const r = await importAll(book([{ station: '热菜、凉菜', parent: '后厨总', name: '热菜凉菜出单机', area: '后厨', mac: mac(41), ip: '192.168.2.41' }]));
    expect(r.bound).toBe(2);
    const d = await byCode(r.created[0]!);
    for (const name of ['热菜', '凉菜']) expect(await at(name)).toMatchObject({ printerDeviceId: d.id, parentId: station['后厨总'] });
    expect((await admin()).filter((s) => !['热菜', '凉菜'].includes(s.name))).toEqual(rest);
    const [audit] = await ctx.sql<{ summary: string }[]>`
      SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'kitchen_station_saved' AND target_id = ${station['热菜']!} ORDER BY id DESC LIMIT 1`;
    expect(audit!.summary).toBe(`按出单机配置表改出品档口「热菜」，本店出单打印机 不出纸单 → ${d.code}，上级档口 没有 → 后厨总`);
  });

  await step('原来配着另一台的照表换掉，预览写「原来 → 现在」；只改档口的那台设备版本不动', async () => {
    const old = (await devices()).find((d) => d.options.mac === mac(41))!.code;
    const next = await byCode('PRN-BD-01');
    const f = book([{ station: '热菜', code: 'PRN-BD-01', ip: next.host! }]);
    expect((await preview(f)).rows[0]).toMatchObject({ action: 'update', next: null, changes: [{ label: '热菜：出单打印机', from: old, to: 'PRN-BD-01' }] });
    expect(await importAll(f)).toMatchObject({ created: [], updated: ['PRN-BD-01'], bound: 1 });
    expect(await at('热菜')).toMatchObject({ printerDeviceId: next.id, parentId: station['后厨总'] });
    expect((await at('凉菜')).printerDeviceId).not.toBe(next.id);
    expect((await byCode('PRN-BD-01')).version).toBe(next.version);
  });

  await step('档口没有、停用、写了两行、绑到停用的打印机、上级不对：各写一条带行号的，写入 422，一个都没改', async () => {
    expect((await putStation('面点', { active: false })).status).toBe(200);
    const off = await register('PRN-HC-90', { area: '后厨', host: '192.168.2.90' });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/devices/${off.id}/enabled`, { enabled: false, expectedVersion: off.version })).status).toBe(200);
    const before = await admin();
    const f = book([
      { station: '铁板', name: '一', mac: mac(51), ip: '192.168.2.51' },
      { station: '面点', name: '二', mac: mac(52), ip: '192.168.2.52' },
      { station: '凉菜', name: '三', mac: mac(53), ip: '192.168.2.53' },
      { station: '凉菜', name: '四', mac: mac(54), ip: '192.168.2.54' },
      { station: '后厨总', code: 'PRN-HC-90', ip: '192.168.2.90' },
      { station: '热菜', parent: '凉菜', code: 'PRN-BD-01', ip: (await byCode('PRN-BD-01')).host! },
    ]);
    const p = await preview(f);
    expect(p.issues.map((i) => i.row)).toEqual([2, 3, 5, 6, 7]);
    const text = p.issues.map((i) => i.message).join('\n');
    for (const part of ['没有叫「铁板」的出品档口', '「面点」已停用', '档口「凉菜」在第 4 行已经配了另一台', 'PRN-HC-90 已停用', '「凉菜」自己是分档口']) expect(text).toContain(part);
    const r = await apply(f, p.planHash);
    expect([r.status, code(r)]).toEqual([422, 'IMPORT_INVALID']);
    expect(await admin()).toEqual(before);
  });

  await step('预览以后在餐饮设置里换了打印机：整份不写，设备也没改', async () => {
    const f = book([{ station: '热菜', code: 'PRN-BD-02', ip: '192.168.2.62' }]);
    const p = await preview(f);
    const host = (await byCode('PRN-BD-02')).host;
    expect((await putStation('热菜', { printerDeviceId: (await byCode('PRN-BD-03')).id })).status).toBe(200);
    const r = await apply(f, p.planHash);
    expect([r.status, code(r)]).toEqual([409, 'IMPORT_CHANGED']);
    expect((await byCode('PRN-BD-02')).host).toBe(host);
  });

  await step('等不到档口的锁：回忙碌，设备、档口、操作编号都没写；放开以后原编号重提成功', async () => {
    const f = book([
      { station: '热菜', code: 'PRN-BD-02', ip: '192.168.2.72' },
      { name: '一起登记的', mac: mac(73), ip: '192.168.2.73' },
    ]);
    const p = await preview(f);
    const [before, printer, total] = [await byCode('PRN-BD-02'), (await at('热菜')).printerDeviceId, (await devices()).length];
    const k = randomUUID();
    const conn = await ctx.sql.reserve();
    try {
      await conn.unsafe('BEGIN');
      await conn`SELECT id FROM kitchen_stations WHERE id = ${station['热菜']!} FOR UPDATE`;
      const busy = await apply(f, p.planHash, k);
      expect([busy.status, code(busy)], JSON.stringify(busy.body)).toEqual([409, 'BUSY']);
    } finally {
      await conn.unsafe('ROLLBACK');
      conn.release();
    }
    expect(await byCode('PRN-BD-02')).toMatchObject({ host: before.host, version: before.version });
    expect((await at('热菜')).printerDeviceId).toBe(printer);
    expect((await devices()).length).toBe(total);
    expect(await opCount(k)).toBe(0);
    const ok = await apply(f, p.planHash, k);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ replayed: false, updated: ['PRN-BD-02'], bound: 1 });
    expect((await at('热菜')).printerDeviceId).toBe(before.id);
  });

  await step('只给了「维护设备」、没有餐饮设置的人：能导设备，不能借导入改档口', async () => {
    const roles = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/permissions')).body.effective.duty_manager as string[];
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/permissions', { roles: { duty_manager: [...roles, 'device.manage'] } })).status).toBe(200);
    const bind = book([{ station: '凉菜', code: 'PRN-BD-03', ip: '192.168.2.83' }]);
    const p = await preview(bind, duty);
    expect(p.issues.map((i) => i.message).join()).toContain('没有「餐饮设置」权限');
    // 拿店主预览的摘要来写也不行：写入时按提交的人重算
    const r = await apply(bind, (await preview(bind)).planHash, randomUUID(), {}, duty);
    expect([r.status, code(r)]).toEqual([422, 'IMPORT_INVALID']);
    const plain = book([{ code: 'PRN-BD-03', ip: '192.168.2.83' }]);
    const ok = await apply(plain, (await preview(plain, duty)).planHash, randomUUID(), {}, duty);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await byCode('PRN-BD-03')).host).toBe('192.168.2.83');
  });
});
