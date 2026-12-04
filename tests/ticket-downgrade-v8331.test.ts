// 8.3.31 门票一键降档与收银台的两个授权开关（I16、D2，docs/CASHIER_V8326.md 第 15 节）：
//   · 降一档写原因就降（结账权限）；页面上的档数对不上、只剩一档、锁单时拒；累计降超过一档要当场授权（值班经理以上自己能降）；
//   · 门票按 max(1, 时长档数 + 降档数) 计价：详情、结账预览、结账同一个数；结账以后不能再降、再撤；
//   · 只能撤最近的那一档，降的人自己或有更正权限的人；操作记录带「能不能撤」；操作编号能查回；
//   · 后台打开「降档每次都要授权」「解开锁单要授权」以后，值班经理以下的要授权；
//   · 日结的异常与提醒、审计的敏感操作里有降档与手动解锁。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { VisitDetail } from '../src/shared/frontdesk';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import type { Actor, Deps } from '../src/server/lib/context';
import { createStaff } from '../src/server/modules/staff';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

// 店主 2026-12-04「免票和降档也放开」：8.3.49 起免票、改便宜的票种、门票降档不用授权（TICKET_AUTH_ENABLED 关着，见 tests/ticket-auth-off-v8349.test.ts）；
// 这里核对的是开关打开时的老规矩（以后要用改回 true），所以在这个文件里打开
vi.mock('../src/shared/grants', async (orig) => ({ ...(await orig<typeof import('../src/shared/grants')>()), TICKET_AUTH_ENABLED: true }));

const H = 3_600_000;
let ctx: TestContext;
let deps: Deps;
let clerk: Actor;
let clerk2: string;
let duty: string;
let tagNo = 0;

/** 25 小时前接待的客人：门票按 3 档算（24 小时档 + 12 小时档，不含餐 599 + 499） */
const enter = async (hoursAgo = 25) => {
  tagNo += 1;
  const tagCode = `T${String(tagNo).padStart(3, '0')}`;
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] }, { actor: clerk, at: new Date(Date.now() - hoursAgo * H) });
  return { id: r.visits[0]!.id, tagCode };
};
const detail = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const down = (id: number, body: Record<string, unknown>, who = ctx.clerk, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/visits/${id}/ticket-downgrade`, { clientKey: key, reason: '刚过点几分钟', ...body });
const revoke = (adjId: number, reason: string, who = ctx.clerk) => api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/ticket-downgrades/${adjId}/revoke`, { clientKey: randomUUID(), reason });
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const authorize = (scope: Record<string, unknown>, purpose = 'ticket_downgrade', who = ctx.clerk) =>
  api(ctx.app, who, 'POST', '/api/auth/authorize', { purpose, scope, mode: 'password', username: 'duty', password: PASSWORD });
