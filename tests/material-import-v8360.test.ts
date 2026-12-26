// 8.3.60 物料导入（店主 2026-12-05，docs/ERP_V11.md 第 4.3 节）：
//   · 认三种表：SCM 商品分类明细（标题两行、第 3 行表头）、物资编码总表 / SKU 编码清单（标题在上、第一列空着、两张工作表内容一样只读第一张）、原来的模板；
//     分类 = 物资大类/物资子类，备注拼上使用对象、采购状态、区域、用途；年采购单价四舍五入到分记参考价；单位空着按「个」建并提醒；新编号待确认的行不建
//   · 追加：编码已有的跳过，原物品编号已有的预览里问要不要覆盖（勾了改成新编号并按表更新，不勾跳过）；全部覆盖：编码已有的按表更新并启用、原物品编号对上的改成新编号、表里没有的停用、
//     有问题的行对得上的原物料保留不动、已有流水的不改库存单位；要页面确认；同一个文件追加过还能再全部覆盖一次，全部覆盖同一个文件只写一次
//   · 模板是 SCM 商品分类明细的样式，下载下来原样导入认得出
//   · 店主 2026-12-10（docs/ERP_SUPPLY_1209.md 第 14 节，ES24）：表里两列以上像 SKU 编码的，预览里由导入的人选哪一列当 SKU 编码，其余记原编码、条形码或不导
//   · 店主 2026-12-11（同上第 18 节）：「处理结果：待确认」、新编号没定的行有原物品编号的先用原物品编号导入、备注记「新编号待确认」，定了新编号再导就改过去（ES35）；
//     全部覆盖同一个文件多确认一次可以再写（ES36）

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { buildWorkbook, type WbSheet } from '../src/server/lib/xlsx';
import { todayIn } from '../src/server/modules/inventory/common';
import {
  choiceProblem,
  codeChoiceNeeded,
  codeColumns,
  isMaterialHeader,
  materialFormat,
  roundYuanToCents,
  scmCode,
  scmNote,
  suggestedChoice,
} from '../src/server/modules/inventory/material-import-format';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
});
afterAll(async () => ctx?.close());

type Cell = string | number | null;
const xlsx = (sheets: { name: string; rows: Cell[][] }[]) =>
  buildWorkbook(sheets.map((s): WbSheet => ({ name: s.name, widths: Array(14).fill(12), rows: s.rows.map((cells) => ({ cells })) }))).toString('base64');
const upload = (fileName: string, b64: string, mode: 'append' | 'replace') => ({ fileName, xlsxBase64: b64, encoding: '', mode });

const SCM_HEAD = ['新物品编号', '物资大类', '物资子类', '原物品编号', '物品名称', '单位', '年采购数量', '年采购单价', '年采购金额', '大类与子类码', '处理结果', '分类说明', '原表行号', '分类'];
const SKU_HEAD = [null, '物资类型', 'SCM物品编号', '物品名称', '单位', '采购状态', '物资大类', '物资子类', '使用对象', '来源工作表', '区域／项目', '编码处理', '用途及复核事项'];

async function material(code: string, name: string, extra: Record<string, unknown> = {}) {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name, inventoryUnit: '包', purchaseUnit: '包', purchaseFactorMilli: 1000, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: number };
}
const row = (code: string) =>
  ctx.sql<{ id: number; code: string; name: string; category: string; inventoryUnit: string; refPriceCents: number | null; note: string; active: boolean; importId: number | null }[]>`
    SELECT id, code, name, category, inventory_unit, ref_price_cents, note, active, import_id FROM materials WHERE code = ${code}`.then((r) => r[0]);

