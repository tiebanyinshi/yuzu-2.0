// 收银台改版 ⑤b（店主 2026-12-07 CX30–CX37，docs/CASHIER_REVAMP.md 第 11 节）：外出在收银台、超时提醒按浴票。
//   · CX32 几个人一起外出：一个操作编号、一个事务，要么都锁上要么都没锁；预付按张各记一笔；不能用储值；
//   · CX35 锁的时候填手牌放在哪（keep_at），只追加；外出清单里显示；
//   · CX31 外出清单接口：本店此刻锁着的外出；
//   · CX34 限时外出到点不自动解锁，通知值班经理（有前台更正或授权打折权限的）一次；
//   · CX37 超时提醒按浴票（满 24、48……小时），值班经理（前台更正）能取消本次提醒（写原因、留记录、进日报），下一张浴票开始时照旧提醒；
//   · CX30 发卡台的「外出 / 返回」改成去收银台（只剩升级前只标了外出的那几位在发卡台点返回）；
//   · CX33、CX36 核对：外出不收预付进日报；锁牌外出照常计时。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AwayList } from '../src/shared/away-lock';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { overstayOf } from '../src/shared/frontdesk-risk';
import { overtimeReminderLevel } from '../src/shared/frontdesk-v8117';
import type { PrepayQuote } from '../src/shared/tag-deposit';
import { sweepAwayLocks } from '../src/server/modules/frontdesk/away-lock';
import { sweepOvertimeReminders } from '../src/server/modules/frontdesk/overtime';
import { cashierSensitiveAnomalies } from '../src/server/modules/settlement-sensitive';
import { createStaff } from '../src/server/modules/staff';
import { awayDeskLink, issueDeskAwayAct } from '../src/client/features/frontline/cashierDeskAway';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const HOUR = 3_600_000;
let ctx: TestContext;
let duty: string;
let dutyId = 0;
let tagNo = 0;
let itemId = 0;

const nextTag = () => {
  tagNo += 1;
  return `W${String(tagNo).padStart(3, '0')}`;
};
const enter = async () => {
  const tagCode = nextTag();
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0] as { id: number; tagCode: string };
};
/** 按纸质单补录一位 hours 小时前进店的客人（店主能补录）：在店已经满了这么久 */
const enterAgo = async (hours: number) => {
  const tagCode = nextTag();
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: [{ tagCode, zone: 'male' }],
    backfill: { slipNo: `CX37-${tagNo}`, at: new Date(Date.now() - hours * HOUR).toISOString() },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0] as { id: number; tagCode: string };
};
const post = (visitId: number) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 8800 });
const quote = async (visitId: number) => (await api<PrepayQuote>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/prepay-quote`)).body;
const visitOf = async (visitId: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body;
const batch = (body: Record<string, unknown>, key = randomUUID(), who = ctx.clerk) =>
  api<VisitDetail>(ctx.app, who, 'POST', '/api/frontdesk/away-locks/batch', { clientKey: key, minutes: null, keepAt: '前台抽屉 3', method: 'cash', ref: '', ...body });
const lock = (visitId: number, body: Record<string, unknown>, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/away-lock`, { clientKey: key, minutes: null, deposit: null, ...body });
const dismiss = (visitId: number, body: Record<string, unknown>, key = randomUUID(), who = duty) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/visits/${visitId}/overtime-dismiss`, { clientKey: key, ...body });
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const deps = () => ({ sql: ctx.sql, config: ctx.config });
const boardVisit = async (tagCode: string) => {
  const b = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/board')).body as { tags: BoardTag[] };
  return b.tags.find((t) => t.code === tagCode)!.visit!;
};
const deposits = (visitId: number) => ctx.sql<{ amount: number; kind: string; method: string }[]>`SELECT amount, kind, method FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const locks = (visitId: number) =>
  ctx.sql<{ releasedAt: Date | null; releaseKind: string | null; keepAt: string; reason: string; tagDepositId: number | null; dueNotifiedAt: Date | null }[]>`
    SELECT released_at, release_kind, keep_at, reason, tag_deposit_id, due_notified_at FROM visit_tag_locks WHERE visit_id = ${visitId} ORDER BY id`;
