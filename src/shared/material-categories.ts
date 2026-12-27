// 物品分类与管法（店主 2026-12-25，docs/DEPT_ASSETS.md 第 2.1 节）：门店分类表的大类、小类，和每个小类「怎么管」。前后端共用。
// 管法决定要不要填耗用、坏了怎么走、成本什么时候算；物料先看自己单独改的，再看小类的，都没有按「消耗」。

export const MANAGE_MODES = ['consume', 'durable', 'goods', 'linen'] as const;
export type ManageMode = (typeof MANAGE_MODES)[number];

export const MANAGE_MODE_LABELS: Record<ManageMode, string> = {
  consume: '消耗',
  durable: '耐用',
  goods: '商品',
  linen: '布草',
};

/** 一句话说清这种管法平时怎么办（选管法时、分类表里显示） */
export const MANAGE_MODE_HINTS: Record<ManageMode, string> = {
  consume: '用掉了填耗用，坏了报损；设了用料的出品时自动扣',
  durable: '不用填耗用，坏了、丢了报损',
  goods: '卖出时自动扣，不用填耗用；坏了报损',
  linen: '送洗、收回、报废都在布草洗涤里办',
};

/** 还没归类、也没单独改的按消耗管：原来什么都能填耗用，不让谁突然填不了 */
export const DEFAULT_MANAGE_MODE: ManageMode = 'consume';

/** 这样东西实际怎么管：单独改的 → 小类的 → 消耗 */
export function effectiveManageMode(own: ManageMode | null | undefined, ofCategory: ManageMode | null | undefined): ManageMode {
  return own ?? ofCategory ?? DEFAULT_MANAGE_MODE;
}

/** 要不要填耗用（部门自己记「用掉了」）：只有消耗的要（DA2） */
export const takesConsumption = (mode: ManageMode): boolean => mode === 'consume';
/** 能不能在库存里报损：布草在布草洗涤里报废 */
export const takesDamage = (mode: ManageMode): boolean => mode !== 'linen';

/** 小类编码四位数字，前两位是大类 */
export const CATEGORY_CODE_RE = /^[0-9]{4}$/;
export const majorCodeOf = (code: string): string => code.slice(0, 2);
/** 归类以后写进物料文字分类的样子：树状下拉、导出和旧接口照旧按「大类/小类」认 */
export const categoryText = (c: { majorName: string; name: string }): string => `${c.majorName}/${c.name}`;

export interface MaterialCategory {
  id: number;
  code: string;
  majorName: string;
  name: string;
  /** 具体释义、包含内容：门店导入自己的分类表时带进来，选小类时显示 */
  definition: string;
  contents: string;
  manageMode: ManageMode;
  active: boolean;
  version: number;
}

/** 物料的文字分类最多 16 个字：「大类/小类」要放得下 */
export const CATEGORY_TEXT_MAX = 16;
/** SKU 编码 = 小类四位 + 流水四位（店主 2026-12-26，门店《SKU 录入》表）：1–9999，同一个小类里不重复 */
export const MATERIAL_SERIAL_DIGITS = 4;
export const ISSUED_CODE_RE = /^[0-9]{8}$/;
/**
 * 是不是已经按现在的规则发过的编码：八位数字，前四位是分类表里有的小类（停用的也算）。
 * 发过的不能手工改，只在换小类时由系统换成新小类的（店主 2026-12-27「修改分类就生成新的SKU编码」）；换掉的旧编码都留着搜得到
 */
export const isIssuedCode = (code: string, categoryCodes: ReadonlySet<string>): boolean => ISSUED_CODE_RE.test(code) && categoryCodes.has(code.slice(0, 4));
/**
 * 归到这个小类不用另外发号的编码：现在的就是这个小类的，或以前在这个小类用过的（换回来时拿回原号，贴过的标签又对得上）。
 * 都没有是 null，要发新号
 */
export const ownCodeIn = (m: { code: string; formerCodes?: readonly string[] | undefined }, categoryCode: string): string | null =>
  [m.code, ...[...(m.formerCodes ?? [])].reverse()].find((c) => ISSUED_CODE_RE.test(c) && c.startsWith(categoryCode)) ?? null;

/** 「分类与编码」页的一行：多带有几样 SKU（有 SKU 的小类编码不能改） */
export interface MaterialCategoryRow extends MaterialCategory {
  /** 在用的 SKU 几样 */
  skuCount: number;
  /** 连停用的一起几样 */
  skuTotal: number;
}

export interface MaterialCategoryList {
  rows: MaterialCategoryRow[];
  /** 还没归类的 SKU（在用的 / 连停用的） */
  unclassified: { active: number; total: number };
}

/** 还没归类的一样 SKU（只列在用的） */
export interface UnclassifiedItem {
  id: number;
  code: string;
  name: string;
  specification: string;
  /** 原来的文字分类，'' = 没填 */
  category: string;
  /** 按名称和原来的分类猜的小类，要人核对过才写；没把握的是 null */
  suggestedId: number | null;
}

/** 一次最多归多少样 */
export const ASSIGN_MAX_ITEMS = 10_000;

/** 分类操作（增改、导入、归类）的结果：opId 是那条审计记录 */
export interface MaterialCategoryOpResult {
  opId: number;
  /** 改到的小类几个（归类时是 0） */
  categories: number;
  /** 跟着改到的 SKU 几样 */
  materials: number;
  /** 归类时一起换了编码的几样（增改、导入小类时是 0） */
  recoded: number;
}

export const CATEGORY_IMPORT_MAX_ROWS = 500;
export const CATEGORY_IMPORT_TEMPLATE_FILE = '物品分类表.xlsx';
export interface CategoryImportRow {
  row: number;
  code: string;
  majorName: string;
  name: string;
  manageMode: ManageMode;
  action: 'create' | 'update' | 'unchanged';
  /** 改了什么，如「名称：蔬菜 → 蔬菜类」 */
  changes: string[];
}
export interface CategoryImportPreview {
  fileName: string;
  rowCount: number;
  rows: CategoryImportRow[];
  issues: { row: number; label: string; message: string }[];
  /** 导入前看一眼的（大类改名、停用的照旧停用……） */
  notices: string[];
  createCount: number;
  updateCount: number;
  unchangedCount: number;
  /** 改名会跟着改分类文字的 SKU 几样 */
  materialCount: number;
  /** 这份预览的摘要：写入时带上，这期间分类表变了就要重新预览 */
  digest: string;
}
