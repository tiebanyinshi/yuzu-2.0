import { describe, expect, it } from 'vitest';
// @ts-expect-error 工具脚本使用原生 .mjs
import { compareLoad } from '../scripts/compare-load.mjs';

function sample(seed: string, p95 = 50) {
  const timing = { p50: 2, p95: 9, p99: 30 };
  const routes = ['POST /api/frontdesk/checkins', 'POST /api/frontdesk/visits/:id/charges', 'GET /api/frontdesk/checkout-preview', 'POST /api/frontdesk/checkouts'].map((route) => ({
    route,
    count: 100,
    ...timing,
  }));
  routes.push({ route: 'GET /api/board', count: 9600, ...timing });
  return {
    ok: true,
    consistent: true,
    seed,
    tills: 10,
    tillsDone: 10,
    users: 1000,
    acceptedPages: 1000,
    ramp: 25,
    secs: 20,
    completed: 100,
    attempts: 100,
    pending: 0,
    unfinished: 0,
    started: 10000,
    all: { count: 10000, ...timing },
    sales: { count: 100, p50: 20, p95, p99: 500 },
    errors: {},
    routes,
    elapsedMs: 46000,
  };
}

describe('收银整单性能对照', () => {
  it('只允许相同收银间隔的压测互相比，旧文件对应原 1500 毫秒上限', () => {
    const old = sample('a');
    const continuous = { ...old, tillPauseMs: 0 };
    expect(compareLoad([old], [{ ...old, tillPauseMs: 1500 }]).pairs).toBe(1);
    expect(compareLoad([continuous], [continuous]).pairs).toBe(1);
    expect(() => compareLoad([old], [continuous])).toThrow(/收银间隔/);
    expect(() => compareLoad([continuous, sample('b')], [continuous, sample('b')])).toThrow(/收银间隔/);
    for (const v of [null, -1, '0', 0.5, 60001]) {
      const x = { ...old, tillPauseMs: v };
      expect(() => compareLoad([x], [x])).toThrow(/收银间隔/);
    }
  });
  it('快速轮询不能掩盖整单变慢。按种子计算各对差值，不能把两列中位数直接相减', () => {
    const a = [sample('a', 50), sample('b', 100), sample('c', 60)];
    const b = [sample('c', 65), sample('a', 80), sample('b', 103)];
    b[0]!.elapsedMs = 47000;
    const report = compareLoad(a, b);
    expect(report).toMatchObject({ pairs: 3, minimumSales: 100 });
    expect(report.rows[0]).toEqual({ label: '整单 P95', before: 60, after: 80, change: 5, worse: 3 });
    expect(report.rows).toContainEqual(expect.objectContaining({ label: '普通请求 P95', change: 0, worse: 0 }));
    expect(report.rows).toContainEqual(expect.objectContaining({ label: '每秒结清', change: 0, worse: 1 }));
  });
  it('首单和后续单分别对照，保留全样本和吞吐变差的方向', () => {
    const x = { ...sample('x'), firstSales: { count: 10, p50: 30, p95: 400, p99: 500 }, laterSales: { count: 90, p50: 20, p95: 42, p99: 60 } };
    const y = { ...x, elapsedMs: 47000, firstSales: { ...x.firstSales, p95: 490 }, laterSales: { ...x.laterSales, p95: 37 } };
    const { rows } = compareLoad([x], [y]);
    expect(rows).toContainEqual(expect.objectContaining({ label: '整单 P95', change: 0 }));
    expect(rows).toContainEqual(expect.objectContaining({ label: '每秒结清', worse: 1 }));
    expect(rows).toContainEqual(expect.objectContaining({ label: '每台首单 P95', change: 90, worse: 1 }));
    expect(rows).toContainEqual(expect.objectContaining({ label: '后续整单 P95', change: -5, worse: 0 }));
    expect(rows).toContainEqual(expect.objectContaining({ label: '后续整单 P99', after: 60 }));
    for (const bad of [
      { firstSales: null },
      { firstSales: { ...x.firstSales, count: 9 } },
      { laterSales: null },
      { laterSales: { ...x.laterSales, count: 91 } },
      { laterSales: { ...x.laterSales, p99: 1 } },
    ]) {
      expect(() => compareLoad([x], [{ ...x, ...bad }])).toThrow(/样本/);
    }
  });
  it('含旧版时保留原比较。只有首单时不把空样本当成零毫秒', () => {
    const r = { ...sample('a'), tills: 100, tillsDone: 100 };
    const first = { ...r, firstSales: r.sales, laterSales: null };
    const old = { ...r, seed: 'b' };
    const mixed = compareLoad([first, old], [first, old]);
    expect(mixed.rows).toEqual(compareLoad([r], [r]).rows);
    const only = compareLoad([first], [first]);
    expect(only.rows).toContainEqual(expect.objectContaining({ label: '每台首单 P99', after: 500 }));
    expect(only.rows).not.toContainEqual(expect.objectContaining({ label: '后续整单 P95' }));
    expect(() => compareLoad([first], [{ ...first, laterSales: { ...r.sales, count: 0 } }])).toThrow(/后续/);
    expect(() => compareLoad([first], [{ ...r, firstSales: r.sales }])).toThrow(/后续/);
  });
  it('同组种子唯一，不能挑掉失败轮次或拼接不同负载', () => {
    const x = sample('x'),
      y = sample('y');
    expect(() => compareLoad([], [])).toThrow();
    expect(() => compareLoad([x, y], [x])).toThrow();
    expect(() => compareLoad([x, x], [x, y])).toThrow(/重复/);
    expect(() => compareLoad([x], [y])).toThrow(/种子/);
    expect(() => compareLoad([x, y], [x, { ...y, ramp: 6 }])).toThrow(/一致/);
    expect(() => compareLoad([x, y], [x, { ...y, ok: false }])).toThrow();
  });
  it('空样本、错账、漏单、失败和缺少步骤都不能产出比较', () => {
    const r = sample('x');
    for (const bad of [
      { consistent: false },
      { submitted: 101, stored: 100, unacknowledged: 0 },
      { submitted: 100, stored: 101, unacknowledged: 1 },
      { submitted: 100, stored: 100, unacknowledged: 1 },
      { unacknowledged: 0 },
      { errors: { 拒绝: 1 } },
      { unfinished: 1 },
      { pending: 1 },
      { attempts: 101 },
      { tillsDone: 9 },
      { acceptedPages: 999 },
      { sales: null },
      { elapsedMs: 0 },
      { sales: { ...r.sales, p95: NaN } },
      { sales: { ...r.sales, p99: 42 } },
      { sales: { ...r.sales, count: 0 } },
      { routes: r.routes.slice(1) },
      { routes: [r.routes[1], ...r.routes.slice(1)] },
    ]) {
      expect(() => compareLoad([r], [{ ...r, ...bad }])).toThrow();
      expect(() => compareLoad([{ ...r, ...bad }], [r])).toThrow();
    }
  });
});
