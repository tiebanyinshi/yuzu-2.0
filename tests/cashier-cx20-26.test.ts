// 收银台改版 ⑥ 团队（店主 2026-12-07 CX20–CX26，docs/CASHIER_REVAMP.md 第 12 节；迁移 939 / 940）
//   · CX20 / CX21 团员离场走结账：自付的当场收（与离场同一个操作编号、同一个事务），挂主的记在团里由主手牌最后一起结；没有自付的直接放牌、
//     门票停表，不出 ¥0 的单；页面看到的转给主手牌、自己付的金额对不上拒绝；
//   · CX22 主手牌最后结（TEAM_MASTER_LAST / TEAM_SETTLE_TOGETHER 照旧）；
//   · CX23 负责人先离场：只限主手牌、走了不能回来、门票停表；定金按估的数（套餐价 × 人数与全团应收取大的）收，能多收不能少收；
//     预授权登记、做单必须填完成参考号、撤销、只追加或带状态、进日报、到期提醒；
//   · CX24 负责人走后挂主超过定金 + 预授权：分账带预警、通知值班经理只一次；
//   · CX25 负责人回来了：在原预订下按普通客人另发一张牌（不进团、不能挂主）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { VisitDetail } from '@shared/frontdesk';
import type { GroupBookingDetail, GroupPackage } from '@shared/group-reception';
import type { SensitiveOpsReport } from '@shared/sensitive-ops';
import type { TeamPreauth } from '@shared/team-preauth';
import { refundsByOrigin } from '@shared/tag-deposit';
import { sweepTeamOverage } from '../src/server/modules/frontdesk/team-leave';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { checkoutPreview, arriveTeam, teamSplit, addItem } from './desk-kit';

let ctx: TestContext;
let today: string;
let fruit = 0;
let scrub = 0;
let bookingOf: Record<string, number> = {};

const team = async (body: object, codes: string[]) => {
  const { booking, visits } = await arriveTeam(ctx, { businessDate: today, ...body }, codes);
  for (const c of codes) bookingOf[c] = booking.id;
  return visits;
};
const pkg = async (body: Record<string, unknown>) => {
  const r = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', { defaultPayMode: 'partial_self', ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.find((p) => p.code === body.code)!.id;
};
const post = (visitId: number, itemId: number) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, {
    clientKey: randomUUID(),
    lines: [{ itemId, quantity: 1 }],
    expectedTotal: itemId === fruit ? 8800 : 5000,
  });
const split = (visitId: number) => teamSplit(ctx, visitId);
const leave = (visitId: number, body: Record<string, unknown> = {}, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/team-leave`, { clientKey: key, ...body });
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
const checkoutOnly = async (ids: number[]) => {
  const p = await preview(ids);
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  // 照收银台收款区（seedPresets）：押着的押金 / 预付按同样的方式、带押金编号先抵，剩下的收现金；
  // 抵完还多出来的、手工登记的微信、支付宝、银行卡收的，原路退回、登记参考号（DL3，页面结账前一笔一问）
  const held = await ctx.sql<{ depositNo: string; method: string; amount: number; payTxId: number | null }[]>`
    SELECT deposit_no, method, amount::int AS amount, pay_tx_id FROM tag_deposits WHERE visit_id IN ${ctx.sql(ids)} AND status = 'held' AND method <> 'wallet' ORDER BY id`;
  let left = due;
  const offsets = held.map((d) => {
    const amount = Math.min(d.amount, left);
    left -= amount;
    return { d, amount };
  });
  return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    expectedLineDiscount: p.lineDiscountAmount,
    payments: [
      ...offsets.flatMap(({ d, amount }) => (amount > 0 ? [{ method: d.method, amount, ref: `押金 ${d.depositNo} 抵扣`, depositNo: d.depositNo }] : [])),
      ...(left > 0 ? [{ method: 'cash', amount: left }] : []),
    ],
    ...withRefundRefs(offsets.flatMap(({ d, amount }) => (refundsByOrigin(d) && d.amount > amount ? [{ depositNo: d.depositNo, ref: `POS${d.depositNo.replace(/\D/g, '').slice(-8)}` }] : []))),
  });
};
const withRefundRefs = (refs: { depositNo: string; ref: string }[]) => (refs.length ? { depositRefundRefs: refs } : {});
const deposits = (visitId: number) =>
  ctx.sql<{ kind: string; amount: number; method: string; payerNote: string; status: string }[]>`
    SELECT kind, amount::int AS amount, method, payer_note, status FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const checkoutsOf = async (visitId: number) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM checkout_bills WHERE visit_id = ${visitId}`)[0]!.n;
const preauths = async (q: string) => (await api<{ preauths: TeamPreauth[] }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/team-preauths?${q}`)).body.preauths;
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 99, width: 3, zone: 'male' })).status).toBe(200);
  fruit = await addItem(ctx, { name: '果盘', category: '饮品', price: 8800 });
  scrub = await addItem(ctx, { name: '搓澡', category: '洗浴', price: 5000 });
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
  bookingOf = {};
}, 60_000);
afterAll(async () => ctx?.close());

