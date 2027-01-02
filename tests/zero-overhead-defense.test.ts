// 零性能损耗服务端防护（#75）：认证接口独立 O(1) 令牌桶、scrypt 并发隔离舱、
// 畸形与高频无效 yuzu_sid 快速过滤、Slowloris 超时收紧及统计计数（不需要数据库）。
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { configureScryptBulkhead, getScryptBulkheadStats, hashPassword, verifyPassword } from '../src/server/auth/password';
import { isValidSessionTokenFormat, loginMark } from '../src/server/auth/session';
import { AppError } from '../src/server/lib/errors';
import { HTTP_CONNECTIONS_CHECK_INTERVAL_MS, HTTP_HEADERS_TIMEOUT_MS, HTTP_KEEP_ALIVE_TIMEOUT_MS, HTTP_REQUEST_TIMEOUT_MS, baseServerOptions, installErrorHandler } from '../src/server/lib/http-kit';
import { DEFAULT_PROTECTION, createProtection, loadProtectionConfig } from '../src/server/lib/protect';

const randomToken = () => randomBytes(32).toString('base64url');

afterEach(() => {
  configureScryptBulkhead(0);
});

describe('配置校验与默认值（RATE_LIMIT_AUTH_IP_PER_MIN / AUTH_SCRYPT_MAX_CONCURRENT）', () => {
  it('生产与测试环境默认值区分正确，支持显式 0 关闭与非法值启动报错', () => {
    expect(loadProtectionConfig({}, 'production')).toEqual(DEFAULT_PROTECTION);
    expect(DEFAULT_PROTECTION.authIpPerMin).toBe(60);
    expect(DEFAULT_PROTECTION.scryptMaxConcurrent).toBe(8);
    expect(loadProtectionConfig({}, 'test')).toMatchObject({ authIpPerMin: 0, scryptMaxConcurrent: 0, maxLagMs: 0, maxMemoryPercent: 0 });
    expect(loadProtectionConfig({ RATE_LIMIT_AUTH_IP_PER_MIN: '0', AUTH_SCRYPT_MAX_CONCURRENT: '0' }, 'production')).toMatchObject({
      authIpPerMin: 0,
      scryptMaxConcurrent: 0,
    });
    expect(loadProtectionConfig({ RATE_LIMIT_AUTH_IP_PER_MIN: '120', AUTH_SCRYPT_MAX_CONCURRENT: '6' }, 'test')).toMatchObject({
      authIpPerMin: 120,
      scryptMaxConcurrent: 6,
    });
    expect(() => loadProtectionConfig({ RATE_LIMIT_AUTH_IP_PER_MIN: '-1' }, 'production')).toThrow(/RATE_LIMIT_AUTH_IP_PER_MIN/);
    expect(() => loadProtectionConfig({ RATE_LIMIT_AUTH_IP_PER_MIN: '1.5' }, 'production')).toThrow(/RATE_LIMIT_AUTH_IP_PER_MIN/);
    expect(() => loadProtectionConfig({ AUTH_SCRYPT_MAX_CONCURRENT: '-2' }, 'production')).toThrow(/AUTH_SCRYPT_MAX_CONCURRENT/);
    expect(() => loadProtectionConfig({ AUTH_SCRYPT_MAX_CONCURRENT: 'abc' }, 'production')).toThrow(/AUTH_SCRYPT_MAX_CONCURRENT/);
    expect(() => configureScryptBulkhead(-1)).toThrow(/AUTH_SCRYPT_MAX_CONCURRENT/);
  });
});

