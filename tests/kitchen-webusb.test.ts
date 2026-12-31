// 重点观察：商米 D3 谷歌浏览器 WebUSB 直连双水吧出单机、送房总单、最小化离线补打与发送中断回补；到期 2027-03-01；来源 PR #1214
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { BarWebUsbPollResponse, BarWebUsbStatus } from '../src/shared/kitchen-webusb';
import { decodePrintedText } from '../src/server/devices/escpos';
import { startMockPrinter } from '../src/server/devices/mock-printer';
import { checkDevicesOnce, resumeWaitingJobs, waitForDeviceJobs } from '../src/server/modules/devices';
import { dispatchKitchenTickets } from '../src/server/modules/kitchen-print';
import { createStaff } from '../src/server/modules/staff';
import { addItem, checkinTag, seqTag } from './desk-kit';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let entStaff: string;
let tagSeq = 0;

const coffeeClientId = randomUUID();
const milkTeaClientId = randomUUID();

const stationIds: Record<string, number> = {};
const itemIds: Record<string, number> = {};

function decodePayload(base64: string): Buffer {
  return Buffer.from(base64, 'base64');
}

beforeAll(async () => {
  ctx = await setup();
  // 创建娱乐部一线员工账号（仅有吧台出品/点单权限，无后台设备管理权限）
  await createStaff(ctx.sql, {
    username: 'ent.bar.usb',
    displayName: '水吧员小陈',
    role: 'clerk',
    position: 'ent.staff',
    password: PASSWORD,
    mustChangePassword: false,
  });
  entStaff = await login(ctx.app, 'ent.bar.usb');

  // 保持门店默认「本机打印（local）」模式，验证浏览器 WebUSB 直连出单不受 local 模式阻断
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'local' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, firstCupFree: false, fruitFree: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'U', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);

  // 建 3 个吧台档口 + 1 个中厨档口
  for (const [name, outlet] of [
    ['水吧-咖啡', 'water'],
    ['水吧-奶茶', 'water'],
    ['果吧', 'fruit'],
    ['热菜测试口', 'restaurant'],
  ] as const) {
    const r = await api<{ stations: { id: number; name: string }[] }>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', {
      name,
      outlet,
      sortOrder: 10,
      active: true,
      printerDeviceId: null,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    stationIds[name] = Number(r.body.stations.find((s) => s.name === name)!.id);
  }

  // 建对应商品并归入各自档口
  for (const [name, category, outlet, stationName, price] of [
    ['冰美式', '水吧', 'water', '水吧-咖啡', 2800],
    ['杨枝甘露', '水吧', 'water', '水吧-奶茶', 3200],
    ['鲜切西瓜', '果吧', 'fruit', '果吧', 1800],
    ['小炒黄牛肉', '餐饮', 'restaurant', '热菜测试口', 5800],
  ] as const) {
    const id = await addItem(ctx, { name, category, price });
    itemIds[name] = id;
    await ctx.sql`
      UPDATE service_items
      SET dining_outlet = ${outlet}, dining_group = ${stationName}, station_id = ${stationIds[stationName]!}
      WHERE id = ${id}`;
  }
}, 60_000);

afterAll(async () => {
  await waitForDeviceJobs();
  await ctx?.close();
});

