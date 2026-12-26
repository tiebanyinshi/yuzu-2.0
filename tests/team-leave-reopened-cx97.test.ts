// CX97–CX99（店主 2026-12-16，docs/CASHIER_REVAMP.md 第 15.7 节；迁移 851）：反结账重结的团员也能团员结账。
//   · 原来：团员结过一次、反结账以后，门票计到的时间已经写成第一次结账那一刻，团员离场再写就撞上来访保护函数（822），
//     就整个拦下「反结账重结的客人不办离场，请团队一起买单」——只能等主手牌，主手牌那一单还会连它自付的一起收；
//   · 现在：照常团员结账——只收本人自付的、挂主的转给主手牌，手牌当场收回；门票不动，离场时刻记成第一次结账那一刻；
//     全部挂主的直接走；几张一起走照样办；主手牌（负责人）反结账的照旧拦，整团一起重结；
//   · 来访保护函数（851）：办离场的事务里，门票计到的时间已经有了的，只许离场时刻等于它、它自己不变。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VisitDetail } from '@shared/frontdesk';
import type { GroupPackage, TeamLeavePlan } from '@shared/group-reception';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { checkoutPreview, arriveTeam, teamSplit, addItem, chargeVisit } from './desk-kit';

let ctx: TestContext;
let today: string;
let fruit = 0;
let scrub = 0;

const message = (r: { body: unknown }) => (r.body as { error?: { message: string } }).error?.message ?? '';
const team = async (body: object, codes: string[]) => (await arriveTeam(ctx, { businessDate: today, ...body }, codes)).visits;
const post = async (visitId: number, itemId: number, expectedTotal: number) => {
  await chargeVisit(ctx, visitId, [{ itemId, quantity: 1 }], expectedTotal);
};
const split = async (visitId: number) => (await teamSplit(ctx, visitId))!;
const plan = async (ids: number[]) => {
  const r = await api<{ plan: TeamLeavePlan | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.plan!;
};
/** 团员结账（一张或几张一起）：照核对带上转给主手牌、自己付的；要收钱的用现金收齐 */
const leave = (p: TeamLeavePlan, key = randomUUID()) => {
  const [lead, ...rest] = p.splits;
  const collect = p.collect ?? p.needPrepay;
  return api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${lead!.visitId}/team-leave`, {
    clientKey: key,
    expectedMaster: lead!.masterAmount,
    expectedSelf: lead!.selfAmount,
    ...(rest.length ? { with: rest.map((s) => ({ visitId: s.visitId, expectedMaster: s.masterAmount, expectedSelf: s.selfAmount })) } : {}),
    ...(collect > 0 ? { payments: [{ method: 'cash', amount: collect, ref: '' }] } : {}),
  });
};
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
const checkout = async (ids: number[]) => {
  const p = await preview(ids);
  return api<{ id: number }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    expectedLineDiscount: p.lineDiscountAmount,
    payments: [{ method: 'cash', amount: p.totalAmount - (p.lineDiscountAmount ?? 0) }],
  });
};
/** 结账、再反结账（值班经理及以上），返回第一次结账那一刻（反结账写进门票计到的时间） */
const settleThenVoid = async (ids: number[]) => {
  const done = await checkout(ids);
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  const [first] = await ctx.sql<{ closedAt: Date }[]>`SELECT closed_at FROM visits WHERE id = ${ids[0]!}`;
  const voided = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.body.id}/void`, { reason: '分账结错了' });
  expect(voided.status, JSON.stringify(voided.body)).toBe(200);
  return new Date(first!.closedAt).toISOString();
};
const row = async (id: number) =>
  (
    await ctx.sql<{ status: string; teamLeftAt: Date | null; teamLeftBy: number | null; ticketEndAt: Date | null; billLockedAt: Date | null; tagCode: string }[]>`
      SELECT v.status, v.team_left_at, v.team_left_by, v.ticket_end_at, v.bill_locked_at, h.code AS tag_code
      FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${id}`
  )[0]!;
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  fruit = await addItem(ctx, { name: '果盘', category: '饮品', price: 8800 });
  scrub = await addItem(ctx, { name: '搓澡', category: '洗浴', price: 5000 });
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

