// 8.3.16 ERP V1.1（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）：
//   · FR-09 库存预警按物料：每样物料的低库存提醒线与提醒时间（实时 / 每天 HH:MM）；每分钟的自动任务低于提醒线记一条预警
//     （物料、时间、当时库存），同一样只有一条没解除的；回到提醒线以上自动解除；实时的马上算进导航数字，每天固定时间的到点才算
//   · FR-10 保质期提前天数按物料：设了的按自己的，没设的按全店默认；快过期的批次列表按剩余天数升序

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { shiftDate } from '@shared/labels';
import { todayIn } from '../src/server/modules/inventory/common';
import { sweepStockAlerts } from '../src/server/modules/inventory';
import { api, setup, type TestContext, useLegacyQuoteThreshold, milli as q } from './helpers';

let ctx: TestContext;
let today: string;
let supplierId: number;
const sweep = () => sweepStockAlerts(ctx.sql, ctx.config.timezone);

async function material(code: string, extra: Record<string, unknown> = {}) {
  const m = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name: `物料${code}`, inventoryUnit: '瓶', purchaseUnit: '瓶', purchaseFactorMilli: q(1), ...extra });
  expect(m.status, JSON.stringify(m.body)).toBe(201);
  return m.body as { id: number; lowStockRemindAt: string | null; expiryRemindDays: number | null };
}

async function stockIn(materialId: number, qty: number, expiresOn?: string) {
  const po = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
    clientKey: randomUUID(),
    supplierId,
    orderDate: today,
    approveNow: true,
    lines: [{ materialId, purchaseQtyMilli: q(qty), priceCents: 100 }],
  });
  expect(po.status, JSON.stringify(po.body)).toBe(201);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
    clientKey: randomUUID(),
    docDate: today,
    docType: 'receipt',
    supplierId,
    purchaseOrderId: po.body.po.id,
    lines: [{ materialId, poLineId: po.body.po.lines[0].id, deliveredMilli: q(qty), acceptedMilli: q(qty), ...(expiresOn ? { expiresOn } : {}) }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.doc.status).toBe('confirmed');
}

async function issue(materialId: number, qty: number) {
  const [dept] = await ctx.sql<{ id: number }[]>`SELECT id FROM departments WHERE active ORDER BY id LIMIT 1`;
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
    clientKey: randomUUID(),
    docDate: today,
    docType: 'issue',
    departmentId: dept!.id,
    handler: '领料人',
    approveNow: true,
    lines: [{ materialId, qtyMilli: q(qty) }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
}

const alertsOf = async (materialId: number, status = 'all') => (await api(ctx.app, ctx.owner, 'GET', `/api/inventory/stock-alerts?status=${status}&materialId=${materialId}`)).body.items;
const dueCount = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/inventory/supply-todo')).body.stockAlerts as number;

beforeAll(async () => {
  ctx = await setup();
  await useLegacyQuoteThreshold(ctx);
  today = todayIn(ctx.config.timezone);
  const s = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'S001', name: '合成供应商' });
  supplierId = s.body.find((x: { code: string }) => x.code === 'S001').id;
});

afterAll(async () => {
  await ctx?.close();
});

