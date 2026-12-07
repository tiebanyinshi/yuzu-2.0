// 成本卡系统第一批（docs/COST_CARDS.md，迁移 880）：原料货架的单价口径、建卡快照、重发只建一张、一键出单（跨板块、只记成本不扣库存）、
// 作废、历史与导出、权限（三个部门的员工岗位默认能建卡）、结果待确认的查回与作废。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lineCostCents } from '../src/shared/cost-cards';
import { FENCED_OPS } from '../src/server/lib/fences';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let chef: string;
let tech: string;
let chefId: number;
let bizDate = '';
const mat: Record<string, number> = {};
const card = (body: Record<string, unknown>, cookie = chef, clientKey = randomUUID()) => api(ctx.app, cookie, 'POST', '/api/erp/cost-cards', { clientKey, ...body });
const issue = (cardIds: number[], cookie = chef, clientKey = randomUUID()) => api(ctx.app, cookie, 'POST', '/api/erp/cost-cards/issues', { clientKey, cardIds });

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  chefId = await createStaff(ctx.sql, { username: 'cc-chef', displayName: '王师傅', role: 'clerk', position: 'kitchen.staff', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'cc-tech', displayName: '技师小美', role: 'clerk', position: 'kangmei.staff', password: PASSWORD, mustChangePassword: false });
  chef = await login(ctx.app, 'cc-chef');
  tech = await login(ctx.app, 'cc-tech');
  // 牛肉：1 斤 = 500 g，参考价 40 元 / 斤（没入库过，按参考价起算：每 g 8 分）；精油：没有参考价（还没有成本）
  for (const [code, name, unit, factor, price] of [
    ['CC01', '牛肉', 'g', 500_000, 4000],
    ['CC02', '土豆', 'g', 500_000, 150],
    ['CC03', '精油', 'ml', 100_000, null],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
      code,
      name,
      category: '原料',
      inventoryUnit: unit,
      purchaseUnit: '斤',
      purchaseFactorMilli: factor,
      decimals: 0,
      ...(price === null ? {} : { refPriceCents: price }),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    mat[name] = r.body.id;
  }
}, 60_000);
afterAll(async () => ctx?.close());