const checks = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '椰子水', category: '饮品', price: 8800 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '椰子水').id;
  dutyId = await createStaff(ctx.sql, { username: 'wduty', displayName: '值班小温', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'wduty');
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => {
  await ctx?.close();
});

describe('CX32 几个人一起外出', () => {
  it('一个编号一起锁：各张按自己的应付各记一笔预付、应付为 0 的不记；照常计时；原样重提只锁一次；保管位置、日报（CX33）都在', async () => {
    const a = await enter();
    const b = await enter();
    const c = await enter();
    expect((await post(a.id)).status).toBe(200);
    expect((await post(b.id)).status).toBe(200);
    expect((await post(b.id)).status).toBe(200);
    const [qa, qb] = [await quote(a.id), await quote(b.id)];
    expect(qb.currentDueCents).toBeGreaterThan(qa.currentDueCents);
    const ticketBefore = (await visitOf(a.id)).ticket;
    const key = randomUUID();
    const items = [
      { visitId: b.id, amount: qb.currentDueCents },
      { visitId: a.id, amount: qa.currentDueCents },
      { visitId: c.id, amount: 0 },
    ];
    const r = await batch({ items }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 编号记在 id 最小的那张上
    expect(r.body.id).toBe(Math.min(a.id, b.id, c.id));
    // 原样重提：拿回同一个结果，不再锁、不再收
    const again = await batch({ items }, key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    for (const v of [a, b, c]) expect((await locks(v.id)).length).toBe(1);
    // 滴一张付一张：按张各记一笔「预付当前消费」，应付为 0 的那张没记、照样锁上
    expect((await deposits(a.id)).map((d) => [Number(d.amount), d.kind, d.method])).toEqual([[qa.currentDueCents, 'current_bill_prepay', 'cash']]);
    expect((await deposits(b.id)).map((d) => [Number(d.amount), d.kind, d.method])).toEqual([[qb.currentDueCents, 'current_bill_prepay', 'cash']]);
    expect(await deposits(c.id)).toEqual([]);
    expect((await locks(c.id))[0]).toMatchObject({ reason: '外出锁牌（未收预付）', tagDepositId: null, keepAt: '前台抽屉 3' });
    for (const v of [a, b]) expect((await visitOf(v.id)).awayLock).toMatchObject({ lockUntil: null, keepAt: '前台抽屉 3', reason: '预付当前消费' });
    // 锁着不能挂账；手牌板标着外出
    expect(code(await post(a.id))).toBe('TAG_AWAY_LOCKED');
    expect(await boardVisit(c.tagCode)).toMatchObject({ awayLocked: true });
    expect((await visitOf(c.id)).awaySince).not.toBeNull();
    // CX36 外出期间照常计时：入场时刻、门票的计价不因锁牌改变
    const ticketAfter = (await visitOf(a.id)).ticket;
    expect(ticketAfter?.segments).toBe(ticketBefore?.segments);
    expect(ticketAfter?.nextJumpAt).toBe(ticketBefore?.nextJumpAt);
    // 每张一条审计（与单张锁牌外出同一个样子），写着一起锁的几张
    const audits = await ctx.sql<{ targetId: string; detail: { batch: string[]; deposit: unknown; keepAt: string }; businessDate: string }[]>`
      SELECT target_id, detail, business_date::text AS business_date FROM audit_logs WHERE action = 'tag_away_locked' AND target_id IN ${ctx.sql([String(a.id), String(b.id), String(c.id)])}`;
    expect(audits).toHaveLength(3);
    expect(audits.every((x) => x.detail.batch.length === 3 && x.detail.keepAt === '前台抽屉 3')).toBe(true);
    // CX33：外出不收预付的那张进日报「外出没收预付」
    const report = await cashierSensitiveAnomalies(ctx.sql, audits[0]!.businessDate);
    const noPrepay = report.filter((x) => x.kind === 'away_no_prepay').map((x) => x.description);
    expect(noPrepay.some((d) => d.includes(c.tagCode))).toBe(true);
    expect(noPrepay.some((d) => d.includes(a.tagCode))).toBe(false);
    await checks();
  });

  it('要么都锁上要么都没锁：有一张已经锁着、有一张超过上限，整笔拒绝，别的几张没锁、没收钱', async () => {
    const free = await enter();
    const held = await enter();
    expect((await post(free.id)).status).toBe(200);
    expect((await lock(held.id, {})).status).toBe(200);
    const r = await batch({
      items: [
        { visitId: free.id, amount: 8800 },
        { visitId: held.id, amount: 0 },
      ],
    });
    expect(code(r)).toBe('TAG_AWAY_LOCKED');
    expect(JSON.stringify(r.body)).toContain(held.tagCode);
    expect(await locks(free.id)).toEqual([]);
    expect(await deposits(free.id)).toEqual([]);
    expect((await visitOf(free.id)).awaySince).toBeNull();

    // 第二张超过门店设的一笔上限：第一张的预付、锁牌一起回滚
    const other = await enter();
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { tagDepositMaxCents: 5000 })).status).toBe(200);
    try {
      const big = await batch({
        items: [
          { visitId: free.id, amount: 100 },
          { visitId: other.id, amount: 8800 },
        ],
      });
      expect(code(big)).toBe('DEPOSIT_TOO_LARGE');
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { tagDepositMaxCents: 10_000_000 })).status).toBe(200);
    }
    for (const v of [free, other]) {
      expect(await locks(v.id)).toEqual([]);
      expect(await deposits(v.id)).toEqual([]);
    }
    // 几张一起收不能用储值；没选方式就不能记钱；同一张不能滴两次；至少两张
    expect(
      (
        await batch({
          method: 'wallet',
          items: [
            { visitId: free.id, amount: 100 },
            { visitId: other.id, amount: 100 },
          ],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await batch({
          method: null,
          items: [
            { visitId: free.id, amount: 100 },
            { visitId: other.id, amount: 0 },
          ],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await batch({
          items: [
            { visitId: free.id, amount: 100 },
            { visitId: free.id, amount: 100 },
          ],
        })
      ).status,
    ).toBe(400);
    expect((await batch({ items: [{ visitId: free.id, amount: 100 }] })).status).toBe(400);
    // 都不收：method 为 null
    const none = await batch({
      method: null,
      minutes: 60,
      items: [
        { visitId: free.id, amount: 0 },
        { visitId: other.id, amount: 0 },
      ],
    });
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    for (const v of [free, other]) expect((await locks(v.id))[0]).toMatchObject({ releasedAt: null, tagDepositId: null });
    await checks();
  });
});

