// 8.3.39 I09 团队接待（下）：团队成员先离场、部分自付分账、主手牌先离场收预付（docs/CASHIER_V8326.md 第 31 节；迁移 822 / 823）
//   · 全部挂主的成员直接离场；部分自付的先把自付部分收成预付（现金类）；主手牌先走收「团队主牌预付」够全团此刻应收；
//   · 离场：门票计到离场那一刻、账单锁住（挂账拒绝、解锁拒绝），手牌照旧在团里，最后一起结账时一并结清、预付照押金抵扣；
//   · 团里最后一位没离场的不办离场；押着现金类押金的先退；来访保护函数只许办离场的事务写离场与门票计到的时间。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '@shared/checkout';
import type { VisitDetail } from '@shared/frontdesk';
import type { GroupBookingDetail, GroupPackage, TeamPendingItem, TeamSplit } from '@shared/group-reception';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let fruit = 0;
let scrub = 0;

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const team = async (body: object, codes: string[]) => {
  const b = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', { clientKey: randomUUID(), businessDate: today, leaderName: '负责人', ...body });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  const r = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: codes.map((tagCode) => ({ tagCode, zone: 'male' })),
    groupBookingId: b.body.id,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return Object.fromEntries(r.body.visits.map((v) => [v.tagCode, v.id])) as Record<string, number>;
};
const post = async (visitId: number, itemId: number, expectedTotal: number) => {
  const r = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal });
  return r;
};
const split = async (visitId: number) => {
  const r = await api<{ split: TeamSplit | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/team-split`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.split;
};
const leave = (visitId: number, key = randomUUID()) => api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/team-leave`, { clientKey: key });
const deposit = (visitId: number, body: Record<string, unknown>) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/deposits`, { clientKey: randomUUID(), method: 'cash', reason: '预付当前消费', ref: '', ...body });
const pending = async () => (await api<{ teams: TeamPendingItem[] }>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/team-leaves')).body.teams;
const preview = async (ids: number[]) => {
  const r = await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
/** 一起结账：应收全用现金收（押着的预付在结账的事务里退掉，页面按同样方式先填好收款，这里直接收足） */
const settleAll = async (ids: number[]) => {
  const p = await preview(ids);
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: p.totalAmount - (p.lineDiscountAmount ?? 0) }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return p;
};
/** 只勾这几张结账（团里有人先离场的要整团一起结：TEAM_SETTLE_TOGETHER） */
const checkoutOnly = async (ids: number[]) => {
  const p = await preview(ids);
  return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: p.totalAmount - (p.lineDiscountAmount ?? 0) }],
  });
};
const visitRow = async (id: number) =>
  (
    await ctx.sql<{ teamLeftAt: string | null; teamLeftBy: number | null; ticketEndAt: string | null; billLockedAt: string | null; status: string }[]>`
      SELECT team_left_at, team_left_by, ticket_end_at, bill_locked_at, status FROM visits WHERE id = ${id}`
  )[0]!;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '果盘', category: '饮品', price: 8800 });
  fruit = a.body.items.find((i: { name: string }) => i.name === '果盘').id;
  const b = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '搓澡', category: '洗浴', price: 5000 });
  scrub = b.body.items.find((i: { name: string }) => i.name === '搓澡').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

describe('全部挂主', () => {
  it('成员直接离场：门票计到离场、账单锁住、解锁拒绝；最后一位不办离场；一起结账时一并结清', async () => {
    const v = await team({ teamName: '挂主团', expectedCount: 3 }, ['T001', 'T002', 'T003']);
    expect((await post(v.T002!, fruit, 8800)).status).toBe(200);
    const s = (await split(v.T002!))!;
    expect(s).toMatchObject({ payMode: 'all_master', master: false, masterTagCode: 'T001', selfAmount: 0, needPrepay: 0, blockers: [], prepayKind: 'current_bill_prepay' });
    expect(s.lines.every((l) => l.payer === 'master')).toBe(true);
    expect(s.masterAmount).toBe(s.lines.reduce((n, l) => n + l.amount, 0));
    expect(s.members.map((m) => [m.tagCode, m.master, m.left])).toEqual([
      ['T001', true, false],
      ['T002', false, false],
      ['T003', false, false],
    ]);

    const key = randomUUID();
    const r = await leave(v.T002!, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 原样重提：同一个结果，只记一次
    expect((await leave(v.T002!, key)).status).toBe(200);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'frontdesk_team_leave' AND target_id = ${v.T002!}`)[0]!.n).toBe(1);
    const row = await visitRow(v.T002!);
    expect(row.status).toBe('open');
    expect(row.teamLeftAt).not.toBeNull();
    expect(new Date(row.ticketEndAt!).getTime()).toBe(new Date(row.teamLeftAt!).getTime());
    expect(row.billLockedAt).not.toBeNull();
    // 收银台排查 2026-12-05：详情里的锁单标着「团队先离场」，页面据此不把它送去解锁、锁单条写对原因；在店的那张没有
    expect((await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v.T002!}`)).body.billLock).toMatchObject({ reason: '团队成员已离场', teamLeft: true });
    expect((await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v.T001!}`)).body.billLock).toBeNull();
    // 再办一次（新编号）：已离场
    expect(code(await leave(v.T002!))).toBe('TEAM_LEAVE_BLOCKED');
    // 离场以后不能再挂账、不能解锁
    expect(code(await post(v.T002!, fruit, 8800))).toBe('BILL_LOCKED');
    const unlock = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds: [v.T002!], reason: '想加点' });
    expect(code(unlock)).toBe('TEAM_LEFT');
    // 收银台「团队待结」
    const p = await pending();
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ teamName: '挂主团', leftCount: 1, openCount: 3, masterTagCode: 'T001', firstStayingVisitId: v.T001 });

    expect((await leave(v.T003!)).status).toBe(200);
    // 主手牌是最后一位：不办离场，团队一起买单
    const last = (await split(v.T001!))!;
    expect(last.blockers.join()).toContain('最后一位');
    expect(code(await leave(v.T001!))).toBe('TEAM_LEAVE_BLOCKED');

    const ids = [v.T001!, v.T002!, v.T003!];
    await settleAll(ids);
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM visits WHERE id IN ${ctx.sql(ids)}`).every((x) => x.status === 'settled')).toBe(true);
    expect(await pending()).toEqual([]);
  });

  it('来访保护函数：不在办离场的事务里不能写离场、门票计到的时间；离场记下以后不能改', async () => {
    const v = await team({ teamName: '保护团', expectedCount: 2 }, ['T005', 'T006']);
    await expect(ctx.sql`UPDATE visits SET team_left_at = now(), team_left_by = ${ctx.clerkId}, ticket_end_at = now() WHERE id = ${v.T006!}`).rejects.toThrow(/团队成员离场只能在收银台办理/);
    await expect(ctx.sql`UPDATE visits SET ticket_end_at = now() WHERE id = ${v.T006!}`).rejects.toThrow(/门票计到的时间只能在反结账时写入/);
    expect((await leave(v.T006!)).status).toBe(200);
    await expect(ctx.sql`UPDATE visits SET team_left_at = now() WHERE id = ${v.T006!}`).rejects.toThrow(/离场记录不可修改/);
    await settleAll([v.T005!, v.T006!]);
  });

  it('不是团队的手牌：分账为空，办离场拒绝', async () => {
    const r = await api<{ visits: { id: number }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'T009', zone: 'male' }] });
    const id = r.body.visits[0]!.id;
    expect(await split(id)).toBeNull();
    expect(code(await leave(id))).toBe('NOT_TEAM');
    await settleAll([id]);
  });
});

describe('部分自付', () => {
  it('套餐里的挂主、套餐外的自付；自付部分收够现金类预付才能离场（差 1 分也拦）；离场后不能单独结；一起结账时预付照押金抵扣', async () => {
    const pk = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
      code: 'BF-1',
      name: '洗浴挂主',
      defaultPayMode: 'partial_self',
      rules: { coverTicket: true, includedCategories: ['洗浴'] },
    });
    expect(pk.status, JSON.stringify(pk.body)).toBe(200);
    const packageId = pk.body.find((p) => p.code === 'BF-1')!.id;
    const v = await team({ teamName: '自付团', expectedCount: 2, packageId }, ['T011', 'T012']);
    expect((await post(v.T012!, fruit, 8800)).status).toBe(200);
    expect((await post(v.T012!, scrub, 5000)).status).toBe(200);
    const s = (await split(v.T012!))!;
    expect(s.payMode).toBe('partial_self');
    expect(s.lines.find((l) => l.name === '果盘')!.payer).toBe('self');
    expect(s.lines.find((l) => l.name === '搓澡')!.payer).toBe('master');
    expect(s.lines.find((l) => l.lineId === null)!.payer).toBe('master');
    expect(s).toMatchObject({ selfAmount: 8800, prepaid: 0, needPrepay: 8800 });

    expect(code(await leave(v.T012!))).toBe('PREPAY_REQUIRED');
    // 储值扣的不算（结账时退回原卡）；押着的现金押金（不是预付）先退
    // 差 1 分也拦下（8.3.39 验收：自付 22 元差 1 分时被拦，补齐后离场）
    expect((await deposit(v.T012!, { amount: 8799, kind: 'current_bill_prepay' })).status).toBe(200);
    expect((await split(v.T012!))!.needPrepay).toBe(1);
    expect(code(await leave(v.T012!))).toBe('PREPAY_REQUIRED');
    expect((await deposit(v.T012!, { amount: 1, kind: 'current_bill_prepay' })).status).toBe(200);
    const cash = await deposit(v.T012!, { amount: 10000, kind: 'deposit', reason: '外出押金' });
    expect(cash.status, JSON.stringify(cash.body)).toBe(200);
    expect((await split(v.T012!))!.blockers.join()).toContain('押着押金');
    expect(code(await leave(v.T012!))).toBe('TEAM_LEAVE_BLOCKED');
    const dep = cash.body.deposits!.find((d) => d.kind === 'deposit' && d.status === 'held')!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${dep.id}/refund`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await leave(v.T012!)).status).toBe(200);
    // 离场以后只能整团一起结：单独结这一张、单独结还在的那一张都拦下
    expect(code(await checkoutOnly([v.T012!]))).toBe('TEAM_SETTLE_TOGETHER');
    expect(code(await checkoutOnly([v.T011!]))).toBe('TEAM_SETTLE_TOGETHER');

    await settleAll([v.T011!, v.T012!]);
    const refunded = await ctx.sql<{ status: string; refundKind: string }[]>`
      SELECT status, refund_kind FROM tag_deposits WHERE visit_id = ${v.T012!} AND kind = 'current_bill_prepay' ORDER BY id`;
    expect(refunded.map((d) => [d.status, d.refundKind])).toEqual([
      ['refunded', 'checkout'],
      ['refunded', 'checkout'],
    ]);
  });
});

