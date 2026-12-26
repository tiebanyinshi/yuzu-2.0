// 部门按位置盘点（docs/DEPT_ASSETS.md 第 5.1 节，迁移 1108）：没走到的不算盘过、两处怎么算、途中有收发、两个人同时盘、换设备、断网重提、提交生成的单据。

import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CountItem, CountOverviewRow, CountResult, CountSpotDetail, DeptCounts } from '../src/shared/dept-count';
import { expectedAt, fillOutdated } from '../src/shared/dept-count';
import { isBigVariance } from '../src/shared/inventory';
import { todayIn } from '../src/server/modules/inventory/common';
import { assetPeriodStart } from '../src/server/modules/inventory/count-assets';
import { sweepCountReminders } from '../src/server/modules/inventory/count-reminders';
import { stocktakeProgress } from '../src/server/modules/inventory/cycles';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let mei: string;
let lan: string;
let bar: string;
let coster: string;
let bathId: number;
let wh: number;
let seq = 0;

const q = (n: number) => Math.round(n * 1000);
const URL = '/api/erp/dept-count';
const post = (cookie: string, url: string, body: Record<string, unknown> = {}) => api(ctx.app, cookie, 'POST', url, { clientKey: randomUUID(), ...body });
const ok = async <T = any>(p: ReturnType<typeof api>): Promise<T> => {
  const r = await p;
  if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
};
const stock = async (m: number) => Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM warehouse_stock WHERE warehouse_id = ${wh} AND material_id = ${m}`)[0]?.s ?? 0);

/** 建一样物料，给男宾部小仓 n 个（直接记初始库存） */
async function material(n: number, over: Record<string, unknown> = {}) {
  seq += 1;
  const code = `PC${String(seq).padStart(4, '0')}`;
  const { id } = await ok(api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name: `盘点物料${code}`, inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(10), ...over }));
  if (n > 0) await ok(post(ctx.owner, '/api/inventory/docs', { docDate: today, docType: 'opening', warehouseId: wh, approveNow: true, lines: [{ materialId: id, qtyMilli: q(n) }] }));
  return id as number;
}
const use = (m: number, n: number) =>
  ok(post(mei, '/api/erp/dept-stock/docs', { docDate: today, docType: 'direct_use', warehouseId: wh, note: '盘的时候用了', lines: [{ materialId: m, qtyMilli: q(n) }] }));
async function place(name: string, sort: number) {
  const [p] = await ctx.sql<{ id: number }[]>`
    INSERT INTO warehouse_places (warehouse_id, name, sort_no, created_by) SELECT ${wh}, ${`${name}${++seq}`}, ${sort}, id FROM staff ORDER BY id LIMIT 1 RETURNING id`;
  return p!.id;
}
const put = (m: number, p: number, par: number | null = null) =>
  ctx.sql`INSERT INTO material_places (warehouse_id, material_id, place_id, par_milli, updated_by) SELECT ${wh}, ${m}, ${p}, ${par === null ? null : q(par)}, id FROM staff ORDER BY id LIMIT 1`;

const start = async (cookie = mei, withAssets = false) => (await ok(post(cookie, URL, { departmentId: bathId, withAssets }))).count.id as number;
const open = (id: number, p: number, cookie = mei) => ok(api(ctx.app, cookie, 'POST', `${URL}/${id}/spots/${p}/claim`, {})) as Promise<CountSpotDetail>;
const fill = (i: CountItem, n: number) => ({ materialId: i.materialId, countedMilli: q(n), how: 'fill' as const, bookMilli: i.bookMilli });
const match = (i: CountItem) => ({ materialId: i.materialId, countedMilli: i.expectedMilli!, how: 'match' as const, bookMilli: i.bookMilli });
const save = (id: number, p: number, body: Record<string, unknown>, cookie = mei) => post(cookie, `${URL}/${id}/spots/${p}/save`, { done: true, lines: [], ...body });
/** 走到一处：填有差异的，其余点「都对」 */
async function walk(id: number, p: number, filled: Record<number, number> = {}, cookie = mei) {
  const d = await open(id, p, cookie);
  return ok(save(id, p, { version: d.spot.version, lines: d.items.map((i) => (i.materialId in filled ? fill(i, filled[i.materialId]!) : match(i))) }, cookie));
}
const result = (id: number, cookie = mei) => ok(api(ctx.app, cookie, 'GET', `${URL}/${id}/result`)) as Promise<CountResult>;
async function submit(id: number, over: Record<string, unknown> = {}, cookie = mei) {
  const r = await result(id, cookie);
  return post(cookie, `${URL}/${id}/submit`, { digest: r.digest, leaveOut: r.leftSpots.map((s) => s.placeId), ...over });
}
const rowOf = (r: CountResult, m: number) => r.rows.find((x) => x.materialId === m);

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  const depts = await ctx.sql<{ id: number; name: string; warehouseId: number }[]>`SELECT d.id, d.name, w.id AS warehouse_id FROM departments d JOIN warehouses w ON w.department_id = d.id`;
  const bath = depts.find((d) => d.name === '男宾部')!;
  bathId = bath.id;
  wh = bath.warehouseId;
  const mk = (username: string, displayName: string, duties: string[], departmentId: number | null) =>
    createStaff(ctx.sql, { username, displayName, role: 'backoffice', duties: duties as never, departmentId, password: PASSWORD, mustChangePassword: false });
  await mk('pc-mei', '浴区阿梅', ['request'], bathId);
  await mk('pc-lan', '浴区阿兰', ['request'], bathId);
  await mk('pc-bar', '水吧小李', ['request'], depts.find((d) => d.name === '餐饮部')!.id);
  await mk('pc-cost', '成本小周', ['cost'], null);
  [mei, lan, bar, coster] = (await Promise.all(['pc-mei', 'pc-lan', 'pc-bar', 'pc-cost'].map((u) => login(ctx.app, u)))) as [string, string, string, string];
});

// 每条用例从空小仓开始：上一条剩下的盘点取消、位置停用、结存用掉
beforeEach(async () => {
  for (const c of await ctx.sql<{ id: number }[]>`SELECT id FROM stock_counts WHERE status = 'open'`) await ok(post(ctx.owner, `${URL}/${c.id}/cancel`, { reason: '用例收尾' }));
  await ctx.sql`DELETE FROM material_places`;
  await ctx.sql`UPDATE warehouse_places SET active = false`;
  const left = await ctx.sql<{ materialId: number; stockMilli: number }[]>`SELECT material_id, stock_milli FROM warehouse_stock WHERE warehouse_id = ${wh} AND stock_milli > 0`;
  for (let i = 0; i < left.length; i += 100)
    await ok(
      post(ctx.owner, '/api/inventory/docs', {
        docDate: today,
        docType: 'direct_use',
        warehouseId: wh,
        note: '用例收尾',
        lines: left.slice(i, i + 100).map((l) => ({ materialId: l.materialId, qtyMilli: l.stockMilli })),
      }),
    );
});

describe('应有多少', () => {
  const s = (placeId: number, par: number | null, counted: number | null = null) => ({ placeId, parMilli: par, counted });
  it('一处的就是账面；两处应放数量加起来正好的各按各的；对不上的先盘的要填、最后一处算剩下的', () => {
    expect(expectedAt([s(1, 3)], 1, 10)).toBe(10);
    expect(expectedAt([s(1, 4), s(2, 6)], 1, 10)).toBe(4);
    expect(expectedAt([s(1, 4), s(2, 5)], 1, 10)).toBeNull();
    expect(expectedAt([s(1, null, 7), s(2, null)], 2, 10)).toBe(3);
    expect(expectedAt([s(1, null, 12), s(2, null)], 2, 10)).toBeNull();
    expect(expectedAt([s(1, null)], 9, 10)).toBeNull();
  });
  it('填到一半的数记着当时的账面：中间有收发就不能再用', () => {
    expect(fillOutdated({ text: '99', bookMilli: q(100) }, q(100))).toBe(false);
    expect(fillOutdated({ text: '99', bookMilli: q(100) }, q(98))).toBe(true);
    expect(fillOutdated(undefined, q(98))).toBe(false);
  });
  it('耐用的大差异只看金额；没有参考价的照旧按比例', () => {
    const rules = { countBigPct: 2, countBigCents: 50_000 };
    expect(isBigVariance(q(10), -q(5), 49_999, rules, 'durable')).toBe(false);
    expect(isBigVariance(q(1000), -q(1), 50_001, rules, 'durable')).toBe(true);
    expect(isBigVariance(q(10), -q(5), null, rules, 'durable')).toBe(true);
    expect(isBigVariance(q(10), -q(5), 100, rules)).toBe(true);
  });
});

describe('按位置盘点', () => {
  it('没走到的位置不算盘过：结果列成没盘到，不勾「这次不盘」不能提交，本月进度也不算', async () => {
    const [a, b] = [await place('更衣区', 1), await place('库房', 2)];
    const [m1, m2, m3] = [await material(5), await material(6), await material(7)];
    await put(m1, a);
    await put(m2, b);
    const id = await start();
    await walk(id, a);
    // 只是打开过库房、没点盘完，也不算
    await open(id, b);
    const r = await result(id);
    expect(r.same).toBe(1);
    expect(rowOf(r, m2)!.outcome).toBe('left');
    expect(rowOf(r, m3)!.outcome).toBe('left');
    expect(r.leftSpots.map((s) => s.placeId)).toEqual([b, 0]);
    const no = await submit(id, { leaveOut: [b] });
    expect(no.body.error.code, JSON.stringify(no.body)).toBe('COUNT_SPOTS_LEFT');
    await ok(submit(id));
    const [p] = await stocktakeProgress(ctx.sql, [{ id: wh, name: '男宾部小仓', kind: 'department', departmentId: bathId }], { bookBefore: new Date(Date.now() + 60_000), from: today, to: today });
    expect(p!.missing.map((x) => x.materialId).sort()).toEqual([m2, m3].sort());
    expect([await stock(m1), await stock(m2), await stock(m3)]).toEqual([q(5), q(6), q(7)]);
  });

  it('先存着只存填过的：没点盘完就不算盘过，也不能替别的点「都对」', async () => {
    const m = await material(5);
    const id = await start();
    const d = await open(id, 0);
    expect((await save(id, 0, { version: d.spot.version, done: false, lines: [match(d.items[0]!)] })).status).toBe(400);
    await ok(save(id, 0, { version: d.spot.version, done: false, lines: [fill(d.items[0]!, 4)] }));
    const r = await result(id);
    expect(rowOf(r, m)!.outcome).toBe('left');
    expect((await submit(id)).body.error.code).toBe('COUNT_EMPTY');
  });

  it('点「其余都对」的时候这一处多了一样：不替他算对，提醒看过再点', async () => {
    const a = await place('更衣区', 1);
    const m1 = await material(5);
    await put(m1, a);
    const id = await start();
    const d = await open(id, a);
    const m2 = await material(3);
    await put(m2, a);
    const r = await save(id, a, { version: d.spot.version, lines: d.items.map(match) });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'COUNT_SPOT_INCOMPLETE', details: { materialIds: [m2] } });
    expect(await ctx.sql`SELECT 1 FROM stock_count_entries WHERE count_id = ${id}`).toHaveLength(0);
  });

  it('放两处：先盘的要填、后一处算剩下的；加起来和账上比', async () => {
    const [a, b] = [await place('更衣区', 1), await place('库房', 2)];
    const m = await material(10);
    await put(m, a);
    await put(m, b);
    const id = await start();
    const first = (await open(id, a)).items[0]!;
    expect(first.expectedMilli).toBeNull();
    expect(first.others).toHaveLength(1);
    await walk(id, a, { [m]: 4 });
    expect((await open(id, b)).items[0]!.expectedMilli).toBe(q(6));
    await walk(id, b);
    expect((await result(id)).same).toBe(1);
    // 回头改更衣区：库房那处是人点过的实数，不跟着变
    await walk(id, a, { [m]: 3 });
    expect(rowOf(await result(id), m)).toMatchObject({ outcome: 'diff', countedMilli: q(9) });
  });

  it('两个人同时盘两处：各填各的；一处同时只有一个人，接手以后原来那个人存不进去', async () => {
    const [a, b] = [await place('更衣区', 1), await place('库房', 2)];
    const m = await material(10);
    await put(m, a);
    await put(m, b);
    // 同时点开始也只有一次盘点
    const [id, other] = await Promise.all([start(mei), start(lan)]);
    expect(other).toBe(id);
    const [da, db] = await Promise.all([open(id, a, mei), open(id, b, lan)]);
    expect([da.items[0]!.expectedMilli, db.items[0]!.expectedMilli]).toEqual([null, null]);
    await Promise.all([ok(save(id, a, { version: da.spot.version, lines: [fill(da.items[0]!, 4)] }, mei)), ok(save(id, b, { version: db.spot.version, lines: [fill(db.items[0]!, 6)] }, lan))]);
    expect((await result(id)).same).toBe(1);

    const again = await open(id, a, mei);
    const taken = await api(ctx.app, lan, 'POST', `${URL}/${id}/spots/${a}/claim`, {});
    expect(taken.body.error.code).toBe('COUNT_SPOT_TAKEN');
    const over = (await ok(api(ctx.app, lan, 'POST', `${URL}/${id}/spots/${a}/claim`, { takeover: true }))) as CountSpotDetail;
    expect(over.spot.claimedBy!.name).toBe('浴区阿兰');
    const late = await save(id, a, { version: again.spot.version, lines: [fill(again.items[0]!, 9)] }, mei);
    expect(late.body.error.code).toBe('COUNT_SPOT_TAKEN');
    expect((await result(id)).same).toBe(1);
  });

  it('换设备接着盘：存过的数还在；旧页面再存会被挡下', async () => {
    const m = await material(10);
    const id = await start();
    const old = await open(id, 0);
    await ok(save(id, 0, { version: old.spot.version, done: false, lines: [fill(old.items[0]!, 8)] }));
    const next = await open(id, 0);
    expect(next.items[0]!.counted).toMatchObject({ milli: q(8), how: 'fill' });
    const r = await save(id, 0, { version: old.spot.version, lines: [match(old.items[0]!)] });
    expect(r.body.error.code).toBe('COUNT_SPOT_CHANGED');
    // 存过的不用再带也算点过
    await ok(save(id, 0, { version: next.spot.version }));
    expect(rowOf(await result(id), m)!.countedMilli).toBe(q(8));
  });

  it('盘到一半有人领用：只重数这一样，别的不动；没重数不能提交', async () => {
    const [m1, m2] = [await material(10), await material(4)];
    const id = await start();
    const before = await open(id, 0);
    await use(m1, 1);
    // 页面上看到的还是旧账面：不收，写明是哪一样
    const r = await save(id, 0, { version: before.spot.version, lines: before.items.map(match) });
    expect(r.body.error).toMatchObject({ code: 'COUNT_STALE', details: { materialIds: [m1] } });
    await walk(id, 0);
    await use(m1, 2);
    const res = await result(id);
    expect(res.recount.map((x) => x.materialId)).toEqual([m1]);
    expect((await submit(id)).body.error.code).toBe('COUNT_STALE');
    const d = await open(id, 0);
    expect(d.spot.recount).toBe(1);
    expect(d.items.filter((i) => i.stale).map((i) => i.materialId)).toEqual([m1]);
    await ok(save(id, 0, { version: d.spot.version, lines: d.items.filter((i) => i.stale).map(match) }));
    await ok(submit(id));
    expect([await stock(m1), await stock(m2)]).toEqual([q(7), q(4)]);
  });

  it('核对差异以后又有收发：按旧的那一页提交会被挡下，什么都不生成', async () => {
    const m = await material(10);
    const id = await start();
    await walk(id, 0, { [m]: 9 });
    const seen = await result(id);
    await use(m, 1);
    const r = await post(mei, `${URL}/${id}/submit`, { digest: seen.digest, reasons: [{ materialId: m, reason: 'unknown', note: '找不到了' }] });
    expect(r.body.error.code).toBe('COUNT_STALE');
    expect(await stock(m)).toBe(q(9));
    expect(await ctx.sql`SELECT 1 FROM inv_docs WHERE doc_type = 'count' AND note LIKE ${`%${id}%`}`).toHaveLength(0);
  });

  it('这里有、没列出来的：搜出来填数，位置记上；不在这里的去掉，归到没标位置', async () => {
    const a = await place('更衣区', 1);
    const [m1, m2] = [await material(5), await material(6)];
    await put(m1, a);
    const id = await start();
    const d = await open(id, a);
    await ok(save(id, a, { version: d.spot.version, removed: [m1], lines: [{ materialId: m2, countedMilli: q(6), how: 'fill', bookMilli: q(6), add: true }] }));
    expect(await ctx.sql`SELECT material_id FROM material_places WHERE place_id = ${a}`).toMatchObject([{ materialId: m2 }]);
    const rest = await open(id, 0);
    expect(rest.items.map((i) => i.materialId)).toEqual([m1]);
    await walk(id, 0, { [m1]: 5 });
    expect((await result(id)).same).toBe(2);
  });
});

describe('提交', () => {
  it('小差异马上改账、大差异等审批、账上没有的开初始库存；对得上的留记录', async () => {
    const [same, small, big, fresh] = [await material(5), await material(100), await material(10), await material(0, { refPriceCents: 100 })];
    const id = await start();
    const d = await open(id, 0);
    const got: Record<number, number> = { [small]: 99, [big]: 6 };
    await ok(
      save(id, 0, {
        version: d.spot.version,
        lines: [...d.items.map((i) => (i.materialId in got ? fill(i, got[i.materialId]!) : match(i))), { materialId: fresh, countedMilli: q(3), how: 'fill', bookMilli: 0, add: true }],
      }),
    );
    const r = await result(id);
    expect([rowOf(r, small)!.big, rowOf(r, big)!.big, rowOf(r, fresh)!.outcome]).toEqual([false, true, 'opening']);
    const none = await submit(id);
    expect(none.body.error).toMatchObject({ code: 'COUNT_REASON_REQUIRED', details: { materialIds: [big] } });
    await ok(submit(id, { reasons: [{ materialId: big, reason: 'damaged', note: '泡坏了' }] }));
    const after = await result(id);
    expect(after.same).toBe(1);
    expect(rowOf(after, small)!.doc).toMatchObject({ docType: 'count', status: 'confirmed' });
    expect(rowOf(after, big)!).toMatchObject({ doc: { docType: 'count', status: 'submitted' }, reason: 'damaged', reasonNote: '泡坏了' });
    expect(rowOf(after, fresh)!.doc).toMatchObject({ docType: 'opening', status: 'confirmed' });
    expect([await stock(same), await stock(small), await stock(big), await stock(fresh)]).toEqual([q(5), q(99), q(10), q(3)]);
    // 批了才改账；盘点调整照旧不能冲销，数错了重新盘
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${rowOf(after, big)!.doc!.id}/approve`, {}));
    expect(await stock(big)).toBe(q(6));
    const no = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${rowOf(after, small)!.doc!.id}/void`, { reason: '数错了' });
    expect(no.body.error.code).toBe('NOT_VOIDABLE');
  });

  it('差异超过 100 样：分几张单，一次提交', async () => {
    const [tpl] = await ctx.sql<{ id: number }[]>`SELECT id FROM materials WHERE id = ${await material(0)}`;
    const many = await ctx.sql<{ id: number }[]>`
      INSERT INTO materials (code, name, inventory_unit, purchase_unit, purchase_factor_milli, tracked)
      SELECT 'PCM' || g, '成批物料' || g, inventory_unit, purchase_unit, purchase_factor_milli, true FROM materials, generate_series(1, 105) g WHERE id = ${tpl!.id} RETURNING id`;
    for (let i = 0; i < many.length; i += 60)
      await ok(
        post(ctx.owner, '/api/inventory/docs', {
          docDate: today,
          docType: 'opening',
          warehouseId: wh,
          approveNow: true,
          lines: many.slice(i, i + 60).map((m) => ({ materialId: m.id, qtyMilli: q(100) })),
        }),
      );
    const id = await start();
    await walk(id, 0, Object.fromEntries(many.map((m) => [m.id, 99])));
    await ok(submit(id));
    const docs = new Set((await result(id)).rows.map((r) => r.doc!.id));
    expect(docs.size).toBe(2);
    expect(await stock(many[104]!.id)).toBe(q(99));
  });

  it('断网重提：同一编号拿回原结果、只生成一次；换了内容被拒；确认作废以后晚到的不收', async () => {
    const m = await material(100);
    const id = await start();
    await walk(id, 0, { [m]: 99 });
    const r = await result(id);
    const body = { clientKey: randomUUID(), digest: r.digest, leaveOut: [], reasons: [] };
    const send = (b: Record<string, unknown>) => api(ctx.app, mei, 'POST', `${URL}/${id}/submit`, b);
    const both = await Promise.all([send(body), send(body)]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect(both.map((x) => x.body.replayed).sort()).toEqual([false, true]);
    expect(await stock(m)).toBe(q(99));
    expect((await send({ ...body, leaveOut: [1] })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await api(ctx.app, mei, 'GET', `/api/erp/ops/${body.clientKey}?type=stock_count`)).body).toMatchObject({ found: true, refId: id });

    const key = randomUUID();
    await ok(api(ctx.app, mei, 'POST', `/api/erp/ops/${key}/abandon`, { type: 'stock_count' }));
    expect((await api(ctx.app, mei, 'POST', URL, { clientKey: key, departmentId: bathId })).body.error.code).toBe('OP_ABANDONED');
  });

  it('取消以后库存不动，可以重新开始；提交过的不能再存', async () => {
    const m = await material(5);
    const id = await start();
    const d = await open(id, 0);
    await ok(post(mei, `${URL}/${id}/cancel`, { reason: '改天再盘' }));
    expect((await save(id, 0, { version: d.spot.version, lines: d.items.map(match) })).body.error.code).toBe('COUNT_CLOSED');
    expect(await stock(m)).toBe(q(5));
    expect(await start()).not.toBe(id);
  });
});

describe('谁能盘', () => {
  it('别的部门看不到也盘不了；成本岗能盘，但补不进账上没有的', async () => {
    const m = await material(5);
    const id = await start();
    expect((await api(ctx.app, bar, 'GET', `${URL}/${id}`)).status).toBe(404);
    expect((await post(bar, URL, { departmentId: bathId })).status).toBe(403);
    expect((await api(ctx.app, bar, 'POST', `${URL}/${id}/spots/0/claim`, {})).status).toBe(404);
    const fresh = await material(0);
    const d = await open(id, 0, coster);
    const add = await save(id, 0, { version: d.spot.version, lines: [...d.items.map(match), { materialId: fresh, countedMilli: q(1), how: 'fill', bookMilli: 0, add: true }] }, coster);
    expect(add.status).toBe(403);
    await walk(id, 0, {}, coster);
    await ok(submit(id, {}, coster));
    expect(await stock(m)).toBe(q(5));
  });
});

describe('设备和虚拟资产一起盘', () => {
  const card = async (name: string, placeId: number | null = null, departmentId = bathId) => {
    const r = await ok(post(ctx.owner, '/api/erp/assets', { name, category: 'fixed', departmentId, originalCents: 100_000, acquiredOn: today, keeper: '阿梅' }));
    if (placeId) await ctx.sql`UPDATE asset_cards SET place_id = ${placeId} WHERE id = ${r.card.id}`;
    return { id: r.card.id as number, no: r.card.assetNo as string };
  };
  const software = async (name: string) => {
    const me = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'pc-mei'`;
    const r = await ok(
      post(ctx.owner, '/api/erp/virtual-assets', {
        departmentId: bathId,
        name,
        kind: 'software',
        platform: '',
        account: '',
        keeperId: me[0]!.id,
        costCents: 100,
        boughtOn: today,
        expiresOn: null,
        remindDays: 15,
        note: '',
      }),
    );
    return r.asset.id as number;
  };
  const clear = async () => {
    await ctx.sql`UPDATE asset_cards SET status = 'scrapped' WHERE status <> 'scrapped'`;
    await ctx.sql`UPDATE virtual_assets SET department_id = (SELECT id FROM departments WHERE name = '餐饮部')`;
  };
  beforeEach(clear);
  const seen = (kind: 'fixed' | 'virtual', id: number, state: string, note = '') => ({ kind, id, state, note });

  it('每件都要有人看过：漏点一件不能盘完；看到换了地方的，卡片改到看到的那一处', async () => {
    const [a, b] = [await place('更衣区', 1), await place('库房', 2)];
    const [dryer, chair] = [await card('吹风机', a), await card('按摩椅', b)];
    const v = await software('排班软件');
    const id = await start(mei, true);
    const d = await open(id, a);
    expect(d.assets.map((x) => x.name)).toEqual(['吹风机']);
    const skip = await save(id, a, { version: d.spot.version });
    expect(skip.body.error.code).toBe('COUNT_SPOT_INCOMPLETE');
    // 按摩椅本来标在库房，在更衣区看到了
    await ok(save(id, a, { version: d.spot.version, assets: [seen('fixed', dryer.id, 'here'), seen('fixed', chair.id, 'here')] }));
    expect(await ctx.sql`SELECT place_id FROM asset_cards WHERE id = ${chair.id}`).toMatchObject([{ placeId: a }]);
    expect(await ctx.sql`SELECT kind FROM asset_changes WHERE asset_id = ${chair.id} ORDER BY id DESC LIMIT 1`).toMatchObject([{ kind: 'transfer' }]);
    expect((await open(id, b)).assets).toHaveLength(0);
    // 库房、虚拟资产没走到：不算盘过
    const r = await result(id);
    expect(r.leftSpots.map((s) => s.placeId)).toEqual([b, -1]);
    expect(r.groups).toEqual([
      { name: '设备', total: 2, same: 2, diff: 0, left: 0 },
      { name: '虚拟资产', total: 1, same: 0, diff: 0, left: 1 },
    ]);
    await ok(submit(id));
    expect((await result(id)).assets.find((x) => x.kind === 'virtual' && x.id === v)!.mark!.state).toBe('left');
  });

  it('找不到的交库管查：找到了改位置；确认丢了自动开报损，批准才报废，找到了自动撤回；不用了的虚拟资产去停用', async () => {
    const [x, y] = [await card('加湿器'), await card('电视')];
    const v = await software('旧会员系统');
    const id = await start(mei, true);
    const d = await open(id, 0);
    await ok(save(id, 0, { version: d.spot.version, assets: [seen('fixed', x.id, 'missing', '柜子里没有'), seen('fixed', y.id, 'missing')] }));
    const dv = await open(id, -1);
    await ok(save(id, -1, { version: dv.spot.version, assets: [seen('virtual', v, 'unused')] }));
    await ok(submit(id));
    // 盘点本身不改卡片、不停用
    expect(await ctx.sql`SELECT status FROM asset_cards WHERE id = ${x.id}`).toMatchObject([{ status: 'in_use' }]);
    expect((await api(ctx.app, mei, 'GET', `${URL}/missing`)).status).toBe(403);
    const list = await ok<{ id: number; assetId: number; note: string }[]>(api(ctx.app, ctx.owner, 'GET', `${URL}/missing`));
    expect(list.map((m) => m.assetId).sort()).toEqual([x.id, y.id].sort());
    const row = (aid: number) => list.find((m) => m.assetId === aid)!;
    const body = { clientKey: randomUUID(), result: 'found', note: '二楼库房' };
    const found = () => api(ctx.app, ctx.owner, 'POST', `${URL}/missing/${row(x.id).id}/resolve`, body);
    expect((await ok(found())).replayed).toBe(false);
    expect((await ok(found())).replayed).toBe(true);
    expect(await ctx.sql`SELECT location, status FROM asset_cards WHERE id = ${x.id}`).toMatchObject([{ location: '二楼库房', status: 'in_use' }]);
    // 管资产、不能审批的人确认丢了：开一张等审批的报损，卡片先不动；再点一次不重复开
    const lost = () => post(coster, `${URL}/missing/${row(y.id).id}/resolve`, { result: 'lost', note: '问过没人见到' });
    await ok(lost());
    expect((await lost()).body.error.code).toBe('SCRAP_PENDING');
    const scraps = () => ctx.sql<{ id: number; status: string; reason: string }[]>`SELECT id, status, reason FROM asset_scrap_requests WHERE asset_id = ${y.id} ORDER BY id`;
    expect(await scraps()).toMatchObject([{ status: 'submitted', reason: expect.stringContaining('PC') }]);
    expect(await ctx.sql`SELECT status FROM asset_cards WHERE id = ${y.id}`).toMatchObject([{ status: 'in_use' }]);
    expect(await ok(api(ctx.app, ctx.owner, 'GET', `${URL}/missing`))).toMatchObject([{ assetId: y.id, resolution: 'lost', scrap: { status: 'submitted' } }]);
    expect((await result(id)).assets.find((a) => a.id === y.id && a.kind === 'fixed')).toMatchObject({ scrap: { status: 'submitted' } });
    // 又找到了：那张报损撤回，不会再被批成报废
    await ok(post(coster, `${URL}/missing/${row(y.id).id}/resolve`, { result: 'found', note: '仓库角落' }));
    expect(await scraps()).toMatchObject([{ status: 'cancelled' }]);
    expect(await ok(api(ctx.app, ctx.owner, 'GET', `${URL}/missing`))).toHaveLength(0);
    // 下一次盘点里又看到了的也一样
    const next = await start(mei, true);
    const miss = await open(next, 0);
    await ok(save(next, 0, { version: miss.spot.version, assets: miss.assets.map((a) => seen('fixed', a.id, a.id === y.id ? 'missing' : 'here')) }));
    await ok(submit(next));
    const [again] = await ok<{ id: number }[]>(api(ctx.app, ctx.owner, 'GET', `${URL}/missing`));
    await ok(post(coster, `${URL}/missing/${again!.id}/resolve`, { result: 'lost', note: '还是没有' }));
    const third = await start(mei, true);
    const back = await open(third, 0);
    await ok(save(third, 0, { version: back.spot.version, assets: back.assets.map((a) => seen('fixed', a.id, 'here')) }));
    expect((await scraps()).map((r) => r.status)).toEqual(['cancelled', 'cancelled']);
    const end = await result(id);
    expect(end.assets.find((a) => a.kind === 'virtual')).toMatchObject({ mark: { state: 'unused' }, status: 'active' });
  });

  it('扫到别的部门的设备：记下来、不改它的卡片，也不算进本部门的数', async () => {
    const other = await card('水吧冰箱', null, (await ctx.sql<{ id: number }[]>`SELECT id FROM departments WHERE name = '餐饮部'`)[0]!.id);
    const mine = await card('体重秤');
    const id = await start(mei, true);
    expect(await ok(api(ctx.app, mei, 'GET', `${URL}/find-asset?no=${other.no.toLowerCase()}`))).toMatchObject({ id: other.id, departmentName: '餐饮部' });
    const d = await open(id, 0);
    await ok(save(id, 0, { version: d.spot.version, assets: [seen('fixed', mine.id, 'here'), seen('fixed', other.id, 'here')] }));
    const r = await result(id);
    expect(r.groups).toEqual([{ name: '设备', total: 1, same: 1, diff: 0, left: 0 }]);
    expect(r.assets.find((a) => a.id === other.id)!.otherDepartment).toBe('餐饮部');
    expect(await ctx.sql`SELECT version FROM asset_cards WHERE id = ${other.id}`).toMatchObject([{ version: 1 }]);
  });

  it('多久盘一次：这一期没盘过的默认带上，盘过就不再带；总览按部门列；主管一期只提醒一次', async () => {
    expect([assetPeriodStart('2026-12-25', 3), assetPeriodStart('2026-03-31', 3), assetPeriodStart('2026-02-01', 1), assetPeriodStart('2026-12-01', 12)]).toEqual([
      '2026-10-01',
      '2026-01-01',
      '2026-02-01',
      '2026-01-01',
    ]);
    await ctx.sql`DELETE FROM stock_count_assets WHERE count_id IN (SELECT id FROM stock_counts)`;
    const c = await card('梳妆台');
    await material(5);
    const info = () => ok<DeptCounts>(api(ctx.app, mei, 'GET', `${URL}/departments/${bathId}`));
    expect((await info()).assets).toMatchObject({ total: 1, due: true });

    const head = await ctx.sql<{ id: number }[]>`UPDATE departments SET head_id = (SELECT id FROM staff WHERE username = 'pc-lan') WHERE id = ${bathId} RETURNING head_id AS id`;
    await ctx.sql`UPDATE settings SET value = value || '{"stocktakeDay":1}'::jsonb WHERE key = 'inventory_cycle_rules'`;
    await sweepCountReminders(ctx.sql, ctx.config.timezone);
    expect(await sweepCountReminders(ctx.sql, ctx.config.timezone)).toBe(0);
    const told = await ctx.sql`SELECT 1 FROM oa_notifications WHERE staff_id = ${head[0]!.id} AND title = '男宾部的设备和账号该盘点了'`;
    expect(told).toHaveLength(1);

    const r = await ok(post(mei, URL, { departmentId: bathId }));
    expect(r.count.withAssets).toBe(true);
    const id = r.count.id as number;
    const d = await open(id, 0);
    await ok(save(id, 0, { version: d.spot.version, lines: d.items.map(match), assets: [seen('fixed', c.id, 'here')] }));
    expect((await api(ctx.app, mei, 'GET', `${URL}/overview`)).status).toBe(403);
    const row = async () => (await ok<CountOverviewRow[]>(api(ctx.app, coster, 'GET', `${URL}/overview`))).find((x) => x.department.id === bathId)!;
    expect((await row()).open).toMatchObject({ spots: 1, done: 1 });
    await ok(submit(id));
    expect(await row()).toMatchObject({ open: null, last: { id }, assets: { due: false, lastOn: today } });
    expect((await info()).assets.due).toBe(false);
    expect((await ok(post(mei, URL, { departmentId: bathId }))).count.withAssets).toBe(false);
  });
});
