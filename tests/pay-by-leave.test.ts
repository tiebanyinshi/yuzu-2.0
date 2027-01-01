// 代付离场（店主 2026-12-16，docs/CASHIER_REVAMP.md 第 20 节）：A 由 B 代付以后——
//   · A 直接在收银台离场、不用付钱：门票计到这一刻、账单锁住、手牌换到占位牌「原牌号离」，实体手牌马上能再发；原样重提只记一份；
//   · 离场以后 A 的代付不能撤、不能改，A 也不能再替别人付；B 结账时一定带上 A（单独结 B、单独结 A 都拒绝）；B 此刻应收算上 A；
//   · 拦截：没设代付、团队的手牌（团员离场照旧走团队那一套，设了代付的团员先撤销）、押着现金押金；
//   · 普通同行组里 A 代付离场，同组别的手牌照常单独结（团里有人先走整团一起结只管团队）；
//   · B 先走：在店的 A 可以买单不离场（B 这次替 A 付到现在，记成 A 的预付），A 之后自己结。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { BoardTag, PayByLeavePlan, VisitDetail } from '@shared/frontdesk';
import type { GroupBookingDetail } from '@shared/group-reception';
import type { PrepayQuote } from '@shared/tag-deposit';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { checkoutPreview } from './desk-kit';

let ctx: TestContext;
let today: string;
let fruit = 0;

const message = (r: { body: unknown }) => (r.body as { error?: { message: string } }).error?.message ?? '';
const enter = async (...tagCodes: string[]) => {
  const r = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: tagCodes.map((tagCode) => ({ tagCode, zone: 'male' })),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits.map((v) => v.id);
};
const team = async (codes: string[]) => {
  const b = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', {
    clientKey: randomUUID(),
    businessDate: today,
    leaderName: '负责人',
    teamName: '代付团',
    expectedCount: codes.length,
  });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  const r = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: codes.map((tagCode) => ({ tagCode, zone: 'male' })),
    groupBookingId: b.body.id,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits.map((v) => v.id);
};
const charge = async (visitId: number) =>
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId: fruit, quantity: 1 }], expectedTotal: 8800 })).status).toBe(
    200,
  );
