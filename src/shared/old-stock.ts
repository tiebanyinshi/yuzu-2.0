// 旧货入库、旧货出库（店主 2026-12-24、2026-12-26，docs/OLD_STOCK.md）：库管把以前进的货、领走的货补录进系统的临时入口。
// 「进货领用都录」：录完剩下的就是总仓现有的，最后盘点一次对准。
// 名称怎么对上系统里的物料、表格的列和日期怎么认，页面与服务端用同一份：页面边填边提示，服务端确认时再核对一遍。

import { guessCategoryCode } from './category-guess';
import { nameSimilarity } from './material-similar';

export const OLD_STOCK_MAX_ROWS = 1000;
export const OLD_STOCK_LINES_PER_DOC = 100;
/** 库管分不清小类的先给临时编号：LS-0001 起；采购选好小类以后换成正式编码 */
export const TEMP_CODE_PREFIX = 'LS-';

/** in 旧货入库（以前进的货）；out 旧货出库（以前领走的） */
export type OldStockWay = 'in' | 'out';
export const OLD_STOCK_TEMPLATE_FILES: Record<OldStockWay, string> = { in: '旧货入库表格.xlsx', out: '旧货出库表格.xlsx' };

export type OldStockCol = 'name' | 'unit' | 'qty' | 'spec' | 'price' | 'date' | 'dept' | 'category' | 'location' | 'code' | 'note';
export const OLD_STOCK_COLS: Record<OldStockWay, readonly OldStockCol[]> = {
  in: ['name', 'unit', 'qty', 'spec', 'price', 'date', 'category', 'location', 'code'],
  out: ['name', 'unit', 'qty', 'spec', 'dept', 'date', 'code', 'note'],
};
/** 少了这三列录不了 */
export const OLD_STOCK_MUST: readonly OldStockCol[] = ['name', 'unit', 'qty'];
export const OLD_STOCK_COL_LABELS: Record<OldStockCol, string> = {
  name: '名称',
  unit: '单位',
  qty: '数量',
  spec: '规格',
  price: '单价',
  date: '日期',
  dept: '部门',
  category: '小类',
  location: '存放位置',
  code: 'SKU 编码',
  note: '备注',
};
type HeaderMap = Record<OldStockCol, number | null>;

/** 表头的写法 → 哪一列（排前面的优先）。门店《SKU 录入》《入库明细表》《出库单》的列名都在里面，库管原来的登记表也认 */
const HEADER_WORDS: Record<OldStockCol, string[]> = {
  name: ['商品名称', '物品名称', '物料名称', '货品名称', '产品名称', '品名', '名称', '物品', '物料'],
  unit: ['库存单位', '计量单位', '最小单位', '基本单位', '盘点单位', '单位', '规格及单位', '规格/单位', '单位及规格'],
  qty: [],
  spec: ['规格型号', '规格', '型号'],
  price: ['单价', '单价元', '进价', '进货单价', '进货价', '采购单价', '入库单价', '含税单价'],
  date: ['日期', '入库日期', '进货日期', '到货日期', '收货日期', '采购日期', '出库日期', '领用日期', '领料日期', '发货日期', '登记日期'],
  dept: ['领用部门', '领料部门', '出库部门', '使用部门', '部门', '部门名称'],
  category: ['建档小类', '小类', '分类'],
  location: ['存放位置', '库位', '货架', '货位', '位置'],
  code: ['SKU编码', '物品编码', '物料编码', '商品编码', '物料编号', '物品编号'],
  note: ['备注', '说明'],
};
/** 数量看是进还是出：进货表里「入库数量」排在「结存」前面；出库单以「实发数量」为准，不拿「应发数量」顶 */
const QTY_WORDS: Record<OldStockWay, string[]> = {
  in: ['入库数量', '进货数量', '到货数量', '收货数量', '实收数量', '数量', '现存数量', '现有数量', '实盘数量', '盘点数量', '库存数量', '结存数量', '实际数量', '库存量', '现有库存', '结存', '库存'],
  out: ['实发数量', '出库数量', '领用数量', '领料数量', '实领数量', '发出数量', '发货数量', '数量'],
};
/** 这几列只认整个表头就是它的：「小类编码」不是小类，「供应商编码」不是 SKU 编码，「生产日期」不是进货日期，「供应商/部门」不是领用部门 */
const WHOLE_ONLY: readonly OldStockCol[] = ['category', 'code', 'price', 'date', 'dept', 'note'];
/** 太笼统的词也只认整个的：「库存单位」「安全库存」不是数量，「采购单位」不是库存单位，「小类名称」不是物品名称 */
const VAGUE = new Set(['名称', '物品', '物料', '单位', '库存', '结存', '数量', '位置']);
/** 带这些字的不是要的那一列：「库存单位成本」「安全库存数量」「应发数量」 */
const OTHER_THING = /成本|价|金额|安全|上限|下限|提醒|换算|采购|领用|供应商|应发|应收/;
const headerText = (t: string) => t.normalize('NFKC').replace(/[\s（）()*]/g, '');

