import { useState } from 'react';
import { errorMessage } from '../../lib/api';

/**
 * 一页上几个写操作共用的状态：busy 是正在做的那一件（没有在做的是 null），失败时 error 写着原因（下一次开始时清掉），做成了 run 回 true。
 * 出错的话默认照服务端的写，要换说法的给 explain；要分「结果待确认」另作处理、失败后还要重取的，各页自己写。
 */
export function useTaggedSaving<T>(explain: (e: unknown) => string = errorMessage) {
  const [busy, setBusy] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (tag: T, job: () => Promise<void>) => {
    setBusy(tag);
    setError(null);
    try {
      await job();
      return true;
    } catch (e) {
      setError(explain(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, setError, run };
}

/** 只有一个「保存」的表单：请求在路上时 busy */
export function useSaving(explain?: (e: unknown) => string) {
  const { busy, error, setError, run } = useTaggedSaving<'save'>(explain);
  return { busy: busy !== null, error, setError, run: (job: () => Promise<void>) => run('save', job) };
}
