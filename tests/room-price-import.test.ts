// 房间价格表 5d-3（docs/ROOM_PRICE_TABLE.md 第 6 节，JG10、JG13、JG14、JG24）：照店里的表导入、以表为准，接上数据库走一遍。
//   · 预览只读：中文房号没确认、新建的房没地方放、有人在用的房要停用的，整份不写；斯诺克这种价标黄；
//   · 导入带操作编号：原样重提回原来那一次；预览以后变了的拒绝；
//   · 导出再导回差异为空；表里拿掉的行、房停用并标删除。
// 全部是合成数据（店主的《房间价格_优化版1》不进仓库）。

import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomPriceImportPreview, RoomPriceTableView } from '../src/shared/room-groups';
import { hashRequest } from '../src/server/lib/idempotency';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let floor = 0;
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;

const HEADER = ['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号'];
const MASSAGE = '按摩期间免费；按摩结束免费30分钟';
const ROWS = [
  ['按摩房', '单人按摩房', '1', '2', MASSAGE, '88', '499', '0点后开始卖过夜', 'M301、M302'],
  ['', '双人按摩房', '2', '1', MASSAGE, '128', '699', '', 'M303'],
  ['足浴包房', '四人足浴包房', '4', '3', '188/2小时', '88', '799/12H', '', 'F301—F303'],
  ['台球', '台球', '1', '2', '29/1小时', '29', '', '', '台球01、台球02'],
  ['斯诺克', '斯诺克', '1', '1', '19/1小时', '59.9', '', '', 'SNK01'],
];
const csvOf = (rows: string[][]) => [['房间价格表'], HEADER, ...rows].map((r) => r.map((c) => (/[,"\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');

const preview = (csv: string, extra: object = {}) => api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: '房间价格.csv', csv, ...extra });
const apply = (csv: string, p: RoomPriceImportPreview, extra: object = {}, clientKey = randomUUID()) =>
  api<{ replayed: boolean; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import', { fileName: '房间价格.csv', csv, digest: p.digest, clientKey, ...extra });

beforeAll(async () => {
  ctx = await setup();
  const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L8', '合成八楼') RETURNING id`;
  floor = Number(f!.id);
});
afterAll(async () => ctx?.close());

describe('价格表导入（以表为准）', () => {
  const codes = { 台球01: 'TQ01', 台球02: 'TQ02' };

  it('预览：中文房号要确认、新建的房要选楼层；斯诺克的价标黄；前台岗位不能导', async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/room-price-table/import/preview', { fileName: 'x.csv', csv: csvOf(ROWS) })).status).toBe(403);
    const first = await preview(csvOf(ROWS));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.ok).toBe(false);
    expect(first.body.namedRooms).toEqual([
      { row: 6, name: '台球01', suggested: 'TQ01' },
      { row: 6, name: '台球02', suggested: 'TQ02' },
    ]);
    expect(first.body.blocked.map((b) => b.reason).join('\n')).toMatch(/台球01」还没确认编号/);
    expect(first.body.issues.some((i) => i.level === 'warn' && /写反/.test(i.message))).toBe(true);

    const ok = (await preview(csvOf(ROWS), { codes, floorId: floor })).body;
    expect(ok.ok, JSON.stringify(ok.blocked)).toBe(true);
    expect(ok.newGroups).toEqual(['按摩房', '足浴包房', '台球', '斯诺克']);
    expect(ok.newRooms.map((r) => r.code).sort()).toEqual(['F301', 'F302', 'F303', 'M301', 'M302', 'M303', 'SNK01', 'TQ01', 'TQ02']);
    expect(ok.skus.map((s) => s.how)).toEqual(['new', 'new', 'new', 'new', 'new']);
  });

  it('导入：建好组、行、房；原样重提回原来那一次；预览以后变了拒绝', async () => {
    const csv = csvOf(ROWS);
    const p = (await preview(csv, { codes, floorId: floor })).body;
    const stale = await apply(csv, { ...p, digest: '0'.repeat(64) }, { codes, floorId: floor });
    expect([stale.status, code(stale)]).toEqual([409, 'IMPORT_CHANGED']);
    const key = randomUUID();
    const r = await apply(csv, p, { codes, floorId: floor }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const t = r.body.table;
    expect(t.groups.map((g) => g.name)).toEqual(['按摩房', '足浴包房', '台球', '斯诺克']);
    const massage = t.groups[0]!;
    expect(massage).toMatchObject({ department: 'kangmei', dispatchTechnician: true });
    expect(massage.rows.map((x) => [x.name, x.plan?.mode, x.rooms.map((m) => m.code).sort()])).toEqual([
      ['单人按摩房', 'massage', ['M301', 'M302']],
      ['双人按摩房', 'massage', ['M303']],
    ]);
    const pool = t.groups.find((g) => g.name === '台球')!.rows[0]!;
    expect(pool.rooms.map((m) => [m.code, m.displayName])).toEqual([
      ['TQ01', '台球01'],
      ['TQ02', '台球02'],
    ]);
    const again = await apply(csv, p, { codes, floorId: floor }, key);
    expect([again.status, again.body.replayed]).toEqual([200, true]);
    const [cnt] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_type_imports WHERE client_key = ${key}`;
    expect(cnt!.n).toBe(1);
    // 改动记录写「导入《文件名》」
    const [log] = await ctx.sql<{ note: string }[]>`SELECT note FROM room_price_changes WHERE action = 'import' ORDER BY id LIMIT 1`;
    expect(log!.note).toBe('导入《房间价格.csv》');
  });

  it('导出再导回：差异为空', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/room-price-table/export', headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    const back = (
      await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: '房间价格表.xlsx', xlsxBase64: res.rawPayload.toString('base64') })
    ).body;
    expect(back.ok, JSON.stringify([back.blocked, back.issues.filter((i) => i.level === 'error')])).toBe(true);
    expect([back.newGroups, back.newRows, back.changedCells, back.newRooms, back.movedRooms, back.disabledRooms, back.disabledRows]).toEqual([[], [], [], [], [], [], []]);
  });

  it('补人数（店主 2026-12-18，RF37）：台账里几人间空着的房照这一行补上，已经设了的不改；预览以后有人设了人数的拒绝', async () => {
    await ctx.sql`UPDATE spaces SET capacity = NULL WHERE code IN ('M303', 'F301')`;
    await ctx.sql`UPDATE spaces SET capacity = 3 WHERE code = 'F302'`;
    const csv = csvOf(ROWS);
    const p = (await preview(csv, { codes })).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.filledCapacity).toEqual([
      { code: 'M303', group: '按摩房', name: '双人按摩房', capacity: 2 },
      { code: 'F301', group: '足浴包房', name: '四人足浴包房', capacity: 4 },
    ]);
    expect([p.changedCells, p.newRooms, p.movedRooms, p.disabledRooms]).toEqual([[], [], [], []]);
    // 预览以后有人在后台把 F301 设成了 2 人间：锁里重算对不上，整份不写，F301 照后台设的
    await ctx.sql`UPDATE spaces SET capacity = 2 WHERE code = 'F301'`;
    const stale = await apply(csv, p, { codes });
    expect([stale.status, code(stale)]).toEqual([409, 'IMPORT_CHANGED']);
    const [m303] = await ctx.sql<{ capacity: number | null }[]>`SELECT capacity FROM spaces WHERE code = 'M303'`;
    expect(m303!.capacity).toBeNull();

    await ctx.sql`UPDATE spaces SET capacity = NULL WHERE code = 'F301'`;
    const p2 = (await preview(csv, { codes })).body;
    const before = await ctx.sql<{ code: string; version: number }[]>`SELECT code, version FROM spaces WHERE code IN ('M303', 'F301', 'F302') ORDER BY code`;
    const r = await apply(csv, p2, { codes });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const after = await ctx.sql<{ code: string; capacity: number | null; version: number }[]>`
      SELECT code, capacity, version FROM spaces WHERE code IN ('M303', 'F301', 'F302') ORDER BY code`;
    expect(after.map((x) => [x.code, x.capacity === null ? null : Number(x.capacity)])).toEqual([
      ['F301', 4],
      ['F302', 3],
      ['M303', 2],
    ]);
    // 补上的升版本（页面上拿着旧版本号的改人数照旧被拦），没动的不升
    const ver = Object.fromEntries(before.map((x) => [x.code, Number(x.version)]));
    expect(after.map((x) => Number(x.version) - ver[x.code]!)).toEqual([1, 0, 1]);
    const [audit] = await ctx.sql<{ detail: { summary: string; filledCapacity?: Record<string, number> } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'room_price_table' AND target_type = 'room_type_import' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toMatch(/补人数 2 间/);
    expect(audit!.detail.filledCapacity).toEqual({ M303: 2, F301: 4 });
    // 补过以后再导：没有要补的
    expect((await preview(csv, { codes })).body.filledCapacity).toEqual([]);
  });

  it('以表为准：表里拿掉的行与房停用并标删除；有人在用的房要停用，整份不写并列出房号', async () => {
    // M303 有人在用
    await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 2, width: 3, zone: 'female' });
    const v = await api<{ visits: { id: number }[] }>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'P001', zone: 'female' }] });
    const [m303] = await ctx.sql<{ id: number }[]>`SELECT id FROM spaces WHERE code = 'M303'`;
    const [stay] = await ctx.sql<{ id: number }[]>`
      INSERT INTO wormhole_stays (space_id, visit_id, gender, open_key, opened_at, opened_by)
      VALUES (${m303!.id}, ${v.body.visits[0]!.id}, 'female', ${randomUUID()}, now(), ${ctx.ownerId}) RETURNING id`;
    const fewer = csvOf(ROWS.filter((r) => r[1] !== '双人按摩房' && r[1] !== '斯诺克'));
    const busy = (await preview(fewer, { codes })).body;
    expect(busy.ok).toBe(false);
    expect(busy.blocked).toContainEqual(expect.objectContaining({ code: 'M303', reason: expect.stringMatching(/有人在用，不能停用/) }));
    expect(busy.disabledRows).toEqual([
      { group: '按摩房', name: '双人按摩房' },
      { group: '斯诺克', name: '斯诺克' },
    ]);
    expect(busy.disabledGroups).toEqual(['斯诺克']);

    await ctx.sql`UPDATE wormhole_stays SET status = 'closed', closed_at = now(), closed_by = ${ctx.ownerId} WHERE id = ${stay!.id}`;
    const p = (await preview(fewer, { codes })).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    const r = await apply(fewer, p, { codes });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.table.groups.map((g) => g.name)).toEqual(['按摩房', '足浴包房', '台球']);
    const gone = await ctx.sql<{ code: string; active: boolean; deleted: boolean }[]>`
      SELECT code, active, deleted_at IS NOT NULL AS deleted FROM spaces WHERE code IN ('M303', 'SNK01') ORDER BY code`;
    expect(gone).toEqual([
      { code: 'M303', active: false, deleted: true },
      { code: 'SNK01', active: false, deleted: true },
    ]);

    // 同一房号以后再写回来：按原来那一间恢复
    const back = (await preview(csvOf(ROWS), { codes })).body;
    expect(back.restoredRooms.sort()).toEqual(['M303', 'SNK01']);
    expect(back.ok, JSON.stringify(back.blocked)).toBe(true);
  });
});

describe('房型进商品库（第 6.3 节，JG27）', () => {
  it('价目表里同名的旧房型条目已有编码的沿用（对上档案），别的按组头的类目新发；不收的不进商品库；导出带编码', async () => {
    const { syncProductLibrary } = await import('../src/server/modules/product-library/sync');
    const [set] = await ctx.sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
    await ctx.sql`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, item_code, sort_order)
      VALUES (${set!.id}, 'room', 'party_room', '轰趴房', 'single', 99900, 360, 'FX0907', 1)`;
    await syncProductLibrary(ctx.sql);
    // 2026-12-19：全品类价目表的「房间价格」表已下线，不再作为独立的 price_entry 进商品库；
    // 轰趴房等房型在「房间 → 价格表」导入时仍会沿用旧价目表里的编码 FX0907。
    expect(await ctx.sql`SELECT 1 FROM product_skus WHERE source_kind = 'price_entry' AND source_key = 'FX0907'`).toHaveLength(0);

    const rows = [...ROWS, ['轰趴房', '轰趴房', '20', '1', '999/6小时', '1599/12小时', '', '', 'P201'], ['休息大厅', '休息大厅', '1', '', '免费', '', '', '', '待补充']];
    const codes = { 台球01: 'TQ01', 台球02: 'TQ02' };
    const p = (await preview(csvOf(rows), { codes, floorId: floor })).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.skus.find((s) => s.name === '轰趴房')).toMatchObject({ how: 'link', code: 'FX0907', from: '轰趴房' });
    expect(p.skus.find((s) => s.name === '休息大厅')).toMatchObject({ how: 'none', code: null });
    expect((await apply(csvOf(rows), p, { codes, floorId: floor })).status).toBe(201);

    await syncProductLibrary(ctx.sql);
    const skus = await ctx.sql<{ name: string; sku: string | null; category: string | null }[]>`
      SELECT s.name, s.sku_code AS sku, c.code AS category FROM product_skus s LEFT JOIN product_categories c ON c.id = s.category_id
      WHERE s.source_kind = 'room_category' AND NOT s.gone ORDER BY s.name`;
    const of = (n: string) => skus.find((x) => x.name === n);
    expect(of('轰趴房')).toMatchObject({ sku: 'FX0907', category: 'FX-03' });
    expect(of('单人按摩房')).toMatchObject({ category: 'FX-01', sku: expect.stringMatching(/^FX\d{4}$/) });
    expect(of('台球')).toMatchObject({ category: 'YL-02', sku: expect.stringMatching(/^YL\d{4}$/) });
    expect(of('休息大厅')).toBeUndefined();
    // 旧条目那一行改挂到房型上了：价目表条目不再单独占一个编码
    expect(await ctx.sql`SELECT 1 FROM product_skus WHERE source_kind = 'price_entry' AND source_key = 'FX0907'`).toHaveLength(0);

    // 导出带编码；导回按编码对上：在 Excel 里改了名也是同一行
    const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/room-price-table/export', headers: { cookie: ctx.owner } });
    const back = (
      await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: '房间价格表.xlsx', xlsxBase64: res.rawPayload.toString('base64') })
    ).body;
    expect(back.skus.find((s) => s.name === '轰趴房')).toMatchObject({ how: 'keep', code: 'FX0907' });
    expect([back.newRows, back.changedCells, back.disabledRows]).toEqual([[], [], []]);
  });
});

describe('导入框里改格子（店主 2026-12-18：上传有问题在流程里解决，不跳出流程）', () => {
  // 接着上面：系统里已经是 ROWS + 轰趴房 + 休息大厅；双人按摩房（第 4 行）房号、起开价漏填
  const codes = { 台球01: 'TQ01', 台球02: 'TQ02' };
  const full = [...ROWS, ['轰趴房', '轰趴房', '20', '1', '999/6小时', '1599/12小时', '', '', 'P201'], ['休息大厅', '休息大厅', '1', '', '免费', '', '', '', '待补充']];
  const broken = full.map((r) => (r[1] === '双人按摩房' ? ['', '双人按摩房', '2', '1', '', '128', '699', '', ''] : r));
  const fixes = { '4': { 起开价: MASSAGE, '超时每小时/其他时段': '138', 房号: 'M303' } };

  it('预览带回有问题的行与能改的列；框里改好重新预览就能导；改到表里没有的行整份拒绝', async () => {
    const bad = (await preview(csvOf(broken), { codes })).body;
    expect(bad.ok).toBe(false);
    expect(bad.fixColumns).toEqual(['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号']);
    expect(bad.fixRows).toEqual([{ row: 4, cells: expect.objectContaining({ 房间名称: '双人按摩房', 起开价: '', 房号: '', '超时每小时/其他时段': '128' }), fixed: [] }]);

    const good = (await preview(csvOf(broken), { codes, fixes })).body;
    expect(good.ok, JSON.stringify([good.blocked, good.issues.filter((i) => i.level === 'error')])).toBe(true);
    // 改好了也留在框里，看得见改了哪几格
    expect(good.fixRows).toEqual([{ row: 4, cells: expect.objectContaining({ 起开价: MASSAGE, 房号: 'M303', '超时每小时/其他时段': '138' }), fixed: ['起开价', '超时每小时/其他时段', '房号'] }]);
    expect(good.changedCells.map((c) => [c.name, c.field, c.before, c.after])).toEqual([['双人按摩房', '超时每小时/其他时段', '128', '138']]);

    const stray = await preview(csvOf(broken), { codes, fixes: { '99': { 房号: 'M999' } } });
    expect([stray.status, code(stray)]).toEqual([422, 'IMPORT_FIX_ROW']);
    const header = await preview(csvOf(broken), { codes, fixes: { '2': { 房号: 'M999' } } });
    expect([header.status, code(header)]).toEqual([422, 'IMPORT_FIX_ROW']);
    const sku = await preview(csvOf(broken), { codes, fixes: { '4': { SKU编码: 'FX0001' } } });
    // SKU 编码只读（JG27）：框里不给改，硬塞进来的输入校验就拒绝
    expect(sku.status).toBe(400);
  });

  // Codex 审查 #826 的 P1：部署前提交、没收到结果的导入（请求里没有 fixes），部署后按原内容重新提交要拿回原来那一次。
  // 没改格子时摘要、请求散列钉死成加「框里改」以前的算法（照 d0bb0644 以前的 room-price-import.ts 写在这里）
  it('部署前没收到结果的导入：不带改动的请求，摘要与请求散列跟加这一项以前一样，原样重提拿回原结果', async () => {
    const csv = csvOf(full);
    const p = (await preview(csv, { codes })).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    // 以前的预览没有框里改的这几项（fixRows、fixColumns，JG55 的 settingsFixRows）：去掉以后照以前的算法算
    const { digest, fixRows, fixColumns, settingsFixRows, ...old } = p;
    expect([fixRows, fixColumns.length, settingsFixRows]).toEqual([[], 9, []]);
    const legacyDigest = createHash('sha256')
      .update(JSON.stringify({ ...old, fileName: undefined, codes, floorId: null }))
      .digest('hex');
    expect(digest).toBe(legacyDigest);
    // 新页面不改格子时带 fixes: {}、单间设置的 settingsFixes: {}、settingsSkip: []（JG55）：同一个摘要
    expect((await preview(csv, { codes, fixes: {}, floorId: null })).body.digest).toBe(legacyDigest);
    expect((await preview(csv, { codes, fixes: {}, floorId: null, settingsFixes: {}, settingsSkip: [] })).body.digest).toBe(legacyDigest);

    // 旧页面存在本机的原请求：没有 fixes
    const key = randomUUID();
    const first = await apply(csv, p, { codes }, key);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const [op] = await ctx.sql<{ requestHash: string }[]>`SELECT request_hash FROM idempotency_keys WHERE key = ${key}`;
    expect(op!.requestHash).toBe(hashRequest({ fileName: '房间价格.csv', csv, codes, floorId: null, digest }));
    const again = await apply(csv, p, { codes }, key);
    expect([again.status, again.body.replayed]).toEqual([200, true]);
    // 同一笔由新页面带着空的 fixes 重提也认
    const newer = await apply(csv, p, { codes, fixes: {} }, key);
    expect([newer.status, newer.body.replayed]).toEqual([200, true]);
    const newest = await apply(csv, p, { codes, fixes: {}, settingsFixes: {}, settingsSkip: [] }, key);
    expect([newest.status, newest.body.replayed]).toEqual([200, true]);
  });

  it('导入：带同一份改动才认（摘要含改动）；改动记录与审计记下框里改的；同一编号换了改动明确拒绝', async () => {
    const csv = csvOf(broken);
    const noFix = (await preview(csv, { codes })).body;
    const p = (await preview(csv, { codes, fixes })).body;
    // 预览没带改动、导入带了：摘要对不上
    const mixed = await apply(csv, { ...noFix, digest: noFix.digest }, { codes, fixes });
    expect([mixed.status, code(mixed)]).toEqual([409, 'IMPORT_CHANGED']);

    const key = randomUUID();
    const r = await apply(csv, p, { codes, fixes }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const row = r.body.table.groups.flatMap((g) => g.rows).find((x) => x.name === '双人按摩房')!;
    expect(row.rooms.map((m) => m.code)).toEqual(['M303']);
    expect(row.plan).toMatchObject({ mode: 'massage', hourPrice: 13800 });
    const [log] = await ctx.sql<{ note: string }[]>`SELECT note FROM room_price_changes WHERE action = 'import' ORDER BY id DESC LIMIT 1`;
    expect(log!.note).toBe('导入《房间价格.csv》（导入框里改了 3 格）');
    const [audit] = await ctx.sql<{ detail: { fixes?: unknown } }[]>`SELECT detail FROM audit_logs WHERE target_type = 'room_type_import' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.fixes).toEqual(fixes);

    const again = await apply(csv, p, { codes, fixes }, key);
    expect([again.status, again.body.replayed]).toEqual([200, true]);
    const other = await apply(csv, p, { codes, fixes: { '4': { ...fixes['4'], '超时每小时/其他时段': '148' } } }, key);
    expect([other.status, code(other)]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
  });
});
