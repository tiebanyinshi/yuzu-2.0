/**
 * 柜况新版：锁定、解锁、报修、修好了、暂停、恢复这几笔「结果待确认」的本机记录。
 *
 * 这几个接口（/api/frontdesk/tags/:id/lock、/unlock、/service）没有操作编号，接不上前台的 pending.tsx（那一套要服务端按编号查回、作废）。
 * 所以照柜锁写卡、清卡的做法（frontdesk/lockerPending.ts）：发请求以前先记在本机并读回核对，存不了就不发；
 * 明确做成、明确没做成才删；没收到回答的留着，手牌板（10 秒一次）在这笔之后取回来的样子已经是要的结果，就按做成了算、去掉。
 * 柜子还是原样的不下结论（可能还在路上），店员可以按原内容重提（同样的请求再发一次：锁过的回「已经是锁定状态」，报修、暂停重复做没坏处），
 * 或核对过了点「已核对」去掉。「确认作废」要服务端登记作废编号，接口清单第 5 项。
 *
 * 本机记录只存要做什么（哪一项、哪个柜、原因）和谁记的，不存请求地址与内容；读出来逐条校验，对不上格式的丢掉；
 * 重提时按这几项重新生成请求（lockerDeskModel.ts 的 tagOpRequest）。
 * 本店的每一笔都列出来、都挡着柜子上的写操作（换班、换账号的同事也看得到，不会接着去动同一个柜）；谁都能查回、点「已核对」。
 * 「按原内容重提」只给这个页面这一次打开以后、由现在登录的这位员工自己记下的那几笔：本机记录谁都能改，
 * 写着谁记的不能当凭据，只认页面内存里记着的那一份原样（Codex 安全审查：同一台电脑上别人塞一条记录，经理一点「按原内容重提」就解了别的柜；
 * 第 5 轮：留着编号、把内容改成解锁别的柜也不行——重提用内存里的原件，本机记录和原件对不上就不让重提）。
 */
import { useSyncExternalStore } from 'react';
import type { TagOp } from './lockerDeskModel';

const OPS: readonly TagOp[] = ['lock', 'unlock', 'repair', 'fixed', 'pause', 'resume'];

export interface LockerDeskPending {
  id: string;
  storeId: number;
  /** 记这一笔的员工（列出来给人看；能不能重提不看它，看 canResend） */
  staffId: number;
  staffName: string;
  tagId: number;
  code: string;
  op: TagOp;
  reason: string;
  /** 本机发出的时间（ISO）：只拿在这之后才取回来的手牌板核对（都按本机的钟比） */
  at: string;
}

const KEY = 'yuzu.frontline.lockerDesk.pending';
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: LockerDeskPending[] = [];

const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
/** 本机记录逐条校验：格式不对的（旧版本存的、被改过的）不认 */
export function isPending(v: unknown): v is LockerDeskPending {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    /^[0-9a-f-]{8,64}$/i.test(p.id) &&
    posInt(p.storeId) &&
    posInt(p.staffId) &&
    typeof p.staffName === 'string' &&
    p.staffName.length <= 40 &&
    posInt(p.tagId) &&
    typeof p.code === 'string' &&
    /^[0-9A-Za-z-]{1,20}$/.test(p.code) &&
    typeof p.op === 'string' &&
    (OPS as readonly string[]).includes(p.op) &&
    typeof p.reason === 'string' &&
    p.reason.trim().length > 0 &&
    p.reason.length <= 200 &&
    typeof p.at === 'string' &&
    Number.isFinite(Date.parse(p.at)) &&
    Date.parse(p.at) <= Date.now() + 5 * 60_000
  );
}

function readAll(): LockerDeskPending[] {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    raw = null;
  }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    cached = Array.isArray(parsed) ? parsed.filter(isPending) : [];
  } catch {
    cached = [];
  }
  return cached;
}

function persist(list: LockerDeskPending[]): boolean {
  const raw = list.length ? JSON.stringify(list) : null;
  try {
    if (raw === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, raw);
    return localStorage.getItem(KEY) === raw;
  } catch {
    return false;
  } finally {
    listeners.forEach((l) => l());
  }
}

/** 这个页面这一次打开以后自己记下的几笔的原件（只在内存里，本机记录改不了它） */
const ours = new Map<string, Readonly<LockerDeskPending>>();
const SAME: readonly (keyof LockerDeskPending)[] = ['id', 'storeId', 'staffId', 'staffName', 'tagId', 'code', 'op', 'reason'];

/**
 * 这一笔按原内容重提要发的那一份：内存里有原件、是现在登录的这位记的、本机记录（除发出时间）和原件一模一样，才交回原件；否则 null
 */
export function resendable(p: LockerDeskPending, staffId: number): Readonly<LockerDeskPending> | null {
  const own = ours.get(p.id);
  if (!own || own.staffId !== staffId) return null;
  return SAME.every((k) => own[k] === p[k]) ? own : null;
}
export const canResend = (p: LockerDeskPending, staffId: number) => resendable(p, staffId) !== null;

export const lockerDeskPending = {
  /** 发请求以前记下；存不了（或读回对不上）返回 false，调用方不发 */
  add(p: LockerDeskPending): boolean {
    ours.set(p.id, Object.freeze({ ...p }));
    return persist([...readAll().filter((x) => x.id !== p.id), p]);
  },
  /** 此刻本机记着的（不经渲染） */
  list(): LockerDeskPending[] {
    return readAll();
  },
  remove(id: string): void {
    ours.delete(id);
    const list = readAll();
    if (list.some((x) => x.id === id)) persist(list.filter((x) => x.id !== id));
  },
  /** 重提时换成新的发出时间（核对只认这之后取回来的手牌板） */
  touch(id: string, at: string): void {
    const list = readAll();
    if (list.some((x) => x.id === id)) persist(list.map((x) => (x.id === id ? { ...x, at } : x)));
  },
};

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

/** 这家店没核对的几笔（换店登录只列本店的；谁记的都列） */
export const ofStore = (list: readonly LockerDeskPending[], storeId: number) => list.filter((p) => p.storeId === storeId);

export function useLockerDeskPending(storeId: number): LockerDeskPending[] {
  const all = useSyncExternalStore(subscribe, readAll, readAll);
  return ofStore(all, storeId);
}
