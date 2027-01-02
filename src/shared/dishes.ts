// 菜品管理（8.1.15，店主 2026-11-19《浴族系统需求汇总》餐饮第 4 条，docs/DISHES_V8115.md）。前后端共用。
//
// 菜品就是现有的餐饮价目项目（挂了出品档口、不需要技师的那些），不另建「菜品表」。这里在它上面补三样与一份记录：
//   · 做法：这道菜可选的做法，不加钱；点单时选了写进出品单的口味备注（「微辣，去冰」）；
//   · 加料：这道菜可以加的料，是另外的价目项目；点单时另起一行、备注写「配 某菜」，各算各的钱；
//   · 套餐：一个价目项目带「含哪几样」；下单时一行（按套餐自己的价格），出品单上列出含的几样；
//   · 改价记录：改前、改后、谁、几点、原因，只追加；以前的订单照下单时的价（明细上本来就留着当时的单价）。
// 没写细的地方按默认做（docs/PENDING_DECISIONS.md「块 C：菜品管理」CP1–CP12，待确认）。

import type { PriceMode } from './dish-price-mode';
import { PRICE_TIER_LABELS, PRICE_TIERS, type PriceTier, type TierPrice } from './catalog';
import type { DishStationWindow, DishWindow } from './dining-v8139';
import type { DishPrintStation } from './dish-print-stations';
import type { BarHours, SalePeriod } from './menu-rules';
import type { MealPeriodKey } from './dining-meals';
import { DINING_OUTLET_LABELS, MAX_DISH_NOTE, type DiningOutlet } from './dining';
import { formatYuan } from './money';
import type { Permission } from './permissions';
import type { RoomSet } from './room-sets';

// ───────────────────────── 上限 ─────────────────────────

/** 一道菜最多 24 种做法（8.1.15 是 12 种，8.1.17 做法能分组以后放宽），每种最多 8 个字（CP2） */
export const MAX_DISH_METHODS = 24;
export const MAX_DISH_METHOD_LENGTH = 8;
/** 一道菜最多 12 种加料；一个套餐最多含 12 样 */
export const MAX_DISH_ADDONS = 12;
export const MAX_COMBO_ITEMS = 12;
export const MAX_COMBO_ITEM_QUANTITY = 99;
export const MAX_PRICE_REASON = 100;
export const MAX_DISH_NAME = 32;
export const MAX_DISH_CATEGORY = 16;
/** 饮品/菜品基础规格与容量（如 550ml、330ml/瓶；店主 2027-01-02，迁移 1207） */
export const MAX_DISH_SPEC = 24;

// ───────────────────────── 权限 ─────────────────────────

/** 维护权限按出品口分三项（CP7）：没有某个出品口权限的看得到、改不了 */
export const DISH_OUTLET_PERMISSIONS = { restaurant: 'dish.restaurant', water: 'dish.water', fruit: 'dish.fruit' } as const satisfies Record<DiningOutlet, Permission>;
/** 改价是单独一项：定价（新建）、改价都要它，并且要有这道菜所在出品口的维护权限（CP6） */
export const DISH_PRICE_PERMISSION = 'dish.price' as const satisfies Permission;
/** 有其中任一项就看得到「菜品管理」 */
export const DISH_PERMISSIONS: readonly Permission[] = [...Object.values(DISH_OUTLET_PERMISSIONS), DISH_PRICE_PERMISSION];

// ───────────────────────── 点单：做法、加料、套餐 ─────────────────────────

/** 出品单上的套餐内容：下单当时含哪几样（每份套餐的份数）；换过的（8.1.17）记原来是哪一样 */
export interface DishPart {
  name: string;
  quantity: number;
  from?: string;
}

/** 套餐可以换成的一样（8.1.17 BW7）：每份套餐补多少差价（0 为同价）；available 为现在能不能点（在售、档口启用） */
export interface ComboSwapOption {
  itemId: number;
  name: string;
  priceDiff: number;
  available: boolean;
}

/** 点单页、平板菜单里套餐的一样（8.1.17）：可换的带上能换成的几样 */
export interface ComboPartOption extends DishPart {
  itemId: number;
  swaps?: ComboSwapOption[];
}

/** 点单时选的换菜：套餐里的哪一样（价目项目）换成哪一样 */
export interface DishSwapChoice {
  from: number;
  to: number;
}

/** 一个套餐最多几样可换；一样最多能换成几样；差价最多 ¥999 */
export const MAX_COMBO_SWAPS = 8;
export const MAX_COMBO_SWAP_DIFF = 99_900;

/** 换菜写在出品单、账单上的样子：「可乐换橙汁 +¥3」「可乐换雪碧」 */
export const swapText = (fromName: string, toName: string, priceDiff: number): string => `${fromName}换${toName}${priceDiff > 0 ? ` ${plusYuan(priceDiff)}` : ''}`;

/**
 * 点单页选的换菜在这份套餐里是什么样（8.1.17 BW7，与服务端 dish-lines.ts 同样算）：每份补的差价、出品单上的写法、
 * 这一份含的几样（换过的记原来是哪一样）。菜单上已经没有的换法不算（下单时服务端会拒绝）
 */
