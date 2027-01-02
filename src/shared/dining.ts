// 餐饮（S5 第一步）：出品档口、点单（挂在客人的手牌账单上）、厨房出品屏（KDS）与沽清。
// 桌台与不洗浴客人的独立结账在第二步（ROADMAP 第 10 节）。
//
// 规则先按汤泉、洗浴中心餐厅的常见做法设默认值，标「待确认」，店主在后台「餐饮」里改：
//   · 菜品挂在出品档口（热菜、凉菜、主食、水吧……）上，下单后到那个档口的厨房屏；没挂档口的项目照常挂账、不进厨房；
//   · 出品：待做 → 制作中 → 已出餐 → 已上菜（服务员送到客人手上后点「上菜」；规则可改成出餐即算上菜）；
//   · 沽清：厨房按营业日设某道菜还剩几份，0 为沽清（卖完），点单超过剩余份数拒绝；退菜按原份数加回；
//   · 退菜就是作废这条明细（前台、点单页都可以），厨房屏上显示「已退」；
//   · 下单多少分钟还没出餐标红提醒（默认 15 分钟）。

import type { PriceMode } from './dish-price-mode';
import type { TableCharge } from './table-charges';
import type { CheckoutMember } from './checkout';
import type { LedgerKind, LedgerVoidRate, TableStateInfo, VoidBlame } from './dining-v8115';
import type { ComboPartOption, DishAddonOption, DishMethodGroup, DishMethodOption, DishPart } from './dishes';
import type { DishWindow } from './dining-v8139';
import type { BarHours, SalePeriod } from './menu-rules';
import type { RoomSet } from './room-sets';
import { DEFAULT_MEAL_PERIODS } from './dining-meals';
import type { DeviceErrorCode, DeviceStatus } from './devices';
import type { KitchenPassMode, KitchenPrintAlerts, KitchenPrinterOption } from './kitchen-print';
import type { CupLabelConfig } from './cup-label-print';

export interface DiningRules {
  /** 餐饮功能：关闭时前台挂账与升级前完全一样，主导航没有「餐饮」（默认关闭） */
  enabled: boolean;
  /** 出餐后还要服务员点「上菜」（默认是）；关闭后出餐即算上菜 */
  trackServed: boolean;
  /** 下单多少分钟还没出餐标红提醒（默认 15） */
  warnMinutes: number;
  /**
   * 厨房屏（菜品 SKU 表第 2 批 2c，店主 2026-12-14「厨房屏先不用」，SM22，默认关）：关着时餐厅的菜出单就算已出餐
   * （上菜照「出餐后要点上菜」），超时标红、出餐进度只看水吧、果吧；催单在档口打一张「催单」小单。水吧、果吧照旧用吧台屏
   */
  kitchenScreen: boolean;
  /**
   * 桌台点单（8.0.8，A05，F10）：默认关——店主「下架」，只能挂手牌点单；已经开着的桌台照常查看、结账、退菜、撤台、转台，
   * 只是不能再开台、加菜。桌台档案照旧（小程序扫码点餐的送餐位置）
   */
  tablesEnabled: boolean;
  /**
   * 小额退菜上限（8.0.8，B02，F11，分）：单条明细金额不超过它的菜，能下单的（「前台挂账」，桌台上的还要「点单」）就能直接退（原因必填，记下来）；
   * 超过的照旧（本人 15 分钟内、经理），或值班经理及以上当场授权。0 为不分级
   */
  voidFreeCents: number;
  /** 结账以后桌台先「待清台」，点「清台」才回到可用（8.1.15 块 B1，默认开）；关了结账后直接可用，与原来一样 */
  clearAfterCheckout: boolean;
  /** 维修到了预计恢复时间自动恢复（8.1.17 BW-2，默认关）：开了每分钟的任务替人点「恢复」，桌台记录的经办人写「系统」 */
  autoRestore: boolean;
  /** 待清台超过多少分钟算久了（8.1.17 BW-2，默认 15）：格子上标出、进餐饮的待办数 */
  dirtyAlertMinutes: number;
  /**
   * 餐厅、水吧的小分类（8.1.39 餐饮 B，R4 菜单分类分界面），默认就是原来写死的那两份名单；果吧不细分。
   * 菜品 SKU 表第 3 批起只由上传的菜品表定（表里出现的分类，docs/DISH_SKU_MATRIX.md 第 4.2 节），保存餐饮规则不动它
   */
  outletGroups: DiningOutletGroups;
  /** 门店的服务费默认（8.2.4，万分之几，默认 0）：桌台没单独设比例的按它收 */
  serviceFeeBp: number;
  /** 门店默认的服务费用在哪些桌（8.2.4）：rooms 只用在挂了房型的包房（默认），all 所有桌台 */
  serviceFeeScope: 'rooms' | 'all';
  /** 返台（8.2.4）：已结账的包房单结账后多少分钟以内还能返台（默认 30；客人走了清台以后就不能返台） */
  returnWindowMinutes: number;
  /** 餐厅的餐段与裸票餐费（8.2.8）：入口刷手牌登记进餐按此刻的餐段收（含餐的抵扣成 0） */
  mealPeriods: import('./dining-meals').MealPeriod[];
  /**
   * 水吧赠饮开关（店主 2026-12-13 WG1–WG8，docs/CASHIER_GIFTS.md；键名沿用 8.2.19 的「首杯免费」，门店原来关着的照旧关着）：
   * 选了门票（不是免票）的客人，水吧勾了「参与水吧赠送」的收费饮品，入场后第一杯就免、之后每满 waterGiftHours 小时再免一杯（免最贵的一杯，标「赠」）
   */
  firstCupFree: boolean;
  /** 水吧赠饮每几小时一杯（WG2，默认 2）：从上一杯免费的那一单下单起满这么多小时，再点的才能再免 */
  waterGiftHours: number;
  /**
   * 水吧、果吧的供应时间（店主 2026-12-15 SM40，docs/DISH_SKU_MATRIX.md 第 4.5 节）：各一段，null = 不限（照旧只看餐段）。
   * 设了的，这一处的菜只在勾的出餐时间与供应时间重叠的时候卖（@shared/menu-rules 的 barSaleWindows）；起止时间「餐饮设置」的人能改
   */
  barHours: BarHours;
  /**
   * 果吧免费供应（店主 2026-12-30，默认关）：开启后，果吧商品在包房、平板、桌台或点单页下单时自动免单（实收 ¥0.00）；
   * 新增果吧商品时售价可留空或填 0
   */
  fruitFree?: boolean;
}

/** 能自己设小分类的两处（果吧不细分） */
export const GROUPED_OUTLETS = ['restaurant', 'water'] as const;
export type GroupedOutlet = (typeof GROUPED_OUTLETS)[number];
export type DiningOutletGroups = Record<GroupedOutlet, string[]>;
/** 默认的小分类（8.1.7 写死的名单，CF1） */
export const DEFAULT_OUTLET_GROUPS: DiningOutletGroups = { restaurant: ['餐饮', '酒水'], water: ['手作饮料', '糖水', '调酒'] };
/**
 * 小分类最多 8 个字（181 迁移的约束）；一处最多 30 个（2026-12-19 从 12 个放宽：一份菜单的分类超过 12 个就传不进去，
 * SM44 技术支持部定）。只数还有在售的菜用的分类，没有菜用的自动从名单里去掉（docs/DISH_SKU_MATRIX.md 第 4.2 节）
 */
export const MAX_DINING_GROUP_NAME = 8;
export const MAX_DINING_GROUPS = 30;

