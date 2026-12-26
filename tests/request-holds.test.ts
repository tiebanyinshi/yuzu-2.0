// 申购先提交先留货（店主 2026-12-25 DA6，docs/DEPT_ASSETS.md 第 7 节，迁移 1117）：
//   · 两个部门同时提交：先拿到锁的先留，合起来不超过总仓结存；不够的等着，有货了先补给先提交的；
//   · 撤回、终止放出来先补给后面排队的；发货从自己的留货里扣；冲销领料单按原来的排队号重新留；
//   · 库管自己开领料单会用掉别人留的货：拦下，写了原因才放行，被调的收到通知；
//   · 自动扣料、报损不能被留货挡住：照扣，从最后提交的往前减；留货出错也不影响扣料；
//   · 按箱申请的整箱留；调给别的部门、没领提醒、放掉、重新排队；操作编号原样重提不多做。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DispatchBoard } from '../src/shared/dispatch';
import type { OpenRequestLine, PurchaseRequest } from '../src/shared/requests';
import type { HoldBoard } from '../src/shared/request-route';
import { holdChecks, planHolds, type HoldLine } from '../src/server/modules/inventory/holds';
import { createDoc } from '../src/server/modules/inventory/docs';

import { sweepHolds } from '../src/server/modules/request-holds';
import { systemStockActor } from '../src/server/modules/system-staff';
import { createStaff } from '../src/server/modules/staff';
import { todayIn } from '../src/server/modules/inventory/common';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
const depts: Record<'a' | 'b' | 'c', number> = {} as never;
const as: Record<'a' | 'b' | 'c', string> = {} as never;
let mat = 0;
let seq = 0;
const q = (n: number) => Math.round(n * 1000);

async function ok<T = any>(res: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body as T;
}
const submit = (who: 'a' | 'b' | 'c', n: number, unit = '个', materialId = mat) =>
  api(ctx.app, as[who], 'POST', '/api/erp/requests', { clientKey: randomUUID(), lines: [{ materialId, name: '留货物品', purpose: '客用消耗', qtyMilli: q(n), unit }] });
const request = async (who: 'a' | 'b' | 'c', n: number, unit = '个') => (await ok<{ request: PurchaseRequest }>(submit(who, n, unit), 201)).request;
const get = (id: number) => ok<PurchaseRequest>(api(ctx.app, ctx.owner, 'GET', `/api/erp/requests/${id}`));
const held = async (id: number) => ((await get(id)).lines[0]!.hold?.heldMilli ?? 0) / 1000;
const board = () => ok<HoldBoard>(api(ctx.app, ctx.owner, 'GET', `/api/inventory/holds/materials/${mat}`));
const central = async () => Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM materials WHERE id = ${mat}`)[0]!.s) / 1000;
const doc = (body: Record<string, unknown>, key = randomUUID()) =>
  api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', { clientKey: key, action: 'submit', docDate: todayIn(ctx.config.timezone), ...body });
const issue = (dept: number, n: number, extra: Record<string, unknown> = {}, key = randomUUID()) =>
  doc({ docType: 'issue', departmentId: dept, handler: '测试', lines: [{ materialId: mat, qtyMilli: q(n) }], ...extra }, key);
/** 总仓多了几个（盘盈） */
const count = async (to: number) => {
  const [m] = await ctx.sql<{ stockMilli: number; lastMoveId: number | null }[]>`SELECT stock_milli, last_move_id FROM materials WHERE id = ${mat}`;
  await ok(
    doc({
      docType: 'count',
      approveNow: true,
      lines: [
        { materialId: mat, countedMilli: q(to), bookMilli: Number(m!.stockMilli), bookMoveId: m!.lastMoveId === null ? null : Number(m!.lastMoveId), diffReason: 'unknown', diffNote: '测试调整' },
      ],
    }),
    201,
  );
};
const ship = (r: PurchaseRequest, n: number, extra: Record<string, unknown> = {}, key = randomUUID()) =>
  api(ctx.app, ctx.owner, 'POST', `/api/inventory/dispatch/requests/${r.id}/ship`, { clientKey: key, lines: [{ lineId: r.lines[0]!.id, qtyMilli: q(n) }], ...extra });
const act = (r: PurchaseRequest, body: Record<string, unknown>, cookie = ctx.owner) => api(ctx.app, cookie, 'POST', `/api/inventory/holds/${r.lines[0]!.id}/act`, { clientKey: randomUUID(), ...body });
const cancel = (who: 'a' | 'b' | 'c', r: PurchaseRequest) => api(ctx.app, as[who], 'POST', `/api/erp/requests/${r.id}/cancel`, { reason: '不要了' });
/** 这期间留货一动就报错：主事照样成，留货没算成 */
const whileHoldsFail = async (run: () => Promise<unknown>) => {
  await ctx.sql.unsafe(`CREATE FUNCTION test_hold_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
    CREATE TRIGGER test_hold_boom BEFORE INSERT ON request_hold_events FOR EACH ROW EXECUTE FUNCTION test_hold_boom()`);
  try {
    await run();
  } finally {
    await ctx.sql.unsafe('DROP TRIGGER test_hold_boom ON request_hold_events; DROP FUNCTION test_hold_boom()');
  }
};
const notes = async (who: 'a' | 'b' | 'c') =>
  (await ctx.sql<{ title: string }[]>`SELECT n.title FROM oa_notifications n JOIN staff s ON s.id = n.staff_id WHERE s.username = ${`hold_${who}`} ORDER BY n.id`).map((n) => n.title);

beforeAll(async () => {
  ctx = await setup();
  // 留货与免审批在用例基线里关着，这里打开（免审批天数在 request-route.test.ts 里验证）
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockHoldEnabled: true }));
  for (const k of ['a', 'b', 'c'] as const) {
    await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name: `留货部门${k}` });
    depts[k] = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM departments WHERE name = ${`留货部门${k}`}`)[0]!.id);
    await createStaff(ctx.sql, { username: `hold_${k}`, displayName: `部门${k}`, role: 'backoffice', duties: ['request'], departmentId: depts[k], password: PASSWORD, mustChangePassword: false });
    as[k] = await login(ctx.app, `hold_${k}`);
  }
}, 120_000);
afterAll(() => ctx.close());

