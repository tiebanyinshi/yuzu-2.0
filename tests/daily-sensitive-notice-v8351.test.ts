// 8.3.51 敏感操作日报改成站内通知（店主 2026-12-04 CQ8「只给总经办及以上的人发送提醒，在 WCP 里专门的通知，同时小程序的提醒要能看到」，
// docs/CASHIER_V8326.md 第 35 节，迁移 824 / 825）：
//   · 营业日切换 30 分钟以后，给在职的总裁、总经办成员与店主账号每人发一条「敏感操作日报」（daily_sensitive），内容与日结的敏感操作汇总一致，
//     点开去那一天的日结；部门负责人、店员、停用的、系统账号不收；同一个营业日只发一次（读了以后也不再发）；开关关着、不到半小时不发；
//   · 只给现在还是总裁、总经办、店主的人看：换了岗位以后列表、未读数里都不再有；
//   · 推企业微信群的开关 8.3.51 起默认关，站内通知的开关默认开；
//   · 员工小程序读的是同一个通知接口（铃铛的未读数 breakdown 也算进去）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NotificationPage } from '../src/shared/oa';
import { DEFAULT_TUNABLES } from '../src/shared/tunables';
import type { VisitDetail } from '../src/shared/frontdesk';
import { runDailySensitiveNotice } from '../src/server/modules/daily-sensitive-notice';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let presidentId = 0;
let gmoId = 0;
let leadId = 0;
let gmo = '';
let lead = '';

/** 门店时区（Asia/Shanghai）某天几点 */
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`);
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const notices = () =>
  ctx.sql<{ staffId: number; title: string; body: string; link: string; refId: number }[]>`
    SELECT staff_id, title, body, link, ref_id FROM oa_notifications WHERE kind = 'daily_sensitive' ORDER BY ref_id, staff_id`;
const list = async (cookie: string) => ((await api<NotificationPage>(ctx.app, cookie, 'GET', '/api/oa/notifications?status=all')).body.items ?? []).filter((n) => n.kind === 'daily_sensitive');

beforeAll(async () => {
  ctx = await setup();
  const mk = async (username: string, displayName: string, position: string | null, active = true) => {
    const id = await createStaff(ctx.sql, { username, displayName, role: 'clerk', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`UPDATE staff SET position = ${position}, active = ${active} WHERE id = ${id}`;
    return id;
  };
  presidentId = await mk('pres', '王总裁', 'president');
  gmoId = await mk('gmo1', '赵总经办', 'gmo');
  leadId = await mk('lead1', '钱主管', 'frontdesk.lead');
  await mk('gmo2', '孙停用', 'gmo', false);
  gmo = await login(ctx.app, 'gmo1');
  lead = await login(ctx.app, 'lead1');
  // 一笔单项打折（九折，少收 ¥10.00），进日结「异常与提醒」
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'D', from: 1, to: 3, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '日报果盘', category: '饮品', price: 10000 });
  const itemId = a.body.items.find((i: { name: string }) => i.name === '日报果盘').id as number;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'D001', zone: 'male' }] });
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  const p = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.body.visits[0].id}/charges`, {
    clientKey: randomUUID(),
    lines: [{ itemId, quantity: 1 }],
    expectedTotal: 10000,
  });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  const d = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${p.body.lines[0]!.id}/discount`, { clientKey: randomUUID(), reason: '老客', rate: 90 });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

describe('敏感操作日报（CQ8）', () => {
  it('开关默认：站内通知开、推群关', () => {
    expect(DEFAULT_TUNABLES.dailySensitiveNotice).toBe(true);
    expect(DEFAULT_TUNABLES.wecomDailySensitive).toBe(false);
  });

  it('营业日切换 30 分钟以后发给总裁、总经办、店主，一天只发一次；开关关着、不到半小时不发', async () => {
    const deps = { sql: ctx.sql, config: ctx.config };
    const day = (await ctx.sql<{ d: string }[]>`SELECT business_date::text AS d FROM audit_logs WHERE action = 'frontdesk_line_discount' ORDER BY id DESC LIMIT 1`)[0]!.d;
    const next = nextDay(day);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { dailySensitiveNotice: false })).status).toBe(200);
    expect(await runDailySensitiveNotice(deps, at(next, '07:00'))).toBeNull();
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { dailySensitiveNotice: true })).status).toBe(200);
    // 营业日 6 点切换：次日 06:29 还不发，06:30 发
    expect(await runDailySensitiveNotice(deps, at(next, '06:29'))).toBeNull();
    expect(await notices()).toHaveLength(0);
    const r = await runDailySensitiveNotice(deps, at(next, '06:30'));
    expect(r).toEqual({ date: day, recipients: 3 });
    const rows = await notices();
    expect(rows.map((n) => n.staffId).sort((x, y) => x - y)).toEqual([ctx.ownerId, presidentId, gmoId].sort((x, y) => x - y));
    expect(rows.map((n) => n.staffId)).not.toContain(leadId);
    const [m, dd] = day.slice(5).split('-').map(Number);
    expect(rows[0]).toMatchObject({ title: `敏感操作日报 · ${m}月${dd}日 · 共 1 笔`, link: `/settlement/${day}`, refId: Number(day.replaceAll('-', '')) });
    expect(rows[0]!.body).toContain('单项打折 / 赠送 1 笔，金额 ¥10.00');

    // 读了以后也不再发；同一天再跑什么都不做
    expect((await api(ctx.app, gmo, 'POST', '/api/oa/notifications/read', { all: true })).status).toBe(200);
    expect(await runDailySensitiveNotice(deps, at(next, '06:31'))).toBeNull();
    expect(await runDailySensitiveNotice(deps, at(next, '23:00'))).toBeNull();
    expect(await notices()).toHaveLength(3);

    // 没有敏感操作的那一天照样发一条「没有」
    const later = nextDay(next);
    expect(await runDailySensitiveNotice(deps, at(later, '08:00'))).toMatchObject({ date: next, recipients: 3 });
    const none = (await notices()).filter((n) => n.refId === Number(next.replaceAll('-', '')));
    expect(none).toHaveLength(3);
    expect(none[0]!.title).toContain('共 0 笔');
    expect(none[0]!.body).toContain('没有门票降档、打折');
  });

  it('列表与未读数里看得到（员工小程序读同一个接口）；部门负责人看不到；换了岗位以后看不到', async () => {
    const mine = await list(gmo);
    expect(mine.length).toBe(2);
    expect(mine.every((n) => n.link?.startsWith('/settlement/'))).toBe(true);
    const unread = (await api(ctx.app, gmo, 'GET', '/api/oa/notifications/unread-count?breakdown=1')).body as { unread: number; systemUnread: number };
    expect(unread.systemUnread).toBeGreaterThanOrEqual(1);
    expect(await list(lead)).toHaveLength(0);

    await ctx.sql`UPDATE staff SET position = 'frontdesk.lead' WHERE id = ${gmoId}`;
    expect(await list(gmo)).toHaveLength(0);
    expect(((await api(ctx.app, gmo, 'GET', '/api/oa/notifications/unread-count')).body as { unread: number }).unread).toBe(0);
    await ctx.sql`UPDATE staff SET position = 'gmo' WHERE id = ${gmoId}`;
    expect(await list(gmo)).toHaveLength(2);
  });
});