test('认表头（纯函数）', async ({ step }) => {
  await step('三种表头都认得出，SCM 的「分类」当使用对象', () => {
    expect(isMaterialHeader(SCM_HEAD)).toBe(true);
    expect(isMaterialHeader(SKU_HEAD.map((c) => c ?? ''))).toBe(true);
    expect(isMaterialHeader(['编码', '名称', '库存单位'])).toBe(true);
    expect(isMaterialHeader(['SCM 商品分类明细'])).toBe(false);
    const scm = materialFormat(SCM_HEAD);
    expect(scm.kind).toBe('scm');
    expect(scm.col.get('编码')).toBe(0);
    expect(scm.col.get('原编码')).toBe(3);
    expect(scm.col.get('使用对象')).toBe(13);
    expect(scm.has('分类')).toBe(false);
    const sku = materialFormat(SKU_HEAD.map((c) => c ?? ''));
    expect(sku.col.get('编码')).toBe(2);
    expect(sku.col.get('区域')).toBe(10);
    expect(materialFormat(['编码', '名称', '分类', '库存单位']).kind).toBe('plain');
  });
  await step('两列以上像编码要人选；「新物品编号 + 原物品编号」分得清的不用选；选的列要是编码列、一列一种用途', () => {
    const head = ['SCM编码', '物品编码', '名称', '库存单位', '条形码'];
    const cols = codeColumns(head, [{ cells: ['0101000002', 'A-01', '毛巾', '条', '6901234567890'] }, { cells: ['', 'A-02', '浴巾', '条', ''] }]);
    expect(cols.map((c) => [c.index, c.suggested, c.samples])).toEqual([
      [0, 'code', ['0101000002']],
      [1, 'code', ['A-01', 'A-02']],
      [4, 'barcode', ['6901234567890']],
    ]);
    expect(codeChoiceNeeded(cols)).toBe(true);
    expect(codeChoiceNeeded(codeColumns(SCM_HEAD))).toBe(false);
    expect(suggestedChoice(codeColumns(SCM_HEAD))).toEqual({ code: 0, oldCode: 3, barcode: null });
    expect(suggestedChoice(codeColumns(['名称', '库存单位']))).toBeNull();
    expect(choiceProblem(cols, { code: 1, oldCode: 1, barcode: null })).toBe('同一列只能选一种用途');
    expect(choiceProblem(cols, { code: 2, oldCode: null, barcode: null })).toContain('不是表里的编码列');
    expect(choiceProblem(cols, { code: 1, oldCode: 0, barcode: null })).toBeNull();
    const f = materialFormat(head, { code: 1, oldCode: 0, barcode: null });
    expect([f.col.get('编码'), f.col.get('原编码'), f.has('条形码')]).toEqual([1, 0, false]);
  });
  await step('单价四舍五入到分、编码补零、备注拼接', () => {
    expect(roundYuanToCents('13.4721235521236')).toBe(1347);
    expect(roundYuanToCents('12.8250')).toBe(1283);
    expect(roundYuanToCents('5')).toBe(500);
    expect(roundYuanToCents('abc')).toBeUndefined();
    expect(scmCode('101000002')).toBe('0101000002');
    expect(scmCode('A01')).toBe('A01');
    expect(scmNote({ user: 'C', status: '暂不采购', area: '餐饮', purpose: '规格待核', note: '' })).toBe('顾客用；暂不采购；区域：餐饮；规格待核');
  });
});

