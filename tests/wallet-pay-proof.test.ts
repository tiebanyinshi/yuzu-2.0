// 亮会员码结账（店主 2026-12-30 LM1–LM14，docs/CASHIER_REVAMP.md 第 22 节）：用储值付款要客人当场给凭证，服务端的几条：
//   · LM4 后台开关默认开（没保存过的门店不带凭证就拒绝）；关着时一切照旧，不带凭证照样扣、带了也不看；
//   · LM1 开着：不带凭证不扣；扫小程序会员码换的凭证免消费密码；LM5 凭证认会员、收银员，5 分钟内有效、只能用在一笔上；
//   · LM6 一码一付：同一个会员码只换一张；码不是要扣的那位的拒绝，这个码不算用过；
//   · LM2、LM8 刷实体会员卡换的凭证，设了消费密码的照旧要输；挂失的卡不认；
//   · LM2、LM7、LM13 都没带：值班经理核对手机后 4 位授权，收银的本人不能给自己授权；扣了以后进日报；
//   · LM3 收预付、锁牌外出收预售、会员工作台消费都一样；
//   · 写入路径：同一个操作编号原样重提拿回原结果（凭证换没换都一样）、业务回滚凭证还能用、同一张凭证两笔并发只成一笔。
// 全部是合成数据。
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { buildApp } from '../src/server/app';
import { makeMemberCode } from '../src/server/modules/mp/member';
import { createStaff } from '../src/server/modules/staff';
import { api, consumeBody, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';
import { checkinTag, seqTag } from './desk-kit';

const SECRET = 'test-code-secret-lm01-0123456789abcdef-01';
let ctx: TestContext;
/** 配了会员码签名密钥的同一个库上的服务（扫码换凭证要它；别的请求两个服务都行） */
let app: FastifyInstance;
let duty: string;
let clerk2: string;
let tagNo = 0;
let seq = 0;

interface M {
  id: number;
  phone: string;
  card: string;
  binding: number;
}
const enter = async (memberId: number | null) => (await checkinTag(ctx, seqTag('W', ++tagNo), { memberId })).id;
/** 店主建的会员：充一笔钱、发一张在用的卡、绑好小程序；pin 给了就设上消费密码 */
const member = async (name: string, o: { pin?: string; phone?: boolean } = {}): Promise<M> => {
  seq += 1;
  const phone = `1375678${String(1000 + seq).slice(-4)}`;
  const m = (await api(app, ctx.owner, 'POST', '/api/members', { name, phone })).body as { id: number };
  expect((await api(app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 100000))).status).toBe(200);
  const card = `LM01${String(seq).padStart(4, '0')}`;
  await ctx.sql`INSERT INTO member_cards (card_no, member_id, issued_by, client_key, request_hash) VALUES (${card}, ${m.id}, ${ctx.ownerId}, ${randomUUID()}, 'test')`;
  const [b] = await ctx.sql<{ id: number }[]>`
    INSERT INTO mp_bindings (openid, member_id, phone, client_key) VALUES (${`lm01-openid-${m.id}`}, ${m.id}, ${phone}, ${randomUUID()}) RETURNING id`;
  // 不记名卡的会员没有手机号（直接改库）
  if (o.phone === false) await ctx.sql`UPDATE members SET phone = NULL, card_type = 'anonymous' WHERE id = ${m.id}`;
  if (o.pin) expect((await api(app, ctx.clerk, 'POST', `/api/frontdesk/members/${m.id}/pay-pin`, { clientKey: randomUUID(), pin: o.pin, pinAgain: o.pin })).status).toBe(200);
  return { id: m.id, phone: o.phone === false ? '' : phone, card, binding: Number(b!.id) };
};
/** 这位会员此刻的会员码；minutesAgo 给了就是几分钟前的码（每分钟一个，各不相同） */
const codeOf = (m: M, minutesAgo = 0) => makeMemberCode(SECRET, m.id, m.binding, Date.now() - minutesAgo * 60_000);
const proof = (body: Record<string, unknown>, cookie = ctx.clerk) => api(app, cookie, 'POST', '/api/frontdesk/wallet-proofs', { id: randomUUID(), ...body });
/** 扫码换一张凭证，返回凭证编号 */
const scan = async (m: M, cookie = ctx.clerk) => {
  const r = await proof({ via: 'mp_code', code: codeOf(m), memberId: m.id }, cookie);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.id as string;
};
const wallet = (memberId: number, amount: number, extra: Record<string, unknown> = {}) => ({ method: 'wallet', memberId, amount, expectedSplit: { principal: amount, bonus: 0 }, ...extra });
const due = async (visitId: number) => (await api(app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body.totalAmount as number;
const checkout = (body: Record<string, unknown>, cookie = ctx.clerk) => api(app, cookie, 'POST', '/api/frontdesk/checkouts', body);
const balance = async (memberId: number) => Number((await ctx.sql<{ b: number }[]>`SELECT principal_balance AS b FROM members WHERE id = ${memberId}`)[0]!.b);
const proofRow = async (id: string) =>
  (
    await ctx.sql<{ usedAt: string | null; usedOp: string | null; usedRef: string | null; usedAmount: number | null; via: string }[]>`
    SELECT used_at, used_op, used_ref, used_amount, via FROM wallet_pay_proofs WHERE id = ${id}`
  )[0]!;
const state = async (memberId: number, proofId?: string, cookie = ctx.clerk) =>
  (await api(app, cookie, 'GET', `/api/frontdesk/wallet-proofs/state?memberId=${memberId}${proofId ? `&proofId=${proofId}` : ''}`)).body as {
    required: boolean;
    memberName: string;
    proof: { id: string } | null;
  };
const rule = async (on: boolean) => expect((await api(app, ctx.owner, 'PUT', '/api/frontdesk/rules', { walletProofRequired: on })).status).toBe(200);
const authorize = (cookie: string, approver: string, memberId: number) =>
  api(app, cookie, 'POST', '/api/auth/authorize', { username: approver, password: PASSWORD, purpose: 'wallet_pay', scope: { memberId } });
const sensitive = async (kind: string) => {
  const [d] = await ctx.sql<{ date: string }[]>`SELECT business_date::text AS date FROM audit_logs ORDER BY id DESC LIMIT 1`;
  const report = (await api(app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${d!.date}`)).body as {
    groups: { kind: string; items: { description: string; amount: number | null; staffName: string | null }[] }[];
  };
  return report.groups.find((g) => g.kind === kind)?.items ?? [];
};

beforeAll(async () => {
  ctx = await setup();
  app = await buildApp(ctx.sql, { ...ctx.config, mp: { ...ctx.config.mp, codeSecret: SECRET } });
  await createStaff(ctx.sql, { username: 'wduty', displayName: '值班小周', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'wclerk2', displayName: '收银小吴', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  duty = await login(app, 'wduty');
  clerk2 = await login(app, 'wclerk2');
  expect((await api(app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  for (const c of [ctx.clerk, duty, clerk2]) expect((await api(app, c, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => {
  await app?.close();
  await ctx?.close();
});

describe('后台开关（LM4）', () => {
  // 拦的缺陷：功能开关默认关（店主 2026-12-30：开关默认都是开）——升级以后要店里自己去后台打开才生效
  it('默认开：没保存过这一项的门店，不带凭证的储值付款被拒，页面收之前问到的也是「要亮码」；保存成关以后不会被默认顶回来', async () => {
    // setup 给旧用例关上了：去掉这一项再看程序默认
    await ctx.sql`UPDATE settings SET value = value - 'walletProofRequired' WHERE key = 'frontdesk_rules'`;
    try {
      expect((await api(app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.walletProofRequired).toBe(true);
      const m = await member('默认要凭证');
      const v = await enter(m.id);
      const amount = await due(v);
      const refused = await checkout({ clientKey: randomUUID(), visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount)] });
      expect(refused.body.error).toMatchObject({ code: 'WALLET_PROOF_REQUIRED', details: { memberId: m.id } });
      expect(await balance(m.id)).toBe(100000);
      expect(await state(m.id)).toMatchObject({ required: true, proof: null });
      // 默认开着时经理授权这条路是通的（不是 GRANT_NOT_NEEDED）
      expect((await authorize(ctx.clerk, 'wduty', m.id)).status).toBe(200);
    } finally {
      await rule(false);
    }
    expect((await api(app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.walletProofRequired).toBe(false);
  });

  // 拦的缺陷：关不掉——关着时还问凭证、还看带来的凭证
  it('关着：不带凭证照样扣，设了消费密码的照旧要输；带来的凭证不看；这时不用经理授权', async () => {
    expect((await api(app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.walletProofRequired).toBe(false);
    const m = await member('照旧会员', { pin: '314159' });
    const v = await enter(m.id);
    const amount = await due(v);
    expect((await checkout({ clientKey: randomUUID(), visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount)] })).body.error.code).toBe('PAY_PIN_REQUIRED');
    // 带一个不存在的凭证编号：关着不看
    const ok = await checkout({ clientKey: randomUUID(), visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { pin: '314159', proofId: randomUUID() })] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await balance(m.id)).toBe(100000 - amount);
    expect((await authorize(ctx.clerk, 'wduty', m.id)).body.error.code).toBe('GRANT_NOT_NEEDED');
    // 页面收之前问的一句：不用亮码
    expect(await state(m.id)).toMatchObject({ required: false, memberName: '照旧会员', proof: null });
  });
});

describe('开着以后', () => {
  beforeAll(async () => rule(true));
  afterAll(async () => rule(false));

  test('结账：扫小程序会员码（LM1、LM5、LM6）', async ({ step }) => {
    const m = await member('亮码会员', { pin: '271828' });
    const v = await enter(m.id);
    const amount = await due(v);
    const key = randomUUID();
    let proofId = '';
    let code = '';
    await step('不带凭证不扣；带了消费密码也不行', async () => {
      const r = await checkout({ clientKey: key, visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { pin: '271828' })] });
      expect(r.status).toBe(422);
      expect(r.body.error).toMatchObject({ code: 'WALLET_PROOF_REQUIRED', details: { memberId: m.id } });
      expect(await balance(m.id)).toBe(100000);
    });
    await step('过期的码、别人的码换不到；别人的码不算用过', async () => {
      expect((await proof({ via: 'mp_code', code: codeOf(m, 5), memberId: m.id })).status).toBe(410);
      const other = await member('另一位');
      const otherCode = codeOf(other);
      const wrong = await proof({ via: 'mp_code', code: otherCode, memberId: m.id });
      expect(wrong.status).toBe(422);
      expect(wrong.body.error).toMatchObject({ code: 'WALLET_PROOF_OTHER_MEMBER', details: { memberId: m.id } });
      expect(wrong.body.error.message).toContain('另一位');
      // 同一个码给本人照样能换
      expect((await proof({ via: 'mp_code', code: otherCode, memberId: other.id })).status).toBe(200);
    });
    await step('扫到的码换一张凭证：免消费密码；同一个编号重提拿回同一张，换了内容的拒绝；同一个码只换一张', async () => {
      const id = randomUUID();
      code = codeOf(m);
      const r = await proof({ id, via: 'mp_code', code, memberId: m.id });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toMatchObject({ id, memberId: m.id, memberName: '亮码会员', via: 'mp_code', pinRequired: false });
      proofId = id;
      const again = await proof({ id, via: 'mp_code', code, memberId: m.id });
      expect(again.status).toBe(200);
      expect(again.body).toEqual(r.body);
      expect((await proof({ id, via: 'card', cardNo: m.card, memberId: m.id })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      // 别的收银员拿这个编号来也不行
      expect((await proof({ id, via: 'mp_code', code, memberId: m.id }, clerk2)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      // 同一位收银员换个编号再扫这个码（上一笔被拒、重新收）：那张还没用，原样拿回，不多换一张；别的收银员扫这个码不行
      const second = await proof({ via: 'mp_code', code, memberId: m.id });
      expect(second.status, JSON.stringify(second.body)).toBe(200);
      expect(second.body).toEqual(r.body);
      const other = await proof({ via: 'mp_code', code, memberId: m.id }, clerk2);
      expect(other.status).toBe(409);
      expect(other.body.error.code).toBe('MP_CODE_USED');
      expect((await ctx.sql`SELECT id FROM wallet_pay_proofs WHERE member_id = ${m.id}`).length).toBe(1);
      // 页面再收之前问的一句：手里这张还能用；别的收银员、别的会员问不到
      expect(await state(m.id, id)).toMatchObject({ required: true, memberName: '亮码会员', proof: { id, via: 'mp_code', pinRequired: false } });
      expect((await state(m.id)).proof).toBeNull();
      expect((await state(m.id, id, clerk2)).proof).toBeNull();
      expect((await state(m.id, randomUUID())).proof).toBeNull();
    });
    await step('别的收银员不能用这张凭证；用在别的会员身上也不行', async () => {
      const r = await checkout({ clientKey: randomUUID(), visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { proofId })] }, clerk2);
      expect(r.body.error).toMatchObject({ code: 'WALLET_PROOF_INVALID', details: { memberId: m.id } });
      const b = await member('凭证不是他的');
      const vb = await enter(b.id);
      const db = await due(vb);
      const stolen = await checkout({ clientKey: randomUUID(), visitIds: [vb], expectedTotal: db, payments: [wallet(b.id, db, { proofId })] });
      expect(stolen.body.error).toMatchObject({ code: 'WALLET_PROOF_INVALID', details: { memberId: b.id } });
      expect(await balance(b.id)).toBe(100000);
      expect((await proofRow(proofId)).usedAt).toBeNull();
    });
    await step('带凭证结账：不用输密码就扣；凭证记上用在哪一笔、扣了多少', async () => {
      const body = { clientKey: key, visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { proofId })] };
      const ok = await checkout(body);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(await balance(m.id)).toBe(100000 - amount);
      expect(await proofRow(proofId)).toMatchObject({ usedOp: 'checkout', usedRef: key, usedAmount: amount });
      // 原样重提拿回原结账单，不多扣；不带凭证、换一个凭证编号重提也是同一笔
      for (const p of [wallet(m.id, amount, { proofId }), wallet(m.id, amount), wallet(m.id, amount, { proofId: randomUUID() })]) {
        const again = await checkout({ ...body, payments: [p] });
        expect(again.status, JSON.stringify(again.body)).toBe(200);
        expect(again.body.id).toBe(ok.body.id);
      }
      expect(await balance(m.id)).toBe(100000 - amount);
    });
    await step('一张凭证只能付一笔：再拿去付另一笔被拒', async () => {
      const v2 = await enter(m.id);
      const d2 = await due(v2);
      const r = await checkout({ clientKey: randomUUID(), visitIds: [v2], expectedTotal: d2, payments: [wallet(m.id, d2, { proofId })] });
      expect(r.body.error).toMatchObject({ code: 'WALLET_PROOF_USED', details: { memberId: m.id } });
      expect(await balance(m.id)).toBe(100000 - amount);
      // 付过一笔的码不能再换，手里那张也问不到了
      expect((await proof({ via: 'mp_code', code, memberId: m.id })).body.error.code).toBe('MP_CODE_USED');
      expect((await state(m.id, proofId)).proof).toBeNull();
    });
  });

  test('凭证过了 5 分钟不能用；同一个操作编号换一张新凭证再提就成（LM5）', async () => {
    const m = await member('慢了的会员');
    const v = await enter(m.id);
    const amount = await due(v);
    const old = await scan(m);
    await ctx.sql`UPDATE wallet_pay_proofs SET created_at = now() - interval '6 minutes', expires_at = now() - interval '1 minute' WHERE id = ${old}`;
    const key = randomUUID();
    const late = await checkout({ clientKey: key, visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { proofId: old })] });
    expect(late.body.error).toMatchObject({ code: 'WALLET_PROOF_EXPIRED', details: { memberId: m.id } });
    expect(await balance(m.id)).toBe(100000);
    // 客人的码已经换新了：上一分钟的码当作新的一个
    const fresh = await proof({ via: 'mp_code', code: codeOf(m, 1), memberId: m.id });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
    const ok = await checkout({ clientKey: key, visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { proofId: fresh.body.id })] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await balance(m.id)).toBe(100000 - amount);
  });

  test('刷实体会员卡（LM2、LM8）', async ({ step }) => {
    await step('没设消费密码的：刷卡换凭证就能付', async () => {
      const m = await member('刷卡会员');
      const v = await enter(m.id);
      const amount = await due(v);
      const p = await proof({ via: 'card', cardNo: m.card.toLowerCase(), memberId: m.id });
      expect(p.status, JSON.stringify(p.body)).toBe(200);
      expect(p.body).toMatchObject({ via: 'card', pinRequired: false });
      const ok = await checkout({ clientKey: randomUUID(), visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { proofId: p.body.id })] });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    });
    await step('设了消费密码的：刷了卡还要输密码；没输的那一次回滚，凭证还能用', async () => {
      const m = await member('刷卡有密码', { pin: '864209' });
      const v = await enter(m.id);
      const amount = await due(v);
      const p = await proof({ via: 'card', cardNo: m.card, memberId: m.id });
      expect(p.body).toMatchObject({ via: 'card', pinRequired: true });
      const key = randomUUID();
      const noPin = await checkout({ clientKey: key, visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { proofId: p.body.id })] });
      expect(noPin.body.error.code).toBe('PAY_PIN_REQUIRED');
      expect((await proofRow(p.body.id)).usedAt).toBeNull();
      const ok = await checkout({ clientKey: key, visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { proofId: p.body.id, pin: '864209' })] });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect((await proofRow(p.body.id)).usedAt).not.toBeNull();
    });
    await step('不是在用的卡换不到；换到凭证以后卡挂失了，入账时不认', async () => {
      const m = await member('挂失会员');
      expect((await proof({ via: 'card', cardNo: 'NOSUCH99', memberId: m.id })).status).toBe(404);
      const other = await member('别人的卡');
      expect((await proof({ via: 'card', cardNo: other.card, memberId: m.id })).body.error.code).toBe('WALLET_PROOF_OTHER_MEMBER');
      const p = await proof({ via: 'card', cardNo: m.card, memberId: m.id });
      expect(p.status).toBe(200);
      await ctx.sql`UPDATE member_cards SET status = 'lost', ended_by = ${ctx.ownerId}, ended_at = now(), end_reason = '丢了' WHERE card_no = ${m.card}`;
      const v = await enter(m.id);
      const amount = await due(v);
      const r = await checkout({ clientKey: randomUUID(), visitIds: [v], expectedTotal: amount, payments: [wallet(m.id, amount, { proofId: p.body.id })] });
      expect(r.body.error).toMatchObject({ code: 'WALLET_PROOF_INVALID', details: { memberId: m.id } });
      expect(await balance(m.id)).toBe(100000);
    });
  });

  test('都没带：值班经理核对手机后 4 位授权（LM2、LM7、LM13）', async ({ step }) => {
    const m = await member('没带手机的会员', { pin: '135790' });
    const last4 = m.phone.slice(-4);
    await step('收银员自己授权不了；值班经理收银时不能给自己授权；没留手机号的会员不能走这条', async () => {
      const byClerk = await authorize(ctx.clerk, 'wclerk2', m.id);
      expect(byClerk.status).toBe(403);
      expect(byClerk.body.error.code).toBe('AUTH_NOT_ALLOWED');
      const self = await authorize(duty, 'wduty', m.id);
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('AUTH_SELF_NOT_ALLOWED');
      const noPhone = await member('没留手机号', { phone: false });
      expect((await authorize(ctx.clerk, 'wduty', noPhone.id)).body.error.code).toBe('MEMBER_NO_PHONE');
    });
    let proofId = '';
    await step('授权绑定这位会员：后 4 位不对换不到（授权不用掉）、挪给别的会员不行；对了换到凭证，授权只能换一张', async () => {
      const g = await authorize(ctx.clerk, 'wduty', m.id);
      expect(g.status, JSON.stringify(g.body)).toBe(200);
      expect(g.body.scope).toMatchObject({ memberId: m.id, memberName: '没带手机的会员', phoneLast4: last4 });
      const wrong = await proof({ via: 'grant', memberId: m.id, grantId: g.body.grantId, phoneLast4: last4 === '0000' ? '1111' : '0000' });
      expect(wrong.body.error.code).toBe('PHONE_LAST4_MISMATCH');
      const other = await member('授权不是他的');
      expect((await proof({ via: 'grant', memberId: other.id, grantId: g.body.grantId, phoneLast4: other.phone.slice(-4) })).body.error.code).toBe('GRANT_SCOPE');
      // 授权是给这位收银员的，别人拿去换不到
      expect((await proof({ via: 'grant', memberId: m.id, grantId: g.body.grantId, phoneLast4: last4 }, clerk2)).body.error.code).toBe('GRANT_INVALID');
      const ok = await proof({ via: 'grant', memberId: m.id, grantId: g.body.grantId, phoneLast4: last4 });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      // 经理授权的照旧要输消费密码（LM8）
      expect(ok.body).toMatchObject({ via: 'grant', pinRequired: true });
      proofId = ok.body.id;
      expect((await proof({ via: 'grant', memberId: m.id, grantId: g.body.grantId, phoneLast4: last4 })).body.error.code).toBe('GRANT_USED');
    });
    await step('凭授权的凭证收一笔储值预付：要输密码；扣了以后进日报「经理授权储值付款」', async () => {
      const v = await enter(m.id);
      const body = { clientKey: randomUUID(), amount: 5000, method: 'wallet', reason: '外出押金', expectedSplit: { principal: 5000, bonus: 0 }, proofId };
      expect((await api(app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, body)).body.error.code).toBe('PAY_PIN_REQUIRED');
      expect(await sensitive('wallet_pay_grant')).toHaveLength(0);
      const ok = await api(app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, { ...body, pin: '135790' });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(await balance(m.id)).toBe(100000 - 5000);
      expect(await proofRow(proofId)).toMatchObject({ usedOp: 'tag_deposit', usedAmount: 5000 });
      const items = await sensitive('wallet_pay_grant');
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ amount: 5000, staffName: '测试店员' });
      expect(items[0]!.description).toContain('没带手机的会员');
      expect(items[0]!.description).toContain('授权 值班小周');
      // 原样重提不多记一条
      expect((await api(app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, { ...body, pin: '135790' })).status).toBe(200);
      expect(await sensitive('wallet_pay_grant')).toHaveLength(1);
      expect(await balance(m.id)).toBe(100000 - 5000);
    });
  });

  test('收预付、锁牌外出收预售、会员工作台消费都要凭证（LM3）', async ({ step }) => {
    await step('收预付：不带不扣，扫码换的凭证免密码', async () => {
      const m = await member('预付会员', { pin: '246813' });
      const v = await enter(m.id);
      const body = { clientKey: randomUUID(), amount: 3000, method: 'wallet', reason: '预付', expectedSplit: { principal: 3000, bonus: 0 } };
      const no = await api(app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, body);
      expect(no.body.error).toMatchObject({ code: 'WALLET_PROOF_REQUIRED', details: { memberId: m.id } });
      const proofId = await scan(m);
      const ok = await api(app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, { ...body, proofId });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(await proofRow(proofId)).toMatchObject({ usedOp: 'tag_deposit', usedRef: body.clientKey, usedAmount: 3000 });
    });
    await step('锁牌外出收预售', async () => {
      const m = await member('外出会员');
      const v = await enter(m.id);
      const deposit = { amount: 3000, method: 'wallet', expectedSplit: { principal: 3000, bonus: 0 } };
      const key = randomUUID();
      const no = await api(app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/away-lock`, { clientKey: key, minutes: null, deposit });
      expect(no.body.error.code).toBe('WALLET_PROOF_REQUIRED');
      const proofId = await scan(m);
      const ok = await api(app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/away-lock`, { clientKey: key, minutes: null, deposit: { ...deposit, proofId } });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(await proofRow(proofId)).toMatchObject({ usedOp: 'tag_away_lock', usedRef: key });
    });
    await step('会员工作台消费：不带不扣；带了扣，原样重提（换不换凭证）拿回同一张消费单', async () => {
      const m = await member('工作台会员');
      const body = consumeBody(m.id, 8800);
      const no = await api(app, ctx.clerk, 'POST', '/api/consumptions', body);
      expect(no.status).toBe(422);
      expect(no.body.error).toMatchObject({ code: 'WALLET_PROOF_REQUIRED', details: { memberId: m.id } });
      expect(await balance(m.id)).toBe(100000);
      const proofId = await scan(m);
      const ok = await api(app, ctx.clerk, 'POST', '/api/consumptions', { ...body, proofId });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(await proofRow(proofId)).toMatchObject({ usedOp: 'consume', usedRef: body.idempotencyKey, usedAmount: 8800 });
      for (const extra of [{ proofId }, {}, { proofId: randomUUID() }]) {
        const again = await api(app, ctx.clerk, 'POST', '/api/consumptions', { ...body, ...extra });
        expect(again.status, JSON.stringify(again.body)).toBe(200);
        expect(again.body.consumption.id).toBe(ok.body.consumption.id);
      }
      expect(await balance(m.id)).toBe(100000 - 8800);
    });
  });

  // 拦的缺陷：凭证「没用过」的核对不在会员锁里，两笔同时来各看到没用过、各扣一笔
  it('同一张凭证两笔同时来：只成一笔，另一笔明确拒绝', async () => {
    const m = await member('并发会员');
    const proofId = await scan(m);
    const [a, b] = await Promise.all([
      api(app, ctx.clerk, 'POST', '/api/consumptions', consumeBody(m.id, 1000, { proofId })),
      api(app, ctx.clerk, 'POST', '/api/consumptions', consumeBody(m.id, 2000, { proofId })),
    ]);
    const ok = [a, b].filter((r) => r.status === 200);
    const rejected = [a, b].filter((r) => r.status !== 200);
    expect(ok).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.body.error.code).toBe('WALLET_PROOF_USED');
    const spent = ok[0] === a ? 1000 : 2000;
    expect(await balance(m.id)).toBe(100000 - spent);
    expect(await proofRow(proofId)).toMatchObject({ usedAmount: spent });
  });

  // 拦的缺陷：门店没配会员码时扫码回 503，页面当成「结果不明」叫收银员一直重试
  it('门店系统没配会员码：扫码明确拒绝（写清楚改刷卡），刷卡照常', async () => {
    const bare = await buildApp(ctx.sql, { ...ctx.config, mp: { ...ctx.config.mp, codeSecret: '' } });
    try {
      const m = await member('没配会员码的店');
      const r = await api(bare, ctx.clerk, 'POST', '/api/frontdesk/wallet-proofs', { id: randomUUID(), via: 'mp_code', code: codeOf(m), memberId: m.id });
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('MP_CODE_UNAVAILABLE');
      expect(r.body.error.message).toContain('刷会员卡');
      expect((await api(bare, ctx.clerk, 'POST', '/api/frontdesk/wallet-proofs', { id: randomUUID(), via: 'card', cardNo: m.card, memberId: m.id })).status).toBe(200);
    } finally {
      await bare.close();
    }
  });

  // 拦的缺陷：一码一付的核对与写入之间没有串行，同一个码同时换出两张凭证、付两笔
  it('同一个会员码两个编号同时来换：只换出一张', async () => {
    const m = await member('并发换凭证');
    const code = codeOf(m);
    // 两位收银员同时扫同一个码：只有一位换到
    const rs = await Promise.all([proof({ via: 'mp_code', code, memberId: m.id }), proof({ via: 'mp_code', code, memberId: m.id }, clerk2)]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.find((r) => r.status !== 200)!.body.error.code).toBe('MP_CODE_USED');
    expect((await ctx.sql`SELECT id FROM wallet_pay_proofs WHERE member_id = ${m.id}`).length).toBe(1);
    // 同一位收银员两个编号同时扫另一个码：拿回的是同一张
    const n = await member('并发换凭证二');
    const code2 = codeOf(n);
    const same = await Promise.all([proof({ via: 'mp_code', code: code2, memberId: n.id }), proof({ via: 'mp_code', code: code2, memberId: n.id })]);
    expect(same.map((r) => r.status)).toEqual([200, 200]);
    expect(same[0]!.body.id).toBe(same[1]!.body.id);
    expect((await ctx.sql`SELECT id FROM wallet_pay_proofs WHERE member_id = ${n.id}`).length).toBe(1);
  });
});
