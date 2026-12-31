// 商品库（店主 2026-12-11，docs/PRODUCT_LIBRARY.md）：全部消费类目的统一建档——一级类目、SKU 编码规则、自动归类。前后端共用。
//
// 现状：能卖、能记到账单上的东西散在十来张表里（消费项目、票种、餐段、价目表条目、充值套餐、次卡、券、管家套餐……），
// 只有价目表那一块有编码（MD / YL / FX / CP / AM + 顺序号，迁移 660），别的都没有，分类各写各的一段字。
// 商品库不替换这些表（开单、结账照旧从原来的地方取价），在它们上面加一层登记：每样东西一个编码、一个类目，
//   · 编码 = 一级类目前缀（两位大写字母）+ 顺序号（至少 4 位），发出去不变、不重用；价目表已经发的编码原样沿用，同一个前缀共用一套计数；
//   · 类目最多三级，类目编码 = 上一级编码 + 「-」+ 两位序号（AM、AM-01、AM-01-02），与 SKU 编码长得不一样；
//   · 归类先按这里的规则自动归，归不了的进「待建档」，人归过类的不再自动动它。

import { halfClockCents, type ClockKind } from './catalog';
import { MASSAGE_SECTIONS } from './price-catalog';
import { TECH_TIER_LABELS } from './technicians';

// ───────────── 编码 ─────────────

/** SKU 编码：两位大写字母 + 4–6 位数字（与价目表项目编码同一个格式，迁移 660 的 CHECK） */
export const SKU_CODE_RE = /^[A-Z]{2}[0-9]{4,6}$/;
/** 一级类目前缀：两位大写字母 */
export const SKU_PREFIX_RE = /^[A-Z]{2}$/;
/** 第 n 号 → 编码：前缀 + 至少 4 位顺序号（过了 9999 接着往上数，最多 6 位） */
export const skuCode = (prefix: string, n: number): string => `${prefix}${String(n).padStart(4, '0')}`;
/** 编码的一级类目前缀 */
export const skuPrefixOf = (code: string): string => code.slice(0, 2);
export const SKU_MAX_NO = 999_999;

/** 档位后缀：一样东西有几档价（标准 / 专业 / 资深）时，对外要区分到档的写成「编码-档位号」，不另取号 */
export const TIER_SUFFIX = { standard: '1', professional: '2', premium: '3' } as const;
export const tierSkuCode = (code: string, tier: keyof typeof TIER_SUFFIX): string => `${code}-${TIER_SUFFIX[tier]}`;

/**
 * 加单钟（半个项目）的后缀（店主 2026-12-15）：只有双钟项目有——专业加单钟 -4、资深加单钟 -5，只有「标准」价的旧项目标准加单钟 -6
 * （-1 到 -5 都占了，接着往下排），价格按这一档的一半（halfClockCents）。
 * 单钟项目只能整个项目加钟，没有这几个编码；也不另取号，跟档位号一样写在 SKU 编码后面（AM0012-4）
 */
export const HALF_CLOCK_SUFFIX = { professional: '4', premium: '5', standard: '6' } as const;
export const halfClockSkuCode = (code: string, tier: keyof typeof HALF_CLOCK_SUFFIX): string => `${code}-${HALF_CLOCK_SUFFIX[tier]}`;

/** 商品分到档的一行：编码（分档的带档位号）、叫法、价格；half 是双钟项目的加单钟（半价） */
export interface ProductCodeRow {
  code: string;
  label: string;
  cents: number;
  half: boolean;
}

/**
 * 一样商品分到档的编码（导出的「分档明细」与档案抽屉用同一份）：
 *   · 几档价的每一档「编码-档位号」（-1 标准、-2 专业、-3 资深），只有一个价的就是 SKU 编码本身；
 *   · 双钟项目再加每一档的加单钟（专业 -4、资深 -5、标准 -6），价格是那一档的一半；叫法按档（标准 / 专业 / 资深），不照「售价」
 */
