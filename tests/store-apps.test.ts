// 门店应用（店主 2026-12-20，docs/STORE_APPS.md）：Mac、iPhone、iPad 装成 PWA 的清单（名字按实例取），
// Windows 外壳与安卓「柚子门店」查更新、下载安装包的 /apps/（本机角色放进 app-downloads 目录，不进 Git、不进镜像）。
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { APP_SHORT_NAMES, appManifest } from '../src/shared/app-manifest';
import { SETTABLE_INSTANCES } from '../src/shared/instance';
import { buildApp } from '../src/server/app';
import { loadConfig } from '../src/server/config';
import { setup, type TestContext } from './helpers';

describe('装成应用的清单', () => {
  it('正式服叫「柚子」，测试服、演示、影子都写明不作数；几套的名字不重复', () => {
    expect(appManifest('prod')).toMatchObject({ name: '柚子 yuzu', short_name: '柚子', display: 'standalone', start_url: '/', scope: '/', id: '/' });
    expect(appManifest('demo').name).toBe('柚子 yuzu（演示·不作数）');
    expect(appManifest('test').short_name).toBe('柚子·测试');
    const shortNames = Object.values(APP_SHORT_NAMES);
    expect(new Set(shortNames).size).toBe(shortNames.length);
    for (const instance of SETTABLE_INSTANCES) expect(appManifest(instance).icons.map((i) => i.purpose)).toEqual(['any', 'any', 'maskable']);
  });
});

let ctx: TestContext;
const extra: FastifyInstance[] = [];
let appsDir: string;
const savedAppsDir = process.env.APPS_DIR;

beforeAll(async () => {
  ctx = await setup();
  appsDir = mkdtempSync(join(tmpdir(), 'yuzu-apps-'));
  mkdirSync(join(appsDir, 'android'));
  writeFileSync(join(appsDir, 'android', 'latest.json'), JSON.stringify({ versionCode: 100001, versionName: '1.0.1', file: 'yuzu-store-1.0.1.apk' }));
  writeFileSync(join(appsDir, 'android', 'yuzu-store-1.0.1.apk'), 'APK');
  writeFileSync(join(appsDir, '.env'), 'SECRET=1');
});
afterAll(async () => {
  for (const app of extra) await app.close();
  await ctx.close();
  rmSync(appsDir, { recursive: true, force: true });
  if (savedAppsDir === undefined) delete process.env.APPS_DIR;
  else process.env.APPS_DIR = savedAppsDir;
});

async function appWith(appsDirValue: string, instance?: 'demo') {
  process.env.APPS_DIR = appsDirValue;
  const config = loadConfig({ databaseUrl: ctx.config.databaseUrl, env: 'test', logLevel: 'silent', integrations: { mock: true, liveConfigured: [] }, ...(instance ? { instance } : {}) });
  const app = await buildApp(ctx.sql, config);
  extra.push(app);
  return app;
}

describe('/manifest.webmanifest', () => {
  it('不用登录；按这套实例给名字；清单类型、不缓存', async () => {
    const app = await appWith(join(appsDir, 'missing'), 'demo');
    const res = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/manifest+json');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.json()).toEqual(appManifest('demo'));
  });
});

describe('/apps/：外壳的更新清单与安装包', () => {
  it('目录在：清单不缓存、安装包照常下载；隐藏文件、目录、不存在的文件都不给（403 / 404），不列目录、不拿页面顶替', async () => {
    const app = await appWith(appsDir);
    const latest = await app.inject({ method: 'GET', url: '/apps/android/latest.json' });
    expect(latest.statusCode).toBe(200);
    expect(latest.headers['cache-control']).toBe('no-store');
    expect(latest.json()).toMatchObject({ versionCode: 100001 });
    const apk = await app.inject({ method: 'GET', url: '/apps/android/yuzu-store-1.0.1.apk' });
    expect(apk.statusCode).toBe(200);
    expect(apk.headers['cache-control']).toBe('no-cache');
    expect(apk.body).toBe('APK');
    for (const url of ['/apps/.env', '/apps/android/', '/apps/', '/apps/android/nope.json', '/apps/android/../../etc/passwd']) {
      const res = await app.inject({ method: 'GET', url });
      expect([403, 404], url).toContain(res.statusCode);
      expect(res.body, url).not.toContain('latest.json');
      expect(String(res.headers['content-type'] ?? ''), url).not.toContain('text/html');
    }
  });

  it('目录不在（没放安装包的实例）：不开这个地址', async () => {
    const app = await appWith(join(appsDir, 'missing'));
    const res = await app.inject({ method: 'GET', url: '/apps/android/latest.json' });
    expect(res.statusCode).toBe(404);
  });
});
