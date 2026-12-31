// 收银台大团（31–500 人）分片读取、焦点优先、窗口按需加载、并发门控、错误态与上限常量纯规则单测（不需要数据库）。
// 覆盖：店主 2026-12-31 现场复现的 51 人同行组中栏卡死问题及全链路对齐发卡台 500 人上限规则。

import { describe, expect, it } from 'vitest';
import { AWAY_BATCH_MAX } from '../src/shared/away-lock';
import { MAX_PRESENCE_TARGETS } from '../src/shared/desk-presence';
import { MAX_BATCH_VISITS, MAX_CHECKIN_GUESTS, MAX_CHECKOUT_PAYMENTS, MAX_CHECKOUT_UNSTARTED_SESSIONS, MAX_GROUP_CHECKOUT_VISITS } from '../src/shared/frontdesk';
import {
  activeVisitBatchIndices,
  AUTO_FULL_LOAD_MAX,
  BATCH_WINDOW_RADIUS,
  createConcurrencyGate,
  dedupeVisitIds,
  findFocusChunkIndex,
  MAX_CONCURRENT_VISIT_BATCHES,
  planVisitBatchOrder,
  resolveChunkStatus,
  shouldUsePostForIds,
  splitVisitBatches,
  VISIT_BATCH_CHUNK_SIZE,
} from '../src/client/features/frontdesk/visitBatchPlan';

describe('收银台大团上限常量一致性', () => {
  it('收银台全链路大团上限对齐发卡台 500 人，且与单批读取分片上限 30 明确区分', () => {
    expect(MAX_CHECKIN_GUESTS).toBe(500);
    expect(MAX_GROUP_CHECKOUT_VISITS).toBe(MAX_CHECKIN_GUESTS);
    expect(AWAY_BATCH_MAX).toBe(MAX_GROUP_CHECKOUT_VISITS);
    expect(MAX_PRESENCE_TARGETS).toBe(MAX_GROUP_CHECKOUT_VISITS);
    expect(MAX_BATCH_VISITS).toBe(30);
    expect(VISIT_BATCH_CHUNK_SIZE).toBe(MAX_BATCH_VISITS);
    expect(MAX_CHECKOUT_PAYMENTS).toBeGreaterThanOrEqual(MAX_GROUP_CHECKOUT_VISITS * 3);
    expect(MAX_CHECKOUT_UNSTARTED_SESSIONS).toBeGreaterThanOrEqual(MAX_GROUP_CHECKOUT_VISITS * 10);
    expect(MAX_CONCURRENT_VISIT_BATCHES).toBe(2);
  });
});

