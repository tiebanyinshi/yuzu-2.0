// 部门的设备（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节，迁移 1106）：主管换保管人、员工标位置；申请报损要审批，批准以后卡片才报废；
// 不同意、撤回的卡片不动；同号重提；库管等审批时直接报废了的也批得完；审批中心自检一致。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeptAsset, DeptAssetList } from '../src/shared/dept-assets';
import { approvalChecks } from '../src/server/modules/approvals/engine';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let dept: { id: number; wh: number };
let barId: number;
let head: string;
let staff: string;
let staffId: number;
let other: string;
let approver: string;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const list = async (cookie = staff): Promise<DeptAssetList> => (await api(ctx.app, cookie, 'GET', `/api/erp/dept-stock/${dept.id}/assets`)).body;
const act = (cookie: string, body: Record<string, unknown>) => api(ctx.app, cookie, 'POST', `/api/erp/dept-stock/${dept.id}/assets`, { clientKey: randomUUID(), ...body });
const card = async (name: string): Promise<DeptAsset> => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/erp/assets', {
    clientKey: randomUUID(),
    name,
    category: 'fixed',
    departmentId: dept.id,
    location: '前厅',
    keeper: '小王',
    originalCents: 123_400,
    acquiredOn: todayIn(ctx.config.timezone),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (await list()).items.find((a) => a.id === r.body.card.id)!;
};
const status = async (a: DeptAsset) => (await ctx.sql<{ status: string }[]>`SELECT status FROM asset_cards WHERE id = ${a.id}`)[0]!.status;
const mine = async (cookie: string) => (await api(ctx.app, cookie, 'GET', '/api/approvals?tab=mine')).body as { id: number; docKind: string; docNo: string; summary: string; docId: number }[];

beforeAll(async () => {
  ctx = await setup();
  const depts = await ctx.sql<{ id: number; name: string; wh: number }[]>`SELECT d.id, d.name, w.id AS wh FROM departments d JOIN warehouses w ON w.department_id = d.id`;
  dept = depts.find((d) => d.name === '男宾部')!;
  barId = depts.find((d) => d.name === '餐饮部')!.id;
  const mk = (username: string, departmentId: number | null, duties: string[]) =>
    createStaff(ctx.sql, { username, displayName: username, role: 'backoffice', duties: duties as never, departmentId, password: PASSWORD, mustChangePassword: false });
  const headId = await mk('ds-head', dept.id, ['request']);
  staffId = await mk('ds-staff', dept.id, ['request']);
  await mk('ds-other', barId, ['request']);
  await mk('ds-boss', null, ['approve']);
  await ctx.sql`UPDATE departments SET head_id = ${headId} WHERE id = ${dept.id}`;
  [head, staff, other, approver] = (await Promise.all(['ds-head', 'ds-staff', 'ds-other', 'ds-boss'].map((u) => login(ctx.app, u)))) as [string, string, string, string];
});
afterAll(() => ctx?.close());

describe('换保管人与位置', () => {
  it('主管换保管人，员工只能标位置；别的仓的位置不收；调到别的部门以后位置清掉；都记变动', async () => {
    let a = await card('换人的冰箱');
    expect((await list()).can).toEqual({ keeper: false, place: true, scrap: true });
    expect((await act(staff, { action: 'move', assetId: a.id, expectedVersion: a.version, keeperId: staffId })).status).toBe(403);
    expect((await act(other, { action: 'move', assetId: a.id, expectedVersion: a.version, placeId: null })).status).toBe(403);
    const r = await act(head, { action: 'move', assetId: a.id, expectedVersion: a.version, keeperId: staffId });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    a = (r.body.assets as DeptAssetList).items.find((x) => x.id === a.id)!;
    expect(a.keeper).toBe('ds-staff');
    const place = async (wh: number, name: string) =>
      Number((await ctx.sql<{ id: number }[]>`INSERT INTO warehouse_places (warehouse_id, name, created_by) VALUES (${wh}, ${name}, ${staffId}) RETURNING id`)[0]!.id);
    const here = await place(dept.wh, '设备间');
    const [barWh] = await ctx.sql<{ id: number }[]>`SELECT id FROM warehouses WHERE department_id = ${barId}`;
    expect((await act(staff, { action: 'move', assetId: a.id, expectedVersion: a.version, placeId: await place(Number(barWh!.id), '水吧间') })).status).toBe(422);
    expect((await act(staff, { action: 'move', assetId: a.id, expectedVersion: a.version, placeId: here })).status).toBe(200);
    expect((await act(staff, { action: 'move', assetId: a.id, expectedVersion: a.version, placeId: null })).status).toBe(409);
    const n = await ctx.sql`SELECT 1 FROM asset_changes WHERE asset_id = ${a.id} AND kind = 'transfer'`;
    expect(n).toHaveLength(2);
    a = (await list()).items.find((x) => x.id === a.id)!;
    expect(a.placeId).toBe(here);
    const moved = await api(ctx.app, ctx.owner, 'POST', `/api/erp/assets/${a.id}/change`, { kind: 'transfer', expectedVersion: a.version, departmentId: barId, location: '', keeper: '' });
    expect(moved.status).toBe(200);
    expect((await ctx.sql<{ placeId: number | null }[]>`SELECT place_id FROM asset_cards WHERE id = ${a.id}`)[0]!.placeId).toBeNull();
  });
});

