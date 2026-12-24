// 旧货入库（店主 2026-12-24，docs/OLD_STOCK.md）：库管把仓库原有的货按现有数量录进总仓的临时入口。
// 名称怎么对上系统里的物料、表格的列怎么认，页面与服务端用同一份：页面边填边提示，服务端确认入库时再核对一遍。

export const OLD_STOCK_MAX_ROWS = 1000;
export const OLD_STOCK_LINES_PER_DOC = 100;
export const OLD_STOCK_TEMPLATE_FILE = '旧货入库表格.xlsx';
/** 临时编号：LS-0001 起，采购补资料时换成正式的 SKU 编码 */
export const TEMP_CODE_PREFIX = 'LS-';
export const isTempCode = (code: string) => /^LS-\d+$/i.test(code.trim());

export const OLD_STOCK_COLS = ['name', 'unit', 'qty', 'spec', 'location'] as const;
export type OldStockCol = (typeof OLD_STOCK_COLS)[number];

/** 表头的写法 → 哪一列（排前面的优先） */
const HEADER_WORDS: Record<OldStockCol, string[]> = {
  name: ['物品名称', '物料名称', '商品名称', '货品名称', '产品名称', '品名', '名称', '物品', '物料'],
  unit: ['计量单位', '库存单位', '单位'],
  qty: ['现存数量', '现有数量', '实盘数量', '盘点数量', '库存数量', '库存量', '现有库存', '结存', '库存', '数量'],
  spec: ['规格型号', '规格', '型号'],
  location: ['存放位置', '库位', '货架', '货位', '位置'],
};
const headerText = (t: string) => t.normalize('NFKC').replace(/[\s（）()*]/g, '');

/** 一行表头里各列在第几列（从 0 起），没有为 null */
export function guessColumns(header: readonly string[]): Record<OldStockCol, number | null> {
  const cells = header.map(headerText);
  const find = (words: string[]) => {
    for (const w of words) {
      const at = cells.indexOf(w);
      if (at >= 0) return at;
    }
    for (const w of words) {
      const at = cells.findIndex((c) => c.length <= 12 && c.includes(w));
      if (at >= 0) return at;
    }
    return null;
  };
  return { name: find(HEADER_WORDS.name), unit: find(HEADER_WORDS.unit), qty: find(HEADER_WORDS.qty), spec: find(HEADER_WORDS.spec), location: find(HEADER_WORDS.location) };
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

export interface MatchItem {
  id: number;
  code: string;
  barcode?: string | null;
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
/** materials 只放在用、记库存的物料；aliases 是以前旧货入库写过的名称（改了名、并到别的物料以后照样对得上） */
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
    index.byCode.set(m.code.toLowerCase(), m);
    if (m.barcode) index.byCode.set(m.barcode.toLowerCase(), m);
    push(index.byName, name, m);
    push(index.byFull, full, m);
  }
  for (const a of aliases) if (index.byId.has(a.materialId)) index.aliases.set(a.key, a.materialId);
  return index;
}

export const NEAR_MAX = 4;
/**
 * 库管写的这一样对上系统里的哪一样：
 *   exact：编码或条码、以前写过的名称、名称加规格完全一样，或名称一样而且只有一样、库管没写规格；
 *   near：名称相近（同名不同规格、一个包含另一个），要库管自己认；都没有就是新物品。
 */
export function matchOldStock<T extends MatchItem>(name: string, spec: string, index: MatchIndex<T>): { exact: T | null; near: T[] } {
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
  for (const m of [...same, ...named]) near.set(m.id, m);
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
  location: string;
  /** 这样以前旧货入库录过，库管看过、确认是另一批 */
  again: boolean;
}
export interface OldStockResult {
  import: { id: number; rowCount: number; newCount: number };
  docs: { id: number; docNo: string }[];
  /** 自动建的临时物料 */
  made: { id: number; code: string; name: string; qtyMilli: number; unit: string }[];
  replayed: boolean;
}
export interface MaterialMergeResult {
  merge: { id: number; movedMilli: number };
  into: { id: number; code: string; name: string };
  replayed: boolean;
}
