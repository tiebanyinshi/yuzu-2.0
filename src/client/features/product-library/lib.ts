// 商品库页面共用的：接口地址、取数、几样小算法（docs/PRODUCT_LIBRARY.md）。

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { categoryPath, type LibraryCategory, type LibraryProduct, type ProductLibrary } from '@shared/product-library';
import { api, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { invalidateDomain } from '../../lib/queryDomains';

export const LIBRARY_API = '/api/admin/product-library';
export const libraryKey = ['admin', 'product-library'] as const;
export const changesKey = ['admin', 'product-library', 'changes'] as const;

export const useLibrary = () => useQuery({ queryKey: libraryKey, queryFn: () => api.get<ProductLibrary>(LIBRARY_API) });

/** 改了类目、归了类以后：清单与改动记录重新取，收银目录、菜品图文上写着的编码也跟着 */
export function useLibraryRefresh() {
  const qc = useQueryClient();
  return () => invalidateDomain(qc, 'library');
}

/**
 * 写请求没收到明确结果（超时、断网、服务器出错）：那一次可能已经生效。调用方这时重新读清单，让人先核对；
 * 归类、改类目、改备注都带着版本号，已经生效的再提一次会被挡住，不会做两遍（没发出去的不算）。
 */
export const maybeApplied = (e: unknown): boolean => !isRejected(e) && !(e instanceof UncertainError && e.reason === 'offline');
export const writeErrorText = (e: unknown): string =>
  e instanceof UncertainError && (e.reason === 'timeout' || e.reason === 'network') ? `${e.message}，这一次可能已经生效：清单已重新读取，请先核对再决定要不要重做` : errorMessage(e);

export type ProductState = 'pending' | 'active' | 'inactive' | 'gone';
export const productState = (p: LibraryProduct): ProductState => (p.gone ? 'gone' : p.skuCode === null ? 'pending' : p.active ? 'active' : 'inactive');
export const STATE_LABELS: Record<ProductState, string> = { pending: '待建档', active: '在用', inactive: '停用', gone: '档案已删' };
export const STATE_TONES = { pending: 'ember', active: 'pine', inactive: 'neutral', gone: 'clay' } as const;

/** 能放商品的类目（在用的二级、三级），带全名，按类目的顺序 */
export function fileTargets(categories: readonly LibraryCategory[]): { id: number; code: string; prefix: string; path: string }[] {
  return categories.filter((c) => c.active && c.level >= 2).map((c) => ({ id: c.id, code: c.code, prefix: c.prefix, path: categoryPath(categories, c.id) }));
}

/** 每个类目（含下面各级）有多少样商品 */
export function countByCategory(categories: readonly LibraryCategory[], products: readonly LibraryProduct[]): Map<number, number> {
  const parent = new Map(categories.map((c) => [c.id, c.parentId]));
  const counts = new Map<number, number>();
  for (const p of products) {
    for (let id = p.categoryId; id !== null && id !== undefined; id = parent.get(id) ?? null) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
