// 技师项目照全品类价目表的「按摩及助浴」自动同步（店主 2026-12-26「补上并开始开发」，docs/PRICE_CATALOG.md 第 19 节，PC38–PC46）：
//   · 切换生效：两边都有的名称、时长、钟型、价格照价目表；没有的新建、分类照同板块的老项目；不在表里的停用；全半角括号当一样；
//   · 停不停：有人在做、有预约的等空下来再停（每分钟的任务）；次卡没用完的先不停；店主重新启用的不会又被停；
//   · 切换前给人看的名单：看过以后有变化的拒绝；分类认不准的要选；空的按摩表拦下；第二家店的不动收银项目；
//   · 停用后加回来、整体回滚都恢复成原来那个；改时长、分类以前没走钟房的旧单，提成照旧；
//   · 「技师项目正式表」照生效中的价目表核对，套用原样重提拿回原结果。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { PriceCatalogEntry, PriceCatalogOverview, PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { PriceItemPlan } from '../src/shared/price-item-sync';
import type { OfficialPlan } from '../src/shared/tangqi-items';
import { sweepCatalogStops } from '../src/server/modules/price-catalog';
import { api, createMember, errCode, setup, waitForLockWaiters, holdLock, withOwnerInStore, type TestContext } from './helpers';
import { addTechnician, checkinTag, payInCash, seqTag } from './desk-kit';
import { priceSheet, priceWorkbook, type Row } from './price-workbook';

let ctx: TestContext;
let tagNo = 0;
let tech = 0;
let date = '';
beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Y', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  tech = await addTechnician(ctx, { techNo: '81', name: '合成技师', gender: 'female', grade: 'professional' });
  date = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
}, 90_000);
afterAll(async () => ctx?.close());

