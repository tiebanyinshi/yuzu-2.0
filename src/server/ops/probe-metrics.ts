// 操作探针的内存计数（进化线 E18，docs/EVOLUTION.md「探针」一节）：员工用起来时接口和页面出了什么问题。
// 只在这个进程的内存里按小时记、留 48 小时（重启清零），不进数据库、不记请求内容：
//   · 接口：按路由（Fastify 的路由写法，如 /api/members/:id，不含编号）记次数、耗时分布（算最慢 5%）、4xx 按错误码、5xx；
//   · 同一操作编号重提：写请求体里的 clientKey / idempotencyKey / opKey 第二次出现时按路由记一次（编号本身只在内存里认，不输出）；
//   · 页面报错：按「报错信息（打码）+ 页面」聚合计数（client-errors.ts 报上来的）。
// app.ts 的 onResponse 钩子调 recordResponse，每次只是几次 Map 读写；汇总由 probe-report.ts 取。

import { maskText } from '@shared/mask';

/** 耗时分档（毫秒）：P95 取所在档的上限。溢出档沿用两倍的排序值，报告只能写超过末档，不能当成上限 */
export const LATENCY_BOUNDS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000] as const;
const KEEP_HOURS = 48;
const MAX_ROUTES_PER_HOUR = 600;
const MAX_CLIENT_ERRORS_PER_HOUR = 300;
const MAX_KEYS = 20_000;

interface RouteStat {
  count: number;
  hist: number[];
  codes4xx: Map<string, number>;
  count5xx: number;
  unavailable?: Map<string, number>;
  resubmits: number;
}
interface HourBucket {
  hour: number;
  routes: Map<string, RouteStat>;
  clientErrors: Map<string, { message: string; path: string; count: number }>;
}

const buckets: HourBucket[] = [];
/** 见过的操作编号（插入顺序即先后，满了丢最早的） */
const seenKeys = new Map<string, true>();

const hourOf = (ms: number) => Math.floor(ms / 3_600_000);

function bucketAt(now: number): HourBucket {
  const hour = hourOf(now);
  let b = buckets[buckets.length - 1];
  if (!b || b.hour !== hour) {
    b = { hour, routes: new Map(), clientErrors: new Map() };
    buckets.push(b);
    while (buckets.length && buckets[0]!.hour <= hour - KEEP_HOURS) buckets.shift();
  }
  return b;
}

function opKeyOf(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  for (const k of ['clientKey', 'idempotencyKey', 'opKey']) {
    const v = b[k];
    if (typeof v === 'string' && v.length >= 8 && v.length <= 64) return v;
  }
  return null;
}

export interface ResponseSample {
  method: string;
  /** 路由写法（req.routeOptions.url）；没有匹配到接口的为空 */
  route: string | null;
  status: number;
  ms: number;
  /** 错误码（AppError 的 code）；没有时按状态码记 */
  code?: string | null;
  body?: unknown;
}