/**
 * 餐饮规则里和钱有关、照旧只有「修改经营规则设置」能改的几项（菜单配置第 1 批，店主 2026-12-10 MC24，docs/MENU_CONFIG.md 第 4.1 节）。
 * 只有「餐饮设置」的人改别的项照常，改到这几项服务端拒绝；页面上这几项对他们只读
 */
export const OWNER_ONLY_DINING_RULES = [
  'enabled',
  'voidFreeCents',
  'serviceFeeBp',
  'serviceFeeScope',
  'returnWindowMinutes',
  'firstCupFree',
  'waterGiftHours',
  'fruitFree',
] as const satisfies readonly (keyof DiningRules)[];

/**
 * 餐段（菜单配置第 2 批，MC9、MC24）：起止时间归「餐饮设置」，每段的餐费与「单独卖」照旧只有「修改经营规则设置」能改。
 * 两份餐段的餐费或单独卖不一样时返回不一样的那几段（按 key 对，顺序不论）
 */
export function mealPriceChanges(before: readonly import('./dining-meals').MealPeriod[], after: readonly import('./dining-meals').MealPeriod[]): import('./dining-meals').MealPeriodKey[] {
  const keys = new Set([...before, ...after].map((p) => p.key));
  return [...keys].filter((k) => {
    const a = before.find((p) => p.key === k);
    const b = after.find((p) => p.key === k);
    return !a || !b || a.price !== b.price || (a.sellAlone ?? true) !== (b.sellAlone ?? true);
  });
}

export const DEFAULT_DINING_RULES: DiningRules = {
  // 8.0.20：功能开关都默认开（店主 2026-11-14，docs/PENDING_DECISIONS.md KG1–KG4）；要关在设置页关
  enabled: true,
  trackServed: true,
  warnMinutes: 15,
  kitchenScreen: false,
  tablesEnabled: true,
  voidFreeCents: 5000,
  clearAfterCheckout: true,
  autoRestore: false,
  dirtyAlertMinutes: 15,
  outletGroups: DEFAULT_OUTLET_GROUPS,
  serviceFeeBp: 0,
  serviceFeeScope: 'rooms',
  returnWindowMinutes: 30,
  mealPeriods: DEFAULT_MEAL_PERIODS.map((p) => ({ ...p })),
  firstCupFree: true,
  waterGiftHours: 2,
  // SM42：默认不限，升级上来的店和以前一样；店里在餐饮设置填了才生效
  barHours: { water: null, fruit: null },
  fruitFree: false,
};

/** 水吧赠饮的间隔最多 24 小时（WG7） */
export const MAX_WATER_GIFT_HOURS = 24;

/** 小额退菜上限最多 ¥1,000 */
export const MAX_VOID_FREE_CENTS = 100_000;

/** 这道菜能不能直接退（小额，8.0.8 B02）：餐饮明细、金额不超过上限 */
export const isSmallDishVoid = (rules: Pick<DiningRules, 'voidFreeCents'>, line: { source: string; amount: number }) =>
  line.source === 'dining' && rules.voidFreeCents > 0 && line.amount <= rules.voidFreeCents;

export const KITCHEN_STATUSES = ['queued', 'cooking', 'done', 'served', 'cancelled'] as const;
export type KitchenStatus = (typeof KITCHEN_STATUSES)[number];
export const KITCHEN_STATUS_LABELS: Record<KitchenStatus, string> = {
  queued: '待做',
  cooking: '制作中',
  done: '已出餐',
  served: '已上菜',
  cancelled: '已退',
};

/** 口味备注最多 40 字（少辣、不要香菜、走冰……） */
export const MAX_DISH_NOTE = 40;
export const MAX_STATION_NAME = 16;

// ───────────── 8.1.7：点单分类（餐厅 / 水吧 / 果吧，docs/DINING_V817.md 第 1 节） ─────────────
//   · 点单页先选一处（餐厅、水吧、果吧），再按小分类点；沽清列表、台账、退菜记录也按它分；
//   · 单独记在 service_items.dining_outlet / dining_group（迁移 181），不动价目表的分类（价目分类还管着部门营业额、券、会员折扣）；
//   · 后台没设的菜按默认归（diningSlotOf，CF3），页面上标「默认」。

export const DINING_OUTLET_KEYS = ['restaurant', 'water', 'fruit'] as const;
export type DiningOutlet = (typeof DINING_OUTLET_KEYS)[number];

export interface DiningOutletDef {
  key: DiningOutlet;
  label: string;
  /** 小分类；果吧不再细分，为空（CF1） */
  groups: readonly string[];
}

export const DINING_OUTLETS: readonly DiningOutletDef[] = [
  { key: 'restaurant', label: '餐厅', groups: DEFAULT_OUTLET_GROUPS.restaurant },
  { key: 'water', label: '水吧', groups: DEFAULT_OUTLET_GROUPS.water },
  { key: 'fruit', label: '果吧', groups: [] },
];

/**
 * 按餐饮规则里设的小分类（8.1.39）给出三处的名单；没设（或旧规则里没有这一项）的照默认。
 * 下面几个函数都带一个可选的 outlets（不带为默认名单）：服务端按 loadDiningRules 读出来的传，页面按 useDiningOutlets 传
 */
export function diningOutletsOf(rules?: { outletGroups?: Partial<DiningOutletGroups> | null } | null): readonly DiningOutletDef[] {
  const g = rules?.outletGroups;
  if (!g) return DINING_OUTLETS;
  return DINING_OUTLETS.map((o) => {
    if (o.key === 'fruit') return o;
    const list = g[o.key];
    return list && list.length > 0 ? { ...o, groups: list } : o;
  });
}

export const DINING_OUTLET_LABELS: Record<DiningOutlet, string> = { restaurant: '餐厅', water: '水吧', fruit: '果吧' };

/** 一道菜在点单页的位置：哪一处、哪个小分类（果吧为空） */
export interface DiningSlot {
  outlet: DiningOutlet;
  group: string;
}

export const isDiningOutlet = (v: unknown): v is DiningOutlet => typeof v === 'string' && (DINING_OUTLET_KEYS as readonly string[]).includes(v);

/**
 * 出品档口属于哪一处（菜品 SKU 表第 2 批，店主 2026-12-14 SM1）：没设的照名字算——带「果吧」「水吧」的算那一处，别的算餐厅。
 * 新建档口的默认值；已有的档口升级时按挂着的菜换算写好（station-outlets.ts）
 */
export function stationOutletByName(name: string): DiningOutlet {
  if (name.includes('果吧')) return 'fruit';
  if (name.includes('水吧')) return 'water';
  return 'restaurant';
}

/** 档口属于哪一处：后台设的，没设的（启动换算之前）照名字 */
export const stationOutletOf = (s: { outlet: string | null; name: string }): DiningOutlet => (isDiningOutlet(s.outlet) ? s.outlet : stationOutletByName(s.name));

/**
 * 出品单上的临时项目（没有菜品）算哪一处：看它进的档口。水吧、果吧的档口在吧台屏上做、客人来取；餐厅的档口为空——在厨房屏上做，与原来一样
 */
export const customItemOutlet = (s: { stationOutlet: string | null; stationName: string }): DiningOutlet | null => {
  const outlet = stationOutletOf({ outlet: s.stationOutlet, name: s.stationName });
  return outlet === 'restaurant' ? null : outlet;
};

export const outletDef = (key: DiningOutlet, outlets: readonly DiningOutletDef[] = DINING_OUTLETS): DiningOutletDef => outlets.find((o) => o.key === key)!;

