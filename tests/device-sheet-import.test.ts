// 设备按表格导入（店主 2026-12-16，@shared/device-sheet、device-sheet-import.ts）：
//   · 预览什么都不写：一个部门一张工作表、合计行与说明页不读，电视、电脑、未到货的跳过并写明原因；认不出区域的部门要选；
//   · 导入：每台一个编号（类型 + 区域 + 序号）、名称带部门、型号与接法按认出来的、表里的序号与用途进备注、对得上采购清单的算进对数；
//   · 预览以后有人登记了同区域同型号的设备：摘要对不上拒绝（IMPORT_CHANGED），重新预览只补差的；
//   · 操作编号（业务类型 device_create）：原样重提回第一次的结果，同一编号换内容拒绝（含并发），查回认得出、写过的不能作废，
//     作废过的编号拒绝；别家店提交的拒绝；
//   · 同一份表再导一次什么都不建（IMPORT_NOTHING）；台数不对整份不写；没有表头拒绝；只有一张表（CSV）按「使用部门」分；只有「维护设备」能导。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DeviceSheetPreview, DeviceSheetResult } from '../src/shared/device-sheet';
import type { Device, DeviceOverview } from '../src/shared/devices';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
let duty: string;

const HEAD = ['序号', '设备名称', '设备类别', '品牌', '型号', '台数', '用途', '使用部门', '存放位置', '备注'];
type Line = (string | number)[];
const QIANTING: Line[] = [
  [1, '台式电脑', '电脑', '某品牌', '', 2, '收银结账', '前厅部', '收银台', ''],
  [2, '手牌感应器', '', '', 'RC300', 3, '刷手牌', '前厅部', '收银台', ''],
  [3, '爱普生打印机', '打印机', '爱普生', 'TM-T83lll', 2, '账单打印', '前厅部', '收银台', ''],
  [4, '扫码支付盒', '', '商米', '小闪2', 2, '', '前厅部', '', ''],
];
const KANGMEI: Line[] = [
  [1, '沙发电视', '', '某牌', 'A1', 20, '', '', '休息大厅', ''],
  [2, '智能移动终端', '', '商米', 'L3NFC版', 2, '', '', '', ''],
  [3, '小票打印机', '', '爱普生', 'TM-T83III', 1, '', '', '', '未到货'],
];
const GONGCHENG: Line[] = [[1, '扫码枪', '', '', '', 1, '', '', '', '']];
/** 门店的统计表：每张表第一行是标题，第二行表头，最后一行合计；另有一张说明页 */
const book = (sheets: [string, Line[]][]) =>
  buildWorkbook([
    { name: '说明', widths: [20], rows: [{ cells: ['一个部门一张表'] }] },
    ...sheets.map(([name, lines]) => ({
      name,
      widths: HEAD.map(() => 12),
      rows: [{ cells: ['电子设备统计表'] }, { cells: HEAD }, ...lines.map((cells) => ({ cells })), { cells: ['合计', '', '', '', '', lines.reduce((n, l) => n + Number(l[5]), 0)] }],
    })),
  ]).toString('base64');
const FILE = {
  fileName: '电子设备统计表.xlsx',
  xlsxBase64: book([
    ['前厅部', QIANTING],
    ['康美部', KANGMEI],
    ['工程部', GONGCHENG],
  ]),
};

const preview = async (file: Record<string, unknown>, cookie = ctx.owner) => {
  const r = await api<DeviceSheetPreview>(ctx.app, cookie, 'POST', '/api/devices/sheet-import/preview', file);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const apply = (file: Record<string, unknown>, planHash: string, clientKey: string = randomUUID(), extra: Record<string, unknown> = {}) =>
  api<DeviceSheetResult>(ctx.app, ctx.owner, 'POST', '/api/devices/sheet-import', { ...file, planHash, clientKey, ...extra });
const devices = async () => (await api<Device[]>(ctx.app, ctx.owner, 'GET', '/api/devices')).body;
const codes = (p: DeviceSheetPreview) => p.rows.flatMap((r) => r.create.map((c) => c.code));

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
});
afterAll(async () => {
  await ctx?.close();
});