/** 每条用例用一样新物料，总仓 10 个，一箱 6 个 */
beforeEach(async () => {
  seq += 1;
  const m = await ok<{ id: number }>(
    api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: `HOLD${seq}`, name: `留货物品${seq}`, inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(6), refPriceCents: 600 }),
    201,
  );
  mat = m.id;
  await ok(doc({ docType: 'opening', approveNow: true, lines: [{ materialId: mat, qtyMilli: q(10) }] }), 201);
});

describe('怎么分（纯函数）', () => {
  const line = (lineId: number, needMilli: number, heldMilli = 0, o: Partial<HoldLine> = {}): HoldLine => ({
    lineId,
    requestId: lineId,
    queueNo: lineId,
    needMilli,
    heldMilli,
    packMilli: 1,
    paused: null,
    ...o,
  });
  it('从前往后补、从后往前减；整箱的不拆箱；正在发货的那张最后减', () => {
    expect([...planHolds(10, [line(2, 8), line(1, 6)]).held]).toEqual([
      [1, 6],
      [2, 4],
    ]);
    const cut = planHolds(5, [line(1, 6, 6), line(2, 4, 4)]);
    expect([...cut.held.values()]).toEqual([5, 0]);
    expect([...cut.shrunk]).toEqual([
      [2, 4],
      [1, 1],
    ]);
    expect([...planHolds(5, [line(1, 6, 6), line(2, 4, 4)], 2).held.values()]).toEqual([1, 4]);
    // 一箱 6：只剩 4 个不留，零头给后面按个要的
    expect([...planHolds(10, [line(1, 12, 0, { packMilli: 6 }), line(2, 9)]).held.values()]).toEqual([6, 4]);
    expect([...planHolds(9, [line(1, 5, 0, { paused: 'released' }), line(2, 5)]).held.values()]).toEqual([0, 5]);
  });
});

