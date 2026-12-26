// 成本卡导入写库（店主 2026-12-12，docs/COST_CARDS.md 第 12 节）：导成餐饮板块的原料与出品部的快捷成本卡。
// 出品部的人建单页上看得到、点了带出原料与用量；别的部门看不到；导入用的卡不进当日汇总、历史记录与看板；
// ERP 里已有的同名原料沿用；同一份表再导一遍什么都不多建；改了用量的换成新卡；整份一个事务、记一条审计。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CostCard, CostCardOptions } from '../src/shared/cost-cards';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { applyCostCardImport, IMPORT_VOID_REASON, previewCostCardImport, readCostCardBook } from '../src/server/modules/cost-card-import/index';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { sha256Hex as sha } from './blob-kit';

const HEADER = ['材料名称', '规格', '单位', '购入价钱', '使用量', '单位', '成本价钱'];
type Cell = string | number | null;

/** 一份门店样式的成本卡表：西厨房两张（规格齐全，总成本加 7%），中厨房一张（只写了成本） */
function book(eggQty = 2): Buffer {
  const card = (title: string, lines: Cell[][], raw: Cell, p5: Cell, p2: Cell, total: Cell): Cell[][] => [
    [title],
    HEADER,
    ...lines,
    [null, null, null, null, '原料成本', null, raw],
    [null, null, null, null, '原料损耗成本5%', null, p5],
    [null, null, null, null, '调味料成本2%', null, p2],
    [null, null, null, null, '总成本', null, total],
    ['图片', null, '步骤描述'],
    [],
  ];
  const sheet = (name: string, rows: Cell[][]) => ({ name, widths: [12, 8, 6, 8, 8, 6, 8], rows: rows.map((cells) => ({ cells })) });
  return buildWorkbook([
    sheet('西厨房零点成本卡', [
      ...card(
        '炒蛋\nScrambled Eggs',
        [
          ['黄油', 25000, 'g', 1250, 50, 'g', 2.5],
          ['无菌鸡蛋', 10, '枚', 26, eggQty, '枚', 2.6 * eggQty],
        ],
        7.7,
        0.385,
        0.154,
        8.239,
      ),
      ...card('单面煎\nSunny-Side-Up Eggs', [['无菌鸡蛋', 10, '枚', 26, 2, '枚', 5.2]], 5.2, 0.26, 0.104, 5.564),
    ]),
    sheet('中厨房零点成本卡', [
      ...card(
        '沙姜鸡\nChicken with Ginger',
        [
          ['清远鸡', null, '斤', '22元', '150克', null, 7],
          ['酱汁', null, null, null, null, null, '1元'],
        ],
        null,
        null,
        null,
        8,
      ),
    ]),
  ]);
}

let ctx: TestContext;
let chef: string; // 出品部员工
let waiter: string; // 餐饮部员工
let bizDate = '';
const options = async (cookie: string): Promise<CostCardOptions> => (await api(ctx.app, cookie, 'GET', '/api/erp/cost-cards/options')).body;
const run = (buf: Buffer) => applyCostCardImport({ sql: ctx.sql, config: ctx.config }, readCostCardBook(buf), { operatorId: ctx.ownerId, dept: 'kitchen', fileName: '成本卡.xlsx', sha256: sha(buf) });