test('FR-09 库存预警', async ({ step }) => {
  await step('物料档案记着提醒时间；格式不对拒绝；修改不带保持原样', async () => {
    const m = await material('AL00', { lowStockMilli: q(5), lowStockRemindAt: '09:30' });
    expect(m.lowStockRemindAt).toBe('09:30');
    expect(
      (await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: 'AL0X', name: 'x', inventoryUnit: '瓶', purchaseUnit: '瓶', purchaseFactorMilli: q(1), lowStockRemindAt: '25:00' }))
        .status,
    ).toBe(400);
    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${m.id}`, {
      code: 'AL00',
      name: '改名',
      inventoryUnit: '瓶',
      purchaseUnit: '瓶',
      purchaseFactorMilli: q(1),
      lowStockMilli: q(5),
    });
    expect(put.body.lowStockRemindAt).toBe('09:30');
    const clear = await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${m.id}`, {
      code: 'AL00',
      name: '改名',
      inventoryUnit: '瓶',
      purchaseUnit: '瓶',
      purchaseFactorMilli: q(1),
      lowStockMilli: q(5),
      lowStockRemindAt: '',
    });
    expect(clear.body.lowStockRemindAt).toBeNull();
  });
  await step('实时：低于提醒线记一条（当时库存、提醒线），只记一条；回到提醒线以上自动解除；再低再记', async () => {
    const m = await material('AL01', { lowStockMilli: q(10) });
    await stockIn(m.id, 12);
    await sweep();
    expect(await alertsOf(m.id)).toEqual([]);
    const before = await dueCount();
    await issue(m.id, 5); // 剩 7 < 10
    expect(await sweep()).toMatchObject({ raised: expect.any(Number) });
    await sweep(); // 再扫一遍不重复记
    let list = await alertsOf(m.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ code: 'AL01', stockMilli: q(7), thresholdMilli: q(10), remindAt: null, due: true, resolvedAt: null, currentStockMilli: q(7) });
    expect(await dueCount()).toBe(before + 1);

    await stockIn(m.id, 10); // 17 ≥ 10
    await sweep();
    list = await alertsOf(m.id);
    expect(list).toHaveLength(1);
    expect(list[0].resolvedAt).not.toBeNull();
    expect(list[0].resolvedStockMilli).toBe(q(17));
    expect(await alertsOf(m.id, 'open')).toEqual([]);
    expect(await dueCount()).toBe(before);

    await issue(m.id, 8); // 9 < 10
    await sweep();
    expect(await alertsOf(m.id, 'open')).toHaveLength(1);
    expect(await alertsOf(m.id)).toHaveLength(2);
  });
  await step('每天固定时间：记下但到点前不算进提醒数字；去掉提醒线自动解除', async () => {
    const m = await material('AL02', { lowStockMilli: q(10) });
    await stockIn(m.id, 3);
    // 提醒时间设成「现在的前一分钟」：今天这个点已过，要到明天才提醒
    const [row] = await ctx.sql<{ hhmm: string }[]>`SELECT to_char((now() - interval '1 minute') AT TIME ZONE ${ctx.config.timezone}, 'HH24:MI') AS hhmm`;
    const hhmm = row!.hhmm;
    await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${m.id}`, {
      code: 'AL02',
      name: '物料AL02',
      inventoryUnit: '瓶',
      purchaseUnit: '瓶',
      purchaseFactorMilli: q(1),
      lowStockMilli: q(10),
      lowStockRemindAt: hhmm,
    });
    const before = await dueCount();
    await sweep();
    const [a] = await alertsOf(m.id);
    expect(a).toMatchObject({ remindAt: hhmm, due: false, stockMilli: q(3) });
    expect(new Date(a.notifyAt).getTime()).toBeGreaterThan(Date.now());
    expect(await dueCount()).toBe(before);
    // 到点了（把提醒时间挪到过去）就算进去
    await ctx.sql`UPDATE stock_alerts SET notify_at = now() - interval '1 second' WHERE id = ${a.id}`;
    expect(await dueCount()).toBe(before + 1);
    // 去掉提醒线：自动解除
    await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${m.id}`, {
      code: 'AL02',
      name: '物料AL02',
      inventoryUnit: '瓶',
      purchaseUnit: '瓶',
      purchaseFactorMilli: q(1),
      lowStockMilli: null,
    });
    await sweep();
    expect(await alertsOf(m.id, 'open')).toEqual([]);
  });
  await step('还没到提醒时间的，物料改成实时后下一次扫就算进提醒数字；已经提醒过的不动', async () => {
    const m = await material('AL06', { lowStockMilli: q(10) });
    await stockIn(m.id, 2);
    const [row] = await ctx.sql<{ hhmm: string }[]>`SELECT to_char((now() - interval '1 minute') AT TIME ZONE ${ctx.config.timezone}, 'HH24:MI') AS hhmm`;
    const body = { code: 'AL06', name: '物料AL06', inventoryUnit: '瓶', purchaseUnit: '瓶', purchaseFactorMilli: q(1), lowStockMilli: q(10) };
    await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${m.id}`, { ...body, lowStockRemindAt: row!.hhmm });
    await sweep();
    const [a] = await alertsOf(m.id);
    expect(a).toMatchObject({ due: false });
    const before = await dueCount();
    await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${m.id}`, { ...body, lowStockRemindAt: '' });
    expect(await sweep()).toMatchObject({ rescheduled: 1 });
    const [b] = await alertsOf(m.id);
    expect(b).toMatchObject({ id: a.id, remindAt: null, due: true });
    expect(await dueCount()).toBe(before + 1);
    // 再改回每天固定时间：已经提醒过的不再往后挪
    await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${m.id}`, { ...body, lowStockRemindAt: row!.hhmm });
    expect(await sweep()).toMatchObject({ rescheduled: 0 });
    expect((await alertsOf(m.id))[0]).toMatchObject({ id: a.id, due: true });
  });
  await step('预警记录按游标分页：limit 条一页，nextCursor 接着取，取完为空', async () => {
    const m = await material('AL07', { lowStockMilli: q(10) });
    for (let i = 0; i < 3; i++) {
      await stockIn(m.id, 1);
      await sweep();
      await ctx.sql`UPDATE stock_alerts SET resolved_at = now(), resolved_stock_milli = stock_milli WHERE material_id = ${m.id} AND resolved_at IS NULL`;
    }
    const url = `/api/inventory/stock-alerts?status=all&materialId=${m.id}&limit=2`;
    const p1 = (await api(ctx.app, ctx.owner, 'GET', url)).body;
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).toBe(p1.items[1].id);
    const p2 = (await api(ctx.app, ctx.owner, 'GET', `${url}&before=${p1.nextCursor}`)).body;
    expect(p2.items).toHaveLength(1);
    expect(p2.items[0].id).toBeLessThan(p1.items[1].id);
    expect(p2.nextCursor).toBeNull();
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/inventory/stock-alerts?limit=201`)).status).toBe(400);
  });
  await step('按需采购、没设提醒线的不预警', async () => {
    const a = await material('AL03', { lowStockMilli: q(10), replenishMode: 'on_demand' });
    const b = await material('AL04');
    await stockIn(a.id, 1);
    await stockIn(b.id, 1);
    await sweep();
    expect(await alertsOf(a.id)).toEqual([]);
    expect(await alertsOf(b.id)).toEqual([]);
  });
});

