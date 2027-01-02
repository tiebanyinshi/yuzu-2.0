// 万能卡刷开锁柜「结果待确认」的本机记录与幂等重提（PR #938 审查 P1，AGENTS.md「结果待确认」）：
//   · 发请求前先生成唯一 eventKey，保存目标柜号/万能卡/原因到 localStorage 并读回核对，存不了就不发；
//   · 明确收到成功响应或首次发送被服务端明确拒绝才删除；断网、超时、5xx 或 MASTER_OPEN_IN_PROGRESS 均保留；
//   · 本机记录永不存明文 cardUid、永不存任意 URL/method，读取时逐条严格校验字段格式；
//   · 页面内存另存本次会话发起的原件与可选 cardUid，关闭弹窗或原样重提时严格复用同一个 eventKey；
//   · 刷新页面后仍可通过 GET /api/frontdesk/master-tags/ops/:eventKey 查回结果，或由原经办经理按 masterTagId 原样重提（命中同一 requestHash）。

import { useSyncExternalStore } from 'react';
import { LOCKER_LOCK_KINDS, type LockerLockKind } from '@shared/lockers';
import type { MasterTagOpLookupResult, MasterTagSwipeResult } from '@shared/master-tags';
import { api, ApiError, errorMessage, isRejected, notSentAsRejection } from '../../lib/api';
import { PENDING_NOT_SENT } from '../../lib/pendingStorage';
import { createLocalList } from '../../lib/localList';
import { uuid } from '../../lib/utils';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCKER_CODE_RE = /^[A-Z0-9_-]{1,32}$/;
const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

export interface MasterSwipePending {
  /** 幂等操作编号（原样重提与查回均复用同一编号） */
  eventKey: string;
  storeId: number;
  staffId: number;
  staffName: string;
  /** 万能卡主键（已知时记录，便于刷新后原样重提且命中同一 requestHash；永不落盘明文 cardUid） */
  masterTagId: number | null;
  masterLabel: string;
  lockerCode: string;
  lockerKind: LockerLockKind;
  source: 'reader' | 'web';
  reason: string;
  /** 本机发起时间（ISO） */
  at: string;
}

export const MASTER_SWIPE_NOT_SAVED = PENDING_NOT_SENT;

export function isMasterSwipePending(v: unknown): v is MasterSwipePending {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.eventKey === 'string' &&
    UUID_RE.test(p.eventKey) &&
    posInt(p.storeId) &&
    posInt(p.staffId) &&
    typeof p.staffName === 'string' &&
    p.staffName.length <= 40 &&
    (p.masterTagId === null || posInt(p.masterTagId)) &&
    typeof p.masterLabel === 'string' &&
    p.masterLabel.length <= 64 &&
    typeof p.lockerCode === 'string' &&
    LOCKER_CODE_RE.test(p.lockerCode) &&
    typeof p.lockerKind === 'string' &&
    (LOCKER_LOCK_KINDS as readonly string[]).includes(p.lockerKind) &&
    (p.source === 'reader' || p.source === 'web') &&
    typeof p.reason === 'string' &&
    p.reason.length <= 200 &&
    typeof p.at === 'string' &&
    Number.isFinite(Date.parse(p.at)) &&
    Date.parse(p.at) <= Date.now() + 5 * 60_000
  );
}

const STORAGE_KEY = 'yuzu.frontdesk.masterSwipe.pending';
const { readAll, persist, useAll } = createLocalList<MasterSwipePending>(STORAGE_KEY, isMasterSwipePending);

interface SessionEntry {
  record: Readonly<MasterSwipePending>;
  cardUid: string | null;
}

/** 仅驻留内存的原件（含可选 cardUid，永不写入 localStorage），防止同页会话内本机存储被篡改 */
const sessionOriginals = new Map<string, SessionEntry>();
/** 本页正在发送中的编号，避免请求尚未返回时横幅抖动 */
const inFlightKeys = new Set<string>();
const flightListeners = new Set<() => void>();
const IMMUTABLE_FIELDS: readonly (keyof MasterSwipePending)[] = ['eventKey', 'storeId', 'staffId', 'masterTagId', 'lockerCode', 'lockerKind', 'source', 'reason'];

function notifyFlight(): void {
  flightListeners.forEach((fn) => fn());
}

function setKeyInFlight(eventKey: string, active: boolean): void {
  const had = inFlightKeys.has(eventKey);
  if (active && !had) {
    inFlightKeys.add(eventKey);
    notifyFlight();
  } else if (!active && had) {
    inFlightKeys.delete(eventKey);
    notifyFlight();
  }
}

