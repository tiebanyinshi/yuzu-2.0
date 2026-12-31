// 收银台大团手牌批量读取分片、优先级、窗口按需加载与并发门控纯规则（不依赖 React / DOM，方便纯单元测试）。
//
// 背景（店主 2026-12-31 现场复现）：发卡台上限已放开至 MAX_CHECKIN_GUESTS（500），但单次 GET /api/frontdesk/visits/batch
// 上限为 MAX_BATCH_VISITS（30）；超过 30 人的同行组必须按每批 ≤ 30 张自动分片请求，且：
//   1. 优先加载包含当前焦点手牌的批次，确保焦点手牌的会员可用储值条（mine）首屏立即可用；
//   2. ≤ AUTO_FULL_LOAD_MAX（90 人，如 51 人团只分 2 批）平滑低并发全量加载，无需手动点击；
//   3. > AUTO_FULL_LOAD_MAX（超大团 100–500 人）只自动加载焦点所在批次及前后邻域窗口，其余批次等滚入视口或点「加载这一批」再取，避免 DOM 爆炸；
//   4. 全局并发度限制在 MAX_CONCURRENT_VISIT_BATCHES（2），绝不瞬间发射十几个并发请求触发服务端 protect.ts 的 429 / 503。

import { MAX_BATCH_VISITS } from '@shared/frontdesk';

/** 单次 GET /api/frontdesk/visits/batch 每批张数上限（与服务端 MAX_BATCH_VISITS 一致） */
export const VISIT_BATCH_CHUNK_SIZE = MAX_BATCH_VISITS;

/** 超过此张数的同行组在中栏启用窗口按需加载（≤ 90 人如 51 人团只分 2–3 批，平滑自动全量加载） */
export const AUTO_FULL_LOAD_MAX = MAX_BATCH_VISITS * 3;

/** 窗口按需模式下，围绕焦点手牌所在批次前后各预加载几批（radius = 1 → 最多 3 批 = 90 张） */
export const BATCH_WINDOW_RADIUS = 1;

/** 同一时刻最多并发几个 visits/batch 请求（低并发防打满连接池与触发 429 RATE_LIMITED） */
export const MAX_CONCURRENT_VISIT_BATCHES = 2;

/**
 * 传入的手牌编号数是否超过 GET 安全长度阈值（> 30 张走 POST JSON，≤ 30 张沿用 GET 完全向后兼容）。
 */
export function shouldUsePostForIds(ids: readonly number[], threshold = MAX_BATCH_VISITS): boolean {
  return ids.length > threshold;
}

