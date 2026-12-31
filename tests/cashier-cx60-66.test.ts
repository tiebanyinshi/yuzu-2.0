// 收银台改版 ⑦（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 13 节）：会员与代付，服务端的几条：
//   · CX60 挂会员只认刷会员卡、扫小程序会员码（当场办卡的本人刚建的新会员直接挂）；不带 via、按手机号查到就挂的拒绝；
//   · CX62 没带卡也没手机：值班经理授权后按手机号挂，核对手机后 4 位；进日报；
//   · CX61、CX63 消费密码：前台设、改（改要先输对旧的）；储值付款、储值押金都要输；错 5 次这一营业日锁住，换营业日解开；
//   · CX65 会员管理页取消密码：要改资料权限、写原因、进日报，取消后不用输；记录查得到；
//   · CX66 撤下会员：挂的人 15 分钟内自己撤，过了或不是挂的人要值班经理授权；写原因、进日报；押着储值押金的不撤；
//   · CX49 代付存到服务端：设、撤带操作编号；结账时被代付的只能和付钱的那张一起结，付钱的离场被代付的要一起离场。
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { buildApp } from '../src/server/app';
import { makeMemberCode } from '../src/server/modules/mp/member';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, postCheckout } from './desk-kit';

const SECRET = 'test-code-secret-cx60-0123456789abcdef-01';
let ctx: TestContext;
let codeApp: FastifyInstance;
let duty: string;
let clerk2: string;
let tagNo = 0;
let cardNo = 0;

