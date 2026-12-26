// 成本卡导入的后台入口（店主 2026-12-12「正式服不用命令行导成本卡」，docs/COST_CARDS.md 第 12.2 节）：
// ERP「成本卡」页上传 .xlsx → 预览（与命令行同一份摘要，只读）→ 带摘要与操作编号生效（整份一个事务、导入记录、审计）；
// 同一编号原样重提返回第一次的结果、内容不同拒绝；预览以后原料价变了拒绝；老版 .xls 提示另存；
// 只有「成本卡：全部」能用（CC37），别人 403；查回、确认作废走 ERP 那一套（cost_card_import）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { COST_TEMPLATE_COLUMNS, COST_TEMPLATE_FILE, type CostCardImportPreview } from '../src/shared/cost-card-import';
import type { CostCardOptions } from '../src/shared/cost-cards';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { costImportReport, costImportSummary, previewCostCardImport, readCostCardBook } from '../src/server/modules/cost-card-import/index';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { sha256Hex as sha } from './blob-kit';

const HEADER = ['材料名称', '规格', '单位', '购入价钱', '使用量', '单位', '成本价钱'];
type Cell = string | number | null;

/** 西厨房两张卡（黄油按 ERP 已有的价、鸡蛋新建），eggQty 改炒蛋的鸡蛋用量 */
function book(eggQty = 2): Buffer {
  const card = (title: string, lines: Cell[][], total: Cell): Cell[][] => [[title], HEADER, ...lines, [null, null, null, null, '总成本', null, total], []];
  return buildWorkbook([
    {
      name: '西厨房零点成本卡',
      widths: [12, 8, 6, 8, 8, 6, 8],
      rows: [
        ...card(
          '炒蛋\nScrambled Eggs',
          [
            ['黄油', 25000, 'g', 1250, 50, 'g', 2.5],
            ['无菌鸡蛋', 10, '枚', 26, eggQty, '枚', 2.6 * eggQty],
          ],
          2.5 + 2.6 * eggQty,
        ),
        ...card('单面煎\nSunny-Side-Up Eggs', [['无菌鸡蛋', 10, '枚', 26, 2, '枚', 5.2]], 5.2),
      ].map((cells) => ({ cells })),
    },
  ]);
}
const b64 = (buf: Buffer) => buf.toString('base64');
const FILE = '4(1).xlsx';

let ctx: TestContext;
let chef: string; // 出品部员工（成本卡：餐饮，没有「全部」）
let butterId = 0;
const options = async (cookie: string): Promise<CostCardOptions> => (await api(ctx.app, cookie, 'GET', '/api/erp/cost-cards/options')).body;
const preview = (buf: Buffer, extra: Record<string, unknown> = {}, cookie = ctx.owner) =>
  api<CostCardImportPreview & { error?: { code: string; message: string } }>(ctx.app, cookie, 'POST', '/api/erp/cost-cards/import/preview', { fileName: FILE, xlsxBase64: b64(buf), ...extra });
const apply = (buf: Buffer, body: Record<string, unknown>, cookie = ctx.owner) => api(ctx.app, cookie, 'POST', '/api/erp/cost-cards/import', { fileName: FILE, xlsxBase64: b64(buf), ...body });
const counts = async () =>
  (
    await ctx.sql<{ items: number; cards: number; imports: number }[]>`
  SELECT (SELECT count(*)::int FROM cost_items) AS items, (SELECT count(*)::int FROM cost_cards) AS cards, (SELECT count(*)::int FROM cost_card_imports) AS imports`
  )[0]!;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'cciw-chef', displayName: '王师傅', role: 'clerk', position: 'kitchen.staff', password: PASSWORD, mustChangePassword: false });
  chef = await login(ctx.app, 'cciw-chef');
  // 外联部早就建过的黄油（每斤 30 元）：导入沿用它
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/erp/cost-cards/items', { clientKey: randomUUID(), board: 'dining', name: '黄油', unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents: 3000 });
  expect(r.status).toBe(200);
  butterId = r.body.item.id;
}, 60_000);
afterAll(async () => ctx?.close());

