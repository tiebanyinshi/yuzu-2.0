// 点单时选规格、做法、加料、套餐换菜的几个小函数（8.1.15 菜品管理，docs/DISHES_V8115.md 第 5 节；8.1.17 docs/DISHES_V8117.md 第 2、3 节）。
// 原来这里还有旧版点单页的选做法对话框，8.3.23 随旧版点单删了（店主 2026-12-03 QM9、QM10）；新版点单的做法面板在
// frontline/orderDeskPick.tsx，吧台、房态点单各有自己的，都用这里的几个函数。规矩（分组单选、必选、加价、可换）见 @shared/dishes。

import { tierPrice, type PriceTier } from '@shared/catalog';
import type { MenuDish } from '@shared/dining';
import type { ComboPartOption, DishMethodOption } from '@shared/dishes';

/** 这道菜要不要先弹出来选：多档、有做法、有加料、是有可换的一样的套餐 */
export const needsOptions = (d: MenuDish) => !!(d.prices && d.prices.length > 1) || !!d.methods?.length || !!d.addons?.length || swappableOf(d).length > 0;

/** 套餐里可换的几样（8.1.17 BW7） */
export const swappableOf = (d: MenuDish): ComboPartOption[] => (d.combo ?? []).filter((p) => p.swaps?.length);

/** 一道菜的做法（带分组、加价）；8.1.15 的菜单只有名字时当不分组、不加钱 */
export const methodOptionsOf = (d: MenuDish): DishMethodOption[] => d.methodOptions ?? (d.methods ?? []).map((name) => ({ name, group: '', price: 0 }));

/** 这一档的价（没有这一档、不是多档的菜用菜单上的默认价） */
export const tierPriceOf = (d: MenuDish, tier: PriceTier | undefined) => (tier && d.prices ? (tierPrice(d.prices, tier) ?? d.price) : d.price);
