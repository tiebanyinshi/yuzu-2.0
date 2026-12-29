// 店主 2026-12-16 第 2 批 2g（FJ25、FJ49，docs/ROOM_BILLING_1215.md 第 10 节）：《台位与价格》接上数据库走一遍：
//   · 一种台位在一个消费分区一行：新台位类型照表设成台位、建台位，收费（按时长、按小时）写进开单即占用的规则，同一次、同一条操作记录；
//   · 收费项目按名字认在用的收银项目，餐饮的、没有的报那一行，那一行整行不写；
//   · 「房间 → 台位」的总览与导出：导回来一样都不改；改价、改成不收照表改；
//   · 改收费要「系统设置」权限（店总预览报那一行），店员导不出。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeviceImportResult, SpaceImportPreview } from '../src/shared/space-import';
import type { TablePriceType } from '../src/shared/table-price-sheet';
import type { UsageRules } from '../src/shared/usages';
import { readSheet } from '../src/server/lib/sheet-read';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
let boss: string;
const item: Record<string, number> = {};

beforeAll(async () => {
  ctx = await setup();
  for (const [name, category, price] of [
    ['合成台费', '娱乐', 3900],
    ['合成开台', '娱乐', 1000],
    ['合成简餐', '餐饮', 2800],
  ] as const) {
    item[name] = await addItem(ctx, { name, category, price });
  }
  await createStaff(ctx.sql, { username: 'boss', displayName: '店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  boss = await login(ctx.app, 'boss');
});
afterAll(async () => ctx?.close());

const HEADER = '台位类型,消费分区,台位号,收费方式,收费标准,收费项目,开台费';
const csvOf = (rows: string[]) => [HEADER, ...rows].join('\r\n');
type TablePreview = Extract<SpaceImportPreview, { kind: 'tablePrices' }>;
const preview = async (f: { csv?: string; xlsxBase64?: string }, cookie = ctx.owner) => {
  const r = await api<SpaceImportPreview>(ctx.app, cookie, 'POST', '/api/admin/spaces/import/preview', { fileName: '台位与价格.csv', ...f });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.kind).toBe('tablePrices');
  return r.body as TablePreview;
};
const write = (f: { csv?: string; xlsxBase64?: string }, body: Record<string, unknown> = {}, clientKey = randomUUID()) =>
  api<DeviceImportResult>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/devices/imports', { fileName: '台位与价格.csv', ...f, clientKey, ...body });
const rules = async () => (await api<UsageRules>(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body;
const overview = async () => (await api<{ types: TablePriceType[] }>(ctx.app, ctx.owner, 'GET', '/api/admin/table-prices')).body.types;
const download = async (cookie = ctx.owner) => {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/table-prices/sheet', headers: { cookie } });
  return { status: res.statusCode, xlsxBase64: res.rawPayload.toString('base64') };
};
const space = async (code: string) =>
  (
    await ctx.sql<{ floor: string; zone: string | null; displayName: string; businessType: string; note: string }[]>`
      SELECT f.code AS floor, z.name AS zone, s.display_name, s.business_type, s.note
      FROM spaces s JOIN floors f ON f.id = s.floor_id LEFT JOIN zones z ON z.id = s.zone_id WHERE s.code = ${code}`
  )[0];

const ROWS = [
  '合成台球,三楼,"TQ91—TQ93",按时长,"39/2H，加钟/19.9",合成台费,合成开台',
  '合成PS,三楼,PS91-92,按小时,"20/1H/1H起开，每30分钟",合成台费,不收',
  '合成飞镖,三楼,FB91,按时长,"10/1H，加钟/5",合成简餐,',
  '合成桌游,三楼,ZY91,按小时,20/H,合成没有的项目,',
];
const ZONES = [
  { key: '合成台球@L3', newZone: '合成台球区' },
  { key: '合成PS@L3', later: true },
];

describe('《台位与价格》', () => {
  it('新台位类型照表设成台位、建台位，收费写进开单即占用的规则；收费项目不对的那一行整行不写', async () => {
    const p = await preview({ csv: csvOf(ROWS) });
    expect(p.devices.rows.map((r) => [r.code, r.type, r.state, r.name])).toEqual([
      ['TQ91', '合成台球', 'new', '合成台球 TQ91'],
      ['TQ92', '合成台球', 'new', '合成台球 TQ92'],
      ['TQ93', '合成台球', 'new', '合成台球 TQ93'],
      ['PS91', '合成PS', 'new', '合成PS PS91'],
      ['PS92', '合成PS', 'new', '合成PS PS92'],
    ]);
    expect(p.devices.issues).toEqual([
      { row: 4, message: '收费项目「合成简餐」是餐饮的项目，不能当台费' },
      { row: 5, message: '收费项目「合成没有的项目」不是在用的收银项目：写「消费项目」里的名字' },
    ]);
    expect(p.devices.types.map((t) => [t.name, t.count, t.isTable])).toEqual([
      ['合成台球', 3, false],
      ['合成PS', 2, false],
    ]);
    // 价目表里没有这两种：《台位与价格》自己写收费，不再提「价目表里没有」
    expect(p.devices.notices.join('；')).not.toContain('价目表「娱乐价格」里没有');
    expect(p.fees).toEqual([
      { row: 2, type: '合成台球', before: '不收', after: '39/2H，加钟/19.9 · 记到「合成台费」 · 开台费「合成开台」', changed: true },
      { row: 3, type: '合成PS', before: '不收', after: '20/1H/1H起开，每30分钟 · 记到「合成台费」', changed: true },
    ]);

    expect((await write({ csv: csvOf(ROWS) }, { zones: ZONES })).status).toBe(422);
    const key = randomUUID();
    const r = await write({ csv: csvOf(ROWS) }, { zones: ZONES, skipInvalid: true }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ replayed: false, created: ['TQ91', 'TQ92', 'TQ93', 'PS91', 'PS92'], updated: [], newTypes: ['合成台球', '合成PS'], pricing: null, fees: ['合成台球', '合成PS'] });
    expect(await space('TQ91')).toMatchObject({ floor: 'L3', zone: '合成台球区', businessType: '合成台球', note: '空间台账导入《台位与价格》「台位与价格.csv」' });
    expect(await space('PS91')).toMatchObject({ floor: 'L3', zone: null, businessType: '合成PS' });
    expect(await space('FB91')).toBeUndefined();
    const u = await rules();
    expect(u.leisureTypes).toEqual(expect.arrayContaining(['合成台球', '合成PS']));
    expect(u.leisureTypes).not.toContain('合成飞镖');
    // 价与项目一样的不手填；不一样的手填（项目只定记到哪个部门）
    expect(u.pricing['合成台球']).toEqual({ feeItemId: item['合成台费'], minMinutes: 120, stepMinutes: 60, openFeeItemId: item['合成开台'], extraPrice: 1990 });
    expect(u.pricing['合成PS']).toEqual({ feeItemId: item['合成台费'], minMinutes: 60, stepMinutes: 30, openFeeItemId: null, hourPrice: 2000 });

    // 规则与台位同一次写：操作记录各一条，来源写明
    const [audit] = await ctx.sql<{ detail: { source: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'settings_updated' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.source).toBe('table_price_sheet');
    const [imp] = await ctx.sql<{ fileName: string; skippedTypes: string[] }[]>`SELECT file_name, skipped_types FROM room_type_imports ORDER BY id DESC LIMIT 1`;
    expect(imp).toMatchObject({ fileName: '台位与价格：台位与价格.csv', skippedTypes: ['第 4 行（有问题，没写）', '第 5 行（有问题，没写）'] });
    const [log] = await ctx.sql<{ detail: { summary: string } }[]>`SELECT detail FROM audit_logs WHERE target_type = 'room_type_import' ORDER BY id DESC LIMIT 1`;
    expect(log!.detail.summary).toContain('改收费 合成台球、合成PS');

    const again = await write({ csv: csvOf(ROWS) }, { zones: ZONES, skipInvalid: true }, key);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, fees: [] });
  });

  it('总览与导出：一种台位一个分区一行，收费写在第一行；导回来一样都不改', async () => {
    const types = await overview();
    expect(types.filter((t) => t.type.startsWith('合成')).map((t) => [t.type, t.count, t.lines, t.text])).toEqual([
      ['合成台球', 3, [{ area: '合成台球区', codes: ['TQ91', 'TQ92', 'TQ93'] }], '39/2H，加钟/19.9 · 记到「合成台费」 · 开台费「合成开台」'],
      ['合成PS', 2, [{ area: expect.any(String), codes: ['PS91', 'PS92'] }], '20/1H/1H起开，每30分钟 · 记到「合成台费」'],
    ]);
    const file = await download();
    expect(file.status).toBe(200);
    const sheet = readSheet({ xlsxBase64: file.xlsxBase64 });
    expect(sheet.header).toEqual(['台位类型', '消费分区', '台位号', '收费方式', '收费标准', '收费项目', '开台费']);
    const mine = sheet.rows.map((r) => r.cells).filter((c) => c[0]!.startsWith('合成'));
    expect(mine).toEqual([
      ['合成台球', '合成台球区', 'TQ91—TQ93', '按时长', '39/2H，加钟/19.9', '合成台费', '合成开台'],
      ['合成PS', types.find((t) => t.type === '合成PS')!.lines[0]!.area, 'PS91、PS92', '按小时', '20/1H/1H起开，每30分钟', '合成台费', '不收'],
    ]);
    const p = await preview({ xlsxBase64: file.xlsxBase64 });
    expect(p.devices.issues).toEqual([]);
    expect(p.devices.rows.filter((r) => r.type.startsWith('合成')).map((r) => r.state)).toEqual(['same', 'same', 'same', 'same', 'same']);
    expect(p.fees.filter((f) => f.type.startsWith('合成')).map((f) => [f.type, f.changed])).toEqual([
      ['合成台球', false],
      ['合成PS', false],
    ]);
    const r = await write({ xlsxBase64: file.xlsxBase64 }, { zones: [{ key: '合成PS@L3', later: true }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ created: [], updated: [], newTypes: [], fees: [] });
  });

  it('一行几个台位号有一个写不了：那一行整行不写（台位、收费都不写），不要它选区域', async () => {
    // FB92 是新的、PS91 已是「合成PS」：跳过有问题的行时 FB92 不能建出来却没有台费
    const csv = csvOf(['合成飞镖,三楼,"FB92、PS91",按时长,"10/1H，加钟/5",合成台费,', '合成桌游,三楼,ZY92,不收,,,']);
    const p = await preview({ csv });
    expect(p.devices.rows.map((r) => r.code)).toEqual(['ZY92']);
    expect(p.devices.issues).toEqual([{ row: 2, message: expect.stringContaining('PS91') }]);
    expect(p.devices.types.map((t) => t.name)).toEqual(['合成桌游']);
    expect(p.devices.zones.map((z) => z.key)).toEqual(['合成桌游@L3']);
    expect(p.fees).toEqual([{ row: 3, type: '合成桌游', before: '不收', after: '不收', changed: false }]);
    const r = await write({ csv }, { zones: [{ key: '合成桌游@L3', later: true }], skipInvalid: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ created: ['ZY92'], newTypes: ['合成桌游'], fees: [] });
    expect(await space('FB92')).toBeUndefined();
    const u = await rules();
    expect(u.leisureTypes).not.toContain('合成飞镖');
    expect(u.pricing['合成飞镖']).toBeUndefined();
  });

  it('改价、改成不收照表改；只换收费项目的照原来实际收的价；店总改不了收费，店员导不出', async () => {
    const before = await rules();
    const change = csvOf(['合成台球,合成台球区,TQ91—TQ93,按时长,"49/2H，加钟/19.9/30分钟",,', '合成PS,三楼,PS91—PS92,不收,,,']);

    // 店总（有「管理价目」、没有「系统设置」）：导得出、预览得到，改收费的那一行报出来
    expect((await download(boss)).status).toBe(200);
    const denied = await preview({ csv: change }, boss);
    expect(denied.devices.issues.map((i) => [i.row, i.message])).toEqual([
      [2, '改「合成台球」的收费要「系统设置」权限（改的是开单即占用的规则），请店长来导'],
      [3, '改「合成PS」的收费要「系统设置」权限（改的是开单即占用的规则），请店长来导'],
    ]);
    expect((await download(ctx.clerk)).status).toBe(403);
    expect((await rules()).pricing).toEqual(before.pricing);

    const p = await preview({ csv: change });
    expect(p.devices.issues).toEqual([]);
    expect(p.fees).toEqual([
      {
        row: 2,
        type: '合成台球',
        before: '39/2H，加钟/19.9 · 记到「合成台费」 · 开台费「合成开台」',
        after: '49/2H，加钟/19.9/30分钟 · 记到「合成台费」 · 开台费「合成开台」',
        changed: true,
      },
      { row: 3, type: '合成PS', before: '20/1H/1H起开，每30分钟 · 记到「合成台费」', after: '不收', changed: true },
    ]);
    const r = await write({ csv: change }, { zones: [{ key: '合成PS@L3', later: true }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.fees).toEqual(['合成台球', '合成PS']);
    const u = await rules();
    // 收费项目、开台费空着照原来的；价与项目不一样的手填
    expect(u.pricing['合成台球']).toEqual({ feeItemId: item['合成台费'], minMinutes: 120, stepMinutes: 30, openFeeItemId: item['合成开台'], extraPrice: 1990, hourPrice: 4900 });
    expect(u.pricing['合成PS']).toBeUndefined();
    expect(u.leisureTypes).toContain('合成PS');

    const duplicate = await preview({ csv: csvOf(['合成台球,合成台球区,TQ91,,,,合成台费']) });
    expect(duplicate.devices.issues).toEqual([{ row: 2, message: expect.stringContaining('计时项目不能再收开台费') }]);
    // 只换开台费（收费两列空着）：价照原来实际收的 49 元，不改回项目的价
    const open = await preview({ csv: csvOf(['合成台球,合成台球区,TQ91,,,,不收']) });
    expect(open.fees).toEqual([expect.objectContaining({ type: '合成台球', after: '49/2H，加钟/19.9/30分钟 · 记到「合成台费」', changed: true })]);
    // 没有收费的台位只写收费项目：要先写收费
    const none = await preview({ csv: csvOf(['合成PS,三楼,PS91,,,合成台费,']) });
    expect(none.devices.issues).toEqual([{ row: 2, message: '「合成PS」还没有收费：先写收费方式、收费标准' }]);
  });
});
