// 收银台按勾选结账、几张团员一起离场（店主 2026-12-12 CX78–CX82，docs/CASHIER_REVAMP.md 第 12.7 节）：
//   · 勾的几张的离场核对（GET /api/frontdesk/team-leave-plan）：每张的分账、这次各收多少、合计、整笔的拦截；按它定 F12 走哪条（leaveRouteOf）；
//   · 几张一起离场（POST …/team-leave 带 with）：一个操作编号、一个事务；自付的合计一次收、按张拆成各张的「预付当前消费」；
//     页面的分账对不上、少收多收拒绝；一张办不了整笔不办（CX81）；跨团、带主手牌、勾的是最后几位拒绝；原样重提只记一次；
//   · 主手牌已先走、部分自付的团：几张合起来按全团还差的封顶，与一张一张办同一个数；
//   · 套餐团（TD8）：几张团员一起离场只收套餐外的，套餐份挂主；
//   · CX79：主手牌结账时没勾还在店的、已离场没勾的，提示写清；同行的人带 master / teamLeft。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VisitDetail } from '@shared/frontdesk';
import { leaveRouteOf, type GroupPackage, type GroupPackageOptions, type TeamLeavePlan } from '@shared/group-reception';
import { api, setup, type TestContext, errCode as code, waitForLockWaiters as lockWaiters } from './helpers';
import { checkoutPreview, arriveTeam, teamSplit, addItem, chargeVisit } from './desk-kit';

let ctx: TestContext;
let today: string;
let fruit = 0;
let scrub = 0;
let foot = 0;
let ticket = { id: 0, price: 0 };

const message = (r: { body: unknown }) => (r.body as { error?: { message: string } }).error?.message ?? '';
const team = async (body: object, codes: string[]) => (await arriveTeam(ctx, { businessDate: today, ...body }, codes)).visits;
const pkg = async (body: Record<string, unknown>) => {
  const r = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', { defaultPayMode: 'partial_self', ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.find((p) => p.code === body.code)!.id;
};
const PRICE: Record<string, number> = {};
const post = async (visitId: number, itemId: number) => {
  await chargeVisit(ctx, visitId, [{ itemId, quantity: 1 }], PRICE[itemId]!);
};
const split = async (visitId: number) => (await teamSplit(ctx, visitId))!;
const plan = async (ids: number[]) => {
  const r = await api<{ plan: TeamLeavePlan | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.plan;
};
/** 几张一起离场：第一张在地址上，其余在 with 里；expected 照核对带上 */
const leaveTogether = (p: TeamLeavePlan, extra: Record<string, unknown> = {}, key = randomUUID()) => {
  const [lead, ...rest] = p.splits;
  return api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${lead!.visitId}/team-leave`, {
    clientKey: key,
    expectedMaster: lead!.masterAmount,
    expectedSelf: lead!.selfAmount,
    // 一张时不带 with（与原来的请求完全一样）
    ...(rest.length ? { with: rest.map((s) => ({ visitId: s.visitId, expectedMaster: s.masterAmount, expectedSelf: s.selfAmount })) } : {}),
    ...extra,
  });
};
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
const checkoutOnly = async (ids: number[]) => {
  const p = await preview(ids);
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  // 照收银台收款区（seedPresets）：押着的押金 / 预付按同样的方式、带押金编号先抵，剩下的收现金。
  // 不抵的押金结账时整笔退，手工登记的微信、支付宝、银行卡要登记原路退的参考号（DL3）
  const held = await ctx.sql<{ depositNo: string; method: string; amount: number }[]>`
    SELECT deposit_no, method, amount::int AS amount FROM tag_deposits WHERE visit_id IN ${ctx.sql(ids)} AND status = 'held' AND method <> 'wallet' ORDER BY id`;
  let left = due;
  const offsets = held.flatMap((d) => {
    const amount = Math.min(d.amount, left);
    left -= amount;
    return amount > 0 ? [{ method: d.method, amount, ref: `押金 ${d.depositNo} 抵扣`, depositNo: d.depositNo }] : [];
  });
  return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    expectedLineDiscount: p.lineDiscountAmount,
    payments: [...offsets, ...(left > 0 ? [{ method: 'cash', amount: left }] : [])],
  });
};
const deposits = (visitId: number) =>
  ctx.sql<{ kind: string; amount: number; method: string; ref: string; payerNote: string; status: string }[]>`
    SELECT kind, amount::int AS amount, method, ref, payer_note, status FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const leftAt = async (visitId: number) => (await ctx.sql<{ at: string | null }[]>`SELECT team_left_at AS at FROM visits WHERE id = ${visitId}`)[0]!.at;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 199, width: 3, zone: 'male' })).status).toBe(200);
  const item = async (name: string, category: string, price: number) => {
    const id = await addItem(ctx, { name, category, price });
    PRICE[id] = price;
    return id;
  };
  fruit = await item('果盘', '饮品', 8800);
  scrub = await item('搓澡', '洗浴', 5000);
  foot = await item('足底', '足疗', 9800);
  const opts = (await api<GroupPackageOptions>(ctx.app, ctx.owner, 'GET', '/api/group-packages/options')).body;
  ticket = { id: opts.ticketTypes[0]!.id, price: opts.ticketTypes[0]!.price12h! };
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

