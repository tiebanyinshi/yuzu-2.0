// 外出改版第二版 AW11（店主 2026-12-13，待确认的默认做法，docs/CASHIER_REVAMP.md 第 17 节）：外出记录——
// 按营业日查锁牌外出：锁、解锁的时刻、经办人、预付、怎么结束的（回来 / 结账 / 还锁着），能导出。只读现成的锁牌记录，不加表。
// 拦什么：记录漏掉已经回来、结了账的那几把；把别的营业日的混进来；没有「查看历史营业日」的看到前几天；导出和页面对不上。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { AwayHistory } from '../src/shared/away-lock';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { VisitDetail } from '../src/shared/frontdesk';
import { api, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem } from './desk-kit';

let ctx: TestContext;
let tagNo = 0;
let itemId = 0;

const enter = () => checkinTag(ctx, seqTag('H', ++tagNo));
const post = (visitId: number) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 8800 });
const lock = (visitId: number, body: Record<string, unknown>) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/away-lock`, { clientKey: randomUUID(), minutes: null, deposit: null, ...body });
const history = (who: string, date?: string) => api<AwayHistory>(ctx.app, who, 'GET', `/api/frontdesk/away-locks/history${date ? `?date=${date}` : ''}`);
const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'H', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  itemId = await addItem(ctx, { name: '柠檬茶', category: '饮品', price: 8800 });
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => {
  await ctx?.close();
});

test('AW11 外出记录', async ({ step }) => {
  let today = '';
  let back = { id: 0, tagCode: '' };
  let still = { id: 0, tagCode: '' };
  let paid = { id: 0, tagCode: '' };

  await step('本营业日：锁过的都在（回来解锁、结账时解锁、还锁着），先锁的在前；时刻、经办人、预付、放哪、怎么结束的都对', async () => {
    // 回来解锁：收了预付，放前台抽屉 1
    back = await enter();
    expect((await post(back.id)).status).toBe(200);
    const r1 = await lock(back.id, { minutes: 60, keepAt: '前台抽屉 1', deposit: { amount: 8800, method: 'cash', kind: 'current_bill_prepay' } });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${back.id}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);
    // 还锁着：没收预付、不限时
    still = await enter();
    expect((await lock(still.id, { keepAt: '前台' })).status).toBe(200);
    // 结账时解锁（店主结的账）
    paid = await enter();
    expect((await post(paid.id)).status).toBe(200);
    expect((await lock(paid.id, { keepAt: '前台抽屉 2' })).status).toBe(200);
    const p = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${paid.id}`)).body;
    const done = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [paid.id],
      expectedTotal: p.totalAmount,
      payments: [{ method: 'cash', amount: p.totalAmount }],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);

    const r = await history(ctx.clerk);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    today = r.body.date;
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const rows = r.body.items;
    const of = (visitId: number) => rows.find((x) => x.visitId === visitId)!;
    expect(of(back.id)).toMatchObject({ tagCode: back.tagCode, keepAt: '前台抽屉 1', lockedByName: '测试店员', releasedByName: '测试店员', end: 'return', deposit: { amount: 8800, method: 'cash' } });
    expect(new Date(of(back.id).lockUntil!).getTime() - new Date(of(back.id).lockedAt).getTime()).toBe(60 * 60_000);
    expect(of(back.id).releasedAt).not.toBeNull();
    expect(of(still.id)).toMatchObject({ tagCode: still.tagCode, lockUntil: null, releasedAt: null, releasedByName: null, end: 'open', deposit: null });
    expect(of(paid.id)).toMatchObject({ tagCode: paid.tagCode, end: 'checkout', releasedByName: '测试店员', deposit: null });
    // 先锁的在前
    const at = rows.map((x) => x.lockedAt);
    expect([...at].sort()).toEqual(at);
    // 与外出清单（此刻锁着的）对得上：还锁着的那把两边都在，解了锁的只在记录里
    const live = (await api<{ items: { visitId: number }[] }>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/away-locks')).body.items.map((x) => x.visitId);
    expect(live).toContain(still.id);
    expect(live).not.toContain(back.id);
    expect(live).not.toContain(paid.id);
  });
  await step('别的营业日：店员（没有「查看历史营业日」）被拒；店主能查，前一天没有锁过就是空的；日期写错 400；要登录', async () => {
    const before = dayBefore(today);
    const denied = await history(ctx.clerk, before);
    expect(denied.status).toBe(403);
    const r = await history(ctx.owner, before);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ date: before, items: [] });
    // 店员查本营业日（写明日期）照常
    expect((await history(ctx.clerk, today)).body.items.length).toBeGreaterThanOrEqual(3);
    expect((await history(ctx.owner, '2026-13-40x')).status).toBe(400);
    expect((await api(ctx.app, null, 'GET', '/api/frontdesk/away-locks/history')).status).toBe(401);
  });
  await step('导出：一把锁一行，和页面同一份数；金额写元，时长写分钟，怎么结束的写中文', async () => {
    const page = (await history(ctx.clerk)).body;
    const res = await ctx.app.inject({ method: 'GET', url: `/api/frontdesk/away-locks/history.csv?date=${today}`, headers: { cookie: ctx.clerk } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(decodeURIComponent(String(res.headers['content-disposition']))).toContain(`外出记录_${today}.csv`);
    const lines = res.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('营业日,牌号,客人,锁牌时刻,限时,解锁时刻,外出多久,外出分钟数,锁牌经办人,解锁经办人,预付（元）,预付方式,怎么结束的,手牌放在');
    expect(lines.length - 1).toBe(page.items.length);
    const line = (tagCode: string) => lines.find((l) => l.split(',')[1] === tagCode)!.split(',');
    expect(line(back.tagCode)).toEqual(expect.arrayContaining([today, back.tagCode, '88.00', '现金', '回来解锁', '前台抽屉 1']));
    expect(line(still.tagCode)).toEqual(expect.arrayContaining(['不限时', '0.00', '没收', '还锁着', '前台']));
    expect(line(paid.tagCode)).toEqual(expect.arrayContaining(['结账时解锁', '前台抽屉 2']));
    // 别的营业日照样要权限
    expect((await ctx.app.inject({ method: 'GET', url: `/api/frontdesk/away-locks/history.csv?date=${dayBefore(today)}`, headers: { cookie: ctx.clerk } })).statusCode).toBe(403);
  });
});