/** 一行表头里各列在第几列（从 0 起），没有为 null；一列只当一样用。认不准的宁可空着让库管自己选，不能拿别的数当数量 */
export function guessColumns(header: readonly string[], way: OldStockWay = 'in'): HeaderMap {
  const cells = header.map(headerText);
  const taken = new Set<number>();
  const find = (col: OldStockCol) => {
    const words = col === 'qty' ? QTY_WORDS[way] : HEADER_WORDS[col];
    const free = (test: (cell: string) => boolean) => cells.findIndex((c, i) => !taken.has(i) && test(c));
    for (const w of words) {
      const at = free((c) => c === w);
      if (at >= 0) return at;
    }
    if (WHOLE_ONLY.includes(col)) return null;
    for (const w of words) {
      const at = VAGUE.has(w) ? -1 : free((c) => c.length <= 12 && c.includes(w) && !OTHER_THING.test(c));
      if (at >= 0) return at;
    }
    return null;
  };
  const out = Object.fromEntries(Object.keys(OLD_STOCK_COL_LABELS).map((c) => [c, null])) as HeaderMap;
  for (const col of OLD_STOCK_COLS[way]) {
    out[col] = find(col);
    if (out[col] !== null) taken.add(out[col]);
  }
  return out;
}
/** 像不像表头：至少认得出名称，另外还认得出单位、数量、规格里的一列 */
export function looksLikeHeader(cells: readonly string[], way: OldStockWay = 'in'): boolean {
  const g = guessColumns(cells, way);
  return g.name !== null && [g.unit, g.qty, g.spec].some((c) => c !== null && c !== g.name);
}
/** 表里的合计行不是物品 */
export const isTotalRow = (name: string) => /^(合计|小计|总计|共计)[:：]?$/.test(name.replace(/\s/g, ''));

/** 早于这么多天的当成年份写错了 */
export const OLD_STOCK_MAX_DAYS = 1100;
const DAY = 86_400_000;
const isoOf = (y: number, m: number, d: number): string | null => {
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d ? at.toISOString().slice(0, 10) : null;
};
/**
 * 表里写的日期 → YYYY-MM-DD；认不出为 null。认 2026-12-20、2026/12/20、2026年12月20日、26.12.20、Excel 的日期序号；
 * 没写年份的「12月20日」「12/20」取最近过去的那一天。「12.1」可能是 12 月 1 日也可能是 12 月 10 日（Excel 会把末尾的 0 吃掉），不认。
 */
export function parseOldDate(text: string, today: string): string | null {
  const t = text.normalize('NFKC').trim().split(/\s+/)[0] ?? '';
  if (/^\d{5}(\.\d+)?$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * DAY).toISOString().slice(0, 10);
  const full = /^(\d{4}|\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(t);
  if (full) return isoOf(Number(full[1]!.length === 2 ? `20${full[1]}` : full[1]), Number(full[2]), Number(full[3]));
  const short = /^(\d{1,2})[-/月](\d{1,2})[日号]?$/.exec(t);
  if (!short) return null;
  const year = Number(today.slice(0, 4));
  const [thisYear, lastYear] = [year, year - 1].map((y) => isoOf(y, Number(short[1]), Number(short[2])));
  return thisYear && thisYear <= today ? thisYear : (lastYear ?? null);
}
/** 日期不能晚于今天，也不能早得离谱；没问题为 null */
export function oldDateProblem(date: string, today: string): string | null {
  if (date > today) return `日期 ${date} 晚于今天`;
  return Date.parse(today) - Date.parse(date) > OLD_STOCK_MAX_DAYS * DAY ? `日期 ${date} 太早，看看年份写对没有` : null;
}
/** 表里的单价（元 / 库存单位）→ 万分之一元；空着、写 0、写「面议」都当没有 */
export function parseOldPrice(text: string): number | null {
  const t = text.normalize('NFKC').replace(/[¥￥,\s元]/g, '');
  const v = /^\d+(\.\d+)?$/.test(t) ? Math.round(Number(t) * 10_000) : 0;
  return v > 0 && v <= 10_000_000_000 ? v : null;
}

/** 领走就算用掉：台面日耗品；蔬菜、肉这类餐饮食材（01 开头的小类，没归类的按名称猜）。不放进部门小仓挂着 */
export function usedOnTake(m: { name: string; category: string; counterUse: boolean }, categoryCode: string | null): boolean {
  return m.counterUse || (categoryCode ?? guessCategoryCode(m.name, m.category) ?? '').startsWith('01');
}

/** 比名称用：全角半角、大小写、空格、括号、乘号的写法不同都算一样 */
export function tidyName(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[×✕✖]/g, '*')
    .replace(/[\s()[\]【】]/g, '');
}
/** 库管写的名称与规格：同一份表再导一次、名称规格分两列或写在一起，都认得出是同一样 */
export const oldStockKey = (name: string, spec: string) => tidyName(name) + tidyName(spec);

