// 下单人看不看得到价格（店主 2026-12-13「物料价格暂时不让下单人（即部门提需人）和库管能看到」，shared/request-prices.ts）：
//   · 规则 requester_prices：没设过按「看不到」；改要「维护采购规则」，输入要是布尔；
//   · 规则开着：部门申购、库管在采购商城（目录、比价、路由预览、我的需求、详情、版本、导出）与采购需求单（列表、详情、提交 / 修改的回复）
//     拿到的金额全是空的；各家报价的先后、推荐照样按价格在服务端排好；提交照常，库里的金额照记，店主与采购照样看得到；
//   · 规则关掉：部门申购照原来的样子看得到价；
//   · ERP 填单页：看不到价的人不填参考单价，系统按物料档案的参考价补；改单时沿用原单的。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { shiftDate } from '../src/shared/labels';
import { api, login, PASSWORD, setup, type TestContext, milli as q } from './helpers';

let ctx: TestContext;
let boss: string; // 店主 linlan
let buyer: string; // 采购经办 zhouyi：purchase.manage、request.review
let keeper: string; // 库管 lixiao：只有核库（request.stock）
let reqA: string; // 部门申购（运营部）：只有 request.create
let deptA: number;
let storeId: number;
let entityId: number;
let mat: { id: number; name: string; unit: string };
let supA: number;
let supB: number;
let today: string;
/** 贵的一家（先建、编号小）与便宜的一家 */
let dear: { id: number };
let cheap: { id: number };
const RULE_URL = '/api/inventory/requester-prices';

/** 整份回复里不是空的金额字段（以 Cents 结尾；定制预算是下单人自己填的，不算） */
const moneyLeaks = (v: unknown, path = ''): string[] => {
  if (Array.isArray(v)) return v.flatMap((x, i) => moneyLeaks(x, `${path}[${i}]`));
  if (v === null || typeof v !== 'object') return [];
  return Object.entries(v).flatMap(([k, x]) => (k.endsWith('Cents') && k !== 'budgetCents' ? (x === null ? [] : [`${path}.${k}`]) : moneyLeaks(x, `${path}.${k}`)));
};
/** 整份回复里有几个金额字段（证明不是因为没有这些字段才「没漏」） */
const moneyFields = (v: unknown): number => {
  if (Array.isArray(v)) return v.reduce((n: number, x) => n + moneyFields(x), 0);
  if (v === null || typeof v !== 'object') return 0;
  return Object.entries(v).reduce((n, [k, x]) => n + (k.endsWith('Cents') ? 1 : moneyFields(x)), 0);
};

const header = (over: Record<string, unknown> = {}) => ({
  clientKey: randomUUID(),
  storeId,
  entityId,
  contactName: '王小明',
  budgetProject: '布草消耗预算',
  needBy: shiftDate(today, 3),
  deliveryAddress: '本店布草仓',
  paymentIntent: 'company_direct',
  priority: 'normal',
  note: '',
  ...over,
});

