// 团员结账用团购券（店主 2026-12-18 CX100「只抵这位团员自己付的部分，挂主的部分不用团员的券抵」，docs/CASHIER_REVAMP.md 第 15.8 节）：
//   · 券照旧先登记在账单上（F11，SY5）；团员结账按自己付的那几行算抵多少，剩下的才收；抵不到自己付的部分的，先撤掉才能结；
//   · 离场那一刻把抵了多少记在登记上（leave_cents）；团队最后一起结账照这个数抵，面值再大也不多抵主手牌的；
//   · 离场以后不能再登记、撤掉；最后那张单反结账以后券回到登记着，重结仍抵那么多，这时才能撤掉、重登来更正；
//   · 服务费按减掉券以后的算，再抹零：团员收的、券抵的、主手牌付的加起来正好是整单应收。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { CheckoutDetail } from '@shared/checkout';
import type { VisitDetail } from '@shared/frontdesk';
import type { GroupPackage } from '@shared/group-reception';
import { api } from './helpers';
import { test } from './steps';
import { errorCode, teamLeaveKit, type TeamLeaveKit } from './team-leave-kit';

let k: TeamLeaveKit;
let coupons = 0;
/** 登记一张团购券（默认通用代金券） */
const hold = async (visitId: number, faceCents: number, cover: { coverTicket?: boolean; lineIds?: number[]; code?: string } = {}) => {
  const { code = `TLGB${String(++coupons).padStart(8, '0')}`, ...rest } = cover;
  const r = await api<VisitDetail>(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/group-buys`, {
    clientKey: randomUUID(),
    platform: 'meituan',
    dealName: '团购套餐',
    code,
    faceCents,
    ...rest,
  });
  return { r, code };
};
const held = async (visitId: number, faceCents: number, cover?: Parameters<typeof hold>[2]) => {
  const x = await hold(visitId, faceCents, cover);
  expect(x.r.status, JSON.stringify(x.r.body)).toBe(200);
  return x.code;
};
const remove = (holdId: number) => api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/group-buys/${holdId}/remove`, { clientKey: randomUUID(), reason: '客人不用了' });
const holds = (visitId: number) =>
  k.ctx.sql<{ id: number; code: string; status: string; leaveCents: number | null }[]>`
    SELECT id::int AS id, code, status, leave_cents::int AS leave_cents FROM visit_group_buys WHERE visit_id = ${visitId} ORDER BY id`;
const depositSum = async (visitId: number) => (await k.ctx.sql<{ n: number }[]>`SELECT coalesce(sum(amount), 0)::int AS n FROM tag_deposits WHERE visit_id = ${visitId} AND status = 'held'`)[0]!.n;
const cash = (amount: number) => [{ method: 'cash', amount, ref: '' }];
const left = async (visitId: number, paid: number) => {
  const p = await k.plan([visitId]);
  expect(p.collect).toBe(paid);
  const r = await k.leave(p, paid > 0 ? cash(paid) : []);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const couponsPaid = (c: CheckoutDetail) => c.payments.filter((p) => p.method === 'coupon').map((p) => [p.coupon!.code, p.amount]);
const setRules = async (rules: object) => expect((await api(k.app, k.ctx.owner, 'PUT', '/api/frontdesk/rules', rules)).status).toBe(200);
/** 这几张此刻的门票合计（都挂主手牌） */
const tickets = async (ids: number[]) => (await k.preview(ids)).visits.reduce((n, v) => n + (v.ticket?.amount ?? 0), 0);

beforeAll(async () => {
  k = await teamLeaveKit({ prefix: 'B', packageCode: 'GBC' });
}, 60_000);
afterAll(async () => k?.ctx.close());

test('团员结账用登记的团购券', async ({ step }) => {
  await step('券正好抵完自己付的：不用收钱直接离场，记下抵了 ¥88；离场以后登记、撤掉都拒绝；最后一起结账照这个数抵', async () => {
    const { ids } = await k.team(3, { fruitFor: [2] });
    const line = await k.post(ids[1]!, k.fruit);
    const code = await held(ids[1]!, 8800, { lineIds: [line] });
    const p = await k.plan([ids[1]!]);
    expect(p).toMatchObject({ selfAmount: 8800, groupBuyAmount: 8800, needPrepay: 0, collect: 0, blockers: [] });
    expect(p.splits[0]).toMatchObject({ selfAmount: 8800, groupBuyAmount: 8800, needPrepay: 0 });
    // 不用收钱的还带收款：拒绝
    expect(errorCode(await k.leave(p, cash(8800)))).toBe('TEAM_LEAVE_NO_PAY');
    await left(ids[1]!, 0);
    expect(await holds(ids[1]!)).toMatchObject([{ code, status: 'active', leaveCents: 8800 }]);
    const [log] = await k.ctx.sql<{ detail: { groupBuys?: object[] } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'frontdesk_team_leave' AND target_id = ${String(ids[1])}`;
    expect(log!.detail.groupBuys).toEqual([{ holdId: (await holds(ids[1]!))[0]!.id, code, amount: 8800 }]);
    const more = await hold(ids[1]!, 1000);
    expect([more.r.status, errorCode(more.r)]).toEqual([409, 'TEAM_LEFT']);
    const gone = await remove((await holds(ids[1]!))[0]!.id);
    expect([gone.status, errorCode(gone)]).toEqual([409, 'TEAM_LEFT']);
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(couponsPaid(done.res.body)).toEqual([[code, 8800]]);
    expect(done.cash).toBe(done.preview.totalAmount - 8800);
    await k.booksOk();
  });

  await step('通用券面值 ¥200：只抵自己付的 ¥88，不碰挂主的 ¥50 和门票；主手牌要付的正好是挂主的', async () => {
    const { ids } = await k.team(3);
    await k.post(ids[1]!, k.tea);
    const code = await held(ids[1]!, 20000);
    expect(await k.plan([ids[1]!])).toMatchObject({ groupBuyAmount: 8800, needPrepay: 0 });
    await left(ids[1]!, 0);
    await left(ids[2]!, 8800);
    expect(await holds(ids[1]!)).toMatchObject([{ leaveCents: 8800 }]);
    const mine = (await tickets(ids)) + 5000;
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(couponsPaid(done.res.body)).toEqual([[code, 8800]]);
    expect(done.cash).toBe(mine);
    await k.booksOk();
  });

  await step('券抵一部分：剩下的才收；核对以后又登了一张、撤了一张的，收的钱对不上整笔拒绝，没离场也没记抵了多少', async () => {
    const { ids } = await k.team(3);
    const before = await k.plan([ids[1]!]);
    await held(ids[1]!, 5000);
    const stale = await k.leave(before, cash(8800));
    expect([stale.status, errorCode(stale)]).toEqual([409, 'PREPAY_REQUIRED']);
    expect(stale.body).toMatchObject({ error: { message: expect.stringContaining('团购券抵 ¥50.00'), details: { needPrepay: 3800, collect: 3800 } } });
    const p = await k.plan([ids[1]!]);
    await remove((await holds(ids[1]!))[0]!.id);
    expect(errorCode(await k.leave(p, cash(3800)))).toBe('PREPAY_REQUIRED');
    expect(await k.leftAt(ids[1]!)).toBeNull();
    const code = await held(ids[1]!, 5000);
    await left(ids[1]!, 3800);
    expect((await holds(ids[1]!)).map((h) => [h.status, h.leaveCents])).toEqual([
      ['removed', null],
      ['active', 5000],
    ]);
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(couponsPaid(done.res.body)).toEqual([[code, 5000]]);
    await k.booksOk();
  });

  await step('抵不到自己付的部分：只抵挂主的项目、抵挂主的门票、前一张已经抵完、全部挂主的团，都先拦下写明撤掉哪张；撤掉能走', async () => {
    const { ids } = await k.team(3);
    const tea = await k.post(ids[1]!, k.tea);
    const a = await held(ids[1]!, 5000, { lineIds: [tea] });
    const b = await held(ids[1]!, 30000, { coverTicket: true });
    await held(ids[1]!, 8800);
    const d = await held(ids[1]!, 1000);
    const p = await k.plan([ids[1]!]);
    const blocked = p.blockers.filter((x) => x.includes('团购券'));
    expect(blocked).toHaveLength(3);
    for (const [i, c] of [a, b, d].entries()) expect(blocked[i]).toContain(`尾号 ${c.slice(-4)}`);
    const refused = await k.leave(p, []);
    expect([refused.status, errorCode(refused)]).toEqual([409, 'TEAM_LEAVE_BLOCKED']);
    expect(await k.leftAt(ids[1]!)).toBeNull();
    for (const h of await holds(ids[1]!)) if ([a, b, d].includes(h.code)) expect((await remove(h.id)).status).toBe(200);
    await left(ids[1]!, 0);

    const all = await k.team(3, { payMode: 'all_master' });
    await held(all.ids[1]!, 8800);
    const q = await k.plan([all.ids[1]!]);
    expect(q.blockers.some((x) => x.includes('抵不到自己付的部分'))).toBe(true);
    expect(errorCode(await k.leave(q, []))).toBe('TEAM_LEAVE_BLOCKED');
    expect((await remove((await holds(all.ids[1]!))[0]!.id)).status).toBe(200);
    await left(all.ids[1]!, 0);
  });

  await step('几张一起走：券只抵自己那张的，每张各收各的；剩下的能挂账', async () => {
    const { ids } = await k.team(4);
    await held(ids[1]!, 5000);
    await held(ids[2]!, 20000);
    const p = await k.plan([ids[1]!, ids[2]!, ids[3]!]);
    expect(p).toMatchObject({ pays: [3800, 0, 8800], groupBuyAmount: 13800, collect: 12600 });
    const acc = await api<{ id: number; code: string }[]>(k.app, k.ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'GB01', name: '券团单位' });
    const accountId = acc.body.find((x) => x.code === 'GB01')!.id;
    const r = await k.leave(p, [{ method: 'on_account', accountId, signer: '张会计', amount: 5000 }, ...cash(7600)], k.duty);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect([await depositSum(ids[1]!), await depositSum(ids[2]!), await depositSum(ids[3]!)]).toEqual([3800, 0, 8800]);
    expect((await holds(ids[1]!))[0]!.leaveCents).toBe(5000);
    expect((await holds(ids[2]!))[0]!.leaveCents).toBe(8800);
    const mine = await tickets(ids);
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(done.cash).toBe(mine);
    await k.booksOk();
  });

  await step('之前收过预付、加上券比自己付的还多：先拦下；退掉预付以后照常', async () => {
    const { ids } = await k.team(3);
    const pre = await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${ids[1]}/deposits`, {
      clientKey: randomUUID(),
      amount: 5000,
      method: 'cash',
      reason: '预付当前消费',
      kind: 'current_bill_prepay',
    });
    expect(pre.status, JSON.stringify(pre.body)).toBe(200);
    await held(ids[1]!, 3000);
    // ¥50 预付 + ¥30 券，还差 ¥8
    expect(await k.plan([ids[1]!])).toMatchObject({ collect: 800, blockers: [] });
    await held(ids[1]!, 1000);
    const p = await k.plan([ids[1]!]);
    expect(p.blockers).toEqual([expect.stringContaining('比自己付的多 ¥2.00')]);
    expect(errorCode(await k.leave(p, []))).toBe('TEAM_LEAVE_BLOCKED');
    await remove((await holds(ids[1]!))[1]!.id);
    await left(ids[1]!, 800);
    const mine = await tickets(ids);
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(done.cash).toBe(mine + 8800);
    await k.booksOk();
  });

  await step('主手牌先走：定金不把团员那张大面值的券当成也抵挂主的；团员后走照样只抵自己的', async () => {
    const { ids } = await k.team(3);
    await k.post(ids[1]!, k.tea);
    await held(ids[1]!, 20000);
    const due = (await k.preview(ids)).totalAmount;
    const m = await k.split(ids[0]!);
    // 全团应收只扣券抵他自己付的 ¥88
    expect(m).toMatchObject({ master: true, teamDue: due - 8800, needPrepay: due - 8800 });
    const boss = await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${ids[0]}/team-leave`, {
      clientKey: randomUUID(),
      expectedMaster: m.masterAmount,
      expectedSelf: m.selfAmount,
      payments: cash(m.needPrepay),
    });
    expect(boss.status, JSON.stringify(boss.body)).toBe(200);
    // 负责人的定金已经把全团的都押着：两位团员都不用再收
    await left(ids[1]!, 0);
    expect(await holds(ids[1]!)).toMatchObject([{ leaveCents: 8800 }]);
    expect(await k.plan([ids[2]!])).toMatchObject({ needPrepay: 0 });
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(done.cash).toBe(0);
    await k.booksOk();
  });

  await step('主手牌先登了一张面值很大的通用券：团员离场时抵的照抵，主手牌的券只抵剩下的，不把团员那张挤成用不上', async () => {
    const { ids } = await k.team(3);
    const big = await held(ids[0]!, 9_000_000);
    const mine = await held(ids[1]!, 8800);
    await left(ids[1]!, 0);
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(couponsPaid(done.res.body)).toEqual(
      expect.arrayContaining([
        [mine, 8800],
        [big, done.preview.totalAmount - 8800],
      ]),
    );
    expect(done.cash).toBe(0);
    await k.booksOk();
  });
});

test('团购券与服务费、抹零、反结账', async ({ step }) => {
  await step('服务费 10%、抹零到元：团员收（自付 − 券）× 1.1 抹零；全团收的、券抵的、抹掉的加起来正好是整单应收', async () => {
    await setRules({ serviceFeeBp: 1000, roundOff: 'jiao' });
    try {
      const { ids } = await k.team(3);
      const code = await held(ids[1]!, 4400);
      // (88 − 44) × 1.1 = 48.4 → 收 48，抹 0.4；另一位 88 × 1.1 = 96.8 → 收 96，抹 0.8
      expect(await k.plan([ids[1]!])).toMatchObject({ selfAmount: 8800 + 440, groupBuyAmount: 4400, needPrepay: 4840, roundOff: 40, collect: 4800 });
      await left(ids[1]!, 4800);
      await left(ids[2]!, 9600);
      const base = await tickets(ids);
      const done = await k.settle(ids);
      expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
      const c = done.res.body as CheckoutDetail;
      // 主手牌只付挂主的门票与它的服务费（抹零到元）
      expect(done.cash).toBe(Math.floor((base * 1.1) / 100) * 100);
      expect(couponsPaid(c)).toEqual([[code, 4400]]);
      const off = c.payments.filter((p) => p.method === 'line_discount').reduce((n, p) => n + p.amount, 0);
      expect(4800 + 9600 + 4400 + done.cash + off).toBe(c.totalAmount);
      expect(c.totalAmount).toBe(base + 17600 + Math.round((base + 17600 - 4400) * 0.1));
      await k.booksOk();
    } finally {
      await setRules({ serviceFeeBp: 0, roundOff: 'none' });
    }
  });

  await step('反结账：券回到登记着、抵了多少留着，重结是同一个数；抵的那一项作废了，能撤掉重登，不会整团结不了账', async () => {
    const { ids } = await k.team(3, { fruitFor: [2] });
    const line = await k.post(ids[1]!, k.fruit);
    const code = await held(ids[1]!, 20000, { lineIds: [line] });
    await left(ids[1]!, 0);
    const first = await k.settle(ids);
    expect(first.res.status, JSON.stringify(first.res.body)).toBe(200);
    const back = async (id: number) => {
      const r = await api(k.app, k.duty, 'POST', `/api/frontdesk/checkouts/${id}/void`, { reason: '收错了重结', refundShiftId: (await k.shift()).id });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    await back(first.res.body.id);
    expect(await holds(ids[1]!)).toMatchObject([{ status: 'active', leaveCents: 8800 }]);
    const again = await k.settle(ids);
    expect(again.res.status, JSON.stringify(again.res.body)).toBe(200);
    expect(couponsPaid(again.res.body)).toEqual([[code, 8800]]);
    expect(again.cash).toBe(first.cash);
    await k.booksOk();
    await back(again.res.body.id);
    const gone = await api(k.app, k.duty, 'POST', `/api/frontdesk/lines/${line}/void`, { reason: '客人没点' });
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(errorCode((await k.settle(ids)).res)).toBe('GROUP_BUY_UNUSABLE');
    expect((await remove((await holds(ids[1]!))[0]!.id)).status).toBe(200);
    await held(ids[1]!, 3000, { code });
    expect((await holds(ids[1]!)).map((h) => [h.status, h.leaveCents])).toEqual([
      ['removed', 8800],
      ['active', null],
    ]);
    const end = await k.settle(ids);
    expect(end.res.status, JSON.stringify(end.res.body)).toBe(200);
    expect(couponsPaid(end.res.body)).toEqual([[code, 3000]]);
    await k.booksOk();
  });

  await step('抵门票的券：同行多出来的按摩礼遇不再减这张门票（离场时已经抵过），整团照样能结；自己的按摩减掉的那截照旧减，券抵剩下的', async () => {
    const spa = await k.newItem('按摩整套', 160_000);
    await k.ctx.sql`UPDATE service_items SET catalog_key = 'massage|大堂|按摩|按摩整套' WHERE id = ${spa.id}`;
    const pkg = await api<GroupPackage[]>(k.app, k.ctx.owner, 'POST', '/api/group-packages', {
      code: 'GBC-SELF',
      name: 'GBC-SELF',
      defaultPayMode: 'partial_self',
      rules: { coverTicket: false, includedCategories: [], includedItemIds: [k.tea.id] },
    });
    expect(pkg.status, JSON.stringify(pkg.body)).toBe(200);
    const packageId = pkg.body.find((p) => p.code === 'GBC-SELF')!.id;
    const ticketOf = async (all: number[], id: number) => (await k.preview(all)).visits.find((v) => v.visitId === id)!.ticket!;
    const finish = async (ids: number[], code: string, amount: number) => {
      const end = await k.settle(ids);
      expect(end.res.status, JSON.stringify(end.res.body)).toBe(200);
      expect(couponsPaid(end.res.body)).toEqual([[code, amount]]);
      await k.booksOk();
    };

    // 门票全用券抵了先走；主手牌的按摩满三张：自己一张，多的两张只减得到第三位
    const a = await k.team(3, { fruitFor: [], booking: { packageId } });
    const full = (await ticketOf([a.ids[1]!], a.ids[1]!)).amount;
    const code = await held(a.ids[1]!, 200_000, { coverTicket: true });
    await left(a.ids[1]!, 0);
    expect((await holds(a.ids[1]!))[0]!.leaveCents).toBe(full);
    await k.post(a.ids[0]!, spa, 4);
    const q = await k.preview(a.ids);
    expect(q.visits.map((v) => !!v.ticket?.gift)).toEqual([true, false, true]);
    expect(q.groupBuys).toMatchObject([{ amount: full, problem: null }]);
    await finish(a.ids, code, full);

    // 含餐的门票：离场时自己的按摩减掉裸票那截、券抵剩下的；最后还是这两样，不会因为用了券就把自己的礼遇丢了
    const meal = (await k.ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM ticket_types WHERE name = '含餐门票'`)[0]!.id;
    const b = await k.team(3, { fruitFor: [], ticketTypeId: meal, booking: { packageId } });
    await k.post(b.ids[1]!, spa, 2);
    const own = await ticketOf([b.ids[1]!], b.ids[1]!);
    expect(own.gift!.amount).toBeGreaterThan(0);
    const rest = own.amount - own.gift!.amount;
    expect(rest).toBeGreaterThan(0);
    const code2 = await held(b.ids[1]!, 200_000, { coverTicket: true });
    await left(b.ids[1]!, 320_000);
    expect((await holds(b.ids[1]!))[0]!.leaveCents).toBe(rest);
    expect((await ticketOf(b.ids, b.ids[1]!)).gift!.amount).toBe(own.gift!.amount);
    await finish(b.ids, code2, rest);
  });

  await step('代付离场不是团员结账：离场以后照旧能登记、能撤，券照面值算', async () => {
    // 两张一起发的（同一个同行组，不是团队）
    const r = await api<{ visits: { id: number }[] }>(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: ['B190', 'B191'].map((tagCode) => ({ tagCode, zone: 'male' })),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const [guest, payer] = r.body.visits.map((v) => v.id) as [number, number];
    await k.post(guest, k.fruit);
    expect((await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${guest}/pay-by`, { clientKey: randomUUID(), payerVisitId: payer })).status).toBe(200);
    expect((await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${guest}/pay-by-leave`, { clientKey: randomUUID() })).status).toBe(200);
    expect(await k.leftAt(guest)).not.toBeNull();
    await held(guest, 1000);
    const code = await held(guest, 20000);
    expect((await remove((await holds(guest))[0]!.id)).status).toBe(200);
    const done = await k.settle([guest, payer]);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(couponsPaid(done.res.body)).toEqual([[code, 20000]]);
    await k.booksOk();
  });

  await step('升级前就离场、没记抵了多少的券：照面值算、还能撤掉，整团不会结不了账', async () => {
    const { ids } = await k.team(3);
    await left(ids[1]!, 8800);
    // 升级前的团员结账不看券：直接写库补一张离场前登记的
    const code = `TLGB${String(++coupons).padStart(8, '0')}`;
    const add = (c: string) => k.ctx.sql`
      INSERT INTO visit_group_buys (visit_id, platform, code, deal_name, face_cents, cover_ticket, client_key, business_date, created_by)
      VALUES (${ids[1]!}, 'meituan', ${c}, '老券', 3000, false, ${randomUUID()}, ${k.today}, ${k.ctx.clerkId})`;
    await add(code);
    await add(`${code}X`);
    expect((await remove((await holds(ids[1]!))[1]!.id)).status).toBe(200);
    const done = await k.settle(ids);
    expect(done.res.status, JSON.stringify(done.res.body)).toBe(200);
    expect(couponsPaid(done.res.body)).toEqual([[code, 3000]]);
    await k.booksOk();
  });
});