export function comboChoice(combo: readonly ComboPartOption[], chosen: readonly DishSwapChoice[] = []): { extra: number; texts: string[]; parts: DishPart[] } {
  let extra = 0;
  const texts: string[] = [];
  const parts = combo.map((p): DishPart => {
    const pick = chosen.find((s) => s.from === p.itemId);
    const to = pick && p.swaps?.find((w) => w.itemId === pick.to);
    if (!to) return { name: p.name, quantity: p.quantity };
    extra += to.priceDiff;
    texts.push(swapText(p.name, to.name, to.priceDiff));
    return { name: to.name, quantity: p.quantity, from: p.name };
  });
  return { extra, texts, parts };
}

/** 点单页一道菜的加料：另外的一道菜（在售、能点的才列出来），价格是它自己的默认价 */
export interface DishAddonOption {
  id: number;
  name: string;
  price: number;
}

/** 写在出品单上的样子：「柠檬茶×1、薯条×2」；换过的写「橙汁×1（原 可乐）」 */
export const partsText = (parts: readonly DishPart[]): string => parts.map((p) => `${p.name}×${p.quantity}${p.from ? `（原 ${p.from}）` : ''}`).join('、');

/** 加料那一行的备注：「配 牛肉面」（出品备注最多 40 个字，菜名最多 32 个字，放得下） */
export const addonNote = (dishName: string): string => `配 ${dishName}`.slice(0, MAX_DISH_NOTE);

/** 选的做法与手写的备注拼成出品备注：做法在前、用「，」隔开，手写的接在后面 */
export const composeDishNote = (methods: readonly string[], note: string): string => [...methods, ...(note.trim() ? [note.trim()] : [])].join('，');

/** 拼出来放不放得进出品备注（最多 40 个字）；放不进的不让加进已点 */
export const dishNoteFits = (methods: readonly string[], note: string): boolean => composeDishNote(methods, note).length <= MAX_DISH_NOTE;

// ───────────────────────── 8.1.17：做法分组、加价、必选（BW6，docs/DISHES_V8117.md 第 2 节） ─────────────────────────

/** 一道菜最多分 6 组，组名最多 6 个字；一种做法最多加价 ¥999 */
export const MAX_DISH_METHOD_GROUPS = 6;
export const MAX_DISH_METHOD_GROUP_LENGTH = 6;
export const MAX_DISH_METHOD_PRICE = 99_900;
/** 出品单的口味备注最多 200 字（迁移 196：做法带加价、换菜、平板的整单备注拼在一起；点单页手写的部分照旧 40 字） */
export const MAX_KITCHEN_NOTE = 200;

/** 做法的一组：同一组里只能选一个；必选的组不选一个不能下单 */
export interface DishMethodGroup {
  name: string;
  required: boolean;
}

/** 一种做法：所在的组（'' 为不分组，可以多选）与加价（分，按份加在这一行的单价上；0 为不加钱） */
export interface DishMethodOption {
  name: string;
  group: string;
  price: number;
}

/** 「+¥2」「+¥2.50」 */
export const plusYuan = (cents: number): string => `+¥${cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2)}`;

/** 做法写在出品单、账单上的样子：「微辣」「微辣 +¥2」 */
export const methodText = (m: Pick<DishMethodOption, 'name' | 'price'>): string => (m.price > 0 ? `${m.name} ${plusYuan(m.price)}` : m.name);

/** 选了的做法按这道菜维护时的顺序排好（出品单上的顺序不跟着点的先后变）；不认识的名字不在里面 */
export const pickedMethods = (options: readonly DishMethodOption[], chosen: readonly string[]): DishMethodOption[] => options.filter((o) => chosen.includes(o.name));

/** 选了的做法按份加多少钱 */
export const methodsExtra = (options: readonly DishMethodOption[], chosen: readonly string[]): number => pickedMethods(options, chosen).reduce((s, m) => s + m.price, 0);

/**
 * 只有一个选项的必选做法组（如奶茶温度仅设「热」或「冰沙」）：点单时无需多点一步，自动带上这一项。
 */
export function singleRequiredMethods(options: readonly DishMethodOption[], groups: readonly DishMethodGroup[]): DishMethodOption[] {
  const picked: DishMethodOption[] = [];
  for (const g of groups) {
    if (!g.required) continue;
    const list = options.filter((o) => o.group === g.name);
    if (list.length === 1) picked.push(list[0]!);
  }
  return picked;
}

/**
 * 做法本身是否需要弹出选择面板：有「多选项必选组（≥2 项）」、「可选组（非必选且 ≥1 项）」或「不分组的做法/标签」才需要选；
 * 若全都是单选项必选组（例如奶茶只有「温度=热」、不设糖度与其他标签），则直接带上固定选项入篮，不再多弹一次窗。
 */
