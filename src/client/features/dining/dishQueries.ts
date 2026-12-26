// 菜品管理（8.1.15，docs/DISHES_V8115.md）的取数。
// 保存都带操作编号：同一个编号、同样的内容重提，服务端返回第一次的结果，不会多建一道、多记一条改价；
// 没收到结果的进「结果待确认」（8.1.16，dishPendingStore.ts）。

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { DishCosts } from '@shared/dish-cost';
import type { DishPriceChange, DishesBoard } from '@shared/dishes';
import type { PriceChangeStoreFilter } from '@shared/frontdesk-v8117';
import { api } from '../../lib/api';
import { announce } from '../../lib/tabSignal';
import { menuKey } from './queries';

export const dishesKey = ['dining', 'dishes'] as const;
const priceChangesKey = (itemId: number | null, store: PriceChangeStoreFilter = 'all') => ['dining', 'dishes', 'price-changes', itemId, store] as const;

/** 全部菜品（搜索与筛选在页面上做，用的是与服务端同一个 filterDishes） */
export const useDishes = () => useQuery({ queryKey: dishesKey, queryFn: () => api.get<DishesBoard>('/api/dining/dishes') });

/** 8.1.41：每道菜有没有成本卡、一份成本（有「看成本」权限才有金额） */
export const useDishCosts = () => useQuery({ queryKey: [...dishesKey, 'costs'] as const, queryFn: () => api.get<DishCosts>('/api/dining/dishes/costs') });

/** 改价记录：给了菜品只看这一道，不给是全部（新的在前）；store 按门店筛（8.1.17 BW-11：hq 全公司的价目、数字是那家店的本店价） */
export const useDishPriceChanges = (itemId: number | null, enabled = true, store: PriceChangeStoreFilter = 'all') =>
  useQuery({
    queryKey: priceChangesKey(itemId, store),
    queryFn: () => {
      const q = new URLSearchParams({ ...(itemId ? { itemId: String(itemId) } : {}), ...(store !== 'all' ? { store: String(store) } : {}) }).toString();
      return api.get<DishPriceChange[]>(`/api/dining/dishes/price-changes${q ? `?${q}` : ''}`);
    },
    enabled,
  });

/**
 * 菜品改了以后：菜品表、改价记录、点单页的菜单一起刷新（上下架、做法、加料、套餐马上到点单页）。
 * 店主 2026-12-13《品牌部菜单需求》：电子菜单「分类与版面」选菜的下拉、工作台的菜单也跟上——这个标签页里的标记过期，
 * 别的标签页（开着电子菜单、工作台的）收到「菜变了」马上再取（tabSignal.ts）。
 * 餐饮设置里档口、出餐位置后面的「N 道菜」也是（那个页签只藏不卸，改完点「← 回到餐饮设置」看到的要是新的）
 */
export function useRefreshDishes() {
  const qc = useQueryClient();
  // 取回来以后才结束（排序、导入以后要等新数据到了再按服务端的先后重排，stableOrder.ts）
  return () => {
    announce('dishes');
    void qc.invalidateQueries({ queryKey: ['admin', 'emenu'] });
    void qc.invalidateQueries({ queryKey: ['studio', 'menu'] });
    void qc.invalidateQueries({ queryKey: ['admin', 'dining'] });
    return Promise.all([qc.invalidateQueries({ queryKey: dishesKey }), qc.invalidateQueries({ queryKey: menuKey })]).then(() => undefined);
  };
}