beforeAll(async () => {
  ctx = await setup();
  for (const [username, displayName, position] of [
    ['cci-chef', '王师傅', 'kitchen.staff'],
    ['cci-waiter', '小何', 'dining.staff'],
  ] as const) {
    await createStaff(ctx.sql, { username, displayName, role: 'clerk', position, password: PASSWORD, mustChangePassword: false });
  }
  chef = await login(ctx.app, 'cci-chef');
  waiter = await login(ctx.app, 'cci-waiter');
  bizDate = (await options(chef)).today;
  // 外联部早就建过的黄油（每斤 30 元）：导入沿用它，不另建
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/erp/cost-cards/items', { clientKey: randomUUID(), board: 'dining', name: '黄油', unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents: 3000 });
  expect(r.status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

test('成本卡导入', async ({ step }) => {
  await step('预览只读：认出三张卡、要新建的原料与沿用的黄油，三张快捷成本卡都是新建', async () => {
    const p = await previewCostCardImport(ctx.sql, readCostCardBook(book()), 'kitchen', sha(book()));
    expect(p.plan.errors).toEqual([]);
    expect(p.plan.cards.map((c) => c.name)).toEqual(['炒蛋', '单面煎', '沙姜鸡']);
    expect(p.quicks).toEqual(['new', 'new', 'new']);
    expect(p.plan.items.find((i) => i.name === '黄油')!.existing).toMatchObject({ priceCents: 3000 });
    expect((await ctx.sql`SELECT count(*)::int AS n FROM cost_items WHERE board = 'dining'`)[0]!.n).toBe(1);
  });
  await step('写入：原料建在餐饮板块；出品部的人看得到快捷成本卡、点了带出原料与用量，建出来的卡与表格一样；餐饮部看不到', async () => {
    const r = await run(book());
    expect(r).toMatchObject({ cards: 3, itemsCreated: 4, itemsReused: 1, quicksCreated: 3, quicksReplaced: 0, quicksSame: 0 });
    const opts = await options(chef);
    expect(opts.items.map((i) => i.name).sort()).toEqual(['无菌鸡蛋', '损耗及调味料', '沙姜鸡·酱汁', '清远鸡', '黄油'].sort());
    expect(opts.quicks.map((q) => [q.name, q.dept, q.lines.length]).sort()).toEqual(
      [
        ['单面煎', 'kitchen', 2],
        ['沙姜鸡', 'kitchen', 2],
        ['炒蛋', 'kitchen', 3],
      ].sort(),
    );
    expect((await options(waiter)).quicks).toEqual([]);
    // 点「炒蛋」带出的原料与用量照样建一张卡：黄油按 ERP 的现价（每斤 30 元，50 克 3 元），鸡蛋 2 枚 5.2 元，损耗及调味料是这 8.2 元的 7%
    const quick = opts.quicks.find((q) => q.name === '炒蛋')!;
    const made = await api(ctx.app, chef, 'POST', '/api/erp/cost-cards', { clientKey: randomUUID(), board: 'dining', name: quick.name, lines: quick.lines });
    expect(made.status).toBe(200);
    const card: CostCard = made.body.card;
    expect(card.lines.map((l) => [l.name, l.qtyMilli, l.subCents])).toEqual([
      ['黄油', 50_000, 300],
      ['无菌鸡蛋', 2000, 520],
      ['损耗及调味料', 574, 57],
    ]);
    expect(card.totalCents).toBe(877);
  });
  await step('导入用的卡随即作废：不进当日汇总、历史记录与看板，快捷成本卡照旧带得出原料', async () => {
    const voided = await ctx.sql<{ voidReason: string; dept: string; createdBy: number }[]>`
      SELECT void_reason, dept, created_by FROM cost_cards WHERE id IN (SELECT card_id FROM cost_card_quicks)`;
    expect(voided).toHaveLength(3);
    expect(voided.every((c) => c.voidReason === IMPORT_VOID_REASON && c.dept === 'kitchen' && Number(c.createdBy) === ctx.ownerId)).toBe(true);
    // 当日只有上一条用例里点快捷成本卡建的那一张
    const today: CostCard[] = (await api(ctx.app, ctx.owner, 'GET', `/api/erp/cost-cards/cards?date=${bizDate}`)).body;
    expect(today.map((c) => c.name)).toEqual(['炒蛋']);
    const board = (await api(ctx.app, ctx.owner, 'GET', `/api/erp/cost-cards/board?from=${bizDate}&to=${bizDate}`)).body;
    expect(board.count).toBe(1);
  });
  await step('同一份表再导一遍：原料都已建好、快捷成本卡没变，什么都不多建', async () => {
    const before = (await ctx.sql`SELECT count(*)::int AS n FROM cost_cards`)[0]!.n;
    const p = await previewCostCardImport(ctx.sql, readCostCardBook(book()), 'kitchen', sha(book()));
    expect(p.quicks).toEqual(['same', 'same', 'same']);
    expect(await run(book())).toMatchObject({ itemsCreated: 0, itemsReused: 5, quicksCreated: 0, quicksReplaced: 0, quicksSame: 3 });
    expect((await ctx.sql`SELECT count(*)::int AS n FROM cost_cards`)[0]!.n).toBe(before);
  });
  await step('改了用量的那张换成新卡（同名只留一张）；导入记审计', async () => {
    const r = await run(book(3));
    expect(r).toMatchObject({ itemsCreated: 0, quicksReplaced: 1, quicksSame: 2 });
    const quicks = (await options(chef)).quicks.filter((q) => q.name === '炒蛋');
    expect(quicks).toHaveLength(1);
    expect(quicks[0]!.lines.find((l) => l.qtyMilli === 3000)).toBeTruthy();
    const audits = await ctx.sql<{ detail: { cards: number; quicksReplaced: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'cost_card_import' ORDER BY id`;
    expect(audits.map((a) => [a.detail.cards, a.detail.quicksReplaced])).toEqual([
      [3, 0],
      [3, 0],
      [3, 1],
    ]);
    // 每次导入一行导入记录（文件名、摘要、各项数量），审计指向它
    const rows = await ctx.sql<{ fileName: string; fileSha256: string; quicksReplaced: number }[]>`
      SELECT file_name, file_sha256, quicks_replaced FROM cost_card_imports ORDER BY id`;
    expect(rows.map((x) => [x.fileName, x.fileSha256, x.quicksReplaced])).toEqual([
      ['成本卡.xlsx', sha(book()), 0],
      ['成本卡.xlsx', sha(book()), 0],
      ['成本卡.xlsx', sha(book(3)), 1],
    ]);
  });
});
