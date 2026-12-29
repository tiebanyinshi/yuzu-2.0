// 8.3.14 ERP V1.1（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）：
//   · FR-08 单价保密：有「看成本」「编采购单」「看供应商货款」之一的人看得到单价与金额；库管（只有收发）在物料、单据、采购单、
//     补货建议里看到的单价与金额为空，台账导出与下单物料导出不带单价、金额列；自己开的无采购单收货单也一样（2026-12-13 起不再例外）
//   · FR-04 物料批量导入：模板下载；预览逐行校验（能建、编码已存在跳过、有问题的行）；写入建能建的、跳过与失败的写明行号与原因，
//     导入记录里留着；同一个文件只写一次；只有能维护物料档案的人能导入

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { todayIn } from '../src/server/modules/inventory/common';
import { docRequestHashes, parseDocRequest } from '../src/server/modules/inventory/docs';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, milli as q } from './helpers';

let ctx: TestContext;
let keeper: string;
let buyer: string;
let today: string;
let supplierId: number;
let buyerId: number;

async function material(code: string, refPriceCents: number | null = 3000) {
  const m = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name: `物料${code}`, inventoryUnit: '瓶', purchaseUnit: '箱', purchaseFactorMilli: q(12), refPriceCents });
  expect(m.status, JSON.stringify(m.body)).toBe(201);
  return m.body as { id: number };
}

