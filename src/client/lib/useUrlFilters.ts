import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

/**
 * 列表页的筛选写在地址栏里（刷新、返回、发链接都还在）。update 改几项，值是空的去掉。
 * searchKey 是查找框在地址栏里的名字：q 是框里正在输的，停顿 250 毫秒后才同步到地址栏（urlQ）并查询。
 */
export function useUrlFilters(searchKey: string) {
  const [params, setParams] = useSearchParams();
  const urlQ = params.get(searchKey) ?? '';
  const [q, setQ] = useState(urlQ);

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if (q.trim() === urlQ) return;
    const t = setTimeout(() => {
      const next = new URLSearchParams(window.location.search);
      if (q.trim()) next.set(searchKey, q.trim());
      else next.delete(searchKey);
      setParams(next, { replace: true });
    }, 250);
    return () => clearTimeout(t);
  }, [q, urlQ, searchKey, setParams]);

  return { params, update, q, setQ, urlQ };
}
