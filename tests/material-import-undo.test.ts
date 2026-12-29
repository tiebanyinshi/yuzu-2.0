// 「SKU 物料信息导入」的全部覆盖能退回（店主 2026-12-27「这里的全部覆盖太危险了，能不能加一个退回上一个版本或回撤的功能」，
// docs/ERP_V11.md 第 4.8 节，ES85–ES91，迁移 1162）：
//   · 退完和导入以前一模一样：停用的启用、改过的改回（含编码与旧编码）、那次新建的停用、一并提交的报价退回草稿；
//   · 导入以后又有人改过的、已经用上了的、原来的编码条形码给了别人的不动，列出来写明为什么；
//   · 只能退最近一次没退过的，退完能退前一次；以前没留底的退不了；同一编号重提、两个人同时退、看过以后又变了都不会退错

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { shiftDate } from '../src/shared/labels';
import type { MaterialImportResult, MaterialImportRevertPreview } from '../src/shared/inventory';
import { todayIn } from '../src/server/modules/inventory/common';
import { api, errCode, holdLock, ok, runRollback, setup, waitForLockWaiters, type TestContext } from './helpers';
import { test } from './steps';
import { addItem } from './desk-kit';

let ctx: TestContext;
let today: string;
let supplier: { id: number; code: string };

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  const [s] = await ctx.sql<{ id: number; code: string }[]>`INSERT INTO suppliers (code, name, admission) VALUES ('UNDO-S1', '退回用的供应商', 'approved') RETURNING id, code`;
  supplier = { id: Number(s!.id), code: s!.code };
});
afterAll(async () => ctx?.close());

const IMPORTS = '/api/inventory/material-imports';
const HEAD = '编码,原编码,名称,规格,库存单位,采购单位,换算,参考价（元）,条形码,备注';
const post = (url: string, body: unknown) => api(ctx.app, ctx.owner, 'POST', url, body);
const get = (url: string) => api(ctx.app, ctx.owner, 'GET', url);

async function material(code: string, name: string, extra: Record<string, unknown> = {}): Promise<number> {
  const r = await ok(post('/api/inventory/materials', { code, name, inventoryUnit: '包', purchaseUnit: '包', purchaseFactorMilli: 1000, ...extra }), 201);
  return r.id;
}
/** 全部物料现在的资料（除了改动时间），按编号对照 */
const dump = async () => {
  const rows = await ctx.sql<{ id: number; row: Record<string, unknown> }[]>`SELECT id, to_jsonb(m) - 'updated_at' AS row FROM materials m ORDER BY id`;
  return new Map(rows.map((r) => [Number(r.id), r.row]));
};
let seq = 0;
async function replace(rows: string[], extra: Record<string, unknown> = {}, head = HEAD): Promise<MaterialImportResult> {
  const r = await ok(
    post(IMPORTS, { fileName: `覆盖${++seq}.csv`, csv: [head, ...rows].join('\n'), encoding: 'UTF-8', mode: 'replace', confirmReplace: true, clientKey: randomUUID(), ...extra }),
    201,
  );
  return r.import;
}
const look = (id: number) => ok<MaterialImportRevertPreview>(get(`${IMPORTS}/${id}/revert`));
const undo = (id: number, digest: string, clientKey: string = randomUUID()) => post(`${IMPORTS}/${id}/revert`, { clientKey, digest });
const one = async (id: number) => (await dump()).get(id)!;

