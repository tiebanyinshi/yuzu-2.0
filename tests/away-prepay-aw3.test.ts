// 外出改版第一版（店主 2026-12-13 AW2–AW7，docs/PENDING_DECISIONS.md「外出改版」、docs/CASHIER_REVAMP.md 第 16 节，迁移 956）：
// 收银台按 F2 锁勾上的一张或几张，收预付走结账的收款区（「收钱方式跟收银一样就行」AW3）——
//   · 一张也走「一起外出」的接口；payments 是收款区收的几笔（现金、微信、支付宝、银行卡，扫码的带交易），合计正好等于各张此刻应收；
//   · 锁里重算各张应收，对不上回 PREPAY_CHANGED，什么都不记；扫码的记成被这次外出用掉（consumed_kind = away_lock），别的手牌扫的、
//     用过的、金额对不上的都拒绝；
//   · 几笔按张拆成各张自己的「预付当前消费」（与团员一起离场同一个拆法），外出清单、账单上显示这把锁收的合计与几种方式；
//   · 锁着期间这把锁收的几笔都不能单独退（以前只拦第一笔），解锁以后照常（退预付要授权）；结账时照押金抵扣、自动解锁；
//   · 原样重提只锁一次；同一编号换内容拒绝；两张牌同时拿同一笔扫码：一张成、一张拒绝，没有半截。
//   模拟的付款码（tests/helpers.ts 的配置）：直接成功。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { AwayList } from '../src/shared/away-lock';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { VisitDetail } from '../src/shared/frontdesk';
import type { PrepayQuote } from '../src/shared/tag-deposit';
import { cashierSensitiveAnomalies } from '../src/server/modules/settlement-sensitive';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { checkinTag, seqTag, frontdeskChecksOk, addItem, chargeVisit } from './desk-kit';

let ctx: TestContext;
let tagNo = 0;
let itemId = 0;
let seq = 0;

