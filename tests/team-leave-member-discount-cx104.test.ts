// 团员结账打会员折扣（店主 2026-12-25「其他都按照你的来」CX104，细节 CX105 待确认，docs/CASHIER_REVAMP.md 第 15.9 节）：
//   · 会员团员离场时按他本人的档阶，在自己付的那几行里打省得最多的一种：先折、再抵通用券、再算服务费、再抹零；挂主的那部分照旧；
//   · 离场那一刻的付几成、哪几行存一份（team_leave_discounts）；最后一起结账照它记成那几行的自动折扣，那几行不再打第二次；
//   · 团员收的、主手牌付的、券抵的、折掉的、抹掉的加起来正好是整单应收；方案里的几个算例一笔一笔核对到分。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { CheckoutDetail, CheckoutPreview } from '@shared/checkout';
import type { VisitDetail } from '@shared/frontdesk';
import type { GroupPackage } from '@shared/group-reception';
import { massageLinesOf } from '../src/server/modules/frontdesk/massage-gift';
import { benefitSummary } from '../src/server/modules/benefits';
import { marketingCost } from '../src/server/modules/marketing-cost';
import { loadMembershipRules } from '../src/server/modules/membership';
import { api } from './helpers';
import { test } from './steps';
import { errorCode, memberDiscounts, offsetsOf, teamLeaveKit, type Pay, type TeamLeaveKit } from './team-leave-kit';

