// 存在本机的一张小表（一个 localStorage 键一份 JSON 数组）：读出来逐条过一遍校验、读回核对写进去了没有、
// 同一台电脑另一个页面改了也跟着变。柜锁的写卡清卡（frontdesk/lockerPending.ts）、柜况新版的锁定报修
// （frontline/lockerDeskPending.ts）这两份「结果待确认」的本机记录共用（治理基线：重复代码不超过 1%）。
import { useSyncExternalStore } from 'react';

export function createLocalList<T>(key: string, accept: (v: unknown) => v is T) {
  const listeners = new Set<() => void>();
  let cachedRaw: string | null | undefined;
  let cached: T[] = [];

  /** 此刻本机记着的（不经渲染：同一轮里刚记下、刚删掉的也看得到）；格式不对的条目不认 */
  function readAll(): T[] {
    let raw: string | null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      raw = null;
    }
    if (raw === cachedRaw) return cached;
    cachedRaw = raw;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      cached = Array.isArray(parsed) ? parsed.filter(accept) : [];
    } catch {
      cached = [];
    }
    return cached;
  }

  /** 整张写回去并读回核对：存不了（或读回对不上）返回 false */
  function persist(list: readonly T[]): boolean {
    const raw = list.length ? JSON.stringify(list) : null;
    try {
      if (raw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, raw);
      return localStorage.getItem(key) === raw;
    } catch {
      return false;
    } finally {
      listeners.forEach((l) => l());
    }
  }

  function subscribe(fn: () => void) {
    listeners.add(fn);
    // 同一台电脑开着两个页面：另一页记的、删的这里也跟着变
    const onStorage = (e: StorageEvent) => {
      if (e.key === key) fn();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(fn);
      window.removeEventListener('storage', onStorage);
    };
  }

  /** 页面里用：本机记录变了就重画 */
  const useAll = (): T[] => useSyncExternalStore(subscribe, readAll, readAll);

  return { readAll, persist, useAll };
}
