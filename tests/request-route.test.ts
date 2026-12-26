// 申购走哪条路（店主 2026-12-25 DA7，docs/DEPT_ASSETS.md 第 7 节，迁移 1117、1119）：
//   · 常规物资没超免审批天数：提交就通过，不要主管确认、不要采购审核，留好货等库管发；没有用量的不按天数拦；
//   · 超过的要写原因，进审批中心由总经办批（没有总经办的人就是店主），提单人不能批自己的；批了通过、退回放出留货；
//   · 有新品、免审批天数填 0 的照旧审批；部门现有、在路上的都算进去；两个人同时提也不会都按没超过；
//   · 单样能单独设天数；每个部门的负责人与员工默认都能提。

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalCard } from '../src/shared/approvals';
import { positionDefaults, POSITIONS } from '../src/shared/positions';
import { ALL_PERMISSIONS } from '../src/shared/permissions';
import type { RequestRoutePreview } from '../src/shared/request-route';
import { requestStatusLabel, type PurchaseRequest } from '../src/shared/requests';
import { createStaff } from '../src/server/modules/staff';
import { todayIn } from '../src/server/modules/inventory/common';
import { approvalChecks } from '../src/server/modules/approvals/engine';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let deptId = 0;
let whId = 0;
let req = '';
let gmo = '';
let headId = 0;
let mat = 0;
let seq = 0;
const q = (n: number) => Math.round(n * 1000);
async function ok<T = any>(res: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body as T;
}
const rules = (patch: Record<string, unknown>) => ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', patch));
const line = (n: number, o: Record<string, unknown> = {}) => ({ materialId: mat, name: '常规物资', purpose: '客用消耗', qtyMilli: q(n), unit: '个', ...o });
const submit = (n: number, o: Record<string, unknown> = {}, cookie = req) => api(ctx.app, cookie, 'POST', '/api/erp/requests', { clientKey: randomUUID(), lines: [line(n)], ...o });
const doc = (body: Record<string, unknown>) =>
  ok(
    api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      action: 'submit',
      approveNow: ['opening'].includes(String(body.docType)),
      docDate: todayIn(ctx.config.timezone),
      ...body,
    }),
    201,
  );
const mine = (cookie: string) => ok<{ cards: ApprovalCard[] }>(api(ctx.app, cookie, 'GET', '/api/approvals?tab=mine')).then((r) => (Array.isArray(r) ? (r as ApprovalCard[]) : r.cards));
const decide = (cookie: string, id: number, action: 'approve' | 'return', body: Record<string, unknown> = {}) => api(ctx.app, cookie, 'POST', `/api/approvals/${id}/${action}`, { level: 1, ...body });