export function hasSelectableMethods(options: readonly DishMethodOption[], groups: readonly DishMethodGroup[]): boolean {
  for (const g of groups) {
    const list = options.filter((o) => o.group === g.name);
    if (list.length === 0) continue;
    if (!g.required || list.length > 1) return true;
  }
  return options.some((o) => !o.group || !groups.some((g) => g.name === o.group));
}

/**
 * 单选项必选组的简洁展示提示（菜品表、吧台与点单页菜单卡用）：
 * 温度只有「热/冷/冰/常温」写「仅热 / 仅冷 / 仅冰 / 仅常温」，其余（如「冰沙」「无糖」）原样展示；加价项不简写。
 */
export function fixedMethodBadges(options: readonly DishMethodOption[], groups: readonly DishMethodGroup[]): string[] {
  const out: string[] = [];
  for (const g of groups) {
    if (!g.required) continue;
    const list = options.filter((o) => o.group === g.name);
    if (list.length !== 1) continue;
    const only = list[0]!;
    if (only.price > 0) continue;
    if (g.name === '温度' && ['热', '冷', '冰', '常温'].includes(only.name)) out.push(`仅${only.name}`);
    else out.push(only.name);
  }
  return out;
}

export type MethodChoiceProblem = { code: 'DISH_METHOD_INVALID' | 'DISH_METHOD_GROUP' | 'DISH_METHOD_REQUIRED'; message: string; group?: string };

/**
 * 核对点一道菜时选的做法（点单页、桌台、平板与服务端用同一个）：不认识的做法、重复的、同一组选了两个、必选的组没选。
 * requireAll 为假时不查必选（前台「加项目」、小程序扫码点餐还选不了做法）；没问题返回 null
 */
export function methodChoiceProblem(
  dishName: string,
  options: readonly DishMethodOption[],
  groups: readonly DishMethodGroup[],
  chosen: readonly string[],
  opts: { requireAll: boolean },
): MethodChoiceProblem | null {
  if (new Set(chosen).size !== chosen.length) return { code: 'DISH_METHOD_INVALID', message: `「${dishName}」的做法重复了，请重新选` };
  const unknown = chosen.find((c) => !options.some((o) => o.name === c));
  if (unknown !== undefined) return { code: 'DISH_METHOD_INVALID', message: `「${dishName}」现在没有「${unknown}」这种做法了，请刷新后重新选` };
  for (const g of groups) {
    const picked = options.filter((o) => o.group === g.name && chosen.includes(o.name));
    if (picked.length > 1) return { code: 'DISH_METHOD_GROUP', message: `「${dishName}」的「${g.name}」只能选一个（选了 ${picked.map((p) => p.name).join('、')}）`, group: g.name };
    if (opts.requireAll && g.required && picked.length === 0 && options.some((o) => o.group === g.name)) {
      return { code: 'DISH_METHOD_REQUIRED', message: `「${dishName}」要先选「${g.name}」`, group: g.name };
    }
  }
  return null;
}

/**
 * 点单一行写在出品单（账单上也看得到）上的备注：加料写「配 主菜」，做法（带加价的写「微辣 +¥2」），换菜（「换 橙汁 +¥3」），
 * 最后是手写的；用「，」隔开
 */
export function composeLineNote(parts: { addonOf?: string | null; methods?: readonly Pick<DishMethodOption, 'name' | 'price'>[]; swaps?: readonly string[]; note?: string }): string {
  return [parts.addonOf ? `配 ${parts.addonOf}` : '', ...(parts.methods ?? []).map(methodText), ...(parts.swaps ?? []), (parts.note ?? '').trim()].filter(Boolean).join('，');
}

/**
 * Excel 里「做法」一格的写法（8.1.17）：分组的写「辣度（必选）：微辣、中辣+2」，不分组的直接列「免葱、加芝士+5」，几段用「；」隔开；
 * 加价写在做法后面「+元」。只写名字的（8.1.15 的导出）照样认：都算不分组、不加钱
 */
export function methodsCellText(options: readonly DishMethodOption[], groups: readonly DishMethodGroup[]): string {
  const item = (m: DishMethodOption) => (m.price > 0 ? `${m.name}+${m.price % 100 === 0 ? String(m.price / 100) : (m.price / 100).toFixed(2)}` : m.name);
  const segments = groups
    .map((g) => ({ g, list: options.filter((o) => o.group === g.name) }))
    .filter((x) => x.list.length > 0)
    .map(({ g, list }) => `${g.name}${g.required ? '（必选）' : ''}：${list.map(item).join('、')}`);
  const loose = options.filter((o) => !o.group || !groups.some((g) => g.name === o.group));
  if (loose.length) segments.push(loose.map(item).join('、'));
  return segments.join('；');
}

// ───────────────────────── 菜品表 ─────────────────────────

export interface DishAddonRef {
  itemId: number;
  name: string;
  price: number;
  /** 现在能不能点：在售、挂在启用的档口上、不需要技师（不能点的在点单页不列出来） */
  available: boolean;
}

