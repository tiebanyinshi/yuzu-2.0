// 杯贴由服务器直连标签机（店主 2026-12-12，docs/HARDWARE.md 第 11.3 节）：全部是合成数据，打印机是模拟的。
//   · 能选的标签机：/api/print/printers?kind=label_printer 带标签宽高与指令，小票机的列表里没有标签机；
//   · 杯贴打到 ESC/POS 标签机：一杯一张、GS FF 走到下一张，发送时不补走纸切纸；打到 TSPL 标签机：按登记的宽高；
//   · 同一编号只打一张；杯贴不能打到小票机，别的单据不能打到标签机；要「打印单据到小票机」；
//   · 标签机离线时排队、恢复后补打；「本机打印」时拒绝。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DeviceJob } from '../src/shared/devices';
import type { PrintPrinter } from '../src/shared/print';
import { decodePrintedText } from '../src/server/devices/escpos';
import { originalLayout } from '../src/shared/print-design';
import { NEXT_LABEL } from '../src/server/devices/cup-labels';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { checkDevicesOnce, resumeWaitingJobs, waitForDeviceJobs } from '../src/server/modules/devices';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let am: string;
let escLabel: MockPrinter;
let tsplLabel: MockPrinter;
let receipt: MockPrinter;
let escId: number;
let tsplId: number;
let receiptId: number;
let orderNo: string;
let drinkId: number;

