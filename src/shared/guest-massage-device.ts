// 对客按摩双 APK（包房按摩 / 休息按摩）与包房钟控面板 APK 的免登录 6 位设备码后台配对（店主 2026-12-23 / 2026-12-28，docs/ROOM_TERMINAL.md 第 11–12 节）：
//   设备不用终端号账号登录；第一次打开领一把设备钥匙（Cookie，库里只存 sha256）和一个 6 位设备码（终端号），
//   管理员在后台「包房终端」页输入设备上显示的 6 位设备码、手动选位置绑定。之后凭设备钥匙认出位置，不会因久不打开、改终端号密码掉线，
//   系统更新后钥匙照旧在，不用重新登录。设备 IP 会变（门店 2026-12-23 实测），不按 IP 认。

import type { TerminalBindType } from './room-terminal';

/** 后台 6 位设备码统一配对的终端类型：room 包房按摩 / lounge 休息按摩 / panel 包房钟控 */
export const PAIRED_DEVICE_MODES = ['room', 'lounge', 'panel'] as const;
export type PairedDeviceMode = (typeof PAIRED_DEVICE_MODES)[number];

/** 对客按摩双 APK 设备钥匙 Cookie（只发给 /api/room-terminal/guest-massage） */
export const GM_DEVICE_COOKIE = 'yuzu_gm_device';
/** 包房钟控面板 APK 设备钥匙 Cookie（只发给 /api/room-terminal，不含 guest-massage） */
export const PANEL_DEVICE_COOKIE = 'yuzu_panel_device';

/** 终端号 / 设备码用的字：去掉容易看错的 0 / 1 / I / L / O（迁移 1087 的 CHECK 同一套） */
export const GM_PAIR_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const GM_PAIR_CODE_PATTERN = /^[2-9A-HJKMNP-Z]{6}$/;
/** 终端号 / 设备码多久过期（分钟）：过了设备自动换一个新号 */
export const GM_PAIR_CODE_MINUTES = 15;
/** 设备显示 6 位码时多久问一次绑好了没有（毫秒） */
export const GM_DEVICE_POLL_MS = 4000;
/** 设备多久没来取数据算离线（秒；与包房终端同一个口径） */
export const GM_DEVICE_OFFLINE_SECONDS = 120;

/** 输入的终端号整理成库里的写法：去掉空格与横杠、转大写 */
export const normalizePairCode = (raw: string) => raw.replace(/[\s-]+/g, '').toUpperCase();
/** 电视 / 面板与后台显示的写法：三位一组 */
export const formatPairCode = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

export const GM_DEVICE_MODE_LABELS: Record<PairedDeviceMode, string> = {
  room: '包房按摩',
  lounge: '休息按摩',
  panel: '包房钟控',
};

/**
 * 后台「按位置搜索指定设备」纯匹配逻辑：
 *   - 忽略前后空格与大小写；支持去掉中间空格直接匹配房号/床位（如「l 101」匹配「L101」）；
 *   - 支持多关键词空格分隔组合（如「L101 钟控」「S301 包房按摩」），匹配位置名称、设备类型名与最近 IP。
 */
export function matchesDeviceLocation(device: Pick<GuestMassageDeviceRow, 'spaceLabel' | 'mode' | 'lastIp'>, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const compactQ = q.replace(/\s+/g, '');
  const compactSpace = device.spaceLabel.replace(/\s+/g, '').toLowerCase();
  if (compactSpace.includes(compactQ)) return true;
  const haystack = `${device.spaceLabel} ${GM_DEVICE_MODE_LABELS[device.mode]} ${device.lastIp}`.toLowerCase();
  return q.split(/\s+/).every((token) => haystack.includes(token));
}

/** GET /api/room-terminal/guest-massage/device 或 /api/room-terminal/panel-device：这只 APK 现在的状态（不用登录） */
export type GuestMassageDeviceState =
  /** 还没领过号（或钥匙没了）：页面/APK 去领号 */
  | { state: 'none'; timezone: string }
  /** 待绑：设备上显示 6 位设备码，等管理员在后台输入 */
  | { state: 'pending'; timezone: string; mode: PairedDeviceMode; code: string; expiresAt: string; serverTime: string }
  /** 已绑：staffId 是背后的终端号账号（本机「结果待确认」记录按它分） */
  | { state: 'bound'; timezone: string; mode: PairedDeviceMode; staffId: number; label: string }
  /** 旧版用终端号登录绑好的（登录还没过期时可自动换成设备钥匙） */
  | { state: 'legacy'; timezone: string; staffId: number }
  /** 绑过、后来在后台解绑了（或这个位置的终端解绑了）：设备重新领号 */
  | { state: 'ended'; timezone: string; reason: string }
  /** 绑着，但背后的终端号账号停用了：请店长处理 */
  | { state: 'account_off'; timezone: string };

/** 后台：一只在用的 6 位码配对设备（包房钟控 / 包房按摩 / 休息按摩） */
export interface GuestMassageDeviceRow {
  id: number;
  mode: PairedDeviceMode;
  spaceId: number;
  spaceLabel: string;
  boundByName: string;
  boundAt: string;
  firstIp: string;
  lastIp: string;
  lastSeenAt: string | null;
  online: boolean;
}

/** GET /api/guest-massage/devices：后台「终端设备 · 绑定位置」一块 */
export interface GuestMassageDevicesView {
  serverTime: string;
  /** 能不能绑定、解绑（「维护技师名册」） */
  canManage: boolean;
  devices: GuestMassageDeviceRow[];
}

/** GET /api/guest-massage/devices/lookup?code=：输入 6 位设备码后先看一眼是哪只 APK、从哪来的 */
export interface GuestMassageDeviceLookup {
  code: string;
  mode: PairedDeviceMode;
  firstIp: string;
  userAgent: string;
  createdAt: string;
  expiresAt: string;
}

/** GET /api/guest-massage/devices/positions：能绑的位置（与包房终端同一份房型、房号）；bound 是每个位置已经绑了哪几种 APK */
export interface GuestMassagePositions {
  types: TerminalBindType[];
  bound: { spaceId: number; mode: PairedDeviceMode }[];
}
