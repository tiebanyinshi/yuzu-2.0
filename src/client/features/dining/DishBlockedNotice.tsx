// 点单点不了时的提示（菜品 SKU 表第 3.1 节，docs/DISH_SKU_MATRIX.md）：不在这个出餐位置、不在出餐时间的，原因下面带「去菜品管理改」，
// 直接到那道菜。放在页面里的提示上，不放弹出来的提示条（那个点不到、几秒就收，components/Toast）。
// 沽清在沽清页改、下架与岗位权限不是菜品表这几列的事，只写原因。
// 点单页、房态的单子记得住（跳走再回来还在），用同一个标签页；吧台的菜篮只在内存里，给 newTab。

import type { MenuDish } from '@shared/dining';
import { windowsText } from '@shared/dining-v8139';
import { DishManageLink, useDishManageAllowed } from '../../components/DishManageLink';
import { Notice } from '../../components/ui';
import type { OpState } from '../frontdesk/pending';

/** 在菜品管理里改得了的几种拒绝：出餐位置没勾、不在出餐时间、「其他包房」没勾（登记在 @shared/error-codes） */
const BLOCKED: ReadonlySet<string> = new Set(['DISH_NOT_IN_ZONE', 'DISH_NOT_ON_SALE', 'ROOM_ORDER_CATEGORY']);
/** 一次拒了好几道的，最多列几个链接（原因里已经写全了菜名） */
const MAX_LINKS = 3;

/** 拒绝里带的是哪几道（itemIds 与 items 一一对应；DISH_NOT_ON_SALE 只带一道 itemId）；没带编号的（升级前的服务端）为空 */
function blockedDishes(s: OpState): { id: number; name: string }[] {
  if (s.phase !== 'error' || !s.code || !BLOCKED.has(s.code)) return [];
  const { itemIds, itemId, items } = s.details ?? {};
  const names: unknown[] = Array.isArray(items) ? items : [];
  return (Array.isArray(itemIds) ? itemIds : [itemId]).flatMap((id: unknown, i) => {
    const name = names[i];
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? [{ id, name: typeof name === 'string' ? name : '' }] : [];
  });
}

/** 这一单被拒的原因；出餐位置、出餐时间不对的带跳转（没有权限的只写一次「在菜品管理改」） */
export function DishBlockedNotice({ state, from, newTab }: { state: OpState; from: string; newTab?: boolean }) {
  const allowed = useDishManageAllowed();
  if (state.phase !== 'error') return null;
  const dishes = blockedDishes(state);
  return (
    <Notice
      tone="error"
      title={state.message}
      className="mt-2"
      action={
        dishes.length > 0 &&
        dishes
          .slice(0, allowed ? MAX_LINKS : 1)
          .map((d) => <DishManageLink key={d.id} from={from} dish={d.id} newTab={newTab} label={dishes.length > 1 && d.name ? `去菜品管理改「${d.name}」` : undefined} />)
      }
    />
  );
}

/** 搜到的这道菜现在不在出餐时间：写几点到几点供应，带跳转（在卖的、沽清的不写） */
export function OffSaleHint({ dish, from, newTab }: { dish: Pick<MenuDish, 'id' | 'name' | 'offSale' | 'saleWindows'> | null | undefined; from: string; newTab?: boolean }) {
  if (!dish?.offSale) return null;
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-2 px-1 text-[12.5px] text-ink-3" data-testid="dish-off-sale-hint">
      「{dish.name}」现在不在出餐时间{dish.saleWindows?.length ? `（${windowsText(dish.saleWindows)} 供应）` : ''}
      <DishManageLink from={from} dish={dish.id} newTab={newTab} />
    </p>
  );
}
