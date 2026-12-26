// 后厨完善第二步（8.4.5，店主 2026-12-06，docs/KITCHEN_OVERVIEW.md 第 2.3–2.4 节）：损耗快记（走自动扣料，不开报损单、不走确认）、备菜到期倒计时。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { PrepItem, WasteDay, WasteOptions } from '../src/shared/kitchen-waste';
import { todayIn } from '../src/server/modules/inventory/common';
import { voidDoc } from '../src/server/modules/inventory/docs';
import { processStockUsage } from '../src/server/modules/stock-usage';
import { systemStockActor } from '../src/server/modules/system-staff';
import { api, setup, type TestContext, milli as q, errCode as code } from './helpers';

let ctx: TestContext;
let today: string;
const item: Record<string, number> = {};
const mat: Record<string, number> = {};
let trayId = 0;

const stock = async (materialId: number) => Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM materials WHERE id = ${materialId}`)[0]!.s);
const waste = (body: Record<string, unknown>, cookie = ctx.clerk) => api<WasteDay>(ctx.app, cookie, 'POST', '/api/kitchen/waste', { clientKey: randomUUID(), ...body });
const run = () => processStockUsage({ sql: ctx.sql, config: ctx.config });

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '红烧肉', category: '热菜', price: 3800 });
  expect(r.status).toBe(200);
  item['红烧肉'] = r.body.items.find((i: { name: string }) => i.name === '红烧肉').id;
  for (const [c, name, unit, decimals, ref] of [
    ['W-PORK', '五花肉', '千克', 3, 3000],
    ['W-BERRY', '草莓', '千克', 3, 4000],
  ] as const) {
    const m = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: c, name, inventoryUnit: unit, decimals, purchaseUnit: '箱', purchaseFactorMilli: q(1), refPriceCents: ref });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    mat[name] = m.body.id;
    const o = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docDate: today,
      docType: 'opening',
      approveNow: true,
      lines: [{ materialId: m.body.id, qtyMilli: q(10) }],
    });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
  }
  // 一份红烧肉用 0.3 千克五花肉
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/recipes/${item['红烧肉']}`, { expectedVersion: 0, lines: [{ materialId: mat['五花肉'], qtyMilli: q(0.3) }] })).status).toBe(200);
  const t = await api<{ id: number; name: string }[]>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/trays', { name: '凉拌木耳' });
  trayId = t.body.find((x) => x.name === '凉拌木耳')!.id;
}, 60_000);
afterAll(async () => ctx.close());

