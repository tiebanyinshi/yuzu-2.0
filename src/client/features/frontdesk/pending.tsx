import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Hourglass } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { PRICE_TIERS, type PriceTier } from '@shared/catalog';
import type { FrontdeskOpLookup } from '@shared/frontdesk';
import { BILL_SETTLING_CODE, SETTLING_SEEN_HEADER, settlingOf } from '@shared/desk-presence';
import { REPEAT_ORDER_CODE, REPEAT_SEEN_HEADER, repeatsOf, seenHeaderValue } from '@shared/repeat-order';
import { api, errorMessage, isRejected, notSentAsRejection, UncertainError, type ApiError } from '../../lib/api';
import { onReconnect } from '../../lib/connection';
import { useOptionalSession } from '../../lib/session';
import { dropUnplaced, fromOrderPage, noteUnplaced, setOnPage, settleUnplaced } from './unplaced';
import { askRepeat, askSettling } from '../../lib/repeatAsk';
import { formatDateTime, uuid } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Button, Notice } from '../../components/ui';

// 前台「结果待确认」的操作（接待发牌、挂账、换牌、结账，以及餐饮的开台、桌台点单、桌台结账），保存在本机浏览器里。
//
// 提交前先记下操作编号、对象和原请求，并读回核对确实已保存；保存不了（存储已满或被禁用）就不发请求。
// 只有确认了结果（成功、服务端明确拒绝、员工作废且服务端确认作废）才删除。
// 关闭对话框、刷新、切换手牌或重新登录后，同一对象上仍提示待确认，原操作确认前不能另起一笔。
// 处理方式：
//   · 查回：只读查询，查不到只代表此刻还没有已提交的结果，不能据此断定没有生效；
//   · 按原内容重新提交：沿用原编号与原请求，服务端保证只生效一次；重提被明确拒绝时，先在服务端作废编号再下结论；
//   · 确认作废：服务端先把编号登记为作废，原请求之后即使到达也整笔回滚，然后才允许重新填写。
// 断网后自动核对（8.1.15，docs/FRONTDESK_RISK_V8115.md 第 2.4 节）：网络恢复时按原编号查一遍——已经生效的清掉；
// 发牌没生效的原样重提一次（同一个编号，不会重复发牌）；重提被明确拒绝的不下结论、留在这里等人处理（reconcilePending）。

export type FrontdeskOpType =
  | 'checkin'
  | 'bill_post'
  | 'tag_swap'
  | 'checkout'
  | 'table_open'
  | 'table_post'
  | 'table_checkout'
  | 'room_checkin'
  | 'room_extend'
  | 'room_deposit'
  | 'room_refund'
  | 'room_close'
  | 'line_move'
  | 'usage_open'
  | 'usage_end'
  | 'usage_cancel'
  | 'usage_guest'
  | 'checkout_refund'
  | 'booking_create'
  | 'booking_change'
  | 'technician_state'
  | 'visit_incident'
  /** 桌台动作（8.1.15）：清台、维修、恢复（对象是桌台） */
  | 'table_state'
  /** 桌台动作（8.1.15）：并台（对象是主台的开台）、拆台（对象是附台的开台） */
  | 'table_merge'
  /** 房态中心（8.1.16）：维修、恢复、标待清、清洁完成（对象是房间） */
  | 'space_state'
  /** 房态中心（8.1.16）：换房、退房、并房、拆并（对象是房间；换房、并房连着另一间） */
  | 'space_dispatch'
  /** 房态点单（回测整改 P07 / P08）：挂到房里客人的账上，编号单独一类；查回、作废在 /api/room-center/order-ops */
  | 'room_order'
  /** 单项打折（8.2.1，对象是来访，在收银台） */
  | 'line_discount'
  /** 手牌押金的收、退（8.2.1，对象是来访，两个台都能办） */
  | 'tag_deposit'
  | 'tag_deposit_refund'
  /** 返台补低消（8.2.4；8.2.5 起待确认，对象是那次开台，在「桌台」页） */
  | 'table_return'
  /** 锁牌外出（8.2.7，对象是来访，在收银台）：锁（同一笔先收预售）、客人回来解锁 */
  | 'tag_away_lock'
  | 'tag_away_unlock'
  /** 餐厅入口登记进餐（8.2.8，对象是来访，在「餐厅入口」页） */
  | 'meal_entry'
  /** 收银申请（8.2.30，对象是结账单，在收银台「结账记录」里提交） */
  | 'cashier_request'
  /** 批准反结账申请（8.2.30，对象是结账单，在「收银申请」页处理）；批准退款申请记作退款单（checkout_refund，地址是批准接口） */
  | 'cashier_void_approve'
  /** 结账锁单、解锁（8.3.27 I04，对象是一起结账的来访，在收银台） */
  | 'bill_lock'
  | 'bill_unlock'
  /** 整单调整与撤销（8.3.30 I17，对象是一起结账的来访，在收银台） */
  | 'bill_adjustment'
  | 'bill_adjustment_revoke'
  | 'ticket_downgrade'
  | 'ticket_downgrade_revoke'
  | 'ticket_discount'
  | 'ticket_discount_revoke'
  /** 团购券收款前登记、撤掉（8.3.34 I19，对象是那位客人的来访，在收银台） */
  | 'group_buy_hold'
  | 'group_buy_hold_remove'
  /** 团队成员先离场（8.3.39 I09，对象是离场的那张来访，在收银台） */
  | 'team_leave'
  | 'group_master'
  /** 收银台改版 ⑦：撤下会员（CX66，收银台、发卡台）、设 / 撤代付（CX49，收银台）；对象是那张手牌的来访 */
  | 'member_detach'
  | 'visit_pay_by'
  /** 代付离场（店主 2026-12-16）：被代付的手牌不付钱先离场，账记到付钱的那张；对象是离场的那张来访，在收银台 */
  | 'visit_pay_by_leave'
  /** 团队负责人先离场的预授权登记、做单、撤销（收银台改版 CX23，对象是这个团的主手牌来访，在收银台） */
  | 'team_preauth'
  /** 取消一张浴票的超时提醒（收银台改版 CX37，对象是那位客人的来访，在收银台；值班经理） */
  | 'overtime_dismiss'
  /** 客人待处理点「已处理」（店主 2026-12-27，对象是那位客人的来访，在发卡台「客人待处理」；前厅部负责人及以上） */
  | 'guest_handled'
  /** 改记在这张牌上的 1 米以下儿童人数（店主 2026-12-17，对象是那位大人的来访，在发卡台） */
  | 'visit_kids'
  /** 排队等房（1206-05，对象是那位客人的来访，在房态中心；查回、作废在 /api/room-center/wait-ops） */
  | 'room_wait';

