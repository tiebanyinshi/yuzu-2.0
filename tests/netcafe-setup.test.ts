import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, type NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { desktop } from '../netcafe-shell/src/windows';
import { libraryReply } from '../netcafe-shell/src/managed';
import { Refused } from '../netcafe-shell/src/station';
import { expect, it } from 'vitest';
import { adapters, checkStation, createSiteFiles, prepareSeat, readJson, readSite, saveSeat } from '../netcafe-shell/src/setup';

const mac = '02:00:00:00:00:01';
const cards = [{ name: '主网卡', mac }];
const form = { origin: 'https://lab.invalid', instance: 'demo', storeId: 3 } as const;
const config = () => prepareSeat({ ...form, siteKey: randomBytes(32).toString('hex') }, mac, 'D:\\Games', cards);
function directory(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'netcafe-setup-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
it('只生成隔离场地与三个服务端参数，同一门店再次导出不覆盖旧文件', () =>
  directory((dir) => {
    const path = createSiteFiles(dir, { ...form, operatorId: 12 });
    const read = () => readSite(join(path, 'TangqiLab.private.json'));
    const site = read();
    expect(site).toEqual({ ...form, siteKey: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const digest = createHash('sha256').update(site.siteKey).digest('hex');
    const env = readFileSync(join(path, 'netcafe.env'), 'utf8');
    expect(env).not.toContain(site.siteKey);
    expect(env.split('\n').filter((l) => l.includes('='))).toEqual(['NETCAFE_SITE_SHA256=' + digest, 'NETCAFE_STORE_ID=3', 'NETCAFE_OPERATOR_ID=12']);
    const next = createSiteFiles(dir, form);
    expect(next).not.toBe(path);
    expect(readFileSync(join(next, 'netcafe.env'), 'utf8')).toContain('NETCAFE_OPERATOR_ID=\n');
    expect(read()).toEqual(site);
    expect(readSite(join(next, 'TangqiLab.private.json')).siteKey).not.toBe(site.siteKey);
  }));
it('拒绝未授权实例、带账号或路径的地址、越界数据和超大文件', () =>
  directory((dir) => {
    for (const origin of ['http://lab.invalid', 'https://account@lab.invalid', 'https://lab.invalid/a', 'https://lab.invalid?x=1']) expect(() => createSiteFiles(dir, { ...form, origin })).toThrow();
    for (const instance of ['prod', 'trial', 'shadow', 'unset']) expect(() => createSiteFiles(dir, { ...form, instance: instance as 'demo' })).toThrow();
    expect(() => createSiteFiles(dir, { ...form, operatorId: 0 })).toThrow();
    expect(() => createSiteFiles(dir, { ...form, storeId: 1.5 })).toThrow();
    expect(readdirSync(dir)).toHaveLength(0);
    const file = join(dir, 'site.json');
    writeFileSync(file, '\uFEFF' + JSON.stringify(config()));
    expect(readSite(file)).not.toHaveProperty('deviceKey');
    writeFileSync(file, ' '.repeat(8192) + '{}');
    expect(() => readJson(file)).toThrow();
  }));
it('主网卡去重排除组播、回环和空网卡，每台电脑单独生成模拟配置且不能静默换机', () =>
  directory((dir) => {
    const card = (mac: string, internal = false) => ({ mac, internal }) as NetworkInterfaceInfo;
    expect(adapters({ 主网卡: [card(mac), card(mac)], 其他: [card('03:01:02:03:04:05'), card('00:00:00:00:00:00'), card('02:01:02:03:04:05', true)] })).toEqual(cards);
    const first = { ...config(), storeId: form.storeId };
    expect(() => prepareSeat(first, mac, 'D:\\Games', [])).toThrow();
    expect(() => prepareSeat(first, mac, 'D:\\..\\Games', cards)).toThrow();
    expect(() => prepareSeat(first, mac, 'D:\\', cards)).toThrow();
    const other = prepareSeat(first, mac, 'D:\\Games', cards);
    expect(other.deviceKey).not.toBe(first.deviceKey);
    expect(other).toEqual({ ...first, deviceKey: other.deviceKey });
    expect(() => saveSeat(dir, { ...first, mode: 'windows-lab' })).toThrow();
    expect(existsSync(join(dir, 'station.local.json'))).toBe(false);
    saveSeat(dir, first);
    expect(() => saveSeat(dir, other)).toThrow();
    expect(readdirSync(dir)).toEqual(['station.local.json']);
    expect(readJson(join(dir, 'station.local.json'))).toEqual({ ...first, mode: 'simulate', reboot: false, startDesktop: false });
  }));
it('先匿名核对实例，核对失败不发凭据，拒绝重定向、意外响应和服务端报错详情', async () => {
  const pc = config();
  const calls: string[] = [];
  await expect(
    checkStation(pc, 'NB01', async (url, opts) => {
      calls.push(String(url));
      expect(opts?.redirect).toBe('error');
      expect(opts?.headers).toBeUndefined();
      return Response.json({ ok: true, instance: 'prod' });
    }),
  ).rejects.toThrow('未发送凭据');
  expect(calls).toEqual([form.origin + '/api/ping']);
  const check = (response: Response) =>
    checkStation(pc, 'NB01', async (url, opts) => {
      if (String(url).endsWith('ping')) return Response.json({ ok: true, instance: form.instance });
      expect(opts?.redirect).toBe('error');
      expect(JSON.parse(String(opts?.body))).toEqual({ mac, hostname: 'NB01', storeId: 3 });
      return response;
    });
  const good = { instance: 'demo', registered: true, spaceCode: 'NB01', tariff: '联测价', endEnabled: false };
  await expect(check(Response.json({ ...good, secret: 'ignore' }))).resolves.toEqual(good);
  await expect(check(Response.json({ ...good, tariff: 1 }))).rejects.toThrow('不完整');
  await expect(check(new Response(pc.siteKey, { status: 409 }))).rejects.toThrow('恢复该机原配置');
  await expect(
    checkStation(pc, 'NB01', async () => {
      throw new Error(pc.deviceKey);
    }),
  ).rejects.toThrow('无法连接');
});

it('游客游戏库只读演示机公开配置，拒绝钥匙、错误站点与不安全目录', () => {
  const { origin, instance, gamesRoot, mac } = config();
  const profile = { origin, instance, gamesRoot, mac };
  expect(desktop(profile)).toEqual(profile);
  for (const entry of [
    config(),
    { ...profile, siteKey: 'x' },
    { ...profile, deviceKey: 'x' },
    { ...profile, origin: 'http://lab.invalid' },
    { ...profile, instance: 'dev' as const },
    { ...profile, gamesRoot: 'C:\\Games\\..\\Windows' },
  ]) {
    expect(() => desktop(entry)).toThrow();
  }
});

it('游戏库区分本机拒绝和通信中断，不能把无数据的回执当成功', () => {
  expect(libraryReply('{"status":200,"data":{"ended":true}}\n')).toEqual({ ended: true });
  expect(() => libraryReply('{"status":403,"data":null}')).toThrow(Refused);
  expect(() => libraryReply('{"status":503,"data":null}')).toThrow('机位服务暂不可用');
  expect(() => libraryReply('{"status":200,"data":null}')).toThrow();
  expect(() => libraryReply('{"status":200')).toThrow();
});