async function listedSku(over: Record<string, unknown>) {
  const made = await api(ctx.app, buyer, 'POST', '/api/erp/shop/skus', {
    materialId: mat.id,
    supplierId: supA,
    skuCode: `SKU-${randomUUID().slice(0, 8)}`,
    priceCents: 1000,
    taxRateBp: 1300,
    moqMilli: q(10),
    leadDays: 5,
    freightCents: 500,
    validUntil: shiftDate(today, 365),
    storeIds: [],
    ...over,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  expect((await api(ctx.app, buyer, 'POST', `/api/erp/shop/skus/${made.body.id}/submit`, {})).status).toBe(200);
  const ok = await api(ctx.app, boss, 'POST', `/api/erp/shop/skus/${made.body.id}/approve`, {});
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  return ok.body as { id: number };
}

const setHidden = async (hidden: boolean) => {
  const r = await api(ctx.app, boss, 'PUT', RULE_URL, { hidden });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body).toEqual({ hidden });
};
const catalogOf = async (cookie: string) => {
  const r = await api(ctx.app, cookie, 'GET', `/api/erp/shop/catalog?storeId=${storeId}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { me: { seesPrices: boolean }; items: { material: { id: number }; fromGrossCents: number | null; offers: { skuId: number; grossCents: number | null; block: string | null }[] }[] };
};
const itemOf = async (cookie: string) => (await catalogOf(cookie)).items.find((i) => i.material.id === mat.id)!;
const submitCatalog = async (cookie: string, skuId: number) => {
  const r = await api(ctx.app, cookie, 'POST', '/api/erp/shop/requests', { ...header(), kind: 'catalog', lines: [{ skuId, priceVersion: 1, qtyMilli: q(20) }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { request: { id: number; lines: { refPriceCents: number | null }[] } };
};
const exportHeader = async (cookie: string) => {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/erp/shop/requests/export?scope=mine', headers: { cookie } });
  expect(res.statusCode).toBe(200);
  return res.body.split('\n')[0]!;
};

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  expect((await seedInventoryDemo(ctx.sql, ctx.config)).skipped).toBe(false);
  boss = await login(ctx.app, 'linlan', 'yuzu2026');
  buyer = await login(ctx.app, 'zhouyi', 'yuzu2026');
  keeper = await login(ctx.app, 'lixiao', 'yuzu2026');
  await api(ctx.app, boss, 'POST', '/api/inventory/departments', { name: '运营部' });
  deptA = ((await api(ctx.app, boss, 'GET', '/api/inventory/departments?all=1')).body as { id: number; name: string }[]).find((d) => d.name === '运营部')!.id;
  await createStaff(ctx.sql, { username: 'hide_a', displayName: '运营部申购', role: 'backoffice', duties: ['request'], departmentId: deptA, password: PASSWORD, mustChangePassword: false });
  reqA = await login(ctx.app, 'hide_a');
  storeId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM stores ORDER BY id LIMIT 1`)[0]!.id);
  entityId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM legal_entities ORDER BY id LIMIT 1`)[0]!.id);
  mat = (await ctx.sql<{ id: number; name: string; unit: string }[]>`SELECT id, name, purchase_unit AS unit FROM materials WHERE code = 'M016'`)[0]!;
  supA = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM suppliers WHERE code = 'S004'`)[0]!.id);
  supB = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM suppliers WHERE code <> 'S004' AND active ORDER BY id LIMIT 1`)[0]!.id);
  await ctx.sql`UPDATE suppliers SET admission = 'approved' WHERE id IN (${supA}, ${supB})`;
  // 贵的先建（编号小），便宜的后建：看不到价的人看到的先后要是便宜的在前
  dear = await listedSku({ supplierId: supA, priceCents: 1000, freightCents: 500 });
  cheap = await listedSku({ supplierId: supB, priceCents: 800, freightCents: 0 });
}, 120_000);
afterAll(async () => ctx.close());

describe('规则 requester_prices', () => {
  it('没设过按「看不到」；改要「维护采购规则」，输入要是布尔；改了记审计', async () => {
    expect((await api(ctx.app, boss, 'GET', RULE_URL)).body).toEqual({ hidden: true });
    // 采购经办看得到规则、改不了；部门申购、库管也改不了
    expect((await api(ctx.app, buyer, 'GET', RULE_URL)).body).toEqual({ hidden: true });
    for (const cookie of [buyer, keeper, reqA]) expect((await api(ctx.app, cookie, 'PUT', RULE_URL, { hidden: false })).status).toBe(403);
    expect((await api(ctx.app, null, 'GET', RULE_URL)).status).toBe(401);
    for (const bad of [{}, { hidden: 'no' }, { hidden: null }]) expect((await api(ctx.app, boss, 'PUT', RULE_URL, bad)).status).toBe(400);
    expect(await ctx.sql`SELECT 1 FROM settings WHERE key = 'requester_prices'`).toHaveLength(0);
    await setHidden(false);
    expect((await api(ctx.app, buyer, 'GET', RULE_URL)).body).toEqual({ hidden: false });
    const [log] = await ctx.sql<{ detail: { key: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'settings_updated' AND detail->>'key' = 'requester_prices' ORDER BY id DESC LIMIT 1`;
    expect(log?.detail.key).toBe('requester_prices');
    // 存坏了的按默认（看不到）
    await ctx.sql`UPDATE settings SET value = ${ctx.sql.json({ hidden: 'x' })} WHERE key = 'requester_prices'`;
    expect((await api(ctx.app, boss, 'GET', RULE_URL)).body).toEqual({ hidden: true });
    await setHidden(true);
  });
});

