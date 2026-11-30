// 饭堂门口的扫码终端（8.2.43，店主 2026-11-30，docs/V8243_CANTEEN_TERMINAL.md）：门店系统上的终端专用扫码页，
// 设备钥匙登录、只能核餐。后台（应用工作台 → 柚子饭堂 → 门口终端）登记终端、给配对码，终端上输入配对码换设备钥匙。

import type { CanteenCheckinRow, Meal, MealWindow } from './canteen';

/** 配对码：8 位，去掉容易看错的字符（0/O、1/I/L），15 分钟内有效、用一次 */
export const TERMINAL_PAIR_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const TERMINAL_PAIR_LENGTH = 8;
export const TERMINAL_PAIR_MINUTES = 15;
/** 终端页的地址（门店系统上，不用员工登录） */
export const TERMINAL_PATH = '/canteen-terminal';

/** 配对码写法：去掉空格与短横、转大写 */
export function normalizePairCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

/** 后台「门口终端」列表的一行 */
export interface CanteenTerminalRow {
  id: number;
  name: string;
  /** 配上了（有设备钥匙） */
  paired: boolean;
  pairedAt: string | null;
  lastSeenAt: string | null;
  /** 有没用掉的配对码时它的到期时间 */
  pairExpiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdByName: string;
  /** 今天在这台终端上记上的人次 */
  todayCount: number;
}

/** 新建、重新配对：配对码只在这一次的回复里出现 */
export interface CanteenTerminalPairCode {
  terminal: CanteenTerminalRow;
  pairCode: string;
  expiresAt: string;
}

/** 终端自己的状态（终端页一进来、每分钟刷新） */
export interface CanteenTerminalMe {
  terminal: { id: number; name: string };
  /** 正在开饭的那一餐；不在开饭时间为空 */
  current: { meal: Meal; date: string } | null;
  /** 开饭时间（不在开饭时间时页面上列出来） */
  meals: MealWindow[];
  /** 饭堂的「今天」（开饭那一餐的日子，或门店日期） */
  today: string;
  /** 各餐今天记上的人次（全部终端与负责人一起算） */
  counts: Record<Meal, number>;
  /** 这台终端今天记上的（最近的在前，最多 60 条）：页面一打开就有名单 */
  recent: CanteenCheckinRow[];
}
