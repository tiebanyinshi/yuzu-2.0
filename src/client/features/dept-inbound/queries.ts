import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { DeptInbound, DeptInboundPage, DeptInboundPo } from '@shared/dept-inbound';
import { api } from '../../lib/api';

// 部门入库（docs/DEPT_ASSETS.md 第 6.2 节）。放在 ['dept'] 下面：提交以后跟部门小仓一起刷新

export const URL = '/api/erp/dept-inbounds';

export interface InboundFilter {
  departmentId?: number;
  status?: DeptInbound['status'];
  /** 只看有东西等采购建物料的 */
  missing?: boolean;
}

export const useInbounds = (filter: InboundFilter) =>
  useInfiniteQuery({
    queryKey: ['dept', 'inbounds', 'list', filter],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams();
      if (filter.departmentId) q.set('departmentId', String(filter.departmentId));
      if (filter.status) q.set('status', filter.status);
      if (filter.missing) q.set('missing', '1');
      if (pageParam) q.set('before', String(pageParam));
      return api.get<DeptInboundPage>(`${URL}?${q}`);
    },
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
export const useInbound = (id: number) => useQuery({ queryKey: ['dept', 'inbounds', 'one', id], queryFn: () => api.get<DeptInbound>(`${URL}/${id}`) });
export const useInboundPos = (departmentId: number | null) =>
  useQuery({ queryKey: ['dept', 'inbounds', 'pos', departmentId], queryFn: () => api.get<DeptInboundPo[]>(`${URL}/pos?departmentId=${departmentId}`), enabled: departmentId !== null });
