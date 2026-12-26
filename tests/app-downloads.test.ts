// 门店应用（店主 2026-12-20，docs/STORE_APPS.md 第 2、6 节）的纯计算部分：PWA 清单的名字，下载页读清单、防路径穿越、转义。
// 拦的缺陷：坏清单把下载页弄崩；清单里的文件名指到目录外面；版本号原样写进页面；几套实例的主屏幕名字撞了；
// 在下载页上点「添加到主屏幕」装出来的不是柚子（图标是个「下」字、点开还是下载页，店主 2026-12-25 现场）。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_SHORT_NAMES, appManifest } from '../src/shared/app-manifest';
import { SETTABLE_INSTANCES } from '../src/shared/instance';
import { downloadPage, guessPlatform, headLinks, parseTopLevelYaml, readAndroidRelease, readWindowsRelease, requestOrigin, type DevicePlatform } from '../src/server/modules/app-downloads';

const WINDOWS_YML = `version: 1.0.2
files:
  - url: yuzu-store-setup-1.0.2.exe
    sha512: c2hhNTEy
    size: 5
path: yuzu-store-setup-1.0.2.exe
sha512: c2hhNTEy
releaseDate: '2026-12-20T08:00:00.000Z'
`;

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

describe('下载页的图标与应用清单', () => {
  const page = (platform: DevicePlatform, instance: 'prod' | 'test' = 'prod') => downloadPage({ instance, version: '1', origin: null, android: null, windows: null, platform });
  const head = (html: string) => html.slice(0, html.indexOf('</head>'));

  it('哪种设备打开都带柚子图标（原来不带，苹果拿标题第一个字「下」当桌面图标）', () => {
    for (const platform of ['android', 'windows', 'mac', 'ios', null] as const) {
      const h = head(page(platform));
      expect(h, String(platform)).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">');
      expect(h, String(platform)).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg">');
    }
  });

  it('iPhone / iPad、Mac 带门店系统的应用清单和按实例取的名字：在这一页添加，装上的也是门店系统本身', () => {
    for (const platform of ['ios', 'mac'] as const) {
      const h = head(page(platform));
      expect(h, platform).toContain('<link rel="manifest" href="/manifest.webmanifest">');
      expect(h, platform).toContain('<meta name="apple-mobile-web-app-title" content="柚子">');
    }
    expect(head(page('ios', 'test'))).toContain('<meta name="apple-mobile-web-app-title" content="柚子·测试">');
    // 清单打开的是门店系统，不是下载页
    expect(appManifest('prod').start_url).toBe('/');
  });

  it('安卓、Windows、认不出的设备不带清单：它们装外壳，不让浏览器在这一页另外提示「安装柚子」', () => {
    for (const platform of ['android', 'windows', null] as const) {
      expect(page(platform), String(platform)).not.toContain('rel="manifest"');
      expect(headLinks('prod', platform), String(platform)).not.toContain('apple-mobile-web-app');
    }
  });

  it('安装步骤里「打开门店系统」是能点的链接，写明不是在下载页上添加；主屏幕上的名字按实例写', () => {
    const html = page('ios', 'test');
    // iPhone / iPad 一处、Mac 的 Chrome 与 Safari 各一处
    expect(html.match(/<a href="\/">打开门店系统<\/a>/g)).toHaveLength(3);
    expect(html).toContain('不是这个下载页');
    expect(html).toContain('从主屏幕的「柚子·测试」图标打开');
    expect(page('ios')).toContain('从主屏幕的「柚子」图标打开');
  });
});

describe('下载页读清单', () => {
  it('坏 JSON、坏 YAML、缺字段、清单指的文件不在：不崩，当暂未提供', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yuzu-apps-bad-'));
    try {
      mkdirSync(join(dir, 'android'));
      mkdirSync(join(dir, 'windows'));
      for (const body of ['{not json', '[]', 'null', '{"versionName":"1.0"}', JSON.stringify({ versionName: '1.0', apks: { 'arm64-v8a': { file: 'gone.apk' } } })]) {
        writeFileSync(join(dir, 'android', 'latest.json'), body);
        expect(readAndroidRelease(dir), body).toBeNull();
      }
      for (const body of [': : :\n\t- [', 'version: 1.0.0\n', 'path: x.exe\n', 'version: 1.0.0\npath: gone.exe\n', '\u0000\u0001']) {
        writeFileSync(join(dir, 'windows', 'latest.yml'), body);
        expect(readWindowsRelease(dir), body).toBeNull();
      }
      const html = downloadPage({ instance: 'test', version: '9.9.9', origin: null, android: null, windows: null, platform: null });
      expect(html.match(/暂未提供/g)).toHaveLength(2);
      expect(html).toContain('测试服·不作数');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('路径穿越：清单里的文件名带 ../、/、\\、绝对路径都不认，不会指到目录外面', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yuzu-apps-trav-'));
    try {
      mkdirSync(join(dir, 'android'));
      mkdirSync(join(dir, 'windows'));
      writeFileSync(join(dir, 'secret.apk'), 'S');
      writeFileSync(join(dir, 'secret.exe'), 'S');
      for (const file of ['../secret.apk', '..', '/etc/passwd', 'sub/x.apk', '..\\secret.apk', '.hidden.apk', 'a..apk%2f']) {
        writeFileSync(join(dir, 'android', 'latest.json'), JSON.stringify({ versionName: '1.0', apks: { 'arm64-v8a': { file } } }));
        expect(readAndroidRelease(dir), file).toBeNull();
      }
      for (const file of ['../secret.exe', '/etc/passwd', 'sub/x.exe']) {
        writeFileSync(join(dir, 'windows', 'latest.yml'), `version: 1.0.0\npath: ${file}\n`);
        expect(readWindowsRelease(dir), file).toBeNull();
      }
      // 版本号等写进页面的内容一律转义
      writeFileSync(join(dir, 'android', 'ok.apk'), 'A');
      writeFileSync(join(dir, 'android', 'latest.json'), JSON.stringify({ versionName: '<img src=x>', apks: { 'arm64-v8a': { file: 'ok.apk' } } }));
      const html = downloadPage({ instance: 'prod', version: '1', origin: null, android: readAndroidRelease(dir), windows: null, platform: null });
      expect(html).toContain('&lt;img src=x&gt;');
      expect(html).not.toContain('<img src=x>');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('小工具：YAML 顶层键、设备猜测、地址只认正常主机名', () => {
    expect(parseTopLevelYaml(WINDOWS_YML)).toMatchObject({ version: '1.0.2', path: 'yuzu-store-setup-1.0.2.exe', releaseDate: '2026-12-20T08:00:00.000Z' });
    expect(guessPlatform('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('ios');
    expect(guessPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows');
    expect(guessPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('mac');
    expect(guessPlatform('curl/8')).toBeNull();
    expect(requestOrigin('https', 'sys.yuzusystem.xyz')).toBe('https://sys.yuzusystem.xyz');
    expect(requestOrigin('http', '192.168.1.10:3000')).toBe('http://192.168.1.10:3000');
    expect(requestOrigin('http', 'evil"><script>')).toBeNull();
    expect(requestOrigin('http', undefined)).toBeNull();
  });
});
