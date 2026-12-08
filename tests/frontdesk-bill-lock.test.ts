// 8.3.27 收银台「结账锁单」（I04）与「操作记录」补齐（I03）（docs/CASHIER_V8326.md 第 6、7 节）：
//   · 锁单：客人核对过预打单，锁住这次要结的几张手牌；锁着不能挂账、转出转入、退项、单项打折、改票种；结账照常、结账后自动解开；
//   · 解锁要写原因；锁、解锁带操作编号（重提只记一次、能查回、确认作废后原请求不生效）；有结账权限才能锁、解锁；
//   · 操作记录里能看到锁单、解锁、锁牌外出、退款单、收银申请。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { VisitDetail } from '../src/shared/frontdesk';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;
let itemId = 0;
let ticketId = 0;

const enter = async () => {
  tagNo += 1;
  const tagCode = `K${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0] as { id: number; tagCode: string };
};
const post = (visitId: number) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 8800 });
const lock = (visitIds: number[], key = randomUUID(), who = ctx.clerk, reason = '') =>
  api<VisitDetail>(ctx.app, who, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: key, visitIds, ...(reason ? { reason } : {}) });
const unlock = (visitIds: number[], reason: string, key = randomUUID(), who = ctx.clerk) =>
  api<VisitDetail>(ctx.app, who, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: key, visitIds, reason });
const detail = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const checks = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};
const checkoutAll = async (ids: number[]) => {
  const p = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: p.totalAmount }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { id: number; checkoutNo: string };
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '锁单柠檬茶', category: '饮品', price: 8800 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '锁单柠檬茶').id;
  const types = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body as { id: number; name: string }[];
  ticketId = types.find((t) => t.name === '全日自助餐')!.id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => {
  await ctx?.close();
});

describe('结账锁单', () => {
  it('锁着不能挂账、转出转入、退项、打折、改票种；解锁要写原因；同一编号只锁一次', async () => {
    const a = await enter();
    const b = await enter();
    const la = (await post(a.id)).body.lines.find((l) => l.status === 'active')!;
    const lb = (await post(b.id)).body.lines.find((l) => l.status === 'active')!;
    const key = randomUUID();
    const r = await lock([b.id, a.id], key, ctx.clerk, '客人核对过');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 返回第一张（按来访编号从小到大）
    expect(r.body.id).toBe(a.id);
    expect(r.body.billLock).toMatchObject({ lockedByName: '测试店员', reason: '客人核对过' });
    expect((await detail(b.id)).billLock).not.toBeNull();
    // 原样重提：只锁一次、只记一次审计
    expect((await lock([b.id, a.id], key, ctx.clerk, '客人核对过')).status).toBe(200);
    expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'frontdesk_bill_locked' AND target_id IN (${String(a.id)}, ${String(b.id)})`).length).toBe(2);
    // 都锁着再锁：拒绝
    expect(code(await lock([a.id, b.id]))).toBe('BILL_ALREADY_LOCKED');

    // 锁着：挂账、退项、打折、改票种、转出、转入都拒绝
    expect(code(await post(a.id))).toBe('BILL_LOCKED');
    expect(code(await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${la.id}/void`, { reason: '点错了' }))).toBe('BILL_LOCKED');
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${la.id}/discount`, { clientKey: randomUUID(), rate: 90, reason: '老客' }))).toBe('BILL_LOCKED');
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.id}/ticket`, { ticketTypeId: ticketId }))).toBe('BILL_LOCKED');
    const c = await enter();
    const lc = (await post(c.id)).body.lines.find((l) => l.status === 'active')!;
    const moveIn = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/lines/move', { clientKey: randomUUID(), lineIds: [lc.id], toTagCode: a.tagCode, reason: '挂错手牌' });
    expect(code(moveIn)).toBe('BILL_LOCKED');
    const moveOut = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/lines/move', { clientKey: randomUUID(), lineIds: [lb.id], toTagCode: c.tagCode, reason: '挂错手牌' });
    expect(code(moveOut)).toBe('BILL_LOCKED');
    // 什么都没变
    expect((await detail(a.id)).lines.filter((l) => l.status === 'active').length).toBe(1);

    // 解锁：没写原因 400；写了原因解开，能接着挂账
    expect((await unlock([a.id], '')).status).toBe(400);
    const u = await unlock([a.id], '客人要加点');
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    expect(u.body.billLock).toBeNull();
    expect(code(await unlock([a.id], '客人要加点'))).toBe('NOT_BILL_LOCKED');
    expect((await post(a.id)).status).toBe(200);
    // b 还锁着
    expect(code(await post(b.id))).toBe('BILL_LOCKED');
    // 一张锁着一张没锁：锁单只锁没锁的那张
    expect((await lock([a.id, b.id])).status).toBe(200);
    expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'frontdesk_bill_locked' AND target_id = ${String(a.id)}`).length).toBe(2);
    expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'frontdesk_bill_locked' AND target_id = ${String(b.id)}`).length).toBe(1);
    await checks();
  });

  it('结账照常，结完锁单自动解开；操作记录里有锁单、解锁', async () => {
    const a = await enter();
    expect((await post(a.id)).status).toBe(200);
    expect((await lock([a.id])).status).toBe(200);
    expect((await unlock([a.id], '核对有误')).status).toBe(200);
    expect((await lock([a.id], randomUUID(), ctx.clerk, '核对好了')).status).toBe(200);
    await checkoutAll([a.id]);
    const [row] = await ctx.sql<{ billLockedAt: Date | null; billLockedBy: number | null }[]>`SELECT bill_locked_at, bill_locked_by FROM visits WHERE id = ${a.id}`;
    expect(row).toEqual({ billLockedAt: null, billLockedBy: null });
    const d = await detail(a.id);
    expect(d.billLock).toBeNull();
    const locks = d.history.filter((h) => h.kind === 'lock').map((h) => h.text);
    expect(locks).toEqual(['结账锁单', '结账解锁（核对有误）', '结账锁单（核对好了）']);
    // 已结的不能锁
    expect(code(await lock([a.id]))).toBe('VISIT_CLOSED');
    await checks();
  });

  it('要结账权限：没有的 403；参数不对 400', async () => {
    const a = await enter();
    await createStaff(ctx.sql, { username: 'kdesigner', displayName: '设计甲', role: 'designer', password: PASSWORD, mustChangePassword: false });
    const designer = await login(ctx.app, 'kdesigner');
    expect((await lock([a.id], randomUUID(), designer)).status).toBe(403);
    expect((await unlock([a.id], '客人要加点', randomUUID(), designer)).status).toBe(403);
    expect((await lock([])).status).toBe(400);
    expect((await lock(Array.from({ length: 31 }, (_, i) => i + 1))).status).toBe(400);
    expect((await unlock([a.id], 'x'.repeat(61))).status).toBe(400);
  });

  it('确认作废过的编号：原请求再到不锁；锁成功的编号能查回', async () => {
    const a = await enter();
    const key = randomUUID();
    const ab = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/ops/${key}/abandon`, { type: 'bill_lock' });
    expect(ab.status, JSON.stringify(ab.body)).toBe(200);
    expect(code(await lock([a.id], key))).toBe('OP_ABANDONED');
    expect((await detail(a.id)).billLock).toBeNull();
    const ok = randomUUID();
    expect((await lock([a.id], ok)).status).toBe(200);
    const found = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${ok}?type=bill_lock`);
    expect(found.body).toMatchObject({ found: true, type: 'bill_lock', visit: { id: a.id } });
    const uk = randomUUID();
    expect((await unlock([a.id], '客人要加点', uk)).status).toBe(200);
    const back = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${uk}?type=bill_unlock`);
    expect(back.body).toMatchObject({ found: true, type: 'bill_unlock', visit: { id: a.id } });
  });
});