describe('CX35 保管位置、CX31 外出清单', () => {
  it('锁的时候填放在哪；只追加改不了；不带的（升级前的页面）记空；太长的拒绝', async () => {
    const v = await enter();
    expect((await lock(v.id, { keepAt: '前台'.repeat(17) })).status).toBe(400);
    const r = await lock(v.id, { keepAt: ' 前台 2 号格 ', minutes: 60 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.awayLock).toMatchObject({ keepAt: '前台 2 号格' });
    await expect(ctx.sql`UPDATE visit_tag_locks SET keep_at = '别处' WHERE visit_id = ${v.id}`).rejects.toThrow();
    const old = await enter();
    const legacy = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${old.id}/away-lock`, { clientKey: randomUUID(), minutes: null, deposit: null });
    expect(legacy.status, JSON.stringify(legacy.body)).toBe(200);
    expect(legacy.body.awayLock).toMatchObject({ keepAt: '' });
  });

  it('外出清单：本店此刻锁着的，先锁的在前；牌号、客人、开始、锁到几点、预付、保管位置、经办人；解锁了的不列；要登录', async () => {
    const v = await enter();
    expect((await post(v.id)).status).toBe(200);
    expect((await lock(v.id, { minutes: 90, keepAt: '前台抽屉 5', deposit: { amount: 8800, method: 'cash', kind: 'current_bill_prepay' } })).status).toBe(200);
    const r = await api<AwayList>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/away-locks');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const row = r.body.items.find((x) => x.visitId === v.id)!;
    expect(row).toMatchObject({ tagCode: v.tagCode, keepAt: '前台抽屉 5', lockedByName: '测试店员', deposit: { amount: 8800, method: 'cash' }, dueNotifiedAt: null, overtimeDismissedHours: 0 });
    expect(row.guest).toBeTruthy();
    expect(new Date(row.lockUntil!).getTime() - new Date(row.lockedAt).getTime()).toBe(90 * 60_000);
    const at = r.body.items.map((x) => x.lockedAt);
    expect([...at].sort()).toEqual(at);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await api<AwayList>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/away-locks')).body.items.some((x) => x.visitId === v.id)).toBe(false);
    expect((await api(ctx.app, null, 'GET', '/api/frontdesk/away-locks')).status).toBe(401);
  });
});

describe('CX34 限时外出到点：不自动解锁，通知值班经理一次', () => {
  it('到点前不动；到点通知有前台更正 / 授权打折权限的人（店员没有）；牌照旧锁着、照旧不能挂账；再扫不重复；客人回来照常解锁', async () => {
    const v = await enter();
    expect((await post(v.id)).status).toBe(200);
    const r = await lock(v.id, { minutes: 30, keepAt: '前台' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const lockId = r.body.awayLock!.id;
    expect(await sweepAwayLocks(deps(), new Date(Date.now() + 10 * 60_000))).toBe(0);
    expect(await sweepAwayLocks(deps(), new Date(Date.now() + 31 * 60_000))).toBeGreaterThanOrEqual(1);
    const [l] = await locks(v.id);
    expect(l).toMatchObject({ releasedAt: null, releaseKind: null });
    expect(l!.dueNotifiedAt).not.toBeNull();
    expect((await visitOf(v.id)).awayLock).not.toBeNull();
    const notes = await ctx.sql<{ staffId: number; title: string; body: string }[]>`
      SELECT staff_id, title, body FROM oa_notifications WHERE ref_type = 'visit_tag_lock' AND ref_id = ${lockId}`;
    const to = notes.map((n) => Number(n.staffId));
    expect(to).toContain(dutyId);
    expect(to).toContain(ctx.ownerId);
    expect(to).not.toContain(ctx.clerkId);
    expect(notes[0]!.title).toContain(v.tagCode);
    expect(notes[0]!.body).toContain('不自动解锁');
    // 再扫一次不重复通知（别的用例留下的限时外出这时也到点了，所以只看这一把）
    await sweepAwayLocks(deps(), new Date(Date.now() + 2 * HOUR));
    expect((await ctx.sql`SELECT 1 FROM oa_notifications WHERE ref_type = 'visit_tag_lock' AND ref_id = ${lockId}`).length).toBe(notes.length);
    expect((await locks(v.id))[0]!.dueNotifiedAt).toEqual(l!.dueNotifiedAt);
    const audits = await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'tag_away_due' AND target_id = ${String(v.id)}`;
    expect(audits.length).toBe(1);
    // 数据库兜底：通知时刻只能填一次
    await expect(ctx.sql`UPDATE visit_tag_locks SET due_notified_at = now() WHERE id = ${lockId}`).rejects.toThrow();
    // 锁着照旧不能挂账（到点不解锁）
    expect(code(await post(v.id))).toBe('TAG_AWAY_LOCKED');
    // 外出清单里写着通知过了
    expect((await api<AwayList>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/away-locks')).body.items.find((x) => x.visitId === v.id)?.dueNotifiedAt).not.toBeNull();
    // 客人回来照常解锁
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await locks(v.id))[0]).toMatchObject({ releaseKind: 'return' });
    // 不限时的到点扫描不碰
    const open = await enter();
    expect((await lock(open.id, {})).status).toBe(200);
    expect(await sweepAwayLocks(deps(), new Date(Date.now() + 30 * HOUR))).toBe(0);
    expect((await locks(open.id))[0]).toMatchObject({ releasedAt: null, dueNotifiedAt: null });
    await checks();
  });
});

describe('CX37 超时提醒按浴票', () => {
  it('满 24、48……小时各提醒一次（取代 12 / 24 / 72 小时三档）；取消了的那一张不再标红、下一张照旧', () => {
    expect(overtimeReminderLevel(24 * 60 - 1)).toBeNull();
    expect(overtimeReminderLevel(24 * 60)).toBe(24);
    expect(overtimeReminderLevel(47 * 60)).toBe(24);
    expect(overtimeReminderLevel(100 * 60)).toBe(96);
    expect(overstayOf(13 * 60)).toBeNull();
    expect(overstayOf(25 * 60)).toEqual({ hours: 24, ticketNo: 2, label: '第 2 张浴票', dismissed: false });
    expect(overstayOf(25 * 60, 24)).toMatchObject({ dismissed: true });
    expect(overstayOf(49 * 60, 24)).toEqual({ hours: 48, ticketNo: 3, label: '第 3 张浴票', dismissed: false });
  });

  it('值班经理取消本次提醒：要前台更正、要原因、只能取消此刻这一张；写处理结果、留记录、进日报；下一张浴票开始时照旧提醒', async () => {
    const v = await enterAgo(25);
    expect(await sweepOvertimeReminders(deps(), new Date())).toBeGreaterThanOrEqual(1);
    const [inc] = await ctx.sql<{ id: number; note: string }[]>`SELECT id, note FROM visit_incidents WHERE visit_id = ${v.id} AND kind = 'overtime' AND overtime_hours = 24`;
    expect(inc!.note).toContain('第 2 张浴票');
    expect(await boardVisit(v.tagCode)).toMatchObject({ openTodos: 1, overtimeDismissedHours: 0 });
    // 店员没有前台更正
    expect((await dismiss(v.id, { hours: 24, reason: '客人已续住' }, randomUUID(), ctx.clerk)).status).toBe(403);
    // 要原因；只能取消此刻这一张
    expect((await dismiss(v.id, { hours: 24, reason: '' })).status).toBe(400);
    expect((await dismiss(v.id, { hours: 30, reason: '客人已续住' })).status).toBe(400);
    expect(code(await dismiss(v.id, { hours: 48, reason: '客人已续住' }))).toBe('OVERTIME_CHANGED');
    const key = randomUUID();
    const r = await dismiss(v.id, { hours: 24, reason: '客人已续住，明早结' }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.overtimeDismissedHours).toBe(24);
    // 原样重提只记一次；同一张再取消拒绝
    expect((await dismiss(v.id, { hours: 24, reason: '客人已续住，明早结' }, key)).status).toBe(200);
    expect((await ctx.sql`SELECT 1 FROM visit_overtime_dismissals WHERE visit_id = ${v.id}`).length).toBe(1);
    expect(code(await dismiss(v.id, { hours: 24, reason: '再取消一次' }))).toBe('OVERTIME_DISMISSED');
    // 那一条超时提醒写上处理结果，不再算待办；手牌板这一张不再标红
    const [ev] = await ctx.sql<{ note: string; operatorId: number }[]>`SELECT note, operator_id FROM visit_incident_events WHERE incident_id = ${inc!.id} AND action = 'resolve'`;
    expect(ev).toMatchObject({ note: '取消本次提醒：客人已续住，明早结', operatorId: dutyId });
    const bv = await boardVisit(v.tagCode);
    expect(bv).toMatchObject({ openTodos: 0, overtimeDismissedHours: 24 });
    expect(overstayOf(25 * 60, bv.overtimeDismissedHours)?.dismissed).toBe(true);
    // 只追加
    await expect(ctx.sql`UPDATE visit_overtime_dismissals SET reason = '改' WHERE visit_id = ${v.id}`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM visit_overtime_dismissals WHERE visit_id = ${v.id}`).rejects.toThrow();
    // 进日报「取消超时提醒」（默认列，待确认），写原因与经办人
    const [d] = await ctx.sql<{ date: string }[]>`SELECT business_date::text AS date FROM visit_overtime_dismissals WHERE visit_id = ${v.id}`;
    const report = await cashierSensitiveAnomalies(ctx.sql, d!.date);
    const row = report.find((x) => x.kind === 'overtime_dismiss' && x.docNo === r.body.visitNo)!;
    expect(row).toMatchObject({ amount: null, staffName: '值班小温' });
    expect(row.description).toContain('客人已续住，明早结');
    expect(row.description).toContain('第 2 张浴票');
    // 下一张浴票（满 48 小时）开始：照旧记一条、照旧标红
    expect(await sweepOvertimeReminders(deps(), new Date(Date.now() + 24 * HOUR))).toBeGreaterThanOrEqual(1);
    const hours = await ctx.sql<{ hours: number }[]>`SELECT overtime_hours AS hours FROM visit_incidents WHERE visit_id = ${v.id} AND kind = 'overtime' ORDER BY id`;
    expect(hours.map((h) => h.hours)).toEqual([24, 48]);
    expect(overstayOf(49 * 60, bv.overtimeDismissedHours)?.dismissed).toBe(false);
    await checks();
  });

  it('取消在先、任务还没记到的那一张不再记；确认作废过的编号原请求再到不生效；在店不满 24 小时没有要取消的', async () => {
    const v = await enterAgo(26);
    const r = await dismiss(v.id, { hours: 24, reason: '刚提醒过客人' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await ctx.sql<{ incidentId: number | null }[]>`SELECT incident_id FROM visit_overtime_dismissals WHERE visit_id = ${v.id}`)[0]).toMatchObject({ incidentId: null });
    await sweepOvertimeReminders(deps(), new Date());
    expect((await ctx.sql`SELECT 1 FROM visit_incidents WHERE visit_id = ${v.id} AND kind = 'overtime'`).length).toBe(0);

    const w = await enterAgo(25);
    const key = randomUUID();
    const ab = await api(ctx.app, duty, 'POST', `/api/frontdesk/ops/${key}/abandon`, { type: 'overtime_dismiss' });
    expect(ab.status, JSON.stringify(ab.body)).toBe(200);
    expect(code(await dismiss(w.id, { hours: 24, reason: '客人已续住' }, key))).toBe('OP_ABANDONED');
    expect((await ctx.sql`SELECT 1 FROM visit_overtime_dismissals WHERE visit_id = ${w.id}`).length).toBe(0);

    const fresh = await enter();
    expect(code(await dismiss(fresh.id, { hours: 24, reason: '客人已续住' }))).toBe('OVERTIME_NOT_DUE');
  });
});

describe('CX30 发卡台的外出 / 返回', () => {
  it('外出、返回都去收银台（锁牌外出 / 解锁），打开那张手牌就进那一问；只有升级前只标了外出、没锁牌的在发卡台点返回', () => {
    expect(awayDeskLink(42)).toBe('/crm/cashier?v=42&do=away');
    expect(issueDeskAwayAct({ awaySince: null, awayLock: null })).toBe('cashier');
    expect(issueDeskAwayAct({ awaySince: '2026-12-08T10:00:00Z', awayLock: { id: 1, lockedAt: '', lockUntil: null, reason: '', lockedByName: '', deposit: null, keepAt: '' } })).toBe('cashier');
    expect(issueDeskAwayAct({ awaySince: '2026-12-08T10:00:00Z', awayLock: null })).toBe('legacy_return');
  });
});
