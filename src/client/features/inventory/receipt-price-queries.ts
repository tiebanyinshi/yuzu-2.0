import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { PendingPriceDoc, ReceiptPriceHint } from '@shared/receipt-price';
import { api } from '../../lib/api';

// 入库价格（docs/DEPT_ASSETS.md 第 6 节）。放在 ['inv'] 下面：单据一变跟着刷新

/** 等采购确认的价格差，按收货单分组 */
export const usePendingPriceDocs = (enabled = true) => useQuery({ queryKey: ['inv', 'price-diffs'], queryFn: () => api.get<PendingPriceDoc[]>('/api/inventory/price-diffs'), enabled });

/** 照票据填价时参考的：上一次进价与参考价 */
export function useReceiptPriceHints(materialIds: number[]): Map<number, ReceiptPriceHint> {
  const key = [...new Set(materialIds)].sort((a, b) => a - b).join(',');
  const q = useQuery({
    queryKey: ['inv', 'receipt-price-hints', key],
    queryFn: () => api.get<ReceiptPriceHint[]>(`/api/inventory/receipt-price-hints?ids=${key}`),
    enabled: key !== '',
    placeholderData: keepPreviousData,
  });
  return useMemo(() => new Map((q.data ?? []).map((h) => [h.materialId, h])), [q.data]);
}
