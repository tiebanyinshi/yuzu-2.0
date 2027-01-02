// 服务端的防护（8.1.3，docs/RESILIENCE_V813.md 第 3.5 节，WL8–WL10）：访问网段、过载保护、频率限制。
//
// 照 fastify/under-pressure（事件循环卡顿、超过有界等候能力时，在进入业务前回 503 + Retry-After）与
// fastify/fastify-rate-limit（令牌桶，超了回 429 + Retry-After）的做法自己写，没有引入它们：要按我们的会话算
// （门店几台电脑共用一个出口 IP，登录了的不能按 IP 限）、回我们的错误格式，而且这几种拒绝都发生在处理之前——
// 页面据此判断「确定没处理」，带原操作编号自动重发（WL5，src/client/lib/api.ts）。

import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import v8 from 'node:v8';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { decodedPath } from './paths';
import { getScryptShedCount } from '../auth/password';
import { isValidSessionTokenFormat, loginMark, SESSION_COOKIE } from '../auth/session';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * 凭设备钥匙认出的设备（对客按摩 APK，店主 2026-12-23）：读会话那一步写入设备的短标记；频率限制按设备算，
     * 不按 IP（门店几十台电视共用一个出口 IP）。随手编的钥匙认不出，照旧按 IP 算
     */
    deviceMark?: string;
    /** 登录成功签发会话后立即登记已知有效短标记（防止同 IP 冷却期阻断新会话） */
    allowSessionCookie?: (token: string) => void;
  }
}

export interface ProtectionConfig {
  /** 同时在处理的接口请求超过这个数，新来的回「系统正忙」；0 = 不看 */
  maxInFlight: number;
  /** 事件循环平均卡顿超过这么多毫秒（每秒算一次），新来的回「系统正忙」；0 = 不看 */
  maxLagMs: number;
  /** 连续三次采样达到这个内存占用百分比就拒绝新请求；0 = 不看 */
  maxMemoryPercent: number;
  /** 登录了的每个会话每分钟多少次；0 = 不限 */
  sessionPerMin: number;
  /** 没登录的每个 IP 每分钟多少次；0 = 不限 */
  ipPerMin: number;
  /** 密码校验类敏感接口（登录、改密、当场授权）每个 IP 每分钟多少次；0 = 不限 */
  authIpPerMin: number;
  /** 进程级 scrypt 密码校验最大并发数；0 = 不限 */
  scryptMaxConcurrent: number;
  /** 只有这些网段能用接口（ACCESS_ALLOW_CIDRS）；空 = 不限（默认，与 Z5 一致） */
  allowCidrs: string[];
}

export const DEFAULT_PROTECTION: ProtectionConfig = {
  maxInFlight: 256,
  maxLagMs: 1000,
  maxMemoryPercent: 90,
  sessionPerMin: 600,
  ipPerMin: 300,
  authIpPerMin: 60,
  scryptMaxConcurrent: 8,
  allowCidrs: [],
};