test('按表格导入设备', async ({ step }) => {
  const AREAS = { 工程部: '后厨' };
  let key = '';
  let firstHash = '';
  let result: DeviceSheetResult;

  await step('预览什么都不写：跳过的写原因，认不出区域的部门要选', async () => {
    const p = await preview(FILE);
    expect(p.sheets.map((s) => [s.name, s.read])).toEqual([
      ['说明', false],
      ['前厅部', true],
      ['康美部', true],
      ['工程部', true],
    ]);
    expect(p.issues.map((i) => i.message)).toEqual(['部门「工程部」认不出登记到哪个区域：请在上面给它选一个区域']);
    expect(p.createCount).toBe(0);
    const ok = await preview({ ...FILE, areas: AREAS });
    expect(ok.issues).toEqual([]);
    expect(ok.departments.map((d) => [d.name, d.area, d.units])).toEqual([
      ['前厅部', '收银', 7],
      ['康美部', '按摩', 2],
      ['工程部', '后厨', 1],
    ]);
    expect(codes(ok)).toEqual(['RDR-SY-01', 'RDR-SY-02', 'RDR-SY-03', 'PRN-SY-01', 'PRN-SY-02', 'SCN-SY-01', 'SCN-SY-02', 'TRM-AM-01', 'TRM-AM-02', 'SCN-HC-01']);
    expect(ok.skippedUnits).toBe(2 + 20 + 1);
    expect(ok.rows.find((r) => r.name === '沙发电视')!.skipReason).toContain('资产与易耗');
    expect(ok.rows.find((r) => r.name === '小票打印机')!.skipReason).toContain('未到货');
    expect(await devices()).toEqual([]);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/devices/sheet-import/preview', { ...FILE, areas: { 工程部: '不存在' } })).status).toBe(400);
  });

  await step('预览以后有人登记了同区域同型号的：摘要对不上拒绝，重新预览只补差的', async () => {
    const before = await preview({ ...FILE, areas: AREAS });
    const manual = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
      clientKey: randomUUID(),
      code: 'RDR-SY-01',
      name: '收银读卡器',
      kind: 'card_reader',
      model: 'RC300',
      area: '收银',
      connection: 'keyboard',
    });
    expect(manual.status, JSON.stringify(manual.body)).toBe(200);
    const stale = await apply({ ...FILE, areas: AREAS }, before.planHash);
    expect([stale.status, code(stale)]).toEqual([409, 'IMPORT_CHANGED']);
    expect((await devices()).length).toBe(1);
    const again = await preview({ ...FILE, areas: AREAS });
    const rc = again.rows.find((r) => r.model === 'RC300')!;
    expect(rc.registered).toBe(1);
    expect(rc.create.map((c) => c.code)).toEqual(['RDR-SY-02', 'RDR-SY-03']);
    expect(again.createCount).toBe(9);
  });

  await step('导入：每台一个编号，名称带部门，型号、接法、备注、对数', async () => {
    const p = await preview({ ...FILE, areas: AREAS });
    key = randomUUID();
    firstHash = p.planHash;
    const r = await apply({ ...FILE, areas: AREAS }, p.planHash, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    result = r.body;
    expect(result.replayed).toBe(false);
    expect(result.created).toEqual(['RDR-SY-02', 'RDR-SY-03', 'PRN-SY-01', 'PRN-SY-02', 'SCN-SY-01', 'SCN-SY-02', 'TRM-AM-01', 'TRM-AM-02', 'SCN-HC-01']);
    const list = await devices();
    expect(list.length).toBe(10);
    const by = (c: string) => list.find((d) => d.code === c)!;
    expect(by('RDR-SY-02')).toMatchObject({
      name: '前厅部 · 手牌感应器 2',
      kind: 'card_reader',
      brand: '普瑞迪',
      model: 'RC300',
      area: '收银',
      connection: 'keyboard',
      catalogKey: 'rc300',
      enabled: true,
    });
    expect(by('RDR-SY-02').note).toBe('按表格导入：电子设备统计表.xlsx · 前厅部 第 4 行（序号 2）；用途 刷手牌；位置 收银台');
    expect(by('PRN-SY-01')).toMatchObject({ kind: 'printer', brand: '爱普生', model: 'TM-T83III', connection: 'network', host: null, options: { paperWidth: 80 }, catalogKey: 'tmt83' });
    expect(by('TRM-AM-01')).toMatchObject({ name: '康美部 · 智能移动终端 1', kind: 'terminal', model: 'L3 NFC 版', area: '按摩', connection: 'none', catalogKey: null });
    expect(by('SCN-HC-01')).toMatchObject({ name: '工程部 · 扫码枪 1', kind: 'scanner', area: '后厨', connection: 'keyboard' });
    // 编号记在第一台上；对数按采购清单（手工登记的那台没有清单行，不算）
    const [first] = await ctx.sql<{ id: number; clientKey: string }[]>`SELECT id, client_key FROM devices WHERE code = 'RDR-SY-02'`;
    expect(first!.clientKey).toBe(key);
    // 页面「结果待确认」重提成功后按 id 认已登记：就是带编号的那一台
    expect(result.id).toBe(Number(first!.id));
    const overview = (await api<DeviceOverview>(ctx.app, ctx.owner, 'GET', '/api/devices/overview')).body;
    expect(overview.catalog.find((c) => c.key === 'rc300')).toMatchObject({ registered: 2 });
    expect(overview.catalog.find((c) => c.key === 'tmt83')).toMatchObject({ registered: 2 });
    const [audit] = await ctx.sql<{ detail: { summary: string; codes: string[] } }[]>`SELECT detail FROM audit_logs WHERE id = ${result.importId}`;
    expect(audit!.detail.codes).toEqual(result.created);
    expect(audit!.detail.summary).toContain('按表格登记设备（电子设备统计表.xlsx）：9 台');
  });

  await step('原样重提回第一次的结果；同一编号换内容拒绝；查回认得出、写过的不能作废', async () => {
    // 页面原样重提带的是当时的摘要（这时再预览已经不一样了），照样回第一次的结果、不多建
    const replay = await apply({ ...FILE, areas: AREAS }, firstHash, key);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body).toEqual({ replayed: true, id: result.id, created: result.created, importId: result.importId });
    expect((await devices()).length).toBe(10);
    const changed = await apply({ ...FILE, areas: { ...AREAS, 康美部: '休息' } }, firstHash, key);
    expect([changed.status, code(changed)]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${key}?type=device_create`)).body).toMatchObject({ found: true, abandoned: false, refId: result.id });
    const abandon = await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${key}/abandon`, { type: 'device_create', summary: '按表格登记设备' });
    expect(abandon.body).toMatchObject({ found: true });
    expect((await devices()).length).toBe(10);
  });

  await step('同一份表再导一次什么都不建', async () => {
    const p = await preview({ ...FILE, areas: AREAS });
    expect(p.createCount).toBe(0);
    expect(p.registeredCount).toBe(10);
    const r = await apply({ ...FILE, areas: AREAS }, p.planHash);
    expect([r.status, code(r)]).toEqual([422, 'IMPORT_NOTHING']);
  });

  await step('作废过的编号拒绝；别家店提交的拒绝', async () => {
    const more = {
      ...FILE,
      xlsxBase64: book([
        ['前厅部', [...QIANTING, [5, 'V3', '', '商米', 'V3 NFC版', 1, '接待', '前厅部', '接待台', '']]],
        ['康美部', KANGMEI],
        ['工程部', GONGCHENG],
      ]),
      areas: AREAS,
    };
    const p = await preview(more);
    expect(codes(p)).toEqual(['TRM-SY-01']);
    const k = randomUUID();
    const abandon = await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${k}/abandon`, { type: 'device_create', summary: '按表格登记设备' });
    expect(abandon.body).toMatchObject({ found: false, abandoned: true });
    const r = await apply(more, p.planHash, k);
    expect([r.status, code(r)]).toEqual([409, 'OP_ABANDONED']);
    const other = await apply(more, p.planHash, randomUUID(), { storeId: 999 });
    expect([other.status, code(other)]).toEqual([409, 'STORE_MISMATCH']);
    expect((await devices()).length).toBe(10);
  });

  await step('同一编号、两份内容并发：一笔成、一笔明确拒绝', async () => {
    const lines: Line[] = [...QIANTING, [5, 'V3', '', '商米', 'V3 NFC版', 1, '接待', '前厅部', '接待台', '']];
    const a = {
      ...FILE,
      xlsxBase64: book([
        ['前厅部', lines],
        ['康美部', KANGMEI],
        ['工程部', GONGCHENG],
      ]),
      areas: AREAS,
    };
    const b = { ...a, fileName: '电子设备统计表（二）.xlsx' };
    const [pa, pb] = [await preview(a), await preview(b)];
    const k = randomUUID();
    // 先拿住这个编号的锁，等两笔都排到锁后面再放
    const conn = await ctx.sql.reserve();
    await conn.unsafe('BEGIN');
    await conn`SELECT pg_advisory_xact_lock(hashtextextended(${k}, 0))`;
    const both = Promise.all([apply(a, pa.planHash, k), apply(b, pb.planHash, k)]);
    for (let i = 0; ; i++) {
      const [w] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'advisory'`;
      if (w!.n >= 2) break;
      if (i > 200) throw new Error('两笔请求没排到锁后面');
      await new Promise((r) => setTimeout(r, 25));
    }
    await conn.unsafe('ROLLBACK');
    conn.release();
    const results = await both;
    const [ok, clash] = [...results].sort((x, y) => x.status - y.status);
    expect([ok!.status, clash!.status]).toEqual([200, 409]);
    expect(code(clash!)).toBe('IDEMPOTENCY_CONFLICT');
    expect(ok!.body.created).toEqual(['TRM-SY-01']);
    expect((await devices()).length).toBe(11);
    // 原样重提（与成的那一笔同样的内容）回第一次的结果，不多建
    const winner = ok === results[0] ? a : b;
    const replay = await apply(winner, winner === a ? pa.planHash : pb.planHash, k);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body).toMatchObject({ replayed: true, created: ['TRM-SY-01'], importId: ok!.body.importId });
    expect((await devices()).length).toBe(11);
    // 用在单台登记上的编号：不当成这次导入
    const single = randomUUID();
    expect(
      (await api(ctx.app, ctx.owner, 'POST', '/api/devices', { clientKey: single, code: 'PSV-HC-01', name: '打印服务器', kind: 'print_server', area: '后厨', connection: 'network' })).status,
    ).toBe(200);
    const misuse = await apply(a, pa.planHash, single);
    expect([misuse.status, code(misuse)]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
  });

  await step('台数不对整份不写；没有表头拒绝；CSV 按「使用部门」分；只有「维护设备」能导', async () => {
    const bad = { fileName: 'x.xlsx', xlsxBase64: book([['前厅部', [[1, '刷卡器', '', '', 'RC300', '两台', '', '', '', '']]]]) };
    const p = await preview(bad);
    expect(p.issues).toEqual([{ sheet: '前厅部', row: 3, message: '「刷卡器」的台数「两台」不对：写 0–200 的整数，空着按 1 台' }]);
    const r = await apply(bad, p.planHash);
    expect([r.status, code(r)]).toEqual([422, 'IMPORT_INVALID']);
    const none = await api(ctx.app, ctx.owner, 'POST', '/api/devices/sheet-import/preview', { fileName: 'x.csv', csv: '名字,数\r\n扫码枪,1' });
    expect([none.status, code(none)]).toEqual([422, 'IMPORT_COLUMNS']);
    const csv = ['设备名称,品牌,型号,台数,使用部门', '扫码支付盒,商米,小闪2,2,娱乐部', '刷卡器,,RC300,1,'].join('\r\n');
    const c = await preview({ fileName: '设备.csv', csv, areas: { 未填部门: '休息' } });
    expect(c.departments.map((d) => [d.name, d.area])).toEqual([
      ['娱乐部', '娱乐'],
      ['未填部门', '休息'],
    ]);
    expect(codes(c)).toEqual(['SCN-YL-01', 'SCN-YL-02', 'RDR-XX-01']);
    for (const cookie of [duty, ctx.clerk]) {
      expect((await api(ctx.app, cookie, 'POST', '/api/devices/sheet-import/preview', FILE)).status).toBe(403);
      expect((await api(ctx.app, cookie, 'POST', '/api/devices/sheet-import', { ...FILE, planHash: 'a'.repeat(64), clientKey: randomUUID() })).status).toBe(403);
    }
  });
});

