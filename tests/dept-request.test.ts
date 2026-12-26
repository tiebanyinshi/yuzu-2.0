// 一键申购与最低数量、库管直接下单（店主 2026-12-25，docs/DEPT_ASSETS.md 第 7.2 节，迁移 1120）：
//   · 选项里现有、在路上、日均、上次填的地点对得上；默认数量按整箱凑；
//   · 最低数量只有主管、库管、店主能设，别人改过的要刷新，原样重提不多记；
//   · 每天只算一次：只提醒的发消息、自动的合成一张，两个进程同时来、中途断了重来都只有一张，在路上的先算进去；一个部门出错不拖住别的；
//   · 库管按供应商直接下单：两个人同时点只下一张，原样重提拿回原来那张；到询价门槛、没有供应商或价格的交给采购；
//   · 自动补货的草稿自动提交默认关，打开以后只有不用审批的才提交。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeptRequestOptions, ToBuy } from '../src/shared/dept-request';
import { suggestedMinimum, suggestedQtyMilli, wholePacksFor, type DeptRequestItem } from '../src/shared/dept-request';
import { runDeptMinimums } from '../src/server/modules/dept-request';
import { runAutoReplenish } from '../src/server/modules/inventory/auto-replenish';
import { todayIn } from '../src/server/modules/inventory/common';
import { shiftDate } from '../src/shared/labels';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
const q = (n: number) => Math.round(n * 1000);
const depts: Record<string, number> = {};
const as: Record<string, string> = {};
let supplier = 0;
const at = (hhmm: string) => new Date(`${today}T${hhmm}:00+08:00`);

async function ok<T = any>(res: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body as T;
}
const options = (who: string, dept?: number) => ok<DeptRequestOptions>(api(ctx.app, as[who] ?? ctx.owner, 'GET', `/api/erp/dept-request/options${dept ? `?dept=${dept}` : ''}`));
const material = async (code: string, extra: Record<string, unknown> = {}) =>
  (
    await ok<{ id: number }>(
      api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name: `申购物品${code}`, inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(6), refPriceCents: 600, ...extra }),
      201,
    )
  ).id;
const submit = (who: string, lines: { materialId: number; qtyMilli: number; unit: string }[], extra: Record<string, unknown> = {}) =>
  ok<{ request: any }>(api(ctx.app, as[who]!, 'POST', '/api/erp/requests', { clientKey: randomUUID(), lines: lines.map((l) => ({ name: '东西', purpose: '客用消耗', ...l })), ...extra }), 201);
const minimum = (who: string | null, body: Record<string, unknown>) =>
  api(ctx.app, who ? as[who]! : ctx.owner, 'PUT', '/api/erp/dept-request/minimums', { clientKey: randomUUID(), version: 0, ...body });
