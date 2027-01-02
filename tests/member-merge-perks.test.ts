// 合并会员以后，权益与券按同一个人算（docs/MEMBERSHIP_FINISH.md 第 4 节）。这份拦的是：
//   · 来源会员这一期的月券、年券、生日礼、会员挑战已经发过，合并以后自动发放又给目标会员发一整份；
//   · 服务次数、邀请体验、赠送会籍的次数与受邀间隔，合并以后从头数；页面写的已用次数与提交时的核对对不上；
//   · 来源会员还有没用完的次卡也能合并，次数留在停用的旧档案上；
//   · 生日礼、批量发券正发着的时候合并，券落到合并掉的旧档案上。
// 对照：没合并过的会员张数、去重键、次数都和原来一样；下一期照常发；已用完、过期的次卡不拦。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { periodEnd, type Benefit, type MemberBenefits } from '../src/shared/benefits';
import { businessDateOf, zonedTime } from '../src/shared/business-date';
import type { CountCardType } from '../src/shared/count-cards';
import type { CouponTemplate, MemberCoupons } from '../src/shared/coupons';
import { shiftDate } from '../src/shared/labels';
import type { MergeCheck } from '../src/shared/member-admin';
import type { TrialOptions } from '../src/shared/trials';
import type { Actor } from '../src/server/lib/context';
import { benefitChecks, runBenefitsDaily, runVisitChallenges } from '../src/server/modules/benefits';
import { importOpeningCountCards } from '../src/server/modules/count-cards';
import { processCampaign } from '../src/server/modules/coupon-campaigns';
import { issueBirthdayCoupons } from '../src/server/modules/coupons';
import { checkout, previewCheckout } from '../src/server/modules/frontdesk/checkout';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { memberMergeChecks } from '../src/server/modules/member-admin';
import { trialChecks } from '../src/server/modules/member-trials';
import { benefitKit } from './benefit-kit';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { addCouponTemplate, addItem, seqTag } from './desk-kit';
import { api, holdLock, ok, setup, waitForLockWaiters, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
/** 生日礼提前 3 天到账：后天生日的今天就该发（1992 是闰年，2 月 29 日也在） */
let birthday: string;
const tpl: Record<string, CouponTemplate> = {};
const yuan = (n: number) => n * 100;
const { edit, setStatus, rules, recharge } = benefitKit(() => ctx);
const jobs = () => ({ sql: ctx.sql, config: ctx.config });
const daily = (date: string) => runBenefitsDaily(jobs(), zonedTime(date, 12, 0, ctx.config.timezone));

const publish = async (code: string, patch: Partial<Benefit>) => {
  await edit(code, patch);
  return ok<Benefit>(setStatus(code, 'published'));
};
let seq = 0;
const phoneNo = (n: number) => `1992266${String(n).padStart(4, '0')}`;
/** 新会员，充到给定金额（L1 = 5 千、L3 = 3 万、L4 = 5 万） */
const member = async (name: string, paidYuan = 0, extra: Record<string, unknown> = {}) => {
  const phone = phoneNo(++seq);
  const { id } = await ok<{ id: number }>(api(ctx.app, ctx.clerk, 'POST', '/api/members', { name, phone, ...extra }), 201);
  if (paidYuan) await recharge(id, yuan(paidYuan));
  return { id, phone };
};
const couponsOf = async (id: number) => (await ok<MemberCoupons>(api(ctx.app, ctx.owner, 'GET', `/api/members/${id}/coupons`))).coupons;
const givenBy = async (id: number, t: CouponTemplate) => (await couponsOf(id)).filter((c) => c.templateId === t.id).length;
/** 会员权益的发放记录（连去重键一起看：没合并过的一个字都不能变） */
const grantsOf = (id: number) =>
  ctx.sql<{ code: string; key: string; quantity: number; target: number | null; dedupeKey: string }[]>`
    SELECT b.code, coalesce(g.period_key, g.event_key) AS key, g.quantity, g.target, g.dedupe_key
    FROM benefit_grants g JOIN benefits b ON b.id = g.benefit_id WHERE g.member_id = ${id} ORDER BY g.id`;
const itemOf = async (id: number, code: string) => (await ok<MemberBenefits>(api(ctx.app, ctx.clerk, 'GET', `/api/members/${id}/benefits`))).items.find((i) => i.code === code)!;
const useOnce = (id: number, benefitId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/members/${id}/benefit-uses`, { clientKey: randomUUID(), benefitId, quantity: 1, note: '' });

const mergeCheck = (source: number, target: number) => ok<MergeCheck>(api(ctx.app, ctx.owner, 'GET', `/api/members/${source}/merge-check?targetId=${target}`));
const merge = async (source: number, target: number) => {
  const c = await mergeCheck(source, target);
  return api(ctx.app, ctx.owner, 'POST', `/api/members/${source}/merge`, {
    clientKey: randomUUID(),
    targetId: target,
    reason: '同一个人换手机号又建了一份',
    expectedPrincipal: c.principal,
    expectedBonus: c.bonus,
  });
};
/** 照文档的办法：旧档案上能用的券先作废，再并进一份新档案；返回新档案 */
const mergeIntoNew = async (source: number, name: string, extra: Record<string, unknown> = {}) => {
  for (const c of (await couponsOf(source)).filter((x) => x.state === 'available')) await ok(api(ctx.app, ctx.owner, 'POST', `/api/coupons/${c.id}/void`, { reason: '合并档案，补发给新档案' }));
  const target = await member(name, 0, extra);
  await ok(merge(source, target.id));
  return target;
};

beforeAll(async () => {
  ctx = await setup();
  today = businessDateOf(new Date(), ctx.config.timezone, await pinBusinessDayAwayFromNow(ctx));
  birthday = `1992-${shiftDate(today, 2).slice(5)}`;
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...(await rules()), firstRechargeMinCents: yuan(1000), topUpMinCents: yuan(1000) }));
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/settings', { countCardSales: true }));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/benefits/import'));
  await ok(api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 }));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/shifts', { openingCash: 100_000 }));
  for (const name of ['月券', '年券', '生日礼', '规则生日 L0', '规则生日 L1', '挑战礼', '手动补发']) tpl[name] = await addCouponTemplate(ctx, { name, kind: 'cash', faceValue: 5000 });
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { clientKey: randomUUID(), kind: 'birthday', templateId: tpl['规则生日 L1']!.id, level: 1, quantity: 1 }));
}, 60_000);
afterAll(async () => ctx?.close());

test('自动发的券与生日礼：来源会员这一期发过的不再给目标会员发', async ({ step }) => {
  let target = 0;
  await step('月券、年券：合并后当天的自动发放不再来一份，页面也写已发；同一期再升档只补差额；没合并过的照旧', async () => {
    const plain = (await member('没合并过的', 30_000)).id;
    const monthly = await publish('QY-040', {
      templateId: tpl['月券']!.id,
      startGrade: 2,
      startTier: 0,
      quantity: 1,
      tierQuantities: [
        { grade: 3, tier: 0, quantity: 2 },
        { grade: 4, tier: 0, quantity: 3 },
      ],
    });
    const yearly = await publish('QY-005', { templateId: tpl['年券']!.id, startGrade: 2, startTier: 0, quantity: 1, tierQuantities: [] });
    const source = (await member('旧档案', 30_000)).id;
    expect((await grantsOf(source)).map((g) => [g.code, g.quantity]).sort()).toEqual([
      ['QY-005', 1],
      ['QY-040', 2],
    ]);
    target = (await mergeIntoNew(source, '新档案')).id;
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/members/${target}/coupons`, { clientKey: randomUUID(), templateId: tpl['手动补发']!.id, quantity: 3, reason: '合并补发' }), 201);
    expect.soft(await itemOf(target, 'QY-040')).toMatchObject({ granted: 2, quantity: 2, available: 0, lastGrantDate: today });
    expect.soft(await itemOf(target, 'QY-005')).toMatchObject({ granted: 1, quantity: 1 });

    await daily(today);
    expect.soft(await grantsOf(target), '来源会员这一期的已经发过').toEqual([]);
    const month = today.slice(0, 7);
    const year = today.slice(0, 4);
    const key = (b: Benefit, id: number, period: string, q: number) => `benefit:${b.id}:${id}:${period}:q${q}`;
    const before = (await grantsOf(plain)).sort((a, b) => a.code.localeCompare(b.code));
    expect(before).toEqual([
      { code: 'QY-005', key: year, quantity: 1, target: 1, dedupeKey: key(yearly, plain, year, 1) },
      { code: 'QY-040', key: month, quantity: 2, target: 2, dedupeKey: key(monthly, plain, month, 2) },
    ]);
    expect(await itemOf(plain, 'QY-040')).toMatchObject({ granted: 2, quantity: 2, available: 2 });

    for (const id of [target, plain]) await recharge(id, yuan(20_000));
    expect
      .soft(
        (await grantsOf(target)).map((g) => [g.code, g.key, g.quantity]),
        '升到 L4 应得 3 张，来源发过 2 张，只补 1 张',
      )
      .toEqual([['QY-040', month, 1]]);
    expect((await grantsOf(plain)).at(-1)).toEqual({ code: 'QY-040', key: month, quantity: 1, target: 3, dedupeKey: key(monthly, plain, month, 3) });
    expect((await benefitChecks(ctx.sql)).filter((c) => !c.ok)).toEqual([]);
  });
  await step('会员权益的生日礼：来源今年的发过，目标今年不再发；没合并过的寿星照发一次', async () => {
    const plain = (await member('没合并过的寿星', 6000, { birthday })).id;
    await publish('QY-020', { templateId: tpl['生日礼']!.id, startGrade: 1, startTier: 0, quantity: 1 });
    const source = (await member('旧档案寿星', 6000, { birthday })).id;
    expect(await givenBy(source, tpl['生日礼']!)).toBe(1);
    const merged = (await mergeIntoNew(source, '新档案寿星', { birthday })).id;
    await daily(today);
    expect.soft(await givenBy(merged, tpl['生日礼']!)).toBe(0);
    expect(await givenBy(plain, tpl['生日礼']!)).toBe(1);
  });
  await step('发券规则的生日礼：来源今年这条规则发过，目标不再发；没合并过的照发一次', async () => {
    const source = (await member('规则旧寿星', 6000, { birthday })).id;
    const plain = (await member('规则寿星', 6000, { birthday })).id;
    await issueBirthdayCoupons(jobs());
    expect(await givenBy(source, tpl['规则生日 L1']!)).toBe(1);
    const merged = (await mergeIntoNew(source, '规则新寿星', { birthday })).id;
    await issueBirthdayCoupons(jobs());
    expect.soft(await givenBy(merged, tpl['规则生日 L1']!)).toBe(0);
    expect(await givenBy(plain, tpl['规则生日 L1']!)).toBe(1);
  });
  await step('会员挑战：来源这个月到店满 2 天送过，目标这个月再到店 2 天也不再送；没合并过的照送一次', async () => {
    await ok(api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'H', from: 1, to: 6, width: 3, zone: 'male' }));
    await publish('QY-057', { templateId: tpl['挑战礼']!.id, startGrade: 0, startTier: null, visitTarget: 2 });
    // 上个月 10–14 日的几次到店（门店的钟在今天，用模块按那一刻的时间接待、结账）
    const lastMonth = shiftDate(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
    const at = (day: number, hour: number) => zonedTime(`${lastMonth}-${day}`, hour, 0, ctx.config.timezone);
    const actor: Actor = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false };
    let tag = 0;
    const visit = async (memberId: number, day: number) => {
      const r = await checkin(ctx, { clientKey: randomUUID(), guests: [{ tagCode: seqTag('H', ++tag), zone: 'male', memberId }] }, { actor, at: at(day, 12) });
      const id = r.visits[0]!.id;
      const total = (await previewCheckout(ctx, [id], at(day, 13))).totalAmount;
      await checkout(ctx, { clientKey: randomUUID(), visitIds: [id], expectedTotal: total, payments: [{ method: 'cash', amount: total }] }, { actor, at: at(day, 13) });
    };
    const source = (await member('挑战旧档案')).id;
    for (const day of [10, 11]) await visit(source, day);
    expect(await runVisitChallenges(ctx, at(11, 20))).toEqual({ members: 1, coupons: 1 });
    const merged = (await mergeIntoNew(source, '挑战新档案')).id;
    const plain = (await member('没合并过的挑战')).id;
    for (const id of [merged, plain]) for (const day of [13, 14]) await visit(id, day);
    expect.soft(await runVisitChallenges(ctx, at(14, 20))).toEqual({ members: 1, coupons: 1 });
    expect.soft(await givenBy(merged, tpl['挑战礼']!)).toBe(0);
    expect(await givenBy(plain, tpl['挑战礼']!)).toBe(1);
  });
  await step('下一期按新的档阶照常发，张数与去重键同没合并过的一样；自检全过', async () => {
    const first = shiftDate(periodEnd('month', today), 1);
    const month = first.slice(0, 7);
    await daily(first);
    const next = (await grantsOf(target)).filter((g) => g.key === month);
    expect(next.map(({ code, quantity, target: t, dedupeKey }) => [code, quantity, t, dedupeKey.split(':').slice(2).join(':')])).toEqual([['QY-040', 3, 3, `${target}:${month}:q3`]]);
    expect([...(await benefitChecks(ctx.sql)), ...(await memberMergeChecks(ctx.sql))].filter((c) => !c.ok)).toEqual([]);
  });
});

