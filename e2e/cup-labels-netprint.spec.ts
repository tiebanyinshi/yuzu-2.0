// 杯贴由服务器直连标签机（店主 2026-12-12，docs/HARDWARE.md 第 11.3 节）。模拟标签机在测试进程里开（本机端口），应用连过去：
//   · 打印方式改成「服务器直连」，登记一台 ESC/POS 标签机（50 × 30）；接待一位客人点两杯水吧饮品；
//   · 打开杯贴页带 ?auto=1（水吧 F7 开的就是它）：不调浏览器打印，直接打到这台电脑记过的标签机，提示已打出；
//     模拟标签机收到两张（GS FF 两次）、有品名；地址栏去掉了 auto（刷新不再打一遍）；
//   · 这一单上次打印没收到结果（本机有待确认的记录）时 ?auto=1 不自动打：查回清掉记录以后也不再打一遍，要打由人点。
// 写数据的只在门店电脑尺寸执行；测完停用设备、打印方式改回本机打印、撤销来访、饮品下架。

import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { KitchenBoard } from '../src/shared/dining';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { decodePrintedText } from '../src/server/devices/escpos';
import { startMockPrinter } from '../src/server/devices/mock-printer';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const run = Date.now().toString(36).toUpperCase().slice(-5);
const STATION = 'E2E杯贴档';
const DRINK = { name: 'E2E杯贴柠檬茶', slot: 'water:手作饮料', price: 2600 };

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}
async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}
async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

type DishRow = { id: number; name: string; rev: string; active: boolean; deleted?: boolean };
const findDish = async (page: Page) => {
  for (const q of [`q=${encodeURIComponent(DRINK.name)}&deleted=1`, `q=${encodeURIComponent(DRINK.name)}`]) {
    const d = (await getJson<{ dishes: DishRow[] }>(page, `/api/dining/dishes?${q}`)).dishes.find((x) => x.name === DRINK.name);
    if (d) return d;
  }
  return null;
};

/** 专用档口与一杯水吧饮品（上架、挂到这个档口、不限量）；上次收拾时下架、拿下档口的找回来 */
async function setUp(page: Page): Promise<{ stationId: number; drink: number }> {
  type Admin = { rules: { enabled: boolean }; stations: { id: number; name: string; active: boolean }[] };
  let admin = await getJson<Admin>(page, '/api/admin/dining');
  if (!admin.rules.enabled) await send(page, 'put', '/api/admin/dining/rules', { enabled: true });
  const st = admin.stations.find((s) => s.name === STATION);
  if (!st) await send(page, 'post', '/api/admin/dining/stations', { name: STATION, sortOrder: 97, active: true });
  else if (!st.active) await send(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: STATION, sortOrder: 97, active: true });
  admin = await getJson<Admin>(page, '/api/admin/dining');
  const stationId = admin.stations.find((s) => s.name === STATION)!.id;
  let d = await findDish(page);
  if (!d) {
    const it = (await getJson<{ items: { id: number; name: string }[] }>(page, '/api/catalog?all=1')).items.find((i) => i.name === DRINK.name);
    if (it) {
      await send(page, 'put', '/api/admin/dining/items', { items: [{ id: it.id, stationId, slot: DRINK.slot }] });
      d = await findDish(page);
    }
  }
  const fields = { name: DRINK.name, category: 'E2E 杯贴', slot: DRINK.slot, stationId, methods: [], addons: [], combo: [] };
  if (d?.deleted) d = (await send<{ dish: DishRow }>(page, 'post', `/api/dining/dishes/${d.id}/restore`, { clientKey: randomUUID(), rev: d.rev })).dish;
  if (!d) d = (await send<{ dish: DishRow }>(page, 'post', '/api/dining/dishes', { clientKey: randomUUID(), ...fields, prices: { standard: DRINK.price }, active: true })).dish;
  else {
    d = (await send<{ dish: DishRow }>(page, 'put', `/api/dining/dishes/${d.id}`, { clientKey: randomUUID(), rev: d.rev, ...fields })).dish;
    if (!d.active) d = (await send<{ dish: DishRow }>(page, 'post', `/api/dining/dishes/${d.id}/active`, { clientKey: randomUUID(), active: true, rev: d.rev })).dish;
  }
  await send(page, 'put', `/api/kitchen/limits/${d.id}`, { remaining: null });
  return { stationId, drink: d.id };
}

