// 41、42。只使用隔离测试库、虚构单据和合成图片。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { api, setup, type TestContext } from './helpers';
import { postClaim } from './erp-kit';
import { act, setupPeople, type People } from './govflow-helpers';
import { stockFixture, prepareReceipt } from './govflow-stock-helpers';
import { deptDailyQuota, sendPettyWeekly } from '../src/server/modules/govflow/petty';
import { todayIn } from '../src/server/lib/dates';
import { inventoryChecks } from '../src/server/modules/inventory/reports';
import { advanceRows } from '../src/server/modules/expenses';
import { pettyAccountChecks, pettyJournal } from '../src/server/modules/petty-accounts';
import { pettyBalances, pettyOccupied, useSummary } from '../src/server/modules/petty-uses';

let ctx: TestContext, p: People;
const c = (who: string) => p.cookies['gf_' + who]!;
const get = (who: string, path: string) => api(ctx.app, c(who), 'GET', '/api/gf/' + path);
const post = (who: string, path: string, body: unknown) => api(ctx.app, c(who), 'POST', '/api/gf/' + path, body);
const today = () => todayIn(ctx.config.timezone);
const submitExpense = (invoiceNo: string) => post('clerk', 'expenses', { clientKey: randomUUID(), departmentId: p.deptId, title: '合成差旅', invoiceNo, amountCents: 4800 });
const erpExpense = (invoiceNo: string) =>
  postClaim(ctx, ctx.owner, {
    expenseDate: today(),
    departmentId: p.deptId,
    handlerId: p.ids.gf_head,
    invoiceNo,
    lines: [{ name: '打印纸', category: 'office', unit: '包', boughtMilli: 1000, receivedMilli: 1000, amountCents: 4800 }],
  });
