// 平板「未下单」的几行怎么排（从 EmenuPage 抽出来，8.1.17 BW9 起多了做法与加料）：
//   · 主菜一行：价 = 规格的价 + 选的做法的加价（价格以门店系统为准，对不上门店系统会拒绝、重新确认），菜名下面写选的做法；
//   · 加料一行：挂在主菜那一行上，价、能不能点照主菜那个规格带的加料，菜名下面写「配 主菜」；主菜不在了、加料不再配它了的当已不在菜单上；
//   · 同一道菜同一个规格同样的做法合成一行，做法不同的另起一行；加料各一行、按主菜分开；
//   · 套餐换菜（8.1.17 BW7）：差价按份加在套餐那一行的价上，菜名下面写「可乐换橙汁 +¥3」；换法不同的另起一行；
//   · 自助桌（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md）：酒水那几行标「另收费」，两行数照 @shared/buffet-drinks 拆（门店系统入账用的是同一个）。

import { buffetTotals, type BuffetTotals } from '@shared/buffet-drinks';
import { methodsExtra, methodText, pickedMethods, swapText, type DishSwapChoice } from '@shared/dishes';
import { EMENU_MAX_DISH_NOTE, type EmenuBlock, type EmenuDishView, type EmenuOrderLineInput, type EmenuSpecView } from '@shared/emenu';
import { blockLabel, dishNames, dishTagline, specLabel, type Lang, type Messages } from './i18n';
import type { PickedOptions } from './options';
import type { CartRow } from './overlays';
import { cartKey, type CartLine } from './store';

/** 「未下单」一行要知道的：哪道菜、哪个规格、现在能不能点（收起来的分类里的菜只给菜名与规格） */
export interface CartHit {
  dish: Pick<EmenuDishView, 'name' | 'nameEn' | 'tagline' | 'taglineEn'>;
  spec: Pick<EmenuSpecView, 'label' | 'labelEn' | 'price' | 'state' | 'remaining' | 'options' | 'opensAt' | 'extraCharge'>;
  open: boolean;
}

/** 这张桌的规矩：自助桌的酒水要标「另收费」；没带手牌的（断网点餐）点不了酒水，记不到手牌上（MX15） */
export interface CartTable {
  buffet: boolean;
  drinksOff: boolean;
  /** 刚被门店系统拒绝的那几样（landing.ts 的 refusedItems）：自己没写原因的那一行标出来，不拦着再下 */
  refused?: readonly number[];
}
const PAID_TABLE: CartTable = { buffet: false, drinksOff: false };

export function cartRows(cart: CartLine[], hitOf: (itemId: number) => CartHit | undefined, lang: Lang, m: Messages, table: CartTable = PAID_TABLE): CartRow[] {
  const mark = (l: CartLine) => (table.refused?.includes(l.itemId) ? { refused: m.refusedRow } : {});
  return cart.map((l) => {
    const key = cartKey(l);
    const gone: CartRow = { ...l, key, names: { main: m.goneDish, sub: '', mainEn: lang === 'en' }, tagline: { text: '', en: false }, label: '', price: 0, problem: m.goneProblem };
    const why = (block: EmenuBlock) => m.blockedProblem(blockLabel(block, lang).main);
    if (l.addonOf) {
      const main = cart.find((x) => cartKey(x) === l.addonOf);
      const mainHit = main ? hitOf(main.itemId) : undefined;
      const addon = mainHit?.spec.options?.addons.find((a) => a.itemId === l.itemId);
      if (!main || !mainHit || !addon) return gone;
      const paid = table.buffet && !!mainHit.spec.extraCharge;
      const problem =
        // 自助菜品配着酒水（MX10）：跟着主菜会变成 ¥0，门店系统不收
        table.buffet && !paid && addon.extraCharge
          ? m.blockedProblem(m.drinkSeparate)
          : addon.state !== 'ok'
            ? why(addon.state === 'sold_out' ? 'sold_out' : addon.state === 'unavailable' ? 'unavailable' : 'off')
            : addon.remaining !== null && l.quantity > addon.remaining
              ? m.leftProblem(addon.remaining)
              : null;
      return {
        ...l,
        key,
        names: { main: addon.name, sub: '', mainEn: false },
        tagline: { text: '', en: false },
        label: '',
        price: addon.price,
        problem,
        ...(paid ? { paid } : {}),
        ...mark(l),
        detail: m.addonOfLine(dishNames(mainHit.dish, lang).main),
      };
    }
    const hit = hitOf(l.itemId);
    if (!hit) return gone;
    const { dish, spec, open } = hit;
    const paid = table.buffet && !!spec.extraCharge;
    const problem =
      paid && table.drinksOff
        ? m.blockedProblem(m.offlineDrinks)
        : spec.state === 'off'
          ? why('off')
          : spec.state === 'unavailable'
            ? why('unavailable')
            : spec.state === 'closed'
              ? m.blockedProblem(blockLabel('closed', lang, { specs: [spec] }).main)
              : !open
                ? why('closed')
                : spec.state === 'sold_out'
                  ? why('sold_out')
                  : spec.remaining !== null && l.quantity > spec.remaining
                    ? m.leftProblem(spec.remaining)
                    : null;
    const chosen = spec.options && l.methods?.length ? pickedMethods(spec.options.methods, l.methods) : [];
    const swaps = swapsOf(spec, l.swaps);
    const dishNote = l.note?.trim() ?? '';
    const texts = [...chosen.map(methodText), ...swaps.texts, ...(dishNote ? [dishNote] : [])];
    return {
      ...l,
      key,
      names: dishNames(dish, lang),
      tagline: dishTagline(dish, lang),
      label: specLabel(spec, lang),
      price: spec.price + (spec.options ? methodsExtra(spec.options.methods, l.methods ?? []) : 0) + swaps.extra,
      problem: problem ?? (swaps.block === 'gone' ? m.goneProblem : swaps.block ? why(swaps.block) : null),
      ...(paid ? { paid } : {}),
      ...mark(l),
      ...(texts.length ? { detail: texts.join(lang === 'en' ? ', ' : '，') } : {}),
    };
  });
}

