import { useState } from 'react';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { uuid } from '../../lib/utils';
import { useRun } from '../inventory/useRun';

/**
 * 带操作编号建一张单（询价单、采购单草稿）：没收到结果时 uncertain，页面上留一个「查回」按编号查——
 * 查到了照建好了走 done；没有登记就换一个编号，写 notFound 这一句，可以重新提交。
 * pick 从回答里取出那张单（建和查回的回答里在同一个字段）
 */
export function useKeyedCreate<R extends object, D>({ byKey, pick, done, notFound }: { byKey: string; pick: (r: R) => D | undefined; done: (doc: D) => void; notFound: string }) {
  const [clientKey, setClientKey] = useState(uuid);
  const [uncertain, setUncertain] = useState(false);
  const { run, busy, error, setError } = useRun();
  const create = (url: string, body: Record<string, unknown> = {}) =>
    run(async () => done(pick(await api.post<R>(url, { clientKey, ...body }, { timeoutMs: 20_000 }))!), {
      onError: (e) => {
        if (e instanceof UncertainError) setUncertain(true);
        else setError(errorMessage(e));
      },
    });
  const check = () =>
    run(
      async () => {
        const r = await api.get<R & { found: boolean }>(`${byKey}/${clientKey}`);
        const doc = r.found ? pick(r) : undefined;
        if (doc) return done(doc);
        setUncertain(false);
        setClientKey(uuid());
        setError(notFound);
      },
      { keepError: true },
    );
  /** 表单重新打开：换编号、清掉上一次的 */
  const reset = () => {
    setClientKey(uuid());
    setUncertain(false);
    setError(null);
  };
  return { create, check, reset, run, busy, uncertain, error, setError };
}
