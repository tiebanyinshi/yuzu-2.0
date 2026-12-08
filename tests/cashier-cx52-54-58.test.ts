// 收银台改版第 4 批 ④b（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 9 节）服务端的几条：
//   · CX52 多扫了：结账时把多出的部分自动原路退回，小票与日报「收款中原路退回」写明（收银员搞错的不能让客人再付一次）；
//   · CX54 没入账的扫码钱只能回原来的手牌（桌）；结账的钱与充值的钱不能互挪；挪去别的手牌要值班经理当场授权，进日报。
//   模拟的付款码（tests/helpers.ts 的配置）：尾号 3333 到账但退款失败，其余直接成功。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let duty: string;
let tagNo = 0;
let seq = 0;

const enter = async () => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `Q${String(tagNo).padStart(3, '0')}`, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const total = async (visitIds: number[]) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitIds.join(',')}`)).body.totalAmount as number;
const scan = async (amountCents: number, tail = '5200', extra: Record<string, unknown> = {}) => {
  seq += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', {
    clientKey: randomUUID(),
    provider: 'wechat',
    purpose: 'checkout',
    authCode: `1345${String(Date.now() + seq).slice(-10)}${tail}`,
    amountCents,
    ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.status).toBe('paid');
  return r.body as { id: number; outTradeNo: string };
};
const checkout = (visitIds: number[], expectedTotal: number, payments: unknown[], extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds, expectedTotal, payments, ...extra });
const txOf = async (id: number) =>
  (await api(ctx.app, ctx.clerk, 'GET', `/api/pay/terminal/${id}`)).body as { refundCents: number; consumed: { id: number } | null; refunds: { status: string; amountCents: number }[] };
const openIds = async () => ((await api(ctx.app, ctx.clerk, 'GET', '/api/pay/terminal/open')).body as { id: number }[]).map((t) => t.id);

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'qduty', displayName: '值班老周', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'qduty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

describe('多扫了自动原路退回（CX52）', () => {
  it('页面带上多扫的金额、对得上才结；扫码那笔按要收的记，多出的原路退回；小票、日报写明；退款单只能退剩下的', async () => {
    const v = await enter();
    const amount = await total([v]);
    const t = await scan(amount);
    // 先扫了全款，又登记了一笔现金 5 元：多了 5 元，都在扫码那笔里
    const payments = [
      { method: 'cash', amount: 500, ref: '' },
      { method: 'wechat', amount, ref: '', payTxId: t.id },
    ];
    // 不带：照旧按「收款合计多了」拒绝
    const plain = await checkout([v], amount, payments);
    expect(plain.status).toBe(422);
    expect(plain.body.error.code).toBe('NOT_SETTLED');
    // 带的对不上（页面过时）：拒绝
    const stale = await checkout([v], amount, payments, { scanRefund: 400 });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: 'SCAN_REFUND_CHANGED', details: { over: 500 } });

    const done = await checkout([v], amount, payments, { scanRefund: 500 });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.payments).toMatchObject([
      { method: 'cash', amount: 500 },
      { method: 'wechat', amount: amount - 500 },
    ]);
    expect(done.body.overScanRefunds).toEqual([{ method: 'wechat', amount: 500, status: 'done' }]);
    const tx = await txOf(t.id);
    expect(tx).toMatchObject({ refundCents: 500, consumed: { id: done.body.id }, refunds: [{ status: 'done', amountCents: 500 }] });
    expect(await openIds()).not.toContain(t.id);

    // 日报「收款中原路退回」
    const today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
    const report = (await api(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${today}`)).body as {
      groups: { kind: string; items: { docNo: string; amount: number; description: string }[] }[];
    };
    const back = report.groups.find((g) => g.kind === 'pay_refund_back')!.items.find((x) => x.docNo === t.outTradeNo)!;
    expect(back.amount).toBe(500);
    expect(back.description).toContain('结账多扫');
    expect(back.description).toContain(done.body.checkoutNo);

    // 退款单：扫码那笔只剩要收的那部分能原路退
    const opts = (await api(ctx.app, duty, 'GET', `/api/frontdesk/checkouts/${done.body.id}/refund-options`)).body;
    expect(opts.terminal).toEqual([{ method: 'wechat', refundable: amount - 500 }]);
  });

  it('一笔扫码整笔都多了：不记收款、整笔退回，照样算这张单用掉的（不再出现在待处理里）；多出的不是扫码收的不能自动退', async () => {
    const v = await enter();
    const amount = await total([v]);
    const a = await scan(amount);
    const b = await scan(300);
    const payments = [
      { method: 'wechat', amount, ref: '', payTxId: a.id },
      { method: 'wechat', amount: 300, ref: '', payTxId: b.id },
    ];
    const done = await checkout([v], amount, payments, { scanRefund: 300 });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.payments).toMatchObject([{ method: 'wechat', amount }]);
    expect(done.body.payments).toHaveLength(1);
    expect(done.body.overScanRefunds).toEqual([{ method: 'wechat', amount: 300, status: 'done' }]);
    expect(await txOf(b.id)).toMatchObject({ refundCents: 300, consumed: { id: done.body.id } });
    expect(await openIds()).not.toContain(b.id);

    // 多出的是现金（扫码那笔不够扣）：不能自动退
    const v2 = await enter();
    const amount2 = await total([v2]);
    const c = await scan(100);
    const bad = await checkout(
      [v2],
      amount2,
      [
        { method: 'wechat', amount: 100, ref: '', payTxId: c.id },
        { method: 'cash', amount: amount2 + 200, ref: '' },
      ],
      { scanRefund: 300 },
    );
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('NOT_SETTLED');
    expect((await txOf(c.id)).refundCents).toBe(0);
  });

  it('多扫的退款没退成：照样结账，小票写明、留在待处理；反结账以后剩下的那部分回到「没入账」，原路退回只退剩下的', async () => {
    const v = await enter();
    const amount = await total([v]);
    const t = await scan(amount, '3333');
    const done = await checkout(
      [v],
      amount,
      [
        { method: 'cash', amount: 800, ref: '' },
        { method: 'wechat', amount, ref: '', payTxId: t.id },
      ],
      { scanRefund: 800 },
    );
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.overScanRefunds).toEqual([{ method: 'wechat', amount: 800, status: 'failed' }]);
    expect(await openIds()).toContain(t.id);

    const voided = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${done.body.id}/void`, { clientKey: randomUUID(), reason: '结错了账', expectedTotal: amount });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    expect(await txOf(t.id)).toMatchObject({ consumed: null, refundCents: 800 });
    // 交班前要处理的：剩下的那部分算没入账
    const [gate] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pay_transactions WHERE id = ${t.id} AND status = 'paid' AND consumed_kind IS NULL AND refund_cents < amount_cents`;
    expect(gate!.n).toBe(1);
    // 剩下的不能再挂到结账上
    const again = await checkout([v], amount, [{ method: 'wechat', amount, ref: '', payTxId: t.id }]);
    expect(again.body.error.code).toBe('PAY_TX_REFUNDED');
    // 原路退回：只退剩下的
    const back = await api(ctx.app, duty, 'POST', `/api/pay/terminal/${t.id}/refund`, { clientKey: randomUUID(), reason: '反结账后退给客人' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.refundCents).toBe(amount);
    expect(back.body.refunds.map((r: { amountCents: number }) => r.amountCents)).toEqual([800, amount - 800]);
  });
});

