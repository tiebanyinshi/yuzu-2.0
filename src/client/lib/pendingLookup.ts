import { useCallback, useEffect, useRef } from 'react';
import { api, queryRetryDelay, UncertainError } from './api';
import { connectionSnapshot, prioritizePending, readyToReload, subscribeConnection } from './connection';

// 一次心跳失败只会进入 checking，恢复时没有 onReconnect。等已有的检查和错峰结束，
// 再错开一次只读查回。真正断网或升级就交还原来的恢复流程，不主动探测、不广播重连。
function waitForShortRecovery() {
  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeConnection(check);
    const limit = setTimeout(() => finish(false), 15_000);
    function finish(retry: boolean) {
      off();
      clearTimeout(limit);
      clearTimeout(timer);
      resolve(retry);
    }
    function check() {
      const { state } = connectionSnapshot();
      if (state === 'offline' || state === 'upgrading') return finish(false);
      if (!readyToReload()) {
        clearTimeout(timer);
        timer = undefined;
      } else {
        timer ??= setTimeout(() => {
          if (readyToReload()) finish(true);
          else check();
        }, queryRetryDelay(0));
      }
    }
    check();
  });
}

/** 只在收款自动查回遇到网络中断或超时时补查一次。正常未查到、业务拒绝和请求层限流不追加。 */
export async function pendingLookup<T>(url: string, stillPending?: () => boolean): Promise<T> {
  try {
    return await api.get<T>(url);
  } catch (error) {
    if (!stillPending || !(error instanceof UncertainError) || (error.reason !== 'network' && error.reason !== 'timeout')) throw error;
    if (!(await waitForShortRecovery()) || !stillPending()) throw error;
    return api.get<T>(url);
  }
}

// 等锁或等联网期间，原单可能已由面板接管、被其他页面处理，或页面已经退出。
export function useBannerOwner<T extends { key: string; type: string }>(ops: T[]) {
  const current = useRef<T[]>([]);
  const active = ops.length > 0;
  useEffect(() => (active ? prioritizePending() : undefined), [active]);
  useEffect(() => {
    current.current = ops;
    return () => {
      current.current = [];
    };
  }, [ops]);
  return useCallback((op: T) => current.current.some((item) => item.key === op.key && item.type === op.type), []);
}
