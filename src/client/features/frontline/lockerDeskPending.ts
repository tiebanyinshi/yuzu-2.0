/**
 * 柜况新版：锁定、解锁、报修、修好了、暂停、恢复这几笔「结果待确认」的本机记录。
 *
 * 这几个接口（/api/frontdesk/tags/:id/lock、/unlock、/service）没有操作编号，接不上前台的 pending.tsx（那一套要服务端按编号查回、作废）。
 * 所以照柜锁写卡、清卡的做法（frontdesk/lockerPending.ts）：发请求以前先记在本机并读回核对，存不了就不发；
 * 明确做成、明确没做成才删；没收到回答的留着，手牌板（10 秒一次）在这笔之后取回来的样子已经是要的结果，就按做成了算、去掉。
 * 柜子还是原样的不下结论（可能还在路上），店员可以按原内容重提（同样的请求再发一次：锁过的回「已经是锁定状态」，报修、暂停重复做没坏处），
 * 或核对过了点「已核对」去掉。「确认作废」要服务端登记作废编号，接口清单第 5 项。
 */
import { useSyncExternalStore } from 'react';
import type { TagOp } from './lockerDeskModel';

export interface LockerDeskPending {
  id: string;
  storeId: number;
  tagId: number;
  code: string;
  op: TagOp;
  reason: string;
  url: string;
  body: Record<string, unknown>;
  /** 本机发出的时间（ISO）：只拿在这之后才取回来的手牌板核对（都按本机的钟比） */
  at: string;
}

const KEY = 'yuzu.frontline.lockerDesk.pending';
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: LockerDeskPending[] = [];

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
    const parsed = raw ? (JSON.parse(raw) as LockerDeskPending[]) : [];
    cached = Array.isArray(parsed) ? parsed : [];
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

export const lockerDeskPending = {
  /** 发请求以前记下；存不了（或读回对不上）返回 false，调用方不发 */
  add(p: LockerDeskPending): boolean {
    return persist([...readAll().filter((x) => x.id !== p.id), p]);
  },
  /** 此刻本机记着的（不经渲染） */
  list(): LockerDeskPending[] {
    return readAll();
  },
  remove(id: string): void {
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

/** 这家店没核对的几笔（换店登录只列本店的） */
export function useLockerDeskPending(storeId: number): LockerDeskPending[] {
  const all = useSyncExternalStore(subscribe, readAll, readAll);
  return all.filter((p) => p.storeId === storeId);
}