export function recordResponse(s: ResponseSample, now = Date.now()): void {
  const b = bucketAt(now);
  const key = `${s.method} ${s.route ?? '（没有这个接口）'}`;
  let r = b.routes.get(key);
  if (!r) {
    if (b.routes.size >= MAX_ROUTES_PER_HOUR) return;
    r = { count: 0, hist: Array.from({ length: LATENCY_BOUNDS.length + 1 }, () => 0), codes4xx: new Map(), count5xx: 0, resubmits: 0 };
    b.routes.set(key, r);
  }
  r.count += 1;
  let i = LATENCY_BOUNDS.findIndex((x) => s.ms <= x);
  if (i < 0) i = LATENCY_BOUNDS.length;
  r.hist[i]! += 1;
  if (s.status >= 500) {
    r.count5xx += 1;
    if (s.status === 503) {
      const code = s.code && /^[A-Z][A-Z0-9_]{1,40}$/.test(s.code) ? s.code : 'HTTP_503';
      const counts = (r.unavailable ??= new Map());
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
  } else if (s.status >= 400) {
    const code = s.code || (s.status === 409 ? 'BUSY' : `HTTP_${s.status}`);
    r.codes4xx.set(code, (r.codes4xx.get(code) ?? 0) + 1);
  }
  if (s.method !== 'GET' && s.method !== 'HEAD') {
    const k = opKeyOf(s.body);
    if (k) {
      if (seenKeys.has(k)) r.resubmits += 1;
      else {
        seenKeys.set(k, true);
        if (seenKeys.size > MAX_KEYS) seenKeys.delete(seenKeys.keys().next().value!);
      }
    }
  }
}

/** 页面报错按「报错信息 + 页面」聚合；报错信息先打码（手机号、证件号） */
export function recordClientError(message: string, path: string, now = Date.now()): void {
  const b = bucketAt(now);
  const m = maskText(message).slice(0, 200);
  const p = path.split('?')[0]!.slice(0, 120);
  const key = `${m}\u0000${p}`;
  const cur = b.clientErrors.get(key);
  if (cur) cur.count += 1;
  else if (b.clientErrors.size < MAX_CLIENT_ERRORS_PER_HOUR) b.clientErrors.set(key, { message: m, path: p, count: 1 });
}

export interface RouteSummary {
  route: string;
  count: number;
  p95Ms: number;
  errors4xx: number;
  errors5xx: number;
  resubmits: number;
}
export interface OpsMemorySummary {
  /** 内存里最早的一小时（进程启动或 48 小时前） */
  since: string | null;
  hours: number;
  totals: { requests: number; errors4xx: number; errors5xx: number; resubmits: number };
  busiest: RouteSummary[];
  slowest: RouteSummary[];
  codes4xx: { code: string; count: number; routes: string[] }[];
  routes5xx: { route: string; count: number }[];
  /** 5xx 的子集。只记服务暂时不可用的路由、错误码和次数。 */
  unavailable: { route: string; code: string; count: number }[];
  /** 改设置类的接口（/api/admin/… 与路径里带 settings / rules / config 的写请求）保存失败 */
  configSaveFailures: { route: string; code: string; count: number }[];
  /** 「结果待确认」以后用原编号查回结果的次数（GET …/ops/:key、…/by-key/:key 这一类） */
  pendingLookups: { route: string; count: number }[];
  resubmitRoutes: { route: string; count: number }[];
  clientErrors: { message: string; path: string; count: number }[];
}

function p95(hist: number[]): number {
  const total = hist.reduce((a, b) => a + b, 0);
  if (!total) return 0;
  const target = Math.ceil(total * 0.95);
  let acc = 0;
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i]!;
    if (acc >= target) return i < LATENCY_BOUNDS.length ? LATENCY_BOUNDS[i]! : LATENCY_BOUNDS[LATENCY_BOUNDS.length - 1]! * 2;
  }
  return 0;
}

const isConfigWrite = (key: string) => {
  const [method, path = ''] = key.split(' ');
  return method !== 'GET' && method !== 'HEAD' && (path.startsWith('/api/admin/') || /settings|rules|config/i.test(path));
};
const isPendingLookup = (key: string) =>
  key.startsWith('GET ') &&
  (/\/(ops|by-key|meal-entry-ops|wait-ops|bill-ops|order-ops|operations)\/.*:key$/.test(key) || key === 'GET /api/concierge/ops/:id' || key === 'GET /api/frontdesk/master-tags/ops/:eventKey');

const top = <T>(list: T[], n: number, by: (x: T) => number) => [...list].sort((a, b) => by(b) - by(a)).slice(0, n);