function subscribeFlight(fn: () => void): () => void {
  flightListeners.add(fn);
  return () => {
    flightListeners.delete(fn);
  };
}

let flightVersion = 0;
const getFlightSnapshot = (): number => {
  flightVersion = inFlightKeys.size;
  return flightVersion;
};

export const masterSwipePending = {
  /** 发请求前保存并读回核对；存不了返回 false，调用方不得发请求 */
  add(p: MasterSwipePending, cardUid: string | null = null): boolean {
    const clean: MasterSwipePending = {
      ...p,
      staffName: p.staffName.slice(0, 40),
      masterLabel: p.masterLabel.slice(0, 64),
      reason: p.reason.slice(0, 200),
    };
    const next = [...readAll().filter((x) => x.eventKey !== clean.eventKey), clean];
    if (!persist(next)) return false;
    sessionOriginals.set(clean.eventKey, { record: Object.freeze({ ...clean }), cardUid });
    return true;
  },
  list(): MasterSwipePending[] {
    return readAll();
  },
  remove(eventKey: string): void {
    sessionOriginals.delete(eventKey);
    const list = readAll();
    if (list.some((x) => x.eventKey === eventKey)) persist(list.filter((x) => x.eventKey !== eventKey));
  },
  /** 测试清理内存原件用 */
  resetMemory(): void {
    sessionOriginals.clear();
    inFlightKeys.clear();
  },
};

export const masterPendingOfStore = (list: readonly MasterSwipePending[], storeId: number): MasterSwipePending[] => list.filter((p) => p.storeId === storeId);

/** 本店当前所有已落盘且不在途的万能卡待确认记录 */
export function useMasterSwipePending(storeId: number): MasterSwipePending[] {
  const all = useAll();
  useSyncExternalStore(subscribeFlight, getFlightSnapshot, getFlightSnapshot);
  return all.filter((p) => p.storeId === storeId && !inFlightKeys.has(p.eventKey));
}

export interface MasterSwipeReplayPayload {
  cardUid?: string;
  masterTagId?: number;
  lockerCode: string;
  lockerKind: LockerLockKind;
  source: 'reader' | 'web';
  reason: string;
  eventKey: string;
}

/** 组装原样重提载荷（严格复用原 eventKey；本页原件若存在且与本机记录一致则优先采用原件与内存 cardUid） */
export function buildMasterSwipeReplayPayload(p: MasterSwipePending, opts: { staffId: number; canManage: boolean }): MasterSwipeReplayPayload | null {
  const own = sessionOriginals.get(p.eventKey);
  if (own) {
    if (own.record.staffId !== opts.staffId) return null;
    if (!IMMUTABLE_FIELDS.every((k) => own.record[k] === p[k])) return null;
    if (own.cardUid) {
      return {
        cardUid: own.cardUid,
        lockerCode: own.record.lockerCode,
        lockerKind: own.record.lockerKind,
        source: own.record.source,
        reason: own.record.reason,
        eventKey: own.record.eventKey,
      };
    }
    if (opts.canManage && own.record.masterTagId !== null) {
      return {
        masterTagId: own.record.masterTagId,
        lockerCode: own.record.lockerCode,
        lockerKind: own.record.lockerKind,
        source: 'web',
        reason: own.record.reason,
        eventKey: own.record.eventKey,
      };
    }
    return null;
  }
  // 刷新页面后内存原件已清空：仅允许原经办经理凭 masterTagId 沿用同一 eventKey 原样重提（命中服务端相同 requestHash）
  if (p.staffId !== opts.staffId || !opts.canManage || p.masterTagId === null) return null;
  return {
    masterTagId: p.masterTagId,
    lockerCode: p.lockerCode,
    lockerKind: p.lockerKind,
    source: 'web',
    reason: p.reason,
    eventKey: p.eventKey,
  };
}

export function canReplayMasterSwipe(p: MasterSwipePending, opts: { staffId: number; canManage: boolean }): boolean {
  return buildMasterSwipeReplayPayload(p, opts) !== null;
}

export type MasterSwipeSendOutcome =
  | { outcome: 'settled'; result: MasterTagSwipeResult }
  | { outcome: 'rejected'; message: string }
  | { outcome: 'uncertain'; pending: MasterSwipePending; message: string };

