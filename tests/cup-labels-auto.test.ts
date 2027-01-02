// 水吧下单自动出杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节）：全部是合成数据，标签机是模拟的。
//   · 后台选这家店的杯贴标签机：只能选标签打印机；带操作编号与版本（原样重提算成功、旧版本拒绝、编号换内容拒绝）；记审计；
//   · 下单的事务里登记、派发任务交给标签机：只认水吧的饮品（同一单的果吧、餐厅的不打），一杯一张，打包的写「打包」；没选标签机、本机打印的不登记；
//   · 标签机离线：进「等打印机恢复」，吧台页列出来，恢复后补打；停用、超过 30 分钟没交出去的不再自动打，列成「没打出来」；
//   · 补打（同一编号只打一张、用在别的杯贴拒绝）、「不用打了」（取消排着的那次）；没有点单、厨房屏权限的看不到；
//   · 两家店：二店选自己的标签机，不影响本店。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { CupLabelStatus } from '../src/shared/cup-label-print';
import type { DiningAdmin } from '../src/shared/dining';
import { decodePrintedText } from '../src/server/devices/escpos';
import { NEXT_LABEL } from '../src/server/devices/cup-labels';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { cupLabelStatus, dispatchCupLabels } from '../src/server/modules/cup-label-print';
import { checkDevicesOnce, resumeWaitingJobs, waitForDeviceJobs } from '../src/server/modules/devices';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, settleDeviceJobs as settle } from './helpers';

let ctx: TestContext;
let am: string;
let label: MockPrinter;
let spare: MockPrinter;
let labelId: number;
let spareId: number;
let receiptId: number;
let session: number;
const dish: Record<string, number> = {};
const price: Record<string, number> = { 柠檬茶: 2600, 西瓜汁: 2200, 宫保鸡丁: 4800 };

const later = (ms: number) => new Date(Date.now() + ms);
const deps = () => ({ sql: ctx.sql, config: ctx.config });
const count = (buf: Buffer, needle: Buffer) => {
  let n = 0;
  for (let i = buf.indexOf(needle); i >= 0; i = buf.indexOf(needle, i + 1)) n += 1;
  return n;
};
async function device(body: Record<string, unknown>) {
  const d = await api(ctx.app, ctx.owner, 'POST', '/api/devices', { clientKey: randomUUID(), area: '水吧', connection: 'network', ...body });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  return d.body.id as number;
}
const admin = async () => (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body;
const saveCup = (deviceId: number | null, expectedVersion: number, clientKey = randomUUID(), cookie = ctx.owner, stationPrinters?: { stationId: number; deviceId: number }[]) =>
  api(ctx.app, cookie, 'PUT', '/api/admin/dining/cup-printer', { clientKey, deviceId, expectedVersion, ...(stationPrinters === undefined ? {} : { stationPrinters }) });
/** 桌台下一单，返回单号 */
async function order(lines: { name: string; quantity: number; takeaway?: boolean }[]) {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${session}/orders`, {
    clientKey: randomUUID(),
    lines: lines.map((l) => ({ itemId: dish[l.name], quantity: l.quantity, ...(l.takeaway ? { takeaway: true } : {}) })),
    expectedTotal: lines.reduce((n, l) => n + price[l.name]! * l.quantity, 0),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const [k] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items ORDER BY id DESC LIMIT 1`;
  return k!.orderNo;
}
const ticketOf = async (orderNo: string) => {
  const [t] = await ctx.sql<{ id: number; kitchenItemIds: number[]; dismissedAt: Date | null }[]>`
    SELECT id, kitchen_item_ids, dismissed_at FROM cup_label_tickets WHERE order_no = ${orderNo}`;
  return t ? { ...t, id: Number(t.id), kitchenItemIds: t.kitchenItemIds.map(Number) } : null;
};
const prints = (ticketId: number) =>
  ctx.sql<{ reason: string; jobId: number; status: string; deviceId: number; clientKey: string }[]>`
    SELECT p.reason, j.id AS job_id, j.status, j.device_id, j.client_key
    FROM cup_label_prints p JOIN device_jobs j ON j.id = p.job_id WHERE p.ticket_id = ${ticketId} ORDER BY p.id`;
const status = async (cookie = ctx.clerk) => (await api<CupLabelStatus>(ctx.app, cookie, 'GET', '/api/dining/cup-print')).body;
const reprint = (id: number, clientKey = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', `/api/dining/cup-print/${id}/reprint`, { clientKey });
const dismiss = (id: number, clientKey = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', `/api/dining/cup-print/${id}/dismiss`, { clientKey });

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'am', displayName: '客户经理', role: 'account_manager', password: PASSWORD, mustChangePassword: false });
  am = await login(ctx.app, 'am');
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
  label = await startMockPrinter();
  spare = await startMockPrinter();
  labelId = await device({
    code: 'LBL-SB-01',
    name: '水吧标签机',
    kind: 'label_printer',
    host: label.host,
    port: label.port,
    options: { labelLanguage: 'escpos', labelWidthMm: 50, labelHeightMm: 30 },
  });
  spareId = await device({ code: 'LBL-SB-02', name: '备用标签机', kind: 'label_printer', host: spare.host, port: spare.port, options: { labelLanguage: 'escpos' } });
  receiptId = await device({ code: 'PRN-SB-01', name: '水吧小票机', kind: 'printer', host: '127.0.0.1', port: 9 });
  await checkDevicesOnce(ctx);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, trackServed: true, warnMinutes: 15 })).status).toBe(200);
  const station: Record<string, number> = {};
  for (const name of ['水吧', '果吧', '中厨']) {
    const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    expect(st.status, JSON.stringify(st.body)).toBe(200);
    station[name] = st.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const [name, slot, at, category] of [
    ['柠檬茶', 'water:手作饮料', '水吧', '饮品'],
    ['西瓜汁', 'fruit', '果吧', '果吧'],
    ['宫保鸡丁', 'restaurant:餐饮', '中厨', '热菜'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), category, slot, stationId: station[at], name, prices: { standard: price[name] } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    dish[name] = r.body.dish.id;
  }
  const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'A1', area: '大厅', seats: 4 });
  const table = t.body.tables.find((x: { name: string }) => x.name === 'A1').id;
  const o = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table, guests: 2 });
  expect(o.status, JSON.stringify(o.body)).toBe(200);
  session = o.body.id;
}, 60_000);
afterAll(async () => {
  await waitForDeviceJobs();
  await Promise.all([label?.close(), spare?.close()]);
  await ctx?.close();
});