/** 最近 hours 小时（含当前这一小时）的汇总 */
export function opsMemorySummary(hours = 24, now = Date.now(), n = 10): OpsMemorySummary {
  const from = hourOf(now) - hours + 1;
  const picked = buckets.filter((b) => b.hour >= from);
  const routes = new Map<string, RouteStat>();
  const clientErrors = new Map<string, { message: string; path: string; count: number }>();
  for (const b of picked) {
    for (const [k, r] of b.routes) {
      let m = routes.get(k);
      if (!m) routes.set(k, (m = { count: 0, hist: Array.from({ length: LATENCY_BOUNDS.length + 1 }, () => 0), codes4xx: new Map(), count5xx: 0, resubmits: 0 }));
      m.count += r.count;
      r.hist.forEach((v, i) => (m!.hist[i]! += v));
      for (const [c, v] of r.codes4xx) m.codes4xx.set(c, (m.codes4xx.get(c) ?? 0) + v);
      m.count5xx += r.count5xx;
      if (r.unavailable) {
        const counts = (m.unavailable ??= new Map());
        for (const [code, count] of r.unavailable) counts.set(code, (counts.get(code) ?? 0) + count);
      }
      m.resubmits += r.resubmits;
    }
    for (const [k, e] of b.clientErrors) {
      const cur = clientErrors.get(k);
      if (cur) cur.count += e.count;
      else clientErrors.set(k, { ...e });
    }
  }
  const sum = (r: RouteStat) => [...r.codes4xx.values()].reduce((a, b) => a + b, 0);
  const list: RouteSummary[] = [...routes.entries()].map(([route, r]) => ({ route, count: r.count, p95Ms: p95(r.hist), errors4xx: sum(r), errors5xx: r.count5xx, resubmits: r.resubmits }));
  const codes = new Map<string, { count: number; routes: Map<string, number> }>();
  const unavailable: OpsMemorySummary['unavailable'] = [];
  const configFails: { route: string; code: string; count: number }[] = [];
  for (const [route, r] of routes) {
    for (const [code, count] of r.unavailable ?? []) unavailable.push({ route, code, count });
    for (const [c, v] of r.codes4xx) {
      if (!codes.has(c)) codes.set(c, { count: 0, routes: new Map() });
      const e = codes.get(c)!;
      e.count += v;
      e.routes.set(route, (e.routes.get(route) ?? 0) + v);
      if (isConfigWrite(route)) configFails.push({ route, code: c, count: v });
    }
    if (r.count5xx && isConfigWrite(route)) configFails.push({ route, code: 'INTERNAL', count: r.count5xx });
  }
  return {
    since: picked.length ? new Date(picked[0]!.hour * 3_600_000).toISOString() : null,
    hours,
    totals: {
      requests: list.reduce((a, r) => a + r.count, 0),
      errors4xx: list.reduce((a, r) => a + r.errors4xx, 0),
      errors5xx: list.reduce((a, r) => a + r.errors5xx, 0),
      resubmits: list.reduce((a, r) => a + r.resubmits, 0),
    },
    busiest: top(list, n, (r) => r.count),
    // 次数太少的最慢 5% 没有意义：至少 5 次
    slowest: top(
      list.filter((r) => r.count >= 5),
      n,
      (r) => r.p95Ms,
    ),
    codes4xx: top(
      [...codes.entries()].map(([code, e]) => ({ code, count: e.count, routes: top([...e.routes.entries()], 3, (x) => x[1]).map((x) => x[0]) })),
      n * 2,
      (x) => x.count,
    ),
    routes5xx: top(
      list.filter((r) => r.errors5xx).map((r) => ({ route: r.route, count: r.errors5xx })),
      n,
      (x) => x.count,
    ),
    unavailable: top(unavailable, n, (x) => x.count),
    configSaveFailures: top(configFails, n * 2, (x) => x.count),
    pendingLookups: top(
      list.filter((r) => isPendingLookup(r.route)).map((r) => ({ route: r.route, count: r.count })),
      n,
      (x) => x.count,
    ),
    resubmitRoutes: top(
      list.filter((r) => r.resubmits).map((r) => ({ route: r.route, count: r.resubmits })),
      n,
      (x) => x.count,
    ),
    clientErrors: top([...clientErrors.values()], n * 2, (x) => x.count),
  };
}

/** 用例用：清空内存计数 */
export function resetOpsMetrics(): void {
  buckets.length = 0;
  seenKeys.clear();
}