const requestsOf = (dept: number) => ctx.sql<{ id: number; note: string; status: string }[]>`SELECT id, note, status FROM purchase_requests WHERE department_id = ${dept} ORDER BY id`;
const toBuy = () => ok<ToBuy>(api(ctx.app, ctx.owner, 'GET', '/api/inventory/to-buy'));

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockHoldEnabled: true, approvalFreeDays: 30 }));
  for (const k of ['甲', '乙', '丙'] as const) {
    await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name: `申购部${k}` });
    depts[k] = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM departments WHERE name = ${`申购部${k}`}`)[0]!.id);
  }
  for (const [k, dept, username] of [
    ['head', '甲', 'dr_head'],
    ['staff', '甲', 'dr_staff'],
    ['other', '乙', 'dr_other'],
  ] as const) {
    await createStaff(ctx.sql, { username, displayName: username, role: 'backoffice', duties: ['request'], departmentId: depts[dept]!, password: PASSWORD, mustChangePassword: false });
    as[k] = await login(ctx.app, username);
  }
  await ctx.sql`UPDATE departments SET head_id = (SELECT id FROM staff WHERE username = 'dr_head') WHERE id = ${depts['甲']!}`;
  const s = await ok<{ id: number; code: string }[]>(api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'DR-S', name: '申购供应商' }), 201);
  supplier = s.find((x) => x.code === 'DR-S')!.id;
}, 120_000);
afterAll(() => ctx.close());

describe('默认数量（纯函数）', () => {
  const item = (o: Partial<DeptRequestItem>) =>
    ({ inventoryUnit: '个', purchaseUnit: '箱', factorMilli: 6000, onHandMilli: 0, onTheWayMilli: 0, dailyMilli: null, minimum: null, ...o }) as DeptRequestItem;
  it('补到够用两周、按整箱凑；设了最低数量的补到设好的数；够了就是 0；没有用量也没有货的给一箱', () => {
    expect(wholePacksFor(item({}), 6001)).toBe(2000);
    expect(suggestedQtyMilli(item({ dailyMilli: 1000, onHandMilli: 1000, onTheWayMilli: 1000 }))).toBe(2000);
    expect(suggestedQtyMilli(item({ dailyMilli: 1000, onHandMilli: 20_000 }))).toBe(0);
    expect(suggestedQtyMilli(item({ dailyMilli: 1000, minimum: { lowMilli: 5000, fillMilli: 30_000, mode: 'notify', version: 1 } }))).toBe(5000);
    expect(suggestedQtyMilli(item({}))).toBe(1000);
    expect(suggestedMinimum(item({ dailyMilli: 1500 }))).toEqual({ lowMilli: 11_000, fillMilli: 32_000 });
    expect(suggestedMinimum(item({}))).toBeNull();
  });
});

describe('一键申购的选项', () => {
  it('在路上的、上次填的地点和费用归属、最近几张都带出来；只能看自己部门的', async () => {
    const id = await material('DRA1');
    await submit('staff', [{ materialId: id, qtyMilli: q(2), unit: '箱' }], { deliveryAddress: '三楼布草间', budgetProject: '日常', needBy: shiftDate(today, 3) });
    const o = await options('staff');
    expect(o.department.id).toBe(depts['甲']);
    expect(o.departments).toEqual([]);
    expect(o.items.find((i) => i.materialId === id)).toMatchObject({ onHandMilli: 0, onTheWayMilli: q(12), minimum: null, dailyMilli: null });
    expect(o.defaults).toEqual({ deliveryAddress: '三楼布草间', budgetProject: '日常', purpose: '客用消耗', needByDays: 3 });
    expect((await ok<DeptRequestOptions>(api(ctx.app, as.staff!, 'GET', `/api/erp/dept-request/options?material=${id}`))).items.map((i) => i.materialId)).toEqual([id]);
    expect(o.recent[0]!.lines).toEqual([{ materialId: id, name: '申购物品DRA1', qtyMilli: q(2), unit: '箱' }]);
    expect((await api(ctx.app, as.staff!, 'GET', `/api/erp/dept-request/options?dept=${depts['乙']}`)).status).toBe(403);
    const r = await requestsOf(depts['甲']!);
    const detail = await ok(api(ctx.app, as.staff!, 'GET', `/api/erp/requests/${r.at(-1)!.id}`));
    expect(detail).toMatchObject({ deliveryAddress: '三楼布草间', budgetProject: '日常' });
  });
});

describe('设最低数量', () => {
  it('主管能设、普通员工和别的部门不能；原样重提不多记；别人改过的要刷新；不设了就删掉', async () => {
    const id = await material('DRB1');
    const body = { departmentId: depts['甲'], materialId: id, minimum: { lowMilli: q(5), fillMilli: q(12), mode: 'notify' } };
    expect((await minimum('staff', body)).status).toBe(403);
    expect((await minimum('other', body)).status).toBe(403);
    expect((await minimum('head', { ...body, minimum: { lowMilli: q(5), fillMilli: q(5), mode: 'notify' } })).status).toBe(400);
    expect((await minimum('head', { ...body, minimum: { lowMilli: 1500, fillMilli: q(5), mode: 'notify' } })).body.error.code).toBe('MINIMUM_DECIMALS');
    const key = randomUUID();
    const made = await ok(minimum('head', { ...body, clientKey: key }));
    expect(made.minimum).toEqual({ lowMilli: q(5), fillMilli: q(12), mode: 'notify', version: 1 });
    expect(await ok(minimum('head', { ...body, clientKey: key }))).toEqual(made);
    expect((await minimum('head', { ...body, clientKey: key, minimum: { ...body.minimum, mode: 'auto' } })).status).toBe(409);
    expect((await minimum(null, { ...body, version: 0 })).body.error.code).toBe('VERSION_CONFLICT');
    // 两个人拿着同一版同时改：一个成、一个刷新
    const both = await Promise.all([minimum('head', { ...body, version: 1 }), minimum(null, { ...body, version: 1 })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await options('head')).items.find((i) => i.materialId === id)!.minimum!.version).toBe(2);
    expect((await ok(minimum('head', { ...body, version: 2, minimum: null }))).minimum).toBeNull();
    expect(Number((await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'dept_minimum' AND target_id = ${String(id)}`)[0]!.n)).toBe(3);
  });
});