test('补导时按原编号补齐旧设备的使用部门，不覆盖已有资料', async ({ step }) => {
  const file = {
    fileName: '原始表.xlsx',
    xlsxBase64: book([
      ['娱乐部', [[1, '小票机', '票据打印', '', 'B-32', 3, '出单', '服务组', '柜台', '']]],
      ['出品部', [[1, '电视', '大屏', '', 'S-11', 2, '展示', '后厨组', '后厨', '']]],
    ]),
  };
  const full = { ...file, allDevices: true };
  const before = await preview(file);
  const originalKey = randomUUID();
  const legacy = await apply(file, before.planHash, originalKey);
  expect(legacy.body.created).toHaveLength(3);
  const [first, second, third] = (await devices()).filter((d) => legacy.body.created.includes(d.code));
  const old = async () => (await devices()).find((d) => d.id === first!.id)!;
  const initial = await preview(full);
  await step('有人调拨后旧预览作废，保留已手工维护的资料', async () => {
    const edited = await api(ctx.app, ctx.owner, 'PUT', `/api/devices/${third!.id}`, {
      ...third,
      expectedVersion: third!.version,
      registry: { department: '另一个部门', userDepartment: '手工指定', category: '自定', purpose: '', location: '', only: false },
    });
    expect(edited.status).toBe(200);
    expect((await apply(full, initial.planHash)).status).toBe(409);
    expect((await old()).options.registry).toBeUndefined();
  });
  const p = await preview(full);
  await step('旧设备正被占用时整份回滚，连新增也不写', async () => {
    expect(p.createCount).toBe(2);
    expect(p.rows[0]!.backfill?.map((d) => d.code).sort()).toEqual([first!.code, second!.code].sort());
    const conn = await ctx.sql.reserve();
    try {
      await conn.unsafe('BEGIN');
      await conn`SELECT id FROM devices WHERE id = ${second!.id} FOR UPDATE`;
      const busy = await apply(full, p.planHash);
      expect([busy.status, code(busy)]).toEqual([409, 'IMPORT_CHANGED']);
    } finally {
      await conn.unsafe('ROLLBACK');
      conn.release();
    }
    expect((await old()).options.registry).toBeUndefined();
    expect((await preview(full)).createCount).toBe(2);
  });
  await step('只补登记字段，保留编号、设置和原操作编号，重提与重导均不会重复写', async () => {
    const key = randomUUID();
    const added = await apply(full, p.planHash, key);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const d = await old();
    expect(d).toMatchObject({ code: first!.code, name: first!.name, connection: first!.connection, options: first!.options, version: first!.version + 1 });
    expect(d.options.registry).toMatchObject({ department: '娱乐部', userDepartment: '服务组', category: '票据打印', location: '柜台', source: { row: 3, quantity: 3 } });
    expect((await devices()).find((v) => v.id === third!.id)?.options.registry?.userDepartment).toBe('手工指定');
    expect((await apply(full, p.planHash, key)).body.replayed).toBe(true);
    expect((await apply(file, before.planHash, originalKey)).body.replayed).toBe(true);
    expect((await old()).version).toBe(d.version);
    expect((await preview(full)).createCount).toBe(0);
  });
});