describe('部分自付 · 主手牌先走（收银台排查 2026-12-05）', () => {
  it('主手牌先走收过全团预付以后，已押着的部分成员离场不再另收（原来同一笔收两次）；主手牌走后新加的自付照样要收', async () => {
    const pk = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
      code: 'BF-3',
      name: '洗浴挂主（主牌先走）',
      defaultPayMode: 'partial_self',
      rules: { coverTicket: true, includedCategories: ['洗浴'] },
    });
    expect(pk.status, JSON.stringify(pk.body)).toBe(200);
    const v = await team({ teamName: '主牌先走自付团', expectedCount: 3, packageId: pk.body.find((p) => p.code === 'BF-3')!.id }, ['T036', 'T037', 'T038']);
    expect((await post(v.T037!, fruit, 8800)).status).toBe(200);
    // 主手牌先走：收够全团此刻应收（含成员自付的果盘）
    const m = (await split(v.T036!))!;
    expect((await deposit(v.T036!, { amount: m.needPrepay, kind: 'group_master_prepay' })).status).toBe(200);
    expect((await leave(v.T036!)).status).toBe(200);
    // 成员：自付 ¥88 已含在主手牌收的全团预付里，不再要另收
    const s = (await split(v.T037!))!;
    expect(s).toMatchObject({ selfAmount: 8800, prepaid: 0, needPrepay: 0 });
    // 主手牌走了以后又加的自付消费没人押着（Codex 安全审查 #223）：照样要收，只收全团还差的那部分
    expect((await post(v.T037!, fruit, 8800)).status).toBe(200);
    const s2 = (await split(v.T037!))!;
    expect(s2).toMatchObject({ selfAmount: 17600, prepaid: 0, needPrepay: 8800 });
    expect(code(await leave(v.T037!))).toBe('PREPAY_REQUIRED');
    expect((await deposit(v.T037!, { amount: 8800, kind: 'current_bill_prepay' })).status).toBe(200);
    expect((await split(v.T037!))!.needPrepay).toBe(0);
    expect((await leave(v.T037!)).status).toBe(200);
    await settleAll([v.T036!, v.T037!, v.T038!]);
  });
});

