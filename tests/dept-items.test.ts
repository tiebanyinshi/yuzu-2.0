// 部门自己的东西（店主 2026-12-23，docs/DEPT_ITEMS.md，迁移 1083）：部门成员、虚拟资产登记、部门退库。

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { expiryState, looksLikePassword, type DeptReturn, type VirtualAssetDetail } from '../src/shared/dept-items';
import { shiftDate } from '../src/shared/labels';
import { todayIn } from '../src/server/modules/inventory/common';
import { inventorySourceChecks } from '../src/server/modules/inventory/source-checks';
import { createStaff } from '../src/server/modules/staff';
import { sweepVirtualAssetExpiry } from '../src/server/modules/virtual-assets';
import { api, login, PASSWORD, setup, type TestContext, milli as q } from './helpers';

let ctx: TestContext;
let today: string;
let keeper: string;
let keeperId: number;
let keeper2: string;
let keeper2Id: number;
let head: string;
let headId: number;
let bath: string;
let bathStaffId: number;
let bar: string;
let barStaffId: number;
let bathId: number;
let barId: number;
let bathWh: number;
let supplierId: number;

const post = (cookie: string, url: string, body: Record<string, unknown>) => api(ctx.app, cookie, 'POST', url, { clientKey: randomUUID(), ...body });

async function material(code: string, over: Record<string, unknown> = {}): Promise<number> {
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name: `部门物料${code}`, inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(10), ...over });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.id;
}
async function doc(cookie: string, body: Record<string, unknown>): Promise<{ id: number; docNo: string; status: string }> {
  const r = await post(cookie, '/api/inventory/docs', { docDate: today, ...body });
  if (r.status !== 201) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body.doc;
}
const central = async (m: number) => Number((await ctx.sql<{ stock: number }[]>`SELECT stock_milli AS stock FROM materials WHERE id = ${m}`)[0]!.stock);
const dept = async (m: number) => Number((await ctx.sql<{ stock: number }[]>`SELECT stock_milli AS stock FROM warehouse_stock WHERE warehouse_id = ${bathWh} AND material_id = ${m}`)[0]?.stock ?? 0);
/** 总仓进 20、领 qty 到浴区 */
async function issued(code: string, qty: number, over: Record<string, unknown> = {}) {
  const m = await material(code, over);
  await doc(ctx.owner, { docType: 'opening', approveNow: true, lines: [{ materialId: m, qtyMilli: q(20) }] });
  const d = await doc(keeper, { docType: 'issue', departmentId: bathId, handler: '浴区同事', lines: [{ materialId: m, qtyMilli: q(qty) }] });
  return { m, issue: d };
}
const ask = (cookie: string, lines: { materialId: number; qtyMilli: number }[], over: Record<string, unknown> = {}) =>
  post(cookie, '/api/erp/dept-returns', { departmentId: bathId, reason: '用不上了', lines, ...over });
const act = (cookie: string, id: number, body: Record<string, unknown>) => post(cookie, `/api/erp/dept-returns/${id}/act`, body);

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  const depts = await ctx.sql<{ id: number; name: string; warehouseId: number }[]>`
    SELECT d.id, d.name, w.id AS warehouse_id FROM departments d JOIN warehouses w ON w.department_id = d.id`;
  bathId = depts.find((x) => x.name === '男宾部')!.id;
  bathWh = depts.find((x) => x.name === '男宾部')!.warehouseId;
  barId = depts.find((x) => x.name === '餐饮部')!.id;
  const mk = (username: string, displayName: string, duties: string[], departmentId: number | null = null) =>
    createStaff(ctx.sql, { username, displayName, role: 'backoffice', duties: duties as never, departmentId, password: PASSWORD, mustChangePassword: false });
  // 库管用真岗位（看不到价格、能看所有部门的小仓）；库管小赵是没选新岗位、按职责给权限的老账号
  keeperId = await createStaff(ctx.sql, { username: 'di-keeper', displayName: '库管小林', role: 'backoffice', position: 'finance.keeper', password: PASSWORD, mustChangePassword: false });
  keeper2Id = await mk('di-keeper2', '库管小赵', ['stock', 'request'], bathId);
  headId = await mk('di-head', '浴区主管', ['request'], bathId);
  bathStaffId = await mk('di-bath', '浴区阿梅', ['request'], bathId);
  barStaffId = await mk('di-bar', '水吧小李', ['request'], barId);
  await ctx.sql`UPDATE departments SET head_id = ${headId} WHERE id = ${bathId}`;
  [keeper, keeper2, head, bath, bar] = (await Promise.all(['di-keeper', 'di-keeper2', 'di-head', 'di-bath', 'di-bar'].map((u) => login(ctx.app, u)))) as [string, string, string, string, string];
  const s = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'DI01', name: '部门物品测试供应商' });
  supplierId = s.body.find((x: { code: string }) => x.code === 'DI01').id;
});