let k: TeamLeaveKit;
let d: Awaited<ReturnType<typeof memberDiscounts>>;
let coupons = 0;
let selfTicketPkg = 0;
let quotaPkg = 0;
const cash = (amount: number): Pay[] => (amount > 0 ? [{ method: 'cash', amount, ref: '' }] : []);
/** 离场并核对这次收的就是核对给的那个数 */
const left = async (ids: number[], collect: number, payments: Pay[] = cash(collect), cookie?: string) => {
  const p = await k.plan(ids);
  expect(p.collect).toBe(collect);
  const r = await k.leave(p, payments, cookie);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return p;
};
const held = async (visitId: number, faceCents: number, cover: { coverTicket?: boolean; lineIds?: number[] } = {}) => {
  const code = `TLMD${String(++coupons).padStart(8, '0')}`;
  const r = await api<VisitDetail>(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/group-buys`, {
    clientKey: randomUUID(),
    platform: 'meituan',
    dealName: '团购套餐',
    code,
    faceCents,
    ...cover,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return code;
};
const leaveCents = async (visitId: number) =>
  (await k.ctx.sql<{ n: number | null }[]>`SELECT leave_cents::int AS n FROM visit_group_buys WHERE visit_id = ${visitId} AND status = 'active' ORDER BY id`).map((r) => r.n);
const prepaid = async (visitId: number) => (await k.ctx.sql<{ n: number }[]>`SELECT coalesce(sum(amount), 0)::int AS n FROM tag_deposits WHERE visit_id = ${visitId} AND status = 'held'`)[0]!.n;
/** 离场时存的那一份 */
const saved = (visitId: number) =>
  k.ctx.sql<
    {
      memberId: number;
      rate: number;
      base: number;
      amount: number;
      coverTicket: boolean;
      ticketCents: number;
      ticketHit: boolean;
      lines: { line_id: number; amount: number; hit: boolean }[];
      ref: string;
    }[]
  >`
    SELECT member_id::int AS member_id, rate::int AS rate, base_cents::int AS base, amount_cents::int AS amount, cover_ticket, ticket_cents::int AS ticket_cents, ticket_hit, lines, ref
    FROM team_leave_discounts WHERE visit_id = ${visitId}`;
/** 最后记在账单行上的团员会员折扣：那一行的名字、折掉多少、有效还是撤下 */
const onLines = (ids: number[]) =>
  k.ctx.sql<{ name: string; off: number; status: string; reason: string }[]>`
    SELECT CASE WHEN l.ticket_type_id IS NULL THEN l.name ELSE '门票' END AS name, (x.list_amount - x.final_amount)::int AS off, x.status, x.reason
    FROM bill_line_discounts x JOIN bill_lines l ON l.id = x.line_id JOIN visits v ON v.bill_id = l.bill_id
    WHERE v.id IN ${k.ctx.sql(ids)} AND x.rule = 'team_member' ORDER BY x.id`;
/** 给会员发一张只抵门票的 ¥100 现金券，返回券码 */
const ticketCoupon = async (memberId: number) => {
  const t = await api<{ id: number }>(k.app, k.ctx.owner, 'POST', '/api/coupons/templates', {
    clientKey: randomUUID(),
    name: '门票券',
    kind: 'cash',
    faceValue: 10_000,
    validity: 'days',
    validDays: 30,
    scope: 'categories',
    scopeCategories: ['门票'],
  });
  expect(t.status, JSON.stringify(t.body)).toBe(200);
  const got = await api<{ coupons: { code: string }[] }>(k.app, k.ctx.owner, 'POST', `/api/members/${memberId}/coupons`, {
    clientKey: randomUUID(),
    templateId: t.body.id,
    quantity: 1,
    reason: '合成回馈',
  });
  expect(got.status, JSON.stringify(got.body)).toBe(201);
  return got.body.coupons[0]!.code;
};
const paidBy = (c: CheckoutDetail, method: string) => c.payments.filter((p) => p.method === method).reduce((n, p) => n + p.amount, 0);
const setRules = async (rules: object) => expect((await api(k.app, k.ctx.owner, 'PUT', '/api/frontdesk/rules', rules)).status).toBe(200);
const withRules = async (rules: object, f: () => Promise<void>) => {
  await setRules(rules);
  try {
    await f();
  } finally {
    await setRules({ serviceFeeBp: 0, roundOff: 'none', hkdRatePpm: null });
  }
};
const settled = async (ids: number[], x: Parameters<TeamLeaveKit['settle']>[1] = {}) => {
  const done = await k.settle(ids, x);
  expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
  return { ...done, c: done.res.body as CheckoutDetail };
};
const ticketOf = (p: CheckoutPreview, visitId: number) => p.visits.find((v) => v.visitId === visitId)!.ticket!.amount;
const reopen = async (checkoutId: number) => {
  const r = await api(k.app, k.duty, 'POST', `/api/frontdesk/checkouts/${checkoutId}/void`, { reason: '收错了重结', refundShiftId: (await k.shift()).id });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 整张账单：L0 九折、L3 八折 */
const usual = () => d.set('bill', 90, { high: 80 });

beforeAll(async () => {
  k = await teamLeaveKit({ prefix: 'H', packageCode: 'MDC' });
  d = await memberDiscounts(k);
  await usual();
  const pkg = async (body: object, code: string) => {
    const r = await api<GroupPackage[]>(k.app, k.ctx.owner, 'POST', '/api/group-packages', { code, name: code, defaultPayMode: 'partial_self', ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.find((p) => p.code === code)!.id;
  };
  selfTicketPkg = await pkg({ rules: { coverTicket: false, includedCategories: [], includedItemIds: [k.tea.id] } }, 'MDC-SELF');
  const types = (await api<{ id: number; price12h: number }[]>(k.app, k.ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body;
  quotaPkg = await pkg(
    {
      lines: [
        { kind: 'ticket', refId: types.find((t) => t.price12h > 0)!.id, qty: 1 },
        { kind: 'item', refId: k.fruit.id, qty: 1 },
      ],
    },
    'MDC-QUOTA',
  );
}, 60_000);
afterAll(async () => k?.ctx.close());

test('会员团员离场照折后的收，最后不再打第二次', async ({ step }) => {
  await step('① 果盘 ¥88 九折：离场核对写省 ¥8.80，本人要付、这次收都是 ¥79.20；不是会员的照旧 ¥88', async () => {
    const { ids } = await k.team(3, { members: { 1: await d.member('甲会员') } });
    const p = await k.plan([ids[1]!]);
    expect(p.splits[0]!.memberDiscount).toMatchObject({ amount: 880, rate: 90 });
    expect(p.splits[0]!.memberDiscount!.label).toContain('9 折');
    expect(p).toMatchObject({ selfAmount: 8800, memberDiscountAmount: 880, needPrepay: 7920, collect: 7920, blockers: [] });
    expect(await k.split(ids[1]!)).toMatchObject({ selfAmount: 8800, needPrepay: 7920 });
    const other = await k.plan([ids[2]!]);
    expect(other).toMatchObject({ memberDiscountAmount: 0, needPrepay: 8800, collect: 8800 });
    expect(other.splits[0]!.memberDiscount).toBeNull();
  });

  await step('② 旧页面照原价收 ¥88：拒绝、写明现在收多少；没离场、没有预付、扫码那笔没被用掉', async () => {
    const { ids } = await k.team(3, { members: { 1: await d.member('旧页面会员') } });
    const p = await k.plan([ids[1]!]);
    const scan = await api<{ id: number; status: string }>(k.app, k.ctx.clerk, 'POST', '/api/pay/terminal', {
      clientKey: randomUUID(),
      provider: 'wechat',
      purpose: 'checkout',
      authCode: `1345${String(Date.now()).slice(-10)}5200`,
      amountCents: 8800,
      visitIds: [ids[1]!],
    });
    expect(scan.body.status, JSON.stringify(scan.body)).toBe('paid');
    const r = await k.leave(p, [{ method: 'wechat', amount: 8800, ref: '', payTxId: scan.body.id }]);
    expect([r.status, errorCode(r)]).toEqual([409, 'PREPAY_REQUIRED']);
    expect(r.body).toMatchObject({ error: { message: expect.stringContaining('会员折扣省 ¥8.80'), details: { needPrepay: 7920, collect: 7920 } } });
    expect(await k.leftAt(ids[1]!)).toBeNull();
    expect(await prepaid(ids[1]!)).toBe(0);
    expect(await saved(ids[1]!)).toEqual([]);
    expect((await api(k.app, k.ctx.clerk, 'GET', `/api/pay/terminal/${scan.body.id}`)).body.consumed).toBeNull();
  });

  await step('③ 收 ¥79.20 离场再整团结：存一份 880；最后只按挂主的门票打九折；果盘那一行记团员会员折扣；自检全过', async () => {
    const m = await d.member('丙会员');
    const { ids, codes } = await k.team(3, { members: { 1: m } });
    await left([ids[1]!], 7920);
    const [s] = await saved(ids[1]!);
    expect(s).toMatchObject({ memberId: m, rate: 90, base: 8800, amount: 880, coverTicket: false, ticketCents: 0, ticketHit: false });
    expect(s!.lines).toEqual([{ line_id: expect.any(Number), amount: 8800, hit: true }]);
    expect(await k.split(ids[1]!)).toMatchObject({ prepaid: 7920, needPrepay: 0, memberDiscount: { amount: 880 } });
    const [log] = await k.ctx.sql<{ detail: { memberDiscount?: object } }[]>`SELECT detail FROM audit_logs WHERE action = 'frontdesk_team_leave' AND target_id = ${String(ids[1])}`;
    expect(log!.detail.memberDiscount).toMatchObject({ memberId: m, rate: 90, base: 8800, amount: 880 });
    await left([ids[2]!], 8800);

    const p = await k.preview(ids);
    const ticket = ticketOf(p, ids[1]!);
    expect(p.lineDiscountAmount).toBe(880);
    expect(p.memberDiscounts![0]).toMatchObject({ memberId: m, tagCode: expect.stringContaining(codes[1]!), base: ticket, amount: Math.round(ticket / 10) });
    expect(p.visits.find((v) => v.visitId === ids[1])!.lines[0]).toMatchObject({ amount: 8800, discount: 880, discountRule: 'team_member' });
    // 券、次卡能用的明细里没有折过的那一行，别人的果盘照旧在
    expect(p.countCardLines!.filter((l) => l.name === '果盘')).toHaveLength(1);
    const done = await settled(ids);
    expect(done.cash).toBe(3 * ticket - Math.round(ticket / 10));
    expect(await onLines(ids)).toEqual([{ name: '果盘', off: 880, status: 'active', reason: expect.stringContaining('丙会员') }]);
    expect(paidBy(done.c, 'line_discount')).toBe(880);
    expect(done.c.payments.find((x) => x.method === 'line_discount')).toMatchObject({ ref: expect.stringContaining('团员会员折扣 ¥8.80') });
    // 部门营业额：折掉的落在果盘上
    const items = await k.ctx.sql<{ name: string; amount: number; discount: number }[]>`SELECT name, amount::int, discount::int FROM checkout_items WHERE checkout_id = ${done.c.id} AND name = '果盘'`;
    expect(items).toEqual([{ name: '果盘', amount: 17600, discount: 880 }]);
    // 结账单小票：那一行标【折】、写实收，带一句怎么来的
    const print = (await api(k.app, k.ctx.clerk, 'GET', `/api/print/checkouts/${done.c.id}`)).body as { bills: { tagCode: string; lines: { name: string; lineDiscount: object | null }[] }[] };
    expect(print.bills.flatMap((b) => b.lines).filter((l) => l.lineDiscount)).toEqual([
      expect.objectContaining({ name: '果盘', lineDiscount: { finalAmount: 7920, rule: 'team_member', note: expect.stringContaining('团员会员折扣') } }),
    ]);
    // 按摩礼遇、过夜标准看的按摩金额不扣这一种（整单的会员折扣本来就不扣，AY6）
    await k.booksOk();
  });

  await step('④ 服务费 10%、抹到元：会员应付 ¥87.12 收 ¥87、非会员 ¥96.80 收 ¥96；两位收的 + 主手牌现金 + 折扣 + 会员折扣 = 整单', async () => {
    await withRules({ serviceFeeBp: 1000, roundOff: 'jiao' }, async () => {
      const { ids } = await k.team(3, { members: { 1: await d.member('丁会员') } });
      expect(await k.plan([ids[1]!])).toMatchObject({ selfAmount: 8800 + 792, needPrepay: 8712, roundOff: 12, collect: 8700 });
      await left([ids[1]!], 8700);
      await left([ids[2]!], 9600);
      const done = await settled(ids);
      const line = paidBy(done.c, 'line_discount');
      const member = paidBy(done.c, 'member_discount');
      expect(8700 + 9600 + done.cash + line + member).toBe(done.c.totalAmount);
      const tickets = done.preview.visits.reduce((n, v) => n + v.ticket!.amount, 0);
      // 应收 = 门票 + 两份果盘 +（基数 − 两样折扣）× 10%
      expect(done.c.totalAmount).toBe(tickets + 17600 + Math.round((tickets + 17600 - 880 - member) / 10));
      // 主手牌付的 = 挂主的门票折后 × 1.1，抹到元
      expect(done.cash).toBe(Math.floor(((tickets - member) * 1.1) / 100) * 100);
      await k.booksOk();
    });
  });

  await step('⑤ 与登记的团购券：通用券抵折完剩下的；指定抵果盘的那一行不再打折', async () => {
    const { ids } = await k.team(4, { members: { 1: await d.member('券会员一'), 2: await d.member('券会员二'), 3: await d.member('券会员三') } });
    await held(ids[1]!, 5000);
    expect(await k.plan([ids[1]!])).toMatchObject({ groupBuyAmount: 5000, memberDiscountAmount: 880, needPrepay: 2920, blockers: [] });
    await held(ids[2]!, 20000);
    expect(await k.plan([ids[2]!])).toMatchObject({ groupBuyAmount: 7920, memberDiscountAmount: 880, needPrepay: 0, blockers: [] });
    const line = (await k.preview([ids[3]!])).visits[0]!.lines[0]!.id;
    await held(ids[3]!, 5000, { lineIds: [line] });
    expect(await k.plan([ids[3]!])).toMatchObject({ groupBuyAmount: 5000, memberDiscountAmount: 0, needPrepay: 3800 });
    await left([ids[1]!], 2920);
    await left([ids[2]!], 0);
    await left([ids[3]!], 3800);
    expect([await leaveCents(ids[1]!), await leaveCents(ids[2]!), await leaveCents(ids[3]!)]).toEqual([[5000], [7920], [5000]]);
    expect(await saved(ids[3]!)).toEqual([]);
    const done = await settled(ids);
    expect(paidBy(done.c, 'coupon')).toBe(17920);
    expect(2920 + 3800 + 17920 + done.cash + paidBy(done.c, 'line_discount') + paidBy(done.c, 'member_discount')).toBe(done.c.totalAmount);
    // 主手牌只付挂主的门票（折掉一位会员的九折）
    expect(done.cash).toBe(done.preview.visits.reduce((n, v) => n + v.ticket!.amount, 0) - paidBy(done.c, 'member_discount'));
    await k.booksOk();
  });

  await step('⑥ 挂账、港元都看折后的数：挂 ¥79.20，整团结完应收就是 ¥79.20；收 HK$ 找零照折后的算', async () => {
    await withRules({ hkdRatePpm: 920_000 }, async () => {
      const acc = (await api<{ id: number; code: string }[]>(k.app, k.ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'MD01', name: '折扣团单位' })).body.find((x) => x.code === 'MD01')!;
      const { ids } = await k.team(3, { members: { 1: await d.member('挂账会员'), 2: await d.member('港元会员') } });
      const p = await k.plan([ids[1]!]);
      const r = await k.leave(p, [{ method: 'on_account', accountId: acc.id, signer: '张会计', amount: 7920 }], k.duty);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      // HK$100 折 ¥92，找 ¥12.80
      await left([ids[2]!], 7920, [{ method: 'cash', amount: 7920, ref: '', hkd: { tendered: 10000, ratePpm: 920_000 } }]);
      expect(await k.ctx.sql`SELECT fx_worth::int AS w, fx_change::int AS c FROM tag_deposits WHERE visit_id = ${ids[2]!}`).toEqual([{ w: 9200, c: 1280 }]);
      await settled(ids, { cookie: k.duty });
      expect(await k.ctx.sql`SELECT amount_cents::int AS n, status FROM ar_charges WHERE account_id = ${acc.id}`).toEqual([{ n: 7920, status: 'open' }]);
      await k.booksOk();
    });
  });

  await step('⑦ 两位会员一起走（九折、八折）：各打各的，与一张一张办是同一个数', async () => {
    const a = await d.member('九折会员');
    const b = await d.member('八折会员', 30_000);
    const { ids } = await k.team(4, { members: { 1: a, 2: b } });
    const p = await k.plan([ids[1]!, ids[2]!]);
    expect(p).toMatchObject({ pays: [7920, 7040], memberDiscountAmount: 880 + 1760, collect: 14960 });
    expect([(await k.plan([ids[1]!])).collect, (await k.plan([ids[2]!])).collect]).toEqual([7920, 7040]);
    await left([ids[1]!, ids[2]!], 14960);
    expect([await prepaid(ids[1]!), await prepaid(ids[2]!)]).toEqual([7920, 7040]);
    expect([(await saved(ids[1]!))[0]!.amount, (await saved(ids[2]!))[0]!.amount]).toEqual([880, 1760]);
    const done = await settled(ids);
    expect(await onLines(ids)).toMatchObject([{ off: 880 }, { off: 1760 }]);
    expect(14960 + done.cash + paidBy(done.c, 'line_discount') + paidBy(done.c, 'member_discount')).toBe(done.c.totalAmount);
    await k.booksOk();
  });

  await step('⑧ 主手牌也是会员、八折更省：最后照旧选主手牌那一项，团员那一行不再打', async () => {
    const boss = await d.member('八折主手牌', 30_000);
    const { ids } = await k.team(3, { members: { 0: boss, 1: await d.member('九折团员') } });
    await k.post(ids[0]!, k.tea, 4);
    await left([ids[1]!], 7920);
    const p = await k.preview(ids);
    expect(p.memberDiscounts![0]).toMatchObject({ memberId: boss, rate: 80, base: 20000 + ticketOf(p, ids[0]!) });
    const done = await settled(ids);
    expect(await onLines(ids)).toMatchObject([{ name: '果盘', off: 880 }]);
    expect(7920 + done.cash + paidBy(done.c, 'line_discount') + paidBy(done.c, 'member_discount')).toBe(done.c.totalAmount);
    await k.booksOk();
  });
});

test('存下的那一份以后不变，反结账、作废、改价也对得上', async ({ step }) => {
  await step('⑨ 离场以后会员升档、折扣改了、再暂缓，整团结仍是 ¥8.80', async () => {
    const m = await d.member('升档会员');
    const { ids } = await k.team(3, { members: { 1: m } });
    await left([ids[1]!], 7920);
    await d.raise(m, 30_000);
    await d.set('bill', 50);
    expect((await k.preview(ids)).lineDiscountAmount).toBe(880);
    expect((await k.split(ids[1]!)).memberDiscount).toMatchObject({ amount: 880, rate: 90 });
    await d.pause('bill');
    try {
      const done = await settled(ids);
      expect(paidBy(done.c, 'member_discount')).toBe(0);
      expect(await onLines(ids)).toMatchObject([{ off: 880 }]);
      expect(7920 + done.cash + 880).toBe(done.c.totalAmount);
      await k.booksOk();
    } finally {
      await usual();
    }
  });

  await step('⑩ 反结账重结是同一个数；果盘作废了不再折；另外手工打了折的以手工为准，不叠加；登了券抵的也不叠加', async () => {
    const { ids } = await k.team(3, { members: { 1: await d.member('反结账会员') } });
    const tea = await k.post(ids[2]!, k.tea);
    const second = await k.post(ids[1]!, k.fruit);
    // 两份果盘 ¥176，省 ¥17.60
    await left([ids[1]!], 15840);
    const first = await settled(ids);
    expect(await onLines(ids)).toMatchObject([{ off: 880 }, { off: 880 }]);
    await reopen(first.c.id);
    expect((await onLines(ids)).map((x) => x.status)).toEqual(['revoked', 'revoked']);
    const again = await settled(ids);
    expect([again.c.totalAmount, again.payable]).toEqual([first.c.totalAmount, first.payable]);
    await k.booksOk();

    await reopen(again.c.id);
    expect((await api(k.app, k.duty, 'POST', `/api/frontdesk/lines/${second}/void`, { reason: '客人没点' })).status).toBe(200);
    expect((await k.preview(ids)).lineDiscountAmount).toBe(880);
    const line = (await k.preview([ids[1]!])).visits[0]!.lines[0]!.id;
    const cut = await api(k.app, k.ctx.owner, 'POST', `/api/frontdesk/lines/${line}/discount`, { clientKey: randomUUID(), rate: 50, reason: '重新谈的' });
    expect(cut.status, JSON.stringify(cut.body)).toBe(200);
    const p = await k.preview(ids);
    expect(p.lineDiscountAmount).toBe(4400);
    expect(p.visits.find((v) => v.visitId === ids[1])!.lines.find((l) => l.id === line)).toMatchObject({ discount: 4400, discountRule: null });
    const third = await settled(ids);
    expect(paidBy(third.c, 'line_discount')).toBe(4400);
    expect((await onLines(ids)).filter((x) => x.status === 'active')).toEqual([]);
    await k.booksOk();

    await reopen(third.c.id);
    const off = await api(k.app, k.ctx.owner, 'POST', `/api/frontdesk/lines/${line}/discount/revoke`, { clientKey: randomUUID(), reason: '不打了' });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect((await k.preview(ids)).lineDiscountAmount).toBe(880);
    await held(ids[1]!, 3000, { lineIds: [line] });
    expect(await k.preview(ids)).toMatchObject({ lineDiscountAmount: 0, groupBuyAmount: 3000 });
    const end = await settled(ids);
    expect(paidBy(end.c, 'coupon')).toBe(3000);
    expect(tea).toBeGreaterThan(0);
    await k.booksOk();
  });

  await step('⑮ 核对以后折扣改了再提交：整笔拒绝；原样重提拿回原结果、只记一份；同编号换金额拒绝', async () => {
    const { ids } = await k.team(3, { members: { 1: await d.member('重提会员') } });
    const stale = await k.plan([ids[1]!]);
    await d.set('bill', 70);
    try {
      const r = await k.leave(stale, cash(7920));
      expect([r.status, errorCode(r)]).toEqual([409, 'PREPAY_REQUIRED']);
      expect(r.body).toMatchObject({ error: { details: { collect: 6160 } } });
      expect(await k.leftAt(ids[1]!)).toBeNull();
    } finally {
      await usual();
    }
    const key = randomUUID();
    const p = await k.plan([ids[1]!]);
    expect((await k.leave(p, cash(7920), k.ctx.clerk, key)).status).toBe(200);
    expect((await k.leave(p, cash(7920), k.ctx.clerk, key)).status).toBe(200);
    expect(errorCode(await k.leave(p, cash(8800), k.ctx.clerk, key))).toBe('IDEMPOTENCY_CONFLICT');
    expect(await saved(ids[1]!)).toHaveLength(1);
    expect(await prepaid(ids[1]!)).toBe(7920);
    await settled(ids);
  });

  await step('⑮ 收钱的那一刻正好发布了更省的一项（收之前算九折、收完再算是七折）：整笔回滚，不会收一个数、存另一个数；几张一起走的一样', async () => {
    for (const n of [1, 2]) {
      const { ids } = await k.team(4, { members: { 1: await d.member(`半路会员${n}`) } });
      const going = ids.slice(1, 1 + n);
      const p = await k.plan(going);
      // 拿住押金取号那一行：离场已经按九折核对完金额，正要插押金
      const release = await k.hold((tx) => tx`SELECT 1 FROM doc_counters WHERE doc_type = 'tag_deposit' FOR UPDATE`);
      const going1 = k.leave(p, cash(p.collect!));
      try {
        await k.waitForLockWaiters(1);
        await d.setAs('ticket', 'bill', 70);
      } finally {
        await release();
      }
      const r = await going1;
      expect([r.status, errorCode(r)], JSON.stringify(r.body)).toEqual([409, 'TEAM_SPLIT_CHANGED']);
      expect(r.body).toMatchObject({ error: { message: expect.stringContaining('会员折扣') } });
      expect(await k.leftAt(ids[1]!)).toBeNull();
      expect(await prepaid(ids[1]!)).toBe(0);
      expect(await saved(ids[1]!)).toEqual([]);
      await d.pause('ticket');
    }
  });

  await step('⑯ 升级前就离场、没有记录的：最后照旧按整张牌算会员折扣，能结清', async () => {
    const m = await d.member('升级前会员');
    const { ids } = await k.team(3, { members: { 1: m } });
    await d.pause('bill');
    await left([ids[1]!], 8800);
    await usual();
    expect(await saved(ids[1]!)).toEqual([]);
    const p = await k.preview(ids);
    expect(p.memberDiscounts![0]).toMatchObject({ memberId: m, base: 8800 + ticketOf(p, ids[1]!) });
    expect(p.lineDiscountAmount).toBe(0);
    expect((await k.split(ids[1]!)).memberDiscount).toBeNull();
    await settled(ids);
    await k.booksOk();
  });
});

test('门票、套餐、主手牌先走与预付', async ({ step }) => {
  await step('⑪ 折扣只打门票、门票也自付：门票折一次，果盘按原价付清；最后按摩礼遇、会员折扣、券都不再碰这张门票，果盘也不再进会员折扣', async () => {
    const spa = await k.newItem('按摩两钟', 180_000);
    await k.ctx.sql`UPDATE service_items SET catalog_key = 'massage|大堂|按摩|按摩两钟' WHERE id = ${spa.id}`;
    await d.pause('bill');
    await d.set('ticket', 80);
    try {
      const m = await d.member('门票会员');
      const { ids } = await k.team(3, { members: { 1: m }, booking: { packageId: selfTicketPkg } });
      const p = await k.plan([ids[1]!]);
      const ticket = ticketOf(await k.preview([ids[1]!]), ids[1]!);
      const off = Math.round(ticket / 5);
      expect(p).toMatchObject({ selfAmount: ticket + 8800, memberDiscountAmount: off, collect: ticket + 8800 - off });
      await left([ids[1]!], ticket + 8800 - off);
      expect(await saved(ids[1]!)).toMatchObject([{ base: ticket, amount: off, coverTicket: true, ticketCents: ticket, ticketHit: true, lines: [{ amount: 8800, hit: false }] }]);
      // 主手牌的按摩满两张：先减自己的，多的一张减同行——只剩第三位的门票能减
      await k.post(ids[0]!, spa, 2);
      const q = await k.preview(ids);
      const gifted = q.visits.filter((v) => v.ticket?.gift).map((v) => v.visitId);
      expect(gifted).toEqual(expect.arrayContaining([ids[0]!, ids[2]!]));
      expect(gifted).not.toContain(ids[1]!);
      expect(q.visits.find((v) => v.visitId === ids[1])!.ticket).toMatchObject({ discount: null, gift: null, leaveCut: { amount: off, note: expect.stringContaining('团员会员折扣') } });
      // 会员折扣改成整张账单：果盘已经按原价付清，也不再打；这位会员最后一样都享不到
      await d.pause('ticket');
      await usual();
      const w = await k.preview(ids);
      expect(w.memberDiscounts).toEqual([]);
      // 券、次卡能用的明细里没有折过的门票；输券码核对也一样（主手牌、第三位的门票减过按摩礼遇，一张都用不上）
      expect(w.countCardLines!.filter((l) => l.ticketTypeId !== null)).toHaveLength(0);
      const code = await ticketCoupon(m);
      const scan = await api(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/checkout-coupon', { visitIds: ids, code });
      expect(scan.body, JSON.stringify(scan.body)).toMatchObject({ found: true, option: { usable: false } });
      const done = await settled(ids);
      expect(await onLines(ids)).toMatchObject([{ name: '门票', off }]);
      expect(ticket + 8800 - off + done.cash + paidBy(done.c, 'line_discount')).toBe(done.c.totalAmount);
      await k.booksOk();
      // 反结账重结：同一个数
      await reopen(done.c.id);
      expect((await k.preview(ids)).lineDiscountAmount).toBe(w.lineDiscountAmount);
      const again = await settled(ids);
      // 只在团员离场时用过的权益，也不能再改类别
      const b = await d.find('ticket');
      const r = await api(k.app, k.ctx.owner, 'PUT', `/api/benefits/${b.id}`, { ...b, expectedVersion: b.version, category: 'info' });
      expect([r.status, errorCode(r)]).toEqual([422, 'BENEFIT_CATEGORY_LOCKED']);
      // 反结账以后门票另外改了价：以手工为准，离场折扣让位，不叠加
      await reopen(again.c.id);
      const cut = await api(k.app, k.ctx.owner, 'POST', `/api/frontdesk/visits/${ids[1]}/ticket-discount`, { clientKey: randomUUID(), expectedAmount: ticket, rate: 50, reason: '重新谈的' });
      expect(cut.status, JSON.stringify(cut.body)).toBe(200);
      const x = await k.preview(ids);
      expect(x.visits.find((v) => v.visitId === ids[1])!.ticket).toMatchObject({ leaveCut: null, discount: { discount: Math.round(ticket / 2) } });
      await settled(ids);
      expect((await onLines(ids)).filter((l) => l.status === 'active')).toEqual([]);
      await k.booksOk();
    } finally {
      await d.pause('ticket');
      await usual();
    }
  });

  await step('⑪b 团员做的按摩打过离场折扣：最后按摩礼遇、过夜标准看的按摩金额照原价算', async () => {
    const spa = await k.newItem('按摩一钟', 160_000);
    await k.ctx.sql`UPDATE service_items SET catalog_key = 'massage|大堂|按摩|按摩一钟' WHERE id = ${spa.id}`;
    const { ids } = await k.team(3, { members: { 1: await d.member('按摩会员') }, fruitFor: [2] });
    await k.post(ids[1]!, spa);
    await left([ids[1]!], 144_000);
    const p = await k.preview(ids);
    // 满 ¥1600 得一张：按 ¥1440 算就没有了
    expect(p.visits.find((v) => v.visitId === ids[1])!.ticket!.gift?.amount).toBeGreaterThan(0);
    await settled(ids);
    const [bill] = await k.ctx.sql<{ id: number }[]>`SELECT bill_id AS id FROM visits WHERE id = ${ids[1]!}`;
    expect(await massageLinesOf(k.ctx.sql, [bill!.id])).toMatchObject([{ amount: 160_000, finalAmount: null }]);
    await k.booksOk();
  });

  await step('⑪c 门票自付但没折到（离场时减过按摩礼遇，还剩含餐的那截自付）：最后不用礼遇了，这张门票也不再进会员折扣——他已经付清', async () => {
    const spa = await k.newItem('按摩整套', 160_000);
    await k.ctx.sql`UPDATE service_items SET catalog_key = 'massage|大堂|按摩|按摩整套' WHERE id = ${spa.id}`;
    const meal = (await k.ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM ticket_types WHERE name = '含餐门票'`)[0]!.id;
    const { ids } = await k.team(3, { members: { 1: await d.member('礼遇会员') }, fruitFor: [], ticketTypeId: meal, booking: { packageId: selfTicketPkg } });
    await k.post(ids[1]!, spa);
    // 按摩 ¥1600 九折；门票被自己的按摩减掉裸票那截，剩下的照原价付
    const p = await k.plan([ids[1]!]);
    expect(p.memberDiscountAmount).toBe(16_000);
    await left([ids[1]!], p.collect!);
    const [s] = await saved(ids[1]!);
    expect(s).toMatchObject({ coverTicket: true, ticketHit: false });
    expect(s!.ticketCents).toBeGreaterThan(0);
    const off = (await api<CheckoutPreview>(k.app, k.ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}&massageGift=off`)).body;
    expect(off.visits.find((v) => v.visitId === ids[1])!.ticket!.gift).toBeNull();
    expect(off.memberDiscounts).toEqual([]);
    // 券、次卡照旧能用没折过的门票
    expect(off.countCardLines!.filter((l) => l.ticketTypeId !== null)).toHaveLength(3);
    const done = await api<CheckoutDetail>(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: ids,
      massageGift: false,
      expectedTotal: off.totalAmount,
      expectedLineDiscount: off.lineDiscountAmount,
      payments: [...offsetsOf(off.deposits ?? []), { method: 'cash', amount: off.totalAmount - off.lineDiscountAmount! - p.collect! }],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await k.booksOk();
  });

  await step('⑫ 清单套餐一行两份、配一份（¥176）：只折自付的 ¥88，省 ¥8.80；最后那一行收 ¥167.20，挂主与自付的分法不变', async () => {
    const { ids, bookingId } = await k.team(3, { members: { 1: await d.member('两份会员') }, fruitFor: [], booking: { packageId: quotaPkg } });
    // 以前建的清单套餐预订没有成交价，按清单份数分挂主与自付
    await k.ctx.sql`UPDATE group_bookings SET deal_price_cents = NULL WHERE id = ${bookingId}`;
    await k.post(ids[1]!, k.fruit, 2);
    const before = await k.plan([ids[1]!]);
    expect(before).toMatchObject({ selfAmount: 8800, memberDiscountAmount: 880, collect: 7920 });
    await left([ids[1]!], 7920);
    expect((await k.split(ids[1]!)).masterAmount).toBe(before.masterAmount);
    expect((await saved(ids[1]!))[0]!.lines).toMatchObject([{ amount: 8800, hit: true }]);
    const p = await k.preview(ids);
    // 挂主的那一份跟着整行走：不再进会员折扣，只剩门票
    expect(p.memberDiscounts![0]!.base).toBe(ticketOf(p, ids[1]!));
    const done = await settled(ids);
    expect(await onLines(ids)).toMatchObject([{ name: '果盘', off: 880 }]);
    expect(done.cash).toBe(done.preview.visits.reduce((n, v) => n + v.ticket!.amount, 0) + 8800 - paidBy(done.c, 'member_discount'));
    await k.booksOk();
  });

  await step('⑬ 套餐按成交价收、不收服务费、抹到元，套餐外唯一的那一行打过折：团员抹的零头记在那一行上，主手牌不替他补', async () => {
    await withRules({ roundOff: 'jiao' }, async () => {
      const odd = await k.newItem('小食', 1230);
      const { ids } = await k.team(3, { members: { 1: await d.member('套餐会员') }, fruitFor: [], booking: { packageId: quotaPkg } });
      await k.post(ids[1]!, odd);
      // 12.30 省 1.23，应付 11.07，收 11、抹 0.07
      expect(await k.plan([ids[1]!])).toMatchObject({ needPrepay: 1107, roundOff: 7, collect: 1100, memberDiscountAmount: 123 });
      await left([ids[1]!], 1100);
      const p = await k.preview(ids);
      const deal = p.visits.reduce((n, v) => n + (v.deal!.price + v.deal!.shortfall), 0);
      const done = await settled(ids);
      // 主手牌付的就是三份成交价（抹到元）
      expect(done.cash).toBe(Math.floor(deal / 100) * 100);
      expect(1100 + done.cash + paidBy(done.c, 'line_discount')).toBe(done.c.totalAmount);
      const round = 7 + (deal % 100);
      expect((await onLines(ids)).map((x) => [x.off, x.status])).toEqual([[123 + round, 'active']]);
      expect((await onLines(ids))[0]!.reason).toContain('自动抹零');
      await k.booksOk();
      await reopen(done.c.id);
      expect((await k.preview(ids)).lineDiscountAmount).toBe(p.lineDiscountAmount);
      await settled(ids);
      await k.booksOk();
    });
  });

  await step('⑬b 套餐团反结账以后作废了占套餐份数的那一份：折过的那份补进套餐，离场折扣让位，整团能结', async () => {
    const { ids } = await k.team(3, { members: { 1: await d.member('补位会员') }, fruitFor: [], booking: { packageId: quotaPkg } });
    const first = await k.post(ids[1]!, k.fruit);
    await k.post(ids[1]!, k.fruit);
    // 第一份在套餐内，第二份自付、九折
    await left([ids[1]!], 7920);
    const done = await settled(ids);
    expect(await onLines(ids)).toMatchObject([{ name: '果盘', off: 880 }]);
    await reopen(done.c.id);
    expect((await api(k.app, k.duty, 'POST', `/api/frontdesk/lines/${first}/void`, { reason: '客人没点' })).status).toBe(200);
    const p = await k.preview(ids);
    expect(p.visits.find((v) => v.visitId === ids[1])!.lines[0]).toMatchObject({ discount: 0, dealCovered: 8800 });
    await settled(ids);
    expect((await onLines(ids)).filter((x) => x.status === 'active')).toEqual([]);
    await k.booksOk();
  });

  await step('⑭ 主手牌先走、押的已经够全团：团员不用掏钱，折扣照记，多押的最后退给主手牌', async () => {
    const m = await d.member('后走会员');
    const { ids } = await k.team(3, { members: { 1: m } });
    const s = await k.split(ids[0]!);
    const boss = await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${ids[0]}/team-leave`, {
      clientKey: randomUUID(),
      expectedMaster: s.masterAmount,
      expectedSelf: s.selfAmount,
      payments: cash(s.needPrepay + 100_000),
    });
    expect(boss.status, JSON.stringify(boss.body)).toBe(200);
    expect(await k.plan([ids[1]!])).toMatchObject({ memberDiscountAmount: 880, needPrepay: 0, blockers: [] });
    await left([ids[1]!], 0);
    expect((await saved(ids[1]!))[0]!.amount).toBe(880);
    const p = await k.preview(ids);
    const due = p.totalAmount - 880 - p.memberDiscounts![0]!.amount;
    // 押着的比应收多：只抵应收那么多，多的当面退
    const done = await k.settle(ids, { change: (rows) => rows.map((r) => ({ ...r, amount: due })), extra: { depositReturnNote: '负责人' } });
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(await onLines(ids)).toMatchObject([{ off: 880 }]);
    await k.booksOk();
  });

  await step('⑭b 主手牌走了以后两位又各点了一份：一起走按全团还差的封顶，与一位一位办是同一个数', async () => {
    const { ids } = await k.team(4, { members: { 1: await d.member('封顶会员一'), 2: await d.member('封顶会员二', 30_000) } });
    const s = await k.split(ids[0]!);
    const boss = await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${ids[0]}/team-leave`, {
      clientKey: randomUUID(),
      expectedMaster: s.masterAmount,
      expectedSelf: s.selfAmount,
      payments: cash(s.needPrepay),
    });
    expect(boss.status, JSON.stringify(boss.body)).toBe(200);
    for (const i of [1, 2]) await k.post(ids[i]!, k.fruit, 2);
    const both = await k.plan([ids[1]!, ids[2]!]);
    expect(both.memberDiscountAmount).toBe(2640 + 5280);
    const one = await k.plan([ids[1]!]);
    expect(one.collect).toBe(both.pays[0]);
    // 这一位最多付到自己折后的数
    expect(one.collect).toBeLessThanOrEqual(26400 - 2640);
    await left([ids[1]!], one.collect!);
    const two = await k.plan([ids[2]!]);
    expect(two.collect).toBeLessThanOrEqual(26400 - 5280);
    await left([ids[2]!], two.collect!);
  });

  await step('CX105 ⑧ 之前照原价收过预付：加上折扣比自己付的还多，先拦下写明；退掉以后照折后的收。没有折扣的照旧不拦', async () => {
    const { ids } = await k.team(3, { members: { 1: await d.member('预付会员') } });
    const pre = async (visitId: number, amount: number) => {
      // 值班经理收的他自己能退（退预付要授权，CX09）
      const r = await api(k.app, k.duty, 'POST', `/api/frontdesk/visits/${visitId}/deposits`, {
        clientKey: randomUUID(),
        amount,
        method: 'cash',
        reason: '预付当前消费',
        kind: 'current_bill_prepay',
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    await pre(ids[1]!, 8800);
    const p = await k.plan([ids[1]!]);
    expect(p.blockers).toEqual([expect.stringMatching(/已预付 ¥88\.00.*会员折扣省的 ¥8\.80.*多 ¥8\.80.*先退预付/)]);
    expect(errorCode(await k.leave(p, []))).toBe('TEAM_LEAVE_BLOCKED');
    const [dep] = await k.ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM tag_deposits WHERE visit_id = ${ids[1]!}`;
    expect((await api(k.app, k.duty, 'POST', `/api/frontdesk/deposits/${dep!.id}/refund`, { clientKey: randomUUID() })).status).toBe(200);
    await left([ids[1]!], 7920);
    await pre(ids[2]!, 9000);
    expect((await k.plan([ids[2]!])).blockers).toEqual([]);
    await left([ids[2]!], 0);
    await settled(ids);
    await k.booksOk();
  });

  await step('负责人、全部挂主的团、同行优惠：都不在团员结账里打', async () => {
    const all = await k.team(3, { payMode: 'all_master', members: { 1: await d.member('挂主会员') } });
    expect(await k.plan([all.ids[1]!])).toMatchObject({ memberDiscountAmount: 0, needPrepay: 0 });
    await left([all.ids[1]!], 0);
    expect(await saved(all.ids[1]!)).toEqual([]);
    const { ids } = await k.team(3, { members: { 0: await d.member('会员负责人') } });
    expect((await k.split(ids[0]!)).memberDiscount ?? null).toBeNull();
    // 同行优惠打的是不是会员的客人：团员自己结账时不算
    const sib = await d.find('bill');
    const set = await api(k.app, k.ctx.owner, 'PUT', `/api/benefits/${sib.id}`, { ...sib, expectedVersion: sib.version, discountTarget: 'companion_bill', companionCount: 2 });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    try {
      expect(await k.plan([ids[1]!])).toMatchObject({ memberDiscountAmount: 0, collect: 8800 });
    } finally {
      await usual();
    }
    await settled(all.ids);
  });
});