const UNIT_WORDS: Record<string, string> = { kg: '公斤', 千克: '公斤', g: '克', l: '升', ml: '毫升', m: '米' };
const unitKey = (unit: string) => {
  const u = tidyName(unit);
  return UNIT_WORDS[u] ?? u;
};
export const sameUnit = (a: string, b: string) => unitKey(a) === unitKey(b);
/** 按重量、长度记的：可以填小数，新建时留两位小数 */
export const isMeasuredUnit = (unit: string) => ['公斤', '斤', '克', '两', '升', '毫升', '米'].includes(unitKey(unit));

/** 表里写的小类：「0201 饮用水」「0201」「饮用水」「饮品/饮用水」都认；同名的小类有几个时要写编码 */
export function matchCategory<T extends { code: string; majorName: string; name: string }>(text: string, categories: readonly T[]): T | null {
  const t = text.normalize('NFKC').trim();
  if (!t) return null;
  const code = /^\d{4}(?!\d)/.exec(t)?.[0];
  if (code) return categories.find((c) => c.code === code) ?? null;
  const last = tidyName(t.split('/').at(-1)!);
  const named = categories.filter((c) => tidyName(c.name) === last && (!t.includes('/') || tidyName(c.majorName) === tidyName(t.split('/')[0]!)));
  return named.length === 1 ? named[0]! : null;
}

export interface MatchItem {
  id: number;
  code: string;
  barcode?: string | null;
  /** 换过的旧编码 */
  formerCodes?: readonly string[];
  name: string;
  specification: string;
}
export interface OldStockAlias {
  key: string;
  materialId: number;
}
export interface MatchIndex<T extends MatchItem> {
  items: { m: T; name: string; full: string }[];
  byId: Map<number, T>;
  byCode: Map<string, T>;
  byName: Map<string, T[]>;
  byFull: Map<string, T[]>;
  aliases: Map<string, number>;
}
/** materials 放在用的物料；aliases 是以前旧货入库写过的名称（改了名、并到别的物料以后照样对得上） */
export function buildMatchIndex<T extends MatchItem>(materials: readonly T[], aliases: readonly OldStockAlias[]): MatchIndex<T> {
  const index: MatchIndex<T> = { items: [], byId: new Map(), byCode: new Map(), byName: new Map(), byFull: new Map(), aliases: new Map() };
  const push = (map: Map<string, T[]>, key: string, m: T) => {
    const list = map.get(key);
    if (list) list.push(m);
    else map.set(key, [m]);
  };
  for (const m of materials) {
    const name = tidyName(m.name);
    const full = oldStockKey(m.name, m.specification);
    index.items.push({ m, name, full });
    index.byId.set(m.id, m);
    for (const c of m.formerCodes ?? []) if (!index.byCode.has(c.toLowerCase())) index.byCode.set(c.toLowerCase(), m);
    index.byCode.set(m.code.toLowerCase(), m);
    if (m.barcode) index.byCode.set(m.barcode.toLowerCase(), m);
    push(index.byName, name, m);
    push(index.byFull, full, m);
  }
  for (const a of aliases) if (index.byId.has(a.materialId)) index.aliases.set(a.key, a.materialId);
  return index;
}

/** 停用的、还是候选的：名称对上了也不能录，要先请采购启用；并走的、旧货入库建了又冲销的不算（再录就是新的一样） */
export const isStoppedMaterial = (m: { active: boolean; tracked: boolean; fromOldStock?: boolean; mergedIntoId?: number | null }) =>
  !(m.active && m.tracked) && !m.mergedIntoId && !(m.fromOldStock && !m.active);

export const NEAR_MAX = 4;
const CODE_HINT_MIN = 0.3;
/**
 * 库管写的这一样对上系统里的哪一样：
 *   exact：名称那格写的就是编码或条码、以前写过的名称、名称加规格完全一样，或名称一样而且只有一样、库管没写规格；
 *   near：表里的 SKU 编码在系统里是另一个名称（表里自己排的 8 位号撞上的，名称有点像才算），或名称相近（同名不同规格、一个包含另一个），要库管自己认；
 *   都没有就是新物品。
 */