describe('先提交先留货', () => {
  it('两个部门同一秒提交：合起来不超过总仓的货，都算得清谁先谁后', async () => {
    const res = await Promise.all([submit('a', 7), submit('b', 7), submit('c', 7)]);
    const rs = res.map((r) => {
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.request as PurchaseRequest;
    });
    const got = await Promise.all(rs.map((r) => held(r.id)));
    expect([...got].sort((x, y) => y - x)).toEqual([7, 3, 0]);
    const b = await board();
    expect(b.freeMilli).toBe(0);
    // 排在前面的留够，排队号和留到的数量对得上
    expect(b.lines.map((l) => l.heldMilli)).toEqual([q(7), q(3), 0]);
  });

  it('撤回放出来，先补给后面排队的；补单、改单重新排到后面', async () => {
    const a = await request('a', 8);
    const b = await request('b', 5);
    const c = await request('c', 4);
    expect([await held(a.id), await held(b.id), await held(c.id)]).toEqual([8, 2, 0]);
    await ok(cancel('a', a));
    expect([await held(a.id), await held(b.id), await held(c.id)]).toEqual([0, 5, 4]);
    // b 改单加量：重新排队，多要的只能拿剩下的
    await ok(api(ctx.app, as.b, 'PUT', `/api/erp/requests/${b.id}`, { lines: [{ materialId: mat, name: '留货物品', purpose: '客用消耗', qtyMilli: q(9), unit: '个' }] }));
    expect([await held(b.id), await held(c.id)]).toEqual([6, 4]);
  });

  it('撤回和提交同时来：放出来的货不会丢，也不会留重', async () => {
    const a = await request('a', 10);
    const b = await request('b', 6);
    const [, c] = await Promise.all([cancel('a', a), submit('c', 6)]);
    expect(c.status).toBe(201);
    expect(await held(b.id)).toBe(6);
    expect(await held(c.body.request.id)).toBe(4);
  });

  it('按箱申请的整箱留，零头给后面按个要的；到货补满', async () => {
    const a = await request('a', 2, '箱');
    const b = await request('b', 5);
    expect([await held(a.id), await held(b.id)]).toEqual([1, 4]);
    await count(16);
    expect([await held(a.id), await held(b.id)]).toEqual([2, 4]);
  });
});

