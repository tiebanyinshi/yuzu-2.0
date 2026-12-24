// 店主 2026-12-16（docs/POSITIONS_V8118.md 第 6 节，迁移 699）：
//   · 男宾部、女宾部在泡池派、上、下助浴的钟（新权限「泡池」technician.pool），不进钟房、看不到也动不了别的项目与房间里的钟；
//   · 各部门只看自己的小仓（本部门小仓），库管（外联部员工）及以上看所有部门的小仓与总仓；餐饮部、出品部、工程部负责人收回总仓。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { ClockroomBoard } from '../src/shared/clockroom';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
const who: Record<string, string> = {};
const staffId: Record<string, number> = {};
let bath = 0;
let foot = 0;
const tech: Record<string, number> = {};

async function hire(username: string, position: string) {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  staffId[username] = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = ${username}`)[0]!.id);
  who[username] = await login(ctx.app, username);
}

async function checkIn(tagCode: string): Promise<number> {
  const c = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  return c.body.visits[0].id as number;
}

const dispatch = (cookie: string, body: Record<string, unknown>) =>
  api<ClockroomBoard>(ctx.app, cookie, 'POST', '/api/clockroom/dispatch', { clientKey: randomUUID(), quantity: 1, callType: 'rotation', ...body });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 6, width: 3, zone: 'male' })).status).toBe(200);
  const add = async (name: string, category: string, price: number) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, price, durationMinutes: 30, technicianRequired: true, gender: 'male' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return Number(r.body.items.find((i: { name: string }) => i.name === name).id);
  };
  bath = await add('男汤搓背', '助浴', 6800);
  foot = await add('男宾足疗', '足疗', 12800);
  for (const no of ['31', '32', '33']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'male', grade: 'professional' });
    expect(r.status).toBe(200);
    tech[no] = Number(r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id);
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/sign-in-all')).status).toBe(200);
  for (const [u, p] of [
    ['acc_male', 'male.staff'],
    ['acc_female_lead', 'female.lead'],
    ['acc_ent', 'ent.staff'],
    ['acc_dining_lead', 'dining.lead'],
    ['acc_kitchen_lead', 'kitchen.lead'],
    ['acc_eng_lead', 'eng.lead'],
    ['acc_keeper', 'finance.keeper'],
    ['acc_buyer', 'outreach.staff'],
  ] as const)
    await hire(u, p);
});
afterAll(async () => ctx?.close());

test('男宾部、女宾部的泡池（technician.pool）', async ({ step }) => {
  let footSession = 0;
  await step('泡池页要的几个读接口能用：看板（只给泡池的钟）、价目表、认手牌；钟房自己的接口照旧不给', async () => {
    // 钟房在 Q001 上派一个足疗（不是助浴）
    const visit = await checkIn('Q001');
    const r = await dispatch(ctx.clerk, { visitId: visit, itemId: foot, technicianId: tech['31'], startNow: true, expectedTotal: 12800 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    footSession = r.body.sessions.find((s) => s.itemId === foot)!.id;
    for (const u of ['acc_male', 'acc_female_lead']) {
      const b = await api<ClockroomBoard>(ctx.app, who[u]!, 'GET', '/api/clockroom');
      expect(b.status, u).toBe(200);
      expect(b.body.technicians.length, u).toBeGreaterThanOrEqual(3);
      expect(
        b.body.sessions.some((s) => s.id === footSession),
        u,
      ).toBe(false);
      expect(b.body.pending, u).toEqual([]);
      expect((await api(ctx.app, who[u]!, 'GET', '/api/catalog')).status, `${u} 价目表`).toBe(200);
      expect((await api(ctx.app, who[u]!, 'GET', '/api/pool/guest?code=Q001')).status, `${u} 认手牌`).toBe(200);
      expect((await api(ctx.app, who[u]!, 'GET', '/api/clockroom/events')).status, `${u} 钟房事件`).toBe(403);
      expect((await api(ctx.app, who[u]!, 'GET', '/api/clockroom/spaces')).status, `${u} 钟房房间`).toBe(403);
    }
    // 娱乐部的钟房原来就要价目表（以前要「看会员」，娱乐部没有）
    expect((await api(ctx.app, who.acc_ent!, 'GET', '/api/catalog')).status).toBe(200);
    expect((await api(ctx.app, who.acc_ent!, 'GET', '/api/clockroom')).body.sessions.some((s: { id: number }) => s.id === footSession)).toBe(true);
  });
  await step('派助浴的钟、上钟、下钟都行；回的看板也只有泡池的钟', async () => {
    const visit = await checkIn('Q002');
    const d = await dispatch(who.acc_male!, { visitId: visit, itemId: bath, technicianId: tech['32'], startNow: false, expectedTotal: 6800 });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.sessions.every((s) => s.itemId === bath && s.space === null)).toBe(true);
    const mine = d.body.sessions.find((s) => s.technicianId === tech['32'])!;
    expect(mine.status).toBe('waiting');
    const started = await api<ClockroomBoard>(ctx.app, who.acc_male!, 'POST', `/api/clockroom/sessions/${mine.id}/start`);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body.sessions.find((s) => s.id === mine.id)?.status).toBe('serving');
    expect(started.body.sessions.some((s) => s.id === footSession)).toBe(false);
    const done = await api<ClockroomBoard>(ctx.app, who.acc_male!, 'POST', `/api/clockroom/sessions/${mine.id}/finish`);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.sessions.some((s) => s.id === footSession)).toBe(false);
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM technician_sessions WHERE id = ${mine.id}`)[0]!.status).toBe('done');
  });
  await step('别的项目、选房间、按预约派钟一律不行；别的项目的钟也不能上、下', async () => {
    const visit = await checkIn('Q003');
    const other = await dispatch(who.acc_male!, { visitId: visit, itemId: foot, technicianId: tech['33'], startNow: true, expectedTotal: 12800 });
    expect(other.status, JSON.stringify(other.body)).toBe(403);
    const room = await dispatch(who.acc_male!, { visitId: visit, itemId: bath, technicianId: tech['33'], startNow: true, expectedTotal: 6800, spaceId: 1 });
    expect(room.status, JSON.stringify(room.body)).toBe(403);
    // 没生效：Q003 上一条钟单都没有
    expect((await ctx.sql`SELECT 1 FROM technician_sessions WHERE visit_id = ${visit}`).length).toBe(0);
    expect((await api(ctx.app, who.acc_male!, 'POST', `/api/clockroom/sessions/${footSession}/finish`)).status).toBe(403);
    expect((await api(ctx.app, who.acc_male!, 'POST', `/api/clockroom/sessions/${footSession}/start`)).status).toBe(403);
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM technician_sessions WHERE id = ${footSession}`)[0]!.status).toBe('serving');
    // 批量派钟、作废、加钟只给钟房
    expect((await api(ctx.app, who.acc_male!, 'POST', '/api/clockroom/dispatch-batch', {})).status).toBe(403);
    expect((await api(ctx.app, who.acc_male!, 'POST', `/api/clockroom/sessions/${footSession}/void`, {})).status).toBe(403);
  });
  await step('别的钟的「超时未起钟」提醒（带钟单号、手牌、项目、房间）：顶层与技师牌上的都不给泡池账号', async () => {
    const visit = await checkIn('Q004');
    const r = await dispatch(ctx.clerk, { visitId: visit, itemId: foot, technicianId: tech['33'], startNow: false, expectedTotal: 12800 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const late = r.body.sessions.find((s) => s.visitId === visit && s.itemId === foot)!.id;
    await ctx.sql`UPDATE technician_sessions SET mobile_start_overdue_at = now() WHERE id = ${late}`;
    // 钟房看得到（技师牌标红与右上角提醒）
    const full = (await api<ClockroomBoard>(ctx.app, who.acc_ent!, 'GET', '/api/clockroom')).body;
    expect(full.startOverdueAlerts?.some((a) => a.sessionId === late)).toBe(true);
    expect(full.technicians.find((t) => t.id === tech['33'])!.startOverdue?.sessionId).toBe(late);
    for (const u of ['acc_male', 'acc_female_lead']) {
      const b = (await api<ClockroomBoard>(ctx.app, who[u]!, 'GET', '/api/clockroom')).body;
      expect(b.startOverdueAlerts ?? [], u).toEqual([]);
      expect(
        b.technicians.filter((t) => t.startOverdue),
        u,
      ).toEqual([]);
      expect(JSON.stringify(b), u).not.toContain(r.body.sessions.find((s) => s.id === late)!.sessionNo);
    }
  });
});

test('部门小仓与总仓', async ({ step }) => {
  const depts = await ctx.sql<{ id: number; warehouseId: number }[]>`
    SELECT d.id, w.id AS warehouse_id FROM departments d JOIN warehouses w ON w.department_id = d.id WHERE d.active ORDER BY d.sort_order, d.id`;
  expect(depts.length).toBeGreaterThanOrEqual(2);
  const a = depts[0]!;
  const b = depts[1]!;
  const meta = async (u: string) =>
    (await api<{ departments: { id: number; warehouseId: number }[]; canOperate: boolean; canAudit: boolean }>(ctx.app, who[u]!, 'GET', '/api/erp/dept-stock/meta')).body;
  await step('餐饮部、出品部、工程部负责人：总仓看不了；只看员工账号里设的那个小仓，看不了别的部门的', async () => {
    for (const u of ['acc_dining_lead', 'acc_kitchen_lead', 'acc_eng_lead']) {
      expect((await api(ctx.app, who[u]!, 'GET', '/api/inventory/warehouses')).status, `${u} 总仓`).toBe(403);
      expect((await api(ctx.app, who[u]!, 'GET', '/api/inventory/overview')).status, `${u} 库存总览`).toBe(403);
      await ctx.sql`UPDATE staff SET department_id = ${a.id} WHERE id = ${staffId[u]!}`;
      const m = await meta(u);
      expect(
        m.departments.map((d) => d.id),
        u,
      ).toEqual([a.id]);
      expect(m).toMatchObject({ canOperate: true, canAudit: false });
      expect((await api(ctx.app, who[u]!, 'GET', `/api/erp/dept-stock/${a.id}/stock`)).status, `${u} 本部门`).toBe(200);
      expect((await api(ctx.app, who[u]!, 'GET', `/api/erp/dept-stock/${b.id}/stock`)).status, `${u} 别的部门`).toBe(403);
    }
    // 男宾部员工一样只看自己的
    await ctx.sql`UPDATE staff SET department_id = ${b.id} WHERE id = ${staffId.acc_male!}`;
    expect((await meta('acc_male')).departments.map((d) => d.id)).toEqual([b.id]);
    expect((await api(ctx.app, who.acc_male!, 'GET', '/api/inventory/warehouses')).status).toBe(403);
  });
  await step('库管（财务部的库管岗位）：总仓与所有部门的小仓都看（所有部门：查看、盘点、登记耗用）；只有店主点名的那几项', async () => {
    expect((await api(ctx.app, who.acc_keeper!, 'GET', '/api/inventory/warehouses')).status).toBe(200);
    const m = await meta('acc_keeper');
    expect(m.departments.map((d) => d.id)).toEqual(depts.map((d) => d.id));
    // 没有「本部门小仓」：页面上只有耗用、盘点两个按钮（DeptStockPage 的 audit），不签收领料、不报损、不录初始库存
    expect(m).toMatchObject({ canOperate: false, canAudit: true });
    for (const d of [a, b]) expect((await api(ctx.app, who.acc_keeper!, 'GET', `/api/erp/dept-stock/${d.id}/stock`)).status).toBe(200);
    const me = (await api<{ permissions: string[] }>(ctx.app, who.acc_keeper!, 'GET', '/api/auth/me')).body.permissions;
    expect([...me].sort()).toEqual(
      [
        'guide.view',
        'device.view',
        'print.network',
        'inventory.read',
        'inventory.operate',
        'inventory.receiptPrice',
        'supplierReturn.create',
        'request.stock',
        'linen.read',
        'linen.manage',
        'asset.read',
        'asset.manage',
        'deptStock.audit',
      ].sort(),
    );
    // 财务部员工的账务一项都没有
    expect((await api(ctx.app, who.acc_keeper!, 'GET', '/api/erp/expenses')).status).toBe(403);
  });
  await step('外联部员工只做采购：能看库存（采购页要它）、能采购，不能入库、不看别的部门的小仓', async () => {
    const me = (await api<{ permissions: string[] }>(ctx.app, who.acc_buyer!, 'GET', '/api/auth/me')).body.permissions;
    expect(me).toEqual(expect.arrayContaining(['inventory.read', 'purchase.manage', 'payment.request', 'request.stock', 'deptStock.operate']));
    for (const p of ['inventory.operate', 'supplierReturn.create', 'linen.read', 'linen.manage', 'asset.read', 'asset.manage', 'deptStock.audit']) expect(me, p).not.toContain(p);
    await ctx.sql`UPDATE staff SET department_id = ${b.id} WHERE id = ${staffId.acc_buyer!}`;
    expect((await meta('acc_buyer')).departments.map((d) => d.id)).toEqual([b.id]);
    expect((await api(ctx.app, who.acc_buyer!, 'GET', `/api/erp/dept-stock/${a.id}/stock`)).status).toBe(403);
  });
  await step('多店：小仓每家店一个，本店的账号看不到、登记不了别的店同一部门的小仓（PR #671 Codex 安全审查）', async () => {
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '二店主体' });
    const other = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'QB', name: '二店', entityId: entity.body.id });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    // 二店的男宾部小仓（部门全公司一套，小仓按「部门 + 门店」各一个）
    const [far] = await ctx.sql<{ id: number }[]>`
      INSERT INTO warehouses (kind, department_id, store_id) VALUES ('department', ${b.id}, ${other.body.id as number}) RETURNING id`;
    const farId = Number(far!.id);
    const [mat] = await ctx.sql<{ id: number }[]>`SELECT id FROM materials WHERE active AND tracked ORDER BY id LIMIT 1`;
    const lines = mat ? [{ materialId: Number(mat.id), qtyMilli: 1000 }] : [];
    for (const u of ['acc_male', 'acc_keeper']) {
      const m = await meta(u);
      expect(
        m.departments.map((d) => d.warehouseId),
        u,
      ).not.toContain(farId);
      // 本部门（库管：所有部门）本店的小仓照旧
      expect(m.departments.find((d) => d.id === b.id)?.warehouseId, u).toBe(b.warehouseId);
      const r = await api(ctx.app, who[u]!, 'POST', '/api/erp/dept-stock/docs', { clientKey: randomUUID(), docType: 'direct_use', warehouseId: farId, purpose: '客用消耗', lines });
      expect(r.status, `${u} ${JSON.stringify(r.body)}`).toBe(403);
    }
    expect((await ctx.sql`SELECT 1 FROM inv_docs WHERE warehouse_id = ${farId}`).length).toBe(0);
  });
});