test('后台：选杯贴标签机', async ({ step }) => {
  await step('没选时下单不登记；可选的只有标签打印机；小票机选不了', async () => {
    const a = await admin();
    expect(a.cupLabels).toEqual({ deviceId: null, stationPrinters: [], version: 0, updatedAt: null, updatedBy: null });
    expect(a.labelPrinters?.map((p) => p.name)).toEqual(['水吧标签机', '备用标签机']);
    const o = await order([{ name: '柠檬茶', quantity: 1 }]);
    expect(await ticketOf(o)).toBeNull();
    const bad = await saveCup(receiptId, 0);
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('DEVICE_UNSUPPORTED');
    expect((await saveCup(labelId, 0, randomUUID(), ctx.clerk)).status).toBe(403);
  });
  await step('带操作编号与版本：原样重提算成功；旧版本拒绝；同一编号换内容拒绝；记审计', async () => {
    const key = randomUUID();
    const r = await saveCup(labelId, 0, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as DiningAdmin).cupLabels).toMatchObject({ deviceId: labelId, version: 1, updatedBy: expect.any(String) });
    // 原样重提：已经是要存的样子
    expect((await saveCup(labelId, 0, key)).status).toBe(200);
    // 晚到的旧请求（看的还是版本 0）盖不掉
    const stale = await saveCup(spareId, 0);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    // 同一编号换成别的标签机
    const reused = await saveCup(spareId, 1, key);
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await admin()).cupLabels).toMatchObject({ deviceId: labelId, version: 1 });
    const audits = await ctx.sql<{ summary: string }[]>`SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'cup_label_printer_saved' ORDER BY id`;
    expect(audits.map((a) => a.summary)).toEqual(['水吧杯贴 不自动出 → 水吧标签机']);
  });
});