/** 入口与小分类配得上：果吧的小分类为空，餐厅、水吧必须是自己的小分类之一 */
export const isValidSlot = (s: { outlet: string; group: string }, outlets: readonly DiningOutletDef[] = DINING_OUTLETS): s is DiningSlot => {
  if (!isDiningOutlet(s.outlet)) return false;
  const def = outletDef(s.outlet, outlets);
  return def.groups.length === 0 ? s.group === '' : def.groups.includes(s.group);
};

/**
 * 餐厅的酒水类小分类（店主 2026-12-31，issue #1230）：小分类名里有「酒」「饮料」「饮品」的算酒水；
 * 名字里又写着是吃的（下酒菜、佐酒小食、酒水套餐）不算。只看小分类，不看菜名：「啤酒鸭」在「热菜」里，是餐品。
 * 比商品库的 DRINK_WORDS 少「茶」「咖啡」：「茶点」「早茶」是餐品，店里的茶、咖啡要给娱乐部点的，放进名字带「饮品」的小分类
 */
const DRINK_GROUP_WORDS = /酒|饮料|饮品/;
const FOOD_GROUP_WORDS = /菜|肴|套餐|小吃|小食|零食|点心|主食|烧烤/;
const isDrinkGroup = (group: string): boolean => DRINK_GROUP_WORDS.test(group) && !FOOD_GROUP_WORDS.test(group);

/** 餐厅的酒水（「在餐厅下单（仅酒水）」「退菜：餐厅酒水」管的就是这些）；水吧、果吧的不算 */
export const isRestaurantDrinkSlot = (s: DiningSlot): boolean => s.outlet === 'restaurant' && isDrinkGroup(s.group);

/**
 * 自助桌上也要另收费的菜（店主 2027-01-02 MX6、MX8，docs/EMENU_BUFFET_DRINKS.md 第 3.1 节）：餐厅的酒水。
 * 自助桌上这些照原价记客人手牌，别的菜折成 0。平板、点单页、桌台页、后台提示与入账都只认这一个函数，
 * 以后水吧、果吧的饮品也要收，只改这里
 */
export const isBuffetExtraChargeSlot = (s: DiningSlot): boolean => isRestaurantDrinkSlot(s);

/** 显示用：「餐厅 · 酒水」「果吧」 */
export const slotLabel = (s: DiningSlot): string => (s.group ? `${DINING_OUTLET_LABELS[s.outlet]} · ${s.group}` : DINING_OUTLET_LABELS[s.outlet]);

/** 下拉、接口用的编码：restaurant:餐饮、fruit */
export const slotKey = (s: DiningSlot): string => (s.group ? `${s.outlet}:${s.group}` : s.outlet);

/** 编码拆成入口与小分类（只看样子，不核对名单） */
export const splitSlotKey = (key: string): { outlet: string; group: string } => {
  const i = key.indexOf(':');
  return i < 0 ? { outlet: key, group: '' } : { outlet: key.slice(0, i), group: key.slice(i + 1) };
};

export const parseSlotKey = (key: string, outlets: readonly DiningOutletDef[] = DINING_OUTLETS): DiningSlot | null => {
  const s = splitSlotKey(key);
  return isValidSlot(s, outlets) ? s : null;
};

/** 全部点单分类（按入口、小分类的顺序），后台下拉用 */
export const allDiningSlots = (outlets: readonly DiningOutletDef[] = DINING_OUTLETS): DiningSlot[] =>
  outlets.flatMap((o) => (o.groups.length ? o.groups.map((group) => ({ outlet: o.key, group })) : [{ outlet: o.key, group: '' }]));
export const ALL_DINING_SLOTS: readonly DiningSlot[] = allDiningSlots();

/** 排序用：入口、小分类在名单里的位置 */
export const slotOrder = (s: DiningSlot, outlets: readonly DiningOutletDef[] = DINING_OUTLETS): number => {
  const all = allDiningSlots(outlets);
  const i = all.findIndex((x) => x.outlet === s.outlet && x.group === s.group);
  return i < 0 ? all.length : i;
};

/**
 * 一道菜的点单分类（CF3）：后台设过的照设的（assigned）；没设的按默认归，从上往下第一条对上的——
 *   ① 价目分类正好是某一处的小分类（「餐饮」是店里菜品的统称，不算）→ 那一类；
 *   ② 价目分类带「果吧」→ 果吧；带「调酒」「鸡尾酒」→ 水吧 · 调酒；带「糖水」→ 水吧 · 糖水；带「酒」→ 餐厅 · 酒水；
 *   ③ 出品档口名带「果吧」→ 果吧；带「水吧」→ 水吧 · 手作饮料；
 *   ④ 价目分类带「饮品」「饮料」（不在水吧做的多是瓶装的）→ 餐厅 · 酒水；
 *   ⑤ 其余 → 餐厅 · 餐饮
 * 8.1.39：小分类可以在后台改（outlets）；默认要归的小分类名单里没有了（改过名单），归到那一处的第一个小分类。
 * 餐厅归的是第一个不是酒水的小分类：不知道是什么的菜当餐品，免得「仅酒水」的岗位点到、退到它（店主 2026-12-31）；名单里只剩酒水类时
 * 小分类留空（餐品都停售，它们的分类会从名单里去掉，已挂账的还在账上），也当餐品。要归酒水的归第一个酒水类
 */
export function diningSlotOf(
  i: { outlet: string | null; group: string | null; category: string | null; stationName?: string | null },
  outlets: readonly DiningOutletDef[] = DINING_OUTLETS,
): DiningSlot & { assigned: boolean } {
  const first = (outlet: DiningOutlet, drink = false) => {
    const { groups } = outletDef(outlet, outlets);
    if (outlet === 'restaurant' && !drink) return groups.find((g) => !isDrinkGroup(g)) ?? '';
    return (outlet === 'restaurant' ? groups.find(isDrinkGroup) : undefined) ?? groups[0] ?? '';
  };
  if (i.outlet && isDiningOutlet(i.outlet)) {
    const s = { outlet: i.outlet, group: i.group ?? '' };
    if (isValidSlot(s, outlets)) return { ...s, assigned: true };
    // 存的小分类配不上（以后改了小分类的名单）：归到这一处的第一个小分类
    return { outlet: i.outlet, group: first(i.outlet, isDrinkGroup(i.group ?? '')), assigned: true };
  }
  const at = (outlet: DiningOutlet, group: string) => ({ outlet, group: outletDef(outlet, outlets).groups.includes(group) ? group : first(outlet, isDrinkGroup(group)), assigned: false });
  const cat = (i.category ?? '').trim();
  if (cat !== '餐饮') for (const o of outlets) if (o.groups.includes(cat)) return at(o.key, cat);
  if (cat.includes('果吧')) return at('fruit', '');
  if (cat.includes('调酒') || cat.includes('鸡尾酒')) return at('water', '调酒');
  if (cat.includes('糖水')) return at('water', '糖水');
  if (cat.includes('酒')) return at('restaurant', '酒水');
  const station = (i.stationName ?? '').trim();
  if (station.includes('果吧')) return at('fruit', '');
  if (station.includes('水吧')) return at('water', '手作饮料');
  if (cat.includes('饮品') || cat.includes('饮料')) return at('restaurant', '酒水');
  return at('restaurant', '餐饮');
}

/**
 * 菜品管理里一道菜的点单分类：停售的菜存的小分类已经不在名单里（没有在售的菜用、从名单里去掉了，DISH_SKU_MATRIX 第 4.2 节）的，
 * 照存的写（不归到第一个小分类），上架时再加回名单；别的照 diningSlotOf。只给菜品管理与菜品表用，点单照 diningSlotOf
 */
