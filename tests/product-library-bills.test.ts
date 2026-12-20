// 账单、报表带 SKU 编码（店主 2026-12-11，docs/PRODUCT_LIBRARY.md 第 12 节）：
//   · 来访明细、结账单的每一行带商品库的编码（还没编码的为空）；明细对到哪一样：项目、门票、系统收费；
//   · 经营总览的部门项目明细每一行带编码与一级类目；「按商品类目」与部门项目明细同一份数，合计一分不差；导出 CSV 记审计；
//   · 前台加项目（/api/catalog）带编码，按编码搜得到。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matchesItemSearch } from '../src/shared/catalog';
import type { VisitDetail } from '../src/shared/frontdesk';
import type { ProductLibrary } from '../src/shared/product-library';
import type { CheckoutPrint } from '../src/shared/print';
import { departmentItemTable, productRootTable, type ExecutiveReport } from '../src/shared/reports';
import type { ServiceItem } from '../src/shared/types';
import { lineSkuRefSql } from '../src/server/modules/product-sku-codes';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
const item: Record<string, number> = {};
const code: Record<string, string | null> = {};

beforeAll(async () => {
  ctx = await setup();
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 5, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, category, price] of [
    ['编码泳裤', '零售', 5900],
    ['编码打火机', '杂项', 500],
    ['编码神秘', '', 100],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, price });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    item[name] = r.body.items.find((i: { name: string }) => i.name === name).id;
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/product-library/sync', {})).status).toBe(200);
  const lib = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/product-library')).body as ProductLibrary;
  for (const name of Object.keys(item)) code[name] = lib.products.find((p) => p.name === name)!.skuCode;
});
afterAll(async () => ctx.close());