const enter = () => checkinTag(ctx, seqTag('F', ++tagNo));
const post = async (visitId: number) => {
  await chargeVisit(ctx, visitId, [{ itemId, quantity: 1 }], 8800);
};
const due = async (visitId: number) => (await api<PrepayQuote>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/prepay-quote`)).body.currentDueCents;
const visitOf = async (visitId: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body;
/** 收银台按 F2 收预付锁牌：照页面发的（items 是页面看到的各张应收，payments 是收款区收的几笔） */
const away = (items: { visitId: number; amount: number }[], payments: unknown[] | undefined, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/away-locks/batch', {
    clientKey: key,
    minutes: null,
    keepAt: '外出盒 3',
    items,
    ...(payments ? { payments } : {}),
  });
const scan = async (amountCents: number, visitIds: number[], provider: 'wechat' | 'alipay' = 'wechat') => {
  seq += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', {
    clientKey: randomUUID(),
    provider,
    purpose: 'checkout',
    authCode: `${provider === 'wechat' ? '1345' : '2845'}${String(Date.now() + seq).slice(-10)}5200`,
    amountCents,
    visitIds,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.status).toBe('paid');
  return r.body as { id: number };
};
const txOf = async (id: number) =>
  (await api(ctx.app, ctx.clerk, 'GET', `/api/pay/terminal/${id}`)).body as { consumed: { kind: string; id: number; docNo: string } | null; providerTradeNo: string | null };
const deposits = (visitId: number) =>
  ctx.sql<{ id: number; depositNo: string; amount: number; method: string; kind: string; ref: string; payTxId: number | null; status: string }[]>`
    SELECT id::int AS id, deposit_no, amount::int AS amount, method, kind, ref, pay_tx_id::int AS pay_tx_id, status FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const locks = (visitId: number) =>
  ctx.sql<{ releasedAt: Date | null; releaseKind: string | null; reason: string; tagDepositId: number | null }[]>`
    SELECT released_at, release_kind, reason, tag_deposit_id::int AS tag_deposit_id FROM visit_tag_locks WHERE visit_id = ${visitId} ORDER BY id`;
const checks = () => frontdeskChecksOk(ctx);

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  itemId = await addItem(ctx, { name: '外出果盘', category: '饮品', price: 8800 });
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

test('AW3 外出收预付走收款区', async ({ step }) => {
  await step('一张、现金：收齐了才锁，记一笔预付当前消费；原样重提只锁一次；同一编号换内容拒绝；日报不算「没收预付」', async () => {
    const v = await enter();
    await post(v.id);
    const d = await due(v.id);
    expect(d).toBeGreaterThanOrEqual(8800);
    const key = randomUUID();
    const r = await away([{ visitId: v.id, amount: d }], [{ method: 'cash', amount: d, ref: '' }], key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.awayLock).toMatchObject({ reason: '预付当前消费', keepAt: '外出盒 3', lockUntil: null, deposit: { amount: d, method: 'cash', methods: ['cash'] } });
    expect(await deposits(v.id)).toEqual([expect.objectContaining({ amount: d, method: 'cash', kind: 'current_bill_prepay', status: 'held' })]);
    // 原样重提：拿回原结果
    expect((await away([{ visitId: v.id, amount: d }], [{ method: 'cash', amount: d, ref: '' }], key)).status).toBe(200);
    expect(await deposits(v.id)).toHaveLength(1);
    expect(await locks(v.id)).toHaveLength(1);
    // 同一编号换内容：拒绝
    expect(code(await away([{ visitId: v.id, amount: d }], [{ method: 'bank_card', amount: d, ref: '' }], key))).toBe('IDEMPOTENCY_CONFLICT');
    // 收了预付：日报不列「外出没收预付」
    const [audit] = await ctx.sql<{ businessDate: string; detail: { deposit: unknown; batch?: unknown } }[]>`
      SELECT business_date::text AS business_date, detail FROM audit_logs WHERE action = 'tag_away_locked' AND target_id = ${String(v.id)}`;
    expect(audit!.detail.deposit).toMatchObject({ amount: d, method: 'cash', kind: 'current_bill_prepay' });
    expect(audit!.detail.batch).toBeUndefined();
    const report = await cashierSensitiveAnomalies(ctx.sql, audit!.businessDate);
    expect(report.some((x) => x.kind === 'away_no_prepay' && x.description.includes(v.tagCode))).toBe(false);
    await checks();
  });
  await step('两张、扫码加现金：一笔扫码拆给两张，扫码记成被这次外出用掉；外出清单写合计与几种方式；锁着都不能单独退，解锁后照常要授权', async () => {
    const a = await enter();
    const b = await enter();
    await post(a.id);
    await post(b.id);
    const [da, db] = [await due(a.id), await due(b.id)];
    const t = await scan(da + 1000, [a.id, b.id]);
    const cash = db - 1000;
    const r = await away(
      [
        { visitId: b.id, amount: db },
        { visitId: a.id, amount: da },
      ],
      [
        { method: 'wechat', amount: da + 1000, ref: '', payTxId: t.id },
        { method: 'cash', amount: cash, ref: '' },
      ],
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const first = Math.min(a.id, b.id);
    const [lo, hi] = a.id < b.id ? [a, b] : [b, a];
    const [dlo, dhi] = a.id < b.id ? [da, db] : [db, da];
    const tx = await txOf(t.id);
    expect(tx.consumed).toMatchObject({ kind: 'away_lock', id: first });
    expect(tx.consumed!.docNo).toBeTruthy();
    // 按来访 id 升序拆：小的那张先用扫码；大的那张用扫码剩下的，再用现金
    expect(await deposits(lo.id)).toEqual([expect.objectContaining({ amount: dlo, method: 'wechat', ref: tx.providerTradeNo, payTxId: t.id })]);
    const left = da + 1000 - dlo;
    expect((await deposits(hi.id)).map((x) => [x.amount, x.method, x.payTxId])).toEqual([
      [left, 'wechat', t.id],
      [dhi - left, 'cash', null],
    ]);
    // 锁牌记录只记第一笔，显示的是这把锁收的合计与几种方式
    const hiDeps = await deposits(hi.id);
    expect((await locks(hi.id))[0]).toMatchObject({ reason: '预付当前消费', tagDepositId: hiDeps[0]!.id });
    expect((await visitOf(hi.id)).awayLock?.deposit).toMatchObject({ amount: dhi, methods: ['wechat', 'cash'] });
    const list = (await api<AwayList>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/away-locks')).body.items.find((x) => x.visitId === hi.id)!;
    expect(list.deposit).toMatchObject({ amount: dhi, methods: ['wechat', 'cash'] });
    // 锁着：第二笔（现金）也不能单独退
    const refund = (id: number) => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${id}/refund`, { clientKey: randomUUID() });
    expect(code(await refund(hiDeps[1]!.id))).toBe('DEPOSIT_LOCKING');
    expect(code(await refund(hiDeps[0]!.id))).toBe('DEPOSIT_LOCKING');
    // 解锁以后锁不再拦：退预付照现在的规矩要值班经理授权（手牌还在店）
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${hi.id}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);
    expect(code(await refund(hiDeps[1]!.id))).toBe('GRANT_REQUIRED');
    await checks();
  });
  await step('结账时照押金抵扣、自动解锁', async () => {
    const v = await enter();
    await post(v.id);
    const d = await due(v.id);
    expect((await away([{ visitId: v.id, amount: d }], [{ method: 'bank_card', amount: d, ref: 'POS 0012' }])).status).toBe(200);
    const p = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${v.id}`)).body;
    const total = p.totalAmount - (p.lineDiscountAmount ?? 0);
    // 照收银台收款区：押着的预付带押金编号先抵（不抵的整笔退，银行卡要登记原路退的参考号，DL3）
    const [dep] = await deposits(v.id);
    const offset = Math.min(dep!.amount, total);
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [v.id],
      expectedTotal: p.totalAmount,
      expectedLineDiscount: p.lineDiscountAmount,
      payments: [
        { method: 'bank_card', amount: offset, ref: `押金 ${dep!.depositNo} 抵扣`, depositNo: dep!.depositNo },
        ...(total > offset ? [{ method: 'bank_card', amount: total - offset, ref: 'POS 0012' }] : []),
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await deposits(v.id))[0]!.status).toBe('refunded');
    expect((await locks(v.id))[0]).toMatchObject({ releaseKind: 'checkout' });
    await checks();
  });
  await step('应收变了回 PREPAY_CHANGED；对不上的扫码、合计不对、多选方式都拒绝，什么都不记、扫码没被用掉', async () => {
    const v = await enter();
    const other = await enter();
    await post(v.id);
    const d = await due(v.id);
    // 页面看到的是旧的应收（又点了一单）
    await post(v.id);
    const now = await due(v.id);
    expect(now).toBe(d + 8800);
    const stale = await away([{ visitId: v.id, amount: d }], [{ method: 'cash', amount: d, ref: '' }]);
    expect(code(stale)).toBe('PREPAY_CHANGED');
    expect((stale.body as unknown as { error: { details?: { dues?: { visitId: number; amount: number }[] } } }).error.details?.dues).toEqual([expect.objectContaining({ visitId: v.id, amount: now })]);
    // 别的手牌扫的、金额不对的扫码
    const theirs = await scan(now, [other.id]);
    expect(code(await away([{ visitId: v.id, amount: now }], [{ method: 'wechat', amount: now, ref: '', payTxId: theirs.id }]))).toBe('PAY_TX_OTHER_TAG');
    const less = await scan(now - 100, [v.id]);
    expect(code(await away([{ visitId: v.id, amount: now }], [{ method: 'wechat', amount: now, ref: '', payTxId: less.id }]))).toBe('PAY_TX_MISMATCH');
    // 合计与应收不一样、收款区收的又带了老的收款方式、都没有要收的还带收款：输入就拒绝
    expect((await away([{ visitId: v.id, amount: now }], [{ method: 'cash', amount: now - 1, ref: '' }])).status).toBe(400);
    const both = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/away-locks/batch', {
      clientKey: randomUUID(),
      minutes: null,
      keepAt: '',
      method: 'cash',
      items: [{ visitId: v.id, amount: now }],
      payments: [{ method: 'cash', amount: now, ref: '' }],
    });
    expect(both.status).toBe(400);
    expect((await away([{ visitId: v.id, amount: 0 }], [{ method: 'cash', amount: 100, ref: '' }])).status).toBe(400);
    expect(await locks(v.id)).toEqual([]);
    expect(await deposits(v.id)).toEqual([]);
    for (const t of [theirs, less]) expect((await txOf(t.id)).consumed).toBeNull();
    // 不收预付，只锁牌：一张也能
    const none = await away([{ visitId: v.id, amount: 0 }], undefined);
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    expect((await locks(v.id))[0]).toMatchObject({ reason: '外出锁牌（未收预付）', tagDepositId: null });
    await checks();
  });
  await step('扫码通道正常时手工登记的微信不收（CX74，与结账同一个开关）；现金照收', async () => {
    const v = await enter();
    await post(v.id);
    const d = await due(v.id);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { manualScanPayBlock: true })).status).toBe(200);
    try {
      expect(code(await away([{ visitId: v.id, amount: d }], [{ method: 'wechat', amount: d, ref: '4200001234567890' }]))).toBe('MANUAL_SCAN_PAY_BLOCKED');
      expect(await locks(v.id)).toEqual([]);
      expect((await away([{ visitId: v.id, amount: d }], [{ method: 'cash', amount: d, ref: '' }])).status).toBe(200);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { manualScanPayBlock: false })).status).toBe(200);
    }
  });
  await step('两张牌同时拿同一笔扫码外出：一张成、一张拒绝，拒绝的那张没锁、没记钱', async () => {
    const a = await enter();
    const b = await enter();
    await post(a.id);
    await post(b.id);
    const [da, db] = [await due(a.id), await due(b.id)];
    expect(da).toBe(db);
    const t = await scan(da, [a.id, b.id]);
    const res = await Promise.all([a, b].map((v) => away([{ visitId: v.id, amount: da }], [{ method: 'wechat', amount: da, ref: '', payTxId: t.id }])));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(code(res.find((r) => r.status === 409)!)).toBe('PAY_TX_USED');
    const won = res[0]!.status === 200 ? a : b;
    const lost = won === a ? b : a;
    expect(await locks(lost.id)).toEqual([]);
    expect(await deposits(lost.id)).toEqual([]);
    expect(await deposits(won.id)).toHaveLength(1);
    expect((await txOf(t.id)).consumed).toMatchObject({ kind: 'away_lock', id: won.id });
    await checks();
  });
});