test('杯贴页 ?auto=1：服务器直接打到本机记过的标签机，一杯一张', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '写数据的只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);
  const printer = await startMockPrinter();
  const code = `LBL-CUP-${run}`;
  const name = `杯贴标签机 ${run}`;
  let visitId: number | null = null;
  let ids: { stationId: number; drink: number } | null = null;
  try {
    await login(page);
    ids = await setUp(page);
    // 一位客人点两杯
    const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
    const free = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit);
    const tag = free[Math.floor(free.length / 2)]!;
    await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male' }] });
    visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((x) => x.code === tag.code)!.visit!.id;
    await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines: [{ itemId: ids.drink, quantity: 2 }], expectedTotal: DRINK.price * 2 });
    const orderNo = (await getJson<KitchenBoard>(page, '/api/kitchen')).items.find((k) => k.visitId === visitId && k.name === DRINK.name)!.orderNo;

    // 服务器直连 + 一台 ESC/POS 标签机（50 × 30）；本机记住这台
    await send(page, 'put', '/api/settings', { printMode: 'network' });
    const device = await send<{ id: number }>(page, 'post', '/api/devices', {
      clientKey: randomUUID(),
      code,
      name,
      kind: 'label_printer',
      area: '水吧',
      connection: 'network',
      host: printer.host,
      port: printer.port,
      options: { labelLanguage: 'escpos', labelWidthMm: 50, labelHeightMm: 30 },
    });
    const status = async () => (await getJson<{ code: string; status: string }[]>(page, '/api/print/printers?kind=label_printer')).find((p) => p.code === code)?.status;
    await expect.poll(status, { timeout: 10_000 }).toBe('online');
    await page.evaluate((id) => localStorage.setItem('yuzu.netprint.label', String(id)), device.id);

    // 这一单上次打印其实已经登记了、只是没收到结果（本机留着待确认的记录）：?auto=1 打开后对话框自动查回、清掉记录，
    // 但这次的自动打已经作废，不能再打一整单（Codex 审查 87e7923）
    const stale = randomUUID();
    const doc = { type: 'cup_labels', orderNo };
    await send(page, 'post', '/api/print/jobs', { clientKey: stale, deviceId: device.id, doc });
    await expect.poll(() => printer.jobs.length).toBe(1);
    await page.evaluate(
      ({ key, deviceId, body }) =>
        localStorage.setItem(
          'yuzu.erpPending.v1',
          JSON.stringify([
            { key, type: 'doc_print', url: '/api/print/jobs', body: { clientKey: key, deviceId, doc: body }, summary: '杯贴', staffName: '林岚', createdAt: new Date().toISOString(), uncertain: true },
          ]),
        ),
      { key: stale, deviceId: device.id, body: doc },
    );
    await page.goto(`/print/cup-labels/${encodeURIComponent(orderNo)}?auto=1`);
    // 这次的自动打作废（页面标出来）；查回清掉记录以后对话框还开着、等人点，服务端仍只有那一张
    await expect(page.getByTestId('netprint-dialog')).toHaveAttribute('data-auto-print', 'skipped');
    await expect(page.getByText('已查回：打印单据已登记')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => localStorage.getItem('yuzu.erpPending.v1') ?? '')).not.toContain(stale);
    await expect(page.getByTestId('netprint-submit')).toBeEnabled();
    await expect(page.getByTestId('netprint-dialog')).toHaveAttribute('data-auto-print', 'skipped');
    expect((await getJson<{ id: number }[]>(page, `/api/devices/jobs?deviceId=${device.id}`)).length).toBe(1);
    expect(printer.jobs).toHaveLength(1);

    // 打印方式随会话下发：打开杯贴页时重新读到「服务器直连」
    await page.goto(`/print/cup-labels/${encodeURIComponent(orderNo)}?auto=1`);
    await expect(page.getByText(`${name}：已打出杯贴 ${orderNo}`)).toBeVisible({ timeout: 20_000 });
    await expect(page).not.toHaveURL(/auto=1/);
    await expect(page.getByTestId('cup-labels-netprint')).toBeVisible();
    await expect.poll(() => printer.jobs.length).toBe(2);
    const job = printer.jobs[1]!;
    let next = 0;
    for (let i = job.indexOf(Buffer.from([0x1d, 0x0c])); i >= 0; i = job.indexOf(Buffer.from([0x1d, 0x0c]), i + 1)) next += 1;
    expect(next).toBe(2);
    const text = decodePrintedText(job);
    for (const s of [DRINK.name, '1/2', '2/2', orderNo]) expect(text, s).toContain(s);
  } finally {
    const list = await getJson<{ id: number; code: string; version: number; enabled: boolean }[]>(page, '/api/devices').catch(() => []);
    const d = list.find((x) => x.code === code);
    if (d?.enabled) await page.request.post(`/api/devices/${d.id}/enabled`, { data: { enabled: false, expectedVersion: d.version } });
    await page.request.put('/api/settings', { data: { printMode: 'local' } });
    if (visitId) {
      const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${visitId}`);
      if (v.status === 'open') {
        for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
        await send(page, 'post', `/api/frontdesk/visits/${visitId}/cancel`, { reason: 'E2E 收拾' });
      }
    }
    if (ids) {
      const dish = await findDish(page);
      if (dish?.active) await send(page, 'post', `/api/dining/dishes/${dish.id}/active`, { clientKey: randomUUID(), active: false, rev: dish.rev });
      await send(page, 'put', '/api/admin/dining/items', { items: [{ id: ids.drink, stationId: null }] });
      await send(page, 'put', `/api/admin/dining/stations/${ids.stationId}`, { name: STATION, sortOrder: 97, active: false });
    }
    await printer.close();
  }
});