describe('每天早上算一次', () => {
  it('没到点不算；两个进程同时来只开一张、只提醒一次；当天再来不动；在路上的算进去，第二天不重复开', async () => {
    const remind = await material('DRC1');
    const auto = await material('DRC2');
    const dept = depts['甲']!;
    await ok(minimum('head', { departmentId: dept, materialId: remind, minimum: { lowMilli: q(5), fillMilli: q(12), mode: 'notify' } }));
    await ok(minimum('head', { departmentId: dept, materialId: auto, minimum: { lowMilli: q(5), fillMilli: q(13), mode: 'auto' } }));
    const before = (await requestsOf(dept)).length;
    expect(await runDeptMinimums(ctx, at('06:29'))).toEqual({ notified: 0, requests: 0 });
    const runs = await Promise.all([runDeptMinimums(ctx, at('06:30')), runDeptMinimums(ctx, at('06:30'))]);
    expect(runs.reduce((s, r) => s + r.requests, 0)).toBe(1);
    expect(runs.reduce((s, r) => s + r.notified, 0)).toBe(1);
    const list = await requestsOf(dept);
    expect(list).toHaveLength(before + 1);
    const made = await ok(api(ctx.app, as.head!, 'GET', `/api/erp/requests/${list.at(-1)!.id}`));
    // 差 13 个，凑成 3 箱；记在主管名下，不用审批
    expect(made).toMatchObject({ status: 'approved', reviewRoute: 'auto' });
    expect(made.lines.map((l: any) => [Number(l.materialId), Number(l.qtyMilli), l.unit])).toEqual([[auto, q(3), '箱']]);
    const notes = await ctx.sql<{ title: string }[]>`SELECT n.title FROM oa_notifications n JOIN staff s ON s.id = n.staff_id WHERE s.username = 'dr_head' ORDER BY n.id`;
    expect(notes.map((n) => n.title)).toEqual(expect.arrayContaining(['申购部甲有 1 样快用完了', `申购部甲自动开了申购 ${made.docNo}`]));
    expect(await runDeptMinimums(ctx, at('09:00'))).toEqual({ notified: 0, requests: 0 });
    // 第二天：自动的已经在路上，不再开；只提醒的还没申购，再提醒一次
    const next = new Date(at('07:00').getTime() + 86_400_000);
    expect(await runDeptMinimums(ctx, next)).toEqual({ notified: 1, requests: 0 });
  });

  it('开好单、还没记下就断了：重来认回原来那张；一个部门一直出错不拖住别的部门', async () => {
    const id = await material('DRC3');
    await ok(minimum(null, { departmentId: depts['乙'], materialId: id, minimum: { lowMilli: q(5), fillMilli: q(12), mode: 'auto' } }));
    await ok(minimum(null, { departmentId: depts['丙'], materialId: id, minimum: { lowMilli: q(5), fillMilli: q(12), mode: 'auto' } }));
    const day = (n: number) => new Date(at('07:00').getTime() + n * 86_400_000);
    // 乙的那张开不出来
    await ctx.sql.unsafe(`
      CREATE FUNCTION test_block_dept() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.department_id = ${depts['乙']} THEN RAISE EXCEPTION '测试：写不进去'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_block_dept BEFORE INSERT ON purchase_requests FOR EACH ROW EXECUTE FUNCTION test_block_dept();`);
    try {
      await expect(runDeptMinimums(ctx, day(2))).rejects.toThrow('写不进去');
    } finally {
      await ctx.sql.unsafe('DROP TRIGGER test_block_dept ON purchase_requests; DROP FUNCTION test_block_dept();');
    }
    expect(await requestsOf(depts['丙']!)).toHaveLength(1);
    expect(await requestsOf(depts['乙']!)).toHaveLength(0);
    // 半小时内不重试；过了再来就补上
    expect((await runDeptMinimums(ctx, day(2))).requests).toBe(0);
    const reopen = () =>
      ctx.sql`UPDATE dept_minimum_runs SET status = 'failed', finished_at = now() - interval '1 hour' WHERE status <> 'done' OR warehouse_id IN (SELECT id FROM warehouses WHERE department_id = ${depts['丙']!})`;
    await reopen();
    expect((await runDeptMinimums(ctx, day(2))).requests).toBe(1);
    expect(await requestsOf(depts['乙']!)).toHaveLength(1);
    expect(await requestsOf(depts['丙']!)).toHaveLength(1);
    const [run] = await ctx.sql<{ status: string; requestId: number }[]>`
      SELECT r.status, r.request_id FROM dept_minimum_runs r JOIN warehouses w ON w.id = r.warehouse_id WHERE w.department_id = ${depts['丙']!} ORDER BY run_date DESC LIMIT 1`;
    expect(run).toMatchObject({ status: 'done', requestId: (await requestsOf(depts['丙']!))[0]!.id });
  });
});

