import { realpathSync, statSync } from 'node:fs';
import { win32 as path } from 'node:path';
import { netcafeArguments, netcafeExecutable, type GameEntry, type GameFile } from '../../src/shared/netcafe-games';

export interface Settings {
  origin: string;
  instance: 'dev' | 'demo' | 'test';
  siteKey: string;
  deviceKey: string;
  storeId?: number;
  mac: string;
  gamesRoot: string;
  mode: 'simulate' | 'windows-lab';
  startDesktop: boolean;
  reboot: boolean;
}

type Desktop = Pick<Settings, 'origin' | 'instance' | 'mac' | 'gamesRoot'>;

function checkDesktop(input: Desktop) {
  const url = new URL(input.origin);
  if (
    url.protocol !== 'https:' ||
    input.origin !== url.origin ||
    !['dev', 'demo', 'test'].includes(input.instance) ||
    typeof input.gamesRoot !== 'string' ||
    !/^[a-z]:\\[^:]+$/i.test(input.gamesRoot) ||
    path.normalize(input.gamesRoot) !== input.gamesRoot ||
    !/^[a-f0-9][02468ace](:[a-f0-9]{2}){5}$/i.test(input.mac) ||
    input.mac === '00:00:00:00:00:00'
  )
    throw new Error('请检查桌面配置');
}

// 游戏库没有任何场地或设备钥匙。误放完整配置时拒绝启用。
export function desktop(input: Desktop) {
  checkDesktop(input);
  if (input.instance !== 'demo' || Object.keys(input).some((k) => !['origin', 'instance', 'mac', 'gamesRoot'].includes(k))) throw new Error('请使用管理员生成的游戏库配置');
  return input;
}

export function settings(input: Settings) {
  checkDesktop(input);
  const valid = (key: string) => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key);
  if (
    !valid(input.siteKey) ||
    !valid(input.deviceKey) ||
    input.siteKey === input.deviceKey ||
    (input.storeId !== undefined && (!Number.isSafeInteger(input.storeId) || input.storeId <= 0)) ||
    !['simulate', 'windows-lab'].includes(input.mode) ||
    typeof input.reboot !== 'boolean' ||
    typeof input.startDesktop !== 'boolean' ||
    (input.mode === 'simulate' && (input.reboot || input.startDesktop))
  )
    throw new Error('请检查机位配置');
  return input;
}

// 游戏盘是管理员维护的只读盘。禁止盘符切换、目录逃逸、联接点重定向和将参数当命令执行。
export function allowedFile(root: string, relative: string, actual: string) {
  if (!netcafeExecutable(relative)) return false;
  const expected = path.join(root, relative);
  return actual.toLowerCase() === expected.toLowerCase() && path.relative(root, actual).toLowerCase() === relative.replaceAll('/', '\\').toLowerCase();
}

export function gameFile(root: string, game: GameFile) {
  if (process.platform !== 'win32' || !netcafeExecutable(game.executable)) return null;
  try {
    const file = realpathSync.native(path.join(root, game.executable));
    return allowedFile(root, game.executable, file) && statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

export function launchInfo(root: string, game: GameEntry) {
  const file = gameFile(root, game);
  if (!file || !Array.isArray(game.launchArgs) || !netcafeArguments(game.launchArgs)) throw new Error('此游戏暂不可用');
  return { file, args: game.launchArgs, cwd: path.dirname(file) };
}