/** 从环境变量读；写错的数字、网段直接报错（启动不了比悄悄不生效好）。测试环境默认不看卡顿、内存及认证隔离（避免用例误判） */
export function loadProtectionConfig(env: NodeJS.ProcessEnv, appEnv: string): ProtectionConfig {
  const num = (name: string, fallback: number) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} 要写不小于 0 的整数（0 = 关掉），当前是「${raw}」`);
    return n;
  };
  const maxMemoryPercent = num('OVERLOAD_MAX_MEMORY_PERCENT', appEnv === 'test' ? 0 : DEFAULT_PROTECTION.maxMemoryPercent);
  if (maxMemoryPercent > 100) throw new Error('OVERLOAD_MAX_MEMORY_PERCENT 不能超过 100');
  const allowCidrs = (env.ACCESS_ALLOW_CIDRS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  buildAllowList(allowCidrs); // 写错的网段在启动时就报出来
  return {
    maxInFlight: num('OVERLOAD_MAX_INFLIGHT', DEFAULT_PROTECTION.maxInFlight),
    maxLagMs: num('OVERLOAD_MAX_LAG_MS', appEnv === 'test' ? 0 : DEFAULT_PROTECTION.maxLagMs),
    maxMemoryPercent,
    sessionPerMin: num('RATE_LIMIT_SESSION_PER_MIN', DEFAULT_PROTECTION.sessionPerMin),
    ipPerMin: num('RATE_LIMIT_IP_PER_MIN', DEFAULT_PROTECTION.ipPerMin),
    authIpPerMin: num('RATE_LIMIT_AUTH_IP_PER_MIN', appEnv === 'test' ? 0 : DEFAULT_PROTECTION.authIpPerMin),
    scryptMaxConcurrent: num('AUTH_SCRYPT_MAX_CONCURRENT', appEnv === 'test' ? 0 : DEFAULT_PROTECTION.scryptMaxConcurrent),
    allowCidrs,
  };
}

/** 「网段」写法：192.168.1.0/24、100.64.0.0/10、fd7a:115c:a1e0::/48，或者单个地址 */
export function buildAllowList(cidrs: string[]): BlockList | null {
  if (!cidrs.length) return null;
  const list = new BlockList();
  for (const raw of cidrs) {
    const [addr, bits] = raw.split('/') as [string, string | undefined];
    const family = isIP(addr);
    if (!family) throw new Error(`ACCESS_ALLOW_CIDRS 里「${raw}」不是地址或网段`);
    const type = family === 6 ? 'ipv6' : 'ipv4';
    if (bits === undefined) {
      list.addAddress(addr, type);
      continue;
    }
    const prefix = Number(bits);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > (family === 6 ? 128 : 32)) throw new Error(`ACCESS_ALLOW_CIDRS 里「${raw}」的前缀长度不对`);
    list.addSubnet(addr, prefix, type);
  }
  return list;
}

/** 来源地址在不在允许的网段里（IPv4 映射成 IPv6 的 ::ffff:a.b.c.d 按 IPv4 认） */
export function ipAllowed(list: BlockList, ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const addr = mapped ? mapped[1]! : ip;
  const family = isIP(addr);
  if (!family) return false;
  return list.check(addr, family === 6 ? 'ipv6' : 'ipv4');
}

/** 令牌桶：每个键最多攒 capacity 个，按每秒 refillPerSec 个补；只在内存里，重启清空 */
export class TokenBuckets {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
    /** 键太多（例如有人换着地址刷）时先丢最早的，内存有上限 */
    private readonly maxKeys = 20_000,
  ) {}

  take(key: string, now = Date.now()): { ok: true } | { ok: false; retryAfterSec: number } {
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxKeys) {
        const drop = Math.ceil(this.maxKeys / 10);
        let i = 0;
        for (const k of this.buckets.keys()) {
          if (i++ >= drop) break;
          this.buckets.delete(k);
        }
      }
      b = { tokens: this.capacity, at: now };
      this.buckets.set(key, b);
    } else {
      // 系统时间往回调（校时）时不倒扣：经过的时间按 0 算，否则这段时间里的会话都会被当成请求太频繁
      b.tokens = Math.min(this.capacity, b.tokens + (Math.max(0, now - b.at) / 1000) * this.refillPerSec);
      b.at = now;
    }
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((1 - b.tokens) / this.refillPerSec)) };
  }

  /** 早就补满的桶删掉（和新的一样） */
  sweep(now = Date.now()): void {
    const full = (this.capacity / this.refillPerSec) * 1000;
    for (const [k, b] of this.buckets) if (now - b.at > full) this.buckets.delete(k);
  }

  get size(): number {
    return this.buckets.size;
  }
}

/** 不受过载保护、频率限制、访问网段影响的：页面问「连不连得上」、健康检查 */
const PROBE_PATHS = new Set(['/api/ping', '/api/health', '/api/canteen/ping']);
/** 密码校验类敏感入口（POST）：在进入数据库与 scrypt 之前按来源 IP 独立 O(1) 限频 */
const AUTH_PATHS = new Set(['/api/auth/login', '/api/auth/change-password', '/api/auth/authorize', '/api/staffmp/auth/login', '/api/staffmp/auth/password']);
/** 访问网段放行的：供应商、对账链接（对外） */
const PUBLIC_PREFIX = '/api/public/';
/** 会话 Cookie 冷却期豁免路径：登录/退出不依赖旧会话，避免冷却期挡住重登或清 Cookie */
const COOLDOWN_EXEMPT_PATHS = new Set(['/api/auth/login', '/api/auth/logout']);
/** 会话 Cookie 冷却期豁免前缀：对外公开接口、服务端密钥通道与设备钥匙通道 */
const COOLDOWN_EXEMPT_PREFIXES = ['/api/public', '/api/erp/mall', '/api/lockers/bridge', '/api/room-terminal'];
/** 同一来源 IP 60 秒内发送超过该数量的未命中会话 Cookie 后短暂冷却 60 秒（只针对查库未命中的 Cookie，有界内存） */
const INVALID_COOKIE_MISS_LIMIT = 30;
const INVALID_COOKIE_WINDOW_MS = 60_000;
const INVALID_COOKIE_BLOCK_MS = 60_000;
/** 已知有效会话短标记保留时长（与默认 SESSION_TTL_HOURS=12 对齐）：仅存加盐双摘要 16 位短标记，有界 20,000 条 */
const KNOWN_SESSION_TTL_MS = 12 * 3600_000;
const INVALID_COOKIE_MAX_KEYS = 20_000;

export type SessionCookieVerdict = 'check' | 'invalid' | 'cooldown';

function trimMap<T>(map: Map<string, T>, maxKeys: number): void {
  if (map.size < maxKeys) return;
  const drop = Math.ceil(maxKeys / 10);
  let i = 0;
  for (const k of map.keys()) {
    if (i++ >= drop) break;
    map.delete(k);
  }
}

// 首屏、自动刷新和在岗报到碰到瞬时拥堵可以稍等。核价、按操作编号查回和其余写入不排队。
function canWait(method: string, path: string): boolean {
  if (method !== 'GET') return method === 'POST' && path === '/api/frontdesk/presence';
  return !path.startsWith(PUBLIC_PREFIX) && !path.endsWith('/checkout-preview') && !path.startsWith('/api/operations/') && !path.includes('/ops/');
}
const BURST_WAIT_MS = 400;

export interface ProtectionStats {
  inFlight: number;
  /** 长轮询里只是在等的（不占名额） */
  waiting: number;
  queued: number;
  lagMs: number;
  memoryPercent: number;
  memoryOverloaded: boolean;
  memoryShed: number;
  overloaded: boolean;
  shed: number;
  limited: number;
  /** 认证接口独立 IP 令牌桶拒绝数（已包含在 limited 中） */
  authLimited: number;
  /** scrypt 并发隔离舱拒绝数 */
  authShed: number;
  /** 畸形、负缓存或冷却期内跳过 resolveSession 查库的次数 */
  invalidCookieSkipped: number;
  denied: number;
}

export interface Protection {
  /** 第一道（在读会话之前）：访问网段、认证接口 IP 限频、过载保护，并记下同时在处理的请求数 */
  gate: (req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;
  /** 处理完（onResponse）或对方断开（onRequestAbort；连接关闭时 gate 里也挂了一次）：同时在处理的请求数减一（每个请求只减一次） */
  done: (req: FastifyRequest) => Promise<void>;
  /** 第二道（读完会话之后）：频率限制——登录了的按会话，没登录的按 IP */
  limit: (req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;
  /** 检查格式合法的 yuzu_sid 是否需跳过查库：无负缓存与冷却 IP 时 2ns 直接返回 'check'，不算哈希也不查 Map */
  checkSessionCookie: (ip: string, token: string, now?: number) => SessionCookieVerdict;
  /** 冷却期命中时统一回 429 RATE_LIMITED + Retry-After: 2（绝不回 401，防止同 IP 合法会话被前端误踢回登录页） */
  rejectSessionCooldown: (reply: FastifyReply) => FastifyReply;
  /** 记录一次查库结果（mark 为已算好的 loginMark(token)，避免重复哈希） */
  noteSessionLookup: (ip: string, mark: string, found: boolean, now?: number) => void;
  /** 记一次跳过 resolveSession 查库的请求 */
  noteInvalidCookieSkipped: () => void;
  /** 登录成功签发会话后立即登记已知有效短标记（防止同 IP 冷却期阻断新会话） */
  allowSessionCookie: (token: string, now?: number) => void;
  stats: () => ProtectionStats;
  close: () => void;
}

// 每秒采样，入口只读结果。堆只跟 V8 堆上限比；有进程上限时再计入 Buffer 等外部内存。
// RSS 可能在释放后仍居高不下，不能用它决定何时恢复。
function pressureMonitor(cfg: ProtectionConfig, drainQueue: () => void) {
  const resolution = 10;
  const h = cfg.maxLagMs > 0 ? monitorEventLoopDelay({ resolution }) : null;
  h?.enable();
  const constraint = cfg.maxMemoryPercent > 0 ? process.constrainedMemory() : 0;
  let lagMs = 0;
  let memoryPercent = 0;
  let highSamples = 0;
  const memoryOverloaded = () => highSamples >= 3;
  const busy = () => lagMs > cfg.maxLagMs || memoryOverloaded();
  function sample() {
    if (h) {
      const mean = h.mean / 1e6;
      lagMs = Number.isFinite(mean) ? Math.max(0, mean - resolution) : 0;
      h.reset();
    }
    if (cfg.maxMemoryPercent > 0) {
      const { used_heap_size: heap, heap_size_limit: limit, external_memory: external } = v8.getHeapStatistics();
      memoryPercent = 100 * Math.max(heap / limit, constraint > 0 ? (heap + external) / constraint : 0);
      highSamples = memoryPercent >= cfg.maxMemoryPercent ? highSamples + 1 : 0;
    }
    if (busy()) drainQueue();
  }
  const timer = h || cfg.maxMemoryPercent > 0 ? setInterval(sample, 1000) : undefined;
  timer?.unref();
  return {
    busy,
    memoryOverloaded,
    stats: () => ({ lagMs: Math.round(lagMs), memoryPercent: Math.round(memoryPercent), memoryOverloaded: memoryOverloaded() }),
    stop: () => {
      clearInterval(timer);
      h?.disable();
    },
  };
}

/** 每个请求怎么转成「只是在等」（gate 里登记） */
const parkers = new WeakMap<FastifyRequest, () => void>();
/** 长轮询开始等：不再占「同时在处理的请求」名额；重复调用没有影响 */
export const parkRequest = (req: FastifyRequest): void => parkers.get(req)?.();

export function createProtection(cfg: ProtectionConfig, rejectionCodes?: WeakMap<FastifyRequest, string>): Protection {
  function reject(reply: FastifyReply, status: number, code: string, message: string, retryAfterSec?: number): FastifyReply {
    rejectionCodes?.set(reply.request, code);
    if (retryAfterSec !== undefined) reply.header('retry-after', String(retryAfterSec));
    return reply.code(status).send({ error: { code, message } });
  }

  const allow = buildAllowList(cfg.allowCidrs);
  const sessions = cfg.sessionPerMin > 0 ? new TokenBuckets(cfg.sessionPerMin, cfg.sessionPerMin / 60) : null;
  const ips = cfg.ipPerMin > 0 ? new TokenBuckets(cfg.ipPerMin, cfg.ipPerMin / 60) : null;
  const authIps = cfg.authIpPerMin > 0 ? new TokenBuckets(cfg.authIpPerMin, cfg.authIpPerMin / 60) : null;
  const invalidCookieEnabled = cfg.ipPerMin > 0;
  const invalidMisses = invalidCookieEnabled ? new Map<string, { count: number; first: number }>() : null;
  const blockedInvalidIps = invalidCookieEnabled ? new Map<string, number>() : null;
  const invalidTokenMarks = invalidCookieEnabled ? new Map<string, number>() : null;
  const knownSessionMarks = invalidCookieEnabled ? new Map<string, number>() : null;
  const sweeper = setInterval(() => {
    const now = Date.now();
    sessions?.sweep(now);
    ips?.sweep(now);
    authIps?.sweep(now);
    if (invalidMisses) for (const [k, v] of invalidMisses) if (now - v.first > INVALID_COOKIE_WINDOW_MS || now < v.first) invalidMisses.delete(k);
    if (blockedInvalidIps) for (const [k, until] of blockedInvalidIps) if (until <= now) blockedInvalidIps.delete(k);
    if (invalidTokenMarks) for (const [k, until] of invalidTokenMarks) if (until <= now) invalidTokenMarks.delete(k);
    if (knownSessionMarks) for (const [k, until] of knownSessionMarks) if (until <= now) knownSessionMarks.delete(k);
  }, 60_000);
  sweeper.unref();
  let inFlight = 0;
  let waiting = 0;
  const scryptShedBase = getScryptShedCount();
  const counters = { shed: 0, memoryShed: 0, limited: 0, authLimited: 0, invalidCookieSkipped: 0, denied: 0 };
  // 首屏不能用光核价、写入、查回的名额。默认 256 并发时留 48 个，小实例仍按原比例留位。
  const reserve = Math.floor(cfg.maxInFlight / 16) + Math.min(32, Math.max(0, Math.floor((cfg.maxInFlight - 128) / 4)));
  const backgroundLimit = cfg.maxInFlight - reserve;
  const queueLimit = reserve ? Math.min(cfg.maxInFlight, 256) : 0;
  const queue = new Set<(admit: boolean) => void>();
  let background = 0;
  const counted = new WeakMap<FastifyRequest, boolean>();
  function drainQueue() {
    for (const wake of queue) wake(false);
  }
  const pressure = pressureMonitor(cfg, drainQueue);
  const overloaded = () => (cfg.maxInFlight > 0 && inFlight >= cfg.maxInFlight) || pressure.busy();
  const full = (low: boolean) => overloaded() || (low && reserve > 0 && background >= backgroundLimit);
  function admit(req: FastifyRequest, reply: FastifyReply, low: boolean) {
    inFlight++;
    if (low) background++;
    counted.set(req, low);
    // 流式返回中途断开也只减一次，长轮询挂起后立即让出名额。
    reply.raw.once('close', () => {
      release(req);
    });
    parkers.set(req, () => {
      if (!release(req)) return;
      waiting++;
      reply.raw.once('close', () => waiting--);
    });
  }
  function release(req: FastifyRequest) {
    const low = counted.get(req);
    if (low === undefined) return false;
    counted.delete(req);
    inFlight--;
    if (low) background--;
    // 同步占位再唤醒，连续多个响应结束也不会把同一名额交给两个请求。
    for (const wake of queue) {
      if (full(true)) break;
      wake(true);
    }
    return true;
  }
  function waitForSlot(req: FastifyRequest, reply: FastifyReply) {
    const deadline = performance.now() + BURST_WAIT_MS;
    return new Promise<boolean>((resolve) => {
      const stop = () => wake(false);
      const timer = setTimeout(stop, BURST_WAIT_MS);
      function wake(available: boolean) {
        if (!queue.delete(wake)) return;
        clearTimeout(timer);
        reply.raw.off('close', stop);
        if (reply.raw.destroyed || req.raw.aborted) {
          reply.hijack();
          resolve(false);
          return;
        }
        if (!available || performance.now() >= deadline) {
          resolve(false);
          return;
        }
        admit(req, reply, true);
        resolve(true);
      }
      queue.add(wake);
      reply.raw.once('close', stop);
    });
  }

  const checkSessionCookie: Protection['checkSessionCookie'] = (ip, token, now = Date.now()) => {
    if (!invalidTokenMarks || !blockedInvalidIps) return 'check';
    if (invalidTokenMarks.size === 0 && blockedInvalidIps.size === 0) return 'check';
    const mark = loginMark(token);
    if (invalidTokenMarks.size > 0) {
      const invalidUntil = invalidTokenMarks.get(mark);
      if (invalidUntil !== undefined) {
        if (invalidUntil > now) return 'invalid';
        invalidTokenMarks.delete(mark);
      }
    }
    if (blockedInvalidIps.size > 0) {
      const until = blockedInvalidIps.get(ip);
      if (until !== undefined) {
        if (until <= now) {
          blockedInvalidIps.delete(ip);
          return 'check';
        }
        if (knownSessionMarks && knownSessionMarks.size > 0) {
          const knownUntil = knownSessionMarks.get(mark);
          if (knownUntil !== undefined) {
            if (knownUntil > now) return 'check';
            knownSessionMarks.delete(mark);
          }
        }
        return 'cooldown';
      }
    }
    return 'check';
  };

  const rejectSessionCooldown: Protection['rejectSessionCooldown'] = (reply) => {
    counters.invalidCookieSkipped += 1;
    counters.limited += 1;
    reply.request.log.warn({ ip: reply.request.ip, path: decodedPath(reply.request.url) }, '同来源高频出现未知无效会话令牌，暂按限流拒绝');
    return reject(reply, 429, 'RATE_LIMITED', '请求太频繁，这次没有处理，请稍等几秒', 2);
  };

  return {
    async gate(req, reply) {
      const path = decodedPath(req.url);
      if (!path.startsWith('/api/') || PROBE_PATHS.has(path)) return undefined;
      if (allow && !path.startsWith(PUBLIC_PREFIX) && !ipAllowed(allow, req.ip)) {
        counters.denied += 1;
        req.log.warn({ ip: req.ip, path }, '不在允许的网段里，拒绝');
        return reject(reply, 403, 'ACCESS_DENIED', '这个网络不能使用系统（店主设了只有门店等指定的网络能用），请换到门店的网络再试');
      }
      if (authIps && req.method === 'POST' && AUTH_PATHS.has(path)) {
        const hit = authIps.take(`ip:${req.ip}`);
        if (!hit.ok) {
          counters.limited += 1;
          counters.authLimited += 1;
          req.log.warn({ ip: req.ip, path }, '认证接口请求太频繁，在进入数据库与密码校验前拒绝');
          return reject(reply, 429, 'RATE_LIMITED', '请求太频繁，这次没有处理，请稍等几秒', hit.retryAfterSec);
        }
      }
      // 冷却期未知合法格式 yuzu_sid 在占并发名额与查库前直接回 429 RATE_LIMITED（平时 blockedInvalidIps 为空，1ns 短路）
      if (blockedInvalidIps && blockedInvalidIps.size > 0 && (req.routeOptions?.url ?? '').startsWith('/api/')) {
        const token = req.cookies?.[SESSION_COOKIE];
        if (token && !COOLDOWN_EXEMPT_PATHS.has(path) && !COOLDOWN_EXEMPT_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`)) && isValidSessionTokenFormat(token)) {
          if (checkSessionCookie(req.ip, token) === 'cooldown') {
            return rejectSessionCooldown(reply);
          }
        }
      }
      const low = canWait(req.method, path);
      if (!full(low)) {
        admit(req, reply, low);
        return undefined;
      }
      if (low && !pressure.busy() && queue.size < queueLimit) {
        const entered = await waitForSlot(req, reply);
        if (reply.sent || reply.raw.destroyed || req.raw.aborted) {
          if (entered) release(req);
          if (!reply.sent) reply.hijack();
          return undefined;
        }
        if (entered) return undefined;
      }
      counters.shed += 1;
      if (pressure.memoryOverloaded()) counters.memoryShed += 1;
      req.log.warn({ inFlight, background, queued: queue.size, ...pressure.stats(), path }, '系统正忙，这次没处理');
      return reject(reply, 503, 'OVERLOADED', '系统正忙，这次没有处理，页面会自动稍后再试', 2);
    },

    async done(req) {
      release(req);
    },

    async limit(req, reply) {
      const path = decodedPath(req.url);
      if (!path.startsWith('/api/') || PROBE_PATHS.has(path)) return undefined;
      const token = req.hasSession ? req.cookies[SESSION_COOKIE] : undefined;
      const device = token ? undefined : req.deviceMark;
      const hit = token ? sessions?.take(`s:${createHash('sha256').update(token).digest('base64url').slice(0, 22)}`) : device ? sessions?.take(`d:${device}`) : ips?.take(`ip:${req.ip}`);
      if (!hit || hit.ok) return undefined;
      counters.limited += 1;
      req.log.warn({ ip: req.ip, path, session: Boolean(token), device: Boolean(device) }, '请求太频繁，这次没处理');
      return reject(reply, 429, 'RATE_LIMITED', '请求太频繁，这次没有处理，请稍等几秒', hit.retryAfterSec);
    },

    checkSessionCookie,

    rejectSessionCooldown,

    noteSessionLookup(ip, mark, found, now = Date.now()) {
      if (!invalidMisses || !blockedInvalidIps || !invalidTokenMarks || !knownSessionMarks) return;
      if (found) {
        // 复用外层已计算的 loginMark(token)（零额外哈希）；已登记且有效期尚余一半以上时跳过写入
        invalidTokenMarks.delete(mark);
        const existing = knownSessionMarks.get(mark);
        if (existing === undefined || existing - now < KNOWN_SESSION_TTL_MS / 2) {
          trimMap(knownSessionMarks, INVALID_COOKIE_MAX_KEYS);
          knownSessionMarks.set(mark, now + KNOWN_SESSION_TTL_MS);
        }
        return;
      }
      knownSessionMarks.delete(mark);
      // 先记单令牌负缓存：同一个过期/伪造 Cookie 反复发来时不再重复查库，也不累计进 IP 的「不同无效令牌」计数
      const prevInvalid = invalidTokenMarks.get(mark);
      if (prevInvalid !== undefined && prevInvalid > now) return;
      trimMap(invalidTokenMarks, INVALID_COOKIE_MAX_KEYS);
      invalidTokenMarks.set(mark, now + INVALID_COOKIE_BLOCK_MS);

      const entry = invalidMisses.get(ip);
      if (!entry || now - entry.first > INVALID_COOKIE_WINDOW_MS || now < entry.first) {
        trimMap(invalidMisses, INVALID_COOKIE_MAX_KEYS);
        invalidMisses.set(ip, { count: 1, first: now });
        return;
      }
      entry.count += 1;
      if (entry.count >= INVALID_COOKIE_MISS_LIMIT) {
        invalidMisses.delete(ip);
        trimMap(blockedInvalidIps, INVALID_COOKIE_MAX_KEYS);
        blockedInvalidIps.set(ip, now + INVALID_COOKIE_BLOCK_MS);
      }
    },

    noteInvalidCookieSkipped() {
      counters.invalidCookieSkipped += 1;
    },

    allowSessionCookie(token, now = Date.now()) {
      if (!invalidTokenMarks || !knownSessionMarks) return;
      const mark = loginMark(token);
      invalidTokenMarks.delete(mark);
      trimMap(knownSessionMarks, INVALID_COOKIE_MAX_KEYS);
      knownSessionMarks.set(mark, now + KNOWN_SESSION_TTL_MS);
    },

    stats() {
      return { inFlight, waiting, queued: queue.size, ...pressure.stats(), overloaded: overloaded(), ...counters, authShed: getScryptShedCount() - scryptShedBase };
    },

    close() {
      drainQueue();
      clearInterval(sweeper);
      pressure.stop();
    },
  };
}