describe('库管直接下单', () => {
  const order = (body: Record<string, unknown>, cookie = ctx.owner) => api(ctx.app, cookie, 'POST', '/api/inventory/to-buy/order', { clientKey: randomUUID(), supplierId: supplier, ...body });

  it('几个部门要的合成一张；两个人同时点只下一张；原样重提拿回原来那张；没有供应商的交给采购；没有核库权限的不能下', async () => {
    const id = await material('DRD1', { defaultSupplierId: supplier });
    const orphan = await material('DRD2');
    await submit('staff', [{ materialId: id, qtyMilli: q(1), unit: '箱' }]);
    await submit('other', [
      { materialId: id, qtyMilli: q(4), unit: '个' },
      { materialId: orphan, qtyMilli: q(1), unit: '箱' },
    ]);
    const b = await toBuy();
    const g = b.groups.find((x) => x.supplier.id === supplier)!;
    expect(g.lines.map((l) => [l.departmentName, l.qtyMilli, l.unit])).toEqual([
      ['申购部甲', q(1), '箱'],
      ['申购部乙', q(4), '个'],
    ]);
    expect(g.overQuote).toBe(false);
    expect(JSON.stringify(b)).not.toContain('rice');
    expect(b.forPurchaser.find((f) => f.why === '没有设默认供应商')!.count).toBeGreaterThan(0);
    const lineIds = g.lines.map((l) => l.lineId);
    expect((await order({ lineIds }, as.staff)).status).toBe(403);
    expect((await order({ lineIds: lineIds.slice(0, 1) })).body.error.code).toBe('TO_BUY_CHANGED');
    const key = randomUUID();
    const both = await Promise.all([order({ lineIds, clientKey: key }), order({ lineIds })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const [po] = await ctx.sql<{ id: number; status: string; n: number; qty: number }[]>`
      SELECT po.id, po.status, count(*)::int AS n, max(pl.base_qty_milli) AS qty FROM purchase_orders po JOIN purchase_order_lines pl ON pl.po_id = po.id WHERE po.supplier_id = ${supplier} GROUP BY po.id`;
    // 6 + 4 个，凑成 2 箱
    expect(po).toMatchObject({ status: 'approved', n: 1, qty: q(12) });
    if (both[0]!.status === 200) {
      expect(await ok(order({ lineIds, clientKey: key }))).toMatchObject({ poId: Number(po!.id), replayed: true });
      expect((await order({ lineIds: lineIds.slice(0, 1), clientKey: key })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    }
    expect((await toBuy()).groups.some((x) => x.supplier.id === supplier)).toBe(false);
  });

  it('同一个编号并发来两次只下一张；确认作废以后原编号不再下', async () => {
    const id = await material('DRD3', { defaultSupplierId: supplier });
    await submit('staff', [{ materialId: id, qtyMilli: q(1), unit: '箱' }]);
    const lineIds = (await toBuy()).groups.find((x) => x.supplier.id === supplier)!.lines.map((l) => l.lineId);
    const dead = randomUUID();
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${dead}/abandon`, { type: 'keeper_order', summary: '下单' }));
    expect((await order({ lineIds, clientKey: dead })).body.error.code).toBe('OP_ABANDONED');
    const key = randomUUID();
    const two = await Promise.all([order({ lineIds, clientKey: key }), order({ lineIds, clientKey: key })]);
    expect(two.map((r) => r.status)).toEqual([200, 200]);
    expect(two[0]!.body.poId).toBe(two[1]!.body.poId);
  });

  it('合计到了询价门槛的标出来，下单被拒', async () => {
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { quoteThresholdCents: 1000 }));
    const id = await material('DRD4', { defaultSupplierId: supplier });
    await submit('staff', [{ materialId: id, qtyMilli: q(2), unit: '箱' }]);
    const g = (await toBuy()).groups.find((x) => x.supplier.id === supplier)!;
    expect(g.overQuote).toBe(true);
    expect((await order({ lineIds: g.lines.map((l) => l.lineId) })).body.error.code).toBe('TO_BUY_QUOTE');
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { quoteThresholdCents: 100_000 }));
  });
});

describe('自动补货的草稿自动提交', () => {
  it('默认关：只有草稿；打开以后不用审批的提交，要审批的、没有价格的留着草稿', async () => {
    const rules = (body: Record<string, unknown>) => ok(api(ctx.app, ctx.owner, 'PUT', '/api/purchase-suggestions/auto/rules', body));
    const run = async (code: string, extra: Record<string, unknown> = {}) => {
      const s = await ok<{ id: number; code: string }[]>(api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: `S-${code}`, name: `供应商${code}` }), 201);
      await material(code, { defaultSupplierId: s.find((x) => x.code === `S-${code}`)!.id, lowStockMilli: q(5), ...extra });
      const r = (await runAutoReplenish(ctx, at('08:00'), { force: true }))!;
      const [po] = await ctx.sql<{ id: number; status: string }[]>`SELECT po.id, po.status FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id WHERE s.code = ${`S-${code}`}`;
      return { ...po!, submitted: r.submittedIds.includes(Number(po!.id)) };
    };
    await rules({ enabled: true, time: '05:30' });
    expect(await run('DRE1')).toMatchObject({ status: 'draft', submitted: false });
    await rules({ autoSubmit: true });
    expect(await run('DRE2')).toMatchObject({ status: 'approved', submitted: true });
    expect(await run('DRE3', { refPriceCents: null })).toMatchObject({ status: 'draft', submitted: false });
    // 超过免确认金额，要负责人确认
    await ctx.sql`INSERT INTO settings (key, value) VALUES ('inventory_approval_threshold_cents', '50000'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    expect(await run('DRE4', { refPriceCents: 90_000 })).toMatchObject({ status: 'draft', submitted: false });
  });
});