export function matchOldStock<T extends MatchItem>(name: string, spec: string, index: MatchIndex<T>, code = ''): { exact: T | null; near: T[] } {
  const n = tidyName(name);
  if (!n) return { exact: null, near: [] };
  const byCode = index.byCode.get(name.trim().toLowerCase());
  if (byCode) return { exact: byCode, near: [] };
  const full = oldStockKey(name, spec);
  const alias = index.aliases.get(full);
  if (alias !== undefined) return { exact: index.byId.get(alias) ?? null, near: [] };
  const same = index.byFull.get(full) ?? [];
  if (same.length === 1) return { exact: same[0]!, near: [] };
  const named = index.byName.get(n) ?? [];
  if (same.length === 0 && named.length === 1 && !tidyName(spec)) return { exact: named[0]!, near: [] };
  const near = new Map<number, T>();
  const coded = code.trim() ? index.byCode.get(code.trim().toLowerCase()) : undefined;
  if (coded && tidyName(coded.name) === n) return { exact: coded, near: [] };
  // 《SKU 录入》表的 8 位编码是公式排的，几乎每个都会和系统发过的撞上：名称一点不像就不问，免得整张表一行一行点
  const hinted = coded && (!/^\d{8}$/.test(code.trim()) || nameSimilarity(name, coded.name) >= CODE_HINT_MIN) ? [coded] : [];
  for (const m of [...hinted, ...same, ...named]) near.set(m.id, m);
  if (n.length >= 2 && near.size < NEAR_MAX) {
    const alike = index.items
      .filter((x) => !near.has(x.m.id) && x.name.length >= 2 && (x.full.includes(n) || full.includes(x.name)))
      .sort((a, b) => Math.abs(a.full.length - full.length) - Math.abs(b.full.length - full.length));
    for (const x of alike.slice(0, NEAR_MAX)) near.set(x.m.id, x.m);
  }
  return { exact: null, near: [...near.values()].slice(0, NEAR_MAX) };
}

// ───────────────────────── 接口 ─────────────────────────

/** 旧货入库录过的：哪一样、哪一天、多少（冲销的不算） */
export interface OldStockRecorded {
  materialId: number;
  date: string;
  qtyMilli: number;
}
/** 旧货出库录过的 */
export interface OldStockIssued extends OldStockRecorded {
  departmentId: number;
}
/** 打开页面时要的：开没开，以前录过哪些（再录同一样同一天要先问是不是另一笔） */
export interface OldStockContext {
  on: boolean;
  recorded: OldStockRecorded[];
  issued: OldStockIssued[];
  aliases: OldStockAlias[];
}
/**
 * 以前录过的里有没有这一笔：这一行自己写了日期的只比同一天；没写日期的，录过就算（同一份表导两遍时认得出来）。
 * 返回一共录过多少、最近哪天，没有为 null。
 */
export function recordedBefore(list: readonly OldStockRecorded[] | undefined, date: string | null): { qtyMilli: number; lastOn: string } | null {
  const hit = (list ?? []).filter((x) => date === null || x.date === date);
  if (!hit.length) return null;
  return {
    qtyMilli: hit.reduce((n, x) => n + x.qtyMilli, 0),
    lastOn: hit
      .map((x) => x.date)
      .sort()
      .at(-1)!,
  };
}
export interface OldStockSheet {
  name: string;
  header: string[];
  rows: { row: number; cells: string[] }[];
  guess: Record<OldStockCol, number | null>;
}
export interface OldStockTable {
  sheets: OldStockSheet[];
}
interface OldStockLine {
  /** 页面上的第几行：有问题时按它说是哪一行 */
  row: number;
  name: string;
  spec: string;
  unit: string;
  qtyMilli: number;
  /** 这一行自己写的日期；没写的 null，按整张的日期记 */
  date: string | null;
  /** 以前录过，库管看过、确认是另一笔 */
  again: boolean;
}
export interface OldStockRowInput extends OldStockLine {
  /** 系统里已有的物料；null = 新物品，自动建 */
  materialId: number | null;
  /** 新物品归哪个小类：编码按它自动编；分不清的 null，先给临时编号。已有的物料不看这一项 */
  categoryId: number | null;
  location: string;
  /** 单价（万分之一元 / 库存单位）：系统里没有参考价的才带上，不记货款 */
  priceE4: number | null;
}
export interface OldStockOutRowInput extends OldStockLine {
  materialId: number;
  /** null = 按整张的部门 */
  departmentId: number | null;
  /** 领走就算用掉，不进部门小仓挂着 */
  used: boolean;
  note: string;
}
export interface OldStockResult {
  import: { id: number; rowCount: number; newCount: number };
  /** department 只有旧货出库的领料单有 */
  docs: { id: number; docNo: string; docDate: string; department: string | null; lines: number }[];
  /** 自动新建的 */
  made: { id: number; code: string; name: string; qtyMilli: number; unit: string }[];
  replayed: boolean;
}
export interface MaterialMergeResult {
  merge: { id: number; movedMilli: number };
  into: { id: number; code: string; name: string };
  replayed: boolean;
}
