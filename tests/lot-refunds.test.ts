// 储值按每笔充值分开退：真库上的核对与入账（docs/WALLET_LOTS.md 第 5 节，迁移 1129）。
//   · 设计 1.1 的算例表，三种扣款顺序各走一遍真的退款接口：退的钱、转收入、卡里剩的；
//   · 退款前先拦住的；退款设置；扣回折扣；合并以后按原充值单退；只退本店充的；券一起作废；
//   · 退过的不能撤销以前的消费，退款时留下的赠金之后花了还能撤销；并发、重提、要走审批的；自检与日结都平。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { test } from './steps';
import { DEDUCTION_RULES } from '../src/shared/deduction';
import { DEFAULT_LOT_REFUND_POLICY, lotRefundAmounts, lotRefundFormula, lotRefundGap, refundBonusDeducted, type LotRefundPolicy, type LotRefundPreview } from '../src/shared/lot-refunds';
import type { MemberRefundDetail } from '../src/shared/member-refunds';
import type { Actor } from '../src/server/lib/context';
import { runInStore } from '../src/server/lib/store-context';
import { upsertSetting } from '../src/server/lib/store-settings';
import { createLotRefundTx, planLotRefund } from '../src/server/modules/lot-refunds';
import { getMemberRefund, memberRefundChecks } from '../src/server/modules/member-refunds';
import { mergeMember } from '../src/server/modules/member-admin';
import { activeRechargeInvoices, sourceInfo } from '../src/server/modules/sales-invoices';
import { computeSettlement } from '../src/server/modules/settlement';
import { lockMember } from '../src/server/modules/wallet-core';
import { holdLots, releaseLots, walletLotChecks } from '../src/server/modules/wallet-lots';
import { expireMemberBonus } from '../src/server/modules/bonus';
import { consume, recharge, reverse } from '../src/server/modules/wallet';
import { api, balanceOf, createMember, PASSWORD, refundRequestFor, setRule, setup, type TestContext } from './helpers';

const DAY = 86_400_000;
let ctx: TestContext;
let owner: Actor;
let deps: { sql: TestContext['sql']; config: TestContext['config'] };
let today: string;

