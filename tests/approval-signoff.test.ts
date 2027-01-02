// 谁来确认：本该有第二个人看过才生效的单，只有经办的人自己就走完了（试营业前排查，2027-01-01）。
//   · 需求单转的采购单「提交即确认」：只认照中标结果下的第一版。单价比中标价高、夹了询价单里没有的物料、确认以后又改版的，
//     照原来的默认规则走（超过免确认门槛的等负责人确认），不拒绝；照中标价或更低下单的一步不多；
//   · 自己登记的报销、自购，换同事点「提交」以后，登记人还是不能自己确认，也不能借代理确认；升级前已经换人提交、还在审的一样拦；
//   · 下属登记、经办人写自己的报销（钱是自己花的），自己也不能确认、不能借代理确认（店主 2027-01-02，JD5）；这一级除了他再没有别人的
//     照旧让他确认，不卡住，列进「没审批就通过的清单」。页面上给不给按钮与服务端是同一个结论。

import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { beyondAward, type PurchaseOrder } from '../src/shared/purchasing';
import { ownReason, type ApprovalBrief, type ApprovalCard } from '../src/shared/approvals';
import { can } from '../src/shared/permissions';
import { activeSubjects } from '../src/server/modules/approvals/engine';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { addDepartment, api, errCode, login, milli as q, PASSWORD, setup, type TestContext } from './helpers';
import { postClaim, quoteImage } from './erp-kit';
import { test } from './steps';

type Who = { id: number; cookie: string };
let ctx: TestContext;
let today: string;
let rooms: number;
let dept: string; // 客房部申购
let lead: Who; // 外联部负责人：编制、确认采购单，审核需求单
let lead2: Who; // 另一位外联部负责人
let staff: Who; // 外联部员工：编制采购单，不能确认
let fin: Who; // 财务部负责人：登记、确认报销
let fin2: Who;
let clerk: Who; // 财务部员工：登记报销，不能确认
let s1: { id: number };
let s2: { id: number };
let sheet: { id: number; name: string }; // 护理床单
let other: { id: number; name: string };
let receipt: number;

