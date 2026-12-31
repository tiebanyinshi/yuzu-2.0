// 没对上任何接口的 /api 地址回 4xx，不回 5xx（进化线 F12，#441 2026-12-22 感知记录）：
//   演示服探针里「GET /*」（静态文件兜底路由）24 小时 6 次 5xx、没有 4xx、都在 10 毫秒内。/api 下没对上接口的 GET 会落到兜底 /*，
//   商城（/api/erp/mall）、柜锁桥（/api/lockers/bridge）前缀下写错的地址在读会话那一步先做服务密钥鉴权，没配密钥的实例回 503「没配置」。
//   改成：没对上接口的一律回 404「接口不存在」，不鉴权、不读会话；对上了的接口照旧（没配回 503、密钥不对回 401）。
//   顺带钉住兜底路由对畸形地址（编码错、超长、带 ..）回 4xx。
// 包房钟控热页少了结尾斜杠（/room-panel）拿到的是门店页面、样式脚本也对不上，面板一直「连接中断」（试营业前排查 2026-12-31，kclock-3）：转到 /room-panel/。

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { buildApp } from '../src/server/app';
import { opsMemorySummary, resetOpsMetrics } from '../src/server/ops/probe-metrics';
import { MALL_KEY_HEADER } from '../src/shared/mall';
import { setup, type TestContext } from './helpers';

let ctx: TestContext;
let bare: FastifyInstance;
let keyed: FastifyInstance;
let dir: string;
const MALL_KEY = 'm'.repeat(40);
const BRIDGE_TOKEN = 'b'.repeat(40);

/** 写错的、不存在的接口地址（商城、柜锁桥前缀下多一段、少一段、多个斜杠） */
const UNMATCHED = [
  '/api/erp/mall',
  '/api/erp/mall/',
  '/api/erp/mall/health',
  '/api/erp/mall/staff/me/',
  '/api/lockers/bridge',
  '/api/lockers/bridge/whitelist',
  '/api/lockers/bridge/master-cards/',
  '/api/nope',
];

async function appWith(config: TestContext['config']): Promise<FastifyInstance> {
  const before = process.env.STATIC_DIR;
  process.env.STATIC_DIR = dir;
  try {
    return await buildApp(ctx.sql, config);
  } finally {
    if (before === undefined) delete process.env.STATIC_DIR;
    else process.env.STATIC_DIR = before;
  }
}

beforeAll(async () => {
  ctx = await setup();
  // 有构建产物时才有兜底路由 /*（演示服、正式服都有）
  dir = await mkdtemp(join(tmpdir(), 'yuzu-fallback-'));
  await mkdir(join(dir, 'assets'));
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>柚子</title>');
  await mkdir(join(dir, 'room-panel'));
  await writeFile(join(dir, 'room-panel', 'index.html'), '<!doctype html><title>包房钟控</title><link rel="stylesheet" href="./panel.css" />');
  bare = await appWith(ctx.config);
  keyed = await appWith({ ...ctx.config, mallApiKey: MALL_KEY, lockers: { ...ctx.config.lockers, bridgeToken: BRIDGE_TOKEN } });
});
afterAll(async () => {
  await bare?.close();
  await keyed?.close();
  await ctx.close();
  await rm(dir, { recursive: true, force: true });
});

test('没对上接口的地址回 4xx，不回 5xx', async ({ step }) => {
  await step('没配商城、柜锁桥密钥：写错的地址回 404「接口不存在」，探针里「GET /*」没有 5xx', async () => {
    expect(bare.hasRoute({ method: 'GET', url: '/*' })).toBe(true);
    resetOpsMetrics();
    for (const url of UNMATCHED) {
      const res = await bare.inject({ url });
      expect(res.statusCode, url).toBe(404);
      expect(res.json(), url).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
    const mem = opsMemorySummary(1);
    expect(mem.totals.errors5xx).toBe(0);
    expect(mem.routes5xx).toEqual([]);
  });

  await step('没配密钥时对上了的接口照旧回 503「没配置」', async () => {
    const mall = await bare.inject({ url: '/api/erp/mall/staff/me' });
    expect(mall.statusCode).toBe(503);
    expect(mall.json().error.code).toBe('MALL_NOT_CONFIGURED');
    const bridge = await bare.inject({ url: '/api/lockers/bridge/master-cards' });
    expect(bridge.statusCode).toBe(503);
    expect(bridge.json().error.code).toBe('LOCKER_BRIDGE_NOT_CONFIGURED');
  });

  await step('配了密钥：写错的地址也回 404，不先报 401；对上了的接口不带、带错密钥照旧 401', async () => {
    for (const url of UNMATCHED) {
      const res = await keyed.inject({ url, headers: { [MALL_KEY_HEADER]: MALL_KEY, authorization: `Bearer ${BRIDGE_TOKEN}` } });
      expect(res.statusCode, url).toBe(404);
      expect((await keyed.inject({ url })).statusCode, url).toBe(404);
    }
    expect((await keyed.inject({ url: '/api/erp/mall/staff/me', headers: { [MALL_KEY_HEADER]: 'x'.repeat(40) } })).statusCode).toBe(401);
    expect((await keyed.inject({ url: '/api/lockers/bridge/master-cards' })).statusCode).toBe(401);
    // 编码过的地址对上的是同一个接口，照样要鉴权（不能用 %61pi 绕过）
    expect((await keyed.inject({ url: '/%61pi/lockers/bridge/master-cards' })).statusCode).toBe(401);
    const ok = await keyed.inject({ url: '/api/lockers/bridge/master-cards', headers: { authorization: `Bearer ${BRIDGE_TOKEN}` } });
    expect(ok.statusCode).toBe(200);
  });

  await step('兜底路由收到畸形地址（编码错、超长、带 ..）回 4xx 或首页，不回 5xx', async () => {
    resetOpsMetrics();
    const urls = ['/%E0%A4%A', '/%', '/%ff', '/a%00b', '/' + 'a'.repeat(5000), '/..%2f..%2fetc/passwd', '/assets/..%2f..%2f..%2fetc/passwd'];
    for (const base of urls) {
      for (const url of [base, '/api' + base]) {
        const res = await bare.inject({ url, headers: { 'accept-encoding': 'br, gzip' } });
        expect(res.statusCode, url).toBeLessThan(500);
        expect(res.body, url).not.toContain('root:');
      }
    }
    expect(opsMemorySummary(1).totals.errors5xx).toBe(0);
  });
});

test('包房钟控热页：地址少了结尾的斜杠转过去', async ({ step }) => {
  await step('/room-panel 转到 /room-panel/，查询参数带着', async () => {
    const bareUrl = await bare.inject({ url: '/room-panel' });
    expect([bareUrl.statusCode, bareUrl.headers.location]).toEqual([302, '/room-panel/']);
    const query = await bare.inject({ url: '/room-panel?code=123456' });
    expect([query.statusCode, query.headers.location]).toEqual([302, '/room-panel/?code=123456']);
  });
  await step('带斜杠的是面板自己的页面；面板里缺的文件回 404，不拿门店页面顶替', async () => {
    const page = await bare.inject({ url: '/room-panel/' });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('包房钟控');
    expect((await bare.inject({ url: '/room-panel/nope.js' })).statusCode).toBe(404);
  });
  await step('别的页面地址照旧回门店页面', async () => {
    expect((await bare.inject({ url: '/crm/room-center' })).body).toContain('柚子');
  });
});
