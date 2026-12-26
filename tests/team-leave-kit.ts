// 团员结账收挂账、团购券（店主 2026-12-18 CX100）、打会员折扣（2026-12-25 CX104）几份用例共用的夹具：开团、离场核对、离场、最后一起结账、
// 自检与持锁；memberDiscounts 建会员、发布会员折扣。
// 收款都照收银台页面发的写：离场带每张的「转给主手牌、自己付」，最后一起结账照结账核对给的登记券、会员折扣与押着的预付带抵扣行。
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { Benefit, BenefitCatalog } from '@shared/benefits';
import type { CheckoutPreview, ShiftRecord } from '@shared/checkout';
import { previewPayable } from '@shared/checkout-payable';
import type { VisitDetail } from '@shared/frontdesk';
import type { DeductionRule } from '@shared/deduction';
import type { GroupBookingDetail, GroupPackage, TeamLeavePlan, TeamSplit } from '@shared/group-reception';
import { splitForDues } from '@shared/leave-wallet';
import { rechargeOutcome, type MemberGradeInfo, type MembershipRules } from '@shared/membership';
import type { TagDeposit } from '@shared/tag-deposit';
import type { SettlementSummary } from '@shared/types';
import { fundsOf } from '@shared/wallet-lots';
import { createStaff } from '../src/server/modules/staff';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

/** 发给服务端的一笔收款（抵扣行带 depositNo，登记的团购券带 holdId） */
export type Pay = { method: string; amount: number; depositNo?: string } & Record<string, unknown>;
export const errorCode = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;

/** 押着的预付的抵扣行：现金类写备注，挂账的带协议单位与签单人，团员刷会员卡付的（CX103）带是哪位会员、当时的扣款构成；普通储值预付不抵 */
export const offsetsOf = (deposits: readonly TagDeposit[]): Pay[] =>
  deposits.flatMap((d): Pay[] =>
    d.method === 'on_account'
      ? [{ method: d.method, accountId: d.accountId, signer: d.ref, amount: d.amount, depositNo: d.depositNo }]
      : d.method === 'wallet'
        ? d.carried
          ? [{ method: d.method, memberId: d.memberId, amount: d.amount, expectedSplit: d.split, depositNo: d.depositNo }]
          : []
        : [{ method: d.method, amount: d.amount, ref: `预付 ${d.depositNo} 抵扣`, depositNo: d.depositNo }],
  );

