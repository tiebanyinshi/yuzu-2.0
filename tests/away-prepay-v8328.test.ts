// 8.3.28 收银台「预付当前消费」与不限时外出（店主 2026-12-03《发卡台与收银台优化 PRD》I05、D1；docs/CASHIER_V8326.md 第 9 节）：
//   · 建议金额（prepay-quote）照结账核对的口径：已挂 − 单项打折 + 门票 + 房费 − 已押着的；
//   · 预付记成手牌押金，种类「预付当前消费」，可写谁付的；一笔的上限在后台「收银台」设（不超过 ¥100,000）；
//   · 锁牌外出可以不限时（只能人工解锁或结账时解锁，到点扫描不碰），此刻应收为 ¥0 的可以不收钱只锁牌（服务端核对）；
//   · 不限时外出满 4 / 20 / 24 小时各记一条「外出逾期」异常待办、推给值班经理，同一级只记一次。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import type { PrepayQuote } from '../src/shared/tag-deposit';
import { sweepAwayLocks, sweepAwayOverdue } from '../src/server/modules/frontdesk/away-lock';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;
let itemId = 0;
const HOUR = 3_600_000;

const enter = async () => {
  tagNo += 1;
  const tagCode = `P${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0] as { id: number; tagCode: string };
};
const post = (visitId: number) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 8800 });
const quote = async (visitId: number) => {
  const r = await api<PrepayQuote>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/prepay-quote`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const prepay = (visitId: number, body: Record<string, unknown>, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/deposits`, {
    clientKey: key,
    method: 'cash',
    reason: '预付当前消费',
    ref: '',
    kind: 'current_bill_prepay',
    ...body,
  });
const lock = (visitId: number, body: Record<string, unknown>, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/away-lock`, { clientKey: key, minutes: null, ...body });
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const deps = () => ({ sql: ctx.sql, config: ctx.config });
const boardVisit = async (tagCode: string) => {
  const b = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/board')).body as { tags: BoardTag[] };
  return b.tags.find((t) => t.code === tagCode)!.visit!;
};
const checks = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '椰子水', category: '饮品', price: 8800 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '椰子水').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => {
  await ctx?.close();
});

