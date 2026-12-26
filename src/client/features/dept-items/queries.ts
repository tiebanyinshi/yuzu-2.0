import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DepartmentMembers, DeptReturn, DeptReturnPage, DeptReturnSupplierHint, VirtualAssetDetail, VirtualAssetList } from '@shared/dept-items';
import { api } from '../../lib/api';

// 部门自己的东西（docs/DEPT_ITEMS.md）：虚拟资产、部门退库、部门成员

export const ik = {
  assets: ['dept', 'virtual'] as const,
  returns: ['dept', 'returns'] as const,
};

export const useVirtualAssets = (deptId: number | null, status: 'stopped' | null) =>
  useQuery({
    enabled: !!deptId,
    queryKey: [...ik.assets, 'list', deptId, status],
    queryFn: () => api.get<VirtualAssetList>(`/api/erp/virtual-assets?departmentId=${deptId}${status ? `&status=${status}` : ''}`),
  });
export const useVirtualAsset = (id: number) => useQuery({ queryKey: [...ik.assets, 'one', id], queryFn: () => api.get<VirtualAssetDetail>(`/api/erp/virtual-assets/${id}`) });

/** 退库申请：给了部门是这个部门的，没给是全店的（库管） */
export const useDeptReturns = (filter: { departmentId?: number; status?: DeptReturn['status'] }) =>
  useInfiniteQuery({
    queryKey: [...ik.returns, 'list', filter],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams();
      if (filter.departmentId) q.set('departmentId', String(filter.departmentId));
      if (filter.status) q.set('status', filter.status);
      if (pageParam) q.set('before', String(pageParam));
      return api.get<DeptReturnPage>(`/api/erp/dept-returns?${q}`);
    },
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
export const useDeptReturn = (id: number) => useQuery({ queryKey: [...ik.returns, 'one', id], queryFn: () => api.get<DeptReturn>(`/api/erp/dept-returns/${id}`) });
export const useSupplierHints = (id: number, enabled: boolean) =>
  useQuery({ queryKey: [...ik.returns, 'hints', id], queryFn: () => api.get<DeptReturnSupplierHint[]>(`/api/erp/dept-returns/${id}/supplier-hints`), enabled });

export const useDepartmentMembers = (id: number) => useQuery({ queryKey: ['inv', 'department-members', id], queryFn: () => api.get<DepartmentMembers>(`/api/inventory/departments/${id}/members`) });

/** 退库收下以后两边的结存都变：部门小仓与库存一起刷新 */
export function useInvalidateDeptItems() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['dept'] }), qc.invalidateQueries({ queryKey: ['inv'] })]);
}