describe('部门成员', () => {
  it('列出领料小仓在这个部门的人，主管排第一；组织架构里这个部门的人没设、设成别处的标出来', async () => {
    const mk = (username: string, displayName: string, departmentId: number | null) =>
      createStaff(ctx.sql, { username, displayName, role: 'backoffice', position: 'male.staff', departmentId, password: PASSWORD, mustChangePassword: false });
    const none = await mk('di-none', '没设小仓的', null);
    const other = await mk('di-other', '设成别处的', barId);
    try {
      const r = await api(ctx.app, keeper, 'GET', `/api/inventory/departments/${bathId}/members`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.orgMatched).toBe(true);
      expect(r.body.members[0]).toMatchObject({ id: headId, isHead: true, usesWarehouse: true, otherWarehouse: null });
      const by = new Map(r.body.members.map((m: { id: number }) => [m.id, m]));
      expect(by.get(bathStaffId)).toMatchObject({ usesWarehouse: true, isHead: false });
      expect(by.get(none)).toMatchObject({ usesWarehouse: false, otherWarehouse: null });
      expect(by.get(other)).toMatchObject({ usesWarehouse: false, otherWarehouse: '餐饮部' });
      expect(by.has(keeperId)).toBe(false);
    } finally {
      await ctx.sql`UPDATE staff SET active = false WHERE id IN ${ctx.sql([none, other])}`;
    }
  });
  it('不在组织架构里的只列领料小仓的人；部门不存在 404；没有权限 403', async () => {
    const [d] = await ctx.sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('单独小仓') RETURNING id`;
    const alone = await createStaff(ctx.sql, {
      username: 'di-alone',
      displayName: '单独的人',
      role: 'backoffice',
      duties: ['request'],
      departmentId: d!.id,
      password: PASSWORD,
      mustChangePassword: false,
    });
    const r = await api(ctx.app, keeper, 'GET', `/api/inventory/departments/${d!.id}/members`);
    expect(r.body.orgMatched).toBe(false);
    expect(r.body.members.map((m: { id: number }) => m.id)).toEqual([alone]);
    expect((await api(ctx.app, keeper, 'GET', '/api/inventory/departments/999999/members')).status).toBe(404);
    expect((await api(ctx.app, bath, 'GET', `/api/inventory/departments/${bathId}/members`)).status).toBe(403);
  });
});

describe('虚拟资产', () => {
  const fields = (over: Record<string, unknown> = {}) => ({
    name: '剪辑软件会员',
    kind: 'membership',
    platform: '某平台',
    account: 'yuqu@store',
    keeperId: bathStaffId,
    costCents: 19800,
    boughtOn: today,
    expiresOn: shiftDate(today, 30),
    ...over,
  });
  const create = (cookie: string, over: Record<string, unknown> = {}) => post(cookie, '/api/erp/virtual-assets', { departmentId: bathId, ...fields(over) });
  const vact = (cookie: string, a: { id: number; version: number }, body: Record<string, unknown>) => post(cookie, `/api/erp/virtual-assets/${a.id}/act`, { expectedVersion: a.version, ...body });

  it('员工登记要主管确认，主管确认后在用；不动库存；别的部门看不到，库管看不到费用', async () => {
    const [moves] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM stock_moves`;
    const r = await create(bath);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    let a: VirtualAssetDetail = r.body.asset;
    expect(a).toMatchObject({ status: 'pending', costCents: 19800, can: { decide: false, edit: true, cancel: true, renew: false } });
    expect((await vact(bath, a, { action: 'confirm' })).status).toBe(409);
    const told = await ctx.sql`SELECT 1 FROM oa_notifications WHERE staff_id = ${headId} AND title LIKE '虚拟资产待确认%'`;
    expect(told).toHaveLength(1);
    const c = await vact(head, a, { action: 'confirm' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    a = c.body.asset;
    expect(a).toMatchObject({ status: 'active', confirmedByName: '浴区主管' });
    expect(a.events.map((e) => e.kind)).toEqual(['confirm', 'create']);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM stock_moves`)[0]!.n).toBe(moves!.n);
    expect((await api(ctx.app, bar, 'GET', `/api/erp/virtual-assets/${a.id}`)).status).toBe(404);
    expect((await api(ctx.app, bar, 'GET', `/api/erp/virtual-assets?departmentId=${bathId}`)).status).toBe(403);
    expect((await create(bar)).status).toBe(403);
    // 库管看得到东西、看不到费用，也不能改
    const seen = await api(ctx.app, keeper, 'GET', `/api/erp/virtual-assets/${a.id}`);
    expect(seen.body, JSON.stringify(seen.body)).toMatchObject({ costCents: null, can: { edit: false, renew: false, stop: false } });
    expect(JSON.stringify(seen.body)).not.toContain('19800');
  });

  it('别的部门的保管人看不到费用：改别的内容不动费用、也不能改费用；转给别人保管后自己看不到了，仍回成功', async () => {
    const a = (await create(head, { name: '水吧保管的', keeperId: barStaffId })).body.asset;
    const seen = (await api(ctx.app, bar, 'GET', `/api/erp/virtual-assets/${a.id}`)).body;
    expect(seen).toMatchObject({ costCents: null, can: { edit: true, renew: true } });
    const over = { name: '水吧保管的', keeperId: barStaffId };
    expect((await vact(bar, seen, { action: 'edit', fields: fields({ ...over, note: '换了登录名', costCents: 0 }) })).status).toBe(403);
    const e = await vact(bar, seen, { action: 'edit', fields: fields({ ...over, note: '换了登录名', costCents: null }) });
    expect(e.body.asset, JSON.stringify(e.body)).toMatchObject({ note: '换了登录名', costCents: null });
    const cost = async () => Number((await ctx.sql<{ c: number }[]>`SELECT cost_cents AS c FROM virtual_assets WHERE id = ${a.id}`)[0]!.c);
    expect(await cost()).toBe(19800);
    // 转给浴区的人：自己随即看不到，写成的不能回 404；原样重提也拿回同一条
    const body = { clientKey: randomUUID(), action: 'edit', expectedVersion: e.body.asset.version, fields: fields({ ...over, keeperId: bathStaffId, costCents: null }) };
    const url = `/api/erp/virtual-assets/${a.id}/act`;
    const moved = await api(ctx.app, bar, 'POST', url, body);
    expect([moved.status, moved.body]).toEqual([200, { asset: { id: a.id }, replayed: false }]);
    expect((await api(ctx.app, bar, 'POST', url, body)).body).toEqual({ asset: { id: a.id }, replayed: true });
    expect((await api(ctx.app, bar, 'GET', `/api/erp/virtual-assets/${a.id}`)).status).toBe(404);
    expect((await api(ctx.app, head, 'GET', `/api/erp/virtual-assets/${a.id}`)).body).toMatchObject({ keeper: { id: bathStaffId }, costCents: 19800 });
  });

  it('主管自己登记直接在用；没设主管的部门由店主确认', async () => {
    expect((await create(head)).body.asset.status).toBe('active');
    const r = await post(bar, '/api/erp/virtual-assets', { departmentId: barId, ...fields({ name: '水吧点单会员' }) });
    expect(r.body.asset.status).toBe('pending');
    expect((await api(ctx.app, bar, 'GET', `/api/erp/virtual-assets?departmentId=${barId}`)).body).toMatchObject({ headName: null, selfConfirm: false, canAdd: true });
    expect((await vact(ctx.owner, r.body.asset, { action: 'confirm' })).body.asset.status).toBe('active');
  });

  it('退回修改 → 改好重新待确认；撤回；版本对不上的拒绝', async () => {
    const a = (await create(bath, { name: '退回再改的' })).body.asset;
    const back = await vact(head, a, { action: 'return', reason: '写清楚平台' });
    expect(back.body.asset).toMatchObject({ status: 'returned', returnedReason: '写清楚平台' });
    expect((await vact(bath, a, { action: 'cancel' })).body.error.code).toBe('VERSION_CONFLICT');
    const again = await vact(bath, back.body.asset, { action: 'edit', fields: fields({ name: '退回再改的', platform: '甲平台' }) });
    expect(again.body.asset).toMatchObject({ status: 'pending', platform: '甲平台', returnedReason: '' });
    expect((await vact(bath, again.body.asset, { action: 'cancel' })).body.asset.status).toBe('cancelled');
  });

  it('续费改到期日与费用、停用写原因；密码不让存；到期日不能早于购买日期', async () => {
    const a = (await create(head, { name: '要续费的' })).body.asset;
    expect((await vact(bath, a, { action: 'renew', expiresOn: shiftDate(today, 20), costCents: 100 })).status).toBe(400);
    const r = await vact(bath, a, { action: 'renew', expiresOn: shiftDate(today, 400), costCents: 29900 });
    expect(r.body.asset, JSON.stringify(r.body)).toMatchObject({ expiresOn: shiftDate(today, 400), costCents: 29900 });
    expect(r.body.asset.events[0]).toMatchObject({ kind: 'renew', costCents: 29900 });
    const s = await vact(bath, r.body.asset, { action: 'stop', reason: '没人用了' });
    expect(s.body.asset).toMatchObject({ status: 'stopped', stopReason: '没人用了', can: { renew: false, stop: false, edit: false } });
    expect((await create(head, { note: '密码：abc123' })).status).toBe(400);
    expect((await create(head, { expiresOn: shiftDate(today, -1) })).status).toBe(400);
    expect((await create(head, { keeperId: 999999 })).body.error.code).toBe('KEEPER_INVALID');
  });

  it('到期前提醒一次、过期提醒一次，续费后重新算；停用的不提醒', async () => {
    const a = (await create(head, { name: '到期提醒的', expiresOn: shiftDate(today, 10), remindDays: 7 })).body.asset;
    const mine = async () =>
      (await ctx.sql<{ title: string }[]>`SELECT title FROM oa_notifications WHERE ref_type = 'virtual_asset_expiry' AND ref_id = ${String(a.id)} AND staff_id = ${bathStaffId} ORDER BY id`).map(
        (x) => x.title,
      );
    await sweepVirtualAssetExpiry(ctx.sql, shiftDate(today, 2));
    expect(await mine()).toEqual([]);
    await sweepVirtualAssetExpiry(ctx.sql, shiftDate(today, 3));
    await sweepVirtualAssetExpiry(ctx.sql, shiftDate(today, 4));
    expect(await mine()).toHaveLength(1);
    expect((await mine())[0]).toBe('「到期提醒的」还有 7 天到期');
    const [n] = await ctx.sql<{ r: string }[]>`SELECT reminded_for::text AS r FROM virtual_assets WHERE id = ${a.id}`;
    expect(n!.r).toBe(shiftDate(today, 10));
    await ctx.sql`UPDATE oa_notifications SET read_at = now() WHERE ref_type = 'virtual_asset_expiry'`;
    await sweepVirtualAssetExpiry(ctx.sql, shiftDate(today, 11));
    await sweepVirtualAssetExpiry(ctx.sql, shiftDate(today, 12));
    expect((await mine()).filter((t) => t.includes('已过期'))).toHaveLength(1);
  });

  it('原样重提拿回原来那条；同编号换内容拒绝（并发也一样）；确认作废后原编号再来被拒', async () => {
    const body = { clientKey: randomUUID(), departmentId: bathId, ...fields({ name: '重提的' }) };
    const url = '/api/erp/virtual-assets';
    const first = await api(ctx.app, bath, 'POST', url, body);
    // 主管确认以后再原样重提：照样拿回原来那条
    await vact(head, first.body.asset, { action: 'confirm' });
    const again = await api(ctx.app, bath, 'POST', url, body);
    expect([again.status, again.body.replayed, again.body.asset.id]).toEqual([200, true, first.body.asset.id]);
    expect((await api(ctx.app, bath, 'POST', url, { ...body, costCents: 1 })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    const key = randomUUID();
    const race = await Promise.all([1, 2].map((n) => api(ctx.app, bath, 'POST', url, { ...body, clientKey: key, name: `并发${n}` })));
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    const lost = randomUUID();
    expect((await api(ctx.app, bath, 'POST', `/api/erp/ops/${lost}/abandon`, { type: 'virtual_asset', summary: '没登记成的' })).status).toBe(200);
    expect((await api(ctx.app, bath, 'POST', url, { ...body, clientKey: lost })).body.error.code).toBe('OP_ABANDONED');
  });

  it('变动记录只追加；到期与密码的判断', async () => {
    await expect(ctx.sql`UPDATE virtual_asset_events SET note = 'x'`).rejects.toThrow();
    expect(expiryState(null, 15, today)).toBe('long');
    expect(expiryState(today, 15, today)).toBe('soon');
    expect(expiryState(shiftDate(today, -1), 15, today)).toBe('expired');
    expect(expiryState(shiftDate(today, 16), 15, today)).toBe('ok');
    expect([looksLikePassword('密码：123'), looksLikePassword('pwd=abc'), looksLikePassword('密码找店长要')]).toEqual([true, true, false]);
  });
});

describe('部门退库', () => {
  /** 库存自检逐项对得上（结存 = 流水、部门小仓、流水首尾相接……） */
  const selfCheck = async () => {
    const checks = (await api(ctx.app, ctx.owner, 'GET', '/api/inventory/checks')).body as { key: string; ok: boolean; detail: string }[];
    expect(checks.length).toBeGreaterThan(0);
    for (const c of checks) expect(c, `${c.key} ${c.detail}`).toMatchObject({ ok: true });
  };

  it('申请时不动库存；库管收到才部门减、总仓加；自检对得上；冲销能加回', async () => {
    const { m, issue } = await issued('DR01', 8);
    const r = await ask(bath, [{ materialId: m, qtyMilli: q(5) }], { issueDocId: issue.id });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const ret: DeptReturn = r.body.deptReturn;
    expect(ret).toMatchObject({ status: 'submitted', issueDoc: { id: issue.id }, can: { cancel: true, handle: false } });
    expect([await central(m), await dept(m)]).toEqual([q(12), q(8)]);
    // 两位库管（新岗位的、按职责给权限的老账号）都收到通知；部门同事不收
    const told = await ctx.sql<{ staffId: number }[]>`SELECT staff_id FROM oa_notifications WHERE ref_type = 'dept_return' AND ref_id = ${String(ret.id)} ORDER BY staff_id`;
    expect(told.map((t) => Number(t.staffId))).toEqual([keeperId, keeper2Id].sort((x, y) => x - y));
    // 实收少了要写差在哪里
    expect((await act(keeper, ret.id, { action: 'receive', nextStep: 'keep', lines: [{ lineId: ret.lines[0]!.id, receivedMilli: q(4) }] })).status).toBe(400);
    const done = await act(keeper, ret.id, { action: 'receive', nextStep: 'keep', note: '少一个', lines: [{ lineId: ret.lines[0]!.id, receivedMilli: q(4) }] });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.deptReturn).toMatchObject({ status: 'received', nextStep: 'keep', returnDoc: { voided: false } });
    expect([await central(m), await dept(m)]).toEqual([q(16), q(4)]);
    await selfCheck();
    expect((await act(keeper, ret.id, { action: 'reject', note: '晚了一步' })).status).toBe(409);
    const view = await api(ctx.app, keeper, 'GET', `/api/inventory/docs/${done.body.deptReturn.returnDoc.id}`);
    expect(view.body).toMatchObject({ docType: 'issue_return', status: 'confirmed' });
    // 不改实际申请和库存。把实收偷换成申请数或移掉实收行，哪怕流水总额仍对也要报警。
    await ctx.sql.begin(async (tx) => {
      await tx`CREATE TEMP TABLE dept_return_lines ON COMMIT DROP AS SELECT * FROM dept_return_lines`;
      const check = async () => (await inventorySourceChecks(tx)).find((item) => item.key === 'dept_return_source');
      expect(await check()).toMatchObject({ ok: true });
      await tx`UPDATE pg_temp.dept_return_lines SET received_milli = qty_milli WHERE return_id = ${ret.id}`;
      expect(await check()).toMatchObject({ ok: false, detail: expect.stringContaining(view.body.docNo) });
      await tx`DELETE FROM pg_temp.dept_return_lines WHERE return_id = ${ret.id}`;
      expect(await check()).toMatchObject({ ok: false, detail: expect.stringContaining(view.body.docNo) });
    });
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${done.body.deptReturn.returnDoc.id}/void`, { reason: '点错了' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect([await central(m), await dept(m)]).toEqual([q(12), q(8)]);
    expect((await api(ctx.app, keeper, 'GET', `/api/erp/dept-returns/${ret.id}`)).body.returnDoc.voided).toBe(true);
    await selfCheck();
  });

  it('没有领料单的东西（部门初始库存）也能退', async () => {
    const m = await material('DR02', { refPriceCents: 100 });
    const o = await post(bath, '/api/erp/dept-stock/docs', { docDate: today, docType: 'opening', warehouseId: bathWh, lines: [{ materialId: m, qtyMilli: q(3) }] });
    expect(o.body.doc.status, JSON.stringify(o.body)).toBe('confirmed');
    const ret = (await ask(bath, [{ materialId: m, qtyMilli: q(3) }])).body.deptReturn as DeptReturn;
    const r = await act(keeper, ret.id, { action: 'receive', nextStep: 'keep', lines: [{ lineId: ret.lines[0]!.id, receivedMilli: q(3) }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect([await central(m), await dept(m)]).toEqual([q(3), 0]);
  });

  it('申请合计不超过结存（两人同时申请也一样）；撤回后放出来；库存后来不够的收不了', async () => {
    const { m } = await issued('DR03', 6);
    const race = await Promise.all([bath, head].map((c) => ask(c, [{ materialId: m, qtyMilli: q(4) }])));
    expect(race.map((r) => r.status).sort()).toEqual([201, 422]);
    const won = race.find((r) => r.status === 201)!.body.deptReturn as DeptReturn;
    expect((await act(bath, won.id, { action: 'cancel' })).body.deptReturn.status).toBe('cancelled');
    const next = (await ask(bath, [{ materialId: m, qtyMilli: q(6) }])).body.deptReturn as DeptReturn;
    const used = await post(bath, '/api/erp/dept-stock/docs', { docDate: today, docType: 'direct_use', warehouseId: bathWh, note: '先用了', lines: [{ materialId: m, qtyMilli: q(1) }] });
    expect(used.status, JSON.stringify(used.body)).toBe(201);
    const r = await act(keeper, next.id, { action: 'receive', nextStep: 'keep', lines: [{ lineId: next.lines[0]!.id, receivedMilli: q(6) }] });
    expect(r.body.error?.code, JSON.stringify(r.body)).toBe('INSUFFICIENT_STOCK');
    // 没收成的整笔回滚：还是待收货、没有半张单
    const [left] = await ctx.sql<{ status: string; docs: number }[]>`SELECT status, (SELECT count(*)::int FROM inv_docs WHERE dept_return_id = r.id) AS docs FROM dept_returns r WHERE id = ${next.id}`;
    expect(left).toMatchObject({ status: 'submitted', docs: 0 });
  });

  it('谁能办：别的部门不能提、看不到；自己提的不能自己收；台面日耗品不能退', async () => {
    const { m } = await issued('DR04', 2);
    expect((await ask(bar, [{ materialId: m, qtyMilli: q(1) }])).status).toBe(403);
    const ret = (await ask(keeper2, [{ materialId: m, qtyMilli: q(1) }])).body.deptReturn as DeptReturn;
    expect((await api(ctx.app, bar, 'GET', `/api/erp/dept-returns/${ret.id}`)).status).toBe(404);
    expect((await api(ctx.app, bar, 'GET', `/api/erp/dept-returns?departmentId=${bathId}`)).status).toBe(403);
    expect((await api(ctx.app, bath, 'GET', '/api/erp/dept-returns')).status).toBe(403);
    const lines = [{ lineId: ret.lines[0]!.id, receivedMilli: q(1) }];
    expect((await act(keeper2, ret.id, { action: 'receive', nextStep: 'keep', lines })).status).toBe(403);
    expect((await act(bath, ret.id, { action: 'receive', nextStep: 'keep', lines })).status).toBe(403);
    expect((await act(keeper, ret.id, { action: 'cancel' })).status).toBe(403);
    expect((await act(keeper, ret.id, { action: 'reject', note: '东西没送来' })).body.deptReturn).toMatchObject({ status: 'rejected', handleNote: '东西没送来' });
    const counter = await material('DR05', { counterUse: true });
    expect((await ask(bath, [{ materialId: counter, qtyMilli: q(1) }])).body.error.code).toBe('COUNTER_USE_NOT_ALLOWED');
  });

  it('原样重提拿回原结果、不重复动库存；同编号换内容拒绝；两位库管同时收只收一次', async () => {
    const { m } = await issued('DR06', 6);
    const ret = (await ask(bath, [{ materialId: m, qtyMilli: q(2) }])).body.deptReturn as DeptReturn;
    const body = { clientKey: randomUUID(), action: 'receive', nextStep: 'supplier', lines: [{ lineId: ret.lines[0]!.id, receivedMilli: q(2) }], note: '' };
    const url = `/api/erp/dept-returns/${ret.id}/act`;
    const [a, b] = await Promise.all([api(ctx.app, keeper, 'POST', url, body), api(ctx.app, keeper, 'POST', url, body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.replayed, b.body.replayed].sort()).toEqual([false, true]);
    expect((await api(ctx.app, keeper, 'POST', url, { ...body, nextStep: 'keep' })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect([await central(m), await dept(m)]).toEqual([q(16), q(4)]);
    const two = (await ask(bath, [{ materialId: m, qtyMilli: q(2) }])).body.deptReturn as DeptReturn;
    const lines = [{ lineId: two.lines[0]!.id, receivedMilli: q(2) }];
    const race = await Promise.all([keeper, keeper2].map((c) => act(c, two.id, { action: 'receive', nextStep: 'keep', lines })));
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect([await central(m), await dept(m)]).toEqual([q(18), q(2)]);
    const lost = randomUUID();
    await api(ctx.app, bath, 'POST', `/api/erp/ops/${lost}/abandon`, { type: 'dept_return', summary: '没提成的退库' });
    expect((await ask(bath, [{ materialId: m, qtyMilli: q(1) }], { clientKey: lost })).body.error.code).toBe('OP_ABANDONED');
  });

  it('准备退供应商：列出最近从谁那里收过，不带价格', async () => {
    const m = await material('DR07');
    const po = await post(ctx.owner, '/api/purchase-orders', { supplierId, orderDate: today, approveNow: true, lines: [{ materialId: m, purchaseQtyMilli: q(1), priceCents: 5000 }] });
    const line = po.body.po.lines[0];
    const rc = await doc(keeper, { docType: 'receipt', supplierId, purchaseOrderId: po.body.po.id, lines: [{ materialId: m, poLineId: line.id, deliveredMilli: q(10), acceptedMilli: q(10) }] });
    await doc(keeper, { docType: 'issue', departmentId: bathId, handler: '男宾部', lines: [{ materialId: m, qtyMilli: q(4) }] });
    const ret = (await ask(bath, [{ materialId: m, qtyMilli: q(4) }])).body.deptReturn as DeptReturn;
    const h = await api(ctx.app, keeper, 'GET', `/api/erp/dept-returns/${ret.id}/supplier-hints`);
    expect(h.body).toEqual([{ materialId: m, receipts: [{ docId: rc.id, docNo: rc.docNo, docDate: today, supplierName: '部门物品测试供应商', returnableMilli: q(10), inCentral: true }] }]);
    expect(JSON.stringify(h.body)).not.toContain('5000');
  });
});