export function dishSlotOf(
  i: { outlet: string | null; group: string | null; category: string | null; stationName?: string | null; active: boolean },
  outlets: readonly DiningOutletDef[] = DINING_OUTLETS,
): DiningSlot & { assigned: boolean } {
  const s = diningSlotOf(i, outlets);
  const stored = (i.group ?? '').trim();
  if (i.active || !s.assigned || s.outlet === 'fruit' || i.outlet !== s.outlet || !stored || stored === s.group) return s;
  return { ...s, group: stored };
}

/**
 * 这一处的名单里还有在售的菜用的小分类（照名单的先后）：没有在售的菜用的分类自动消失（DISH_SKU_MATRIX 第 4.2 节）。
 * keep 是这次要留着的（正在编辑的这道菜的分类）
 */
export function groupsInUse(
  list: readonly string[],
  dishes: readonly { outlet: DiningOutlet; group: string; active: boolean; deleted?: boolean }[],
  outlet: DiningOutlet,
  keep: readonly string[] = [],
): string[] {
  const used = new Set(dishes.filter((d) => d.active && !d.deleted && d.outlet === outlet).map((d) => d.group));
  return list.filter((g) => used.has(g) || keep.includes(g));
}

/** 按入口、小分类筛（台账、退菜记录、沽清列表）：不带入口为全部；带了入口、小分类为空为这一处全部 */
export const slotMatches = (s: DiningSlot, outlet: DiningOutlet | null, groups: readonly string[]): boolean => !outlet || (s.outlet === outlet && (groups.length === 0 || groups.includes(s.group)));

export interface KitchenStation {
  id: number;
  name: string;
  sortOrder: number;
  active: boolean;
  /** 挂在这个档口的在售菜品数 */
  itemCount: number;
  /** 餐厅第 2 批：上级档口（只一层：总档口下面挂分档口；空为没有上级） */
  parentId?: number | null;
  /** 菜品 SKU 表第 2 批（SM1）：属于哪一处，菜跟着主档口走 */
  outlet?: DiningOutlet;
  /** 餐厅第 1 批：这家店给档口配的出单打印机（空为不出纸单；档口全公司一套、打印机各店各配）与它现在怎样 */
  printerDeviceId?: number | null;
  printerName?: string | null;
  printerEnabled?: boolean | null;
  printerStatus?: DeviceStatus | null;
  printerStatusCode?: DeviceErrorCode | null;
}

/** 厨房屏上的一道菜（一条餐饮明细）：手牌客人的（牌号）或桌台的（桌号） */
export interface KitchenItem {
  id: number;
  /** 这道菜对应的账单明细（8.3.15：吧台撤已取走的饮品按它定位，不再按同名第几杯猜） */
  billLineId: number;
  orderNo: string;
  visitId: number | null;
  tagCode: string | null;
  zone: 'male' | 'female' | null;
  /** 桌台的菜（第二步）：开台与桌号；手牌客人的菜为 null */
  tableSessionId: number | null;
  tableName: string | null;
  guest: string;
  /** 菜品；手工下的临时项目（8.2.4）为空 */
  itemId: number | null;
  name: string;
  quantity: number;
  note: string;
  /** 小程序扫了桌上的码点的菜送到哪张桌（v0.7.28；空为送到客人手里） */
  deliverTo: string;
  /**
   * 平板刷手牌开的台（kind = tag）的菜：是哪一次开台的（deliverTo 写的是那张桌现在的桌名，转了台跟着变）；不是的为空。
   * tableCleared：那次开台已经清了台——客人走了，同一张桌再开的是下一拨（试营业前排查，2026-12-31）
   */
  tagSessionId?: number | null;
  tableCleared?: boolean;
  /** 前台开的台（tableSessionId）那次已经结束，桌子又开给了下一拨客人、或清好了台空着：没划掉的菜不再算这张桌现在的（试营业前排查，2026-12-31） */
  tableReused?: boolean;
  /** 这一样是免费的：水吧赠的那一杯、果吧免费供应的水果（撤单时要看得出哪一杯是赠的） */
  free?: boolean;
  /** 套餐下单当时含哪几样（8.1.15 菜品管理，每份套餐的份数）；不是套餐为空 */
  parts: DishPart[];
  status: KitchenStatus;
  stationId: number;
  stationName: string;
  rushCount: number;
  createdAt: string;
  startedAt: string | null;
  doneAt: string | null;
  servedAt: string | null;
  postedByName: string;
  /** 客人已结账离店 / 这桌已结账（还没上的菜请与前台确认后处理） */
  visitClosed: boolean;
  /** 8.2.30：等叫（服务员点「起菜」前不做）、加急、打包；出餐以后已经先上了几份 */
  hold?: boolean;
  urgent?: boolean;
  takeaway?: boolean;
  servedQty?: number;
  /** 8.2.30：菜品的点单分类（餐厅 / 水吧 / 果吧）；手工的临时项目为空。水吧的出品单能打杯贴 */
  outlet?: DiningOutlet | null;
  /** 厨房屏停用、餐厅的菜（不在水吧、果吧做的）（菜品 SKU 表第 2 批 2c，SM22）：出单就算已出餐，不标「出餐几分钟还没上」，催菜在档口打一张「催单」 */
  paper?: boolean;
  /** 整单备注、送达房号（8.1.15 块 B3；没有的为空） */
  orderNote: string;
  deliverRoom: string;
  /** 没有桌号、也没说送到哪的单：客人这会儿在哪张台位、哪张床位上（R201；试营业前排查，2026-12-31）；不在、已取的不带 */
  guestAt?: string | null;
  /** 8.3.46（吧台接口清单第 1 项）：这一单的取餐号（有水吧饮品的手牌客人的单才有；桌台的、果吧的、老的为空），一单的几杯同一个号 */
  pickupNo?: number | null;
  /** 水吧功能变更需求（2026-12-17）：这张取餐号在吧台叫过几次号（pickup_calls 的行数；没有取餐号的为 0），一单的几杯同一个数 */
  pickupCalls?: number;
  /** 8.3.46（后厨接口清单第 11 项）：退菜时间（没退的为空）；屏上「刚退的（别做了）」按它留 10 分钟 */
  cancelledAt?: string | null;
  /** 套餐在别的档口做的子项单（8.1.17 BW7）：主档口看得到各自做到哪了；不是套餐、老的出品单没有 */
  partTickets?: KitchenPartTicket[];
}

/** 子项单的状态（8.1.17）：待做 → 制作中 → 已出餐；退菜时已退 */
export type KitchenPartStatus = 'queued' | 'cooking' | 'done' | 'cancelled';
export const KITCHEN_PART_STATUS_LABELS: Record<KitchenPartStatus, string> = { queued: '待做', cooking: '制作中', done: '已出餐', cancelled: '已退' };

/** 套餐的一样在别的档口单独出的子项单（8.1.17 BW7） */
export interface KitchenPartTicket {
  id: number;
  name: string;
  /** 这一张一共几份（套餐份数 × 每份几份） */
  quantity: number;
  stationId: number;
  stationName: string;
  status: KitchenPartStatus;
  /** 包房套餐里这一道单独等叫着（2026-12-12，RS4）；没等叫的不带 */
  hold?: boolean;
}