const setRules = async (patch: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', patch);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const adjustmentsOf = (visitId: number) =>
  ctx.sql<{ id: number; status: string; segmentsDelta: number; approvedBy: number | null; discountAmountCents: number }[]>`
    SELECT id, status, segments_delta, approved_by, discount_amount_cents FROM visit_ticket_adjustments WHERE visit_id = ${visitId} ORDER BY id`;
const checks = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  clerk = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false } as Actor;
  await createStaff(ctx.sql, { username: 'duty', displayName: '张经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'clerk2', displayName: '收银二', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  clerk2 = await login(ctx.app, 'clerk2');
  duty = await login(ctx.app, 'duty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx?.close());
beforeEach(() => resetLoginThrottle());

describe('门票一键降档', () => {
  it('降一档：写原因就降，详情、结账预览按降完的算；第二档要授权；只剩一档不能再降', async () => {
    const { id, tagCode } = await enter();
    const v0 = await detail(id);
    expect(v0.ticket).toMatchObject({ segments: 3, rawSegments: 3, segmentsDelta: 0, amount: 109800 });
    // 页面上的档数对不上、原因太短
    expect(code(await down(id, { fromSegments: 2 }))).toBe('TICKET_CHANGED');
    expect((await down(id, { fromSegments: 3, reason: '短' })).status).toBe(400);
    const key = randomUUID();
    const r1 = await down(id, { fromSegments: 3 }, ctx.clerk, key);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body.ticket).toMatchObject({ segments: 2, rawSegments: 3, segmentsDelta: -1, amount: 59900 });
    // 同一个编号再提交：不重复降
    expect((await down(id, { fromSegments: 3 }, ctx.clerk, key)).body.ticket).toMatchObject({ segments: 2, segmentsDelta: -1 });
    expect(await adjustmentsOf(id)).toMatchObject([{ status: 'active', segmentsDelta: -1, approvedBy: null, discountAmountCents: 49900 }]);
    const look = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=ticket_downgrade`);
    expect(look.body).toMatchObject({ found: true, type: 'ticket_downgrade', visit: { id } });
    const p = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${id}`)).body;
    expect(p.visits[0]!.ticket).toMatchObject({ segments: 2, segmentsDelta: -1, rawSegments: 3, amount: 59900 });

    // 第二档：只降一档不用授权的规矩不适用了
    expect(code(await down(id, { fromSegments: 2 }))).toBe('TICKET_DOWNGRADE_AUTH_REQUIRED');
    // 只降一档、值班经理以上自己能降：都不签发授权
    expect(code(await authorize({ visitId: id, segmentsDelta: -1, fromSegments: 2, reason: '老客' }))).toBe('TICKET_CHANGED');
    expect(code(await authorize({ visitId: id, segmentsDelta: -2, fromSegments: 2, reason: '老客' }, 'ticket_downgrade', duty))).toBe('GRANT_NOT_NEEDED');
    const g = await authorize({ visitId: id, segmentsDelta: -2, fromSegments: 2, reason: '老客照顾' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    // 授权不能挪到别的客人
    const other = await enter();
    expect((await down(other.id, { fromSegments: 3 })).status).toBe(200);
    expect(code(await down(other.id, { fromSegments: 2, grantId: g.body.grantId }))).toBe('GRANT_SCOPE');
    const r2 = await down(id, { fromSegments: 2, reason: '老客照顾', grantId: g.body.grantId });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.ticket).toMatchObject({ segments: 1, segmentsDelta: -2, amount: 49900 });
    expect((await adjustmentsOf(id))[1]).toMatchObject({ segmentsDelta: -2, discountAmountCents: 10000 });
    expect(r2.body.history.filter((h) => h.kind === 'adjust' && h.text.startsWith('门票降档')).length).toBe(2);
    expect(code(await down(id, { fromSegments: 2 }))).toBe('TICKET_LOWEST');
    expect(tagCode).toMatch(/^T/);
    await checks();
  });

  it('撤销：只能撤最近的那一档，本人或值班经理；撤了以后按原档算', async () => {
    const { id } = await enter();
    expect((await down(id, { fromSegments: 3 })).status).toBe(200);
    expect((await down(id, { fromSegments: 2 }, duty)).status).toBe(200);
    const [first, second] = await adjustmentsOf(id);
    expect(code(await revoke(first!.id, '降错了'))).toBe('TICKET_DOWNGRADE_NOT_LATEST');
    // 第二档是值班经理降的：别的收银员不能撤
    expect((await revoke(second!.id, '降错了', clerk2)).status).toBe(403);
    const h = (await detail(id)).history.filter((x) => x.undo?.target === 'ticket_downgrade');
    expect(h.map((x) => x.undo!.revocable)).toEqual([false, true]);
    expect(h[0]!.undo!.why).toBe('先撤销后面降的那一档');
    const r = await revoke(second!.id, '降错了', duty);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ticket).toMatchObject({ segments: 2, segmentsDelta: -1 });
    expect(code(await revoke(second!.id, '再撤一次', duty))).toBe('TICKET_DOWNGRADE_CLOSED');
    // 第一档是本人降的：本人能撤
    const r2 = await revoke(first!.id, '客人没超时');
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.ticket).toMatchObject({ segments: 3, segmentsDelta: 0, amount: 109800 });
    // 撤完能重新降
    expect((await down(id, { fromSegments: 3 })).status).toBe(200);
    await checks();
  });

  it('锁单时不能降、不能撤；结账按降完的价，结账以后不能再撤；日结与审计里有记录', async () => {
    const { id } = await enter();
    expect((await down(id, { fromSegments: 3 })).status).toBe(200);
    const [adj] = await adjustmentsOf(id);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: randomUUID(), visitIds: [id] })).status).toBe(200);
    expect(code(await down(id, { fromSegments: 2 }, duty))).toBe('BILL_LOCKED');
    expect(code(await revoke(adj!.id, '降错了'))).toBe('BILL_LOCKED');
    const p = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${id}`)).body;
    expect(p.totalAmount).toBe(59900);
    const c = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [id],
      expectedTotal: 59900,
      payments: [{ method: 'cash', amount: 59900 }],
    });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const lines = await ctx.sql<{ name: string; amount: number }[]>`
      SELECT l.name, l.amount FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${id} AND l.ticket_type_id IS NOT NULL AND l.status = 'active'`;
    expect(lines).toMatchObject([{ amount: 59900 }]);
    expect(lines[0]!.name).toContain('降 1 档');
    expect(code(await revoke(adj!.id, '降错了'))).toBe('VISIT_CLOSED');
    const h = (await detail(id)).history.find((x) => x.undo?.target === 'ticket_downgrade');
    expect(h!.undo).toMatchObject({ revocable: false, why: '已结账，要改走反结账或退款单' });

    const day = (await ctx.sql<{ day: string }[]>`SELECT business_date::text AS day FROM visit_ticket_adjustments WHERE id = ${adj!.id}`)[0]!.day;
    const s = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${day}`)).body as { anomalies: { kind: string; amount: number | null; description: string }[] };
    expect(s.anomalies.some((a) => a.kind === 'ticket_downgrade' && a.amount === 49900)).toBe(true);
    const audit = (await api(ctx.app, ctx.owner, 'GET', '/api/audit?actions=sensitive&limit=50')).body as { action: string }[];
    expect(audit.some((a) => a.action === 'frontdesk_ticket_downgrade')).toBe(true);
    await checks();
  });

  it('后台开关：降档每次都要授权、解开锁单要授权（值班经理以上不用）；关掉照旧', async () => {
    await setRules({ ticketDowngradeRequireAuth: true, billUnlockRequireAuth: true });
    try {
      const { id } = await enter();
      expect(code(await down(id, { fromSegments: 3 }))).toBe('TICKET_DOWNGRADE_AUTH_REQUIRED');
      const g = await authorize({ visitId: id, segmentsDelta: -1, fromSegments: 3, reason: '刚过点几分钟' });
      expect(g.status, JSON.stringify(g.body)).toBe(200);
      expect((await down(id, { fromSegments: 3, grantId: g.body.grantId })).status).toBe(200);
      expect((await adjustmentsOf(id))[0]!.approvedBy).not.toBeNull();
      // 值班经理自己降
      const b = await enter();
      expect((await down(b.id, { fromSegments: 3 }, duty)).status).toBe(200);

      // 解锁要授权
      expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: randomUUID(), visitIds: [id, b.id] })).status).toBe(200);
      const unlock = (who: string, extra: Record<string, unknown> = {}) =>
        api(ctx.app, who, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds: [id], reason: '客人要加点', ...extra });
      expect(code(await unlock(ctx.clerk))).toBe('BILL_UNLOCK_AUTH_REQUIRED');
      const ug = await authorize({ visitIds: [id], reason: '客人要加点' }, 'bill_unlock');
      expect(ug.status, JSON.stringify(ug.body)).toBe(200);
      // 授权的是这一张：拿去解另一张不行
      expect(code(await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds: [b.id], reason: '客人要加点', grantId: ug.body.grantId }))).toBe(
        'GRANT_SCOPE',
      );
      expect((await unlock(ctx.clerk, { grantId: ug.body.grantId })).status).toBe(200);
      expect(code(await authorize({ visitIds: [b.id], reason: '客人要加点' }, 'bill_unlock', duty))).toBe('GRANT_NOT_NEEDED');
      expect((await api(ctx.app, duty, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds: [b.id], reason: '客人要加点' })).status).toBe(200);
      const day = (await ctx.sql<{ day: string }[]>`SELECT max(business_date)::text AS day FROM visit_ticket_adjustments`)[0]!.day;
      const s = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${day}`)).body as { anomalies: { kind: string; description: string }[] };
      expect(s.anomalies.some((a) => a.kind === 'bill_unlock' && a.description.includes('张经理当场授权'))).toBe(true);
    } finally {
      await setRules({ ticketDowngradeRequireAuth: false, billUnlockRequireAuth: false });
    }
    // 关掉以后：解锁不要授权，也不签发
    const { id } = await enter();
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: randomUUID(), visitIds: [id] })).status).toBe(200);
    expect(code(await authorize({ visitIds: [id], reason: '客人要加点' }, 'bill_unlock'))).toBe('GRANT_NOT_NEEDED');
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds: [id], reason: '客人要加点' })).status).toBe(200);
    await checks();
  });
});
