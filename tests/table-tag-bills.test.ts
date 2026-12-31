// 收银台结手牌前，带出这张牌当「主牌」的桌上还有多少餐费没结（2026-12-31 试营业前排查 dining-2）：
//   · 散桌、景观包厢开台感应的主牌写在称呼里，餐费记在桌上；原来收银台结这张牌只收门票、一句提醒都没有，客人走了餐费没人收；
//   · 只带还没结、有金额的收费台；结清、撤台、没点菜、自助桌、平板手牌开的台（菜在手牌账单里）不带；转挂账的照带；
//   · 换过牌的客人按换牌前后各自的那一段认；同一张牌先后发给两位客人，上一位留下的桌不算到这一位头上；
//   · 并进别桌的写清在哪桌结。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview } from '../src/shared/checkout';
import { mainTagLabel } from '../src/shared/table-main-tag';
import { api, mapItems, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
let dish: number;
const table: Record<string, number> = {};
const visit: Record<string, number> = {};

const checkin = async (tag: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  visit[tag] = r.body.visits[0].id;
  return visit[tag]!;
};
const open = async (name: string, guestLabel: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table[name], guests: 2, guestLabel });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.id as number;
};
const order = async (sessionId: number, quantity = 1) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, {
    clientKey: randomUUID(),
    lines: [{ itemId: dish, quantity }],
    expectedTotal: 4800 * quantity,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const billsOf = async (...ids: number[]) => {
  const r = await api<CheckoutPreview>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-preview', { visitIds: ids });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.tables;
};

beforeAll(async () => {
  ctx = await setup();
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '热菜' });
  dish = await addItem(ctx, { name: '宫保鸡丁', category: '热菜', price: 4800 });
  await mapItems(ctx, [{ id: dish, stationId: st.body.stations.find((s: { name: string }) => s.name === '热菜').id }]);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true })).status).toBe(200);
  for (const name of ['A01', 'A02', 'A03', 'A04']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area: '散桌', seats: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 9, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx?.close());

test('结手牌前带出主牌的桌上还有多少没结', async ({ step }) => {
  const a = await checkin('T001');
  const b = await checkin('T002');
  let s1 = 0;
  await step('开了台、没点菜的不带；点了菜的带桌号、金额、去哪张桌结；别的牌不带', async () => {
    s1 = await open('A01', mainTagLabel('T001'));
    expect(await billsOf(a)).toEqual([]);
    await order(s1, 2);
    expect(await billsOf(a)).toEqual([{ sessionId: s1, tableId: table['A01'], tableName: 'A01', mergedInto: null, tagCode: 'T001', amount: 9600, parked: false }]);
    expect(await billsOf(b)).toEqual([]);
    // 一起结的几张牌里有它就带
    expect((await billsOf(b, a))!.map((t) => [t.tagCode, t.tableName])).toEqual([['T001', 'A01']]);
  });
  await step('称呼是别的字（没有手牌的客人）不带', async () => {
    const s = await open('A02', '王先生');
    await order(s);
    expect((await billsOf(a, b))!.map((t) => t.tableName)).toEqual(['A01']);
  });
  await step('并进别桌的：写并进了哪桌，去那张桌结', async () => {
    const [s2] = await ctx.sql<{ id: number }[]>`SELECT id FROM table_sessions WHERE table_id = ${table['A02']!} AND status = 'open'`;
    const m = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${s2!.id}/merge`, { clientKey: randomUUID(), subSessionIds: [s1] });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(await billsOf(a)).toEqual([{ sessionId: s1, tableId: table['A02'], tableName: 'A01', mergedInto: 'A02', tagCode: 'T001', amount: 9600, parked: false }]);
    const sp = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${s1}/split`, { clientKey: randomUUID() });
    expect(sp.status, JSON.stringify(sp.body)).toBe(200);
  });
  await step('换了手牌：换牌前开的桌照样认得', async () => {
    const swap = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a}/swap`, { clientKey: randomUUID(), toTagCode: 'T005', reason: '柜子打不开' });
    expect(swap.status, JSON.stringify(swap.body)).toBe(200);
    expect(await billsOf(a)).toMatchObject([{ sessionId: s1, tableName: 'A01', tagCode: 'T005', amount: 9600 }]);
  });
  await step('换下来的牌发给下一位客人：他自己开的桌算他的，上一位留下的不算到他头上', async () => {
    const c = await checkin('T001');
    expect(await billsOf(c)).toEqual([]);
    const s3 = await open('A03', mainTagLabel('T001'));
    await order(s3);
    expect(await billsOf(c)).toMatchObject([{ sessionId: s3, tableName: 'A03', tagCode: 'T001', amount: 4800 }]);
    expect(await billsOf(a)).toMatchObject([{ sessionId: s1, tableName: 'A01' }]);
  });
  await step('转挂账的单照带（桌子空出来了、单还没结）；结清的不带', async () => {
    const park = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${s1}/park`, { clientKey: randomUUID(), reason: '客人先去泡汤，走时一起结' });
    expect(park.status, JSON.stringify(park.body)).toBe(200);
    expect(await billsOf(a)).toMatchObject([{ sessionId: s1, parked: true, amount: 9600 }]);
    const pay = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/checkout', {
      clientKey: randomUUID(),
      sessionIds: [s1],
      expectedTotal: 9600,
      payments: [{ method: 'cash', amount: 9600 }],
    });
    expect(pay.status, JSON.stringify(pay.body)).toBe(200);
    expect(await billsOf(a)).toEqual([]);
  });
});
