// 客人待处理、手牌待处理（店主 2026-12-27，docs/GUEST_PENDING.md，GP1–GP12）：
//   · 一位客人身上要处理的几样（浴票、挂账多、上报、未结离店）全店一套算法，一位只算一次；挂账先减预付；
//   · 「已处理」带操作编号：原样重提拿回原结果、同编号换内容拒绝、两个人同时点只成一个；页面没看到的新一条不跟着消；
//   · 处理一次，手牌板、账单、餐饮点单与康美养生一起消；下一张浴票、挂账再多出一个门槛才重新提醒；
//   · 未结离店结账自动消，上报不动、客人离店以后还在清单里；
//   · 「已处理」、找回 / 解锁只归前厅部负责人及以上；上报通知前厅部负责人；两份「已处理」记录按天查，人工处理的进日报、不重复列。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FrontdeskBoard, VisitDetail } from '../src/shared/frontdesk';
import { DEFAULT_GUEST_RULES, type GuestNotes } from '../src/shared/frontdesk-v8223';
import { AUTO_SETTLED_NOTE, billReasons, pendingGuests, pendingReasons, seenOf, unseenReasons, type GuestHandledRow, type PendingInput, type TagHandledRow } from '../src/shared/guest-pending';
import { cashierSensitiveAnomalies } from '../src/server/modules/settlement-sensitive';
import { sweepOvertimeReminders } from '../src/server/modules/frontdesk/overtime';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, errCode as code, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem, checkinTag, checkoutPreview, frontdeskChecksOk, payInCash, postCheckout } from './desk-kit';

const HOUR = 3_600_000;
const RULES = DEFAULT_GUEST_RULES;

describe('一位客人要处理的几样（算法）', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  const ago = (h: number) => new Date(now - h * HOUR).toISOString();
  const kinds = (v: Partial<PendingInput>, rules = RULES) => pendingReasons({ checkedInAt: ago(1), ...v }, now, rules).map((r) => r.kind);

  it('浴票：满 24 小时算；处理过这一张就不算，满 48 小时又算', () => {
    expect(kinds({ checkedInAt: ago(23.9) })).toEqual([]);
    expect(kinds({ checkedInAt: ago(24) })).toEqual(['overstay']);
    expect(kinds({ checkedInAt: ago(47.9), overtimeDismissedHours: 24 })).toEqual([]);
    expect(pendingReasons({ checkedInAt: ago(48), overtimeDismissedHours: 24 }, now, RULES)).toMatchObject([{ short: '第 3 张浴票', hours: 48 }]);
  });
  it('挂账：先减押金、预付再比门槛；处理过的要再多出一个门槛；门槛 0 不按金额', () => {
    expect(kinds({ amountCents: 199_999 })).toEqual([]);
    expect(kinds({ amountCents: 200_000 })).toEqual(['amount']);
    expect(kinds({ amountCents: 250_000, prepaidCents: 60_000 })).toEqual([]);
    expect(pendingReasons({ checkedInAt: ago(1), amountCents: 268_000, prepaidCents: 60_000 }, now, RULES)).toMatchObject([{ text: '挂账 ¥2,080.00（不含门票，已减预付）' }]);
    expect(kinds({ amountCents: 449_999, debtAckCents: 250_000 })).toEqual([]);
    expect(kinds({ amountCents: 450_000, debtAckCents: 250_000 })).toEqual(['amount']);
    expect(kinds({ amountCents: 9_000_000 }, { ...RULES, risk: { ...RULES.risk, amountCents: 0 } })).toEqual([]);
  });
  it('一位只算一次；先离场的占位牌只剩上报、未结离店；离店了没处理完的也在，上报、未结离店排最前', () => {
    const report = { id: 1, kind: 'report' as const, note: '客人醉酒', amountCents: null, byName: '小王', at: ago(1) };
    const visit = (id: number, v: Partial<PendingInput> = {}) => ({ id, memberName: null, guestLabel: '', checkedInAt: ago(30), amountCents: 300_000, ...v });
    const tags = [
      { code: 'A1', visit: visit(1) },
      { code: 'A2', visit: null },
      { code: 'A3离1', visit: visit(3) },
      { code: 'A4离1', visit: visit(4, { pendingIncidents: [report] }) },
      { code: 'A5', visit: visit(5, { checkedInAt: ago(2), amountCents: 0 }) },
    ];
    const left = [{ visitId: 9, tagCode: 'A9', guest: '散客', checkedInAt: ago(50), closedAt: ago(3), incidents: [{ ...report, id: 2 }] }];
    const list = pendingGuests(tags, left, now, RULES);
    expect(list.map((g) => [g.visitId, g.reasons.map((r) => r.kind), !!g.leftAt])).toEqual([
      [9, ['report'], true],
      [4, ['report'], false],
      [1, ['overstay', 'amount'], false],
    ]);
    // 页面没看到的：同一张浴票算看到了，刚多出来的上报没看到
    const reasons = pendingReasons({ checkedInAt: ago(30), pendingIncidents: [report] }, now, RULES);
    expect(unseenReasons(reasons, seenOf(reasons))).toEqual([]);
    expect(unseenReasons(reasons, { hours: 24, amount: false, incidentIds: [] }).map((r) => r.kind)).toEqual(['report']);
    expect(unseenReasons(reasons, { hours: null, amount: true, incidentIds: [1] }).map((r) => r.kind)).toEqual(['overstay']);
  });
});