export async function teamLeaveKit(o: { prefix: string; packageCode: string }) {
  const ctx: TestContext = await setup();
  await pinBusinessDayAwayFromNow(ctx); // 开头取一次「今天」，后面一直用：别碰上营业日切换（R40）
  const { app } = ctx;
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  const duty = await login(app, 'duty');
  expect((await api(app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: o.prefix, from: 1, to: 199, width: 3, zone: 'male' })).status).toBe(200);
  const newItem = async (name: string, price: number) => {
    const r = await api(app, ctx.owner, 'POST', '/api/items', { name, category: '饮品', price });
    return { id: r.body.items.find((i: { name: string }) => i.name === name).id as number, price };
  };
  /** 果盘团员自己付，茶歇挂主手牌 */
  const fruit = await newItem('果盘', 8800);
  const tea = await newItem('茶歇', 5000);
  const pk = await api<GroupPackage[]>(app, ctx.owner, 'POST', '/api/group-packages', {
    defaultPayMode: 'partial_self',
    code: o.packageCode,
    name: '门票茶歇挂主',
    rules: { coverTicket: true, includedCategories: [], includedItemIds: [tea.id] },
  });
  expect(pk.status, JSON.stringify(pk.body)).toBe(200);
  const packageId = pk.body.find((p) => p.code === o.packageCode)!.id;
  for (const cookie of [ctx.clerk, duty]) expect((await api(app, cookie, 'POST', '/api/shifts', { openingCash: 100000 })).status).toBe(200);
  const today = (await api<{ date: string }>(app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;

  let teams = 0;
  let tagNo = 0;
  const post = async (visitId: number, item: { id: number; price: number }, quantity = 1) => {
    const x = await api<VisitDetail>(app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: item.id, quantity }],
      expectedTotal: item.price * quantity,
    });
    expect(x.status, JSON.stringify(x.body)).toBe(200);
    return x.body.lines.filter((l) => l.status === 'active').at(-1)!.id;
  };
  /** 开一个团：第一张是主手牌；其余每位团员挂一份果盘（自己付 ¥88），fruitFor 改成给哪几张挂；members 是第几张带哪位会员；ticketTypeId 是发牌选的票种；booking 改预订（套餐） */
  const team = async (
    size: number,
    extra: { payMode?: 'all_master' | 'partial_self'; fruitFor?: number[]; members?: Record<number, number | undefined>; ticketTypeId?: number; booking?: object } = {},
  ) => {
    teams += 1;
    const codes = Array.from({ length: size }, () => `${o.prefix}${String(++tagNo).padStart(3, '0')}`);
    const b = await api<GroupBookingDetail>(app, ctx.owner, 'POST', '/api/group-bookings', {
      clientKey: randomUUID(),
      businessDate: today,
      leaderName: '负责人',
      teamName: `${o.packageCode} 团${teams}`,
      expectedCount: size,
      packageId,
      ...(extra.payMode ? { payMode: extra.payMode } : {}),
      ...extra.booking,
    });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const r = await api<{ visits: { id: number; tagCode: string }[] }>(app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: codes.map((tagCode, i) => ({
        tagCode,
        zone: 'male',
        ...(extra.members?.[i] ? { memberId: extra.members[i] } : {}),
        ...(extra.ticketTypeId ? { ticketTypeId: extra.ticketTypeId } : {}),
      })),
      groupBookingId: b.body.id,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const ids = codes.map((c) => r.body.visits.find((v) => v.tagCode === c)!.id);
    for (const i of extra.fruitFor ?? ids.map((_, n) => n).slice(1)) await post(ids[i]!, fruit);
    return { ids, codes, bookingId: b.body.id };
  };
  const plan = async (ids: number[]) => (await api<{ plan: TeamLeavePlan }>(app, ctx.clerk, 'GET', `/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`)).body.plan;
  const split = async (visitId: number) => (await api<{ split: TeamSplit }>(app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/team-split`)).body.split;
  /** 团员结账离场：照收银台页面发的（一张不带 with） */
  const leave = (p: TeamLeavePlan, payments: Pay[], cookie = ctx.clerk, key = randomUUID()) => {
    const [lead, ...rest] = p.splits;
    return api<VisitDetail>(app, cookie, 'POST', `/api/frontdesk/visits/${lead!.visitId}/team-leave`, {
      clientKey: key,
      expectedMaster: lead!.masterAmount,
      expectedSelf: lead!.selfAmount,
      ...(rest.length ? { with: rest.map((s) => ({ visitId: s.visitId, expectedMaster: s.masterAmount, expectedSelf: s.selfAmount })) } : {}),
      ...(payments.length ? { payments } : {}),
    });
  };
  /**
   * CX103：团员结账刷会员卡的几笔照收银台页面填扣款构成——余额取这几张的结账核对，按页面同一个分法分到各张、按张先后算（splitForDues）。
   * 别的方式原样
   */
  const withSplits = async (p: TeamLeavePlan, pays: Pay[], rule: DeductionRule = 'principal_first'): Promise<Pay[]> => {
    const { members } = await preview(p.splits.map((s) => s.visitId));
    const dues = p.pays.map((n, i) => n - (p.roundOffs?.[i] ?? 0));
    const amounts = pays.map((x) => x.amount);
    return pays.map((x, i) => {
      if (x.method !== 'wallet' || x.expectedSplit) return x;
      const r = splitForDues(amounts, i, dues, fundsOf(members.find((m) => m.id === x.memberId)!), rule);
      return { ...x, expectedSplit: r.ok ? { principal: r.principal, bonus: r.bonus } : { principal: x.amount, bonus: 0 } };
    });
  };
  const preview = async (ids: number[], cookie = ctx.clerk) => {
    const r = await api<CheckoutPreview>(app, cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  /**
   * 最后一起结账：登记的券整笔带、会员折扣带省得最多的那一项（没有整单调整时，M45）、押着的预付各带一行抵扣（change 改这几行：漏带、只抵一部分、
   * 另加一笔），剩下的收现金。
   * payable 是现在结要付的（服务费、券、抹零都算好）；cash 是这次收的现金
   */
  const settle = async (ids: number[], x: { change?: (rows: Pay[]) => Pay[]; extra?: object; cookie?: string; key?: string } = {}) => {
    const cookie = x.cookie ?? ctx.clerk;
    const p = await preview(ids, cookie);
    const money = previewPayable(p);
    const coupons: Pay[] = (p.groupBuys ?? []).filter((h) => h.amount > 0).map((h) => ({ method: 'coupon', platform: h.platform, code: h.code, dealName: h.dealName, amount: h.amount, holdId: h.id }));
    const best = money.memberDiscount > 0 ? p.memberDiscounts![0]! : null;
    const discounts: Pay[] = best ? [{ method: 'member_discount', memberId: best.memberId, benefitId: best.benefitId, amount: best.amount }] : [];
    const rows = (x.change ?? ((r: Pay[]) => r))(offsetsOf(p.deposits ?? []));
    const cash = money.payable - rows.reduce((n, r) => n + r.amount, 0);
    const body = {
      clientKey: x.key ?? randomUUID(),
      visitIds: ids,
      expectedTotal: p.totalAmount + money.serviceFee,
      expectedLineDiscount: p.lineDiscountAmount,
      payments: [...coupons, ...discounts, ...rows, ...(cash > 0 ? [{ method: 'cash', amount: cash }] : [])],
      ...x.extra,
    };
    const res = await api(app, cookie, 'POST', '/api/frontdesk/checkouts', body);
    return { res, payable: money.payable, cash, preview: p, body };
  };
  const shift = async (cookie = ctx.clerk) => (await api<{ shift: ShiftRecord }>(app, cookie, 'GET', '/api/shifts/current')).body.shift;
  const closeShift = (s: ShiftRecord, cookie: string) =>
    api(app, cookie, 'POST', `/api/shifts/${s.id}/close`, { countedCash: Math.max(0, s.summary.cash.expected), expectedCash: s.summary.cash.expected });
  const settlement = async () => (await api<SettlementSummary>(app, ctx.owner, 'GET', `/api/settlements/${today}`)).body;
  /** 前台自检与今天日结的核对全部通过 */
  const booksOk = async () => {
    const list = (await api<{ key: string; ok: boolean }[]>(app, ctx.owner, 'GET', '/api/frontdesk/checks')).body;
    expect(list.length).toBeGreaterThan(0);
    expect(list.filter((c) => !c.ok)).toEqual([]);
    expect((await settlement()).checks.filter((c) => !c.ok)).toEqual([]);
  };
  const leftAt = async (visitId: number) => (await ctx.sql<{ at: string | null }[]>`SELECT team_left_at AS at FROM visits WHERE id = ${visitId}`)[0]!.at;
  /** 当场授权（店主）：优惠 / 免单、整单打折 */
  const grant = async (visitIds: number[], amount: number, reason: string) => {
    const r = await api(app, ctx.clerk, 'POST', '/api/auth/authorize', { purpose: 'checkout_discount', scope: { visitIds, amount, reason }, mode: 'password', username: 'owner', password: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.grantId as string;
  };

  /** 在单独连接里开一个事务持锁，返回释放函数（写法同 tests/shift-boundary.test.ts） */
  const hold = async (statement: (tx: typeof ctx.sql) => Promise<unknown>) => {
    const conn = await ctx.sql.reserve();
    await conn.unsafe('BEGIN');
    await statement(conn as unknown as typeof ctx.sql);
    return async () => {
      await conn.unsafe('ROLLBACK');
      conn.release();
    };
  };
  const waitForLockWaiters = async (n: number) => {
    for (let i = 0; i < 100; i++) {
      const [row] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row!.n >= n) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`等待 ${n} 个锁等待者超时`);
  };

  return { ctx, app, duty, today, fruit, tea, newItem, post, team, plan, split, leave, withSplits, preview, settle, shift, closeShift, settlement, booksOk, leftAt, grant, hold, waitForLockWaiters };
}
export type TeamLeaveKit = Awaited<ReturnType<typeof teamLeaveKit>>;

/**
 * 会员与会员折扣（CX104）：从会员权益清单导入，拿两项折扣类的来改——bill 打整张账单、ticket 打门票；set 改付几成（high 是 L3 以上的）并发布，
 * setAs 把那一项改成打别的明细，pause 暂缓。member 建会员，充到 3 万的是 L3
 */
export async function memberDiscounts(k: TeamLeaveKit) {
  const { app, ctx } = k;
  const rules = (await api<MembershipRules>(app, ctx.clerk, 'GET', '/api/membership/rules')).body;
  expect((await api(app, ctx.owner, 'PUT', '/api/membership/rules', { ...rules, firstRechargeMinCents: 100_000, topUpMinCents: 100_000 })).status).toBe(200);
  expect((await api(app, ctx.owner, 'POST', '/api/benefits/import')).status).toBe(200);
  const CODES = { bill: 'QY-011', ticket: 'QY-054' } as const;
  const find = async (which: keyof typeof CODES): Promise<Benefit> => (await api<BenefitCatalog>(app, ctx.owner, 'GET', '/api/benefits')).body.items.find((b) => b.code === CODES[which])!;
  const status = async (which: keyof typeof CODES, to: 'published' | 'paused') => {
    const b = await find(which);
    if (b.status === to || (to === 'paused' && b.status !== 'published')) return;
    const r = await api(app, ctx.owner, 'POST', `/api/benefits/${b.id}/status`, { expectedVersion: b.version, status: to });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const set = (which: keyof typeof CODES, rate: number, o: { high?: number; weekdays?: number[] } = {}) => setAs(which, which, rate, o);
  const setAs = async (which: keyof typeof CODES, target: keyof typeof CODES, rate: number, o: { high?: number; weekdays?: number[] } = {}) => {
    const b = await find(which);
    const r = await api(app, ctx.owner, 'PUT', `/api/benefits/${b.id}`, {
      ...b,
      expectedVersion: b.version,
      name: target === 'bill' ? '整张账单折扣' : '门票折扣',
      category: 'discount',
      discountTarget: target,
      startGrade: 0,
      startTier: null,
      period: 'none',
      quantity: rate,
      tierQuantities: o.high ? [{ grade: 3, tier: 0, quantity: o.high }] : [],
      companionCount: null,
      companionCounts: [],
      weekdays: o.weekdays ?? [],
      monthDays: [],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await status(which, 'published');
  };
  let n = 0;
  const member = async (name: string, paidYuan = 0) => {
    n += 1;
    const r = await api(app, ctx.clerk, 'POST', '/api/members', { name, phone: `1994444${String(n).padStart(4, '0')}` });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id = r.body.id as number;
    if (paidYuan > 0) await raise(id, paidYuan);
    return id;
  };
  /** 充值升档（充到 3 万的是 L3） */
  const raise = async (memberId: number, paidYuan: number) => {
    const info = (await api<MemberGradeInfo>(app, ctx.owner, 'GET', `/api/members/${memberId}/grade`)).body;
    const now = (await api<MembershipRules>(app, ctx.clerk, 'GET', '/api/membership/rules')).body;
    const c = await api(app, ctx.clerk, 'POST', '/api/recharges', {
      idempotencyKey: randomUUID(),
      memberId,
      planId: null,
      paidAmount: paidYuan * 100,
      bonusAmount: rechargeOutcome(now, info.state.grade, info.rollingRechargeCents, paidYuan * 100).bonusCents,
      paymentMethod: 'wechat',
      paymentConfirmed: true,
      bonusMode: 'auto',
    });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
  };
  return { set, setAs, pause: (which: keyof typeof CODES) => status(which, 'paused'), member, raise, find };
}