test('规则开着：部门申购、库管在采购商城看不到价', async ({ step }) => {
  await step('目录：金额全是空的，seesPrices 为否；各家报价便宜的排前面；店主、采购照样看得到', async () => {
    for (const cookie of [reqA, keeper]) {
      const c = await catalogOf(cookie);
      expect(c.me.seesPrices).toBe(false);
      expect(moneyLeaks(c)).toEqual([]);
      const item = c.items.find((i) => i.material.id === mat.id)!;
      expect(moneyFields(item)).toBeGreaterThan(0);
      expect(item.fromGrossCents).toBeNull();
      // 便宜的那家后建（编号大），照样排在前面
      expect(item.offers.filter((o) => o.block === null).map((o) => o.skuId)).toEqual([cheap.id, dear.id]);
    }
    for (const cookie of [boss, buyer]) {
      const c = await catalogOf(cookie);
      expect(c.me.seesPrices).toBe(true);
      const item = c.items.find((i) => i.material.id === mat.id)!;
      expect(item.fromGrossCents).toBe(904);
      expect(item.offers.find((o) => o.skuId === dear.id)!.grossCents).toBe(1130);
    }
  });
  await step('比价：金额全是空的，先后与推荐照样按总成本算好，推荐的说明里没有金额', async () => {
    const url = `/api/erp/shop/offers?materialId=${mat.id}&storeId=${storeId}&qtyMilli=${q(20)}`;
    const mine = (await api(ctx.app, reqA, 'GET', url)).body;
    expect(mine.seesPrices).toBe(false);
    expect(moneyLeaks(mine)).toEqual([]);
    expect(moneyFields(mine)).toBeGreaterThan(0);
    expect(mine.offers.map((o: { skuId: number }) => o.skuId)).toEqual([cheap.id, dear.id]);
    expect(mine.recommendedSkuId).toBe(cheap.id);
    expect(mine.recommendReason).toBeTruthy();
    expect(mine.recommendReason).not.toMatch(/¥|\d+\.\d\d/);
    const full = (await api(ctx.app, buyer, 'GET', url)).body;
    expect(full.seesPrices).toBe(true);
    expect(full.offers.map((o: { skuId: number; totalCents: number }) => [o.skuId, o.totalCents])).toEqual([
      [cheap.id, 18_080],
      [dear.id, 23_100],
    ]);
    expect(full.recommendReason).toContain('¥');
  });
  await step('提交前的路由预览：没有预计金额，提示里没有金额', async () => {
    const url = `/api/erp/shop/route-preview?storeId=${storeId}&kind=catalog&paymentIntent=dept_petty&lines=${dear.id}:${q(20)}`;
    // 询价门槛压到 1 分：一定触发「已达询价门槛」的提示
    const [rules] = await ctx.sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'purchase_rules'`;
    await ctx.sql`INSERT INTO settings (key, value) VALUES ('purchase_rules', ${ctx.sql.json({ ...rules?.value, quoteThresholdCents: 1 } as never)})
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    try {
      const mine = (await api(ctx.app, reqA, 'GET', url)).body as { estimateCents: number | null; hints: { code: string; text: string }[] };
      expect(mine.estimateCents).toBeNull();
      expect(moneyLeaks(mine)).toEqual([]);
      const threshold = mine.hints.find((h) => h.code === 'quote_threshold');
      expect(threshold?.text).toBeTruthy();
      expect(threshold!.text).not.toContain('¥');
      // 部门日额度：上限是规定，照写；今日已用、含本单多少不写
      const quota = mine.hints.find((h) => h.code === 'dept_daily_quota')!.text;
      expect(quota).toContain('日额度');
      expect(quota).not.toMatch(/已用 ¥|含本单/);
      // 采购自己没有部门，替运营部看
      const full = (await api(ctx.app, buyer, 'GET', `${url}&departmentId=${deptA}`)).body as { estimateCents: number | null; hints: { code: string; text: string }[] };
      expect(full.estimateCents).toBe(23_100);
      expect(full.hints.find((h) => h.code === 'quote_threshold')!.text).toContain('¥');
      expect(full.hints.find((h) => h.code === 'dept_daily_quota')!.text).toContain('含本单');
    } finally {
      if (rules) await ctx.sql`UPDATE settings SET value = ${ctx.sql.json(rules.value as never)} WHERE key = 'purchase_rules'`;
      else await ctx.sql`DELETE FROM settings WHERE key = 'purchase_rules'`;
    }
  });
  await step('照常提交：回复、我的需求、详情、版本、导出都没有金额；库里的金额照记，店主与采购看得到', async () => {
    const made = await submitCatalog(reqA, dear.id);
    const id = made.request.id;
    expect(moneyLeaks(made)).toEqual([]);
    expect(made.request.lines[0]!.refPriceCents).toBeNull();
    // 库里：含税单价、运费照记
    const [line] = await ctx.sql<{ refPriceCents: string; freightCents: string }[]>`SELECT ref_price_cents, freight_cents FROM purchase_request_lines WHERE request_id = ${id}`;
    expect([Number(line!.refPriceCents), Number(line!.freightCents)]).toEqual([1130, 500]);

    const list = (await api(ctx.app, reqA, 'GET', '/api/erp/shop/requests?scope=mine')).body;
    expect(list.requests.some((r: { id: number }) => r.id === id)).toBe(true);
    expect(moneyLeaks(list)).toEqual([]);
    for (const url of [`/api/erp/shop/requests/${id}`, `/api/erp/shop/requests/${id}/versions/1`, `/api/erp/requests/${id}`, '/api/erp/requests']) {
      const r = await api(ctx.app, reqA, 'GET', url);
      expect(r.status, `${url} ${JSON.stringify(r.body)}`).toBe(200);
      expect(moneyLeaks(r.body), url).toEqual([]);
    }
    // 详情里确实有金额字段，只是换成了空
    expect(moneyFields((await api(ctx.app, reqA, 'GET', `/api/erp/shop/requests/${id}`)).body)).toBeGreaterThan(0);
    expect((await api(ctx.app, reqA, 'GET', '/api/erp/requests')).body.me.seesPrices).toBe(false);
    // 库管（核库的人）看全部需求单，同样没有金额
    expect(moneyLeaks((await api(ctx.app, keeper, 'GET', `/api/erp/requests/${id}`)).body)).toEqual([]);
    expect(moneyLeaks((await api(ctx.app, keeper, 'GET', `/api/erp/shop/requests/${id}`)).body)).toEqual([]);

    // 导出：部门申购的没有「预估金额」这一列，店主的有
    expect(await exportHeader(reqA)).not.toContain('金额');
    expect(await exportHeader(reqA)).toContain('需求单号');
    expect(await exportHeader(boss)).toContain('预估金额（元）');

    // 店主、采购照样看得到
    for (const cookie of [boss, buyer]) {
      expect((await api(ctx.app, cookie, 'GET', `/api/erp/shop/requests/${id}`)).body.lines[0].refPriceCents).toBe(1130);
      expect((await api(ctx.app, cookie, 'GET', `/api/erp/requests/${id}`)).body.lines[0]).toMatchObject({ refPriceCents: 1130, mall: { freightCents: 500 } });
    }
    expect((await api(ctx.app, buyer, 'GET', '/api/erp/requests')).body.me.seesPrices).toBe(true);
  });
  await step('同一个操作编号原样重提：还是那一张，回复照样没有金额', async () => {
    const body = { ...header(), kind: 'catalog', lines: [{ skuId: cheap.id, priceVersion: 1, qtyMilli: q(10) }] };
    const first = await api(ctx.app, reqA, 'POST', '/api/erp/shop/requests', body);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const again = await api(ctx.app, reqA, 'POST', '/api/erp/shop/requests', body);
    expect(again.body).toMatchObject({ replayed: true, request: { id: first.body.request.id } });
    expect(moneyLeaks(again.body)).toEqual([]);
  });
  await step('定制申请里自己填的预算不是物料价格，提单人照样看得到（改单重提要原样带回来）', async () => {
    const line = {
      name: '定制迎宾地垫',
      expectedCategory: '',
      qtyMilli: q(2),
      unit: '条',
      details: '入口用',
      brandModel: '',
      link: '',
      reasonText: '旧的磨坏了',
      imageIds: [],
      customKind: 'custom',
      customSpec: { size: '120cm × 80cm', material: '尼龙', drawingUrl: 'https://example.com/drawing.pdf', budgetCents: 60_000 },
    };
    const r = await api(ctx.app, reqA, 'POST', '/api/erp/shop/requests', { ...header(), kind: 'custom', line });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.request.lines[0].customSpec.budgetCents).toBe(60_000);
    expect(moneyLeaks(r.body)).toEqual([]);
  });
});

