// 门店应用（店主 2026-12-20，docs/STORE_APPS.md）：Mac、iPhone、iPad 装成 PWA 的清单（名字按实例取），
// Windows 外壳与安卓「柚子门店」查更新、下载安装包的 /apps/（本机角色放进 app-downloads 目录，不进 Git、不进镜像）。
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { appManifest } from '../src/shared/app-manifest';
import { buildApp } from '../src/server/app';
import { loadConfig } from '../src/server/config';
import { setup, type TestContext } from './helpers';

const SHA256 = 'ab'.repeat(32);
const WINDOWS_YML = `version: 1.0.2
files:
  - url: yuzu-store-setup-1.0.2.exe
    sha512: c2hhNTEy
    size: 5
path: yuzu-store-setup-1.0.2.exe
sha512: c2hhNTEy
releaseDate: '2026-12-20T08:00:00.000Z'
`;

let ctx: TestContext;
const extra: FastifyInstance[] = [];
let appsDir: string;
const savedAppsDir = process.env.APPS_DIR;

beforeAll(async () => {
  ctx = await setup();
  appsDir = mkdtempSync(join(tmpdir(), 'yuzu-apps-'));
  mkdirSync(join(appsDir, 'android'));
  writeFileSync(
    join(appsDir, 'android', 'latest.json'),
    JSON.stringify({ package: 'com.yuzu.store', versionCode: 100001, versionName: '1.0.1', commit: 'a'.repeat(40), apks: { 'arm64-v8a': { file: 'yuzu-store-1.0.1.apk', sha256: SHA256, size: 3 } } }),
  );
  writeFileSync(join(appsDir, 'android', 'yuzu-store-1.0.1.apk'), 'APK');
  mkdirSync(join(appsDir, 'windows'));
  writeFileSync(join(appsDir, 'windows', 'latest.yml'), WINDOWS_YML);
  writeFileSync(join(appsDir, 'windows', 'yuzu-store-setup-1.0.2.exe'), 'EXE!!');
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
    // 带 ../ 的地址在解析时就规整掉了（/apps/android/../../etc/passwd 就是 /etc/passwd，%2e%2e 也算，归页面）；编码过的 ../ 不规整，要在这里挡住
    for (const url of ['/apps/.env', '/apps/android/', '/apps/', '/apps/android/nope.json', '/apps/android/..%2f..%2f.env', '/apps/..%2f..%2fpackage.json']) {
      const res = await app.inject({ method: 'GET', url });
      expect([403, 404], url).toContain(res.statusCode);
      expect(res.body, url).not.toContain('latest.json');
      expect(res.body, url).not.toContain('SECRET');
      expect(res.body, url).not.toContain('"name": "yuzu"');
      expect(String(res.headers['content-type'] ?? ''), url).not.toContain('text/html');
    }
  });

  it('目录不在（没放安装包的实例）：不开这个地址', async () => {
    const app = await appWith(join(appsDir, 'missing'));
    const res = await app.inject({ method: 'GET', url: '/apps/android/latest.json' });
    expect(res.statusCode).toBe(404);
  });
});

describe('/download：公共下载页', () => {
  it('不用登录：读同一个目录的清单，给出安卓、Windows 的下载链接、版本、大小、SHA-256 与二维码；写明实例、不让搜索引擎收录', async () => {
    const app = await appWith(appsDir, 'demo');
    const res = await app.inject({ method: 'GET', url: '/download', headers: { host: 'demo.example.test', 'user-agent': 'Mozilla/5.0 (Linux; Android 13; SUNMI T2s)' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['x-robots-tag']).toContain('noindex');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).not.toContain('script-src');
    // 应用清单只放行本站的（iPhone / iPad、Mac 打开这一页时带清单，tests/app-downloads.test.ts）
    expect(res.headers['content-security-policy']).toContain("manifest-src 'self'");
    const html = res.body;
    expect(html).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">');
    expect(html).not.toContain('rel="manifest"');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain('href="/apps/android/yuzu-store-1.0.1.apk"');
    expect(html).toContain('1.0.1（100001）');
    expect(html).toContain(SHA256);
    expect(html).toContain('arm64-v8a');
    expect(html).toContain('<svg class="qr"');
    expect(html).toContain('href="/apps/windows/yuzu-store-setup-1.0.2.exe"');
    expect(html).toContain('仍要运行');
    expect(html).toContain('添加到主屏幕');
    expect(html).toContain('添加到程序坞');
    expect(html).toContain('演示·不作数');
    expect(html).toContain('http://demo.example.test');
    expect(html).not.toContain('<script');
    // 安卓设备打开：安卓那一块排第一、标「这台设备」
    expect(html.indexOf('id="android"')).toBeLessThan(html.indexOf('id="windows"'));
    expect(html).toContain('这台设备');
    // 下载链接确实能下
    const apk = await app.inject({ method: 'GET', url: '/apps/android/yuzu-store-1.0.1.apk' });
    expect(apk.body).toBe('APK');
  });

  it('目录不在：照样打得开，各平台写「暂未提供」；正式服不加不作数的提示', async () => {
    const app = await appWith(join(appsDir, 'missing'));
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.statusCode).toBe(200);
    expect(res.body.match(/暂未提供，请联系管理员/g)).toHaveLength(2);
    expect(res.body).not.toContain('/apps/');
  });

  it('iPad 用 Safari 打开：带柚子图标与门店系统的应用清单，清单打得开（不被这一页的安全策略挡住）', async () => {
    const app = await appWith(join(appsDir, 'missing'), 'demo');
    for (const ua of [
      'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      // iPadOS 的 Safari 默认报成 Mac
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    ]) {
      const res = await app.inject({ method: 'GET', url: '/download', headers: { 'user-agent': ua } });
      expect(res.statusCode).toBe(200);
      expect(res.headers.vary).toContain('User-Agent');
      expect(res.body).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">');
      const manifestHref = /<link rel="manifest" href="([^"]+)">/.exec(res.body)?.[1];
      expect(manifestHref).toBe('/manifest.webmanifest');
      const manifest = await app.inject({ method: 'GET', url: manifestHref! });
      expect(res.body).toContain('<meta name="apple-mobile-web-app-title" content="柚子·演示">');
      expect(manifest.json()).toMatchObject({ start_url: '/', short_name: '柚子·演示' });
    }
  });
});