beforeAll(async () => {
  ctx = await setup();
  await rules({ stockHoldEnabled: true, approvalFreeDays: 30, stockCheckEnabled: true, deptConfirm: 'all' });
  await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name: '免审部' });
  deptId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM departments WHERE name = '免审部'`)[0]!.id);
  whId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM warehouses WHERE department_id = ${deptId}`)[0]!.id);
  const base = { password: PASSWORD, mustChangePassword: false, role: 'backoffice' as const, departmentId: deptId };
  await createStaff(ctx.sql, { ...base, username: 'route_req', displayName: '免审员工', duties: ['request'] });
  await createStaff(ctx.sql, { ...base, username: 'route_head', displayName: '免审主管', duties: ['request'] });
  headId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'route_head'`)[0]!.id);
  // 有主管、规则是「全部都要主管确认」：不用审批的照样跳过
  await ctx.sql`UPDATE departments SET head_id = ${headId} WHERE id = ${deptId}`;
  req = await login(ctx.app, 'route_req');
}, 120_000);
afterAll(() => ctx.close());

/** 每条用例一样新物料：总仓 100 个，部门现有 10 个，近 28 天用了 28 个（一天 1 个，30 天最多 30 个），一箱 6 个 */
beforeEach(async () => {
  seq += 1;
  mat = (
    await ok<{ id: number }>(
      api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
        code: `ROUTE${seq}`,
        name: `常规物资${seq}`,
        inventoryUnit: '个',
        purchaseUnit: '箱',
        purchaseFactorMilli: q(6),
        refPriceCents: 600,
      }),
      201,
    )
  ).id;
  await doc({ docType: 'opening', lines: [{ materialId: mat, qtyMilli: q(138) }] });
  await doc({ docType: 'issue', departmentId: deptId, handler: '测试', lines: [{ materialId: mat, qtyMilli: q(38) }] });
  await doc({ docType: 'direct_use', warehouseId: whId, note: '日常耗用', lines: [{ materialId: mat, qtyMilli: q(28) }] });
});

describe('不用审批', () => {
  it('没超过 30 天用量：提交就通过，跳过主管确认、核库、采购审核，货留好等库管发', async () => {
    const { request } = await ok<{ request: PurchaseRequest }>(submit(20), 201);
    expect(request).toMatchObject({ status: 'approved', reviewRoute: 'auto', deptConfirm: { state: 'none' }, stockCheck: 'skipped', reviewedByName: '系统' });
    expect(request.lines[0]!.hold).toMatchObject({ heldMilli: q(20) });
    expect(request.openLineIds).toEqual([]);
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/dispatch/requests/${request.id}/ship`, { clientKey: randomUUID(), lines: [{ lineId: request.lines[0]!.id, qtyMilli: q(20) }] }));
    const after = await ok<PurchaseRequest>(api(ctx.app, req, 'GET', `/api/erp/requests/${request.id}`));
    expect(after.lines[0]).toMatchObject({ hold: null, progress: { state: 'none' } });
  });

  it('总仓不够的那部分直接进采购，不用再审', async () => {
    await doc({ docType: 'issue', departmentId: deptId, handler: '测试', lines: [{ materialId: mat, qtyMilli: q(95) }] });
    await doc({ docType: 'direct_use', warehouseId: whId, note: '日常耗用', lines: [{ materialId: mat, qtyMilli: q(105) }] });
    const { request } = await ok<{ request: PurchaseRequest }>(submit(12), 201);
    expect(request).toMatchObject({ status: 'approved', reviewRoute: 'auto' });
    expect(request.lines[0]!.hold!.heldMilli).toBe(q(5));
    const open = await ok<{ requestId: number; heldQtyMilli: number }[]>(api(ctx.app, ctx.owner, 'GET', '/api/erp/requests/open-lines'));
    expect(open.find((l) => l.requestId === request.id)).toMatchObject({ heldQtyMilli: q(5) });
  });

  it('还没有用量的不按天数拦；用量很小的，一整箱以内也不拦', async () => {
    const m = await ok<{ id: number }>(
      api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: `NEW${seq}`, name: `刚开始用${seq}`, inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(50) }),
      201,
    );
    expect((await ok(submit(0, { lines: [line(500, { materialId: m.id })] }), 201)).request.reviewRoute).toBe('auto');
    // 30 天只用 30 个、一箱 60 个：手上没有时买得了一箱，买两箱就超了
    await ctx.sql`UPDATE materials SET purchase_factor_milli = ${q(60)} WHERE id = ${mat}`;
    await doc({ docType: 'direct_use', warehouseId: whId, note: '用完了', lines: [{ materialId: mat, qtyMilli: q(2) }] });
    await ctx.sql`UPDATE warehouse_stock SET stock_milli = 0 WHERE warehouse_id = ${whId} AND material_id = ${mat}`;
    expect((await submit(0, { lines: [line(2, { unit: '箱' })] })).body.error.code).toBe('OVER_LIMIT_REASON');
    expect((await ok(submit(0, { lines: [line(1, { unit: '箱' })] }), 201)).request.reviewRoute).toBe('auto');
  });
});

