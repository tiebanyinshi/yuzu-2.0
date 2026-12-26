// 菜品「同时出单档口」（店主 2026-12-14，docs/DINING_BUFFET_ROOM.md 第 5.4 节、docs/PENDING_DECISIONS.md TS1–TS9）：
// 一道菜除了主档口，还能在另外几个档口同时出单（后厨没有屏幕，只出纸）。
//   · 菜品编辑：最多 3 个、不能选主档口、不重复、停用的不能新选；不带的不改；改了记进操作记录（TS7、TS9）；
//   · 下单：按下单那一刻记下（kitchen_item_copies，只追加）；停用的档口不记（TS7）；
//   · 出纸：独立档口并进厨房单、分档口一道菜一张分单、总单里主档口不在这张单管的档口里才列；传菜单不列（TS3、TS4）；
//   · 总单管着同一道菜的几个同时出单档口：只列一行，做什么合在一起（TS4，退菜单同样）；
//   · 退菜：同时出单档口那台也补退菜单（TS5）；钱不变（TS6）。全部是合成数据。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DiningAdmin, KitchenPassConfig } from '../src/shared/dining';
import { checkDevicesOnce, waitForDeviceJobs } from '../src/server/modules/devices';
import { dispatchKitchenTickets } from '../src/server/modules/kitchen-print';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { api, mapItems, setup, type TestContext, settleDeviceJobs as settle } from './helpers';
import { checkinTag, seqTag, addItem } from './desk-kit';
import { dishKit } from './dish-kit';

let ctx: TestContext;
let tagNo = 0;
let tableId = 0;
const item: Record<string, number> = {};
const station: Record<string, number> = {};
const printer: Record<string, number> = {};
const mock: Record<string, MockPrinter> = {};
const PRICE: Record<string, number> = { 烤鸭: 16800, 宫保鸡丁: 4800, 红烧肉: 6800 };

/** 派发并等打完，返回各台这一轮打出来的 */
const run = async () => {
  const from = Object.fromEntries(Object.entries(mock).map(([k, p]) => [k, p.texts().length]));
  await dispatchKitchenTickets({ sql: ctx.sql, config: ctx.config }, {});
  await settle();
  return Object.fromEntries(Object.entries(mock).map(([k, p]) => [k, p.texts().slice(from[k])])) as Record<string, string[]>;
};
const nameOfStation = (id: number | null) => Object.keys(station).find((k) => station[k] === Number(id)) ?? '?';
const tickets = async (orderNo: string) =>
  (
    await ctx.sql<{ kind: string; route: string; stationId: number | null; changeKind: string | null }[]>`
      SELECT kind, route, station_id, change_kind FROM kitchen_tickets WHERE order_no = ${orderNo} ORDER BY id`
  )
    .map((t) => `${t.kind}/${t.route}/${nameOfStation(t.stationId)}${t.changeKind ? `/${t.changeKind}` : ''}`)
    .sort();
