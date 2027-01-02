// 因退储值掉档又充回来，升级礼不重复发（店主 2027-01-02，JD9；docs/BENEFITS.md 第 2 节）。这份拦的是：
//   · 充值升档拿了升级礼 → 退储值掉档 → 再充回同一档或更低的档，又发一份；旧档案发过的，合并以后又发一份；
//   · 不发的时候没有记录，充值前、充值后、会员页上都看不出为什么这次没有。
// 对照（照旧发）：首充礼、首次升档、连升几档、比以前更高的新档、消费升阶、到期降档再升、手动调低再升、充值赠券、
// 发券规则的升级礼、按月的券补差额；上次升档时没发成的，这次补上一份。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { Benefit } from '../src/shared/benefits';
import { businessDateOf, zonedTime } from '../src/shared/business-date';
import type { CouponTemplate } from '../src/shared/coupons';
import { shiftDate } from '../src/shared/labels';
import type { MemberRefundPlan } from '../src/shared/member-refunds';
import type { GradeEventRow } from '../src/shared/membership';
import type { Catalog, OperationResult } from '../src/shared/types';
import type { Actor } from '../src/server/lib/context';
import { benefitChecks } from '../src/server/modules/benefits';
import { membershipChecks, runMembershipDaily } from '../src/server/modules/membership';
import { recharge as rechargeAt } from '../src/server/modules/wallet';
import { rechargeOnline } from '../src/server/modules/wallet-online';
import { benefitKit } from './benefit-kit';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { addCouponTemplate } from './desk-kit';
import { api, consumeBody, createMember, expectAllOk, ok, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';
import { test } from './steps';

let ctx: TestContext;
let today: string;
let owner: Actor;
const tpl: Record<string, CouponTemplate> = {};
const yuan = (n: number) => n * 100;
/** 各档门槛（默认会员规则） */
const L1 = yuan(5_000);
const L2 = yuan(10_000);
const L3 = yuan(30_000);
const L4 = yuan(50_000);
const NOTE = '这一档的升级礼已经发过，这次不再发';
const { edit, setStatus, rules, recharge, gradeOf } = benefitKit(() => ctx);
const deps = () => ({ sql: ctx.sql, config: ctx.config });
const noon = (date: string) => zonedTime(date, 12, 0, ctx.config.timezone);

const publish = async (code: string, patch: Partial<Benefit>) => {
  await edit(code, patch);
  return ok<Benefit>(setStatus(code, 'published'));
};
const member = async (name: string) => (await createMember(ctx, name)).id;
/** 这位名下某种券一共发过几张（用没用都算） */
const got = async (id: number, t: string) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM coupons WHERE member_id = ${id} AND template_id = ${tpl[t]!.id}`)[0]!.n;
const events = async (id: number): Promise<GradeEventRow[]> => (await gradeOf(id)).events;
const gradeNow = async (id: number) => (await gradeOf(id)).state.grade;
/** 充到这一档会不会写「不再发」：充值页核对收款时看的就是它 */
const noteFor = async (id: number, grade: number) => (await gradeOf(id)).giftNotes.find((x) => x.grade === grade)?.text ?? null;
/** 退储值：店员经办、店主当场授权 */
const refund = async (id: number, amount?: number) => {
  const p = await ok<MemberRefundPlan>(api(ctx.app, ctx.clerk, 'GET', `/api/members/${id}/refund-plan${amount ? `?amount=${amount}` : ''}`));
  const g = await ok<{ grantId: string }>(
    api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'owner', password: PASSWORD, purpose: 'member_refund', scope: { memberId: id, amount: p.amount } }),
  );
  await ok(
    api(ctx.app, ctx.clerk, 'POST', `/api/members/${id}/refunds`, {
      clientKey: randomUUID(),
      amount: p.amount,
      expectedBonus: p.bonus,
      lines: p.lines.map((l) => ({ source: l.source, id: l.id, method: l.method ?? 'cash', amount: l.amount, ref: l.method && l.method !== 'cash' ? `TK-${l.id}` : '' })),
      reason: '客人不充了',
      grantId: g.grantId,
    }),
  );
};
const adjust = async (id: number, grade: number) =>
  ok(
    api(ctx.app, ctx.owner, 'POST', `/api/members/${id}/grade`, {
      clientKey: randomUUID(),
      grade,
      tier: grade === 0 ? null : 0,
      reason: '店主核对后调整',
      expectedVersion: (await gradeOf(id)).version,
    }),
  );
const merge = async (source: number, target: number) => {
  const coupons = (await ok<{ coupons: { id: number; state: string }[] }>(api(ctx.app, ctx.owner, 'GET', `/api/members/${source}/coupons`))).coupons;
  for (const c of coupons.filter((x) => x.state === 'available')) await ok(api(ctx.app, ctx.owner, 'POST', `/api/coupons/${c.id}/void`, { reason: '合并档案，补发给新档案' }));
  const c = await ok<{ principal: number; bonus: number }>(api(ctx.app, ctx.owner, 'GET', `/api/members/${source}/merge-check?targetId=${target}`));
  const body = { clientKey: randomUUID(), targetId: target, reason: '同一个人换手机号又建了一份', expectedPrincipal: c.principal, expectedBonus: c.bonus };
  await ok(api(ctx.app, ctx.owner, 'POST', `/api/members/${source}/merge`, body));
};
const allChecksOk = async () => expectAllOk([...(await membershipChecks(ctx.sql)), ...(await benefitChecks(ctx.sql))]);

beforeAll(async () => {
  ctx = await setup();
  today = businessDateOf(new Date(), ctx.config.timezone, await pinBusinessDayAwayFromNow(ctx));
  owner = { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false };
  // 赠金设成 0：升档只看充值，消费、退款的数好对
  const r = await rules();
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...r, firstRechargeMinCents: yuan(1_000), topUpMinCents: yuan(1_000), grades: r.grades.map((g) => ({ ...g, bonusBp: 0 })) }));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/benefits/import'));
  for (const name of ['升级礼', '首充礼', '保级礼', '月券', '规则升级礼', '充值赠券']) tpl[name] = await addCouponTemplate(ctx, { name, kind: 'cash', faceValue: 5_000 });
  await publish('QY-052', { templateId: tpl['升级礼']!.id, quantity: 2, tierQuantities: [] });
  await publish('QY-051', { templateId: tpl['首充礼']!.id, quantity: 1, tierQuantities: [] });
  await publish('QY-053', { templateId: tpl['保级礼']!.id, quantity: 1, tierQuantities: [] });
  await publish('QY-040', { templateId: tpl['月券']!.id, startGrade: 2, startTier: 0, quantity: 1, tierQuantities: [{ grade: 3, tier: 0, quantity: 3 }] });
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { clientKey: randomUUID(), kind: 'level_up', level: 2, templateId: tpl['规则升级礼']!.id, quantity: 1 }));
}, 60_000);
afterAll(async () => ctx?.close());

test('退储值掉档、再充回来', async ({ step }) => {
  await step('充退三轮只发第一次那份；充值前、充值后、会员页都写明这次不再发；已经发的不收回', async () => {
    const m = await member('充退三轮');
    expect(await noteFor(m, 2), '没退过的不提示').toBeNull();
    await recharge(m, L2);
    expect(await got(m, '升级礼')).toBe(2);
    expect((await events(m))[0]).toMatchObject({ kind: 'recharge_up', reason: '' });
    for (const round of [2, 3]) {
      await refund(m);
      expect(await gradeNow(m)).toBe(0);
      expect.soft(await noteFor(m, 2), '充值页核对收款时就写').toBe(NOTE);
      const done = await ok<Extract<OperationResult, { type: 'recharge' }>>(api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m, L2, 0, { bonusMode: 'auto' })));
      expect(await gradeNow(m)).toBe(2);
      expect.soft(await got(m, '升级礼'), `第 ${round} 轮`).toBe(2);
      const line = (await events(m)).find((e) => e.rechargeDocNo === done.recharge.docNo);
      expect.soft(line, '会员页的状态变化').toMatchObject({ kind: 'recharge_up', toGrade: 2, reason: NOTE });
    }
    // 首充礼、发券规则的升级礼照旧只有一份；月券这个月发过的不重复
    expect(await got(m, '首充礼')).toBe(1);
    expect(await got(m, '规则升级礼')).toBe(1);
    expect(await got(m, '月券')).toBe(1);
  });

  await step('充回更低的档、再一步步升回原来那档都不再发；升到比以前更高的档照旧发一份，别的权益照常', async () => {
    const m = await member('先高后低');
    await recharge(m, L3);
    expect(await got(m, '升级礼')).toBe(2);
    await refund(m);
    await recharge(m, L2);
    expect(await gradeNow(m)).toBe(2);
    expect.soft(await got(m, '升级礼'), 'L2 比发过的 L3 低').toBe(2);
    await recharge(m, L3 - L2);
    expect(await gradeNow(m)).toBe(3);
    expect.soft(await got(m, '升级礼'), '升回 L3').toBe(2);
    expect(await noteFor(m, 4), 'L4 没到过').toBeNull();
    await recharge(m, L4 - L3);
    expect(await gradeNow(m)).toBe(4);
    expect(await got(m, '升级礼'), 'L4 是新档').toBe(4);
    expect((await events(m))[0]).toMatchObject({ toGrade: 4, reason: '' });
    expect(await got(m, '月券'), '按月的券照原来的补差额').toBe(3);
  });

  await step('只退一部分、只掉一档的也算；小程序线上充值同一套', async () => {
    const m = await member('退一部分');
    await recharge(m, L3);
    await refund(m, L3 - L2);
    expect(await gradeNow(m)).toBe(2);
    await ctx.sql.begin((tx) => rechargeOnline(tx, deps(), { memberId: m, paidAmount: L3 - L2, planId: null, paymentRef: `WX-${randomUUID()}`, orderNo: 'MP-JD9' }));
    expect(await gradeNow(m)).toBe(3);
    expect.soft(await got(m, '升级礼')).toBe(2);
    expect.soft((await events(m))[0]).toMatchObject({ kind: 'recharge_up', toGrade: 3, reason: NOTE });
  });

  await step('上次升档时升级礼还没开始发：退了再充补上这一份，再来一轮就不发了', async () => {
    await ok(setStatus('QY-052', 'paused'));
    const m = await member('上次没发成');
    await recharge(m, L2);
    expect(await got(m, '升级礼')).toBe(0);
    await refund(m);
    await ok(setStatus('QY-052', 'published'));
    expect(await noteFor(m, 2)).toBeNull();
    await recharge(m, L2);
    expect(await got(m, '升级礼')).toBe(2);
    await refund(m);
    await recharge(m, L2);
    expect.soft(await got(m, '升级礼')).toBe(2);
  });
  await allChecksOk();
});

test('合并过的会员：旧档案发过的也算', async ({ step }) => {
  await step('旧档案拿过升级礼、退了储值，合并到新档案再充回同一档不再发；新档案合并以前自己的降档不影响', async () => {
    const source = await member('旧档案');
    await recharge(source, L3);
    await refund(source);
    const target = await member('新档案');
    await adjust(target, 1);
    await adjust(target, 0);
    await merge(source, target);
    expect.soft(await noteFor(target, 3)).toBe(NOTE);
    await recharge(target, L3);
    expect(await gradeNow(target)).toBe(3);
    expect.soft(await got(target, '升级礼')).toBe(0);
    await recharge(target, L4 - L3);
    expect(await got(target, '升级礼'), '比旧档案更高的新档照发').toBe(2);
  });

  await step('合并以后店主手动调低、再充上来：新的一次，照旧发', async () => {
    const source = await member('旧档案也退过');
    await recharge(source, L3);
    await refund(source);
    const target = await member('新档案手动调低');
    await merge(source, target);
    await adjust(target, 1);
    await adjust(target, 0);
    await recharge(target, L3);
    expect(await gradeNow(target)).toBe(3);
    expect(await got(target, '升级礼')).toBe(2);
  });
  await allChecksOk();
});

test('照旧发升级礼的情形', async ({ step }) => {
  await step('一次连升几档发一份；接着消费升阶、充到下一档各发一份；退储值掉过档的，消费升阶也照发', async () => {
    const m = await member('连升几档');
    await recharge(m, L2);
    await ok(api(ctx.app, ctx.owner, 'POST', '/api/consumptions', consumeBody(m, yuan(3_000))));
    expect((await gradeOf(m)).state).toMatchObject({ grade: 2, tier: 1 });
    expect(await got(m, '升级礼')).toBe(4);
    await recharge(m, L3 - L2);
    expect(await got(m, '升级礼')).toBe(6);

    const back = await member('掉档后升阶');
    await recharge(back, L2);
    await refund(back);
    await recharge(back, L2);
    await ok(api(ctx.app, ctx.owner, 'POST', '/api/consumptions', consumeBody(back, yuan(3_000))));
    expect((await gradeOf(back)).state).toMatchObject({ grade: 2, tier: 1 });
    const tierUps = await ctx.sql`SELECT 1 FROM benefit_grants WHERE member_id = ${back} AND event_key LIKE 'tier_up:%'`;
    expect(tierUps).toHaveLength(1);
  });

  await step('店主手动调低以后再充上来照旧发（就算以前退过储值）；手动调整本身不发', async () => {
    const m = await member('手动调低');
    await recharge(m, L2);
    await refund(m);
    await recharge(m, L2);
    expect.soft(await got(m, '升级礼')).toBe(2);
    await adjust(m, 0);
    expect(await noteFor(m, 2)).toBeNull();
    // 滚动累计还有 1 万，再充一笔就回到 L2
    const before = await got(m, '升级礼');
    await recharge(m, L1);
    expect(await gradeNow(m)).toBe(2);
    expect((await got(m, '升级礼')) - before).toBe(2);
    await adjust(m, 4);
    expect((await got(m, '升级礼')) - before, '手动调整不发升级礼').toBe(2);
  });

  await step('充值赠券每一笔照送', async () => {
    const plan = (await ok<Catalog>(api(ctx.app, ctx.owner, 'POST', '/api/plans', { name: '一万套餐', payAmount: L2, bonusAmount: 0 }))).plans.find((p) => p.name === '一万套餐')!;
    await ok(api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { clientKey: randomUUID(), kind: 'recharge', planId: plan.id, templateId: tpl['充值赠券']!.id, quantity: 1 }));
    const m = await member('充套餐');
    for (let i = 0; i < 2; i++) {
      await ok(api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m, L2, 0, { planId: plan.id, bonusMode: 'auto' })));
      if (i === 0) await refund(m);
    }
    expect(await got(m, '充值赠券')).toBe(2);
  });

  await step('到期没保住降下来、再充上去算新的一次（就算以前退过储值）；保级礼照发', async () => {
    const expired = await member('到期降档');
    const refunded = await member('先退后到期');
    const kept = await member('保级');
    for (const id of [expired, refunded]) await recharge(id, L3);
    await refund(refunded, L3 - L2);
    await recharge(kept, L2);
    await ok(api(ctx.app, ctx.owner, 'POST', '/api/consumptions', consumeBody(kept, yuan(6_000))));
    const due = shiftDate((await gradeOf(expired)).state.cycleEnd!, 1);
    expect(await runMembershipDaily(deps(), noon(due))).toMatchObject({ error: null });
    expect(await got(kept, '保级礼')).toBe(1);
    const raw = async (id: number) => (await ctx.sql<{ grade: number }[]>`SELECT grade FROM members WHERE id = ${id}`)[0]!.grade;
    expect([await raw(expired), await raw(refunded)]).toEqual([2, 1]);
    for (const id of [expired, refunded]) {
      await rechargeAt(deps(), rechargeBody(id, L3, 0, { bonusMode: 'auto' }) as never, { actor: owner, at: noon(shiftDate(due, 1)) });
      expect(await raw(id)).toBe(3);
      expect(await got(id, '升级礼'), '到期降档再升是新的一次').toBe(4);
    }
  });
  await allChecksOk();
});
