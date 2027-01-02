// 菜品 SKU 表（店主 2026-12-14《菜品SKU-模版》，docs/DISH_SKU_MATRIX.md、docs/PENDING_DECISIONS.md SM1–SM26）：
// 一道菜 = 表里一行（SKU 编码、菜名、分类、出餐时间、出餐位置、厨房档口、售价）。菜品管理里导出、改、上传；
// 上传先核对、列变更清单，确认后一次生效，能整份退回上一份。页面与服务端共用这里的列名、勾选与售价的写法。

import { MEAL_PERIOD_KEYS, type MealPeriodKey } from './dining-meals';
import type { DiningOutlet } from './dining';

/** 工作表名（照店主的模板） */
import type { TierPrice } from './catalog';

export const DISH_SHEET_NAME = 'SKU餐段矩阵';
export const DISH_SHEET_NOTES_NAME = '说明';
export const DISH_SHEET_FILE = '菜品SKU表.xlsx';
/** 一次最多传多少行 */
export const MAX_DISH_SHEET_ROWS = 2000;

/** 出餐时间四列（照模板写「早、中、晚、宵夜」）；四个都勾 = 全天 */
export const DISH_SHEET_MEALS: readonly { key: MealPeriodKey; label: string }[] = [
  { key: 'breakfast', label: '早' },
  { key: 'lunch', label: '中' },
  { key: 'dinner', label: '晚' },
  { key: 'supper', label: '宵夜' },
];
/** 出餐位置的最后一列：房态中心的房间（康美房、休息房、客房）里点（SM4） */
export const DISH_SHEET_ROOMS = '其他包房';

/** 表的说明与上传弹窗里写的：自助位置那几列勾了是什么意思（店主 2027-01-02 MX6，酒水按 isBuffetExtraChargeSlot 认） */
export const DISH_SHEET_BUFFET_NOTE = '自助位置勾了的菜免费；餐厅的酒水勾了也照原价另收费，记在客人手牌上；没勾的不能点';

/** 新菜的价目分类按出品口给（SM12：券的适用范围、部门营业额按它；菜品管理不显示这一格） */
export const NEW_DISH_CATEGORY: Record<DiningOutlet, string> = { restaurant: '餐饮', water: '水吧', fruit: '果吧' };

/** 点单分类（表里的「分类」）不许带的字：空格、冒号 */
export const DISH_GROUP_BAD = /[:：\s]/;
/** 厨房档口三列：档口1 是主档口，档口2、档口3 是同时出单档口 */
export const DISH_SHEET_STATIONS = ['档口1', '档口2', '档口3'] as const;

/** 表头第二行的固定列（出餐位置那几列按门店的分区名单生成，夹在中间） */
export const DISH_SHEET_HEAD = { code: 'SKU编码', name: '菜品名称', group: '分类', price: '售价(元)', spec: '规格/容量' } as const;

/** 勾选格认的写法（√、✓、1 都认；大小写、全角都算） */
const CHECKED = new Set(['√', '✓', '✔', '☑', '1', '１', 'y', 'yes', '是', '有', 'v', 'x', '×']);
export const isCheckedCell = (raw: string): boolean => CHECKED.has(raw.trim().toLowerCase());
/** 勾选格里写了别的（不是空、也不是勾）：核对时报出来，免得写了「否」当成勾 */
export const isBlankCell = (raw: string): boolean => raw.trim() === '' || ['否', '无', '0', '０', 'n', 'no', '-', '—'].includes(raw.trim().toLowerCase());