/** 首次发起万能卡刷开：先持久化 eventKey 并读回核对，再发 POST */
export async function startMasterSwipe(params: {
  storeId: number;
  staffId: number;
  staffName: string;
  masterTagId: number | null;
  masterLabel: string;
  cardUid: string | null;
  lockerCode: string;
  lockerKind: LockerLockKind;
  source: 'reader' | 'web';
  reason: string;
}): Promise<MasterSwipeSendOutcome> {
  const pending: MasterSwipePending = {
    eventKey: uuid(),
    storeId: params.storeId,
    staffId: params.staffId,
    staffName: params.staffName.slice(0, 40),
    masterTagId: params.masterTagId,
    masterLabel: params.masterLabel.slice(0, 64),
    lockerCode: params.lockerCode,
    lockerKind: params.lockerKind,
    source: params.source,
    reason: params.reason.slice(0, 200),
    at: new Date().toISOString(),
  };
  if (!masterSwipePending.add(pending, params.cardUid)) {
    return { outcome: 'rejected', message: MASTER_SWIPE_NOT_SAVED };
  }
  const payload: MasterSwipeReplayPayload = params.cardUid
    ? {
        cardUid: params.cardUid,
        lockerCode: pending.lockerCode,
        lockerKind: pending.lockerKind,
        source: pending.source,
        reason: pending.reason,
        eventKey: pending.eventKey,
      }
    : {
        masterTagId: pending.masterTagId!,
        lockerCode: pending.lockerCode,
        lockerKind: pending.lockerKind,
        source: 'web',
        reason: pending.reason,
        eventKey: pending.eventKey,
      };

  setKeyInFlight(pending.eventKey, true);
  try {
    const result = await api.post<MasterTagSwipeResult>('/api/frontdesk/master-tags/swipe-open', payload);
    masterSwipePending.remove(pending.eventKey);
    return { outcome: 'settled', result };
  } catch (raw) {
    const err = notSentAsRejection(raw);
    if (isRejected(err) && !(err instanceof ApiError && err.code === 'MASTER_OPEN_IN_PROGRESS')) {
      masterSwipePending.remove(pending.eventKey);
      return { outcome: 'rejected', message: errorMessage(err) };
    }
    return { outcome: 'uncertain', pending, message: errorMessage(err) };
  } finally {
    setKeyInFlight(pending.eventKey, false);
  }
}

/** 按原操作编号查回服务端状态（只读，绝不再次开柜） */
export async function lookupMasterSwipe(eventKey: string): Promise<MasterTagOpLookupResult> {
  const res = await api.get<MasterTagOpLookupResult>(`/api/frontdesk/master-tags/ops/${encodeURIComponent(eventKey)}`);
  if (res.found && res.state === 'settled') {
    masterSwipePending.remove(eventKey);
  }
  return res;
}

/** 原样重提待确认记录：严格复用原 eventKey，且重提遭拒时绝不直接清除，先向服务端查回 */
export async function replayMasterSwipe(pending: MasterSwipePending, opts: { staffId: number; canManage: boolean }): Promise<MasterSwipeSendOutcome> {
  const payload = buildMasterSwipeReplayPayload(pending, opts);
  if (!payload) {
    return { outcome: 'rejected', message: '该笔记录无法在此直接原样重提，请先「查回结果」或到柜前确认后点「已核对」' };
  }
  setKeyInFlight(pending.eventKey, true);
  try {
    const result = await api.post<MasterTagSwipeResult>('/api/frontdesk/master-tags/swipe-open', payload, { pendingRetry: true });
    masterSwipePending.remove(pending.eventKey);
    return { outcome: 'settled', result };
  } catch (raw) {
    // 重提时绝不用 notSentAsRejection：即使这次断网或被拒绝，上一笔仍可能已生效（AGENTS.md）
    if (isRejected(raw) && !(raw instanceof ApiError && raw.code === 'MASTER_OPEN_IN_PROGRESS')) {
      try {
        const looked = await lookupMasterSwipe(pending.eventKey);
        if (looked.found && looked.state === 'settled') {
          return { outcome: 'settled', result: looked.result };
        }
      } catch {
        // 查回失败则保持待确认
      }
      return {
        outcome: 'uncertain',
        pending,
        message: `${errorMessage(raw)}。重提遭拒不能断定上一笔未生效，已保留原操作编号，请查回或到柜前确认后再点「已核对」`,
      };
    }
    return { outcome: 'uncertain', pending, message: errorMessage(raw) };
  } finally {
    setKeyInFlight(pending.eventKey, false);
  }
}