describe('账单、报表带 SKU 编码（店主 2026-12-11）', () => {
  it('明细对到商品库的哪一样：项目、门票、结账自动记的几种钱、手牌赔偿、超时加收、手动金额、按价格表收的房费（5e-1）；服务费、旧房费不对', async () => {
    const ref = lineSkuRefSql(ctx.sql, 'l');
    const rows = await ctx.sql<{ name: string; kind: string | null; key: string | null }[]>`
      SELECT l.name, ${ref.kind} AS kind, ${ref.key} AS key
      FROM (VALUES
        (0::bigint, 7::bigint, NULL::bigint, NULL::text, 'bath'::text, '搓澡'::text, NULL::bigint),
        (0, NULL, 3, NULL, 'bath', '门票 · 白天票', NULL),
        (0, NULL, NULL, 'min_spend', 'dining', '低消补差', NULL),
        (0, NULL, NULL, 'leisure_extra', 'bath', '随票娱乐费', NULL),
        (0, NULL, NULL, 'service_fee', 'dining', '服务费', NULL),
        (0, NULL, NULL, NULL, 'room', '房费', NULL),
        (0, NULL, NULL, NULL, 'room', '价格表房费', 12),
        (0, NULL, NULL, NULL, 'other', '手牌丢失赔偿（K001）', NULL),
        (0, NULL, NULL, NULL, 'other', '超时加收', NULL),
        (0, NULL, NULL, NULL, 'dining', '临时果盘', NULL)
      ) AS l (id, item_id, ticket_type_id, charge_kind, source, name, room_category_id)`;
    expect(rows.map((r) => [r.name, r.kind, r.key])).toEqual([
      ['搓澡', 'service_item', '7'],
      ['门票 · 白天票', 'ticket_type', '3'],
      ['低消补差', 'builtin', 'charge:min_spend'],
      ['随票娱乐费', 'builtin', 'charge:leisure_extra'],
      ['服务费', null, null],
      ['房费', null, null],
      ['价格表房费', 'room_category', '12'],
      ['手牌丢失赔偿（K001）', 'builtin', 'fee:lost_tag'],
      ['超时加收', 'builtin', 'fee:overtime'],
      ['临时果盘', 'builtin', 'fee:manual'],
    ]);
  });

  it('来访明细、结账单每一行带编码（还没编码的为空）；经营总览的项目带编码，按商品类目分组与部门项目明细合计一样；导出 CSV', async () => {
    expect(code['编码泳裤']).toMatch(/^SP\d{4}$/);
    expect(code['编码打火机']).toMatch(/^SP\d{4}$/);
    expect(code['编码神秘']).toBeNull();
    const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'K001', zone: 'male' }] });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    const id = v.body.visits[0].id as number;
    const lines = [
      { itemId: item['编码泳裤']!, quantity: 2 },
      { itemId: item['编码打火机']!, quantity: 1 },
      { itemId: item['编码神秘']!, quantity: 1 },
    ];
    const posted = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, { clientKey: randomUUID(), lines, expectedTotal: 5900 * 2 + 500 + 100 });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    const detail = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body as VisitDetail;
    expect(detail.lines.map((l) => [l.name, l.skuCode])).toEqual([
      ['编码泳裤', code['编码泳裤']],
      ['编码打火机', code['编码打火机']],
      ['编码神秘', null],
    ]);

    const total = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${id}`)).body.totalAmount as number;
    const c = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: [id], expectedTotal: total, payments: [{ method: 'cash', amount: total }] });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const print = (await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${c.body.id}`)).body as CheckoutPrint;
    // 结账时记的门票那一行对到票种（门店计数发的 MD 编码）
    expect(print.bills.flatMap((b) => b.lines.map((l) => [l.name, l.skuCode]))).toEqual([
      ['编码泳裤', code['编码泳裤']],
      ['编码打火机', code['编码打火机']],
      ['编码神秘', null],
      [expect.stringMatching(/^门票 · /), expect.stringMatching(/^MD\d{4}$/)],
    ]);

    const r = (await api<ExecutiveReport>(ctx.app, ctx.owner, 'GET', `/api/reports/executive?from=${today}&to=${today}`)).body;
    const row = (name: string) => r.items.find((i) => i.name === name)!;
    expect(row('编码泳裤')).toMatchObject({ skuCodes: [code['编码泳裤']], skuRoot: 'SP', quantity: 2, amount: 11800 });
    expect(row('编码打火机')).toMatchObject({ skuCodes: [code['编码打火机']], skuRoot: 'SP' });
    expect(row('编码神秘')).toMatchObject({ skuCodes: [], skuRoot: null });
    expect(r.items.find((i) => i.category === '门票')).toMatchObject({ skuCodes: [expect.stringMatching(/^MD\d{4}$/)], skuRoot: 'MD' });
    expect(r.productRoots!.find((x) => x.prefix === 'SP')!.name).toBe('零售商品');
    const roots = productRootTable(r.items, r.productRoots!);
    const sp = roots.groups.find((g) => g.prefix === 'SP')!;
    expect(sp).toMatchObject({ name: 'SP 零售商品', quantity: 3, amount: 12300 });
    expect(roots.groups.at(-1)).toMatchObject({ prefix: null, amount: 100 });
    expect(roots.total).toEqual(departmentItemTable(r.items).total);
    expect(roots.total.amount).toBe(r.kpis.receivable);

    const res = await ctx.app.inject({ method: 'GET', url: `/api/reports/executive/skus.csv?from=${today}&to=${today}`, headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-disposition'])).toContain(encodeURIComponent(`商品类目汇总_${today}_${today}.csv`));
    const cells = res.body
      .replace(/^﻿/, '')
      .trimEnd()
      .split('\r\n')
      .map((l) => l.split(','));
    expect(cells[0]).toEqual(['商品类目（一级）', 'SKU 编码', '部门', '项目', '销售数量', '销售金额（应收，元）', '占该类目金额比', '优惠（元）', '退款（元）', '净额（元）']);
    expect(cells.find((x) => x[3] === '编码泳裤')!.slice(0, 6)).toEqual(['SP 零售商品', code['编码泳裤'], '零售', '编码泳裤', '2', '118.00']);
    // 合计 = 应收（与部门项目明细的 CSV 同一个对照）
    expect(cells.find((x) => x[0] === '合计')![5]).toBe((r.kpis.receivable / 100).toFixed(2));
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'export' AND target_type = 'executive_skus'`;
    expect(audit!.n).toBe(1);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/reports/executive/skus.csv?from=${today}&to=${today}`, headers: { cookie: ctx.clerk } })).statusCode).toBe(403);
  });

  it('前台加项目：/api/catalog 带编码，按编码搜得到（不分大小写）', async () => {
    const items = (await api(ctx.app, ctx.clerk, 'GET', '/api/catalog')).body.items as ServiceItem[];
    const trunks = items.find((i) => i.id === item['编码泳裤'])!;
    expect(trunks.skuCode).toBe(code['编码泳裤']);
    expect(items.filter((i) => matchesItemSearch(i, code['编码泳裤']!.toLowerCase())).map((i) => i.name)).toEqual(['编码泳裤']);
    expect(items.find((i) => i.id === item['编码神秘'])!.skuCode).toBeNull();
  });
});
