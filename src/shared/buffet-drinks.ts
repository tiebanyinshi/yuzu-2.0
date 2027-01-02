// 自助桌的一单拆成两份（店主 2027-01-02「方案一」，docs/EMENU_BUFFET_DRINKS.md 第 3 节）：
//   · 自助菜品：记在这张桌这次开台的账单上，折成 0；
//   · 另收费的酒水：照原价记在客人手牌的账单上。
// 平板的未下单与确认框、点单页底部的两行数、门店系统入账用的是这同一个拆法：页面写的就是入账的数（可靠性清单 R36）。
// 哪道菜另收费只看 isBuffetExtraChargeSlot（dining.ts）：页面用菜单里带的 extraCharge，门店系统按菜现在的点单分类现算。

/** 拆之前的一行：加料用 addonOf 指着它的主菜（在原单里的下标） */
export interface SplitLine {
  itemId: number;
  quantity: number;
  addonOf?: number | undefined;
}

export interface SplitPart<L> {
  /** 这一份的行，次序照原单；加料的 addonOf 已经换成主菜在这一份里的下标 */
  lines: L[];
  /** 每一行在原单里的下标 */
  from: number[];
}

export interface BuffetSplit<L> {
  /** 自助菜品 */
  free: SplitPart<L>;
  /** 另收费的酒水 */
  paid: SplitPart<L>;
  /** 配在自助菜品上、自己却是酒水的加料（原单里的下标）：跟着主菜会变成 0，不许这样配（MX10） */
  drinkAddons: number[];
}

/** 按主菜拆：主菜是酒水的连同它的加料都另收费，别的连同加料都是自助菜品 */
export function splitBuffetLines<L extends SplitLine>(lines: readonly L[], isExtra: (itemId: number) => boolean): BuffetSplit<L> {
  const free: SplitPart<L> = { lines: [], from: [] };
  const paid: SplitPart<L> = { lines: [], from: [] };
  const drinkAddons: number[] = [];
  lines.forEach((l, i) => {
    const main = l.addonOf === undefined ? l : lines[l.addonOf];
    const extra = main !== undefined && isExtra(main.itemId);
    if (l.addonOf !== undefined && !extra && isExtra(l.itemId)) drinkAddons.push(i);
    const to = extra ? paid : free;
    to.lines.push(l.addonOf === undefined ? l : { ...l, addonOf: to.from.indexOf(l.addonOf) });
    to.from.push(i);
  });
  return { free, paid, drinkAddons };
}

/** 确认框、未下单、下好了那一屏写的几个数 */
export interface BuffetTotals {
  /** 自助菜品几份（加料跟着主菜，不另算份数） */
  freeQuantity: number;
  /** 另收费的酒水几份 */
  paidQuantity: number;
  /** 另收费的合计（分），含配在酒水上的加料：下单时的 expectedPaid */
  paidTotal: number;
  /** 全部照价的合计（分）：下单时的 expectedTotal */
  listTotal: number;
}

export function buffetTotals(lines: readonly (SplitLine & { amount: number })[], isExtra: (itemId: number) => boolean): BuffetTotals {
  const { free, paid } = splitBuffetLines(lines, isExtra);
  const count = (part: SplitPart<SplitLine>) => part.lines.reduce((n, l) => n + (l.addonOf === undefined ? l.quantity : 0), 0);
  const paidTotal = paid.lines.reduce((n, l) => n + l.amount, 0);
  return { freeQuantity: count(free), paidQuantity: count(paid), paidTotal, listTotal: free.lines.reduce((n, l) => n + l.amount, 0) + paidTotal };
}