async function approvedPo(materialId: number, priceCents = 2400) {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
    clientKey: randomUUID(),
    supplierId,
    orderDate: today,
    approveNow: true,
    lines: [{ materialId, purchaseQtyMilli: q(10), priceCents }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.po as { id: number; lines: { id: number; materialId: number }[] };
}

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  await createStaff(ctx.sql, { username: 'keeper', displayName: '物资小林', role: 'backoffice', duties: ['stock'], password: PASSWORD, mustChangePassword: false });
  buyerId = await createStaff(ctx.sql, { username: 'buyer1', displayName: '采购小陈', role: 'backoffice', duties: ['purchase'], password: PASSWORD, mustChangePassword: false });
  // 这里的库管去掉「看、核对入库价格」（店主 2026-12-25 起库管默认有，见 tests/receipt-price.test.ts），核对的是看不到价格的人
  await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['inventory.receiptPrice'] })} WHERE username = 'keeper'`;
  keeper = await login(ctx.app, 'keeper');
  buyer = await login(ctx.app, 'buyer1');
  const s = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'S001', name: '合成供应商' });
  supplierId = s.body.find((x: { code: string }) => x.code === 'S001').id;
});

afterAll(async () => {
  await ctx?.close();
});

test('FR-08 单价保密', async ({ step }) => {
  await step('物料：库管看到的参考价为空，采购看得到；库存卡同样', async () => {
    const m = await material('PX01', 3600);
    const asKeeper = (await api(ctx.app, keeper, 'GET', '/api/inventory/materials')).body.find((x: { id: number }) => x.id === m.id);
    expect(asKeeper.refPriceCents).toBeNull();
    expect((await api(ctx.app, keeper, 'GET', `/api/inventory/materials/${m.id}`)).body.refPriceCents).toBeNull();
    expect((await api(ctx.app, keeper, 'GET', `/api/inventory/materials/${m.id}/card`)).body.material.refPriceCents).toBeNull();
    expect((await api(ctx.app, buyer, 'GET', `/api/inventory/materials/${m.id}`)).body.refPriceCents).toBe(3600);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/inventory/materials/${m.id}`)).body.refPriceCents).toBe(3600);
  });
  await step('按采购单收货：库管看到的单价、金额、比价都为空，照样能收；采购单的单价也为空；采购看得到', async () => {
    const m = await material('PX02');
    const po = await approvedPo(m.id, 2400);
    expect((await api(ctx.app, keeper, 'GET', `/api/purchase-orders/${po.id}`)).body.lines[0].priceCents).toBeNull();
    expect((await api(ctx.app, buyer, 'GET', `/api/purchase-orders/${po.id}`)).body.lines[0].priceCents).toBe(2400);
    const r = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docDate: today,
      docType: 'receipt',
      supplierId,
      purchaseOrderId: po.id,
      coAcceptorId: buyerId,
      lines: [{ materialId: m.id, poLineId: po.lines[0]!.id, deliveredMilli: q(24), acceptedMilli: q(24) }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.doc).toMatchObject({ status: 'confirmed', amountCents: null });
    expect(r.body.doc.lines[0]).toMatchObject({ priceCents: null, amountCents: null });
    expect(r.body.doc.lines[0]).not.toHaveProperty('compare');
    const id = r.body.doc.id;
    expect((await api(ctx.app, keeper, 'GET', `/api/inventory/docs/${id}`)).body.amountCents).toBeNull();
    const listed = (await api(ctx.app, keeper, 'GET', '/api/inventory/docs?type=receipt')).body;
    const row = (Array.isArray(listed) ? listed : listed.items).find((d: { id: number }) => d.id === id);
    expect(row.amountCents).toBeNull();
    // 采购看得到：2 箱 × 24 元
    const full = (await api(ctx.app, buyer, 'GET', `/api/inventory/docs/${id}`)).body;
    expect(full.amountCents).toBe(4800);
    expect(full.lines[0]).toMatchObject({ priceCents: 2400, amountCents: 4800 });
    // 数据库里照常记着金额（只是不给库管看）
    const [db] = await ctx.sql<{ amountCents: number }[]>`SELECT amount_cents FROM inv_docs WHERE id = ${id}`;
    expect(Number(db!.amountCents)).toBe(4800);
  });

  // 店主 2026-12-13（docs/ERP_SUPPLY_1209.md 第 22 节）：登记收货不出现价格。原来「自己开的草稿看得到自己填的单价」的例外去掉——
  // 库管不再填单价，没有采购单的行由系统取物料参考价
  await step('库管开的无采购单收货不带单价：按物料参考价入账，自己的草稿上也看不到单价；定过的成交价改单时沿用；没有参考价的拒绝', async () => {
    const m = await material('PX03', 2000);
    // 先有一张别人收的（生效的）单子：库管的草稿里不能借「与此前成交价比较」看到它的价
    const prior = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docDate: today,
      docType: 'receipt',
      supplierId,
      direct: true,
      lines: [{ materialId: m.id, deliveredMilli: q(12), acceptedMilli: q(12), priceCents: 1800 }],
    });
    expect(prior.status, JSON.stringify(prior.body)).toBe(201);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/inventory/docs/${prior.body.doc.id}`)).body.status).toBe('confirmed');
    const draft = { docDate: today, docType: 'receipt', supplierId, direct: true, action: 'save' };
    const r = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', { ...draft, clientKey: randomUUID(), lines: [{ materialId: m.id, deliveredMilli: q(12), acceptedMilli: q(12) }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.doc.status).toBe('draft');
    // 自己的草稿也看不到单价、金额与此前成交价的比较
    expect(r.body.doc.amountCents).toBeNull();
    expect(r.body.doc.lines[0]).toMatchObject({ priceCents: null, amountCents: null });
    expect(r.body.doc.lines[0]).not.toHaveProperty('compare');
    const id = r.body.doc.id;
    expect((await api(ctx.app, keeper, 'GET', `/api/inventory/docs/${id}`)).body.lines[0].priceCents).toBeNull();
    // 库里按参考价记：12 瓶 = 1 箱 × 20 元；店主、采购照常看得到
    const stored = async () =>
      (await ctx.sql<{ priceCents: number; amountCents: number }[]>`SELECT price_cents, amount_cents FROM inv_doc_lines WHERE doc_id = ${id}`).map((x) => [
        Number(x.priceCents),
        Number(x.amountCents),
      ]);
    expect(await stored()).toEqual([[2000, 2000]]);
    const asOwner = (await api(ctx.app, ctx.owner, 'GET', `/api/inventory/docs/${id}`)).body;
    expect(asOwner.lines[0]).toMatchObject({ priceCents: 2000, amountCents: 2000 });
    expect(asOwner.lines[0].compare).toBeTruthy();
    // 看得到单价的人（店主）把这张单的成交价改成 26 元；库管再改数量（页面不带单价）：沿用 26 元，不退回参考价
    const priced = await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/docs/${id}`, { ...draft, lines: [{ materialId: m.id, deliveredMilli: q(12), acceptedMilli: q(12), priceCents: 2600 }] });
    expect(priced.status, JSON.stringify(priced.body)).toBe(200);
    const more = await api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${id}`, { ...draft, lines: [{ materialId: m.id, deliveredMilli: q(24), acceptedMilli: q(24) }] });
    expect(more.status, JSON.stringify(more.body)).toBe(200);
    expect(more.body.lines[0]).toMatchObject({ qtyMilli: q(24), priceCents: null, amountCents: null });
    expect(await stored()).toEqual([[2600, 5200]]);
    const sub = await api(ctx.app, keeper, 'POST', `/api/inventory/docs/${id}/submit`, {});
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    expect(sub.body.status).not.toBe('draft');
    expect(sub.body.lines[0].priceCents).toBeNull();

    // 物料档案里没有参考价、又没有采购单：不知道按什么价入账，拒绝（不按 0 记应付与成本）
    const bare = await material('PX03B', null);
    const refused = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', { ...draft, clientKey: randomUUID(), lines: [{ materialId: bare.id, deliveredMilli: q(12), acceptedMilli: q(12) }] });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body.error.code).toBe('RECEIPT_PRICE_UNKNOWN');
    expect(refused.body.error.message).toContain('参考价');
    // 物料列表告诉页面「这样东西有没有参考价」，但不带金额
    const listed = (await api(ctx.app, keeper, 'GET', '/api/inventory/materials')).body as { id: number; refPriceCents: number | null; hasRefPrice: boolean }[];
    expect(listed.find((x) => x.id === m.id)).toMatchObject({ refPriceCents: null, hasRefPrice: true });
    expect(listed.find((x) => x.id === bare.id)).toMatchObject({ refPriceCents: null, hasRefPrice: false });
  });

  // Codex 审查 1875829：同一样物料两行、各是各的价（导入或采购登记带的），原来按物料只记第一行的价，库管只改备注再保存，两行都变成第一行的价
  await step('改单沿用原价按行对上：同一样物料两行不同价，库管只改备注再保存各留各的价；多加的一行沿用这样物料原来最后一行的价', async () => {
    const m = await material('PX05', 2000);
    const draft = { docDate: today, docType: 'receipt', supplierId, direct: true, action: 'save' };
    const two = [
      { materialId: m.id, deliveredMilli: q(12), acceptedMilli: q(12) },
      { materialId: m.id, deliveredMilli: q(24), acceptedMilli: q(24) },
    ];
    // 看得到单价的人（店主）登记两行：一箱 18 元、一箱 26 元
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      ...draft,
      clientKey: randomUUID(),
      lines: [
        { ...two[0], priceCents: 1800 },
        { ...two[1], priceCents: 2600 },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id = r.body.doc.id;
    const stored = async () =>
      (await ctx.sql<{ priceCents: number; amountCents: number }[]>`SELECT price_cents, amount_cents FROM inv_doc_lines WHERE doc_id = ${id} ORDER BY line_no`).map((x) => [
        Number(x.priceCents),
        Number(x.amountCents),
      ]);
    expect(await stored()).toEqual([
      [1800, 1800],
      [2600, 5200],
    ]);
    // 库管只改备注（页面不带单价）：两行各留各的价，不变成第一行的价，也不退回参考价
    const noted = await api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${id}`, { ...draft, note: '只改备注', lines: two });
    expect(noted.status, JSON.stringify(noted.body)).toBe(200);
    expect(await stored()).toEqual([
      [1800, 1800],
      [2600, 5200],
    ]);
    // 多加一行同一样物料：沿用原来最后一行的价
    const more = await api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${id}`, { ...draft, lines: [...two, { materialId: m.id, deliveredMilli: q(12), acceptedMilli: q(12) }] });
    expect(more.status, JSON.stringify(more.body)).toBe(200);
    expect(await stored()).toEqual([
      [1800, 1800],
      [2600, 5200],
      [2600, 2600],
    ]);
    const sub = await api(ctx.app, keeper, 'POST', `/api/inventory/docs/${id}/submit`, {});
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    expect(Number((await ctx.sql<{ amountCents: number }[]>`SELECT amount_cents FROM inv_docs WHERE id = ${id}`)[0]!.amountCents)).toBe(9600);
  });

  // #549：请求里的行原来不带原明细编号，删掉同一样物料中间的一行，后面的行按顺序对上前一行的价
  await step('改单按原明细编号沿用原价（#549）：同一样物料三行删掉中间一行各行价不变；别的单、别的物料的编号不认；不带编号的请求摘要与升级前一样', async () => {
    const m = await material('PX07', 2000);
    const other = await material('PX08', 2000);
    const draft = { docDate: today, docType: 'receipt', supplierId, direct: true, action: 'save' };
    const box = (n: number) => ({ deliveredMilli: q(12 * n), acceptedMilli: q(12 * n) });
    // 看得到单价的人（店主）登记：同一样物料三行，一箱 18、22、26 元，另一样物料一行 30 元
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      ...draft,
      clientKey: randomUUID(),
      lines: [
        { materialId: m.id, ...box(1), priceCents: 1800 },
        { materialId: m.id, ...box(2), priceCents: 2200 },
        { materialId: m.id, ...box(3), priceCents: 2600 },
        { materialId: other.id, ...box(1), priceCents: 3000 },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id = r.body.doc.id as number;
    // 另一张单上一行 99 元：它的明细编号不能拿来给这张单定价
    const foreign = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', { ...draft, clientKey: randomUUID(), lines: [{ materialId: m.id, ...box(1), priceCents: 9900 }] });
    expect(foreign.status, JSON.stringify(foreign.body)).toBe(201);
    const foreignLineId = foreign.body.doc.lines[0].id as number;
    const stored = async () =>
      (await ctx.sql<{ materialId: number; priceCents: number }[]>`SELECT material_id, price_cents FROM inv_doc_lines WHERE doc_id = ${id} ORDER BY line_no`).map((x) => [
        Number(x.materialId),
        Number(x.priceCents),
      ]);
    // 库管打开编辑页拿到的各行明细编号（看不到单价）
    const linesNow = async () => (await api(ctx.app, keeper, 'GET', `/api/inventory/docs/${id}`)).body.lines as { id: number; materialId: number; priceCents: number | null }[];
    const before = await linesNow();
    expect(before.map((l) => l.priceCents)).toEqual([null, null, null, null]);
    // 删掉中间那行（22 元），带着原明细编号保存：第三行照旧 26 元，不对上前一行的 22 元
    const dropped = await api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${id}`, {
      ...draft,
      lines: [
        { materialId: m.id, ...box(1), lineId: before[0]!.id },
        { materialId: m.id, ...box(3), lineId: before[2]!.id },
        { materialId: other.id, ...box(1), lineId: before[3]!.id },
      ],
    });
    expect(dropped.status, JSON.stringify(dropped.body)).toBe(200);
    expect(await stored()).toEqual([
      [m.id, 1800],
      [m.id, 2600],
      [other.id, 3000],
    ]);
    // 保存后明细重写、编号换新；对不上的编号不认，照旧按第几行：
    // 别的单的编号（99 元那行）、另一样物料那行的编号（30 元）都不拿来定价，新加的行沿用这样物料原来最后一行的价
    const after = await linesNow();
    expect(after.map((l) => l.id).some((x) => before.some((b) => b.id === x))).toBe(false);
    const mixed = await api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${id}`, {
      ...draft,
      lines: [
        { materialId: m.id, ...box(1), lineId: foreignLineId },
        { materialId: m.id, ...box(3), lineId: after[2]!.id },
        { materialId: other.id, ...box(1), lineId: after[2]!.id },
        { materialId: m.id, ...box(1) },
      ],
    });
    expect(mixed.status, JSON.stringify(mixed.body)).toBe(200);
    expect(await stored()).toEqual([
      [m.id, 1800],
      [m.id, 2600],
      [other.id, 3000],
      [m.id, 2600],
    ]);
    // 新建的单不带原明细编号：请求摘要与升级前（没有这个字段）一样，升级前「结果待确认」的原请求原样重提照样认得出；带了的另算
    const raw = { ...draft, clientKey: randomUUID(), lines: [{ materialId: m.id, ...box(1) }] };
    const { body, meta } = parseDocRequest(raw);
    const b = body as typeof body & { lines: { lineId?: unknown }[] };
    const pre = { ...b, lines: b.lines.map(({ lineId: _id, ...l }) => l) } as unknown as typeof body;
    expect(docRequestHashes(body, meta)).toEqual(docRequestHashes(pre, meta));
    const withId = parseDocRequest({ ...raw, lines: [{ ...raw.lines[0]!, lineId: 1 }] });
    expect(docRequestHashes(withId.body, withId.meta).requestHash).not.toBe(docRequestHashes(body, meta).requestHash);
  });

  // Codex 安全审查 1875829：库管看不到价格，绕过页面直接在没有采购单的行上带单价，等于自己定了应付与库存成本
  await step('看不到价格的人不能在没有采购单的收货行上带单价：建单、改单都拒；店主照旧能带；原样重提照旧返回原单', async () => {
    const m = await material('PX06', 2000);
    const draft = { docDate: today, docType: 'receipt', supplierId, direct: true, action: 'save' };
    const line = { materialId: m.id, deliveredMilli: q(12), acceptedMilli: q(12) };
    const countDocs = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM inv_doc_lines WHERE material_id = ${m.id}`)[0]!.n);
    const key = randomUUID();
    const forged = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', { ...draft, clientKey: key, lines: [{ ...line, priceCents: 1 }] });
    expect(forged.status, JSON.stringify(forged.body)).toBe(403);
    expect(forged.body.error.code).toBe('RECEIPT_PRICE_NOT_ALLOWED');
    expect(await countDocs()).toBe(0);
    // 不带单价照常（按参考价）
    const ok = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', { ...draft, clientKey: randomUUID(), lines: [line] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const id = ok.body.doc.id;
    const forgedEdit = await api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${id}`, { ...draft, lines: [{ ...line, priceCents: 1 }] });
    expect(forgedEdit.status, JSON.stringify(forgedEdit.body)).toBe(403);
    expect(forgedEdit.body.error.code).toBe('RECEIPT_PRICE_NOT_ALLOWED');
    const price = async () => Number((await ctx.sql<{ priceCents: number }[]>`SELECT price_cents FROM inv_doc_lines WHERE doc_id = ${id}`)[0]!.priceCents);
    expect(await price()).toBe(2000);
    // 看得到价格的人（店主）照旧能定价
    const owner = await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/docs/${id}`, { ...draft, lines: [{ ...line, priceCents: 2600 }] });
    expect(owner.status, JSON.stringify(owner.body)).toBe(200);
    expect(await price()).toBe(2600);
    // 操作编号已经处理过的原样重提（升级前库管带价提交、结果待确认的请求）：先按操作编号查到原单返回，不被这条拦截拒掉——
    // 拒掉的话页面当成没生效，再登一次就重复了。这里用一张带价的单模拟「已经处理过」，库管原样重提拿回的是这张单
    const processed = { ...draft, clientKey: randomUUID(), lines: [{ ...line, priceCents: 1800 }] };
    const first = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', processed);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const replay = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', processed);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.doc.id).toBe(first.body.doc.id);
    expect(replay.body.doc.lines[0].priceCents).toBeNull();
  });
  await step('补货建议：库管看到的单价、金额、合计为空，采购看得到', async () => {
    const m = await material('PX04', 6000);
    await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${m.id}`, {
      code: 'PX04',
      name: '物料PX04',
      inventoryUnit: '瓶',
      purchaseUnit: '箱',
      purchaseFactorMilli: q(12),
      refPriceCents: 6000,
      lowStockMilli: q(24),
      defaultSupplierId: supplierId,
    });
    const find = (d: { groups: { totalCents: number | null; lines: { materialId: number; priceCents: number | null; amountCents: number | null }[] }[] }) => {
      for (const g of d.groups) {
        const l = g.lines.find((x) => x.materialId === m.id);
        if (l) return { g, l };
      }
      throw new Error('补货建议里没有这个物料');
    };
    const k = find((await api(ctx.app, keeper, 'GET', '/api/purchase-suggestions')).body);
    expect(k.l).toMatchObject({ priceCents: null, amountCents: null });
    expect(k.g.totalCents).toBeNull();
    const b = find((await api(ctx.app, buyer, 'GET', '/api/purchase-suggestions')).body);
    expect(b.l.priceCents).toBe(6000);
    expect(b.g.totalCents).toBeGreaterThan(0);
  });
  await step('导出：库管导出的出入库台账没有「参考价」列，下单物料没有单价、金额列；采购的有', async () => {
    const month = today.slice(0, 7);
    const header = async (cookie: string) => {
      const res = await ctx.app.inject({ method: 'GET', url: `/api/inventory/ledger/export?month=${month}`, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      const s = readXlsx(res.rawPayload).sheets[0]!;
      return [...(s.rows.get(2)?.values() ?? [])].map((c) => String(c.value ?? ''));
    };
    expect(await header(keeper)).not.toContain('参考价');
    expect(await header(buyer)).toContain('参考价');
    const csv = async (cookie: string) => {
      const res = await ctx.app.inject({ method: 'GET', url: `/api/purchase-orders/ordered-lines/export.csv?from=${today}&to=${today}`, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      return res.body.split('\n')[0]!;
    };
    const keeperCsv = await csv(keeper);
    expect(keeperCsv).not.toContain('单价');
    expect(keeperCsv).not.toContain('金额');
    expect(keeperCsv).toContain('采购数量');
    expect(await csv(buyer)).toContain('单价（元）');
    // 下单物料的列表接口同样藏
    const list = (await api(ctx.app, keeper, 'GET', `/api/purchase-orders/ordered-lines?from=${today}&to=${today}`)).body;
    expect(list.lines.length).toBeGreaterThan(0);
    expect(list.lines.every((l: { priceCents: number | null }) => l.priceCents === null)).toBe(true);
  });
});

describe('FR-08 单价保密：采购的各个查询都不给库管带金额（Codex 安全审查 a598f96）', () => {
  /** 整份回复里所有以 Cents 结尾的字段都不是数字 */
  const moneyLeaks = (v: unknown, path = ''): string[] => {
    if (Array.isArray(v)) return v.flatMap((x, i) => moneyLeaks(x, `${path}[${i}]`));
    if (v === null || typeof v !== 'object') return [];
    return Object.entries(v).flatMap(([k, x]) => (k.endsWith('Cents') && typeof x === 'number' ? [`${path}.${k}`] : moneyLeaks(x, `${path}.${k}`)));
  };

  it('采购单详情、比价、价格走势、询价、评分：库管读到的金额全为空', async () => {
    const m = await material('PX09', 5000);
    const po = await approvedPo(m.id, 2500);
    // 收一批货，让采购单有已收货金额
    const r = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docDate: today,
      docType: 'receipt',
      supplierId,
      purchaseOrderId: po.id,
      coAcceptorId: buyerId,
      lines: [{ materialId: m.id, poLineId: po.lines[0]!.id, deliveredMilli: q(12), acceptedMilli: q(12) }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const urls = [
      `/api/purchase-orders/${po.id}`,
      '/api/purchase-orders?open=1',
      `/api/purchase-compare?from=${today}&to=${today}`,
      `/api/purchase-price-history?materialId=${m.id}`,
      '/api/purchase-sourcing',
      '/api/purchase-compare/scores',
      '/api/purchase-compare/watch',
      `/api/purchase-baseline?materialId=${m.id}`,
      '/api/purchase-suggestions',
    ];
    for (const url of urls) {
      const res = await api(ctx.app, keeper, 'GET', url);
      if (res.status !== 200) continue;
      expect(moneyLeaks(res.body), url).toEqual([]);
    }
    // 采购看得到
    expect((await api(ctx.app, buyer, 'GET', `/api/purchase-orders/${po.id}`)).body.receivedCents).toBeGreaterThan(0);
    // 评分导出带金额：库管不能导
    expect((await ctx.app.inject({ method: 'GET', url: '/api/purchase-compare/scores/export', headers: { cookie: keeper } })).statusCode).toBe(403);
  });
});

describe('FR-04 物料批量导入', () => {
  const header = '编码,名称,分类,规格,库存单位,小数位,采购单位,换算,参考价（元）,默认供应商编码,低库存提醒,条形码,库位,管效期,保质期天数,备注';
  const file = (rows: string[]) => ({ fileName: 'materials.csv', csv: [header, ...rows].join('\n'), encoding: 'UTF-8' });

  it('旧表同名单位不能写入不同换算，按表更新用原来未填的值一起核对，其他有效行照写', async () => {
    await material('UF01');
    const body = {
      ...file(['UF01,不应该改名,,,瓶,0,瓶,,,,,,,,,', 'UF02,不应该新增,,,瓶,0,瓶,12,,,,,,,,', 'UF03,合成手套,,,双,0,箱,25,,,,,,,,']),
      mode: 'update',
    };
    const pv = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', body);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    const bad = [2, 3].map((row) => expect.objectContaining({ row, message: expect.stringContaining('采购换算要填 1') }));
    expect(pv.body.failed).toEqual(bad);
    const ap = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...body, clientKey: randomUUID() });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import.failed).toEqual(bad);
    expect(await ctx.sql`SELECT code,name,purchase_unit,purchase_factor_milli::int AS factor FROM materials WHERE code IN ('UF01','UF02','UF03') ORDER BY code`).toEqual([
      { code: 'UF01', name: '物料UF01', purchaseUnit: '箱', factor: 12000 },
      { code: 'UF03', name: '合成手套', purchaseUnit: '箱', factor: 25000 },
    ]);
  });

  it('降低小数位前也核对表中没填的原采购换算、领用换算及低库存提醒', async () => {
    const m = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
      code: 'UF04',
      name: '合成洗衣液',
      inventoryUnit: '升',
      decimals: 2,
      purchaseUnit: '瓶',
      purchaseFactorMilli: 750,
      issueUnit: '杯',
      issueFactorMilli: 250,
      lowStockMilli: 500,
    });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    const pv = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', {
      ...file(['UF04,合成洗衣液,,,升,0,,,,,,,,,,']),
      mode: 'update',
    });
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.failed).toHaveLength(1);
    for (const field of ['采购换算', '领用换算', '低库存提醒']) expect(pv.body.failed[0].message).toContain(field + '的小数位');
  });

  it('模板能下载；没有维护物料档案权限的不能导入', async () => {
    const t = await ctx.app.inject({ method: 'GET', url: '/api/inventory/material-imports/template', headers: { cookie: ctx.owner } });
    expect(t.statusCode).toBe(200);
    // 店主 2026-12-26 起模板是门店《SKU 录入》表的样式：第 3 行是表头（tests/material-sku-rules.test.ts）
    const s = readXlsx(t.rawPayload).sheets[0]!;
    const head = [...(s.rows.get(3)?.values() ?? [])].map((c) => String(c.value ?? ''));
    expect(head).toEqual(expect.arrayContaining(['SKU编码', '商品名称', '规格型号', '建档大类', '建档小类', '库存单位', '采购单位', '采购换算', '领用单位', '领用换算']));
    expect((await api(ctx.app, keeper, 'POST', '/api/inventory/material-imports/preview', file(['IM01,物料,,,瓶,,,,,,,,,,,']))).status).toBe(403);
  });

  test('预览逐行校验、空结果和缺列', async ({ step }) => {
    await step('预览逐行校验；写入建能建的，编码已存在的跳过、有问题的不建，写明行号与原因；同一个文件只写一次', async () => {
      await material('IM00');
      const rows = [
        'IM01,洗发水,洗浴用品,5L/桶,桶,0,箱,4,180,S001,2,6901234567890,A-01,否,,导入的', // 第 2 行：能建
        'IM00,已经有了,,,瓶,,,,,,,,,,,', // 第 3 行：编码已存在 → 跳过
        'IM02,,,,瓶,,,,,,,,,,,', // 第 4 行：名称为空
        'IM03,鲜牛奶,餐饮,1L,升,1,箱,12,96,,6,,B-02,是,7,', // 第 5 行：能建
        'IM04,坏供应商,,,瓶,,,,,S999,,,,,,', // 第 6 行：供应商不存在
        'IM05,重复条码,,,瓶,,,,,,,6901234567890,,,,', // 第 7 行：条形码与第 2 行重复
        'IM01,重复编码,,,瓶,,,,,,,,,,,', // 第 8 行：编码与第 2 行重复
        'IM06,小数位,,,瓶,5,,,,,,,,,,', // 第 9 行：小数位不对
        'IM07,管效期乱写,,,瓶,,,,,,,,,也许,,', // 第 10 行
      ];
      const pv = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', file(rows));
      expect(pv.status, JSON.stringify(pv.body)).toBe(200);
      expect(pv.body.rowCount).toBe(9);
      expect(pv.body.ready.map((r: { code: string }) => r.code)).toEqual(['IM01', 'IM03']);
      expect(pv.body.skipped).toEqual([expect.objectContaining({ row: 3, code: 'IM00' })]);
      const failed = Object.fromEntries(pv.body.failed.map((f: { row: number; message: string }) => [f.row, f.message]));
      expect(Object.keys(failed).map(Number)).toEqual([4, 6, 7, 8, 9, 10]);
      expect(failed[4]).toContain('名称');
      expect(failed[6]).toContain('S999');
      expect(failed[7]).toContain('第 2 行重复');
      expect(failed[8]).toContain('第 2 行重复');
      expect(failed[9]).toContain('小数位');
      expect(failed[10]).toContain('管效期');

      const key = randomUUID();
      const ap = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...file(rows), clientKey: key });
      expect(ap.status, JSON.stringify(ap.body)).toBe(201);
      expect(ap.body.replayed).toBe(false);
      expect(ap.body.import).toMatchObject({ createdCount: 2, rowCount: 9 });
      expect(ap.body.import.skipped).toHaveLength(1);
      expect(ap.body.import.failed.map((f: { row: number }) => f.row)).toEqual([4, 6, 7, 8, 9, 10]);
      const importId = ap.body.import.id;
      const made = await ctx.sql<
        {
          code: string;
          purchaseFactorMilli: number;
          refPriceCents: number;
          defaultSupplierId: number | null;
          decimals: number;
          expiryTracked: boolean;
          shelfLifeDays: number | null;
          barcode: string | null;
          location: string;
          importId: number;
        }[]
      >`
      SELECT code, purchase_factor_milli, ref_price_cents, default_supplier_id, decimals, expiry_tracked, shelf_life_days, barcode, location, import_id
      FROM materials WHERE code IN ('IM01', 'IM03') ORDER BY code`;
      expect(
        made.map((m) => ({
          ...m,
          purchaseFactorMilli: Number(m.purchaseFactorMilli),
          refPriceCents: Number(m.refPriceCents),
          defaultSupplierId: m.defaultSupplierId && Number(m.defaultSupplierId),
          importId: Number(m.importId),
        })),
      ).toEqual([
        {
          code: 'IM01',
          purchaseFactorMilli: q(4),
          refPriceCents: 18000,
          defaultSupplierId: supplierId,
          decimals: 0,
          expiryTracked: false,
          shelfLifeDays: null,
          barcode: '6901234567890',
          location: 'A-01',
          importId,
        },
        { code: 'IM03', purchaseFactorMilli: q(12), refPriceCents: 9600, defaultSupplierId: null, decimals: 1, expiryTracked: true, shelfLifeDays: 7, barcode: null, location: 'B-02', importId },
      ]);
      // 已存在的那一样没被改
      const [kept] = await ctx.sql<{ name: string }[]>`SELECT name FROM materials WHERE code = 'IM00'`;
      expect(kept!.name).toBe('物料IM00');

      // 原样重提：原来那次的结果；换个编号再交同一个文件：认出来是同一个文件，不再建
      const again = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...file(rows), clientKey: key });
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ replayed: true, import: { id: importId } });
      const other = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...file(rows), clientKey: randomUUID() });
      expect(other.status).toBe(200);
      expect(other.body).toMatchObject({ replayed: true, import: { id: importId } });
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', file(rows))).body.duplicateOf.id).toBe(importId);
      // 同一个编号换了内容：拒绝
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...file([rows[0]!]), clientKey: key })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');

      // 导入记录里留着跳过与失败的行
      const hist = (await api(ctx.app, ctx.owner, 'GET', '/api/inventory/material-imports')).body;
      expect(hist[0]).toMatchObject({ id: importId, createdCount: 2, fileName: 'materials.csv' });
      expect(hist[0].failed).toHaveLength(6);
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/inventory/material-imports/${importId}`)).body.skipped[0].row).toBe(3);
    });
    await step('没有能建的：整份拒绝，不留导入记录', async () => {
      const before = await ctx.sql`SELECT id FROM erp_imports WHERE kind = 'materials'`;
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports', { ...file(['IM00,已经有了,,,瓶,,,,,,,,,,,', 'IM09,,,,瓶,,,,,,,,,,,']), clientKey: randomUUID() });
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('IMPORT_NOTHING');
      expect(await ctx.sql`SELECT id FROM erp_imports WHERE kind = 'materials'`).toHaveLength(before.length);
    });
    await step('表头缺必填列：说清楚缺哪一列', async () => {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', { fileName: 'x.csv', csv: '编码,名称\nA1,甲', encoding: 'UTF-8' });
      expect(r.status).toBe(422);
      expect(r.body.error.message).toContain('库存单位');
    });
  });
});