/** 厨房屏上子项单的一张：哪一单的哪个套餐、给谁 */
export interface KitchenPartItem extends KitchenPartTicket {
  kitchenItemId: number;
  orderNo: string;
  comboName: string;
  /** 换过的：原来是哪一样 */
  swappedFrom: string | null;
  tagCode: string | null;
  tableName: string | null;
  guest: string;
  /** 套餐那一行的口味备注、整单备注 */
  note: string;
  orderNote: string;
  createdAt: string;
  startedAt: string | null;
  doneAt: string | null;
  visitClosed: boolean;
  /** 8.2.30：套餐那一张在等叫（服务员点「起菜」之前子项也不做）；2026-12-12 起包房套餐里这一道单独等叫着的也算 */
  hold: boolean;
}

export interface KitchenBoard {
  serverTime: string;
  businessDate: string;
  rules: DiningRules;
  stations: KitchenStation[];
  /** 今天还没上菜、没退的菜，以及今天上过菜 / 退过的最近一些（按下单时间） */
  items: KitchenItem[];
  /** 进厨房的菜品（含沽清状态），厨房屏的「沽清」页用 */
  dishes: MenuDish[];
  /** 套餐在别的档口做的子项单（8.1.17）：没做完的与今天最近做完、退了的 */
  parts?: KitchenPartItem[];
  today: { orders: number; dishes: number; served: number; cancelled: number; avgMinutes: number | null };
  /** 餐厅第 1 批（docs/DINING_BUFFET_ROOM.md 第 4 节）：没打出来的厨房单、档口打印机的问题 */
  print?: KitchenPrintAlerts;
}

/** 点单页的一道菜 */
export interface MenuDish {
  id: number;
  name: string;
  category: string;
  /** 默认价格档的单价（分） */
  price: number;
  stationId: number;
  stationName: string;
  /** null 为不限量，0 为沽清 */
  remaining: number | null;
  /** 点单分类（8.1.7）：在哪一处、哪个小分类（后台没设的按默认归） */
  outlet: DiningOutlet;
  group: string;
  /** 基础规格/容量（如 550ml、330ml/瓶；店主 2027-01-02，迁移 1207）；未填不带 */
  spec?: string;
  /**
   * 菜品管理（8.1.15，docs/DISHES_V8115.md）：可选的做法（不加钱，选了写进出品备注）、能点的加料（另起一行、备注写「配 某菜」）、
   * 套餐含哪几样（下单一行，出品单上列出来）。点单页的菜单才带，都没有的菜不带；厨房屏的沽清列表不带
   */
  methods?: string[];
  addons?: DishAddonOption[];
  /** 套餐含哪几样；8.1.17 起带价目项目与可换成的几样（BW7） */
  combo?: ComboPartOption[];
  /**
   * 8.1.17（docs/DISHES_V8117.md）：做法的分组与加价（有做法的菜带，名字与 methods 一样、同样的顺序）、做法的组（分了组的才带）。
   * 菜品 SKU 表第 3 批 3d（SM11）起一道菜一个售价，不再带各档的价（以前多档的菜点单时选档，BW5）
   */
  methodOptions?: DishMethodOption[];
  methodGroups?: DishMethodGroup[];
  /** 计价方式（8.1.39）：时价 / 杂项、称重的才带，点的时候填价、斤数；按价目的不带 */
  priceMode?: Exclude<PriceMode, 'fixed'>;
  /**
   * 售卖时段（8.1.39 R3）：设了的才带；offSale 为真是现在不在时段里（点单页灰掉、写着几点卖，下单会被拒绝 DISH_NOT_ON_SALE）。
   * 菜单 10 秒取一次，到点跟着变
   */
  saleWindows?: DishWindow[];
  offSale?: boolean;
  /**
   * 按餐段卖（菜单配置第 3a 批，MC8）：勾了的才带（'all' 为全天，其余为早午晚夜宵）；勾了餐段的 saleWindows 是这几个餐段此刻的起止，
   * 两餐之间的空档 offSale 为真
   */
  salePeriods?: SalePeriod[];
  /**
   * 餐饮菜单与包房套餐第 1 批（店主 2026-12-12 RS1、RS2，docs/DINING_ROOM_SETS.md 第 3.2 节）：限了分区（楼层）的菜才带，这家店的分区编号；
   * 点单页按桌所在分区或本机楼层只列这一层的菜。只有点单页的菜单（GET /api/dining/menu）带
   */
  zoneIds?: number[];
  /** 包房套餐（店主 2026-12-12，docs/DINING_ROOM_SETS.md 第 4 节）：适合几个人；包房套餐才带，只有点单页的菜单（GET /api/dining/menu）带 */
  roomSet?: RoomSet;
  /** 8.3.46（沽清接口清单第 1 项）：今天最后一次改沽清（谁、几点、改成多少）；只有厨房看板（GET /api/kitchen）带，今天没改过的为 null */
  limitChange?: DishLimitChange | null;
}

/** 今天最后一次改这道菜的沽清（审计 dish_limit_set）：remaining 为 null 是改回不限量（restoreAll 为真是一键恢复清掉的），0 是沽清 */
export interface DishLimitChange {
  at: string;
  /** 谁改的（账号显示名；账号删了的为空） */
  staffName: string | null;
  remaining: number | null;
  restoreAll: boolean;
}

export interface DiningMenu {
  rules: DiningRules;
  businessDate: string;
  dishes: MenuDish[];
  /** 自己点的多少分钟内能自己退（前台规则「店员自行更正时限」；8.0.8 退菜弹窗显示属于哪一档用） */
  selfVoidMinutes: number;
  /**
   * 餐饮菜单与包房套餐第 1 批（RS1、RS2）：这家店的分区（楼层），按后台排的顺序；点单页的「本机楼层」从在用的里选，
   * 停用的也在（停用以前开的台照旧在那个分区，照它列菜）
   */
  zones?: { id: number; name: string; active: boolean }[];
  /** 厨房屏停用时收不到纸单的档口（没绑打印机、本机打印）：点单页、桌台页提醒口头告诉厨房；没有为空（试营业前排查，2026-12-31） */
  noPaper?: import('./kitchen-print').KitchenNoPaper | null;
  /** 在用的出品档口与它属于哪一处：点单页 F6 临时项目选送到哪个档口（docs/FRONTLINE_ORDER_API.md 第 4 项） */
  stations?: { id: number; name: string; outlet: DiningOutlet }[];
}

/** 点单页按手牌找在店客人（服务员不一定有前台权限，只给点单需要的信息） */
export interface DiningGuest {
  visitId: number;
  tagCode: string;
  zone: 'male' | 'female';
  guest: string;
  /** 入场时刻（1205-13：点单、吧台滴手牌也看得到入场时间与在场时长） */
  checkedInAt: string;
  /** 这位客人点过、还没上的菜（可以催单、上菜、退菜） */
  pending: PendingDish[];
  /** 在住的客房（8.0.20 客房点餐）：有的话可以选「送到客房」，出品单上写房号；没住店是 null */
  roomNo: string | null;
  /**
   * 送到的那间房（deliverRoom）没开放的几处点单（试营业前排查，2026-12-31）：按房号下这几处的会被拒（ROOM_ORDER_CLOSED），选人那一刻就说；
   * byTag：改按手牌点能不能下（桌台开着时餐厅的菜要选桌台）。都开着的、不送房间的没有这一项
   */
  roomClosed?: { outlet: DiningOutlet; byTag: boolean }[];
  /** 是按手牌还是按房号找到的（按房号找到的默认送到客房） */
  via?: 'tag' | 'room';
  /** 送到哪间房（8.1.15 块 B3）：按房号找到的是那间房，手牌号、房号都填的是填的房号；没有为空 */
  deliverRoom?: string;
  /** 这张手牌开着的桌（平板刷手牌开的台）：点单页给他点的菜送到这张桌、账照旧记在手牌上；没开台为空（试营业前排查，2026-12-31） */
  table?: { sessionId: number; name: string; area: string } | null;
}