test('自检与整单打折', async ({ step }) => {
  await step('结账单上折掉的与离场时记的对不上（少了、多了）、没结清还挂着：自检报出来是哪张手牌', async () => {
    const { ids } = await k.team(3, { members: { 1: await d.member('自检会员') } });
    await left([ids[1]!], 7920);
    const done = await settled(ids);
    const check = async () => (await api<{ key: string; ok: boolean; detail: string }[]>(k.app, k.ctx.owner, 'GET', '/api/frontdesk/checks')).body.find((c) => c.key === 'team_leave_discounts')!;
    expect(await check()).toMatchObject({ ok: true });
    const [code] = await k.ctx.sql<{ code: string }[]>`SELECT h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${ids[1]!}`;
    const tamper = async (final: number, f: () => Promise<void>) => {
      const set = (n: number) =>
        k.ctx.sql.begin(async (tx) => {
          await tx`ALTER TABLE bill_line_discounts DISABLE TRIGGER bill_line_discounts_guard`;
          await tx`UPDATE bill_line_discounts SET final_amount = ${n} WHERE rule = 'team_member' AND status = 'active' AND bill_id = (SELECT bill_id FROM visits WHERE id = ${ids[1]!})`;
          await tx`ALTER TABLE bill_line_discounts ENABLE TRIGGER bill_line_discounts_guard`;
        });
      await set(final);
      try {
        await f();
      } finally {
        await set(7920);
      }
    };
    for (const final of [7921, 7919]) await tamper(final, async () => expect(await check()).toMatchObject({ ok: false, detail: expect.stringContaining(code!.code) }));
    expect(await check()).toMatchObject({ ok: true });
    await reopen(done.c.id);
    expect(await check()).toMatchObject({ ok: true });
    await settled(ids);
  });

  await step('团员离场以前按原来的应收打过整单折扣：离场打了会员折扣以后能打折的少了，要按现在的重新打', async () => {
    const { ids } = await k.team(3, { members: { 1: await d.member('整单会员') } });
    const p = await k.preview(ids);
    const base = p.discountBase!;
    const amount = base - Math.round((base * 9500) / 10000);
    const add = async (b: number, a: number) =>
      api(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/bill-adjustments', {
        clientKey: randomUUID(),
        visitIds: ids,
        kind: 'bill_discount',
        rateBp: 9500,
        base: b,
        amount: a,
        grantId: await k.grant(ids, a, '老客整单'),
      });
    const made = await add(base, amount);
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    await left([ids[1]!], 7920);
    // 页面照核对算好的收款（整单折扣那一笔另加）
    const { body } = await k.settle(ids);
    const adjustmentId = (await k.preview(ids)).billAdjustments![0]!.id;
    const r = await api(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/checkouts', { ...body, clientKey: randomUUID(), payments: [{ method: 'discount', amount, adjustmentId }, ...body.payments] });
    expect([r.status, errorCode(r)], JSON.stringify(r.body)).toEqual([409, 'ADJUSTMENT_BASE']);
    expect(r.body).toMatchObject({ error: { message: expect.stringContaining('会员折扣 ¥8.80') } });
  });
});

