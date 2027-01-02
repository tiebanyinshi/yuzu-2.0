import type { QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * 写接口回来的新看板放进页面缓存。先取消还在路上的那次取数：在动作之前发出、之后才回来的那一份是旧的，
 * 会把屏上盖回动作之前，接着按的那一下就照旧样子发、被拒绝，或者做成别的事（内测复盘，2027-01-01）。
 * 放进去以后紧接着就重取同一份的（refetch、invalidateQueries 自己会取消在路上的那次）不用它。
 * npm run check:code 第 16 条：工位页里直接写 setQueryData 又不重取的会拦
 */
export async function putFresh<T>(qc: QueryClient, key: QueryKey, to: T | ((old: T | undefined) => T | undefined)): Promise<void> {
  await qc.cancelQueries({ queryKey: key, exact: true });
  qc.setQueryData<T>(key, to);
}
