// 前端按领域失效（src/client/lib/queryDomains.ts）：改了一类数据，哪些缓存要过期。
// 拦的是「保存了，某一页还是旧的」：门票、消费项目、菜品、房间价格表原来各漏一串键；刚写回的那一份不多取一遍；别的标签页也跟着刷。

import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect } from 'vitest';
import { test } from './steps';
import { inDomains, invalidateDomain, QUERY_DOMAINS, refreshFromOtherTab, type QueryDomain } from '../src/client/lib/queryDomains';
import { announceDomains, onDomainsChanged } from '../src/client/lib/tabSignal';

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

/** 各页真实在用的键（带后面的参数），每个领域至少要盖住这些 */
const MUST: Record<QueryDomain, readonly (readonly unknown[])[]> = {
  prices: [
    ['admin', 'price-catalog', 'category-checks'],
    ['price-catalog', 'links'],
    ['catalog', true],
    ['catalog', 'store-prices'],
    ['admin', 'catalog-official'],
    ['service-fee-exempt'],
    ['admin', 'product-library'],
    ['dining', 'dishes'],
    ['dining', 'menu'],
    ['clockroom'],
    ['technician-admin', 'view'],
    ['frontdesk', 'technicians'],
    ['usages', 'board'],
    ['admin', 'usage-rules', 'prices'],
    ['admin', 'table-prices'],
    ['leisure', 'park'],
    ['coupons', 'meta'],
    ['gifts', 'meta'],
    ['group-packages', 'options'],
    ['items', 'room-options'],
  ],
  tickets: [
    ['frontdesk', 'ticket-types', false],
    ['frontdesk', 'rules'],
    ['frontdesk', 'checkout-preview', [1], 'now', 'gift'],
    ['admin', 'price-catalog', 'store-linked'],
    ['admin', 'product-library'],
    ['coupons', 'meta'],
    ['gifts', 'meta'],
    ['count-card-types'],
    ['benefits', 'tiers'],
    ['group-packages', false],
  ],
  dishes: [
    ['catalog', false],
    ['dining', 'dishes', 'price-changes', 1, 'all'],
    ['dining', 'menu'],
    ['emenu', 'menu', 'admin-preview'],
    ['admin', 'emenu'],
    ['studio', 'menu', 'x'],
    ['studio', 'catalog', 1],
    ['room-center', 'order-menu'],
    ['admin', 'product-library'],
    ['print-drinks', 1],
  ],
  soldout: [
    ['dining', 'menu'],
    ['room-center', 'order-menu'],
    ['emenu', 'menu', null, null],
  ],
  emenu: [
    ['admin', 'emenu', 'menus'],
    ['studio', 'menus'],
    ['studio', 'catalog', 1],
  ],
  meals: [
    ['dining', 'menu'],
    ['admin', 'price-catalog', 'store-linked'],
    ['admin', 'product-library'],
  ],
  rooms: [
    ['admin', 'room-price-table', 'changes', 0],
    ['admin', 'room-categories'],
    ['admin', 'room-center-rules', 'unpriced-rooms'],
    ['admin', 'spaces'],
    ['admin', 'rooms'],
    ['rooms', 'floormap'],
    ['room-center'],
    ['usages', 'board'],
    ['admin', 'table-prices'],
    ['admin', 'play-pass'],
    ['items', 'room-options'],
    ['admin', 'product-library'],
  ],
  packages: [
    ['catalog', true],
    ['admin', 'product-library'],
    ['coupons', 'plan-gifts'],
    ['group-packages', 'options'],
  ],
  library: [
    ['admin', 'product-library', 'changes', 'all'],
    ['catalog', false],
    ['dining', 'dishes', 'sku-codes'],
  ],
};

test('一类数据变了，读它的缓存都过期', async ({ step }) => {
  await step('每个领域盖住各页在用的键', () => {
    for (const [domain, keys] of Object.entries(MUST) as [QueryDomain, (readonly unknown[])[]][])
      for (const key of keys) expect(inDomains(key, [domain]), `${domain} 漏了 ${JSON.stringify(key)}`).toBe(true);
  });

  await step('不整棵刷前台、餐饮、后台：看板、历史单据、工作台草稿不动', () => {
    for (const domain of Object.keys(QUERY_DOMAINS) as QueryDomain[])
      for (const key of [['frontdesk', 'board'], ['frontdesk', 'checkouts', '2026-12-26'], ['admin', 'audit'], ['studio', 'doc', 1], ['session'], ['member', 1]])
        expect(inDomains(key, [domain]), `${domain} 不该刷 ${JSON.stringify(key)}`).toBe(false);
  });

  await step('按前缀比整段，不是比开头几个字', () => {
    expect(inDomains(['catalogue'], ['prices'])).toBe(false);
    expect(inDomains(['admin'], ['prices'])).toBe(false);
  });
});

const seeded = () => {
  const qc = new QueryClient();
  for (const key of [['catalog', true], ['catalog', false], ['admin', 'room-price-table'], ['admin', 'room-price-table', 'changes', 0], ['room-center'], ['frontdesk', 'board']])
    qc.setQueryData(key, {});
  const stale = () =>
    qc
      .getQueryCache()
      .getAll()
      .filter((q) => q.state.isInvalidated)
      .map((q) => q.queryKey);
  return { qc, stale };
};

test('失效只动这几类；刚写回的那一份不再取，它下面的照常', async ({ step }) => {
  await step('单行保存房间价格表：表本身留着，改动记录、房态过期', async () => {
    const { qc, stale } = seeded();
    await invalidateDomain(qc, 'rooms', { keep: ['admin', 'room-price-table'] });
    expect(stale()).toEqual([['admin', 'room-price-table', 'changes', 0], ['room-center']]);
  });

  await step('几个领域一起刷', async () => {
    const { qc, stale } = seeded();
    await invalidateDomain(qc, ['packages', 'rooms'], { keep: ['catalog', true] });
    expect(stale()).toEqual([['catalog', false], ['admin', 'room-price-table'], ['admin', 'room-price-table', 'changes', 0], ['room-center']]);
  });
});

test('同一个浏览器别的标签页也跟着刷', async ({ step }) => {
  const heard = () => {
    const got: (readonly string[])[] = [];
    closers.push(onDomainsChanged((d) => got.push(d)));
    return got;
  };
  const settle = () => new Promise((r) => setTimeout(r, 50));

  await step('自己发的自己不收；别的标签页发的收得到', async () => {
    const got = heard();
    await invalidateDomain(new QueryClient(), 'tickets');
    await settle();
    expect(got).toEqual([]);
    announceDomains(['tickets', 'meals'], '另一个标签页');
    await expect.poll(() => got).toEqual([['tickets', 'meals']]);
  });

  await step('收到以后照着刷，认不得的领域（那边版本新）不管', async () => {
    const { qc, stale } = seeded();
    await refreshFromOtherTab(qc, ['rooms', '以后才有的', 'toString']);
    expect(stale()).toEqual([['admin', 'room-price-table'], ['admin', 'room-price-table', 'changes', 0], ['room-center']]);
  });
});