export interface DishComboRef {
  itemId: number;
  name: string;
  quantity: number;
  /** 这一样现在在不在售（不在售的套餐照卖，菜品表上提醒，CP4） */
  available: boolean;
  /** 8.1.17（BW7）：能不能换、能换成哪几样（差价） */
  swappable: boolean;
  swaps: ComboSwapOption[];
}

export interface DishRow {
  id: number;
  name: string;
  /** 英文名与单位（价目表零点菜品落库时写，迁移 922）：没有为空 */
  nameEn?: string;
  unit?: string;
  /** 基础规格/容量（如 550ml、330ml/瓶；店主 2027-01-02，迁移 1207）：没有为空 */
  spec?: string;
  /** 价目分类（管部门营业额、券的适用范围、会员折扣） */
  category: string;
  /** 出品口与小类（点单分类）；slotAssigned 为 false 是后台没设、按默认归的 */
  outlet: DiningOutlet;
  group: string;
  slotAssigned: boolean;
  stationId: number;
  stationName: string;
  stationActive: boolean;
  /** 规格 = 价目里的档；price 是默认档的价（点单页卖的就是它，CP1） */
  prices: TierPrice[];
  price: number;
  /** 计价方式（8.1.39）：按价目 / 时价、杂项 / 称重 */
  priceMode: PriceMode;
  /** 上架 / 下架 */
  active: boolean;
  /** 今天的沽清：null 不限量，0 已沽清 */
  remaining: number | null;
  /** 菜品的图；imageUrl 是显示用的地址（菜品理顺第 2 批起平板也读这张，不再另带电子菜单里的） */
  imageId: number | null;
  imageUrl: string | null;
  /** 放进了电子菜单的哪道菜（展示名）；没放为 null */
  emenuDish: string | null;
  /** 做法的名字（按维护时的顺序）；分组与加价在 methodOptions、methodGroups（8.1.17） */
  methods: string[];
  methodOptions: DishMethodOption[];
  methodGroups: DishMethodGroup[];
  addons: DishAddonRef[];
  combo: DishComboRef[];
  /** 被哪些菜当加料、在哪些套餐里（下架、改名时提醒） */
  usedBy: string[];
  /** 8.1.17（BW10）：同一个点单小类里的先后（null 为没排过）；删除了（下架并从菜品表默认隐藏，能恢复） */
  sort: number | null;
  /** 8.1.39：售卖时段（空为全天卖）、档口时段（空为一直在 stationId 出品；docs/V8139_DINING_B.md） */
  saleWindows?: DishWindow[];
  stationWindows?: DishStationWindow[];
  /** 同时出单档口（店主 2026-12-14，docs/DINING_BUFFET_ROOM.md 第 5.4 节）：主档口以外下单时也出单的档口；没有为空。升级前的服务端没有这一项 */
  printStations?: DishPrintStation[];
  /** 菜单配置第 3a 批（MC8）：按餐段卖（'all' 为全天）；没勾的为 null，照旧看售卖时段 */
  salePeriods?: SalePeriod[] | null;
  /** 2026-12-11：限定能点的分区（这家店的分区编号，按分区的排序）；空为哪个分区都能点 */
  zoneIds?: number[];
  /**
   * 菜品 SKU 表第 3 批 3b：和导出的菜品表同一行的「出餐时间」「出餐位置」（编辑框照它勾；只在菜品管理的菜品表里带）。
   * zones 是在用的出餐位置（不含叫「其他包房」的那个分区），rooms 是「其他包房」那一列
   */
  sheet?: { meals: MealPeriodKey[]; zones: number[]; rooms: boolean };
  /** 参与水吧赠送（店主 2026-12-13 WG5）：水吧的收费饮品勾上的，门票客人每 2 小时免一杯时算它；别的出品口的菜不看。升级前的服务端没有这一项 */
  waterGift?: boolean;
  /** 包房套餐（店主 2026-12-12，docs/DINING_ROOM_SETS.md 第 4 节）：适合几个人；不是包房套餐的不带 */
  roomSet?: RoomSet;
  /** 导入成的草稿还缺哪几样（店主 2026-12-11「不用填完也能导」）：有的不能上架；没有这一项或空的不是草稿 */
  draft?: DishDraftField[];
  /** 平板上的图文（菜品理顺第 2 批，迁移 929）：英文名、单位、图片在上面的 nameEn、unit、imageId */
  media: DishMedia;
  deleted: boolean;
  /** 版本：保存时带回来，别人先改过会被拒绝 */
  rev: string;
  updatedAt: string;
}

