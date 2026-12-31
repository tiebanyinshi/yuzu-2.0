// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房单出纸与防漏单。
// 下单就登记、断网（打印机离线）等恢复补打且不过期、缺纸回补、发了一半的自动重打一次、横幅里的补打与「不用打了」、本机打印不出、后台配打印机。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DiningAdmin, KitchenBoard } from '../src/shared/dining';
import { kitchenAttentionItems, type KitchenPrintAlerts } from '../src/shared/kitchen-print';
import { checkDevicesOnce, resumeWaitingJobs, waitForDeviceJobs } from '../src/server/modules/devices';
import { dispatchKitchenTickets, kitchenPrintAlerts } from '../src/server/modules/kitchen-print';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext, settleDeviceJobs as settle } from './helpers';
import { checkinTag, seqTag, addItem } from './desk-kit';

let ctx: TestContext;
let cook: string;
let am: string;
let hot: MockPrinter;
let west: MockPrinter;
let tagNo = 0;
const item: Record<string, number> = {};
const station: Record<string, number> = {};
const printer: Record<string, number> = {};

const later = (ms: number) => new Date(Date.now() + ms);
const deps = () => ({ sql: ctx.sql, config: ctx.config });
const dispatch = (now?: Date) => dispatchKitchenTickets(deps(), { now });
const enter = async () => {
  const v = await checkinTag(ctx, seqTag('P', ++tagNo));
  return { id: v.id, code: v.tagCode };
};
/** 下一单，返回单号 */
const order = async (lines: { itemId: number; quantity: number; note?: string }[], total: number) => {
  const v = await enter();
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId: v.id, lines, expectedTotal: total });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const [k] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE visit_id = ${v.id} ORDER BY id DESC LIMIT 1`;
  return { orderNo: k!.orderNo, tag: v.code };
};
const tickets = (orderNo: string) =>
  ctx.sql<{ id: number; stationId: number; dismissedAt: Date | null }[]>`SELECT id, station_id, dismissed_at FROM kitchen_tickets WHERE order_no = ${orderNo} ORDER BY station_id`;
const ticketAt = async (orderNo: string, stationName: string) => (await tickets(orderNo)).find((t) => t.stationId === station[stationName])!;
const prints = (ticketId: number) =>
  ctx.sql<{ reason: string; jobId: number; status: string; errorCode: string | null; deviceId: number; createdBy: number }[]>`
    SELECT p.reason, j.id AS job_id, j.status, j.error_code, j.device_id, j.created_by
    FROM kitchen_ticket_prints p JOIN device_jobs j ON j.id = p.job_id WHERE p.ticket_id = ${ticketId} ORDER BY p.id`;
const alerts = async (cookie = cook) => (await api<KitchenBoard>(ctx.app, cookie, 'GET', '/api/kitchen')).body.print as KitchenPrintAlerts;
const setPrintMode = async (printMode: 'local' | 'network') => expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode })).status).toBe(200);
const printed = (p: MockPrinter, from: number) => p.texts().slice(from);

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'cook', displayName: '厨房', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'am', displayName: '客户经理', role: 'account_manager', password: PASSWORD, mustChangePassword: false });
  cook = await login(ctx.app, 'cook');
  am = await login(ctx.app, 'am');
  // 厨房单只走网口打印机（ZB11）：打印方式默认本机打印，这里改成网口
  await setPrintMode('network');
  hot = await startMockPrinter();
  west = await startMockPrinter();
  for (const [code, name, p] of [
    ['PRN-ZC-01', '中厨打印机', hot],
    ['PRN-XC-01', '西厨打印机', west],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/devices', { clientKey: randomUUID(), code, name, kind: 'printer', area: '后厨', connection: 'network', host: p.host, port: p.port });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    printer[name] = r.body.id;
  }
  await checkDevicesOnce(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, price] of [
    ['宫保鸡丁', 4800],
    ['黑椒牛排', 8800],
    ['柠檬茶', 1500],
  ] as const) {
    item[name] = await addItem(ctx, { name, category: '餐饮', price });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, firstCupFree: false })).status).toBe(200);
}, 60_000);
afterAll(async () => {
  await waitForDeviceJobs();
  await hot?.close();
  await west?.close();
  await ctx?.close();
});

describe('后台：档口配出单打印机', () => {
  it('新建、修改档口时选打印机；只能选小票打印机；可选的打印机列出来；水吧不配（不出纸单）', async () => {
    for (const [name, p] of [
      ['中厨', printer['中厨打印机']],
      ['西厨', null],
      ['水吧', null],
    ] as const) {
      const r = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name, printerDeviceId: p });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      station[name] = r.body.stations.find((s) => s.name === name)!.id;
    }
    const put = await api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['西厨']}`, {
      name: '西厨',
      sortOrder: 0,
      active: true,
      printerDeviceId: printer['西厨打印机'],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.stations.find((s) => s.name === '西厨')).toMatchObject({ printerDeviceId: printer['西厨打印机'], printerName: '西厨打印机', printerStatus: 'online' });
    expect(put.body.printers?.map((p) => p.name)).toEqual(expect.arrayContaining(['中厨打印机', '西厨打印机']));
    expect(put.body.printMode).toBe('network');
    // 改名、排序时不带打印机：原来配的不动
    const keep = await api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['西厨']}`, { name: '西厨', sortOrder: 1, active: true });
    expect(keep.body.stations.find((s) => s.name === '西厨')?.printerDeviceId).toBe(printer['西厨打印机']);
    // 标签机不是小票打印机（不列、不让选）；不存在的打印机
    const label = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
      clientKey: randomUUID(),
      code: 'LBL-ZC-01',
      name: '标签机',
      kind: 'label_printer',
      area: '后厨',
      connection: 'network',
      host: '10.0.0.9',
    });
    expect(label.status, JSON.stringify(label.body)).toBe(200);
    expect((await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.printers?.map((p) => p.name)).not.toContain('标签机');
    const bad = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['水吧']}`, { name: '水吧', sortOrder: 0, active: true, printerDeviceId: label.body.id });
    expect(bad.body.error.code).toBe('DEVICE_UNSUPPORTED');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['水吧']}`, { name: '水吧', sortOrder: 0, active: true, printerDeviceId: 999999 })).status).toBe(404);
    await mapItems(ctx, [
      { id: item['宫保鸡丁']!, stationId: station['中厨'] },
      { id: item['黑椒牛排']!, stationId: station['西厨'] },
      { id: item['柠檬茶']!, stationId: station['水吧'] },
    ]);
  });
});

test('下单出厨房单', async ({ step }) => {
  await step('下单就登记：配了打印机的档口各一张，不配的（水吧）不出；派发后按档口打出来，横幅里什么都没有', async () => {
    const h0 = hot.jobs.length;
    const w0 = west.jobs.length;
    const o = await order(
      [
        { itemId: item['宫保鸡丁']!, quantity: 2, note: '少辣' },
        { itemId: item['黑椒牛排']!, quantity: 1 },
        { itemId: item['柠檬茶']!, quantity: 1 },
      ],
      4800 * 2 + 8800 + 1500,
    );
    const list = await tickets(o.orderNo);
    expect(list.map((t) => t.stationId)).toEqual([station['中厨'], station['西厨']].sort((a, b) => a! - b!));
    expect(await dispatch()).toBe(2);
    await settle();
    const zc = printed(hot, h0);
    expect(zc).toHaveLength(1);
    for (const s of ['中厨', '厨 房 单', `手牌 ${o.tag}`, '宫保鸡丁', '×2', '少辣', '共 1 道 2 份']) expect(zc[0], s).toContain(s);
    expect(zc[0]).not.toContain('黑椒牛排');
    expect(zc[0]).not.toContain('柠檬茶');
    const xc = printed(west, w0);
    expect(xc).toHaveLength(1);
    expect(xc[0]).toContain('黑椒牛排');
    for (const t of list) expect((await prints(t.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'done']]);
    // 再派发：打过的不再打
    expect(await dispatch()).toBe(0);
    const a = await alerts();
    expect(a).toMatchObject({ localMode: false, printers: [], tickets: [] });
  });
  await step('打印方式是本机打印：不登记厨房单，横幅提示；改回网口照常', async () => {
    await setPrintMode('local');
    const o = await order([{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800);
    expect(await tickets(o.orderNo)).toHaveLength(0);
    expect((await alerts()).localMode).toBe(true);
    await setPrintMode('network');
    expect((await alerts()).localMode).toBe(false);
  });
});

test('断网、缺纸不漏单', async ({ step }) => {
  await step('打印机离线：单子先记着（等打印机恢复），横幅列出来；等多久都不过期；插回后自动补打', async () => {
    await hot.stop();
    await checkDevicesOnce(ctx);
    await checkDevicesOnce(ctx, later(6_000));
    const h0 = hot.jobs.length;
    const o = await order([{ itemId: item['宫保鸡丁']!, quantity: 3 }], 4800 * 3);
    const t = await ticketAt(o.orderNo, '中厨');
    expect(await dispatch()).toBeGreaterThanOrEqual(1);
    await settle();
    expect((await prints(t.id)).map((p) => p.status)).toEqual(['waiting']);
    const a = await alerts();
    expect(a.printers).toEqual([expect.objectContaining({ deviceId: printer['中厨打印机'], status: 'offline', stations: ['中厨'] })]);
    expect(a.tickets.find((x) => x.ticketId === t.id)).toMatchObject({ state: 'waiting', stationName: '中厨', dishes: 1, portions: 3, where: `手牌 ${o.tag}` });
    // 注意项（2026-12-15，docs/KITCHEN_ATTENTION.md）：设备编号、离线从什么时候开始；这张单归到中厨打印机那一条
    expect(a.printers[0]).toMatchObject({ deviceCode: 'PRN-ZC-01', since: expect.any(String) });
    // 离线是上面那一拍（往后挪了 6 秒的心跳）记的
    expect(Date.parse(a.printers[0]!.since!)).toBeGreaterThan(Date.now() - 60_000);
    expect(a.tickets.find((x) => x.ticketId === t.id)).toMatchObject({ printerId: printer['中厨打印机'], printerCode: 'PRN-ZC-01', printerName: '中厨打印机' });
    const zc = kitchenAttentionItems(a).find((i) => i.deviceId === printer['中厨打印机']);
    expect(zc).toMatchObject({ deviceCode: 'PRN-ZC-01', stations: ['中厨'], tickets: a.tickets.filter((x) => x.printerId === printer['中厨打印机']).length });
    expect(['offline', 'connect']).toContain(zc!.kind);
    expect(kitchenAttentionItems(a).filter((i) => i.kind === 'print_failed')).toEqual([]);
    // 两小时以后照旧等（ZB7：厨房单不过期）；派发也不重复建
    const r = await resumeWaitingJobs(deps(), { now: later(2 * 60 * 60_000) });
    expect(r.expired).toBe(0);
    expect((await prints(t.id)).map((p) => p.status)).toEqual(['waiting']);
    expect(await dispatch()).toBe(0);
    // 插回：恢复在线后按顺序补打
    await hot.start();
    await checkDevicesOnce(ctx);
    await resumeWaitingJobs(deps());
    await settle();
    expect((await prints(t.id)).map((p) => p.status)).toEqual(['done']);
    const out = printed(hot, h0);
    expect(out.some((x) => x.includes('宫保鸡丁') && x.includes('×3'))).toBe(true);
    expect((await alerts()).tickets.find((x) => x.ticketId === t.id)).toBeUndefined();
  });
  await step('缺纸回补：缺纸前 2 分钟内打完的厨房单再排一次，换好纸一起补打，单头写可能重复；不重复排', async () => {
    const o = await order([{ itemId: item['宫保鸡丁']!, quantity: 1, note: '不要花生' }], 4800);
    const t = await ticketAt(o.orderNo, '中厨');
    await dispatch();
    await settle();
    expect((await prints(t.id)).map((p) => p.status)).toEqual(['done']);
    hot.setMode('paper_out');
    await checkDevicesOnce(ctx);
    expect(await dispatch()).toBeGreaterThanOrEqual(1);
    await settle();
    expect((await prints(t.id)).map((p) => [p.reason, p.status])).toEqual([
      ['first', 'done'],
      ['paper_out', 'waiting'],
    ]);
    const a = await alerts();
    expect(a.printers[0]).toMatchObject({ deviceId: printer['中厨打印机'], code: 'DEVICE_PAPER_OUT', label: '缺纸' });
    expect(a.tickets.find((x) => x.ticketId === t.id)).toMatchObject({ state: 'waiting', code: 'DEVICE_PAPER_OUT' });
    // 再派发：已经排了补打，不再排
    await dispatch();
    expect(await prints(t.id)).toHaveLength(2);
    const h0 = hot.jobs.length;
    hot.setMode('normal');
    await checkDevicesOnce(ctx);
    await resumeWaitingJobs(deps());
    await settle();
    expect((await prints(t.id)).map((p) => p.status)).toEqual(['done', 'done']);
    const again = printed(hot, h0).find((x) => x.includes('不要花生'))!;
    expect(again).toContain('缺纸前后的单，可能重复');
    // 换好纸以后：不再回补
    expect(await dispatch()).toBe(0);
  });
  await step('缺纸卡死（TCP 能连但 0 回复）：下单前状态复核拦截并进等恢复队列，不误判中断也不漏单；装纸后按顺序补打且无重复', async () => {
    // 先确保中厨打印机被识别为支持状态回包的机型并处于在线
    hot.setMode('normal');
    await checkDevicesOnce(ctx);
    const before = await order([{ itemId: item['宫保鸡丁']!, quantity: 1, note: '缺纸前刚打完' }], 4800);
    const beforeTicket = await ticketAt(before.orderNo, '中厨');
    await dispatch();
    await settle();
    expect((await prints(beforeTicket.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'done']]);

    // 打印机突然进入缺纸卡死（尚未轮到心跳发现时，新单立即下达）
    hot.setMode('silent_stall');
    const during1 = await order([{ itemId: item['宫保鸡丁']!, quantity: 2, note: '缺纸期间单1' }], 4800 * 2);
    const during2 = await order([{ itemId: item['宫保鸡丁']!, quantity: 3, note: '缺纸期间单2' }], 4800 * 3);
    const t1 = await ticketAt(during1.orderNo, '中厨');
    const t2 = await ticketAt(during2.orderNo, '中厨');
    await dispatch();
    await settle();
    // 发前复核识别到缺纸卡死：设备标缺纸故障，两单都安全进入 waiting（不是 failed/DEVICE_INTERRUPTED）
    expect((await prints(t1.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'waiting']]);
    expect((await prints(t2.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'waiting']]);
    const a = await alerts();
    expect(a.printers.find((p) => p.deviceId === printer['中厨打印机'])).toMatchObject({ status: 'error', code: 'DEVICE_PAPER_OUT' });

    // 再派发一次：触发缺纸前 2 分钟内已打完单据的缺纸回补，同时缺纸期间的两单不重复排队
    await dispatch();
    await settle();
    expect((await prints(beforeTicket.id)).map((p) => [p.reason, p.status])).toEqual([
      ['first', 'done'],
      ['paper_out', 'waiting'],
    ]);
    expect(await prints(t1.id)).toHaveLength(1);
    expect(await prints(t2.id)).toHaveLength(1);

    // 换上新纸：心跳识别恢复在线，等恢复队列按顺序逐张补打，每张只出 1 次，无「上一次可能没打完」重复单
    const h0 = hot.jobs.length;
    hot.setMode('normal');
    await checkDevicesOnce(ctx);
    await resumeWaitingJobs(deps());
    await settle();
    expect((await prints(t1.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'done']]);
    expect((await prints(t2.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'done']]);
    expect((await prints(beforeTicket.id)).map((p) => [p.reason, p.status])).toEqual([
      ['first', 'done'],
      ['paper_out', 'done'],
    ]);
    const out = printed(hot, h0);
    expect(out.filter((x) => x.includes('缺纸期间单1'))).toHaveLength(1);
    expect(out.filter((x) => x.includes('缺纸期间单2'))).toHaveLength(1);
    expect(out.filter((x) => x.includes('缺纸前刚打完'))).toHaveLength(1);
    expect(out.some((x) => x.includes('上一次可能没打完'))).toBe(false);
    expect(await dispatch()).toBe(0);
  });
  await step('打到一半断纸中断：立刻复探标缺纸故障，自动补打安全落入等恢复队列而非白白再次失败，装纸后必打一次', async () => {
    // 专门建一台模拟「打到一半突然缺纸卡死」的打印机：第 1 次探测与发前探测正常回状态，收到打印字节即复位并进入无回复状态，装纸后恢复
    let stalled = false;
    const printedAfter: Buffer[] = [];
    const midSrv = (await import('node:net')).default.createServer((socket) => {
      socket.on('error', () => {});
      const chunks: Buffer[] = [];
      socket.on('data', (d) => {
        // 状态查询（9 字节 DLE EOT 1/2/4）
        if (d.length === 9 && d[0] === 0x10 && d[1] === 0x04) {
          if (!stalled) socket.write(Buffer.from([0x16, 0x12, 0x12]));
          return;
        }
        if (!stalled) {
          // 首次收到打印字节时模拟打到一半缺纸断开，随后卡死不再回状态
          stalled = true;
          socket.resetAndDestroy();
          return;
        }
        chunks.push(d);
      });
      socket.on('end', () => {
        if (chunks.length) printedAfter.push(Buffer.concat(chunks));
        socket.end();
      });
    });
    await new Promise<void>((r) => midSrv.listen(0, '127.0.0.1', () => r()));
    const midPort = (midSrv.address() as import('node:net').AddressInfo).port;
    const origPrinterId = printer['西厨打印机']!;
    try {
      const dev = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
        clientKey: randomUUID(),
        code: 'PRN-MID-01',
        name: '半途缺纸测试机',
        kind: 'printer',
        area: '后厨',
        connection: 'network',
        host: '127.0.0.1',
        port: midPort,
      });
      expect(dev.status, JSON.stringify(dev.body)).toBe(200);
      const midId = dev.body.id as number;
      await checkDevicesOnce(ctx);
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['西厨']}`, { name: '西厨', sortOrder: 1, active: true, printerDeviceId: midId })).status).toBe(200);

      const o = await order([{ itemId: item['黑椒牛排']!, quantity: 1, note: '半途断纸必补' }], 8800);
      const t = await ticketAt(o.orderNo, '西厨');
      await dispatch();
      await settle();
      // 第一次发送中途断纸记 DEVICE_INTERRUPTED，同时立刻复探已把打印机标为缺纸故障
      expect((await prints(t.id)).map((p) => [p.reason, p.status, p.errorCode])).toEqual([['first', 'failed', 'DEVICE_INTERRUPTED']]);
      expect((await alerts()).printers.find((p) => p.deviceId === midId)).toMatchObject({ status: 'error', code: 'DEVICE_PAPER_OUT' });

      // 下一轮派发自动排入 interrupted 补打：因为设备已标缺纸，安全进入 waiting（不会在没纸时直接失败消耗掉唯一自动补打机会）
      await dispatch();
      await settle();
      expect((await prints(t.id)).map((p) => [p.reason, p.status])).toEqual([
        ['first', 'failed'],
        ['interrupted', 'waiting'],
      ]);

      // 装好纸恢复：只补打 1 次并成功出纸
      stalled = false;
      // 恢复后打印模式切换为正常收单
      midSrv.removeAllListeners('connection');
      midSrv.on('connection', (socket) => {
        socket.on('error', () => {});
        const chunks: Buffer[] = [];
        socket.on('data', (d) => {
          if (d.length === 9 && d[0] === 0x10 && d[1] === 0x04) {
            socket.write(Buffer.from([0x16, 0x12, 0x12]));
            return;
          }
          chunks.push(d);
        });
        socket.on('end', () => {
          if (chunks.length) printedAfter.push(Buffer.concat(chunks));
          socket.end();
        });
      });
      await checkDevicesOnce(ctx);
      await resumeWaitingJobs(deps());
      await settle();
      expect((await prints(t.id)).map((p) => [p.reason, p.status])).toEqual([
        ['first', 'failed'],
        ['interrupted', 'done'],
      ]);
      expect(printedAfter).toHaveLength(1);
    } finally {
      await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['西厨']}`, { name: '西厨', sortOrder: 1, active: true, printerDeviceId: origPrinterId });
      await new Promise<void>((r) => midSrv.close(() => r()));
    }
  });
  await step('发了一半（重启时还在发）：自动重打一次，单头写上一次可能没打完；再不行进横幅等人处理', async () => {
    const o = await order([{ itemId: item['黑椒牛排']!, quantity: 2 }], 8800 * 2);
    const t = await ticketAt(o.orderNo, '西厨');
    await dispatch();
    await settle();
    const [first] = await prints(t.id);
    // 模拟：重启时这张还在发（recoverJobs 记成 DEVICE_INTERRUPTED）
    await ctx.sql`UPDATE device_jobs SET status = 'failed', error_code = 'DEVICE_INTERRUPTED' WHERE id = ${first!.jobId}`;
    const w0 = west.jobs.length;
    expect(await dispatch()).toBe(1);
    await settle();
    expect((await prints(t.id)).map((p) => [p.reason, p.status])).toEqual([
      ['first', 'failed'],
      ['interrupted', 'done'],
    ]);
    expect(printed(west, w0)[0]).toContain('上一次可能没打完');
    // 自动重打的那一次也没打完：不再自动打，横幅里等人点
    const second = (await prints(t.id))[1]!;
    await ctx.sql`UPDATE device_jobs SET status = 'failed', error_code = 'DEVICE_INTERRUPTED' WHERE id = ${second.jobId}`;
    expect(await dispatch()).toBe(0);
    expect((await alerts()).tickets.find((x) => x.ticketId === t.id)).toMatchObject({ state: 'failed', code: 'DEVICE_INTERRUPTED', prints: 2 });
  });
});

describe('应用在首次派发前停机', () => {
  it('超过一天仍可看到待打的活单，恢复并行只出一次，已打、取消、已忽略的都不补打', async () => {
    const place = async () => {
      const o = await order([{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800);
      return { ...o, ticket: await ticketAt(o.orderNo, '中厨') };
    };
    const finished = await place();
    await dispatch();
    await settle();
    expect((await prints(finished.ticket.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'done']]);

    const pending = await place();
    const canceled = await place();
    const ignored = await place();
    const [dish] = await ctx.sql<{ billLineId: number }[]>`SELECT bill_line_id FROM kitchen_items WHERE order_no = ${canceled.orderNo}`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${dish!.billLineId}/void`, { reason: '合成退菜' })).status).toBe(200);
    expect((await api(ctx.app, cook, 'POST', `/api/kitchen/tickets/${ignored.ticket.id}/dismiss`, { clientKey: randomUUID() })).status).toBe(200);
    for (const o of [pending, canceled, ignored]) expect(await prints(o.ticket.id)).toEqual([]);

    const resumedAt = later(25 * 60 * 60_000);
    const firstAlerts = (await kitchenPrintAlerts(ctx.sql, resumedAt)).tickets;
    expect.soft(firstAlerts.find((t) => t.ticketId === pending.ticket.id)?.state).toBe('unsent');
    for (const o of [finished, canceled, ignored]) expect(firstAlerts.some((t) => t.ticketId === o.ticket.id)).toBe(false);

    const received = hot.jobs.length;
    await Promise.all([dispatch(resumedAt), dispatch(resumedAt), dispatch(resumedAt)]);
    await settle();
    expect.soft((await prints(pending.ticket.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'done']]);
    expect.soft(printed(hot, received)).toHaveLength(1);
    expect(await dispatch(resumedAt)).toBe(0);
    expect((await prints(finished.ticket.id)).map((p) => [p.reason, p.status])).toEqual([['first', 'done']]);
    for (const o of [canceled, ignored]) expect(await prints(o.ticket.id)).toEqual([]);
    expect((await kitchenPrintAlerts(ctx.sql, resumedAt)).tickets.some((t) => t.ticketId === pending.ticket.id)).toBe(false);
  });
});