describe('水吧果吧谷歌浏览器 WebUSB 直连自动接单出单', () => {
  test('娱乐部员工可在吧台页绑定两台商米 USB 出单机，且禁止越界绑后厨档口', async () => {
    // 越界绑定热菜档口被拒
    const bad = await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/bind', {
      clientKey: randomUUID(),
      clientId: coffeeClientId,
      stationIds: [stationIds['热菜测试口']!],
      barMaster: false,
      enabled: true,
    });
    expect(bad.status).toBe(422);

    // 商米 D3 #1 绑定「水吧-咖啡」
    const bind1 = await api<BarWebUsbStatus>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/bind', {
      clientKey: randomUUID(),
      clientId: coffeeClientId,
      stationIds: [stationIds['水吧-咖啡']!],
      barMaster: false,
      enabled: true,
      hardware: { vid: '0x04B8', pid: '0x0E28', product: 'EPSON TM-T83III', serial: 'X5ZF015772' },
    });
    expect(bind1.status, JSON.stringify(bind1.body)).toBe(200);
    expect(bind1.body.device?.name).toBe('水吧-咖啡 USB 出单机');
    expect(bind1.body.stations.find((s) => s.name === '水吧-咖啡')?.mine).toBe(true);

    // 商米 D3 #2 绑定「水吧-奶茶」并兼打「包房/平板水吧果吧总单」
    const bind2 = await api<BarWebUsbStatus>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/bind', {
      clientKey: randomUUID(),
      clientId: milkTeaClientId,
      stationIds: [stationIds['水吧-奶茶']!],
      barMaster: true,
      enabled: true,
      hardware: { vid: '0x04B8', pid: '0x0E28', product: 'EPSON TM-T83III', serial: 'X5ZF015773' },
    });
    expect(bind2.status, JSON.stringify(bind2.body)).toBe(200);
    expect(bind2.body.device?.name).toBe('水吧-奶茶 USB 出单机');
    expect(bind2.body.barMaster.mine).toBe(true);

    // 切为通用文本版式便于直接解码校验票面文字（同时不影响 80mm 切刀指令校验）
    await ctx.sql`
      UPDATE devices SET options = options || '{"touchill": false}'::jsonb
      WHERE id IN (${bind1.body.device!.id}, ${bind2.body.device!.id})`;
  });

  test('一键试打：吧台员工点试打即可拉取到完整 ESC/POS 测试页并回执完成', async () => {
    const t = await api<{ jobId: number }>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/test', {
      clientKey: randomUUID(),
      clientId: coffeeClientId,
    });
    expect(t.status, JSON.stringify(t.body)).toBe(200);

    const poll = await api<BarWebUsbPollResponse>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/poll', {
      clientId: coffeeClientId,
      usbReady: true,
    });
    expect(poll.status).toBe(200);
    expect(poll.body.job?.jobId).toBe(t.body.jobId);
    expect(poll.body.job?.kind).toBe('test_page');
    const text = decodePrintedText(decodePayload(poll.body.job!.payloadBase64));
    expect(text).toContain('打印测试页');
    expect(text).toContain('水吧-咖啡 USB 出单机');

    const ack = await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/ack', {
      clientId: coffeeClientId,
      jobId: t.body.jobId,
      ok: true,
    });
    expect(ack.status).toBe(200);
  });

  test('吧台现场自取单：咖啡机只出咖啡、奶茶机只出奶茶，免费水果不出单且不出送房总单', async () => {
    const v = await checkinTag(ctx, seqTag('U', ++tagSeq));
    const r = await api(ctx.app, entStaff, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      lines: [
        { itemId: itemIds['冰美式'], quantity: 1, note: '少冰' },
        { itemId: itemIds['杨枝甘露'], quantity: 1 },
        { itemId: itemIds['鲜切西瓜'], quantity: 1 },
      ],
      expectedTotal: 7800,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);

    const pCoffee = await api<BarWebUsbPollResponse>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/poll', {
      clientId: coffeeClientId,
      usbReady: true,
    });
    expect(pCoffee.body.job).not.toBeNull();
    const coffeeText = decodePrintedText(decodePayload(pCoffee.body.job!.payloadBase64));
    expect(coffeeText).toContain('水吧-咖啡');
    expect(coffeeText).toContain('冰美式');
    expect(coffeeText).not.toContain('杨枝甘露');
    expect(coffeeText).not.toContain('鲜切西瓜');
    await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/ack', { clientId: coffeeClientId, jobId: pCoffee.body.job!.jobId, ok: true });

    const pTea = await api<BarWebUsbPollResponse>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/poll', {
      clientId: milkTeaClientId,
      usbReady: true,
    });
    expect(pTea.body.job).not.toBeNull();
    expect(pTea.body.remaining).toBe(0);
    const teaText = decodePrintedText(decodePayload(pTea.body.job!.payloadBase64));
    expect(teaText).toContain('水吧-奶茶');
    expect(teaText).toContain('杨枝甘露');
    expect(teaText).not.toContain('冰美式');
    expect(teaText).not.toContain('鲜切西瓜');
    await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/ack', { clientId: milkTeaClientId, jobId: pTea.body.job!.jobId, ok: true });
  });

  test('包房送房单：咖啡机出咖啡分单，奶茶机同时出奶茶分单与含免费水果的水吧果吧送房总单', async () => {
    const v = await checkinTag(ctx, seqTag('U', ++tagSeq));
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F206',
      lines: [
        { itemId: itemIds['冰美式'], quantity: 1 },
        { itemId: itemIds['杨枝甘露'], quantity: 2 },
        { itemId: itemIds['鲜切西瓜'], quantity: 1 },
      ],
      expectedTotal: 11000,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);

    // 咖啡机只出 1 张冰美式
    const c1 = await api<BarWebUsbPollResponse>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/poll', {
      clientId: coffeeClientId,
      usbReady: true,
    });
    expect(c1.body.job).not.toBeNull();
    expect(c1.body.remaining).toBe(0);
    expect(decodePrintedText(decodePayload(c1.body.job!.payloadBase64))).toContain('冰美式');
    await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/ack', { clientId: coffeeClientId, jobId: c1.body.job!.jobId, ok: true });

    // 奶茶机连续拉出 2 张：1 张水吧-奶茶单 + 1 张水吧果吧总单（含免费西瓜 0 元）
    const m1 = await api<BarWebUsbPollResponse>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/poll', {
      clientId: milkTeaClientId,
      usbReady: true,
    });
    expect(m1.body.job).not.toBeNull();
    expect(m1.body.remaining).toBe(1);
    await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/ack', { clientId: milkTeaClientId, jobId: m1.body.job!.jobId, ok: true });

    const m2 = await api<BarWebUsbPollResponse>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/poll', {
      clientId: milkTeaClientId,
      usbReady: true,
    });
    expect(m2.body.job).not.toBeNull();
    expect(m2.body.remaining).toBe(0);
    await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/ack', { clientId: milkTeaClientId, jobId: m2.body.job!.jobId, ok: true });

    const combined = [decodePrintedText(decodePayload(m1.body.job!.payloadBase64)), decodePrintedText(decodePayload(m2.body.job!.payloadBase64))].join('\n===SPLIT===\n');
    expect(combined).toContain('水吧-奶茶');
    expect(combined).toContain('水吧果吧');
    expect(combined).toContain('鲜切西瓜');
    expect(combined).toContain('【赠】');
  });

  test('浏览器最小化超时离线与 USB 断连回补：本机打印模式下不丢单，切回前台自动补打；写到一半中断自动补打一次', async () => {
    // 模拟咖啡商米浏览器最小化超过 15 秒未轮询 → 心跳标为离线
    const future = new Date(Date.now() + 20_000);
    await checkDevicesOnce(ctx, future);
    const stOffline = await api<BarWebUsbStatus>(ctx.app, entStaff, 'GET', `/api/kitchen/webusb/status?clientId=${coffeeClientId}`);
    expect(stOffline.body.device?.status).toBe('offline');

    // 最小化期间下了一单冰美式
    const v = await checkinTag(ctx, seqTag('U', ++tagSeq));
    const r = await api(ctx.app, entStaff, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      lines: [{ itemId: itemIds['冰美式'], quantity: 1 }],
      expectedTotal: 2800,
    });
    expect(r.status).toBe(200);

    // 即使跑了本机打印模式下的 resumeWaitingJobs，WebUSB 等待中的厨房单也绝不会被标 PRINT_MODE_LOCAL 丢弃
    await resumeWaitingJobs({ sql: ctx.sql, config: ctx.config }, { now: future });

    // 店员切回浏览器前台：第一次假定写之前 USB 线松了（beforeWrite: true），单子退回 waiting 不丢失
    const p1 = await api<BarWebUsbPollResponse>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/poll', {
      clientId: coffeeClientId,
      usbReady: true,
    });
    expect(p1.body.job).not.toBeNull();
    await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/ack', {
      clientId: coffeeClientId,
      jobId: p1.body.job!.jobId,
      ok: false,
      beforeWrite: true,
      errorMessage: 'USB 线未插稳',
    });

    // 插稳后再次轮询：同一张单立刻自动补打（带「打印机恢复后补打」注记）
    const p2 = await api<BarWebUsbPollResponse>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/poll', {
      clientId: coffeeClientId,
      usbReady: true,
    });
    expect(p2.body.job?.jobId).toBe(p1.body.job!.jobId);
    expect(decodePrintedText(decodePayload(p2.body.job!.payloadBase64))).toContain('打印机恢复后补打');

    // 模拟写到一半断电（beforeWrite: false）→ 触发厨房单自动安全重打一次（「补打 · 上一次可能没打完」）
    await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/ack', {
      clientId: coffeeClientId,
      jobId: p2.body.job!.jobId,
      ok: false,
      beforeWrite: false,
      errorMessage: '传输中途断开',
    });

    const p3 = await api<BarWebUsbPollResponse>(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/poll', {
      clientId: coffeeClientId,
      usbReady: true,
    });
    expect(p3.body.job).not.toBeNull();
    expect(decodePrintedText(decodePayload(p3.body.job!.payloadBase64))).toContain('上一次可能没打完');
    await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/ack', {
      clientId: coffeeClientId,
      jobId: p3.body.job!.jobId,
      ok: true,
    });
  });

  test('多门店打印方式独立 + 绑定版本号并发保护：本店 local 不阻断分店 network 网口自动出单，过期版本号拒绝覆盖', async () => {
    // 过期 expectedVersion 拒绝覆盖
    const cur = await api<BarWebUsbStatus>(ctx.app, entStaff, 'GET', `/api/kitchen/webusb/status?clientId=${coffeeClientId}`);
    const staleBind = await api(ctx.app, entStaff, 'POST', '/api/kitchen/webusb/bind', {
      clientKey: randomUUID(),
      clientId: coffeeClientId,
      expectedVersion: (cur.body.device?.version ?? 1) - 1,
      stationIds: [stationIds['水吧-咖啡']!, stationIds['果吧']!],
      barMaster: false,
      enabled: true,
    });
    expect(staleBind.status).toBe(409);

    // 新建二店，二店单独覆写 printMode = 'network' 并配网口模拟小票机（一店仍为 'local'）
    const entity = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '二店测试主体' });
    expect(entity.status).toBe(201);
    const store2Res = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/stores', {
      code: 'WB2',
      name: '二店福田',
      entityId: entity.body.id,
    });
    expect(store2Res.status).toBe(201);

    const netMock = await startMockPrinter();
    try {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: store2Res.body.id })).status).toBe(200);
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
      const dev = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/devices', {
        clientKey: randomUUID(),
        code: 'PRN-S2-01',
        name: '二店网口热菜机',
        kind: 'printer',
        area: '后厨',
        connection: 'network',
        host: netMock.host,
        port: netMock.port,
        options: { touchill: false },
      });
      expect(dev.status, JSON.stringify(dev.body)).toBe(200);
      await checkDevicesOnce(ctx);
      expect(
        (
          await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${stationIds['热菜测试口']!}`, {
            name: '热菜测试口',
            outlet: 'restaurant',
            sortOrder: 10,
            active: true,
            printerDeviceId: dev.body.id,
          })
        ).status,
      ).toBe(200);
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 1, to: 5, width: 3, zone: 'male' })).status).toBe(200);
      const v2 = await checkinTag(ctx, 'S001', undefined, { cookie: ctx.owner });
      const ord2 = await api(ctx.app, ctx.owner, 'POST', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId: v2.id,
        lines: [{ itemId: itemIds['小炒黄牛肉']!, quantity: 1 }],
        expectedTotal: 5800,
      });
      expect(ord2.status, JSON.stringify(ord2.body)).toBe(200);
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);

      // 不带门店上下文跑全局派发（与服务端 2 秒心跳一致）：一店是 local，但二店自己的 network 厨房单必须正常派发到二店网口机
      const made = await dispatchKitchenTickets({ sql: ctx.sql, config: ctx.config });
      expect(made).toBeGreaterThanOrEqual(1);
      await waitForDeviceJobs();
      expect(netMock.texts().join('\n')).toContain('小炒黄牛肉');
    } finally {
      await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 }).catch(() => undefined);
      await netMock.close();
    }
  });
});