test('损耗快记', async ({ step }) => {
  await step('能选的：设了用料的菜、管库存的原料、在用的托盘、仓；自动扣料开着', async () => {
    const o = (await api<WasteOptions>(ctx.app, ctx.clerk, 'GET', '/api/kitchen/waste/options')).body;
    expect(o.items.find((i) => i.id === item['红烧肉'])).toMatchObject({ hasRecipe: true });
    expect(o.materials.map((m) => m.name)).toEqual(expect.arrayContaining(['五花肉', '草莓']));
    expect(o.trays.map((t) => t.name)).toContain('凉拌木耳');
    expect(o.deducting).toBe(true);
    expect(o.warehouses.some((w) => w.id === o.defaultWarehouseId)).toBe(true);
  });
  await step('记菜品：按成本卡折成用料，扣料任务合成耗用单（不进审批）；同一个编号重发只记一条，内容不同拒绝', async () => {
    const key = randomUUID();
    const r = await waste({ clientKey: key, reason: 'leftover', subject: 'item', subjectId: item['红烧肉'], qtyMilli: q(2) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rec = r.body.records[0]!;
    expect(rec).toMatchObject({ reason: 'leftover', subject: 'item', name: '红烧肉', qtyMilli: q(2), unit: '份', deducted: true, voided: null });
    // 前台账号没有「看成本」：不给钱
    expect(rec.costCents).toBeNull();
    expect((await waste({ clientKey: key, reason: 'leftover', subject: 'item', subjectId: item['红烧肉'], qtyMilli: q(2) })).status).toBe(200);
    expect((await ctx.sql`SELECT 1 FROM kitchen_waste WHERE client_key = ${key}`).length).toBe(1);
    const diff = await waste({ clientKey: key, reason: 'spoiled', subject: 'item', subjectId: item['红烧肉'], qtyMilli: q(2) });
    expect(diff.status).toBe(409);
    expect(code(diff)).toBe('IDEMPOTENCY_CONFLICT');

    const before = await stock(mat['五花肉']!);
    const ran = await run();
    expect(ran.docs).toBeGreaterThanOrEqual(1);
    expect(await stock(mat['五花肉']!)).toBe(before - q(0.6));
    const [doc] = await ctx.sql<{ docType: string; status: string; note: string }[]>`
      SELECT d.doc_type, d.status, d.note FROM stock_usage_batches b JOIN inv_docs d ON d.id = b.inv_doc_id WHERE b.kind = 'waste' ORDER BY b.id DESC LIMIT 1`;
    expect(doc).toMatchObject({ docType: 'direct_use', status: 'confirmed' });
    expect(doc!.note).toContain('厨房损耗');

    // 店主看得到成本：0.6 千克 × 30 元
    const mine = (await api<WasteDay>(ctx.app, ctx.owner, 'GET', '/api/kitchen/waste')).body;
    expect(mine.canSeeCost).toBe(true);
    expect(mine.records.find((x) => x.id === rec.id)!.costCents).toBe(1800);
    expect(mine.byReason.find((b) => b.reason === 'leftover')).toMatchObject({ count: 1, costCents: 1800 });
  });
  await step('记原料：按数量扣，小数位要对；托盘只记不扣；份数要是整数', async () => {
    const r = await waste({ reason: 'spoiled', subject: 'material', subjectId: mat['草莓'], qtyMilli: q(1.5) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.records[0]).toMatchObject({ subject: 'material', unit: '千克', deducted: true });
    expect((await waste({ reason: 'spoiled', subject: 'material', subjectId: mat['草莓'], qtyMilli: 1 })).status).toBe(200); // 0.001 千克也行（3 位小数）
    const t = await waste({ reason: 'leftover', subject: 'tray', subjectId: trayId, qtyMilli: q(3) });
    expect(t.status).toBe(200);
    expect(t.body.records[0]).toMatchObject({ subject: 'tray', name: '凉拌木耳', deducted: false });
    expect((await waste({ reason: 'leftover', subject: 'tray', subjectId: trayId, qtyMilli: 1500 })).status).toBe(400);
    const before = await stock(mat['草莓']!);
    await run();
    expect(await stock(mat['草莓']!)).toBe(before - q(1.5) - 1);
  });
  await step('撤销：今天的能撤、要写原因，扣的料冲回；撤过的再撤照旧；记录只追加', async () => {
    const r = await waste({ reason: 'dropped', subject: 'item', subjectId: item['红烧肉'], qtyMilli: q(1) });
    const id = r.body.records[0]!.id;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/waste/${id}/void`, { reason: '' })).status).toBe(400);
    const v = await api<WasteDay>(ctx.app, ctx.clerk, 'POST', `/api/kitchen/waste/${id}/void`, { reason: '点错了' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.records.find((x) => x.id === id)!.voided).toMatchObject({ reason: '点错了' });
    expect(v.body.byReason.find((b) => b.reason === 'dropped')!.count).toBe(0);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/waste/${id}/void`, { reason: '再点一次' })).status).toBe(200);
    // 记了又冲回：净数 0，不出库
    const before = await stock(mat['五花肉']!);
    await run();
    expect(await stock(mat['五花肉']!)).toBe(before);
    const states = await ctx.sql<{ state: string }[]>`SELECT state FROM stock_usage_events WHERE waste_id = ${id}`;
    expect(states.map((s) => s.state)).toEqual(['netted', 'netted']);
    await expect(ctx.sql`UPDATE kitchen_waste SET qty_milli = 5000 WHERE id = ${id}`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM kitchen_waste WHERE id = ${id}`).rejects.toThrow();
    // 不是今天的不能撤
    const old = await waste({ reason: 'spoiled', subject: 'tray', subjectId: trayId, qtyMilli: q(1) });
    const oldId = old.body.records[0]!.id;
    await ctx.sql`ALTER TABLE kitchen_waste DISABLE TRIGGER kitchen_waste_guard`;
    await ctx.sql`UPDATE kitchen_waste SET business_date = business_date - 1 WHERE id = ${oldId}`;
    await ctx.sql`ALTER TABLE kitchen_waste ENABLE TRIGGER kitchen_waste_guard`;
    const past = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/waste/${oldId}/void`, { reason: '点错了' });
    expect(past.status).toBe(409);
    expect(code(past)).toBe('WASTE_PAST_DAY');
  });
  await step('自动扣料关着：只记损耗、不扣库存', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/inventory/usage/rules', { enabled: false })).status).toBe(200);
    const r = await waste({ reason: 'returned', subject: 'item', subjectId: item['红烧肉'], qtyMilli: q(1) });
    expect(r.body.records[0]).toMatchObject({ deducted: false });
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/inventory/usage/rules', { enabled: true })).status).toBe(200);
  });
});