describe('FR-10 保质期提前天数', () => {
  it('设了的按自己的天数，没设的按全店默认；按剩余天数升序', async () => {
    const own = await material('EX01', { expiryTracked: true, expiryRemindDays: 5 });
    expect(own.expiryRemindDays).toBe(5);
    const dflt = await material('EX02', { expiryTracked: true });
    await stockIn(own.id, 2, shiftDate(today, 10)); // 10 天 > 5：不提醒
    await stockIn(dflt.id, 2, shiftDate(today, 20)); // 20 天 ≤ 默认 30：提醒
    let lots = (await api(ctx.app, ctx.owner, 'GET', '/api/inventory/expiry-lots')).body as { code: string; daysLeft: number; remindDays: number }[];
    expect(lots.find((l) => l.code === 'EX01')).toBeUndefined();
    expect(lots.find((l) => l.code === 'EX02')).toMatchObject({ daysLeft: 20, remindDays: 30 });
    // 改成 15 天：10 天的就进来了，排在 20 天的前面
    await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${own.id}`, {
      code: 'EX01',
      name: '物料EX01',
      inventoryUnit: '瓶',
      purchaseUnit: '瓶',
      purchaseFactorMilli: q(1),
      expiryTracked: true,
      expiryRemindDays: 15,
    });
    lots = (await api(ctx.app, ctx.owner, 'GET', '/api/inventory/expiry-lots')).body;
    const mine = lots.filter((l) => l.code === 'EX01' || l.code === 'EX02');
    expect(mine.map((l) => [l.code, l.daysLeft, l.remindDays])).toEqual([
      ['EX01', 10, 15],
      ['EX02', 20, 30],
    ]);
    const days = lots.map((l) => l.daysLeft);
    expect([...days].sort((x, y) => x - y)).toEqual(days);
    // 超出范围拒绝
    expect(
      (
        await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${own.id}`, {
          code: 'EX01',
          name: '物料EX01',
          inventoryUnit: '瓶',
          purchaseUnit: '瓶',
          purchaseFactorMilli: q(1),
          expiryRemindDays: 0,
        })
      ).status,
    ).toBe(400);
  });
});