const detail = async (id: number) => (await get('head', 'docs/' + id)).body;
async function approved() {
  const r = await post('head', 'petty', { clientKey: randomUUID(), departmentId: p.deptId, supplierName: `合成商户${randomUUID()}`, qty: 3, amountCents: 5000, items: '纸和笔' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const id = r.body.docId as number;
  const result = await act(ctx, c('fin'), id, 2);
  expect(result.body.status).toBe('to_execute');
  return id;
}
async function ready() {
  const id = await approved();
  const f = await stockFixture(ctx, p, p.deptId, 5000);
  return { id, ...f, ...(await prepareReceipt(ctx, p, id, f, 4800)), path: `petty/${id}/accept` };
}
beforeAll(async () => {
  ctx = await setup();
  p = await setupPeople(ctx);
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.sql.end();
});

describe('41 自购', () => {
  it('不重复审批，通用完成不能代替验收。实际收货人须同部门，实际使用人可跨部门，改派后旧人不再可见', async () => {
    const { id, assignment, payload, path } = await ready();
    const d = await detail(id);
    expect((await post('head', `docs/${id}/execute`, { version: d.version, step: 'complete' })).body.error.code).toBe('GF_ACCEPT_REQUIRED');
    expect((await post('head', `petty/${id}/delivery`, assignment)).body.deliveryId).toBe(payload.deliveryId);
    expect((await post('head', `petty/${id}/delivery`, { ...assignment, receiverId: p.ids.gf_clerk })).status).toBe(409);
    expect((await post('head', path, payload)).status).toBe(403);
    expect((await post('clerk', path, payload)).status).toBe(403);
    expect((await get('clerk2', 'docs/' + id)).status).toBe(200);
    expect((await get('clerk2', `petty/${id}/delivery-options`)).status).toBe(403);
    const options = await get('head', `petty/${id}/delivery-options`);
    expect(options.body.advances.map((a: { id: number }) => a.id)).toContain(assignment.advanceId);
    const change = { ...assignment, clientKey: randomUUID(), version: d.version, receiverId: p.ids.gf_clerk };
    expect((await post('clerk', `petty/${id}/delivery`, change)).status).toBe(403);
    expect((await post('head', `petty/${id}/delivery`, { ...change, receiverId: p.ids.gf_head })).status).toBe(403);
    await ctx.sql`UPDATE staff SET department_id=${p.dept2Id} WHERE id=${p.ids.gf_clerk!}`;
    try {
      expect((await post('head', `petty/${id}/delivery`, change)).status).toBe(403);
      const newer = await post('head', `petty/${id}/delivery`, { ...change, capacity: 'user' });
      expect(newer.status).toBe(200);
      expect((await get('clerk2', 'docs/' + id)).status).toBe(403);
      expect((await post('clerk2', path, payload)).status).toBe(403);
      const invalidPhoto = await post('clerk', path, { ...payload, deliveryId: newer.body.deliveryId });
      expect(invalidPhoto.status).toBe(400);
      const photo = await post('clerk', `petty/${id}/photos`, { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' });
      const done = await post('clerk', path, { ...payload, deliveryId: newer.body.deliveryId, photoImageIds: [photo.body.id], invoiceNo: 'XC-001' });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      expect((await detail(id)).payload.delivery.capacity).toBe('user');
    } finally {
      await ctx.sql`UPDATE staff SET department_id=${p.deptId} WHERE id=${p.ids.gf_clerk!}`;
    }
  });
  it('两行入库和直耗。并发同号异参只落一次，重放不重复，原打款扣实付且无应付、报销', async () => {
    const { id, advanceId, materialId, payload, path } = await ready();
    const second = await stockFixture(ctx, p, p.deptId);
    const options = await get('clerk2', `petty/${id}/materials?q=合成纸`);
    expect(options.body.map((x: { id: number }) => x.id)).toContain(materialId);
    const body = {
      ...payload,
      invoiceNo: 'ST-010',
      lines: [
        { ...payload.lines[0]!, qty: 2, amountCents: 3600 },
        { ...payload.lines[0]!, materialId: second.materialId, directUse: true, amountCents: 1200 },
      ],
    };
    const other = { ...body, note: '改过的内容' };
    const pair = await Promise.all([post('clerk2', path, body), post('clerk2', path, other)]);
    expect(pair.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(pair.find((x) => x.status === 409)!.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    const won = pair[0].status === 200 ? body : other;
    expect((await post('clerk2', path, won)).status).toBe(200);
    expect((await post('clerk2', path, { ...won, clientKey: randomUUID() })).body.error.code).toBe('GF_ACCEPTED');
    expect((await post('clerk', path, won)).status).toBe(409);
    const receipt = (await detail(id)).payload.acceptance;
    const [inv] = await ctx.sql`SELECT d.status,d.settlement,w.department_id,d.amount_cents,d.doc_date,d.confirmed_by,
      (SELECT count(*) FROM ap_entries WHERE inv_doc_id=d.id)::int AS ap FROM inv_docs d JOIN warehouses w ON w.id=d.warehouse_id WHERE d.id=${receipt.receiptId}`;
    expect(inv).toMatchObject({ status: 'confirmed', settlement: 'cash', departmentId: p.deptId, amountCents: 4800, ap: 0, docDate: today(), confirmedBy: p.ids.gf_clerk2 });
    const moves = await ctx.sql`SELECT material_id,move_type,qty_delta_milli,qty_after_milli FROM stock_moves WHERE doc_id=${receipt.receiptId} ORDER BY id`;
    expect([...moves]).toEqual([
      { materialId, moveType: 'receipt', qtyDeltaMilli: 2000, qtyAfterMilli: 2000 },
      { materialId: second.materialId, moveType: 'receipt', qtyDeltaMilli: 1000, qtyAfterMilli: 1000 },
      { materialId: second.materialId, moveType: 'direct_use', qtyDeltaMilli: -1000, qtyAfterMilli: 0 },
    ]);
    expect((await inventoryChecks(ctx.sql)).filter((r) => !r.ok)).toEqual([]);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${receipt.receiptId}/void`, { reason: '合成单独冲销' })).body.error.code).toBe('NOT_VOIDABLE');
    expect(await ctx.sql`SELECT id FROM expense_claims WHERE advance_id=${advanceId}`).toHaveLength(0);
    expect((await advanceRows(ctx.sql, { ids: [advanceId] }))[0]).toMatchObject({ spentCents: 4800, pendingCents: 0 });
    expect((await pettyAccountChecks(ctx.sql))[0]!.ok).toBe(true);
    const j = await pettyJournal(ctx.sql, p.deptId, { from: today(), to: today() });
    expect(j.entries.filter((e) => e.kind === 'offset' && e.advanceId === advanceId)).toMatchObject([{ deltaCents: -4800, refId: id }]);
    expect((await get('head', `petty/${id}/ledger`)).body).toMatchObject({ used: 4800, frozen: 0 });
    expect((await submitExpense('ｓｔ- 010')).body.error.code).toBe('GF_DUPLICATE_CLAIM');
    expect((await erpExpense('ST-010')).body.error.code).toBe('GF_DUPLICATE_CLAIM');
    expect((await post('chief', `petty/${id}/reverse`, { clientKey: randomUUID(), amountCents: 4800, reason: '错误冲正' })).body.error.code).toBe('GF_PETTY_LINKED');
    await expect(ctx.sql`DELETE FROM gf_petty_offsets WHERE doc_id=${id}`).rejects.toThrow();
  });
  it('待票占用，补票对照已报销、旧单与原打款，原样重提不再扣款，不能改票', async () => {
    const { id, path, payload, advanceId } = await ready();
    const bal = async () => (await pettyBalances(ctx.sql, p.deptId)).get(p.deptId)!;
    const before = await bal();
    const available = async () => (await useSummary(ctx.sql, ctx.config.timezone, p.deptId)).availableCents;
    const initial = await available();
    expect((await post('clerk2', path, payload)).status).toBe(200);
    expect((await detail(id)).status).toBe('backfill_pending');
    expect((await pettyOccupied(ctx.sql, p.deptId)).get(p.deptId)).toBe(4800);
    expect(await bal()).toBe(before);
    expect(await available()).toBe(initial - 4800);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/petty/advances/${advanceId}/void`, { reason: '合成撤销打款' })).body.error.code).toBe('GF_PETTY_LINKED');
    expect(
      (
        await api(ctx.app, ctx.owner, 'POST', '/api/erp/petty/settlements', {
          clientKey: randomUUID(),
          advanceId,
          kind: 'return',
          settleDate: today(),
          amountCents: 5000,
          method: 'cash',
          evidence: '合成退回',
        })
      ).body.error.code,
    ).toBe('GF_PETTY_PENDING');
    const fill = (invoiceNo: string, clientKey = randomUUID(), who = 'head') => post(who, `petty/${id}/invoice`, { clientKey, invoiceNo });
    expect((await submitExpense('ST-002')).status).toBe(200);
    expect((await fill('st-002')).body.error.code).toBe('GF_DUPLICATE_CLAIM');
    const erp = await erpExpense('ST-003');
    expect(erp.status, JSON.stringify(erp.body)).toBe(201);
    expect((await fill('ST-003')).body.error.code).toBe('GF_DUPLICATE_CLAIM');
    expect((await fill('ST-004', randomUUID(), 'clerk')).status).toBe(403);
    const k = randomUUID();
    expect((await fill('ST-004', k)).status).toBe(200);
    expect((await fill('ST-004', k)).status).toBe(200);
    expect((await fill('ST-005', k)).status).toBe(409);
    expect((await detail(id)).status).toBe('completed');
    expect(await bal()).toBe(before - 4800);
    expect(await available()).toBe(initial - 4800);
    expect((await post('clerk2', path, payload)).status).toBe(200);
    expect(await ctx.sql`SELECT doc_id FROM gf_petty_offsets WHERE doc_id=${id}`).toHaveLength(1);
    expect((await advanceRows(ctx.sql, { ids: [advanceId] }))[0]).toMatchObject({ spentCents: 4800, pendingCents: 0 });
    expect((await pettyOccupied(ctx.sql, p.deptId)).get(p.deptId) ?? 0).toBe(0);
  });
  it('跨日批准与验收按申请日核销额度，库存和冲抵按实际日期。旧单缺主体不猜门店，过期物料不能入库', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let id: number;
    let day: string;
    try {
      vi.setSystemTime(Date.now() - 86400000);
      day = today();
      const r = await post('head', 'petty', { clientKey: randomUUID(), departmentId: p.deptId, supplierName: '跨日合成商户', qty: 1, amountCents: 5000, items: '跨日收货' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      id = r.body.docId;
    } finally {
      vi.useRealTimers();
    }
    expect((await act(ctx, c('fin'), id, 2)).body.status).toBe('to_execute');
    const f = await stockFixture(ctx, p, p.deptId, 5000);
    const { payload } = await prepareReceipt(ctx, p, id, f, 4800);
    const path = `petty/${id}/accept`;
    const [orig] = await ctx.sql`SELECT entity_id,payload FROM gf_docs WHERE id=${id}`;
    await ctx.sql`UPDATE gf_docs SET entity_id=NULL,payload=payload-'storeId' WHERE id=${id}`;
    expect((await post('clerk2', path, payload)).body.error.code).toBe('GF_PETTY_STORE');
    await ctx.sql`UPDATE gf_docs SET entity_id=${orig!.entityId},payload=${ctx.sql.json(orig!.payload)} WHERE id=${id}`;
    const receive = (expiresOn: string) => post('clerk2', path, { ...payload, invoiceNo: 'ST-DAY', lines: [{ ...payload.lines[0], expiresOn }] });
    expect((await receive(day)).body.error.code).toBe('GF_STOCK_EXPIRY');
    await ctx.sql`INSERT INTO settings(key,value) VALUES ('inventory_direct_receipt','false') ON CONFLICT(key) DO UPDATE SET value=excluded.value`;
    try {
      expect((await receive(today())).body.error.code).toBe('DIRECT_RECEIPT_OFF');
    } finally {
      await ctx.sql`UPDATE settings SET value='true' WHERE key='inventory_direct_receipt'`;
    }
    expect(await ctx.sql`SELECT id FROM inv_docs WHERE gf_delivery_id=${payload.deliveryId}`).toHaveLength(0);
    expect((await receive(today())).status).toBe(200);
    expect([...(await ctx.sql`SELECT DISTINCT biz_date::text AS day FROM gf_quota_ledger WHERE doc_id=${id}`)]).toEqual([{ day }]);
    const [row] = await ctx.sql`SELECT d.doc_date::text, o.offset_date::text FROM gf_petty_receipts r JOIN gf_petty_offsets o USING (doc_id) JOIN inv_docs d ON d.id=r.receipt_id WHERE r.doc_id=${id}`;
    expect(row).toMatchObject({ docDate: today(), offsetDate: today() });
  });
  it('并发验收两张单不得超占同一笔原打款，失败的一张保留冻结', async () => {
    const a = await ready();
    const id = await approved();
    const b = await prepareReceipt(ctx, p, id, a, 4800);
    const pair = await Promise.all([post('clerk2', a.path, a.payload), post('clerk2', `petty/${id}/accept`, b.payload)]);
    expect(pair.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(pair.find((r) => r.status === 409)!.body.error.code).toBe('GF_PETTY_FUNDS');
    const failed = pair[0]!.status === 409 ? a.id : id;
    expect((await get('head', `petty/${failed}/ledger`)).body).toMatchObject({ used: 0, frozen: 5000 });
    expect((await advanceRows(ctx.sql, { ids: [a.advanceId] }))[0]).toMatchObject({ spentCents: 0, pendingCents: 4800 });
    expect(await ctx.sql`SELECT 1 FROM gf_petty_receipts WHERE advance_id=${a.advanceId}`).toHaveLength(1);
  });
  it('末行停用回滚首行及整单。与报销入口并发同票只能一个成功', async () => {
    const { id, materialId, payload, path } = await ready();
    const bad = await stockFixture(ctx, p, p.deptId);
    await ctx.sql`UPDATE materials SET active=false WHERE id=${bad.materialId}`;
    const invalid = {
      ...payload,
      lines: [
        { ...payload.lines[0]!, amountCents: 4700 },
        { ...payload.lines[0]!, materialId: bad.materialId, amountCents: 100 },
      ],
    };
    expect((await post('clerk2', path, invalid)).body.error.code).toBe('GF_STOCK_MATERIAL');
    expect(await ctx.sql`SELECT 1 FROM stock_moves WHERE material_id=${materialId}`).toHaveLength(0);
    expect(await ctx.sql`SELECT 1 FROM inv_docs WHERE gf_delivery_id=${payload.deliveryId}`).toHaveLength(0);
    expect((await get('head', `petty/${id}/ledger`)).body).toMatchObject({ used: 0, frozen: 5000 });
    const pair = await Promise.all([post('clerk2', path, { ...payload, invoiceNo: 'ST-030' }), submitExpense('st-030')]);
    expect(pair.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(pair.find((r) => r.status === 409)!.body.error.code).toBe('GF_DUPLICATE_CLAIM');
  });
});

describe('42 周公示和月核定', () => {
  it('门店时间周一九点起，发布事务去重。已读后不重发，按当前授权回看原快照，次周另记', async () => {
    const tz = 'Asia/Shanghai';
    const emit = (time: string) => sendPettyWeekly(ctx.sql, tz, new Date(time));
    const url = 'petty/weeks?week=2027-01-04';
    expect(await emit('2027-01-04T00:59:59Z')).toBe(0);
    const deliveries = await Promise.all([emit('2027-01-04T01:00:00Z'), emit('2027-01-04T01:00:01Z')]);
    expect(deliveries[0] + deliveries[1]).toBeGreaterThanOrEqual(2);
    const before = await get('clerk', url);
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect(before.body.rows).toHaveLength(1);
    const snap = before.body.rows[0].snapshot;
    expect(snap).toMatchObject({ departmentId: p.deptId, day: '2027-01-04' });
    expect(before.body.rows[0]).toMatchObject({ received: true, sent: null, readAt: null });
    expect((await get('clerk', url + '&departmentId=' + p.dept2Id)).status).toBe(403);
    expect((await get('ic', url)).body.rows.length).toBeGreaterThanOrEqual(2);
    const messages = async () => (await api(ctx.app, c('clerk'), 'GET', '/api/oa/notifications')).body.items.filter((i: { link: string }) => i.link?.includes('week=2027-01-04'));
    const received = await messages();
    expect(received).toHaveLength(1);
    expect((await api(ctx.app, c('clerk'), 'POST', '/api/oa/notifications/read', { ids: [received[0].id] })).status).toBe(200);
    expect(await emit('2027-01-10T15:59:00Z')).toBe(0);
    expect(await messages()).toHaveLength(1);
    expect((await get('clerk', url)).body.rows[0].readAt).toBeTruthy();
    await ctx.sql`UPDATE departments SET name='合成新部门' WHERE id=${p.deptId}`;
    await emit('2027-01-12T02:00:00Z');
    expect((await get('clerk', url)).body.rows[0].snapshot).toEqual(snap);
    expect((await get('clerk', 'petty/weeks')).body.rows[0].snapshot).toMatchObject({ departmentName: '合成新部门', day: '2027-01-12' });
    await ctx.sql`UPDATE staff SET department_id=${p.dept2Id} WHERE id=${p.ids.gf_clerk!}`;
    expect((await get('clerk', url + '&departmentId=' + p.deptId)).status).toBe(403);
    await ctx.sql`UPDATE staff SET department_id=${p.deptId} WHERE id=${p.ids.gf_clerk!}`;
    await expect(ctx.sql`UPDATE gf_quota_weeks SET snapshot='{}' WHERE department_id=${p.deptId}`).rejects.toThrow();
  });
  it('限部门的管理授权只看该部汇总，撤销后旧通知不能恢复管理权限', async () => {
    const grant = await api(ctx.app, ctx.owner, 'POST', '/api/gf/roles', { role: 'finance_reviewer', staffId: p.ids.gf_clerk, scopeDepartmentId: p.dept2Id });
    expect(grant.status, JSON.stringify(grant.body)).toBe(200);
    const role = grant.body.find((r: { staffId: number; role: string }) => r.staffId === p.ids.gf_clerk && r.role === 'finance_reviewer');
    const url = 'petty/weeks?week=2027-01-18';
    try {
      expect(role).toMatchObject({ scopeDepartmentId: p.dept2Id, inForce: true });
      await sendPettyWeekly(ctx.sql, 'Asia/Shanghai', new Date('2027-01-18T01:00:00Z'));
      const rows = (await get('clerk', url)).body.rows;
      expect(rows).toHaveLength(2);
      expect(rows.find((r: { snapshot: { departmentId: number } }) => r.snapshot.departmentId === p.deptId).sent).toBeNull();
      expect(rows.find((r: { snapshot: { departmentId: number } }) => r.snapshot.departmentId === p.dept2Id).sent).toBeGreaterThan(0);
      expect((await get('clerk', 'petty/board')).body).toMatchObject([{ departmentId: p.dept2Id }]);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/gf/roles/${role.id}/revoke`, { reason: '合成授权到期' })).status).toBe(200);
    }
    expect((await get('clerk', url + '&departmentId=' + p.dept2Id)).status).toBe(403);
    expect((await get('clerk', 'petty/board')).status).toBe(403);
  });
  it('一个部门通知写入失败，快照同时回滚，其他部门照发。恢复后只补漏', async () => {
    const now = new Date('2027-02-01T01:00:00Z');
    const run = () => sendPettyWeekly(ctx.sql, 'Asia/Shanghai', now);
    await ctx.sql`ALTER TABLE oa_notifications ADD CONSTRAINT synthetic_notification_failure CHECK(ref_type<>'gf_quota_week' OR staff_id<>${ctx.sql.unsafe(String(p.ids.gf_clerk!))}) NOT VALID`;
    try {
      await expect(run()).rejects.toThrow();
      const rows = await ctx.sql`SELECT department_id FROM gf_quota_weeks WHERE week_start='2027-02-01'`;
      expect(rows.map((r) => r.departmentId)).toContain(p.dept2Id);
      expect(rows.map((r) => r.departmentId)).not.toContain(p.deptId);
    } finally {
      await ctx.sql`ALTER TABLE oa_notifications DROP CONSTRAINT synthetic_notification_failure`;
    }
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
  });
  it('内控建议只认有效月份，财总与 CFO 独立签齐才执行。次月生效，重复提案不能覆盖核准值', async () => {
    const next = new Date(today().slice(0, 7) + '-01T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + 1);
    const date = next.toISOString().slice(0, 10);
    const body = { departmentId: p.dept2Id, month: date.slice(0, 7), dailyCents: 777700, monthlyCents: 900000, reason: '淡季测算', clientKey: randomUUID() };
    const adjust = (over: Record<string, unknown> = {}) => post('ic', 'quota-adjust', { ...body, ...over });
    expect((await adjust({ month: '2028-13' })).status).toBe(400);
    const r = await adjust();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const id = r.body.docId;
    expect((await adjust()).body.docId).toBe(id);
    expect((await adjust({ reason: '更改依据' })).status).toBe(409);
    const limit = async (day: string) => (await deptDailyQuota(ctx.sql, p.dept2Id, day)).limit;
    const old = await limit(today());
    expect((await act(ctx, c('chief'), id, 1)).status).toBe(200);
    expect(await limit(date)).toBe(old);
    expect((await act(ctx, c('chief'), id, 1)).status).toBe(409);
    expect((await act(ctx, c('cfo'), id, 1)).status).toBe(200);
    expect(await limit(today())).toBe(old);
    expect(await limit(date)).toBe(body.dailyCents);
    const competing = (await adjust({ clientKey: randomUUID(), dailyCents: 670000 })).body.docId;
    await act(ctx, c('cfo'), competing, 1);
    expect((await act(ctx, c('chief'), competing, 1)).body.error.code).toBe('GF_QUOTA_SET');
    expect(await limit(date)).toBe(body.dailyCents);
    const stale = (await adjust({ clientKey: randomUUID() })).body.docId;
    await act(ctx, c('cfo'), stale, 1);
    await ctx.sql`UPDATE gf_docs SET payload=jsonb_set(payload,'{month}',to_jsonb(${today().slice(0, 7)}::text)) WHERE id=${stale}`;
    expect((await act(ctx, c('chief'), stale, 1)).body.error.code).toBe('GF_MONTH');
    expect(await limit(today())).toBe(old);
  });
});
