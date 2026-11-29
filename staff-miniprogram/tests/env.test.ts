// 连哪里（src/config/env.ts）：只有微信开发者工具里的开发版连本机 127.0.0.1；
// 手机上的开发版（真机预览、真机调试、微信审核——审核机跑的是开发版）连 sys.yuzusystem.xyz，2026-11-29 第一次提审因此被驳回。

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { installFakeWx } from './fake-wx';
import { DEV_BASE, LAN_DEV_BASE, RELEASE_BASE, TRIAL_BASE, apiBase, platform } from '../src/config/env';
import { publicCall, setRetryDelayForTest } from '../src/utils/api';

const LOCAL = 'http://127.0.0.1:8095';
const PROD = 'https://sys.yuzusystem.xyz';
const TRIAL = 'https://sys.yuzusystem.xyz/trial';

describe('各版本连哪里', () => {
  it('开发版：开发者工具里连本机；手机上（审核机、真机预览）连正式服，不连 127.0.0.1', () => {
    installFakeWx({ envVersion: 'develop', platform: 'devtools' });
    expect(apiBase()).toBe(LOCAL);
    for (const p of ['ios', 'android', 'harmony', 'windows', 'mac']) {
      installFakeWx({ envVersion: 'develop', platform: p });
      expect(apiBase(), p).toBe(PROD);
    }
  });

  it('体验版连 /trial、正式版连正式服：开发者工具里和手机上一样', () => {
    for (const p of ['devtools', 'ios', 'android']) {
      installFakeWx({ envVersion: 'trial', platform: p });
      expect(apiBase(), p).toBe(TRIAL);
      installFakeWx({ envVersion: 'release', platform: p });
      expect(apiBase(), p).toBe(PROD);
    }
  });

  it('读不到跑在哪里：按手机算，开发版也连正式服', () => {
    installFakeWx({ envVersion: 'develop', platform: null });
    expect(platform()).toBe('');
    expect(apiBase()).toBe(PROD);
  });

  it('老的基础库没有 getDeviceInfo：用 getSystemInfoSync 判断', () => {
    installFakeWx({ envVersion: 'develop', platform: 'devtools', oldBaseLib: true });
    expect(apiBase()).toBe(LOCAL);
    installFakeWx({ envVersion: 'develop', platform: 'android', oldBaseLib: true });
    expect(apiBase()).toBe(PROD);
  });

  it('读不到是哪个版本（按开发版算）：开发者工具里连本机，手机上连正式服', () => {
    for (const [p, want] of [
      ['devtools', LOCAL],
      ['ios', PROD],
    ] as const) {
      installFakeWx({ platform: p });
      (globalThis as unknown as { wx: { getAccountInfoSync: () => never } }).wx.getAccountInfoSync = () => {
        throw new Error('getAccountInfoSync:fail');
      };
      expect(apiBase(), p).toBe(want);
    }
  });

  it('审核机上的请求真的发到正式服的 /api/staffmp', async () => {
    const fake = installFakeWx({ envVersion: 'develop', platform: 'ios' });
    setRetryDelayForTest(() => 0);
    fake.reply({ status: 200, data: { ok: 1 } });
    await publicCall('GET', '/info');
    expect(fake.sent[0]!.url).toBe(PROD + '/api/staffmp/info');
  });
});

describe('提交的代码里不留本机地址', () => {
  it('地址常量是约定的值；LAN_DEV_BASE 空着（填了局域网地址的不要提交、不要上传）', () => {
    expect(DEV_BASE).toBe(LOCAL);
    expect(LAN_DEV_BASE).toBe('');
    expect(RELEASE_BASE).toBe(PROD);
    expect(TRIAL_BASE).toBe(TRIAL);
  });

  it('除了 config/env.ts，小程序的代码里不写 127.0.0.1、localhost、局域网地址', () => {
    const root = join(__dirname, '..', 'src');
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const f = join(dir, name);
        if (statSync(f).isDirectory()) walk(f);
        else if (/\.(ts|js|json|wxml)$/.test(name) && !f.endsWith(join('config', 'env.ts'))) {
          const text = readFileSync(f, 'utf8');
          if (/127\.0\.0\.1|localhost|\b192\.168\.|\b10\.\d+\.\d+\.\d+/.test(text)) bad.push(f.slice(root.length + 1));
        }
      }
    };
    walk(root);
    expect(bad).toEqual([]);
  });
});