/** 售价一格：空着 = 待定价（null）；「12」「12.5」「¥12.50」都认，最多两位小数；看不懂为 NaN */
export function parseSheetPriceCell(raw: string): number | null {
  const t = raw.replace(/[¥￥元,，\s]/g, '');
  if (t === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return Number.NaN;
  const [int, dec = ''] = t.split('.');
  return Number(int) * 100 + Number(dec.padEnd(2, '0'));
}
/** 售价最多多少（分）：一道菜一万元以内 */
export const MAX_DISH_SHEET_PRICE = 1_000_000;
export const priceCellText = (cents: number | null): string => (cents === null ? '' : (cents / 100).toFixed(2).replace(/\.?0+$/, ''));

/** 水吧饮品的两列（温度、糖度）与可选的自定义规格列（表的最后，只填水吧的饮品；docs/WATER_DRINKS.md） */
export const DISH_SHEET_WATER = [
  { key: 'temp', head: '温度' },
  { key: 'sugar', head: '糖度' },
] as const;
/** 水吧饮品自定义规格与制作标签列（选填，老表没有这一列时不动原有自定义规格） */
export const DISH_SHEET_WATER_EXTRA = '自定义规格';
/** 只导出水吧饮品的那一份表的文件名 */
export const DISH_SHEET_WATER_FILE = '水吧饮品表.xlsx';

/** 表里一行（整理过的样子；上传核对、留底、退回都用它）。售价单位分 */
export interface DishSheetRow {
  /** 表里第几行（从 1 起，照 Excel 的行号；留底的、退回的没有意义） */
  row: number;
  /** 商品库的 SKU 编码；新菜空着，上传后发号 */
  code: string;
  /** 留底时记下的菜（导出、上传前的那一张）：退回上一份按它对，不靠编码 */
  itemId?: number;
  name: string;
  group: string;
  /** 勾了的出餐时间（四个都勾 = 全天） */
  meals: MealPeriodKey[];
  /** 勾了的出餐位置（分区名；不含「其他包房」） */
  zones: string[];
  rooms: boolean;
  /** 档口1（主档口）的名字 */
  station: string;
  /** 同时出单档口：档口2、档口3 两格里写的，「面点（饼）」拆成名字与做什么 */
  coStations: { name: string; task: string }[];
  /** 售价（分）；null = 待定价 */
  price: number | null;
  /** 基础规格/容量（如 550ml、330ml/瓶；店主 2027-01-02，迁移 1207）：undefined = 老表没有这一列（不改）；空串 = 清空 */
  spec?: string;
  /**
   * 水吧饮品的温度、糖度（店主 2026-12-15，docs/WATER_DRINKS.md）：一格的标准写法「正常冰/少冰/去冰」，空 = 这杯不设；
   * 没有这一项（undefined）= 表里没有这一列（以前导出的表、以前的留底）或不是水吧的菜：不改
   */
  temp?: string;
  sugar?: string;
  /** 水吧饮品的自定义规格组与制作标签（如「杯型（必选）：中杯/大杯+4；去奶盖」）：undefined = 老表没有这一列或不是水吧（不改）；空串 = 清空 */
  extraSpecs?: string;
  /** 只在升级 918 以前的留底里有：那时的几档价（分）。退回时并成一个售价（有标准价留标准价，没有的留最便宜的一档，SM11）；新的留底不再写 */
  tierPrices?: TierPrice[];
}

export const mealsText = (meals: readonly MealPeriodKey[]): string =>
  meals.length === MEAL_PERIOD_KEYS.length
    ? '全天'
    : DISH_SHEET_MEALS.filter((m) => meals.includes(m.key))
        .map((m) => m.label)
        .join('、') || '（没勾）';
export const coStationsText = (list: readonly { name: string; task: string }[]): string => list.map((c) => (c.task ? `${c.name}（${c.task}）` : c.name)).join('、');
export const locationsText = (r: Pick<DishSheetRow, 'zones' | 'rooms'>): string => [...r.zones, ...(r.rooms ? [DISH_SHEET_ROOMS] : [])].join('、') || '（没勾）';

/** 一处问题指的是哪一格：上传弹窗里就地给那一格的输入框改（店主 2026-12-15「应该在这个弹窗里全部都弄好」，SM43） */
export type DishSheetField = 'code' | 'name' | 'group' | 'meals' | 'zones' | 'station' | 'co' | 'price' | 'spec' | 'temp' | 'sugar' | 'extraSpecs';

/** 一处问题：哪一行、哪道菜、什么问题（有一处整份不生效） */
export interface DishSheetIssue {
  row: number;
  name: string;
  message: string;
  /** 改哪一格能解决；没有 = 弹窗里改不了（表头、权限、整份的） */
  field?: DishSheetField;
}

/**
 * 在上传弹窗里就地改的一行（SM43）：只改这一次上传，选的文件不动。给了的格子换掉表里的那一格（写法和表里一样：
 * 售价写元，温度、糖度用「/」隔开）；skip = 这一行不要了（不新加、不改；它对上的菜表里没有了，照 SM21 停售）
 */
export interface DishSheetFix {
  row: number;
  skip?: boolean;
  code?: string;
  name?: string;
  group?: string;
  meals?: MealPeriodKey[];
  zones?: string[];
  rooms?: boolean;
  station?: string;
  /** 档口2、档口3（同时出单档口），最多两个 */
  co?: { name: string; task: string }[];
  price?: string;
  spec?: string;
  temp?: string;
  sugar?: string;
  extraSpecs?: string;
}
/** 一次最多就地改多少行 */
export const MAX_DISH_SHEET_FIXES = 500;

/** 变更清单的一项 */
export type DishSheetChangeKind = 'new' | 'update' | 'stop' | 'resume';
export const DISH_SHEET_CHANGE_LABELS: Record<DishSheetChangeKind, string> = { new: '新增', update: '修改', stop: '停售（表里没有）', resume: '重新上架' };
export interface DishSheetChange {
  kind: DishSheetChangeKind;
  /** 表里第几行；停售的（表里没有）为 null */
  row: number | null;
  code: string;
  name: string;
  /** 改了什么：「售价 18 → 20」「出餐位置 3楼自助餐厅 → 3楼自助餐厅、2楼零点」 */
  details: string[];
  /** 导出以后又在菜品管理里改过（SM20：以表为准） */
  editedSinceExport?: boolean;
  /** 停售的那道菜（弹窗里点「留着在售」用，SM43） */
  itemId?: number;
}

/** 上传预览（只读）：有问题的整份不生效；没问题的列变更清单，确认后带着 rows 与 digest 提交 */
export interface DishSheetPreview {
  fileName: string;
  /** 整理过的行（提交时原样带回） */
  rows: DishSheetRow[];
  issues: DishSheetIssue[];
  /** 提醒（不拦）：出餐位置第 2 批起才按表核对、算不出来的那几样 */
  notes: DishSheetIssue[];
  changes: DishSheetChange[];
  counts: Record<DishSheetChangeKind, number> & { unchanged: number };
  /** 表里涉及的几处（只看这几处：只传餐厅的行时水吧、果吧一道不动，SM21） */
  outlets: DiningOutlet[];
  /** 行的先后（点单页的先后）变了的道数 */
  reordered: number;
  /** 点单分类名单要改成的样子（哪一处变了才有） */
  groups: Partial<Record<'restaurant' | 'water', string[]>>;
  /** 表里「说明」页记的导出时间（导出以后又在页面上改过的标出来，SM20）；提交时原样带回 */
  exportedAt: string | null;
  /** 表里没有、点了「留着在售」的菜（SM43）：不停售；提交时把编号原样带回 */
  kept: { itemId: number; code: string; name: string }[];
  /** 就地改时选的：在用的档口、表里的出餐位置（不含「其他包房」） */
  stations: string[];
  zoneNames: string[];
  digest: string;
}

/** 提交上传：预览给的整理过的行与摘要 */
export interface DishSheetApplyResult {
  uploadId: number;
  changed: number;
  counts: DishSheetPreview['counts'];
}

/** 上传记录（菜品管理「上传记录」里列） */
export interface DishSheetUpload {
  id: number;
  kind: 'upload' | 'rollback';
  fileName: string;
  summary: string;
  staffName: string;
  createdAt: string;
  rolledBackAt: string | null;
  rolledBackBy: string | null;
  /** 现在能不能退回（最近一次、没退过的上传） */
  canRollback: boolean;
}

/**
 * 点单分类名单跟表走：表里分类的先后和名单一致，只把新分类插在表里它前一个分类的后面；
 * 先后不一致，表里的在前、名单里其余的照原先后接在后面。这里只排先后、不删；上传时再去掉没有在售的菜用的（planSheet，第 4.2 节）。
 */
export function mergeGroups(now: readonly string[], fromSheet: readonly string[]): string[] {
  const known = fromSheet.filter((g) => now.includes(g));
  const sameOrder = known.every((g, n) => n === 0 || now.indexOf(known[n - 1]!) < now.indexOf(g));
  if (!sameOrder) return [...fromSheet, ...now.filter((g) => !fromSheet.includes(g))];
  const out = [...now];
  fromSheet.forEach((g, n) => {
    if (out.includes(g)) return;
    out.splice(n === 0 ? 0 : out.indexOf(fromSheet[n - 1]!) + 1, 0, g);
  });
  return out;
}