describe('认证敏感接口独立 O(1) 令牌桶', () => {
  it('仅拦截敏感密码校验 POST 路径（含 URL 编码路径），不占并发名额、不误伤同 IP 已登录业务和其它 IP', async () => {
    const app = Fastify();
    const protection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxMemoryPercent: 0, maxInFlight: 1, authIpPerMin: 3, ipPerMin: 300 });
    app.addHook('onRequest', protection.gate);
    app.addHook('onResponse', protection.done);
    app.addHook('onRequest', protection.limit);
    let loginCalls = 0;
    app.post('/api/auth/login', async () => ({ n: ++loginCalls }));
    app.post('/api/auth/change-password', async () => ({ ok: true }));
    app.post('/api/auth/authorize', async () => ({ ok: true }));
    app.get('/api/frontdesk/board', async () => ({ ok: true }));
    try {
      // 同 IP 连续 3 次敏感 POST 放行（login + 编码路径 change-password + authorize）
      expect((await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '198.51.100.10' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/api/auth/change-%70assword', remoteAddress: '198.51.100.10' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/api/auth/authorize', remoteAddress: '198.51.100.10' })).statusCode).toBe(200);
      // 第 4 次直接 429 RATE_LIMITED + Retry-After，且不进入 handler、不占 inFlight
      const limited = await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '198.51.100.10' });
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('RATE_LIMITED');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(loginCalls).toBe(1);
      // 同一 IP 的正常业务 GET 不受认证桶影响
      expect((await app.inject({ method: 'GET', url: '/api/frontdesk/board', remoteAddress: '198.51.100.10' })).statusCode).toBe(200);
      // 其它 IP 登录不受影响
      expect((await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '198.51.100.11' })).statusCode).toBe(200);
      expect(protection.stats()).toMatchObject({ inFlight: 0, authLimited: 1, limited: 1, shed: 0 });
    } finally {
      protection.close();
      await app.close();
    }
  });

  it('默认 60 次/分对门店早班集中登录（如同 IP 20 人）不会误伤', async () => {
    const app = Fastify();
    const protection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxMemoryPercent: 0 });
    app.addHook('onRequest', protection.gate);
    app.addHook('onResponse', protection.done);
    app.post('/api/auth/login', async () => ({ ok: true }));
    try {
      for (let i = 0; i < 20; i++) {
        expect((await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '203.0.113.5' })).statusCode).toBe(200);
      }
      expect(protection.stats().authLimited).toBe(0);
    } finally {
      protection.close();
      await app.close();
    }
  });
});

describe('scrypt 并发隔离舱（AUTH_SCRYPT_MAX_CONCURRENT）', () => {
  it('并发超过上限立即抛 503 OVERLOADED 并带 Retry-After，异常后计数 100% 释放无泄漏，hashPassword 不受限', async () => {
    const validHash = await hashPassword('StorePass123');
    const protection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxMemoryPercent: 0 });
    configureScryptBulkhead(2);
    try {
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => verifyPassword('StorePass123', validHash)));
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(fulfilled.length).toBe(2);
      expect(fulfilled.every((r) => r.status === 'fulfilled' && r.value === true)).toBe(true);
      expect(rejected.length).toBe(8);
      for (const r of rejected) {
        expect(r.reason).toBeInstanceOf(AppError);
        expect(r.reason).toMatchObject({ status: 503, code: 'OVERLOADED' });
      }
      expect(getScryptBulkheadStats().inFlight).toBe(0);
      expect(protection.stats().authShed).toBe(8);

      // 非法参数引起 scrypt 异步异常时，finally 依然必须释放 inFlight 计数
      configureScryptBulkhead(1);
      await expect(verifyPassword('x', 'scrypt$bad$8$1$AAAA$BBBB')).rejects.toThrow();
      expect(getScryptBulkheadStats().inFlight).toBe(0);
      // 释放后正常校验立刻恢复可用；格式非法的前缀串也不占名额
      expect(await verifyPassword('x', 'plain$invalid')).toBe(false);
      expect(await verifyPassword('StorePass123', validHash)).toBe(true);
      expect(await verifyPassword('WrongPass123', validHash)).toBe(false);

      // 通过 installErrorHandler 返回 HTTP 503 + Retry-After: 2
      const app = Fastify();
      installErrorHandler(app, { busy: () => '忙', internal: '错', details: true, dbGuards: true, logLabel: '测试' });
      app.post('/api/auth/login', async () => {
        throw new AppError(503, 'OVERLOADED', '系统正忙，这次没有处理，请稍后再试');
      });
      const res = await app.inject({ method: 'POST', url: '/api/auth/login' });
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBe('2');
      expect(res.json().error.code).toBe('OVERLOADED');
      await app.close();

      // hashPassword 不受 verifyPassword 并发隔离舱限制（后台批量导入正常可用）
      const running = [verifyPassword('StorePass123', validHash)];
      const hashed = await hashPassword('BatchImport99');
      expect(hashed.startsWith('scrypt$')).toBe(true);
      await Promise.all(running);
    } finally {
      protection.close();
    }
  });
});