describe('发货、领料、冲销', () => {
  it('按留好的发货：从自己的留货里扣；同一编号原样重提不多发；冲销领料单以后重新留', async () => {
    const a = await request('a', 6);
    const b = await request('b', 6);
    for (const r of [a, b]) await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    const key = randomUUID();
    const first = await ok<{ doc: { id: number; docNo: string } }>(ship(a, 6, {}, key));
    expect(await ok<{ doc: { docNo: string }; replayed: boolean }>(ship(a, 6, {}, key))).toMatchObject({ doc: { docNo: first.doc.docNo }, replayed: true });
    expect(await central()).toBe(4);
    expect([await held(a.id), await held(b.id)]).toEqual([0, 4]);
    expect(await notes('a')).toContain(`申购 ${a.docNo} 发货了，请签收`);
    // 冲销：a 又差 6 个，排队号没变，但 b 已经留着的不动
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${first.doc.id}/void`, { reason: '开错了' }));
    expect(await central()).toBe(10);
    expect([await held(a.id), await held(b.id)]).toEqual([6, 4]);
  });

  it('冲销领料单时留货没算成：冲销照样成，下一分钟照原来的排队号重新排上，不和后面的留重；又发齐了的不再排', async () => {
    const a = await request('a', 6);
    const b = await request('b', 6);
    for (const r of [a, b]) await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    // a 发齐了，不再排队；剩下的 4 个留给 b
    const { doc: first } = await ok<{ doc: { id: number } }>(ship(a, 6));
    await whileHoldsFail(() => ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${first.id}/void`, { reason: '开错了' })));
    expect(await central()).toBe(10);
    expect([await held(a.id), await held(b.id)]).toEqual([0, 4]);
    await sweepHolds({ sql: ctx.sql });
    expect([await held(a.id), await held(b.id)]).toEqual([6, 4]);
    const after = await board();
    expect(after.lines.map((l) => [l.docNo, l.needMilli, l.heldMilli])).toEqual([
      [a.docNo, q(6), q(6)],
      [b.docNo, q(6), q(4)],
    ]);
    expect(after.freeMilli).toBe(0);
    // 排上了就不再重算；重新发齐以后，冲销过的那张领料单不会让它又排上
    expect((await sweepHolds({ sql: ctx.sql })).settled).toBe(0);
    await ok(ship(a, 6));
    expect((await sweepHolds({ sql: ctx.sql })).settled).toBe(0);
    expect((await board()).lines.map((l) => l.docNo)).toEqual([b.docNo]);
  });

  it('发得比留的多、会用掉别人的：拦下写明是谁的，写了原因照发并通知', async () => {
    const a = await request('a', 6);
    const b = await request('b', 6);
    for (const r of [a, b]) await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    const key = randomUUID();
    const no = await ship(b, 6, {}, key);
    expect(no.status).toBe(409);
    expect(no.body.error).toMatchObject({ code: 'HOLD_TAKEN', details: { holds: [{ docNo: a.docNo, departmentName: '留货部门a', qtyMilli: q(2) }] } });
    expect(await central()).toBe(10);
    await ok(ship(b, 6, { takeHeldReason: '客人在等' }, key));
    expect([await held(a.id), await held(b.id)]).toEqual([4, 0]);
    expect(await notes('a')).toContain(`申购 ${a.docNo} 留的货少了`);
  });

  it('库管直接开领料单会吃掉留货时拦下，没留出去的随便领；写原因放行', async () => {
    const a = await request('a', 7);
    await ok(issue(depts.b, 3), 201);
    const key = randomUUID();
    const no = await issue(depts.b, 2, {}, key);
    expect(no.status).toBe(409);
    expect(no.body.error.code).toBe('HOLD_TAKEN');
    expect(await central()).toBe(7);
    await ok(issue(depts.b, 2, { takeHeldReason: '设备抢修' }, key), 201);
    expect(await held(a.id)).toBe(5);
    const b = await board();
    expect(b.events[0]).toMatchObject({ kind: 'move_out', reason: '设备抢修', docNo: a.docNo });
  });

  it('提交的同时有人直接领料：要么领到了、留的是剩下的，要么被拦下，留货从不超过结存', async () => {
    const [s, i] = await Promise.all([submit('a', 8), issue(depts.b, 6)]);
    expect(s.status).toBe(201);
    const h = await held(s.body.request.id);
    if (i.status === 201) expect([await central(), h]).toEqual([4, 4]);
    else {
      expect(i.body.error.code).toBe('HOLD_TAKEN');
      expect([await central(), h]).toEqual([10, 8]);
    }
  });
});

describe('自动扣料不能被留货挡住', () => {
  const autoUse = async (n: number) =>
    createDoc(
      { sql: ctx.sql, config: ctx.config } as never,
      { docType: 'direct_use', clientKey: randomUUID(), action: 'submit', docDate: todayIn(ctx.config.timezone), note: '自动扣料', lines: [{ materialId: mat, qtyMilli: q(n) }] } as never,
      await systemStockActor(ctx.sql),
    );
  it('照扣，从最后提交的往前减，并通知', async () => {
    const a = await request('a', 5);
    const b = await request('b', 5);
    await autoUse(7);
    expect(await central()).toBe(3);
    expect([await held(a.id), await held(b.id)]).toEqual([3, 0]);
    expect(await notes('b')).toContain(`申购 ${b.docNo} 留的货少了`);
    // 减掉的部分又要买了
    for (const r of [a, b]) await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    const open = await ok<OpenRequestLine[]>(api(ctx.app, ctx.owner, 'GET', '/api/erp/requests/open-lines'));
    expect(open.find((l) => l.requestId === a.id)).toMatchObject({ qtyMilli: q(5), heldQtyMilli: q(3) });
    expect(open.find((l) => l.requestId === b.id)).toMatchObject({ heldQtyMilli: 0 });
  });

  it('同时提交和扣料：都成，留货不超过结存', async () => {
    const [s] = await Promise.all([submit('a', 9), autoUse(4)]);
    expect(s.status).toBe(201);
    expect(await central()).toBe(6);
    expect(await held(s.body.request.id)).toBe(6);
  });

  it('留货算不成也不影响扣料，下一分钟补上', async () => {
    const a = await request('a', 8);
    await whileHoldsFail(() => autoUse(5));
    expect(await central()).toBe(5);
    expect((await holdChecks(ctx.sql)).ok).toBe(false);
    await sweepHolds({ sql: ctx.sql });
    expect(await held(a.id)).toBe(5);
    expect((await holdChecks(ctx.sql)).ok).toBe(true);
  });
});

