import { describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import { checkoutMatches, latencies, loadResults, verifySales, loadDish, reconcileCheckouts } from '../scripts/load-results.mjs';

describe('容量验收', () => {
  it('所有发出的结清请求都要查库，回包中断或落库记录缺明细不能报告相符', () => {
    const receipts = [{ key: 'a', id: 1, visit: 2, amount: 3000 }];
    const paid = { client_key: 'a', id: '1', visit_id: '2', total_amount: '3000', paid_amount: '3000', status: 'completed' };
    const lost = { ...paid, id: '2', client_key: 'b', visit_id: '3' };
    expect(reconcileCheckouts([], [], [])).toEqual({ submitted: 0, stored: 0, unacknowledged: 0, consistent: true });
    expect(reconcileCheckouts(['a'], receipts, [paid])).toEqual({ submitted: 1, stored: 1, unacknowledged: 0, consistent: true });
    expect(reconcileCheckouts(['a', 'b'], receipts, [paid, lost])).toEqual({ submitted: 2, stored: 2, unacknowledged: 1, consistent: false });
    expect(reconcileCheckouts(['b'], [], [{ ...lost, visit_id: null }])).toEqual({ submitted: 1, stored: 1, unacknowledged: 1, consistent: false });
    for (const keys of [['a', 'b'], ['a', 'a'], ['b']]) expect(reconcileCheckouts(keys, receipts, [paid]).consistent).toBe(false);
    expect(reconcileCheckouts(['a'], receipts, [paid, paid]).consistent).toBe(false);
  });
  it('单独累计每台办理整单的时间，失败也计入忙时，重复结算不重复计时', () => {
    const run = loadResults();
    const a = run.beginSale(0);
    const b = run.beginSale(1);
    a();
    b('核价');
    const out = run.summary(2);
    expect(out.tillBusyMs).toBeGreaterThanOrEqual(out.sales.p50);
    b();
    expect(run.summary(2).tillBusyMs).toBe(out.tillBusyMs);
    expect(out.completed).toBe(1);
    expect(out.ok).toBe(false);
  });
  it('无普通请求、没有结完单、只有开牌时都不能报达标', () => {
    const run = loadResults();
    expect(run.summary(0).ok).toBe(false);
    run.begin('读看板')();
    expect(run.summary(0).ok).toBe(true);
    expect(run.summary(1).ok).toBe(false);
    const settle = run.beginSale();
    expect(run.summary(1)).toMatchObject({ ok: false, unfinished: 1, completed: 0 });
    settle();
    expect(run.summary(1)).toMatchObject({ ok: true, unfinished: 0, completed: 1 });
    expect(run.summary(2).ok).toBe(false);
  });
  it('按每台开始的第一笔分组，慢台还没完成时快台可以先结两笔', () => {
    const run = loadResults();
    run.begin('读看板')();
    const slow = run.beginSale(0);
    run.beginSale(1)();
    const later = run.beginSale(1);
    later();
    later();
    expect(run.summary(2)).toMatchObject({ ok: false, unfinished: 1, firstSales: { count: 1 }, laterSales: { count: 1 } });
    slow();
    expect(run.summary(2)).toMatchObject({ ok: true, completed: 3, sales: { count: 3 }, firstSales: { count: 2 }, laterSales: { count: 1 } });
  });
  it('首单失败不能拿后续单顶替，也不能忽略失败', () => {
    const run = loadResults();
    run.begin('读看板')();
    run.beginSale(0)('挂账');
    run.beginSale(0)();
    expect(run.summary(1)).toMatchObject({ ok: false, completed: 1, firstSales: null, laterSales: { count: 1 } });
  });
  it('断连等重复信号只记一次，业务拒绝、未完成和失败长轮询不被快速成功淹没', () => {
    const run = loadResults();
    for (let i = 0; i < 100; i++) run.begin('读看板')();
    const slow = run.begin('结账');
    const poll = run.begin('等消息', true);
    expect(run.summary(0)).toMatchObject({ ok: false, pending: 1, waiting: 1 });
    slow('409');
    slow('断开');
    expect(run.summary(0)).toMatchObject({ ok: false, started: 101, pending: 0, waiting: 1, all: { count: 101 }, errors: { '结账 409': 1 } });
    poll('503');
    expect(run.summary(0).errors).toEqual({ '结账 409': 1, '等消息 503': 1 });
    expect(run.summary(0)).toMatchObject({ ok: false, polls: 1, waiting: 0, all: { count: 101 } });
  });
  it('即使其余结清成功，有一单中断仍失败', () => {
    const run = loadResults();
    run.begin('接待')();
    run.beginSale()();
    run.beginSale()('挂账');
    expect(run.summary(1)).toMatchObject({ ok: false, attempts: 2, completed: 1, unfinished: 0, errors: { '收银中断 挂账': 1 } });
  });
  it('结账必须是本次来访、已结清、核对金额一致', () => {
    const sale = { id: 7, status: 'completed', totalAmount: 3000, bills: [{ visitId: 20 }] };
    expect(checkoutMatches(sale, 20, 3000)).toBe(true);
    for (const result of [null, {}, { ...sale, status: 'voided' }, { ...sale, totalAmount: 3001 }, { ...sale, bills: [{ visitId: 21 }] }, { ...sale, bills: [...sale.bills, ...sale.bills] }])
      expect(checkoutMatches(result, 20, 3000)).toBe(false);
  });
  it('空样本无百分位。按至少 95% 在 1 秒内判断，不对阈值先取整', () => {
    expect(latencies([])).toBeNull();
    const samples = Array(19).fill(1000);
    expect(latencies([1200, ...samples])).toMatchObject({ count: 20, p95: 1000, p99: 1200 });
    expect(latencies([1000.1, 1200, ...samples.slice(1)]).p95).toBe(1000.1);
  });

  it('每位用户完成首屏，每台收银至少完成一笔，不能用同一台的多笔顶替', () => {
    const run = loadResults();
    run.begin('读看板')();
    run.beginSale(0)();
    run.beginSale(0)();
    expect(run.summary(2, 1).ok).toBe(false);
    run.pageReady();
    expect(run.summary(2, 1).ok).toBe(false);
    run.beginSale(1)();
    expect(run.summary(2, 1).ok).toBe(true);
  });
  it('用落库的单据按操作编号核对，查回少一笔、回包重复、错来访、错金额、状态变化都不通过', () => {
    const receipts = [{ key: 'x', id: 1, visit: 2, amount: 3000 }];
    const row = { client_key: 'x', id: '1', visit_id: '2', total_amount: '3000', paid_amount: '3000', status: 'completed' };
    expect(verifySales(receipts, [row])).toBe(true);
    expect(verifySales(receipts, [])).toBe(false);
    expect(verifySales([...receipts, ...receipts], [row, row])).toBe(false);
    for (const changed of [{ client_key: 'y' }, { id: 2 }, { visit_id: 3 }, { total_amount: 2999 }, { paid_amount: 0 }, { status: 'voided' }])
      expect(verifySales(receipts, [{ ...row, ...changed }])).toBe(false);
  });
  it('装入压测菜品时把 bigint 转为安全整数，不能把字符串发去挂账', () => {
    expect(loadDish({ id: '12', price: '1800' })).toEqual({ id: 12, price: 1800 });
    for (const row of [null, {}, { id: '9007199254740993', price: '1' }, { id: '1', price: '-10' }]) expect(() => loadDish(row)).toThrow();
  });
});
