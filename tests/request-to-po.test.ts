// 需求单的「转采购单」入口与「待转采购单」筛选（8.3.8，店主 2026-12-02）：
//   · 列表每张单带 openLineIds（已通过、还没下单的行），列表行与详情的「转采购单」带这些行去新建采购单；
//   · 筛选 convert=open 只列已通过、还有待转的行的需求单，导出同一个条件；
//   · 都转成采购单后 openLineIds 为空、显示「已转采购单」、不在筛选里；再转一次被拒（REQUEST_LINE_ORDERED）；采购单撤回后回到待转。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { requestStatusLabel, type PurchaseRequest, type RequestsList } from '../src/shared/requests';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { api, login, PASSWORD, setup, type TestContext, milli as q } from './helpers';

let ctx: TestContext;
let today: string;
let buyer: string; // 采购经办 zhouyi：审核需求、转采购单
let requester: string;
let supplierId: number;
let mat: { id: number; name: string };
let other: { id: number; name: string };

const list = async (qs = '') => (await api(ctx.app, buyer, 'GET', `/api/erp/requests${qs}`)).body as RequestsList;
const detail = async (id: number) => (await api(ctx.app, buyer, 'GET', `/api/erp/requests/${id}`)).body as PurchaseRequest;
const po = (lines: unknown[]) => api(ctx.app, buyer, 'POST', '/api/purchase-orders', { clientKey: randomUUID(), supplierId, orderDate: today, lines });

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  expect((await seedInventoryDemo(ctx.sql, ctx.config)).skipped).toBe(false);
  const boss = await login(ctx.app, 'linlan', 'yuzu2026');
  buyer = await login(ctx.app, 'zhouyi', 'yuzu2026');
  await api(ctx.app, boss, 'POST', '/api/inventory/departments', { name: '转单部' });
  const dept = ((await api(ctx.app, boss, 'GET', '/api/inventory/departments?all=1')).body as { id: number; name: string }[]).find((d) => d.name === '转单部')!.id;
  await createStaff(ctx.sql, { username: 'req_po', displayName: '转单部申购', role: 'backoffice', duties: ['request'], departmentId: dept, password: PASSWORD, mustChangePassword: false });
  requester = await login(ctx.app, 'req_po');
  supplierId = ((await api(ctx.app, boss, 'GET', '/api/inventory/suppliers?all=1')).body as { id: number; code: string }[]).find((s) => s.code === 'S004')!.id;
  const mats = (await api(ctx.app, boss, 'GET', '/api/inventory/materials?all=1')).body as { id: number; code: string; name: string }[];
  mat = mats.find((m) => m.code === 'M016')!;
  other = mats.find((m) => m.code === 'M001')!;
}, 120_000);
afterAll(async () => ctx.close());