describe('库管调整、没领', () => {
  it('调给别的部门要写原因，被调的少的转采购；同时调两次不会多调', async () => {
    const a = await request('a', 9);
    const b = await request('b', 4);
    const move = { action: 'move', toLineId: b.lines[0]!.id, qtyMilli: q(3) };
    expect((await act(a, move)).status).toBe(400);
    expect((await act(a, { ...move, reason: '急用' }, as.b)).status).toBe(403);
    const res = await Promise.all([act(a, { ...move, reason: '急用' }), act(a, { ...move, reason: '急用' })]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect([await held(a.id), await held(b.id)]).toEqual([6, 4]);
    expect(await notes('a')).toContain(`申购 ${a.docNo} 留的货少了`);
  });

  it('备好 3 天没领提醒一次，提醒过才能放掉；放掉的补给后面，部门还要就排到最后', async () => {
    const a = await request('a', 8);
    const b = await request('b', 8);
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${a.id}/approve`, {}));
    const early = await act(a, { action: 'release', reason: '没来领' });
    expect(early.body.error.code).toBe('HOLD_NOT_DUE');
    const later = new Date(Date.now() + 3 * 86_400_000 + 60_000);
    expect((await sweepHolds({ sql: ctx.sql }, later)).reminded).toBeGreaterThanOrEqual(1);
    await sweepHolds({ sql: ctx.sql }, later);
    expect((await notes('a')).filter((t) => t.startsWith(`申购 ${a.docNo} 的货备好`))).toHaveLength(1);
    await ok(act(a, { action: 'release', reason: '没来领' }));
    expect([await held(a.id), await held(b.id)]).toEqual([0, 8]);
    // 放掉的不算要买的
    const open = await ok<OpenRequestLine[]>(api(ctx.app, ctx.owner, 'GET', '/api/erp/requests/open-lines'));
    expect(open.some((l) => l.requestId === a.id)).toBe(false);
    await ok(act(a, { action: 'requeue' }, as.a));
    expect([await held(a.id), await held(b.id)]).toEqual([2, 8]);
    expect((await board()).lines.map((l) => l.docNo)).toEqual([b.docNo, a.docNo]);
  });

  it('撤回时留货没算成：每分钟的补算照单子现在的情况放出来，补给后面排队的', async () => {
    const a = await request('a', 10);
    const b = await request('b', 4);
    await ok(cancel('a', a));
    // 当时没算成的样子：单子撤回了，货还占着，留出去的正好等于结存
    await ctx.sql`UPDATE request_holds SET held_milli = 0, held_since = NULL WHERE request_id = ${b.id}`;
    await ctx.sql`UPDATE request_holds SET need_milli = ${q(10)}, held_milli = ${q(10)}, held_since = now() WHERE request_id = ${a.id}`;
    expect((await sweepHolds({ sql: ctx.sql })).settled).toBeGreaterThanOrEqual(1);
    expect([await held(a.id), await held(b.id)]).toEqual([0, 4]);
    expect((await sweepHolds({ sql: ctx.sql })).settled).toBe(0);
  });

  it('核库领用、同意替代：和这张单别的物料一起按编号从小到大锁，不会先占着后面的再等前面的', async () => {
    const low = mat;
    const m = await ok<{ id: number }>(
      api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: `HOLDX${seq}`, name: `替代物品${seq}`, inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(6) }),
      201,
    );
    const high = m.id;
    await ok(doc({ docType: 'opening', approveNow: true, lines: [{ materialId: high, qtyMilli: q(10) }] }), 201);
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockCheckEnabled: true }));
    /** 别人锁着编号小的那样时发请求：它应该在等，手里没有占着编号大的 */
    const whileLowLocked = async (send: () => Promise<{ status: number; body: any }>) => {
      let sent!: Promise<{ status: number; body: any }>;
      await ctx.sql.begin(async (tx) => {
        await tx`SELECT 1 FROM materials WHERE id = ${low} FOR UPDATE`;
        sent = send();
        for (let i = 0; i < 100; i++) {
          const [w] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          if (w!.n > 0) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        await tx`SELECT 1 FROM materials WHERE id = ${high} FOR UPDATE NOWAIT`;
      });
      return ok(sent);
    };
    const two = async () =>
      (
        await ok<{ request: PurchaseRequest }>(
          api(ctx.app, as.a, 'POST', '/api/erp/requests', {
            clientKey: randomUUID(),
            lines: [low, high].map((materialId) => ({ materialId, name: '留货物品', purpose: '客用消耗', qtyMilli: q(2), unit: '个' })),
          }),
          201,
        )
      ).request;
    const check = (r: PurchaseRequest, lines: Record<string, unknown>[]) => api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/stock-check`, { clientKey: randomUUID(), lines });
    try {
      const a = await two();
      const [la, lb] = a.lines;
      // 编号大的领用，编号小的转采购（要放留货）
      await whileLowLocked(() =>
        check(a, [
          { lineId: la!.id, decision: 'purchase' },
          { lineId: lb!.id, decision: 'issue', qtyMilli: q(2) },
        ]),
      );
      // 编号小的用编号大的替代：同意时发大的、放小的
      const b = await request('b', 2);
      await ok(check(b, [{ lineId: b.lines[0]!.id, decision: 'substitute', materialId: high, qtyMilli: q(2) }]));
      await whileLowLocked(() => api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${b.id}/lines/${b.lines[0]!.id}/substitute`, { clientKey: randomUUID(), accept: true }));
      expect(await held(b.id)).toBe(0);
    } finally {
      await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockCheckEnabled: false }));
    }
  });

  it('用了替代品、替代品的领料单又冲销了：冲销只动替代品，原来那样下一分钟重新排上', async () => {
    const m = await ok<{ id: number }>(
      api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: `HOLDT${seq}`, name: `替代物品${seq}`, inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(6) }),
      201,
    );
    await ok(doc({ docType: 'opening', approveNow: true, lines: [{ materialId: m.id, qtyMilli: q(10) }] }), 201);
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockCheckEnabled: true }));
    try {
      const line = { materialId: mat, name: '留货物品', purpose: '客用消耗', qtyMilli: q(2), unit: '个' };
      const { request: r } = await ok<{ request: PurchaseRequest }>(api(ctx.app, as.a, 'POST', '/api/erp/requests', { clientKey: randomUUID(), lines: [line, line] }), 201);
      const lines = [
        { lineId: r.lines[0]!.id, decision: 'substitute', materialId: m.id, qtyMilli: q(2) },
        { lineId: r.lines[1]!.id, decision: 'purchase' },
      ];
      await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/stock-check`, { clientKey: randomUUID(), lines }));
      await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/lines/${r.lines[0]!.id}/substitute`, { clientKey: randomUUID(), accept: true }));
      const [d] = await ctx.sql<{ id: number }[]>`SELECT inv_doc_id AS id FROM request_line_issues WHERE request_line_id = ${r.lines[0]!.id}`;
      await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${d!.id}/void`, { reason: '开错了' }));
      expect(await held(r.id)).toBe(0);
      await sweepHolds({ sql: ctx.sql });
      expect(await held(r.id)).toBe(2);
      expect((await sweepHolds({ sql: ctx.sql })).settled).toBe(0);
    } finally {
      await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockCheckEnabled: false }));
    }
  });

  it('一张采购单两样只到一样：到了的重新排队，没到的照旧等自己的货，不占总仓给别人的', async () => {
    const other = Number(
      (
        await ok<{ id: number }>(
          api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: `HOLDP${seq}`, name: '没到的', inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: q(1), refPriceCents: 100 }),
          201,
        )
      ).id,
    );
    const { request: r } = await ok<{ request: PurchaseRequest }>(
      api(ctx.app, as.a, 'POST', '/api/erp/requests', {
        clientKey: randomUUID(),
        lines: [mat, other].map((materialId) => ({ materialId, name: '留货物品', purpose: '客用消耗', qtyMilli: q(12), unit: '个' })),
      }),
      201,
    );
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'HOLDP', name: '分批到货' });
    const supplierId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM suppliers WHERE code = 'HOLDP'`)[0]!.id);
    const { po } = await ok<{ po: { id: number; lines: { id: number; materialId: number }[] } }>(
      api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
        clientKey: randomUUID(),
        supplierId,
        orderDate: todayIn(ctx.config.timezone),
        approveNow: true,
        lines: r.lines.map((l) => ({ materialId: l.materialId, purchaseQtyMilli: l.materialId === mat ? q(2) : q(12), priceCents: 100, requestLineIds: [l.id] })),
      }),
      201,
    );
    // 核库时两样都定了转采购
    await ctx.sql`UPDATE request_holds SET paused = 'buy', held_milli = 0, held_since = NULL WHERE request_id = ${r.id}`;
    const pl = po.lines.find((l) => Number(l.materialId) === mat)!;
    await ok(doc({ docType: 'receipt', supplierId, purchaseOrderId: po.id, lines: [{ materialId: mat, poLineId: pl.id, deliveredMilli: q(12), acceptedMilli: q(12) }] }), 201);
    await ok(doc({ docType: 'opening', approveNow: true, lines: [{ materialId: other, qtyMilli: q(20) }] }), 201);
    await sweepHolds({ sql: ctx.sql });
    const rows = await ctx.sql<{ m: number; paused: string | null; held: number }[]>`SELECT material_id AS m, paused, held_milli AS held FROM request_holds WHERE request_id = ${r.id}`;
    const of = (m: number) => rows.find((x) => Number(x.m) === m)!;
    expect(of(mat)).toMatchObject({ paused: null, held: q(12) });
    expect(of(other)).toMatchObject({ paused: 'buy', held: 0 });
  });

  it('按采购单直接收进部门小仓的：那行申购算给到了，不再占之后到总仓的货；只到一部分的占剩下的；冲销了又重新排上', async () => {
    await count(0);
    const a = await request('a', 12);
    const b = await request('b', 5);
    for (const r of [a, b]) await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    const code = `HOLDS${seq}`;
    const suppliers = await ok<{ id: number; code: string }[]>(api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code, name: `直送供应商${seq}` }), 201);
    const supplierId = suppliers.find((s) => s.code === code)!.id;
    const { po } = await ok<{ po: { id: number; lines: { id: number }[] } }>(
      api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
        clientKey: randomUUID(),
        supplierId,
        orderDate: todayIn(ctx.config.timezone),
        approveNow: true,
        lines: [{ materialId: mat, purchaseQtyMilli: q(2), priceCents: 600, requestLineIds: [a.lines[0]!.id] }],
      }),
      201,
    );
    const [wh] = await ctx.sql<{ id: number }[]>`SELECT id FROM warehouses WHERE department_id = ${depts.a}`;
    const receive = (n: number) =>
      ok<{ doc: { id: number } }>(
        doc({
          docType: 'receipt',
          supplierId,
          purchaseOrderId: po.id,
          warehouseId: Number(wh!.id),
          lines: [{ materialId: mat, poLineId: po.lines[0]!.id, deliveredMilli: q(n), acceptedMilli: q(n) }],
        }),
        201,
      );
    const needs = async () => Object.fromEntries((await board()).lines.map((l) => [l.docNo, l.needMilli / 1000]));
    await receive(6);
    expect(await needs()).toEqual({ [a.docNo]: 6, [b.docNo]: 5 });
    const second = await receive(6);
    expect(await needs()).toEqual({ [b.docNo]: 5 });
    // 到货待补发、物料发配记录里都不再催着给 a 发
    const row = (await ok<DispatchBoard>(api(ctx.app, ctx.owner, 'GET', `/api/inventory/dispatch?q=${a.docNo}`))).rows.find((r) => r.requestId === a.id);
    expect(row?.pendingMilli ?? 0).toBe(0);
    // 之后总仓到了 5 个：给 b，不给已经收到货的 a
    await count(5);
    expect([await held(a.id), await held(b.id)]).toEqual([0, 5]);
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${second.doc.id}/void`, { reason: '收错了' }));
    expect(await needs()).toEqual({ [a.docNo]: 6, [b.docNo]: 5 });
    expect([await held(a.id), await held(b.id)]).toEqual([0, 5]);
  });

  it('一次收两样，一样进部门、一样进总仓：进部门的算给到了，进总仓的留给它等着发；收货先锁申购行再碰物料', async () => {
    const low = mat;
    await count(0);
    const m2 = await ok<{ id: number }>(
      api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: `HOLDM${seq}`, name: '进总仓的', inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(6), refPriceCents: 600 }),
      201,
    );
    const { request: r } = await ok<{ request: PurchaseRequest }>(
      api(ctx.app, as.a, 'POST', '/api/erp/requests', {
        clientKey: randomUUID(),
        lines: [low, m2.id].map((materialId) => ({ materialId, name: '留货物品', purpose: '客用消耗', qtyMilli: q(6), unit: '个' })),
      }),
      201,
    );
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    const code = `HOLDM${seq}`;
    const suppliers = await ok<{ id: number; code: string }[]>(api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code, name: `分仓供应商${seq}` }), 201);
    const supplierId = suppliers.find((s) => s.code === code)!.id;
    const { po } = await ok<{ po: { id: number; lines: { id: number; materialId: number }[] } }>(
      api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
        clientKey: randomUUID(),
        supplierId,
        orderDate: todayIn(ctx.config.timezone),
        approveNow: true,
        lines: r.lines.map((l) => ({ materialId: l.materialId, purchaseQtyMilli: q(1), priceCents: 600, requestLineIds: [l.id] })),
      }),
      201,
    );
    const [wh] = await ctx.sql<{ id: number }[]>`SELECT id FROM warehouses WHERE department_id = ${depts.a}`;
    const [centralWh] = await ctx.sql<{ id: number }[]>`SELECT id FROM warehouses WHERE kind = 'central'`;
    const poLine = (m: number) => po.lines.find((l) => Number(l.materialId) === m)!.id;
    let sent!: Promise<{ status: number; body: any }>;
    // 发货那边先锁申购行、再等物料：收货要在等申购行的时候没有占着物料，不然两边互相等
    await ctx.sql.begin(async (tx) => {
      await tx`SELECT 1 FROM purchase_request_lines WHERE id = ${r.lines[0]!.id} FOR UPDATE`;
      sent = doc({
        docType: 'receipt',
        supplierId,
        purchaseOrderId: po.id,
        lines: [
          { materialId: low, poLineId: poLine(low), warehouseId: Number(wh!.id), deliveredMilli: q(6), acceptedMilli: q(6) },
          { materialId: m2.id, poLineId: poLine(m2.id), warehouseId: Number(centralWh!.id), deliveredMilli: q(6), acceptedMilli: q(6) },
        ],
      });
      for (let i = 0; i < 100; i++) {
        const [w] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (w!.n > 0) break;
        await new Promise((done) => setTimeout(done, 20));
      }
      await tx`SELECT 1 FROM materials WHERE id IN ${tx([low, m2.id])} FOR UPDATE NOWAIT`;
    });
    await ok(sent, 201);
    const rows = await ctx.sql<{ m: number; need: number; held: number }[]>`SELECT material_id AS m, need_milli AS need, held_milli AS held FROM request_holds WHERE request_id = ${r.id}`;
    const of = (m: number) => rows.filter((x) => Number(x.m) === m).map((x) => [Number(x.need), Number(x.held)])[0];
    expect([of(low), of(m2.id)]).toEqual([
      [0, 0],
      [q(6), q(6)],
    ]);
  });

  it('关掉开关：留的都放出来；发配记录照旧按没留出去的分', async () => {
    const a = await request('a', 6);
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/erp/requests/${a.id}/approve`, {}));
    const row = async () => (await ok<DispatchBoard>(api(ctx.app, ctx.owner, 'GET', `/api/inventory/dispatch?q=${a.docNo}`))).rows[0]!;
    expect(await row()).toMatchObject({ status: 'ready', heldMilli: q(6), availableMilli: q(6) });
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockHoldEnabled: false }));
    try {
      await sweepHolds({ sql: ctx.sql });
      expect((await board()).lines).toEqual([]);
      expect(await row()).toMatchObject({ status: 'ready', heldMilli: null, availableMilli: q(6) });
    } finally {
      await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockHoldEnabled: true }));
    }
  });
});
