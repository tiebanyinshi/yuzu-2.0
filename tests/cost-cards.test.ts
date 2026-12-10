// 成本卡系统（2026-12-09 按店主样稿重做，docs/COST_CARDS.md 第 10 节，迁移 883）：
// 权限按板块（各部门只管自己板块的卡）、外联部填单换价（原料与采购价是成本卡自己的）、建单按此刻的采购价算、改价后按现价重算、
// 一键出单（出过的还能再出）、删除（只删自己建的，管理者能删别人的）、转交记录、结果待确认的查回与作废、管理者看板。
// 第三次开发（店主 2026-12-10，docs/COST_CARDS.md 第 11 节）：只管板块的人只看本部门的卡；修改卡（原卡作废、新卡接替）；
// 快捷成本卡（外联部用不了）；「转交成本卡」去掉了（出单表照旧）；一张卡的成本有上限，存下的金额都在安全整数以内（验收 P1）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { itemLineCents, itemLineCentsExact, itemRefCents, MAX_CARD_CENTS, type CostCard, type CostCardOptions, type CostItem } from '../src/shared/cost-cards';
import { FENCED_OPS } from '../src/server/lib/fences';
import { COSTCARD_DAILY_DEPARTMENTS, type PositionKey } from '../src/shared/positions';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let chef: string; // 出品部员工：餐饮板块
let cook: string; // 出品部员工（同部门的别人）：餐饮板块
let waiter: string; // 餐饮部员工：餐饮板块（别的部门）
let tech: string; // 康美部员工：康美板块
let buyer: string; // 外联部员工：填单换价
let bizDate = '';
const item: Record<string, CostItem> = {};
const addItem = (body: Record<string, unknown>, cookie = buyer, clientKey = randomUUID()) => api(ctx.app, cookie, 'POST', '/api/erp/cost-cards/items', { clientKey, ...body });
const card = (body: Record<string, unknown>, cookie = chef, clientKey = randomUUID()) => api(ctx.app, cookie, 'POST', '/api/erp/cost-cards', { clientKey, ...body });
const issue = (cardIds: number[], cookie = chef, clientKey = randomUUID()) => api(ctx.app, cookie, 'POST', '/api/erp/cost-cards/issues', { clientKey, cardIds });
const reprice = (id: number, priceCents: number, expectedPriceCents: number, cookie = buyer, clientKey = randomUUID()) =>
  api(ctx.app, cookie, 'PUT', `/api/erp/cost-cards/items/${id}/price`, { clientKey, priceCents, expectedPriceCents });
const cardsOn = async (cookie: string, date = bizDate): Promise<CostCard[]> => (await api(ctx.app, cookie, 'GET', `/api/erp/cost-cards/cards?date=${date}`)).body;
const options = async (cookie: string): Promise<CostCardOptions> => (await api(ctx.app, cookie, 'GET', '/api/erp/cost-cards/options')).body;
const revise = (id: number, body: Record<string, unknown>, cookie = chef, clientKey = randomUUID()) => api(ctx.app, cookie, 'POST', `/api/erp/cost-cards/${id}/revise`, { clientKey, ...body });
const unquick = (id: number, cookie = chef, clientKey = randomUUID()) => api(ctx.app, cookie, 'POST', `/api/erp/cost-cards/quicks/${id}/remove`, { clientKey });

beforeAll(async () => {
  ctx = await setup();
  const hire = async (username: string, displayName: string, position: PositionKey) => {
    await createStaff(ctx.sql, { username, displayName, role: 'clerk', position, password: PASSWORD, mustChangePassword: false });
    return login(ctx.app, username);
  };
  chef = await hire('cc-chef', '王师傅', 'kitchen.staff');
  cook = await hire('cc-cook', '李师傅', 'kitchen.staff');
  waiter = await hire('cc-waiter', '小何', 'dining.staff');
  tech = await hire('cc-tech', '技师小美', 'kangmei.staff');
  buyer = await hire('cc-buyer', '外联小曾', 'outreach.staff');
}, 60_000);
afterAll(async () => ctx?.close());