/** 套餐换菜（8.1.17 BW7）：差价、写法；换成的（或没换的原来那一样）现在点不了的给出原因 */
function swapsOf(spec: Pick<EmenuSpecView, 'options'>, chosen: readonly DishSwapChoice[] | undefined) {
  let extra = 0;
  const texts: string[] = [];
  let block: EmenuBlock | 'gone' | null = null;
  for (const s of chosen ?? []) {
    const part = spec.options?.swaps?.find((p) => p.itemId === s.from);
    const to = part?.choices.find((c) => c.itemId === s.to);
    if (!part || !to) {
      block = 'gone';
      continue;
    }
    if (to.state !== 'ok') block ??= to.state;
    extra += to.priceDiff;
    texts.push(swapText(part.name, to.name, to.priceDiff));
  }
  // 没换的、原来那一样今天不够了
  if (spec.options?.swaps?.some((p) => p.state === 'sold_out' && !chosen?.some((s) => s.from === p.itemId))) block ??= 'sold_out';
  return { extra, texts, block };
}

/** 加料挂在哪一行主菜上（原单里的下标，主菜在前） */
const mainIndex = (cart: readonly CartLine[], l: CartLine) => cart.findIndex((x) => cartKey(x) === l.addonOf);

/** 未下单、确认框里的几个数：自助桌两行（自助几份、另收费多少），收费区只用 listTotal。下单时交给门店系统核对的就是它们 */
export function cartTotals(rows: readonly CartRow[], isExtra: (itemId: number) => boolean): BuffetTotals {
  return buffetTotals(
    rows.map((r) => ({ itemId: r.itemId, quantity: r.quantity, amount: r.price * r.quantity, ...(r.addonOf ? { addonOf: mainIndex(rows, r) } : {}) })),
    isExtra,
  );
}

/** 交给门店系统的明细（8.1.17：做法、加料挂在哪一行主菜上、换菜；没有的不带） */
export const orderLines = (cart: readonly CartLine[]): EmenuOrderLineInput[] =>
  cart.map((l) => ({
    itemId: l.itemId,
    quantity: l.quantity,
    ...(l.methods?.length ? { methods: l.methods } : {}),
    ...(l.addonOf ? { addonOf: mainIndex(cart, l) } : {}),
    ...(l.swaps?.length ? { swaps: l.swaps } : {}),
    ...(l.note?.trim() ? { note: l.note.trim() } : {}),
  }));