describe('中栏连续账单分片与优先级规则', () => {
  it('dedupeVisitIds 保序去重并过滤非正整数', () => {
    expect(dedupeVisitIds([10, 20, 10, 0, -3, 1.5, 30, 20])).toEqual([10, 20, 30]);
    expect(dedupeVisitIds([])).toEqual([]);
  });

  it('splitVisitBatches 按每批 30 张切分 51 人与 500 人大团', () => {
    expect(splitVisitBatches([])).toEqual([]);
    const ids30 = Array.from({ length: 30 }, (_, i) => i + 1);
    expect(splitVisitBatches(ids30)).toHaveLength(1);

    const ids51 = Array.from({ length: 51 }, (_, i) => i + 100);
    const chunks51 = splitVisitBatches(ids51);
    expect(chunks51.map((c) => c.length)).toEqual([30, 21]);
    expect(chunks51.flat()).toEqual(ids51);

    const ids500 = Array.from({ length: 500 }, (_, i) => i + 1);
    const chunks500 = splitVisitBatches(ids500);
    expect(chunks500).toHaveLength(17);
    expect(chunks500.slice(0, 16).every((c) => c.length === 30)).toBe(true);
    expect(chunks500[16]).toHaveLength(20);
    expect(chunks500.flat()).toEqual(ids500);
  });

  it('焦点手牌所在批次始终排在第 0 位，其余由近到远排序', () => {
    const chunks = splitVisitBatches(Array.from({ length: 150 }, (_, i) => i + 1)); // 5 批：[1..30], [31..60], [61..90], [91..120], [121..150]
    expect(findFocusChunkIndex(chunks, 75)).toBe(2);
    expect(planVisitBatchOrder(chunks, 75)).toEqual([2, 1, 3, 0, 4]);
    expect(findFocusChunkIndex(chunks, 150)).toBe(4);
    expect(planVisitBatchOrder(chunks, 150)).toEqual([4, 3, 2, 1, 0]);
    expect(findFocusChunkIndex(chunks, null)).toBe(0);
    expect(planVisitBatchOrder(chunks, 9999)).toEqual([0, 1, 2, 3, 4]);
  });

  it('51 人团（≤ 90）平滑全量激活；150 人超大团仅激活焦点邻域窗口 + 已解锁/置顶批次', () => {
    const chunks51 = splitVisitBatches(Array.from({ length: 51 }, (_, i) => i + 1));
    expect([...activeVisitBatchIndices(chunks51, { focusId: 45, lazy: true })].sort((a, b) => a - b)).toEqual([0, 1]);
    expect(AUTO_FULL_LOAD_MAX).toBe(90);
    expect(BATCH_WINDOW_RADIUS).toBe(1);

    const chunks150 = splitVisitBatches(Array.from({ length: 150 }, (_, i) => i + 1)); // 5 批
    // 焦点在第 0 批 → 只加载 0、1 批
    expect([...activeVisitBatchIndices(chunks150, { focusId: 12, lazy: true })].sort((a, b) => a - b)).toEqual([0, 1]);
    // 焦点在第 2 批 → 只加载 1、2、3 批
    expect([...activeVisitBatchIndices(chunks150, { focusId: 75, lazy: true })].sort((a, b) => a - b)).toEqual([1, 2, 3]);
    // 解锁第 4 批 + 加入本单的外部手牌落在第 0 批 → 全部纳入
    expect(
      [
        ...activeVisitBatchIndices(chunks150, {
          focusId: 75,
          lazy: true,
          unlockedChunks: new Set([4]),
          pinnedIds: new Set([5]),
        }),
      ].sort((a, b) => a - b),
    ).toEqual([0, 1, 2, 3, 4]);
    // 非 lazy 模式全部激活
    expect([...activeVisitBatchIndices(chunks150, { focusId: 12, lazy: false })].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  it('shouldUsePostForIds 在 30 张以内走 GET，超过 30 张走 POST 防 URL 超长', () => {
    expect(shouldUsePostForIds(Array.from({ length: 1 }, (_, i) => i + 1))).toBe(false);
    expect(shouldUsePostForIds(Array.from({ length: 30 }, (_, i) => i + 1))).toBe(false);
    expect(shouldUsePostForIds(Array.from({ length: 31 }, (_, i) => i + 1))).toBe(true);
    expect(shouldUsePostForIds(Array.from({ length: 500 }, (_, i) => i + 1))).toBe(true);
  });
});

describe('错误态判定与并发门控', () => {
  it('resolveChunkStatus 绝不把报错当成 loading，支持重试切回 loading', () => {
    expect(resolveChunkStatus({ enabled: true, hasData: true, isError: false, isPending: false, isFetching: false })).toBe('ready');
    expect(resolveChunkStatus({ enabled: false, hasData: false, isError: false, isPending: true, isFetching: false })).toBe('idle');
    expect(resolveChunkStatus({ enabled: true, hasData: false, isError: false, isPending: true, isFetching: true })).toBe('loading');
    // 关键回归：报错停止拉取后必须进入 error，展示失败原因与重试按钮
    expect(resolveChunkStatus({ enabled: true, hasData: false, isError: true, isPending: false, isFetching: false })).toBe('error');
    // 点重试正在重新拉取时切回 loading
    expect(resolveChunkStatus({ enabled: true, hasData: false, isError: true, isPending: false, isFetching: true })).toBe('loading');
  });

  it('createConcurrencyGate 严格限并发 ≤ 2，且高优先级（焦点批）优先出队', async () => {
    const gate = createConcurrencyGate(2);
    let maxSeen = 0;
    const started: string[] = [];
    const resolvers: Record<string, () => void> = {};

    const spawn = (name: string, priority = false) =>
      gate.run(
        () =>
          new Promise<string>((resolve) => {
            started.push(name);
            maxSeen = Math.max(maxSeen, gate.inFlight());
            resolvers[name] = () => resolve(name);
          }),
        priority,
      );

    const p1 = spawn('b1');
    const p2 = spawn('b2');
    const p3 = spawn('b3');
    const pFocus = spawn('focus', true);
    const p4 = spawn('b4');

    // 前两个占满 2 并发，其余排队
    expect(started).toEqual(['b1', 'b2']);
    expect(gate.inFlight()).toBe(2);

    // 放行 b1 后，高优先级的 focus 必须先于 b3 启动
    resolvers.b1!();
    await p1;
    expect(started).toEqual(['b1', 'b2', 'focus']);

    resolvers.b2!();
    await p2;
    expect(started).toEqual(['b1', 'b2', 'focus', 'b3']);

    resolvers.focus!();
    await pFocus;
    expect(started).toEqual(['b1', 'b2', 'focus', 'b3', 'b4']);

    resolvers.b3!();
    resolvers.b4!();
    await Promise.all([p3, p4]);
    expect(maxSeen).toBe(2);
    expect(gate.inFlight()).toBe(0);
  });

  it('createConcurrencyGate 在排队期间收到 AbortSignal 时直接取消，不浪费后续请求槽位', async () => {
    const gate = createConcurrencyGate(1);
    const started: string[] = [];
    let releaseFirst!: () => void;
    const p1 = gate.run(
      () =>
        new Promise<string>((resolve) => {
          started.push('first');
          releaseFirst = () => resolve('first');
        }),
    );
    const ac = new AbortController();
    const pCancelled = gate.run(
      async () => {
        started.push('cancelled');
        return 'cancelled';
      },
      false,
      ac.signal,
    );
    const p2 = gate.run(async () => {
      started.push('second');
      return 'second';
    });

    ac.abort();
    await expect(pCancelled).rejects.toThrow();
    releaseFirst();
    expect(await p1).toBe('first');
    expect(await p2).toBe('second');
    expect(started).toEqual(['first', 'second']);
    expect(gate.inFlight()).toBe(0);
  });
});
