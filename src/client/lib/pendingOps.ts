import { pendingStorage } from './pendingStorage';
import { useSyncExternalStore } from 'react';

// 「结果待确认」的记账操作，保存在本机浏览器里。
//
// 提交前先记下操作编号和原请求，并读回核对确实已保存；保存不了（存储已满或被禁用）就不发请求，
// 否则响应一旦丢失，关闭或刷新后就再也找不到原编号。只有确认了结果（成功、服务端明确拒绝、
// 服务端确认作废）才删除。这样即使关闭面板、切换会员、刷新页面或重新登录，也能用原编号查回结果
// 或原样重提，不会因为换了新编号而重复入账。

export type PendingType = 'recharge' | 'consume' | 'reversal';

export interface PendingOp {
  /** 操作编号（幂等键） */
  key: string;
  type: PendingType;
  /** 提交地址与原请求，重新提交时原样发送 */
  url: string;
  body: unknown;
  memberId: number;
  memberName: string;
  /** 撤销操作对应的消费单 */
  consumptionId?: number;
  /** 主要金额（分）：充值实收 / 消费应扣 / 撤销恢复 */
  amount: number;
  /** 如「常泡 500 · 微信」 */
  summary: string;
  staffName: string;
  createdAt: string;
}

const STORAGE_KEY = 'yuzu.pendingOps.v1';
const listeners = new Set<() => void>();
/** 本页正在提交中的编号：请求还没返回时不算「待确认」 */
const inFlight = new Set<string>();
/** 正由屏幕上打开的流程处理的编号：顶部提醒不重复显示、不抢先查询 */
const claimed = new Set<string>();
/** 已有结论、但本机删不掉记录的编号：本页先隐藏，下次进入页面自动查回后再删 */
const settled = new Set<string>();
const { readAll, persist, invalidate, remember } = pendingStorage<PendingOp>(STORAGE_KEY, settled);

/** 待确认记录无法可靠保存到本机：为防止断网后重复记账，这笔不能提交 */
export class PendingStoreError extends Error {
  readonly code = 'PENDING_STORE_FAILED';
  constructor() {
    super('本机浏览器无法保存「结果待确认」记录（存储不可用或记录有变化），为防止断网后重复记账，这笔没有提交。请先核对本机待确认的记录，保留浏览器数据。');
  }
}

function notify() {
  invalidate();
  snapshotCache = null;
  listeners.forEach((fn) => fn());
}

/** 提交前保存待确认记录；保存不了时抛出 PendingStoreError，调用方不得发出请求 */
export function savePending(op: PendingOp) {
  const saved = remember(op);
  if (!saved) throw new PendingStoreError();
  if (saved === 'new') notify();
  return saved;
}

export function removePending(key: string) {
  const list = readAll();
  if (!list.some((p) => p.key === key)) return;
  if (!persist(list.filter((p) => p.key !== key))) settled.add(key);
  notify();
}

export function setInFlight(key: string, active: boolean) {
  if (active) inFlight.add(key);
  else inFlight.delete(key);
  snapshotCache = null;
  listeners.forEach((fn) => fn());
}

export function setClaimed(key: string, active: boolean) {
  if (active) claimed.add(key);
  else claimed.delete(key);
  snapshotCache = null;
  listeners.forEach((fn) => fn());
}

/** 某位会员某类操作的待确认记录（撤销还要对上消费单） */
export function findPending(memberId: number, type: PendingType, consumptionId?: number): PendingOp | undefined {
  return readAll().find((p) => p.memberId === memberId && p.type === type && (type !== 'reversal' || p.consumptionId === consumptionId) && !inFlight.has(p.key));
}

let snapshotCache: { source: PendingOp[]; result: PendingOp[] } | null = null;
function snapshot(): PendingOp[] {
  const all = readAll();
  if (snapshotCache && snapshotCache.source === all) return snapshotCache.result;
  snapshotCache = { source: all, result: all.filter((p) => !inFlight.has(p.key) && !claimed.has(p.key)) };
  return snapshotCache.result;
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

/** 当前所有待确认操作（不含本页正在提交中、或正在打开的流程里处理的） */
export function usePendingOps(): PendingOp[] {
  return useSyncExternalStore(subscribe, snapshot);
}

export const PENDING_LABELS: Record<PendingType, string> = { recharge: '充值', consume: '消费', reversal: '撤销' };
