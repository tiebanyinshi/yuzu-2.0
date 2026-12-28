// 网吧首版。员工看管理资料，客机网页只拿显示字段和游戏编号。
import type { Feature, Intent, Selection } from './netcafe-services';
import type { NetcafeSeat } from './netcafe';
import type { NetcafeMachineState } from './netcafe-monitor';

export interface GameCard {
  id: number;
  name: string;
  category: string;
  cover: string;
  recommended: boolean;
  launches: number;
}

export interface GameEntry extends GameCard {
  executable: string;
  launchArgs: string[];
  sortOrder: number;
  version: number;
  active: boolean;
}

export interface MachineRow {
  id: number;
  hostname: string;
  mac: string;
  shellVersion: string;
  lastIp: string;
  lastSeenAt: string | null;
  conflictAt: string | null;
  lastState: NetcafeMachineState;
  spaceId: number | null;
  bindingVersion: number;
  installedGames: number[] | null;
}

export interface NetcafeView {
  features: Feature[];
  pairing: 'ready' | 'waiting' | 'restore';
  serverTime: string;
  endEnabled: boolean;
  machines: MachineRow[];
  games: GameEntry[];
  spaces: { id: number; code: string; businessType: string; occupied: boolean }[];
}

export interface NetcafePoll {
  handoff?: number;
  transferHold?: 'source' | 'destination';
  services?: boolean;
  instance: string;
  seat: NetcafeSeat;
  timezone: string;
  tariff: string | null;
  bindingVersion: number;
  endEnabled: boolean;
}

export type GameEdit = Omit<GameEntry, 'launches' | 'id'> & { id?: number };
export type GameSave = GameEdit & { clientKey: string };
export type BindSave = { id: number; bindingVersion: number; spaceId: number | null; clientKey: string };
export type EndRequest = { usageId: number; bindingVersion: number; clientKey: string };

// 只允许游戏根目录下的相对路径。外壳再核对实际磁盘路径和文件类型。
export function netcafeExecutable(path: string): boolean {
  const parts = path.split('/');
  if (path.length > 512 || parts.length < 2 || !/\.exe$/i.test(path)) return false;
  if (/^(?:cmd|powershell|pwsh|wscript|cscript|rundll32|mshta|regsvr32|explorer|conhost|taskkill|shutdown|reg|msiexec|control)\.exe$/i.test(parts.at(-1)!)) return false;
  return parts.every((part) => !!part && !Array.from(part).some((c) => c.charCodeAt(0) < 32) && !/^[ .]|[ .]$|[<>:"\\|?*]/.test(part) && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}

export function netcafeArguments(args: string[]): boolean {
  return args.length <= 32 && args.join(' ').length <= 2048 && args.every((a) => /^[\p{L}\p{N}_ .+=-]{1,128}$/u.test(a) && !a.includes('..'));
}

export interface GameFile {
  id: number;
  executable: string;
  version: number;
}
export type GuestSeat =
  | Exclude<NetcafeSeat, { status: 'active' }>
  | Omit<Extract<NetcafeSeat, { status: 'active' }>, 'usageId'>
  | { status: 'offline'; inUse: boolean }
  | { status: 'denied' }
  | { status: 'ended'; remaining: number };
export interface GuestScreen {
  transferHold?: 'source' | 'destination';
  services?: boolean;
  seat: GuestSeat;
  label: string;
  tariff: string | null;
  timezone: string;
  games: GameCard[];
  menuVersion?: number;
  autoRestart?: boolean;
  endEnabled: boolean;
  pending: boolean;
  simulation: boolean;
  note: string;
}
// 菜单不变时只传计时与状态。初次打开、重新加载或丢失缓存时不传版本，取完整菜单。
export type GuestFrame = GuestScreen | (Omit<GuestScreen, 'games'> & { games: null; menuVersion: number });
export interface NetcafeBridge {
  options?: () => Promise<Selection>;
  request?: (intent: Intent | null) => Promise<string>;
  screen: (menuVersion?: number) => Promise<GuestFrame>;
  end: () => Promise<void>;
  launch: (id: number) => Promise<void>;
}
