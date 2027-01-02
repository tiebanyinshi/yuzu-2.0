// 登记在账单上、还没结账的团购券（8.3.34），不能再从别处核掉（docs/CASHIER_V8326.md 第 21 节）。这份拦的是：
//   · 平台核销补录又登记一遍、「已验券没结账」里转补录、撤销核销，三处原来都不看账单上的登记，做成以后那张手牌就结不了账；
//   · 提示要写明登记在哪张手牌、先去撤掉。
// 对照：撤掉登记以后三处都照常能做；没登记过的券码、别的平台同号的券码照常补录。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { PlatformRedemption } from '../src/shared/platform';
import type { VerificationView, VoucherPreview } from '../src/shared/integrations';
import { addItem, cash, chargeVisit, checkinTag, checkoutPreview, postCheckout } from './desk-kit';
import { api, ok, setup, type TestContext } from './helpers';

let ctx: TestContext;
let massage: number;
const stamp = String(Date.now()).slice(-8);
const PRICE = 30_000;
const FACE = 9_900;

beforeAll(async () => {
  ctx = await setup();
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 9, width: 3, zone: 'male' }));
  await ok(api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 }));
  massage = await addItem(ctx, { name: '推背', category: 'SPA', price: PRICE });
}, 60_000);
afterAll(async () => ctx?.close());

/** 开一张牌、点一份推背 */
const enter = async (tag: string) => {
  const { id } = await checkinTag(ctx, tag);
  await chargeVisit(ctx, id, [{ itemId: massage, quantity: 1 }], PRICE);
  return id;
};
/** 在账单上登记一张团购券，返回登记编号 */
const hold = async (visitId: number, code: string, verificationId?: number) => {
  await ok(api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/group-buys`, { clientKey: randomUUID(), platform: 'meituan', dealName: '代金券', code, faceCents: FACE, verificationId }));
  const [row] = await ctx.sql<{ id: number }[]>`SELECT id FROM visit_group_buys WHERE code = ${code} AND status = 'active'`;
  return Number(row!.id);
};
const removeHold = (id: number) => ok(api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/group-buys/${id}/remove`, { clientKey: randomUUID(), reason: '登错了牌' }));
/** 照收银台的样子把登记着的券一起结掉 */
const settle = async (visitId: number, code: string, holdId: number, verificationId?: number) => {
  const { totalAmount } = await checkoutPreview<CheckoutPreview>(ctx, [visitId]);
  return postCheckout(ctx, [visitId], totalAmount, [{ method: 'coupon', platform: 'meituan', code, dealName: '代金券', amount: FACE, holdId, verificationId }, ...cash(totalAmount - FACE)]);
};
const redeem = (code: string, extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.owner, 'POST', '/api/platform/redemptions', {
    clientKey: randomUUID(),
    platform: 'meituan',
    code,
    dealName: '代金券',
    faceValue: FACE,
    redeemedAt: new Date(Date.now() - 60_000).toISOString(),
    ...extra,
  });
const verify = async (code: string) => {
  const p = await ok<VoucherPreview>(api(ctx.app, ctx.clerk, 'POST', '/api/platform/verify/prepare', { platform: 'meituan', code }));
  expect(p.faceCents).toBe(FACE);
  return ok<VerificationView>(api(ctx.app, ctx.clerk, 'POST', '/api/platform/verify', { clientKey: randomUUID(), platform: 'meituan', code, expectedFaceCents: FACE }), 201);
};
const statusOf = async (id: number) => (await ctx.sql<{ status: string; asked: boolean }[]>`SELECT status, cancelled_by IS NOT NULL AS asked FROM platform_verifications WHERE id = ${id}`)[0];

test('登记在账单上的团购券，别处不能再核掉', async ({ step }) => {
  await step('补录：登记着的拒绝并写明手牌，那张手牌照常结账；没登记过的、别的平台同号的照常补录', async () => {
    const code = `MT${stamp}3001`;
    const visit = await enter('T001');
    const held = await hold(visit, code);
    const r = await redeem(code);
    expect.soft([r.status, r.body.error?.code]).toEqual([409, 'COUPON_HELD']);
    expect.soft(String(r.body.error?.message)).toContain('手牌 T001');
    await ok(redeem(code, { platform: 'douyin' }));
    await ok(redeem(`MT${stamp}3002`));
    const paid = await settle(visit, code, held);
    expect.soft(paid.status, JSON.stringify(paid.body)).toBe(200);
    // 结掉以后还是原来的说法：写结账单号
    if (paid.status === 200) expect((await redeem(code)).body.error).toMatchObject({ code: 'PLATFORM_CODE_USED', message: expect.stringContaining('已在前台结账时登记过') });
  });
  await step('补录：登错了牌、撤掉登记以后能补；同一个操作编号再提交还是那一笔', async () => {
    const code = `MT${stamp}3003`;
    await removeHold(await hold(await enter('T002'), code));
    const body = { clientKey: randomUUID(), redeemedAt: new Date(Date.now() - 60_000).toISOString() };
    const first = await ok<PlatformRedemption>(redeem(code, body));
    expect((await ok<PlatformRedemption>(redeem(code, body))).redemptionNo).toBe(first.redemptionNo);
  });
  await step('转补录：验过券、登记着的拒绝，验券还是「已核销」，手牌照常结账；撤掉登记以后能转', async () => {
    const [code, other] = [`MT${stamp}1001`, `MT${stamp}1002`];
    const [a, b] = [await enter('T003'), await enter('T004')];
    const [va, vb] = [await verify(code), await verify(other)];
    const [ha, hb] = [await hold(a, code, va.id), await hold(b, other, vb.id)];
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/platform/verifications/${va.id}/record`, {});
    expect.soft([r.status, r.body.error?.code]).toEqual([409, 'COUPON_HELD']);
    expect.soft(String(r.body.error?.message)).toContain('手牌 T003');
    expect.soft(await statusOf(va.id)).toEqual({ status: 'verified', asked: false });
    const paid = await settle(a, code, ha, va.id);
    expect.soft(paid.status, JSON.stringify(paid.body)).toBe(200);
    await removeHold(hb);
    expect((await ok<VerificationView>(api(ctx.app, ctx.owner, 'POST', `/api/platform/verifications/${vb.id}/record`, {}))).status).toBe('recorded');
  });
  await step('撤销核销：登记着的拒绝，不去问平台，手牌照常结账；撤掉登记以后能撤', async () => {
    const [code, other] = [`MT${stamp}1003`, `MT${stamp}1004`];
    const [a, b] = [await enter('T005'), await enter('T006')];
    const [va, vb] = [await verify(code), await verify(other)];
    const [ha, hb] = [await hold(a, code, va.id), await hold(b, other, vb.id)];
    const cancel = (id: number) => api(ctx.app, ctx.owner, 'POST', `/api/platform/verifications/${id}/cancel`, { reason: '客人不用了' });
    const r = await cancel(va.id);
    expect.soft([r.status, r.body.error?.code]).toEqual([409, 'COUPON_HELD']);
    expect.soft(String(r.body.error?.message)).toContain('手牌 T005');
    expect.soft(await statusOf(va.id)).toEqual({ status: 'verified', asked: false });
    const paid = await settle(a, code, ha, va.id);
    expect.soft(paid.status, JSON.stringify(paid.body)).toBe(200);
    await removeHold(hb);
    expect((await ok<VerificationView>(cancel(vb.id))).status).toBe('cancelled');
  });
});
