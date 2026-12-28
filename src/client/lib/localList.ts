// 存在本机的一张小表（一个 localStorage 键一份 JSON 数组）：读出来逐条过一遍校验、读回核对写进去了没有、
// 同一台电脑另一个页面改了也跟着变。各处「结果待确认」的本机记录共用：柜锁的写卡清卡（frontdesk/lockerPending.ts）、
// 柜况新版的锁定报修（frontline/lockerDeskPending.ts）、钟时补正，以及下面 createKeyedList 的几处（治理基线：重复代码不超过 1%）。
import { useSyncExternalStore } from 'react';
import { readLocal, writeLocal } from './localValue';

export function createLocalList<T>(key: string, accept: (v: unknown) => v is T) {
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());
  let cachedRaw: string | null | undefined;
  let cached: T[] = [];

  /** 此刻本机记着的（不经渲染：同一轮里刚记下、刚删掉的也看得到）；格式不对的条目不认 */
  function readAll(mode: 'optional' | 'required' = 'optional'): T[] {
    const raw = readLocal(key, mode);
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
    const saved = writeLocal(key, list.length ? JSON.stringify(list) : null);
    notify();
    return saved;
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

  return { readAll, persist, useAll, subscribe, notify };
}

/**
 * 每条带操作编号（key）的一张表（学堂、员工培训、团队接待、审批模板……的「没收到结果」共用）。
 * hide：先不列的编号——本页第一次提交、还在等回答的（请求没返回以前不算「没收到结果」，不列、按钮也不锁），或正由页面上某一行处理的。
 * shows：认得的才列；认不得的（新版本存的、退回旧版以后认不出的）留在本机，不列也不删。
 */
export function createKeyedList<T extends { key: string }>(store: string, accept: (v: unknown) => v is T, shows: (x: T) => boolean = () => true) {
  const { readAll, persist, subscribe, notify } = createLocalList(store, accept);
  const hidden = new Set<string>();
  let shown: { from: T[]; list: T[] } | null = null;

  /** 列出来的（useSyncExternalStore 要求没变时返回同一个数组） */
  function readShown(): T[] {
    const all = readAll();
    if (shown?.from !== all) shown = { from: all, list: all.filter((x) => !hidden.has(x.key) && shows(x)) };
    return shown.list;
  }

  function hide(key: string, on: boolean) {
    if (on === hidden.has(key)) return;
    if (on) hidden.add(key);
    else hidden.delete(key);
    shown = null;
    notify();
  }

  function remove(key: string) {
    const list = readAll();
    if (list.some((x) => x.key === key)) persist(list.filter((x) => x.key !== key));
  }

  const useShown = (): T[] => useSyncExternalStore(subscribe, readShown, readShown);

  return { readAll, persist, remove, hide, readShown, useShown };
}