describe('CX80 几张团员一起离场', () => {
  it('部分自付：自付的合计一次收、按张拆成各张的预付；对不上、少收多收拒绝；原样重提只记一次；主手牌最后一起结对得上', async () => {
    const packageId = await pkg({ code: 'T-A', name: '洗浴挂主', rules: { coverTicket: true, includedCategories: ['洗浴'] } });
    const v = await team({ teamName: '一起走团', expectedCount: 4, packageId }, ['K001', 'K002', 'K003', 'K004']);
    await post(v.K002!, fruit);
    await post(v.K003!, fruit);
    await post(v.K003!, scrub);
    const s2 = await split(v.K002!);
    const s3 = await split(v.K003!);
    expect([s2.needPrepay, s3.needPrepay]).toEqual([8800, 8800]);

    const p = (await plan([v.K002!, v.K003!]))!;
    expect(leaveRouteOf(p)).toBe('leave');
    expect(p.blockers).toEqual([]);
    expect(p.pays).toEqual([8800, 8800]);
    expect(p).toMatchObject({ needPrepay: 17600, selfAmount: 17600, masterAmount: s2.masterAmount + s3.masterAmount });
    // 勾了主手牌：照常结账；勾的是一张时与 team-split 同一个数
    expect(leaveRouteOf(await plan([v.K001!, v.K002!]))).toBe('pay');
    expect((await plan([v.K002!]))!.pays).toEqual([s2.needPrepay]);

    // 页面看到的对不上：拒绝，写明哪一张
    const stale = await leaveTogether({ ...p, splits: [p.splits[0]!, { ...p.splits[1]!, selfAmount: 100 }] }, { payments: [{ method: 'cash', amount: 17600 }] });
    expect(code(stale)).toBe('TEAM_SPLIT_CHANGED');
    expect(message(stale)).toContain('K003');
    // 少收、多收、不收都拒绝
    expect(code(await leaveTogether(p, { payments: [{ method: 'cash', amount: 17599 }] }))).toBe('PREPAY_REQUIRED');
    expect(code(await leaveTogether(p, { payments: [{ method: 'cash', amount: 17601 }] }))).toBe('PREPAY_REQUIRED');
    expect(code(await leaveTogether(p))).toBe('PREPAY_REQUIRED');
    expect([await deposits(v.K002!), await deposits(v.K003!)]).toEqual([[], []]);
    expect([await leftAt(v.K002!), await leftAt(v.K003!)]).toEqual([null, null]);

    // 一笔微信 1 万 + 现金 7600：K002 收微信 8800；K003 收微信剩下的 1200 + 现金 7600
    const key = randomUUID();
    const pay = {
      payments: [
        { method: 'wechat', amount: 10000, ref: 'WX9' },
        { method: 'cash', amount: 7600 },
      ],
    };
    const r = await leaveTogether(p, pay, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.id).toBe(v.K002);
    expect((await leaveTogether(p, pay, key)).status).toBe(200);
    expect(await deposits(v.K002!)).toEqual([{ kind: 'current_bill_prepay', amount: 8800, method: 'wechat', ref: 'WX9', payerNote: '团员离场自付', status: 'held' }]);
    expect(await deposits(v.K003!)).toEqual([
      { kind: 'current_bill_prepay', amount: 1200, method: 'wechat', ref: 'WX9', payerNote: '团员离场自付', status: 'held' },
      { kind: 'current_bill_prepay', amount: 7600, method: 'cash', ref: '', payerNote: '团员离场自付', status: 'held' },
    ]);
    // 两张一起停表、收牌，各记一条审计，写明同行的牌号
    const rows = await ctx.sql<{ id: number; code: string; leftAt: string; ticketEndAt: string }[]>`
      SELECT v.id, h.code, v.team_left_at AS left_at, v.ticket_end_at FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id IN ${ctx.sql([v.K002!, v.K003!])} ORDER BY v.id`;
    expect(rows.map((x) => x.code)).toEqual(['K002离', 'K003离']);
    expect(new Set(rows.map((x) => new Date(x.leftAt).getTime())).size).toBe(1);
    expect(rows.every((x) => new Date(x.ticketEndAt).getTime() === new Date(x.leftAt).getTime())).toBe(true);
    const audits = await ctx.sql<{ targetId: number; detail: { together: string[]; collected?: number } }[]>`
      SELECT target_id, detail FROM audit_logs WHERE action = 'frontdesk_team_leave' AND target_id IN ${ctx.sql([v.K002!, v.K003!])} ORDER BY target_id`;
    expect(audits.map((a) => [Number(a.targetId), a.detail.together, a.detail.collected])).toEqual([
      [v.K002, ['K002', 'K003'], 8800],
      [v.K003, ['K002', 'K003'], 8800],
    ]);

    // CX79：同行的人带主手牌、已离场
    const detail = await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v.K001!}`);
    const mates = Object.fromEntries(detail.body.group!.mates.map((m) => [m.tagCode, { master: m.master, teamLeft: m.teamLeft }]));
    expect(mates).toMatchObject({ K001: { master: true, teamLeft: false }, K002离: { master: false, teamLeft: true }, K004: { master: false, teamLeft: false } });
    // 主手牌没带还在店的 K004、没带已离场的：提示分开写清——还在店的勾上或先办团员离场，已离场的一起勾上
    const miss = await checkoutOnly([v.K001!]);
    expect(code(miss)).toBe('TEAM_SETTLE_TOGETHER');
    expect(message(miss)).toContain('K004 没勾：勾上由主手牌一起付，或先让他们走');
    expect(message(miss)).toContain('已办团员离场的 K002离、K003离');
    const stayMiss = await checkoutOnly([v.K001!, v.K002!, v.K003!]);
    expect(code(stayMiss)).toBe('TEAM_SETTLE_TOGETHER');
    expect(message(stayMiss)).not.toContain('已办团员离场');
    // 主手牌最后一起结：两张自付的照押金抵扣，都退掉
    expect((await checkoutOnly([v.K001!, v.K002!, v.K003!, v.K004!])).status).toBe(200);
    expect([...(await deposits(v.K002!)), ...(await deposits(v.K003!))].every((d) => d.status === 'refunded')).toBe(true);
  });

  it('全部挂主：几张直接一起离场、不收钱（带钱拒绝）', async () => {
    const v = await team({ teamName: '挂主一起走', expectedCount: 4 }, ['K011', 'K012', 'K013', 'K014']);
    await post(v.K012!, fruit);
    const p = (await plan([v.K012!, v.K013!]))!;
    expect(p).toMatchObject({ needPrepay: 0, selfAmount: 0, pays: [0, 0] });
    expect(code(await leaveTogether(p, { payments: [{ method: 'cash', amount: 100 }] }))).toBe('TEAM_LEAVE_NO_PAY');
    const key = randomUUID();
    const r = await leaveTogether(p, {}, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 同一个编号换了同行的几张：拒绝（摘要里带 with）
    expect(code(await leaveTogether({ ...p, splits: [p.splits[0]!] }, { with: [{ visitId: v.K014! }] }, key))).toBe('IDEMPOTENCY_CONFLICT');
    expect(await leftAt(v.K014!)).toBeNull();
    expect([await deposits(v.K012!), await deposits(v.K013!)]).toEqual([[], []]);
    expect(await leftAt(v.K013!)).not.toBeNull();
    expect((await checkoutOnly([v.K011!, v.K012!, v.K013!, v.K014!])).status).toBe(200);
  });

  it('CX81：一张办不了整笔不办；跨团、带主手牌、勾的是最后几位都拒绝', async () => {
    const v = await team({ teamName: '拦截团', expectedCount: 4 }, ['K021', 'K022', 'K023', 'K024']);
    const w = await team({ teamName: '别的团', expectedCount: 2 }, ['K031', 'K032']);
    // K023 押着现金押金：整笔拒绝，写明 K023，K022 也没走
    const dep = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.K023!}/deposits`, {
      clientKey: randomUUID(),
      amount: 10000,
      method: 'cash',
      reason: '押金',
      ref: '',
      kind: 'deposit',
      payerNote: '',
    });
    expect(dep.status, JSON.stringify(dep.body)).toBe(200);
    const p = (await plan([v.K022!, v.K023!]))!;
    expect(p.blockers.join()).toContain('K023');
    const r = await leaveTogether(p);
    expect(code(r)).toBe('TEAM_LEAVE_BLOCKED');
    expect(message(r)).toContain('K023');
    expect([await leftAt(v.K022!), await leftAt(v.K023!)]).toEqual([null, null]);

    // 跨团：核对写明、照常结账；离场拒绝
    const mixed = (await plan([v.K022!, w.K032!]))!;
    expect(leaveRouteOf(mixed)).toBe('pay');
    expect(code(await leaveTogether(mixed))).toBe('TEAM_LEAVE_MIXED');
    // 带主手牌：拒绝
    const withMaster = (await plan([v.K022!, v.K021!]))!;
    expect(code(await leaveTogether(withMaster))).toBe('TEAM_LEAVE_MASTER');

    // 负责人先走以后，勾的是团里最后还在店的几位：照常结账（整团一起结），离场拒绝
    const ms = await split(w.K031!);
    const lead = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${w.K031!}/team-leave`, {
      clientKey: randomUUID(),
      ...(ms.needPrepay > 0 ? { payments: [{ method: 'cash', amount: ms.needPrepay }] } : {}),
    });
    expect(lead.status, JSON.stringify(lead.body)).toBe(200);
    const w2 = await team({ teamName: '最后几位', expectedCount: 3 }, ['K041', 'K042', 'K043']);
    const m2 = await split(w2.K041!);
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${w2.K041!}/team-leave`, {
          clientKey: randomUUID(),
          ...(m2.needPrepay > 0 ? { payments: [{ method: 'cash', amount: m2.needPrepay }] } : {}),
        })
      ).status,
    ).toBe(200);
    const last = (await plan([w2.K042!, w2.K043!]))!;
    expect(leaveRouteOf(last)).toBe('pay');
    expect(last.blockers.join()).toContain('最后还在店');
    expect(code(await leaveTogether(last))).toBe('TEAM_LEAVE_BLOCKED');
  });

  it('主手牌已先走、部分自付：几张合起来按全团还差的封顶，与一张一张办同一个数', async () => {
    const packageId = await pkg({ code: 'T-D', name: '洗浴挂主二', rules: { coverTicket: true, includedCategories: ['洗浴'] } });
    const v = await team({ teamName: '负责人先走团', expectedCount: 4, packageId }, ['K051', 'K052', 'K053', 'K054']);
    // 负责人先走、定金多收 1 万
    const ms = await split(v.K051!);
    const lead = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.K051!}/team-leave`, {
      clientKey: randomUUID(),
      payments: [{ method: 'cash', amount: ms.needPrepay + 10000 }],
    });
    expect(lead.status, JSON.stringify(lead.body)).toBe(200);
    await post(v.K052!, fruit);
    await post(v.K053!, fruit);
    const [a, b] = [await split(v.K052!), await split(v.K053!)];
    const p = (await plan([v.K052!, v.K053!]))!;
    expect(p.blockers).toEqual([]);
    // 第一张照单张的数；合起来比各张相加少（全团还差的封顶）
    expect(p.pays[0]).toBe(a.needPrepay);
    expect(p.needPrepay).toBeLessThan(a.needPrepay + b.needPrepay);
    expect(code(await leaveTogether(p, { payments: [{ method: 'cash', amount: a.needPrepay + b.needPrepay }] }))).toBe('PREPAY_REQUIRED');
    const r = await leaveTogether(p, p.needPrepay > 0 ? { payments: [{ method: 'cash', amount: p.needPrepay }] } : {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const got = [...(await deposits(v.K052!)), ...(await deposits(v.K053!))].reduce((n, d) => n + d.amount, 0);
    expect(got).toBe(p.needPrepay);
  });
});

describe('CX79 勾了主手牌', () => {
  it('没人先走时主手牌没带还在店的：提示勾上由主手牌一起付，或先办团员离场；带上的一起付', async () => {
    const v = await team({ teamName: '主牌带人团', expectedCount: 3 }, ['K071', 'K072', 'K073']);
    const r = await checkoutOnly([v.K071!, v.K072!]);
    expect(code(r)).toBe('TEAM_MASTER_LAST');
    expect(message(r)).toContain('K073 没勾：勾上由主手牌一起付，或先让他们走');
    // 先给 K073 办团员离场，主手牌带 K072 结：已离场的 K073 一起算进来
    const p = (await plan([v.K073!]))!;
    expect(leaveRouteOf(p)).toBe('leave');
    expect((await leaveTogether(p)).status).toBe(200);
    expect((await checkoutOnly([v.K071!, v.K072!, v.K073!])).status).toBe(200);
  });
});

describe('TD8 套餐团几张团员一起离场', () => {
  it('只收套餐外的，套餐份转给主手牌；之后主手牌带上一起结', async () => {
    const p0 = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
      code: 'T-E',
      name: '温泉足疗',
      defaultPayMode: 'partial_self',
      lines: [
        { kind: 'ticket', refId: ticket.id, qty: 1 },
        { kind: 'item', refId: foot, qty: 1 },
      ],
      dealPriceCents: ticket.price + 9800 - 3000,
    });
    expect(p0.status, JSON.stringify(p0.body)).toBe(200);
    const packageId = p0.body.find((x) => x.code === 'T-E')!.id;
    const v = await team({ teamName: '套餐一起走', expectedCount: 4, packageId, ticketTypeId: ticket.id, payMode: 'partial_self', dealPriceCents: 10000 }, ['K061', 'K062', 'K063', 'K064']);
    await post(v.K062!, foot); // 套餐内
    await post(v.K062!, fruit); // 套餐外
    await post(v.K063!, fruit); // 套餐外
    const p = (await plan([v.K062!, v.K063!]))!;
    expect(leaveRouteOf(p)).toBe('leave');
    expect(p.blockers).toEqual([]);
    expect(p.splits.every((s) => s.dealPrice === 10000)).toBe(true);
    // 自己付的只有套餐外的果盘；套餐那份在转给主手牌的里面
    expect(p.splits.map((s) => s.selfAmount)).toEqual([8800, 8800]);
    expect(p.splits.every((s) => s.masterAmount >= 10000)).toBe(true);
    const r = await leaveTogether(p, { payments: [{ method: 'alipay', amount: p.needPrepay, ref: 'ZFB1' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 单独结团员照旧拦（TD8）；主手牌带上还在店的一起结
    expect(code(await checkoutOnly([v.K064!]))).toBe('TEAM_SETTLE_TOGETHER');
    expect((await checkoutOnly([v.K061!, v.K062!, v.K063!, v.K064!])).status).toBe(200);
  });
});

/** 等到有 n 个会话在等锁（同 tests/shift-boundary.test.ts） */
const waitForLockWaiters = (n: number) => lockWaiters(ctx.sql, n);

describe('R04 几张一起离场先锁班次', () => {
  it('交班先拿到班次（还没提交）时到达的几张一起离场：交班提交后整笔拒绝（SHIFT_CLOSED），没收钱、没离场；开新班后原样重提只记一次', async () => {
    const packageId = await pkg({ code: 'T-S', name: '交班挂主', rules: { coverTicket: true, includedCategories: ['洗浴'] } });
    const v = await team({ teamName: '交班团', expectedCount: 3, packageId }, ['K091', 'K092', 'K093']);
    await post(v.K092!, fruit);
    await post(v.K093!, fruit);
    const p = (await plan([v.K092!, v.K093!]))!;
    expect(p.needPrepay).toBe(17600);
    const shift = (await api(ctx.app, ctx.clerk, 'GET', '/api/shifts/current')).body.shift as { id: number; summary: { cash: { expected: number } } };
    // 卡住交班写审计：交班已对班次加排他锁、停在提交之前
    const conn = await ctx.sql.reserve();
    await conn.unsafe('BEGIN');
    await conn.unsafe('LOCK TABLE audit_logs IN SHARE MODE');
    const expected = shift.summary.cash.expected;
    const closing = api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${shift.id}/close`, { countedCash: Math.max(0, expected), expectedCash: expected });
    await waitForLockWaiters(1);
    const key = randomUUID();
    const body = { payments: [{ method: 'cash', amount: p.needPrepay }] };
    const paying = leaveTogether(p, body, key);
    await waitForLockWaiters(2);
    await conn.unsafe('ROLLBACK');
    conn.release();
    const [cl, r] = await Promise.all([closing, paying]);
    expect(cl.status, JSON.stringify(cl.body)).toBe(200);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(code(r)).toBe('SHIFT_CLOSED');
    expect([...(await deposits(v.K092!)), ...(await deposits(v.K093!))]).toEqual([]);
    expect([await leftAt(v.K092!), await leftAt(v.K093!)]).toEqual([null, null]);
    expect(await ctx.sql`SELECT 1 FROM idempotency_keys WHERE key = ${key}`).toHaveLength(0);

    // 开新班后按原内容重提（同一操作编号）：两张都离场，各记一笔预付；再提一次不多记
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
    const again = await leaveTogether(p, body, key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((await leaveTogether(p, body, key)).status).toBe(200);
    expect([(await deposits(v.K092!)).length, (await deposits(v.K093!)).length]).toEqual([1, 1]);
    expect(await leftAt(v.K092!)).not.toBeNull();
    expect(await leftAt(v.K093!)).not.toBeNull();
    expect((await checkoutOnly([v.K091!, v.K092!, v.K093!])).status).toBe(200);
  });
});