/** 点过、还没上的菜（出品单）：点单页、桌台详情上可以催单、上菜、退菜 */
export interface PendingDish extends Pick<KitchenItem, 'id' | 'billLineId' | 'name' | 'quantity' | 'note' | 'status' | 'rushCount' | 'createdAt' | 'hold' | 'urgent' | 'takeaway' | 'servedQty'> {
  /** 菜品（8.0.8 改单时放回购物车用）；手工下的临时项目（8.2.4）为空 */
  itemId: number | null;
  /** 这条明细的金额、谁什么时候点的（8.0.8，B02：退菜分级——小额直接退，超过的本人 15 分钟内 / 经理 / 当场授权） */
  amount: number;
  postedBy: number;
  postedAt: string;
  /** 8.1.17（BW8）：这道是加料时挂在哪一行主菜上；挂在这道菜上、还没退的加料（不管上没上），退菜时问要不要一起退 */
  addonOf?: number | null;
  /** 厨房屏停用、餐厅的菜（不在水吧、果吧做的）（菜品 SKU 表第 2 批 2c，SM22）：出单就算已出餐，催菜在档口打一张「催单」 */
  paper?: boolean;
  /** paper 的菜，这一单没有给它的档口出过纸单（没绑打印机、本机打印）：厨房不知道有这道，要口头说（试营业前排查，2026-12-31） */
  noTicket?: boolean;
  addons?: { billLineId: number; name: string; quantity: number; amount: number }[];
  /** 单独出的子项单（包房套餐的每一道、普通套餐在别的档口出的那几样；没退的），2026-12-12 起点菜单里一道道等叫 / 起菜；没有为 null */
  parts?: PendingPart[] | null;
}

/** 还没上的套餐里单独出的一道（子项单） */
export interface PendingPart {
  id: number;
  itemId: number;
  name: string;
  quantity: number;
  status: KitchenPartStatus;
  hold: boolean;
}

export interface DiningAdmin {
  rules: DiningRules;
  rulesUpdatedAt: string | null;
  rulesUpdatedBy: string | null;
  stations: KitchenStation[];
  /** 全部在售项目与所在档口（档口为 null 的不进厨房；需要技师的项目不进厨房） */
  items: {
    id: number;
    name: string;
    category: string;
    price: number;
    stationId: number | null;
    technicianRequired: boolean;
    /** 点单分类（8.1.7）：现在算在哪（slot），后台设过没有（slotAssigned：false 为按默认归的） */
    slot: DiningSlot;
    slotAssigned: boolean;
  }[];
  /** 餐厅第 1 批：档口可以选的出单打印机；打印方式是不是「本机打印」（是的话厨房单不出，ZB11） */
  printers?: KitchenPrinterOption[];
  printMode?: 'local' | 'network';
  /** 餐厅第 2 批：这家店的传菜方案与各自配的打印机 */
  pass?: KitchenPassConfig;
  /** 水吧果吧送房/平板总单（店主 2026-12-30）：包房、平板或桌台下单且含水吧/果吧商品时，合成一张总单打到哪台小票机 */
  barMaster?: BarMasterConfig;
  /** 水吧下单自动出杯贴（店主 2026-12-12）：这家店选的杯贴标签机；可以选的标签打印机 */
  cupLabels?: CupLabelConfig;
  labelPrinters?: KitchenPrinterOption[];
}