describe('成本卡：权限按板块', () => {
  it('岗位建议权限：餐饮、出品部是餐饮板块，娱乐、康美各自的板块；外联部与总经办填单换价；「建卡」与餐饮、出品负责人的「全部」都没有了', async () => {
    const rows = await ctx.sql<{ positionKey: string; permission: string }[]>`
      SELECT position_key, permission FROM position_suggestions WHERE permission LIKE 'costcard.%' ORDER BY position_key, permission`;
    const of = (p: string) => rows.filter((r) => r.permission === p).map((r) => r.positionKey);
    expect(of('costcard.create')).toEqual([]);
    expect(of('costcard.dining')).toEqual(['dining.lead', 'dining.staff', 'gmo', 'kitchen.lead', 'kitchen.staff']);
    expect(of('costcard.ent')).toEqual(['ent.lead', 'ent.staff', 'gmo']);
    expect(of('costcard.kangmei')).toEqual(['gmo', 'kangmei.lead', 'kangmei.staff']);
    // 每日用品给各个部门（店主 2026-12-10 CC17，迁移 885）：除外联部以外 12 个部门的负责人与员工，加总经办
    expect(of('costcard.daily')).toEqual(['gmo', ...COSTCARD_DAILY_DEPARTMENTS.flatMap((d) => [`${d}.lead`, `${d}.staff`])].sort());
    expect(of('costcard.price')).toEqual(['gmo', 'outreach.lead', 'outreach.staff']);
    expect(of('costcard.all')).toEqual(['gmo']);
  });

  it('外联部只进填单换价（能看原料、改价），看不到、建不了成本卡；业务部门看不到换价流水、改不了价', async () => {
    expect((await api(ctx.app, buyer, 'GET', '/api/erp/cost-cards/options')).status).toBe(200);
    expect((await api(ctx.app, buyer, 'GET', '/api/erp/cost-cards/prices')).status).toBe(200);
    expect((await api(ctx.app, buyer, 'GET', '/api/erp/cost-cards/days')).status).toBe(403);
    expect((await api(ctx.app, buyer, 'GET', '/api/erp/cost-cards/cards?date=2026-01-01')).status).toBe(403);
    expect((await card({ board: 'dining', name: 'x', lines: [{ itemId: 1, qtyMilli: 1000 }] }, buyer)).status).toBe(403);
    expect((await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/prices')).status).toBe(403);
    expect((await addItem({ board: 'dining', name: '牛肉', unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents: 6000 }, chef)).status).toBe(403);
    // 没有任何成本卡权限的岗位（保安部员工；前厅部 2026-12-10 起有每日用品）进不来
    await createStaff(ctx.sql, { username: 'cc-guard', displayName: '保安小林', role: 'clerk', position: 'security.staff', password: PASSWORD, mustChangePassword: false });
    expect((await api(ctx.app, await login(ctx.app, 'cc-guard'), 'GET', '/api/erp/cost-cards/options')).status).toBe(403);
  });
});

describe('成本卡：填单换价（原料）', () => {
  it('新增原料：四个板块各一份；按件的称呼默认「个」；同板块重名拒绝，别的板块可以；同一个编号重发只建一样，内容不同拒绝', async () => {
    for (const [key, body] of [
      ['牛肉', { board: 'dining', name: '牛肉', unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents: 6000 }],
      ['土豆', { board: 'dining', name: '土豆', unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents: 350 }],
      ['生抽', { board: 'dining', name: '生抽', unit: 'ml', pack: '瓶', sizeMilli: 500_000, priceCents: 800 }],
      ['鸡蛋', { board: 'dining', name: '鸡蛋', unit: 'pc', pack: '板', sizeMilli: 30_000, priceCents: 2400 }],
      ['精油', { board: 'kangmei', name: '精油', unit: 'ml', pack: '瓶', sizeMilli: 100_000, priceCents: 12000 }],
      ['毛巾', { board: 'kangmei', name: '毛巾', unit: 'pc', pack: '条', sizeMilli: 1000, priceCents: 1500, pcLabel: '条' }],
    ] as const) {
      const r = await addItem(body);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      item[key] = r.body.item;
    }
    expect(item['鸡蛋']).toMatchObject({ pcLabel: '个', unit: 'pc' });
    expect(item['牛肉']).toMatchObject({ pcLabel: '', sizeMilli: 500_000, priceCents: 6000 });
    expect((await addItem({ board: 'dining', name: ' 牛肉 ', unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents: 5000 })).body.error.code).toBe('ITEM_NAME_TAKEN');
    const other = await addItem({ board: 'ent', name: '牛肉', unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents: 6000 });
    expect(other.status).toBe(200);
    const key = randomUUID();
    const body = { board: 'daily', name: '牙刷', unit: 'pc', pack: '包', sizeMilli: 50_000, priceCents: 2500, pcLabel: '支' };
    const first = await addItem(body, buyer, key);
    expect((await addItem(body, buyer, key)).body).toMatchObject({ replayed: true, item: { id: first.body.item.id } });
    expect((await addItem({ ...body, priceCents: 2600 }, buyer, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 数据库兜底：名称、单位等建好后不改
    await expect(ctx.sql`UPDATE cost_items SET name = '改名' WHERE id = ${item['牛肉']!.id}`).rejects.toThrow();
  });

  it('看得到的原料：业务部门只看自己板块的（加每日用品，店主 2026-12-10），外联部看四个板块', async () => {
    const names = async (cookie: string) => ((await api(ctx.app, cookie, 'GET', '/api/erp/cost-cards/options')).body.items as CostItem[]).map((i) => `${i.board}:${i.name}`);
    expect(await names(chef)).toEqual(['daily:牙刷', 'dining:牛肉', 'dining:土豆', 'dining:生抽', 'dining:鸡蛋']);
    expect(await names(tech)).toEqual(['daily:牙刷', 'kangmei:精油', 'kangmei:毛巾']);
    expect(await names(buyer)).toEqual(expect.arrayContaining(['dining:牛肉', 'ent:牛肉', 'kangmei:精油', 'daily:牙刷']));
  });

  it('折算单价：克、毫升按每 100，件按每件', () => {
    expect(itemRefCents(item['牛肉']!)).toBe(1200); // ¥60 / 500g → ¥12.00 / 100g
    expect(itemRefCents(item['生抽']!)).toBe(160);
    expect(itemRefCents(item['鸡蛋']!)).toBe(80); // ¥24 / 30 个 → ¥0.80 / 个
    expect(itemLineCents(250_000, 6000, 500_000)).toBe(3000);
    expect(itemLineCents(1_000, 1, 3_000)).toBe(0); // 不到半分舍掉
    expect(itemLineCents(1_500, 1, 1_000)).toBe(2); // 半分进一
  });
});

describe('成本卡：建单、出单、删除、出单表转交', () => {
  let beefCard: CostCard;
  it('建单：服务端按此刻的采购价算每行与合计；同一个编号重发只建一张，内容不同拒绝', async () => {
    const key = randomUUID();
    const body = {
      board: 'dining',
      name: '黄焖牛肉',
      lines: [
        { itemId: item['牛肉']!.id, qtyMilli: 250_000 },
        { itemId: item['土豆']!.id, qtyMilli: 150_000 },
        { itemId: item['生抽']!.id, qtyMilli: 20_000 },
      ],
    };
    const r = await card(body, chef, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    beefCard = r.body.card;
    bizDate = beefCard.businessDate;
    // 250g × ¥60/500g = 3000；150g × ¥3.5/500g = 105；20ml × ¥8/500ml = 32
    expect(beefCard).toMatchObject({
      board: 'dining',
      name: '黄焖牛肉',
      createdBy: '王师傅',
      dept: 'kitchen',
      deptName: '出品部',
      revisedBy: null,
      baseTotalCents: 3137,
      totalCents: 3137,
      legacy: false,
      billedAt: null,
    });
    expect(beefCard.cardNo).toMatch(/^CB\d{8}-\d{4}$/);
    expect(beefCard.lines[0]).toMatchObject({ name: '牛肉', qtyUnit: '克', refCents: 1200, refUnit: '100g', subCents: 3000, deleted: false });
    expect((await card(body, chef, key)).body).toMatchObject({ replayed: true, card: { id: beefCard.id } });
    expect((await card({ ...body, name: '换了名字' }, chef, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('只能建自己板块的卡、用自己板块的原料；同一原料重复、没有原料都拒绝', async () => {
    expect((await card({ board: 'kangmei', name: '精油SPA', lines: [{ itemId: item['精油']!.id, qtyMilli: 30_000 }] }, chef)).status).toBe(403);
    expect((await card({ board: 'dining', name: '串板块', lines: [{ itemId: item['精油']!.id, qtyMilli: 30_000 }] }, chef)).body.error.code).toBe('ITEM_BOARD');
    expect((await card({ board: 'dining', name: 'x', lines: [] })).status).toBe(400);
    const dup = await card({
      board: 'dining',
      name: 'x',
      lines: [
        { itemId: item['土豆']!.id, qtyMilli: 1000 },
        { itemId: item['土豆']!.id, qtyMilli: 2000 },
      ],
    });
    expect(dup.body.error.code).toBe('DUPLICATE_ITEM');
    const spa = await card({ board: 'kangmei', name: '精油SPA', lines: [{ itemId: item['精油']!.id, qtyMilli: 30_000 }] }, tech);
    expect(spa.body.card).toMatchObject({ board: 'kangmei', totalCents: 3600 });
  });

  it('看卡：只看本部门的（同一个板块别的部门建的看不到，第三次开发）；同部门的别人建的也看得到（「部门他人」），历史日期栏分自己与别人', async () => {
    await card({ board: 'dining', name: '番茄炒蛋', lines: [{ itemId: item['鸡蛋']!.id, qtyMilli: 3_000 }] }, cook);
    await card({ board: 'dining', name: '鸡蛋羹', lines: [{ itemId: item['鸡蛋']!.id, qtyMilli: 2_000 }] }, waiter);
    expect((await cardsOn(chef)).map((c) => c.name)).toEqual(['番茄炒蛋', '黄焖牛肉']);
    expect((await cardsOn(waiter)).map((c) => c.name)).toEqual(['鸡蛋羹']);
    expect((await cardsOn(tech)).map((c) => c.name)).toEqual(['精油SPA']);
    expect((await cardsOn(ctx.owner)).map((c) => c.name)).toEqual(['鸡蛋羹', '番茄炒蛋', '精油SPA', '黄焖牛肉']);
    expect((await options(chef)).dept).toEqual({ key: 'kitchen', name: '出品部' });
    expect((await options(ctx.owner)).dept).toBeNull();
    const days = (await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/days')).body;
    expect(days).toEqual([{ date: bizDate, mineCount: 1, mineCents: 3137, othersCount: 1, othersCents: 240 }]);
    expect((await api(ctx.app, waiter, 'GET', '/api/erp/cost-cards/days')).body).toEqual([{ date: bizDate, mineCount: 1, mineCents: 160, othersCount: 0, othersCents: 0 }]);
    const range = (await api(ctx.app, chef, 'GET', `/api/erp/cost-cards/cards?from=${bizDate}&to=${bizDate}`)).body as CostCard[];
    expect(range).toHaveLength(2);
    expect((await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/cards?from=2025-01-01&to=2026-12-31')).status).toBe(400);
  });

  it('改采购价：记一条换价流水，卡按现价重算（建单时的合计不变）；别人先改过拒绝；原样重提按改好了算；价格没变拒绝', async () => {
    const key = randomUUID();
    const r = await reprice(item['牛肉']!.id, 6600, 6000, buyer, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 外联部看不到卡，不报重算了几张
    expect(r.body).toMatchObject({ item: { priceCents: 6600 }, change: { fromCents: 6000, toCents: 6600, by: '外联小曾' }, cards: 0, replayed: false });
    expect((await reprice(item['牛肉']!.id, 6600, 6000, buyer, key)).body).toMatchObject({ replayed: true, item: { priceCents: 6600 } });
    expect((await reprice(item['牛肉']!.id, 7000, 6000)).body.error.code).toBe('PRICE_CHANGED');
    expect((await reprice(item['牛肉']!.id, 6600, 6600)).body.error.code).toBe('PRICE_SAME');
    // 管理者改价：报出用到它的卡有几张
    const boss = await reprice(item['土豆']!.id, 400, 350, ctx.owner);
    expect(boss.body.cards).toBe(1);
    const beef = (await cardsOn(chef)).find((c) => c.id === beefCard.id)!;
    // 250g × ¥66/500g = 3300；150g × ¥4/500g = 120；生抽 32
    expect(beef).toMatchObject({ baseTotalCents: 3137, totalCents: 3452 });
    const changes = (await api(ctx.app, buyer, 'GET', '/api/erp/cost-cards/prices')).body;
    expect(changes.map((c: { itemId: number; toCents: number }) => [c.itemId, c.toCents])).toEqual([
      [item['牛肉']!.id, 6600],
      [item['土豆']!.id, 400],
    ]);
    await expect(ctx.sql`DELETE FROM cost_item_prices`).rejects.toThrow();
  });

  let issueId = 0;
  it('一键出单：所选的卡一起出，按现价记每张卡；出过的卡还能再出；只能出自己板块的卡；不扣库存', async () => {
    const stockBefore = await ctx.sql`SELECT id, stock_milli FROM materials ORDER BY id`;
    const mine = (await cardsOn(chef)).map((c) => c.id);
    const key = randomUUID();
    const r = await issue(mine, chef, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    issueId = r.body.issue.id;
    expect(r.body.issue.issueNo).toMatch(/^RC\d{8}-\d{4}$/);
    expect(r.body.issue).toMatchObject({ totalCents: 3452 + 240 });
    expect(r.body.issue.cards).toHaveLength(2);
    expect((await issue([...mine].reverse(), chef, key)).body).toMatchObject({ replayed: true, issue: { id: issueId } });
    expect((await cardsOn(chef)).every((c) => c.billedAt)).toBe(true);
    const again = await issue([beefCard.id], chef);
    expect(again.status).toBe(200);
    expect(again.body.issue.id).not.toBe(issueId);
    const spa = (await cardsOn(tech))[0]!;
    expect((await issue([spa.id], chef)).status).toBe(403);
    // 同一个板块、别的部门的卡也出不了（第三次开发：按部门绑定）
    expect((await issue([beefCard.id], waiter)).status).toBe(403);
    expect(await ctx.sql`SELECT id, stock_milli FROM materials ORDER BY id`).toEqual(stockBefore);
  });

  it('转交：「转交成本卡」去掉了（第三次开发），出单表照旧记收件人，只有出单的人（或管理者）能转交', async () => {
    const card1 = { cardId: beefCard.id, channel: 'mail', recipient: 'chef@example.com' };
    expect((await api(ctx.app, chef, 'POST', '/api/erp/cost-cards/sends', { clientKey: randomUUID(), ...card1 })).body.error.code).toBe('CARD_SEND_REMOVED');
    const key = randomUUID();
    const bill = { issueId, channel: 'wx', recipient: '财务群' };
    expect((await api(ctx.app, waiter, 'POST', '/api/erp/cost-cards/sends', { clientKey: randomUUID(), ...bill })).status).toBe(403);
    const r = await api(ctx.app, chef, 'POST', '/api/erp/cost-cards/sends', { clientKey: key, ...bill });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await api(ctx.app, chef, 'POST', '/api/erp/cost-cards/sends', { clientKey: key, ...bill })).body).toMatchObject({ replayed: true, id: r.body.id });
    expect((await cardsOn(chef)).find((c) => c.id === beefCard.id)).not.toHaveProperty('sentTo');
  });

  it('删除：只能删自己建的（管理者能删别人的）；删了的不再显示、不能出单；原样重提按删好了算', async () => {
    const egg = (await cardsOn(chef)).find((c) => c.name === '番茄炒蛋')!;
    expect((await api(ctx.app, chef, 'POST', `/api/erp/cost-cards/${egg.id}/delete`, { clientKey: randomUUID() })).status).toBe(403);
    expect((await api(ctx.app, waiter, 'POST', `/api/erp/cost-cards/${beefCard.id}/delete`, { clientKey: randomUUID() })).status).toBe(403);
    const key = randomUUID();
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/cost-cards/${egg.id}/delete`, { clientKey: key })).body).toMatchObject({ replayed: false, id: egg.id });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/cost-cards/${egg.id}/delete`, { clientKey: key })).body).toMatchObject({ replayed: true });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/cost-cards/${egg.id}/delete`, { clientKey: randomUUID() })).body.error.code).toBe('CARD_VOIDED');
    expect((await cardsOn(chef)).map((c) => c.name)).toEqual(['黄焖牛肉']);
    expect((await issue([egg.id])).body.error.code).toBe('CARD_CHANGED');
    // 出过单的新卡也能删（样稿如此）
    const extra = await card({ board: 'dining', name: '临时', lines: [{ itemId: item['土豆']!.id, qtyMilli: 1000 }] });
    await issue([extra.body.card.id]);
    expect((await api(ctx.app, chef, 'POST', `/api/erp/cost-cards/${extra.body.card.id}/delete`, { clientKey: randomUUID() })).status).toBe(200);
    await expect(ctx.sql`UPDATE cost_cards SET name = '改名' WHERE id = ${egg.id}`).rejects.toThrow();
  });

  it('删除原料：卡里照旧按删除前的价格算、标「已删除」；货架上没有了，不能再建单、改价', async () => {
    const key = randomUUID();
    const del = await api(ctx.app, buyer, 'POST', `/api/erp/cost-cards/items/${item['生抽']!.id}/delete`, { clientKey: key });
    expect(del.body).toMatchObject({ replayed: false });
    expect((await api(ctx.app, buyer, 'POST', `/api/erp/cost-cards/items/${item['生抽']!.id}/delete`, { clientKey: key })).body).toMatchObject({ replayed: true });
    const beef = (await cardsOn(chef)).find((c) => c.id === beefCard.id)!;
    expect(beef.lines.find((l) => l.name === '生抽')).toMatchObject({ deleted: true, subCents: 32 });
    expect(beef.totalCents).toBe(3452);
    const names = ((await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/options')).body.items as CostItem[]).map((i) => i.name);
    expect(names).not.toContain('生抽');
    expect((await card({ board: 'dining', name: 'x', lines: [{ itemId: item['生抽']!.id, qtyMilli: 1000 }] })).body.error.code).toBe('ITEM_NOT_FOUND');
    expect((await reprice(item['生抽']!.id, 900, 800)).status).toBe(404);
    // 同名的可以再建一样（删掉的不占名字）
    expect((await addItem({ board: 'dining', name: '生抽', unit: 'ml', pack: '瓶', sizeMilli: 500_000, priceCents: 900 })).status).toBe(200);
  });

  it('结果待确认：九种写入的编号查得回；没登记的可以确认作废，之后原请求到达被拒绝', async () => {
    expect(FENCED_OPS).toEqual(
      expect.arrayContaining(['cost_card', 'cost_card_issue', 'cost_card_void', 'cost_card_revise', 'cost_card_quick', 'cost_item', 'cost_item_price', 'cost_item_delete', 'cost_card_send']),
    );
    const lostCard = randomUUID();
    expect((await api(ctx.app, chef, 'POST', `/api/erp/ops/${lostCard}/abandon`, { type: 'cost_card' })).body).toMatchObject({ found: false, abandoned: true });
    expect((await card({ board: 'dining', name: '晚到', lines: [{ itemId: item['土豆']!.id, qtyMilli: 1000 }] }, chef, lostCard)).body.error.code).toBe('OP_ABANDONED');
    const lostItem = randomUUID();
    expect((await api(ctx.app, buyer, 'POST', `/api/erp/ops/${lostItem}/abandon`, { type: 'cost_item' })).body).toMatchObject({ found: false, abandoned: true });
    expect((await addItem({ board: 'daily', name: '晚到', unit: 'pc', pack: '个', sizeMilli: 1000, priceCents: 100 }, buyer, lostItem)).body.error.code).toBe('OP_ABANDONED');
    const lostPrice = randomUUID();
    expect((await api(ctx.app, buyer, 'POST', `/api/erp/ops/${lostPrice}/abandon`, { type: 'cost_item_price' })).body).toMatchObject({ found: false, abandoned: true });
    expect((await reprice(item['牛肉']!.id, 7000, 6600, buyer, lostPrice)).body.error.code).toBe('OP_ABANDONED');
    // 转交记录（Codex 审查 50ea1f1）：没记上的确认作废以后，原请求晚到也不记；记上了的查得回、不能作废
    const lostSend = randomUUID();
    const send = { issueId, channel: 'wx', recipient: '厨师长' };
    expect((await api(ctx.app, chef, 'POST', `/api/erp/ops/${lostSend}/abandon`, { type: 'cost_card_send' })).body).toMatchObject({ found: false, abandoned: true });
    expect((await api(ctx.app, chef, 'POST', '/api/erp/cost-cards/sends', { clientKey: lostSend, ...send })).body.error.code).toBe('OP_ABANDONED');
    const sentKey = randomUUID();
    const sent = await api(ctx.app, chef, 'POST', '/api/erp/cost-cards/sends', { clientKey: sentKey, ...send });
    expect(sent.status).toBe(200);
    expect((await api(ctx.app, chef, 'GET', `/api/erp/ops/${sentKey}?type=cost_card_send`)).body).toMatchObject({ found: true, refId: sent.body.id });
    expect((await api(ctx.app, chef, 'POST', `/api/erp/ops/${sentKey}/abandon`, { type: 'cost_card_send' })).body).toMatchObject({ found: true, abandoned: false });
    expect((await api(ctx.app, buyer, 'POST', `/api/erp/ops/${randomUUID()}/abandon`, { type: 'cost_card_send' })).status).toBe(403);
    const k = randomUUID();
    await addItem({ board: 'daily', name: '拖鞋', unit: 'pc', pack: '双', sizeMilli: 1000, priceCents: 300, pcLabel: '双' }, buyer, k);
    expect((await api(ctx.app, buyer, 'POST', `/api/erp/ops/${k}/abandon`, { type: 'cost_item' })).body).toMatchObject({ found: true, abandoned: false });
  });
});

describe('成本卡：第三次开发（修改、快捷成本卡、金额上限）', () => {
  const beef = () => item['牛肉']!.id;
  const potato = () => item['土豆']!.id;

  it('修改：原卡作废（原因「修改」）、新卡接替（同一营业日与建卡人，记谁改的）；出过单的照旧算出过；同编号原样返回；只能改自己建的（「全部」能改别人的）', async () => {
    const old = (await cardsOn(chef)).find((c) => c.name === '黄焖牛肉')!;
    expect(old.billedAt).not.toBeNull();
    const key = randomUUID();
    const body = {
      name: '黄焖牛肉（大份）',
      lines: [
        { itemId: beef(), qtyMilli: 300_000 },
        { itemId: potato(), qtyMilli: 150_000 },
      ],
    };
    // 删了的原料带不进来
    expect((await revise(old.id, { ...body, lines: [...body.lines, { itemId: item['生抽']!.id, qtyMilli: 1000 }] })).body.error.code).toBe('ITEM_NOT_FOUND');
    // 同部门的别人、别的部门、别的板块都改不了
    expect((await revise(old.id, body, cook)).status).toBe(403);
    expect((await revise(old.id, body, waiter)).status).toBe(403);
    expect((await revise(old.id, body, tech)).status).toBe(403);
    expect((await revise(old.id, body, buyer)).status).toBe(403);
    const r = await revise(old.id, body, chef, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const next: CostCard = r.body.card;
    // 300g × ¥66/500g = 3960；150g × ¥4/500g = 120
    expect(next).toMatchObject({ name: '黄焖牛肉（大份）', businessDate: old.businessDate, createdBy: '王师傅', dept: 'kitchen', revisedBy: '王师傅', baseTotalCents: 4080, totalCents: 4080 });
    expect(next.id).not.toBe(old.id);
    expect(next.cardNo).not.toBe(old.cardNo);
    expect(next.createdAt).toBe(old.createdAt);
    expect(next.billedAt).toBe(old.billedAt);
    expect((await revise(old.id, body, chef, key)).body).toMatchObject({ replayed: true, card: { id: next.id } });
    expect((await revise(old.id, { ...body, name: '别的' }, chef, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await revise(old.id, body)).body.error.code).toBe('CARD_VOIDED');
    const names = (await cardsOn(chef)).map((c) => c.name);
    expect(names).toContain('黄焖牛肉（大份）');
    expect(names).not.toContain('黄焖牛肉');
    const [voided] = await ctx.sql<{ voidReason: string; voidKey: string }[]>`SELECT void_reason, void_key FROM cost_cards WHERE id = ${old.id}`;
    expect(voided).toEqual({ voidReason: '修改', voidKey: key });
    // 管理者改别人的：建卡人照旧，记管理者改的；出单状态顺着改过的链一直算
    const boss = await revise(next.id, { name: '黄焖牛肉', lines: [{ itemId: beef(), qtyMilli: 250_000 }] }, ctx.owner);
    expect(boss.body.card).toMatchObject({ createdBy: '王师傅', revisedBy: '测试店主', billedAt: old.billedAt, totalCents: 3300 });
    // 上一版按 ERP 物料建的卡（没有原料行）改不了
    const [me] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'cc-chef'`;
    const [legacy] = await ctx.sql<{ id: number }[]>`
      INSERT INTO cost_cards (card_no, board, name, business_date, base_total_cents, client_key, request_hash, created_by, dept)
      VALUES ('CB-LEGACY-1', 'dining', '旧卡', ${bizDate}, 500, gen_random_uuid(), 'h', ${me!.id}, 'kitchen') RETURNING id`;
    expect((await revise(Number(legacy!.id), body)).body.error.code).toBe('CARD_LEGACY');
    expect((await api(ctx.app, chef, 'POST', `/api/erp/cost-cards/${legacy!.id}/delete`, { clientKey: randomUUID() })).status).toBe(200);
    // 修改出来的卡数据库兜底：接替关系建好不改，一张卡只被接替一次
    await expect(ctx.sql`UPDATE cost_cards SET revises_id = NULL, revised_by = NULL, revised_at = NULL WHERE id = ${next.id}`).rejects.toThrow();
  });

  it('快捷成本卡：建单时勾上，本部门的人点得到（带原料与用量）；别的部门、别的板块、外联部看不到；同名再设换成新卡', async () => {
    const r = await card({
      board: 'dining',
      name: '红烧肉',
      lines: [
        { itemId: beef(), qtyMilli: 200_000 },
        { itemId: potato(), qtyMilli: 50_000 },
      ],
      quick: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const mine = (await options(chef)).quicks;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      board: 'dining',
      dept: 'kitchen',
      deptName: '出品部',
      name: '红烧肉',
      cardId: r.body.card.id,
      updatedBy: '王师傅',
      lines: [
        { itemId: beef(), qtyMilli: 200_000 },
        { itemId: potato(), qtyMilli: 50_000 },
      ],
    });
    expect((await options(cook)).quicks.map((q) => q.name)).toEqual(['红烧肉']);
    expect((await options(waiter)).quicks).toEqual([]);
    expect((await options(tech)).quicks).toEqual([]);
    expect((await options(buyer)).quicks).toEqual([]);
    expect((await options(ctx.owner)).quicks.map((q) => q.name)).toEqual(['红烧肉']);
    // 同部门的人同名再设一次（前后有空格也算同名）：还是这一张，换成新卡
    const again = await card({ board: 'dining', name: ' 红烧肉 ', lines: [{ itemId: beef(), qtyMilli: 180_000 }], quick: true }, cook);
    const after = (await options(chef)).quicks;
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: mine[0]!.id, cardId: again.body.card.id, updatedBy: '李师傅', lines: [{ itemId: beef(), qtyMilli: 180_000 }] });
    // 别的部门同名的各是各的
    await card({ board: 'dining', name: '红烧肉', lines: [{ itemId: potato(), qtyMilli: 100_000 }], quick: true }, waiter);
    expect((await options(waiter)).quicks.map((q) => [q.name, q.dept])).toEqual([['红烧肉', 'dining']]);
    expect((await options(chef)).quicks).toHaveLength(1);
    expect((await options(ctx.owner)).quicks.map((q) => q.dept).sort()).toEqual(['dining', 'kitchen']);
    // 没勾的不设；同一个编号勾与不勾是两回事（不勾的与加这一项以前的请求一样）
    const key = randomUUID();
    const plain = { board: 'dining', name: '白切鸡', lines: [{ itemId: potato(), qtyMilli: 1000 }] };
    await card(plain, chef, key);
    expect((await card({ ...plain, quick: false }, chef, key)).body).toMatchObject({ replayed: true });
    expect((await card({ ...plain, quick: true }, chef, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await options(chef)).quicks.map((q) => q.name)).toEqual(['红烧肉']);
  });

  it('快捷成本卡跟着修改走；修改时勾上按新品名再设一张；移除：本部门的人能移除，别的部门找不到，外联部不能用', async () => {
    const quick = (await options(cook)).quicks.find((q) => q.name === '红烧肉')!;
    const r = await revise(quick.cardId, { name: '红烧肉', lines: [{ itemId: beef(), qtyMilli: 220_000 }] }, cook);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await options(cook)).quicks.find((q) => q.id === quick.id)).toMatchObject({ cardId: r.body.card.id, lines: [{ itemId: beef(), qtyMilli: 220_000 }] });
    const r2 = await revise(r.body.card.id, { name: '红烧肉（小份）', lines: [{ itemId: beef(), qtyMilli: 120_000 }], quick: true }, cook);
    const both = (await options(cook)).quicks;
    expect(both.map((q) => q.name)).toEqual(['红烧肉', '红烧肉（小份）']);
    expect(both.every((q) => q.cardId === r2.body.card.id)).toBe(true);

    expect((await unquick(quick.id, waiter)).status).toBe(404);
    expect((await unquick(quick.id, buyer)).status).toBe(403);
    const key = randomUUID();
    expect((await unquick(quick.id, chef, key)).body).toMatchObject({ id: quick.id, replayed: false });
    expect((await unquick(quick.id, chef, key)).body).toMatchObject({ id: quick.id, replayed: true });
    expect((await unquick(quick.id, cook)).body.error.code).toBe('QUICK_REMOVED');
    expect((await options(cook)).quicks.map((q) => q.name)).toEqual(['红烧肉（小份）']);
    // 移除以后同名的可以再设；卡还在
    expect((await cardsOn(cook)).map((c) => c.id)).toContain(r2.body.card.id);
    await card({ board: 'dining', name: '红烧肉', lines: [{ itemId: beef(), qtyMilli: 200_000 }], quick: true }, chef);
    expect((await options(cook)).quicks.map((q) => q.name)).toEqual(['红烧肉', '红烧肉（小份）']);
  });

  it('结果待确认：修改、移除快捷成本卡的编号查得回；没登记的确认作废以后原请求到达被拒绝', async () => {
    const target = (await cardsOn(chef)).find((c) => c.name === '白切鸡')!;
    const lost = randomUUID();
    expect((await api(ctx.app, chef, 'POST', `/api/erp/ops/${lost}/abandon`, { type: 'cost_card_revise' })).body).toMatchObject({ found: false, abandoned: true });
    expect((await revise(target.id, { name: '白切鸡', lines: [{ itemId: potato(), qtyMilli: 2000 }] }, chef, lost)).body.error.code).toBe('OP_ABANDONED');
    const done = randomUUID();
    const r = await revise(target.id, { name: '白切鸡', lines: [{ itemId: potato(), qtyMilli: 2000 }] }, chef, done);
    expect((await api(ctx.app, chef, 'GET', `/api/erp/ops/${done}?type=cost_card_revise`)).body).toMatchObject({ found: true, refId: r.body.card.id });
    const q = (await options(chef)).quicks.find((x) => x.name === '红烧肉')!;
    const lostQ = randomUUID();
    expect((await api(ctx.app, chef, 'POST', `/api/erp/ops/${lostQ}/abandon`, { type: 'cost_card_quick' })).body).toMatchObject({ found: false, abandoned: true });
    expect((await unquick(q.id, chef, lostQ)).body.error.code).toBe('OP_ABANDONED');
    const doneQ = randomUUID();
    await unquick(q.id, chef, doneQ);
    expect((await api(ctx.app, chef, 'GET', `/api/erp/ops/${doneQ}?type=cost_card_quick`)).body).toMatchObject({ found: true, refId: q.id });
    expect((await api(ctx.app, buyer, 'POST', `/api/erp/ops/${randomUUID()}/abandon`, { type: 'cost_card_quick' })).status).toBe(403);
  });

  it('金额上限：一张卡超过上限的建不了、改不了；建好以后改价超过上限的出不了单（存下的金额都在安全整数以内，验收 P1）', async () => {
    // 验收复现：用量 99999.999、采购价 ¥999999.99、每采购单位 0.001 → 9999999800000001 分，换成 number 会丢精度
    expect(itemLineCentsExact(99_999_999, 99_999_999, 1)).toBe(9_999_999_800_000_001n);
    expect(Number.isSafeInteger(MAX_CARD_CENTS)).toBe(true);
    const truffle = (await addItem({ board: 'dining', name: '松露', unit: 'g', pack: '克', sizeMilli: 1, priceCents: 1 })).body.item as CostItem;
    const huge = await addItem({ board: 'dining', name: '金箔', unit: 'g', pack: '克', sizeMilli: 1, priceCents: 99_999_999 });
    const gold = huge.body.item as CostItem;
    expect((await card({ board: 'dining', name: '天价', lines: [{ itemId: gold.id, qtyMilli: 99_999_999 }] })).body.error.code).toBe('CARD_TOO_LARGE');
    const ok = await card({ board: 'dining', name: '松露汤', lines: [{ itemId: truffle.id, qtyMilli: 100_000 }] });
    expect(ok.body.card.totalCents).toBe(100_000);
    expect((await revise(ok.body.card.id, { name: '松露汤', lines: [{ itemId: gold.id, qtyMilli: 99_999_999 }] })).body.error.code).toBe('CARD_TOO_LARGE');
    // 建好以后改价：100g × ¥1000000/0.001g = 1e13 分，超过上限出不了单
    expect((await reprice(truffle.id, 100_000_000, 1)).status).toBe(200);
    expect((await issue([ok.body.card.id])).body.error.code).toBe('CARD_TOO_LARGE');
    const stored = await ctx.sql<{ cents: string }[]>`SELECT max(line_cents)::text AS cents FROM cost_card_item_lines`;
    expect(Number.isSafeInteger(Number(stored[0]!.cents))).toBe(true);
    // 收拾：删掉这张卡与两样原料，不影响后面的看板
    await api(ctx.app, chef, 'POST', `/api/erp/cost-cards/${ok.body.card.id}/delete`, { clientKey: randomUUID() });
    for (const it of [truffle, gold]) await api(ctx.app, buyer, 'POST', `/api/erp/cost-cards/items/${it.id}/delete`, { clientKey: randomUUID() });
  });
});

describe('成本卡：管理者看板（ERP「库存 → 成本」）', () => {
  it('按天、按板块汇总建单时的合计（删除的不算），按现价重算的合计；只有「全部」或「看成本」能看；能导出', async () => {
    const live = await cardsOn(ctx.owner);
    const sum = live.reduce((n, c) => n + c.baseTotalCents, 0);
    const current = live.reduce((n, c) => n + c.totalCents, 0);
    const r = await api(ctx.app, ctx.owner, 'GET', `/api/erp/cost-cards/board?from=${bizDate}&to=${bizDate}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ totalCents: sum, count: live.length, currentCents: current });
    expect(r.body.totals.kangmei).toEqual({ count: 1, cents: 3600 });
    expect((await api(ctx.app, chef, 'GET', `/api/erp/cost-cards/board?from=${bizDate}&to=${bizDate}`)).status).toBe(403);
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/erp/cost-cards/board/export?from=${bizDate}&to=${bizDate}`, headers: { cookie: ctx.owner } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('餐饮成本（元）');
  });
});
