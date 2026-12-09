// CX70 / CX71（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 5 节）：日报加收银台天天会有、但要人过目的几类，带经办人、按收银员分一节。
//   · 团购券、手工登记的电子支付（没挂扫码收款）、挂账、自动抹零：同一张结账单上各列一行，经办人是结账的人；
//   · 押金 / 预付退款（一键退的；结账时抵扣的不算）、外出没收预付、外出满 24 小时（满的那一刻落在哪一天算哪一天）；
//   · 来访中途补记会员、结账用这位会员的储值；只记账不派钟的明细；
//   · 扫码收款没入账整笔原路退回、原路退失败改线下已退（审计记上营业日）；
//   · GET /api/reports/sensitive-ops 每类带完整清单，byStaff 按经办人数各类几笔；没记经办人的（旧快照）归「没记经办人」。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import { checkoutRoundOff } from '../src/shared/frontdesk-billing';
import { SENSITIVE_NO_STAFF, sensitiveOpsOf, type SensitiveOpsReport } from '../src/shared/sensitive-ops';
import type { SettlementAnomaly } from '../src/shared/types';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let duty: string;
let today: string;
let itemId = 0;
let footId = 0;
let tagNo = 0;

const enter = async (memberId: number | null = null) => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `X${String(tagNo).padStart(3, '0')}`, zone: 'male', memberId }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0] as { id: number; tagCode: string; visitNo: string };
};
const charge = async (visitId: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 12345 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.lines.at(-1).id as number;
};
const preview = async (ids: number[]) => (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;
const settle = async (cookie: string, visitIds: number[], expectedTotal: number, payments: unknown[]) => {
  const r = await api(ctx.app, cookie, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds, expectedTotal, expectedLineDiscount: 0, payments });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { id: number; checkoutNo: string };
};
const anomalies = async () => (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`)).body.anomalies as SettlementAnomaly[];
const report = async () => (await api<SensitiveOpsReport>(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${today}`)).body;
const checks = async () => {
  const st = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`)).body;
  for (const c of st.checks as { ok: boolean; label: string; detail: string }[]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};
const code = (tail: string) => `1345${String(Date.now()).slice(-10)}${tail}`;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'xduty', displayName: '值班小王', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'xduty');
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'X', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '日报果盘', category: '饮品', price: 12345 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '日报果盘').id;
  const f = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '日报足疗', category: '足疗', price: 12800, technicianRequired: true });
  footId = f.body.items.find((i: { name: string }) => i.name === '日报足疗').id;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true, requireTechnician: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

describe('日报加的几类（CX70）', () => {
  it('一张结账单：团购券、挂账、手工登记的微信、自动抹零各列一行，经办人是结账的人；作废的团购券不算金额', async () => {
    const list = (await api(ctx.app, ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'RB01', name: '日报协议单位', creditLimitCents: 1_000_000 })).body;
    const accountId = list.find((x: { code: string }) => x.code === 'RB01').id as number;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { roundOff: 'jiao' })).status).toBe(200);
    const v = await enter();
    await charge(v.id);
    const p = await preview([v.id]);
    const coupon = { method: 'coupon', platform: 'meituan', code: '7777 8888 9012', dealName: '代金券', amount: 3000 };
    const ar = { method: 'on_account', accountId, signer: '李会计', amount: 2000 };
    const round = checkoutRoundOff(p.totalAmount, [coupon, ar, { method: 'wechat', amount: 0 }] as never, p.roundOff).amount;
    expect(round).toBeGreaterThan(0);
    const wechat = p.totalAmount - 5000 - round;
    const done = await settle(duty, [v.id], p.totalAmount, [coupon, ar, { method: 'wechat', amount: wechat, ref: '4321' }]);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { roundOff: 'none' })).status).toBe(200);

    const rows = (await anomalies()).filter((x) => x.docNo === done.checkoutNo || x.docNo === v.tagCode || (x.kind === 'round_off' && x.description.includes('值班小王')));
    const pick = (kind: string) => rows.filter((x) => x.kind === kind);
    expect(pick('group_buy')).toEqual([expect.objectContaining({ amount: 3000, staffName: '值班小王', description: expect.stringContaining('美团「代金券」 · 尾号 9012') })]);
    expect(pick('group_buy')[0]!.description).not.toContain('7777');
    expect(pick('ar_charge')).toEqual([expect.objectContaining({ amount: 2000, staffName: '值班小王', description: expect.stringContaining('挂「日报协议单位」') })]);
    expect(pick('manual_epay')).toEqual([expect.objectContaining({ amount: wechat, staffName: '值班小王', description: expect.stringContaining('手工登记微信') })]);
    expect(pick('manual_epay')[0]!.description).toContain('单号 4321');
    expect((await anomalies()).filter((x) => x.kind === 'round_off')).toEqual([expect.objectContaining({ amount: round, staffName: '值班小王' })]);
    await checks();
  });

  it('扫码收款入账的不算手工登记', async () => {
    const v = await enter();
    await charge(v.id);
    const total = (await preview([v.id])).totalAmount;
    const paid = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', { clientKey: randomUUID(), provider: 'wechat', purpose: 'checkout', authCode: code('8888'), amountCents: total });
    expect(paid.body.status, JSON.stringify(paid.body)).toBe('paid');
    const done = await settle(ctx.clerk, [v.id], total, [{ method: 'wechat', amount: total, payTxId: paid.body.id }]);
    expect((await anomalies()).filter((x) => x.docNo === done.checkoutNo && x.kind === 'manual_epay')).toEqual([]);
  });

  it('押金一键退列「押金 / 预付退款」；锁牌外出没收预付列一行；锁到满 24 小时的列在满的那一天', async () => {
    const v = await enter();
    const d = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/deposits`, { clientKey: randomUUID(), amount: 10000, method: 'cash', reason: '去别的区域' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const depositId = (d.body.deposits as { id: number; status: string }[]).find((x) => x.status === 'held')!.id;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${depositId}/refund`, { clientKey: randomUUID() })).status).toBe(200);
    const refunds = (await anomalies()).filter((x) => x.kind === 'deposit_refund');
    expect(refunds).toEqual([expect.objectContaining({ amount: 10000, staffName: '测试店员', description: expect.stringContaining(`退押金（手牌 ${v.tagCode}）`) })]);

    const w = await enter();
    const lock = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${w.id}/away-lock`, { clientKey: randomUUID(), minutes: null, deposit: null });
    expect(lock.status, JSON.stringify(lock.body)).toBe(200);
    expect((await anomalies()).filter((x) => x.kind === 'away_no_prepay')).toEqual([
      expect.objectContaining({ amount: null, staffName: '测试店员', description: expect.stringContaining(`手牌 ${w.tagCode} 锁牌外出，没收预付`) }),
    ]);
    expect((await anomalies()).filter((x) => x.kind === 'away_overdue')).toEqual([]);
    // 前一个营业日锁的、到现在锁了 25 小时（锁牌记录与审计只追加：直接补一条前一天的）：满 24 小时那一刻落在今天
    const old = await enter();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const [vis] = await ctx.sql<{ tagId: number; visitNo: string }[]>`SELECT tag_id, visit_no FROM visits WHERE id = ${old.id}`;
    const [row] = await ctx.sql<{ id: number }[]>`
      INSERT INTO visit_tag_locks (visit_id, tag_id, locked_at, lock_until, reason, client_key, locked_by)
      VALUES (${old.id}, ${vis!.tagId}, now() - interval '25 hours', NULL, '外出', ${randomUUID()}, ${ctx.clerkId}) RETURNING id`;
    await ctx.sql`
      INSERT INTO audit_logs (staff_id, action, target_type, target_id, detail, business_date)
      VALUES (${ctx.clerkId}, 'tag_away_locked', 'visit', ${String(old.id)},
              ${ctx.sql.json({ lockId: Number(row!.id), visitNo: vis!.visitNo, tagCode: old.tagCode, minutes: null, lockUntil: null, deposit: null })}, ${yesterday})`;
    const overdue = async () => (await anomalies()).filter((x) => x.kind === 'away_overdue');
    expect(await overdue()).toEqual([
      expect.objectContaining({ amount: null, staffName: '测试店员', description: expect.stringContaining(`手牌 ${old.tagCode} 锁牌外出满 24 小时，还锁着 · 没收预付`) }),
    ]);
    // 前一天锁的那一条不算今天的「没收预付」
    expect((await anomalies()).filter((x) => x.kind === 'away_no_prepay').map((x) => x.docNo)).toEqual([w.visitNo]);
  });

  it('来访中途补记会员、结账用他的储值：列「结账前才挂会员并用储值」；接待时就记了会员的不列；只记账不派钟的明细列一行', async () => {
    const m = await createMember(ctx, '中途会员');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 100000, 0))).status).toBe(200);
    const v = await enter();
    await charge(v.id);
    const nd = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: footId, quantity: 1 }],
      expectedTotal: 12800,
      techNone: true,
      noKitchen: true,
    });
    expect(nd.status, JSON.stringify(nd.body)).toBe(200);
    // 收银台改版 CX60：挂会员要刷卡（给这位会员发一张卡）
    await ctx.sql`INSERT INTO member_cards (card_no, member_id, issued_by, client_key, request_hash) VALUES ('CX70BIND01', ${m.id}, ${ctx.ownerId}, ${randomUUID()}, 'test')`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/member`, { via: 'card', cardNo: 'CX70BIND01' })).status).toBe(200);
    const total = (await preview([v.id])).totalAmount;
    const done = await settle(ctx.clerk, [v.id], total, [{ method: 'wallet', memberId: m.id, amount: total, expectedSplit: { principal: total, bonus: 0 } }]);
    const rows = await anomalies();
    expect(rows.filter((x) => x.kind === 'wallet_bind')).toEqual([
      expect.objectContaining({ docNo: done.checkoutNo, memberName: '中途会员', amount: total, staffName: '测试店员', description: expect.stringContaining(`手牌 ${v.tagCode}`) }),
    ]);
    expect(rows.filter((x) => x.kind === 'no_dispatch')).toEqual([
      expect.objectContaining({ amount: 12800, staffName: '测试店员', description: expect.stringContaining('日报足疗 × 1 只记账、不派钟') }),
    ]);

    // 接待时就记了会员的：不列
    const m2 = await createMember(ctx, '接待会员');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m2.id, 100000, 0))).status).toBe(200);
    const v2 = await enter(m2.id);
    await charge(v2.id);
    const t2 = (await preview([v2.id])).totalAmount;
    await settle(ctx.clerk, [v2.id], t2, [{ method: 'wallet', memberId: m2.id, amount: t2, expectedSplit: { principal: t2, bonus: 0 } }]);
    expect((await anomalies()).filter((x) => x.kind === 'wallet_bind')).toHaveLength(1);
    await checks();
  });

  it('扫码收款没入账整笔原路退回、原路退失败改线下已退：各列一行（审计记上营业日）', async () => {
    const ok = await api(ctx.app, duty, 'POST', '/api/pay/terminal', { clientKey: randomUUID(), provider: 'wechat', purpose: 'checkout', authCode: code('8888'), amountCents: 600 });
    expect(ok.body.status, JSON.stringify(ok.body)).toBe('paid');
    expect((await api(ctx.app, duty, 'POST', `/api/pay/terminal/${ok.body.id}/refund`, { clientKey: randomUUID(), reason: '客人不要了' })).status).toBe(200);
    const bad = await api(ctx.app, duty, 'POST', '/api/pay/terminal', { clientKey: randomUUID(), provider: 'alipay', purpose: 'checkout', authCode: code('3333'), amountCents: 700 });
    expect(bad.body.status, JSON.stringify(bad.body)).toBe('paid');
    const failed = await api(ctx.app, duty, 'POST', `/api/pay/terminal/${bad.body.id}/refund`, { clientKey: randomUUID(), reason: '扫错了金额' });
    expect(failed.body.refunds[0].status, JSON.stringify(failed.body)).toBe('failed');
    expect((await api(ctx.app, duty, 'POST', `/api/pay/refunds/${failed.body.refunds[0].id}/resolve`, { action: 'offline', note: '商户后台手工退了', method: 'other' })).status).toBe(200);

    const rows = await anomalies();
    // 原路没退成、改线下已退的那笔只列不记金额，钱记在「线下已退」（#332 cashier-daily-failed-refund-double-count）
    expect(rows.filter((x) => x.kind === 'pay_refund_back').map((x) => [x.amount, x.staffName])).toEqual([
      [600, '值班小王'],
      [null, '值班小王'],
    ]);
    expect(rows.filter((x) => x.kind === 'pay_refund_offline')).toEqual([
      expect.objectContaining({ amount: 700, staffName: '值班小王', docNo: bad.body.outTradeNo, description: expect.stringContaining('商户后台手工退了') }),
    ]);
  });
});

describe('日报的完整清单与按经办人（CX71）', () => {
  it('每类带完整清单；按经办人数各类几笔，笔数多的在前；与日结同一份', async () => {
    const r = await report();
    const kinds = r.groups.map((g) => g.kind);
    for (const k of ['group_buy', 'manual_epay', 'deposit_refund', 'ar_charge', 'round_off', 'wallet_bind', 'no_dispatch', 'away_overdue', 'away_no_prepay', 'pay_refund_back', 'pay_refund_offline'])
      expect(kinds, k).toContain(k);
    for (const g of r.groups) expect(g.items).toHaveLength(g.count);
    expect(r.byStaff.reduce((n, p) => n + p.count, 0)).toBe(r.count);
    const wang = r.byStaff.find((p) => p.name === '值班小王')!;
    expect(wang.kinds.find((k) => k.kind === 'pay_refund_back')).toEqual({ kind: 'pay_refund_back', label: '收款中原路退回', count: 2 });
    expect(r.byStaff.map((p) => p.count)).toEqual(r.byStaff.map((p) => p.count).sort((a, b) => b - a));
    expect(r).toEqual(sensitiveOpsOf(today, await anomalies()));
  });

  it('旧快照没记经办人：归「没记经办人」', () => {
    const r = sensitiveOpsOf('2026-12-01', [
      { kind: 'discount', at: null, docNo: 'A1', memberName: null, amount: 100, description: '优惠' },
      { kind: 'discount', at: null, docNo: 'A2', memberName: null, amount: 200, description: '优惠', staffName: '小李' },
      { kind: 'refund', at: null, docNo: 'B1', memberName: null, amount: 50, description: '退款', staffName: '小李' },
    ]);
    expect(r.byStaff).toEqual([
      {
        name: '小李',
        staffId: null,
        count: 2,
        kinds: [
          { kind: 'discount', label: '整单打折 / 减免 / 免单', count: 1 },
          { kind: 'refund', label: '退款单', count: 1 },
        ],
      },
      { name: SENSITIVE_NO_STAFF, staffId: null, count: 1, kinds: [{ kind: 'discount', label: '整单打折 / 减免 / 免单', count: 1 }] },
    ]);
    expect(r.groups[0]!.items.map((i) => i.staffName)).toEqual([null, '小李']);
  });
});