const sum = (lines: { itemId: number; quantity: number }[]) => lines.reduce((s, l) => s + PRICE[Object.keys(item).find((k) => item[k] === l.itemId)!]! * l.quantity, 0);
/** 手牌客人下一单，返回单号与来访；菜品 SKU 表第 2 批（SM17）起只刷手牌的餐厅的菜要选桌，这里送到客房（记在手牌上，与以前一样） */
const order = async (lines: { itemId: number; quantity: number; note?: string }[]) => {
  const { visitId } = await checkinTag(ctx, seqTag('P', ++tagNo));
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines, expectedTotal: sum(lines), deliverRoom: 'W301' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const [k] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE visit_id = ${visitId} ORDER BY id DESC LIMIT 1`;
  return { orderNo: k!.orderNo, visitId };
};
const { dishOf, fieldsOf } = dishKit(() => ctx);
const update = async (name: string, patch: Record<string, unknown>) => {
  const d = await dishOf(name);
  return api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${d.id}`, { clientKey: randomUUID(), rev: d.rev, ...fieldsOf(d), ...patch });
};
const setPrints = async (name: string, list: { station: string; task?: string }[]) => {
  const r = await update(name, { printStations: list.map((s) => ({ stationId: station[s.station], task: s.task ?? '' })) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const passConfig = async () => (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.pass as KitchenPassConfig;
const setMode = async (mode: 'none' | 'pass') => {
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/pass', {
    clientKey: randomUUID(),
    expectedVersion: (await passConfig()).version,
    mode,
    passPrinters: [
      { stationId: station['烤炉']!, deviceId: printer['传菜机']! },
      { stationId: station['中厨']!, deviceId: printer['传菜机']! },
    ],
    areaPrinters: [],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const putStation = (name: string, body: Record<string, unknown>) =>
  api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station[name]}`, { name, sortOrder: 0, active: true, ...body });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
  for (const [code, name] of [
    ['PRN-KL', '烤炉机'],
    ['PRN-MD', '面点机'],
    ['PRN-ZC', '中厨机'],
    ['PRN-CG', '炒锅机'],
    ['PRN-CC', '传菜机'],
  ] as const) {
    const p = await startMockPrinter();
    mock[name] = p;
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/devices', { clientKey: randomUUID(), code, name, kind: 'printer', area: '后厨', connection: 'network', host: p.host, port: p.port });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    printer[name] = r.body.id;
  }
  await checkDevicesOnce(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, firstCupFree: false, tablesEnabled: true })).status).toBe(200);
  // 烤炉、面点：独立档口；中厨：总档口，管着炒锅（分档口）；停用：建好就停用
  for (const [name, p, parent] of [
    ['烤炉', '烤炉机', null],
    ['面点', '面点机', null],
    ['中厨', '中厨机', null],
    ['炒锅', '炒锅机', '中厨'],
    ['停用', null, null],
  ] as const) {
    const r = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', {
      name,
      printerDeviceId: p ? printer[p] : null,
      parentId: parent ? station[parent] : null,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s) => s.name === name)!.id;
  }
  for (const [name, price] of Object.entries(PRICE)) {
    item[name] = await addItem(ctx, { name, category: '餐饮', price });
  }
  const items = [
    { id: item['烤鸭']!, stationId: station['烤炉'] },
    { id: item['宫保鸡丁']!, stationId: station['炒锅'] },
    { id: item['红烧肉']!, stationId: station['中厨'] },
  ];
  await mapItems(ctx, items);
  expect((await putStation('停用', { active: false })).status).toBe(200);
  const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'A1', area: '散桌' });
  expect(t.status, JSON.stringify(t.body)).toBe(200);
  tableId = t.body.tables.find((x: { name: string }) => x.name === 'A1').id;
}, 60_000);
afterAll(async () => {
  await waitForDeviceJobs();
  for (const p of Object.values(mock)) await p.close();
  await ctx?.close();
});

test('菜品编辑：同时出单档口', async ({ step }) => {
  await step('没设过的为空；设了按先后读回、记操作记录；不带的不改', async () => {
    expect((await dishOf('烤鸭')).printStations).toEqual([]);
    await setPrints('烤鸭', [
      { station: '面点', task: '饼' },
      { station: '炒锅', task: ' 酱料 ' },
    ]);
    expect((await dishOf('烤鸭')).printStations).toEqual([
      { stationId: station['面点'], stationName: '面点', stationActive: true, task: '饼' },
      { stationId: station['炒锅'], stationName: '炒锅', stationActive: true, task: '酱料' },
    ]);
    const [audit] = await ctx.sql<{ detail: unknown }[]>`
      SELECT detail FROM audit_logs WHERE action = 'dish_saved' AND target_id = ${item['烤鸭']!} ORDER BY id DESC LIMIT 1`;
    expect(JSON.stringify(audit!.detail)).toContain('面点（饼）、炒锅（酱料）');
    // 旧页面、导入不带这一项：不动
    const r = await update('烤鸭', { name: '烤鸭' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await dishOf('烤鸭')).printStations?.map((s) => s.stationName)).toEqual(['面点', '炒锅']);
  });
  await step('不能选主档口、不能重复、最多 3 个、做什么最多 10 个字、停用的不能新选（原来挂着的照留）', async () => {
    const main = await update('烤鸭', { printStations: [{ stationId: station['烤炉'], task: '' }] });
    expect(main.status).toBe(422);
    expect(main.body.error.code).toBe('PRINT_STATION_IS_MAIN');
    // 换主档口时选到原来的同时出单档口：也拒绝
    const swap = await update('烤鸭', { stationId: station['面点'], printStations: [{ stationId: station['面点'], task: '' }] });
    expect(swap.status).toBe(422);
    const dup = await update('烤鸭', { printStations: [{ stationId: station['面点'] }, { stationId: station['面点'] }] });
    expect(dup.status).toBe(400);
    const many = await update('烤鸭', { printStations: ['面点', '炒锅', '中厨', '停用'].map((s) => ({ stationId: station[s] })) });
    expect(many.status).toBe(400);
    const long = await update('烤鸭', { printStations: [{ stationId: station['面点'], task: '一二三四五六七八九十一' }] });
    expect(long.status).toBe(400);
    const off = await update('烤鸭', { printStations: [{ stationId: station['停用'] }] });
    expect(off.status).toBe(422);
    expect(off.body.error.code).toBe('STATION_INACTIVE');
    const ghost = await update('烤鸭', { printStations: [{ stationId: 999999 }] });
    expect(ghost.status).toBe(404);
    // 都没改动
    expect((await dishOf('烤鸭')).printStations?.map((s) => s.stationName)).toEqual(['面点', '炒锅']);
  });
});

describe('下单出纸', () => {
  it('独立档口并进厨房单，分档口一张分单，总单里列（主档口不在这张总单里），传菜单不列；钱不变', async () => {
    await setMode('pass');
    try {
      await passCase();
    } finally {
      await setMode('none');
    }
  });

  const passCase = async () => {
    const lines = [
      { itemId: item['烤鸭']!, quantity: 2, note: '少葱' },
      { itemId: item['宫保鸡丁']!, quantity: 1 },
    ];
    const o = await order(lines);
    const copies = await ctx.sql<{ stationId: number; task: string }[]>`
      SELECT c.station_id, c.task FROM kitchen_item_copies c JOIN kitchen_items k ON k.id = c.kitchen_item_id WHERE k.order_no = ${o.orderNo} ORDER BY c.id`;
    expect(copies.map((c) => [nameOfStation(c.stationId), c.task])).toEqual([
      ['面点', '饼'],
      ['炒锅', '酱料'],
    ]);
    // 面点只有同时出单的那一张；炒锅的分单两道菜各一张；传菜口只按主档口出（烤炉、中厨各一张）
    expect(await tickets(o.orderNo)).toEqual(['dish/station/炒锅', 'dish/station/炒锅', 'master/pass/中厨', 'master/pass/烤炉', 'master/station/中厨', 'station/station/烤炉', 'station/station/面点']);
    // 钱不变：只记烤鸭、宫保鸡丁两行，照价
    const [bill] = await ctx.sql<{ total: number }[]>`
      SELECT sum(bl.amount)::bigint AS total FROM bill_lines bl JOIN visits v ON v.bill_id = bl.bill_id WHERE v.id = ${o.visitId} AND bl.voided_at IS NULL`;
    expect(Number(bill!.total)).toBe(sum(lines));
    const out = await run();
    expect(out['烤炉机']).toHaveLength(1);
    expect(out['烤炉机']![0]).toContain('烤鸭');
    expect(out['烤炉机']![0]).not.toContain('同时出单');
    expect(out['面点机']).toHaveLength(1);
    for (const s of ['面点', '烤鸭 · 饼', '×2', '同时出单 · 主档口 烤炉', '少葱']) expect(out['面点机']![0], s).toContain(s);
    expect(out['面点机']![0]).not.toContain('宫保鸡丁');
    // 中厨的总单：宫保鸡丁（炒锅的菜）与烤鸭（同时出单在炒锅，主档口烤炉不归中厨管）
    expect(out['中厨机']).toHaveLength(1);
    for (const s of ['总 单', '宫保鸡丁', '烤鸭 · 酱料', '同时出单 · 主档口 烤炉']) expect(out['中厨机']![0], s).toContain(s);
    expect(out['炒锅机']).toHaveLength(2);
    expect(out['炒锅机']!.some((t) => t.includes('烤鸭 · 酱料') && t.includes('分 单'))).toBe(true);
    expect(out['炒锅机']!.some((t) => t.includes('宫保鸡丁') && !t.includes('烤鸭'))).toBe(true);
    // 传菜单：两张，各只有主档口的菜，不列同时出单的
    expect(out['传菜机']).toHaveLength(2);
    expect(out['传菜机']!.join('\n')).not.toContain('同时出单');
    expect(out['传菜机']!.join('\n')).not.toContain('烤鸭 · ');
  };

  test('总单、退菜与多档口出纸', async ({ step }) => {
    await step('总单里主档口也在这张总单管的档口里的，不重复列；分档口照样出分单', async () => {
      await setPrints('红烧肉', [{ station: '炒锅', task: '收汁' }]);
      const o = await order([{ itemId: item['红烧肉']!, quantity: 1 }]);
      expect(await tickets(o.orderNo)).toEqual(['dish/station/炒锅', 'master/station/中厨']);
      const out = await run();
      expect(out['中厨机']).toHaveLength(1);
      expect(out['中厨机']![0]).toContain('红烧肉');
      expect(out['中厨机']![0]).not.toContain('收汁');
      expect(out['中厨机']![0]).toContain('共 1 道 1 份');
      expect(out['炒锅机']).toHaveLength(1);
      expect(out['炒锅机']![0]).toContain('红烧肉 · 收汁');
    });
    await step('下单那一刻停用的档口不记；之后改设置不影响已下的单（补打照下单时的）', async () => {
      expect((await putStation('面点', { active: false, printerDeviceId: printer['面点机'] })).status).toBe(200);
      const o = await order([{ itemId: item['烤鸭']!, quantity: 1 }]);
      const copies = await ctx.sql<{ stationId: number }[]>`
      SELECT c.station_id FROM kitchen_item_copies c JOIN kitchen_items k ON k.id = c.kitchen_item_id WHERE k.order_no = ${o.orderNo}`;
      expect(copies.map((c) => nameOfStation(c.stationId))).toEqual(['炒锅']);
      expect((await dishOf('烤鸭')).printStations?.find((s) => s.stationName === '面点')?.stationActive).toBe(false);
      expect((await putStation('面点', { active: true, printerDeviceId: printer['面点机'] })).status).toBe(200);
      await run();
      // 改了菜的设置：已下的单还是下单时的
      await setPrints('烤鸭', []);
      const after = await ctx.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM kitchen_item_copies c JOIN kitchen_items k ON k.id = c.kitchen_item_id WHERE k.order_no = ${o.orderNo}`;
      expect(after[0]!.n).toBe(1);
      const fresh = await order([{ itemId: item['烤鸭']!, quantity: 1 }]);
      expect(await tickets(fresh.orderNo)).toEqual(['station/station/烤炉']);
      await run();
      await setPrints('烤鸭', [{ station: '面点', task: '饼' }]);
    });
    await step('退菜：同时出单档口那台也补退菜单；只追加，不能改', async () => {
      const open = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: tableId, guests: 2 });
      expect(open.status, JSON.stringify(open.body)).toBe(200);
      const lines = [{ itemId: item['烤鸭']!, quantity: 1 }];
      const posted = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${open.body.id}/orders`, { clientKey: randomUUID(), lines, expectedTotal: sum(lines) });
      expect(posted.status, JSON.stringify(posted.body)).toBe(200);
      const [k] = await ctx.sql<{ billLineId: number; orderNo: string }[]>`
      SELECT bill_line_id, order_no FROM kitchen_items WHERE table_session_id = ${open.body.id} ORDER BY id DESC LIMIT 1`;
      const o = { orderNo: k!.orderNo };
      await run();
      const v = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/lines/${k!.billLineId}/void`, { reason: '客人不要了' });
      expect(v.status, JSON.stringify(v.body)).toBe(200);
      expect((await tickets(o.orderNo)).filter((t) => t.startsWith('change'))).toEqual(['change/station/烤炉/void', 'change/station/面点/void']);
      const out = await run();
      expect(out['面点机']).toHaveLength(1);
      for (const s of ['退 菜 单', '烤鸭 · 饼', '同时出单 · 主档口 烤炉', '退菜原因：客人不要了']) expect(out['面点机']![0], s).toContain(s);
      await expect(ctx.sql`UPDATE kitchen_item_copies SET task = '改' WHERE kitchen_item_id IN (SELECT id FROM kitchen_items WHERE order_no = ${o.orderNo})`).rejects.toThrow();
      await expect(ctx.sql`DELETE FROM kitchen_item_copies WHERE kitchen_item_id IN (SELECT id FROM kitchen_items WHERE order_no = ${o.orderNo})`).rejects.toThrow();
    });
    await step('总单管着这道菜的两个同时出单档口：只列一行、份数不翻倍，做什么合在一起；退菜单也只一行（TS4）', async () => {
      await setPrints('烤鸭', [
        { station: '中厨', task: '酱' },
        { station: '炒锅', task: '葱丝' },
      ]);
      const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'A2', area: '散桌' });
      expect(t.status, JSON.stringify(t.body)).toBe(200);
      const open = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', {
        clientKey: randomUUID(),
        tableId: t.body.tables.find((x: { name: string }) => x.name === 'A2').id,
        guests: 2,
      });
      expect(open.status, JSON.stringify(open.body)).toBe(200);
      const lines = [{ itemId: item['烤鸭']!, quantity: 1 }];
      const posted = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${open.body.id}/orders`, { clientKey: randomUUID(), lines, expectedTotal: sum(lines) });
      expect(posted.status, JSON.stringify(posted.body)).toBe(200);
      const [k] = await ctx.sql<{ billLineId: number; orderNo: string }[]>`
      SELECT bill_line_id, order_no FROM kitchen_items WHERE table_session_id = ${open.body.id} ORDER BY id DESC LIMIT 1`;
      expect(await tickets(k!.orderNo)).toEqual(['dish/station/炒锅', 'master/station/中厨', 'station/station/烤炉']);
      const lineCount = (text: string) => text.split('烤鸭 · ').length - 1;
      const out = await run();
      expect(out['中厨机']).toHaveLength(1);
      expect(lineCount(out['中厨机']![0]!)).toBe(1);
      for (const s of ['总 单', '烤鸭 · 酱、葱丝', '同时出单 · 主档口 烤炉', '共 1 道 1 份']) expect(out['中厨机']![0], s).toContain(s);
      expect(out['炒锅机']).toHaveLength(1);
      expect(out['炒锅机']![0]).toContain('烤鸭 · 葱丝');
      expect(out['炒锅机']![0]).not.toContain('酱、');
      const v = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/lines/${k!.billLineId}/void`, { reason: '客人不要了' });
      expect(v.status, JSON.stringify(v.body)).toBe(200);
      expect((await tickets(k!.orderNo)).filter((x) => x.startsWith('change'))).toEqual(['change/station/中厨/void', 'change/station/炒锅/void', 'change/station/烤炉/void']);
      const voided = await run();
      expect(voided['中厨机']).toHaveLength(1);
      expect(lineCount(voided['中厨机']![0]!)).toBe(1);
      expect(voided['中厨机']![0]).toContain('烤鸭 · 酱、葱丝');
      await setPrints('烤鸭', [{ station: '面点', task: '饼' }]);
    });
  });
});
