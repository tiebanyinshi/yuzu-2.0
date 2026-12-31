// 点单页的临时项目（F6，docs/FRONTLINE_ORDER_API.md 第 4 项）：菜单上没有的，敲「名称 价格」加进这一单，挂到手牌或桌台、照常进厨房。
// 前后端共用：上限、敲的字怎么认。要「手动输入消费金额」权限（consume.customAmount，与前台「加项目」的手动项目同一项）。

import { toHalfWidth } from './halfwidth';
import { formatYuan, parseYuan } from './money';

/** 一单最多几样临时项目（与前台「加项目」的手动项目一样） */
export const MAX_CUSTOM_DISHES = 10;
/** 名称最多几个字（与前台「加项目」的手动项目一样） */
export const MAX_CUSTOM_DISH_NAME = 32;
/** 点单页临时项目的单价上限（分）：¥999；更贵的到收银台「下单」里手动输入 */
export const MAX_CUSTOM_DISH_PRICE = 99_900;
/** 份数最多两位数 */
const MAX_CUSTOM_DISH_QUANTITY = 99;

export interface CustomDish {
  name: string;
  /** 单价（分） */
  price: number;
  quantity: number;
}

/** 「加一份米饭 3」「加一份米饭 3 x2」：最后一段是单价，份数写成 x2（×2、*2）。认不出的给一句能照着改的话 */
export function parseCustomDish(text: string): CustomDish | { error: string } {
  const typed = toHalfWidth(text).trim().replace(/\s+/g, ' ');
  const m = /^(.+?) ¥?(\d+(?:\.\d+)?)元?(?: ?[x×*] ?(\d+)份?)?$/i.exec(typed);
  if (!m) return { error: '先写名称，空一格再写单价，例如「加一份米饭 3」；两份写「加一份米饭 3 x2」' };
  const name = m[1]!.trim();
  // 「加一份米饭 3 2」：分不清哪个是单价、哪个是份数，不猜
  if (/(^| )¥?\d+(\.\d+)?元?$/.test(name)) return { error: `「${name} ${m[2]}」有两个数字，分不清哪个是价钱：份数请写成 x2，例如「加一份米饭 3 x2」` };
  if (name.length > MAX_CUSTOM_DISH_NAME) return { error: `名称最多 ${MAX_CUSTOM_DISH_NAME} 个字` };
  const price = parseYuan(m[2]!);
  if (!price) return { error: '单价要大于 0，最多两位小数' };
  if (price > MAX_CUSTOM_DISH_PRICE) return { error: `单价最多 ${formatYuan(MAX_CUSTOM_DISH_PRICE)}；更贵的请到收银台「下单」里手动输入` };
  const quantity = m[3] === undefined ? 1 : Number(m[3]);
  if (quantity < 1 || quantity > MAX_CUSTOM_DISH_QUANTITY) return { error: `份数是 1 到 ${MAX_CUSTOM_DISH_QUANTITY}` };
  return { name, price, quantity };
}