describe('畸形与高频无效 yuzu_sid 零查库快速过滤', () => {
  it('格式校验严格匹配 43 位 base64url，拒绝超长与非法字符', () => {
    const valid = randomToken();
    expect(valid.length).toBe(43);
    expect(isValidSessionTokenFormat(valid)).toBe(true);
    expect(isValidSessionTokenFormat('bad')).toBe(false);
    expect(isValidSessionTokenFormat('x'.repeat(42))).toBe(false);
    expect(isValidSessionTokenFormat('x'.repeat(44))).toBe(false);
    expect(isValidSessionTokenFormat('x'.repeat(5000))).toBe(false);
    expect(isValidSessionTokenFormat(valid.slice(0, 42) + ' ')).toBe(false);
    expect(isValidSessionTokenFormat(valid.slice(0, 42) + '=')).toBe(false);
    expect(isValidSessionTokenFormat(valid.slice(0, 42) + '+')).toBe(false);
    expect(isValidSessionTokenFormat(valid.slice(0, 42) + '/')).toBe(false);
  });

  it('单令牌负缓存不误触 IP 冷却；同 IP 30 个不同无效令牌触发冷却后豁免闲置已知会话与新登录会话，未知令牌回 429 而非 401', async () => {
    const protection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxMemoryPercent: 0, ipPerMin: 300 });
    try {
      const t0 = 1_000_000;
      const idleValidToken = randomToken();
      const onlineToken = randomToken();
      const freshLoginToken = randomToken();
      const repeatedBadToken = randomToken();
      const unknownToken = randomToken();
      const ip = '198.51.100.88';

      // 平时无负缓存与冷却时直接放行（2ns 短路）
      expect(protection.checkSessionCookie(ip, unknownToken, t0)).toBe('check');

      // 很久以前登录/验证过、随后一直闲置的合法会话（发生任何未命中之前就已经登记短标记）
      protection.noteSessionLookup(ip, loginMark(idleValidToken), true, t0);

      // 同一个无效/过期 Cookie 反复发 50 次：第 2 次起直接命中负缓存 'invalid'，且不触发整个 IP 冷却
      protection.noteSessionLookup(ip, loginMark(repeatedBadToken), false, t0);
      for (let i = 0; i < 49; i++) {
        expect(protection.checkSessionCookie(ip, repeatedBadToken, t0 + 100)).toBe('invalid');
        protection.noteSessionLookup(ip, loginMark(repeatedBadToken), false, t0 + 100);
      }
      expect(protection.checkSessionCookie(ip, unknownToken, t0 + 100)).toBe('check');

      // 再加 28 个不同的未命中令牌（合计 29 个），仍不进冷却
      for (let i = 0; i < 28; i++) {
        protection.noteSessionLookup(ip, loginMark(randomToken()), false, t0 + 200);
        if (i === 5) protection.noteSessionLookup(ip, loginMark(onlineToken), true, t0 + 200);
      }
      expect(protection.checkSessionCookie(ip, unknownToken, t0 + 200)).toBe('check');

      // 第 30 个不同未命中令牌触发 60 秒 IP 冷却
      protection.noteSessionLookup(ip, loginMark(randomToken()), false, t0 + 200);
      expect(protection.checkSessionCookie(ip, unknownToken, t0 + 1000)).toBe('cooldown');
      // 其它 IP 不受影响
      expect(protection.checkSessionCookie('198.51.100.99', unknownToken, t0 + 1000)).toBe('check');
      // 闲置很久但此前在本进程出现过的合法会话照常放行（不误踢、不 429）
      expect(protection.checkSessionCookie(ip, idleValidToken, t0 + 1000)).toBe('check');
      // 冷却前验证过的在线会话照常放行
      expect(protection.checkSessionCookie(ip, onlineToken, t0 + 1000)).toBe('check');
      // 冷却期间新登录签发的会话立刻豁免（即使此前曾被误记负缓存也清除）
      protection.noteSessionLookup(ip, loginMark(freshLoginToken), false, t0 + 1500);
      protection.allowSessionCookie(freshLoginToken, t0 + 2000);
      expect(protection.checkSessionCookie(ip, freshLoginToken, t0 + 2000)).toBe('check');
      // 已登出/失效的已知会话查库未命中后立即移出已知集合并进负缓存
      protection.noteSessionLookup(ip, loginMark(onlineToken), false, t0 + 2500);
      expect(protection.checkSessionCookie(ip, onlineToken, t0 + 2600)).toBe('invalid');
      // 超过 60 秒冷却期后恢复
      expect(protection.checkSessionCookie(ip, unknownToken, t0 + 60_200)).toBe('check');

      // 冷却拒绝对外统一回 429 RATE_LIMITED + Retry-After: 2（绝不回 401）
      const app = Fastify();
      app.get('/api/frontdesk/board', async (_req, reply) => protection.rejectSessionCooldown(reply));
      const res = await app.inject({ method: 'GET', url: '/api/frontdesk/board' });
      expect(res.statusCode).toBe(429);
      expect(res.headers['retry-after']).toBe('2');
      expect(res.json().error.code).toBe('RATE_LIMITED');
      await app.close();

      // 验证 gate 本身在冷却期拦截未知合法格式 yuzu_sid 时不占 inFlight 名额，并豁免 login/logout
      const gateProtection = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxMemoryPercent: 0, ipPerMin: 300 });
      const realNow = Date.now();
      for (let i = 0; i < 30; i++) gateProtection.noteSessionLookup(ip, loginMark(randomToken()), false, realNow);
      const gateApp = Fastify();
      gateApp.addHook('onRequest', async (req) => {
        (req as { cookies?: Record<string, string> }).cookies = { yuzu_sid: unknownToken };
      });
      gateApp.addHook('onRequest', gateProtection.gate);
      gateApp.addHook('onResponse', gateProtection.done);
      gateApp.get('/api/frontdesk/board', async () => ({ ok: true }));
      gateApp.post('/api/auth/login', async () => ({ ok: true }));
      gateApp.post('/api/auth/logout', async () => ({ ok: true }));
      try {
        const cooled = await gateApp.inject({ method: 'GET', url: '/api/frontdesk/board', remoteAddress: ip });
        expect(cooled.statusCode).toBe(429);
        expect(cooled.headers['retry-after']).toBe('2');
        expect((await gateApp.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: ip })).statusCode).toBe(200);
        expect((await gateApp.inject({ method: 'POST', url: '/api/auth/logout', remoteAddress: ip })).statusCode).toBe(200);
        expect(gateProtection.stats()).toMatchObject({ invalidCookieSkipped: 1, limited: 1, inFlight: 0 });
      } finally {
        gateProtection.close();
        await gateApp.close();
      }

      protection.noteInvalidCookieSkipped();
      expect(protection.stats()).toMatchObject({ invalidCookieSkipped: 2, limited: 1 });

      // ipPerMin = 0 时关闭全部负缓存与 IP 冷却
      const off = createProtection({ ...DEFAULT_PROTECTION, maxLagMs: 0, maxMemoryPercent: 0, ipPerMin: 0 });
      try {
        for (let i = 0; i < 50; i++) off.noteSessionLookup(ip, loginMark(randomToken()), false, t0);
        expect(off.checkSessionCookie(ip, unknownToken, t0)).toBe('check');
      } finally {
        off.close();
      }
    } finally {
      protection.close();
    }
  });
});

