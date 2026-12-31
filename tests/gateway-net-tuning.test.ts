// 顾客小程序独立网关（小程序线，Issue #1222）：
//   1. 启动入口默认启用 dns.setDefaultResultOrder('ipv4first')，支持 YUZU_DNS_ORDER 覆盖（与 src/server/lib/net-tuning.ts 口径一致）；
//   2. 单文件独立构建产物（src/gateway/deploy/build.mjs）不依赖 src/server/ 或第三方包，且在配置加载前执行 DNS 调优；
//   3. src/gateway/deploy/compose.yaml 与 .env.example 透传 YUZU_DNS_ORDER（默认 ipv4first）；
//   4. src/gateway/deploy/caddy/Caddyfile 的 (gateway) 模板启用 encode zstd gzip。

import { execFileSync, spawnSync } from 'node:child_process';
import dns from 'node:dns';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { applyGatewayNetTuning, resolveGatewayDnsResultOrder } from '../src/gateway/net-tuning';

const DEPLOY_DIR = fileURLToPath(new URL('../src/gateway/deploy', import.meta.url));
const COMPOSE_FILE = join(DEPLOY_DIR, 'compose.yaml');
const ENV_EXAMPLE_FILE = join(DEPLOY_DIR, '.env.example');
const CADDY_FILE = join(DEPLOY_DIR, 'caddy/Caddyfile');
const hasCompose = spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status === 0;

