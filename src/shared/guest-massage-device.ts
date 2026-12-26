// 对客按摩双 APK（包房按摩 / 休息按摩）的设备绑定（店主 2026-12-23，docs/ROOM_TERMINAL.md 第 11 节，PENDING_DECISIONS GM10–GM14）：
//   电视上的 APK 不再用终端号账号登录；第一次打开领一把设备钥匙（只在那只 APK 的 Cookie 里）和一个 6 位终端号，
//   管理员在后台「包房终端」页输入电视上显示的终端号、手动选位置绑定。之后凭钥匙认出位置，不会因为久不打开掉线，
//   系统更新后刷新页面钥匙照旧在，不用重新登录。电视的 IP 会变（门店 2026-12-23 实测），不按 IP 认。

import type { GuestMassageMode } from './guest-massage';
import type { TerminalBindType } from './room-terminal';

/** 终端号用的字：去掉容易看错的 0 / 1 / I / L / O（迁移 1087 的 CHECK 同一套） */
export const GM_PAIR_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const GM_PAIR_CODE_PATTERN = /^[2-9A-HJKMNP-Z]{6}$/;
/** 终端号多久过期（分钟）：过了电视自动换一个新号 */
export const GM_PAIR_CODE_MINUTES = 15;
/** 电视显示终端号时多久问一次绑好了没有（毫秒） */
export const GM_DEVICE_POLL_MS = 4000;
/** 设备多久没来取数据算离线（秒；与包房终端同一个口径） */
export const GM_DEVICE_OFFLINE_SECONDS = 120;

/** 输入的终端号整理成库里的写法：去掉空格与横杠、转大写 */
export const normalizePairCode = (raw: string) => raw.replace(/[\s-]+/g, '').toUpperCase();
/** 电视上与后台显示的写法：三位一组 */
export const formatPairCode = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

export const GM_DEVICE_MODE_LABELS: Record<GuestMassageMode, string> = { room: '包房按摩', lounge: '休息按摩' };

/** GET /api/room-terminal/guest-massage/device：这只 APK 现在的状态（不用登录） */
export type GuestMassageDeviceState =
  /** 还没领过号（或钥匙没了）：页面去领号 */
  | { state: 'none'; timezone: string }
  /** 待绑：电视上显示终端号，等管理员在后台输入 */
  | { state: 'pending'; timezone: string; mode: GuestMassageMode; code: string; expiresAt: string; serverTime: string }
  /** 已绑：staffId 是背后的终端号账号（本机「结果待确认」记录按它分） */
  | { state: 'bound'; timezone: string; mode: GuestMassageMode; staffId: number; label: string }
  /** 2026-12-23 以前用终端号登录、在电视上绑的（登录还没过期时照旧能用） */
  | { state: 'legacy'; timezone: string; staffId: number }
  /** 绑过、后来在后台解绑了（或这个位置的终端解绑了）：页面去重新领号 */
  | { state: 'ended'; timezone: string; reason: string }
  /** 绑着，但背后的终端号账号停用了：请店长处理 */
  | { state: 'account_off'; timezone: string };

/** 后台：一只在用的对客按摩 APK */
export interface GuestMassageDeviceRow {
  id: number;
  mode: GuestMassageMode;
  spaceId: number;
  spaceLabel: string;
  boundByName: string;
  boundAt: string;
  firstIp: string;
  lastIp: string;
  lastSeenAt: string | null;
  online: boolean;
}

/** GET /api/guest-massage/devices：后台「对客按摩电视」一块 */
export interface GuestMassageDevicesView {
  serverTime: string;
  /** 能不能绑定、解绑（「维护技师名册」） */
  canManage: boolean;
  devices: GuestMassageDeviceRow[];
}

/** GET /api/guest-massage/devices/lookup?code=：输入终端号后先看一眼是哪只 APK、从哪来的 */
export interface GuestMassageDeviceLookup {
  code: string;
  mode: GuestMassageMode;
  firstIp: string;
  userAgent: string;
  createdAt: string;
  expiresAt: string;
}

/** GET /api/guest-massage/devices/positions：能绑的位置（与包房终端同一份房型、房号）；bound 是每个位置已经绑了哪几种 APK */
export interface GuestMassagePositions {
  types: TerminalBindType[];
  bound: { spaceId: number; mode: GuestMassageMode }[];
}