const account = async (phone: string, displayName: string, position: string): Promise<Who> => {
  const { id } = await done<{ id: number }>(api(ctx.app, ctx.owner, 'POST', '/api/staff', { phone, displayName, position, empNo: null, password: PASSWORD }));
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${id}`;
  return { id, cookie: await login(ctx.app, phone) };
};
/** 成功（新建是 201）的回包 */
async function done<T>(res: Promise<{ status: number; body: unknown }>): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body as T;
}
const poAct = (who: Who, id: number, action: string, body: Record<string, unknown> = {}) => api(ctx.app, who.cookie, 'POST', `/api/purchase-orders/${id}/${action}`, body);
const claimAct = (who: Who | string, id: number, action: string, body: Record<string, unknown> = {}) =>
  api(ctx.app, typeof who === 'string' ? who : who.cookie, 'POST', `/api/erp/expenses/${id}/${action}`, body);
const mine = async (who: Who) => (await done<ApprovalCard[]>(api(ctx.app, who.cookie, 'GET', '/api/approvals?tab=mine'))).map((c) => c.docNo);

/** 部门提一行需求、负责人审核通过，返回需求行 */
async function approvedLine(m: { id: number; name: string }, boxes: number): Promise<number> {
  const body = { clientKey: randomUUID(), lines: [{ materialId: m.id, name: m.name, qtyMilli: q(boxes), purpose: '客用消耗', unit: '箱', link: '', details: '', imageIds: [] }] };
  const { request } = await done<{ request: { id: number } }>(api(ctx.app, dept, 'POST', '/api/erp/requests', body));
  const r = await done<{ status: string; lines: { id: number }[] }>(api(ctx.app, lead.cookie, 'POST', `/api/erp/requests/${request.id}/approve`, {}));
  expect(r.status).toBe('approved');
  return r.lines[0]!.id;
}
/** 需求单 → 询价两家（都附报价截图，JD6）→ 按每箱 ¥450 定标 → 转采购单草稿 */
async function sourced(boxes: number): Promise<{ line: number; po: PurchaseOrder }> {
  const line = await approvedLine(sheet, boxes);
  const { event } = await done<{ event: { id: number; lines: { id: number }[] } }>(
    api(ctx.app, lead.cookie, 'POST', '/api/purchase-sourcing', {
      clientKey: randomUUID(),
      title: `护理床单 ${boxes} 箱`,
      needBy: today,
      lines: [{ materialId: sheet.id, purchaseQtyMilli: q(boxes), requestLineIds: [line] }],
    }),
  );
  const at = `/api/purchase-sourcing/${event.id}`;
  for (const [s, priceCents] of [[s1, 45_000] as const, [s2, 46_000] as const]) {
    const body = { clientKey: randomUUID(), payTerms: '月结 30 天', supplierId: s.id, prices: [{ lineId: event.lines[0]!.id, priceCents }], imageIds: [await quoteImage(ctx, staff.cookie)] };
    await done(api(ctx.app, staff.cookie, 'POST', `${at}/quotes`, body));
  }
  const { quotes } = await done<{ quotes: { id: number; supplier: { id: number } }[] }>(api(ctx.app, staff.cookie, 'GET', at));
  await done(api(ctx.app, staff.cookie, 'POST', `${at}/award`, { quoteId: quotes.find((x) => x.supplier.id === s1.id)!.id, reason: '单价最低' }));
  return { line, po: (await done<{ po: PurchaseOrder }>(api(ctx.app, lead.cookie, 'POST', `${at}/order`, { clientKey: randomUUID() }))).po };
}
const poBody = (po: PurchaseOrder, line: number, boxes: number, priceCents: number, more: Record<string, unknown>[] = []) => ({
  supplierId: s1.id,
  orderDate: today,
  lines: [{ id: po.lines[0]!.id, materialId: sheet.id, purchaseQtyMilli: q(boxes), priceCents, requestLineIds: [line] }, ...more],
});
const save = (who: Who, po: PurchaseOrder, body: Record<string, unknown>) => done<PurchaseOrder>(api(ctx.app, who.cookie, 'PUT', `/api/purchase-orders/${po.id}`, { ...body, action: 'save' }));
const submit = (who: Who, po: { id: number }) => done<PurchaseOrder>(poAct(who, po.id, 'submit'));
const revise = (who: Who, po: PurchaseOrder, body: Record<string, unknown>) => done<PurchaseOrder>(poAct(who, po.id, 'revise', { ...body, action: 'submit' }));

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  expect((await seedInventoryDemo(ctx.sql, ctx.config)).skipped).toBe(false);
  // 免确认门槛 ¥2,000（系统默认；演示资料里设成全部要确认）
  const settings = await done<Record<string, unknown>>(api(ctx.app, ctx.owner, 'GET', '/api/inventory/settings'));
  await done(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/settings', { ...settings, approvalThresholdCents: 200_000 }));
  lead = await account('13700000011', '外联负责人', 'outreach.lead');
  lead2 = await account('13700000012', '外联负责人二', 'outreach.lead');
  staff = await account('13700000013', '外联员工', 'outreach.staff');
  fin = await account('13700000014', '财务负责人', 'finance.lead');
  fin2 = await account('13700000015', '财务负责人二', 'finance.lead');
  clerk = await account('13700000016', '财务员工', 'finance.staff');
  rooms = await addDepartment(ctx, '客房部', ctx.owner);
  await createStaff(ctx.sql, { username: 'req_rooms', displayName: '客房申购', role: 'backoffice', duties: ['request'], departmentId: rooms, password: PASSWORD, mustChangePassword: false });
  dept = await login(ctx.app, 'req_rooms');
  const suppliers = await done<{ id: number; code: string }[]>(api(ctx.app, ctx.owner, 'GET', '/api/inventory/suppliers?all=1'));
  const materials = await done<{ id: number; code: string; name: string }[]>(api(ctx.app, ctx.owner, 'GET', '/api/inventory/materials?all=1'));
  s1 = suppliers.find((s) => s.code === 'S001')!;
  s2 = suppliers.find((s) => s.code === 'S002')!;
  sheet = materials.find((m) => m.code === 'M016')!;
  other = materials.find((m) => m.code === 'M001')!;
  const data = Buffer.from('approval-signoff-receipt-photo');
  receipt = (
    await ctx.sql<{ id: number }[]>`
      INSERT INTO erp_images (sha256, mime, data, size_bytes, created_by)
      VALUES (${createHash('sha256').update(data).digest('hex')}, 'image/png', ${data}, ${data.length}, ${lead.id}) RETURNING id`
  )[0]!.id;
}, 120_000);
afterAll(async () => ctx.close());

test('需求单转的采购单：照中标结果下的第一版才提交即确认', async ({ step }) => {
  await step('照中标价提交照旧即确认；往下谈了价的也是', async () => {
    const a = await sourced(20);
    expect(await submit(staff, a.po)).toMatchObject({ status: 'approved', totalCents: 900_000, approval: null, withdrawable: true });
    const b = await sourced(20);
    await save(staff, b.po, poBody(b.po, b.line, 20, 44_000));
    expect((await submit(staff, b.po)).status).toBe('approved');
  });

  await step('草稿的单价改得比中标价高：等负责人确认，不拒绝；退回改回中标价，又是提交即确认', async () => {
    const { line, po } = await sourced(20);
    await save(staff, po, poBody(po, line, 20, 65_000));
    const r = await submit(staff, po);
    expect([r.status, r.totalCents, r.approval?.status]).toEqual(['submitted', 1_300_000, 'pending']);
    expect(r.approvals.map((a) => a.action)).toEqual(['create', 'submit']);
    expect((await poAct(staff, po.id, 'approve')).status).toBe(403);
    expect((await done<PurchaseOrder>(poAct(lead, po.id, 'return', { reason: '按中标价下' }))).status).toBe('returned');
    await save(staff, po, poBody(po, line, 20, 45_000));
    expect((await submit(staff, po)).status).toBe('approved');
  });

  await step('夹了询价单里没有的物料：合计到了门槛的等负责人确认，负责人照常能确认', async () => {
    const { line, po } = await sourced(1);
    const extra = await approvedLine(other, 200);
    await save(lead, po, poBody(po, line, 1, 45_000, [{ materialId: other.id, purchaseQtyMilli: q(200), priceCents: 10_000, requestLineIds: [extra] }]));
    expect(await submit(staff, po)).toMatchObject({ status: 'submitted', totalCents: 2_045_000 });
    expect((await done<PurchaseOrder>(poAct(lead, po.id, 'approve'))).status).toBe('approved');
  });

  await step('确认以后改版涨价：重新等负责人确认，确认前不能收货', async () => {
    const { line, po } = await sourced(20);
    expect((await submit(staff, po)).status).toBe('approved');
    const r = await revise(staff, po, poBody(po, line, 20, 65_000));
    expect([r.status, r.revision, r.totalCents]).toEqual(['submitted', 2, 1_300_000]);
    // 退回后再提交还是第二版，一样要确认
    await done(poAct(lead, po.id, 'return', { reason: '价格再谈谈' }));
    await save(staff, po, poBody(po, line, 20, 45_000));
    expect((await submit(staff, po)).status).toBe('submitted');
    expect((await done<PurchaseOrder>(poAct(lead, po.id, 'approve'))).status).toBe('approved');
  });

  await step('没走询价的小单改版放大：超过免确认门槛的等负责人确认，没超过的照旧提交即确认', async () => {
    const line = await approvedLine(sheet, 2);
    const first = { supplierId: s1.id, orderDate: today, action: 'submit', lines: [{ materialId: sheet.id, purchaseQtyMilli: q(2), priceCents: 45_000, requestLineIds: [line] }] };
    const { po } = await done<{ po: PurchaseOrder }>(api(ctx.app, lead.cookie, 'POST', '/api/purchase-orders', { clientKey: randomUUID(), ...first }));
    expect([po.status, po.totalCents]).toEqual(['approved', 90_000]);
    expect(await revise(staff, po, poBody(po, line, 3, 45_000))).toMatchObject({ status: 'approved', revision: 2, totalCents: 135_000 });
    expect(await revise(staff, po, poBody(po, line, 200, 45_000))).toMatchObject({ status: 'submitted', revision: 3, totalCents: 9_000_000 });
  });

  await step('比中标价按库存单位折算：换了包装也不比错（页面提示与服务端共用这一处）', () => {
    const award = { priceCents: 45_000, factorMilli: q(500) };
    expect(beyondAward({ priceCents: 45_000, factorMilli: q(500) }, award)).toBe(false);
    expect(beyondAward({ priceCents: 45_001, factorMilli: q(500) }, award)).toBe(true);
    // 改成 1,000 片一箱：¥900 一箱与中标的一样，¥901 就高了
    expect(beyondAward({ priceCents: 90_000, factorMilli: q(1000) }, award)).toBe(false);
    expect(beyondAward({ priceCents: 90_100, factorMilli: q(1000) }, award)).toBe(true);
    expect(beyondAward({ priceCents: 1, factorMilli: q(500) }, undefined)).toBe(true);
  });
});

test('自己登记的报销：同事代为重新提交，登记人也不能自己确认', async ({ step }) => {
  const claim = async () =>
    (
      await done<{ claim: { id: number; docNo: string } }>(
        postClaim(ctx, fin.cookie, {
          expenseDate: today,
          departmentId: rooms,
          handlerId: fin.id,
          lines: [{ name: '打印纸', category: 'office', unit: '包', boughtMilli: q(2), receivedMilli: q(2), amountCents: 150_000 }],
        }),
      )
    ).claim;
  /** 财务负责人自己登记、店主退回、财务员工代点重新提交 */
  const resubmitted = async () => {
    const c = await claim();
    expect(errCode(await claimAct(fin, c.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect((await done<{ status: string }>(claimAct(ctx.owner, c.id, 'return', { reason: '请补收据照片' }))).status).toBe('returned');
    expect((await done<{ status: string }>(claimAct(clerk, c.id, 'resubmit'))).status).toBe('submitted');
    return c;
  };
  const requestOf = async (docNo: string) => (await ctx.sql<{ id: number }[]>`SELECT id FROM approval_requests WHERE doc_no = ${docNo} AND status = 'pending'`)[0]!.id;
  const statusOf = async (id: number) => (await done<{ status: string }>(api(ctx.app, ctx.owner, 'GET', `/api/erp/expenses/${id}`))).status;

  await step('登记人在单据上、审批中心里都确认不了，待我审也不列；别的负责人照常确认', async () => {
    const c = await resubmitted();
    expect(errCode(await claimAct(fin, c.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect(await mine(fin)).not.toContain(c.docNo);
    const batch = await done<{ results: { ok: boolean }[] }>(api(ctx.app, fin.cookie, 'POST', '/api/approvals/batch-approve', { items: [{ id: await requestOf(c.docNo), level: 1 }], comment: '' }));
    expect(batch.results.map((r) => r.ok)).toEqual([false]);
    expect(await statusOf(c.id)).toBe('submitted');
    expect(await mine(fin2)).toContain(c.docNo);
    // 审批单上的提交人还是登记人，「我提交的」列在他名下
    expect(await done<unknown>(claimAct(fin2, c.id, 'approve'))).toMatchObject({ status: 'confirmed', confirmedByName: '财务负责人二', approval: { submittedBy: fin.id } });
  });

  await step('登记人把审批代理给别人：代理人也不能代他确认他自己的；代他审别人的照常', async () => {
    await done(api(ctx.app, fin.cookie, 'POST', '/api/approvals/delegations', { clientKey: randomUUID(), staffId: fin.id, delegateId: lead2.id, startsOn: today, endsOn: today, reason: '出差' }));
    const c = await resubmitted();
    expect(errCode(await api(ctx.app, lead2.cookie, 'POST', `/api/approvals/${await requestOf(c.docNo)}/approve`, { level: 1 }))).toBe('APPROVAL_NOT_ELIGIBLE');
    expect(await statusOf(c.id)).toBe('submitted');
    const theirs = (
      await done<{ claim: { id: number; docNo: string } }>(
        postClaim(ctx, clerk.cookie, {
          expenseDate: today,
          departmentId: rooms,
          handlerId: clerk.id,
          lines: [{ name: '墨盒', category: 'office', unit: '个', boughtMilli: q(1), receivedMilli: q(1), amountCents: 30_000 }],
        }),
      )
    ).claim;
    await done(api(ctx.app, lead2.cookie, 'POST', `/api/approvals/${await requestOf(theirs.docNo)}/approve`, { level: 1 }));
    expect(await statusOf(theirs.id)).toBe('confirmed');
  });

  await step('升级前已经换人提交、还在审的（审批单上记着同事）：登记人、他的代理人一样确认不了，别人能', async () => {
    const c = await resubmitted();
    await ctx.sql`UPDATE approval_requests SET submitted_by = ${clerk.id} WHERE doc_no = ${c.docNo} AND status = 'pending'`;
    expect(errCode(await claimAct(fin, c.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect(errCode(await api(ctx.app, lead2.cookie, 'POST', `/api/approvals/${await requestOf(c.docNo)}/approve`, { level: 1 }))).toBe('APPROVAL_NOT_ELIGIBLE');
    expect(await statusOf(c.id)).toBe('submitted');
    // 只有登记人一位财务负责人的店也不会卡死：店主哪一级都能审
    expect(await done<unknown>(claimAct(ctx.owner, c.id, 'approve'))).toMatchObject({ status: 'confirmed' });
  });
});

test('报销的经办人不能确认自己经办的这一张（JD5）', async ({ step }) => {
  type Claim = { id: number; docNo: string; status: string; approval: ApprovalBrief };
  /** by 登记、钱是 handler 花的 */
  const claim = async (by: Who | string, handler: Who | { id: number }, amountCents = 150_000) =>
    (
      await done<{ claim: Claim }>(
        postClaim(ctx, typeof by === 'string' ? by : by.cookie, {
          expenseDate: today,
          departmentId: rooms,
          handlerId: handler.id,
          lines: [{ name: '投影仪租金', category: 'office', unit: '天', boughtMilli: q(1), receivedMilli: q(1), amountCents }],
        }),
      )
    ).claim;
  const view = async (id: number) => done<Claim>(api(ctx.app, ctx.owner, 'GET', `/api/erp/expenses/${id}`));
  const card = async (docNo: string) => (await done<ApprovalCard[]>(api(ctx.app, ctx.owner, 'GET', '/api/approvals?tab=all'))).find((c) => c.docNo === docNo)!;
  const act = async (who: Who, docNo: string, action: 'approve' | 'return', body: Record<string, unknown> = {}) =>
    api(ctx.app, who.cookie, 'POST', `/api/approvals/${(await card(docNo)).id}/${action}`, { level: 1, ...body });
  const csvOf = async (docNo: string) => {
    const csv = await ctx.app.inject({ method: 'GET', url: '/api/erp/expenses/auto-approved', headers: { cookie: ctx.owner } });
    return csv.body.split('\n').filter((l) => l.includes(docNo));
  };
  /** 能确认报销的只留 keep 几位在岗，做完恢复 */
  const only = async (keep: number[], run: () => Promise<void>) => {
    const off = (await activeSubjects(ctx.sql)).filter((s) => can(s, 'expense.approve') && !keep.includes(s.id)).map((s) => s.id);
    await ctx.sql`UPDATE staff SET active = false WHERE id IN ${ctx.sql(off)}`;
    try {
      await run();
    } finally {
      await ctx.sql`UPDATE staff SET active = true WHERE id IN ${ctx.sql(off)}`;
    }
  };

  await step('下属登记、经办人写负责人：负责人在单据上、审批中心里都不能同意、不能退回，待我审不列；别的负责人照常确认', async () => {
    const c = await claim(clerk, fin);
    const no = await claimAct(fin, c.id, 'approve');
    expect(errCode(no)).toBe('APPROVAL_SELF_FORBIDDEN');
    expect(JSON.stringify(no.body)).toContain('你经办的');
    expect(errCode(await claimAct(fin, c.id, 'return', { reason: '自己退回自己的' }))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect(errCode(await act(fin, c.docNo, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect(await mine(fin)).not.toContain(c.docNo);
    const batch = await done<{ results: { ok: boolean }[] }>(api(ctx.app, fin.cookie, 'POST', '/api/approvals/batch-approve', { items: [{ id: (await card(c.docNo)).id, level: 1 }], comment: '' }));
    expect(batch.results.map((r) => r.ok)).toEqual([false]);
    // 单据上的按钮：经办人、登记人没有，别的负责人有；有人能审，不算「没人能审」
    expect([fin, clerk, fin2].map((w) => ownReason(c.approval, w.id))).toEqual(['handler', 'own', null]);
    expect((await card(c.docNo)).stuck).toBe(false);
    expect(await mine(fin2)).toContain(c.docNo);
    expect(await done<unknown>(claimAct(fin2, c.id, 'approve'))).toMatchObject({ status: 'confirmed', confirmedByName: '财务负责人二' });
    expect(await csvOf(c.docNo)).toEqual([]);
  });

  await step('经办人把审批代理给别人、或自己代理别人：都不能借代理确认自己经办的；审别人经办的照常', async () => {
    const delegate = (from: Who, to: Who) =>
      done<{ id: number }>(
        api(ctx.app, from.cookie, 'POST', '/api/approvals/delegations', { clientKey: randomUUID(), staffId: from.id, delegateId: to.id, startsOn: today, endsOn: today, reason: '出差' }),
      );
    await delegate(fin, lead);
    const given = await delegate(fin2, fin);
    const c = await claim(clerk, fin);
    expect(errCode(await act(lead, c.docNo, 'approve'))).toBe('APPROVAL_NOT_ELIGIBLE');
    expect(errCode(await act(fin, c.docNo, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect((await view(c.id)).status).toBe('submitted');
    const theirs = await claim(clerk, clerk, 30_000);
    expect(await mine(fin)).toContain(theirs.docNo);
    await done(act(lead, theirs.docNo, 'approve'));
    expect((await view(theirs.id)).status).toBe('confirmed');
    await done(api(ctx.app, fin2.cookie, 'POST', `/api/approvals/delegations/${given.id}/revoke`, {}));
  });

  await step('退回、同事重新提交以后还是一样拦；店主照常能确认', async () => {
    const c = await claim(clerk, fin);
    await done(claimAct(fin2, c.id, 'return', { reason: '请补收据照片' }));
    await done(claimAct(clerk, c.id, 'resubmit'));
    expect(errCode(await claimAct(fin, c.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect((await done<Claim>(claimAct(ctx.owner, c.id, 'approve'))).status).toBe('confirmed');
  });

  await step('会签里有经办人：他那一份不用，其他人同意就过', async () => {
    const rule = await done<{ id: number }>(
      api(ctx.app, ctx.owner, 'POST', '/api/approvals/rules', {
        clientKey: randomUUID(),
        docType: 'expense_claim',
        minCents: 700_000,
        maxCents: 800_000,
        steps: [{ staffIds: [fin.id, fin2.id], mode: 'all' }],
      }),
    );
    const c = await claim(clerk, fin, 750_000);
    expect(errCode(await claimAct(fin, c.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect((await done<Claim>(claimAct(fin2, c.id, 'approve'))).status).toBe('confirmed');
    // 经办人是别人的，会签照旧两个人都要同意
    const other2 = await claim(clerk, clerk, 750_000);
    expect((await done<Claim>(claimAct(fin, other2.id, 'approve'))).status).toBe('submitted');
    expect((await done<Claim>(claimAct(fin2, other2.id, 'approve'))).status).toBe('confirmed');
    await done(api(ctx.app, ctx.owner, 'POST', `/api/approvals/rules/${rule.id}/active`, { version: 1, active: false }));
  });

  await step('这一级除了经办人再没有别人能审：照旧让他确认，不算「没人能审」，列进没审批就通过的清单；来了别人又不能自己审', async () => {
    // 店主登记、财务负责人经办；别的负责人都不在岗：只剩经办人（店主是登记人，不能审自己登记的）
    const c = await claim(ctx.owner, fin);
    expect(errCode(await claimAct(fin, c.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    await only([ctx.ownerId, fin.id], async () => {
      expect(ownReason((await view(c.id)).approval, fin.id)).toBeNull();
      expect((await card(c.docNo)).stuck).toBe(false);
      expect(await mine(fin)).toContain(c.docNo);
      expect(errCode(await claimAct(ctx.owner, c.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
      expect(await done<unknown>(claimAct(fin, c.id, 'approve'))).toMatchObject({ status: 'confirmed', confirmedByName: '财务负责人' });
    });
    const rows = await csvOf(c.docNo);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('经办人自己确认');
    // 店主花的钱、单子只由店主审：只有一位店主时照旧他自己审；登记时不提醒「没有能审批的人」
    const rule = await done<{ id: number }>(
      api(ctx.app, ctx.owner, 'POST', '/api/approvals/rules', { clientKey: randomUUID(), docType: 'expense_claim', minCents: 900_000, maxCents: null, steps: [{ group: 'owner', mode: 'any' }] }),
    );
    await only([ctx.ownerId, fin.id, fin2.id], async () => {
      const o = await claim(clerk, { id: ctx.ownerId }, 950_000);
      const [told] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_notifications WHERE title LIKE ${`%${o.docNo}%`}`;
      expect(told!.n).toBe(0);
      expect((await done<Claim>(claimAct(ctx.owner, o.id, 'approve'))).status).toBe('confirmed');
      expect((await csvOf(o.docNo))[0]).toContain('经办人自己确认');
    });
    await done(api(ctx.app, ctx.owner, 'POST', `/api/approvals/rules/${rule.id}/active`, { version: 1, active: false }));
  });

  /** 做出升级前留下的：确认人改成 who（已确认的单平时改不了） */
  const confirmedBy = async (id: number, who: number) => {
    await ctx.sql`ALTER TABLE expense_claims DISABLE TRIGGER USER`;
    await ctx.sql`UPDATE expense_claims SET confirmed_by = ${who} WHERE id = ${id}`;
    await ctx.sql`ALTER TABLE expense_claims ENABLE TRIGGER USER`;
  };
  await step('升级前经办人已经自己确认过的：列进清单；登记、经办、确认都是同一个人的只列一行', async () => {
    const a = await claim(clerk, fin);
    await done(claimAct(fin2, a.id, 'approve'));
    await confirmedBy(a.id, fin.id);
    const rows = await csvOf(a.docNo);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('经办人自己确认');
    const b = await claim(fin, fin);
    await done(claimAct(fin2, b.id, 'approve'));
    await confirmedBy(b.id, fin.id);
    const own = await csvOf(b.docNo);
    expect(own).toHaveLength(1);
    expect(own[0]).toContain('登记人自己确认');
  });
});