describe('部分自付的团员反结账以后', () => {
  it('团员结账：只收自付的，挂主的转给主手牌；离场时刻 = 门票计到的时间 = 第一次结账那一刻；手牌收回；主手牌最后一起结', async () => {
    const pk = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
      code: 'RX-1',
      name: '洗浴挂主（反结账）',
      defaultPayMode: 'partial_self',
      rules: { coverTicket: true, includedCategories: ['洗浴'] },
    });
    expect(pk.status, JSON.stringify(pk.body)).toBe(200);
    const v = await team({ teamName: '反结账自付团', expectedCount: 3, packageId: pk.body.find((p) => p.code === 'RX-1')!.id }, ['R001', 'R002', 'R003']);
    await post(v.R002!, fruit, 8800);
    await post(v.R002!, scrub, 5000);
    // 团员先单独结过一次（那时没人先走，照 RC12 能单独结），值班经理反结账
    const first = await settleThenVoid([v.R002!]);
    const reopened = await row(v.R002!);
    expect(reopened).toMatchObject({ status: 'open', teamLeftAt: null, tagCode: 'R002' });
    expect(iso(reopened.ticketEndAt)).toBe(first);

    // 分账照常算、不再拦；带上门票已按第一次结账计的时刻
    const s = await split(v.R002!);
    expect(s.blockers).toEqual([]);
    expect(s).toMatchObject({ payMode: 'partial_self', master: false, selfAmount: 8800, prepaid: 0, needPrepay: 8800, ticketFixedAt: first });
    expect(s.lines.find((l) => l.name === '果盘')!.payer).toBe('self');
    expect(s.lines.find((l) => l.name === '搓澡')!.payer).toBe('master');
    // 没反结账过的团员没有这一项
    expect((await split(v.R003!)).ticketFixedAt).toBeNull();

    // 来访保护函数：办离场的事务里也不许把门票计到的时间往后挪
    await expect(
      ctx.sql.begin(async (tx) => {
        await tx`SELECT set_config('yuzu.team_leave', 'on', true)`;
        await tx`UPDATE visits SET team_left_at = now(), team_left_by = ${ctx.clerkId}, ticket_end_at = now() WHERE id = ${v.R002!}`;
      }),
    ).rejects.toThrow(/团队成员离场只能在收银台办理/);

    // 不收钱拦下（自付的照收），收齐了办成
    const p = await plan([v.R002!]);
    expect(p.blockers).toEqual([]);
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.R002!}/team-leave`, { clientKey: randomUUID() }))).toBe('PREPAY_REQUIRED');
    const key = randomUUID();
    const r = await leave(p, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 原样重提：同一个结果，只记一次
    expect((await leave(p, key)).status).toBe(200);

    const left = await row(v.R002!);
    expect(iso(left.teamLeftAt)).toBe(first);
    expect(iso(left.ticketEndAt)).toBe(first);
    expect(left.teamLeftBy).toBe(ctx.clerkId);
    expect(left.billLockedAt).not.toBeNull();
    // 手牌收回：来访换到占位牌上，实体手牌上没有在店的客人了；换牌记录写明是反结账重结的
    expect(left.tagCode).toBe('R002离');
    const [change] = await ctx.sql<{ reason: string }[]>`SELECT reason FROM visit_tag_changes WHERE visit_id = ${v.R002!} ORDER BY id DESC LIMIT 1`;
    expect(change!.reason).toBe('反结账重结的团员结账，手牌收回');
    const [held] = await ctx.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE h.code = 'R002' AND v.status = 'open'`;
    expect(held!.n).toBe(0);
    // 自付的记成这张牌的预付；审计带上门票按第一次结账计的时刻
    const deps = await ctx.sql<{ kind: string; amount: number; status: string }[]>`
      SELECT kind, amount::int AS amount, status FROM tag_deposits WHERE visit_id = ${v.R002!} ORDER BY id`;
    expect(deps.filter((d) => d.status === 'held').map((d) => [d.kind, d.amount])).toEqual([['current_bill_prepay', 8800]]);
    const audits = await ctx.sql<{ detail: { reopenedTicketEndAt?: string; collected?: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'frontdesk_team_leave' AND target_id = ${v.R002!}`;
    expect(audits).toHaveLength(1);
    expect(audits[0]!.detail).toMatchObject({ reopenedTicketEndAt: first, collected: 8800 });
    // 再办一次（新编号）：已经离场
    expect(message(await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.R002!}/team-leave`, { clientKey: randomUUID() }))).toContain('已经离场');

    // 最后主手牌带着全团一起结：这张牌的预付照押金抵扣
    const final = await checkout([v.R001!, v.R003!, v.R002!]);
    expect(final.status, JSON.stringify(final.body)).toBe(200);
    const after = await ctx.sql<{ status: string; refundKind: string | null }[]>`
      SELECT status, refund_kind FROM tag_deposits WHERE visit_id = ${v.R002!} AND kind = 'current_bill_prepay' AND status <> 'voided' ORDER BY id DESC LIMIT 1`;
    expect(after[0]).toMatchObject({ status: 'refunded', refundKind: 'checkout' });
    expect(iso((await row(v.R002!)).ticketEndAt)).toBe(first);
  });
});