export interface DishesBoard {
  businessDate: string;
  dishes: DishRow[];
  /** 出品档口（表单的下拉；停用的不能选）；outlet 是档口属于哪一处（菜跟着档口1 走，菜品 SKU 表第 2 批 2b） */
  stations: { id: number; name: string; active: boolean; outlet?: DiningOutlet }[];
  /** 已有的价目分类（表单里的提示） */
  categories: string[];
  /** 菜单配置第 3a 批：餐段的起止（表单里「按餐段卖」旁边写几点到几点；时间在「餐饮设置」里改） */
  mealPeriods?: { key: MealPeriodKey; start: number; end: number }[];
  /** 店主 2026-12-15 SM40：水吧、果吧的供应时间（null = 不限；表单里水吧、果吧的菜在出餐时间下面写一句） */
  barHours?: BarHours;
  /** 果吧免费供应开关（店主 2026-12-30）：开启后新建果吧商品售价可留空或填 0，菜品表显示「免费」 */
  fruitFree?: boolean;
  /** 这家店的出餐位置（分区；表单里「出餐位置」勾在用的，buffet 是开了自助的） */
  zones?: { id: number; name: string; active: boolean; buffet?: boolean }[];
  /** 3d（SM11）：升级时几档价并成一个售价的菜，菜品管理顶上列一次；点过「知道了」、没有受影响的菜为 null */
  onePriceNotice?: DishOnePriceNotice | null;
}

/** 升级 918 并成一个售价的菜：留下的价（kept*）、删掉的几档（dropped，原价，分） */
export interface DishOnePriceNotice {
  items: { id: number; name: string; keptTier: PriceTier; keptPrice: number; dropped: TierPrice[] }[];
}

/** 平板上的菜品文字（不含图片） */
export interface DishCopy {
  /** 平板上显示的菜名；空 = 用菜名（升级时电子菜单里不一样的写在这里） */
  menuName: string;
  /** 菜名后面的小字（卖点） */
  tagline: string;
  taglineEn: string;
  intro: string;
  introEn: string;
  /** 属性行（口味标签），最多 3 行 */
  attrs: string[];
  attrsEn: string[];
  unitEn: string;
}

/**
 * 平板上的图文（菜品理顺第 2 批，店主 2026-12-13 LS3、LS10，docs/DISH_UNIFY.md 第 4 节，迁移 929）：菜名、英文、单位、图片、介绍只存在菜品上，
 * 平板的一张卡读它第一个规格的那道菜。菜品管理里改；有「电子菜单」权限的人也能改（只改图文，平板菜名除外）
 */
export interface DishMedia extends DishCopy {
  /** 详情大图；空 = 用列表那张图 */
  detailImageId: number | null;
  detailImageUrl: string | null;
}

export const DISH_MEDIA_LIMITS = { menuName: 32, nameEn: 80, unit: 4, unitEn: 12, tagline: 40, taglineEn: 80, intro: 200, introEn: 400, attrs: 3, attr: 24, attrEn: 48 } as const;

/** 只改图文要提交的：带上页面看到的版本（rev） */
export interface DishMediaInput extends DishCopy {
  nameEn: string;
  unit: string;
  imageId: number | null;
  detailImageId: number | null;
}

/** 升级时搬图文的清单（settings 的 dish_media_moved，迁移 929）：以电子菜单为准改了的菜、几个收银项目合成一张卡的 */
export interface DishMediaMoved {
  at: string;
  moved: { itemId: number; name: string; emenuName: string; fields: string[] }[];
  combined: { emenuName: string; items: string[] }[];
}

export type DishStatusFilter = 'all' | 'on' | 'off' | 'soldout';
export const DISH_STATUS_LABELS: Record<DishStatusFilter, string> = { all: '全部', on: '上架', off: '下架', soldout: '沽清' };
export const isDishStatusFilter = (v: unknown): v is DishStatusFilter => typeof v === 'string' && v in DISH_STATUS_LABELS;

export interface DishFilter {
  /** 搜名称、分类、档口、做法（不分大小写） */
  q: string;
  outlet: DiningOutlet | null;
  status: DishStatusFilter;
  /** 8.1.17（BW10）：删除了的也列出来（勾「显示已删除」）；不带是不列 */
  showDeleted?: boolean;
}

type Filterable = Pick<DishRow, 'name' | 'category' | 'outlet' | 'group' | 'stationName' | 'active' | 'remaining' | 'methods'> & { deleted?: boolean };

/** 菜品表的搜索与筛选（页面与导出、接口用同一个） */
export function filterDishes<T extends Filterable>(rows: readonly T[], f: DishFilter): T[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((d) => {
    if (d.deleted && !f.showDeleted) return false;
    if (f.outlet && d.outlet !== f.outlet) return false;
    if (f.status === 'on' && !d.active) return false;
    if (f.status === 'off' && d.active) return false;
    if (f.status === 'soldout' && !(d.active && d.remaining === 0)) return false;
    if (!q) return true;
    return [d.name, d.category, d.stationName, d.group, DINING_OUTLET_LABELS[d.outlet], ...d.methods].some((s) => s.toLowerCase().includes(q));
  });
}

/** 从餐饮设置、点单开关「去菜品管理改」跳来时按一个档口 / 一个出餐位置筛（docs/DISH_SKU_MATRIX.md 第 3.1 节）；zone 为 'rooms' 是「其他包房」那一列 */
export interface DishPlace {
  station: number | null;
  zone: number | 'rooms' | null;
}