/** 去重并过滤非法来访编号，保持原顺序 */
export function dedupeVisitIds(ids: readonly number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 按固定大小拆成多个批次（每批长度 1..chunkSize） */
export function splitVisitBatches(ids: readonly number[], chunkSize = VISIT_BATCH_CHUNK_SIZE): number[][] {
  const size = Math.max(1, Math.floor(chunkSize));
  const unique = dedupeVisitIds(ids);
  const chunks: number[][] = [];
  for (let i = 0; i < unique.length; i += size) {
    chunks.push(unique.slice(i, i + size));
  }
  return chunks;
}

/** 查找焦点手牌落在第几个批次；找不到或没有焦点时回退到第 0 批 */
export function findFocusChunkIndex(chunks: readonly (readonly number[])[], focusId: number | null | undefined): number {
  if (chunks.length === 0) return -1;
  if (focusId == null) return 0;
  const idx = chunks.findIndex((c) => c.includes(focusId));
  return idx >= 0 ? idx : 0;
}

/**
 * 按离焦点批次的远近排序批次下标：含焦点手牌的那一批排第 0 位，随后按距离由近到远（at - 1, at + 1, at - 2, at + 2…）。
 */
export function planVisitBatchOrder(chunks: readonly (readonly number[])[], focusId: number | null | undefined): number[] {
  if (chunks.length === 0) return [];
  const at = findFocusChunkIndex(chunks, focusId);
  const order: number[] = [at];
  for (let d = 1; order.length < chunks.length; d += 1) {
    if (at - d >= 0) order.push(at - d);
    if (at + d < chunks.length) order.push(at + d);
  }
  return order;
}

/**
 * 计算当前应该激活请求的批次下标集合：
 *   · lazy = false 或总张数 ≤ fullLimit（默认 90）：全部批次自动激活；
 *   · lazy = true 且总张数 > fullLimit（超大团）：仅激活焦点邻域 [at - radius, at + radius]、已手动/滚动解锁的批次，以及含 pinnedIds（如加入本单的外部手牌）的批次。
 */
export function activeVisitBatchIndices(
  chunks: readonly (readonly number[])[],
  opts: {
    focusId?: number | null;
    lazy?: boolean;
    unlockedChunks?: ReadonlySet<number>;
    pinnedIds?: ReadonlySet<number>;
    fullLimit?: number;
    radius?: number;
  } = {},
): Set<number> {
  const out = new Set<number>();
  if (chunks.length === 0) return out;
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const fullLimit = opts.fullLimit ?? AUTO_FULL_LOAD_MAX;
  if (!opts.lazy || total <= fullLimit) {
    for (let i = 0; i < chunks.length; i += 1) out.add(i);
    return out;
  }
  const at = findFocusChunkIndex(chunks, opts.focusId);
  const radius = Math.max(0, opts.radius ?? BATCH_WINDOW_RADIUS);
  for (let i = Math.max(0, at - radius); i <= Math.min(chunks.length - 1, at + radius); i += 1) {
    out.add(i);
  }
  if (opts.unlockedChunks) {
    for (const idx of opts.unlockedChunks) {
      if (idx >= 0 && idx < chunks.length) out.add(idx);
    }
  }
  if (opts.pinnedIds && opts.pinnedIds.size > 0) {
    for (let i = 0; i < chunks.length; i += 1) {
      if (chunks[i]!.some((id) => opts.pinnedIds!.has(id))) out.add(i);
    }
  }
  return out;
}

export type VisitChunkStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * 根据单批查询状态判定批次（及批内手牌）展示态：
 * 绝不把报错当成 loading（避免永远卡在「正在取这张手牌的明细…」）。
 */
export function resolveChunkStatus(state: { enabled: boolean; hasData: boolean; isError: boolean; isPending: boolean; isFetching: boolean }): VisitChunkStatus {
  if (state.hasData) return 'ready';
  if (!state.enabled) return 'idle';
  if (state.isError && !state.isFetching) return 'error';
  if (state.isPending || state.isFetching) return 'loading';
  return state.isError ? 'error' : 'loading';
}

export interface ConcurrencyGate {
  /** 在并发门控内执行任务；priority = true 时排到等待队列最前（用于焦点批次优先）；支持 AbortSignal 跳过已取消的排队任务 */
  run: <T>(task: () => Promise<T>, priority?: boolean, signal?: AbortSignal) => Promise<T>;
  /** 当前正在执行的任务数（供测试观测） */
  inFlight: () => number;
}

const abortedError = () => {
  const err = new Error('已取消读取');
  err.name = 'AbortError';
  return err;
};

/**
 * 轻量并发门控：限制同时在飞请求数 ≤ limit，支持高优先级任务插队与排队期取消，
 * 确保大团分片读取不会同时发射十几个 HTTP 请求打满连接池或触发服务端 429 限频，切牌时已排队的旧批直接丢弃。
 */
export function createConcurrencyGate(limit: number): ConcurrencyGate {
  const cap = Math.max(1, Math.floor(limit));
  let active = 0;
  type Queued = { run: () => void; cancel: () => void };
  const highQueue: Queued[] = [];
  const normalQueue: Queued[] = [];

  const pump = () => {
    while (active < cap) {
      const next = highQueue.shift() ?? normalQueue.shift();
      if (!next) break;
      active += 1;
      next.run();
    }
  };

  return {
    run<T>(task: () => Promise<T>, priority = false, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) return Promise.reject(abortedError());
      return new Promise<T>((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          const q = priority ? highQueue : normalQueue;
          const i = q.indexOf(entry);
          if (i >= 0) q.splice(i, 1);
          reject(abortedError());
        };
        const start = () => {
          signal?.removeEventListener('abort', onAbort);
          if (settled || signal?.aborted) {
            active -= 1;
            if (!settled) {
              settled = true;
              reject(abortedError());
            }
            pump();
            return;
          }
          settled = true;
          let pending: Promise<T>;
          try {
            pending = Promise.resolve(task());
          } catch (err) {
            active -= 1;
            pump();
            reject(err);
            return;
          }
          pending.then(
            (val) => {
              active -= 1;
              pump();
              resolve(val);
            },
            (err) => {
              active -= 1;
              pump();
              reject(err);
            },
          );
        };
        const entry: Queued = { run: start, cancel: onAbort };
        if (active < cap) {
          active += 1;
          start();
        } else {
          signal?.addEventListener('abort', onAbort, { once: true });
          if (priority) highQueue.push(entry);
          else normalQueue.push(entry);
        }
      });
    },
    inFlight: () => active,
  };
}