/** 方案里的几个算例（服务费 10%、抹到元）：主手牌应收 ¥500（门票 ¥199 + ¥301），团员 A 自付 ¥54.80（¥39 + ¥15.80）、挂主门票 ¥199，九折 */
test('算例逐笔核对到分', async ({ step }) => {
  let t199 = 0;
  const item: Record<string, { id: number; price: number }> = {};
  const example = async (name: string, o: { boss?: boolean; b?: boolean } = {}) => {
    const a = await d.member(`${name}九折`);
    const { ids } = await k.team(o.b ? 3 : 2, {
      fruitFor: [],
      members: { 1: a, ...(o.boss ? { 0: await d.member(`${name}主手牌`, 30_000) } : {}), ...(o.b ? { 2: await d.member(`${name}八折`, 30_000) } : {}) },
      ticketTypeId: t199,
    });
    await k.post(ids[0]!, item.big!);
    await k.post(ids[1]!, item.plate!);
    await k.post(ids[1]!, item.drink!);
    if (o.b) await k.post(ids[2]!, item.dish!);
    return ids;
  };
  const run = (f: () => Promise<void>) => withRules({ serviceFeeBp: 1000, roundOff: 'jiao', hkdRatePpm: 920_000 }, f);
  /** 整团结：主手牌付 master；收的（leaves）+ 主手牌 + 券 + 折扣 + 抹零 = 整单应收 */
  const close = async (ids: number[], want: { leaves: number; master: number; fee: number; member: number; memberBase?: number; round: number; lines: number; coupon?: number }) => {
    const q = await k.preview(ids);
    expect(q.lineDiscountAmount).toBe(want.lines);
    expect(q.memberDiscounts![0]).toMatchObject({ amount: want.member, ...(want.memberBase ? { base: want.memberBase } : {}) });
    const done = await settled(ids);
    expect(done.cash).toBe(want.master);
    expect(done.payable).toBe(want.leaves + want.master);
    expect(done.c.totalAmount).toBe(q.totalAmount + want.fee);
    expect([paidBy(done.c, 'line_discount'), paidBy(done.c, 'member_discount'), paidBy(done.c, 'coupon')]).toEqual([want.lines + want.round, want.member, want.coupon ?? 0]);
    expect(want.leaves + want.master + (want.coupon ?? 0) + want.lines + want.round + want.member).toBe(done.c.totalAmount);
    await k.booksOk();
    return done;
  };

  await step('准备：¥199 的门票、¥301 / ¥39 / ¥15.80 / ¥30 的项目', async () => {
    const made = await api(k.app, k.ctx.owner, 'POST', '/api/frontdesk/ticket-types', {
      note: '',
      active: true,
      isDefault: false,
      sortOrder: 96,
      autoPick: false,
      name: '算例门票',
      hours: 12,
      price: 19_900,
      meals: 0,
    });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    t199 = (await k.ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM ticket_types WHERE name = '算例门票'`)[0]!.id;
    item.big = await k.newItem('大件', 30_100);
    item.plate = await k.newItem('小果盘', 3900);
    item.drink = await k.newItem('饮料', 1580);
    item.dish = await k.newItem('小碟', 3000);
  });

  await step('算例 1：A 折 ¥5.48、服务费 ¥4.93、应付 ¥54.25、收 ¥54；最后会员折扣只按挂主的 ¥199 算 ¥19.90，全团 ¥801、主手牌付 ¥747', () =>
    run(async () => {
      const ids = await example('例一');
      const p = await left([ids[1]!], 5400);
      expect(p).toMatchObject({ selfAmount: 5480 + 493, memberDiscountAmount: 548, needPrepay: 5425, roundOff: 25 });
      expect(p.splits[0]!.selfFee).toBe(493);
      const done = await close(ids, { leaves: 5400, master: 74700, fee: 7284, member: 1990, memberBase: 19900, round: 26, lines: 548 });
      // 折掉的按最大余数分到两行，加起来正好 ¥5.48
      expect((await onLines(ids)).map((x) => x.off)).toEqual([390, 158]);
      expect(done.payable).toBe(80100);
    }),
  );

  await step('算例 2：主手牌也是会员、八折更省 ¥100：A 照折 ¥5.48、收 ¥54，全团 ¥712、主手牌付 ¥658', () =>
    run(async () => {
      const ids = await example('例二', { boss: true });
      await left([ids[1]!], 5400);
      await close(ids, { leaves: 5400, master: 65800, fee: 6483, member: 10000, memberBase: 50000, round: 115, lines: 548 });
    }),
  );

  await step('算例 3：A 与 B（八折、自付 ¥30）一起走：各打各的，合计 ¥80.65 收 ¥80，零头记在 A；全团 ¥1,024、主手牌付 ¥944', () =>
    run(async () => {
      const ids = await example('例三', { b: true });
      const p = await left([ids[1]!, ids[2]!], 8000);
      expect(p).toMatchObject({ pays: [5425, 2640], roundOffs: [65, 0], memberDiscountAmount: 548 + 600 });
      expect([await prepaid(ids[1]!), await prepaid(ids[2]!)]).toEqual([5360, 2640]);
      const done = await close(ids, { leaves: 8000, master: 94400, fee: 9315, member: 3980, memberBase: 19900, round: 67, lines: 1148 });
      expect(done.payable).toBe(102400);
    }),
  );

  await step('算例 4：¥30 通用券先折再抵，应付 ¥21.25 收 ¥21；¥200 的券抵 ¥49.32、不用收钱；主手牌都付 ¥747', () =>
    run(async () => {
      const a = await example('例四');
      await held(a[1]!, 3000);
      const p = await left([a[1]!], 2100);
      expect(p).toMatchObject({ groupBuyAmount: 3000, memberDiscountAmount: 548, needPrepay: 2125, roundOff: 25 });
      expect(p.splits[0]!.selfFee).toBe(193);
      await close(a, { leaves: 2100, master: 74700, fee: 6984, member: 1990, round: 26, lines: 548, coupon: 3000 });
      const b = await example('例四大券');
      await held(b[1]!, 20000);
      expect(await left([b[1]!], 0)).toMatchObject({ groupBuyAmount: 4932, needPrepay: 0 });
      expect(await leaveCents(b[1]!)).toEqual([4932]);
      await close(b, { leaves: 0, master: 74700, fee: 6791, member: 1990, round: 1, lines: 548, coupon: 4932 });
    }),
  );

  await step('算例 5：收 ¥54，给 HK$60 折 ¥55.20、找 ¥1.20；挂账占 ¥54 额度，整团结完应收 ¥54', () =>
    run(async () => {
      const a = await example('例五港元');
      await left([a[1]!], 5400, [{ method: 'cash', amount: 5400, ref: '', hkd: { tendered: 6000, ratePpm: 920_000 } }]);
      expect(await k.ctx.sql`SELECT amount::int AS n, fx_worth::int AS w, fx_change::int AS c FROM tag_deposits WHERE visit_id = ${a[1]!}`).toEqual([{ n: 5400, w: 5520, c: 120 }]);
      await close(a, { leaves: 5400, master: 74700, fee: 7284, member: 1990, round: 26, lines: 548 });
      const acc = (await api<{ id: number; code: string }[]>(k.app, k.ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'MD05', name: '算例单位' })).body.find((x) => x.code === 'MD05')!;
      const b = await example('例五挂账');
      await left([b[1]!], 5400, [{ method: 'on_account', accountId: acc.id, signer: '张会计', amount: 5400 }], k.duty);
      await settled(b, { cookie: k.duty });
      expect(await k.ctx.sql`SELECT amount_cents::int AS n, status FROM ar_charges WHERE account_id = ${acc.id}`).toEqual([{ n: 5400, status: 'open' }]);
    }),
  );

  await step('CX105 ⑩ 本月会员权益与营销成本把团员离场打的也算上：与结账单里的折扣行一分不差', async () => {
    const [sum] = await k.ctx.sql<{ line: number; pay: number }[]>`
      SELECT (SELECT coalesce(sum(least(x.off, t.amount_cents)), 0)::int FROM team_leave_discounts t JOIN visits v ON v.id = t.visit_id AND v.status = 'settled'
               JOIN LATERAL (SELECT sum(y.list_amount - y.final_amount) AS off FROM bill_line_discounts y WHERE y.bill_id = v.bill_id AND y.rule = 'team_member' AND y.status = 'active') x ON x.off IS NOT NULL) AS line,
             (SELECT coalesce(sum(p.amount), 0)::int FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id WHERE p.method = 'member_discount' AND c.status = 'completed') AS pay`;
    expect(sum!.line).toBeGreaterThan(0);
    expect((await benefitSummary(k.ctx.sql, k.today)).memberDiscount.amount).toBe(sum!.line + sum!.pay);
    const cost = await marketingCost(k.ctx.sql, k.today, k.today, await loadMembershipRules(k.ctx.sql));
    expect(cost.discounts.rows.reduce((n, r) => n + r.amount, 0)).toBe(sum!.line + sum!.pay);
  });
});