describe('成本卡', () => {
  it('岗位默认权限：出品部、康美部员工能进；没有岗位权限的店员不能', async () => {
    expect((await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/options')).status).toBe(200);
    expect((await api(ctx.app, tech, 'GET', '/api/erp/cost-cards/options')).status).toBe(200);
    const [pos] = await ctx.sql<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM position_suggestions WHERE permission = 'costcard.create' AND position_key IN ('dining.staff', 'ent.staff', 'kangmei.staff', 'kitchen.staff')`;
    expect(pos!.n).toBe(4);
  });

  it('原料货架：单价 = 移动平均成本，没入库过的按参考价起算；没参考价的标成没有成本；我的板块按岗位推', async () => {
    const o = (await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/options')).body;
    const beef = o.materials.find((m: { id: number }) => m.id === mat['牛肉']);
    expect(beef.unitCostE4).toBe(80_000); // 4000 分 / 500 g = 8 分 / g
    expect(o.materials.find((m: { id: number }) => m.id === mat['精油']).unitCostE4).toBeNull();
    expect(o.myBoard).toBe('dining');
    expect(o.people.dining.map((p: { name: string }) => p.name)).toContain('王师傅');
    expect(o.people.kangmei.map((p: { name: string }) => p.name)).toContain('技师小美');
    expect((await api(ctx.app, tech, 'GET', '/api/erp/cost-cards/options')).body.myBoard).toBe('kangmei');
  });

  let beefId = 0;
  it('建卡：服务端按此刻单价算出快照；同一个编号重发只建一张，内容不同拒绝', async () => {
    const key = randomUUID();
    const body = {
      board: 'dining',
      name: '黄焖牛肉',
      madeByStaffId: chefId,
      lines: [
        { materialId: mat['牛肉'], qtyMilli: 250_000, lossBp: 1000 },
        { materialId: mat['土豆'], qtyMilli: 150_000 },
      ],
    };
    const r = await card(body, chef, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const expected = lineCostCents(250_000, 1000, 80_000) + lineCostCents(150_000, 0, 3_000);
    expect(expected).toBe(2200 + 45);
    expect(r.body.card).toMatchObject({ board: 'dining', name: '黄焖牛肉', madeByName: '王师傅', baseTotalCents: expected, costIncomplete: false });
    bizDate = r.body.card.businessDate;
    expect(r.body.card.cardNo).toMatch(/^CB\d{8}-\d{4}$/);
    beefId = r.body.card.id;
    const again = await card(body, chef, key);
    expect(again.body).toMatchObject({ replayed: true, card: { id: beefId } });
    expect((await card({ ...body, name: '换了名字' }, chef, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 之后改参考价，卡上的快照不变
    await ctx.sql`UPDATE materials SET ref_price_cents = 5000 WHERE id = ${mat['牛肉']!}`;
    const day = (await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/day')).body;
    expect(day.cards.find((c: { id: number }) => c.id === beefId).baseTotalCents).toBe(expected);
  });

  it('不挂价目项目的卡；有原料还没有成本的标出来；同一原料重复、没有原料都拒绝', async () => {
    const spa = await card({ board: 'kangmei', name: '精油全身SPA', lines: [{ materialId: mat['精油'], qtyMilli: 30_000 }] }, tech);
    expect(spa.body.card).toMatchObject({ board: 'kangmei', itemId: null, baseTotalCents: 0, costIncomplete: true });
    expect((await card({ board: 'daily', name: 'x', lines: [] })).status).toBe(400);
    const dup = await card({
      board: 'daily',
      name: 'x',
      lines: [
        { materialId: mat['土豆'], qtyMilli: 1000 },
        { materialId: mat['土豆'], qtyMilli: 2000 },
      ],
    });
    expect(dup.status).toBe(400);
  });

  it('一键出单：跨板块一起出，记张数与合计；不扣库存；出过的卡不能再出、不能作废', async () => {
    const day = (await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/day')).body;
    const ids = day.cards.map((c: { id: number }) => c.id);
    expect(ids).toHaveLength(2);
    const stockBefore = await ctx.sql`SELECT id, stock_milli FROM materials ORDER BY id`;
    const key = randomUUID();
    const r = await issue(ids, chef, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.issue).toMatchObject({ cardCount: 2, totalCents: 2245, boards: ['dining', 'kangmei'] });
    expect(r.body.issue.issueNo).toMatch(/^RC\d{8}-\d{4}$/);
    expect((await issue([...ids].reverse(), chef, key)).body).toMatchObject({ replayed: true, issue: { id: r.body.issue.id } });
    expect(await ctx.sql`SELECT id, stock_milli FROM materials ORDER BY id`).toEqual(stockBefore);
    expect((await issue([ids[0]])).body.error.code).toBe('CARD_CHANGED');
    const v = await api(ctx.app, chef, 'POST', `/api/erp/cost-cards/${beefId}/void`, { clientKey: randomUUID(), reason: '写错了' });
    expect(v.body.error?.code, JSON.stringify(v.body)).toBe('CARD_ISSUED');
    const after = (await api(ctx.app, chef, 'GET', '/api/erp/cost-cards/day')).body;
    expect(after.cards.every((c: { issue: unknown }) => c.issue)).toBe(true);
    expect(after.issues).toHaveLength(1);
  });

  it('作废：只能作废自己的（管理者可以作废别人的）；作废的不算进历史合计、不能出单', async () => {
    const r = await card({ board: 'daily', name: '客房日耗包', lines: [{ materialId: mat['土豆'], qtyMilli: 10_000 }] }, tech);
    const id = r.body.card.id;
    expect((await api(ctx.app, chef, 'POST', `/api/erp/cost-cards/${id}/void`, { clientKey: randomUUID(), reason: '不是我的' })).status).toBe(403);
    const vk = randomUUID();
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/erp/cost-cards/${id}/void`, { clientKey: vk, reason: '重复建了' });
    expect(v.body).toMatchObject({ replayed: false, card: { voided: { reason: '重复建了' } } });
    // 回复丢了原样重提：返回原来那次，不报「已经作废」；换了原因拒绝；编号查得回
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/cost-cards/${id}/void`, { clientKey: vk, reason: '重复建了' })).body).toMatchObject({ replayed: true });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/cost-cards/${id}/void`, { clientKey: vk, reason: '别的' })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${vk}/abandon`, { type: 'cost_card_void' })).body).toMatchObject({ found: true, abandoned: false });
    expect((await issue([id])).body.error.code).toBe('CARD_CHANGED');
    const h = (await api(ctx.app, chef, 'GET', `/api/erp/cost-cards/history?from=${bizDate}&to=${today}`)).body;
    expect(h.days).toEqual([{ date: bizDate, count: 2, totalCents: 2245 }]);
    // 数据库兜底：作废过的卡不能再改
    await expect(ctx.sql`UPDATE cost_cards SET name = '改名' WHERE id = ${id}`).rejects.toThrow();
  });

  it('导出 CSV：每行一样原料，带卡号、出单号', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: `/api/erp/cost-cards/export?from=${bizDate}&to=${bizDate}`, headers: { cookie: chef } });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('黄焖牛肉');
    expect(r.body).toContain('RC');
    expect(r.body).toContain('已作废');
  });

  it('结果待确认：建卡、出单的编号查得回；没登记的可以确认作废，之后原请求到达被拒绝', async () => {
    expect(FENCED_OPS).toEqual(expect.arrayContaining(['cost_card', 'cost_card_issue', 'cost_card_void']));
    const lost = randomUUID();
    expect((await api(ctx.app, chef, 'POST', `/api/erp/ops/${lost}/abandon`, { type: 'cost_card' })).body).toMatchObject({ found: false, abandoned: true });
    expect((await card({ board: 'dining', name: '晚到', lines: [{ materialId: mat['土豆'], qtyMilli: 1000 }] }, chef, lost)).body.error.code).toBe('OP_ABANDONED');
    const k = randomUUID();
    await card({ board: 'dining', name: '茶歇果盘', lines: [{ materialId: mat['土豆'], qtyMilli: 1000 }] }, chef, k);
    expect((await api(ctx.app, chef, 'POST', `/api/erp/ops/${k}/abandon`, { type: 'cost_card' })).body).toMatchObject({ found: true, abandoned: false });
  });
});

describe('成本卡第二批：价格浮动与按现价重算', () => {
  it('改参考价记一条价格浮动、带经办人；原样重提按改好了算；别人先改过拒绝；没权限的改不了', async () => {
    const before = (await api(ctx.app, chef, 'GET', `/api/erp/cost-cards/prices/${mat['土豆']}`)).body;
    expect(before.points.at(-1)).toMatchObject({ kind: 'initial', costE4: 3_000 });
    // 店员（出品部员工）只能看，不能改
    expect((await api(ctx.app, chef, 'PUT', `/api/erp/cost-cards/prices/${mat['土豆']}`, { clientKey: randomUUID(), refPriceCents: 200, expectedRefPriceCents: 150 })).status).toBe(403);
    const body = { clientKey: randomUUID(), refPriceCents: 200, expectedRefPriceCents: 150 };
    const r = await api(ctx.app, ctx.owner, 'PUT', `/api/erp/cost-cards/prices/${mat['土豆']}`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ refPriceCents: 200, unitCostE4: 4_000, lastChange: { oldCostE4: 3_000, newCostE4: 4_000 }, changes30d: 1 });
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/erp/cost-cards/prices/${mat['土豆']}`, body)).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/erp/cost-cards/prices/${mat['土豆']}`, { clientKey: randomUUID(), refPriceCents: 300, expectedRefPriceCents: 150 })).body.error.code).toBe(
      'PRICE_CHANGED',
    );
    const after = (await api(ctx.app, chef, 'GET', `/api/erp/cost-cards/prices/${mat['土豆']}`)).body;
    expect(after.points.filter((p: { kind: string }) => p.kind === 'ref_price')).toHaveLength(1);
    expect(after.points.at(-1)).toMatchObject({ kind: 'ref_price', oldCostE4: 3_000, costE4: 4_000, refCents: 200 });
    expect(after.points.at(-1).by).toBeTruthy();
    // Codex 审查 #278：200 生效、回复丢了，别人又改回 150，原样重提不能再写一次 200
    const back = await api(ctx.app, ctx.owner, 'PUT', `/api/erp/cost-cards/prices/${mat['土豆']}`, { clientKey: randomUUID(), refPriceCents: 150, expectedRefPriceCents: 200 });
    expect(back.body).toMatchObject({ refPriceCents: 150 });
    const replay = await api(ctx.app, ctx.owner, 'PUT', `/api/erp/cost-cards/prices/${mat['土豆']}`, body);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ refPriceCents: 150 });
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/erp/cost-cards/prices/${mat['土豆']}`, { ...body, refPriceCents: 250 })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 再改回 200，后面的现价用例按 2 元 / 斤算
    await api(ctx.app, ctx.owner, 'PUT', `/api/erp/cost-cards/prices/${mat['土豆']}`, { clientKey: randomUUID(), refPriceCents: 200, expectedRefPriceCents: 150 });
  });

  it('入库改了平均成本也记一条（不经过成本卡页面）；没变单价的改动不记', async () => {
    const n = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM material_price_changes WHERE material_id = ${mat['牛肉']!}`)[0]!.n);
    const n0 = await n();
    await ctx.sql`UPDATE materials SET note = '只改备注' WHERE id = ${mat['牛肉']!}`;
    expect(await n()).toBe(n0);
    await ctx.sql`UPDATE materials SET avg_cost_e4 = 120000, cost_estimated = false WHERE id = ${mat['牛肉']!}`;
    expect(await n()).toBe(n0 + 1);
    const [last] = await ctx.sql<{ kind: string; changedBy: number | null }[]>`SELECT kind, changed_by FROM material_price_changes WHERE material_id = ${mat['牛肉']!} ORDER BY id DESC LIMIT 1`;
    expect(last).toMatchObject({ kind: 'avg_cost', changedBy: null });
    // 流水只追加
    await expect(ctx.sql`DELETE FROM material_price_changes`).rejects.toThrow();
  });

  it('成本卡按现价重算、标出涨跌；建单时的快照不变', async () => {
    const day = (await api(ctx.app, chef, 'GET', `/api/erp/cost-cards/day?date=${bizDate}`)).body;
    const beef = day.cards.find((c: { name: string }) => c.name === '黄焖牛肉');
    // 牛肉 250g × 1.1 × 12 分 = 3300；土豆 150g × 0.4 分（参考价改成 2 元 / 斤）= 60
    expect(beef).toMatchObject({ baseTotalCents: 2245, currentTotalCents: 3300 + 60 });
    expect(beef.lines.find((l: { materialName: string }) => l.materialName === '牛肉')).toMatchObject({ unitCostE4: 80_000, currentUnitCostE4: 120_000, lineCents: 2200, currentLineCents: 3300 });
  });
});

describe('成本卡第三批：管理者看板', () => {
  it('按天、按板块汇总（作废的不算），算环比与按现价重算的合计；店员看不到，「看成本」的能看；能导出', async () => {
    // 前面的用例：bizDate 那天有黄焖牛肉（餐饮 2245）、精油全身SPA（康美 0），客房日耗包已作废；还有几张没成本的卡
    const day = (await api(ctx.app, ctx.owner, 'GET', `/api/erp/cost-cards/day?date=${bizDate}`)).body;
    const live = day.cards.filter((c: { voided: unknown }) => !c.voided);
    const sum = live.reduce((n: number, c: { baseTotalCents: number }) => n + c.baseTotalCents, 0);
    const current = live.reduce((n: number, c: { currentTotalCents: number }) => n + c.currentTotalCents, 0);
    const prev = new Date(`${bizDate}T00:00:00Z`);
    prev.setUTCDate(prev.getUTCDate() - 1);
    const from = prev.toISOString().slice(0, 10);
    const r = await api(ctx.app, ctx.owner, 'GET', `/api/erp/cost-cards/board?from=${from}&to=${bizDate}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.days.map((d: { date: string }) => d.date)).toEqual([from, bizDate]);
    expect(r.body.days[0]).toMatchObject({ totalCents: 0, count: 0, changeBp: null });
    expect(r.body.days[1]).toMatchObject({ totalCents: sum, count: live.length, changeBp: null });
    expect(r.body.totals.dining.cents).toBe(live.filter((c: { board: string }) => c.board === 'dining').reduce((n: number, c: { baseTotalCents: number }) => n + c.baseTotalCents, 0));
    expect(r.body.totals.daily.count).toBe(live.filter((c: { board: string }) => c.board === 'daily').length);
    expect(r.body).toMatchObject({ totalCents: sum, count: live.length, issuedCents: 2245, currentCents: current });
    // 店员（只有建卡）看不到看板；职责「成本」的（看成本 + 成本卡全部）看得到
    expect((await api(ctx.app, chef, 'GET', `/api/erp/cost-cards/board?from=${from}&to=${bizDate}`)).status).toBe(403);
    await createStaff(ctx.sql, { username: 'cc-cost', displayName: '成本小吴', role: 'backoffice', duties: ['cost'] as never, password: PASSWORD, mustChangePassword: false });
    expect((await api(ctx.app, await login(ctx.app, 'cc-cost'), 'GET', `/api/erp/cost-cards/board?from=${from}&to=${bizDate}`)).status).toBe(200);
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/erp/cost-cards/board/export?from=${from}&to=${bizDate}`, headers: { cookie: ctx.owner } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('餐饮成本（元）');
    expect(csv.body).toContain('合计');
  });
});
