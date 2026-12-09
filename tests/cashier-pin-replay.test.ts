// 重点观察：储值付款已经入账以后，改了消费密码（或今天锁住了），带旧密码同一编号原样重提要查回原结果、不记输错；到期 2027-03-09；
// 来源 PR #340（验收报的 cashier-wallet-pin-rechecked-on-successful-replay，PR #334 评论 7537867220）
// 原来事务外先核对带来的密码、再按编号查回：密码改过就回 422 PAY_PIN_WRONG，还在 member_pin_failures 记一次。
// 收银结账、收押金、锁牌外出收预售三个入口各一条（桌台结账走同一个 verifyPayPinsForOp）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;
let seq = 0;

const enter = async (memberId: number) => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `R${String(tagNo).padStart(3, '0')}`, zone: 'male', memberId }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const member = async (name: string, pin: string) => {
  seq += 1;
  const m = (await api(ctx.app, ctx.owner, 'POST', '/api/members', { name, phone: `1392345${String(1000 + seq).slice(-4)}` })).body as { id: number };
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 100000))).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/members/${m.id}/pay-pin`, { clientKey: randomUUID(), pin, pinAgain: pin })).status).toBe(200);
  return m.id;
};
const changePin = async (memberId: number, oldPin: string, pin: string) =>
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/members/${memberId}/pay-pin`, { clientKey: randomUUID(), pin, pinAgain: pin, oldPin })).status).toBe(200);
const failures = async (memberId: number) => (await ctx.sql<{ n: number }[]>`SELECT coalesce(sum(failures), 0)::int AS n FROM member_pin_failures WHERE member_id = ${memberId}`)[0]!.n;
const wallet = (memberId: number, amount: number, pin?: string) => ({ method: 'wallet', memberId, amount, expectedSplit: { principal: amount, bonus: 0 }, ...(pin ? { pin } : {}) });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

describe('储值付款入账以后改了密码：同一编号带旧密码原样重提', () => {
  it('收银结账：查回原结账单，不记输错；今天锁住了也照样查回', async () => {
    const m = await member('重提结账会员', '314159');
    const v = await enter(m);
    const due = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${v}`)).body.totalAmount as number;
    const body = { clientKey: randomUUID(), visitIds: [v], expectedTotal: due, payments: [wallet(m, due, '314159')] };
    const ok = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);

    await changePin(m, '314159', '271828');
    const again = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.id).toBe(ok.body.id);
    expect(await failures(m)).toBe(0);

    // 别的编号输错 5 次锁住以后，原编号原样重提照样查回
    const other = await enter(m);
    for (let i = 0; i < 5; i++) {
      const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: [other], expectedTotal: due, payments: [wallet(m, due, '000123')] });
      expect(r.status).toBe(422);
    }
    expect(await failures(m)).toBe(5);
    const locked = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', body);
    expect(locked.status, JSON.stringify(locked.body)).toBe(200);
    expect(locked.body.id).toBe(ok.body.id);
    expect(await failures(m)).toBe(5);
    expect((await ctx.sql`SELECT id FROM checkouts WHERE id = ${ok.body.id}`).length).toBe(1);
  });

  it('收押金：查回原押金，不记输错；新编号照旧要核对', async () => {
    const m = await member('重提押金会员', '202612');
    const v = await enter(m);
    const body = { clientKey: randomUUID(), amount: 5000, method: 'wallet', reason: '外出押金', expectedSplit: { principal: 5000, bonus: 0 }, pin: '202612' };
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, body)).status).toBe(200);
    await changePin(m, '202612', '864209');
    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.deposits.filter((d: { method: string }) => d.method === 'wallet')).toHaveLength(1);
    expect(await failures(m)).toBe(0);
    // 换一个编号带旧密码：照旧核对、记一次
    const fresh = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, { ...body, clientKey: randomUUID() });
    expect(fresh.body.error.code).toBe('PAY_PIN_WRONG');
    expect(await failures(m)).toBe(1);
  });

  it('锁牌外出收预售：查回原来那次，不记输错', async () => {
    const m = await member('重提外出会员', '135790');
    const v = await enter(m);
    const body = { clientKey: randomUUID(), minutes: null, deposit: { amount: 3000, method: 'wallet', expectedSplit: { principal: 3000, bonus: 0 }, pin: '135790' } };
    const ok = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/away-lock`, body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await changePin(m, '135790', '246813');
    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/away-lock`, body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await failures(m)).toBe(0);
  });
});
