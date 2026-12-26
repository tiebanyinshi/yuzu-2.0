// 旧货入库（店主 2026-12-24、2026-12-26，docs/OLD_STOCK.md）：库管把仓库原有的货按现有数量录进总仓的临时入口。
// 名称怎么对上系统里的物料、表格的列怎么认，页面与服务端用同一份：页面边填边提示，服务端确认入库时再核对一遍。

import { nameSimilarity } from './material-similar';

export const OLD_STOCK_MAX_ROWS = 1000;
export const OLD_STOCK_LINES_PER_DOC = 100;
export const OLD_STOCK_TEMPLATE_FILE = '旧货入库表格.xlsx';
/** 库管分不清小类的先给临时编号：LS-0001 起；采购选好小类以后换成正式编码 */
export const TEMP_CODE_PREFIX = 'LS-';

export const OLD_STOCK_COLS = ['name', 'unit', 'qty', 'spec', 'category', 'location', 'code'] as const;
/** 少了这三列录不了 */
export const OLD_STOCK_MUST: readonly OldStockCol[] = ['name', 'unit', 'qty'];
export const OLD_STOCK_COL_LABELS: Record<OldStockCol, string> = { name: '名称', unit: '单位', qty: '现有数量', spec: '规格', category: '小类', location: '存放位置', code: 'SKU 编码' };
export type OldStockCol = (typeof OLD_STOCK_COLS)[number];

/** 表头的写法 → 哪一列（排前面的优先）。门店《SKU 录入》表的列名都在里面，库管原来的登记表也认 */
const HEADER_WORDS: Record<OldStockCol, string[]> = {
  name: ['商品名称', '物品名称', '物料名称', '货品名称', '产品名称', '品名', '名称', '物品', '物料'],
  unit: ['库存单位', '计量单位', '最小单位', '基本单位', '盘点单位', '单位', '规格及单位', '规格/单位', '单位及规格'],
  qty: ['现存数量', '现有数量', '实盘数量', '盘点数量', '库存数量', '结存数量', '实际数量', '库存量', '现有库存', '结存', '库存', '数量'],
  spec: ['规格型号', '规格', '型号'],
  category: ['建档小类', '小类', '分类'],
  location: ['存放位置', '库位', '货架', '货位', '位置'],
  code: ['SKU编码', '物品编码', '物料编码', '商品编码', '物料编号', '物品编号'],
};
/** 这几列只认整个表头就是它的：「小类编码」「调整小类」不是小类，「供应商编码」不是 SKU 编码 */
const WHOLE_ONLY: readonly OldStockCol[] = ['category', 'code'];
/** 太笼统的词也只认整个的：「库存单位」「安全库存」不是现有数量，「采购单位」不是库存单位，「小类名称」不是物品名称 */
const VAGUE = new Set(['名称', '物品', '物料', '单位', '库存', '结存', '数量', '位置']);
/** 带这些字的不是要的那一列：「库存单位成本」「安全库存数量」 */
const OTHER_THING = /成本|价|金额|安全|上限|下限|提醒|换算|采购|领用|供应商/;
const headerText = (t: string) => t.normalize('NFKC').replace(/[\s（）()*]/g, '');

/** 一行表头里各列在第几列（从 0 起），没有为 null；一列只当一样用。认不准的宁可空着让库管自己选，不能拿别的数当库存 */
export function guessColumns(header: readonly string[]): Record<OldStockCol, number | null> {
  const cells = header.map(headerText);
  const taken = new Set<number>();
  const find = (col: OldStockCol) => {
    const words = HEADER_WORDS[col];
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
  const out = {} as Record<OldStockCol, number | null>;
  for (const col of OLD_STOCK_COLS) {
    out[col] = find(col);
    if (out[col] !== null) taken.add(out[col]);
  }
  return out;
}
/** 像不像表头：至少认得出名称，另外还认得出单位、数量、规格里的一列 */
export function looksLikeHeader(cells: readonly string[]): boolean {
  const g = guessColumns(cells);
  return g.name !== null && [g.unit, g.qty, g.spec].some((c) => c !== null && c !== g.name);
}
/** 表里的合计行不是物品 */
export const isTotalRow = (name: string) => /^(合计|小计|总计|共计)[:：]?$/.test(name.replace(/\s/g, ''));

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

/** 打开页面时要的：开没开，以前旧货入库录过哪些（再录同一样要先问是不是另一批） */
export interface OldStockContext {
  on: boolean;
  recorded: { materialId: number; qtyMilli: number; lastOn: string }[];
  aliases: OldStockAlias[];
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
export interface OldStockRowInput {
  /** 页面上的第几行：有问题时按它说是哪一行 */
  row: number;
  /** 系统里已有的物料；null = 新物品，自动建 */
  materialId: number | null;
  name: string;
  spec: string;
  unit: string;
  qtyMilli: number;
  /** 新物品归哪个小类：编码按它自动编；分不清的 null，先给临时编号。已有的物料不看这一项 */
  categoryId: number | null;
  location: string;
  /** 这样以前旧货入库录过，库管看过、确认是另一批 */
  again: boolean;
}
export interface OldStockResult {
  import: { id: number; rowCount: number; newCount: number };
  docs: { id: number; docNo: string }[];
  /** 自动新建的 */
  made: { id: number; code: string; name: string; qtyMilli: number; unit: string }[];
  replayed: boolean;
}
export interface MaterialMergeResult {
  merge: { id: number; movedMilli: number };
  into: { id: number; code: string; name: string };
  replayed: boolean;
}