const setting = (key: string, value: unknown) => ctx.sql.begin((tx) => upsertSetting(tx, key, value, ctx.ownerId));
const policy = (patch: Partial<LotRefundPolicy>) => setting('wallet_refund_policy', { ...DEFAULT_LOT_REFUND_POLICY, ...patch });
const when = (days: number) => new Date(Date.now() - days * DAY);
const topUp = async (memberId: number, paid: number, bonus = 0, o: { days?: number; method?: 'cash' | 'wechat' } = {}) => {
  const r = await recharge(
    deps,
    { idempotencyKey: randomUUID(), memberId, planId: null, paidAmount: paid, bonusAmount: bonus, bonusMode: 'custom', paymentMethod: o.method ?? 'cash', paymentConfirmed: true },
    { actor: owner, at: when(o.days ?? 0) },
  );
  if (r.type !== 'recharge') throw new Error('unexpected');
  return r.recharge;
};
const spend = async (memberId: number, amount: number, days = 0) => {
  const r = await consume(deps, { idempotencyKey: randomUUID(), memberId, customLines: [{ name: '测试消费', amount }], expectedTotal: amount }, { actor: owner, at: when(days) });
  if (r.type !== 'consume') throw new Error('unexpected');
  return r.consumption;
};
const undo = (id: number) => reverse(deps, id, { idempotencyKey: randomUUID(), reason: '测试撤销' }, { actor: owner });
type On = Extract<LotRefundPreview, { enabled: true }>;
const preview = async (memberId: number, mode = 'latest', reasonName?: string) => {
  const r = await api<LotRefundPreview>(ctx.app, ctx.owner, 'GET', `/api/members/${memberId}/lot-refund-plan?mode=${mode}${reasonName ? `&reasonName=${encodeURIComponent(reasonName)}` : ''}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as On;
};
const grant = async (memberId: number, amount: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'owner', password: PASSWORD, purpose: 'member_refund', scope: { memberId, amount } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.grantId as string;
};
const bodyOf = async (p: On, memberId: number, extra: Record<string, unknown> = {}) => ({
  clientKey: randomUUID(),
  mode: p.plan.mode,
  reasonName: p.plan.reasonName,
  expectedOut: p.plan.out,
  expectedConverted: p.plan.converted,
  expectedBonusVoid: p.plan.bonusVoid,
  lines: p.plan.lines.map((l) => ({ source: l.source, id: l.id, method: l.method ?? 'other', amount: l.amount, ref: l.method === 'cash' ? '' : 'REF-1' })),
  grantId: await grant(memberId, p.plan.out),
  ...extra,
});
const post = (memberId: number, body: unknown) =>
  api<{ refund: MemberRefundDetail; replayed: boolean; error?: { code: string; message: string } }>(ctx.app, ctx.clerk, 'POST', `/api/members/${memberId}/lot-refunds`, body);
const refund = async (memberId: number, mode = 'latest', reasonName?: string) => {
  const r = await post(memberId, await bodyOf(await preview(memberId, mode, reasonName), memberId));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.refund;
};
const total = async (memberId: number) => {
  const b = await balanceOf(ctx, memberId);
  return b.principal + b.bonus;
};
const assertSound = async () => {
  for (const c of [...(await walletLotChecks(ctx.sql)), ...(await memberRefundChecks(ctx.sql))]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  for (const c of (await computeSettlement(ctx.sql, today, today)).checks) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  owner = { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false };
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { rechargeSpendPct: null, requireOpenShift: false });
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await setting('wallet_lots_from', '2020-01-01');
  await setting('wallet_refund_policy', {});
  await setRule(ctx, 'principal_first');
});

test('没启用：不给新的算法，新接口拒绝；老办法照旧能退', async () => {
  await setting('wallet_lots_from', null);
  const m = await createMember(ctx, '没启用');
  await topUp(m.id, 10_000);
  expect((await api(ctx.app, ctx.clerk, 'GET', `/api/members/${m.id}/lot-refund-plan`)).body).toEqual({ enabled: false });
  const r = await post(m.id, {
    clientKey: randomUUID(), mode: 'latest', reasonName: '个人原因', expectedOut: 10_000, expectedConverted: 0, expectedBonusVoid: 0,
    lines: [{ source: 'recharge', id: 1, method: 'cash', amount: 10_000 }], grantId: await grant(m.id, 10_000),
  }); // prettier-ignore
  expect(r.body.error?.code).toBe('LOTS_NOT_ENABLED');
  expect((await api(ctx.app, ctx.clerk, 'GET', `/api/members/${m.id}/refund-plan`)).body.blocked).toBeNull();
});

describe('设计 1.1 的算例表，走真的退款接口', () => {
  const A: [number, number][] = [[5000, 1000]];
  const B: [number, number][] = [[10000, 500], [5000, 250]]; // prettier-ignore
  const C: [number, number][] = [[5000, 1000], [10000, 500]]; // prettier-ignore
  const rows: [[number, number][], number, number, number][] = [
    [A, 0, 5000, 5000],
    [A, 2000, 3000, 3000],
    [A, 4000, 1000, 1000],
    [A, 5500, 0, 0],
    [B, 0, 5000, 15000],
    [B, 3000, 5000, 12000],
    [B, 10500, 5000, 5000],
    [B, 12000, 3500, 3500],
    [B, 15500, 0, 0],
    [C, 3000, 10000, 12000],
    [C, 6000, 10000, 10000],
    [C, 7000, 9000, 9000],
  ];
  it.each(DEDUCTION_RULES)(
    '%s',
    async (rule) => {
      // 这里只核对金额：审批界限调高，都走当场授权
      await policy({ approvalLimit: 100_000_000 });
      await setRule(ctx, rule);
      for (const [recharges, spent, last, all] of rows) {
        for (const [mode, want] of [
          ['latest', last],
          ['all', all],
        ] as const) {
          // prettier-ignore
          const m = await createMember(ctx, `算例 ${rule}`);
          for (const [p, b] of recharges) await topUp(m.id, p * 100, b * 100);
          if (spent) await spend(m.id, spent * 100);
          const p = await preview(m.id, mode);
          const label = `${rule} ${JSON.stringify(recharges)} 花 ${spent} ${mode}`;
          expect(p.plan.out, label).toBe(want * 100);
          const before = await balanceOf(ctx, m.id);
          if (want === 0) {
            expect(p.plan.blocked).toContain('没有可退的');
            continue;
          }
          const r = await refund(m.id, mode);
          expect([r.principal, r.converted], label).toEqual([want * 100, p.plan.converted]);
          const after = await balanceOf(ctx, m.id);
          expect(before.principal - after.principal).toBe(r.principal + r.converted);
          expect(before.bonus - after.bonus).toBe(r.bonus);
          expect(await total(m.id), label).toBe(p.plan.left);
        }
      }
      await assertSound();
    },
    120_000,
  );
});

test('退最近一笔：应退为 0 的跳过、退前一笔；余额留着能继续花；退过以后不能撤销以前的消费', async () => {
  await setRule(ctx, 'bonus_first');
  const m = await createMember(ctx, '跳过');
  const first = await topUp(m.id, 10_000, 1000);
  const c = await spend(m.id, 2000); // 第一笔：赠金 1000 + 本金 1000
  await topUp(m.id, 500, 5000);
  const p = await preview(m.id);
  expect(p.plan.lines.map((l) => [l.source, l.amount])).toEqual([['recharge', 500]]);
  await refund(m.id);
  const r = await refund(m.id);
  expect(r.lines.map((l) => [l.docNo, l.amount])).toEqual([[first.docNo, 8000]]);
  expect([r.principal, r.converted, r.bonus]).toEqual([8000, 1000, 0]);
  expect(r.lots!.map((l) => [l.paid, l.spent, l.out, l.converted])).toEqual([[10_000, 2000, 8000, 1000]]);
  await expect(undo(c.id)).rejects.toMatchObject({ code: 'LOT_REFUNDED' });
  expect(await total(m.id)).toBe(0);
  const flow = await ctx.sql<
    { t: string; p: number; b: number }[]
  >`SELECT entry_type AS t, principal_delta AS p, bonus_delta AS b FROM ledger_entries WHERE member_id = ${m.id} AND member_refund_id IS NOT NULL ORDER BY id`;
  expect(flow.map((f) => [f.t, f.p, f.b])).toEqual([['refund', -500, -5000], ['refund', -8000, 0], ['refund_settle', -1000, 0]]); // prettier-ignore
  await assertSound();
});

test('退款设置：门店原因花掉的赠金不扣；没用完的赠金保留的，之后花了还能撤销', async () => {
  await setRule(ctx, 'bonus_first');
  const m = await createMember(ctx, '门店原因');
  await topUp(m.id, 10_000, 1000);
  const old = await spend(m.id, 600);
  expect((await preview(m.id)).plan.out).toBe(9400);
  await policy({ bonusLeft: { customer: 'void', store: 'keep' } });
  const p = await preview(m.id, 'latest', '门店停业');
  expect([p.plan.reasonKind, p.plan.out, p.plan.converted, p.plan.bonusVoid, p.plan.left]).toEqual(['store', 10_000, 0, 0, 400]);
  // 说明文字跟着实际算法：客人原因「充 − 花」，门店原因退剩下的本金；每一笔和退款单都对得平
  expect(lotRefundFormula((await preview(m.id)).plan)).toBe('退的钱 = 充的钱 − 花在这笔上的钱');
  expect(lotRefundFormula(p.plan)).toBe('退的钱 = 这笔还剩的本金。门店原因，花掉的赠金不扣');
  expect(lotRefundGap(p.plan.lots[0]!, p.plan.bonusDeducted)).toEqual({ bonusKept: 600, clawback: 0 });
  const slip = await refund(m.id, 'latest', '门店停业');
  expect(lotRefundGap(slip.lots![0]!, refundBonusDeducted(slip))).toEqual({ bonusKept: 600, clawback: 0 });
  expect(await balanceOf(ctx, m.id)).toEqual({ principal: 0, bonus: 400 });
  const later = await spend(m.id, 300);
  await undo(later.id);
  expect(await balanceOf(ctx, m.id)).toEqual({ principal: 0, bonus: 400 });
  await expect(undo(old.id)).rejects.toMatchObject({ code: 'LOT_REFUNDED' });
  expect((await preview(m.id)).plan.blocked).toContain('没有可退');
  // 只有店主能改退款设置；整份带着原值保存别的设置照常；不完整的拒绝
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/settings')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { walletRefundPolicy: { ...cur.walletRefundPolicy, clawbackDays: 0 } })).status).toBe(400);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { walletRefundPolicy: { ...cur.walletRefundPolicy, clawbackDays: 30 } })).body.walletRefundPolicy.clawbackDays).toBe(30);
  await assertSound();
});

test('扣回已享受的折扣：只对客人原因、在天数内、没撤销的消费；扣到 0 为止；合并以前的消费也算', async () => {
  await policy({ clawbackDays: 10 });
  const m = await createMember(ctx, '折扣');
  await topUp(m.id, 10_000, 0, { days: 10 });
  await topUp(m.id, 10_000, 0, { days: 3 });
  const a = await spend(m.id, 12_000, 1); // 第一笔 10000、第二笔 2000
  const b = await spend(m.id, 1000, 1);
  const saved = async (id: number, cents: number) => {
    await ctx.sql`ALTER TABLE consumptions DISABLE TRIGGER USER`;
    await ctx.sql`UPDATE consumptions SET discount_saved = ${cents} WHERE id = ${id}`;
    await ctx.sql`ALTER TABLE consumptions ENABLE TRIGGER USER`;
  };
  await saved(a.id, 601); // 落在第二笔的 601 × 2000 ÷ 12000 = 100
  await saved(b.id, 900);
  expect((await preview(m.id)).plan).toMatchObject({ out: 6000, converted: 1000, clawback: 1000 });
  await undo(b.id);
  expect((await preview(m.id)).plan).toMatchObject({ out: 7900, converted: 100, clawback: 100 });
  expect((await preview(m.id, 'latest', '门店搬迁')).plan).toMatchObject({ out: 8000, converted: 0, clawback: 0 });
  await policy({ clawbackDays: 2 });
  expect((await preview(m.id)).plan).toMatchObject({ out: 8000, clawback: 0 });
  await policy({ clawbackDays: 10 });
  const to = await createMember(ctx, '折扣目标');
  await mergeMember(deps, m.id, { clientKey: randomUUID(), targetId: to.id, reason: '同一个人', expectedPrincipal: 8000, expectedBonus: 0 }, { actor: owner });
  expect((await preview(to.id)).plan).toMatchObject({ out: 7900, converted: 100, clawback: 100 });
  const r = await refund(to.id);
  expect([r.principal, r.converted, r.clawback]).toEqual([7900, 100, 100]);
  expect(lotRefundGap(r.lots!.at(-1)!, refundBonusDeducted(r))).toEqual({ bonusKept: 0, clawback: 100 });
  await assertSound();
});

test('合并搬来的按原充值单退：收款方式、单号都是原来那笔', async () => {
  const a = await createMember(ctx, '原主');
  const b = await createMember(ctx, '并入');
  const rc = await topUp(a.id, 10_000, 500, { days: 2, method: 'wechat' });
  await topUp(b.id, 2000, 0, { days: 1 });
  await mergeMember(deps, a.id, { clientKey: randomUUID(), targetId: b.id, reason: '同一个人', expectedPrincipal: 10_000, expectedBonus: 500 }, { actor: owner });
  const p = await preview(b.id, 'all');
  expect(p.plan.lines.map((l) => [l.source, l.id, l.method, l.amount, l.rechargedOn])).toEqual([
    ['recharge', rc.id, 'wechat', 10_000, rc.businessDate],
    ['recharge', p.plan.lines[1]!.id, 'cash', 2000, p.plan.lines[1]!.date],
  ]);
  expect(p.plan.lots[0]!.rechargeId).toBe(rc.id);
  const r = await refund(b.id, 'all');
  // 退款单打印用的逐笔明细：写原来那笔的单号
  expect(r.lots!.map((l) => [l.docNo, l.paid, l.spent, l.out, l.bonusVoid])).toEqual([[rc.docNo, 10_000, 0, 10_000, 500], [r.lots![1]!.docNo, 2000, 0, 2000, 0]]); // prettier-ignore
  const [line] = await ctx.sql<{ n: number }[]>`SELECT sum(amount)::int AS n FROM member_refund_lines WHERE recharge_id = ${rc.id}`;
  expect(line!.n).toBe(10_000);
  await assertSound();
});

test('合并以后再退：原来那笔充值的可开发票金额照样减，开着的发票照样查得到', async () => {
  const a = await createMember(ctx, '开票原主');
  const b = await createMember(ctx, '开票并入');
  const rc = await topUp(a.id, 10_000, 0, { days: 2 });
  const asked = await api(ctx.app, ctx.owner, 'POST', '/api/invoice-requests', {
    clientKey: randomUUID(),
    sourceType: 'recharge',
    sourceId: rc.id,
    amountCents: 10_000,
    titleType: 'personal',
    title: '王先生',
  });
  expect(asked.status, JSON.stringify(asked.body)).toBe(201);
  const issued = await api(ctx.app, ctx.owner, 'POST', `/api/erp/sales-invoices/${asked.body.request.id}/issue`, { version: 1, invoiceNo: '26440000000000000901', invoiceDate: today });
  expect(issued.status, JSON.stringify(issued.body)).toBe(200);
  await mergeMember(deps, a.id, { clientKey: randomUUID(), targetId: b.id, reason: '同一个人', expectedPrincipal: 10_000, expectedBonus: 0 }, { actor: owner });
  await spend(b.id, 3000);
  const p = await preview(b.id);
  const ids = p.plan.lots.flatMap((l) => (l.rechargeId === null ? [] : [l.rechargeId]));
  expect(ids).toEqual([rc.id]);
  expect(await activeRechargeInvoices(ctx.sql, ids)).toHaveLength(1);
  expect((await sourceInfo(ctx.sql, 'recharge', rc.id)).invoiceableCents).toBe(10_000);
  // 合并以前那笔充值开着发票：默认暂缓，当场授权退不了；设置选「只提醒」才能当场退（CZT6）
  expect(p.needs.map((n) => n.kind)).toEqual(['invoice']);
  expect((await post(b.id, await bodyOf(p, b.id))).body.error?.code).toBe('REFUND_NEEDS_APPROVAL');
  await policy({ invoice: 'warn' });
  await refund(b.id);
  expect((await sourceInfo(ctx.sql, 'recharge', rc.id)).invoiceableCents).toBe(3000);
  await assertSound();
});

test('只退本店充的：别的店充的列出来', async () => {
  const [two] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) SELECT 'S2', '二店', entity_id FROM stores WHERE id = 1 RETURNING id`;
  const m = await createMember(ctx, '两家店');
  await topUp(m.id, 1000, 0, { days: 2 });
  await runInStore(two!.id, () => topUp(m.id, 3000, 0, { days: 1 }));
  const p = await preview(m.id);
  expect([p.plan.out, p.plan.elsewhere.map((e) => [e.storeName, e.amount])]).toEqual([1000, [['二店', 3000]]]);
  await refund(m.id, 'all');
  expect((await preview(m.id, 'all')).plan.blocked).toContain('二店');
  await assertSound();
});

