/**
 * 柜况页「清洁完成」（单柜 / 本区批量）的「结果待确认」本机记录（AGENTS.md 开发约定 + PR #1072 审查 P1）：
 *   · 发请求前先生成唯一 clientKey，保存到 localStorage 并读回核对，存不了就不发；
 *   · 首次发送收到服务端明确成功或明确业务拒绝才删；超时、断网、5xx 等结果待确认时保留；
 *   · 页面内存另存本次会话发起的原件，原样重提严格复用同一 clientKey 与原请求内容（绝不让被篡改的 localStorage 顶替重发）；
 *   · 刷新页面或换同事登录时仍可通过 GET /api/lockers/clean-ops/:key 查回原结果，或 POST /api/lockers/clean-ops/:key/abandon 登记作废。
 */
import { createLocalList } from '../../lib/localList';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_RE = /^[0-9A-Za-z-]{1,20}$/;
const ZONE_KEY_RE = /^(male|female|child):[A-Za-z0-9_—-]{1,16}$/;
const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

export interface LockerCleanPending {
  clientKey: string;
  storeId: number;
  staffId: number;
  staffName: string;
  opKind: 'single' | 'zone';
  tagId: number | null;
  code: string | null;
  zoneKey: string | null;
  zoneName: string;
  excludeCodes: string[];
  reason: string;
  at: string;
}

export function isLockerCleanPending(v: unknown): v is LockerCleanPending {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  if (
    typeof p.clientKey !== 'string' ||
    !UUID_RE.test(p.clientKey) ||
    !posInt(p.storeId) ||
    !posInt(p.staffId) ||
    typeof p.staffName !== 'string' ||
    p.staffName.length > 40 ||
    (p.opKind !== 'single' && p.opKind !== 'zone') ||
    typeof p.zoneName !== 'string' ||
    p.zoneName.length > 40 ||
    !Array.isArray(p.excludeCodes) ||
    p.excludeCodes.length > 500 ||
    !p.excludeCodes.every((c) => typeof c === 'string' && CODE_RE.test(c)) ||
    typeof p.reason !== 'string' ||
    p.reason.trim().length < 2 ||
    p.reason.length > 100 ||
    typeof p.at !== 'string' ||
    !Number.isFinite(Date.parse(p.at)) ||
    Date.parse(p.at) > Date.now() + 5 * 60_000
  ) {
    return false;
  }
  if (p.opKind === 'single') {
    return posInt(p.tagId) && typeof p.code === 'string' && CODE_RE.test(p.code) && p.zoneKey === null;
  }
  return p.tagId === null && p.code === null && typeof p.zoneKey === 'string' && ZONE_KEY_RE.test(p.zoneKey);
}

const { readAll, persist, useAll } = createLocalList<LockerCleanPending>('yuzu.frontline.lockerClean.pending', isLockerCleanPending);

/** 本次页面会话自己发起的原件（仅存内存，防同机篡改 localStorage 后诱导重发） */
const originals = new Map<string, Readonly<LockerCleanPending>>();

function sameCleanRecord(a: LockerCleanPending, b: LockerCleanPending): boolean {
  return (
    a.clientKey === b.clientKey &&
    a.storeId === b.storeId &&
    a.staffId === b.staffId &&
    a.opKind === b.opKind &&
    a.tagId === b.tagId &&
    a.code === b.code &&
    a.zoneKey === b.zoneKey &&
    a.reason === b.reason &&
    a.excludeCodes.length === b.excludeCodes.length &&
    a.excludeCodes.every((c, i) => c === b.excludeCodes[i])
  );
}

export function resendableClean(p: LockerCleanPending, staffId: number): Readonly<LockerCleanPending> | null {
  const own = originals.get(p.clientKey);
  if (!own || own.staffId !== staffId) return null;
  return sameCleanRecord(own, p) ? own : null;
}

export const canResendClean = (p: LockerCleanPending, staffId: number): boolean => resendableClean(p, staffId) !== null;

export const lockerCleanPending = {
  /** 发请求前保存并读回核对；存不了或读回不一致返回 false，调用方不得发送 */
  add(p: LockerCleanPending): boolean {
    const clean: LockerCleanPending = {
      ...p,
      staffName: p.staffName.slice(0, 40),
      zoneName: p.zoneName.slice(0, 40),
      excludeCodes: [...p.excludeCodes],
    };
    const next = [...readAll().filter((x) => x.clientKey !== clean.clientKey), clean];
    if (!persist(next)) return false;
    originals.set(clean.clientKey, Object.freeze({ ...clean, excludeCodes: Object.freeze([...clean.excludeCodes]) as unknown as string[] }));
    return true;
  },
  list(): LockerCleanPending[] {
    return readAll();
  },
  remove(clientKey: string): void {
    originals.delete(clientKey);
    const list = readAll();
    if (list.some((x) => x.clientKey === clientKey)) persist(list.filter((x) => x.clientKey !== clientKey));
  },
  /** 仅用于测试重置内存原件映射 */
  _clearOriginalsForTest(): void {
    originals.clear();
  },
};

export const cleanPendingOfStore = (list: readonly LockerCleanPending[], storeId: number) => list.filter((p) => p.storeId === storeId);

export function useLockerCleanPending(storeId: number): LockerCleanPending[] {
  return cleanPendingOfStore(useAll(), storeId);
}
