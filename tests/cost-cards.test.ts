// 成本卡系统（2026-12-09 按店主样稿重做，docs/COST_CARDS.md 第 10 节，迁移 883）：
// 权限按板块（各部门只管自己板块的卡）、外联部填单换价（原料与采购价是成本卡自己的）、建单按此刻的采购价算、改价后按现价重算、
// 一键出单（出过的还能再出）、删除（只删自己建的，管理者能删别人的）、转交记录、结果待确认的查回与作废、管理者看板。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { itemLineCents, itemRefCents, type CostCard, type CostItem } from '../src/shared/cost-cards';
import { FENCED_OPS } from '../src/server/lib/fences';
import { COSTCARD_DAILY_DEPARTMENTS, type PositionKey } from '../src/shared/positions';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let chef: string; // 出品部员工：餐饮板块
let waiter: string; // 餐饮部员工：餐饮板块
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

beforeAll(async () => {
  ctx = await setup();
  const hire = async (username: string, displayName: string, position: PositionKey) => {
    await createStaff(ctx.sql, { username, displayName, role: 'clerk', position, password: PASSWORD, mustChangePassword: false });
    return login(ctx.app, username);
  };
  chef = await hire('cc-chef', '王师傅', 'kitchen.staff');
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

describe('成本卡：建单、出单、删除、转交', () => {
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
    expect(beefCard).toMatchObject({ board: 'dining', name: '黄焖牛肉', createdBy: '王师傅', baseTotalCents: 3137, totalCents: 3137, legacy: false, billedAt: null, sentTo: null });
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

  it('看卡：各部门只看自己板块的；同部门的别人建的也看得到（「部门他人」），历史日期栏分自己与别人', async () => {
    await card({ board: 'dining', name: '番茄炒蛋', lines: [{ itemId: item['鸡蛋']!.id, qtyMilli: 3_000 }] }, waiter);
    expect((await cardsOn(chef)).map((c) => c.name)).toEqual(['番茄炒蛋', '黄焖牛肉']);
    expect((await cardsOn(tech)).map((c) => c.name)).toEqual(['精油SPA']);
    expect((await cardsOn(ctx.owner)).map((c) => c.name)).toEqual(['番茄炒蛋', '精油SPA', '黄焖牛肉']);
    const days = (await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/days')).body;
    expect(days).toEqual([{ date: bizDate, mineCount: 1, mineCents: 3137, othersCount: 1, othersCents: 240 }]);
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
    expect(await ctx.sql`SELECT id, stock_milli FROM materials ORDER BY id`).toEqual(stockBefore);
  });

  it('转交：记收件人，卡上显示已发送；出单表只有出单的人（或管理者）能转交', async () => {
    const key = randomUUID();
    const body = { cardId: beefCard.id, channel: 'mail', recipient: 'chef@example.com' };
    const r = await api(ctx.app, chef, 'POST', '/api/erp/cost-cards/sends', { clientKey: key, ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await api(ctx.app, chef, 'POST', '/api/erp/cost-cards/sends', { clientKey: key, ...body })).body).toMatchObject({ replayed: true, id: r.body.id });
    expect((await cardsOn(chef)).find((c) => c.id === beefCard.id)!.sentTo).toBe('chef@example.com');
    expect((await api(ctx.app, tech, 'POST', '/api/erp/cost-cards/sends', { clientKey: randomUUID(), ...body })).status).toBe(403);
    const bill = { issueId, channel: 'wx', recipient: '财务群' };
    expect((await api(ctx.app, waiter, 'POST', '/api/erp/cost-cards/sends', { clientKey: randomUUID(), ...bill })).status).toBe(403);
    expect((await api(ctx.app, chef, 'POST', '/api/erp/cost-cards/sends', { clientKey: randomUUID(), ...bill })).status).toBe(200);
  });

  it('删除：只能删自己建的（管理者能删别人的）；删了的不再显示、不能出单；原样重提按删好了算', async () => {
    const egg = (await cardsOn(chef)).find((c) => c.name === '番茄炒蛋')!;
    expect((await api(ctx.app, chef, 'POST', `/api/erp/cost-cards/${egg.id}/delete`, { clientKey: randomUUID() })).status).toBe(403);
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

  it('结果待确认：七种写入的编号查得回；没登记的可以确认作废，之后原请求到达被拒绝', async () => {
    expect(FENCED_OPS).toEqual(expect.arrayContaining(['cost_card', 'cost_card_issue', 'cost_card_void', 'cost_item', 'cost_item_price', 'cost_item_delete', 'cost_card_send']));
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
    const send = { cardId: beefCard.id, channel: 'wx', recipient: '厨师长' };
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