let ctx: TestContext;
let lead: string; // 前厅部负责人
let leadId = 0;
let male: string; // 男宾部负责人：有前台更正，没有前台风控授权
let itemId = 0;
let today: string;
let tagNo = 0;
const tagIds = new Map<string, number>();
const nextTag = () => `G${String((tagNo += 1)).padStart(3, '0')}`;
const enter = (memberId: number | null = null) => checkinTag(ctx, nextTag(), { memberId });
/** 早就进店的：按纸质单补录 */
const enterAgo = async (hours: number) => {
  const tagCode = nextTag();
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: [{ tagCode, zone: 'male' }],
    backfill: { slipNo: `GP-${tagNo}`, at: new Date(Date.now() - hours * HOUR).toISOString() },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0] as { id: number; tagCode: string };
};
const visitOf = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const boardOf = async () => (await api<FrontdeskBoard>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/board')).body;
/** 发卡台「客人待处理」里的这一位 */
const pendingOf = async (visitId: number) => {
  const b = await boardOf();
  return pendingGuests(b.tags, b.pendingLeft ?? [], Date.now(), RULES).find((g) => g.visitId === visitId);
};
const billKinds = async (visitId: number) => billReasons(await visitOf(visitId), Date.now(), RULES).map((r) => r.kind);
const incident = async (visitId: number, body: Record<string, unknown>) => {
  const r = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/incidents`, { clientKey: randomUUID(), ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.incidents.at(-1)!.id;
};
const charge = async (visitId: number, quantity: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity }], expectedTotal: 100_000 * quantity });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
type Seen = ReturnType<typeof seenOf>;
const handle = (visitId: number, body: { note?: string; seen?: Partial<Seen> } = {}, key = randomUUID(), who = lead) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/visits/${visitId}/handled`, { clientKey: key, note: '人还在店，已提醒结账', seen: {}, ...body });
/** 照页面的做法：看到几样就带几样 */
const handleSeen = async (visitId: number, note?: string) => {
  const g = (await pendingOf(visitId))!;
  const r = await handle(visitId, { ...(note ? { note } : {}), seen: seenOf(g.reasons) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const guestRows = async (who = ctx.clerk) => (await api<{ rows: GuestHandledRow[] }>(ctx.app, who, 'GET', `/api/frontdesk/guest-handled?date=${today}`)).body.rows;
const tagRows = async () => (await api<{ rows: TagHandledRow[] }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/tag-handled?date=${today}`)).body.rows;
const hire = async (username: string, position: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return { id: r.body.id as number, cookie: await login(ctx.app, username) };
};

beforeAll(async () => {
  ctx = await setup();
  // 发牌前风控：基线里关着，这里打开（未结离店拦下次发牌）
  await ctx.sql`UPDATE settings SET value = ${ctx.sql.json({ enabled: true })} WHERE key = 'frontdesk_risk_rules'`;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  for (const t of (await api<{ id: number; code: string }[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/tags')).body) tagIds.set(t.code, t.id);
  itemId = await addItem(ctx, { name: '合成项目', category: '饮品', price: 100_000 });
  await createStaff(ctx.sql, { username: 'gduty', displayName: '老值班', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  ({ id: leadId, cookie: lead } = await hire('front_lead', 'front.lead'));
  ({ cookie: male } = await hire('male_lead', 'male.lead'));
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api(ctx.app, ctx.clerk, 'GET', '/api/auth/me')).body.today;
});
afterAll(async () => ctx?.close());

describe('点「已处理」', () => {
  it('浴票、挂账、上报一次全消：手牌板、账单、餐饮点单一起；记录按天查得到；原样重提不多记，同编号换内容拒绝', async () => {
    const v = await enterAgo(25);
    await charge(v.id, 3);
    const report = await incident(v.id, { kind: 'report', note: '客人醉酒，要人陪' });
    expect(await sweepOvertimeReminders({ sql: ctx.sql, config: ctx.config }, new Date())).toBeGreaterThanOrEqual(1);
    const g = (await pendingOf(v.id))!;
    expect(g.reasons.map((r) => r.kind)).toEqual(['overstay', 'amount', 'report']);
    expect(await billKinds(v.id)).toEqual(['overstay', 'amount', 'report']);
    const notes = async () => (await api<GuestNotes[]>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/guest-notes?visitIds=${v.id}`)).body[0]!.pending;
    // 餐饮点单、康美养生只提醒挂账多，不带金额（GP9）
    expect(await notes()).toEqual(['挂账多']);
    const before = (await visitOf(v.id)).bill;

    const key = randomUUID();
    const body = { note: '人还在店，明早结', seen: seenOf(g.reasons) };
    const first = await handle(v.id, body, key);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(await pendingOf(v.id)).toBeUndefined();
    expect(await billKinds(v.id)).toEqual([]);
    expect(await notes()).toEqual([]);
    expect(first.body.bill).toEqual(before);
    expect(first.body.incidents.filter((i) => i.kind === 'report' || i.kind === 'overtime').map((i) => i.resolved?.note)).toEqual(['人还在店，明早结', '人还在店，明早结']);
    expect(first.body.overtimeDismissedHours).toBe(24);
    expect(first.body.history.filter((h) => h.text.includes('人还在店，明早结'))).toHaveLength(1);

    expect((await handle(v.id, body, key)).status).toBe(200);
    expect((await handle(v.id, { ...body, note: '换了一句' }, key)).status).toBe(409);
    const rows = await ctx.sql<{ reasons: string[]; debtCents: number; overtimeHours: number; incidentIds: string[] }[]>`
      SELECT reasons, debt_cents, overtime_hours, incident_ids FROM visit_handlings WHERE visit_id = ${v.id}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reasons: ['满 24 小时，开始算第 2 张浴票', '挂账 ¥3,000.00（不含门票）', '上报：客人醉酒，要人陪'], overtimeHours: 24 });
    expect([Number(rows[0]!.debtCents), rows[0]!.incidentIds.map(Number).includes(report)]).toEqual([300_000, true]);
    // 按编号查得回来（结果待确认用）
    expect((await api(ctx.app, lead, 'GET', `/api/frontdesk/ops/${key}?type=guest_handled`)).body).toMatchObject({ found: true, visit: { id: v.id } });
    // 「已处理」页签只列一行，收银员也看得到
    const mine = (await guestRows()).filter((r) => r.tagCode === v.tagCode);
    expect(mine).toMatchObject([{ note: '人还在店，明早结', byName: 'front_lead', auto: false, reasons: rows[0]!.reasons }]);
    // 没有要处理的再点：说清楚
    expect(code(await handle(v.id, { seen: seenOf(g.reasons) }))).toBe('NOTHING_PENDING');

    // 挂账再多出一个门槛（¥2,000）才重新提醒
    await charge(v.id, 1);
    expect(await pendingOf(v.id)).toBeUndefined();
    await charge(v.id, 1);
    expect((await pendingOf(v.id))!.reasons.map((r) => r.kind)).toEqual(['amount']);
    await handleSeen(v.id);
    expect(await pendingOf(v.id)).toBeUndefined();
    // 日报：这位客人人工处理了两次，列两条，不再按「取消超时提醒」重复列
    const daily = (await cashierSensitiveAnomalies(ctx.sql, today)).filter((a) => JSON.stringify(a).includes(v.tagCode));
    expect(daily.map((a) => a.kind).sort()).toEqual(['guest_handled', 'guest_handled']);
    await frontdeskChecksOk(ctx);
  });

  it('页面没看到的新一条不跟着消；两个人同时点只成一个', async () => {
    const v = await enter();
    const a = await incident(v.id, { kind: 'report', note: '客人丢了戒指' });
    const b = await incident(v.id, { kind: 'report', note: '客人投诉水温' });
    const changed = await handle(v.id, { seen: { incidentIds: [a] } });
    expect(code(changed)).toBe('PENDING_CHANGED');
    expect(changed.body).toMatchObject({ error: { message: expect.stringContaining('客人投诉水温') } });
    expect((await pendingOf(v.id))!.reasons).toHaveLength(2);
    const both = await Promise.all([handle(v.id, { note: '甲处理的', seen: { incidentIds: [a, b] } }), handle(v.id, { note: '乙处理的', seen: { incidentIds: [a, b] } }, randomUUID(), ctx.owner)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM visit_incident_events WHERE incident_id IN ${ctx.sql([a, b])} AND action = 'resolve'`;
    expect(n!.n).toBe(2);
  });

  it('预付先减掉再算挂账多；处理记录只追加', async () => {
    const v = await enter();
    await charge(v.id, 2);
    expect((await pendingOf(v.id))!.reasons.map((r) => r.kind)).toEqual(['amount']);
    await handleSeen(v.id);
    const w = await enter();
    const dep = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${w.id}/deposits`, { clientKey: randomUUID(), reason: '贵重物品', amount: 50_000, method: 'cash' });
    expect(dep.status, JSON.stringify(dep.body)).toBe(200);
    await charge(w.id, 2);
    expect(await pendingOf(w.id)).toBeUndefined();
    expect(await billKinds(w.id)).toEqual([]);
    await charge(w.id, 1);
    expect((await pendingOf(w.id))!.reasons[0]!.text).toBe('挂账 ¥2,500.00（不含门票，已减预付）');
    expect((await billReasons(await visitOf(w.id), Date.now(), RULES))[0]!.text).toBe('挂账 ¥2,500.00（不含门票，已减预付）');
    await expect(ctx.sql`UPDATE visit_handlings SET note = '改掉' WHERE visit_id = ${v.id}`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM visit_handlings WHERE visit_id = ${v.id}`).rejects.toThrow();
  });
});