export interface FrontdeskPendingOp {
  key: string;
  type: FrontdeskOpType;
  url: string;
  body: unknown;
  /** 挂账、换牌对应的来访；接待为 null；结账为发起结账的那张手牌 */
  visitId: number | null;
  /** 结账涉及的全部来访（同行合并结账），这些手牌上都不能另起一笔结账 */
  visitIds?: number[];
  /** 开台：那张桌台（同一张桌台上不能另起一笔开台） */
  tableId?: number;
  /** 桌台点单：那次开台；桌台结账：涉及的全部开台（这几桌都不能另起一笔） */
  sessionIds?: number[];
  /** 客房入住（S7）：那间房（同一间房上不能另起一笔入住） */
  roomId?: number;
  /** 客房续住、押金、退房：那张入住单 */
  stayIds?: number[];
  /** 派对房等开单（v0.7.19）：那间房（空间；同一间房上不能另起一笔开单）；房态中心的房间动作（8.1.16）：动的那一间 */
  spaceId?: number;
  /** 房态中心的换房、并房（8.1.16）：连着的另一间也算（两间房上都不能另起一笔） */
  spaceIds?: number[];
  /** 使用单结束、撤单：那张使用单 */
  usageIds?: number[];
  /** 退款单（v0.7.20）：原结账单（同一张结账单上不能另起一笔退款） */
  checkoutIds?: number[];
  /** 预约的改动（v0.7.28）：那张预约单 */
  bookingIds?: number[];
  /** 预约的「去处理」回哪一页：技师预约（12.14 起只在技师预约页处理，店主 TB5）记 'tech'，不记的回前台「预约」 */
  bookingPage?: 'tech';
  /** 技师停牌、复牌、休假（8.0.8）：那位技师（同一位技师上不能另起一笔，上牌、休息等也要先处理） */
  technicianIds?: number[];
  /** 展示用：涉及的手牌（桌台为「桌 A1」）、内容摘要、金额 */
  tagCodes: string[];
  summary: string;
  amount: number | null;
  /** 展示用：都是哪几样（摘要里只写份数的点单）；没加上时顶上的提醒里写（unplaced.ts） */
  detail?: string;
  staffName: string;
  createdAt: string;
  /** 网络恢复后自动重提被明确拒绝（8.1.15）：记下时间与原因，不再自动重提，等人处理 */
  autoRejected?: { at: string; message: string };
}

/** 在收银台处理「结果待确认」的几样：结账、退款单，与挂账（8.1.44 起加项目在收银台）；别的在发卡台 */
export const CASHIER_OPS: readonly FrontdeskOpType[] = [
  'checkout',
  'checkout_refund',
  'cashier_request',
  'cashier_void_approve',
  'bill_post',
  'line_discount',
  'tag_deposit',
  'tag_deposit_refund',
  'tag_away_lock',
  'tag_away_unlock',
  'bill_lock',
  'bill_unlock',
  'bill_adjustment',
  'bill_adjustment_revoke',
  'ticket_downgrade',
  'ticket_downgrade_revoke',
  'ticket_discount',
  'ticket_discount_revoke',
  'group_buy_hold',
  'group_buy_hold_remove',
  'team_leave',
  'group_master',
  'member_detach',
  'visit_pay_by',
  'visit_pay_by_leave',
  'team_preauth',
  'overtime_dismiss',
];

export const FRONTDESK_OP_LABELS: Record<FrontdeskOpType, string> = {
  checkin: '接待发牌',
  bill_post: '挂账',
  tag_swap: '换牌',
  checkout: '结账',
  table_open: '开台',
  table_post: '桌台点单',
  table_checkout: '桌台结账',
  room_checkin: '客房入住',
  room_extend: '客房续住',
  room_deposit: '收押金',
  room_refund: '退押金',
  room_close: '客房退房',
  line_move: '转单',
  usage_open: '开单使用',
  usage_end: '结束使用',
  usage_cancel: '撤使用单',
  usage_guest: '加人、移出、换付费人、付费人先走',
  checkout_refund: '退款单',
  cashier_request: '收银申请',
  cashier_void_approve: '批准反结账申请',
  booking_create: '新建预约',
  booking_change: '改预约',
  technician_state: '停牌 / 复牌 / 休假',
  visit_incident: '异常处置',
  table_state: '清台 / 维修 / 恢复 / 结单',
  table_merge: '并台 / 拆台',
  space_state: '改房态',
  space_dispatch: '换房 / 退房 / 并房',
  room_order: '房态点单',
  line_discount: '单项打折',
  tag_deposit: '收手牌押金',
  tag_deposit_refund: '退手牌押金',
  table_return: '返台补低消',
  tag_away_lock: '锁牌外出',
  tag_away_unlock: '锁牌解锁',
  meal_entry: '登记进餐',
  bill_lock: '结账锁单',
  bill_unlock: '结账解锁',
  bill_adjustment: '整单调整',
  bill_adjustment_revoke: '撤销整单调整',
  ticket_downgrade: '门票降档',
  ticket_downgrade_revoke: '撤销门票降档',
  ticket_discount: '门票打折',
  ticket_discount_revoke: '门票恢复原价',
  group_buy_hold: '登记团购券',
  group_buy_hold_remove: '撤掉团购券',
  team_leave: '团队成员离场',
  group_master: '团队换主手牌',
  member_detach: '撤下会员',
  visit_pay_by: '设 / 撤代付',
  visit_pay_by_leave: '代付离场',
  team_preauth: '团队预授权',
  overtime_dismiss: '取消超时提醒',
  guest_handled: '客人待处理',
  visit_kids: '登记儿童',
  room_wait: '排队等房',
};

