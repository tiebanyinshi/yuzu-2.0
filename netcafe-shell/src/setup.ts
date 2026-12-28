// 仅由本机配置程序使用。场地与设备凭据只进入受管文件和联测请求，绝不进入页面或日志。
import { createHash, randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { settings, type Settings } from './windows';

export class SetupError extends Error {}
export type Site = Pick<Settings, 'instance' | 'siteKey' | 'origin'> & { storeId: number };
export type SiteForm = Omit<Site, 'siteKey'> & { operatorId?: number };
export type Adapter = { name: string; mac: string };
const random = () => randomBytes(32).toString('hex');
const macPattern = /^[\da-f][02468ace](?::[\da-f]{2}){5}$/i;

function site(input: Site): Site {
  const { origin, instance, storeId, siteKey } = input;
  if (typeof origin !== 'string' || !URL.canParse(origin) || new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin)
    throw new SetupError('请填写受信任的 HTTPS 地址，只写域名和端口，不带路径、账号或末尾斜线。');
  if (!['demo', 'dev', 'test'].includes(instance) || !Number.isSafeInteger(storeId) || storeId < 1 || typeof siteKey !== 'string' || !/^[0-9a-f]{64}$/.test(siteKey))
    throw new SetupError('请核对联测实例、门店编号和场地文件。');
  return { origin, instance, storeId, siteKey };
}

export function readJson(path: string) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 8192) throw new SetupError('配置文件格式不正确。');
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}

export function readSite(path: string) {
  return site(readJson(path));
}

export function createSiteFiles(folder: string, input: SiteForm) {
  const config = site({ ...input, siteKey: random() });
  if (input.operatorId !== undefined && (!Number.isSafeInteger(input.operatorId) || input.operatorId < 1)) throw new SetupError('下机经办账号编号请填正整数，或留空由前台结束。');
  const hash = createHash('sha256').update(config.siteKey).digest('hex');
  const env = ['# 只加入对应的隔离实例，保留原有数据库和实例设置', 'NETCAFE_SITE_SHA256=' + hash, 'NETCAFE_STORE_ID=' + config.storeId, 'NETCAFE_OPERATOR_ID=' + (input.operatorId ?? ''), ''].join(
    '\n',
  );
  // 每次新建独立目录，不能覆盖已经配对的环境。
  const out = join(folder, 'TangqiLab-' + config.instance + '-' + config.storeId + '-' + hash.slice(0, 10));
  mkdirSync(out, { mode: 0o700 });
  writeFileSync(join(out, 'TangqiLab.private.json'), JSON.stringify(config), { flag: 'wx', mode: 0o600 });
  writeFileSync(join(out, 'netcafe.env'), env, { flag: 'wx', mode: 0o600 });
  return out;
}

export function adapters(cards: ReturnType<typeof import('node:os').networkInterfaces>): Adapter[] {
  const seen = new Set<string>();
  const result: Adapter[] = [];
  for (const [name, list] of Object.entries(cards)) {
    for (const card of list ?? []) {
      const mac = card.mac.toUpperCase();
      if (card.internal || !macPattern.test(mac) || mac === '00:00:00:00:00:00' || seen.has(mac)) continue;
      seen.add(mac);
      result.push({ name, mac });
    }
  }
  return result;
}

export function prepareSeat(input: Site, mac: string, gamesRoot: string, cards: Adapter[]): Settings {
  if (!cards.some((c) => c.mac === mac)) throw new SetupError('主网卡不在本机，请重新选择。');
  try {
    return settings({ ...site(input), deviceKey: random(), mac, gamesRoot, mode: 'simulate', reboot: false, startDesktop: false });
  } catch {
    throw new SetupError('请核对主网卡和游戏目录。目录要带盘符，不能是磁盘根目录。');
  }
}

export function saveSeat(folder: string, config: Settings) {
  settings(config);
  if (config.mode !== 'simulate' || !config.storeId) throw new SetupError('装机只允许写入模拟联测配置。');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // 先完整落盘，再原子发布。并发执行或已有配置时不能替换设备身份。
  const pending = join(folder, random() + '.tmp');
  writeFileSync(pending, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx', flush: true });
  try {
    linkSync(pending, join(folder, 'station.local.json'));
  } finally {
    unlinkSync(pending);
  }
}

interface Probe {
  instance: string;
  registered: boolean;
  spaceCode: string | null;
  tariff: string | null;
  endEnabled: boolean;
}
export async function checkStation(config: Settings, hostname: string, request: typeof fetch = fetch): Promise<Probe> {
  settings(config);
  if (!config.storeId) throw new SetupError('旧配置没有门店编号。请保留原凭据，在原文件补上数字 storeId 后重试。');
  if (!/^[A-Z0-9]([A-Z0-9-]{0,61}[A-Z0-9])?$/.test(hostname)) throw new SetupError('请核对电脑名，例如 NB01。');
  const options = { redirect: 'error', cache: 'no-store', credentials: 'omit' } as const;
  try {
    // 先不带任何钥匙核对实例。禁止跟随重定向，使用系统信任的 HTTPS 证书。
    const r = await request(config.origin + '/api/ping', { ...options, signal: AbortSignal.timeout(5000) });
    const ping = r.ok && (await r.json());
    if (ping?.ok !== true || ping.instance !== config.instance) throw new SetupError('服务器实例不符，未发送凭据。请确认测试或演示地址。');
    const res = await request(config.origin + '/api/netcafe/seat/check', {
      ...options,
      method: 'POST',
      signal: AbortSignal.timeout(6000),
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + config.siteKey,
        'x-netcafe-device': config.deviceKey,
        'x-netcafe-boot': random(),
        'x-netcafe-instance': config.instance,
      },
      body: JSON.stringify({ mac: config.mac, hostname, storeId: config.storeId }),
    });
    if (res.status === 404) throw new SetupError('检查服务版本及联测开关，加载 netcafe.env 后重启独立实例。');
    if (res.status === 409) throw new SetupError('原机已登记，请恢复该机原配置，核对电脑名、主网卡和机位绑定。');
    if (res.status === 429) throw new SetupError('检测过于频繁，请稍后重试。');
    if (!res.ok) throw new SetupError('联测检测被拒绝。请核对门店编号、场地文件和服务器配置。');
    const data = (await res.json()) as Probe;
    if (
      data.instance !== config.instance ||
      typeof data.registered !== 'boolean' ||
      typeof data.endEnabled !== 'boolean' ||
      [data.spaceCode, data.tariff].some((v) => v !== null && (typeof v !== 'string' || !v.trim() || v.length > 512)) ||
      (!data.registered && data.spaceCode !== null) ||
      (!data.spaceCode && data.tariff !== null)
    )
      throw new SetupError('联测服务返回内容不完整，请核对版本。');
    const { instance, registered, spaceCode, tariff, endEnabled } = data;
    return { instance, registered, spaceCode, tariff, endEnabled };
  } catch (err) {
    if (err instanceof SetupError) throw err;
    throw new SetupError('无法连接。请核对网络、HTTPS 地址、证书和服务状态。');
  }
}