test('退款前先拦住：没结账的手牌；正在审批的；这张申请锁住的照常算、只算锁住的', async () => {
  const m = await createMember(ctx, '拦住');
  await topUp(m.id, 1000, 0, { days: 2 });
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 2, width: 3, zone: 'male' })).status).toBe(200);
  const inn = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'R001', zone: 'male', memberId: m.id }] });
  expect(inn.status, JSON.stringify(inn.body)).toBe(201);
  expect((await preview(m.id)).plan.blocked).toContain('R001');

  const n = await createMember(ctx, '审批中');
  await topUp(n.id, 5000, 0, { days: 1 });
  const at = new Date();
  const [lot] = (await preview(n.id)).plan.lots;
  const requestId = await refundRequestFor(ctx, n.id);
  await ctx.sql.begin(async (tx) => {
    await lockMember(tx, n.id);
    await holdLots(tx, [lot!.lotId], requestId);
  });
  await topUp(n.id, 7000);
  expect((await preview(n.id)).plan.blocked).toContain('正在审批');
  const mine = await planLotRefund(ctx.sql, deps, n.id, { mode: 'latest', reasonName: '个人原因' }, { at, requestId });
  expect([mine.blocked, mine.out]).toEqual([null, 5000]);
  // 审批通过后走公司转账：每行记「其他」与流水号，不记班次；照提交时的设置算
  const id = await ctx.sql.begin((tx) =>
    createLotRefundTx(tx, deps, {
      memberId: n.id,
      input: { mode: 'latest', reasonName: '个人原因', note: '客人要求', expectedOut: 5000, clientKey: randomUUID(), requestHash: 'x', transfer: { ref: 'BANK-1' } },
      approval: { approverId: ctx.ownerId, approverName: '店主' },
      requestId,
      policy: DEFAULT_LOT_REFUND_POLICY,
      shiftId: null,
      ctx: { actor: owner },
      at: new Date(),
    }),
  );
  await ctx.sql.begin((tx) => releaseLots(tx, requestId));
  const [row] = await ctx.sql<
    { method: string; ref: string; reason: string }[]
  >`SELECT l.method, l.ref, r.reason FROM member_refund_lines l JOIN member_refunds r ON r.id = l.refund_id WHERE r.id = ${id}`;
  expect(row).toEqual({ method: 'other', ref: 'BANK-1', reason: '个人原因：客人要求' });
  expect(await total(n.id)).toBe(7000);
  await assertSound();
});