const enter = async (memberId: number | null = null) => (await checkinTag(ctx, seqTag('M', ++tagNo), { memberId })).id;
const visitOf = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const total = async (visitIds: number[]) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitIds.join(',')}`)).body.totalAmount as number;
const checkout = (visitIds: number[], expectedTotal: number, payments: unknown[], cookie = ctx.clerk, extra: Record<string, unknown> = {}) =>
  postCheckout(ctx, visitIds, expectedTotal, payments, extra, cookie);
/** 会员发一张在用的卡（卡只认人，直接写库） */
const giveCard = async (memberId: number) => {
  cardNo += 1;
  const no = `CX60${String(cardNo).padStart(4, '0')}`;
  await ctx.sql`
    INSERT INTO member_cards (card_no, member_id, issued_by, client_key, request_hash) VALUES (${no}, ${memberId}, ${ctx.ownerId}, ${randomUUID()}, 'test')`;
  return no;
};
/** 店主建的会员（不是收银员当场办的）带一张卡、充一笔钱 */
const richMember = async (name: string, paid = 100000) => {
  const m = (await api(ctx.app, ctx.owner, 'POST', '/api/members', { name, phone: `1381234${String(1000 + ++cardNo).slice(-4)}` })).body as { id: number; phone: string };
  if (paid) expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, paid))).status).toBe(200);
  return { ...m, card: await giveCard(m.id) };
};
const bind = (visitId: number, body: unknown, cookie = ctx.clerk, app = ctx.app) => api(app, cookie, 'POST', `/api/frontdesk/visits/${visitId}/member`, body);
const setPin = (memberId: number, pin: string, extra: Record<string, unknown> = {}, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', `/api/frontdesk/members/${memberId}/pay-pin`, { clientKey: randomUUID(), pin, pinAgain: pin, ...extra });
const pinState = async (memberId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/members/${memberId}/pay-pin`)).body;
const wallet = (memberId: number, amount: number, pin?: string) => ({ method: 'wallet', memberId, amount, expectedSplit: { principal: amount, bonus: 0 }, ...(pin ? { pin } : {}) });
const sensitive = async (kind: string) => {
  const [d] = await ctx.sql<{ date: string }[]>`SELECT business_date::text AS date FROM audit_logs ORDER BY id DESC LIMIT 1`;
  const report = (await api(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${d!.date}`)).body as {
    groups: { kind: string; items: { description: string; staffName: string | null }[] }[];
  };
  return report.groups.find((g) => g.kind === kind)?.items ?? [];
};

beforeAll(async () => {
  ctx = await setup();
  codeApp = await buildApp(ctx.sql, { ...ctx.config, mp: { ...ctx.config.mp, codeSecret: SECRET } });
  await createStaff(ctx.sql, { username: 'mduty', displayName: '值班小梅', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'clerk2', displayName: '收银小二', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'mduty');
  clerk2 = await login(ctx.app, 'clerk2');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  for (const c of [ctx.clerk, duty, clerk2]) expect((await api(ctx.app, c, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => {
  await codeApp?.close();
  await ctx?.close();
});

test('挂会员只认刷卡、扫码（CX60）', async ({ step }) => {
  await step('不带 via、按手机号查到就挂的拒绝；刷在用的卡挂上，记下谁、什么时候、怎么挂的', async () => {
    const m = await richMember('刷卡会员');
    const v = await enter();
    const old = await bind(v, { memberId: m.id });
    expect(old.status).toBe(400);
    expect(old.body.error.message).toContain('只能刷会员卡或扫小程序会员码');
    const wrongCard = await bind(v, { via: 'card', cardNo: 'NOSUCH01' });
    expect(wrongCard.status).toBe(404);
    const ok = await bind(v, { via: 'card', cardNo: m.card.toLowerCase() });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.member.id).toBe(m.id);
    expect(ok.body.memberAttach).toMatchObject({ byName: '测试店员', via: 'card' });
    // 同一位再刷一次原样返回
    expect((await bind(v, { via: 'card', cardNo: m.card })).status).toBe(200);
    // 挂失的卡不认
    const n = await richMember('挂失会员', 0);
    await ctx.sql`UPDATE member_cards SET status = 'lost', ended_by = ${ctx.ownerId}, ended_at = now(), end_reason = '丢了' WHERE card_no = ${n.card}`;
    expect((await bind(await enter(), { via: 'card', cardNo: n.card })).status).toBe(404);
  });
  await step('扫小程序会员码：照会员码的核验（签名、时间、绑定）认出会员再挂；过期的拒绝', async () => {
    const m = await richMember('扫码会员', 0);
    const [b] = await ctx.sql<{ id: number }[]>`
      INSERT INTO mp_bindings (openid, member_id, phone, client_key) VALUES (${`cx60-openid-${m.id}`}, ${m.id}, ${m.phone}, ${randomUUID()}) RETURNING id`;
    const v = await enter();
    const expired = await bind(v, { via: 'mp_code', code: makeMemberCode(SECRET, m.id, Number(b!.id), Date.now() - 5 * 60_000) }, ctx.clerk, codeApp);
    expect(expired.status).toBe(410);
    const ok = await bind(v, { via: 'mp_code', code: makeMemberCode(SECRET, m.id, Number(b!.id)) }, ctx.clerk, codeApp);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.memberAttach).toMatchObject({ via: 'mp_code' });
  });
  await step('当场办卡：本人刚建、没来过的新会员直接挂；别人建的、来过的不认', async () => {
    const mine = (await api(ctx.app, ctx.clerk, 'POST', '/api/members', { name: '新客甲', phone: '13912340001' })).body as { id: number };
    const v = await enter();
    expect((await bind(v, { via: 'new_member', memberId: mine.id }, clerk2)).body.error.code).toBe('ATTACH_PROOF_REQUIRED');
    const ok = await bind(v, { via: 'new_member', memberId: mine.id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const old = await richMember('老会员乙', 0);
    expect((await bind(await enter(), { via: 'new_member', memberId: old.id })).body.error.code).toBe('ATTACH_PROOF_REQUIRED');
  });
});

describe('没带卡也没手机：值班经理授权按手机号挂（CX62）', () => {
  it('授权绑定这位客人、这位会员；后 4 位不对拒绝（授权不用掉）；对了挂上、进日报', async () => {
    const m = await richMember('手机会员');
    const v = await enter();
    const g = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'mduty', password: PASSWORD, purpose: 'member_attach', scope: { visitId: v, memberId: m.id } });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body.scope).toMatchObject({ phoneLast4: m.phone.slice(-4) });
    const wrong = await bind(v, { via: 'phone_grant', memberId: m.id, grantId: g.body.grantId, phoneLast4: '0000' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('PHONE_LAST4_MISMATCH');
    // 授权不能挪去挂别的客人
    const other = await enter();
    expect((await bind(other, { via: 'phone_grant', memberId: m.id, grantId: g.body.grantId, phoneLast4: m.phone.slice(-4) })).body.error.code).toBe('GRANT_SCOPE');
    const ok = await bind(v, { via: 'phone_grant', memberId: m.id, grantId: g.body.grantId, phoneLast4: m.phone.slice(-4) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.memberAttach).toMatchObject({ via: 'phone_grant' });
    const items = await sensitive('member_phone_attach');
    expect(items.some((i) => i.description.includes('手机会员') && i.description.includes('授权 值班小梅'))).toBe(true);
  });
});

test('消费密码（CX61、CX63）', async ({ step }) => {
  await step('前台设：两次要一样、不能太简单；改要先输对旧的', async () => {
    const m = await richMember('设密码会员', 0);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/members/${m.id}/pay-pin`, { clientKey: randomUUID(), pin: '135790', pinAgain: '135791' })).status).toBe(400);
    expect((await setPin(m.id, '123456')).body.error.code).toBe('PAY_PIN_WEAK');
    expect((await setPin(m.id, '888888')).body.error.code).toBe('PAY_PIN_WEAK');
    const key = randomUUID();
    const first = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/members/${m.id}/pay-pin`, { clientKey: key, pin: '135790', pinAgain: '135790' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({ set: true, locked: false, remaining: 5 });
    // 同一个编号重提：原样返回，不算改密码
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/members/${m.id}/pay-pin`, { clientKey: key, pin: '135790', pinAgain: '135790' })).status).toBe(200);
    // 库里只有摘要
    const [row] = await ctx.sql<{ hash: string }[]>`SELECT pay_pin_hash AS hash FROM members WHERE id = ${m.id}`;
    expect(row!.hash).toMatch(/^scrypt\$/);
    expect(row!.hash).not.toContain('135790');
    // 改：不带旧的、旧的不对都拒绝（不对算一次错）
    expect((await setPin(m.id, '246813')).body.error.code).toBe('PAY_PIN_OLD_REQUIRED');
    expect((await setPin(m.id, '246813', { oldPin: '000111' })).body.error.code).toBe('PAY_PIN_WRONG');
    expect((await pinState(m.id)).remaining).toBe(4);
    const changed = await setPin(m.id, '246813', { oldPin: '135790' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    // 改密码时清掉今天的错误次数
    expect(changed.body).toMatchObject({ set: true, remaining: 5 });
    const events = await ctx.sql<{ kind: string }[]>`SELECT kind FROM member_pin_events WHERE member_id = ${m.id} ORDER BY id`;
    expect(events.map((e) => e.kind)).toEqual(['set', 'change']);
  });
  await step('储值付款要输：没带拒绝、错了提示还剩几次、对了结账；请求摘要不含密码（换个密码原样重提是同一笔）', async () => {
    const m = await richMember('储值会员');
    expect((await setPin(m.id, '314159')).status).toBe(200);
    const v = await enter(m.id);
    const due = await total([v]);
    const none = await checkout([v], due, [wallet(m.id, due)]);
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('PAY_PIN_REQUIRED');
    const wrong = await checkout([v], due, [wallet(m.id, due, '271828')]);
    expect(wrong.status).toBe(422);
    expect(wrong.body.error).toMatchObject({ code: 'PAY_PIN_WRONG', details: { remaining: 4 } });
    const key = randomUUID();
    const body = { clientKey: key, visitIds: [v], expectedTotal: due, payments: [wallet(m.id, due, '314159')] };
    const ok = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // 页面不存密码：同一个编号不带密码原样重提，查到已生效返回原结账单
    const again = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { ...body, payments: [wallet(m.id, due)] });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.id).toBe(ok.body.id);
    const [k] = await ctx.sql<{ hash: string }[]>`SELECT request_hash AS hash FROM idempotency_keys WHERE key = ${key}`;
    expect(k!.hash).toMatch(/^[0-9a-f]{64}$/);
  });
  await step('储值押金（收押金、锁牌外出收预售）也要输；没设密码的会员照旧不用输', async () => {
    const m = await richMember('押金会员');
    const plain = await richMember('没密码会员');
    expect((await setPin(m.id, '202612')).status).toBe(200);
    const v = await enter(m.id);
    const deposit = (pin?: string) =>
      api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, {
        clientKey: randomUUID(),
        amount: 5000,
        method: 'wallet',
        reason: '外出押金',
        expectedSplit: { principal: 5000, bonus: 0 },
        ...(pin ? { pin } : {}),
      });
    expect((await deposit()).body.error.code).toBe('PAY_PIN_REQUIRED');
    expect((await deposit('111222')).body.error.code).toBe('PAY_PIN_WRONG');
    expect((await deposit('202612')).status).toBe(200);
    const away = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/away-lock`, {
      clientKey: randomUUID(),
      minutes: null,
      deposit: { amount: 3000, method: 'wallet', expectedSplit: { principal: 3000, bonus: 0 } },
    });
    expect(away.body.error.code).toBe('PAY_PIN_REQUIRED');
    // 没设密码的照旧
    const p = await enter(plain.id);
    expect((await checkout([p], await total([p]), [wallet(plain.id, await total([p]))])).status).toBe(200);
  });
  await step('错满 5 次这一营业日锁住（对的也不行），换营业日解开', async () => {
    const m = await richMember('锁住会员');
    expect((await setPin(m.id, '975310')).status).toBe(200);
    const v = await enter(m.id);
    const due = await total([v]);
    for (let i = 1; i <= 4; i++) {
      const r = await checkout([v], due, [wallet(m.id, due, '000123')]);
      expect(r.body.error).toMatchObject({ code: 'PAY_PIN_WRONG', details: { remaining: 5 - i } });
    }
    const fifth = await checkout([v], due, [wallet(m.id, due, '000123')]);
    expect(fifth.body.error.code).toBe('PAY_PIN_LOCKED');
    const right = await checkout([v], due, [wallet(m.id, due, '975310')]);
    expect(right.body.error.code).toBe('PAY_PIN_LOCKED');
    expect(right.body.error.message).toContain('今天不能再用储值');
    expect(await pinState(m.id)).toMatchObject({ locked: true, remaining: 0 });
    // 换营业日：把今天的计数挪到昨天
    await ctx.sql`UPDATE member_pin_failures SET business_date = business_date - 1 WHERE member_id = ${m.id}`;
    expect((await pinState(m.id)).locked).toBe(false);
    expect((await checkout([v], due, [wallet(m.id, due, '975310')])).status).toBe(200);
  });
});

test('会员管理页取消密码（CX65）', async ({ step }) => {
  await step('要改资料权限、写原因；取消后储值付款不用密码；记录查得到、进日报', async () => {
    const m = await richMember('取消密码会员');
    expect((await setPin(m.id, '864209')).status).toBe(200);
    // 没有改资料权限的岗位（后勤）不能取消
    await createStaff(ctx.sql, { username: 'viewer7', displayName: '只看的人', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
    const viewer = await login(ctx.app, 'viewer7');
    expect((await api(ctx.app, viewer, 'POST', `/api/members/${m.id}/pay-pin/cancel`, { clientKey: randomUUID(), reason: '客人忘了' })).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/members/${m.id}/pay-pin/cancel`, { clientKey: randomUUID(), reason: '' })).status).toBe(400);
    const done = await api(ctx.app, ctx.owner, 'POST', `/api/members/${m.id}/pay-pin/cancel`, { clientKey: randomUUID(), reason: '客人忘了密码，测会员买单' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ set: false });
    expect(done.body.events.map((e: { kind: string }) => e.kind)).toEqual(['cancel', 'set']);
    expect(done.body.events[0]).toMatchObject({ reason: '客人忘了密码，测会员买单', staffName: '测试店主' });
    // 没设的不用取消
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/members/${m.id}/pay-pin/cancel`, { clientKey: randomUUID(), reason: '再取消一次' })).body.error.code).toBe('PAY_PIN_NOT_SET');
    const v = await enter(m.id);
    expect((await checkout([v], await total([v]), [wallet(m.id, await total([v]))])).status).toBe(200);
    const items = await sensitive('member_pin_cancel');
    expect(items.some((i) => i.description.includes('取消密码会员') && i.description.includes('客人忘了密码'))).toBe(true);
  });
  await step('结果待确认（Codex #334 第 1 轮）：设、取消都能按编号查回；办过的作废不了、返回原结果；作废了的编号再到也不办；没权限的查不回、作废不了', async () => {
    const m = await richMember('待确认密码会员');
    const lookup = (key: string, type: string, cookie = ctx.clerk) => api(ctx.app, cookie, 'GET', `/api/erp/ops/${key}?type=${type}`);
    const abandon = (key: string, type: string, cookie = ctx.clerk) => api(ctx.app, cookie, 'POST', `/api/erp/ops/${key}/abandon`, { type, summary: '测试' });
    // 设：办过的按编号查回（refId 是那位会员）；再作废返回原结果、不登记作废
    const setKey = randomUUID();
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/members/${m.id}/pay-pin`, { clientKey: setKey, pin: '864209', pinAgain: '864209' })).status).toBe(200);
    expect((await lookup(setKey, 'member_pay_pin')).body).toMatchObject({ found: true, refId: m.id });
    expect((await abandon(setKey, 'member_pay_pin')).body).toMatchObject({ found: true, refId: m.id });
    // 先作废的编号：原请求晚到也不办（密码没改）
    const setAt = (await pinState(m.id)).setAt;
    const lateKey = randomUUID();
    expect((await abandon(lateKey, 'member_pay_pin')).body).toMatchObject({ found: false, abandoned: true });
    const late = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/members/${m.id}/pay-pin`, { clientKey: lateKey, pin: '975310', pinAgain: '975310', oldPin: '864209' });
    expect(late.body.error?.code, JSON.stringify(late.body)).toBe('OP_ABANDONED');
    expect((await pinState(m.id)).setAt).toBe(setAt);
    // 取消：先作废的编号晚到不取消；作废要改资料的权限（后勤没有）
    await createStaff(ctx.sql, { username: 'viewer8', displayName: '只看的人二', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
    const viewer = await login(ctx.app, 'viewer8');
    const cancelLate = randomUUID();
    expect((await abandon(cancelLate, 'member_pay_pin_cancel', viewer)).status).toBe(403);
    expect((await abandon(randomUUID(), 'member_pay_pin', viewer)).status).toBe(403);
    expect((await abandon(cancelLate, 'member_pay_pin_cancel', ctx.owner)).body).toMatchObject({ abandoned: true });
    const refused = await api(ctx.app, ctx.owner, 'POST', `/api/members/${m.id}/pay-pin/cancel`, { clientKey: cancelLate, reason: '客人忘了' });
    expect(refused.body.error?.code).toBe('OP_ABANDONED');
    expect((await pinState(m.id)).set).toBe(true);
    const cancelKey = randomUUID();
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/members/${m.id}/pay-pin/cancel`, { clientKey: cancelKey, reason: '客人忘了' })).status).toBe(200);
    expect((await lookup(cancelKey, 'member_pay_pin_cancel', ctx.owner)).body).toMatchObject({ found: true, refId: m.id });
    // 设的编号拿去当取消查：不串
    expect((await lookup(setKey, 'member_pay_pin_cancel', ctx.owner)).body).toMatchObject({ found: false });
  });
});