describe('Slowloris 超时收紧（baseServerOptions）', () => {
  it('显式配置 headersTimeout/requestTimeout/keepAliveTimeout 并保持 connectionTimeout=0 不误伤长轮询', async () => {
    const opts = baseServerOptions('silent');
    expect(opts.connectionTimeout).toBe(0);
    expect(opts.requestTimeout).toBe(HTTP_REQUEST_TIMEOUT_MS);
    expect(opts.keepAliveTimeout).toBe(HTTP_KEEP_ALIVE_TIMEOUT_MS);
    expect(HTTP_HEADERS_TIMEOUT_MS).toBe(15_000);
    expect(HTTP_REQUEST_TIMEOUT_MS).toBe(60_000);
    expect(HTTP_CONNECTIONS_CHECK_INTERVAL_MS).toBe(5_000);

    const app = Fastify({ ...opts });
    try {
      await app.listen({ port: 0, host: '127.0.0.1' });
      const srv = app.server as http.Server;
      expect(srv.timeout).toBe(0);
      expect(srv.headersTimeout).toBe(HTTP_HEADERS_TIMEOUT_MS);
      expect(srv.requestTimeout).toBe(HTTP_REQUEST_TIMEOUT_MS);
      expect(srv.keepAliveTimeout).toBe(HTTP_KEEP_ALIVE_TIMEOUT_MS);
    } finally {
      await app.close();
    }
  });

  it('实测同款配置拦截空连接与慢发请求头/体（408），不中断已收完请求的长轮询响应', async () => {
    const app = Fastify({
      connectionTimeout: 0,
      requestTimeout: 400,
      serverFactory: (handler) => http.createServer({ headersTimeout: 200, requestTimeout: 400, connectionsCheckingInterval: 50 }, handler),
    });
    app.get('/long', async () => {
      await new Promise((r) => setTimeout(r, 550));
      return { ok: true };
    });
    app.post('/upload', async () => ({ ok: true }));
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as net.AddressInfo).port;
    const rawConnect = (payload?: string) =>
      new Promise<string>((resolve) => {
        const sock = net.connect(port, '127.0.0.1', () => {
          if (payload) sock.write(payload);
        });
        let data = '';
        sock.on('data', (c) => (data += c.toString()));
        sock.on('close', () => resolve(data.split('\r\n')[0] || 'CLOSED'));
        setTimeout(() => {
          sock.destroy();
          resolve('STILL_OPEN');
        }, 1200);
      });
    try {
      expect(await rawConnect()).toBe('HTTP/1.1 408 Request Timeout');
      expect(await rawConnect('GET /long HTTP/1.1\r\nHost: localhost\r\n')).toBe('HTTP/1.1 408 Request Timeout');
      expect(await rawConnect('POST /upload HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"a":"')).toBe('HTTP/1.1 408 Request Timeout');
      const longRes = await fetch(`http://127.0.0.1:${port}/long`);
      expect(longRes.status).toBe(200);
      expect(await longRes.json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });
});