describe('全部挂主的团员反结账以后', () => {
  it('不收钱，直接团员结账；离场时刻是第一次结账那一刻', async () => {
    const v = await team({ teamName: '反结账挂主团', expectedCount: 3 }, ['R011', 'R012', 'R013']);
    await post(v.R012!, fruit, 8800);
    const first = await settleThenVoid([v.R012!]);
    const s = await split(v.R012!);
    expect(s).toMatchObject({ payMode: 'all_master', selfAmount: 0, needPrepay: 0, blockers: [], ticketFixedAt: first });
    const r = await leave(await plan([v.R012!]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const left = await row(v.R012!);
    expect(iso(left.teamLeftAt)).toBe(first);
    expect(iso(left.ticketEndAt)).toBe(first);
    expect((await checkout([v.R011!, v.R012!, v.R013!])).status).toBe(200);
  });
});

describe('整团结过一次又反结账', () => {
  it('负责人（主手牌）照旧不办先离场；团员几张一起团员结账照样办；最后整团一起结', async () => {
    const v = await team({ teamName: '整团反结账团', expectedCount: 4 }, ['R021', 'R022', 'R023', 'R024']);
    await post(v.R022!, fruit, 8800);
    await post(v.R023!, fruit, 8800);
    const ids = [v.R021!, v.R022!, v.R023!, v.R024!];
    const first = await settleThenVoid(ids);
    for (const id of ids) expect(iso((await row(id)).ticketEndAt)).toBe(first);

    const m = await split(v.R021!);
    expect(m.master).toBe(true);
    expect(m.blockers).toContain('反结账重结的负责人不办先离场，请团队一起买单');
    const mr = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.R021!}/team-leave`, { clientKey: randomUUID() });
    expect(code(mr)).toBe('TEAM_LEAVE_BLOCKED');
    expect(message(mr)).toContain('反结账重结的负责人');

    // 两张团员一起走（CX80）
    const p = await plan([v.R022!, v.R023!]);
    expect(p.blockers).toEqual([]);
    expect(p.splits.map((s) => s.ticketFixedAt)).toEqual([first, first]);
    const r = await leave(p);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    for (const id of [v.R022!, v.R023!]) {
      const left = await row(id);
      expect(iso(left.teamLeftAt)).toBe(first);
      expect(iso(left.ticketEndAt)).toBe(first);
    }
    // 只结主手牌不行（团里有人先走，整团一起结）；整团一起结照常
    expect(code(await checkout([v.R021!]))).toBe('TEAM_SETTLE_TOGETHER');
    expect((await checkout(ids)).status).toBe(200);
  });
});