test('CX20 / CX21 团员离场走结账', async ({ step }) => {
  await step('有自付：自付的当场收、与离场同一笔；挂主的记在团里；页面的金额对不上拒绝；原样重提只收一次；一起结账时金额对得上', async () => {
    const packageId = await pkg({ code: 'CX20-A', name: '洗浴挂主', rules: { coverTicket: true, includedCategories: ['洗浴'] } });
    const v = await team({ teamName: '自付团', expectedCount: 3, packageId }, ['K001', 'K002', 'K003']);
    expect((await post(v.K002!, fruit)).status).toBe(200);
    expect((await post(v.K002!, scrub)).status).toBe(200);
    const s = (await split(v.K002!))!;
    expect(s).toMatchObject({ payMode: 'partial_self', master: false, selfAmount: 8800, needPrepay: 8800, prepaid: 0 });
    expect(s.masterAmount).toBe(5000 + s.lines.find((l) => l.lineId === null)!.amount);

    // 页面看到的对不上（中间又变了）：拒绝
    expect(code(await leave(v.K002!, { payments: [{ method: 'cash', amount: 8800 }], expectedMaster: s.masterAmount, expectedSelf: 8000 }))).toBe('TEAM_SPLIT_CHANGED');
    // 自付的不多不少：少收、多收都拒绝
    expect(code(await leave(v.K002!, { payments: [{ method: 'cash', amount: 8799 }] }))).toBe('PREPAY_REQUIRED');
    expect(code(await leave(v.K002!, { payments: [{ method: 'cash', amount: 8801 }] }))).toBe('PREPAY_REQUIRED');
    // 储值不能（只收现金类）
    expect((await leave(v.K002!, { payments: [{ method: 'wallet', amount: 8800 }] })).status).toBe(400);
    expect(await deposits(v.K002!)).toEqual([]);

    const key = randomUUID();
    const body = {
      payments: [
        { method: 'wechat', amount: 5000, ref: 'WX1' },
        { method: 'cash', amount: 3800 },
      ],
      expectedMaster: s.masterAmount,
      expectedSelf: 8800,
    };
    const r = await leave(v.K002!, body, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await leave(v.K002!, body, key)).status).toBe(200);
    // 两笔记成这张牌的「预付当前消费」，写明团员离场自付；只记一次
    expect(await deposits(v.K002!)).toEqual([
      { kind: 'current_bill_prepay', amount: 5000, method: 'wechat', payerNote: '团员离场自付', status: 'held' },
      { kind: 'current_bill_prepay', amount: 3800, method: 'cash', payerNote: '团员离场自付', status: 'held' },
    ]);
    const [row] = await ctx.sql<{ teamLeftAt: string; ticketEndAt: string; billLockedAt: string | null; code: string }[]>`
      SELECT v.team_left_at, v.ticket_end_at, v.bill_locked_at, h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${v.K002!}`;
    expect(new Date(row!.ticketEndAt).getTime()).toBe(new Date(row!.teamLeftAt).getTime());
    expect(row!.billLockedAt).not.toBeNull();
    expect(row!.code).toBe('K002离');
    // 离场的那一张的分账不再变（门票停表、账单锁住）
    const after = (await split(v.K002!))!;
    expect(after).toMatchObject({ masterAmount: s.masterAmount, selfAmount: 8800, prepaid: 8800 });

    // CX22：有人先离场以后主手牌不能单独结，团里还在的也不能单独结
    expect(code(await checkoutOnly([v.K001!]))).toBe('TEAM_SETTLE_TOGETHER');
    expect(code(await checkoutOnly([v.K003!]))).toBe('TEAM_SETTLE_TOGETHER');

    // 一起结账：这张的应收 = 挂主 + 自付，自付的照押金抵扣；主手牌要付的 = 应收合计 − 团员自付的
    const ids = [v.K001!, v.K002!, v.K003!];
    const p = await preview(ids);
    expect(p.visits.find((x) => x.visitId === v.K002!)!.amount).toBe(s.masterAmount + 8800);
    const s3 = (await split(v.K003!))!;
    const master = p.visits.find((x) => x.visitId === v.K001!)!.amount;
    expect(p.totalAmount - 8800).toBe(s.masterAmount + s3.masterAmount + master);
    expect((await checkoutOnly(ids)).status).toBe(200);
    expect((await deposits(v.K002!)).every((d) => d.status === 'refunded')).toBe(true);
  });
  await step('全部挂主：确认就离场、不收钱（带钱拒绝），门票停表、放牌；没有自付的不出 ¥0 的单', async () => {
    const v = await team({ teamName: '挂主团', expectedCount: 2 }, ['K011', 'K012']);
    expect((await post(v.K012!, fruit)).status).toBe(200);
    const s = (await split(v.K012!))!;
    expect(s).toMatchObject({ payMode: 'all_master', selfAmount: 0, needPrepay: 0 });
    expect(code(await leave(v.K012!, { payments: [{ method: 'cash', amount: 100 }] }))).toBe('TEAM_LEAVE_NO_PAY');
    const r = await leave(v.K012!, { expectedMaster: s.masterAmount, expectedSelf: 0 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.tag.code).toBe('K012离');
    expect(await deposits(v.K012!)).toEqual([]);
    // 不出单：这张牌这时没有结账单，还在团里等主手牌一起结
    expect(await checkoutsOf(v.K012!)).toBe(0);
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM visits WHERE id = ${v.K012!}`)[0]!.status).toBe('open');
    // 手牌马上能再发
    const again = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'K012', zone: 'male' }] });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    // CX22：主手牌最后结
    expect(code(await checkoutOnly([v.K011!]))).toBe('TEAM_SETTLE_TOGETHER');
    expect((await checkoutOnly([v.K011!, v.K012!])).status).toBe(200);
    await checkoutOnly([again.body.visits[0].id]);
  });
  await step('没有消费（门票挂主）：直接离场，不收钱、不出单', async () => {
    const packageId = await pkg({ code: 'CX20-C', name: '门票挂主', rules: { coverTicket: true, includedCategories: [] } });
    const v = await team({ teamName: '空手团', expectedCount: 2, packageId }, ['K021', 'K022']);
    const s = (await split(v.K022!))!;
    expect(s).toMatchObject({ selfAmount: 0, needPrepay: 0 });
    expect(s.lines.map((l) => l.payer)).toEqual(['master']);
    expect((await leave(v.K022!)).status).toBe(200);
    expect(await deposits(v.K022!)).toEqual([]);
    expect(await checkoutsOf(v.K022!)).toBe(0);
    expect((await checkoutOnly([v.K021!, v.K022!])).status).toBe(200);
  });
  await step('CX22：没人先离场时，主手牌也不能撇下团员单独结（TEAM_MASTER_LAST）', async () => {
    const v = await team({ teamName: '主牌最后团', expectedCount: 2 }, ['K031', 'K032']);
    expect(code(await checkoutOnly([v.K031!]))).toBe('TEAM_MASTER_LAST');
    expect((await checkoutOnly([v.K031!, v.K032!])).status).toBe(200);
  });
});

test('CX23 负责人先离场', async ({ step }) => {
  await step('套餐团：定金建议 = 套餐价 × 人数（比全团应收大时）；少收拒绝、能多收；走了不能回来、门票停表、只限主手牌', async () => {
    const packageId = await pkg({ code: 'CX23-A', name: '贵宾套餐', perPersonPriceCents: 100_000, rules: { coverTicket: true, includedCategories: ['洗浴'] } });
    const v = await team({ teamName: '套餐团', expectedCount: 3, packageId }, ['K041', 'K042', 'K043']);
    const s = (await split(v.K041!))!;
    expect(s.master).toBe(true);
    expect(s.estimate).toMatchObject({ perPerson: 100_000, headcount: 3, amount: 300_000 });
    expect(s.estimate!.teamDue).toBe(s.teamDue);
    expect(s.needPrepay).toBe(300_000);
    // 成员没有估算
    expect((await split(v.K042!))!.estimate).toBeUndefined();

    // 少收拒绝（不能往下改）、不收也拒绝
    expect(code(await leave(v.K041!, { payments: [{ method: 'cash', amount: 299_999 }] }))).toBe('PREPAY_REQUIRED');
    expect(code(await leave(v.K041!))).toBe('PREPAY_REQUIRED');
    // 能往上改：多收 ¥500，记成「团队主牌预付」
    const r = await leave(v.K041!, { payments: [{ method: 'bank_card', amount: 350_000, ref: 'POS0001' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await deposits(v.K041!)).toEqual([{ kind: 'group_master_prepay', amount: 350_000, method: 'bank_card', payerNote: '负责人先离场的定金', status: 'held' }]);
    const [m] = await ctx.sql<{ teamLeftAt: string; ticketEndAt: string; code: string }[]>`
      SELECT v.team_left_at, v.ticket_end_at, h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${v.K041!}`;
    expect(new Date(m!.ticketEndAt).getTime()).toBe(new Date(m!.teamLeftAt).getTime());
    // 主手牌先走不收回手牌（1205-11 照旧）
    expect(m!.code).toBe('K041');
    // 人走了不能回来：再办一次拒绝、主手牌上不能再挂账
    expect(code(await leave(v.K041!))).toBe('TEAM_LEAVE_BLOCKED');
    expect(code(await post(v.K041!, fruit))).toBe('BILL_LOCKED');
    // CX24：负责人走后团员照旧能挂主
    expect((await post(v.K042!, scrub)).status).toBe(200);
    expect((await split(v.K042!))!.lines.find((l) => l.name === '搓澡')!.payer).toBe('master');
    expect((await checkoutOnly([v.K041!, v.K042!, v.K043!])).status).toBe(200);
  });
  await step('全部挂主的团（没有套餐价）：定金估全团此刻应收', async () => {
    const v = await team({ teamName: '定金团', expectedCount: 2 }, ['K051', 'K052']);
    expect((await post(v.K052!, fruit)).status).toBe(200);
    const s = (await split(v.K051!))!;
    expect(s.estimate).toMatchObject({ perPerson: null, headcount: 2, amount: s.teamDue });
    expect(s.needPrepay).toBe(s.teamDue);
    expect((await leave(v.K051!, { payments: [{ method: 'cash', amount: s.needPrepay }] })).status).toBe(200);
    expect((await checkoutOnly([v.K051!, v.K052!])).status).toBe(200);
  });
});

describe('CX23 预授权', () => {
  it('登记在主手牌上；做单必须填完成参考号；撤销写原因；只追加或带状态；进日报；到期提醒', async () => {
    const v = await team({ teamName: '预授权团', expectedCount: 2 }, ['K061', 'K062']);
    const reg = (body: Record<string, unknown>, visitId = v.K061!, key = randomUUID()) =>
      api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/team-preauths`, { clientKey: key, ...body });
    const groupId = (await split(v.K061!))!.groupId;
    const base = { amount: 200_000, posRef: 'ab 1234', expiresAt: inHours(72), guarantor: '张经理' };
    // 只在主手牌上
    expect(code(await reg(base, v.K062!))).toBe('NOT_TEAM_MASTER');
    // POS 参考号、有效期要对
    expect((await reg({ ...base, posRef: '12' })).status).toBe(400);
    expect(code(await reg({ ...base, expiresAt: inHours(-1) }))).toBe('PREAUTH_EXPIRED');
    const key = randomUUID();
    const a = await reg(base, v.K061!, key);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    // 回的是主手牌的来访（与「结果待确认」查回的一样）
    expect(a.body.id).toBe(v.K061);
    // 原样重提只登记一次
    expect((await reg(base, v.K061!, key)).status).toBe(200);
    expect(await preauths(`groupId=${groupId}`)).toHaveLength(1);
    expect((await preauths(`groupId=${groupId}`))[0]).toMatchObject({ status: 'registered', amount: 200_000, posRef: 'AB1234', guarantor: '张经理', masterTagCode: 'K061', dueSoon: false });
    const b = await reg({ ...base, amount: 50_000, posRef: 'POS5678', expiresAt: inHours(12) });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    // 到期提醒：还登记着、离有效期不到 1 天的
    const open = await preauths('open=1');
    expect(open.filter((p) => p.dueSoon).map((p) => p.posRef)).toEqual(['POS5678']);

    const all = await preauths(`groupId=${groupId}`);
    const [first, second] = [all.find((p) => p.posRef === 'AB1234')!, all.find((p) => p.posRef === 'POS5678')!];
    const complete = (id: number, body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/team-preauths/${id}/complete`, { clientKey: randomUUID(), ...body });
    // 做单必须填完成参考号；金额不超过预授权
    expect((await complete(first.id, { amount: 180_000 })).status).toBe(400);
    expect(code(await complete(first.id, { amount: 200_001, completedRef: 'DONE01' }))).toBe('PREAUTH_OVER');
    expect((await complete(first.id, { amount: 180_000, completedRef: 'done01' })).status).toBe(200);
    expect(code(await complete(first.id, { amount: 180_000, completedRef: 'DONE02' }))).toBe('PREAUTH_CLOSED');
    const voided = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/team-preauths/${second.id}/void`, { clientKey: randomUUID(), reason: '客人改付现金' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    const list = await preauths(`groupId=${groupId}`);
    expect(list.map((p) => [p.posRef, p.status, p.completedRef, p.completedAmount, p.voidReason])).toEqual([
      ['POS5678', 'voided', null, null, '客人改付现金'],
      ['AB1234', 'completed', 'DONE01', 180_000, null],
    ]);
    expect(await preauths('open=1')).toEqual([]);
    // 清单只列有界的集合：不给团、也不是只列登记着的，拒绝
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/team-preauths')).status).toBe(400);
    // 保护函数：登记的内容不能改、不能删、不能改回登记
    await expect(ctx.sql`UPDATE team_preauths SET amount_cents = 1 WHERE id = ${first.id}`).rejects.toThrow(/不能修改/);
    await expect(ctx.sql`UPDATE team_preauths SET status = 'registered' WHERE id = ${second.id}`).rejects.toThrow(/不能修改/);
    await expect(ctx.sql`DELETE FROM team_preauths WHERE id = ${first.id}`).rejects.toThrow(/禁止删除/);

    // 日报「预授权」：登记两行（记金额）、做单一行、撤销一行
    const rep = (await api<SensitiveOpsReport>(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${today}`)).body;
    const g = rep.groups.find((x) => x.kind === 'preauth')!;
    expect(g).toMatchObject({ label: '预授权', count: 4, amount: 250_000 });
    expect(g.items.map((i) => i.description.match(/登记|做单|撤销/)![0])).toEqual(['登记', '登记', '做单', '撤销']);
    expect(g.items.find((i) => i.description.includes('做单'))!.description).toContain('完成参考号 DONE01');
    await checkoutOnly([v.K061!, v.K062!]);
  });
});

describe('CX24 负责人走后挂主超额预警', () => {
  it('超过定金 + 预授权时分账带预警；只通知值班经理一次；不拦挂主', async () => {
    const v = await team({ teamName: '超额团', expectedCount: 3 }, ['K071', 'K072', 'K073']);
    const m = (await split(v.K071!))!;
    expect(m.exposure).toBeNull();
    expect((await leave(v.K071!, { payments: [{ method: 'cash', amount: m.needPrepay }] })).status).toBe(200);
    // 刚走：定金正好够，没超
    const e0 = (await split(v.K072!))!.exposure!;
    expect(e0).toMatchObject({ deposit: m.needPrepay, preauth: 0, over: 0, notified: false });
    // 加一笔预授权（算进保额），再挂两份果盘：挂主照样挂得上（不拦）
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.K071!}/team-preauths`, {
          clientKey: randomUUID(),
          amount: 5000,
          posRef: 'PA0001',
          expiresAt: inHours(48),
          guarantor: '对接人',
        })
      ).status,
    ).toBe(200);
    expect((await post(v.K072!, fruit)).status).toBe(200);
    expect((await post(v.K073!, fruit)).status).toBe(200);
    const e1 = (await split(v.K072!))!.exposure!;
    expect(e1).toMatchObject({ deposit: m.needPrepay, preauth: 5000, notified: false });
    expect(e1.over).toBe(e1.masterCovered - m.needPrepay - 5000);
    expect(e1.over).toBe(2 * 8800 - 5000 + (e1.masterCovered - e0.masterCovered - 2 * 8800));

    const notes = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_notifications WHERE ref_type = 'team_overage'`)[0]!.n;
    // 定时扫一遍：通知值班经理（店主在内）一次；再扫不再发
    expect(await sweepTeamOverage({ sql: ctx.sql, config: ctx.config })).toBe(1);
    const sent = await notes();
    expect(sent).toBeGreaterThan(0);
    expect(await sweepTeamOverage({ sql: ctx.sql, config: ctx.config })).toBe(0);
    expect((await split(v.K072!))!.exposure).toMatchObject({ notified: true });
    // 团员离场（挂主）也不再发第二次
    expect((await leave(v.K072!)).status).toBe(200);
    expect(await notes()).toBe(sent);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM team_overage_alerts WHERE group_id = ${m.groupId}`)[0]!.n).toBe(1);
    expect((await checkoutOnly([v.K071!, v.K072!, v.K073!])).status).toBe(200);
  });
});