test('退回全部覆盖', async ({ step }) => {
  const ids: Record<string, number> = {};
  let before = new Map<number, Record<string, unknown>>();
  let first: MaterialImportResult;

  await step('退完和导入以前一模一样；那次新建的停用；报价退回草稿；同一编号重提拿回原来的结果，换了内容的拒绝', async () => {
    ids.same = await material('UN01', '没变的毛巾', { refPriceCents: 500 });
    ids.edit = await material('UN02', '要被改的牙刷', { refPriceCents: 300, specification: '软毛', barcode: '690000000001', note: '原来的备注', purchaseUnit: '箱', purchaseFactorMilli: 12000 });
    ids.rename = await material('UN03', '要换编码的浴巾');
    ids.gone = await material('UN04', '表里没有的拖鞋');
    ids.off = await material('UN05', '本来就停用的杯子');
    ids.goneOff = await material('UN06', '本来就停用、表里也没有的');
    await ctx.sql`UPDATE materials SET active = false WHERE id IN (${ids.off}, ${ids.goneOff})`;
    before = await dump();
    const head = `${HEAD},供应商编码,未税单价（元）,价格有效期至`;
    first = await replace(
      [
        'UN01,,没变的毛巾,,包,包,1,5,,,,,',
        'UN02,,改坏了的牙刷,硬毛,支,盒,10,99,690000000002,表里的备注,,,',
        'UN93,UN03,换了编码的浴巾,,包,包,1,,,,,,',
        'UN05,,又启用的杯子,,包,包,1,,,,,,',
        `UN90,,新建的漱口水,,瓶,瓶,1,8,,,${supplier.code},6,${shiftDate(today, 90)}`,
      ],
      { submitQuotes: true },
      head,
    );
    expect(first).toMatchObject({ createdCount: 1, updatedCount: 4, renamedCount: 1, deactivatedCount: 1, quoteCount: 1, canRevert: true, revertBlocked: null, revert: null });
    expect(await one(ids.edit)).toMatchObject({ name: '改坏了的牙刷', inventory_unit: '支', ref_price_cents: 9900, barcode: '690000000002' });
    expect(await one(ids.rename)).toMatchObject({ code: 'UN93', former_codes: ['UN03'] });
    // 照原样又写了一遍的不留底
    const [snap] = await ctx.sql<{ n: number; off: number[] }[]>`SELECT jsonb_array_length(before_rows) AS n, deactivated_ids AS off FROM material_import_snapshots WHERE import_id = ${first.id}`;
    expect([snap!.n, snap!.off.map(Number)]).toEqual([3, [ids.gone]]);

    const pv = await look(first.id);
    expect(pv.enable).toEqual([{ code: 'UN04', name: '表里没有的拖鞋' }]);
    expect(pv.restore.map((r) => [r.code, r.toCode, r.toName, r.fields])).toEqual([
      ['UN02', null, '要被改的牙刷', ['名称', '规格', '库存单位', '采购单位', '采购换算', '参考价', '条形码', '备注']],
      ['UN93', 'UN03', '要换编码的浴巾', ['编码', '名称']],
      ['UN05', null, '本来就停用的杯子', ['名称']],
    ]);
    expect(pv.deactivate.map((m) => m.code).sort()).toEqual(['UN05', 'UN90']);
    expect(pv).toMatchObject({ quotesToDraft: 1, quotesKept: 0, kept: [] });

    const key = randomUUID();
    const done = await undo(first.id, pv.digest, key);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.import).toMatchObject({ id: first.id, canRevert: false, revertBlocked: null, revert: { enabled: 1, restored: 3, deactivated: 2, quotesToDraft: 1, keptCount: 0 } });
    const after = await dump();
    for (const [id, row] of before) expect(after.get(id)).toEqual(row);
    const [made] = [...after].filter(([id]) => !before.has(id));
    ids.made = made![0];
    expect(made![1]).toMatchObject({ code: 'UN90', name: '新建的漱口水', active: false });
    expect(await ctx.sql`SELECT status, submitted_by, note FROM mall_skus WHERE material_id = ${ids.made}`).toEqual([{ status: 'draft', submittedBy: null, note: '建它的那次导入已退回' }]);
    // 参考价改回去的，价格流水上写明是谁
    const [log] = await ctx.sql<{ newRefCents: number; changedBy: number }[]>`SELECT new_ref_cents, changed_by FROM material_price_changes WHERE material_id = ${ids.edit} ORDER BY id DESC LIMIT 1`;
    expect(log).toEqual({ newRefCents: 300, changedBy: ctx.ownerId });
    expect(await ctx.sql`SELECT detail->>'op' AS op, detail->>'restored' AS n FROM audit_logs WHERE action = 'erp_import' AND target_id = ${String(first.id)} ORDER BY id DESC LIMIT 1`).toEqual([
      { op: 'revert', n: '3' },
    ]);

    // 原样重提拿回原来的结果，不再退一次；换了内容的、换个编号再退的都拒绝
    const again = await undo(first.id, pv.digest, key);
    expect([again.status, again.body.replayed]).toEqual([200, true]);
    expect(errCode(await undo(first.id, 'f'.repeat(64), key))).toBe('IDEMPOTENCY_CONFLICT');
    expect(errCode(await undo(first.id, pv.digest))).toBe('REVERT_DONE');
    expect(await ok(get(`/api/erp/ops/${key}?type=erp_import`))).toMatchObject({ found: true, refId: first.id });
    expect(await dump()).toEqual(after);
  });

  await step('退回以后改好表再导：编码照旧能换成表里的，上次新建的重新启用', async () => {
    const r = await replace(['UN01,,没变的毛巾,,包,包,1,5,,', 'UN93,UN03,要换编码的浴巾,,包,包,1,,,', 'UN90,,新建的漱口水,,瓶,瓶,1,8,,']);
    expect(r).toMatchObject({ createdCount: 0, updatedCount: 3, renamedCount: 1 });
    expect(await one(ids.rename!)).toMatchObject({ code: 'UN93', former_codes: ['UN03'], active: true });
    expect(await one(ids.made!)).toMatchObject({ active: true });
    const pv = await look(r.id);
    expect((await undo(r.id, pv.digest)).status).toBe(201);
    expect(await one(ids.rename!)).toMatchObject({ code: 'UN03', former_codes: [] });
    expect(await one(ids.made!)).toMatchObject({ active: false });
  });

  await step('导入以后又改过的那几项不动、别的照退；已经用上的不停用；改不回单位的写明为什么', async () => {
    ids.unit = await material('UN11', '单位被改的', { refPriceCents: 100 });
    ids.price = await material('UN12', '又改过价的', { refPriceCents: 100 });
    ids.taken = await material('UN13', '编码给了别人的', { barcode: '690000000013' });
    ids.back = await material('UN14', '停用后又启用的');
    ids.wasOff = await material('UN15', '停用的又用上了');
    await ctx.sql`UPDATE materials SET active = false WHERE id = ${ids.wasOff}`;
    const imp = await replace([
      'UN01,,没变的毛巾,,包,包,1,5,,',
      'UN11,,改了单位和名字,,支,支,1,2,,',
      'UN12,,改了价和名字,,包,包,1,2,,',
      'UN23,UN13,换了编码条形码,,包,包,1,,690000000023,',
      'UN15,,停用的又用上了,,包,包,1,,,',
      'UN91,,新建又入了库的,,包,包,1,,,',
      'UN92,,新建没用过的,,包,包,1,,,',
    ]);
    const fresh = new Map((await ctx.sql<{ id: number; code: string }[]>`SELECT id, code FROM materials WHERE import_id = ${imp.id}`).map((m) => [m.code, Number(m.id)]));
    // 导入以后：三样入了库；一样又改了价；一样原来的编码、条形码给了别人；一样自己又启用了
    await ok(
      post('/api/inventory/docs', {
        clientKey: randomUUID(),
        docDate: today,
        docType: 'opening',
        approveNow: true,
        lines: [ids.unit, ids.wasOff, fresh.get('UN91')].map((materialId) => ({ materialId, qtyMilli: 2000 })),
      }),
      201,
    );
    await ctx.sql`UPDATE materials SET ref_price_cents = 777 WHERE id = ${ids.price}`;
    await ctx.sql`UPDATE materials SET former_codes = '{}' WHERE id = ${ids.taken}`;
    const thief = await material('UN13', '后来的新物品', { barcode: '690000000013' });
    await ctx.sql`UPDATE materials SET former_codes = '{UN13}' WHERE id = ${ids.taken}`;
    await ctx.sql`UPDATE materials SET active = true WHERE id = ${ids.back}`;

    const pv = await look(imp.id);
    expect(pv.enable.map((m) => m.code)).not.toContain('UN14');
    expect(Object.fromEntries(pv.restore.map((r) => [r.code, r.fields]))).toEqual({ UN11: ['名称'], UN12: ['名称'], UN23: ['名称'] });
    expect(pv.deactivate.map((m) => m.code)).toEqual(['UN92']);
    const why = pv.kept.map((k) => `${k.code} ${k.reason}`);
    expect(why).toEqual([
      'UN11 已经有出入库，库存单位改不回「包」，库存单位、采购单位、参考价都不改回',
      'UN12 导入以后又改过参考价，参考价不改回',
      'UN15 已经有出入库，不停用',
      'UN91 已经有出入库，不停用',
      'UN23 原来的编码 UN13 已经给了「后来的新物品」，编码不改回',
      'UN23 原来的条形码 690000000013 已经给了「后来的新物品」，条形码不改回',
    ]);
    const r = await undo(imp.id, pv.digest);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import.revert).toMatchObject({ restored: 3, deactivated: 1, keptCount: 6 });
    expect(await one(ids.unit)).toMatchObject({ name: '单位被改的', inventory_unit: '支', ref_price_cents: 200, active: true });
    expect(await one(ids.price)).toMatchObject({ name: '又改过价的', ref_price_cents: 777 });
    expect(await one(ids.taken)).toMatchObject({ code: 'UN23', name: '编码给了别人的', former_codes: ['UN13'], barcode: '690000000023' });
    expect(await one(ids.back)).toMatchObject({ active: true });
    expect(await one(ids.wasOff)).toMatchObject({ active: true });
    expect(await one(fresh.get('UN91')!)).toMatchObject({ active: true });
    expect(await one(fresh.get('UN92')!)).toMatchObject({ active: false });
    expect(await one(thief)).toMatchObject({ code: 'UN13', active: true });
  });

  await step('有出入库的小数位不减少、参考价照退；申购过的新物品不停用；小类改了名不算改过；并到别的物品的不动', async () => {
    const [cat] = await ctx.sql<{ id: number; major: string; name: string }[]>`SELECT id, major_name AS major, name FROM material_categories WHERE active ORDER BY code LIMIT 1`;
    ids.dec = await material('UN31', '有小数位的', { refPriceCents: 100 });
    ids.merged = await material('UN32', '后来并走的');
    ids.cat = await material('UN33', '归了小类的');
    await ctx.sql`UPDATE materials SET category_id = ${cat!.id}, category = ${`${cat!.major}/${cat!.name}`} WHERE id = ${ids.cat}`;
    await ok(post('/api/inventory/docs', { clientKey: randomUUID(), docDate: today, docType: 'opening', approveNow: true, lines: [{ materialId: ids.dec, qtyMilli: 1000 }] }), 201);
    const imp = await replace(['UN31,有小数位的,包,2,2', 'UN33,归了小类又改名,包,,', 'UN34,新建又申购的,包,,'], {}, '编码,名称,库存单位,小数位,参考价（元）');
    const [fresh] = await ctx.sql<{ id: number }[]>`SELECT id FROM materials WHERE code = 'UN34'`;
    await ctx.sql`UPDATE material_categories SET name = '改了名的小类' WHERE id = ${cat!.id}`;
    await ctx.sql`UPDATE materials SET category = ${`${cat!.major}/改了名的小类`} WHERE id = ${ids.cat}`;
    await ctx.sql`UPDATE materials SET merged_into_id = ${ids.same!} WHERE id = ${ids.merged}`;
    const [dept] = await ctx.sql<{ id: number }[]>`SELECT id FROM departments ORDER BY id LIMIT 1`;
    const [pr] = await ctx.sql<{ id: number }[]>`
      INSERT INTO purchase_requests (doc_no, department_id, requester_id, status, client_key) VALUES ('UNDO-PR1', ${dept!.id}, ${ctx.ownerId}, 'submitted', ${randomUUID()}) RETURNING id`;
    await ctx.sql`INSERT INTO purchase_request_lines (request_id, line_no, material_id, name, purpose, qty_milli, unit) VALUES (${pr!.id}, 1, ${fresh!.id}, '新建又申购的', '试用', 1000, '包')`;
    const pv = await look(imp.id);
    expect(pv.kept.map((k) => `${k.code} ${k.reason}`)).toEqual(['UN32 已经并到别的物品，不能再启用', 'UN31 已经有出入库，小数位不能减少，不改回', 'UN34 已经有人申购，不停用']);
    expect(Object.fromEntries(pv.restore.map((r) => [r.code, r.fields]))).toEqual({ UN31: ['参考价'], UN33: ['名称'] });
    expect((await undo(imp.id, pv.digest)).status).toBe(201);
    expect(await one(ids.dec)).toMatchObject({ decimals: 2, ref_price_cents: 100 });
    expect(await one(ids.cat)).toMatchObject({ name: '归了小类的', category: `${cat!.major}/改了名的小类`, category_id: Number(cat!.id) });
    expect(await one(ids.merged)).toMatchObject({ active: false });
  });

  await step('只能从最近一次退起：退完后面那次才能退前一次；看过以后又变了要重新看，什么都没动', async () => {
    ids.chain = await material('UN41', '一层一层退的');
    const start = await dump();
    const a = await replace(['UN41,,第一次改的名,,包,包,1,,,']);
    const mid = await dump();
    const b = await replace(['UN41,,第二次改的名,,包,包,1,,,']);
    const list = await ok<MaterialImportResult[]>(get(IMPORTS));
    expect(list.slice(0, 2).map((h) => [h.id, h.canRevert, h.revertBlocked])).toEqual([
      [b.id, true, null],
      [a.id, false, '后面还有一次导入没退，先退那次'],
    ]);
    expect(errCode(await get(`${IMPORTS}/${a.id}/revert`))).toBe('REVERT_NOT_LATEST');

    const pv = await look(b.id);
    await ctx.sql`UPDATE materials SET name = '有人又改了' WHERE id = ${ids.chain}`;
    const stale = await undo(b.id, pv.digest);
    expect([stale.status, errCode(stale)]).toEqual([409, 'REVERT_CHANGED']);
    expect(await one(ids.chain)).toMatchObject({ name: '有人又改了' });
    await ctx.sql`UPDATE materials SET name = '第二次改的名' WHERE id = ${ids.chain}`;

    expect((await undo(b.id, (await look(b.id)).digest)).status).toBe(201);
    expect(await dump()).toEqual(mid);
    expect((await undo(a.id, (await look(a.id)).digest)).status).toBe(201);
    expect(await dump()).toEqual(start);
  });

  await step('两个人同时退：一个退成、另一个说已经退过；同一编号换了内容同时来，一笔成一笔拒绝', async () => {
    for (const sameKey of [false, true]) {
      const imp = await replace([`UN41,,同时退${sameKey ? '二' : '一'},,包,包,1,,,`]);
      const pv = await look(imp.id);
      const release = await holdLock(ctx.sql, (tx) => tx`SELECT id FROM materials WHERE id = ${ids.chain!} FOR UPDATE`);
      const key = randomUUID();
      const early = undo(imp.id, pv.digest, key);
      await waitForLockWaiters(ctx.sql, 1);
      const late = undo(imp.id, sameKey ? 'e'.repeat(64) : pv.digest, sameKey ? key : randomUUID());
      await waitForLockWaiters(ctx.sql, 2);
      await release();
      const res = await Promise.all([early, late]);
      expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(errCode(res.find((r) => r.status === 409)!)).toBe(sameKey ? 'IDEMPOTENCY_CONFLICT' : 'REVERT_DONE');
      expect(await one(ids.chain!)).toMatchObject({ name: '一层一层退的' });
      expect(await ctx.sql`SELECT 1 FROM material_import_reverts WHERE import_id = ${imp.id}`).toHaveLength(1);
    }
  });

  await step('追加导入、没留底的退不了；确认作废过的编号不能再退；没有维护 SKU 权限的看不了也退不了', async () => {
    const add = await ok(post(IMPORTS, { fileName: '追加.csv', csv: `${HEAD}\nUN51,,追加的,,包,包,1,,,`, encoding: 'UTF-8', mode: 'append', clientKey: randomUUID() }), 201);
    expect(add.import).toMatchObject({ canRevert: false, revertBlocked: null });
    expect(errCode(await get(`${IMPORTS}/${add.import.id}/revert`))).toBe('REVERT_NOT_REPLACE');

    const imp = await replace(['UN41,,作废编号用的,,包,包,1,,,']);
    const pv = await look(imp.id);
    const key = randomUUID();
    await ok(post(`/api/erp/ops/${key}/abandon`, { type: 'erp_import' }));
    expect(errCode(await undo(imp.id, pv.digest, key))).toBe('OP_ABANDONED');
    expect((await api(ctx.app, null, 'GET', `${IMPORTS}/${imp.id}/revert`)).status).toBe(401);
    expect((await undo(imp.id, pv.digest)).status).toBe(201);

    const [old] = await ctx.sql<{ id: number }[]>`
      INSERT INTO erp_imports (kind, file_name, file_sha256, row_count, created_by, result)
      VALUES ('materials_replace', '以前的.csv', repeat('b', 64), 1, ${ctx.ownerId}, '{"mode":"replace","createdCount":0,"skipped":[],"failed":[]}') RETURNING id`;
    expect((await ok(get(`${IMPORTS}/${old!.id}`))).revertBlocked).toContain('没留底');
    expect(errCode(await get(`${IMPORTS}/${old!.id}/revert`))).toBe('REVERT_NO_SNAPSHOT');
  });

  await step('尚未入库但已写进配方的物料，退回和下一次导入都不能把一支改成一包', async () => {
    const id = await material('UN-LINK', '已配方的物料');
    const imp = await replace(['UN-LINK,,已配方的物料,,支,支,1,2,,']);
    expect((await one(id)).inventory_unit).toBe('支');
    const itemId = await addItem(ctx, { name: '配方用料', category: '零售', price: 500 });
    const r = await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/recipes/${itemId}`, { expectedVersion: 0, lines: [{ materialId: id, qtyMilli: 1000 }] });
    expect(r.status).toBe(200);
    const p = await look(imp.id);
    expect(p.kept).toContainEqual(expect.objectContaining({ code: 'UN-LINK', reason: expect.stringContaining('配方') }));
    expect((await undo(imp.id, p.digest)).status).toBe(201);
    expect((await one(id)).inventory_unit).toBe('支');
    await replace(['UN-LINK,,已配方的物料,,包,包,1,3,,']);
    expect((await one(id)).inventory_unit).toBe('支');
  });

  await step('有记录时回滚迁移：两张表去掉，物料、导入记录不动', async () => {
    const mats = await dump();
    await runRollback(ctx.sql, '1163_material_import_undo_validate');
    await runRollback(ctx.sql, '1162_material_import_undo');
    expect(await ctx.sql`SELECT to_regclass('material_import_snapshots') AS a, to_regclass('material_import_reverts') AS b`).toEqual([{ a: null, b: null }]);
    expect(await dump()).toEqual(mats);
  });
});
