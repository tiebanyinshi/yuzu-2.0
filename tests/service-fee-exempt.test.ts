// 不收服务费的项目集中设（2026-12-18，PENDING_DECISIONS FJ56）：后台「手牌 → 前台规则」服务费卡片里加入、移出。
//   · 只有能改经营规则的（settings.manage，店主）能看能改；店员、店总都不行；
//   · 菜也能加（以前菜没有地方勾）：桌台结账、手牌点的菜结账时都不算服务费，移出以后又算；
//   · 原样重提不多记审计；没有的项目、删除了的菜拒绝；自检照常通过。全部是合成数据。
// 3d-3 的消费项目勾选见 room-corkage-3d3.test.ts，桌台结账的算法见 dining-v8139.test.ts。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { FeeExemptList } from '../src/shared/service-fee-exempt';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let boss: string;
const item: Record<string, number> = {};
let tableId = 0;
let tagNo = 0;

const URL = '/api/admin/service-fee-exempt';
const list = async () => {
  const r = await api<FeeExemptList>(ctx.app, ctx.owner, 'GET', URL);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.items;
};
const set = (itemIds: number[], noServiceFee: boolean, cookie = ctx.owner) => api<FeeExemptList>(ctx.app, cookie, 'PUT', URL, { itemIds, noServiceFee });
const flagOf = async (id: number) => (await ctx.sql<{ f: boolean }[]>`SELECT no_service_fee AS f FROM service_items WHERE id = ${id}`)[0]!.f;
const audits = async (id: number) =>
  ctx.sql<{ detail: { noServiceFee: boolean; name: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'item_no_service_fee' AND target_id = ${String(id)} ORDER BY id`;
const errOf = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error;

const openTable = async () => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.id as number;
};
const tableOrder = async (sessionId: number, itemId: number, expectedTotal: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const tableFee = async (sessionId: number) => {
  const r = await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/checkout-preview?ids=${sessionId}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.sessions[0].charge as { subtotal: number; serviceFee: number };
};
const checkin = async () => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `W${String(tagNo).padStart(3, '0')}`, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const wristOrder = async (visitId: number, itemId: number, expectedTotal: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines: [{ itemId, quantity: 1 }], expectedTotal });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const wristBase = async (visitId: number) => {
  const r = await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.serviceFee!.visits.find((v) => v.visitId === visitId)!.base;
};
const checks = async () => {
  for (const c of (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'boss', displayName: '店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  boss = await login(ctx.app, 'boss');
  const st = await api(ctx.app, boss, 'POST', '/api/admin/dining/stations', { name: '不出单' });
  const station = st.body.stations.find((s: { name: string }) => s.name === '不出单').id as number;
  for (const [name, category, price] of [
    ['白酒开瓶费', '杂项', 80000],
    ['宫保鸡丁', '热菜', 4800],
    ['已删的菜', '杂项', 1000],
    ['赔偿费', '赔偿', 5000],
  ] as const) {
    const c = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, price });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    item[name] = c.body.items.find((i: { name: string }) => i.name === name).id;
  }
  // 前三项挂上出品档口就是菜（消费项目页不列，以前没有地方勾「不收服务费」）；赔偿费是普通的消费项目
  await mapItems(
    ctx,
    [item['白酒开瓶费']!, item['宫保鸡丁']!, item['已删的菜']!].map((id) => ({ id, stationId: station })),
  );
  await ctx.sql`UPDATE service_items SET active = false, dish_deleted_at = now(), dish_deleted_by = (SELECT min(id) FROM staff) WHERE id = ${item['已删的菜']!}`;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const t = await api(ctx.app, boss, 'POST', '/api/admin/dining/tables', { name: '包1', area: '包间', seats: 6 });
  const cur = t.body.tables.find((x: { name: string }) => x.name === '包1');
  tableId = cur.id as number;
  expect((await api(ctx.app, boss, 'PUT', `/api/admin/dining/tables/${tableId}`, { ...cur, serviceFeeBp: 1500 })).status).toBe(200);
  // 手牌结账的服务费 10%（服务费卡片上面那一格）
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 1000, roundOff: 'none' })).status).toBe(200);
});
afterAll(async () => ctx.close());

describe('不收服务费的项目：服务费卡片里集中设（FJ56）', () => {
  // 拦的缺陷：店员、店总能改服务费口径
  it('只有店主（能改经营规则的）能看、能改', async () => {
    expect((await api(ctx.app, ctx.clerk, 'GET', URL)).status).toBe(403);
    expect((await set([item['赔偿费']!], true, ctx.clerk)).status).toBe(403);
    expect((await api(ctx.app, boss, 'GET', URL)).status).toBe(403);
    expect((await set([item['赔偿费']!], true, boss)).status).toBe(403);
    expect(await flagOf(item['赔偿费']!)).toBe(false);
  });

  // 拦的缺陷：菜不在列表里（餐厅的开瓶费加不进来）；删除了的菜还列着
  it('列表里有菜也有别的项目，删除了的菜不列', async () => {
    const items = await list();
    const bottle = items.find((i) => i.id === item['白酒开瓶费'])!;
    expect(bottle).toMatchObject({ name: '白酒开瓶费', dish: true, price: 80000, active: true, noServiceFee: false });
    expect(bottle.place).not.toBe('');
    expect(items.find((i) => i.id === item['赔偿费'])).toMatchObject({ dish: false, place: '赔偿', noServiceFee: false });
    expect(items.some((i) => i.id === item['已删的菜'])).toBe(false);
  });

  // 拦的缺陷：菜勾了不收服务费，桌台结账照旧按全部菜钱算服务费；或者原样重提又记一遍
  it('把菜加进来：桌台结账不算它的服务费；原样重提不多记审计', async () => {
    const s = await openTable();
    await tableOrder(s, item['宫保鸡丁']!, 4800);
    await tableOrder(s, item['白酒开瓶费']!, 80000);
    // 还没加：(4800 + 80000) × 15% = 12720
    expect(await tableFee(s)).toMatchObject({ subtotal: 84800, serviceFee: 12720 });

    const r = await set([item['白酒开瓶费']!, item['赔偿费']!], true);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(
      r.body.items
        .filter((i) => i.noServiceFee)
        .map((i) => i.name)
        .sort(),
    ).toEqual(['白酒开瓶费', '赔偿费']);
    expect(await flagOf(item['白酒开瓶费']!)).toBe(true);
    // 结账那一刻的勾选：已经点了的跟着变，只算宫保鸡丁 4800 × 15% = 720
    expect(await tableFee(s)).toMatchObject({ subtotal: 84800, serviceFee: 720 });

    expect((await audits(item['白酒开瓶费']!)).map((a) => a.detail)).toEqual([expect.objectContaining({ name: '白酒开瓶费', noServiceFee: true })]);
    const again = await set([item['白酒开瓶费']!], true);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await audits(item['白酒开瓶费']!)).toHaveLength(1);
  });

  // 拦的缺陷：手牌上点的菜照旧算进手牌结账的服务费；移出以后还不算
  it('手牌点的菜结账也不算服务费；移出以后又算', async () => {
    const v = await checkin();
    // 门票照算服务费：先记下只有门票时的基数
    const ticket = await wristBase(v);
    await wristOrder(v, item['宫保鸡丁']!, 4800);
    await wristOrder(v, item['白酒开瓶费']!, 80000);
    expect(await wristBase(v)).toBe(ticket + 4800);

    const r = await set([item['白酒开瓶费']!], false);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.items.find((i) => i.id === item['白酒开瓶费'])!.noServiceFee).toBe(false);
    expect(await wristBase(v)).toBe(ticket + 84800);
    expect((await audits(item['白酒开瓶费']!)).map((a) => a.detail.noServiceFee)).toEqual([true, false]);
    await checks();
  });

  // 拦的缺陷：没有的项目、删除了的菜悄悄写进去，或者一项不对其余的照改
  it('没有的项目、删除了的菜拒绝，整笔不改', async () => {
    const missing = await set([item['宫保鸡丁']!, 99_999_999], true);
    expect(missing.status).toBe(404);
    expect(await flagOf(item['宫保鸡丁']!)).toBe(false);
    const gone = await set([item['宫保鸡丁']!, item['已删的菜']!], true);
    expect(gone.status).toBe(422);
    expect(errOf(gone)?.code).toBe('ITEM_DELETED');
    expect(await flagOf(item['宫保鸡丁']!)).toBe(false);
    expect((await set([], true)).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', URL, { itemIds: [item['宫保鸡丁']] })).status).toBe(400);
  });
});
