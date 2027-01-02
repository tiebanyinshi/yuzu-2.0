// 次卡退卡、会员卡退押金照原来收的方式退（店主 2027-01-02，JD12，与手牌押金 DL3 同一个意思）：
//   · 拦住：刷卡、扫码收的钱换成现金退出去，换了方式又没写原因——钱箱少一笔、银行那边多一笔，事后说不清；写了原因的照办，退卡单、台账、操作记录里都看得到；
//   · 不误伤：现金收的退现金、刷卡收的退回卡上一步不多；退多少照旧自己填；期初导入的旧次卡查不到怎么收的，任选方式、不用写原因。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CountCard, CountCardType } from '../src/shared/count-cards';
import { DEFAULT_MEMBER_FORM_RULES, type MemberCardDeposits } from '../src/shared/member-form';
import type { ShiftRecord } from '../src/shared/checkout';
import { refundMethodProblem } from '../src/shared/refund-method';
import { importOpeningCountCards } from '../src/server/modules/count-cards';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem, frontdeskChecksOk } from './desk-kit';

let ctx: TestContext;
let duty: string;
let type: CountCardType;
let seq = 0;
const DEPOSIT = 2000;
const PRICE = 100_000;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  await ctx.sql`UPDATE settings SET value = ${ctx.sql.json(DEFAULT_MEMBER_FORM_RULES as never)} WHERE key = 'member_form_rules'`;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { countCardSales: true })).status).toBe(200);
  const itemId = await addItem(ctx, { name: '足疗', category: '足疗', price: 15_000 });
  const types = await api<CountCardType[]>(ctx.app, ctx.owner, 'POST', '/api/admin/count-card-types', { name: '足疗十次卡', itemIds: [itemId], uses: 10, price: PRICE, validDays: 365 });
  type = types.body.find((t) => t.name === '足疗十次卡')!;
  for (const cookie of [ctx.clerk, duty]) expect((await api(ctx.app, cookie, 'POST', '/api/shifts', { openingCash: 200_000 })).status).toBe(200);
});
afterAll(async () => ctx?.close());

const expectedCash = async (cookie: string) => ((await api(ctx.app, cookie, 'GET', '/api/shifts/current')).body.shift as ShiftRecord).summary.cash.expected;
const member = async () => (await createMember(ctx, `次卡客${++seq}`, `1390000${String(1000 + seq)}`)).id;
const cardsOf = async (memberId: number) => (await api<CountCard[]>(ctx.app, ctx.clerk, 'GET', `/api/members/${memberId}/count-cards`)).body;
const sell = async (method: string, ref = '') => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/count-cards', {
    clientKey: randomUUID(),
    memberId: await member(),
    typeId: type.id,
    expectedVersion: type.version,
    expectedPrice: PRICE,
    method,
    ref,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.card as CountCard;
};
const refundCard = (card: CountCard, body: Record<string, unknown>) =>
  api(ctx.app, duty, 'POST', `/api/count-cards/${card.id}/refund`, { clientKey: randomUUID(), expectedVersion: card.version, amount: PRICE, reason: '客人搬家', ...body });