test('全表逐台登记、调拨、确认到货与可恢复删除', async ({ step }) => {
  const file = {
    fileName: '一机一号.xlsx',
    allDevices: true,
    xlsxBase64: book([
      [
        '男宾部',
        [
          [1, '屏幕', '电视', '某牌', 'T-9', 100, '展示', '大厅', '一区', ''],
          [2, '读卡器', '', '', 'RC300', 2, '读卡', '一组', '', ''],
        ],
      ],
      [
        '女宾部',
        [
          [1, '读卡器', '', '', 'RC300', 2, '读卡', '二组', '', ''],
          [2, '屏幕', '电视', '某牌', 'T-9', 2, '展示', '大厅', '二区', '未到货'],
        ],
      ],
    ]),
  };
  const p = await preview(file);
  const codesBefore = codes(p);
  const byCode = async (c: string) => (await devices()).find((d) => d.code === c)!;
  const change = (d: Device, action: string) => api<Device>(ctx.app, ctx.owner, 'POST', `/api/devices/${d.id}/enabled`, { enabled: action !== 'remove', action, expectedVersion: d.version });
  const first = codesBefore[0]!;
  const last = codesBefore.at(-1)!;
  await step('两部门同区同型号各记足台数，100 台不同号，另 2 台待确认，重导不重复', async () => {
    expect(p.issues).toEqual([]);
    expect([p.createCount, new Set(codesBefore).size, p.skippedUnits]).toEqual([106, 106, 0]);
    expect(p.departments.map((d) => d.units)).toEqual([102, 4]);
    const result = await apply(file, p.planHash);
    expect(result.status).toBe(200);
    expect(result.body.created).toEqual(codesBefore);
    expect((await preview(file)).createCount).toBe(0);
    const rows = (await devices()).filter((d) => codesBefore.includes(d.code));
    expect(rows.filter((d) => d.options.registry?.department === '女宾部' && d.model === 'RC300')).toHaveLength(2);
    expect((await byCode(first)).options.registry).toMatchObject({
      department: '男宾部',
      userDepartment: '大厅',
      only: true,
      location: '一区',
      source: { sheet: '男宾部', row: 3, unit: 1, quantity: 100 },
    });
    const overview = (await api<DeviceOverview>(ctx.app, ctx.owner, 'GET', '/api/devices/overview')).body;
    expect(overview.devices.filter((d) => codesBefore.includes(d.code))).toHaveLength(4);
    expect(
      (
        await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
          clientKey: randomUUID(),
          code: 'RD-FOO',
          name: '挂载测试',
          kind: 'card_reader',
          area: '收银',
          connection: 'keyboard',
          hostDeviceCode: first,
        })
      ).status,
    ).toBe(400);
  });
  await step('修改只动一台，重导不会抹去调拨或补出另一台', async () => {
    const d = await byCode(first);
    const r = await api<Device>(ctx.app, ctx.owner, 'PUT', `/api/devices/${d.id}`, {
      ...d,
      expectedVersion: d.version,
      name: '新名称',
      registry: { ...d.options.registry, department: '接待部', location: '门厅', source: { key: '不能伪造' } },
    });
    expect(r.status).toBe(200);
    expect(r.body.options.registry?.source).toEqual(d.options.registry?.source);
    expect((await byCode(first)).options.registry).toMatchObject({ department: '接待部', location: '门厅' });
    expect((await byCode(codesBefore[1]!)).options.registry?.department).toBe('男宾部');
    expect((await preview(file)).createCount).toBe(0);
    expect((await change(d, 'remove')).status).toBe(409);
  });
  await step('删除后保留号，不能靠编辑或重导绕过，恢复仍为同一台', async () => {
    const d = await byCode(first);
    const removed = await change(d, 'remove');
    expect(removed.body).toMatchObject({ enabled: false, options: { archived: 'enabled' } });
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/devices/${d.id}`, { ...d, expectedVersion: removed.body.version })).status).toBe(409);
    expect((await preview(file)).createCount).toBe(0);
    const restored = await change(removed.body, 'restore');
    expect(restored.body).toMatchObject({ id: d.id, enabled: true, code: first, name: '新名称' });
    expect(restored.body.options.archived).toBeUndefined();
  });
  await step('未到货仍有编号，单台确认到货后状态独立', async () => {
    const d = await byCode(last);
    expect(d).toMatchObject({ enabled: false, options: { registry: { pending: '未到货' } } });
    const arrived = await change(d, 'arrive');
    expect(arrived.body.enabled).toBe(true);
    expect(arrived.body.options.registry?.pending).toBeUndefined();
    expect((await byCode(codesBefore.at(-2)!)).enabled).toBe(false);
    expect((await preview(file)).createCount).toBe(0);
  });
  await step('有关联的终端和杯贴打印机先解除关联，删除后不能被挂靠', async () => {
    const add = async (code: string, kind: string, connection: string, hostDeviceCode?: string) =>
      api<Device>(ctx.app, ctx.owner, 'POST', '/api/devices', { clientKey: randomUUID(), code, name: code, kind, connection, area: '收银', hostDeviceCode });
    const host = (await add('T-REG', 'terminal', 'none')).body;
    const reader = (await add('R-REG', 'card_reader', 'keyboard', host.code)).body;
    expect(code(await change(host, 'remove'))).toBe('DEVICE_IN_USE');
    const deletedReader = await change(reader, 'remove');
    expect(deletedReader.status).toBe(200);
    expect((await change(host, 'remove')).status).toBe(200);
    expect((await add('R-REG-2', 'card_reader', 'keyboard', host.code)).status).toBe(400);
    expect(code(await change(deletedReader.body, 'restore'))).toBe('DEVICE_IN_USE');
    const label = (await add('L-REG', 'label_printer', 'network')).body;
    const [staff] = await ctx.sql`SELECT id FROM staff ORDER BY id LIMIT 1`;
    await ctx.sql`INSERT INTO cup_label_settings (device_id,updated_by) VALUES (${label.id},${staff!.id}) ON CONFLICT(store_id) DO UPDATE SET device_id=EXCLUDED.device_id`;
    expect(code(await change(label, 'remove'))).toBe('DEVICE_IN_USE');
  });
});