describe('锁单也拦直接写账的入口（Codex 第 1 轮 P1）', () => {
  it('退钟、转钟、丢牌赔偿锁着都拒；解锁后照常；不收赔偿的换牌不改账，锁着也能换', async () => {
    const add = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '锁单足疗', category: '足疗', durationMinutes: 90, price: 12800, technicianRequired: true });
    const gua = add.body.items.find((i: { name: string }) => i.name === '锁单足疗').id as number;
    const techs: number[] = [];
    for (const no of ['71', '72']) {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      techs.push(r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id);
    }
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/sign-in-all')).status).toBe(200);
    const a = await enter();
    const d = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: a.id,
      itemId: gua,
      technicianId: techs[0],
      callType: 'designated',
      quantity: 1,
      startNow: true,
      expectedTotal: 12800,
    });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { sessions: { id: number; visitId: number }[] };
    const sessionId = board.sessions.find((s) => s.visitId === a.id)!.id;
    expect((await lock([a.id])).status).toBe(200);

    const voided = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/void`, { reason: '客人不做了' });
    expect(voided.status).toBe(409);
    expect(code(voided)).toBe('BILL_LOCKED');
    const moved = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/transfer`, {
      clientKey: randomUUID(),
      technicianId: techs[1],
      callType: 'designated',
      reason: '客人要换人',
    });
    expect(moved.status).toBe(409);
    expect(code(moved)).toBe('BILL_LOCKED');
    // 丢牌赔偿要挂账：拒；不收赔偿的换牌照常
    const fee = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.id}/swap`, { clientKey: randomUUID(), toTagCode: 'K030', reason: '手牌丢失', lostFee: 20000, lockOld: true });
    expect(fee.status).toBe(409);
    expect(code(fee)).toBe('BILL_LOCKED');
    expect((await detail(a.id)).bill.amountCents).toBe(12800);
    const plain = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.id}/swap`, { clientKey: randomUUID(), toTagCode: 'K029', reason: '顾客要求换柜' });
    expect(plain.status, JSON.stringify(plain.body)).toBe(200);
    expect((await detail(a.id)).billLock).not.toBeNull();

    expect((await unlock([a.id], '客人不做了')).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/void`, { reason: '客人不做了' })).status).toBe(200);
    expect((await detail(a.id)).bill.amountCents).toBe(0);
    await checks();
  });
});

describe('操作记录补齐', () => {
  it('锁牌外出与解锁、收银申请都记进这张手牌的操作记录（按时间排）', async () => {
    const a = await enter();
    expect((await post(a.id)).status).toBe(200);
    const away = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.id}/away-lock`, {
      clientKey: randomUUID(),
      minutes: 60,
      deposit: { amount: 20000, method: 'cash' },
    });
    expect(away.status, JSON.stringify(away.body)).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.id}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);
    const co = await checkoutAll([a.id]);
    const opts = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts/${co.id}/refund-options`)).body as { items: { category: string; name: string }[] };
    const req = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', {
      clientKey: randomUUID(),
      kind: 'refund',
      checkoutId: co.id,
      refund: { items: [{ category: opts.items[0]!.category, name: opts.items[0]!.name, quantity: 0, amount: 1000 }], payments: [{ method: 'cash', amount: 1000 }], reason: '客人投诉水温' },
    });
    expect(req.status, JSON.stringify(req.body)).toBe(200);
    const d = await detail(a.id);
    const asked = d.history.filter((h) => h.kind === 'request');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.text).toContain(req.body.requestNo);
    expect(asked[0]!.text).toContain(co.checkoutNo);
    expect(asked[0]!.text).toContain('客人投诉水温');
    expect(asked[0]!.operatorName).toBe('测试店员');
    const texts = d.history.filter((h) => h.kind === 'lock').map((h) => h.text);
    expect(texts[0]).toMatch(/^锁牌外出（到 \d{2}:\d{2}）$/);
    expect(texts[1]).toBe('客人回来解锁');
    // 时间顺序
    const ats = d.history.map((h) => Date.parse(h.at));
    expect([...ats].sort((x, y) => x - y)).toEqual(ats);
  });
});
