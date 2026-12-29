// 每类待确认记录只监听一次跨页变化。写入和查回仍由原业务处理，页面只区分正在发送、正在处理和其余记录。
export function pendingView<T>(storageKey: string, read: () => T[], invalidate: () => void, keyOf: (op: T) => string) {
  const listeners = new Set<() => void>();
  const inFlight = new Set<string>();
  const claimed = new Set<string>();
  const publish = () => listeners.forEach((fn) => fn());

  // useSyncExternalStore 要求同一份数据返回同一个引用。对话框认领只影响顶部提醒。
  let source: T[] | undefined;
  let visible: T[] = [];
  let banner: T[] | undefined;
  function snapshot() {
    const rows = read();
    if (source !== rows) {
      source = rows;
      visible = rows.filter((op) => !inFlight.has(keyOf(op)));
      banner = undefined;
    }
    return visible;
  }

  function bannerSnapshot() {
    const rows = snapshot();
    return (banner ??= rows.filter((op) => !claimed.has(keyOf(op))));
  }

  function setInFlight(keys: string | readonly string[], active: boolean) {
    for (const key of typeof keys === 'string' ? [keys] : keys) {
      if (active) inFlight.add(key);
      else inFlight.delete(key);
    }
    source = undefined;
    publish();
  }

  function setClaimed(key: string, active: boolean) {
    if (active) claimed.add(key);
    else claimed.delete(key);
    banner = undefined;
    publish();
  }

  function notify() {
    invalidate();
    source = undefined;
    publish();
  }

  function onStorage(event: StorageEvent) {
    if (event.key === storageKey || event.key === null) notify();
  }

  function subscribe(fn: () => void) {
    if (!listeners.size) window.addEventListener('storage', onStorage);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
      if (!listeners.size) window.removeEventListener('storage', onStorage);
    };
  }

  return { subscribe, snapshot, bannerSnapshot, notify, setInFlight, setClaimed };
}