test('登记使用、邀请体验、赠送会籍的次数：合并以后接着数，页面写的与提交时核对的是同一个数', async ({ step }) => {
  await step('服务类：来源本月用完了，目标当场不能再登记；旧档案上登记错的作废以后能登记', async () => {
    const svc = await publish('QY-029', { startGrade: 1, startTier: 0, period: 'month', quantity: 1 });
    const source = (await member('护理旧档案', 6000)).id;
    const use = await ok<{ use: { id: number } }>(useOnce(source, svc.id), 201);
    const own = await useOnce(source, svc.id);
    expect(own.body.error).toMatchObject({ code: 'BENEFIT_LIMIT', message: `「${svc.name}」本月已用 1 次，上限 1 次，已经用完` });
    const target = (await mergeIntoNew(source, '护理新档案')).id;
    expect.soft(await itemOf(target, 'QY-029')).toMatchObject({ used: 1, quantity: 1 });
    const again = await useOnce(target, svc.id);
    expect.soft(again.body.error?.code, JSON.stringify(again.body)).toBe('BENEFIT_LIMIT');
    // 新档案自己没有登记过：写明是合并过来的那份用的，不然前台以为系统算错了
    expect.soft(again.body.error?.message).toContain('含合并过来的档案用的 1 次');
    const listed = (await ok<MemberBenefits>(api(ctx.app, ctx.clerk, 'GET', `/api/members/${target}/benefits`))).uses.map((u) => u.id);
    expect.soft(listed, '使用登记里看得到占着次数的那一条').toContain(use.use.id);
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/benefit-uses/${use.use.id}/void`, { reason: '登记错了人' }));
    if (again.status === 422) await ok(useOnce(target, svc.id), 201);
    expect(await itemOf(target, 'QY-029')).toMatchObject({ used: 1 });
    await ok(useOnce((await member('没合并过的护理', 6000)).id, svc.id), 201);
  });
  const options = (id: number, phone?: string) => ok<TrialOptions>(api(ctx.app, ctx.clerk, 'GET', `/api/members/${id}/trial-options${phone ? `?phone=${phone}` : ''}`));
  const start = (id: number, kind: 'invite' | 'gift', phone: string) => api(ctx.app, ctx.clerk, 'POST', `/api/members/${id}/trials`, { clientKey: randomUUID(), kind, phone });
  await step('邀请体验：来源本月邀请过，目标本月不能再邀请；没合并过的照样能邀请', async () => {
    const [a, b] = [await member('受邀甲'), await member('受邀乙')];
    const source = (await member('邀请旧档案', 30_000)).id;
    await ok(start(source, 'invite', a.phone), 201);
    const target = (await mergeIntoNew(source, '邀请新档案')).id;
    expect.soft((await options(target)).invite).toMatchObject({ allowed: false, used: 1, limit: 1, reason: expect.stringContaining('含合并过来的档案发起的 1 次') });
    const again = await start(target, 'invite', b.phone);
    expect.soft(again.body.error?.code, JSON.stringify(again.body)).toBe('TRIAL_NOT_ALLOWED');
    const plain = (await member('没合并过的邀请人', 30_000)).id;
    await ok(start(plain, 'invite', (await member('受邀丙')).phone), 201);
    expect((await options(plain)).invite.reason).toBe('本月已邀请 1 次，每位会员每月 1 次');
  });
  await step('赠送会籍：来源本期送过，目标不能再送；撤销那次赠送、腾出次数以后能送', async () => {
    await publish('QY-042', { startGrade: 2, startTier: 0, period: 'month', quantity: 1, tierQuantities: [] });
    const [a, b] = [await member('受赠甲'), await member('受赠乙')];
    const source = (await member('赠送旧档案', 30_000)).id;
    const sent = await ok<{ trial: { id: number } }>(start(source, 'gift', a.phone), 201);
    const target = (await mergeIntoNew(source, '赠送新档案')).id;
    expect.soft((await options(target)).gift).toMatchObject({ allowed: false, used: 1, limit: 1 });
    const again = await start(target, 'gift', b.phone);
    expect.soft(again.body.error?.code, JSON.stringify(again.body)).toBe('TRIAL_NOT_ALLOWED');
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/member-trials/${sent.trial.id}/cancel`, { reason: '送错了人' }));
    if (again.status === 422) await ok(start(target, 'gift', b.phone), 201);
  });
  await step('受邀间隔：来源前几天被邀请过，目标间隔没满不能再受邀；没受邀过的不受影响', async () => {
    const inviter = (await member('观澜邀请人', 30_000)).id;
    const source = (await member('受邀过的旧档案')).id;
    // 20 天前开始、已经到期的一次（发起接口只能从今天起，直接写库）
    await ctx.sql`
      INSERT INTO member_trials (member_id, kind, grade, tier, starts_on, ends_on, inviter_id, business_date, staff_id, client_key, request_hash, status, ended_on)
      VALUES (${source}, 'invite', 2, 0, ${shiftDate(today, -20)}, ${shiftDate(today, -14)}, ${inviter}, ${shiftDate(today, -20)}, ${ctx.ownerId}, ${randomUUID()}, ${'a'.repeat(64)},
              'expired', ${shiftDate(today, -13)})`;
    const target = await mergeIntoNew(source, '受邀过的新档案');
    const plain = await member('没受邀过的');
    // 邀请人本月的次数在上个月用的不算：这里只看受邀人的核对
    const from = (await ok<{ trialInvitesPerMonth: number }>(api(ctx.app, ctx.clerk, 'GET', '/api/membership/rules'))).trialInvitesPerMonth;
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...(await rules()), trialInvitesPerMonth: 5 }));
    try {
      expect.soft((await options(inviter, target.phone)).invitee?.problems?.invite).toContain('12 个月内已被邀请或赠送过');
      const again = await start(inviter, 'invite', target.phone);
      expect.soft(again.body.error?.code, JSON.stringify(again.body)).toBe('TRIAL_INVITEE');
      expect((await options(inviter, plain.phone)).invitee?.problems?.invite).toBeNull();
      await ok(start(inviter, 'invite', plain.phone), 201);
    } finally {
      await ok(api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...(await rules()), trialInvitesPerMonth: from }));
    }
    expect([...(await trialChecks(ctx.sql)), ...(await benefitChecks(ctx.sql))].filter((c) => !c.ok)).toEqual([]);
  });
});