/** 未下单里主菜那一行的标识：规格 + 做法（+ 换菜 + 单品备注）；完全相同的合成一行，备注或做法不同的另起一行 */
export const lineKeyOf = (itemId: number, opts: { methods?: readonly string[]; swaps?: readonly DishSwapChoice[]; note?: string } = {}): string => {
  const m = opts.methods?.length ? [...opts.methods].sort().join(',') : '';
  const s = opts.swaps?.length
    ? [...opts.swaps]
        .map((w) => `${w.from}>${w.to}`)
        .sort()
        .join(',')
    : '';
  const n = opts.note?.trim() ?? '';
  if (!m && !s && !n) return String(itemId);
  return `${itemId}:${m}${s ? `~${s}` : ''}${n ? `#${n}` : ''}`;
};

/** 未下单里主菜那一行的标识：规格 + 做法（+ 换菜）；同样的合成一行 */
const mainKeyOf = (itemId: number, picked: PickedOptions) =>
  `${itemId}:${[...picked.methods].sort().join(',')}${
    picked.swaps.length
      ? `~${picked.swaps
          .map((w) => `${w.from}>${w.to}`)
          .sort()
          .join(',')}`
      : ''
  }`;

/** 给未下单里的某一道主菜设置单品备注（空串清掉）；改后若与另一行完全相同自动合并份数，挂在它上面的加料跟着改归属 */
export function withLineNote(cart: CartLine[], key: string, rawNote: string): CartLine[] {
  const target = cart.find((l) => cartKey(l) === key);
  if (!target || target.addonOf) return cart;
  const note = rawNote.trim().slice(0, EMENU_MAX_DISH_NOTE);
  const nextKey = lineKeyOf(target.itemId, { methods: target.methods, swaps: target.swaps, note });
  if (nextKey === key) {
    return cart.map((l) => {
      if (cartKey(l) !== key) return l;
      if (note) return { ...l, note };
      const { note: _removed, ...rest } = l;
      return rest;
    });
  }
  const hasSame = cart.some((l) => cartKey(l) === nextKey && !l.addonOf);
  const merged: CartLine[] = [];
  const movedAddons: CartLine[] = [];
  for (const l of cart) {
    const curKey = cartKey(l);
    if (curKey === key) {
      if (hasSame) continue;
      const { key: _oldKey, note: _oldNote, ...rest } = l;
      merged.push({
        ...rest,
        ...(nextKey === String(l.itemId) ? {} : { key: nextKey }),
        ...(note ? { note } : {}),
      });
      continue;
    }
    if (hasSame && curKey === nextKey && !l.addonOf) {
      merged.push({ ...l, quantity: Math.min(99, l.quantity + target.quantity) });
      continue;
    }
    if (l.addonOf === key) {
      movedAddons.push({ ...l, key: `${l.itemId}@${nextKey}`, addonOf: nextKey });
      continue;
    }
    merged.push(l);
  }
  // 加料必须排在主菜后面（服务端 dish-lines.ts 要求 addonOf < 当前行下标）
  for (const addon of movedAddons) {
    const existing = merged.find((x) => cartKey(x) === addon.key);
    if (existing) existing.quantity = Math.min(99, existing.quantity + addon.quantity);
    else merged.push(addon);
  }
  return merged;
}

/** 选好做法、加料以后的「未下单」：主菜一份（同样的做法合进已有的那一行），加料按选的份数各一行、挂在主菜上 */
export function withOptionLines(cart: CartLine[], dishId: number, itemId: number, picked: PickedOptions): CartLine[] {
  const mainKey = mainKeyOf(itemId, picked);
  const bump = (list: CartLine[], key: string, by: number, line: CartLine) =>
    list.some((l) => cartKey(l) === key) ? list.map((l) => (cartKey(l) === key ? { ...l, quantity: Math.min(99, l.quantity + by) } : l)) : [...list, line];
  let next = bump(cart, mainKey, 1, {
    key: mainKey,
    itemId,
    dishId,
    quantity: 1,
    ...(picked.methods.length ? { methods: picked.methods } : {}),
    ...(picked.swaps.length ? { swaps: picked.swaps } : {}),
  });
  for (const a of picked.addons) {
    const key = `${a.itemId}@${mainKey}`;
    next = bump(next, key, a.quantity, { key, itemId: a.itemId, dishId, quantity: a.quantity, addonOf: mainKey });
  }
  return next;
}

/** 选好做法以后要新开几行（核对一单最多几行） */
export const optionLineKeys = (itemId: number, picked: PickedOptions): string[] => {
  const mainKey = mainKeyOf(itemId, picked);
  return [mainKey, ...picked.addons.map((a) => `${a.itemId}@${mainKey}`)];
};