const HEAD: Row = ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点'];
const book = (rows: Row[]) => priceWorkbook({ 按摩及助浴价格: priceSheet('按摩及助浴价格', [HEAD, ...rows]) });
const post = (url: string, body: unknown, cookie = ctx.owner) => api(ctx.app, cookie, 'POST', url, body);
const get = async <T>(url: string) => {
  const r = await api<T>(ctx.app, ctx.owner, 'GET', url);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
async function draftOf(rows: Row[], title: string): Promise<PriceCatalogSet> {
  const xlsxBase64 = book(rows);
  const p = (await post('/api/admin/price-catalog/import/preview', { fileName: `${title}.xlsx`, xlsxBase64 })).body as PriceImportPreview & { digest: string };
  expect(p.errorCount, JSON.stringify(p.issues)).toBe(0);
  const r = await post('/api/admin/price-catalog/import', { fileName: `${title}.xlsx`, xlsxBase64, previewDigest: p.digest, title, opKey: randomUUID() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as PriceCatalogSet;
}
const planOf = (setId: number) => get<PriceItemPlan>(`/api/admin/price-catalog/sets/${setId}/item-plan`);
const activate = (draftId: number, body: Record<string, unknown> = {}) => post('/api/admin/price-catalog/activate', { opKey: randomUUID(), draftId, ...body });
async function switchTo(rows: Row[], title: string, body: Record<string, unknown> = {}) {
  const d = await draftOf(rows, title);
  const r = await activate(d.id, body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return d;
}
async function makeItem(name: string, category: string, extra: Record<string, unknown> = {}) {
  const r = await post('/api/items', { name, category, durationMinutes: 60, technicianRequired: true, prices: { professional: 39800, premium: 49800 }, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.items as { id: number; name: string }[]).find((i) => i.name === name)!.id;
}
interface Item {
  id: number;
  name: string;
  category: string;
  durationMinutes: number | null;
  clockKind: string | null;
  active: boolean;
  catalogManaged: boolean;
  stopAt: string | null;
}
const item = async (id: number) =>
  (await ctx.sql<Item[]>`SELECT id::int AS id, name, category, duration_minutes, clock_kind, active, catalog_managed, catalog_stop_at AS stop_at FROM service_items WHERE id = ${id}`)[0]!;
const named = (name: string) =>
  ctx.sql<Item[]>`SELECT id::int AS id, name, category, duration_minutes, clock_kind, active, catalog_managed, catalog_stop_at AS stop_at FROM service_items WHERE name = ${name} ORDER BY id`;
const tiers = async (id: number) =>
  Object.fromEntries((await ctx.sql<{ tier: string; price: number }[]>`SELECT tier, price FROM service_item_prices WHERE item_id = ${id} ORDER BY tier`).map((r) => [r.tier, Number(r.price)]));
const rules = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', body);
const enter = async (memberId?: number) => (await checkinTag(ctx, seqTag('Y', ++tagNo), { zone: 'female', ...(memberId ? { memberId } : {}) })).id;
const dispatch = async (visitId: number, itemId: number) => {
  const body = { clientKey: randomUUID(), visitId, itemId, tier: 'professional', quantity: 1, startNow: true, technicianId: tech, callType: 'designated', expectedTotal: 39800 };
  const r = await post('/api/clockroom/dispatch', body, ctx.clerk);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const commissionBase = async () =>
  (((await get(`/api/reports/technicians?from=${date}&to=${date}`)) as { rows: { techNo: string; commission: { base: number } }[] }).rows.find((r) => r.techNo === '81')?.commission.base ??
    0) as number;
const stopAudits = () => ctx.sql<{ staffId: number | null; label: string }[]>`
  SELECT staff_id::int AS staff_id, detail->>'label' AS label FROM audit_logs WHERE action = 'price_catalog' AND detail->>'action' = 'items_stop' ORDER BY id`;
const names = (rows: readonly { name: string }[]) => rows.map((r) => r.name).sort();

const FULL: Row = ['SPA', 1, '合成全身舒压', '房间', '80min', 499, 599];
const BATH: Row = ['助浴', 2, '合成药浴（女宾）', '浴区', '30min', 300, null];
const NEW_SPA: Row = ['SPA', 3, '合成热石舒压', '房间', '90min', 599, 699];
const CARE: Row = ['康养', 4, '合成肩颈疏通', '房间', '60min', 399, 499];
const FOOT: Row = ['康养', 5, '合成足底疏通', '房间', '45min', 299, 399];
const NEW_CARE: Row = ['康养', 6, '合成腰背疏通', '房间', '60min', 399, 499];
const TCM: Row = ['中医', 7, '合成艾灸', '房间', '45min', 300, null];

test('切换生效：同步、新建、停用、恢复', async ({ step }) => {
  const id = {} as Record<'full' | 'bath' | 'care' | 'foot' | 'gone' | 'busy' | 'card' | 'water', number>;
  let first: PriceCatalogSet;
  let baseBefore = 0;

  await step('切换前的名单：新建、停用、先不停、要选分类的；没选、看过以后变了、空表都切换不了，什么都没动', async () => {
    id.full = await makeItem('合成全身舒压', 'SPA身体', { clockKind: 'single' });
    id.bath = await makeItem('合成药浴(女宾)', '助浴', { durationMinutes: 30, price: 30000, prices: undefined });
    id.care = await makeItem('合成肩颈疏通', '康养');
    id.foot = await makeItem('合成足底疏通', '足部疗愈', { durationMinutes: 45 });
    id.gone = await makeItem('合成旧项目甲', 'SPA身体');
    id.busy = await makeItem('合成旧项目乙', 'SPA身体');
    id.card = await makeItem('合成旧项目丙', 'SPA身体');
    id.water = await makeItem('合成矿泉水', '合成零售', { technicianRequired: false, durationMinutes: null, price: 1000, prices: undefined });

    // 没走钟房的旧单（钟房上线以前挂的技师明细，没有钟单）：提成按项目时长 60 分钟 × 1.90 元算
    expect((await rules({ enabled: true })).status).toBe(200);
    expect((await post(`/api/clockroom/technicians/${tech}/state`, { action: 'sign_in' }, ctx.clerk)).status).toBe(200);
    const perMinute = { boards: [{ key: 'spa', name: 'SPA', professional: 190, premium: 210 }], categories: { SPA身体: 'spa' }, items: {} };
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/commission', { rules: { base: { kind: 'percent', rateBp: 4000 }, designatedBonus: 0, items: {}, perMinute } })).status).toBe(
      200,
    );
    const old = await enter();
    const [bill] = await ctx.sql<{ id: number }[]>`SELECT bill_id::int AS id FROM visits WHERE id = ${old}`;
    await ctx.sql`
      INSERT INTO bill_lines (bill_id, source, item_id, name, tier, unit_price, quantity, amount, post_key, business_date, posted_by, technician_id, call_type)
      VALUES (${bill!.id}, 'therapist', ${id.full}, '合成全身舒压', 'professional', 39800, 1, 39800, ${randomUUID()}, ${date}, 1, ${tech}, 'rotation')`;
    await payInCash(ctx, [old]);
    baseBefore = await commissionBase();
    expect(baseBefore).toBe(60 * 190);

    // 乙正在做；丙还有一张次卡没用完
    await dispatch(await enter(), id.busy);
    const member = await createMember(ctx);
    await ctx.sql`
      INSERT INTO count_cards (card_no, member_id, name, item_ids, total_uses, remaining, price, source, business_date, sold_by, sold_at)
      VALUES ('CK-SYNC-1', ${member.id}, '合成次卡', ${[id.card]}, 3, 2, 45000, 'opening', ${date}, 1, now())`;

    first = await draftOf([FULL, BATH, NEW_SPA, CARE, FOOT, NEW_CARE, TCM], '第一份');
    const plan = await planOf(first.id);
    expect(plan).toMatchObject({ applies: true, total: 7, restore: [] });
    expect(names(plan.create)).toEqual(['合成热石舒压', '合成腰背疏通', '合成艾灸'].sort());
    expect(plan.stop).toEqual([{ itemId: id.gone, name: '合成旧项目甲' }]);
    expect(plan.held.map((h) => [h.itemId, h.kind, h.why])).toEqual([
      [id.busy, 'busy', '正在做 1 位'],
      [id.card, 'unused', '次卡 1 张没用完'],
    ]);
    // MC3 唯一分类收口：每个板块对应唯一项目分类，不再有多分类歧义，plan.choose 为空
    expect(plan.choose).toEqual([]);

    // 看过以后又多了一个不在表里的：拒绝，再看一眼
    const late = await makeItem('合成旧项目丁', 'SPA身体');
    const stale = await activate(first.id, { planHash: plan.planHash });
    expect([stale.status, errCode(stale)]).toEqual([409, 'PRICE_PLAN_CHANGED']);
    await ctx.sql`UPDATE service_items SET active = false WHERE id = ${late}`;
    expect((await get<PriceCatalogOverview>('/api/admin/price-catalog')).active).toBeNull();
    expect(await item(id.full)).toMatchObject({ durationMinutes: 60, clockKind: 'single' });
    expect((await item(id.gone)).active).toBe(true);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/admin/price-catalog/sets/${first.id}/item-plan`)).status).toBe(403);
  });

  await step('切换：名称、时长、钟型、价格、分类照价目表与唯一项目分类对齐；括号写法不同的是同一个；停掉的不删；旧单提成不变；原样重提不再做一遍', async () => {
    const plan = await planOf(first.id);
    const body = { opKey: randomUUID(), draftId: first.id, planHash: plan.planHash };
    const r = await post('/api/admin/price-catalog/activate', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);

    // 60 分钟单钟 → 80 分钟双钟（70 分钟以内是单钟）：分类与唯一项目分类（SPA / 康养 / 中医 / 助浴）对齐，旧单走 spec_history 提成不变
    expect(await item(id.full)).toMatchObject({ name: '合成全身舒压', category: 'SPA', durationMinutes: 80, clockKind: null, active: true, catalogManaged: false });
    expect(await tiers(id.full)).toEqual({ professional: 49900, premium: 59900 });
    expect(await item(id.bath)).toMatchObject({ name: '合成药浴（女宾）', category: '助浴', active: true });
    expect(await named('合成药浴（女宾）')).toHaveLength(1);
    expect((await named('合成热石舒压'))[0]).toMatchObject({ category: 'SPA', durationMinutes: 90, active: true, catalogManaged: true });
    expect((await named('合成腰背疏通'))[0]).toMatchObject({ category: '康养', active: true });
    expect((await named('合成艾灸'))[0]).toMatchObject({ category: '中医', active: true });
    expect([(await item(id.gone)).active, (await item(id.busy)).active, (await item(id.card)).active, (await item(id.water)).active]).toEqual([false, true, true, true]);
    expect([(await item(id.busy)).stopAt, (await item(id.card)).stopAt].every(Boolean)).toBe(true);
    // 旧单的提成不跟着新时长变（PC44）
    expect(await commissionBase()).toBe(baseBefore);
    const audits = await stopAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]!.label).toContain('「合成旧项目甲」');
    // 正在做的还能加钟
    const [s] = await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM technician_sessions WHERE item_id = ${id.busy}`;
    const ext = await post(`/api/clockroom/sessions/${s!.id}/extend`, { clientKey: randomUUID(), quantity: 1, expectedTotal: 39800 }, ctx.clerk);
    expect(ext.status, JSON.stringify(ext.body)).toBe(200);

    // 原样重提：拿回结果，停用、新建都不再来一遍
    await ctx.sql`UPDATE service_items SET active = true WHERE id = ${id.gone}`;
    expect((await post('/api/admin/price-catalog/activate', body)).status).toBe(200);
    expect((await item(id.gone)).active).toBe(true);
    expect(await stopAudits()).toHaveLength(1);
    expect(await named('合成热石舒压')).toHaveLength(1);
    await ctx.sql`UPDATE service_items SET active = false WHERE id = ${id.gone}`;
    // 对得上以后：正式表里只剩占着的两个
    const official = await get<OfficialPlan>('/api/admin/catalog/official');
    expect(official).toMatchObject({ source: 'price', title: '第一份', counts: { same: 7, update: 0, create: 0, skip: 0, outside: 2 } });
  });

  await step('空下来自动停：做完就停；次卡用完也停；店主重新启用的不会又被停', async () => {
    expect(await sweepCatalogStops(ctx.sql)).toBe(0);
    const [s] = await ctx.sql<{ id: number; visitId: number }[]>`SELECT id::int AS id, visit_id::int AS visit_id FROM technician_sessions WHERE item_id = ${id.busy}`;
    // 有预约的也算占着
    await ctx.sql`UPDATE technician_sessions SET started_at = now() - interval '60 minutes' WHERE id = ${s!.id}`;
    expect((await post(`/api/clockroom/sessions/${s!.id}/finish`, undefined, ctx.clerk)).status).toBe(200);
    await ctx.sql`
      INSERT INTO bookings (booking_no, kind, source, status, guest_name, item_id, starts_at, ends_at, business_date, created_by, client_key, request_hash)
      VALUES ('YY-SYNC-1', 'technician', 'phone', 'confirmed', '合成客人', ${id.busy}, now() + interval '1 hour', now() + interval '2 hours', ${date}, 1, ${randomUUID()}, ${'0'.repeat(64)})`;
    expect(await sweepCatalogStops(ctx.sql)).toBe(0);
    await ctx.sql`UPDATE bookings SET status = 'cancelled', cancelled_at = now(), cancelled_by = 1, cancel_reason = '合成' WHERE booking_no = 'YY-SYNC-1'`;
    expect(await sweepCatalogStops(ctx.sql)).toBe(1);
    expect(await item(id.busy)).toMatchObject({ active: false, stopAt: null });
    expect((await stopAudits()).at(-1)).toMatchObject({ staffId: null, label: expect.stringContaining('「合成旧项目乙」') });

    await ctx.sql`UPDATE count_cards SET remaining = 0, status = 'used_up' WHERE card_no = 'CK-SYNC-1'`;
    expect(await sweepCatalogStops(ctx.sql)).toBe(1);
    expect((await item(id.card)).active).toBe(false);
    // 店主又启用：没有记号，每分钟的任务不管它
    await ctx.sql`UPDATE service_items SET active = true WHERE id = ${id.card}`;
    expect(await sweepCatalogStops(ctx.sql)).toBe(0);
    expect((await item(id.card)).active).toBe(true);
  });

  await step('加回价目表、整体回滚：恢复成原来那个，不另建；空的按摩表拦下', async () => {
    const back: Row = ['SPA', 8, '合成旧项目甲', '房间', '60min', 459, 559];
    const second = await draftOf([FULL, BATH, NEW_SPA, CARE, FOOT, NEW_CARE, back], '第二份');
    const plan = await planOf(second.id);
    expect(plan.restore).toEqual([{ itemId: id.gone, name: '合成旧项目甲' }]);
    expect([names(plan.create), names(plan.stop), plan.choose]).toEqual([[], ['合成旧项目丙', '合成艾灸'].sort(), []]);
    const r = await activate(second.id, { planHash: plan.planHash });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await item(id.gone)).toMatchObject({ active: true, category: 'SPA' });
    expect(await tiers(id.gone)).toEqual({ professional: 45900, premium: 55900 });
    const moxa = (await named('合成艾灸'))[0]!;
    expect(moxa.active).toBe(false);

    const active = (await get<PriceCatalogOverview>('/api/admin/price-catalog')).active!.id;
    expect((await post('/api/admin/price-catalog/rollback', { activeId: active, reason: '合成回滚', opKey: randomUUID() })).status).toBe(200);
    expect([(await item(moxa.id)).active, (await item(id.gone)).active]).toEqual([true, false]);
    expect(await named('合成艾灸')).toHaveLength(1);
    expect(await named('合成旧项目甲')).toHaveLength(1);

    const empty = await draftOf([], '空的按摩表');
    const blocked = await activate(empty.id);
    expect([blocked.status, errCode(blocked)]).toEqual([422, 'PRICE_MASSAGE_EMPTY']);
    expect((await item(id.full)).active).toBe(true);
    await post('/api/admin/price-catalog/discard', { opKey: randomUUID(), draftId: empty.id });
  });

  await step('改生效中的一项：时长、名称马上跟着改；停用时有人在做的等空下来；换板块还是原来那个', async () => {
    const setId = (await get<PriceCatalogOverview>('/api/admin/price-catalog')).active!.id;
    const entry = async (name: string) => (await get<PriceCatalogSet>(`/api/admin/price-catalog/sets/${setId}`)).entries.find((e) => e.name === name) as PriceCatalogEntry;
    const e = await entry('合成全身舒压');
    const edited = await post(`/api/admin/price-catalog/entries/${e.id}`, { ...e, name: '合成全身舒压（新）', durationMinutes: 70, opKey: randomUUID() });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(await item(id.full)).toMatchObject({ name: '合成全身舒压（新）', durationMinutes: 70, category: 'SPA', active: true });
    expect(await commissionBase()).toBe(baseBefore);

    const hot = (await named('合成热石舒压'))[0]!;
    const h = await entry('合成热石舒压');
    const moved = await post(`/api/admin/price-catalog/entries/${h.id}`, { ...h, section: '助浴', opKey: randomUUID() });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await named('合成热石舒压')).toMatchObject([{ id: hot.id, category: '助浴', active: true }]);

    await ctx.sql`
      INSERT INTO bookings (booking_no, kind, source, status, guest_name, item_id, starts_at, ends_at, business_date, created_by, client_key, request_hash)
      VALUES ('YY-SYNC-2', 'technician', 'phone', 'confirmed', '合成客人', ${hot.id}, now() + interval '1 hour', now() + interval '2 hours', ${date}, 1, ${randomUUID()}, ${'0'.repeat(64)})`;
    const live = await entry('合成热石舒压');
    const off = await post(`/api/admin/price-catalog/entries/${live.id}/active`, { opKey: randomUUID(), version: live.version, active: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect((await item(hot.id)).active).toBe(true);
    await ctx.sql`UPDATE bookings SET status = 'cancelled', cancelled_at = now(), cancelled_by = 1, cancel_reason = '合成' WHERE booking_no = 'YY-SYNC-2'`;
    expect(await sweepCatalogStops(ctx.sql)).toBe(1);
    expect((await item(hot.id)).active).toBe(false);
    expect((await post(`/api/admin/price-catalog/entries/${live.id}/active`, { opKey: randomUUID(), version: live.version! + 1, active: true })).status).toBe(200);
    expect((await item(hot.id)).active).toBe(true);
  });
});

test('技师项目正式表：照生效中的价目表核对、套用', async ({ step }) => {
  const URL = '/api/admin/catalog/official';
  await step('以前从价目表新建、分类对不上的列出来，套用才改；改之前的旧单提成照旧；原样重提拿回原结果、并发只做一次', async () => {
    // 上一条里在页面上改过名：照改过的名字导
    await switchTo([['SPA', 1, '合成全身舒压（新）', '房间', '80min', 499, 599], NEW_SPA, CARE], '第三份');
    const full = (await named('合成全身舒压（新）'))[0]!;
    const hot = (await named('合成热石舒压')).find((i) => i.active)!;
    // 以前的样子：旧分类写「SPA身体」与唯一分类「SPA」不一致；时长也被人在消费项目里改过
    await ctx.sql`UPDATE service_items SET category = 'SPA身体', catalog_category_kept = false WHERE id = ${hot.id}`;
    await ctx.sql`UPDATE service_items SET duration_minutes = 50 WHERE id = ${full.id}`;
    const stray = await makeItem('合成另建项目', 'SPA身体');
    const plan = await get<OfficialPlan>(URL);
    expect(plan.counts).toMatchObject({ same: 1, update: 2, create: 0, outside: 1 });
    const row = (name: string) => plan.rows.find((r) => r.name === name)!;
    expect(row('合成热石舒压').changes.join()).toContain('分类 SPA身体 → SPA');
    expect(row('合成全身舒压（新）').changes).toEqual(['时长 50 分钟 → 80 分钟']);
    expect(row('合成另建项目')).toMatchObject({ action: 'outside', itemId: stray, stop: 'now' });
    expect(plan.toStop).toBe(1);

    const before = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM service_item_spec_history`)[0]!.n;
    const body = { clientKey: randomUUID(), planHash: plan.planHash };
    // 两次一起来：都排到锁后再放，只做一次、两边拿到一样的数
    const release = await holdLock(ctx.sql, (tx) => tx`SELECT pg_advisory_xact_lock(hashtext('catalog_official_table'))`);
    const both = [post(URL, body), post(URL, body)];
    await waitForLockWaiters(ctx.sql, 2);
    await release();
    const done = await Promise.all(both);
    expect(done.map((r) => r.status)).toEqual([200, 200]);
    expect(done.map((r) => r.body.replayed).sort()).toEqual([false, true]);
    for (const r of done) expect(r.body).toMatchObject({ updated: 2, created: 0, stopped: 1 });
    expect(await item(hot.id)).toMatchObject({ category: 'SPA' });
    expect(await item(full.id)).toMatchObject({ durationMinutes: 80 });
    expect((await item(stray)).active).toBe(false);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM service_item_spec_history`)[0]!.n).toBe(before + 2);
    const after = await get<OfficialPlan>(URL);
    expect(after.counts).toEqual({ same: 3, update: 0, create: 0, skip: 0, outside: 0 });
    expect(after.lastApplied).toMatchObject({ updated: 2, created: 0, stopped: 1 });
    // 同一个编号换了内容、旧的核对结果：都拒绝
    const other = await post(URL, { ...body, planHash: 'f'.repeat(64) });
    expect([other.status, errCode(other)]).toEqual([409, 'CLIENT_KEY_REUSED']);
    const stale = await post(URL, { clientKey: randomUUID(), planHash: plan.planHash });
    expect([stale.status, errCode(stale)]).toEqual([409, 'OFFICIAL_PLAN_STALE']);
    // 改分类以后启动对齐保持唯一项目分类
    const { alignPriceItemCategories } = await import('../src/server/modules/price-catalog');
    await alignPriceItemCategories(ctx.sql);
    expect((await item(hot.id)).category).toBe('SPA');
  });
  await step('次卡没用完的列着、能自己点停；旧时长历史只追加', async () => {
    const stray = await makeItem('合成次卡项目', 'SPA身体');
    const [m] = await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM members ORDER BY id DESC LIMIT 1`;
    await ctx.sql`
      INSERT INTO count_cards (card_no, member_id, name, item_ids, total_uses, remaining, price, source, business_date, sold_by, sold_at)
      VALUES ('CK-SYNC-2', ${m!.id}, '合成次卡', ${[stray]}, 3, 2, 45000, 'opening', ${date}, 1, now())`;
    const row = (await get<OfficialPlan>(URL)).rows.find((r) => r.itemId === stray)!;
    expect(row).toMatchObject({ action: 'outside', stop: 'ask' });
    expect(row.note).toContain('次卡 1 张没用完');
    expect((await post('/api/admin/item-room-groups/stop-outside', { itemIds: [stray] })).status).toBe(200);
    expect(await item(stray)).toMatchObject({ active: false, stopAt: null });
    expect((await get<OfficialPlan>(URL)).counts.outside).toBe(0);
    await expect(ctx.sql`UPDATE service_item_spec_history SET duration_minutes = 1`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM service_item_spec_history`).rejects.toThrow();
  });
  await step('停用行还留着旧对接、同名的在用项在别的板块：项目归在用项，不会同步完又被停掉', async () => {
    const old: Row = ['SPA', 1, '合成挪板块', '房间', '60min', 399, 499];
    await switchTo([old], '挪板块以前');
    const was = (await named('合成挪板块'))[0]!;
    const next = await draftOf([old], '挪板块以后');
    const e = next.entries.find((x) => x.name === '合成挪板块')!;
    expect((await post(`/api/admin/price-catalog/entries/${e.id}/active`, { opKey: randomUUID(), version: e.version, active: false })).status).toBe(200);
    const { id: _id, version: _version, ...copy } = e;
    const added = await post(`/api/admin/price-catalog/sets/${next.id}/entries`, { ...copy, section: '助浴', opKey: randomUUID() });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const plan = await planOf(next.id);
    expect([plan.create, plan.stop, plan.held]).toEqual([[], [], []]);
    const r = await activate(next.id, { planHash: plan.planHash });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await named('合成挪板块')).toMatchObject([{ id: was.id, active: true }]);
  });
  await step('对接收银项目、自动对接与升序锁几个项目的（按摩项目分类）同时来：排队，不互相等死', async () => {
    const low = await makeItem('合成锁序低', 'SPA身体');
    const high = await makeItem('合成锁序高', 'SPA身体');
    await ctx.sql`UPDATE service_items SET active = false WHERE id = ${low}`;
    const entryKey = (await get<{ entryKey: string }[]>('/api/admin/price-catalog/links'))[0]!.entryKey;
    for (const send of [() => post('/api/admin/price-catalog/links', { opKey: randomUUID(), entryKey, itemId: high }), () => post('/api/admin/price-catalog/links/auto', { opKey: randomUUID() })]) {
      let grab: () => Promise<unknown> = async () => {};
      const release = await holdLock(ctx.sql, async (tx) => {
        await tx`SELECT id FROM service_items WHERE id = ${low} FOR UPDATE`;
        grab = () => tx`SELECT id FROM service_items WHERE id = ${high} FOR UPDATE NOWAIT`;
      });
      const going = send();
      await waitForLockWaiters(ctx.sql, 1);
      // 它在等编号小的那个时，编号大的还没被它占着
      const got = await grab().then(
        () => 'ok',
        (e: Error) => e.message,
      );
      await release();
      expect(got).toBe('ok');
      expect((await going).status).toBe(200);
    }
  });
  await step('第二家店的价目表只写本店价：切换前没有名单，不新建、不停用收银项目', async () => {
    const before = await ctx.sql`SELECT id, active FROM service_items ORDER BY id`;
    const [store] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('PC38', '合成二店', 1) RETURNING id::int AS id`;
    await withOwnerInStore(ctx, store!.id, async () => {
      const d = await draftOf([['SPA', 1, '合成二店项目', '房间', '80min', 499, 599]], '二店的');
      expect(await planOf(d.id)).toMatchObject({ applies: false, create: [], stop: [], held: [], choose: [] });
      const r = await activate(d.id);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    });
    expect(await ctx.sql`SELECT id, active FROM service_items ORDER BY id`).toEqual(before);
  });
});