test('来源会员的次卡：没用完的先拦住；用完、过期、退了的不拦', async ({ step }) => {
  let type: CountCardType;
  const sell = async (memberId: number) =>
    (
      await ok<{ card: { id: number; version: number } }>(
        api(ctx.app, ctx.clerk, 'POST', '/api/count-cards', { clientKey: randomUUID(), memberId, typeId: type.id, expectedVersion: type.version, expectedPrice: type.price, method: 'cash' }),
      )
    ).card;
  const refund = (card: { id: number; version: number }) =>
    api(ctx.app, ctx.owner, 'POST', `/api/count-cards/${card.id}/refund`, { clientKey: randomUUID(), expectedVersion: card.version, amount: 40_000, method: 'cash', reason: '合并档案先退旧卡' });
  await step('核对写明几张、共剩几次，合并被拒；退卡以后能合并', async () => {
    const food = await addItem(ctx, { name: '合并果盘', category: '水吧', price: 10_000 });
    const types = await ok<CountCardType[]>(api(ctx.app, ctx.owner, 'POST', '/api/admin/count-card-types', { name: '果盘五次卡', itemIds: [food], uses: 5, price: 40_000, validDays: 365 }));
    type = types.find((t) => t.name === '果盘五次卡')!;
    const [source, target] = [(await member('次卡旧档案')).id, (await member('次卡新档案')).id];
    const card = await sell(source);
    expect.soft((await mergeCheck(source, target)).problems).toEqual(['「次卡旧档案」还有 1 张没用完的次卡（共剩 5 次）：先用掉或退卡再合并']);
    const blocked = await merge(source, target);
    expect(blocked.body.error?.code, JSON.stringify(blocked.body)).toBe('MERGE_BLOCKED');
    // 目标会员名下的次卡不影响合并
    await sell(target);
    await ok(refund(card));
    await ok(merge(source, target));
  });
  await step('售价是 0 的旧次卡退不出钱：提示里写明请先用掉', async () => {
    const source = await member('旧系统次卡');
    const target = (await member('旧系统次卡新档')).id;
    const row = { line: 2, memberNo: '', phone: source.phone, name: '旧果盘卡', items: '合并果盘', tickets: '', totalUses: 10, remaining: 3, price: 0, expiresOn: null };
    expect((await importOpeningCountCards(ctx, [row], { operatorId: ctx.ownerId, apply: true, batch: '用例' })).ok).toBe(1);
    expect.soft((await mergeCheck(source.id, target)).problems).toEqual(['「旧系统次卡」还有 1 张没用完的次卡（共剩 3 次）：先用掉或退卡再合并（其中 1 张售价是 0，退卡退不出钱，请先用掉）']);
  });
  await step('过了有效期的不拦；已经合并掉的旧档案名下还有次卡的，照样能退', async () => {
    const [source, target] = [(await member('过期次卡旧档')).id, (await member('过期次卡新档')).id];
    const card = await sell(source);
    await ctx.sql`UPDATE count_cards SET expires_on = ${shiftDate(today, -1)} WHERE id = ${card.id}`;
    await ok(merge(source, target));
    // 以前合并时没拦住的就是这个样子：卡在停用的旧档案上，还有次数
    await ctx.sql`UPDATE count_cards SET expires_on = ${shiftDate(today, 30)} WHERE id = ${card.id}`;
    await ok(refund(card));
  });
});