describe('CX25 负责人回来了', () => {
  it('在原预订下按普通客人另发一张牌：不进团、不能挂主、不算进预订人数；负责人没走的不行', async () => {
    const v = await team({ teamName: '回来团', expectedCount: 2 }, ['K081', 'K082']);
    const back = (tagCode: string, extra: Record<string, unknown> = {}) =>
      api<{ visits: { id: number }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode, zone: 'male' }],
        leaderReturnBookingId: bookingOf.K081,
        ...extra,
      });
    expect(code(await back('K085'))).toBe('LEADER_NOT_LEFT');
    const m = (await split(v.K081!))!;
    expect((await leave(v.K081!, { payments: [{ method: 'cash', amount: m.needPrepay }] })).status).toBe(200);
    // 只发一张、不选同行、不按预订续发
    const two = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [
        { tagCode: 'K085', zone: 'male' },
        { tagCode: 'K086', zone: 'male' },
      ],
      leaderReturnBookingId: bookingOf.K081,
    });
    expect(two.status).toBe(400);
    expect((await back('K085', { groupBookingId: bookingOf.K081 })).status).toBe(400);

    const r = await back('K085');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id = r.body.visits[0]!.id;
    const [row] = await ctx.sql<{ groupId: number | null; groupBookingId: number | null }[]>`SELECT group_id, group_booking_id FROM visits WHERE id = ${id}`;
    expect(row).toEqual({ groupId: null, groupBookingId: null });
    expect(await ctx.sql`SELECT group_booking_id::int AS b, master_visit_id::int AS m FROM group_booking_returns WHERE visit_id = ${id}`).toEqual([{ b: bookingOf.K081, m: v.K081 }]);
    // 不在团里：不能挂主（分账为空、不能办团员离场），自己结自己的
    expect(await split(id)).toBeNull();
    expect(code(await leave(id))).toBe('NOT_TEAM');
    const booking = (await api<GroupBookingDetail>(ctx.app, ctx.clerk, 'GET', `/api/group-bookings/${bookingOf.K081}`)).body;
    expect(booking.issuedCount).toBe(2);
    expect((await checkoutOnly([id])).status).toBe(200);
    expect((await checkoutOnly([v.K081!, v.K082!])).status).toBe(200);
    // 只追加
    await expect(ctx.sql`DELETE FROM group_booking_returns WHERE visit_id = ${id}`).rejects.toThrow();
  });
});
