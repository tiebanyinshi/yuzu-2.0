import type { ApiErrorBody } from '@shared/types';
import { NOT_APPLIED_CODES } from '@shared/resilience';
import { clearActionFailure, isSilentWriteRequest, NOT_SENT_FAILURE_CODES, notifyActionFailure, type ActionFailureCause } from './actionFailure';
import { noteProblem } from './clientLog';
import { connectionSnapshot, ensureReachable, noteNetworkFailure, noteResponse, requestSeq } from './connection';
import { noteServerTime } from './serverClock';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
    /** 服务器说多久以后再试（Retry-After） */
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

/**
 * 结果不确定：请求超时、断网，或写请求遇到服务器出错（5xx）——服务端可能已经提交了事务、只是读结果或回复时出错，
 * 是否已处理未知，需要按操作编号查回结果，不能当作被拒绝（v0.7.23：Codex 在 main v0.7.22 上报的 P1）。
 */
export class UncertainError extends Error {
  constructor(readonly reason: 'timeout' | 'network' | 'server' | 'offline') {
    super(
      reason === 'timeout'
        ? '服务器长时间没有响应'
        : reason === 'network'
          ? '网络连接中断'
          : reason === 'offline'
            ? '连不上服务器（网络断了或很慢），这次没有发出去；填的内容还在，网络恢复后再提交'
            : '服务器出了点问题，这次提交可能已经生效，请刷新核对后再决定是否重做',
    );
  }
}

/**
 * 连不上服务器，这次请求**没有发出去**（8.1.3 WL4）。算作「结果不确定」的一种，没改过的页面照旧按待确认处理（不会出错）；
 * 第一次提交时调用方可以用 notSentAsRejection 改成「明确没处理」——但从「结果待确认」里重提时不行：之前那次可能已经生效。
 */
export class OfflineError extends UncertainError {
  constructor() {
    super('offline');
    if (connectionSnapshot().state === 'upgrading') this.message = '系统升级期间这次没有发出去，请在升级结束后核对';
  }
}

/** 第一次提交（这个操作编号之前从没发出去过）被「没发出去」挡下：等同被明确拒绝，调用方删掉本机的待确认记录、留着填的内容 */
export function notSentAsRejection(error: unknown): unknown {
  return error instanceof OfflineError ? new ApiError(0, 'OFFLINE', error.message) : error;
}

/** 服务端明确没有处理（被拒绝，或系统忙、太频繁、过载这三种自动重发也没成，或附件存储不可用）：本机的待确认记录可以删，表单留着 */
export function isRejected(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status < 500 || error.code === 'OVERLOADED' || error.code === 'BLOB_STORE_UNAVAILABLE');
}

/** 服务器明确没处理、可以原样自动重发的（8.1.3 WL5）：系统忙（等锁、死锁、串行化冲突）、请求太频繁、系统正忙 */
const NOT_APPLIED = new Set<string>(NOT_APPLIED_CODES);
const isNotApplied = (error: unknown): error is ApiError => error instanceof ApiError && NOT_APPLIED.has(error.code);
const MAX_RESENDS = 3;
const RESEND_BUDGET_MS = 12_000;

/** 页面数据（React Query）要不要再取：明确的拒绝不再取；上面那三种在请求里已经重发过，不再叠一层（只在一层重试） */
export function shouldRetryQuery(count: number, error: unknown): boolean {
  if (error instanceof ApiError && (error.status < 500 || isNotApplied(error))) return false;
  return count < 2;
}

/** 页面数据重试的间隔：1、2 秒……最多 15 秒，带随机（AWS《Exponential Backoff And Jitter》） */
export const queryRetryDelay = (attempt: number) => Math.round(Math.min(1000 * 2 ** attempt, 15_000) * (0.5 + Math.random() * 0.5));

type Listener = (error: ApiError) => void;
const authListeners = new Set<Listener>();
/** 会话失效（401）或需要修改密码时通知全局。 */
export function onAuthError(fn: Listener): () => void {
  authListeners.add(fn);
  return () => {
    authListeners.delete(fn);
  };
}

type RequestOptions = { timeoutMs?: number; keepalive?: boolean; cache?: RequestCache; headers?: Record<string, string>; silent?: boolean; pendingRetry?: boolean };

/** 曾出现结果不确定（超时/断网中断/5xx）的幂等键集合：同一会话内按原编号重提若遇断网或系统忙，绝不误报「确定未生效」 */
const MAX_UNCERTAIN_KEYS = 200;
const uncertainKeys = new Set<string>();

function idempotencyKeyOf(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const rec = body as Record<string, unknown>;
  for (const field of ['clientKey', 'idempotencyKey', 'opKey', 'eventKey', 'requestId']) {
    const val = rec[field];
    if (typeof val === 'string' && val.length >= 8) return val;
  }
  return null;
}