/** 餐饮桌台的操作：对象是桌台或开台，不是手牌 */
export const isTableOp = (type: FrontdeskOpType) =>
  type === 'table_open' || type === 'table_post' || type === 'table_checkout' || type === 'table_state' || type === 'table_merge' || type === 'table_return';
/** 客房的操作（S7）：对象是房间或入住单，在房态处理（排队等房的对象是客人的来访，不算） */
export const isRoomOp = (type: FrontdeskOpType) => type.startsWith('room_') && type !== 'room_wait';
/** 派对房等的使用单（v0.7.19）：对象是空间或使用单，在房态处理 */
export const isUsageOp = (type: FrontdeskOpType) => type.startsWith('usage_');
/** 预约（v0.7.28）：在「预约」页处理 */
export const isBookingOp = (type: FrontdeskOpType) => type.startsWith('booking_');
/**
 * 技师预约的那几笔（店主 2026-12-14 TB5：技师预约从前台「预约」撤掉，只在技师预约页处理）：记了 bookingPage 的；
 * 以前没记的旧记录按地址（/api/tech-bookings、一报多 /api/bookings/batch）与新建的种类认
 */
export const isTechBookingOp = (op: { type: FrontdeskOpType; url: string; body: unknown; bookingPage?: 'tech' }) =>
  isBookingOp(op.type) &&
  (op.bookingPage === 'tech' ||
    op.url.startsWith('/api/tech-bookings') ||
    op.url === '/api/bookings/batch' ||
    (typeof op.body === 'object' && op.body !== null && (op.body as { kind?: unknown }).kind === 'technician'));
/** 技师停牌、复牌、休假（8.0.8）：对象是技师，在钟房处理 */
export const isTechOp = (type: FrontdeskOpType) => type === 'technician_state';
/** 房态中心的房间动作（8.1.16）：对象是房间（空间），在「房态中心」处理 */
/** 房态点单的提交地址（回测整改 P08）：待确认记录按它认是哪间房 */
const roomOrderUrl = (roomKey: string) => `/api/room-center/rooms/${roomKey}/orders`;

export const isSpaceOp = (type: FrontdeskOpType) => type === 'space_state' || type === 'space_dispatch';
/** 「收银申请」页的批准（8.2.30）：批准退款申请（记作退款单）、批准反结账申请，回到那一页处理 */
export const isCashierApproval = (op: { type: FrontdeskOpType; url: string }) => /^\/api\/cashier-requests\/\d+\/approve$/.test(op.url);

/**
 * 排队等房（1206-05）的请求只有一种样子：发到固定地址，只带操作编号、来访、项目、档位（Codex 安全审查 #291）。
 * 待确认记录存在浏览器里，同一台终端上别人改得到：地址、编号、内容对不上的记录不认（不列、不查回、不重提）；
 * 重提也按这几样重新拼，不照记录里存的地址发——免得被改成别的操作，借下一位处理的同事的权限发出去
 */
export const ROOM_WAIT_URL = '/api/room-center/waits';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function roomWaitRequest(op: {
  key: unknown;
  url: unknown;
  body: unknown;
  visitId: unknown;
}): { url: string; body: { clientKey: string; visitId: number; itemId: number; tier: PriceTier | null; targetCategoryId?: number | null; vip?: boolean } } | null {
  const b = op.body;
  if (op.url !== ROOM_WAIT_URL || typeof op.key !== 'string' || !UUID_RE.test(op.key) || !b || typeof b !== 'object' || Array.isArray(b)) return null;
  const r = b as Record<string, unknown>;
  if (Object.keys(r).some((k) => !['clientKey', 'visitId', 'itemId', 'tier', 'targetCategoryId', 'vip'].includes(k))) return null;
  const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
  if (r.clientKey !== op.key || !isId(r.visitId) || r.visitId !== op.visitId || !isId(r.itemId)) return null;
  const tier = r.tier ?? null;
  if (tier !== null && !(PRICE_TIERS as readonly unknown[]).includes(tier)) return null;
  if ('targetCategoryId' in r && r.targetCategoryId !== null && r.targetCategoryId !== undefined && !isId(r.targetCategoryId)) return null;
  if ('vip' in r && r.vip !== undefined && typeof r.vip !== 'boolean') return null;
  return {
    url: ROOM_WAIT_URL,
    body: {
      clientKey: op.key,
      visitId: r.visitId,
      itemId: r.itemId,
      tier: tier as PriceTier | null,
      ...('targetCategoryId' in r && r.targetCategoryId !== undefined ? { targetCategoryId: r.targetCategoryId as number | null } : {}),
      ...('vip' in r && r.vip !== undefined ? { vip: r.vip as boolean } : {}),
    },
  };
}

/** 真正发出去的请求：排队等房按固定的样子重新拼（对不上的不发），其余照记录 */
function requestOf(op: FrontdeskPendingOp): { url: string; body: unknown } | null {
  return op.type === 'room_wait' ? roomWaitRequest(op) : { url: op.url, body: op.body };
}

/** 本机记录认不认：排队等房的要对得上固定的样子（见 roomWaitRequest） */
export const isTrustedPending = (p: FrontdeskPendingOp) => !!p && typeof p === 'object' && (p.type !== 'room_wait' || roomWaitRequest(p) !== null);

const STORAGE_KEY = 'yuzu.frontdeskPending.v1';
/**
 * 只在这一页、这一次用的请求内容（收银台改版 CX61：储值的消费密码）：发的时候并进请求，不存进本机的待确认记录。
 * 这一页里原样重提还带着；换了页面、刷新以后重提不带，服务端查编号已生效就返回原结果，没生效的拒绝（要客人重输密码）
 */
const transients = new Map<string, (body: unknown) => unknown>();
const listeners = new Set<() => void>();
const inFlight = new Set<string>();
/** 正由打开的对话框处理的编号：顶部提醒不显示、不抢先自动查回，避免对话框里的内容被悄悄解锁 */
const claimed = new Set<string>();
/** 已有结论、但本机删不掉记录的编号：本页先隐藏，下次进入页面自动查回后再删 */
const settled = new Set<string>();
let cachedRaw: string | null | undefined;
let cachedList: FrontdeskPendingOp[] = [];

