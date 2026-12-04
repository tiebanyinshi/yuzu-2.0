// 8.3.33 每日敏感操作汇总（PRD I16「敏感操作日报」，docs/CASHIER_V8326.md 第 19 节）：
//   · 日结「异常与提醒」加单项打折 / 赠送（恢复原价一行记负、改成另一个折扣的那一行记两次之差，一天的合计是净少收的）；
//   · GET /api/reports/sensitive-ops 按类数笔数与金额，与日结同一份（权限同日结）；
//   · 每日推企业微信：营业日切换 30 分钟以后推上一个营业日的，同一天只推一次；开关关着、没配地址、切换不到半小时都不推；发不出去的隔 5 分钟再试。
// 机器人用本机的 HTTP 服务模拟（开发、测试环境认 http 地址）。

import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SensitiveOpsReport } from '../src/shared/sensitive-ops';
import type { VisitDetail } from '../src/shared/frontdesk';
import { runWecomDailySensitive } from '../src/server/modules/wecom';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let server: Server;
let base = '';
const received: { body: { markdown?: { content?: string } } }[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: { errcode: 0, errmsg: 'ok' } };
let itemId = 0;
let tagNo = 0;

/** 门店时区（Asia/Shanghai）某天几点 */
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`);
const pushes = () => ctx.sql<{ periodKey: string; status: string; attempts: number; content: string }[]>`
  SELECT period_key::text AS period_key, status, attempts, content FROM wecom_pushes WHERE kind = 'daily_sensitive' ORDER BY period_key`;

const enter = async () => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `S${String(tagNo).padStart(3, '0')}`, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = r.body.visits[0].id as number;
  const p = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 10000 });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return { id, lineId: p.body.lines[0]!.id };
};
const discount = (lineId: number, body: Record<string, unknown>) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${lineId}/discount`, { clientKey: randomUUID(), reason: '老客', ...body });

beforeAll(async () => {
  ctx = await setup();
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received.push({ body: JSON.parse(raw || 'null') });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '敏感果盘', category: '饮品', price: 10000 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '敏感果盘').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await ctx?.close();
});

describe('每日敏感操作汇总', () => {
  it('单项打折进日结异常：改成另一个折扣记两次之差、恢复原价记负；汇总按类数笔数与净额', async () => {
    const a = await enter();
    expect((await discount(a.lineId, { rate: 95 })).status).toBe(200); // 少收 500
    expect((await discount(a.lineId, { rate: 90 })).status).toBe(200); // 改成九折：再少收 500
    const b = await enter();
    expect((await discount(b.lineId, { rate: 90 })).status).toBe(200); // 少收 1000
    const back = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${b.lineId}/discount/revoke`, { clientKey: randomUUID(), reason: '打错了' });
    expect(back.status, JSON.stringify(back.body)).toBe(200); // -1000

    const today = (await ctx.sql<{ d: string }[]>`SELECT business_date::text AS d FROM audit_logs WHERE action = 'frontdesk_line_discount' ORDER BY id DESC LIMIT 1`)[0]!.d;
    const s = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`)).body as { anomalies: { kind: string; amount: number | null; description: string }[] };
    const rows = s.anomalies.filter((x) => x.kind === 'line_discount');
    expect(rows.map((x) => x.amount)).toEqual([500, 500, 1000, -1000]);
    expect(rows[1]!.description).toContain('改掉原来收 ¥95.00 的那条');
    expect(rows[3]!.description).toContain('敏感果盘 恢复原价');

    const r = await api<SensitiveOpsReport>(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${today}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.groups.find((g) => g.kind === 'line_discount')).toMatchObject({ label: '单项打折 / 赠送', count: 4, amount: 1000 });
    expect(r.body.count).toBe(r.body.groups.reduce((n, g) => n + g.count, 0));
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/reports/sensitive-ops?date=2026-13-01')).status).toBe(400);
  });

  it('推企业微信：营业日切换 30 分钟以后推上一个营业日的，一天只推一次；开关关着、没配地址、不到半小时不推；发不出去隔 5 分钟再试', async () => {
    const deps = { sql: ctx.sql, config: ctx.config };
    const day = (await ctx.sql<{ d: string }[]>`SELECT business_date::text AS d FROM audit_logs WHERE action = 'frontdesk_line_discount' ORDER BY id DESC LIMIT 1`)[0]!.d;
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    // 营业日 6 点切换：次日 06:29 还不推，06:30 推
    ctx.config.wecom = { webhook: null, invalid: false };
    expect(await runWecomDailySensitive(deps, at(next, '07:00'))).toBeNull();
    ctx.config.wecom = { webhook: `${base}/hook?key=secret-daily`, invalid: false };
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { wecomDailySensitive: false })).status).toBe(200);
    expect(await runWecomDailySensitive(deps, at(next, '07:00'))).toBeNull();
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { wecomDailySensitive: true })).status).toBe(200);
    expect(await runWecomDailySensitive(deps, at(next, '06:29'))).toBeNull();
    expect(received).toHaveLength(0);

    // 第一次发不出去：记失败，5 分钟内不再试，过了 5 分钟再试就发出去
    reply = { status: 200, body: { errcode: 93000, errmsg: 'invalid webhook url' } };
    const r1 = await runWecomDailySensitive(deps, at(next, '06:30'));
    expect(r1).toMatchObject({ ok: false });
    expect(r1!.error).not.toContain('secret-daily');
    expect(await runWecomDailySensitive(deps, at(next, '06:31'))).toBeNull();
    reply = { status: 200, body: { errcode: 0, errmsg: 'ok' } };
    await ctx.sql`UPDATE wecom_pushes SET finished_at = now() - interval '6 minutes' WHERE kind = 'daily_sensitive'`;
    const r2 = await runWecomDailySensitive(deps, at(next, '06:40'));
    expect(r2).toMatchObject({ ok: true });
    expect(await runWecomDailySensitive(deps, at(next, '23:00'))).toBeNull();
    expect(await pushes()).toMatchObject([{ periodKey: day, status: 'sent', attempts: 2 }]);
    const text = received.at(-1)!.body.markdown!.content!;
    expect(text).toContain(`每日敏感操作汇总** · ${day}`);
    expect(text).toContain('**单项打折 / 赠送** 4 笔，金额 ¥10.00');
    expect(text).toContain('另有 1 笔');

    // 后台的推送状态里有最近这一次、有开关
    const st = (await api(ctx.app, ctx.owner, 'GET', '/api/settings/wecom')).body as { dailySensitive: boolean; recent: { kind: string; periodKey: string }[] };
    expect(st.dailySensitive).toBe(true);
    expect(st.recent[0]).toMatchObject({ kind: 'daily_sensitive', periodKey: day });

    // 那一天没有敏感操作的照样推一条「没有」
    const later = new Date(Date.parse(`${next}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect(await runWecomDailySensitive(deps, at(later, '08:00'))).toMatchObject({ ok: true });
    expect(received.at(-1)!.body.markdown!.content!).toContain('没有门票降档、打折、优惠、反结账、退项这类操作');
    ctx.config.wecom = { webhook: null, invalid: false };
  });
});