const payBy = (visitId: number, payerVisitId: number | null) => api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/pay-by`, { clientKey: randomUUID(), payerVisitId });
const plan = async (ids: number[]) => {
  const r = await api<{ plan: PayByLeavePlan }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/pay-by-leave-plan?ids=${ids.join(',')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.plan;
};
const leave = (visitId: number, key = randomUUID(), withIds?: number[]) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/pay-by-leave`, { clientKey: key, ...(withIds ? { with: withIds } : {}) });
const quote = async (visitId: number) => (await api<PrepayQuote>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/prepay-quote`)).body;
const visitOf = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const visitTag = async (visitId: number) =>
  (
    await ctx.sql<{ code: string; status: string; ticketEndAt: Date | null; billLockedAt: Date | null }[]>`
    SELECT t.code, v.status, v.ticket_end_at, v.bill_locked_at FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.id = ${visitId}`
  )[0]!;
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
const checkout = async (ids: number[], extra: { stays?: { visitId: number; amount: number }[] } = {}) => {
  const p = await preview(ids);
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0) + (extra.stays ?? []).reduce((n, s) => n + s.amount, 0);
  return api<{ id: number }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: due, ref: '' }],
    ...extra,
  });
};
/** 牌号上在店的那位 */
const idOf = async (tagCode: string) => Number((await ctx.sql<{ id: number }[]>`SELECT v.id FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE t.code = ${tagCode} AND v.status = 'open'`)[0]!.id);
const statusOf = async (ids: number[]) => (await ctx.sql<{ status: string }[]>`SELECT status FROM visits WHERE id IN ${ctx.sql(ids)} ORDER BY id`).map((r) => r.status);
const checksOk = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '果盘', category: '饮品', price: 8800 });
  fruit = a.body.items.find((i: { name: string }) => i.name === '果盘').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

test('代付离场：不用付钱先走，账由付钱的那张一起结', async ({ step }) => {
  await step('没设代付不能代付离场；设了以后核对写明记到谁、多少', async () => {
    // P001、P002 同一次发的（同行组；后面看 P002 能不能单独结），P001 由另发的 P003 代付
    const [a] = await enter('P001', 'P002');
    const [b] = await enter('P003');
    const none = await leave(a!);
    expect(code(none)).toBe('PAY_BY_LEAVE_BLOCKED');
    expect(message(none)).toContain('没有设代付');
    await charge(a!);
    expect((await payBy(a!, b!)).status).toBe(200);
    const p = await plan([a!]);
    const q = await quote(a!);
    expect(p.blockers).toEqual([]);
    expect(p.items).toEqual([{ visitId: a, tagCode: 'P001', payerVisitId: b, payerTagCode: 'P003', amount: q.currentDueCents, prepaid: 0, blockers: [] }]);
    expect(p.amount).toBe(q.currentDueCents);
    expect(q.currentDueCents).toBeGreaterThanOrEqual(8800);
    // 勾了付钱的那张：两张一起结就行
    expect((await plan([a!, b!])).blockers.some((x) => x.includes('两张一起结账就行'))).toBe(true);
  });

  await step('离场：不收钱，门票计到这一刻、账单锁住、手牌收回再发；原样重提只记一份；换了内容的同一编号拒绝', async () => {
    const [a, b] = [await idOf('P001'), await idOf('P003')];
    const key = randomUUID();
    const r = await leave(a!, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await leave(a!, key)).status).toBe(200);
    expect(code(await leave(a!, key, [b!]))).toBe('IDEMPOTENCY_CONFLICT');
    expect((await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'frontdesk_pay_by_leave' AND target_id = ${a}`)[0]!.n).toBe(1);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM checkouts`)[0]!.n).toBe(0);
    const moved = await visitTag(a!);
    expect(moved).toMatchObject({ code: 'P001离', status: 'open' });
    expect(moved.ticketEndAt).not.toBeNull();
    const flow = (await api(ctx.app, ctx.clerk, 'GET', '/api/dashboard')).body.inStore;
    expect(flow.count).toBe(3);
    expect(flow.hereToday + flow.hereEarlier).toBe(2);
    const longest = (await api(ctx.app, ctx.clerk, 'GET', '/api/reports/duty')).body.longStays;
    expect(longest).toHaveLength(2);
    expect(longest).not.toContainEqual(expect.objectContaining({ visitId: a }));
    expect(moved.billLockedAt).not.toBeNull();
    const changes = await ctx.sql<{ reason: string }[]>`SELECT reason FROM visit_tag_changes WHERE visit_id = ${a}`;
    expect(changes.map((c) => c.reason)).toEqual(['代付离场，手牌收回']);
    // 再离一次：已经离场了
    expect(message(await leave(a))).toContain('已经离场了');
    // 实体手牌空出来，马上能再发
    const tags = (await api<{ tags: BoardTag[] }>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/board')).body.tags;
    expect(tags.find((t) => t.code === 'P001')).toMatchObject({ visit: null });
    const [fresh] = await enter('P001');
    expect(await visitTag(fresh!)).toMatchObject({ code: 'P001', status: 'open' });
    // 离场的不能再挂账、换牌
    const swap = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a}/swap`, { clientKey: randomUUID(), toTagCode: 'P030', reason: '想换一张' });
    expect(code(swap)).toBe('TEAM_LEFT');
    // 代付不能撤、不能改；离场的也不能替别人付
    expect(code(await payBy(a!, null))).toBe('PAY_BY_LEFT');
    expect(code(await payBy(a!, fresh!))).toBe('PAY_BY_LEFT');
    expect(code(await payBy(fresh!, a!))).toBe('PAY_BY_LEFT');
    // 付钱的那张读得到：替 P001离 付、已离场
    expect((await visitOf(b!)).paysFor).toEqual([{ visitId: a, tagCode: 'P001离', left: true }]);
    await checksOk();
  });

  await step('付钱的那张此刻应收算上离场的；结账一定带上离场的那张，单独结哪张都拒绝；一起结一次付清', async () => {
    const [left, p2, b] = [await idOf('P001离'), await idOf('P002'), await idOf('P003')];
    expect((await ctx.sql`SELECT count(DISTINCT group_id)::int AS n FROM visits WHERE id IN ${ctx.sql([left, p2])} AND group_id IS NOT NULL`)[0]!.n).toBe(1);
    const qb = await quote(b!);
    expect(qb.tagCodes.slice().sort()).toEqual(['P001离', 'P003']);
    const both = await preview([left, b!]);
    expect(qb.payableCents).toBe(both.totalAmount - (both.lineDiscountAmount ?? 0));
    const onlyB = await checkout([b!]);
    expect(code(onlyB)).toBe('PAY_BY_FOLLOWER_MISSING');
    expect(message(onlyB)).toContain('已经代付离场');
    expect(code(await checkout([left]))).toBe('PAY_BY_PAYER_MISSING');
    // 同组的 P002 不受影响：照常单独结（团里有人先走整团一起结只管团队）
    const alone = await checkout([p2]);
    expect(alone.status, JSON.stringify(alone.body)).toBe(200);
    const ok = await checkout([left, b!]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await statusOf([left, b!])).toEqual(['settled', 'settled']);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM checkout_bills WHERE visit_id = ${left}`)[0]!.n).toBe(1);
    // 新发的 P001 照旧在店
    expect((await ctx.sql`SELECT count(*)::int AS n FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE t.code = 'P001' AND v.status = 'open'`)[0]!.n).toBe(1);
    await checksOk();
  });

  await step('拦截：押着现金押金；团队的手牌（团员离场前也要先撤销代付）', async () => {
    const [a, b] = [(await enter('P010'))[0]!, (await enter('P011'))[0]!];
    expect((await payBy(a, b)).status).toBe(200);
    const dep = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a}/deposits`, { clientKey: randomUUID(), method: 'cash', reason: '押金', ref: '', amount: 5000 });
    expect(dep.status, JSON.stringify(dep.body)).toBe(200);
    expect((await plan([a])).blockers.some((x) => x.includes('还押着押金'))).toBe(true);
    expect(code(await leave(a))).toBe('PAY_BY_LEAVE_BLOCKED');

    const [t1, t2] = await team(['P020', 'P021', 'P022']);
    expect((await payBy(t2!, t1!)).status).toBe(200);
    const tp = await plan([t2!]);
    expect(tp.blockers.some((x) => x.includes('团队的手牌不能代付离场'))).toBe(true);
    expect(code(await leave(t2!))).toBe('PAY_BY_LEAVE_BLOCKED');
    const tl = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${t2}/team-leave`, { clientKey: randomUUID() });
    expect(code(tl)).toBe('TEAM_LEAVE_BLOCKED');
    expect(message(tl)).toContain('撤销代付');
  });

  await step('付钱的那张先走：在店的被代付手牌可以买单不离场（这次替它付到现在），之后自己结', async () => {
    const [a] = await enter('P030');
    const [b] = await enter('P031');
    await charge(a!);
    expect((await payBy(a!, b!)).status).toBe(200);
    // 不带上也不留下：拒绝
    expect(code(await checkout([b!]))).toBe('PAY_BY_FOLLOWER_MISSING');
    const here = async () => {
      const flow = (await api(ctx.app, ctx.clerk, 'GET', '/api/dashboard')).body.inStore;
      return flow.hereToday + flow.hereEarlier;
    };
    const before = await here();
    const qa = await quote(a!);
    const r = await checkout([b!], { stays: [{ visitId: a!, amount: qa.currentDueCents }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await statusOf([a!, b!])).toEqual(['open', 'settled']);
    expect(await here()).toBe(before - 1);
    const held = await ctx.sql<{ amount: number; kind: string; payerNote: string | null }[]>`
      SELECT amount, kind, payer_note FROM tag_deposits WHERE visit_id = ${a!} AND status = 'held'`;
    expect(held).toEqual([{ amount: qa.currentDueCents, kind: 'current_bill_prepay', payerNote: expect.stringContaining('P031') }]);
    // 付钱的那张结了，代付自然失效：A 自己结
    expect((await visitOf(a!)).payBy).toBeNull();
    const done = await checkout([a!]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await checksOk();
  });

  await step('先离场的（代付离场、团员离场）不能撤销手牌：只有门票、没挂账的也不行（Codex 安全审查 5ca0996）', async () => {
    const [a] = await enter('P032');
    const [b] = await enter('P033');
    expect((await payBy(a!, b!)).status).toBe(200);
    const r = await leave(a!);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [t1, t2] = await team(['P034', 'P035']);
    const tl = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${t2}/team-leave`, { clientKey: randomUUID() });
    expect(tl.status, JSON.stringify(tl.body)).toBe(200);
    // 门票结账时才计价：账单上没有明细，原来只拦明细与押金，自撤窗口里撤得掉
    expect((await ctx.sql`SELECT b.line_count FROM bills b JOIN visits v ON v.bill_id = b.id WHERE v.id IN ${ctx.sql([a!, t2!])}`).map((x) => x.lineCount)).toEqual([0, 0]);
    for (const id of [a!, t2!]) {
      for (const who of [ctx.clerk, ctx.owner]) {
        const c = await api(ctx.app, who, 'POST', `/api/frontdesk/visits/${id}/cancel`, { reason: '开错手牌' });
        expect(code(c)).toBe('TEAM_LEFT');
        expect(message(c)).toContain('不能撤销');
      }
    }
    expect(await statusOf([a!, t2!])).toEqual(['open', 'open']);
    // 反过来（v8.5.47 独立验收 P1）：账等它一起结的那张也不能撤——付钱的 B（只有门票、没挂账、没押金）、团的主手牌 t1
    for (const who of [ctx.clerk, ctx.owner]) {
      const cb = await api(ctx.app, who, 'POST', `/api/frontdesk/visits/${b!}/cancel`, { reason: '开错手牌' });
      expect(cb.status, JSON.stringify(cb.body)).toBe(409);
      expect(code(cb)).toBe('PAY_BY_LEFT');
      expect(message(cb)).toContain('P032');
      expect(message(cb)).toContain('不能撤销');
      const cm = await api(ctx.app, who, 'POST', `/api/frontdesk/visits/${t1!}/cancel`, { reason: '开错手牌' });
      expect(cm.status, JSON.stringify(cm.body)).toBe(409);
      expect(code(cm)).toBe('TEAM_LEFT');
      expect(message(cm)).toContain('P035');
      expect(message(cm)).toContain('换给团里还在店的人');
    }
    expect(await statusOf([b!, t1!])).toEqual(['open', 'open']);
    expect((await visitOf(a!)).payBy).toMatchObject({ visitId: b! });
    await checksOk();
    // 自检拦得住：付钱的那张、主手牌要是不在店了（这里直接改库，把代付、主手牌指到一张已结的来访上，模拟修复前撤掉的样子，查完放回），
    // 先离场的那几位列出来
    const settler = async () => ((await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; detail: string }[]).find((c) => c.key === 'left_visit_settler')!;
    const [gone] = await ctx.sql<{ id: number }[]>`SELECT id FROM visits WHERE status = 'settled' ORDER BY id LIMIT 1`;
    const [tg] = await ctx.sql<{ id: number }[]>`SELECT group_id AS id FROM visits WHERE id = ${t1!}`;
    await ctx.sql`UPDATE visits SET pay_by_visit_id = ${gone!.id} WHERE id = ${a!}`;
    let bad = await settler();
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain('P032');
    await ctx.sql`UPDATE visits SET pay_by_visit_id = ${b!} WHERE id = ${a!}`;
    await ctx.sql`UPDATE visit_groups SET master_visit_id = ${gone!.id} WHERE id = ${tg!.id}`;
    bad = await settler();
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain('P035');
    await ctx.sql`UPDATE visit_groups SET master_visit_id = ${t1!} WHERE id = ${tg!.id}`;
    expect((await settler()).ok).toBe(true);
    const ok = await checkout([a!, b!]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await statusOf([a!, b!])).toEqual(['settled', 'settled']);
    expect((await checkout([t1!, t2!])).status).toBe(200);
    await checksOk();
  });
});