describe('预付当前消费', () => {
  it('建议金额照结账核对的口径；收了以后再取是 0；记成「预付当前消费」，写谁付的，操作记录里看得到', async () => {
    const v = await enter();
    expect((await post(v.id)).status).toBe(200);
    const q = await quote(v.id);
    expect(q).toMatchObject({ visitId: v.id, tagCode: v.tagCode, billTotalCents: 8800, lineDiscountCents: 0, heldPrepayCents: 0 });
    expect(q.currentDueCents).toBe(q.billTotalCents - q.lineDiscountCents + q.ticketCents + q.roomFeeCents);

    const key = randomUUID();
    const r = await prepay(v.id, { amount: q.currentDueCents, payerNote: '由 P009 代付' }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 原样重提：只收一笔
    expect((await prepay(v.id, { amount: q.currentDueCents, payerNote: '由 P009 代付' }, key)).status).toBe(200);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM tag_deposits WHERE visit_id = ${v.id}`)[0]!.n).toBe(1);
    const d = r.body.deposits!.find((x) => x.status === 'held')!;
    expect(d).toMatchObject({ kind: 'current_bill_prepay', payerNote: '由 P009 代付', reason: '预付当前消费', amount: q.currentDueCents });
    const again = await quote(v.id);
    expect(again.heldPrepayCents).toBe(q.currentDueCents);
    expect(again.currentDueCents).toBe(0);
    const texts = (r.body.history ?? []).map((h) => h.text).join('\n');
    expect(texts).toContain('预付当前消费');
    expect(texts).toContain('由 P009 代付');
    // 押金只追加：种类、付款人不能改
    await expect(ctx.sql`UPDATE tag_deposits SET kind = 'deposit' WHERE id = ${d.id}`).rejects.toThrow();
    await expect(ctx.sql`UPDATE tag_deposits SET payer_note = '改' WHERE id = ${d.id}`).rejects.toThrow();
    // 数据库也兜底：种类只能是那三种
    await expect(ctx.sql`UPDATE tag_deposits SET kind = 'x' WHERE id = ${d.id}`).rejects.toThrow();
  });

  it('一笔的上限照后台「收银台」设的（不超过 ¥100,000）；超了不收', async () => {
    const v = await enter();
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { tagDepositMaxCents: 50000 })).status).toBe(200);
    try {
      expect(code(await prepay(v.id, { amount: 60000 }))).toBe('DEPOSIT_TOO_LARGE');
      expect((await prepay(v.id, { amount: 50000 })).status).toBe(200);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { tagDepositMaxCents: 10_000_000 })).status).toBe(200);
    }
    // 后台填的上限也不能超过 ¥100,000
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { tagDepositMaxCents: 10_000_001 })).status).toBe(400);
    // 原来 ¥10,000 的上限放宽了
    const big = await enter();
    expect((await prepay(big.id, { amount: 2_000_000 })).status).toBe(200);
  });
});

describe('不限时外出', () => {
  it('预付当前消费以后不限时锁牌：到点扫描不解锁；锁着不能挂账；手牌板标着；同一编号只锁一次', async () => {
    const v = await enter();
    expect((await post(v.id)).status).toBe(200);
    const q = await quote(v.id);
    const key = randomUUID();
    const r = await lock(v.id, { deposit: { amount: q.currentDueCents, method: 'cash', kind: 'current_bill_prepay' } }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.awayLock).toMatchObject({ lockUntil: null, reason: '预付当前消费', deposit: { amount: q.currentDueCents, method: 'cash' } });
    expect((await lock(v.id, { deposit: { amount: q.currentDueCents, method: 'cash', kind: 'current_bill_prepay' } }, key)).status).toBe(200);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM visit_tag_locks WHERE visit_id = ${v.id}`)[0]!.n).toBe(1);
    const held = r.body.deposits!.filter((d) => d.status === 'held');
    expect(held.map((d) => [d.kind, d.amount])).toEqual([['current_bill_prepay', q.currentDueCents]]);

    const charge = await post(v.id);
    expect(code(charge)).toBe('TAG_AWAY_LOCKED');
    expect(JSON.stringify(charge.body)).toContain('不限时');
    expect(await boardVisit(v.tagCode)).toMatchObject({ awayLocked: true, awayLockUntil: null });
    // 到点扫描永远不碰不限时的
    expect(await sweepAwayLocks(deps(), new Date(Date.now() + 30 * HOUR))).toBe(0);
    expect((await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v.id}`)).body.awayLock).not.toBeNull();
    // 限时的照旧最多 4 小时（数据库兜底），不限时的可以为空
    await expect(ctx.sql`UPDATE visit_tag_locks SET lock_until = locked_at + interval '5 hours' WHERE visit_id = ${v.id}`).rejects.toThrow();
    // 客人回来解锁
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await post(v.id)).status).toBe(200);
    await checks();
  });

  it('有应收的不收钱不锁（PREPAY_REQUIRED），什么都不记；预付收齐、此刻应收为 ¥0 的可以只锁牌不收钱', async () => {
    const owing = await enter();
    expect((await post(owing.id)).status).toBe(200);
    expect(code(await lock(owing.id, { deposit: null }))).toBe('PREPAY_REQUIRED');
    expect((await ctx.sql`SELECT 1 FROM visit_tag_locks WHERE visit_id = ${owing.id}`).length).toBe(0);
    // 收齐了以后可以只锁牌不再收
    const due = (await quote(owing.id)).currentDueCents;
    expect((await prepay(owing.id, { amount: due })).status).toBe(200);
    const r = await lock(owing.id, { deposit: null, minutes: 60 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.awayLock).toMatchObject({ deposit: null, reason: '外出锁牌（当前消费 ¥0，未收预付）' });
    expect(r.body.awayLock!.lockUntil).not.toBeNull();
    // 限时的照旧到点解锁（没收预付的也能解）
    expect(await sweepAwayLocks(deps(), new Date(Date.now() + 61 * 60_000))).toBe(1);
    await checks();
  });

  it('只锁牌不收钱：编号先查回（后来有了应收，原样重提照样拿到原来的结果）；应收在锁住来访以后重算（Codex 审查 a0def7b 两处 P1）', async () => {
    const v = await enter();
    expect((await post(v.id)).status).toBe(200);
    expect((await prepay(v.id, { amount: (await quote(v.id)).currentDueCents })).status).toBe(200);
    const key = randomUUID();
    expect((await lock(v.id, { deposit: null, minutes: 60 }, key)).status).toBe(200);
    // 客人回来解锁、又挂了一笔：此刻有应收了；没收到结果的那一次原样重提，拿到的是原来的结果，不是 PREPAY_REQUIRED
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await post(v.id)).status).toBe(200);
    const again = await lock(v.id, { deposit: null, minutes: 60 }, key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((await ctx.sql`SELECT 1 FROM visit_tag_locks WHERE visit_id = ${v.id}`).length).toBe(1);

    // 页面核对时应收为 ¥0；锁的请求等来访锁期间门票变贵了（已挂明细没变）：锁住来访以后重算，拒绝
    const w = await enter();
    expect((await post(w.id)).status).toBe(200);
    expect((await prepay(w.id, { amount: (await quote(w.id)).currentDueCents })).status).toBe(200);
    expect((await quote(w.id)).currentDueCents).toBe(0);
    let pending: ReturnType<typeof lock> | null = null;
    await ctx.sql.begin(async (tx) => {
      await tx`SELECT id FROM visits WHERE id = ${w.id} FOR UPDATE`;
      pending = lock(w.id, { deposit: null, minutes: 60 });
      await new Promise((r) => setTimeout(r, 400));
      await tx`UPDATE visits SET ticket_price_12h = ticket_price_12h + 10000, ticket_price_24h = ticket_price_24h + 10000 WHERE id = ${w.id}`;
    });
    expect(code(await pending!)).toBe('PREPAY_REQUIRED');
    expect((await ctx.sql`SELECT 1 FROM visit_tag_locks WHERE visit_id = ${w.id}`).length).toBe(0);
  });

  it('满 4 / 20 / 24 小时各记一条「外出逾期」、推给值班经理；同一级只记一次；待办只算最高一级；结账以后不再记', async () => {
    const v = await enter();
    expect((await post(v.id)).status).toBe(200);
    const due = (await quote(v.id)).currentDueCents;
    expect((await lock(v.id, { deposit: { amount: due, method: 'cash', kind: 'current_bill_prepay' } })).status).toBe(200);
    const t0 = Date.now();
    const incidents = () =>
      ctx.sql<{ awayHours: number; kind: string; note: string }[]>`SELECT away_hours, kind, note FROM visit_incidents WHERE visit_id = ${v.id} AND kind = 'away_overdue' ORDER BY away_hours`;

    expect(await sweepAwayOverdue(deps(), new Date(t0 + 3.9 * HOUR))).toBe(0);
    expect(await sweepAwayOverdue(deps(), new Date(t0 + 4 * HOUR + 60_000))).toBe(1);
    expect(await sweepAwayOverdue(deps(), new Date(t0 + 5 * HOUR))).toBe(0);
    expect((await incidents()).map((i) => i.awayHours)).toEqual([4]);
    expect((await boardVisit(v.tagCode)).openTodos).toBe(1);

    expect(await sweepAwayOverdue(deps(), new Date(t0 + 20 * HOUR + 60_000))).toBe(1);
    expect(await sweepAwayOverdue(deps(), new Date(t0 + 24 * HOUR + 60_000))).toBe(1);
    expect(await sweepAwayOverdue(deps(), new Date(t0 + 30 * HOUR))).toBe(0);
    const rows = await incidents();
    expect(rows.map((i) => i.awayHours)).toEqual([4, 20, 24]);
    expect(rows[2]!.note).toContain('人工核销结账');
    // 待办只算最高一级（同一把锁）
    expect((await boardVisit(v.tagCode)).openTodos).toBe(1);
    const notes = await ctx.sql<{ title: string }[]>`SELECT title FROM oa_notifications WHERE ref_type = 'visit_away_overdue' AND title LIKE ${`%${v.tagCode}%`} ORDER BY id`;
    expect(notes.length).toBeGreaterThanOrEqual(3);
    expect(notes.some((n) => n.title.startsWith('【要核销】'))).toBe(true);
    // 数据库兜底：同一把锁同一级只有一条
    await expect(
      ctx.sql`INSERT INTO visit_incidents (visit_id, kind, note, away_lock_id, away_hours, business_date, created_by)
              SELECT ${v.id}, 'away_overdue', '重复', away_lock_id, 4, business_date, created_by FROM visit_incidents WHERE visit_id = ${v.id} AND away_hours = 4`,
    ).rejects.toThrow();
  });

  it('停机后跨了几级的只记到了的最高一级', async () => {
    const v = await enter();
    expect((await lock(v.id, { deposit: { amount: 100, method: 'cash', kind: 'current_bill_prepay' } })).status).toBe(200);
    expect(await sweepAwayOverdue(deps(), new Date(Date.now() + 21 * HOUR))).toBe(1);
    const rows = await ctx.sql<{ awayHours: number }[]>`SELECT away_hours FROM visit_incidents WHERE visit_id = ${v.id} AND kind = 'away_overdue'`;
    expect(rows.map((r) => r.awayHours)).toEqual([20]);
  });
});