test('横幅里的补打与「不用打了」', async ({ step }) => {
  await step('补打：同一个编号只打一张，可以改打到别台；没有厨房、点单权限的不能按', async () => {
    const o = await order([{ itemId: item['黑椒牛排']!, quantity: 1, note: '七分熟' }], 8800);
    const t = await ticketAt(o.orderNo, '西厨');
    await dispatch();
    await settle();
    await ctx.sql`UPDATE device_jobs SET status = 'failed', error_code = 'DEVICE_FAULT' WHERE id = ${(await prints(t.id))[0]!.jobId}`;
    expect((await alerts()).tickets.find((x) => x.ticketId === t.id)?.state).toBe('failed');
    expect((await api(ctx.app, am, 'POST', `/api/kitchen/tickets/${t.id}/reprint`, { clientKey: randomUUID() })).status).toBe(403);
    const key = randomUUID();
    const h0 = hot.jobs.length;
    const r = await api(ctx.app, cook, 'POST', `/api/kitchen/tickets/${t.id}/reprint`, { clientKey: key, deviceId: printer['中厨打印机'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await settle();
    // 没收到结果再点：同一个编号，不多打
    expect((await api(ctx.app, cook, 'POST', `/api/kitchen/tickets/${t.id}/reprint`, { clientKey: key, deviceId: printer['中厨打印机'] })).status).toBe(200);
    await settle();
    const list = await prints(t.id);
    expect(list.map((p) => p.reason)).toEqual(['first', 'manual']);
    expect(list[1]).toMatchObject({ status: 'done', deviceId: printer['中厨打印机'] });
    const out = printed(hot, h0);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('七分熟');
    expect(out[0]).toContain('【补打】');
    expect((await alerts()).tickets.find((x) => x.ticketId === t.id)).toBeUndefined();
    // 同一个编号改打到别台、用到别的厨房单：拒绝
    expect((await api(ctx.app, cook, 'POST', `/api/kitchen/tickets/${t.id}/reprint`, { clientKey: key, deviceId: printer['西厨打印机'] })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    const other = await order([{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800);
    const ot = await ticketAt(other.orderNo, '中厨');
    expect((await api(ctx.app, cook, 'POST', `/api/kitchen/tickets/${ot.id}/reprint`, { clientKey: key })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    await dispatch();
    await settle();
  });
  await step('不用打了：排着、等恢复的那一次一起取消，之后恢复也不补打；重提照样成功；之后不能再补打', async () => {
    await west.stop();
    await checkDevicesOnce(ctx);
    await checkDevicesOnce(ctx, later(6_000));
    const o = await order([{ itemId: item['黑椒牛排']!, quantity: 1 }], 8800);
    const t = await ticketAt(o.orderNo, '西厨');
    await dispatch();
    expect((await prints(t.id)).map((p) => p.status)).toEqual(['waiting']);
    expect((await api(ctx.app, am, 'POST', `/api/kitchen/tickets/${t.id}/dismiss`, { clientKey: randomUUID() })).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/tickets/${t.id}/dismiss`, {})).status).toBe(400);
    const key = randomUUID();
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/tickets/${t.id}/dismiss`, { clientKey: key })).status).toBe(200);
    // 没收到结果原样重提、别人再点一次：照样成功，只记一次
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/tickets/${t.id}/dismiss`, { clientKey: key })).status).toBe(200);
    expect((await api(ctx.app, cook, 'POST', `/api/kitchen/tickets/${t.id}/dismiss`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await prints(t.id)).map((p) => p.status)).toEqual(['canceled']);
    expect((await ticketAt(o.orderNo, '西厨')).dismissedAt).not.toBeNull();
    expect((await alerts()).tickets.find((x) => x.ticketId === t.id)).toBeUndefined();
    expect((await api(ctx.app, cook, 'POST', `/api/kitchen/tickets/${t.id}/reprint`, { clientKey: randomUUID() })).body.error.code).toBe('TICKET_DISMISSED');
    // 同一个编号用到别的厨房单：拒绝
    const other = await order([{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800);
    const ot = await ticketAt(other.orderNo, '中厨');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/tickets/${ot.id}/dismiss`, { clientKey: key })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await ticketAt(other.orderNo, '中厨')).dismissedAt).toBeNull();
    const w0 = west.jobs.length;
    await west.start();
    await checkDevicesOnce(ctx);
    await resumeWaitingJobs(deps());
    await dispatch();
    await settle();
    expect(printed(west, w0).some((x) => x.includes(o.tag))).toBe(false);
    // 「不用打了」留了审计
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'kitchen_ticket_dismissed' AND target_id = ${t.id}`;
    expect(audit!.n).toBe(1);
  });
  await step('厨房单只追加：打印记录不能改、厨房单不能删', async () => {
    const [t] = await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_tickets ORDER BY id LIMIT 1`;
    await expect(ctx.sql`DELETE FROM kitchen_tickets WHERE id = ${t!.id}`).rejects.toThrow();
    await expect(ctx.sql`UPDATE kitchen_ticket_prints SET reason = 'manual' WHERE ticket_id = ${t!.id}`).rejects.toThrow();
    await expect(ctx.sql`UPDATE kitchen_tickets SET order_no = 'X' WHERE id = ${t!.id}`).rejects.toThrow();
    // 「不用打了」只记一次：记过的不能再改经办人、时间
    const [d] = await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_tickets WHERE dismissed_at IS NOT NULL LIMIT 1`;
    await expect(ctx.sql`UPDATE kitchen_tickets SET dismissed_at = now() - interval '1 hour' WHERE id = ${d!.id}`).rejects.toThrow();
  });
});

describe('Codex #275 第 1 轮', () => {
  /** 打印机当成离线（不动模拟打印机），派发出一张「等打印机恢复」的厨房单，返回厨房单与那一次打印任务 */
  const waitingTicket = async () => {
    await ctx.sql`UPDATE devices SET status = 'offline' WHERE id = ${printer['中厨打印机']!}`;
    const o = await order([{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800);
    const t = await ticketAt(o.orderNo, '中厨');
    await dispatch();
    const [p] = await prints(t.id);
    expect(p?.status).toBe('waiting');
    return { t, jobId: Number(p!.jobId) };
  };
  /** 模拟发送线程：打印机 FOR SHARE → 任务改成发送中，锁着不放；返回放手的函数 */
  const claimBySender = async (jobId: number) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let claimed!: () => void;
    const ready = new Promise<void>((r) => (claimed = r));
    const holder = ctx.sql.begin(async (tx) => {
      await tx`SELECT 1 FROM devices WHERE id = ${printer['中厨打印机']!} FOR SHARE`;
      await tx`UPDATE device_jobs SET status = 'sending', started_at = now() WHERE id = ${jobId}`;
      claimed();
      await gate;
    });
    await ready;
    return async () => {
      release();
      await holder;
    };
  };
  const finishSending = (jobId: number) =>
    ctx.sql`UPDATE device_jobs SET status = 'failed', error_code = 'DEVICE_FAULT', error_message = '用例收尾', finished_at = now() WHERE id = ${jobId} AND status = 'sending'`;

  test('补打、取消与发送并发', async ({ step }) => {
    await step('补打与发送线程同时：等发送线程放手后按锁住的状态（发送中）拒绝，不多出一张', async () => {
      const { t, jobId } = await waitingTicket();
      const release = await claimBySender(jobId);
      const pending = api(ctx.app, cook, 'POST', `/api/kitchen/tickets/${t.id}/reprint`, { clientKey: randomUUID() });
      await new Promise((r) => setTimeout(r, 300));
      await release();
      const r = await pending;
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.error.code).toBe('TICKET_PRINTING');
      expect((await prints(t.id)).map((p) => p.status)).toEqual(['sending']);
      await finishSending(jobId);
      await checkDevicesOnce(ctx);
    });
    await step('「不用打了」与发送线程同时：正在发的不让点（发不成会回到等恢复、照样打出来），没记「不用打了」', async () => {
      const { t, jobId } = await waitingTicket();
      const release = await claimBySender(jobId);
      const pending = api(ctx.app, cook, 'POST', `/api/kitchen/tickets/${t.id}/dismiss`, { clientKey: randomUUID() });
      await new Promise((r) => setTimeout(r, 300));
      await release();
      const r = await pending;
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.error.code).toBe('TICKET_PRINTING');
      const [row] = await ctx.sql<{ dismissedAt: Date | null }[]>`SELECT dismissed_at FROM kitchen_tickets WHERE id = ${t.id}`;
      expect(row!.dismissedAt).toBeNull();
      await finishSending(jobId);
      await checkDevicesOnce(ctx);
    });
  });

  test('旧单积压与跨店打印机分配', async ({ step }) => {
    await step('派不出去的旧单不占满一页：停用的打印机攒了一页以上的单，别的档口新下的照样派出去；启用后旧单补上', async () => {
      await checkDevicesOnce(ctx);
      await ctx.sql`UPDATE devices SET enabled = false WHERE id = ${printer['西厨打印机']!}`;
      const stuck: { orderNo: string; tag: string }[] = [];
      for (let i = 0; i < 3; i += 1) stuck.push(await order([{ itemId: item['黑椒牛排']!, quantity: 1 }], 8800));
      const fresh = await order([{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800);
      // 一页两张：停用的那台的单子要是进了候选，就会每一轮占满一页，后下的中厨单永远轮不到
      await dispatchKitchenTickets(deps(), { pageSize: 2 });
      await settle();
      expect((await prints((await ticketAt(fresh.orderNo, '中厨')).id)).map((p) => p.status)).toEqual(['done']);
      for (const o of stuck) expect(await prints((await ticketAt(o.orderNo, '西厨')).id)).toEqual([]);
      // 注意项：停用的那台一条「已停用」；攒着的单还没打过，按路线归到它（编号、名称另查出来）
      const a = await kitchenPrintAlerts(ctx.sql, later(20_000));
      expect(a.printers.find((p) => p.deviceId === printer['西厨打印机'])).toMatchObject({ deviceCode: 'PRN-XC-01', status: 'disabled', since: expect.any(String) });
      const mine = a.tickets.filter((t) => stuck.some((o) => o.orderNo === t.orderNo));
      expect(mine).toHaveLength(3);
      for (const t of mine) expect(t).toMatchObject({ state: 'unsent', deviceId: null, printerId: printer['西厨打印机'], printerCode: 'PRN-XC-01', printerName: '西厨打印机' });
      const xc = kitchenAttentionItems(a).find((i) => i.deviceId === printer['西厨打印机']);
      expect(xc).toMatchObject({ kind: 'disabled', deviceCode: 'PRN-XC-01', tickets: a.tickets.filter((t) => t.printerId === printer['西厨打印机']).length });
      expect(xc!.tickets).toBeGreaterThanOrEqual(3);
      await ctx.sql`UPDATE devices SET enabled = true WHERE id = ${printer['西厨打印机']!}`;
      await dispatchKitchenTickets(deps(), { pageSize: 2 });
      await settle();
      for (const o of stuck) expect((await prints((await ticketAt(o.orderNo, '西厨')).id)).map((p) => p.status)).toEqual(['done']);
    });
    await step('出单打印机按门店配：第二家店给同一个档口配自己的打印机，不覆盖本店的；本店下的单照旧打到本店那台', async () => {
      const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '厨房单二店主体' });
      expect(entity.status, JSON.stringify(entity.body)).toBe(201);
      const store2 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'KT2', name: '厨房单二店', entityId: entity.body.id });
      expect(store2.status, JSON.stringify(store2.body)).toBe(201);
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: store2.body.id })).status).toBe(200);
      try {
        const dev = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
          clientKey: randomUUID(),
          code: 'PRN-ZC-02',
          name: '二店中厨打印机',
          kind: 'printer',
          area: '后厨',
          connection: 'network',
          host: '10.0.0.20',
          port: 9100,
        });
        expect(dev.status, JSON.stringify(dev.body)).toBe(200);
        // 本店的打印机在二店选不了
        const other = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['中厨']}`, { name: '中厨', sortOrder: 0, active: true, printerDeviceId: printer['中厨打印机'] });
        expect(other.status, JSON.stringify(other.body)).toBe(404);
        const put = await api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['中厨']}`, { name: '中厨', sortOrder: 0, active: true, printerDeviceId: dev.body.id });
        expect(put.status, JSON.stringify(put.body)).toBe(200);
        expect(put.body.stations.find((s) => s.name === '中厨')).toMatchObject({ printerDeviceId: dev.body.id, printerName: '二店中厨打印机' });
        // 西厨在二店没配：不出纸单（本店配的不带过来）
        expect(put.body.stations.find((s) => s.name === '西厨')?.printerDeviceId).toBeNull();
      } finally {
        expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
      }
      const mine = await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining');
      expect(mine.body.stations.find((s) => s.name === '中厨')).toMatchObject({ printerDeviceId: printer['中厨打印机'], printerName: '中厨打印机' });
      const o = await order([{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800);
      const t = await ticketAt(o.orderNo, '中厨');
      await dispatch();
      await settle();
      expect((await prints(t.id)).map((p) => [Number(p.deviceId), p.status])).toEqual([[printer['中厨打印机'], 'done']]);
    });
  });
});