const submitApproved = async () => {
  const lines = [
    { materialId: mat.id, name: mat.name, purpose: '客用消耗', qtyMilli: q(2), unit: '箱' },
    { materialId: other.id, name: other.name, purpose: '客用消耗', qtyMilli: q(3), unit: '箱' },
  ];
  const created = (await api(ctx.app, requester, 'POST', '/api/erp/requests', { clientKey: randomUUID(), lines })).body.request as PurchaseRequest;
  // 核库开着时总仓有货的先进待核库：这两行都转采购（核库的逻辑不动，只是走完它）
  if (created.stockCheck === 'pending') {
    const r = await api(ctx.app, buyer, 'POST', `/api/erp/requests/${created.id}/stock-check`, {
      clientKey: randomUUID(),
      lines: created.lines.map((l) => ({ lineId: l.id, decision: 'purchase' })),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const approved = await api(ctx.app, buyer, 'POST', `/api/erp/requests/${created.id}/approve`, {});
  expect(approved.body, JSON.stringify(approved.body)).toMatchObject({ status: 'approved' });
  return approved.body as PurchaseRequest;
};

test('需求单 · 转采购单', async ({ step }) => {
  await step('还没通过的单没有待转的行、不在「待转采购单」里；通过以后列表与详情都带上待转的行', async () => {
    const pending = (
      await api(ctx.app, requester, 'POST', '/api/erp/requests', {
        clientKey: randomUUID(),
        lines: [{ materialId: mat.id, name: mat.name, purpose: '客用消耗', qtyMilli: q(1), unit: '箱' }],
      })
    ).body.request as PurchaseRequest;
    expect(pending.openLineIds).toEqual([]);
    expect((await list('?convert=open')).requests.map((r) => r.id)).not.toContain(pending.id);

    const r = await submitApproved();
    expect(r.openLineIds).toEqual(r.lines.map((l) => l.id));
    const row = (await list()).requests.find((x) => x.id === r.id)!;
    expect(row.openLineIds).toEqual(r.lines.map((l) => l.id));
    expect(requestStatusLabel(row)).toBe('已通过');
    const filtered = await list('?convert=open');
    expect(filtered.requests.map((x) => x.id)).toContain(r.id);
    expect(filtered.requests.every((x) => x.status === 'approved' && x.openLineIds.length > 0)).toBe(true);
    // 部门申购看得到自己的单，但没有转单的权限（按钮只给审核 + 编采购单的人；服务端也拦）
    expect((await api(ctx.app, requester, 'POST', '/api/purchase-orders', { clientKey: randomUUID(), supplierId, orderDate: today, lines: [] })).status).toBe(403);
    // 导出与列表同一个筛选
    const csv = await api(ctx.app, await login(ctx.app, 'linlan', 'yuzu2026'), 'GET', `/api/erp/requests/export?from=${today}&to=${today}&convert=open`);
    expect(csv.status).toBe(200);
    expect(String(csv.body)).toContain(r.docNo);
    expect(String(csv.body)).not.toContain(pending.docNo);
  });
  await step('只转一部分：还有待转的行时照旧「已通过」、还在筛选里；转完后「已转采购单」、写着采购单号、不在筛选里；再转被拒；撤回后回到待转', async () => {
    const r = await submitApproved();
    const [l1, l2] = r.lines;
    const first = await po([{ materialId: mat.id, purchaseQtyMilli: q(2), priceCents: 45_000, requestLineIds: [l1!.id] }]);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    let d = await detail(r.id);
    expect(d.openLineIds).toEqual([l2!.id]);
    expect(requestStatusLabel(d)).toBe('已通过');
    expect((await list('?convert=open')).requests.map((x) => x.id)).toContain(r.id);

    const second = await po([{ materialId: other.id, purchaseQtyMilli: q(3), priceCents: 1500, requestLineIds: [l2!.id] }]);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    d = await detail(r.id);
    expect(d.openLineIds).toEqual([]);
    expect(d.status).toBe('approved');
    expect(requestStatusLabel(d)).toBe('已转采购单');
    // 采购单号写回到需求单的每一行
    expect(d.lines.map((l) => l.progress.po?.docNo)).toEqual([first.body.po.docNo, second.body.po.docNo]);
    expect((await list('?convert=open')).requests.map((x) => x.id)).not.toContain(r.id);
    expect(requestStatusLabel((await list()).requests.find((x) => x.id === r.id)!)).toBe('已转采购单');

    // 不能重复转单
    const dup = await po([{ materialId: mat.id, purchaseQtyMilli: q(2), priceCents: 45_000, requestLineIds: [l1!.id] }]);
    expect(dup.body.error.code).toBe('REQUEST_LINE_ORDERED');

    // 采购单撤回：这一行回到待转，状态回到「已通过」
    await api(ctx.app, buyer, 'POST', `/api/purchase-orders/${second.body.po.id}/cancel`, { reason: '换供应商' });
    d = await detail(r.id);
    expect(d.openLineIds).toEqual([l2!.id]);
    expect(requestStatusLabel(d)).toBe('已通过');
  });
  await step('一行下了采购单、另一行还在询价单里：不算转完，照旧「已通过」，也没有待转的行（Codex 审查 b4ab05b）', async () => {
    const r = await submitApproved();
    const [l1, l2] = r.lines;
    expect((await po([{ materialId: mat.id, purchaseQtyMilli: q(2), priceCents: 45_000, requestLineIds: [l1!.id] }])).status).toBe(201);
    const ev = await api(ctx.app, buyer, 'POST', '/api/purchase-sourcing', {
      clientKey: randomUUID(),
      title: '另一行询价',
      lines: [{ materialId: other.id, purchaseQtyMilli: q(3), requestLineIds: [l2!.id] }],
    });
    expect(ev.status, JSON.stringify(ev.body)).toBe(201);
    const d = await detail(r.id);
    expect(d.openLineIds).toEqual([]);
    expect(d.unorderedLines).toBe(1);
    expect(requestStatusLabel(d)).toBe('已通过');
    expect((await list('?convert=open')).requests.map((x) => x.id)).not.toContain(r.id);
  });
});
