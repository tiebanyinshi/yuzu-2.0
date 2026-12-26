import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { useToast } from '../../components/Toast';

/**
 * 点一次按钮办一件事（直接发请求的那些；带操作编号的用 useErpSubmit）：办的时候 busy；
 * 没办成的原因留在 error 里，下次再点先清掉；toastErrors 的弹出来、不留。onSettled 不管成没成都做（重新取清单）。
 * 每次可以带：key——一页几个按钮共用时，busyKey 是正在办的那一个；onError——没办成时自己处理（没收到结果的另有说法、要先刷新的）；
 * keepError——办的时候先留着上次的原因。
 */
export function useRun<K extends string | number = string>({ toastErrors, onSettled }: { toastErrors?: boolean; onSettled?: () => unknown } = {}) {
  const toast = useToast();
  const [busyKey, setBusyKey] = useState<K | 'busy' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>, { key, onError, keepError }: { key?: K; onError?: (e: unknown) => unknown; keepError?: boolean } = {}) => {
    setBusyKey(key ?? 'busy');
    if (!keepError) setError(null);
    try {
      await work();
    } catch (e) {
      if (onError) await onError(e);
      else if (toastErrors) toast({ tone: 'error', title: errorMessage(e) });
      else setError(errorMessage(e));
    } finally {
      setBusyKey(null);
      await onSettled?.();
    }
  };
  return { run, busy: busyKey !== null, busyKey, error, setError };
}