describe('没入账的扫码钱只回原来的手牌（CX54）', () => {
  const authorize = (scope: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'qduty', password: PASSWORD, purpose: 'pay_tx_reuse', scope });

  it('扫码记下为哪张手牌收的；结别的手牌要值班经理授权，授权要对得上这一笔与这几张，用过一次作废；进日报', async () => {
    const a = await enter();
    const b = await enter();
    const amount = await total([b]);
    const t = await scan(amount, '5400', { visitIds: [a] });
    const view = (await api(ctx.app, ctx.clerk, 'GET', `/api/pay/terminal/${t.id}`)).body;
    expect(view.scope).toMatchObject({ visitIds: [a], tagCodes: [expect.stringMatching(/^Q/)] });
    const tagA = view.scope.tagCodes[0] as string;

    const pays = [{ method: 'wechat', amount, ref: '', payTxId: t.id }];
    const no = await checkout([b], amount, pays);
    expect(no.status).toBe(409);
    expect(no.body.error).toMatchObject({ code: 'PAY_TX_OTHER_TAG', message: expect.stringContaining(tagA) });

    // 为自己这一张收的不用授权
    expect((await authorize({ txId: t.id, visitIds: [a], reason: '本来就是这张' })).body.error.code).toBe('GRANT_NOT_NEEDED');
    const g = await authorize({ txId: t.id, visitIds: [b], reason: '扫错了牌' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    // 授权的是别的手牌：对不上
    const c = await enter();
    const wrong = await checkout([c], await total([c]), [{ method: 'wechat', amount, ref: '', payTxId: t.id, reuseGrantId: g.body.grantId }]);
    expect(wrong.body.error.code).toBe('GRANT_SCOPE');
    const ok = await checkout([b], amount, [{ ...pays[0], reuseGrantId: g.body.grantId }]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await txOf(t.id)).consumed).toMatchObject({ id: ok.body.id });

    const today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
    const report = (await api(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${today}`)).body as {
      groups: { kind: string; items: { docNo: string; amount: number; description: string }[] }[];
    };
    const item = report.groups.find((x) => x.kind === 'pay_tx_reuse')!.items.find((x) => x.docNo === t.outTradeNo)!;
    expect(item.amount).toBe(amount);
    expect(item.description).toContain(tagA);
    expect(item.description).toContain('扫错了牌');
    expect(item.description).toContain('值班老周');

    // 为自己这张收的照常结
    const own = await scan(await total([a]), '5401', { visitIds: [a] });
    const mine = await checkout([a], await total([a]), [{ method: 'wechat', amount: await total([a]), ref: '', payTxId: own.id }]);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    // 结过账的手牌不能再为它扫码
    seq += 1;
    const closed = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', {
      clientKey: randomUUID(),
      provider: 'wechat',
      purpose: 'checkout',
      authCode: `1345${String(Date.now() + seq).slice(-10)}5402`,
      amountCents: 100,
      visitIds: [a],
    });
    expect(closed.body.error.code).toBe('VISIT_CLOSED');
  });

  it('结账收的与充值收的不能互挪（授权也不行）', async () => {
    const m = await createMember(ctx, '挪用测试');
    const v = await enter();
    const amount = await total([v]);
    const r = await scan(amount, '5410', { purpose: 'recharge' });
    const asCheckout = await checkout([v], amount, [{ method: 'wechat', amount, ref: '', payTxId: r.id }]);
    expect(asCheckout.body.error.code).toBe('PAY_TX_PURPOSE');
    expect((await authorize({ txId: r.id, visitIds: [v], reason: '想挪来结账' })).body.error.code).toBe('PAY_TX_PURPOSE');

    const k = await scan(50_000, '5411', { visitIds: [v] });
    const asRecharge = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 50_000, 0, { payTxId: k.id }));
    expect(asRecharge.body.error.code).toBe('PAY_TX_PURPOSE');
    // 充值扫的照常充值
    const ok = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, amount, 0, { payTxId: r.id }));
    expect(ok.status, JSON.stringify(ok.body)).toBeLessThan(300);
  });
});

describe('几张手牌一起付的预付按张拆开（CX58）', () => {
  const split = (body: Record<string, unknown>) =>
    api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/deposits/split', { clientKey: randomUUID(), method: 'cash', reason: '预付当前消费', ref: '', kind: 'current_bill_prepay', ...body });
  const held = async (visitId: number) =>
    ctx.sql<{ amount: number; kind: string; shiftId: number | null }[]>`SELECT amount, kind, shift_id FROM tag_deposits WHERE visit_id = ${visitId} AND status = 'held' ORDER BY id`;

  it('一起记在各张手牌上（同一个事务、同一个操作编号）；重提不重复；储值不行；有一张不在店整笔不记', async () => {
    const a = await enter();
    const b = await enter();
    const key = randomUUID();
    const body = {
      clientKey: key,
      items: [
        { visitId: a, amount: 12_000 },
        { visitId: b, amount: 8_000 },
      ],
    };
    const r = await split(body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.id).toBe(a);
    expect((await held(a)).map((d) => [Number(d.amount), d.kind])).toEqual([[12_000, 'current_bill_prepay']]);
    expect((await held(b)).map((d) => [Number(d.amount), d.kind])).toEqual([[8_000, 'current_bill_prepay']]);
    // 原样重提：同一次，不再记
    expect((await split(body)).status).toBe(200);
    expect(await held(a)).toHaveLength(1);
    expect(await held(b)).toHaveLength(1);
    // 同一个编号、不同的拆法：拒绝
    expect(
      (
        await split({
          ...body,
          items: [
            { visitId: a, amount: 10_000 },
            { visitId: b, amount: 10_000 },
          ],
        })
      ).body.error.code,
    ).toBe('IDEMPOTENCY_CONFLICT');

    expect(
      (
        await split({
          method: 'wallet',
          items: [
            { visitId: a, amount: 100 },
            { visitId: b, amount: 100 },
          ],
        })
      ).status,
    ).toBe(400);
    expect((await split({ items: [{ visitId: a, amount: 100 }] })).status).toBe(400);
    expect(
      (
        await split({
          items: [
            { visitId: a, amount: 100 },
            { visitId: a, amount: 100 },
          ],
        })
      ).status,
    ).toBe(400);

    // 有一张已经结了：整笔不记
    const c = await enter();
    const cAmount = await total([c]);
    expect((await checkout([c], cAmount, [{ method: 'cash', amount: cAmount, ref: '' }])).status).toBe(200);
    const bad = await split({
      items: [
        { visitId: a, amount: 300 },
        { visitId: c, amount: 300 },
      ],
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(await held(a)).toHaveLength(1);

    // 结账时各张抵各自的
    const bAmount = await total([b]);
    const pre = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${b}/prepay-quote`)).body;
    expect(pre.heldPrepayCents).toBe(8_000);
    expect(bAmount).toBeGreaterThan(0);
  });
});