/** 这道菜在不在那里：档口只看主档口（与餐饮设置的「N 道菜」同一个数），位置看菜品表那几列 */
export const inDishPlace = (d: Pick<DishRow, 'stationId' | 'sheet'>, p: DishPlace): boolean =>
  (p.station === null || d.stationId === p.station) && (p.zone === null || (p.zone === 'rooms' ? !!d.sheet?.rooms : !!d.sheet?.zones.includes(p.zone)));

/** 一次最多给多少道菜批量上下架 */
export const MAX_DISH_BATCH = 500;

/** 沽清一格的字 */
export const remainingText = (remaining: number | null): string => (remaining === null ? '不限量' : remaining === 0 ? '已沽清' : `剩 ${remaining} 份`);

/**
 * 菜品 SKU 表第 3 批 3d（SM11，店主 2026-12-15「只留标准价」）：一道菜一个售价，记在价目的「标准」那一档。
 * 按摩、房间这类要技师的项目照旧几档价（价目的档位是公用的，只对菜收成一档）
 */
export const DISH_PRICE_TIER = 'standard' as const satisfies PriceTier;

/**
 * 几档价并成一个售价：有标准价的留标准价，没有的留最便宜的一档（SM11 的默认做法）。
 * 升级（迁移 918）与退回升级前上传的留底（留底里可能还有几档）用同一条；一档都没有为 null
 */
export function keptDishPrice(prices: readonly TierPrice[]): number | null {
  const standard = prices.find((p) => p.tier === DISH_PRICE_TIER);
  if (standard) return standard.price;
  return prices.length ? Math.min(...prices.map((p) => p.price)) : null;
}

/** 售价的字：一道菜一个价；万一读到几档（升级前的数据），照「只留标准价」的规矩写那一个 */
export const pricesText = (prices: readonly TierPrice[]): string => {
  const price = keptDishPrice(prices);
  return price === null ? '未定价' : formatYuan(price);
};

// ───────────────────────── 改价记录 ─────────────────────────

/** store_price：第二家店改本店价（8.1.17 BW-11，后台价目的「本店价」） */
export const DISH_PRICE_SOURCES = ['dishes', 'import', 'catalog', 'price_list', 'store_price', 'price_catalog'] as const;
export type DishPriceSource = (typeof DISH_PRICE_SOURCES)[number];
export const DISH_PRICE_SOURCE_LABELS: Record<DishPriceSource, string> = {
  dishes: '菜品管理',
  import: '菜品导入',
  catalog: '后台价目',
  price_list: '价目表导入',
  store_price: '本店价',
  price_catalog: '全品类价目表',
};

export interface DishPriceChange {
  id: number;
  itemId: number;
  itemName: string;
  tier: PriceTier;
  /** 改前为 null：原来没有这一档（新建菜品的定价）；改后为 null：去掉了这一档 */
  oldPrice: number | null;
  newPrice: number | null;
  reason: string;
  source: DishPriceSource;
  staffName: string | null;
  createdAt: string;
  /**
   * 本店价的改价（8.1.17 BW-11）：哪家店、那时这一档全公司的价；改前 / 改后为 null 是「同全公司」（没有单独定价）。
   * 全公司价目的改价这三项为 null（接口总带着；可选只为老的合成数据）
   */
  storeId?: number | null;
  storeName?: string | null;
  basePrice?: number | null;
}

/** 两份规格价之间改了哪几档（按标准、专业、优选的顺序）；没改的不出 */
export function priceDiff(before: readonly TierPrice[], after: readonly TierPrice[]): { tier: PriceTier; oldPrice: number | null; newPrice: number | null }[] {
  const at = (list: readonly TierPrice[], tier: PriceTier) => list.find((p) => p.tier === tier)?.price ?? null;
  return PRICE_TIERS.map((tier) => ({ tier, oldPrice: at(before, tier), newPrice: at(after, tier) })).filter((d) => d.oldPrice !== d.newPrice);
}

/**
 * 「售价 ¥38.00 → ¥42.00」「新加 售价 ¥58.00」；升级前的几档价记录照旧写档位：「去掉 专业（原 ¥48.00）」。
 * 一道菜一个售价以后（3d）标准那一档就叫「售价」
 */
/** 改价记录里这一档叫什么：一道菜一个售价（SM11），叫「售价」；升级前删掉的专业、优选档照原名 */
export function dishTierLabel(tier: PriceTier): string {
  return tier === DISH_PRICE_TIER ? '售价' : PRICE_TIER_LABELS[tier];
}

export function priceChangeText(c: { tier: PriceTier; oldPrice: number | null; newPrice: number | null }): string {
  const tier = dishTierLabel(c.tier);
  if (c.oldPrice === null) return `新加 ${tier} ${formatYuan(c.newPrice!)}`;
  if (c.newPrice === null) return `去掉 ${tier}（原 ${formatYuan(c.oldPrice)}）`;
  return `${tier} ${formatYuan(c.oldPrice)} → ${formatYuan(c.newPrice)}`;
}

// ───────────────────────── 保存 ─────────────────────────