test('随充值送的、没用的券一起作废；设置保留的不动', async () => {
  const tpl = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', { clientKey: randomUUID(), name: '送的券', kind: 'cash', faceValue: 1000, validity: 'days', validDays: 30 });
  expect(tpl.status, JSON.stringify(tpl.body)).toBe(200);
  const plans = await api(ctx.app, ctx.owner, 'POST', '/api/plans', { name: '送券套餐', payAmount: 1000, bonusAmount: 0, bonusValidDays: null });
  const planId = plans.body.plans.find((x: { name: string }) => x.name === '送券套餐').id;
  const rule = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { clientKey: randomUUID(), kind: 'recharge', planId, templateId: tpl.body.id, quantity: 2 });
  expect(rule.status, JSON.stringify(rule.body)).toBe(200);
  const m = await createMember(ctx, '送券');
  await recharge(
    deps,
    { idempotencyKey: randomUUID(), memberId: m.id, planId, paidAmount: 1000, bonusAmount: 0, bonusMode: 'custom', paymentMethod: 'cash', paymentConfirmed: true },
    { actor: owner },
  );
  await policy({ coupons: 'keep' });
  expect((await preview(m.id)).plan.coupons).toBe(0);
  await policy({});
  expect((await preview(m.id)).plan.coupons).toBe(2);
  await refund(m.id);
  const rows = await ctx.sql<{ status: string; kind: string }[]>`
    SELECT c.status, (SELECT kind FROM coupon_events e WHERE e.coupon_id = c.id ORDER BY id DESC LIMIT 1) AS kind FROM coupons c WHERE c.member_id = ${m.id}`;
  expect(rows.map((r) => [r.status, r.kind])).toEqual([['voided', 'void'], ['voided', 'void']]); // prettier-ignore
});