const auditOf = async (action: string, memberId: number) =>
  (await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = ${action} AND target_id = ${String(memberId)} ORDER BY id DESC LIMIT 1`)[0]!.detail;
const refusedText = (r: { status: number; body: { error?: { code: string; message: string } } }, from: string, to: string) => {
  expect.soft([r.status, r.body.error?.code], JSON.stringify(r.body)).toEqual([422, 'REFUND_METHOD_REASON']);
  expect.soft(String(r.body.error?.message)).toContain(`原来是${from}收的`);
  expect.soft(String(r.body.error?.message)).toContain(`换成${to}退，写明换方式的原因`);
};

test('次卡退卡', async ({ step }) => {
  await step('刷卡买的退现金：没写原因拒绝，卡还在、钱箱没动；写了原因照办，记在退卡单、次卡流水和操作记录里，现金从钱箱出', async () => {
    const card = await sell('bank_card', '123456');
    const before = await expectedCash(duty);
    refusedText(await refundCard(card, { method: 'cash' }), '银行卡', '现金');
    expect.soft((await cardsOf(card.memberId))[0]).toMatchObject({ status: 'active', remaining: 10 });
    expect.soft(await expectedCash(duty)).toBe(before);
    expect((await refundCard(card, { method: 'cash', methodReason: '换' })).status).toBe(400);
    const key = randomUUID();
    const body = { clientKey: key, method: 'cash', methodReason: '客人的卡注销了' };
    const r = await refundCard(card, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const reason = '客人搬家（原来银行卡收的，换成现金退：客人的卡注销了）';
    expect.soft(r.body.card.refund).toMatchObject({ amount: PRICE, method: 'cash' });
    expect.soft(await ctx.sql`SELECT reason FROM count_card_refunds WHERE card_id = ${card.id}`).toEqual([{ reason }]);
    expect.soft(await ctx.sql`SELECT note FROM count_card_moves WHERE card_id = ${card.id} AND kind = 'refund'`).toEqual([{ note: reason }]);
    expect.soft(await auditOf('count_card_refund', card.memberId)).toMatchObject({ method: 'cash', originMethod: 'bank_card', methodReason: '客人的卡注销了' });
    expect.soft(await expectedCash(duty)).toBe(before - PRICE);
    // 原样重提拿回原结果，不多退
    expect.soft((await refundCard(card, body)).body.replayed).toBe(true);
    expect.soft(await expectedCash(duty)).toBe(before - PRICE);
  });

  await step('换成别的扫码、刷卡方式退也要写原因；退款单号照旧要登记', async () => {
    const card = await sell('wechat');
    refusedText(await refundCard(card, { method: 'alipay', ref: 'TK0001' }), '微信', '支付宝');
    const now = (await cardsOf(card.memberId))[0]!;
    if (now.status === 'active') expect((await refundCard(now, { method: 'alipay', methodReason: '微信退不了' })).body.error?.message).toContain('退款单号');
  });

  await step('照原来的方式退：不写原因、退款单上不多一个字；现金退现金、刷卡退回卡上、部分退金额自己填', async () => {
    for (const [method, ref, amount] of [
      ['cash', '', PRICE],
      ['bank_card', 'TK123456', 60_000],
      ['wechat', 'TK223456', PRICE],
    ] as const) {
      const card = await sell(method, ref);
      const before = await expectedCash(duty);
      const r = await refundCard(card, { method, ref, amount });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(await ctx.sql`SELECT amount, method, ref, reason FROM count_card_refunds WHERE card_id = ${card.id}`).toEqual([{ amount, method, ref, reason: '客人搬家' }]);
      expect(await expectedCash(duty)).toBe(before - (method === 'cash' ? amount : 0));
      expect(Object.keys(await auditOf('count_card_refund', card.memberId))).not.toContain('originMethod');
    }
  });

  await step('一分不退的（只把次数收回）不用管方式；用不上的原因带了也不记', async () => {
    const card = await sell('bank_card', '123457');
    const r = await refundCard(card, { method: 'cash', amount: 0, methodReason: '用不上的' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await ctx.sql`SELECT reason FROM count_card_refunds WHERE card_id = ${card.id}`).toEqual([{ reason: '客人搬家' }]);
  });

  await step('退卡原因写满了也放得下：换方式的原因留全，前面的截短', async () => {
    const card = await sell('bank_card', '123458');
    const r = await refundCard(card, { method: 'cash', reason: '搬'.repeat(200), methodReason: '客人的卡注销了' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [row] = await ctx.sql<{ reason: string }[]>`SELECT reason FROM count_card_refunds WHERE card_id = ${card.id}`;
    expect([row!.reason.length, row!.reason.endsWith('（原来银行卡收的，换成现金退：客人的卡注销了）')]).toEqual([200, true]);
  });

  await step('期初导入的旧次卡查不到原来怎么收的：任选方式，不要求写原因', async () => {
    const memberId = await member();
    const phone = (await ctx.sql<{ phone: string }[]>`SELECT phone FROM members WHERE id = ${memberId}`)[0]!.phone;
    const row = { line: 2, phone, memberNo: '', name: '旧足疗卡', items: '足疗', tickets: '', totalUses: 10, remaining: 10, price: PRICE, expiresOn: null };
    const imported = await importOpeningCountCards({ sql: ctx.sql, config: ctx.config }, [row], { operatorId: ctx.ownerId, apply: true, batch: 'T1' });
    expect(imported).toMatchObject({ ok: 1, bad: 0 });
    const old = (await cardsOf(memberId))[0]!;
    expect(old).toMatchObject({ source: 'opening', paymentMethod: null });
    const r = await refundCard(old, { method: 'wechat', ref: 'TK0009' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });
  await frontdeskChecksOk(ctx);
});

test('会员卡退押金', async ({ step }) => {
  const open = async (method: string, ref = '') => {
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/members', {
      clientKey: randomUUID(),
      cardType: 'physical',
      name: `实体卡客${++seq}`,
      phone: `1380000${String(1000 + seq)}`,
      card: { cardNo: `RK${100_000 + seq}`, deposit: { amount: DEPOSIT, method, ref } },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as number;
  };
  const giveBack = (memberId: number, body: Record<string, unknown>) =>
    api(ctx.app, ctx.clerk, 'POST', `/api/members/${memberId}/cards/return`, { clientKey: randomUUID(), reason: '客人不再用卡了', expectedDeposit: DEPOSIT, ...body });
  const depositsOf = async (id: number) => (await api<MemberCardDeposits>(ctx.app, ctx.clerk, 'GET', `/api/members/${id}/card-deposits`)).body;

  await step('微信收的退现金：没写原因拒绝，卡、押金都还在；写了原因照办，台账、退卡记录、操作记录都看得到', async () => {
    const id = await open('wechat');
    const before = await expectedCash(ctx.clerk);
    refusedText(await giveBack(id, { method: 'cash' }), '微信', '现金');
    expect.soft((await depositsOf(id)).held).toBe(DEPOSIT);
    expect.soft(await expectedCash(ctx.clerk)).toBe(before);
    const r = await giveBack(id, { method: 'cash', methodReason: '客人微信注销了' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const reason = '客人不再用卡了（原来微信收的，换成现金退：客人微信注销了）';
    expect.soft((await depositsOf(id)).rows[0]).toMatchObject({ kind: 'refund', method: 'cash', reason });
    expect.soft(await ctx.sql`SELECT reason FROM member_card_returns WHERE member_id = ${id}`).toEqual([{ reason }]);
    expect.soft(await auditOf('member_card_returned', id)).toMatchObject({ method: 'cash', originMethod: 'wechat', methodReason: '客人微信注销了' });
    expect.soft(await expectedCash(ctx.clerk)).toBe(before - DEPOSIT);
  });

  await step('照原来的方式退：现金退现金、微信退微信，不写原因', async () => {
    for (const [method, ref] of [
      ['cash', ''],
      ['wechat', 'TK323456'],
    ] as const) {
      const id = await open(method);
      const r = await giveBack(id, { method, ref });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((await depositsOf(id)).rows[0]).toMatchObject({ kind: 'refund', method, reason: '客人不再用卡了' });
    }
  });

  await step('退过一次又重新发卡收押金的：照最近一次收的方式；补卡沿用的押金照当初收的', async () => {
    const id = await open('wechat');
    expect((await giveBack(id, { method: 'wechat', ref: 'TK423456' })).status).toBe(200);
    const issue = (body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', `/api/members/${id}/cards`, { clientKey: randomUUID(), ...body });
    const again = await issue({ cardNo: `RK${200_000 + seq}`, deposit: { amount: DEPOSIT, method: 'cash', ref: '' } });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const swap = await issue({ cardNo: `RK${300_000 + seq}`, replace: true, replaceReason: '卡坏了当场换' });
    expect(swap.status, JSON.stringify(swap.body)).toBe(200);
    expect((await giveBack(id, { method: 'cash' })).status).toBe(200);
  });
  await frontdeskChecksOk(ctx);
});

test('页面与服务端同一条规则：没换方式、没有钱要退、查不到原来怎么收的都不问', () => {
  expect(refundMethodProblem({ origin: 'bank_card', method: 'bank_card', amount: 100 })).toBeNull();
  expect(refundMethodProblem({ origin: null, method: 'cash', amount: 100 })).toBeNull();
  expect(refundMethodProblem({ origin: 'bank_card', method: 'cash', amount: 0 })).toBeNull();
  expect(refundMethodProblem({ origin: 'bank_card', method: 'cash', amount: 100, reason: ' 卡注销了 ' })).toBeNull();
  expect(refundMethodProblem({ origin: 'bank_card', method: 'cash', amount: 100, reason: ' 卡 ' })).toBe(
    '这笔钱原来是银行卡收的，默认照银行卡退（在 POS 机或商户后台原路退，填退款单号）；要换成现金退，写明换方式的原因（至少 2 个字）',
  );
});