describe('超过的由总经办批', () => {
  it('没写原因提不了，告诉哪样超了；写了进审批中心，没有总经办的人时店主批', async () => {
    const no = await submit(25);
    expect(no.status).toBe(422);
    expect(no.body.error).toMatchObject({ code: 'OVER_LIMIT_REASON', details: { items: [{ onHandMilli: q(10), wantMilli: q(25), limitMilli: q(30), coverDays: 35 }] } });
    const { request } = await ok<{ request: PurchaseRequest }>(submit(25, { overReason: '国庆备货' }), 201);
    expect(request).toMatchObject({ status: 'submitted', reviewRoute: 'gmo', overReason: '国庆备货', overApproval: { status: 'pending', stepLabels: ['店主'] } });
    expect(requestStatusLabel(request)).toBe('待总经办批');
    // 等批的时候货也先留着
    expect(request.lines[0]!.hold!.heldMilli).toBe(q(25));
    const no2 = await api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${request.id}/approve`, {});
    expect(no2.body.error.code).toBe('OVER_LIMIT_APPROVAL');
    expect((await approvalChecks(ctx.sql)).ok).toBe(true);
    await ok(decide(ctx.owner, request.overApproval!.requestId, 'return', { reason: '太多了' }));
    const back = await ok<PurchaseRequest>(api(ctx.app, req, 'GET', `/api/erp/requests/${request.id}`));
    expect(back).toMatchObject({ status: 'returned', reason: '太多了' });
    expect(back.lines[0]!.hold).toBeNull();
    // 改少了重新提交：不用审批
    const fixed = await ok<PurchaseRequest>(api(ctx.app, req, 'PUT', `/api/erp/requests/${request.id}`, { lines: [line(15)] }));
    expect(fixed).toMatchObject({ status: 'approved', reviewRoute: 'auto', overReason: '' });
    expect(fixed.lines[0]!.hold!.heldMilli).toBe(q(15));
  });

  it('有总经办的人就由他批，提单人自己不能批；撤回时审批单一起关掉', async () => {
    await createStaff(ctx.sql, {
      username: 'route_gmo',
      displayName: '总经办一',
      role: 'backoffice',
      duties: ['request', 'approve'],
      departmentId: deptId,
      password: PASSWORD,
      mustChangePassword: false,
    });
    await ctx.sql`UPDATE staff SET position = 'gmo' WHERE username = 'route_gmo'`;
    gmo = await login(ctx.app, 'route_gmo');
    const { request } = await ok<{ request: PurchaseRequest }>(submit(25, { overReason: '活动用' }), 201);
    expect(request.overApproval!.stepLabels).toEqual(['总经办一']);
    const card = (await mine(gmo)).find((c) => c.docId === request.id)!;
    expect(card).toMatchObject({ docType: 'request_over', docKind: 'purchase_request', canAct: true });
    await ok(api(ctx.app, gmo, 'GET', `/api/approvals/${card.id}`));
    await ok(decide(gmo, card.id, 'approve', { comment: '同意' }));
    expect((await ok<PurchaseRequest>(api(ctx.app, req, 'GET', `/api/erp/requests/${request.id}`))).status).toBe('approved');
    // 总经办自己提的超量：换店主批
    const own = await ok<{ request: PurchaseRequest }>(submit(40, { overReason: '自己提的' }, gmo), 201);
    expect(own.request.overApproval!.stepLabels).toEqual(['店主']);
    await ok(api(ctx.app, gmo, 'POST', `/api/erp/requests/${own.request.id}/cancel`, { reason: '不要了' }));
    expect((await approvalChecks(ctx.sql)).ok).toBe(true);
    expect((await mine(ctx.owner)).some((c) => c.docId === own.request.id)).toBe(false);
  });

  it('在路上的算进去：两个人同时替一个部门提，只有一张按没超过', async () => {
    const res = await Promise.all([submit(15), submit(15)]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 422]);
  });

  it('提交前测算和提交时一致；单样单独设天数', async () => {
    const preview = (n: number) => ok<RequestRoutePreview>(api(ctx.app, req, 'POST', '/api/erp/requests/route-preview', { lines: [{ materialId: mat, qtyMilli: q(n), unit: '个' }] }));
    expect(await preview(20)).toMatchObject({ route: 'auto', items: [{ over: false, centralMilli: q(100), dailyMilli: q(1) }] });
    expect(await preview(21)).toMatchObject({ route: 'gmo', items: [{ over: true, freeDays: 30 }] });
    await ok(api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${mat}/request-free-days`, { days: 60 }));
    expect(await preview(50)).toMatchObject({ route: 'auto', items: [{ freeDays: 60 }] });
    expect((await ok(submit(50), 201)).request.reviewRoute).toBe('auto');
  });
});

describe('照旧审批的', () => {
  it('免审批天数填 0：主管确认、核库、采购审核都照旧', async () => {
    await rules({ approvalFreeDays: 0 });
    try {
      const { request } = await ok<{ request: PurchaseRequest }>(submit(5), 201);
      expect(request).toMatchObject({ status: 'submitted', reviewRoute: 'standard', deptConfirm: { state: 'pending' } });
    } finally {
      await rules({ approvalFreeDays: 30 });
    }
  });
});

describe('谁能提', () => {
  it('有小仓的部门负责人与员工默认都能提；库管、保安部不加；库里的岗位与代码一致，回滚照日志撤回', async () => {
    // 与「本部门小仓」同一批；保安部（只有巡场）、客服部照先例不加
    for (const p of POSITIONS.filter((x) => /\.(lead|staff)$/.test(x.key) && !/^(security|cs)\./.test(x.key))) expect(positionDefaults(p.key, ALL_PERMISSIONS), p.key).toContain('request.create');
    expect(positionDefaults('finance.keeper', ALL_PERMISSIONS)).not.toContain('request.create');
    const holders = async () => (await ctx.sql<{ k: string }[]>`SELECT position_key AS k FROM position_suggestions WHERE permission = 'request.create' ORDER BY 1`).map((r) => r.k);
    const now = await holders();
    expect(now).toEqual(expect.arrayContaining(['wellness.staff', 'front.staff', 'kitchen.staff', 'gmo']));
    expect(now).not.toContain('finance.keeper');
    expect(now).not.toContain('security.staff');
    const conn = await ctx.sql.reserve();
    try {
      await conn.unsafe(await readFile('docs/rollback/1119_request_create_positions.down.sql', 'utf8'));
    } finally {
      conn.release();
    }
    const before = await holders();
    expect(before).toEqual(expect.arrayContaining(['gmo', 'hr.staff', 'dining.lead']));
    expect(before).not.toContain('front.staff');
  });
});
