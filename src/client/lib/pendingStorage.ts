// 前台、会员和 ERP 都靠原编号核对未收到结果的操作。只有确实没有这个键时才从空表起步。
// 读不出来、格式错误和真正的空表必须分开，否则下一次成功写入可能把旧单据整张覆盖。
import { writeLocal } from './localValue';

// 只说明本次没发出。之前没收到结果的请求可能已生效，查回时还要用本机的原编号。
export const PENDING_STORAGE_HELP = '本机无法保存记录。请保留浏览器数据，先核对之前没收到结果的操作。';
export const PENDING_NOT_SENT = `这次没有提交。${PENDING_STORAGE_HELP}`;

export interface StoredRequest {
  key: string;
  type: string;
  url: string;
  method?: 'POST' | 'PUT';
  body: unknown;
  staffId?: number;
}

function sameRequest(a: StoredRequest, b: StoredRequest) {
  if (a.type !== b.type || a.url !== b.url || (a.method ?? 'POST') !== (b.method ?? 'POST') || a.staffId !== b.staffId) return false;
  try {
    // 重提沿用原始 JSON。展示文案、时间和待确认标记不参与。
    return JSON.stringify(a.body) === JSON.stringify(b.body);
  } catch {
    return false;
  }
}

export function pendingStorage<T extends StoredRequest>(key: string, accept: (row: T) => boolean = () => true) {
  // 已有结论但写回失败时，本页只隐藏同一请求。另一页留下的同号不同内容仍须保留。
  const settled = new Map<string, T>();
  let snapshot: string | null | undefined;
  let writable = false;
  const empty: T[] = [];
  let list: T[] = empty;
  let unknown: unknown[] = [];

  function invalidate() {
    snapshot = undefined;
    writable = false;
  }

  function readAll(): T[] {
    let raw: string | null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      invalidate();
      return empty;
    }
    if (raw === snapshot) return list;
    snapshot = raw;
    writable = false;
    list = empty;
    unknown = [];
    try {
      const value: unknown = raw === null ? [] : JSON.parse(raw);
      if (!Array.isArray(value)) return empty;
      const accepted: T[] = [];
      for (const row of value) {
        // 认不出的条目不显示、不重发，也不能因为保存或移除另一笔就把它们删掉。
        if (!row || typeof row !== 'object' || typeof row.key !== 'string' || !row.key || typeof row.type !== 'string' || typeof row.url !== 'string' || !('body' in row) || !accept(row as T))
          unknown.push(row);
        else {
          const done = settled.get(row.key);
          if (!done || !sameRequest(done, row as T)) accepted.push(row as T);
        }
      }
      list = accepted;
      writable = true;
    } catch {
      // 保存必须失败，原始内容留在本机。
    }
    return list;
  }

  function persist(next: readonly T[]): boolean {
    if (!writable) return false;
    try {
      const rows = unknown.length ? [...next, ...unknown] : next;
      const text = rows.length ? JSON.stringify(rows) : null;
      // 另一个标签页已改过就不覆盖。localStorage 没有原子的比较写，最后两步间仍可能有并发。
      if (localStorage.getItem(key) !== snapshot) return false;
      return writeLocal(key, text);
    } catch {
      return false;
    } finally {
      invalidate();
    }
  }
  // 一次读取同时判断原单和重提。分两次读时，第一次失败、第二次成功，会把旧单误判为新单。
  // 找到原单返回它，确定不存在返回 null，读取失败或原单不符返回 false。
  function match(op: StoredRequest): T | null | false {
    const rows = readAll();
    if (!writable || settled.has(op.key) || unknown.some((p) => p && typeof p === 'object' && 'key' in p && p.key === op.key)) return false;
    const sameKey = rows.filter((p) => p.key === op.key);
    if (!sameKey.length) return null;
    const [saved] = sameKey;
    return saved && sameKey.length === 1 && sameRequest(saved, op) ? saved : false;
  }
  function remember(op: T) {
    const saved = match(op);
    if (saved === false) return false;
    if (saved) return 'retry';
    return persist([...list, op]) ? 'new' : false;
  }
  // 请求在路上时原单可能已变。删除、标记都与重提共用规则，只处理唯一且内容相符的那一条。
  function remove(op: StoredRequest) {
    const saved = match(op);
    if (!saved) return false;
    if (!persist(list.filter((row) => row !== saved))) settled.set(saved.key, saved);
    return true;
  }
  function patch(op: StoredRequest, changes: Partial<T>) {
    const saved = match(op);
    return !!saved && persist(list.map((row) => (row === saved ? { ...row, ...changes } : row)));
  }
  return { readAll, invalidate, remember, match, remove, patch };
}