test('自购采购单：登记的人、点提交的人都不能自己确认', async ({ step }) => {
  const draft = async (by: Who) =>
    (
      await done<{ po: PurchaseOrder }>(
        api(ctx.app, by.cookie, 'POST', '/api/purchase-orders', {
          clientKey: randomUUID(),
          orderDate: today,
          action: 'save',
          purchaseMethod: 'self',
          lines: [{ materialId: sheet.id, purchaseQtyMilli: q(2), priceCents: 45_000 }],
          self: { reason: 'urgent', reasonNote: '', channel: '楼下五金店', handlerId: by.id, payMethod: 'employee_advance', boughtOn: today, receiptImageIds: [receipt] },
        }),
      )
    ).po;

  await step('负责人自己登记、员工代点提交：负责人确认不了，另一位负责人能', async () => {
    const po = await draft(lead);
    expect((await submit(staff, po)).status).toBe('submitted');
    expect(errCode(await poAct(lead, po.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect(await mine(lead)).not.toContain(po.docNo);
    expect(await done<PurchaseOrder>(poAct(lead2, po.id, 'approve'))).toMatchObject({ status: 'approved', approval: { submittedBy: lead.id } });
  });

  await step('员工登记、负责人点提交（可能还改过内容）：照旧是负责人不能自己确认', async () => {
    const po = await draft(staff);
    expect((await submit(lead, po)).status).toBe('submitted');
    expect(errCode(await poAct(lead, po.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect(await mine(lead)).not.toContain(po.docNo);
    expect((await done<PurchaseOrder>(poAct(lead2, po.id, 'approve'))).status).toBe('approved');
  });

  await step('一位负责人登记、另一位负责人点提交（升级前换人提交的也是这样）：两位都不能确认，店主能', async () => {
    const po = await draft(lead);
    expect((await submit(lead2, po)).status).toBe('submitted');
    for (const who of [lead, lead2]) expect(errCode(await poAct(who, po.id, 'approve'))).toBe('APPROVAL_SELF_FORBIDDEN');
    expect((await done<PurchaseOrder>(api(ctx.app, ctx.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {}))).status).toBe('approved');
  });

  await step('供应商采购照旧：员工代点提交的，负责人能确认自己编制的那张', async () => {
    const { po } = await done<{ po: PurchaseOrder }>(
      api(ctx.app, lead.cookie, 'POST', '/api/purchase-orders', {
        clientKey: randomUUID(),
        supplierId: s1.id,
        orderDate: today,
        action: 'save',
        lines: [{ materialId: sheet.id, purchaseQtyMilli: q(2), priceCents: 45_000 }],
      }),
    );
    const settings = await done<Record<string, unknown>>(api(ctx.app, ctx.owner, 'GET', '/api/inventory/settings'));
    await done(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/settings', { ...settings, approvalThresholdCents: 0 }));
    expect(await submit(staff, po)).toMatchObject({ status: 'submitted', approval: { submittedBy: staff.id } });
    expect((await done<PurchaseOrder>(poAct(lead, po.id, 'approve'))).status).toBe('approved');
  });
});