function rememberUncertainKey(key: string | null) {
  if (!key) return;
  uncertainKeys.delete(key);
  uncertainKeys.add(key);
  if (uncertainKeys.size > MAX_UNCERTAIN_KEYS) {
    const oldest = uncertainKeys.values().next().value;
    if (oldest !== undefined) uncertainKeys.delete(oldest);
  }
}

/** 仅单测重置用：清空本会话记录的不确定操作编号 */
export function resetUncertainKeysForTest() {
  uncertainKeys.clear();
}

/** 空闲自动刷新要等整笔写入结束，包括发出前的联网检查和明确拒绝后的重试等待。 */
let writesInFlight = 0;
export const pendingWrites = (): number => writesInFlight;

/** 只取一次操作编号和内容，等待重试期间表单可能已变。序列化异常沿用原来的请求异常处理。 */
function requestBody(body: unknown): string | undefined {
  try {
    return JSON.stringify(body);
  } catch {
    noteNetworkFailure();
    throw new UncertainError('network');
  }
}

/**
 * 发一个请求。服务器明确没处理的三种（系统忙、请求太频繁、系统正忙）原样自动重发：照 Retry-After，没有就 0.5、1、2 秒左右，
 * 最多再发 3 次、总共 12 秒内；断网、超时、5xx 的写请求不自动重发（照旧「结果待确认」，由员工决定）。
 */
export async function request<T>(
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  body?: unknown,
  /** keepalive：页面关掉、切走时发的请求也让浏览器发完（草稿自动保存用；请求体超过 64 KB 时浏览器会拒绝，当作没发出去） */
  options: RequestOptions = {},
): Promise<T> {
  const write = method !== 'GET';
  const reqKey = write ? idempotencyKeyOf(body) : null;
  if (write) writesInFlight += 1;
  try {
    const init: RequestInit = {
      method,
      credentials: 'same-origin',
      // 写入禁止跟随跳转，避免再次发送或误认落地页的成功。
      redirect: write ? 'error' : 'follow',
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...options.headers },
      body: requestBody(body),
      ...(options.keepalive ? { keepalive: true } : {}),
      ...(options.cache ? { cache: options.cache } : {}),
    };
    const result = await requestWithRetries<T>(url, init, options.timeoutMs);
    if (reqKey) uncertainKeys.delete(reqKey);
    if (write && !options.keepalive && !options.silent && !isSilentWriteRequest(method, url)) clearActionFailure();
    return result;
  } catch (error) {
    if (write) {
      const hadPriorUncertain = Boolean(options.pendingRetry || (reqKey && uncertainKeys.has(reqKey)));
      if (error instanceof UncertainError && !(error instanceof OfflineError)) rememberUncertainKey(reqKey);
      if (!options.keepalive && !options.silent) {
        const cause = actionFailureCauseOf(error);
        if (cause) notifyActionFailure(method, url, cause, hadPriorUncertain ? { pendingRetry: true } : undefined);
      }
    }
    throw error;
  } finally {
    if (write) writesInFlight -= 1;
  }
}

function actionFailureCauseOf(error: unknown): ActionFailureCause | null {
  if (error instanceof OfflineError) return { type: 'offline' };
  if (error instanceof UncertainError) return { type: 'uncertain', reason: error.reason === 'offline' ? 'network' : error.reason };
  if (error instanceof ApiError && NOT_SENT_FAILURE_CODES.has(error.code)) return { type: 'rejected', code: error.code, message: error.message };
  return null;
}