test('导入', async ({ step }) => {
  await step('模板是 SCM 明细的样式，原样导入认得出两行示例', async () => {
    const t = await ctx.app.inject({ method: 'GET', url: '/api/inventory/material-imports/template', headers: { cookie: ctx.owner } });
    expect(t.statusCode).toBe(200);
    const pv = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', upload('物料导入模板.xlsx', t.rawPayload.toString('base64'), 'append'));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.format).toBe('scm');
    expect(pv.body.ready.map((r: { code: string }) => r.code)).toEqual(['01010001', '09070001']);
    expect(pv.body.failed).toEqual([]);
  });
  await step('物资编码总表（第一列空、两张表）追加：只读第一张，分类、备注照拼，单位空的按「个」建并提醒，已有编码跳过', async () => {
    await material('0401000022', '已有的档案袋');
    const items: Cell[][] = [
      [null, '作业推车', '0411000866', '清洁车', '台', null, '物料类', '清洁用具', 'B', '部门用品', null, '子类续编'],
      [null, '作业推车', '0411000887', '清洁车（餐饮）', '台', '暂不采购', '物料类', '清洁用具', 'B', '餐饮类', '餐厅', '预编待核', '型号待确认后合并'],
      [null, '展示', '0902000943', '展示柜', null, null, '固定资产类', '其他资产', 'C', 'PPT', '道具制作与空间陈列', '预编待核'],
      [null, '办公', '0401000022', '牛皮纸档案袋', '个', null, '物料类', '办公用品', 'B', '办公文具用品', null, '沿用原码'],
    ];
    const book = xlsx([
      { name: '按物资类型', rows: [[], [null, '新生乐园同类物资'], [null, '按物资类型'], [], [null, '共 4 条'], [null, '同名待核条目相邻'], [null, '另见总表'], SKU_HEAD, ...items] },
      { name: '物资编码总表', rows: [[], [null, '新生乐园物资编码清单'], [], [], [], [], [], SKU_HEAD, ...items] },
    ]);
    const body = upload('新生乐园物资编码总表.xlsx', book, 'append');
    const pv = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', body);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.rowCount).toBe(4);
    expect(pv.body.ready.map((r: { code: string }) => r.code)).toEqual(['0411000866', '0411000887', '0902000943']);
    expect(pv.body.skipped).toEqual([expect.objectContaining({ row: 12, code: '0401000022' })]);
    expect(pv.body.warnings).toEqual([expect.objectContaining({ row: 11, code: '0902000943', message: expect.stringContaining('暂按「个」') })]);
    expect(pv.body.deactivate).toEqual([]);

    const ap = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: randomUUID() });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ mode: 'append', createdCount: 3, updatedCount: 0, deactivatedCount: 0 });
    expect(await row('0411000887')).toMatchObject({ name: '清洁车（餐饮）', category: '物料类/清洁用具', inventoryUnit: '台', note: '员工用；暂不采购；区域：餐厅；型号待确认后合并', active: true });
    expect(await row('0902000943')).toMatchObject({ inventoryUnit: '个', note: '顾客用；区域：道具制作与空间陈列' });
    expect((await row('0401000022'))!.name).toBe('已有的档案袋');
  });
  await step('SCM 明细全部覆盖：按编码更新、按原编号改码、表里没有的停用、有问题的行原物料不动、有流水的不改单位；新编号待确认的先用原编号（ES35）；同一个文件多确认一次可以再写（ES36）', async () => {
    const a = await material('0101009001', '旧名称 A', { active: false });
    const b = await material('0416009002', '旧编码 B');
    const c = await material('0101009003', '表里没有 C');
    const e = await material('0101009004', '待确认 E');
    const f = await material('0101009005', '有流水 F');
    const g = await material('0101009008', '有问题 G');
    const opening = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docDate: today,
      docType: 'opening',
      approveNow: true,
      lines: [{ materialId: f.id, qtyMilli: 5000 }],
    });
    expect(opening.status, JSON.stringify(opening.body)).toBe(201);
    const book = xlsx([
      {
        name: '明细表',
        rows: [
          ['SCM 商品分类明细'],
          ['采购数据取自原表'],
          SCM_HEAD,
          ['0101009001', '食品类', '蔬菜', '0101009001', '清水笋 2.5KG*6包', '包', 259, '13.4721235521236', 3489.28, '0101', '原编号保留', '沿用', 894, 'C'],
          ['0411009002', '物料类', '清洁用具', '0416009002', '清洁车', '台', 2, 380, 760, '0411', '重新编码', '换类', 12, 'B'],
          [null, null, '收费饮品', '0101009004', '张裕香槟', '瓶', 87, 54, 4698, null, '待确认', '请确认归类口径', 1319, 'C'],
          ['0101009005', '食品类', '蔬菜', '0101009005', '有流水 F', '斤', 10, 2, 20, '0101', '原编号保留', '沿用', 20, 'C'],
          ['0101009006', '食品类', '蔬菜', null, '新来的', '包', 1, 1.005, 1, '0101', '重新编码', '新增', 21, 'C'],
          [null, null, '收费饮品', null, '没有编号的酒', '瓶', 1, 10, 10, null, '待确认', '请确认归类口径', 1320, 'C'],
          ['0101009009', '食品类', '蔬菜', '0101009008', 'G 改名', '包', 1, 'abc', 1, '0101', '重新编码', '换码', 22, 'C'],
        ],
      },
      { name: '分类汇总', rows: [['分类汇总与核对'], ['处理结果', '商品条数']] },
    ]);
    const body = upload('SCM商品分类明细_新编.xlsx', book, 'replace');
    const pv = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', body);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body).toMatchObject({ mode: 'replace', format: 'scm', rowCount: 7 });
    expect(pv.body.ready.map((r: { code: string }) => r.code)).toEqual(['0101009006']);
    // 待确认、有原物品编号的那一行（第 6 行）先用原物品编号：对上 E，按表更新、编码不改（ES35）
    expect(pv.body.updates).toEqual([
      { row: 4, code: '0101009001', name: '清水笋 2.5KG*6包', from: null },
      { row: 5, code: '0411009002', name: '清洁车', from: '0416009002' },
      { row: 6, code: '0101009004', name: '张裕香槟', from: null },
      { row: 7, code: '0101009005', name: '有流水 F', from: null },
    ]);
    // 待确认、原物品编号也空着的照旧不导入（页面用名称认是哪一行）；有问题的行对得上的原物料 G 保留不动
    expect(pv.body.failed).toEqual([
      expect.objectContaining({ row: 9, code: '', name: '没有编号的酒', message: expect.stringContaining('原物品编号也空着') }),
      expect.objectContaining({ row: 10, message: expect.stringContaining('原物料 0101009008「有问题 G」保留不动') }),
    ]);
    expect(pv.body.warnings).toEqual([
      expect.objectContaining({ row: 6, message: expect.stringContaining('先用原物品编号 0101009004 导入') }),
      expect.objectContaining({ row: 7, message: expect.stringContaining('库存单位保持「包」') }),
      expect.objectContaining({ row: 7, message: expect.stringContaining('参考价不改') }),
    ]);
    // 表里没有的：C、前面用例建的几样；待确认那一行对上的 E、有问题那一行对上的 G 不停用
    const off = pv.body.deactivate.map((d: { code: string }) => d.code);
    expect(off).toEqual(expect.arrayContaining(['0101009003', '0401000022', '0411000866', '0411000887', '0902000943']));
    expect(off).not.toContain('0101009004');
    expect(off).not.toContain('0101009005');
    expect(off).not.toContain('0101009008');

    // 不确认不让覆盖
    const no = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: randomUUID() });
    expect(no.status).toBe(400);
    expect(JSON.stringify(no.body)).toContain('请先在页面上确认');

    const key = randomUUID();
    const ap = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: key, confirmReplace: true });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ mode: 'replace', createdCount: 1, updatedCount: 4, renamedCount: 1, deactivatedCount: off.length, repeatNo: 0 });

    expect(await row('0101009001')).toMatchObject({ id: a.id, name: '清水笋 2.5KG*6包', category: '食品类/蔬菜', refPriceCents: 1347, note: '顾客用', active: true });
    expect(await row('0416009002')).toBeUndefined();
    expect(await row('0411009002')).toMatchObject({ id: b.id, name: '清洁车', inventoryUnit: '台', refPriceCents: 38000, active: true });
    expect(await row('0101009003')).toMatchObject({ id: c.id, active: false });
    expect(await row('0101009004')).toMatchObject({ id: e.id, name: '张裕香槟', inventoryUnit: '瓶', note: '新编号待确认；顾客用', active: true });
    expect(await row('0101009008')).toMatchObject({ id: g.id, name: '有问题 G', active: true });
    expect(await row('0101009005')).toMatchObject({ id: f.id, inventoryUnit: '包', refPriceCents: null, active: true });
    expect(await row('0101009006')).toMatchObject({ refPriceCents: 101, importId: ap.body.import.id });
    expect((await row('0401000022'))!.active).toBe(false);

    // 同一个编号重提拿回原来的结果；同一个文件再全部覆盖一次：提示导过，写入也只返回原来那次
    const again = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: key, confirmReplace: true });
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    const pv2 = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', body);
    expect(pv2.body.duplicateOf).toMatchObject({ id: ap.body.import.id, repeatNo: 0 });
    // 店主 2026-12-11（ES36）：全部覆盖多确认一次可以再写——带上确认时看到的最近那次；不带的照旧拿回原来那次；带的不是最近那次（期间别人又写过）请重新预览
    const plain = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: randomUUID(), confirmReplace: true });
    expect(plain.status, JSON.stringify(plain.body)).toBe(200);
    expect(plain.body).toMatchObject({ replayed: true, import: { id: ap.body.import.id } });
    const stale = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: randomUUID(), confirmReplace: true, repeatOf: ap.body.import.id + 1000 });
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
    expect(stale.body.error.code).toBe('IMPORT_STALE');
    const re = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: randomUUID(), confirmReplace: true, repeatOf: ap.body.import.id });
    expect(re.status, JSON.stringify(re.body)).toBe(201);
    // 第二次：上次新建的那一样这回是按表更新；表里没有的上次已经停用了
    expect(re.body).toMatchObject({ replayed: false, import: { mode: 'replace', repeatNo: 1, createdCount: 0, updatedCount: 5, deactivatedCount: 0 } });
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', body)).body.duplicateOf).toMatchObject({ id: re.body.import.id, repeatNo: 1 });
    // 追加方式是另一种记录：这份文件还没有「追加」过
    const pv3 = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', { ...body, mode: 'append' });
    expect(pv3.body.duplicateOf).toBeNull();

    const list = await api(ctx.app, ctx.owner, 'GET', '/api/inventory/material-imports');
    expect(list.body[0]).toMatchObject({ id: re.body.import.id, mode: 'replace', repeatNo: 1 });
    expect(list.body[1]).toMatchObject({ id: ap.body.import.id, mode: 'replace', deactivatedCount: off.length, repeatNo: 0 });

    // 新编号定了（ES35）：表里填上新编号、原物品编号不变，追加时勾「覆盖原编号的物料」就把 E 改成新编号；表里备注空着的，备注里「新编号待确认」几个字去掉
    const decided = upload(
      '新编号定了.xlsx',
      xlsx([
        { name: '明细表', rows: [['SCM 商品分类明细'], [], SCM_HEAD, ['0105009010', '酒水类', '收费饮品', '0101009004', '张裕香槟', '瓶', 87, 54, 4698, '0105', '重新编码', '定了', 1319, null]] },
      ]),
      'append',
    );
    const ap2 = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...decided, overwriteOld: true, clientKey: randomUUID() });
    expect(ap2.status, JSON.stringify(ap2.body)).toBe(201);
    expect(ap2.body.import).toMatchObject({ updatedCount: 1, renamedCount: 1 });
    expect(await row('0101009004')).toBeUndefined();
    expect(await row('0105009010')).toMatchObject({ id: e.id, category: '酒水类/收费饮品', note: '顾客用' });
  });
  await step('追加时原物品编号已有的：预览列出来问要不要覆盖，不勾跳过，勾了把原物料改成新编号并按表更新', async () => {
    const old = await material('0416009100', '旧编码的拖把');
    const book = xlsx([
      {
        name: '明细表',
        rows: [
          ['SCM 商品分类明细'],
          [],
          SCM_HEAD,
          ['0411009100', '物料类', '清洁用具', '0416009100', '拖把', '把', 3, 25, 75, '0411', '重新编码', '换类', 30, 'B'],
          ['0411009101', '物料类', '清洁用具', null, '水桶', '个', 3, 12, 36, '0411', '重新编码', '新增', 31, 'B'],
        ],
      },
    ]);
    const body = upload('追加带原编号.xlsx', book, 'append');
    const pv = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', body);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.overwriteOld).toBe(false);
    expect(pv.body.oldMatches).toEqual([{ row: 4, code: '0411009100', name: '拖把', from: '0416009100', fromName: '旧编码的拖把' }]);
    expect(pv.body.skipped).toEqual([expect.objectContaining({ row: 4, message: expect.stringContaining('覆盖原编号的物料') })]);
    expect(pv.body.ready.map((r: { code: string }) => r.code)).toEqual(['0411009101']);

    const pv2 = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', { ...body, overwriteOld: true });
    expect(pv2.body.overwriteOld).toBe(true);
    expect(pv2.body.oldMatches).toHaveLength(1);
    expect(pv2.body.skipped).toEqual([]);
    expect(pv2.body.updates).toEqual([{ row: 4, code: '0411009100', name: '拖把', from: '0416009100' }]);
    expect(pv2.body.deactivate).toEqual([]);

    const ap = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, overwriteOld: true, clientKey: randomUUID() });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ mode: 'append', createdCount: 1, updatedCount: 1, renamedCount: 1, deactivatedCount: 0 });
    expect(await row('0416009100')).toBeUndefined();
    expect(await row('0411009100')).toMatchObject({ id: old.id, name: '拖把', category: '物料类/清洁用具', inventoryUnit: '把', refPriceCents: 2500 });
    expect(await row('0411009101')).toMatchObject({ name: '水桶' });
  });
  await step('SCM 单价按库存单位：已有物料按原换算折成每个采购单位的价；单位对不上（有流水改不了）的参考价不改', async () => {
    const box = await material('0101009200', '整箱的', { inventoryUnit: '包', purchaseUnit: '箱', purchaseFactorMilli: 12000, refPriceCents: 9900 });
    const locked = await material('0101009201', '有流水的', { inventoryUnit: '包', purchaseUnit: '箱', purchaseFactorMilli: 6000, refPriceCents: 5000 });
    const opening = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docDate: today,
      docType: 'opening',
      approveNow: true,
      lines: [{ materialId: locked.id, qtyMilli: 2000 }],
    });
    expect(opening.status, JSON.stringify(opening.body)).toBe(201);
    const book = xlsx([
      {
        name: '明细表',
        rows: [
          ['SCM 商品分类明细'],
          [],
          SCM_HEAD,
          ['0101009200', '食品类', '蔬菜', null, '整箱的', '包', 1, '10.004', 10, '0101', '原编号保留', '', 1, 'C'],
          ['0101009201', '食品类', '蔬菜', null, '有流水的', '瓶', 1, 3, 3, '0101', '原编号保留', '', 2, 'C'],
        ],
      },
    ]);
    const body = upload('单价折算.xlsx', book, 'replace');
    const pv = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', body);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.warnings.map((w: { row: number; message: string }) => [w.row, w.message])).toEqual([
      [5, expect.stringContaining('库存单位保持「包」')],
      [5, expect.stringContaining('参考价不改')],
    ]);
    const ap = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: randomUUID(), confirmReplace: true });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    // 10.004 元 → 1000 分 / 包，1 箱 = 12 包 → 12000 分 / 箱
    expect(await row('0101009200')).toMatchObject({ id: box.id, inventoryUnit: '包', refPriceCents: 12000 });
    expect(await row('0101009201')).toMatchObject({ id: locked.id, inventoryUnit: '包', refPriceCents: 5000 });
  });
  await step('表里两列编码（店主 2026-12-10，ES24）：预览先让人选、没选不能写入；选错报错；选了按选的列建，条形码照选的列记', async () => {
    const head = ['SCM编码', '物品编码', '名称', '库存单位', '条形码'];
    const book = xlsx([
      {
        name: '物品',
        rows: [head, ['0909000001', 'KC-001', '一次性拖鞋（选列）', '双', '6900000000011'], ['0909000002', 'KC-002', '浴帽（选列）', '个', '']],
      },
    ]);
    const body = upload('两列编码.xlsx', book, 'append');
    const pv = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', body);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.needsCodeChoice).toBe(true);
    expect(pv.body.codeColumns.map((c: { header: string }) => c.header)).toEqual(['SCM编码', '物品编码', '条形码']);
    expect(pv.body.ready).toEqual([]);
    const blocked = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: randomUUID() });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('CODE_COLUMN_REQUIRED');
    const wrong = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', { ...body, columns: { code: 1, oldCode: 1, barcode: null } });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('CODE_COLUMN_INVALID');

    const columns = { code: 1, oldCode: null, barcode: 4 };
    const pv2 = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', { ...body, columns });
    expect(pv2.status, JSON.stringify(pv2.body)).toBe(200);
    expect([pv2.body.needsCodeChoice, pv2.body.codeChoice]).toEqual([false, columns]);
    expect(pv2.body.ready.map((r: { code: string }) => r.code)).toEqual(['KC-001', 'KC-002']);
    const ap = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, columns, clientKey: randomUUID() });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ createdCount: 2 });
    expect(await row('KC-001')).toMatchObject({ name: '一次性拖鞋（选列）', inventoryUnit: '双' });
    const [m] = await ctx.sql<{ barcode: string | null }[]>`SELECT barcode FROM materials WHERE code = 'KC-001'`;
    expect(m!.barcode).toBe('6900000000011');
    expect(await row('0909000001')).toBeUndefined();
  });
});