/** 待确认记录无法可靠保存到本机：为防止断网后重复登记，这笔不能提交 */
export const PENDING_STORE_FAILED = '本机浏览器无法保存「结果待确认」记录（存储空间已满或被禁用），为防止断网后重复发牌或挂账，这笔没有提交。请联系店主清理浏览器数据，或换一台终端办理。';

function readAll(): FrontdeskPendingOp[] {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    raw = null; // 存储不可用：写入同样会失败，提交前就会被拦下，这里不会有记录
  }
  if (raw === cachedRaw) return cachedList;
  cachedRaw = raw;
  try {
    const parsed = raw ? (JSON.parse(raw) as FrontdeskPendingOp[]) : [];
    cachedList = (Array.isArray(parsed) ? parsed : []).filter((p) => isTrustedPending(p) && !settled.has(p.key));
  } catch {
    cachedList = [];
  }
  return cachedList;
}

/** 写入并读回核对：写入被拒绝（例如存储已满）或被静默丢弃时返回 false */
function persist(list: FrontdeskPendingOp[]): boolean {
  const raw = list.length ? JSON.stringify(list) : null;
  try {
    if (raw === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, raw);
    return localStorage.getItem(STORAGE_KEY) === raw;
  } catch {
    return false;
  }
}

function notify() {
  cachedRaw = undefined;
  snapshotCache = null;
  bannerCache = null;
  listeners.forEach((fn) => fn());
}

/** 提交前保存；保存不了时返回 false，调用方不得发出请求 */
function save(op: FrontdeskPendingOp): boolean {
  const list = readAll();
  if (list.some((p) => p.key === op.key)) return true; // 原样重提：记录已在本机
  if (!persist([...list, op])) return false;
  notify();
  return true;
}

/** 改一条记录（存不进去就算了：只是少一句提示，记录本身还在） */
function patchPending(key: string, patch: Partial<FrontdeskPendingOp>) {
  const list = readAll();
  if (!list.some((p) => p.key === key)) return;
  if (persist(list.map((p) => (p.key === key ? { ...p, ...patch } : p)))) notify();
}

function removeFrontdeskPending(key: string) {
  transients.delete(key);
  const list = readAll();
  if (!list.some((p) => p.key === key)) return;
  if (!persist(list.filter((p) => p.key !== key))) settled.add(key);
  notify();
}

function setInFlight(key: string, active: boolean) {
  if (active) inFlight.add(key);
  else inFlight.delete(key);
  snapshotCache = null;
  bannerCache = null;
  listeners.forEach((fn) => fn());
}

function setClaimed(key: string, active: boolean) {
  if (active) claimed.add(key);
  else claimed.delete(key);
  bannerCache = null;
  listeners.forEach((fn) => fn());
}

let snapshotCache: { source: FrontdeskPendingOp[]; result: FrontdeskPendingOp[] } | null = null;
function snapshot(): FrontdeskPendingOp[] {
  const all = readAll();
  if (snapshotCache && snapshotCache.source === all) return snapshotCache.result;
  snapshotCache = { source: all, result: all.filter((p) => !inFlight.has(p.key)) };
  return snapshotCache.result;
}