test('撤下会员（CX66）', async ({ step }) => {
  await step('挂的人 15 分钟内自己撤；不是挂的人要值班经理授权；写原因、进日报', async () => {
    const m = await richMember('撤下会员甲', 0);
    const v = await enter();
    expect((await bind(v, { via: 'card', cardNo: m.card })).status).toBe(200);
    const detach = (body: Record<string, unknown>, cookie = ctx.clerk) => api(ctx.app, cookie, 'POST', `/api/frontdesk/visits/${v}/member/detach`, { clientKey: randomUUID(), ...body });
    expect((await detach({ reason: '' })).status).toBe(400);
    // 别人撤要授权
    const other = await detach({ reason: '刷错卡了' }, clerk2);
    expect(other.body.error.code).toBe('DETACH_GRANT_REQUIRED');
    // 本人 15 分钟内不用授权（签发也说不用）
    const needless = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'mduty', password: PASSWORD, purpose: 'member_detach', scope: { visitId: v, reason: '刷错卡了' } });
    expect(needless.body.error.code).toBe('GRANT_NOT_NEEDED');
    const self = await detach({ reason: '刷错卡了' });
    expect(self.status, JSON.stringify(self.body)).toBe(200);
    expect(self.body.member).toBeNull();
    expect(self.body.memberAttach).toBeNull();
    const items = await sensitive('member_detach');
    expect(items.some((i) => i.description.includes('撤下会员甲') && i.description.includes('刷错卡了') && i.description.includes('挂的人 测试店员'))).toBe(true);
  });
  await step('只有「发牌、挂账」、没有「结账」的岗位（男宾、女宾、娱乐）也撤得了，没收到结果时自己作废得了；结账的编号照旧作废不了', async () => {
    const m = await richMember('撤下会员丙', 0);
    const v = await enter();
    expect((await bind(v, { via: 'card', cardNo: m.card })).status).toBe(200);
    await createStaff(ctx.sql, { username: 'bathman', displayName: '男宾小周', role: 'clerk', position: 'male.staff', password: PASSWORD, mustChangePassword: false });
    const bath = await login(ctx.app, 'bathman');
    const me = await api(ctx.app, bath, 'GET', '/api/auth/me');
    expect(me.body.permissions).toContain('frontdesk.operate');
    expect(me.body.permissions).not.toContain('frontdesk.checkout');
    const key = randomUUID();
    const drop = (type: string) => api(ctx.app, bath, 'POST', `/api/frontdesk/ops/${key}/abandon`, { type });
    expect((await drop('checkout')).status).toBe(403);
    const gone = await drop('member_detach');
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(gone.body).toMatchObject({ abandoned: true });
    // 作废以后，原来那一笔晚到也不生效
    const late = await api(ctx.app, bath, 'POST', `/api/frontdesk/visits/${v}/member/detach`, { clientKey: key, reason: '刷错卡了' });
    expect(late.body.error?.code, JSON.stringify(late.body)).toBe('OP_ABANDONED');
  });
  await step('挂上超过 15 分钟要授权（授权写的原因要对上）；押着储值押金的先退押金', async () => {
    const m = await richMember('撤下会员乙');
    const v = await enter();
    expect((await bind(v, { via: 'card', cardNo: m.card })).status).toBe(200);
    await ctx.sql`UPDATE visits SET member_attached_at = now() - interval '16 minutes' WHERE id = ${v}`;
    const detach = (body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/member/detach`, { clientKey: randomUUID(), ...body });
    expect((await detach({ reason: '挂错人了' })).body.error.code).toBe('DETACH_GRANT_REQUIRED');
    // 押着储值押金：不撤
    const dep = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, {
      clientKey: randomUUID(),
      amount: 2000,
      method: 'wallet',
      reason: '外出押金',
      expectedSplit: { principal: 2000, bonus: 0 },
    });
    expect(dep.status, JSON.stringify(dep.body)).toBe(200);
    const g = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'mduty', password: PASSWORD, purpose: 'member_detach', scope: { visitId: v, reason: '挂错人了' } });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect((await detach({ reason: '挂错人了', grantId: g.body.grantId })).body.error.code).toBe('DETACH_WALLET_DEPOSIT');
    const depositId = dep.body.deposits.find((d: { status: string }) => d.status === 'held').id;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${depositId}/refund`, { clientKey: randomUUID() })).status).toBe(200);
    // 授权时写的原因与提交的对不上
    expect((await detach({ reason: '别的原因', grantId: g.body.grantId })).body.error.code).toBe('GRANT_SCOPE');
    const ok = await detach({ reason: '挂错人了', grantId: g.body.grantId });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.member).toBeNull();
    const items = await sensitive('member_detach');
    expect(items.some((i) => i.description.includes('撤下会员乙') && i.description.includes('授权 值班小梅'))).toBe(true);
  });
});

