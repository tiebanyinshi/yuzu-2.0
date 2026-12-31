// 正在操作标签（防并发第二期 BK12、BK13，店主 2026-12-22 原则「其他主要靠提醒」）：谁正在给哪张手牌（哪一桌）结账、加单，别处打开时先看得到。
// 只提醒、不锁：标签取不到、关掉了，结账和下单照常，提交时原来的排队与核对照旧兜底。

import { MAX_GROUP_CHECKOUT_VISITS } from './frontdesk';

/** settle 结账、add 加单、plan 安排项目（房态、项目安排、泡池）；view 只是打开着这张账单（BK28），浅灰写着、从不弹窗 */
export const DESK_ACTIONS = ['settle', 'add', 'plan', 'view'] as const;
export type DeskAction = (typeof DESK_ACTIONS)[number];
const DESK_ACTION_LABELS: Record<Exclude<DeskAction, 'view'>, string> = { settle: '结账', add: '加单', plan: '安排项目' };

/** 页面多久报到一次；服务端多久没收到就当人走了（断网、关机）；页面上多久没有动作就不再算「正在操作」 */
export const PRESENCE_PING_MS = 10_000;
export const PRESENCE_EXPIRE_MS = 45_000;
export const PRESENCE_IDLE_MS = 180_000;
export const MAX_DEVICE_NAME = 12;
/** 一次报到最多几件事、一件事最多几张手牌（几桌，对齐大团收银上限） */
export const MAX_PRESENCE_ITEMS = 6;
export const MAX_PRESENCE_TARGETS = MAX_GROUP_CHECKOUT_VISITS;

/** 别处正在做的一件事 */
export interface DeskPresence {
  id: number;
  by: string;
  /** 那台机器在「网络与同步」里起的名字（没起的是登记的终端编号）；都没有为空 */
  device: string;
  /** 同一个账号、在另一处登录 */
  sameStaff: boolean;
  action: DeskAction;
  visitIds: number[];
  sessionIds: number[];
}
export interface DeskPresenceReply {
  /** 后台关掉了没有 */
  on: boolean;
  others: DeskPresence[];
}

/** 「小王 · 收银台1」；同一个账号又没给机器起名的写明是另一处登录 */
export const presenceWho = (p: Pick<DeskPresence, 'by' | 'device' | 'sameStaff'>) => (p.device ? `${p.by} · ${p.device}` : p.sameStaff ? `${p.by}（另一处登录）` : p.by);

/** 「小王 · 收银台1 正在给 A12、A13 结账」；target 不给就不写是哪张，牌号两边的空格由调用方带 */
export const presenceText = (p: Pick<DeskPresence, 'by' | 'device' | 'sameStaff' | 'action'>, target = '') =>
  p.action === 'view' ? `${presenceWho(p)} 已打开${target.trimEnd()}` : `${presenceWho(p)} 正在${target && `给${target}`}${DESK_ACTION_LABELS[p.action]}`;
/** 列表、桌台上的小标记：「小王 结账中」「小王 已打开」 */
export const presenceShort = (p: Pick<DeskPresence, 'by' | 'device' | 'sameStaff' | 'action'>) => `${presenceWho(p)} ${p.action === 'view' ? '已打开' : `${DESK_ACTION_LABELS[p.action]}中`}`;

/** 别处正在结账时加单（BK13）：页面带这个请求头才问，值是已经给员工看过的那几件（逗号分开），第一次带 `0`；不带的（客人自助、旧页面、断网补单）照常入账 */
export const SETTLING_SEEN_HEADER = 'x-yuzu-settling-seen';
export const BILL_SETTLING_CODE = 'BILL_SETTLING';

/** 拒绝里带的「谁正在结账」（页面用）；对不上样子的当作没有 */
export function settlingOf(details: Record<string, unknown> | undefined): DeskPresence[] {
  const list = details?.settling;
  return Array.isArray(list) ? (list as DeskPresence[]).filter((p) => !!p && Number.isSafeInteger(p.id)) : [];
}