describe('申请报损', () => {
  it('申请时卡片不动，审批中心列出来、看得到原因和照片；批准以后才报废，告诉申请的人', async () => {
    const a = await card('摔坏的电视');
    const up = await api(ctx.app, staff, 'POST', '/api/erp/dept-stock/places/photos', { mime: 'image/png', data: PNG });
    const key = randomUUID();
    const body = { clientKey: key, action: 'scrap', assetId: a.id, expectedVersion: a.version, reason: '屏幕摔碎了', photos: [up.body.photo] };
    expect((await act(other, { ...body, clientKey: randomUUID() })).status).toBe(403);
    const r = await act(staff, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await status(a)).toBe('in_use');
    expect((r.body.assets as DeptAssetList).items.find((x) => x.id === a.id)!.scrap).toMatchObject({ reason: '屏幕摔碎了', canCancel: true });
    // 原样重提只有一张；同一件再提一张不行
    expect((await act(staff, body)).body.replayed).toBe(true);
    expect((await act(staff, { ...body, clientKey: randomUUID() })).body.error.code).toBe('SCRAP_PENDING');

    const c = (await mine(approver)).find((x) => x.docKind === 'asset_scrap')!;
    expect(c.summary).toContain('摔坏的电视');
    const detail = await api(ctx.app, approver, 'GET', `/api/approvals/${c.id}`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body.doc).toMatchObject({ title: '设备报损', note: '屏幕摔碎了' });
    const img = (cookie: string) => ctx.app.inject({ method: 'GET', url: detail.body.doc.photos[0].url, headers: { cookie } });
    expect((await img(approver)).statusCode).toBe(200);
    expect((await img(other)).statusCode).toBe(404);
    expect((await approvalChecks(ctx.sql)).ok).toBe(true);

    const ok = await api(ctx.app, approver, 'POST', `/api/approvals/${c.id}/approve`, { clientKey: randomUUID(), level: 1 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await status(a)).toBe('scrapped');
    expect(await ctx.sql`SELECT 1 FROM asset_changes WHERE asset_id = ${a.id} AND kind = 'scrap' AND reason = '屏幕摔碎了'`).toHaveLength(1);
    expect(await ctx.sql`SELECT 1 FROM oa_notifications WHERE staff_id = ${staffId} AND ref_type = 'asset_scrap'`).toHaveLength(1);
    expect((await approvalChecks(ctx.sql)).ok).toBe(true);
  });

  it('不同意、自己撤回：卡片不动，之后还能再申请', async () => {
    const a = await card('有点旧的柜子');
    const ask = () => act(staff, { action: 'scrap', assetId: a.id, expectedVersion: a.version, reason: '门关不上' });
    await ask();
    let c = (await mine(approver)).find((x) => x.docKind === 'asset_scrap')!;
    expect((await api(ctx.app, approver, 'POST', `/api/approvals/${c.id}/return`, { clientKey: randomUUID(), level: 1, reason: '先修一修' })).status).toBe(200);
    expect(await status(a)).toBe('in_use');
    const again = await ask();
    expect(again.status).toBe(200);
    const scrapId = (again.body.assets as DeptAssetList).items.find((x) => x.id === a.id)!.scrap!.id;
    c = (await mine(approver)).find((x) => x.docKind === 'asset_scrap')!;
    expect((await act(staff, { action: 'cancel', scrapId })).status).toBe(200);
    expect((await mine(approver)).some((x) => x.docKind === 'asset_scrap')).toBe(false);
    expect((await api(ctx.app, approver, 'POST', `/api/approvals/${c.id}/approve`, { clientKey: randomUUID(), level: 1 })).status).toBe(409);
    expect(await status(a)).toBe('in_use');
    expect((await approvalChecks(ctx.sql)).ok).toBe(true);
  });

  it('店主自己申请的直接报废；等审批时库管已经报废了的，批的时候不再重复记', async () => {
    const mineOwn = await card('店主说不要的');
    expect((await act(ctx.owner, { action: 'scrap', assetId: mineOwn.id, expectedVersion: mineOwn.version, reason: '不要了' })).status).toBe(200);
    expect(await status(mineOwn)).toBe('scrapped');

    const a = await card('两头都报的');
    await act(staff, { action: 'scrap', assetId: a.id, expectedVersion: a.version, reason: '烧坏了' });
    await api(ctx.app, ctx.owner, 'POST', `/api/erp/assets/${a.id}/change`, { kind: 'scrap', expectedVersion: a.version, reason: '库管直接报废' });
    const c = (await mine(approver)).find((x) => x.docKind === 'asset_scrap')!;
    const ok = await api(ctx.app, approver, 'POST', `/api/approvals/${c.id}/approve`, { clientKey: randomUUID(), level: 1 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await ctx.sql`SELECT 1 FROM asset_changes WHERE asset_id = ${a.id} AND kind = 'scrap'`).toHaveLength(1);
  });
});