/** 水吧果吧送房/平板总单配置（按门店单独配） */
export interface BarMasterConfig {
  deviceId: number | null;
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** 餐厅第 2 批（ZB3、ZB15、ZB16）：这家店的传菜方案；打印机现在怎样看 printers 里同一台 */
export interface KitchenPassConfig {
  mode: KitchenPassMode;
  /** 方案「传菜口」：总档口（没有上级的档口）各配哪台 */
  passPrinters: { stationId: number; deviceId: number }[];
  /** 方案「区域」：各区域配哪台（area 为空串是「其他」） */
  areaPrinters: { area: string; deviceId: number }[];
  /** 可以配的区域：「餐饮设置 → 分区」里开着的分区（按排序；停用了但配过打印机的也列出来），加上本店桌台、打印机还在用的别的区名（「其他」另列） */
  areas: string[];
  /** 每存一次加 1：存的时候带上，对不上（别人先存了）拒绝 */
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

export const kitchenElapsed = (from: string, now: number) => Math.max(0, Math.floor((now - new Date(from).getTime()) / 60_000));

// ───────────── 第二步：桌台、开台与桌台结账（不洗浴的客人） ─────────────
//   · 桌台在后台「餐饮」里建（大厅 A1、包间 1……），停用不删除；
//   · 开台：不洗浴的客人在一张桌台上用餐，一桌一张账单，可登记人数、称呼与会员（会员可用储值结账）；
//   · 点单到桌台（只能点进厨房的菜），厨房屏显示桌号；转台要写原因；没有有效明细时可以撤台；
//   · 结账：收银在餐饮页结账，收款方式、储值、团购券、优惠授权、班次与前台结账相同；反结账在前台「结账记录」里，与手牌相同。

export const MAX_TABLE_NAME = 12;
export const MAX_TABLE_AREA = 12;
/** 桌台自己设的低消最多 ¥1,000,000（分；「新建桌台」与桌台批量导入同一个上限） */
export const MAX_TABLE_MIN_SPEND = 100_000_000;
/**
 * 桌台分区（8.1.7，CF5）：存在桌台的「区域」里，后台建桌、改桌时从这四个里选；
 * 原来写了别的区域的照旧（桌台页排在「其他区域」），接口照旧接受 12 个字以内的任何区域
 */
export const TABLE_ZONES = ['散桌', '景观包厢', '休闲水吧区', '休息果吧区'] as const;

/**
 * 菜单配置第 2 批（店主 2026-12-10 MC10、MC12，docs/MENU_CONFIG.md 第 3.6 节）：分区列表在后台「餐饮设置 → 分区」里
 * 加、改名、排序、停用；每个分区一个「自助餐」开关。升级时原来写死的四个（TABLE_ZONES）、桌台在用的别的区名、
 * 电子菜单里勾过的自助餐区都搬进来（迁移 924）。桌台照旧把分区名存在自己的「区域」里，改名时一起改。
 */
export interface DiningZone {
  id: number;
  name: string;
  sortOrder: number;
  /** 停用的分区里的桌不能开台、不能换台过去（已经开着的照旧） */
  active: boolean;
  /** 自助餐：开着的分区开台就是自助桌（开台时定、之后不变） */
  buffet: boolean;
  /** 这个分区里的桌（停用的桌也算）；有桌的分区不能删 */
  tableCount: number;
  /** 其中开着（用餐中）的桌 */
  openCount: number;
  /** 上架的菜里勾了这个出餐位置的几道（与菜品管理按它筛出来的同一个数）；升级前的服务端没有这一项 */
  dishCount?: number;
}

export interface DiningZonesAdmin {
  zones: DiningZone[];
  /** 桌台在用、不在列表里的区名（升级以后在库里直接改出来的那种）：后台提示「加进列表」 */
  unlisted: string[];
  /** 自助开关现在起不起作用：餐饮功能、桌台点单都开着才起作用 */
  buffetLive: boolean;
}

/** 一家店最多几个分区 */
export const MAX_DINING_ZONES = 30;
/** 一次最多合并结几桌 */
export const MAX_TABLES_PER_CHECKOUT = 10;

export interface DiningTable {
  id: number;
  name: string;
  /** 区域：大厅、包间、露台……（空为不分区） */
  area: string;
  seats: number;
  sortOrder: number;
  active: boolean;
  /** 8.1.39：低消（分，0 为不设）、服务费比例（万分之几，0 为不收；8.2.4 起空为跟门店默认）；后台桌台带，看板不带 */
  minSpend?: number;
  serviceFeeBp?: number | null;
  /** 8.2.4：包房的房型（空为不是包房）；后台桌台带 */
  roomTypeId?: number | null;
}

/** 拼台（8.1.39）：同一张桌上另外一拨客人的单；kind 同 TableSessionBrief（自助餐区拼的也是自助桌） */
export interface SharedTableBill {
  id: number;
  sessionNo: string;
  guests: number;
  guestLabel: string;
  amount: number;
  kind?: TableSessionBrief['kind'];
}

/** 桌台看板上的一桌（用餐中的开台） */
export interface TableSessionBrief {
  id: number;
  sessionNo: string;
  tableId: number;
  guests: number;
  guestLabel: string;
  memberId: number | null;
  memberName: string | null;
  openedAt: string;
  openedByName: string;
  /** 有效明细合计（分） */
  amount: number;
  lineCount: number;
  /** 还没上的菜（份） */
  pendingDishes: number;
  /** 并台（8.1.15 块 B1）：这桌并入了哪一次开台（主台）；不是附台为 null */
  mergedInto: number | null;
  /** 8.2.30 待催：最早一道下了单、还没出餐的菜的下单时刻（等叫的不算）；没有为 null。超过「多少分钟没出餐标红」就标待催 */
  oldestWaitingAt?: string | null;
  /**
   * 餐厅第 3 批：buffet 自助桌（菜不收钱、吃完清台不经收银），regular 收费台；
   * tag 平板手牌开的台（电子菜单第 E3 批：菜记在客人手牌上、离店一起结，桌台账单是空的，吃完 F9 清台）
   */
  kind?: 'regular' | 'buffet' | 'tag';
  /**
   * 手牌开的台（kind = tag，试营业前排查 2026-12-31）：现在是哪张手牌、客人是不是已经结账离店（离店了只能清台）；
   * 这种台的 amount、lineCount、pendingDishes 数的是这一桌记在手牌上的菜（桌台账单是空的）
   */
  tagCode?: string;
  tagLeft?: boolean;
}

export interface TablesBoard {
  serverTime: string;
  businessDate: string;
  /** 餐厅第 3 批：现在生效的自助餐区（菜单配置第 2 批起是开了自助的分区，餐饮功能与桌台点单都开着时）；这些区开的台是自助桌 */
  buffetAreas?: string[];
  /** 菜单配置第 2 批：分区按后台排的顺序（停用的也在，桌台页按它分组排；没有这一项的按原来写死的四个） */
  zones?: { name: string; active: boolean; buffet: boolean }[];
  /** shared：拼台（8.1.39）——同一张桌上另外几拨客人的单（各点各的、各结各的）；没拼台的为空 */
  tables: (DiningTable & TableStateInfo & { session: TableSessionBrief | null; shared?: SharedTableBill[] })[];
}

export interface TableSessionDetail {
  id: number;
  sessionNo: string;
  status: 'open' | 'settled' | 'cancelled';
  tableId: number;
  tableName: string;
  area: string;
  guests: number;
  guestLabel: string;
  member: { id: number; memberNo: string; name: string } | null;
  openedAt: string;
  openedByName: string;
  closedAt: string | null;
  closeReason: string | null;
  billId: number;
  billNo: string;
  amount: number;
  lines: import('./frontdesk').BillLine[];
  /** 这桌点过、还没上的菜 */
  pending: PendingDish[];
  moves: { fromTable: string; toTable: string; reason: string; operatorName: string; at: string }[];
  /** 并台（8.1.15 块 B1）：这桌并入了哪桌（附台）；并着哪几桌（主台），结账时一起结 */
  mergedInto: { sessionId: number; tableName: string } | null;
  merged: { sessionId: number; tableName: string; amount: number }[];
  /** 转挂账（8.1.39）：几点、原因；没转的为空。转了的桌台已空出来，只能结账 */
  parkedAt?: string | null;
  parkReason?: string | null;
  /** 餐厅第 4 批：转挂账的是哪一种——park 转挂账 / close 包房结单（客人还要加菜先撤销结单） */
  parkKind?: 'park' | 'close';
  /** 餐厅第 3 批：buffet 自助桌（菜不收钱、吃完清台不经收银），regular 收费台；tag 平板刷手牌开的台（明细是这一桌记在手牌账单上的菜，桌台账单是空的） */
  kind?: 'regular' | 'buffet' | 'tag';
  /**
   * 自助桌（kind = buffet，店主 2027-01-02 MX6）：这一桌另收费的酒水，记在各位客人的手牌账单上、离店一起结。
   * 桌台账单（lines、amount）里没有它们，这里只给看；要退到前台按手牌退。没有的不带
   */
  tagDrinks?: TableTagDrink[];
}

/** 自助桌上记在客人手牌上的一条酒水（加料各一条） */
export interface TableTagDrink {
  lineId: number;
  tagCode: string;
  name: string;
  quantity: number;
  /** 要付的（分，扣掉优惠的） */
  amount: number;
  status: 'active' | 'voided';
  /** 还差几份没上 */
  pending: number;
  postedAt: string;
}

/** 桌台结账前核对（只读） */
export interface TableCheckoutPreview {
  sessions: {
    sessionId: number;
    sessionNo: string;
    billId: number;
    tableName: string;
    guests: number;
    guestLabel: string;
    memberId: number | null;
    memberName: string | null;
    openedAt: string;
    lines: { id: number; name: string; quantity: number; amount: number }[];
    /** 菜钱（8.1.39 起不算结账时自动记的服务费、低消补足） */
    amount: number;
    /** 8.1.39：低消与服务费（结账时按这个记） */
    charge: TableCharge;
    /** 附台并入的那一次开台（8.1.15 块 B1）；结账时主台与附台一起结 */
    mergedInto: number | null;
  }[];
  /** 应收合计：菜钱 + 服务费（低消补足另算：勾了「补足低消」再加 minSpendShortfall） */
  totalAmount: number;
  /** 8.1.39：几桌一共差多少到低消（够了为 0） */
  minSpendShortfall: number;
  /** 这几桌登记的会员（可用储值支付），附余额 */
  members: CheckoutMember[];
  /** 这些会员的券（v0.7.20）：能抵多少，不能用的写原因 */
  storeCoupons?: import('./coupons').CheckoutCouponOption[];
  /** 桌台结账可人工优惠原价总额统一池（2026-12-27，WCP 四层级双封顶，不含服务费） */
  manualDiscountPool?: import('./line-discount').ManualDiscountPool;
  pricedAt: string;
  /** 还没上的菜：结账时只提醒 */
  dishes: { tableName: string; name: string; quantity: number; status: KitchenStatus }[];
}

export interface TablesAdmin {
  tables: (DiningTable & { sessionCount: number })[];
  /** 8.2.4：包房房型 */
  roomTypes: import('./dining-v8224').DiningRoomType[];
}

/** 小程序扫码点餐（第三期 3c）主线这一端的兜底：一单的份数与金额上限（N1，与 MP33 相同，待确认） */
export const MP_FOOD_ORDER_LIMITS = { maxQuantity: 20, maxTotalCents: 50_000 } as const;

/**
 * 账单一行最多几份（`bill_lines.quantity` 1–99，004 迁移的约束）：点单页、桌台点单、小程序扫码点餐的请求格式都按这个挡；
 * 一单要更多份就分几行（一单一共几份另按设置核对，例如扫码点餐的 N1 上限可调到 200）
 */
export const MAX_BILL_LINE_QUANTITY = 99;

/** 餐饮台账、退菜记录一次最多查几天（8.0.8，F13） */
export const MAX_DINING_LEDGER_DAYS = 92;

/** 餐饮台账的一行（8.0.8，B06）：一条餐饮明细 */
export interface DiningLedgerRow {
  id: number;
  businessDate: string;
  postedAt: string;
  tagCode: string;
  tableName: string;
  name: string;
  /** 价目分类（导出的「价目分类」，与日结的部门对得上） */
  category: string;
  /** 点单分类（8.1.7）：台账的「分类」 */
  outlet: DiningOutlet;
  group: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  status: 'active' | 'voided';
  voidReason: string | null;
  kitchenStatus: KitchenStatus | null;
  postedByName: string;
  /** 8.1.15 块 B2：类型（正常 / 退菜 / 赠送 / 折扣）；退菜的审批方式与审批人、责任岗位（审计里记的，升级前退的没有） */
  kind: LedgerKind;
  approvalText: string | null;
  blame: VoidBlame | null;
}

export interface DiningLedger {
  from: string;
  to: string;
  /** 这段时间里出现过的分类（筛选用） */
  categories: string[];
  rows: DiningLedgerRow[];
  /** 合计：份数、金额只算有效的；已退的另列 */
  totals: { lines: number; quantity: number; amount: number; voidedLines: number; voidedAmount: number };
  /** 退菜率（8.1.15 块 B2）：按日期、分类筛完、类型筛之前的那一批算 */
  voidRate: LedgerVoidRate;
}

/** 退菜记录的一行（8.0.8，B02） */
export interface DishVoidRow {
  id: number;
  name: string;
  quantity: number;
  amount: number;
  voidReason: string | null;
  voidedAt: string;
  voidedByName: string;
  postedByName: string;
  tagCode: string;
  tableName: string;
  /** 怎么批的：小额直接退 / 本人 15 分钟内 / 经理 / 当场授权（授权人） */
  approvalText: string;
  /** 点单分类（8.1.7）：退菜记录的「分类」 */
  outlet: DiningOutlet;
  group: string;
}

// ───────────── 8.1.7：点菜单（小票可视化，docs/DINING_V817.md 第 6 节） ─────────────

/** 点菜单上一道菜的样子：已上、未上（待做）、制作中、已出餐（还没上）、已退 */
export type ReceiptLineState = 'served' | 'waiting' | 'cooking' | 'done' | 'voided';

export const RECEIPT_STATE_LABELS: Record<ReceiptLineState, string> = {
  served: '已上',
  waiting: '未上',
  cooking: '制作中',
  done: '已出餐',
  voided: '已退',
};

/**
 * 这一处做好了还要不要再记一下「已上 / 已取」（水吧功能变更需求第 2 条，店主 2026-12-17 定果吧同水吧）：
 * 水吧、果吧做好了先进「待取餐」，客人取走（果吧送到）再按空格记已取，不跟后台「出餐即算上菜」走；
 * 别的出品口照后台的规则（trackServed）
 */
export const servedTrackedFor = (outlet: DiningOutlet | null | undefined, trackServed: boolean): boolean => trackServed || outlet === 'water' || outlet === 'fruit';

/**
 * 一道菜算哪一样（CF9）：明细作废了或出品单退了 → 已退；没有出品单（不进厨房）→ 已上；
 * 已上菜 → 已上；已出餐：要服务员点「上菜」时算已出餐（还没上），不要时算已上；制作中；待做 → 未上
 */
export function receiptLineState(lineStatus: 'active' | 'voided', kitchen: KitchenStatus | null, trackServed: boolean): ReceiptLineState {
  if (lineStatus === 'voided' || kitchen === 'cancelled') return 'voided';
  if (kitchen === null || kitchen === 'served') return 'served';
  if (kitchen === 'done') return trackServed ? 'done' : 'served';
  return kitchen === 'cooking' ? 'cooking' : 'waiting';
}

export interface DiningReceiptLine {
  billLineId: number;
  name: string;
  outlet: DiningOutlet;
  group: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  note: string;
  /** 套餐下单当时含哪几样（8.1.15；不是套餐、没进厨房的为空） */
  parts: DishPart[];
  kitchenStatus: KitchenStatus | null;
  state: ReceiptLineState;
}

/** 一次下单（同一张出品单号；不进厨房的明细按同一次挂账） */
export interface DiningReceiptOrder {
  /** 第几次下单（从 1 起，按下单时间） */
  seq: number;
  orderNo: string | null;
  postedAt: string;
  postedByName: string;
  lines: DiningReceiptLine[];
  /** 整单备注、送达房号（8.1.15 块 B3；没有的为空） */
  orderNote: string;
  deliverRoom: string;
  /** 8.3.46（吧台接口清单第 1 项）：这一单的取餐号（有水吧饮品的手牌客人的单才有；桌台的、果吧的、老的为空），一单的几杯同一个号 */
  pickupNo?: number | null;
  /** 8.3.46（后厨接口清单第 11 项）：退菜时间（没退的为空）；屏上「刚退的（别做了）」按它留 10 分钟 */
  cancelledAt?: string | null;
  /** 水吧取餐号（8.2.19）：这一单有水吧饮品的才有；token 是小票二维码里查进度的编号 */
  pickup?: { no: number; token: string } | null;
}

export interface DiningReceipt {
  kind: 'table' | 'tag';
  /** 开台 id（桌台）或来访 id（手牌客人） */
  id: number;
  /** 桌号或手牌号 */
  title: string;
  /** 桌台分区（区域）；手牌客人为空 */
  zone: string;
  guest: string;
  /** 人数（手牌客人为 null） */
  guests: number | null;
  openedAt: string;
  /** 已经结账、撤台或离店（只读） */
  closed: boolean;
  serverTime: string;
  /** 出餐后还要服务员点「上菜」（为 false 时已出餐即算已上） */
  trackServed: boolean;
  orders: DiningReceiptOrder[];
  /** 份数：有效的、已上、还没上（未上 + 制作中 + 已出餐）、已退；金额只算有效的 */
  totals: { quantity: number; served: number; waiting: number; voided: number; amount: number };
}

/**
 * 同组客人的点单汇总（福田店整改 CY-01，2026-11-26）：同一组（同行组 / 联牌）的每位客人点过的餐饮（退掉的不算），
 * 每道菜的单价、份数、金额，与全组的合计。没有同组的就只有这一位
 */
export interface DiningGroupSummary {
  /** 同行组编号；这位客人没有同组为 null */
  groupId: number | null;
  members: {
    visitId: number;
    tagCode: string;
    guest: string;
    /** 已经结账离店的（照样列出，只读） */
    closed: boolean;
    lines: { billLineId: number; name: string; unitPrice: number; quantity: number; amount: number; state: ReceiptLineState }[];
    quantity: number;
    amount: number;
  }[];
  quantity: number;
  amount: number;
}

/** 杯贴（8.2.30，CM-21）：一单的饮品一杯一张 */
export interface CupLabels {
  prints?: Partial<Record<'compact' | 'portrait', import('./print-design').PrintLayout>>;
  orderNo: string;
  /** 8.2.19 水吧的取餐号；没有为 null */
  pickupNo: number | null;
  /** 「手牌 A012」「桌 A1」 */
  where: string;
  deliverRoom?: string;
  createdAt: string;
  total: number;
  labels: { name: string; note: string; seq: number; drinkUrl?: string }[];
}