describe('代付存到服务端（CX49）', () => {
  it('设、撤带操作编号；只隔一层；结账时被代付的只能和付钱的那张一起结，付钱的离场被代付的要一起离场', async () => {
    const a = await enter();
    const b = await enter();
    const c = await enter();
    const payBy = (visitId: number, payerVisitId: number | null, clientKey = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/pay-by`, { clientKey, payerVisitId });
    expect((await payBy(b, b)).body.error.code).toBe('PAY_BY_SELF');
    const key = randomUUID();
    const set = await payBy(b, a, key);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.payBy).toMatchObject({ visitId: a });
    // 原样重提照旧；换了一台电脑也读得到
    expect((await payBy(b, a, key)).status).toBe(200);
    expect((await api(ctx.app, clerk2, 'GET', `/api/frontdesk/visits/${a}`)).body.paysFor).toMatchObject([{ visitId: b }]);
    // 只隔一层：A 替 B 付，A 不能再由 C 代付；B 也不能替 C 付
    expect((await payBy(a, c)).body.error.code).toBe('PAY_BY_CHAIN');
    expect((await payBy(c, b)).body.error.code).toBe('PAY_BY_CHAIN');

    // 单独结 B（付钱的 A 不在这次）：拒绝
    const dueB = await total([b]);
    const alone = await checkout([b], dueB, [{ method: 'cash', amount: dueB, ref: '' }]);
    expect(alone.status).toBe(409);
    expect(alone.body.error.code).toBe('PAY_BY_PAYER_MISSING');
    // A 离场、B 没一起：拒绝
    const dueA = await total([a]);
    const leaveA = await checkout([a], dueA, [{ method: 'cash', amount: dueA, ref: '' }]);
    expect(leaveA.body.error.code).toBe('PAY_BY_FOLLOWER_MISSING');
    // 被代付的买单不离场只能跟着付钱的那张走（店主 2026-12-16：A 离场时 B 可以买单不离场，见 pay-by-leave.test.ts）；别人离场时替它先付：拒绝
    const dueC = await total([c]);
    const dueStayB = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${b}/prepay-quote`)).body.currentDueCents as number;
    const stayAlone = await checkout([c], dueC, [{ method: 'cash', amount: dueC + dueStayB, ref: '' }], ctx.clerk, { stays: [{ visitId: b, amount: dueStayB }] });
    expect(stayAlone.body.error.code, JSON.stringify(stayAlone.body)).toBe('PAY_BY_PAYER_MISSING');

    // 撤了以后 B 能单独结
    const undo = await payBy(b, null);
    expect(undo.body.payBy).toBeNull();
    expect((await checkout([b], dueB, [{ method: 'cash', amount: dueB, ref: '' }])).status).toBe(200);

    // C 由 A 代付，一起结：照常
    expect((await payBy(c, a)).status).toBe(200);
    const both = await total([a, c]);
    const ok = await checkout([a, c], both, [{ method: 'cash', amount: both, ref: '' }]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // 结账后自然失效（读的时候只认在店的）
    expect((await visitOf(c)).payBy).toBeNull();
  });
});
