// 8.2.47 柚子饭堂网页停用（docs/V8247_CANTEEN_RETIRE.md）：staff 域名的员工端口只留提示页与扫码打开小程序的校验文件。
//   · `/`（已贴出去的巡场二维码 https://staff…/#patrol=<码> 打开的也是 `/`）与别的页面：同一张提示页，内嵌样式、不缓存、CSP 只放内嵌样式；
//   · /api/*（含 /%61pi/… 这样编码过的）与写请求：410 CANTEEN_WEB_RETIRED；
//   · 不连数据库、不要饭卡码密钥也能开；配置里开 CANTEEN_PORT 不再要求 CANTEEN_CODE_SECRET。

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadCanteenConfig, loadConfig } from '../src/server/config';
import { buildCanteenApp } from '../src/server/modules/canteen/portal';

const config = loadConfig({ databaseUrl: 'postgres://unused@127.0.0.1:1/unused', canteen: { port: null, host: '127.0.0.1', codeSecret: null, trustProxy: [] }, logLevel: 'warn' });
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildCanteenApp(config);
});
afterAll(async () => {
  await app.close();
});

describe('staff 域名只留提示页（8.2.47）', () => {
  it('`/`、旧的巡场码地址、别的页面：提示页（不缓存、不要外部资源、安全头）', async () => {
    for (const url of ['/', '/?from=poster', '/index.html', '/me', '/sw.js']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(200);
      expect(r.headers['content-type']).toMatch(/^text\/html/);
      expect(r.headers['cache-control']).toBe('no-cache');
      expect(r.body).toContain('柚子饭堂网页已停用');
      expect(r.body.replace(/<\/?b>/g, '')).toContain('吃饭（菜单、饭卡码）、跟柚子说：请打开员工小程序（汤崎 WCP）→ 工作台。');
      expect(r.body.replace(/<\/?b>/g, '')).toContain('巡场：请打开员工小程序（汤崎 WCP）→ 工作台 → 安保巡场 → 扫码巡场，扫这个码。');
      expect(r.body).not.toContain('微信扫');
      expect(r.body).not.toMatch(/<script|<link|src=|https?:\/\//);
      expect(String(r.headers['content-security-policy'])).toContain("default-src 'none'");
      expect(r.headers['x-frame-options']).toBe('DENY');
    }
    expect((await app.inject({ method: 'HEAD', url: '/' })).statusCode).toBe(200);
  });

  it('接口与写请求：410 CANTEEN_WEB_RETIRED', async () => {
    for (const [method, url] of [
      ['GET', '/api/canteen/me'],
      ['GET', '/api/canteen/ping'],
      ['POST', '/api/canteen/login'],
      ['POST', '/%61pi/canteen/checkins'],
      ['GET', '/api/canteen/patrol/day'],
      ['POST', '/'],
      ['PUT', '/api/canteen/push/subscription'],
    ] as const) {
      const r = await app.inject({ method, url, payload: method === 'GET' ? undefined : { a: 1 } });
      expect(r.statusCode, `${method} ${url}`).toBe(410);
      expect(r.json().error).toEqual({ code: 'CANTEEN_WEB_RETIRED', message: '柚子饭堂网页已停用，请在员工小程序里使用' });
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('不要饭卡码密钥也能开员工端口；端口号的核对照旧', () => {
    expect(loadCanteenConfig({ CANTEEN_PORT: '8090' }, 8080, null)).toMatchObject({ port: 8090, codeSecret: null });
    expect(loadCanteenConfig({ CANTEEN_PORT: '8090', CANTEEN_CODE_SECRET: 'x'.repeat(40) }, 8080, null).codeSecret).toBe('x'.repeat(40));
    // 配了饭卡码密钥就要够长：短了猜得出、能伪造饭卡码（Codex 审查 #108）；开不开端口都一样
    expect(() => loadCanteenConfig({ CANTEEN_PORT: '8090', CANTEEN_CODE_SECRET: 'short' }, 8080, null)).toThrow(/至少 32/);
    expect(() => loadCanteenConfig({ CANTEEN_CODE_SECRET: 'x'.repeat(31) }, 8080, null)).toThrow(/至少 32/);
    expect(() => loadCanteenConfig({ CANTEEN_PORT: '8080' }, 8080, null)).toThrow(/不能与 PORT/);
    expect(() => loadCanteenConfig({ CANTEEN_PORT: 'abc' }, 8080, null)).toThrow(/端口号/);
  });
});