/** 新增、编辑一道菜时交的内容（改价、上下架另有接口） */
export interface DishBody {
  name: string;
  /** 价目分类（券、部门营业额按它）：菜品管理的编辑框不显示、原样带回；新菜空着，按出品口给（SM12） */
  category: string;
  /**
   * 点单分类：菜品 SKU 表第 3 批 3b 起编辑框交 group（表里的「分类」），出品口跟着档口1（档口1 没换照这道菜原来的）；
   * slot（出品口与小类的编码 restaurant:餐饮）只给还没换掉的测试与演示数据用，两个交一个
   */
  group?: string;
  slot?: string;
  stationId: number;
  imageId: number | null;
  /**
   * 做法：只写名字的（8.1.15 的写法）是不分组、不加钱——编辑已有的菜时同名的做法保留原来的分组与加价；
   * 带分组、加价的写成 DishMethodOption，这时 methodGroups 一起交（8.1.17）
   */
  methods: (string | DishMethodOption)[];
  methodGroups?: DishMethodGroup[];
  addons: number[];
  /** 套餐内容；swappable、swaps 不带的（8.1.15 的页面、导入）保留原来的可换设置（8.1.17） */
  combo: { itemId: number; quantity: number; swappable?: boolean; swaps?: { itemId: number; priceDiff: number }[] }[];
  /** 8.1.39：售卖时段、档口时段；不带的不改 */
  saleWindows?: DishWindow[];
  stationWindows?: { start: number; end: number; stationId: number }[];
  /** 同时出单档口（店主 2026-12-14，TS7）：不带的不改；空数组为没有 */
  printStations?: { stationId: number; task: string }[];
  /** 菜单配置第 3a 批（MC8）：按餐段卖；null 为不按餐段（看售卖时段）；不带的不改 */
  salePeriods?: SalePeriod[] | null;
  /** 2026-12-11：限定能点的分区（分区编号）；空数组为哪个分区都能点；不带的不改。编辑框改交 locations */
  zoneIds?: number[];
  /** 出餐位置（菜品 SKU 表第 3 批 3b，与表里那几列一样）：勾了的在用的位置、「其他包房」；不带的不改 */
  locations?: { zones: number[]; rooms: boolean };
  /** 参与水吧赠送（WG5）：不带的不改（新建的默认参与） */
  waterGift?: boolean;
  /** 包房套餐（店主 2026-12-12）：适合几个人；null 为不是（或不再是）包房套餐；不带的不改 */
  roomSet?: RoomSet | null;
  /** 中文单位（店主 2026-12-14 MU33）：不带的不改 */
  unit?: string;
  /** 基础规格/容量（如 550ml；店主 2027-01-02，迁移 1207）：不带的不改 */
  spec?: string;
}

export interface DishSaveResult {
  dish: DishRow;
  /** 同一个操作编号已经办过：这是第一次的结果 */
  replayed: boolean;
  /** 要提醒的一句（菜品理顺第 3 批：价目表草稿里这道另定了价，切换生效以后以草稿为准） */
  note?: string;
}

// ───────────────────────── 操作编号与「结果待确认」（Codex 审查 d12390f 的 P1） ─────────────────────────

/** 菜品维护的五种写入，各带一个操作编号（记在 dish_ops） */
/** 8.1.17（迁移 196）多四种：批量上下架、删除、恢复、排序 */
/** 菜品 SKU 表第 3 批删掉了排序、批量改、合并同名菜（sort、bulk_fields、merge）：类型留着，以前记下的操作、本机还没查回的「结果待确认」照样认得 */
export const DISH_OP_TYPES = [
  'create',
  'update',
  'active',
  'price',
  'import',
  'bulk_active',
  'delete',
  'restore',
  'sort',
  'cleanup',
  'media',
  'bulk_fields',
  'merge',
  'sheet',
  'sheet_rollback',
  'media_bulk',
] as const;
export type DishOpType = (typeof DISH_OP_TYPES)[number];
export const DISH_OP_LABELS: Record<DishOpType, string> = {
  create: '新增菜品',
  update: '编辑菜品',
  active: '上架 / 下架',
  price: '改价',
  import: '导入菜品',
  bulk_active: '批量上架 / 下架',
  delete: '删除菜品',
  restore: '恢复菜品',
  sort: '菜品排序',
  cleanup: '清理单删除',
  media: '改图文',
  bulk_fields: '批量改档口、餐段、分区',
  merge: '合并同名菜',
  // 菜品 SKU 表（店主 2026-12-14，迁移 895，dish-sheet.ts）
  sheet: '上传菜品表',
  sheet_rollback: '退回上一份菜品表',
  media_bulk: '批量上传图文',
};

/**
 * 菜品理顺第 1 批「列表干净」（店主 2026-12-13，docs/DISH_UNIFY.md 第 3 节，LS6、LS12）：菜品管理顶上「要清理的菜」的一行：
 * 下架了、还没删的菜（id 是收银项目）。菜品 SKU 表第 3 批（3c）起价目表不再管菜，不再列价目表条目
 */