async function requestWithRetries<T>(url: string, init: RequestInit, timeoutMs?: number): Promise<T> {
  // 设备休眠时单调时钟可能暂停，设备校时时墙钟可能回拨。任一计时超限就不再重发。
  const started = Date.now();
  const startedMono = performance.now();
  const elapsed = () => Math.max(Date.now() - started, performance.now() - startedMono);
  let rejection: ApiError | undefined;
  for (let attempt = 0; ; attempt++) {
    // 已经判定连不上：读取等自动恢复，提交才当场再问一次，问不到就不发（明确告诉员工没发出去，不等满 15 秒）
    if (!(await ensureReachable(init.method === 'GET'))) throw new OfflineError();
    // 后台定时器可能晚醒，联网检查也会耗时。真正重发前再核对一次，超期保留上次明确的拒绝。
    if (rejection && elapsed() > RESEND_BUDGET_MS) throw rejection;
    try {
      return await sendOnce<T>(url, init, timeoutMs);
    } catch (error) {
      if (!isNotApplied(error) || attempt >= MAX_RESENDS) throw error;
      rejection = error;
      const floor = error.retryAfterMs;
      // 重启时整批首屏读取一起收到 2 秒后再试。下限之后再把这些读请求分散开，写入、限频和普通锁冲突沿用原来的节奏。
      const spread = init.method === 'GET' && error.code === 'OVERLOADED' && floor !== undefined ? Math.min(1000, floor / 2) : 0;
      const wait = floor === undefined ? Math.round(500 * 2 ** attempt * (0.5 + Math.random())) : floor + (spread ? Math.round(spread * Math.random()) : 0);
      if (elapsed() + wait > RESEND_BUDGET_MS) throw error;
      noteProblem('retry', `${error.message}（${url.split('?')[0]}，${(wait / 1000).toFixed(1)} 秒后自动重发）`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

async function sendOnce<T>(url: string, init: RequestInit, timeoutMs = 15_000): Promise<T> {
  const { method } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // 发出去时的断网信号序号：回来时又有过断网信号的，回应不算连上的证据（connection.ts 的 signalSeq）
  const sentSeq = requestSeq();
  const startedMono = performance.now();
  let res: Response;
  let receivedMono: number;
  let receivedAt: number;
  let data: unknown;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
    // fetch 在收到响应头时就会完成。读完正文才算成功，半截的成功回包不能丢掉原操作编号。
    receivedMono = performance.now();
    receivedAt = Date.now();
    try {
      data = await res.json();
    } catch (error) {
      // 非 JSON 的错误页仍按 HTTP 状态处理（含 401 通知、网关错误和写请求 5xx）。
      if (res.ok || controller.signal.aborted) throw error;
    }
  } catch {
    noteNetworkFailure();
    throw new UncertainError(controller.signal.aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) {
    noteResponse(sentSeq);
    const serverTime = (data as { serverTime?: unknown } | null)?.serverTime;
    if (typeof serverTime === 'string') {
      const rttMs = Math.max(0, receivedMono - startedMono);
      noteServerTime(serverTime, receivedAt - rttMs / 2, { rttMs, sampleMonoMs: receivedMono - rttMs / 2 });
    }
    return data as T;
  }

  const payload = data as ApiErrorBody | undefined;
  // fetch 不会自动跟随所有 3xx（例如 300），这些响应也不能证明写入被拒绝。
  if (method !== 'GET' && res.status >= 300 && res.status < 400) {
    noteNetworkFailure();
    throw new UncertainError('network');
  }
  const retryAfter = Number(res.headers.get('retry-after'));
  const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined;
  // yuzu 自己的过载保护（8.1.3）：请求一进来就拒了，确定没处理
  if (res.status === 503 && payload?.error?.code === 'OVERLOADED') {
    noteResponse(sentSeq);
    throw new ApiError(503, 'OVERLOADED', payload.error.message, undefined, retryAfterMs);
  }
  // 附件存储不可用（QM14 S2，docs/BLOB_OFFLOAD.md 第 4.6 节）：只在登记以前（事务外）写库外时回，确定没登记；不自动重发（卷修好以前重发也一样）
  if (res.status === 503 && payload?.error?.code === 'BLOB_STORE_UNAVAILABLE') {
    noteResponse(sentSeq);
    throw new ApiError(503, 'BLOB_STORE_UNAVAILABLE', payload.error.message, payload.error.details, retryAfterMs);
  }
  // 网关、断网的 502 / 503 / 504 算网络问题；读请求遇到 yuzu 自己回的 503（带错误码，例如门店没配会员码）按错误显示原因（v0.7.25）
  if ((res.status === 502 || res.status === 503 || res.status === 504) && !(method === 'GET' && payload?.error?.code)) {
    noteNetworkFailure();
    throw new UncertainError('network');
  }
  noteResponse(sentSeq);
  // 写请求遇到服务器出错（500 等）：事务可能已经提交（例如登记后读结果失败），不能当作被拒绝。
  // 带操作编号的页面按「结果待确认」处理：保留原编号与原请求，查回、按原内容重新提交或确认作废
  if (method !== 'GET' && res.status >= 500) throw new UncertainError('server');
  const error = new ApiError(res.status, payload?.error?.code ?? 'HTTP_ERROR', payload?.error?.message ?? `请求失败（${res.status}）`, payload?.error?.details, retryAfterMs);
  if (res.status === 401 || error.code === 'PASSWORD_CHANGE_REQUIRED' || error.code === 'POSITION_REQUIRED') {
    if (!url.startsWith('/api/auth/login')) authListeners.forEach((fn) => fn(error));
  }
  throw error;
}

export const api = {
  /** timeoutMs：长轮询（康美养生页的呼叫弹窗，服务端最多等 20 秒）要比默认的 15 秒长 */
  get: <T>(url: string, options?: { timeoutMs?: number; cache?: RequestCache }) => request<T>('GET', url, undefined, options),
  post: <T>(url: string, body?: unknown, options?: { timeoutMs?: number; headers?: Record<string, string>; silent?: boolean; pendingRetry?: boolean }) => request<T>('POST', url, body ?? {}, options),
  put: <T>(url: string, body: unknown, options?: { timeoutMs?: number; keepalive?: boolean; silent?: boolean; pendingRetry?: boolean }) => request<T>('PUT', url, body, options),
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '发生未知错误';
}