describe('谁能处理（GP4）', () => {
  it('前厅部负责人、总经办、老值班经理能；男宾部负责人、收银员不能，收银台「取消超时提醒」与旧接口写处理结果一样', async () => {
    const v = await enterAgo(26);
    const seen = { hours: 24 };
    const id = await incident(v.id, { kind: 'report', note: '权限用例' });
    for (const who of [ctx.clerk, male]) {
      expect((await handle(v.id, { seen }, randomUUID(), who)).status).toBe(403);
      expect((await api(ctx.app, who, 'POST', `/api/frontdesk/visits/${v.id}/overtime-dismiss`, { clientKey: randomUUID(), hours: 24, reason: '不该能消' })).status).toBe(403);
      expect((await api(ctx.app, who, 'POST', `/api/frontdesk/incidents/${id}/resolve`, { note: '不该能消' })).status).toBe(403);
      expect((await api(ctx.app, who, 'GET', `/api/frontdesk/guest-handled?date=${today}`)).status).toBe(200);
    }
    const ceo = await hire('gmo_one', 'gmo');
    expect((await handle(v.id, { seen: { ...seen, incidentIds: [id] } }, randomUUID(), ceo.cookie)).status).toBe(200);
    // 收银台「取消超时提醒」照旧能用，也列在「已处理」里
    const w = await enterAgo(26);
    expect((await api(ctx.app, lead, 'POST', `/api/frontdesk/visits/${w.id}/overtime-dismiss`, { clientKey: randomUUID(), hours: 24, reason: '客人续住' })).status).toBe(200);
    expect((await guestRows()).filter((r) => r.tagCode === w.tagCode)).toMatchObject([{ reasons: ['满 24 小时，第 2 张浴票'], note: '客人续住' }]);
  });

  it('找回、解锁：前厅部负责人能，要写原因；收银员、男宾部负责人不能；「已处理」写着当时为什么锁、谁找回的', async () => {
    const v = await enter();
    await payInCash(ctx, [v.id]);
    const id = tagIds.get(v.tagCode)!;
    const n = (await boardOf()).stats.toRecover!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/tags/${id}/lock`, { reason: '客人带走了', kind: 'unreturned' })).status).toBe(200);
    expect((await boardOf()).stats.toRecover).toBe(n + 1);
    const unlock = (who: string, body: unknown = { reason: '客人送回来了' }) => api(ctx.app, who, 'POST', `/api/frontdesk/tags/${id}/unlock`, body);
    for (const who of [ctx.clerk, male]) expect((await unlock(who)).status).toBe(403);
    expect((await unlock(lead, {})).status).toBe(400);
    expect((await unlock(lead)).status).toBe(200);
    expect((await boardOf()).stats.toRecover).toBe(n);
    // 手动锁的不算进数字，解锁写成「解锁」
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/tags/${id}/lock`, { reason: '柜锁故障' })).status).toBe(200);
    expect((await boardOf()).stats.toRecover).toBe(n);
    expect((await unlock(ctx.owner, { reason: '修好了' })).status).toBe(200);
    expect((await tagRows()).filter((r) => r.tagCode === v.tagCode)).toMatchObject([
      { recovered: false, lockReason: '柜锁故障', reason: '修好了' },
      { recovered: true, lockReason: '客人带走了', reason: '客人送回来了', byName: 'front_lead' },
    ]);
  });
});