let bannerCache: { source: FrontdeskPendingOp[]; result: FrontdeskPendingOp[] } | null = null;
function bannerSnapshot(): FrontdeskPendingOp[] {
  const all = readAll();
  if (bannerCache && bannerCache.source === all) return bannerCache.result;
  bannerCache = { source: all, result: all.filter((p) => !inFlight.has(p.key) && !claimed.has(p.key)) };
  return bannerCache.result;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      snapshotCache = null;
      fn();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

/** 事件里用（不是 hook）：此刻本机全部还没有结果的前台操作，含本页正在提交中的（外出改版 AW3：按 F2 收钱之前核对） */
export function frontdeskPendingNow(): FrontdeskPendingOp[] {
  return readAll();
}

/** 全部待确认的前台操作（不含本页正在提交中的） */
export function useFrontdeskPending(): FrontdeskPendingOp[] {
  return useSyncExternalStore(subscribe, snapshot);
}

/** 顶部提醒用：另外排除正由打开的对话框处理的 */
export function useFrontdeskPendingForBanner(): FrontdeskPendingOp[] {
  return useSyncExternalStore(subscribe, bannerSnapshot);
}

/**
 * 某个对象上的待确认操作：接待看全部接待；挂账、换牌看同一位客人；结账看涉及这位客人的结账；
 * 开台看同一张桌台；桌台点单看同一次开台；桌台结账看涉及这次开台的结账。
 */
export function pendingFor(
  list: FrontdeskPendingOp[],
  type: FrontdeskOpType,
  visitId: number | null,
  table: {
    tableId?: number | null;
    sessionId?: number | null;
    roomId?: number | null;
    stayId?: number | null;
    spaceId?: number | null;
    usageId?: number | null;
    checkoutId?: number | null;
    bookingId?: number | null;
    technicianId?: number | null;
    /** 房态点单：那间房（卡片的 key，s12 / r3） */
    roomKey?: string | null;
    /** 按地址认（娱乐接待台录新生乐园门票：挂账，页面上没有来访） */
    url?: string | null;
  } = {},
) {
  return list.find((p) => {
    if (p.type !== type) return false;
    if (table.url) return p.url === table.url;
    // 房态点单（回测整改 P08）：按房间认，同一间房上不能另起一笔（只为点单来看房态的账号拿不到来访）
    if (type === 'room_order') return !!table.roomKey && p.url === roomOrderUrl(table.roomKey);
    if (type === 'technician_state') return table.technicianId != null && !!p.technicianIds?.includes(table.technicianId);
    if (type === 'checkin' || type === 'booking_create') return true;
    if (type === 'booking_change') return table.bookingId != null && !!p.bookingIds?.includes(table.bookingId);
    if (type === 'checkout_refund' || type === 'cashier_request' || type === 'cashier_void_approve') return table.checkoutId != null && !!p.checkoutIds?.includes(table.checkoutId);
    if (type === 'usage_open') return table.spaceId != null && p.spaceId === table.spaceId;
    if (isSpaceOp(type)) return table.spaceId != null && (p.spaceId === table.spaceId || !!p.spaceIds?.includes(table.spaceId));
    if (isUsageOp(type)) return table.usageId != null && !!p.usageIds?.includes(table.usageId);
    if (type === 'table_open' || type === 'table_state') return table.tableId != null && p.tableId === table.tableId;
    if (type === 'table_post' || type === 'table_checkout' || type === 'table_merge' || type === 'table_return') return table.sessionId != null && !!p.sessionIds?.includes(table.sessionId);
    if (type === 'room_checkin') return table.roomId != null && p.roomId === table.roomId;
    if (isRoomOp(type)) return table.stayId != null && !!p.stayIds?.includes(table.stayId);
    return p.visitId === visitId || (visitId !== null && !!p.visitIds?.includes(visitId));
  });
}

/** 发牌的待确认记录多久以内才自动重提（毫秒）：断得太久客人多半已经另外处理了，留给人看 */
const AUTO_RESEND_MAX_AGE_MS = 30 * 60_000;

type ReconcileOutcome =
  /** 查回：原请求已经生效 */
  | { kind: 'found'; lookup: Extract<FrontdeskOpLookup, { found: true }> }
  /** 没生效，按原编号重提成功（只有发牌会自动重提） */
  | { kind: 'resent'; result: unknown }
  /** 服务端确认这个编号已作废 */
  | { kind: 'abandoned' }
  /** 自动重提被明确拒绝：记录留着，等人处理 */
  | { kind: 'rejected'; message: string }
  /** 还是不确定（查不到、又不该自动重提，或网络又断了）：记录留着 */
  | { kind: 'pending' };

/**
 * 查回、作废走哪个地址（8.1.15，Codex 审查 f6327a4）：点单页的下单（挂账，发到 `/api/dining/orders`）走餐饮的
 * `/api/dining/ops`——只要「餐饮点单」（康美部没有前台权限），有前台权限的同事在同一台设备上也能处理；其余照旧走前台的
 */
export function opsPath(op: { key: string; type: FrontdeskPendingOp['type']; url: string; body?: unknown }): string {
  if (op.type === 'bill_post' && op.url === '/api/dining/orders') return `/api/dining/ops/${op.key}`;
  // 房态与项目安排挂账（迁移 1033）：走房态中心自己的查回、作废，不依赖前台查看/挂账权限
  if (op.type === 'bill_post' && op.url.startsWith('/api/room-center/')) return `/api/room-center/bill-ops/${op.key}`;
  // 8.2.8 餐厅入口登记进餐：按「在餐厅下单」的权限查回、作废（平板没有前台权限）
  if (op.type === 'meal_entry') return `/api/dining/meal-entry-ops/${op.key}`;
  // 房态点单（回测整改 P08）：按这一单的出品口走房态点单自己的查回、作废（要那个出品口的下单权限，碰不到别的挂账、另一个出品口的点单）
  if (op.type === 'room_order') {
    const outlet = (op.body as { outlet?: unknown } | null)?.outlet === 'fruit' ? 'fruit' : 'water';
    return `/api/room-center/order-ops/${outlet}/${op.key}`;
  }
  // 房态中心的房间动作（8.1.16）走房态中心的：按原业务的权限，只管打扫的后勤（没有前台权限）也能处理改房态的那一笔
  if (isSpaceOp(op.type)) return `/api/room-center/ops/${op.key}`;
  // 排队等房（1206-05）：编号记在排队上，按排队的权限查回、作废
  if (op.type === 'room_wait') return `/api/room-center/wait-ops/${op.key}`;
  return `/api/frontdesk/ops/${op.key}`;
}

const reconciling = new Set<string>();

/**
 * 自动核对一笔待确认的操作（8.1.15）：
 *   ① 按原编号只读查回——已生效或已作废的删掉本机记录；
 *   ② resend（只在网络刚恢复时给）且查不到、是发牌、记录不超过 30 分钟、之前没有自动重提被拒绝过：
 *      按原编号、原内容重提一次（服务端保证只生效一次）；
 *   ③ 重提被明确拒绝：不代表之前那次不会生效，这里不作废、不下结论，记下原因留给人处理。
 */
export async function reconcilePending(op: FrontdeskPendingOp, resend = false): Promise<ReconcileOutcome> {
  if (reconciling.has(op.key)) return { kind: 'pending' };
  reconciling.add(op.key);
  try {
    let found: FrontdeskOpLookup;
    try {
      found = await api.get<FrontdeskOpLookup>(`${opsPath(op)}?type=${op.type}`);
    } catch {
      return { kind: 'pending' };
    }
    if (found.found) {
      removeFrontdeskPending(op.key);
      settleUnplaced(op);
      return { kind: 'found', lookup: found };
    }
    if (found.abandoned) {
      removeFrontdeskPending(op.key);
      return { kind: 'abandoned' };
    }
    if (!resend || op.type !== 'checkin' || op.autoRejected || Date.now() - new Date(op.createdAt).getTime() > AUTO_RESEND_MAX_AGE_MS) return { kind: 'pending' };
    setInFlight(op.key, true);
    try {
      const result = await api.post<unknown>(op.url, op.body);
      removeFrontdeskPending(op.key);
      return { kind: 'resent', result };
    } catch (error) {
      if (!isRejected(error)) return { kind: 'pending' };
      if (error.code === 'OP_ABANDONED') {
        removeFrontdeskPending(op.key);
        return { kind: 'abandoned' };
      }
      patchPending(op.key, { autoRejected: { at: new Date().toISOString(), message: error.message } });
      return { kind: 'rejected', message: error.message };
    } finally {
      setInFlight(op.key, false);
    }
  } finally {
    reconciling.delete(op.key);
  }
}

/**
 * 结账被拒绝、原因是门店的港元规则变了（8.2.30，Codex 审查 1d6d77e）：汇率改了、港元停收——重新取收银台规则，
 * 页面按新汇率重新核对（手牌结账、桌台结账都经这里）
 */
export const CASH_RULES_STALE_CODES: ReadonlySet<string> = new Set(['HKD_RATE_CHANGED', 'HKD_DISABLED']);

/** 加单前要问的（防并发 BK7 重复下单、BK13 别处正在结账）：往账单上加东西的几类（挂账含派钟、加钟，桌台点单，房态点单）提交时都请服务端查一遍 */
const ASK_BEFORE_ADD: ReadonlySet<FrontdeskOpType> = new Set<FrontdeskOpType>(['bill_post', 'table_post', 'room_order']);
/** 已经给员工看过、点了继续的：点过同样的明细、正在结账的那几件 */
interface Seen {
  repeats: readonly number[];
  settling: readonly number[];
}
const NOT_SEEN: Seen = { repeats: [], settling: [] };
const askHeaders = (type: FrontdeskOpType, seen: Seen) =>
  ASK_BEFORE_ADD.has(type) ? { headers: { [REPEAT_SEEN_HEADER]: seenHeaderValue(seen.repeats), [SETTLING_SEEN_HEADER]: seenHeaderValue(seen.settling) } } : undefined;

/** 这次拒绝是不是要问一句：问了、点了继续的回看过的（连同以前看过的），先不加的回 'stop'，不用问的回 null */
async function askAgain(error: ApiError, seen: Seen): Promise<Seen | 'stop' | null> {
  const repeats = error.code === REPEAT_ORDER_CODE ? repeatsOf(error.details) : [];
  if (repeats.length) return (await askRepeat(repeats)) ? { ...seen, repeats: [...seen.repeats, ...repeats.map((r) => r.lineId)] } : 'stop';
  const settling = error.code === BILL_SETTLING_CODE ? settlingOf(error.details) : [];
  if (settling.length) return (await askSettling(settling)) ? { ...seen, settling: [...seen.settling, ...settling.map((p) => p.id)] } : 'stop';
  return null;
}

/** 点了「再加一份」「还是要加」：上一次被明确拒绝、没有入账，同样的内容换一个新的操作编号再提交 */
function withNewKey(op: FrontdeskPendingOp): FrontdeskPendingOp {
  const key = uuid();
  return { ...op, key, body: { ...(op.body as Record<string, unknown>), clientKey: key }, createdAt: new Date().toISOString() };
}

export type OpState =
  | { phase: 'idle' }
  | { phase: 'busy' }
  /** details：服务端拒绝时带的说明（房态重房检查的冲突单 conflicts 等） */
  | { phase: 'error'; message: string; code?: string; details?: Record<string, unknown> }
  | { phase: 'uncertain'; message: string }
  | { phase: 'not_found' };

type Pick<T> = (found: Extract<FrontdeskOpLookup, { found: true }>) => T | null;

/**
 * 前台写操作的提交状态机（与会员记账的待确认流程同一思路）。
 * 有待确认记录时，表单锁定、只能查回 / 原样重提 / 确认作废；没有时每次提交使用新的操作编号。
 */
export function useFrontdeskOp<T>(opts: {
  type: FrontdeskOpType;
  visitId: number | null;
  /** 开台：桌台；桌台点单、桌台结账：开台（发起结账的那桌） */
  tableId?: number | null;
  sessionId?: number | null;
  /** 客房入住：房间；续住、押金、退房：入住单 */
  roomId?: number | null;
  stayId?: number | null;
  /** 派对房等开单：空间；结束、撤单：使用单 */
  spaceId?: number | null;
  usageId?: number | null;
  /** 退款单：原结账单 */
  checkoutId?: number | null;
  /** 预约的改动：那张预约单 */
  bookingId?: number | null;
  /** 技师停牌、复牌、休假：那位技师 */
  technicianId?: number | null;
  /** 房态点单：那间房（卡片的 key） */
  roomKey?: string | null;
  /** 按地址认（娱乐接待台录新生乐园门票） */
  url?: string | null;
  staffName: string;
  pick: Pick<T>;
  /** 填好的内容还在这一页上（菜篮、加项目的框）：没加上的先由这一页自己写着，离开了、内容没了才列到顶上（BK16）。不给就是只弹一下提示，马上列 */
  keepsForm?: boolean;
}) {
  const all = useFrontdeskPending();
  const pending =
    pendingFor(all, opts.type, opts.visitId, {
      tableId: opts.tableId,
      sessionId: opts.sessionId,
      roomId: opts.roomId,
      stayId: opts.stayId,
      spaceId: opts.spaceId,
      usageId: opts.usageId,
      checkoutId: opts.checkoutId,
      bookingId: opts.bookingId,
      technicianId: opts.technicianId,
      roomKey: opts.roomKey,
      url: opts.url,
    }) ?? null;
  const [state, setState] = useState<OpState>({ phase: 'idle' });
  const qc = useQueryClient();
  const { pick } = opts;
  const pendingKey = pending?.key;
  useEffect(() => {
    if (!pendingKey) return;
    setClaimed(pendingKey, true);
    return () => setClaimed(pendingKey, false);
  }, [pendingKey]);

  // 没加上的单（防并发 BK16，unplaced.ts）：这一处刚被拒绝、还没加上的那几条
  const unplaced = useRef(new Set<string>());
  const keepsForm = useRef(false);
  keepsForm.current = !!opts.keepsForm;
  useEffect(() => {
    for (const k of unplaced.current) setOnPage(k, !!opts.keepsForm);
  }, [opts.keepsForm]);
  useEffect(() => {
    const mine = unplaced.current;
    return () => mine.forEach((k) => setOnPage(k, false));
  }, []);
  /** 上一次提交被明确拒绝了（没有入账，不是结果待确认，也不是员工点了先不加）：那一笔的编号 */
  const refused = useRef<string | null>(null);
  const storeId = useOptionalSession()?.store.id ?? 0;
  const refuse = useCallback(
    (op: FrontdeskPendingOp, why: { message: string; code: string; details?: Record<string, unknown> }) => {
      refused.current = op.key;
      const noted = noteUnplaced(op, why.message, storeId, unplaced.current);
      if (noted) {
        unplaced.current.add(noted);
        setOnPage(noted, keepsForm.current);
      }
      setState({ phase: 'error', message: why.message, code: why.code, details: why.details });
    },
    [storeId],
  );

  const send = useCallback(
    async function send(op: FrontdeskPendingOp, isRetry = false, seen: Seen = NOT_SEEN): Promise<T | null> {
      const req = requestOf(op);
      if (!req) {
        setState({ phase: 'error', message: '这笔的内容对不上，没有提交：请重新填写', code: 'PENDING_RECORD_INVALID' });
        return null;
      }
      // 记录存不进本机：一旦响应丢失就无法查回原编号，所以这笔不提交
      if (!save(op)) {
        refuse(op, { message: PENDING_STORE_FAILED, code: 'PENDING_STORE_FAILED' });
        return null;
      }
      setState({ phase: 'busy' });
      setInFlight(op.key, true);
      refused.current = null;
      try {
        const extra = transients.get(op.key);
        const result = await api.post<T>(req.url, extra ? extra(req.body) : req.body, askHeaders(op.type, seen));
        removeFrontdeskPending(op.key);
        settleUnplaced(op, unplaced.current);
        setState({ phase: 'idle' });
        return result;
      } catch (raw) {
        // 第一次发被「连不上服务器、没发出去」挡下（8.1.3）：等同明确拒绝；重提时照旧待确认
        const error = isRetry ? raw : notSentAsRejection(raw);
        if (isRejected(error)) {
          if (isRetry && error.code !== 'OP_ABANDONED') {
            // 重提被明确拒绝，不代表之前那次结果不明的请求不会随后生效：先在服务端作废编号，再下结论
            let fenced: FrontdeskOpLookup | null = null;
            try {
              fenced = await api.post<FrontdeskOpLookup>(`${opsPath(op)}/abandon`, { type: op.type });
            } catch {
              /* 作废没有完成，下面按待确认处理 */
            }
            if (fenced?.found) {
              removeFrontdeskPending(op.key);
              settleUnplaced(op, unplaced.current);
              setState({ phase: 'idle' });
              return pick(fenced);
            }
            if (!fenced?.abandoned) {
              setState({ phase: 'uncertain', message: `重新提交被拒绝（${error.message}），但原请求是否会生效仍不确定` });
              return null;
            }
          }
          // 服务端明确拒绝（含该编号已作废）：没有生效
          if (CASH_RULES_STALE_CODES.has(error.code)) void qc.invalidateQueries({ queryKey: ['frontdesk', 'rules'] });
          removeFrontdeskPending(op.key);
          // 问的时候照旧算「正在提交」：页面锁着，填好的内容不会被改掉
          const next = await askAgain(error, seen);
          if (next === 'stop') {
            settleUnplaced(op, unplaced.current); // 员工自己定的先不加，不再提醒
            setState({ phase: 'idle' });
            return null;
          }
          if (next) return await send(withNewKey(op), false, next);
          refuse(op, error);
        } else {
          const reason = error instanceof UncertainError && error.reason !== 'server' ? error.message : '服务器出了点问题';
          setState({ phase: 'uncertain', message: `${reason}，这次${FRONTDESK_OP_LABELS[op.type]}是否已生效暂不确定` });
        }
        return null;
      } finally {
        setInFlight(op.key, false);
      }
    },
    [pick, qc, refuse],
  );

  /** 提交一笔新的操作（有待确认记录时不允许） */
  const submit = useCallback(
    async (
      build: (key: string) => {
        url: string;
        body: unknown;
        tagCodes: string[];
        summary: string;
        amount: number | null;
        /** 都是哪几样（摘要只写份数的点单给） */
        detail?: string;
        visitIds?: number[];
        sessionIds?: number[];
        stayIds?: number[];
        spaceIds?: number[];
        /** 一笔动到几位技师（整班点到、撤销调位，技师 12.02）：哪位技师上都认这一笔；不给就是 technicianId 那一位 */
        technicianIds?: number[];
        /** 预约：「去处理」回技师预约页（TB5） */
        bookingPage?: 'tech';
        /** 只在发的时候并进请求、不存进本机记录的内容（消费密码，CX61） */
        transient?: (body: unknown) => unknown;
      },
    ) => {
      if (pending) return null;
      const key = uuid();
      const { transient, ...b } = build(key);
      if (transient) transients.set(key, transient);
      const table = {
        ...(opts.tableId != null ? { tableId: opts.tableId } : {}),
        ...(opts.sessionId != null ? { sessionIds: [opts.sessionId] } : {}),
        ...(opts.roomId != null ? { roomId: opts.roomId } : {}),
        ...(opts.stayId != null ? { stayIds: [opts.stayId] } : {}),
        ...(opts.spaceId != null ? { spaceId: opts.spaceId } : {}),
        ...(opts.usageId != null ? { usageIds: [opts.usageId] } : {}),
        ...(opts.checkoutId != null ? { checkoutIds: [opts.checkoutId] } : {}),
        ...(opts.bookingId != null ? { bookingIds: [opts.bookingId] } : {}),
        ...(opts.technicianId != null ? { technicianIds: [opts.technicianId] } : {}),
      };
      return send({ key, type: opts.type, visitId: opts.visitId, staffName: opts.staffName, createdAt: new Date().toISOString(), ...table, ...b });
    },
    [pending, send, opts.type, opts.visitId, opts.tableId, opts.sessionId, opts.roomId, opts.stayId, opts.spaceId, opts.usageId, opts.checkoutId, opts.bookingId, opts.technicianId, opts.staffName],
  );

  /** 按原内容、原编号重新提交 */
  const retry = useCallback(async () => (pending ? send(pending, true) : null), [pending, send]);

  const settle = useCallback(
    (op: FrontdeskPendingOp, found: FrontdeskOpLookup): T | null => {
      const { key } = op;
      if (found.found) {
        removeFrontdeskPending(key);
        settleUnplaced(op, unplaced.current);
        setState({ phase: 'idle' });
        return pick(found);
      }
      if (found.abandoned) {
        // 服务端确认已作废：原操作永远不会生效，可以重新填写
        removeFrontdeskPending(key);
        setState({ phase: 'idle' });
        return null;
      }
      setState({ phase: 'not_found' });
      return null;
    },
    [pick],
  );

  /** 只读查回 */
  const check = useCallback(async () => {
    if (!pending) return null;
    setState({ phase: 'busy' });
    try {
      return settle(pending, await api.get<FrontdeskOpLookup>(`${opsPath(pending)}?type=${pending.type}`));
    } catch (error) {
      setState({ phase: 'uncertain', message: `仍然无法确认：${errorMessage(error)}` });
      return null;
    }
  }, [pending, settle]);

  /** 确认作废：原操作已生效时返回其结果，否则服务端登记作废后才删除本机记录 */
  const abandon = useCallback(async () => {
    if (!pending) return null;
    setState({ phase: 'busy' });
    try {
      return settle(pending, await api.post<FrontdeskOpLookup>(`${opsPath(pending)}/abandon`, { type: pending.type }));
    } catch (error) {
      setState({ phase: 'uncertain', message: `作废未完成，原操作仍待确认：${errorMessage(error)}` });
      return null;
    }
  }, [pending, settle]);

  /** 网络恢复后自动核对（8.1.15）：查回；发牌没生效的原样重提一次；被拒绝的留着等人处理 */
  const reconcile = useCallback(async (): Promise<T | null> => {
    if (!pending) return null;
    setState({ phase: 'busy' });
    const out = await reconcilePending(pending, true);
    if (out.kind === 'found') {
      setState({ phase: 'idle' });
      return pick(out.lookup);
    }
    if (out.kind === 'resent') {
      setState({ phase: 'idle' });
      return out.result as T;
    }
    if (out.kind === 'abandoned') {
      setState({ phase: 'idle' });
      return null;
    }
    setState(out.kind === 'rejected' ? { phase: 'uncertain', message: `网络恢复后按原内容自动重提被拒绝（${out.message}），但原请求是否会生效仍不确定` } : { phase: 'not_found' });
    return null;
  }, [pending, pick]);

  const clearError = useCallback(() => setState((s) => (s.phase === 'error' ? { phase: 'idle' } : s)), []);
  /** 员工自己把没加上的那一单清掉了、或改点给别人了：不用再提醒 */
  const giveUp = useCallback(() => {
    dropUnplaced(unplaced.current);
    unplaced.current.clear();
    clearError();
  }, [clearError]);
  /** 点单页把记着的菜篮放回来了（target 同 unplaced.ts：v来访 / t开台）：顶上列着的那一条又归这一页管 */
  const takeBack = useCallback((target: string) => fromOrderPage(target).forEach((k) => unplaced.current.add(k)), []);
  const lastRefused = useCallback(() => refused.current, []);

  return { pending, state, submit, retry, check, abandon, reconcile, clearError, giveUp, takeBack, lastRefused, busy: state.phase === 'busy', locked: !!pending || state.phase === 'busy' };
}

/** 对话框里的待确认处理区：查回 / 按原内容重新提交 / 确认作废 */
export function PendingPanel<T>({ op, onResolved }: { op: ReturnType<typeof useFrontdeskOp<T>>; onResolved: (result: T) => void }) {
  const p = op.pending;
  const run = async (fn: () => Promise<T | null>) => {
    const r = await fn();
    if (r) onResolved(r);
  };
  // 出现待确认记录（刚提交失败、或重新打开对话框）时自动只读查回一次：已生效的直接完成，查不到的继续待确认
  const autoChecked = useRef<string | null>(null);
  useEffect(() => {
    if (!p || autoChecked.current === p.key) return;
    autoChecked.current = p.key;
    void run(op.check);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p?.key]);
  // 网络恢复时自动核对一遍（8.1.15）：已生效的直接完成；发牌没生效的按原编号重提一次；被拒绝的留在这里等人处理
  const latest = useRef(op);
  latest.current = op;
  useEffect(() => {
    if (!p) return;
    return onReconnect(() => {
      if (!latest.current.busy) void run(latest.current.reconcile);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p?.key]);
  if (!p) return null;
  return (
    <Notice
      tone="warning"
      icon={<Hourglass className="size-4" />}
      title={`上一笔${FRONTDESK_OP_LABELS[p.type]}结果待确认`}
      className="mb-4"
      action={
        <>
          <Button size="sm" variant="primary" loading={op.busy} onClick={() => run(op.check)} data-testid="pending-check">
            查回结果
          </Button>
          <Button size="sm" variant="secondary" disabled={op.busy} onClick={() => run(op.retry)} data-testid="pending-retry">
            按原内容重新提交
          </Button>
          <Button size="sm" variant="ghost" disabled={op.busy} onClick={() => run(op.abandon)} data-testid="pending-abandon">
            确认作废，重新填写
          </Button>
        </>
      }
    >
      <span data-testid="pending-op">
        {p.tagCodes.join('、')} · {p.summary}
        {p.amount !== null && (
          <>
            {' '}
            · <Money cents={p.amount} className="font-bold" />
          </>
        )}
        <span className="text-ink-3">
          {' '}
          · {formatDateTime(p.createdAt)} {p.staffName}
        </span>
      </span>
      {p.autoRejected && (
        <span className="mt-1 block font-semibold text-clay" data-testid="pending-auto-rejected">
          网络恢复后已按原内容自动重提过一次，被拒绝：{p.autoRejected.message}。请核对后选择下面的处理方式。
        </span>
      )}
      <span className="mt-1 block">
        {op.state.phase === 'uncertain'
          ? `${op.state.message}。`
          : op.state.phase === 'not_found'
            ? '暂未查到已生效的结果，原请求可能仍在处理。可按原内容重新提交（沿用原编号，不会重复），或确认作废后重新填写（作废后原请求即使到达也不会生效）。'
            : `处理前不能对这${isTableOp(p.type) ? '桌' : isRoomOp(p.type) || isUsageOp(p.type) || isSpaceOp(p.type) ? '间房' : '张手牌'}另起一笔，避免重复。`}
      </span>
    </Notice>
  );
}