const printDoc = (doc: Record<string, unknown>, deviceId: number, cookie = ctx.clerk, clientKey = randomUUID()) => api(ctx.app, cookie, 'POST', '/api/print/jobs', { clientKey, deviceId, doc });
const getJob = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/print/jobs/${id}`)).body as DeviceJob;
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

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'am', displayName: '客户经理', role: 'account_manager', password: PASSWORD, mustChangePassword: false });
  am = await login(ctx.app, 'am');
  // 打印方式默认「本机打印」：这里测服务器直连
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
  escLabel = await startMockPrinter();
  tsplLabel = await startMockPrinter();
  receipt = await startMockPrinter();
  escId = await device({
    code: 'LBL-SB-01',
    name: '水吧标签机',
    kind: 'label_printer',
    host: escLabel.host,
    port: escLabel.port,
    options: { labelLanguage: 'escpos', labelWidthMm: 50, labelHeightMm: 30 },
  });
  tsplId = await device({ code: 'LBL-SB-02', name: '芯烨标签机', kind: 'label_printer', host: tsplLabel.host, port: tsplLabel.port, options: { touchill: true } });
  receiptId = await device({ code: 'PRN-SB-01', name: '水吧小票机', kind: 'printer', host: receipt.host, port: receipt.port });
  await checkDevicesOnce(ctx);
  // 水吧一杯饮品点两杯（桌台点单）
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, trackServed: true, warnMinutes: 15 })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '水吧' });
  const bar = st.body.stations.find((s: { name: string }) => s.name === '水吧').id;
  const dish = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
    clientKey: randomUUID(),
    category: '饮品',
    slot: 'water:手作饮料',
    stationId: bar,
    name: '柠檬茶',
    prices: { standard: 2600 },
  });
  expect(dish.status, JSON.stringify(dish.body)).toBe(201);
  drinkId = dish.body.dish.id;
  const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'A1', area: '大厅', seats: 4 });
  const table = t.body.tables.find((x: { name: string }) => x.name === 'A1').id;
  const o = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table, guests: 2 });
  expect(o.status, JSON.stringify(o.body)).toBe(200);
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${o.body.id}/orders`, {
    clientKey: randomUUID(),
    lines: [{ itemId: dish.body.dish.id, quantity: 2 }],
    expectedTotal: 5200,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const [k] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items ORDER BY id DESC LIMIT 1`;
  orderNo = k!.orderNo;
});
afterAll(async () => {
  await waitForDeviceJobs();
  await Promise.all([escLabel?.close(), tsplLabel?.close(), receipt?.close()]);
  await ctx?.close();
});

test('杯贴打到标签机', async ({ step }) => {
  await step('能选的标签机带标签宽高与指令；小票机的列表里没有标签机', async () => {
    const labels = (await api(ctx.app, ctx.clerk, 'GET', '/api/print/printers?kind=label_printer')).body as PrintPrinter[];
    expect(labels).toEqual([
      expect.objectContaining({ code: 'LBL-SB-01', status: 'online', label: { widthMm: 50, heightMm: 30, language: 'escpos' } }),
      expect.objectContaining({ code: 'LBL-SB-02', label: { widthMm: 40, heightMm: 30, language: 'tspl' } }),
    ]);
    const printers = (await api(ctx.app, ctx.clerk, 'GET', '/api/print/printers')).body as PrintPrinter[];
    expect(printers.map((p) => p.code)).toEqual(['PRN-SB-01']);
    expect(printers[0]).not.toHaveProperty('label');
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/print/printers?kind=locker')).status).toBe(400);
  });
  await step('ESC/POS 标签机：一杯一张、GS FF 走到下一张，不补走纸切纸；同一编号只打一张', async () => {
    const key = randomUUID();
    const r = await printDoc({ type: 'cup_labels', orderNo }, escId, ctx.clerk, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ kind: 'cup_label', docLabel: `杯贴 ${orderNo}（2 张）` });
    await waitForDeviceJobs();
    expect(await getJob(r.body.id)).toMatchObject({ status: 'done', errorCode: null });
    await new Promise((res) => setTimeout(res, 50));
    expect(escLabel.jobs).toHaveLength(1);
    const buf = escLabel.jobs[0]!;
    expect(count(buf, NEXT_LABEL)).toBe(2);
    expect(buf.subarray(-2)).toEqual(NEXT_LABEL);
    expect(count(buf, Buffer.from([0x1d, 0x56]))).toBe(0);
    const text = decodePrintedText(buf);
    for (const s of ['桌 A1', '1/2', '2/2', '柠檬茶', orderNo]) expect(text, s).toContain(s);
    // 重提：同一个任务、不再打
    expect((await printDoc({ type: 'cup_labels', orderNo }, escId, ctx.clerk, key)).body.id).toBe(r.body.id);
    await waitForDeviceJobs();
    expect(escLabel.jobs).toHaveLength(1);
  });
  await step('TSPL 标签机：按登记的宽高（没填按 40 × 30）', async () => {
    const url = '/api/admin/dining/drinks/' + drinkId;
    const labelUrl = '/api/dining/cup-labels/' + orderNo;
    const draft = await api(ctx.app, ctx.owner, 'GET', url);
    expect(draft.status).toBe(200);
    expect(draft.body.details.name).toBe('柠檬茶');
    expect((await api(ctx.app, ctx.clerk, 'GET', url)).status).toBe(403);
    const input = {
      clientKey: randomUUID(),
      storeId: 1,
      version: 0,
      origin: 'https://tea.example',
      publish: true,
      details: { ...draft.body.details, intro: '茶汤与柠檬', tone: 'tea', ingredients: [{ name: '柠檬', detail: '切片' }] },
    };
    expect((await api(ctx.app, ctx.owner, 'PUT', url, { ...input, storeId: 2 })).status).toBe(409);
    expect((await api(ctx.app, ctx.owner, 'PUT', url, { ...input, details: { ...input.details, measures: { protein: 1 } } })).status).toBe(400);
    const saved = await api(ctx.app, ctx.owner, 'PUT', url, input);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const link = saved.body.link;
    expect(link).toMatch(/^https:\/\/tea\.example\/d\//);
    expect((await api(ctx.app, ctx.owner, 'PUT', url, input)).body).toEqual(saved.body);
    expect((await api(ctx.app, ctx.owner, 'PUT', url, { ...input, cancel: true })).body).toEqual(saved.body);
    expect((await api(ctx.app, ctx.owner, 'PUT', url, { ...input, publish: false })).status).toBe(409);
    expect((await api(ctx.app, ctx.owner, 'PUT', url, { ...input, clientKey: randomUUID() })).status).toBe(409);
    const publicUrl = '/api/public/drinks/' + link.split('/').pop();
    const details = await api(ctx.app, null, 'GET', publicUrl);
    expect(details.body).toEqual(input.details);
    const labels = await api(ctx.app, ctx.clerk, 'GET', labelUrl);
    expect(labels.body.labels.map((item: { drinkUrl?: string }) => item.drinkUrl)).toEqual([link, link]);
    const r = await printDoc({ type: 'cup_labels', orderNo }, tsplId);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await waitForDeviceJobs();
    expect((await getJob(r.body.id)).status).toBe('done');
    await new Promise((res) => setTimeout(res, 50));
    const text = new TextDecoder('gb18030').decode(tsplLabel.jobs.at(-1)!);
    expect(text.match(/SIZE 40 mm,30 mm/g)).toHaveLength(2);
    expect(text.match(/PRINT 1,1/g)).toHaveLength(2);
    expect(text).toContain('"柠檬茶"');
    expect(text.match(/REVERSE /g)).toHaveLength(2);
    expect(text.match(/BITMAP /g)).toHaveLength(4);
    expect(text).toContain('"A1"');
    expect(text).not.toContain('"桌台"');
    expect((await api(ctx.app, ctx.owner, 'PUT', url, { ...input, clientKey: randomUUID(), publish: false, version: 1 })).body.link).toBeNull();
    expect((await api(ctx.app, null, 'GET', publicUrl)).status).toBe(404);
    expect((await api(ctx.app, ctx.clerk, 'GET', labelUrl)).body.labels[0]).not.toHaveProperty('drinkUrl');
  });
  await step('按门店发布杯贴，草稿不影响出单、可以撤回和恢复', async () => {
    const url = '/api/admin/print-design/compact';
    const layout = originalLayout('compact');
    const get = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/cup-labels/' + orderNo)).body.prints?.compact;
    const update = (action: string, version: number) => api(ctx.app, ctx.owner, 'PUT', url, { clientKey: randomUUID(), action, version, layout, storeId: 1 });
    expect((await api(ctx.app, ctx.owner, 'GET', url)).body.draft).toEqual(layout);
    expect((await api(ctx.app, ctx.clerk, 'GET', url)).status).toBe(403);
    expect((await update('save', 0)).body.version).toBe(1);
    expect(await get()).toBeUndefined();
    expect((await update('save', 0)).status).toBe(409);
    layout.blocks[0]!.x = 10;
    expect((await update('publish', 1)).status).toBe(400);
    layout.blocks[0]!.x = 1.5;
    expect((await update('publish', 1)).status).toBe(200);
    expect(await get()).toEqual(layout);
    const response = await printDoc({ type: 'cup_labels', orderNo }, tsplId);
    expect(response.status).toBe(200);
    await waitForDeviceJobs();
    expect(tsplLabel.jobs.at(-1)!.includes('BITMAP 0,0,40,240,0,')).toBe(true);
    expect((await update('disable', 2)).status).toBe(200);
    expect(await get()).toBeUndefined();
    expect((await update('restore', 3)).status).toBe(200);
    expect(await get()).toEqual(layout);
    expect((await update('disable', 4)).status).toBe(200);
    const pending = { action: 'publish', layout, storeId: 1, version: 5, clientKey: randomUUID() };
    const cancelled = await api(ctx.app, ctx.owner, 'PUT', url, { ...pending, cancel: true });
    expect(cancelled.body.operation.cancelled).toBe(true);
    expect((await api(ctx.app, ctx.owner, 'PUT', url, pending)).body).toEqual(cancelled.body);
    expect(await get()).toBeUndefined();
  });
  await step('ESC/POS 标签机（TM-L100）登记 50×70 + 切纸与左边距后，发布 50×70 版式即自动生效', async () => {
    const l100Id = await device({
      code: 'LBL-SB-20',
      name: '水吧TM-L100',
      kind: 'label_printer',
      brand: '爱普生',
      model: 'TM-L100',
      host: escLabel.host,
      port: escLabel.port,
      options: { labelLanguage: 'escpos', labelWidthMm: 50, labelHeightMm: 70, labelCut: 'cut', labelLeftMarginMm: 4, labelGapMm: 2 },
    });
    const list = (await api(ctx.app, ctx.owner, 'GET', '/api/devices')).body as { id: number; options: Record<string, unknown> }[];
    expect(list.find((d) => d.id === l100Id)?.options).toMatchObject({
      labelLanguage: 'escpos',
      labelWidthMm: 50,
      labelHeightMm: 70,
      labelCut: 'cut',
      labelLeftMarginMm: 4,
      labelGapMm: 2,
    });
    await checkDevicesOnce(ctx);
    const portraitUrl = '/api/admin/print-design/portrait';
    const portraitLayout = originalLayout('portrait');
    const pub = await api(ctx.app, ctx.owner, 'PUT', portraitUrl, { clientKey: randomUUID(), action: 'publish', version: 0, layout: portraitLayout, storeId: 1 });
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    const before = escLabel.jobs.length;
    const res = await printDoc({ type: 'cup_labels', orderNo }, l100Id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await waitForDeviceJobs();
    expect((await getJob(res.body.id)).status).toBe('done');
    await new Promise((r) => setTimeout(r, 50));
    expect(escLabel.jobs.length).toBe(before + 1);
    const sent = escLabel.jobs.at(-1)!;
    expect(sent.includes(Buffer.from([0x1d, 0x76, 0x30, 0x00]))).toBe(true);
    expect(count(sent, Buffer.from([0x1d, 0x56, 0x42, 0x00]))).toBe(2);
    expect(count(sent, NEXT_LABEL)).toBe(0);
    expect((await api(ctx.app, ctx.owner, 'PUT', portraitUrl, { clientKey: randomUUID(), action: 'disable', version: 1, layout: portraitLayout, storeId: 1 })).status).toBe(200);
  });
  await step('杯贴不能打到小票机，别的单据不能打到标签机；没有这一单 404；要「打印单据到小票机」', async () => {
    const toReceipt = await printDoc({ type: 'cup_labels', orderNo }, receiptId);
    expect(toReceipt.status).toBe(422);
    expect(toReceipt.body.error).toMatchObject({ code: 'DEVICE_UNSUPPORTED', message: '杯贴只能打到标签打印机' });
    const today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
    const toLabel = await printDoc({ type: 'settlement', date: today }, escId);
    expect(toLabel.status).toBe(422);
    expect(toLabel.body.error.code).toBe('DEVICE_UNSUPPORTED');
    expect((await printDoc({ type: 'cup_labels', orderNo: 'NO-SUCH' }, escId)).status).toBe(404);
    expect((await printDoc({ type: 'cup_labels', orderNo }, escId, am)).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/print/queue')).body).toEqual([]);
  });
  await step('标签机离线时排队，恢复后补打（照样不切纸）；「本机打印」时拒绝', async () => {
    await escLabel.stop();
    await checkDevicesOnce(ctx, new Date(Date.now() + 6_000));
    const r = await printDoc({ type: 'cup_labels', orderNo }, escId);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe('waiting');
    const queue = (await api(ctx.app, ctx.clerk, 'GET', '/api/print/queue')).body as DeviceJob[];
    expect(queue.map((j) => [j.kind, j.status])).toEqual([['cup_label', 'waiting']]);
    const before = escLabel.jobs.length;
    await escLabel.start();
    await checkDevicesOnce(ctx);
    await resumeWaitingJobs(ctx);
    await waitForDeviceJobs();
    expect((await getJob(r.body.id)).status).toBe('done');
    await new Promise((res) => setTimeout(res, 50));
    expect(escLabel.jobs.length).toBe(before + 1);
    const buf = escLabel.jobs.at(-1)!;
    expect(count(buf, Buffer.from([0x1d, 0x56]))).toBe(0);
    expect(decodePrintedText(buf)).not.toContain('补打');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'local' })).status).toBe(200);
    const local = await printDoc({ type: 'cup_labels', orderNo }, escId);
    expect(local.status).toBe(422);
    expect(local.body.error.code).toBe('PRINT_MODE_LOCAL');
  });
});