test('成本卡导入 · 后台入口', async ({ step }) => {
  await step('没有「成本卡：全部」的人：预览、导入、查回、确认作废都 403', async () => {
    expect((await preview(book(), {}, chef)).status).toBe(403);
    expect((await apply(book(), { clientKey: randomUUID(), planHash: '0'.repeat(64) }, chef)).status).toBe(403);
    expect((await api(ctx.app, chef, 'GET', `/api/erp/ops/${randomUUID()}?type=cost_card_import`)).status).toBe(403);
    expect((await api(ctx.app, chef, 'POST', `/api/erp/ops/${randomUUID()}/abandon`, { type: 'cost_card_import' })).status).toBe(403);
  });
  await step('老版 .xls、读不出来的文件：预览直接拒绝并说怎么办', async () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
    const xls = await preview(ole);
    expect(xls.status).toBe(422);
    expect(xls.body).toMatchObject({ error: { code: 'IMPORT_XLS' } });
    expect(xls.body.error?.message).toContain('另存为');
    expect((await preview(book(), { fileName: '成本卡.xls' })).body).toMatchObject({ error: { code: 'IMPORT_XLS' } });
    expect((await preview(Buffer.from('不是表格'))).body).toMatchObject({ error: { code: 'IMPORT_FILE_INVALID' } });
    expect((await preview(book(), { dept: 'nope' })).status).toBe(400);
  });
  await step('预览只读，与命令行同一份摘要：两张卡、黄油沿用、鸡蛋新建，快捷成本卡都新建；部门默认出品部', async () => {
    const before = await counts();
    const r = await preview(book());
    expect(r.status).toBe(200);
    const p = r.body;
    const cli = await previewCostCardImport(ctx.sql, readCostCardBook(book()), 'kitchen', sha(book()));
    expect(p).toEqual({ fileName: FILE, fileSha256: sha(book()), bytes: book().length, planHash: cli.planHash, format: 'kitchen', ...costImportSummary(cli) });
    expect(costImportReport(cli).join('\n')).toContain('认出 2 张成本卡');
    expect(p).toMatchObject({ dept: 'kitchen', deptName: '出品部', cards: 2, items: { total: 2, created: 1, reused: 1 }, quicks: { created: 2, replaced: 0, same: 0 } });
    expect(p.sheets).toEqual([{ name: '西厨房零点成本卡', cards: 2 }]);
    expect(p.list.map((c) => [c.name, c.status])).toEqual([
      ['炒蛋', 'new'],
      ['单面煎', 'new'],
    ]);
    expect(p.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await counts()).toEqual(before);
    // 换部门：摘要跟着变
    const dining = (await preview(book(), { dept: 'dining' })).body;
    expect(dining.deptName).toBe('餐饮部');
    expect(dining.planHash).not.toBe(p.planHash);
  });
  await step('生效：整份写入、记导入记录与审计；出品部看得到快捷成本卡；同一编号原样重提返回同一结果，内容不同拒绝', async () => {
    const p = (await preview(book())).body;
    const clientKey = randomUUID();
    const r = await apply(book(), { clientKey, planHash: p.planHash });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      fileName: FILE,
      board: 'dining',
      dept: 'kitchen',
      deptName: '出品部',
      cards: 2,
      itemsCreated: 1,
      itemsReused: 1,
      quicksCreated: 2,
      quicksReplaced: 0,
      quicksSame: 0,
      replayed: false,
    });
    expect((await options(chef)).quicks.map((q) => q.name).sort()).toEqual(['单面煎', '炒蛋']);
    // 导入用的卡随即作废：不进当日汇总
    const live = await ctx.sql`SELECT id FROM cost_cards WHERE voided_at IS NULL`;
    expect(live).toHaveLength(0);

    const again = await apply(book(), { clientKey, planHash: p.planHash });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ...r.body, replayed: true });
    expect(await ctx.sql`SELECT id FROM cost_card_imports`).toHaveLength(1);
    const other = await apply(book(), { clientKey, planHash: p.planHash, dept: 'dining' });
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } });

    const [audit] = await ctx.sql<{ targetId: string; detail: Record<string, unknown> }[]>`
      SELECT target_id, detail FROM audit_logs WHERE action = 'cost_card_import'`;
    expect(audit).toMatchObject({ targetId: String(r.body.id), detail: { fileName: FILE, sha256: sha(book()), dept: 'kitchen', clientKey, quicksCreated: 2 } });
    // 查回：找得到这一次
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${clientKey}?type=cost_card_import`)).body).toMatchObject({ found: true, abandoned: false, refId: r.body.id });
  });
  await step('同一份表再导一次：全是没变跳过；改了一张的用量：只有那一张换成新卡，单独列出', async () => {
    const same = (await preview(book())).body;
    expect(same.quicks).toEqual({ created: 0, replaced: 0, same: 2 });
    expect(same.replacedNames).toEqual([]);
    const r = await apply(book(), { clientKey: randomUUID(), planHash: same.planHash });
    expect(r.body).toMatchObject({ itemsCreated: 0, quicksCreated: 0, quicksReplaced: 0, quicksSame: 2 });

    const changed = (await preview(book(3))).body;
    expect(changed.quicks).toEqual({ created: 0, replaced: 1, same: 1 });
    expect(changed.replacedNames).toEqual(['炒蛋']);
    expect(changed.list.map((c) => c.status)).toEqual(['replace', 'same']);
    const r2 = await apply(book(3), { clientKey: randomUUID(), planHash: changed.planHash });
    expect(r2.body).toMatchObject({ quicksReplaced: 1, quicksSame: 1 });
    const eggs = (await options(chef)).quicks.filter((q) => q.name === '炒蛋');
    expect(eggs).toHaveLength(1);
    expect(eggs[0]!.lines.some((l) => l.qtyMilli === 3000)).toBe(true);
  });
  await step('预览以后原料改了价：导入拒绝（IMPORT_STALE），什么都不写；重新预览后能导', async () => {
    const p = (await preview(book(4))).body;
    const price = await api(ctx.app, ctx.owner, 'PUT', `/api/erp/cost-cards/items/${butterId}/price`, { clientKey: randomUUID(), priceCents: 3200, expectedPriceCents: 3000 });
    expect(price.status).toBe(200);
    const before = await counts();
    const stale = await apply(book(4), { clientKey: randomUUID(), planHash: p.planHash });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ error: { code: 'IMPORT_STALE' } });
    expect(await counts()).toEqual(before);
    const fresh = (await preview(book(4))).body;
    expect((await apply(book(4), { clientKey: randomUUID(), planHash: fresh.planHash })).status).toBe(200);
  });
  await step('确认作废以后：同一编号再导入被拒绝（OP_ABANDONED），什么都不写', async () => {
    const key = randomUUID();
    const fenced = await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${key}/abandon`, { type: 'cost_card_import', summary: '导入成本卡表' });
    expect(fenced.body).toMatchObject({ found: false, abandoned: true });
    const p = (await preview(book(5))).body;
    const before = await counts();
    const r = await apply(book(5), { clientKey: key, planHash: p.planHash });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: { code: 'OP_ABANDONED' } });
    expect(await counts()).toEqual(before);
  });
});