test('日结、对账导出、营销成本都带上转收入', async () => {
  await setRule(ctx, 'bonus_first');
  const cost = async () => (await api(ctx.app, ctx.owner, 'GET', `/api/marketing-cost?from=${today}&to=${today}`)).body as { total: number; bonus: { consumed: number; settled?: number } };
  const day = async () => (await computeSettlement(ctx.sql, today, today)).memberRefund;
  const m = await createMember(ctx, '转收入');
  await topUp(m.id, 10_000, 1000);
  await spend(m.id, 1500);
  const [c0, d0] = [await cost(), await day()];
  await refund(m.id);
  const [c1, d1] = [await cost(), await day()];
  expect((d1.converted ?? 0) - (d0.converted ?? 0)).toBe(1000);
  expect(d1.principal - d0.principal).toBe(8500);
  // 花掉的赠金从退款里扣了，不再算成本
  expect([c1.bonus.consumed - c0.bonus.consumed, c1.total - c0.total]).toEqual([-1000, -1000]);
  const csv = await ctx.app.inject({ method: 'GET', url: `/api/settlements/${today}/export`, headers: { cookie: ctx.owner } });
  expect(csv.body).toContain('退款结清转收入');
  await assertSound();
});

test('同一编号重提拿回原来那张；页面看到的与此刻不一致拒绝；同时扣款与退款只会成一种', async () => {
  const m = await createMember(ctx, '重提');
  await topUp(m.id, 10_000);
  const body = await bodyOf(await preview(m.id), m.id);
  await spend(m.id, 100);
  expect((await post(m.id, body)).body.error?.code).toBe('REFUND_PLAN_CHANGED');
  const now = await bodyOf(await preview(m.id), m.id);
  const twice = await Promise.all([post(m.id, now), post(m.id, now)]);
  expect(twice.map((r) => r.status)).toEqual([200, 200]);
  expect(new Set(twice.map((r) => r.body.refund.id)).size).toBe(1);
  expect((await post(m.id, { ...now, note: '换了内容' })).body.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  for (let i = 0; i < 6; i++) {
    const x = await createMember(ctx, '同时');
    await topUp(x.id, 10_000, 500);
    const b = await bodyOf(await preview(x.id), x.id);
    const [r, c] = await Promise.allSettled([post(x.id, b), spend(x.id, 300)]);
    const refunded = r.status === 'fulfilled' && r.value.status === 200;
    expect(refunded).toBe(c.status === 'rejected');
    expect(await total(x.id)).toBe(refunded ? 0 : 10_200);
  }
  await assertSound();
});

test('随机一串业务把退款也放进去：退的 = 充的 − 花的，余额 = 各批之和，当天日结每一步都平', async () => {
  let seed = 20261226;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  /** 另记一份账，只看每笔充了多少、花了多少，不管本金赠金怎么拆 */
  interface Batch { id: number; at: string; paid: number; spent: number; left: number; refunded: boolean } // prettier-ignore
  const count = { latest: 0, all: 0, store: 0, merge: 0, expire: 0, undo: 0 };
  for (let round = 0; round < 5; round++) {
    const m = await createMember(ctx, `随机退款 ${round}`);
    let book: Batch[] = [];
    const bills: { id: number; takes: [Batch, number][] }[] = [];
    const add = async (memberId: number, to: Batch[], days = 0) => {
      const [paid, bonus] = [1000 + rnd(50_000), rnd(8000)];
      const r = await topUp(memberId, paid, bonus, { days });
      to.push({ id: r.id, at: new Date(r.createdAt).toISOString(), paid, spent: 0, left: paid + bonus, refunded: false });
      to.sort((x, y) => (x.at < y.at ? -1 : 1));
    };
    const take = (from: Batch[], amount: number) => {
      const takes: [Batch, number][] = [];
      for (const b of from) {
        const n = Math.min(amount, b.left);
        if (n === 0) continue;
        b.left -= n;
        b.spent += n;
        amount -= n;
        takes.push([b, n]);
      }
      return takes;
    };
    await add(m.id, book);
    for (let i = 0; i < 26; i++) {
      const sum = book.reduce((s, b) => s + b.left, 0);
      const op = rnd(12);
      if (sum === 0 || op < 2) await add(m.id, book);
      else if (op < 5) {
        const n = 1 + rnd(Math.ceil(sum / 2));
        const c = await spend(m.id, n);
        bills.push({ id: c.id, takes: take(book, n) });
      } else if (op === 5 && bills.length) {
        const b = bills.splice(rnd(bills.length), 1)[0]!;
        if (b.takes.some(([x]) => x.refunded)) await expect(undo(b.id)).rejects.toMatchObject({ code: 'LOT_REFUNDED' });
        else {
          await undo(b.id);
          for (const [x, n] of b.takes) Object.assign(x, { left: x.left + n, spent: x.spent - n });
          count.undo += 1;
        }
      } else if (op === 6) await setRule(ctx, DEDUCTION_RULES[rnd(3)]!);
      else if (op === 7) {
        // 某一笔没用完的赠金到期：不算花掉的，只是没了
        const b = book[rnd(book.length)]!;
        const [lot] = await ctx.sql<{ id: number; remaining: number }[]>`SELECT id, remaining FROM bonus_lots WHERE member_id = ${m.id} AND remaining > 0 AND wallet_lot_id IN (
          WITH RECURSIVE d AS (SELECT id FROM wallet_lots WHERE recharge_id = ${b.id} UNION ALL SELECT w.id FROM wallet_lots w JOIN d ON w.origin_lot_id = d.id) SELECT id FROM d)`;
        if (lot) {
          await ctx.sql`ALTER TABLE bonus_lots DISABLE TRIGGER bonus_lots_guard`;
          await ctx.sql`UPDATE bonus_lots SET expires_at = now() - interval '1 second' WHERE id = ${lot.id}`;
          await ctx.sql`ALTER TABLE bonus_lots ENABLE TRIGGER bonus_lots_guard`;
          await expireMemberBonus(deps, m.id);
          b.left -= lot.remaining;
          count.expire += 1;
        }
      } else if (op === 8) {
        // 并进来一位：带着花过的一笔
        const from = await createMember(ctx, '被并');
        const own: Batch[] = [];
        await add(from.id, own, 2 + rnd(5));
        const n = 1 + rnd(own[0]!.left);
        await spend(from.id, n, 1);
        take(own, n);
        const b = await balanceOf(ctx, from.id);
        await mergeMember(deps, from.id, { clientKey: randomUUID(), targetId: m.id, reason: '同一个人', expectedPrincipal: b.principal, expectedBonus: b.bonus }, { actor: owner });
        book = [...book, ...own.filter((x) => x.left > 0)].sort((x, y) => (x.at < y.at ? -1 : 1));
        count.merge += 1;
      } else {
        const mode = rnd(2) ? 'latest' : 'all';
        const store = rnd(3) === 0;
        const p = await preview(m.id, mode, store ? '门店停业' : '搬家');
        const due = book.map((b) => [b, b.refunded ? 0 : Math.max(0, b.paid - b.spent)] as const).filter(([, n]) => n > 0);
        // 客人原因：每一笔退的 = 充的 − 花的。门店原因：花掉的赠金不扣，退的是剩下的本金，不会比客人原因少
        if (!store) expect(p.plan.lots.map((l) => [l.rechargeId, l.out])).toEqual((mode === 'latest' ? due.slice(-1) : due).map(([b, n]) => [b.id, n]));
        for (const l of p.plan.lots) {
          expect(l.out + l.converted).toBe(l.principalLeft);
          const mine = book.find((b) => b.id === l.rechargeId)!;
          expect([l.paid, l.spent]).toEqual([mine.paid, mine.spent]);
          if (store) expect([l.converted, l.out >= mine.paid - mine.spent]).toEqual([0, true]);
        }
        if (!p.plan.lots.length) continue;
        const r = await refund(m.id, mode, p.plan.reasonName);
        expect([r.principal, r.converted, r.bonus]).toEqual([p.plan.out, p.plan.converted, p.plan.bonusVoid]);
        for (const l of p.plan.lots) Object.assign(book.find((b) => b.id === l.rechargeId)!, { left: 0, refunded: true });
        count[mode] += 1;
        if (store) count.store += 1;
      }
      expect(await total(m.id), `第 ${round} 轮第 ${i} 步`).toBe(book.reduce((s, b) => s + b.left, 0));
      await assertSound();
    }
  }
  // 每种情形都真的走到过
  for (const [k, n] of Object.entries(count)) expect(n, k).toBeGreaterThan(0);
}, 120_000);

it('挑哪几批、退多少（纯函数）：客人原因与门店原因，保留与作废', () => {
  const lots = [
    { lotId: 1, principalLeft: 100, bonusUsed: 30, bonusLeft: 5, clawback: 20 },
    { lotId: 2, principalLeft: 50, bonusUsed: 60, bonusLeft: 9, clawback: 0 },
  ];
  const p = DEFAULT_LOT_REFUND_POLICY;
  expect(lotRefundAmounts(lots, 'latest', 'customer', p)).toEqual([{ lotId: 1, out: 50, converted: 50, clawback: 20, bonusVoid: 5 }]);
  expect(lotRefundAmounts(lots, 'all', 'store', { ...p, bonusLeft: { customer: 'void', store: 'keep' } })).toEqual([
    { lotId: 1, out: 100, converted: 0, clawback: 0, bonusVoid: 0 },
    { lotId: 2, out: 50, converted: 0, clawback: 0, bonusVoid: 0 },
  ]);
});

it('退的钱怎么算那句与逐笔差额：两种原因 × 有没有扣回折扣，都能把充、花、退对平', () => {
  const lot = { lotId: 1, principalLeft: 7000, bonusUsed: 500, bonusLeft: 0, clawback: 200 };
  for (const [kind, deduct, clawback, text] of [
    ['customer', true, 0, '退的钱 = 充的钱 − 花在这笔上的钱'],
    ['customer', true, 200, '退的钱 = 充的钱 − 花在这笔上的钱 − 扣回已享受的折扣'],
    ['customer', false, 200, '退的钱 = 这笔还剩的本金 − 扣回已享受的折扣。客人原因，花掉的赠金不扣'],
    ['store', false, 0, '退的钱 = 这笔还剩的本金。门店原因，花掉的赠金不扣'],
    ['store', true, 0, '退的钱 = 充的钱 − 花在这笔上的钱'],
  ] as const) {
    const how = deduct ? 'deduct' : 'ignore';
    const [a] = lotRefundAmounts([{ ...lot, clawback }], 'latest', kind, { ...DEFAULT_LOT_REFUND_POLICY, bonusUsed: { customer: how, store: how } });
    expect(lotRefundFormula({ bonusDeducted: deduct, reasonKind: kind, clawback: a!.clawback })).toBe(text);
    const row = { paid: 10_000, spent: 3500, out: a!.out, converted: a!.converted };
    const gap = lotRefundGap(row, refundBonusDeducted(a!));
    expect(gap).toEqual({ bonusKept: deduct ? 0 : 500, clawback });
    expect(row.paid - row.spent + gap.bonusKept - gap.clawback).toBe(row.out);
  }
});

// 放在最后：这里手改过流水，后面不再核对日结
test('分批前算不到哪一笔的余额：全部结清时也退给客人', async () => {
  const m = await createMember(ctx, '更早');
  await setting('wallet_lots_from', null);
  await topUp(m.id, 1000, 0, { days: 1 });
  // 模拟更早的系统留下的余额：流水有、没有对应的充值单
  await ctx.sql`UPDATE members SET principal_balance = 1700 WHERE id = ${m.id}`;
  await ctx.sql`ALTER TABLE ledger_entries DISABLE TRIGGER USER`;
  await ctx.sql`UPDATE ledger_entries SET principal_delta = 1700, principal_after = 1700 WHERE member_id = ${m.id}`;
  await setting('wallet_lots_from', '2020-01-01');
  const p = await preview(m.id, 'all');
  expect(p.plan.lines.map((l) => [l.source, l.method, l.amount])).toEqual([['carry', null, 700], ['recharge', 'cash', 1000]]); // prettier-ignore
  await spend(m.id, 1); // 当场分好批，编号换成真的
  // 没有原收款方式：不能当场授权退，走申请、公司转账（CZT41）
  const now = await preview(m.id, 'all');
  expect(now.needs.map((n) => n.kind)).toEqual(['route']);
  expect((await post(m.id, await bodyOf(now, m.id))).body.error?.code).toBe('REFUND_NEEDS_APPROVAL');
  const id = await ctx.sql.begin((tx) =>
    createLotRefundTx(tx, deps, {
      memberId: m.id,
      input: { mode: 'all', reasonName: '个人原因', note: '', expectedOut: now.plan.out, clientKey: randomUUID(), requestHash: 'x', transfer: { ref: 'BK-CARRY-1' } },
      approval: { approverId: ctx.ownerId, approverName: '测试店主' },
      requestId: null,
      shiftId: null,
      ctx: { actor: owner },
      at: new Date(),
    }),
  );
  const r = await getMemberRefund(ctx.sql, id);
  expect(r.lines.map((l) => [l.source, l.docNo, l.amount])).toEqual([['carry', '更早的余额', 699], ['recharge', r.lines[1]!.docNo, 1000]]); // prettier-ignore
  await ctx.sql`ALTER TABLE ledger_entries ENABLE TRIGGER USER`;
});