describe('未结离店、上报（GP5、GP6）', () => {
  it('未结离店结账自动消、记一条；这位会员下次发牌不再拦；上报不动，离店以后还在清单里、能处理', async () => {
    const m = await createMember(ctx, '待处理会员');
    const v = await enter(m.id);
    await charge(v.id, 1);
    await incident(v.id, { kind: 'unsettled', amount: 100_000, note: '同行说回头来结' });
    const report = await incident(v.id, { kind: 'report', note: '走的时候摔了一跤' });
    expect((await pendingOf(v.id))!.reasons).toMatchObject([
      { kind: 'unsettled', text: '未结离店 ¥1,000.00', note: { text: '同行说回头来结', by: '测试店员' } },
      { kind: 'report', note: { text: '走的时候摔了一跤' } },
    ]);
    // 不处理不拦结账
    await payInCash(ctx, [v.id]);
    const left = (await pendingOf(v.id))!;
    expect(left).toMatchObject({ tagCode: v.tagCode, guest: '待处理会员', tag: null, reasons: [{ kind: 'report', incidentId: report }] });
    expect(left.leftAt).not.toBeNull();
    expect((await guestRows()).filter((r) => r.tagCode === v.tagCode)).toMatchObject([{ auto: true, note: AUTO_SETTLED_NOTE, reasons: ['未结离店 ¥1,000.00：同行说回头来结'] }]);
    // 自动消掉的不进日报
    expect((await cashierSensitiveAnomalies(ctx.sql, today)).filter((a) => JSON.stringify(a).includes(v.tagCode) && a.kind === 'guest_handled')).toEqual([]);
    expect((await checkinTag(ctx, nextTag(), { memberId: m.id })).id).toBeGreaterThan(0);
    await handleSeen(v.id, '送客人去看过，没事');
    expect(await pendingOf(v.id)).toBeUndefined();
    await frontdeskChecksOk(ctx);
  });

  it('免单平掉的不算钱收齐：未结离店不自动消，会员下次发牌要授权；前厅部负责人处理以后放行', async () => {
    const m = await createMember(ctx, '跑单会员');
    const v = await enter(m.id);
    await charge(v.id, 1);
    await incident(v.id, { kind: 'unsettled', amount: 100_000, note: '没结账就走了' });
    const amount = (await checkoutPreview(ctx, [v.id])).totalAmount;
    const g = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', {
      username: 'owner',
      password: PASSWORD,
      purpose: 'checkout_discount',
      scope: { visitIds: [v.id], amount, reason: '客人跑单，先平账' },
    });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const paid = await postCheckout(ctx, [v.id], amount, [{ method: 'discount', amount, grantId: g.body.grantId }]);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(await pendingOf(v.id)).toMatchObject({ tag: null, reasons: [{ kind: 'unsettled' }] });
    const again = () => api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: nextTag(), zone: 'male', memberId: m.id }] });
    expect(code(await again())).toBe('CHECKIN_RISK_AUTH_REQUIRED');
    await handleSeen(v.id, '客人补交了');
    expect((await again()).status).toBe(201);
  });

  it('上报通知前厅部负责人（不通知别的部门、不通知自己），点进去就是「客人待处理」里的这一位', async () => {
    const v = await enter();
    await incident(v.id, { kind: 'report', note: '客人在大厅吵架' });
    const sent = await ctx.sql<{ staffId: number; link: string; body: string }[]>`SELECT staff_id, link, body FROM oa_notifications WHERE link LIKE ${`%v=${v.id}&%`}`;
    expect(sent.map((s) => Number(s.staffId))).toContain(leadId);
    expect(sent.map((s) => Number(s.staffId))).not.toContain(ctx.ownerId);
    expect(sent.map((s) => Number(s.staffId))).not.toContain(ctx.clerkId);
    expect(sent[0]!.link).toBe(`/crm/frontdesk?v=${v.id}&resume=guest_handled`);
    expect(sent[0]!.body).toContain('客人在大厅吵架');
    // 负责人自己上报的不通知自己
    const w = await enter();
    const r = await api(ctx.app, lead, 'POST', `/api/frontdesk/visits/${w.id}/incidents`, { clientKey: randomUUID(), kind: 'report', note: '负责人自己记的' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await ctx.sql<{ staffId: number }[]>`SELECT staff_id FROM oa_notifications WHERE link LIKE ${`%v=${w.id}&%`}`).map((s) => Number(s.staffId))).not.toContain(leadId);
  });
});