test('正在发券的时候合并：券不落到合并掉的旧档案上', async ({ step }) => {
  /** 已经合并掉、名下却有能用的券的会员：客人看不到也用不了 */
  const stranded = async (id: number) =>
    (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM coupons c JOIN members m ON m.id = c.member_id WHERE m.id = ${id} AND m.merged_into_id IS NOT NULL AND c.status = 'available'`)[0]!
      .n;
  const lockCounter = (docType: string) => holdLock(ctx.sql, (tx) => tx`SELECT 1 FROM doc_counters WHERE doc_type = ${docType} AND business_date = ${today} FOR UPDATE`);

  await step('生日礼：这一页读完以后才合并的不发；读完以后才升档的不按旧档级发，下一轮按新档级发', async () => {
    await ok(api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { clientKey: randomUUID(), kind: 'birthday', templateId: tpl['规则生日 L0']!.id, level: 0, quantity: 1 }));
    const head = (await member('排在前面的寿星', 0, { birthday })).id;
    const source = (await member('发放中的旧档案', 0, { birthday })).id;
    const upgraded = (await member('发放中升档的', 0, { birthday })).id;
    const target = (await member('发放中的新档案')).id;
    // 前面那位正被别的收银台锁着：发放停在他这里，后面两位已经读进来了
    const free = await holdLock(ctx.sql, (tx) => tx`SELECT id FROM members WHERE id = ${head} FOR UPDATE`);
    const pending = issueBirthdayCoupons(jobs());
    try {
      await waitForLockWaiters(ctx.sql, 1);
      await ok(merge(source, target));
      // 刚升到 L1 的样子直接写库：真去充值会接着发升档的券，和停着的发放抢同一个单号
      await ctx.sql`UPDATE members SET grade = 1, tier = 0, cycle_start = ${today}, cycle_end = ${shiftDate(today, 364)} WHERE id = ${upgraded}`;
    } finally {
      await free();
      await pending;
    }
    expect.soft(await stranded(source)).toBe(0);
    expect(await givenBy(head, tpl['规则生日 L0']!)).toBe(1);
    await issueBirthdayCoupons(jobs());
    expect.soft([await givenBy(upgraded, tpl['规则生日 L0']!), await givenBy(upgraded, tpl['规则生日 L1']!)]).toEqual([0, 1]);
  });

  const tagged = async (ids: number[], tag: string) => {
    await api(ctx.app, ctx.owner, 'POST', '/api/member-tags', { clientKey: randomUUID(), groupName: '活动', name: tag });
    const [t] = await ctx.sql<{ id: number }[]>`SELECT id FROM member_tags WHERE name = ${tag}`;
    for (const id of ids) {
      const m = await ok<{ name: string; phone: string }>(api(ctx.app, ctx.owner, 'GET', `/api/members/${id}`));
      await ok(api(ctx.app, ctx.owner, 'PUT', `/api/members/${id}`, { name: m.name, phone: m.phone, gender: null, birthday: null, note: '', tagIds: [Number(t!.id)] }));
    }
    return Number(t!.id);
  };
  await step('批量发券先拿到这一批会员：合并等它写完，看到能用的券就拒绝', async () => {
    const [head, source, target] = [(await member('批量甲')).id, (await member('批量旧档案')).id, (await member('批量新档案')).id];
    const tagId = await tagged([head, source], '先发后并');
    const free = await lockCounter('coupon_issue');
    const pending = api(ctx.app, ctx.owner, 'POST', '/api/coupons/campaigns', {
      clientKey: randomUUID(),
      templateId: tpl['手动补发']!.id,
      quantity: 1,
      audience: { tagIds: [tagId] },
      reason: '周年回馈',
      notifySms: false,
      notifyPopup: true,
    });
    let merging: ReturnType<typeof merge>;
    try {
      await waitForLockWaiters(ctx.sql, 1);
      merging = merge(source, target);
      // 排到锁后面（修好以后），或没人拦着、已经并完了（原来）
      await Promise.race([waitForLockWaiters(ctx.sql, 2).catch(() => undefined), merging]);
    } finally {
      await free();
    }
    const [sent, merged] = [await pending, await merging];
    expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
    expect.soft(await stranded(source)).toBe(0);
    expect.soft(merged.body.error?.code, JSON.stringify(merged.body)).toBe('MERGE_BLOCKED');
    expect(await givenBy(head, tpl['手动补发']!)).toBe(1);
  });
  await step('合并先锁住两位会员：批量发券等它提交，跳过这一位并写明原因，其余照发', async () => {
    const [head, source, target] = [(await member('续发甲')).id, (await member('续发旧档案')).id, (await member('续发新档案')).id];
    // 名单定了、还没发的发券单（请求断了、等每分钟的任务接着发的就是这样）
    const [c] = await ctx.sql<{ id: number }[]>`
      INSERT INTO coupon_campaigns (campaign_no, template_id, quantity, audience, reason, notify_sms, notify_popup, status, targeted, client_key, created_by, business_date)
      VALUES ('PF-RESUME', ${tpl['手动补发']!.id}, 1, ${ctx.sql.json({ grades: [], tagIds: [], tagMode: 'any', tagNames: [] })}, '续发没发完的', false, false, 'issuing', 2, ${randomUUID()}, ${ctx.ownerId}, ${today})
      RETURNING id`;
    await ctx.sql`INSERT INTO coupon_campaign_members (campaign_id, member_id) SELECT ${c!.id}, unnest(${[head, source]}::bigint[])`;
    const free = await lockCounter('member_merge');
    const merging = merge(source, target);
    let sending: ReturnType<typeof processCampaign>;
    try {
      await waitForLockWaiters(ctx.sql, 1);
      sending = processCampaign(jobs(), Number(c!.id));
      await waitForLockWaiters(ctx.sql, 2);
    } finally {
      await free();
    }
    const merged = await merging;
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    await sending;
    expect.soft(await stranded(source)).toBe(0);
    const rows = await ctx.sql<{ memberId: number; status: string; skipReason: string | null }[]>`
      SELECT member_id, status, skip_reason FROM coupon_campaign_members WHERE campaign_id = ${c!.id} ORDER BY member_id`;
    expect.soft(rows.map((r) => [Number(r.memberId), r.status, r.skipReason])).toEqual([
      [head, 'issued', null],
      [source, 'skipped', '会员已合并到另一位'],
    ]);
  });
});