export function productCodeRows(p: Pick<LibraryProduct, 'skuCode' | 'prices' | 'clock'>): ProductCodeRow[] {
  if (!p.skuCode) return [];
  const code = p.skuCode;
  const full = p.prices.map((t) => ({
    code: p.prices.length > 1 && t.tier in TIER_SUFFIX ? tierSkuCode(code, t.tier as keyof typeof TIER_SUFFIX) : code,
    label: t.label,
    cents: t.cents,
    half: false,
  }));
  if (p.clock !== 'double') return full;
  const half = p.prices
    .filter((t) => t.tier in HALF_CLOCK_SUFFIX)
    .map((t) => ({
      code: halfClockSkuCode(code, t.tier as keyof typeof HALF_CLOCK_SUFFIX),
      label: `${TECH_TIER_LABELS[t.tier as keyof typeof HALF_CLOCK_SUFFIX]}加单钟（半个项目）`,
      cents: halfClockCents(t.cents),
      half: true,
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
  return [...full, ...half];
}

/**
 * 不能当一级类目前缀的两位字母：系统里的单号前缀（入库 RK、采购 CG、需求 XQ……单号是「前缀 + 日期 + 流水」，
 * 格式不一样、不会真撞，但同两个字母放在一起容易看错），与留给 ERP 的物料 WL、供应商 GY、报价 SK。
 */
export const SKU_RESERVED_PREFIXES: readonly string[] = [
  'BC', 'BG', 'BX', 'BY', 'CB', 'CD', 'CG', 'CK', 'DB', 'FK', 'FQ', 'FS', 'GD', 'GY', 'HB', 'HF', 'HK', 'HT', 'HX', 'JZ', 'KP', 'KT', 'LC', 'LF', 'LP', 'LS',
  'PD', 'PF', 'PL', 'PT', 'QF', 'RC', 'RK', 'RZ', 'SK', 'SQ', 'SY', 'TC', 'TD', 'TE', 'TK', 'TP', 'TX', 'WL', 'XJ', 'XQ', 'XT', 'YJ', 'YY', 'ZC', 'ZD', 'ZP',
]; // prettier-ignore

// ───────────── 类目 ─────────────

export const CATEGORY_MAX_LEVEL = 3;
/** 一级下面自动排号用 01–98；99 留给「其他」 */
export const CATEGORY_OTHER_NO = '99';
export const CATEGORY_MAX_CHILDREN = 98;
/** 一级下面 01–20 留给内置的二级（以后程序补新的内置类目不会和门店自己加的撞号），门店加的二级从 21 起；三级从 01 起 */
export const CATEGORY_BUILTIN_RESERVED = 20;
export const CATEGORY_NAME_MAX = 16;
export const CATEGORY_NOTE_MAX = 100;
export const PRODUCT_NOTE_MAX = 100;
/** 一次最多归类多少样 */
export const FILE_BATCH_MAX = 500;

/** 下一级类目的编码：上一级编码 + 「-」+ 两位序号 */
export const childCategoryCode = (parentCode: string, no: number | string): string => `${parentCode}-${String(no).padStart(2, '0')}`;
/** 类目编码属于哪个一级 */
export const categoryRootOf = (code: string): string => code.slice(0, 2);
/** 类目名查重的键：不分大小写、不管空格 */
export const categoryNameKey = (name: string): string => name.replace(/\s+/g, '').toLowerCase();

export interface ProductRootDef {
  /** 一级类目前缀，也是一级类目的编码 */
  prefix: string;
  name: string;
  /** 取号计数用哪一行（price_item_code_counters.sheet）：价目表已有的五个板块沿用原来那一行，新的一级用 p_ + 小写前缀 */
  counterKey: string;
  /** 这一类放什么 */
  scope: string;
  /** 内置的二级类目：[两位序号, 名称] */
  children: readonly (readonly [string, string])[];
}

/** 新加的一级类目的取号计数键 */
export const counterKeyOf = (prefix: string): string => `p_${prefix.toLowerCase()}`;

/**
 * 内置的一级类目与二级类目。前五个是价目表 2026-12-10 已经在用的前缀（店主定的，发出去的编码不改），后五个是这次补齐的。
 * 顺序就是页面与导出的顺序。门店可以再加二级、三级，也可以加新的一级（另选两位字母）；内置的不能停用。
 */
export const PRODUCT_ROOTS: readonly ProductRootDef[] = [
  {
    prefix: 'MD',
    name: '门票浴资',
    counterKey: 'store',
    scope: '入场门票、夜间票与时段票、按餐段卖的餐票、全场服务费',
    children: [['01', '门票'], ['02', '夜间票与时段票'], ['03', '餐票'], ['04', '服务费'], ['99', '其他入场']], // prettier-ignore
  },
  {
    prefix: 'AM',
    name: '康美理疗',
    counterKey: 'massage',
    scope: '按摩、SPA、中医、面护、头疗、助浴、护理、泡池等要技师或专人做的项目',
    children: [...MASSAGE_SECTIONS.map((name, i) => [String(i + 1).padStart(2, '0'), name] as const), ['10', '泡池'], ['99', '其他康美']],
  },
  {
    prefix: 'CP',
    name: '餐饮出品',
    counterKey: 'dish',
    scope: '餐厅的菜品与酒水、水吧、果吧，凡是档口出品的',
    children: [['01', '餐厅菜品'], ['02', '餐厅酒水'], ['03', '水吧'], ['04', '果吧'], ['99', '其他餐饮']], // prettier-ignore
  },
  {
    prefix: 'FX',
    name: '房间包厢',
    counterKey: 'room',
    scope: '按间、按时收费的房：康美房、休息房、客房、轰趴房、餐饮包房',
    children: [['01', '康美与休息房型'], ['02', '客房'], ['03', '轰趴房'], ['04', '餐饮包房'], ['99', '其他房间']], // prettier-ignore
  },
  {
    prefix: 'YL',
    name: '休闲娱乐',
    counterKey: 'entertainment',
    scope: '畅玩券与按台、按时收费的娱乐设施',
    children: [['01', '畅玩券'], ['02', '娱乐设施'], ['99', '其他娱乐']], // prettier-ignore
  },
  {
    prefix: 'SP',
    name: '零售商品',
    counterKey: counterKeyOf('SP'),
    scope: '拿走就算卖出的实物：泳衣、洗护、烟酒小食、纪念品',
    children: [['01', '零售'], ['02', '杂项'], ['99', '其他零售']], // prettier-ignore
  },
  {
    prefix: 'HY',
    name: '会员卡项',
    counterKey: counterKeyOf('HY'),
    scope: '卖给会员的储值与次数：充值套餐、次卡',
    children: [['01', '充值套餐'], ['02', '次卡'], ['99', '其他卡项']], // prettier-ignore
  },
  {
    prefix: 'TG',
    name: '套餐团购',
    counterKey: counterKeyOf('TG'),
    scope: '几样东西打包卖的：管家部的团队套餐、平台团购套餐',
    children: [['01', '管家套餐'], ['02', '平台团购'], ['99', '其他套餐']], // prettier-ignore
  },
  {
    prefix: 'YH',
    name: '优惠券',
    counterKey: counterKeyOf('YH'),
    scope: '发给客人抵钱、打折、兑换的券，与签赠',
    children: [['01', '代金券'], ['02', '折扣券'], ['03', '兑换券'], ['04', '签赠'], ['05', '买一赠一券'], ['99', '其他券']], // prettier-ignore
  },
  {
    prefix: 'QT',
    name: '其他收费',
    counterKey: counterKeyOf('QT'),
    scope: '没有单独档案、结账时系统或前台加上去的钱：低消补差、包厢费、赔偿、超时加收、手动金额',
    children: [['01', '系统加收'], ['02', '赔偿与补收'], ['99', '其他']], // prettier-ignore
  },
];

const ROOT_BY_PREFIX = new Map(PRODUCT_ROOTS.map((r) => [r.prefix, r]));
export const productRoot = (prefix: string): ProductRootDef | undefined => ROOT_BY_PREFIX.get(prefix);
/** 一级类目的「其他」那一格：归不到更细的先放这里 */
export const otherCategoryCode = (prefix: string): string => childCategoryCode(prefix, CATEGORY_OTHER_NO);

// ───────────── 来源 ─────────────

/** 一样商品的档案在哪张表里 */
export const PRODUCT_SOURCE_KINDS = [
  'service_item',
  'ticket_type',
  'meal_period',
  'price_entry',
  'recharge_plan',
  'count_card_type',
  'coupon_template',
  'group_package',
  'builtin',
  'room_category',
] as const;
export type ProductSourceKind = (typeof PRODUCT_SOURCE_KINDS)[number];
export const PRODUCT_SOURCE_LABELS: Record<ProductSourceKind, string> = {
  service_item: '消费项目',
  ticket_type: '门票',
  meal_period: '餐段餐价',
  price_entry: '全品类价目表',
  recharge_plan: '充值套餐',
  count_card_type: '次卡',
  coupon_template: '券',
  group_package: '管家套餐',
  builtin: '系统收费',
  // 房间价格表 5d-3（JG27）：一个房型一个编码，类目跟组头
  room_category: '房间价格表',
};

/** 没有单独档案的收费（结账时系统加的、前台手动加的）：固定这几样，各占一个编码，账单上的每一种钱都对得上一样商品 */
export const BUILTIN_PRODUCTS: readonly { key: string; name: string; category: string; spec: string }[] = [
  { key: 'charge:min_spend', name: '低消补差', category: 'QT-01', spec: '桌台、包厢没吃到最低消费，结账时自动补的差额' },
  { key: 'charge:room_fee', name: '包厢费', category: 'QT-01', spec: '按间收费的餐饮包厢，结账时自动加' },
  { key: 'charge:meal_extra', name: '餐段另收', category: 'QT-01', spec: '票不含这一餐时，餐厅入口登记后结账另收的餐费' },
  { key: 'charge:leisure_extra', name: '随票娱乐费', category: 'QT-01', spec: '畅玩券不含的娱乐项目，随门票一起结' },
  { key: 'fee:lost_tag', name: '手牌遗失赔偿', category: 'QT-02', spec: '手牌丢了按前台规则收的赔偿' },
  { key: 'fee:overtime', name: '超时加收', category: 'QT-02', spec: '在店超过门票时长后的加收' },
  { key: 'fee:manual', name: '手动金额', category: 'QT-99', spec: '前台手动加的一笔钱（没有对应项目）' },
];

/** 自动归类要看的几样（各来源给得出哪样给哪样） */
export interface ProductFacts {
  kind: ProductSourceKind;
  /** 消费项目的分类那段字 */
  category?: string;
  /** 价目表落到消费项目上的分类码（massage.03、dish.1.xxxx、ent.pass……） */
  catalogCategoryCode?: string | null;
  technicianRequired?: boolean;
  /** 是菜品：有出品档口、不要技师 */
  dish?: boolean;
  diningOutlet?: string | null;
  diningGroup?: string;
  /** 票种是时段票（夜间票） */
  night?: boolean;
  /** 价目表条目的种类（service_fee、room_type、party_room、dining_room……）与工作表 */
  priceKind?: string;
  priceSheet?: string;
  /** 券：代金 / 折扣 / 兑换，是不是签赠 */
  couponKind?: string;
  gift?: boolean;
  /** 系统收费：直接写好的类目 */
  builtinCategory?: string;
  /** 价格表的房型：组头的商品类目（没设的照 @shared/room-groups 的默认），JG27 */
  roomCategory?: string;
  /** 唯一按摩项目分类的商品库二级类目编码（item_room_groups.product_category_code，MC3） */
  roomGroupProductCategoryCode?: string | null;
}

const DRINK_WORDS = /酒|饮料|饮品|茶|咖啡/;
const WATER_BAR_WORDS = /水吧|手作|糖水|调酒|鸡尾酒|饮品|饮料|奶茶|咖啡/;
const MASSAGE_BY_NAME = new Map<string, string>([
  ...MASSAGE_SECTIONS.map((name, i) => [name, childCategoryCode('AM', i + 1)] as const),
  ['康养', 'AM-01'],
  ['头疗', 'AM-05'],
  ['足疗', 'AM-06'],
  ['采耳', 'AM-06'],
  ['小项', 'AM-07'],
]);
const EXTRA_MASSAGE_CODE_MAP: Record<string, string> = { '11': 'AM-01', '12': 'AM-05', '13': 'AM-06', '14': 'AM-06', '15': 'AM-07', '16': 'AM-01' };

const PRICE_SHEET_PREFIX: Record<string, string> = { store: 'MD', entertainment: 'YL', room: 'FX', dish: 'CP', massage: 'AM' };
const COUPON_CATEGORY: Record<string, string> = { cash: 'YH-01', discount: 'YH-02', exchange: 'YH-03', bogo: 'YH-05' };

/** 菜品归到餐饮出品的哪一格：水吧、果吧按出品口；餐厅的按小类分菜品与酒水；没分出品口的按分类里的字猜 */
function dishCategory(f: ProductFacts): string {
  const text = `${f.diningGroup ?? ''} ${f.category ?? ''}`;
  if (f.diningOutlet === 'water') return 'CP-03';
  if (f.diningOutlet === 'fruit') return 'CP-04';
  if (f.diningOutlet === 'restaurant') return DRINK_WORDS.test(f.diningGroup ?? '') ? 'CP-02' : 'CP-01';
  if (/果吧|水果|鲜果/.test(text)) return 'CP-04';
  if (WATER_BAR_WORDS.test(text)) return 'CP-03';
  if (/酒/.test(text)) return 'CP-02';
  return 'CP-01';
}

/** 价目表落下来的分类码 → 类目 */
function byCatalogCode(code: string): string | null {
  const massage = /^massage\.(\d{2})$/.exec(code);
  if (massage) {
    const mapped = EXTRA_MASSAGE_CODE_MAP[massage[1]!];
    if (mapped) return mapped;
    return Number(massage[1]) >= 1 && Number(massage[1]) <= MASSAGE_SECTIONS.length ? `AM-${massage[1]}` : 'AM-99';
  }
  if (code.startsWith('dish.')) return 'CP-01';
  if (code === 'ent.pass') return 'YL-01';
  if (code.startsWith('ent.')) return 'YL-02';
  if (code === 'store.ticket') return 'MD-01';
  if (code === 'store.night') return 'MD-02';
  if (code === 'store.meal') return 'MD-03';
  if (code === 'store.fee') return 'MD-04';
  if (code.startsWith('store.')) return 'MD-99';
  if (code.startsWith('room.')) return 'FX-01';
  return null;
}

/** 消费项目的分类那段字 → 类目（认不出为空） */
function byCategoryText(category: string): string | null {
  const c = category.trim();
  if (!c) return null;
  for (const [name, code] of MASSAGE_BY_NAME) if (c.includes(name)) return code;
  if (c.includes('泡池') || c.includes('私汤')) return 'AM-10';
  if (/康美|按摩|理疗|足浴|足疗|采耳|推拿|保健/.test(c)) return 'AM-99';
  if (/入场|门票|浴资|洗浴/.test(c)) return 'MD-99';
  if (/娱乐|休闲|游戏|电竞|棋牌|台球/.test(c)) return 'YL-02';
  if (/杂项/.test(c)) return 'SP-02';
  if (/零售|商品|超市|小卖|百货|用品/.test(c)) return 'SP-01';
  if (/果吧|水果|鲜果/.test(c)) return 'CP-04';
  if (WATER_BAR_WORDS.test(c)) return 'CP-03';
  if (/酒/.test(c)) return 'CP-02';
  if (/餐|菜|小吃|主食|烧烤|自助/.test(c)) return 'CP-01';
  if (/客房|住宿/.test(c)) return 'FX-02';
  if (/房|包厢|包间|开台/.test(c)) return 'FX-99';
  return null;
}

/**
 * 自动归类：返回类目编码（二级），认不出返回 null（进「待建档」，等人归类）。
 * 顺序：价目表落下来的分类码 → 菜品（有出品档口）→ 要技师的 → 分类那段字。
 */
export function classifyProduct(f: ProductFacts): string | null {
  switch (f.kind) {
    case 'ticket_type':
      return f.night ? 'MD-02' : 'MD-01';
    case 'meal_period':
      return 'MD-03';
    case 'recharge_plan':
      return 'HY-01';
    case 'count_card_type':
      return 'HY-02';
    case 'group_package':
      return 'TG-01';
    case 'coupon_template':
      if (f.gift) return 'YH-04';
      return COUPON_CATEGORY[f.couponKind ?? ''] ?? 'YH-99';
    case 'builtin':
      return f.builtinCategory ?? 'QT-99';
    case 'room_category':
      return f.roomCategory || 'FX-99';
    case 'price_entry': {
      if (f.priceKind === 'service_fee') return 'MD-04';
      if (f.priceKind === 'room_type') return 'FX-01';
      if (f.priceKind === 'party_room') return 'FX-03';
      if (f.priceKind === 'dining_room') return 'FX-04';
      if (f.priceKind === 'play_pass') return 'YL-01';
      const prefix = PRICE_SHEET_PREFIX[f.priceSheet ?? ''];
      return prefix ? otherCategoryCode(prefix) : null;
    }
    case 'service_item': {
      if (f.roomGroupProductCategoryCode && /^AM-[0-9]{2}(-[0-9]{2})?$/.test(f.roomGroupProductCategoryCode)) return f.roomGroupProductCategoryCode;
      const fromCatalog = f.catalogCategoryCode ? byCatalogCode(f.catalogCategoryCode) : null;
      if (fromCatalog && !(fromCatalog === 'CP-01' && f.dish)) return fromCatalog;
      if (f.dish) return dishCategory(f);
      if (fromCatalog) return fromCatalog;
      const fromText = byCategoryText(f.category ?? '');
      if (f.technicianRequired) return fromText?.startsWith('AM-') ? fromText : 'AM-99';
      return fromText;
    }
  }
}

/** 编码已经有了（价目表发的）：类目得在同一个一级下面，规则归到别的一级的放回这个一级的「其他」 */
export const categoryForCode = (code: string, classified: string | null): string =>
  classified && categoryRootOf(classified) === skuPrefixOf(code) ? classified : otherCategoryCode(skuPrefixOf(code));

// ───────────── 页面与接口的数据 ─────────────

export interface LibraryCategory {
  id: number;
  code: string;
  parentId: number | null;
  level: number;
  prefix: string;
  name: string;
  note: string;
  sortOrder: number;
  active: boolean;
  builtin: boolean;
  version: number;
}

export interface LibraryProduct {
  id: number;
  /** 还没建档（归不了类）的为空 */
  skuCode: string | null;
  /** 编码是谁发的：price 价目表的项目编码（跟着价目表走）/ library 商品库取的号 */
  codeOrigin: 'price' | 'library' | null;
  /** 换过一级类目以前用的编码（作废留档，搜得到） */
  formerCodes: string[];
  categoryId: number | null;
  /** 人归过类：自动归类不再动它 */
  categoryLocked: boolean;
  sourceKind: ProductSourceKind;
  sourceKey: string;
  name: string;
  /** 规格一句：时长、单位、几次、说明 */
  spec: string;
  /** 价格一句（「¥199.00」「专业 ¥499.00 / 资深 ¥599.00」「待定价」） */
  priceText: string;
  /** 分档的价（导出到档用；只有一个价的一项，没有价的为空） */
  prices: { tier: string; label: string; cents: number }[];
  /**
   * 钟型（要技师的项目才有，店主 2026-12-15）：标了单钟 / 双钟的按标的，没标的按时长与单双钟分界（itemClockCategory）；
   * 双钟项目在分档编码里多出加单钟的 -4、-5、-6（productCodeRows）。别的商品为空
   */
  clock?: ClockKind | null;
  /** 在原来的档案里是不是在用 */
  active: boolean;
  /** 原来的档案已经删掉了（编码留着、不重用） */
  gone: boolean;
  /** 去哪一页改名称、价格、上下架 */
  link: string | null;
  /** 建档备注（商品库自己的一句话，不影响开单） */
  note: string;
  version: number;
}

export interface ProductLibrary {
  categories: LibraryCategory[];
  products: LibraryProduct[];
}

export interface ProductSyncResult {
  /** 新建档并发了编码的 */
  coded: number;
  /** 新登记、归不了类、还没编码的 */
  pending: number;
  /** 跟着价目表换了编码的 */
  recoded: number;
  /** 原来的档案删掉了、标成已删的 */
  gone: number;
  /** 现在一共还有多少待建档 */
  pendingTotal: number;
}

export const PRODUCT_CHANGE_ACTIONS = ['register', 'file', 'recode', 'link', 'gone', 'back', 'note'] as const;
export type ProductChangeAction = (typeof PRODUCT_CHANGE_ACTIONS)[number];
export const PRODUCT_CHANGE_LABELS: Record<ProductChangeAction, string> = {
  register: '建档',
  file: '归类',
  recode: '换码',
  link: '对上档案',
  gone: '档案已删',
  back: '档案恢复',
  note: '改备注',
};

export interface ProductChange {
  id: number;
  skuId: number;
  action: ProductChangeAction;
  name: string;
  skuCode: string | null;
  /** 一句话：「建档 AM0012 · 康美理疗 / SPA」「AM-02 SPA → AM-03 中医」「QT0003 → SP0007」 */
  text: string;
  staffName: string | null;
  createdAt: string;
}

/** 类目的全名：「康美理疗 / SPA」 */
export function categoryPath(categories: readonly LibraryCategory[], id: number | null): string {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const names: string[] = [];
  for (let c = id === null ? undefined : byId.get(id); c; c = c.parentId === null ? undefined : byId.get(c.parentId)) names.unshift(c.name);
  return names.join(' / ');
}

/** 一个类目和它下面所有级的编号（筛选、数件数用） */
export function categorySubtree(categories: readonly LibraryCategory[], id: number): Set<number> {
  const out = new Set<number>([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of categories) {
      if (c.parentId !== null && out.has(c.parentId) && !out.has(c.id)) {
        out.add(c.id);
        grew = true;
      }
    }
  }
  return out;
}

/** 搜商品：编码（含以前用过的）、名称、规格，不分大小写、不管空格 */
export function matchesProduct(p: Pick<LibraryProduct, 'skuCode' | 'formerCodes' | 'name' | 'spec'>, q: string): boolean {
  const k = q.replace(/\s+/g, '').toLowerCase();
  if (!k) return true;
  return [p.skuCode ?? '', ...p.formerCodes, p.name, p.spec].some((s) => s.replace(/\s+/g, '').toLowerCase().includes(k));
}

// ───────────── 编码规则（页面「编码规则」、导出的第一张表、docs/PRODUCT_LIBRARY.md 写的是同一份） ─────────────

export const PRODUCT_RULES: readonly { title: string; lines: readonly string[] }[] = [
  {
    title: 'SKU 编码',
    lines: [
      '编码 = 一级类目前缀（两位大写字母）+ 顺序号（四位起，0001–9999，满了自动升到五位、六位）。例：AM0012、CP0131、SP0003。',
      '编码由系统自动发，不能手填、不能改。一个前缀只有一套计数，全公司共用，发过的号不回头、不重用。',
      '编码只表示「它是哪一样东西」，不带价格、规格、二级类目的意思：改名、改价、上下架、换二级类目，编码都不变。',
      '一样东西有几档价（标准 / 专业 / 资深）时不另发编码，对外要分到档就写「编码-档位号」：-1 标准、-2 专业、-3 资深。例：AM0012-2。',
      '双钟项目可以半个项目半个项目加钟（加单钟），半个项目也不另发编码，写「编码-4」专业加单钟、「编码-5」资深加单钟，只有标准价的旧项目写「编码-6」标准加单钟，价格是这一档的一半。例：AM0012-4。单钟项目只能整个项目加，没有 -4、-5、-6。',
      '原来的档案删了，编码留在商品库里标「档案已删」，不给别的东西用。',
      '价目表（全品类价目表导入）发的项目编码就是 SKU 编码，原样沿用；别的来源的由商品库取号，两边共用同一套计数，不会发出两个一样的。',
    ],
  },
  {
    title: '类目',
    lines: [
      '类目最多三级。一级的编码就是 SKU 编码的前缀（AM）；下一级在上一级后面加「-」和两位序号（AM-01、AM-01-02）。',
      '每个一级下面的 99 是「其他」：系统认不出该放哪一格的先放这里。01–20 留给内置的二级，门店自己加的二级从 21 起。',
      '类目能改名、能停用（内置的不能停用），不能删，编码建了不改。',
      '商品在同一个一级下面换类目，编码不变；换到另一个一级，要确认后换一个新编码，原来的编码作废留档、照样搜得到。价目表发的编码跟着价目表的板块走，不能换一级。',
    ],
  },
  {
    title: '建档',
    lines: [
      '新商品照旧在各自的页面建（全品类价目表导入、消费项目、菜品、门票、充值套餐、次卡、券、管家套餐），保存后商品库马上自动登记、自动归类、发编码。',
      '系统认不出类目的进「待建档」，不发编码，等人归类时才取号。',
      '人归过类的商品，系统不再自动挪动；没归过的，来源改了（比如菜从餐厅挪到水吧）会自动换到同一个一级下面对应的那一格。',
      '商品库管编码与类目；名称、价格、上下架在原来的页面改，消费项目也可以用商品库的「导入」成批改，商品库里每一行都能点过去。',
    ],
  },
  {
    title: '导入',
    lines: [
      '商品库「导出」的「商品清单」就是导入的表：改完原样导回来；新商品在最后加一行，登记号与 SKU 编码留空。先预览，再导入。',
      '已有的按登记号或 SKU 编码（以前的编码也认）对上；格子空着是不改，备注、某一档价格写「无」是清掉。',
      '所有商品都能改类目与备注；消费项目（康美、零售等）还能改名称、价格、在用 / 停用，与后台价目的保存同一套规矩（对接了全品类价目表的不改价）；菜也只改类目与备注，名称、价格、上下架在「餐饮 → 菜品管理」改；门票、充值套餐、次卡、券、管家套餐的名称、价格、状态在各自的页面改。「导入能改」一列写着每一行能改什么。',
      '新商品放在康美理疗、零售商品或门店自己加的一级下面的，导入时建成消费项目、马上发编码；菜品、门票、充值套餐、券等有自己的必填项，在各自的页面建（菜从全品类价目表的「零点菜品」导入），保存后自动进商品库。',
      '有问题的行跳过、别的照导，预览上逐行写明；有换到另一个一级类目（要换编码）的，勾了「确认换编码」才导。',
    ],
  },
];

// ───────────── 导入（店主 2026-12-11：在商品库里用一张 Excel 建商品、改商品，docs/PRODUCT_LIBRARY.md 第 7 节） ─────────────

/** 导出的「商品清单」就是导入的表：改完原样导回来；新商品在最后加一行，登记号与 SKU 编码留空 */
export const PRODUCT_SHEET = '商品清单';
export const PRODUCT_SHEET_COLUMNS = [
  '登记号',
  'SKU 编码',
  '类目编码',
  '一级类目',
  '二级类目',
  '三级类目',
  '名称',
  '规格',
  '价格',
  '标准价',
  '专业价',
  '优选价',
  '状态',
  '档案在哪',
  '编码谁发的',
  '以前的编码',
  '备注',
  '导入能改',
] as const;
/** 价格列（元）：标准、专业、优选（要技师的项目叫资深，表头写「资深价」也认）；空着不改，写「无」去掉这一档 */
export const PRODUCT_TIER_COLUMNS = { standard: '标准价', professional: '专业价', premium: '优选价' } as const;
export const PRODUCT_SHEET_CLEAR = '无';
export const PRODUCT_IMPORT_MAX_ROWS = 5000;

/**
 * 在商品库导入里能新建的：放在这几个一级下面（或门店自己加的一级）的新商品，建成消费项目（康美的要技师，泡池除外）。
 * 别的一级有自己的必填项（出品档口、票种时段、充值赠金、券的面值……），在各自的页面建，保存后自动进商品库
 */
export const PRODUCT_CREATE_ROOTS: readonly string[] = ['AM', 'SP'];
/** 不在商品库导入里新建的一级：到哪里建 */
export const PRODUCT_CREATE_ELSEWHERE: Record<string, string> = {
  MD: '门票在「价目与套餐 → 门票」建，餐票在「餐饮 → 餐段」，服务费在「全品类价目表」',
  CP: '菜品在「餐饮 → 菜品」新建或用「导入」（要选出品口、小类、档口）',
  FX: '房型、轰趴房、餐饮包房在「全品类价目表」建',
  YL: '畅玩券与娱乐设施在「全品类价目表」建',
  HY: '充值套餐在「价目与套餐 → 充值套餐」建，次卡在「价目与套餐 → 门票」',
  TG: '管家套餐在管家部「团队预订」里建',
  YH: '券在「券」里建，签赠在「签赠」里建',
  QT: '系统收费是固定的几样，不新建',
};
/** 新商品建成消费项目时要不要技师：康美理疗下面的要（泡池不要） */
export const createNeedsTechnician = (categoryCode: string): boolean => categoryRootOf(categoryCode) === 'AM' && !categoryCode.startsWith('AM-10');

/** 导入里一样商品能改什么（导出的「导入能改」一列） */
export type ProductEditable = 'all' | 'no_price' | 'no_name_price' | 'dish' | 'library' | 'note';
export const PRODUCT_EDITABLE_TEXT: Record<ProductEditable, string> = {
  all: '类目、名称、价格、状态、备注',
  // 菜品理顺第 4c 批（店主 2026-12-13 LS1）：菜只在「餐饮 → 菜品管理」改，商品库导入只改它自己的类目、备注
  dish: '类目、备注（菜的名称、价格、状态在「餐饮 → 菜品管理」改）',
  no_price: '类目、名称、状态、备注（价格在全品类价目表改）',
  no_name_price: '类目、状态、备注（名称、价格在全品类价目表改）',
  library: '类目、备注（名称、价格、状态在原来的页面改）',
  note: '备注（档案已删）',
};

export interface ProductImportIssue {
  row: number;
  message: string;
}

export interface ProductImportChange {
  row: number;
  action: 'create' | 'update';
  name: string;
  /** 现在的编码（新建的、待建档的为空：导入时取号） */
  skuCode: string | null;
  /** 改什么：「类目 AM-01 康疗 → AM-02 SPA」「名称 a → b」「标准 ¥1.00 → ¥2.00」「在用 → 停用」「备注 → …」 */
  fields: string[];
  /** 换到另一个一级类目：会换新编码（原来的作废留档） */
  recode?: boolean;
  /** 没用上的格子、提醒 */
  notes?: string[];
}

export interface ProductImportPreview {
  fileName: string;
  rowCount: number;
  createCount: number;
  updateCount: number;
  unchangedCount: number;
  /** 换一级类目、要换编码的 */
  recodeCount: number;
  /** 有问题的行跳过、别的照导 */
  issues: ProductImportIssue[];
  changes: ProductImportChange[];
  /** 生效时带回：预览以后商品库或这些商品变过就拒绝，请重新预览 */
  planHash: string;
}

export interface ProductImportResult {
  created: number;
  updated: number;
  /** 新发编码的（新建的与原来待建档的） */
  coded: number;
  recoded: number;
  /** 有问题跳过的行 */
  skipped: number;
}
