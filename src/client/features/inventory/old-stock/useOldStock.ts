import { useQuery } from '@tanstack/react-query';
import type { OldStockContext } from '@shared/old-stock';
import { api } from '../../../lib/api';

export const OLD_STOCK_API = '/api/inventory/old-stock';
/** 开没开、以前录过哪些。放在库存这一组查询里，库存一变跟着重取 */
export const useOldStockContext = (enabled = true) => useQuery({ queryKey: ['inv', 'old-stock'], queryFn: () => api.get<OldStockContext>(OLD_STOCK_API), enabled });