// 成本卡第四次优化（店主 2026-12-14，docs/COST_CARDS.md 第 13 节）：「下载模板」与导到哪个板块
test('成本卡导入 · 标准模板与板块', async ({ step }) => {
  /** 按模板填的：娱乐部的两道小食 */
  const tpl = () =>
    buildWorkbook([
      {
        name: '成本卡',
        widths: COST_TEMPLATE_COLUMNS.map((c) => c.width),
        rows: [
          { cells: COST_TEMPLATE_COLUMNS.map((c) => c.header) },
          { cells: ['示例·番茄炒蛋', '鸡蛋', 30, '个', 26, 3, '个'] },
          { cells: ['爆米花', '玉米粒', 1, '斤', 6, 100, '克'] },
          { cells: [null, '黄油', 500, '克', 30, 10, '克'] },
          { cells: ['果盘', '西瓜', 1, '斤', 3, 300, '克'] },
        ],
      },
    ]);

  await step('下载模板：只有「成本卡：全部」能下；是 .xlsx，文件名「成本卡导入模板.xlsx」', async () => {
    expect((await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/import/template')).status).toBe(403);
    const r = await ctx.app.inject({ method: 'GET', url: '/api/erp/cost-cards/import/template', headers: { cookie: ctx.owner } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(r.headers['content-disposition']).toContain(encodeURIComponent(COST_TEMPLATE_FILE));
    expect(r.rawPayload.subarray(0, 2).toString()).toBe('PK');
  });
  await step('按模板填的表导到娱乐板块：预览写明是标准模板、哪个板块；原料建在娱乐板块，快捷成本卡归娱乐部；预览与导入的板块不一样拒绝', async () => {
    expect((await preview(tpl(), { board: 'spa' })).status).toBe(400);
    const dining = (await preview(tpl(), { dept: 'ent' })).body;
    const p = (await preview(tpl(), { board: 'ent', dept: 'ent' })).body;
    expect(p).toMatchObject({ format: 'template', board: 'ent', dept: 'ent', deptName: '娱乐部', cards: 2, items: { total: 3, created: 3, reused: 0 } });
    expect(p.list.map((c) => c.name)).toEqual(['爆米花', '果盘']);
    // 板块进摘要：同一份表导到餐饮板块的摘要不一样（餐饮已有黄油，沿用）
    expect(dining.planHash).not.toBe(p.planHash);
    expect(dining.items).toMatchObject({ reused: 1 });
    const before = await counts();
    const wrong = await apply(tpl(), { clientKey: randomUUID(), planHash: p.planHash, dept: 'ent' });
    expect(wrong.status).toBe(409);
    expect(await counts()).toEqual(before);
    const r = await apply(tpl(), { clientKey: randomUUID(), planHash: p.planHash, dept: 'ent', board: 'ent' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ board: 'ent', dept: 'ent', cards: 2, itemsCreated: 3, quicksCreated: 2 });
    const quicks = await ctx.sql<{ name: string; board: string; dept: string }[]>`
      SELECT name, board, dept FROM cost_card_quicks WHERE dept = 'ent' AND removed_at IS NULL ORDER BY name`;
    expect(quicks).toEqual([
      { name: '果盘', board: 'ent', dept: 'ent' },
      { name: '爆米花', board: 'ent', dept: 'ent' },
    ]);
    expect((await ctx.sql<{ board: string }[]>`SELECT DISTINCT board FROM cost_items WHERE name IN ('玉米粒', '西瓜')`).map((x) => x.board)).toEqual(['ent']);
    // 出品部（餐饮板块）看不到娱乐板块的快捷成本卡
    expect((await options(chef)).quicks.some((q) => q.board === 'ent')).toBe(false);
  });
});
