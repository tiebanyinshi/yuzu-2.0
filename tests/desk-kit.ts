// 前台集成用例共用的几步：发手牌入场、结账预览、按预览收现金、核对自检。都走接口、成功了才往下走，用例里只写自己关心的那一步。

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { VisitDetail } from '../src/shared/frontdesk';
import type { Catalog } from '../src/shared/types';
import type { CouponTemplate } from '../src/shared/coupons';
import type { GroupBookingDetail, TeamSplit } from '../src/shared/group-reception';
import { api, expectAllOk, ok, type TestContext } from './helpers';

/** 手牌号：前缀 + 三位序号，seqTag('F', 7) 是 F007；序号由用例自己记，同一个文件里不撞 */
export const seqTag = (prefix: string, no: number) => `${prefix}${String(no).padStart(3, '0')}`;

/** 后台新建一个收银项目，返回编号 */
export async function addItem(ctx: TestContext, item: { name: string } & Record<string, unknown>): Promise<number> {
  const r = await api<Catalog>(ctx.app, ctx.owner, 'POST', '/api/items', item);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.items.find((i) => i.name === item.name)!.id;
}

/** 后台新建一位技师，返回编号（MC1：未显式指定技能/allItems 时默认 allItems: true，避免无关集成用例被新规则拦截） */
export async function addTechnician(ctx: TestContext, technician: { techNo: string } & Record<string, unknown>): Promise<number> {
  const payload = 'allItems' in technician || 'skillItemIds' in technician || 'skills' in technician ? technician : { ...technician, allItems: true };
  const r = await api<{ technicians: { id: number; techNo: string }[] }>(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', payload);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.technicians.find((t) => t.techNo === technician.techNo)!.id;
}

/** 发几块手牌入场（一次发牌），默认男宾；guest 是每位客人另带的内容，body 是整次发牌另带的 */
export async function checkinTags(
  ctx: TestContext,
  tagCodes: readonly string[],
  guest: Record<string, unknown> = {},
  { cookie = ctx.clerk, body = {} }: { cookie?: string; body?: Record<string, unknown> } = {},
) {
  const guests = tagCodes.map((tagCode) => ({ tagCode, zone: 'male', ...guest }));
  const r = await api(ctx.app, cookie, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (r.body.visits as { id: number; visitNo: string; tagCode: string }[]).map((v) => ({ ...v, visitId: v.id }));
}

/** 发一块手牌入场 */
export async function checkinTag(ctx: TestContext, tagCode: string, guest?: Record<string, unknown>, opts?: { cookie?: string; body?: Record<string, unknown> }) {
  return (await checkinTags(ctx, [tagCode], guest, opts))[0]!;
}

/** 发一块手牌入场，带上这次来访的账单 */
export async function enterWithBill(ctx: TestContext, tagCode: string, guest?: Record<string, unknown>) {
  const v = await checkinTag(ctx, tagCode, guest);
  const [row] = await ctx.sql<{ billId: number }[]>`SELECT bill_id FROM visits WHERE id = ${v.id}`;
  return { ...v, billId: Number(row!.billId) };
}

/** 给一次来访挂账，挂上才算；返回挂完以后的来访 */
export const chargeVisit = (ctx: TestContext, visitId: number, lines: readonly object[], expectedTotal: number, cookie = ctx.clerk) =>
  ok<VisitDetail>(api(ctx.app, cookie, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines, expectedTotal }));

/** 结账预览 */
export async function checkoutPreview<T = CheckoutPreview>(ctx: TestContext, visitIds: readonly number[], cookie = ctx.clerk): Promise<T> {
  const r = await api<T>(ctx.app, cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${visitIds.join(',')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

/** 提交结账，成没成由用例自己核对；extra 是另带的内容（重提时带原来的 clientKey） */
export const postCheckout = (ctx: TestContext, visitIds: readonly number[], expectedTotal: number, payments: unknown[], extra: Record<string, unknown> = {}, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds, expectedTotal, payments, ...extra });

/** 全用现金付这么多；0 元时不带付款 */
export const cash = (amount: number) => (amount > 0 ? [{ method: 'cash', amount }] : []);

/** 照预览的应收一次用现金结清，要结成才算；返回结账结果与应收 */
export async function payInCash(ctx: TestContext, visitIds: readonly number[], extra?: Record<string, unknown>) {
  const { totalAmount } = await checkoutPreview(ctx, visitIds);
  const r = await postCheckout(ctx, visitIds, totalAmount, cash(totalAmount), extra);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { id: number; checkoutNo: string; createdAt: string; totalAmount: number };
}

/** 前台自检（房费、账单、收款……）逐条都过 */
export async function frontdeskChecksOk(ctx: TestContext) {
  expectAllOk((await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body);
}

/** 日结自检逐条都过，返回这一天的日结 */
export async function settlementChecksOk(ctx: TestContext, date: string) {
  const { body } = await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${date}`);
  expectAllOk(body.checks);
  return body;
}

/** 后台新建一张券模板（没写的按发放日起 30 天有效） */
export const addCouponTemplate = (ctx: TestContext, template: Record<string, unknown>) =>
  ok<CouponTemplate>(api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', { clientKey: randomUUID(), validity: 'days', validDays: 30, ...template }));

/** 桌台开台（两位），返回开台单号 */
export async function openTable(ctx: TestContext, tableId: number): Promise<number> {
  return (await ok(api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 }))).id;
}

/** 建一张团队预订，再给这几块手牌一起到店；返回预订与「手牌号 → 来访」 */
export async function arriveTeam(ctx: TestContext, booking: Record<string, unknown>, tagCodes: readonly string[]) {
  const b = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', { clientKey: randomUUID(), leaderName: '负责人', ...booking });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  const visits = await checkinTags(ctx, tagCodes, {}, { body: { groupBookingId: b.body.id } });
  return { booking: b.body, visits: Object.fromEntries(visits.map((v) => [v.tagCode, v.id])) as Record<string, number> };
}

/** 团里这位客人先走时怎么拆（没有可拆的为 null） */
export async function teamSplit(ctx: TestContext, visitId: number) {
  const r = await api<{ split: TeamSplit | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/team-split`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.split;
}