describe('小程序网关出站 DNS 优先级调优（YUZU_DNS_ORDER）', () => {
  const originalOrder = dns.getDefaultResultOrder();

  afterEach(() => {
    dns.setDefaultResultOrder(originalOrder);
  });

  it('未设置或空白默认 ipv4first；支持合法值规范化并拒绝非法值', () => {
    expect(resolveGatewayDnsResultOrder()).toBe('ipv4first');
    expect(resolveGatewayDnsResultOrder('')).toBe('ipv4first');
    expect(resolveGatewayDnsResultOrder('   ')).toBe('ipv4first');
    expect(resolveGatewayDnsResultOrder('  IPV4FIRST ')).toBe('ipv4first');
    expect(resolveGatewayDnsResultOrder('ipv6first')).toBe('ipv6first');
    expect(resolveGatewayDnsResultOrder('verbatim')).toBe('verbatim');
    expect(() => resolveGatewayDnsResultOrder('invalid')).toThrow(/YUZU_DNS_ORDER/);
  });

  it('applyGatewayNetTuning 实际写入 Node 默认 DNS 排序并可按环境变量覆盖', () => {
    expect(applyGatewayNetTuning({})).toBe('ipv4first');
    expect(dns.getDefaultResultOrder()).toBe('ipv4first');

    expect(applyGatewayNetTuning({ YUZU_DNS_ORDER: 'verbatim' })).toBe('verbatim');
    expect(dns.getDefaultResultOrder()).toBe('verbatim');

    expect(applyGatewayNetTuning({ YUZU_DNS_ORDER: 'ipv6first' })).toBe('ipv6first');
    expect(dns.getDefaultResultOrder()).toBe('ipv6first');
  });

  it('独立网关单文件打包（build.mjs）不依赖外部模块，且入口先于配置校验执行 DNS 调优', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yuzu-gw-net-'));
    try {
      const bundle = join(dir, 'gateway.mjs');
      execFileSync(process.execPath, ['src/gateway/deploy/build.mjs', bundle], { stdio: 'pipe' });
      const code = readFileSync(bundle, 'utf8');
      expect([...code.matchAll(/^import [^;]* from ["']([^"']+)["']/gm)].map((m) => m[1]).filter((m) => !m!.startsWith('node:'))).toEqual([]);

      // 传入非法 YUZU_DNS_ORDER 时，应在 loadGatewayConfig 之前立即失败并提示 YUZU_DNS_ORDER
      const invalidRun = spawnSync(process.execPath, [bundle], {
        cwd: dir,
        env: { PATH: process.env.PATH ?? '', YUZU_DNS_ORDER: 'bad-order' },
        encoding: 'utf8',
        timeout: 15_000,
      });
      expect(invalidRun.status).not.toBe(0);
      expect(invalidRun.stderr).toContain('YUZU_DNS_ORDER');

      // 未传 YUZU_DNS_ORDER 时默认 ipv4first 通过，继续进入配置校验提示缺少 MP_UPSTREAM_URL
      const defaultRun = spawnSync(process.execPath, [bundle], {
        cwd: dir,
        env: { PATH: process.env.PATH ?? '' },
        encoding: 'utf8',
        timeout: 15_000,
      });
      expect(defaultRun.status).not.toBe(0);
      expect(defaultRun.stderr).toContain('MP_UPSTREAM_URL');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('小程序网关部署配置（compose.yaml / .env.example / Caddyfile）', () => {
  it('compose.yaml 与 .env.example 声明 YUZU_DNS_ORDER 透传且默认 ipv4first', () => {
    const compose = readFileSync(COMPOSE_FILE, 'utf8');
    expect(compose).toMatch(/^\s+YUZU_DNS_ORDER:\s*\$\{YUZU_DNS_ORDER:-ipv4first\}\s*$/m);

    const envExample = readFileSync(ENV_EXAMPLE_FILE, 'utf8');
    expect(envExample).toMatch(/^#\s*YUZU_DNS_ORDER=ipv4first\s*$/m);
  });

  it('Caddyfile 的 (gateway) 模板启用 encode zstd gzip 并被测试与正式站点复用', () => {
    const caddy = readFileSync(CADDY_FILE, 'utf8');
    const templateMatch = caddy.match(/\(gateway\)\s*\{([\s\S]*?)\n\}/);
    expect(templateMatch, '缺少 (gateway) 模板块').not.toBeNull();
    expect(templateMatch![1]).toMatch(/^\s*encode\s+zstd\s+gzip\s*$/m);
    expect(caddy).toContain('import gateway gateway-test');
    expect(caddy).toContain('import gateway gateway-prod');
  });

  describe.skipIf(!hasCompose && !process.env.CI)('docker compose config 只读展开核对（gateway-test / gateway-prod）', () => {
    let rootDir = '';
    let deployDir = '';
    let emptyEnv = '';

    beforeAll(() => {
      rootDir = mkdtempSync(join(tmpdir(), 'yuzu-gw-compose-'));
      deployDir = join(rootDir, 'src', 'gateway', 'deploy');
      mkdirSync(join(deployDir, 'caddy'), { recursive: true });
      copyFileSync(COMPOSE_FILE, join(deployDir, 'compose.yaml'));
      writeFileSync(join(deployDir, 'gateway-test.env'), '');
      emptyEnv = join(deployDir, 'empty.env');
      writeFileSync(emptyEnv, '');
    });

    afterAll(() => {
      if (rootDir) rmSync(rootDir, { recursive: true, force: true });
    });

    const expandServices = (vars: Record<string, string>) => {
      const r = spawnSync(
        'docker',
        ['compose', '-f', join(deployDir, 'compose.yaml'), '--env-file', emptyEnv, '--profile', 'prod', '-p', 'yuzu-gw-compose-check', 'config', '--format', 'json'],
        {
          cwd: deployDir,
          env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? rootDir, GATEWAY_BIND: '100.64.0.10', ...vars },
          encoding: 'utf8',
          timeout: 30_000,
        },
      );
      expect(r.status, `docker compose config 失败：${r.stderr || String(r.error)}`).toBe(0);
      return JSON.parse(r.stdout).services as Record<string, { environment: Record<string, string | null> }>;
    };

    it('未设置 YUZU_DNS_ORDER 时两个网关容器默认透传 ipv4first，配置后透传覆盖值', () => {
      const defaults = expandServices({});
      expect(defaults['gateway-test']?.environment.YUZU_DNS_ORDER).toBe('ipv4first');
      expect(defaults['gateway-prod']?.environment.YUZU_DNS_ORDER).toBe('ipv4first');

      const custom = expandServices({ YUZU_DNS_ORDER: 'verbatim' });
      expect(custom['gateway-test']?.environment.YUZU_DNS_ORDER).toBe('verbatim');
      expect(custom['gateway-prod']?.environment.YUZU_DNS_ORDER).toBe('verbatim');
    });
  });
});