describe('下单自动出杯贴', () => {
  test('饮品与果吧共用标签机拆张、设备停用和取消打印', async ({ step }) => {
    await step('水吧与果吧共用一台标签机：一杯/一份一张、打包的写「打包」；同一单的餐厅菜不打；只派一次', async () => {
      const o = await order([
        { name: '柠檬茶', quantity: 1, takeaway: true },
        { name: '柠檬茶', quantity: 1 },
        { name: '西瓜汁', quantity: 1 },
        { name: '宫保鸡丁', quantity: 1 },
      ]);
      const t = await ticketOf(o);
      expect(t?.kitchenItemIds).toHaveLength(3);
      const before = label.jobs.length;
      expect(await dispatchCupLabels(deps())).toBe(1);
      await settle();
      expect((await prints(t!.id)).map((p) => [p.reason, p.status, Number(p.deviceId)])).toEqual([['first', 'done', labelId]]);
      expect(label.jobs.length).toBe(before + 1);
      const buf = label.jobs.at(-1)!;
      expect(count(buf, NEXT_LABEL)).toBe(3);
      const text = decodePrintedText(buf);
      for (const s of ['桌 A1', '1/3', '2/3', '3/3', '柠檬茶', '西瓜汁', '打包', o]) expect(text, s).toContain(s);
      expect(text).not.toContain('宫保鸡丁');
      // 再派一次不重打
      expect(await dispatchCupLabels(deps())).toBe(0);
      await settle();
      expect(label.jobs.length).toBe(before + 1);
      // 打出来了：吧台页不列
      const s = await status();
      expect(s.printer).toMatchObject({ id: labelId, name: '水吧标签机', status: 'online', problem: null });
      expect(s.localMode).toBe(false);
      expect(s.tickets).toEqual([]);
    });
    await step('只有果吧的单自动打到共用标签机（一份一张）；只有餐厅的单不登记', async () => {
      const before = label.jobs.length;
      const fo = await order([{ name: '西瓜汁', quantity: 2 }]);
      const ft = await ticketOf(fo);
      expect(ft?.kitchenItemIds).toHaveLength(1);
      expect(await dispatchCupLabels(deps())).toBe(1);
      await settle();
      expect(label.jobs.length).toBe(before + 1);
      const fbuf = label.jobs.at(-1)!;
      expect(count(fbuf, NEXT_LABEL)).toBe(2);
      const ftext = decodePrintedText(fbuf);
      for (const s of ['桌 A1', '1/2', '2/2', '西瓜汁', fo]) expect(ftext, s).toContain(s);
      expect(await ticketOf(await order([{ name: '宫保鸡丁', quantity: 1 }]))).toBeNull();
    });
    await step('标签机离线：进「等打印机恢复」、吧台页列出来；恢复后补打，不再列', async () => {
      await label.stop();
      await checkDevicesOnce(ctx, later(6_000));
      const o = await order([{ name: '柠檬茶', quantity: 1 }]);
      const t = (await ticketOf(o))!;
      expect(await dispatchCupLabels(deps())).toBe(1);
      expect((await prints(t.id)).map((p) => p.status)).toEqual(['waiting']);
      const s = await status();
      expect(s.printer?.status).toBe('offline');
      expect(s.tickets).toEqual([expect.objectContaining({ ticketId: t.id, orderNo: o, state: 'waiting', cups: 1, where: '桌 A1', prints: 1, deviceName: '水吧标签机' })]);
      const before = label.jobs.length;
      await label.start();
      await checkDevicesOnce(ctx);
      await resumeWaitingJobs(ctx);
      await settle();
      expect((await prints(t.id)).map((p) => p.status)).toEqual(['done']);
      expect(label.jobs.length).toBe(before + 1);
      expect((await status()).tickets).toEqual([]);
    });
    await step('标签机停用了：不交出去，列成「没打出来」；补打报这台用不了；启用以后 30 分钟内的照样自动打', async () => {
      await ctx.sql`UPDATE devices SET enabled = false WHERE id = ${labelId}`;
      const o = await order([{ name: '柠檬茶', quantity: 2 }]);
      const t = (await ticketOf(o))!;
      expect(await dispatchCupLabels(deps())).toBe(0);
      expect(await prints(t.id)).toEqual([]);
      // 刚下的单不列（派发任务 2 秒一轮，还没轮到）；过一会儿列出来，写明为什么
      expect((await status()).tickets).toEqual([]);
      const s = await cupLabelStatus(ctx.sql, later(20_000));
      expect(s.printer?.problem).toBe('设备已停用');
      expect(s.tickets).toEqual([expect.objectContaining({ ticketId: t.id, state: 'unsent', cups: 2, prints: 0 })]);
      expect(s.tickets[0]!.detail).toContain('设备已停用');
      const r = await reprint(t.id);
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('DEVICE_UNAVAILABLE');
      await ctx.sql`UPDATE devices SET enabled = true WHERE id = ${labelId}`;
      expect(await dispatchCupLabels(deps())).toBe(1);
      await settle();
      expect((await prints(t.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'done']]);
    });
    await step('下单 30 分钟内没交出去的不再自动打，列成「没打出来」；补打同一编号只打一张、用在别的杯贴拒绝', async () => {
      await ctx.sql`UPDATE devices SET enabled = false WHERE id = ${labelId}`;
      const a = (await ticketOf(await order([{ name: '柠檬茶', quantity: 1 }])))!;
      const b = (await ticketOf(await order([{ name: '柠檬茶', quantity: 1 }])))!;
      await ctx.sql`UPDATE devices SET enabled = true WHERE id = ${labelId}`;
      expect(await dispatchCupLabels(deps(), { now: later(31 * 60_000) })).toBe(0);
      const s = await cupLabelStatus(ctx.sql, later(31 * 60_000));
      const mine = s.tickets.filter((x) => x.ticketId === a.id || x.ticketId === b.id);
      expect(mine.map((x) => x.state)).toEqual(['unsent', 'unsent']);
      expect(mine[0]!.detail).toContain('下单 30 分钟内没能交给标签机');
      const before = label.jobs.length;
      const key = randomUUID();
      const r = await reprint(a.id, key);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      await settle();
      expect((await prints(a.id)).map((p) => [p.reason, p.status, p.clientKey])).toEqual([['manual', 'done', key]]);
      // 原样重提：不多打
      expect((await reprint(a.id, key)).status).toBe(200);
      await settle();
      expect(await prints(a.id)).toHaveLength(1);
      expect(label.jobs.length).toBe(before + 1);
      // 同一编号用在另一张
      const other = await reprint(b.id, key);
      expect(other.status).toBe(409);
      expect(other.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      expect(await prints(b.id)).toEqual([]);
      const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'cup_label_reprint' AND target_id = ${String(a.id)}`;
      expect(audit!.n).toBe(1);
      // 打出来了不再列；b 点「不用打了」
      expect((await dismiss(b.id)).status).toBe(200);
      expect((await cupLabelStatus(ctx.sql, later(31 * 60_000))).tickets.filter((x) => x.ticketId === a.id || x.ticketId === b.id)).toEqual([]);
    });
    await step('「不用打了」：等恢复的那次一起取消；原样重提算成功；编号用在别的杯贴拒绝；点过的不能补打', async () => {
      await label.stop();
      await checkDevicesOnce(ctx, later(6_000));
      const a = (await ticketOf(await order([{ name: '柠檬茶', quantity: 1 }])))!;
      const b = (await ticketOf(await order([{ name: '柠檬茶', quantity: 1 }])))!;
      expect(await dispatchCupLabels(deps())).toBe(2);
      const key = randomUUID();
      const r = await dismiss(a.id, key);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((await prints(a.id)).map((p) => p.status)).toEqual(['canceled']);
      expect((await ticketOf((await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM cup_label_tickets WHERE id = ${a.id}`)[0]!.orderNo))?.dismissedAt).not.toBeNull();
      expect((await dismiss(a.id, key)).status).toBe(200);
      const other = await dismiss(b.id, key);
      expect(other.status).toBe(409);
      expect(other.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      const again = await reprint(a.id);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('TICKET_DISMISSED');
      expect((await status()).tickets.map((x) => x.ticketId)).toEqual([b.id]);
      const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'cup_label_dismissed' AND target_id = ${String(a.id)}`;
      expect(audit!.n).toBe(1);
      // b 补打：等恢复的那次取消，新的一次照样等恢复；恢复后只打一张
      const re = await reprint(b.id);
      expect(re.status, JSON.stringify(re.body)).toBe(200);
      expect((await prints(b.id)).map((p) => [p.reason, p.status])).toEqual([
        ['first', 'canceled'],
        ['manual', 'waiting'],
      ]);
      const before = label.jobs.length;
      await label.start();
      await checkDevicesOnce(ctx);
      await resumeWaitingJobs(ctx);
      await settle();
      expect((await prints(b.id)).map((p) => p.status)).toEqual(['canceled', 'done']);
      expect(label.jobs.length).toBe(before + 1);
    });
  });

  test('并发补打、本机打印与分店隔离', async ({ step }) => {
    await step('同一编号同时补打、同时「不用打了」两张不同的杯贴：一张成、一张明确拒绝（不报服务器出错）', async () => {
      await ctx.sql`UPDATE devices SET enabled = false WHERE id = ${labelId}`;
      const ids: number[] = [];
      for (let i = 0; i < 4; i += 1) ids.push((await ticketOf(await order([{ name: '柠檬茶', quantity: 1 }])))!.id);
      await ctx.sql`UPDATE devices SET enabled = true WHERE id = ${labelId}`;
      const [a, b, c, d] = ids as [number, number, number, number];
      const key = randomUUID();
      const reprints = await Promise.all([reprint(a, key), reprint(b, key)]);
      expect(reprints.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(reprints.find((r) => r.status === 409)!.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      expect((await prints(a)).length + (await prints(b)).length).toBe(1);
      const dkey = randomUUID();
      const dismissed = await Promise.all([dismiss(c, dkey), dismiss(d, dkey)]);
      expect(dismissed.map((r) => r.status).sort()).toEqual([200, 409]);
      const rows = await ctx.sql`SELECT id FROM cup_label_tickets WHERE id IN ${ctx.sql([c, d])} AND dismissed_at IS NOT NULL`;
      expect(rows).toHaveLength(1);
      await settle();
      // 收尾：没补的那几张点「不用打了」，后面的用例只看自己的
      for (const id of ids) if ((await prints(id)).length === 0) expect((await dismiss(id)).status).toBe(200);
    });
    await step('补打打到后台现在选的那台', async () => {
      await ctx.sql`UPDATE devices SET enabled = false WHERE id = ${labelId}`;
      const t = (await ticketOf(await order([{ name: '柠檬茶', quantity: 1 }])))!;
      const v = (await admin()).cupLabels!.version;
      expect((await saveCup(spareId, v)).status).toBe(200);
      await ctx.sql`UPDATE devices SET enabled = true WHERE id = ${labelId}`;
      const before = spare.jobs.length;
      expect((await reprint(t.id)).status).toBe(200);
      await settle();
      expect((await prints(t.id)).map((p) => [p.reason, Number(p.deviceId), p.status])).toEqual([['manual', spareId, 'done']]);
      expect(spare.jobs.length).toBe(before + 1);
      expect((await saveCup(labelId, v + 1)).status).toBe(200);
    });
    await step('打印方式是本机打印：不登记，吧台页写明；补打拒绝', async () => {
      const t = (await ticketOf(await order([{ name: '柠檬茶', quantity: 1 }])))!;
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'local' })).status).toBe(200);
      try {
        expect(await ticketOf(await order([{ name: '柠檬茶', quantity: 1 }]))).toBeNull();
        expect(await dispatchCupLabels(deps())).toBe(0);
        expect((await status()).localMode).toBe(true);
        const r = await reprint(t.id);
        expect(r.status).toBe(422);
        expect(r.body.error.code).toBe('PRINT_MODE_LOCAL');
      } finally {
        expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
      }
      expect(await dispatchCupLabels(deps())).toBe(1);
      await settle();
      expect((await prints(t.id)).map((p) => p.status)).toEqual(['done']);
    });
    await step('没有点单、厨房屏权限的看不到、不能补打；不存在的杯贴 404', async () => {
      expect((await api(ctx.app, am, 'GET', '/api/dining/cup-print')).status).toBe(403);
      expect((await api(ctx.app, am, 'POST', '/api/dining/cup-print/1/reprint', { clientKey: randomUUID() })).status).toBe(403);
      expect((await reprint(999_999)).status).toBe(404);
      expect((await dismiss(999_999)).status).toBe(404);
      expect((await api(ctx.app, ctx.clerk, 'POST', '/api/dining/cup-print/1/reprint', {})).status).toBe(400);
    });
    await step('两家店：二店选自己的标签机，本店的选不了；二店看不到本店的杯贴，本店照旧打到本店那台', async () => {
      const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '杯贴二店主体' });
      expect(entity.status, JSON.stringify(entity.body)).toBe(201);
      const store2 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'CL2', name: '杯贴二店', entityId: entity.body.id });
      expect(store2.status, JSON.stringify(store2.body)).toBe(201);
      await label.stop();
      await checkDevicesOnce(ctx, later(6_000));
      const mine = (await ticketOf(await order([{ name: '柠檬茶', quantity: 1 }])))!;
      expect(await dispatchCupLabels(deps())).toBe(1);
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: store2.body.id })).status).toBe(200);
      try {
        const a2 = await admin();
        expect(a2.cupLabels).toMatchObject({ deviceId: null, version: 0 });
        expect(a2.labelPrinters).toEqual([]);
        const other = await saveCup(labelId, 0);
        expect(other.status).toBe(404);
        const s2 = (await api<CupLabelStatus>(ctx.app, ctx.owner, 'GET', '/api/dining/cup-print')).body;
        expect(s2).toEqual({ printer: null, stationPrinters: [], localMode: false, tickets: [] });
        expect((await api(ctx.app, ctx.owner, 'POST', `/api/dining/cup-print/${mine.id}/dismiss`, { clientKey: randomUUID() })).status).toBe(404);
        const dev = await device({ code: 'LBL-SB-21', name: '二店标签机', kind: 'label_printer', host: '10.0.0.21', port: 9100 });
        expect((await saveCup(dev, 0)).status).toBe(200);
      } finally {
        expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
      }
      expect((await admin()).cupLabels?.deviceId).toBe(labelId);
      expect((await status()).tickets.map((x) => x.ticketId)).toContain(mine.id);
      await label.start();
      await checkDevicesOnce(ctx);
      await resumeWaitingJobs(ctx);
      await settle();
      expect((await prints(mine.id)).map((p) => [Number(p.deviceId), p.status])).toEqual([[labelId, 'done']]);
    });
  });

  test('按档口分开配杯贴标签机：双机各自出纸、整单连编杯号、退杯重算、离线隔离与设备删除保护（店主 2027-01-01）', async ({ step }) => {
    let milkStationId = 0;
    let coffeeStationId = 0;
    let kitchenStationId = 0;
    let milkTeaId = 0;
    let coffeeId = 0;
    const ticketsOf = async (orderNo: string) =>
      (
        await ctx.sql<{ id: number; stationId: number | null; kitchenItemIds: number[]; dismissedAt: Date | null }[]>`
          SELECT id, station_id, kitchen_item_ids, dismissed_at FROM cup_label_tickets WHERE order_no = ${orderNo} ORDER BY id`
      ).map((t) => ({
        id: Number(t.id),
        stationId: t.stationId == null ? null : Number(t.stationId),
        kitchenItemIds: t.kitchenItemIds.map(Number),
        dismissedAt: t.dismissedAt,
      }));
    const orderByIds = async (lines: { itemId: number; quantity: number; price: number }[]) => {
      const r = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${session}/orders`, {
        clientKey: randomUUID(),
        lines: lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })),
        expectedTotal: lines.reduce((n, l) => n + l.price * l.quantity, 0),
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const [k] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items ORDER BY id DESC LIMIT 1`;
      return k!.orderNo;
    };

    await step('建水吧-奶茶、水吧-咖啡档口并校验非水吧/果吧档口不能配杯贴标签机', async () => {
      const s1 = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '水吧-奶茶', outlet: 'water' });
      expect(s1.status, JSON.stringify(s1.body)).toBe(200);
      milkStationId = s1.body.stations.find((x) => x.name === '水吧-奶茶')!.id;
      const s2 = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '水吧-咖啡', outlet: 'water' });
      expect(s2.status, JSON.stringify(s2.body)).toBe(200);
      coffeeStationId = s2.body.stations.find((x) => x.name === '水吧-咖啡')!.id;
      kitchenStationId = s2.body.stations.find((x) => x.name === '中厨')!.id;

      const d1 = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
        clientKey: randomUUID(),
        category: '手作奶茶',
        slot: 'water:手作饮料',
        stationId: milkStationId,
        name: '烤布蕾奶茶',
        prices: { standard: 2800 },
      });
      expect(d1.status, JSON.stringify(d1.body)).toBe(201);
      milkTeaId = Number(d1.body.dish.id);
      const d2 = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
        clientKey: randomUUID(),
        category: '现磨咖啡',
        slot: 'water:手作饮料',
        stationId: coffeeStationId,
        name: '冰美式',
        prices: { standard: 2400 },
      });
      expect(d2.status, JSON.stringify(d2.body)).toBe(201);
      coffeeId = Number(d2.body.dish.id);

      const ver = (await admin()).cupLabels!.version;
      const badOutlet = await saveCup(null, ver, randomUUID(), ctx.owner, [{ stationId: kitchenStationId, deviceId: labelId }]);
      expect(badOutlet.status).toBe(422);
      expect(badOutlet.body.error.code).toBe('STATION_OUTLET_INVALID');

      const dupStation = await saveCup(null, ver, randomUUID(), ctx.owner, [
        { stationId: milkStationId, deviceId: labelId },
        { stationId: milkStationId, deviceId: spareId },
      ]);
      expect(dupStation.status).toBe(400);

      // 绑定双机：水吧-奶茶 → 水吧标签机，水吧-咖啡 → 备用标签机；默认机清空（null）
      const key = randomUUID();
      const saved = await saveCup(null, ver, key, ctx.owner, [
        { stationId: milkStationId, deviceId: labelId },
        { stationId: coffeeStationId, deviceId: spareId },
      ]);
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect((saved.body as DiningAdmin).cupLabels).toMatchObject({
        deviceId: null,
        version: ver + 1,
        stationPrinters: [
          { stationId: milkStationId, deviceId: labelId },
          { stationId: coffeeStationId, deviceId: spareId },
        ],
      });
      // 原样重提算成功，旧版本冲突拒绝
      expect(
        (
          await saveCup(null, ver, key, ctx.owner, [
            { stationId: coffeeStationId, deviceId: spareId },
            { stationId: milkStationId, deviceId: labelId },
          ])
        ).status,
      ).toBe(200);
      const stale = await saveCup(labelId, ver, randomUUID(), ctx.owner, []);
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');

      // 删除已绑定在档口杯贴里的标签机须被拦截
      const [devRow] = await ctx.sql<{ version: number }[]>`SELECT version FROM devices WHERE id = ${spareId}`;
      const delBlocked = await api(ctx.app, ctx.owner, 'POST', `/api/devices/${spareId}/enabled`, {
        clientKey: randomUUID(),
        enabled: false,
        action: 'remove',
        expectedVersion: Number(devRow!.version),
      });
      expect(delBlocked.status, JSON.stringify(delBlocked.body)).toBe(409);
      expect(delBlocked.body.error.code).toBe('DEVICE_IN_USE');
    });

    await step('同单 2 杯奶茶 + 1 杯咖啡：双标签机各自只出本档口饮品，且杯号按整单连编（1/3、2/3 与 3/3）', async () => {
      const m0 = label.jobs.length;
      const c0 = spare.jobs.length;
      const o = await orderByIds([
        { itemId: milkTeaId, quantity: 2, price: 2800 },
        { itemId: coffeeId, quantity: 1, price: 2400 },
      ]);
      const ts = await ticketsOf(o);
      expect(ts.map((t) => t.stationId)).toEqual([milkStationId, coffeeStationId]);
      expect(await dispatchCupLabels(deps())).toBe(2);
      await settle();

      expect(label.jobs.length - m0).toBe(1);
      expect(spare.jobs.length - c0).toBe(1);

      const milkBuf = label.jobs.at(-1)!;
      const coffeeBuf = spare.jobs.at(-1)!;
      expect(count(milkBuf, NEXT_LABEL)).toBe(2);
      expect(count(coffeeBuf, NEXT_LABEL)).toBe(1);
      const milkText = decodePrintedText(milkBuf);
      const coffeeText = decodePrintedText(coffeeBuf);
      for (const s of ['烤布蕾奶茶', '1/3', '2/3', o]) expect(milkText, s).toContain(s);
      expect(milkText).not.toContain('冰美式');
      expect(milkText).not.toContain('3/3');
      for (const s of ['冰美式', '3/3', o]) expect(coffeeText, s).toContain(s);
      expect(coffeeText).not.toContain('烤布蕾奶茶');
      expect(coffeeText).not.toContain('1/3');
    });

    await step('只点 1 杯咖啡：只出咖啡标签机（1/1），奶茶标签机不出单', async () => {
      const m0 = label.jobs.length;
      const c0 = spare.jobs.length;
      const o = await orderByIds([{ itemId: coffeeId, quantity: 1, price: 2400 }]);
      const ts = await ticketsOf(o);
      expect(ts.map((t) => t.stationId)).toEqual([coffeeStationId]);
      expect(await dispatchCupLabels(deps())).toBe(1);
      await settle();
      expect(label.jobs.length - m0).toBe(0);
      expect(spare.jobs.length - c0).toBe(1);
      const coffeeText = decodePrintedText(spare.jobs.at(-1)!);
      expect(coffeeText).toContain('冰美式');
      expect(coffeeText).toContain('1/1');
    });

    await step('混点后派发前退掉咖啡：奶茶杯贴自动重算连编为 1/1，咖啡不打', async () => {
      const m0 = label.jobs.length;
      const c0 = spare.jobs.length;
      const o = await orderByIds([
        { itemId: milkTeaId, quantity: 1, price: 2800 },
        { itemId: coffeeId, quantity: 1, price: 2400 },
      ]);
      const [cfLine] = await ctx.sql<{ billLineId: number }[]>`SELECT bill_line_id FROM kitchen_items WHERE order_no = ${o} AND item_id = ${coffeeId}`;
      const voidRes = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/lines/${cfLine!.billLineId}/void`, {
        reason: '不要咖啡了',
        blame: 'guest',
      });
      expect(voidRes.status, JSON.stringify(voidRes.body)).toBe(200);
      expect(await dispatchCupLabels(deps())).toBe(1);
      await settle();
      expect(label.jobs.length - m0).toBe(1);
      expect(spare.jobs.length - c0).toBe(0);
      const milkText = decodePrintedText(label.jobs.at(-1)!);
      expect(milkText).toContain('烤布蕾奶茶');
      expect(milkText).toContain('1/1');
    });

    await step('单台离线隔离与吧台状态栏：咖啡机离线不影响奶茶机出杯贴，右栏仅报咖啡档口未出且可独立补打', async () => {
      await spare.stop();
      await checkDevicesOnce(ctx, later(6_000));
      const m0 = label.jobs.length;
      const o = await orderByIds([
        { itemId: milkTeaId, quantity: 1, price: 2800 },
        { itemId: coffeeId, quantity: 1, price: 2400 },
      ]);
      const [milkTicket, coffeeTicket] = await ticketsOf(o);
      expect(await dispatchCupLabels(deps())).toBe(2);
      await settle();
      expect(label.jobs.length - m0).toBe(1);
      expect((await prints(milkTicket!.id)).map((p) => p.status)).toEqual(['done']);
      expect((await prints(coffeeTicket!.id)).map((p) => p.status)).toEqual(['waiting']);

      const st = await status();
      expect(st.printer).toBeNull();
      expect(st.stationPrinters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ stationId: milkStationId, stationName: '水吧-奶茶', name: '水吧标签机', status: 'online' }),
          expect.objectContaining({ stationId: coffeeStationId, stationName: '水吧-咖啡', name: '备用标签机', status: 'offline' }),
        ]),
      );
      expect(st.tickets).toEqual([expect.objectContaining({ ticketId: coffeeTicket!.id, orderNo: o, stationId: coffeeStationId, stationName: '水吧-咖啡', state: 'waiting', cups: 1 })]);

      await spare.start();
      await checkDevicesOnce(ctx);
      const c1 = spare.jobs.length;
      expect((await reprint(coffeeTicket!.id)).status).toBe(200);
      await settle();
      expect(spare.jobs.length - c1).toBe(1);
      expect((await status()).tickets).toEqual([]);
    });

    await step('未单独绑定的果吧档口回退默认兜底标签机，而已绑定的奶茶/咖啡照旧各走各机', async () => {
      const ver = (await admin()).cupLabels!.version;
      expect(
        (
          await saveCup(labelId, ver, randomUUID(), ctx.owner, [
            { stationId: milkStationId, deviceId: labelId },
            { stationId: coffeeStationId, deviceId: spareId },
          ])
        ).status,
      ).toBe(200);
      const m0 = label.jobs.length;
      const c0 = spare.jobs.length;
      const o = await orderByIds([
        { itemId: coffeeId, quantity: 1, price: 2400 },
        { itemId: dish['西瓜汁']!, quantity: 1, price: price['西瓜汁']! },
      ]);
      const ts = await ticketsOf(o);
      expect(ts.map((t) => t.stationId)).toEqual([coffeeStationId, null]);
      expect(await dispatchCupLabels(deps())).toBe(2);
      await settle();
      expect(spare.jobs.length - c0).toBe(1);
      expect(label.jobs.length - m0).toBe(1);
      expect(decodePrintedText(spare.jobs.at(-1)!)).toContain('1/2');
      expect(decodePrintedText(label.jobs.at(-1)!)).toContain('2/2');
    });
  });
});