describe('撤销已入账的损耗（8.4.7 验收 P1，#269）', () => {
  const automaticVoidReason = '厨房损耗撤销：这张耗用单整张冲回，没撤销的下一轮重新扣';
  const postedDocId = async (wasteId: number) => {
    const [batch] = await ctx.sql<{ docId: number }[]>`
      SELECT b.inv_doc_id AS doc_id FROM stock_usage_events e JOIN stock_usage_batches b ON b.id = e.batch_id WHERE e.waste_id = ${wasteId} AND e.sign = 1`;
    expect(batch).toBeDefined();
    return batch!.docId;
  };

  test('撤单冲销和中断后补记', async ({ step }) => {
    await step('扣料已合成耗用单以后当天撤销：下一轮原仓补回，原单整张冲销、有反向流水；同一张单里没撤销的照扣；重复撤销、连跑几轮不多补', async () => {
      const before = await stock(mat['草莓']!);
      // 同一轮里两条：一条以后撤销，一条留着
      const a = await waste({ reason: 'spoiled', subject: 'material', subjectId: mat['草莓'], qtyMilli: q(3) });
      const aId = a.body.records[0]!.id;
      const sibling = await waste({ reason: 'dropped', subject: 'material', subjectId: mat['草莓'], qtyMilli: q(2) });
      const siblingId = sibling.body.records[0]!.id;
      await run();
      expect(await stock(mat['草莓']!)).toBe(before - q(5));
      const docId = await postedDocId(aId);

      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/waste/${aId}/void`, { reason: '记错了' })).status).toBe(200);
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/waste/${aId}/void`, { reason: '再点一次' })).status).toBe(200);
      // 撤销以后第一轮：补回撤销的 3，没撤销的 2 照扣
      await run();
      expect(await stock(mat['草莓']!)).toBe(before - q(2));
      const [doc] = await ctx.sql<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${docId}`;
      expect(doc!.status).toBe('voided');
      const back = await ctx.sql<{ qty: number }[]>`SELECT qty_delta_milli AS qty FROM stock_moves WHERE doc_id = ${docId} AND move_type = 'void'`;
      expect(back.reduce((n, m) => n + Number(m.qty), 0)).toBe(q(5));
      const siblingDocId = await postedDocId(siblingId);
      expect(siblingDocId).not.toBe(docId);
      const [siblingDoc] = await ctx.sql<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${siblingDocId}`;
      expect(siblingDoc!.status).toBe('confirmed');
      // 再跑几轮、并发跑：不多补也不多扣
      await Promise.all([run(), run()]);
      await run();
      expect(await stock(mat['草莓']!)).toBe(before - q(2));
      // 撤销的那条（正、负各一行）不再挂着待扣：和同一样物料别的事件按净数一起处理完了
      const states = await ctx.sql<{ state: string }[]>`SELECT state FROM stock_usage_events WHERE waste_id = ${aId} ORDER BY id`;
      expect(states).toHaveLength(2);
      expect(states.every((x) => x.state !== 'pending')).toBe(true);
      expect((await ctx.sql`SELECT 1 FROM stock_usage_events WHERE kind = 'waste' AND state = 'pending'`).length).toBe(0);
    });

    await step('冲销和剩余耗用同一事务提交：第三方耗用看不到临时补回的整批库存', async () => {
      const materialId = mat['五花肉']!;
      const before = await stock(materialId);
      const a = await waste({ reason: 'spoiled', subject: 'material', subjectId: materialId, qtyMilli: q(1) });
      const b = await waste({ reason: 'dropped', subject: 'material', subjectId: materialId, qtyMilli: q(1) });
      const cancelled = a.body.records[0]!.id;
      const retained = b.body.records[0]!.id;
      await run();
      const docId = await postedDocId(cancelled);
      expect(await postedDocId(retained)).toBe(docId);
      expect(await stock(materialId)).toBe(before - q(2));
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/waste/${cancelled}/void`, { reason: '记错了' })).status).toBe(200);

      // 卡住旧批次转为 released：旧实现此刻已经提交整单冲销，新实现仍保有原物料锁。
      await ctx.sql`
      CREATE FUNCTION test_pause_waste_release() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status = 'done' AND NEW.status = 'released' AND OLD.kind = 'waste' THEN
          PERFORM pg_advisory_xact_lock(441010, OLD.inv_doc_id::integer);
        END IF;
        RETURN NEW;
      END $$`;
      await ctx.sql`
      CREATE TRIGGER test_pause_waste_release BEFORE UPDATE ON stock_usage_batches
      FOR EACH ROW EXECUTE FUNCTION test_pause_waste_release()`;
      const gate = await ctx.sql.reserve();
      await gate`SELECT pg_advisory_lock(441010, ${Number(docId)})`;
      const reversing = run();
      let competing: ReturnType<typeof api> | undefined;
      try {
        await expect
          .poll(
            async () => {
              const [row] = await ctx.sql<{ waiting: boolean }[]>`
          SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype = 'advisory'
            AND classid = 441010 AND objid = ${Number(docId)} AND NOT granted) AS waiting`;
              return row!.waiting;
            },
            { timeout: 5000 },
          )
          .toBe(true);
        expect(await stock(materialId)).toBe(before - q(2));
        competing = api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
          clientKey: randomUUID(),
          docDate: today,
          docType: 'direct_use',
          action: 'submit',
          note: '普通耗用',
          lines: [{ materialId, qtyMilli: before }],
        });
        await expect
          .poll(
            async () => {
              const [row] = await ctx.sql<{ waiting: boolean }[]>`
          SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
            AND wait_event_type = 'Lock' AND query ILIKE '%INSERT INTO doc_counters%') AS waiting`;
              return row!.waiting;
            },
            { timeout: 3000 },
          )
          .toBe(true);
      } finally {
        await gate`SELECT pg_advisory_unlock(441010, ${Number(docId)})`;
        gate.release();
        await reversing;
        await ctx.sql`DROP TRIGGER test_pause_waste_release ON stock_usage_batches`;
        await ctx.sql`DROP FUNCTION test_pause_waste_release()`;
      }
      const rejected = await competing!;
      expect(rejected.status, JSON.stringify(rejected.body)).toBe(422);
      expect(code(rejected)).toBe('INSUFFICIENT_STOCK');
      expect(await stock(materialId)).toBe(before - q(1));
      expect(await postedDocId(retained)).not.toBe(docId);
    });

    await step('库存人员手工冲销耗用单以后，自动任务连跑两轮也不会重新扣这笔损耗', async () => {
      const materialId = mat['草莓']!;
      const before = await stock(materialId);
      const recorded = await waste({ reason: 'spoiled', subject: 'material', subjectId: materialId, qtyMilli: q(1) });
      expect(recorded.status).toBe(200);
      const wasteId = recorded.body.records[0]!.id;
      await run();
      expect(await stock(materialId)).toBe(before - q(1));
      const docId = await postedDocId(wasteId);

      // 即使手工填写的原因与系统相同，也不能把人工冲销认成系统中断。
      const manual = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${docId}/void`, { reason: automaticVoidReason });
      expect(manual.status).toBe(200);
      expect(await stock(materialId)).toBe(before);
      const moves = () => ctx.sql`SELECT id, doc_id, qty_delta_milli FROM stock_moves WHERE material_id = ${materialId} ORDER BY id`;
      const afterManual = await moves();

      await run();
      await run();
      expect(await stock(materialId)).toBe(before);
      expect(await moves()).toEqual(afterManual);
      expect(await postedDocId(wasteId)).toBe(docId);
    });

    await step('系统已冲销耗用单但还没放回事件，下一轮能从已提交的账本继续处理', async () => {
      const materialId = mat['草莓']!;
      const before = await stock(materialId);
      const recorded = await waste({ reason: 'dropped', subject: 'material', subjectId: materialId, qtyMilli: q(1) });
      expect(recorded.status).toBe(200);
      const wasteId = recorded.body.records[0]!.id;
      await run();
      const docId = await postedDocId(wasteId);
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/waste/${wasteId}/void`, { reason: '记错了' })).status).toBe(200);

      const deps = { sql: ctx.sql, config: ctx.config } as Parameters<typeof voidDoc>[0];
      await voidDoc(deps, docId, { reason: automaticVoidReason }, await systemStockActor(ctx.sql));
      expect(await stock(materialId)).toBe(before);
      // 只完成前一笔事务，模拟冲销单已写入、放回事件尚未执行。
      expect(await run()).toMatchObject({ docs: 0, released: 1 });
      expect(await run()).toMatchObject({ docs: 0, released: 0 });
      expect(await stock(materialId)).toBe(before);
      const states = await ctx.sql<{ state: string }[]>`SELECT state FROM stock_usage_events WHERE waste_id = ${wasteId} ORDER BY id`;
      expect(states.map((row) => row.state)).toEqual(['netted', 'netted']);
    });

    // 重点观察：升级前整单冲销后中断的旧厨房损耗批次恢复少扣；到期 2027-03-09；来源 Issue #332 legacy-kitchen-waste-batch-recovery-underconsumption
    await step('旧版本冲销后中断（同批两条撤一条、另一批也撤了）：下一轮按净数补扣没撤销的，连跑不多扣也不少扣', async () => {
      const materialId = mat['草莓']!;
      const before = await stock(materialId);
      const id = (r: Awaited<ReturnType<typeof waste>>) => r.body.records[0]!.id;
      // 第一批：撤销的 0.8 与留着的 0.2；第二批：0.1，之后也撤销
      const undone = id(await waste({ reason: 'spoiled', subject: 'material', subjectId: materialId, qtyMilli: q(0.8) }));
      const kept = id(await waste({ reason: 'dropped', subject: 'material', subjectId: materialId, qtyMilli: q(0.2) }));
      await run();
      const other = id(await waste({ reason: 'dropped', subject: 'material', subjectId: materialId, qtyMilli: q(0.1) }));
      await run();
      expect(await stock(materialId)).toBe(before - q(1.1));
      const docId = await postedDocId(undone);
      expect(await postedDocId(kept)).toBe(docId);
      const otherDocId = await postedDocId(other);
      expect(otherDocId).not.toBe(docId);
      for (const w of [undone, other]) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/waste/${w}/void`, { reason: '记错了' })).status).toBe(200);

      // 8.4.10–8.4.15 的做法：先整张冲销第一张单（单独提交），放回事件之前断了
      const deps = { sql: ctx.sql, config: ctx.config } as Parameters<typeof voidDoc>[0];
      await voidDoc(deps, docId, { reason: automaticVoidReason }, await systemStockActor(ctx.sql));
      expect(await stock(materialId)).toBe(before - q(0.1));

      await run();
      // 第一批留着的 0.2 补扣；第二批整张冲销、补回 0.1
      expect(await stock(materialId)).toBe(before - q(0.2));
      await Promise.all([run(), run()]);
      await run();
      expect(await stock(materialId)).toBe(before - q(0.2));
      expect((await ctx.sql`SELECT 1 FROM stock_usage_events WHERE material_id = ${materialId} AND state = 'pending'`).length).toBe(0);
    });
  });

  // #332 的旧版合成场景还有同一仓、同一种料的另一笔损耗。按原批次核对，不能只看最后没有待扣事件。
  async function interrupted(label: string) {
    const post = (url: string, body: unknown) => api(ctx.app, ctx.owner, 'POST', '/api/inventory/' + url, body);
    const department = '恢复用仓' + label;
    expect((await post('departments', { name: department })).status).toBe(200);
    const [row] = await ctx.sql<{ id: number }[]>`SELECT w.id FROM warehouses w JOIN departments d ON d.id = w.department_id WHERE d.name = ${department} AND w.store_id = 1`;
    const warehouseId = row!.id;
    const materialId = mat['草莓']!;
    const opening = await post('docs', { clientKey: randomUUID(), docDate: today, docType: 'opening', approveNow: true, warehouseId, lines: [{ materialId, qtyMilli: q(10) }] });
    expect(opening.status, JSON.stringify(opening.body)).toBe(201);
    const loss = async (kg: number) => {
      const r = await waste({ reason: 'spoiled', subject: 'material', subjectId: materialId, qtyMilli: q(kg), warehouseId }, ctx.owner);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.records[0]!.id;
    };
    const balance = async () => (await ctx.sql`SELECT stock_milli FROM warehouse_stock WHERE warehouse_id = ${warehouseId} AND material_id = ${materialId}`)[0]!.stockMilli;
    const moves = async () => (await ctx.sql`SELECT qty_delta_milli FROM stock_moves WHERE warehouse_id = ${warehouseId} AND material_id = ${materialId} ORDER BY id`).map((m) => m.qtyDeltaMilli);
    const cancel = async (id: number) => expect((await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/waste/${id}/void`, { reason: '撤销误记' })).status).toBe(200);
    const undone = await loss(3);
    const kept = await loss(2);
    await run();
    const docId = await postedDocId(kept);
    expect(await postedDocId(undone)).toBe(docId);
    expect(await balance()).toBe(q(5));
    const interrupt = async () => {
      await cancel(undone);
      await voidDoc({ sql: ctx.sql, config: ctx.config } as Parameters<typeof voidDoc>[0], docId, { reason: automaticVoidReason }, await systemStockActor(ctx.sql));
      expect(await balance()).toBe(q(10));
    };
    return { loss, balance, moves, cancel, interrupt, docId, undone, kept, warehouseId };
  }

  it('旧版整张冲销后中断，另一笔 30 千克受阻也只补回撤销的 3 千克，保留同批 2 千克', async () => {
    const f = await interrupted('甲');
    const blocked = await f.loss(30);
    expect(await run()).toMatchObject({ blocked: 1 });
    await f.interrupt();
    await Promise.all([run(), run()]);
    expect(await f.balance()).toBe(q(8));
    expect(await f.moves()).toEqual([q(10), -q(5), q(5), -q(2)]);
    const replacement = await postedDocId(f.kept);
    expect(replacement).not.toBe(f.docId);
    expect((await ctx.sql`SELECT status, warehouse_id FROM inv_docs WHERE id=${replacement}`)[0]).toMatchObject({ status: 'confirmed', warehouseId: f.warehouseId });
    expect((await ctx.sql`SELECT state, batch_id, blocked_at IS NOT NULL AS blocked FROM stock_usage_events WHERE waste_id=${blocked}`)[0]).toMatchObject({
      state: 'pending',
      batchId: null,
      blocked: true,
    });
    await run();
    expect(await f.balance()).toBe(q(8));
    await f.cancel(blocked);
    await run();
    expect(await f.moves()).toEqual([q(10), -q(5), q(5), -q(2)]);
    await f.cancel(f.kept);
    await run();
    expect(await f.balance()).toBe(q(10));
  });

  it.each(['旧版已冲销', '本轮冲销'])('%s，提交前失败时其他批次仍扣足，重试只补记一次', async (scenario) => {
    const legacy = scenario === '旧版已冲销';
    const f = await interrupted(legacy ? '乙' : '丙');
    if (legacy) await f.interrupt();
    else await f.cancel(f.undone);
    const fresh = await f.loss(3);
    await ctx.sql`CREATE FUNCTION test_stop_recovery() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'test_stop_recovery'; END $$`;
    await ctx.sql`CREATE TRIGGER test_stop_recovery BEFORE UPDATE ON stock_usage_batches
      FOR EACH ROW WHEN (OLD.status = 'done' AND NEW.status = 'released') EXECUTE FUNCTION test_stop_recovery()`;
    try {
      await run();
      expect(await postedDocId(f.kept)).toBe(f.docId);
      expect(await postedDocId(fresh)).not.toBe(f.docId);
      expect(await f.moves()).toEqual((legacy ? [10, -5, 5, -3] : [10, -5, -3]).map(q));
      expect((await ctx.sql`SELECT state FROM stock_usage_events WHERE waste_id=${f.undone} AND sign=-1`)[0]?.state).toBe('pending');
    } finally {
      await ctx.sql`DROP TRIGGER test_stop_recovery ON stock_usage_batches`;
      await ctx.sql`DROP FUNCTION test_stop_recovery()`;
    }
    await run();
    await run();
    expect(await f.balance()).toBe(q(5));
    expect(await f.moves()).toEqual((legacy ? [10, -5, 5, -3, -2] : [10, -5, -3, 5, -2]).map(q));
  });
});

test('备菜到期', async ({ step }) => {
  type Admin = PrepItem[];
  await step('后台一键加常用的（重发不多加），改能放多久；前台账号不能改', async () => {
    const a = await api<Admin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/prep-items/presets');
    expect(a.status).toBe(200);
    const n = a.body.length;
    expect(a.body.find((p) => p.name === '切好的西瓜')).toMatchObject({ shelfMinutes: 120, active: true });
    expect((await api<Admin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/prep-items/presets')).body.length).toBe(n);
    const melon = a.body.find((p) => p.name === '切好的西瓜')!;
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/prep-items', { name: '切好的西瓜', shelfMinutes: 60 })).status).toBe(409);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/dining/prep-items', { name: '橙片', shelfMinutes: 60 })).status).toBe(403);
    const put = await api<Admin>(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/prep-items/${melon.id}`, { name: '切好的西瓜', shelfMinutes: 90, sortOrder: 0, active: true });
    expect(put.body.find((p) => p.id === melon.id)!.shelfMinutes).toBe(90);
  });
  await step('做一批（重发只记一批）、用完；倒掉记一条损耗（到点了是过期）；别人记过的再点说清楚', async () => {
    const list = (await api<PrepItem[]>(ctx.app, ctx.clerk, 'GET', '/api/kitchen/prep')).body;
    const melon = list.find((p) => p.name === '切好的西瓜')!;
    const key = randomUUID();
    const made = await api<PrepItem[]>(ctx.app, ctx.clerk, 'POST', `/api/kitchen/prep/${melon.id}/batches`, { clientKey: key });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/prep/${melon.id}/batches`, { clientKey: key })).status).toBe(200);
    const open = made.body.find((p) => p.id === melon.id)!.open;
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ shelfMinutes: 90 });

    // 用完
    const usedKey = randomUUID();
    const used = await api<PrepItem[]>(ctx.app, ctx.clerk, 'POST', `/api/kitchen/prep/batches/${open[0]!.id}/close`, { clientKey: usedKey, kind: 'used' });
    expect(used.status).toBe(200);
    expect(used.body.find((p) => p.id === melon.id)!.open).toHaveLength(0);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/prep/batches/${open[0]!.id}/close`, { clientKey: usedKey, kind: 'used' })).status).toBe(200);
    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/prep/batches/${open[0]!.id}/close`, { clientKey: randomUUID(), kind: 'discarded' });
    expect(again.status).toBe(409);
    expect(code(again)).toBe('PREP_CLOSED');

    // 再做一批，放到过期以后倒掉：记一条「过期」损耗，不扣库存
    const second = await api<PrepItem[]>(ctx.app, ctx.clerk, 'POST', `/api/kitchen/prep/${melon.id}/batches`, { clientKey: randomUUID() });
    const batch = second.body.find((p) => p.id === melon.id)!.open[0]!;
    await ctx.sql`ALTER TABLE prep_batches DISABLE TRIGGER prep_batches_guard`;
    await ctx.sql`UPDATE prep_batches SET made_at = now() - interval '2 hours' WHERE id = ${batch.id}`;
    await ctx.sql`ALTER TABLE prep_batches ENABLE TRIGGER prep_batches_guard`;
    const tossed = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/prep/batches/${batch.id}/close`, { clientKey: randomUUID(), kind: 'discarded' });
    expect(tossed.status, JSON.stringify(tossed.body)).toBe(200);
    const day = (await api<WasteDay>(ctx.app, ctx.clerk, 'GET', '/api/kitchen/waste')).body;
    expect(day.records[0]).toMatchObject({ reason: 'expired', subject: 'prep', name: '切好的西瓜', unit: '批', deducted: false });
    // 只追加
    await expect(ctx.sql`UPDATE prep_batches SET closed_kind = 'used' WHERE id = ${batch.id}`).rejects.toThrow();

    // 停用的不能再做
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/prep-items/${melon.id}`, { name: '切好的西瓜', shelfMinutes: 90, sortOrder: 0, active: false })).status).toBe(200);
    const off = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/prep/${melon.id}/batches`, { clientKey: randomUUID() });
    expect(off.status).toBe(409);
    expect(code(off)).toBe('PREP_INACTIVE');
  });
});