describe('主手牌先走 · 有成员还没选票种（收银台排查 2026-12-05 #11）', () => {
  it('分账里列出还没选票种的成员手牌（门票不在全团应收里，照 CQ15 最后结账的人补）；只提示、不拦', async () => {
    const v = await team({ teamName: '没选票种团', expectedCount: 2 }, ['T039', 'T040']);
    await ctx.sql`UPDATE visits SET ticket_type_id = NULL, ticket_price_12h = NULL, ticket_price_24h = NULL WHERE id = ${v.T040!}`;
    const s = (await split(v.T039!))!;
    expect(s).toMatchObject({ master: true, noTicketTags: ['T040'] });
    expect(s.blockers).toEqual([]);
    // 成员的分账没有这一项
    expect((await split(v.T040!))!.noTicketTags).toBeUndefined();
  });
});

describe('主手牌先离场', () => {
  it('收「团队主牌预付」够全团此刻应收才能走；只收在主手牌上、不能用储值；之后成员照常离场、一起结账', async () => {
    const v = await team({ teamName: '主牌先走', expectedCount: 3 }, ['T021', 'T022', 'T023']);
    expect((await post(v.T022!, fruit, 8800)).status).toBe(200);
    const s = (await split(v.T021!))!;
    expect(s).toMatchObject({ master: true, prepayKind: 'group_master_prepay', teamPrepaid: 0, noTicketTags: [] });
    expect(s.teamDue).toBe((await preview([v.T021!, v.T022!, v.T023!])).discountBase);
    expect(s.needPrepay).toBe(s.teamDue);
    expect(code(await leave(v.T021!))).toBe('PREPAY_REQUIRED');

    expect(code(await deposit(v.T022!, { amount: 1000, kind: 'group_master_prepay' }))).toBe('NOT_TEAM_MASTER');
    expect((await deposit(v.T021!, { amount: 1000, kind: 'group_master_prepay', method: 'wallet', expectedSplit: { principal: 1000, bonus: 0 } })).status).toBe(400);
    expect((await deposit(v.T021!, { amount: s.needPrepay, kind: 'group_master_prepay', reason: '团队主牌预付' })).status).toBe(200);
    expect((await split(v.T021!))!.needPrepay).toBe(0);
    expect((await leave(v.T021!)).status).toBe(200);
    // 主手牌先离场以后：团里押着的预付都算进了放行时的全团应收，还在的成员押的也不能单独退
    const more = await deposit(v.T023!, { amount: 500, kind: 'current_bill_prepay' });
    expect(more.status, JSON.stringify(more.body)).toBe(200);
    const held = more.body.deposits!.find((d) => d.kind === 'current_bill_prepay' && d.status === 'held')!;
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${held.id}/refund`, { clientKey: randomUUID() }))).toBe('TEAM_LEFT');
    // 锁牌外出不收团队主牌预付
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.T023!}/away-lock`, {
          clientKey: randomUUID(),
          minutes: null,
          deposit: { amount: 100, method: 'cash', kind: 'group_master_prepay' },
        })
      ).status,
    ).toBe(400);

    expect((await leave(v.T022!)).status).toBe(200);
    expect(code(await leave(v.T023!))).toBe('TEAM_LEAVE_BLOCKED');
    expect((await pending())[0]).toMatchObject({ teamName: '主牌先走', leftCount: 2, openCount: 3, firstStayingVisitId: v.T023 });
    await settleAll([v.T021!, v.T022!, v.T023!]);
    const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[];
    for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  });

  // 8.3.39 验收：挂主团先走一位成员以后，主手牌收足团队主牌预付再离场，最后一位被拦
  it('先走一位成员、再主牌走：全团应收算上先走那位锁住的账单，差 1 分拦下、收足放行；最后一位不办离场；只能整团一起结', async () => {
    const v = await team({ teamName: '成员先走', expectedCount: 3 }, ['T024', 'T025', 'T026']);
    expect((await post(v.T025!, fruit, 8800)).status).toBe(200);
    expect((await leave(v.T025!)).status).toBe(200);
    expect((await post(v.T024!, scrub, 5000)).status).toBe(200);
    const s = (await split(v.T024!))!;
    expect(s).toMatchObject({ master: true, prepayKind: 'group_master_prepay', teamPrepaid: 0 });
    // 先走那位还在团里（门票计到离场、账单锁着），全团此刻应收照样算上
    expect(s.teamDue).toBe((await preview([v.T024!, v.T025!, v.T026!])).discountBase);
    expect(s.teamDue).toBeGreaterThan(8800 + 5000);
    expect(s.needPrepay).toBe(s.teamDue);
    expect((await deposit(v.T024!, { amount: s.needPrepay - 1, kind: 'group_master_prepay', reason: '团队主牌预付' })).status).toBe(200);
    expect((await split(v.T024!))!.needPrepay).toBe(1);
    expect(code(await leave(v.T024!))).toBe('PREPAY_REQUIRED');
    expect((await deposit(v.T024!, { amount: 1, kind: 'group_master_prepay', reason: '团队主牌预付' })).status).toBe(200);
    expect((await leave(v.T024!)).status).toBe(200);
    // 最后一位还在的不办离场，请团队一起买单
    expect(code(await leave(v.T026!))).toBe('TEAM_LEAVE_BLOCKED');
    expect((await pending()).find((t) => t.teamName === '成员先走')).toMatchObject({ leftCount: 2, openCount: 3, firstStayingVisitId: v.T026 });
    expect(code(await checkoutOnly([v.T024!, v.T025!]))).toBe('TEAM_SETTLE_TOGETHER');
    await settleAll([v.T024!, v.T025!, v.T026!]);
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM visits WHERE id IN ${ctx.sql([v.T024!, v.T025!, v.T026!])}`).every((x) => x.status === 'settled')).toBe(true);
    const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[];
    for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  });
});

// Codex 审查 0fc9eca：房态中心的房费（只在收银台结账时挂账）要进分账；还登记着的房间不办离场（房费按结账那一刻算，离场后会接着涨）；
// 放行用的预付离场以后不能单独退
describe('房态中心的房费与放行预付', () => {
  it('还登记着拦下；退了房的房费按挂主规则进分账（套餐外算自付）；收够预付离场以后不能单独退那笔预付', async () => {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,S,S391,SPA,1,合成SPA 团队,,合成 S391,'].join('\r\n');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() })).status).toBe(201);
    const space = ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as { spaces: { id: number; code: string }[] }).spaces.find((s) => s.code === 'S391')!.id;
    const foot = (await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '团队足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 })).body.items.find(
      (i: { name: string }) => i.name === '团队足疗',
    ).id;
    const feeItem = (await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '团队 SPA 房费', category: '房费', price: 6000 })).body.items.find(
      (i: { name: string }) => i.name === '团队 SPA 房费',
    ).id;
    const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '91', name: '技师91', gender: 'female', grade: 'professional' });
    const techId = t.body.technicians.find((x: { techNo: string }) => x.techNo === '91').id;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techId}/state`, { action: 'sign_in' })).status).toBe(200);
    const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
    const put = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', {
      ...rc,
      tagCheck: false,
      roomFees: [{ businessType: 'SPA', enabled: true, feeItemId: feeItem, minMinutes: 60, stepMinutes: 30, capCents: 0 }],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const on = (action: string) => `/api/room-center/rooms/${space}/${action}`;
    const room = async () =>
      ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as { rooms: { code: string; version: number; guests: { sessions: { id: number }[] }[] }[] }).rooms.find(
        (r) => r.code === 'S391',
      )!;

    const pk = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
      code: 'BF-2',
      name: '足疗挂主',
      defaultPayMode: 'partial_self',
      rules: { coverTicket: true, includedCategories: ['足疗'] },
    });
    expect(pk.status, JSON.stringify(pk.body)).toBe(200);
    const v = await team({ teamName: '房费团', expectedCount: 2, packageId: pk.body.find((p) => p.code === 'BF-2')!.id }, ['T031', 'T032']);
    const reg = await api(ctx.app, ctx.clerk, 'POST', on('register'), {
      clientKey: randomUUID(),
      tagCode: 'T032',
      itemId: foot,
      tier: 'standard',
      quantity: 1,
      technicianId: techId,
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 19800,
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    for (const g of (await room()).guests) for (const s of g.sessions) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
    // 下钟 40 分钟：过了免费 15 分钟，按起步 60 分钟 = 60 元
    await ctx.sql`UPDATE technician_sessions SET ended_at = ended_at - interval '40 minutes', started_at = started_at - interval '40 minutes' WHERE space_id = ${space} AND status = 'done'`;
    // 还登记着：拦下
    expect((await split(v.T032!))!.blockers.join()).toContain('房态中心');
    expect(code(await leave(v.T032!))).toBe('TEAM_LEAVE_BLOCKED');

    // 店主 2026-12-11 追加第 2 条：退房时就把房费记进客人的消费（要带看过的房费金额）
    const rp = (await api(ctx.app, ctx.clerk, 'GET', on('checkout-preview'))).body as { unpaidTotal: number; roomFee: { amount: number } | null };
    expect(rp.roomFee?.amount).toBe(6000);
    const out = await api(ctx.app, ctx.clerk, 'POST', on('checkout'), {
      clientKey: randomUUID(),
      expectedVersion: (await room()).version,
      seenUnpaid: rp.unpaidTotal,
      inHouse: true,
      seenRoomFee: rp.roomFee!.amount,
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    const s = (await split(v.T032!))!;
    expect(s.blockers).toEqual([]);
    const fee = s.lines.find((l) => l.name.includes('房费'))!;
    // 退房时已经记进账单（是一行明细了，不再是收银台临时算的）
    expect(fee).toMatchObject({ lineId: expect.any(Number), amount: 6000, payer: 'self' });
    expect(s.lines.find((l) => l.name.includes('团队足疗'))!.payer).toBe('master');
    // 分账合计与结账核对的应收一致
    const p = await preview([v.T032!]);
    expect(s.masterAmount + s.selfAmount).toBe(p.discountBase ?? p.totalAmount - (p.lineDiscountAmount ?? 0));
    expect(s).toMatchObject({ selfAmount: 6000, needPrepay: 6000 });
    expect(code(await leave(v.T032!))).toBe('PREPAY_REQUIRED');

    const paid = await deposit(v.T032!, { amount: 6000, kind: 'current_bill_prepay' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    const prepay = paid.body.deposits!.find((d) => d.kind === 'current_bill_prepay' && d.status === 'held')!;
    expect((await leave(v.T032!)).status).toBe(200);
    // 离场以后：放行用的预付不能单独退（结账时照押金抵扣）
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${prepay.id}/refund`, { clientKey: randomUUID() }))).toBe('TEAM_LEFT');
    // 也不能只勾离场的那张（或只勾还在的那张）结账：单独结掉会把放行的预付用掉、多的退出去（Codex 安全审查 0fc9eca）
    expect(code(await checkoutOnly([v.T032!]))).toBe('TEAM_SETTLE_TOGETHER');
    expect(code(await checkoutOnly([v.T031!]))).toBe('TEAM_SETTLE_TOGETHER');
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM tag_deposits WHERE id = ${prepay.id}`)[0]!.status).toBe('held');

    await settleAll([v.T031!, v.T032!]);
    expect((await ctx.sql<{ status: string; refundKind: string }[]>`SELECT status, refund_kind FROM tag_deposits WHERE id = ${prepay.id}`)[0]).toEqual({ status: 'refunded', refundKind: 'checkout' });
    expect((await ctx.sql<{ amount: number }[]>`SELECT c.amount FROM room_fee_charges c JOIN room_registrations r ON r.id = c.registration_id WHERE r.visit_id = ${v.T032!}`)[0]!.amount).toBe(6000);
  });
});