export interface DishCleanupRow {
  kind: 'dish';
  id: number;
  name: string;
  /** 在哪：出品口 · 小类 */
  where: string;
  /** 为什么在单子上（下架了） */
  why: string[];
  /** 最近卖出的营业日（YYYY-MM-DD；没卖过为空） */
  lastSold: string | null;
  /** 近 30 天卖了几份 */
  sold30: number;
  /** 菜的版本 */
  rev: string;
}
export interface DishCleanupList {
  businessDate: string;
  /** 「多少天没卖过」按几天算（30） */
  quietDays: number;
  rows: DishCleanupRow[];
}
export interface DishCleanupResult {
  dishes: number;
  replayed: boolean;
}

/**
 * 按编号查回（只读）：found = 这个编号已经办过（dish 是这道菜现在的样子，导入为空、result 里是新建 / 修改几道）；
 * 没办过时 abandoned 说明是不是已经确认作废——都不是只说明「此刻还没有结果」，原请求可能还在路上，不能断定没生效
 */
export type DishOpLookup = { found: true; type: DishOpType; itemId: number | null; dish: DishRow | null; result: Record<string, unknown>; at: string } | { found: false; abandoned: boolean };

// ───────────────────────── 导出（Excel） ─────────────────────────

/**
 * 菜品管理「导出全部」的列；多三列只读的：今日沽清、图片、电子菜单。菜在这里导出、上传的是《菜品SKU》表
 * （docs/DISH_SKU_MATRIX.md），这一份只是「导出全部」的明细。「关联消费分区」几个用「//」隔开；「SKU 编码」是商品库发的编码
 */
export const DISH_SHEET_COLUMNS = ['SKU 编码', '编号', '名称', '分类', '出品口', '小类', '档口', '售价', '状态', '做法', '加料', '套餐内容', '关联消费分区', '售卖餐段'] as const;
export const DISH_EXPORT_EXTRA_COLUMNS = ['今日沽清', '图片', '电子菜单'] as const;
/** 「关联消费分区」一格：几个分区用「//」隔开（门店模板的写法；顿号、逗号也认）；写这几个词是去掉限制、哪个分区都能点 */
export const DISH_ZONES_SEPARATOR = '//';

/**
 * 菜品草稿（店主 2026-12-11：门店模板不用填完也能导）：新菜缺了下面几样的照样建出来，但先下架、标成草稿，补齐以前不能上架。
 *   · 小类：分类没写，或写的小类建不了（名字太长、带空格冒号、那一处已经 12 个了）——先放在那一处的第一个小类里；
 *   · 价格：没写或不是金额——先记 1 分（价格表不收 0），菜品表上显示「未定价」；改了价就算补齐；
 *   · 出品档口：没写、写的不存在，小类也没设默认档口——先挂第一个启用的档口；之后给这个小类设了默认档口也算补齐；
 *   · 分区：写的分区建不了（一家店最多的分区数满了）——只限在建得了的那几个分区。
 * 小类、出品档口（没设默认档口时）、分区在菜品编辑里看过、保存一次就算补齐；导入时这一行写了那一项也算。
 */
export const DISH_DRAFT_FIELDS = ['小类', '价格', '出品档口', '分区'] as const;
export type DishDraftField = (typeof DISH_DRAFT_FIELDS)[number];
/** 草稿没写价格时先记的价（分）：价格表不收 0 */
export const DISH_DRAFT_PRICE = 1;
export const isDishDraftField = (v: unknown): v is DishDraftField => typeof v === 'string' && (DISH_DRAFT_FIELDS as readonly string[]).includes(v);
/** 「草稿 · 缺价格、出品档口」 */
export const dishDraftText = (draft: readonly DishDraftField[]): string => `草稿 · 缺${draft.join('、')}`;
/** 草稿怎么补齐：价格用「改价」，别的在「编辑」里看一遍、保存 */
export function dishDraftHowTo(left: readonly DishDraftField[]): string {
  const others = left.filter((f) => f !== '价格');
  return [left.includes('价格') ? '价格在菜品表里点「改价」' : '', others.length ? `${others.join('、')}在「编辑」里补好、保存` : ''].filter(Boolean).join('；');
}
/** 草稿的价格还没定：每一档都是先记的 1 分 */
export const isDraftPrice = (prices: readonly { price: number }[]): boolean => prices.length > 0 && prices.every((p) => p.price === DISH_DRAFT_PRICE);

/**
 * 表格里的价格（元）→ 分：「38」「38.5」「¥1,280.00」。Excel 存的数有时带一长串小数（38.900000000000006），
 * 离整分不到百万分之一的按整分算；多于两位小数、负数、0、不是数的返回 null
 */
export function parseSheetPrice(text: string): number | null {
  const t = text
    .trim()
    .replace(/[,，\s]/g, '')
    .replace(/^[¥￥]/, '');
  if (!/^[0-9]+(\.[0-9]+)?$/.test(t)) return null;
  const yuan = Number(t);
  const cents = Math.round(yuan * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 1_000_000_000 || Math.abs(yuan * 100 - cents) > 1e-6) return null;
  return cents;
}