test('规则开着：ERP 采购需求单', async ({ step }) => {
  await step('看不到价的人不填参考单价：按物料档案的参考价补；改单沿用原单的；回复里没有金额', async () => {
    await ctx.sql`UPDATE materials SET ref_price_cents = 4200 WHERE id = ${mat.id}`;
    const matLine = { materialId: mat.id, name: mat.name, purpose: '客用消耗', qtyMilli: q(3), unit: mat.unit };
    const made = await api(ctx.app, reqA, 'POST', '/api/erp/requests', { clientKey: randomUUID(), lines: [matLine] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body.request.id as number;
    expect(moneyLeaks(made.body)).toEqual([]);
    const stored = async () =>
      (await ctx.sql<{ refPriceCents: number | null }[]>`SELECT ref_price_cents FROM purchase_request_lines WHERE request_id = ${id} ORDER BY line_no`).map((l) =>
        l.refPriceCents === null ? null : Number(l.refPriceCents),
      );
    expect(await stored()).toEqual([4200]);
    expect((await api(ctx.app, buyer, 'GET', `/api/erp/requests/${id}`)).body.lines[0].refPriceCents).toBe(4200);
    // 物料的参考价之后改了：改单（页面带回来的参考单价是空的）沿用原单的，不跟着变；单位对不上的新行不补
    await ctx.sql`UPDATE materials SET ref_price_cents = 9900 WHERE id = ${mat.id}`;
    const edited = await api(ctx.app, reqA, 'PUT', `/api/erp/requests/${id}`, {
      lines: [
        { ...matLine, qtyMilli: q(5) },
        { ...matLine, unit: '车' },
      ],
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(moneyLeaks(edited.body)).toEqual([]);
    expect(await stored()).toEqual([4200, null]);
    // 元数据告诉填单页不出「参考单价」
    expect((await api(ctx.app, reqA, 'GET', '/api/erp/requests/meta')).body.me.seesPrices).toBe(false);
    expect((await api(ctx.app, boss, 'GET', '/api/erp/requests/meta')).body.me.seesPrices).toBe(true);
  });
  await step('看得到价的人填什么是什么：不填的不补', async () => {
    await ctx.sql`UPDATE materials SET ref_price_cents = 4200 WHERE id = ${mat.id}`;
    const made = await api(ctx.app, boss, 'POST', '/api/erp/requests', {
      clientKey: randomUUID(),
      departmentId: deptA,
      lines: [
        { materialId: mat.id, name: mat.name, purpose: '客用消耗', qtyMilli: q(1), unit: mat.unit },
        { materialId: mat.id, name: mat.name, purpose: '客用消耗', qtyMilli: q(1), unit: mat.unit, refPriceCents: 3000 },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.request.lines.map((l: { refPriceCents: number | null }) => l.refPriceCents)).toEqual([null, 3000]);
  });
});

describe('规则关掉：照原来的样子看得到价', () => {
  it('部门申购、库管的目录、比价、需求详情、导出都带金额；再开回来又看不到', async () => {
    const made = await submitCatalog(reqA, dear.id);
    await setHidden(false);
    try {
      for (const cookie of [reqA, keeper]) {
        const c = await catalogOf(cookie);
        expect(c.me.seesPrices).toBe(true);
        expect(c.items.find((i) => i.material.id === mat.id)!.fromGrossCents).toBe(904);
      }
      // 看得到价的人照原来的先后（按 SKU 编号），页面自己排
      expect((await itemOf(reqA)).offers.filter((o) => o.block === null).map((o) => o.skuId)).toEqual([dear.id, cheap.id]);
      const offers = (await api(ctx.app, reqA, 'GET', `/api/erp/shop/offers?materialId=${mat.id}&storeId=${storeId}&qtyMilli=${q(20)}`)).body;
      expect(offers).toMatchObject({ seesPrices: true, recommendedSkuId: cheap.id });
      expect(offers.recommendReason).toContain('¥');
      expect((await api(ctx.app, reqA, 'GET', `/api/erp/shop/requests/${made.request.id}`)).body.lines[0].refPriceCents).toBe(1130);
      expect((await api(ctx.app, reqA, 'GET', `/api/erp/requests/${made.request.id}`)).body.lines[0].refPriceCents).toBe(1130);
      expect((await api(ctx.app, reqA, 'GET', '/api/erp/requests')).body.me.seesPrices).toBe(true);
      expect(await exportHeader(reqA)).toContain('预估金额（元）');
    } finally {
      await setHidden(true);
    }
    expect((await catalogOf(reqA)).me.seesPrices).toBe(false);
    expect((await api(ctx.app, reqA, 'GET', `/api/erp/shop/requests/${made.request.id}`)).body.lines[0].refPriceCents).toBeNull();
  });
});

test('规则开回来以后：用到价格的判断照样在服务端算', async ({ step }) => {
  await step('部门日额度：超了照样拦；提示与原因里只写上限，不写今日已用、本单多少钱', async () => {
    const big = await listedSku({ supplierId: supA, priceCents: 5000, taxRateBp: 0, freightCents: 0, moqMilli: q(1) });
    const lines = [{ skuId: big.id, priceVersion: 1, qtyMilli: q(120) }]; // ¥6,000
    const first = await api(ctx.app, reqA, 'POST', '/api/erp/shop/requests', { ...header({ paymentIntent: 'dept_petty' }), kind: 'catalog', lines });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const preview = await api(ctx.app, reqA, 'GET', `/api/erp/shop/route-preview?storeId=${storeId}&kind=catalog&paymentIntent=dept_petty&lines=${big.id}:${q(120)}`);
    const hint = (preview.body.hints as { code: string; tone: string; text: string }[]).find((h) => h.code === 'dept_daily_quota')!;
    expect(hint.tone).toBe('warning');
    expect(hint.text).toContain('10,000');
    expect(hint.text).not.toMatch(/6,000|12,000/);
    const over = await api(ctx.app, reqA, 'POST', '/api/erp/shop/requests', { ...header({ paymentIntent: 'dept_petty' }), kind: 'catalog', lines });
    expect(over.status).toBe(422);
    expect(over.body.error).toMatchObject({ code: 'DEPT_DAILY_QUOTA', details: { limitCents: null, takenCents: null, requestCents: null } });
    expect(over.body.error.message).toContain('10,000');
    expect(over.body.error.message).not.toMatch(/6,000|12,000/);
    // 店主替运营部看同样的一单：数额照旧
    const seen = await api(ctx.app, boss, 'GET', `/api/erp/shop/route-preview?storeId=${storeId}&departmentId=${deptA}&kind=catalog&paymentIntent=dept_petty&lines=${big.id}:${q(120)}`);
    const full = (seen.body.hints as { code: string; text: string }[]).find((h) => h.code === 'dept_daily_quota')!.text;
    expect(full).toContain('6,000');
    expect(full).toContain('12,000');
  });
  await step('主管确认的金额门槛：部门申购不填参考单价，按补出来的物料参考价估；补不出来的不算', async () => {
    const headId = await createStaff(ctx.sql, { username: 'hide_head', displayName: '运营主管', role: 'backoffice', duties: ['request'], password: PASSWORD, mustChangePassword: false });
    const setHead = async (id: number | null) => {
      const d = ((await api(ctx.app, boss, 'GET', '/api/inventory/departments?all=1')).body as { id: number; name: string; active: boolean; sortOrder: number }[]).find((x) => x.id === deptA)!;
      expect((await api(ctx.app, boss, 'PUT', `/api/inventory/departments/${deptA}`, { name: d.name, active: d.active, sortOrder: d.sortOrder, headId: id })).status).toBe(200);
    };
    await ctx.sql`UPDATE materials SET ref_price_cents = 4200 WHERE id = ${mat.id}`;
    await setHead(headId);
    try {
      const submit = (qty: number, unit: string) =>
        api(ctx.app, reqA, 'POST', '/api/erp/requests', { clientKey: randomUUID(), lines: [{ materialId: mat.id, name: mat.name, purpose: '客用消耗', qtyMilli: q(qty), unit }] });
      // 默认规则「估价达到询价门槛（¥1,000）的要主管确认」：40 × ¥42 = ¥1,680 到了，10 × ¥42 = ¥420 没到
      expect((await submit(40, mat.unit)).body.request.deptConfirm).toMatchObject({ state: 'pending', head: { id: headId } });
      expect((await submit(10, mat.unit)).body.request.deptConfirm.state).toBe('none');
      // 单位与物料的采购单位对不上：补不出参考价，估不出来，不算
      expect((await submit(40, '车')).body.request.deptConfirm.state).toBe('none');
    } finally {
      await setHead(null);
    }
  });
});
