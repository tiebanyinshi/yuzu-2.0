// 点单时选做法、加料、套餐换菜的几个小函数（8.1.15 菜品管理，docs/DISHES_V8115.md 第 5 节；8.1.17 docs/DISHES_V8117.md 第 2、3 节）。
// 原来这里还有旧版点单页的选做法对话框，8.3.24 随旧版点单删了（店主 2026-12-03 QM9、QM10）；新版点单的做法面板在
// frontline/orderDeskPick.tsx，吧台、房态点单各有自己的，都用这里的几个函数。规矩（分组单选、必选、加价、可换）见 @shared/dishes。

import type { MenuDish } from '@shared/dining';
import { hasSelectableMethods, singleRequiredMethods, type ComboPartOption, type DishMethodOption } from '@shared/dishes';

/**
 * 这道菜要不要先弹出来选：有需要挑选的做法（多选项必选组 / 可选组 / 不分组标签）、加料或可换套餐才弹；
 * 若只有单选项必选组（例如奶茶温度只设了「热」且未设糖度），则自动带上固定选项入篮，不再多弹一次。
 */
export const needsOptions = (d: MenuDish) => hasSelectableMethods(methodOptionsOf(d), d.methodGroups ?? []) || !!d.addons?.length || swappableOf(d).length > 0;

/** 无需弹窗时自动带上的单选项必选做法（如 ['热']） */
export const autoMethodsOf = (d: MenuDish): string[] => singleRequiredMethods(methodOptionsOf(d), d.methodGroups ?? []).map((m) => m.name);

/** 套餐里可换的几样（8.1.17 BW7） */
export const swappableOf = (d: MenuDish): ComboPartOption[] => (d.combo ?? []).filter((p) => p.swaps?.length);

/** 一道菜的做法（带分组、加价）；8.1.15 的菜单只有名字时当不分组、不加钱 */
export const methodOptionsOf = (d: MenuDish): DishMethodOption[] => d.methodOptions ?? (d.methods ?? []).map((name) => ({ name, group: '', price: 0 }));

/** 选规格面板打开时默认落焦到第一个真正需要选择的组（跳过只有 1 项的必选固定组） */
export const firstSelectableStep = (steps: readonly { kind: string; required: boolean; opts: readonly unknown[] }[]): number => {
  const idx = steps.findIndex((st) => !(st.kind === 'group' && st.required && st.opts.length <= 1));
  return idx >= 0 ? idx : 0;
};
