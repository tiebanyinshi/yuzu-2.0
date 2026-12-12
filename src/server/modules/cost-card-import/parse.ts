// 成本卡导入（店主 2026-12-12「把这个文件里面的成本卡直接导入到 erp 的成本卡里面」「里面的原料帮我直接在里面建档」，
// docs/COST_CARDS.md 第 12 节，PENDING_DECISIONS「成本卡系统」CC31–CC36）：读门店厨房自己做的成本卡 Excel，算出要建的原料与每张卡的原料、用量。
//
// 表的样子（每个工作表若干张卡，上下排）：菜名一行（「中文\n英文」）→ 表头「材料名称 规格 单位 购入价钱 使用量 单位 成本价钱」→ 原料若干行
// → 「原料成本」「原料损耗成本5%」「调味料成本2%」「总成本」→「图片 / 步骤描述」。两种写法：
//   · 规格齐全（西厨房）：规格、单位、购入价钱、使用量都是数字，成本 = 购入价钱 ÷ 规格 × 使用量；半成品（酱汁、面包）的购入价钱引用本表那张卡的总成本；
//   · 只写了成本（中厨房、点心、烧腊）：使用量是「50克」「2个」「半只」这样的字，成本价钱是师傅估的「1.5元」；有的写了每斤的购入价钱。
// 规格齐全的照表里的采购价建原料；只写了成本的：写了每斤价的按每斤价建，没写的按成本卡反推成每斤（按件的反推成每件）的价；
// 「酱汁」「配料」这类每道菜各是各的，原料名前面加菜名（宫保虾球·酱汁）；同名不同价的，有价格、用得多的那种用原名，别的加上价格后缀。
// 西厨房的「总成本」在原料成本上加了损耗与调味料的百分比（5% + 2%）：每张卡多一行「损耗及调味料」（按件、每件 1 元，用量是这张卡原料成本的 7%）。
// 只读、不连数据库；预览与写入（index.ts）共用。

import { MAX_CARD_LINES, MAX_CARD_NAME, MAX_ITEM_NAME, MAX_PACK, MAX_PC_LABEL, MAX_PRICE_CENTS, MAX_QTY_MILLI, MAX_SIZE_MILLI, itemLineCents, yuanText, type CostUnit } from '@shared/cost-cards';
import { readXlsx, type XlsxCell, type XlsxSheet } from '../../lib/xlsx-read';

export class CostImportParseError extends Error {}

/** 每张卡另加的那一行：损耗与调味料（按件、每件 1 元，用量是元） */
export const SURCHARGE_ITEM = { name: '损耗及调味料', unit: 'pc' as CostUnit, pack: '元', sizeMilli: 1000, pcLabel: '元', priceCents: 100 };
/** 每道菜各是各的东西：原料名前面加菜名 */
const PER_DISH = new Set(['酱汁', '酱料', '配料', '调料', '辅料', '料头', '面团', '面皮', '馅料']);
const MASS: Record<string, number> = { g: 1, 克: 1, kg: 1000, 千克: 1000, 公斤: 1000, 斤: 500, 两: 50 };
const VOLUME: Record<string, number> = { ml: 1, 毫升: 1, l: 1000, 升: 1000 };
/** 采购的包装（规格写的是克 / 毫升、单位写成「包」的：一包多少克） */
const PACKS = new Set(['包', '袋', '盒', '瓶', '罐', '桶', '箱', '听', '支']);
const SUMMARY = /原料成本|总成本|损耗|调味料成本/;
const HEADER = '材料名称';

export interface ItemSpec {
  unit: CostUnit;
  pack: string;
  sizeMilli: number;
  pcLabel: string;
  priceCents: number;
}

/** ERP 里餐饮板块已有的原料（同名的沿用，不新建） */
export interface ExistingItem {
  id: number;
  name: string;
  unit: CostUnit;
  pcLabel: string;
  sizeMilli: number;
  priceCents: number;
}

export interface PlannedItem extends ItemSpec {
  /** 建到餐饮板块的名字（同名不同价的加了后缀） */
  name: string;
  /** 表里写的名字 */
  sourceName: string;
  /** 第一次出现在哪：工作表 第几行 */
  source: string;
  /** 价格是怎么来的 */
  priceFrom: 'sheet' | 'card' | 'derived' | 'none' | 'surcharge';
  /** priceFrom = card：本表哪张卡的总成本 */
  fromCard?: string;
  /** ERP 里已有的同名原料：沿用它（按它现在的采购价算），不新建 */
  existing?: ExistingItem;
  /** 沿用已有的：表里的规格与价格（与 ERP 现价比对用） */
  sheet?: ItemSpec;
  /** 改了名字的原因（同名不同价、与 ERP 里已有的计量单位不同、太长） */
  renamed?: string;
  /** 用到它的卡几张 */
  cards: number;
}

export interface PlannedLine {
  /** items 里的下标 */
  item: number;
  qtyMilli: number;
  /** 按原料的采购价（沿用的按 ERP 现价）算的这一行（分） */
  cents: number;
  /** 表里这一行的成本（分）；没写的为空 */
  sheetCents: number | null;
  /** 表里第几行（损耗及调味料那一行为空） */
  row: number | null;
}

export interface PlannedCard {
  sheet: string;
  /** 菜名在第几行 */
  row: number;
  /** 快捷成本卡的品名（同名的加了「（2）」） */
  name: string;
  /** 表里的菜名 */
  title: string;
  lines: PlannedLine[];
  /** 损耗与调味料（万分比，700 = 7%）；表里总成本没加的为 0 */
  surchargeBp: number;
  totalCents: number;
  /** 表里写的总成本（分）；没写的为空 */
  sheetTotalCents: number | null;
  /** 表里「原料成本」那一格（分）：与各行之和对不上时说明表里的求和漏了行 */
  sheetRawCents: number | null;
  /** 同一样原料在这张卡里写了两行，合成一行 */
  merged: string[];
}

export interface CostImportPlan {
  sheets: { name: string; cards: number }[];
  items: PlannedItem[];
  cards: PlannedCard[];
  /** 有这些问题整份不导 */
  errors: string[];
}

// ───────────────────────── 读表 ─────────────────────────

const text = (c: XlsxCell | undefined) => (c?.value ?? '').trim();
const firstLine = (s: string) => (s.split(/\r?\n/)[0] ?? '').replace(/\s+/g, ' ').trim();
const cellAt = (sheet: XlsxSheet, row: number, col: number) => sheet.rows.get(row)?.get(col);

/** 单元格里的数：数字格子照读；字写的「22元」「1.5元」「5毛」「半」也认；错误值（#DIV/0!）与认不出的为空 */
export function amountOf(c: XlsxCell | undefined): number | null {
  if (!c || c.value === null || c.type === 'error' || c.type === 'boolean') return null;
  const s = c.value.trim();
  if (s === '') return null;
  if (c.type === 'number') return Number.isFinite(Number(s)) ? Number(s) : null;
  if (s === '半') return 0.5;
  const yuan = /^(\d+(?:\.\d+)?)\s*(?:元|块)?$/.exec(s);
  if (yuan) return Number(yuan[1]);
  const mao = /^(\d+(?:\.\d+)?)\s*毛$/.exec(s);
  return mao ? Number(mao[1]) / 10 : null;
}

const isNumber = (c: XlsxCell | undefined) => c?.type === 'number' && c.value !== null && Number.isFinite(Number(c.value));

type UnitInfo = { dim: CostUnit; factor: number; word: string };
/** 单位：克、斤、两、公斤 → 克；毫升、升 → 毫升；别的（枚、个、片、份、包）按件 */
function unitOf(word: string): UnitInfo | null {
  const w = word.trim();
  if (!w) return null;
  const lower = w.toLowerCase();
  if (MASS[lower] !== undefined) return { dim: 'g', factor: MASS[lower], word: w };
  if (VOLUME[lower] !== undefined) return { dim: 'ml', factor: VOLUME[lower], word: w };
  return { dim: 'pc', factor: 1, word: w };
}

/** 使用量：数字（单位看后面那一格）或「50克」「2两」「2个」「半只」「0.5只」 */
function usageOf(e: XlsxCell | undefined, f: XlsxCell | undefined): { n: number; unit: UnitInfo | null } | null {
  if (isNumber(e)) return { n: Number(e!.value), unit: unitOf(text(f)) };
  const m = /^(半|\d+(?:\.\d+)?)\s*([^\d\s.]+)$/.exec(text(e));
  if (!m) return null;
  return { n: m[1] === '半' ? 0.5 : Number(m[1]), unit: unitOf(m[2]!) };
}

/** 原料名：去掉空格、【做法】与末尾的个数（「虾仁2粒」「鲍鱼1只」→「虾仁」「鲍鱼」），个数另外返回 */
function cleanName(raw: string): { name: string; count: { n: number; word: string } | null } {
  const s = firstLine(raw)
    .replace(/【[^】]*】/g, '')
    .replace(/\s+/g, '');
  const m = /^(.+?)(半|\d+(?:\.\d+)?)(粒|个|只|条|片|颗|块|根|件|份)$/.exec(s);
  return m ? { name: m[1]!, count: { n: m[2] === '半' ? 0.5 : Number(m[2]), word: m[3]! } } : { name: s, count: null };
}

// 表里的数是 Excel 存的双精度浮点，只在读入时换成整数（千分之一、分）一次，之后都按整数算；
// 先取 12 位有效数字再四舍五入，免得 1.005 × 100 = 100.49999… 舍成 100
const toInt = (x: number) => Math.round(Number(x.toPrecision(12)));
const milli = (n: number) => toInt(n * 1000);
const cents = (yuan: number) => toInt(yuan * 100);

export interface RawCard {
  sheet: string;
  row: number;
  title: string;
  /** 「总成本」在第几行（半成品的购入价钱引用它） */
  totalRow: number | null;
  lines: { row: number; cells: (XlsxCell | undefined)[] }[];
  totalCents: number | null;
  rawCents: number | null;
  /** 「原料损耗成本5%」这类行：百分比（万分比）与那一格的数 */
  extras: { bp: number; yuan: number | null }[];
}

/** 一张工作表里的卡：认「材料名称」表头，往上找菜名，往下读到「原料成本」那几行或「图片」为止 */
function cardsOf(sheet: XlsxSheet): RawCard[] {
  const rows = [...sheet.rows.keys()].sort((a, b) => a - b);
  const headers = rows.filter((r) => text(cellAt(sheet, r, 0)) === HEADER);
  return headers.map((h, i) => {
    const end = headers[i + 1] ?? Number.POSITIVE_INFINITY;
    let titleRow = h - 1;
    while (titleRow > 0 && titleRow >= h - 3 && !firstLine(text(cellAt(sheet, titleRow, 0)))) titleRow -= 1;
    const card: RawCard = { sheet: sheet.name, row: titleRow, title: firstLine(text(cellAt(sheet, titleRow, 0))), totalRow: null, lines: [], totalCents: null, rawCents: null, extras: [] };
    let inLines = true;
    for (const r of rows) {
      if (r <= h || r >= end) continue;
      const cells = [0, 1, 2, 3, 4, 5, 6].map((c) => cellAt(sheet, r, c));
      const label = text(cells[4]);
      if (text(cells[0]) === '图片') break;
      if (SUMMARY.test(label) && !text(cells[0])) {
        inLines = false;
        const g = amountOf(cells[6]);
        if (label.includes('总成本')) {
          card.totalCents = g === null ? null : cents(g);
          card.totalRow = r;
        } else if (label.includes('原料成本')) card.rawCents = g === null ? null : cents(g);
        const pct = /(\d+(?:\.\d+)?)\s*%/.exec(label);
        if (pct) card.extras.push({ bp: Math.round(Number(pct[1]) * 100), yuan: g });
        continue;
      }
      if (inLines && text(cells[0])) card.lines.push({ row: r, cells });
    }
    return card;
  });
}

// ───────────────────────── 每一行算成一样原料 ─────────────────────────

interface Candidate {
  baseName: string;
  sourceName: string;
  spec: ItemSpec;
  qtyMilli: number;
  sheetCents: number | null;
  priceFrom: PlannedItem['priceFrom'];
  fromCard?: string;
  row: number;
  source: string;
}

/** 按克 / 毫升的采购单位：一斤、一公斤、一升，别的写「件」（页面上另写含量） */
function packOf(unit: CostUnit, sizeMilli: number): string {
  if (unit === 'g' && sizeMilli === 500_000) return '斤';
  if (unit === 'g' && sizeMilli === 1_000_000) return '公斤';
  if (unit === 'ml' && sizeMilli === 1_000_000) return '升';
  return '件';
}

const pcSpec = (label: string, sizeMilli: number, priceCents: number): ItemSpec => ({
  unit: 'pc',
  pack: sizeMilli === 1000 ? label : '件',
  sizeMilli,
  pcLabel: label.slice(0, MAX_PC_LABEL),
  priceCents,
});

/** 规格齐全的一行：照表里的采购价，成本 = 购入价钱 ÷ 规格 × 使用量（与表里的公式一样，单位只换算克、斤这类） */
function specLine(cells: (XlsxCell | undefined)[], totalsByRow: Map<number, string>): Omit<Candidate, 'baseName' | 'sourceName' | 'row' | 'source' | 'sheetCents'> {
  const b = Number(cells[1]!.value);
  const d = Number(cells[3]!.value);
  const e = Number(cells[4]!.value);
  const c = unitOf(text(cells[2]));
  const f = unitOf(text(cells[5]));
  const ref = /^\$?G\$?(\d+)$/.exec(cells[3]!.formula ?? '');
  const fromCard = ref ? totalsByRow.get(Number(ref[1])) : undefined;
  const priceFrom = fromCard ? 'card' : 'sheet';
  const priceCents = cents(d);
  // 规格写的是包装（一包 500 克），使用量按克：按克算、一「包」是采购单位
  if (c && c.dim === 'pc' && PACKS.has(c.word) && f && f.dim !== 'pc') {
    return { spec: { unit: f.dim, pack: c.word, sizeMilli: milli(b * f.factor), pcLabel: '', priceCents }, qtyMilli: milli(e * f.factor), priceFrom, fromCard };
  }
  const u = c ?? f ?? { dim: 'g' as CostUnit, factor: 1, word: 'g' };
  if (u.dim === 'pc') return { spec: pcSpec(u.word, milli(b), priceCents), qtyMilli: milli(e), priceFrom, fromCard };
  const sizeMilli = milli(b * u.factor);
  // 使用量与规格同一类单位才换算（斤 ↔ 克）；克与毫升、或使用量写成件的，照表里的公式一比一
  const qtyFactor = f && f.dim === u.dim ? f.factor : u.factor;
  return { spec: { unit: u.dim, pack: fromCard ? '批' : packOf(u.dim, sizeMilli), sizeMilli, pcLabel: '', priceCents }, qtyMilli: milli(e * qtyFactor), priceFrom, fromCard };
}

/** 只写了成本的一行：写了每斤价的按每斤价，没写的按成本反推（按件的反推成每件） */
function costLine(cells: (XlsxCell | undefined)[], count: { n: number; word: string } | null): Omit<Candidate, 'baseName' | 'sourceName' | 'row' | 'source' | 'sheetCents'> {
  const g = amountOf(cells[6]);
  const use = usageOf(cells[4], cells[5]) ?? (count ? { n: count.n, unit: unitOf(count.word) } : null);
  // 没写用量：按一份算，成本就是这一份的价
  if (!use || use.n <= 0) {
    const c = unitOf(text(cells[2]));
    if ((g ?? 0) === 0 && c && c.dim !== 'pc') {
      const sizeMilli = isNumber(cells[1]) ? milli(Number(cells[1]!.value) * c.factor) : 500_000;
      return { spec: { unit: c.dim, pack: packOf(c.dim, sizeMilli), sizeMilli, pcLabel: '', priceCents: 0 }, qtyMilli: 0, priceFrom: 'none' };
    }
    return { spec: pcSpec('份', 1000, cents(g ?? 0)), qtyMilli: 1000, priceFrom: g ? 'derived' : 'none' };
  }
  const unit = use.unit ?? { dim: 'g' as CostUnit, factor: 1, word: '克' };
  if (unit.dim === 'pc') {
    return { spec: pcSpec(unit.word, 1000, g ? Math.round((g * 100) / use.n) : 0), qtyMilli: milli(use.n), priceFrom: g ? 'derived' : 'none' };
  }
  const qtyMilli = milli(use.n * unit.factor);
  // 写了购入价钱：单位是斤（或没写，门店习惯按斤报价）按每斤；规格写了克数的按那么多克
  const d = amountOf(cells[3]);
  const c = unitOf(text(cells[2]));
  if (d !== null && d > 0 && (!c || c.dim === unit.dim)) {
    const sizeMilli = c && isNumber(cells[1]) ? milli(Number(cells[1]!.value) * c.factor) : milli(c ? c.factor : 500);
    return { spec: { unit: unit.dim, pack: packOf(unit.dim, sizeMilli), sizeMilli, pcLabel: '', priceCents: cents(d) }, qtyMilli, priceFrom: 'sheet' };
  }
  const per = unit.dim === 'g' ? 500_000 : 1_000_000;
  const priceCents = g && qtyMilli > 0 ? Math.round((g * 100 * per) / qtyMilli) : 0;
  return { spec: { unit: unit.dim, pack: packOf(unit.dim, per), sizeMilli: per, pcLabel: '', priceCents }, qtyMilli, priceFrom: g ? 'derived' : 'none' };
}

/** 卡名里的菜（给「酱汁」「配料」加前缀用）：去掉【做法】、个数 */
const dishOf = (title: string) => cleanName(title).name;

// ───────────────────────── 合并、起名、对上 ERP 里已有的 ─────────────────────────

/** 同一种东西：都按件或都按重量 / 体积（克与毫升照表里一比一），折算单价一样 */
export const sameCost = (a: Pick<ItemSpec, 'unit' | 'priceCents' | 'sizeMilli'>, b: Pick<ItemSpec, 'unit' | 'priceCents' | 'sizeMilli'>) =>
  (a.unit === 'pc') === (b.unit === 'pc') && BigInt(a.priceCents) * BigInt(b.sizeMilli) === BigInt(b.priceCents) * BigInt(a.sizeMilli);

/** 金额的短写：5、18.14、0.5 */
const short = (c: number) => yuanText(c).replace(/\.?0+$/, '');

/** 价格后缀：8元/份、18.14元/kg、5元/斤、未定价 */
export function specLabel(s: ItemSpec): string {
  if (s.priceCents === 0) return '未定价';
  if (s.unit === 'pc') return `${short(itemLineCents(1000, s.priceCents, s.sizeMilli))}元/${s.pcLabel}`;
  if (s.unit === 'g' && s.sizeMilli === 500_000) return `${short(s.priceCents)}元/斤`;
  return `${short(itemLineCents(1_000_000, s.priceCents, s.sizeMilli))}元/${s.unit === 'g' ? 'kg' : 'L'}`;
}

/** 名字加后缀：原名放得下就整个留着，放不下截短原名 */
function withSuffix(base: string, suffix: string, max = MAX_ITEM_NAME): string {
  const tail = `（${suffix}）`;
  return base.length + tail.length <= max ? `${base}${tail}` : `${base.slice(0, Math.max(1, max - tail.length))}${tail}`;
}

function uniqueName(name: string, taken: Set<string>, max: number): string {
  if (!taken.has(name)) return name;
  for (let i = 2; ; i += 1) {
    const n = withSuffix(name, String(i), max);
    if (!taken.has(n)) return n;
  }
}

/** 各工作表里的卡（按工作表、行的先后） */
export function cardsOfSheets(sheets: readonly XlsxSheet[]): RawCard[] {
  const cards = sheets.flatMap(cardsOf);
  if (!cards.length) throw new CostImportParseError('表里没有认出成本卡：每张卡要有「材料名称 规格 单位 购入价钱 使用量 单位 成本价钱」这一行表头');
  return cards;
}

/** 读出表里的卡（只读文件，不连数据库） */
export function readCostCardBook(buf: Buffer): RawCard[] {
  return cardsOfSheets(readXlsx(buf, { maxRow: 20_000, maxCols: 60, maxSheets: 50, maxCells: 200_000 }).sheets);
}

/** 算出要建的原料与每张卡（existing：餐饮板块已有的原料，同名的沿用） */
export function planCostCardImport(raw: RawCard[], existing: readonly ExistingItem[]): CostImportPlan {
  const errors: string[] = [];
  // 本表「总成本」所在的行 → 那张卡（半成品的购入价钱引用它）
  const totalsBySheet = new Map<string, Map<number, string>>();
  for (const c of raw) {
    const m = totalsBySheet.get(c.sheet) ?? new Map<number, string>();
    totalsBySheet.set(c.sheet, m);
    if (c.totalRow !== null) m.set(c.totalRow, c.title);
  }

  // 1. 每一行算成一样原料的候选
  const candByCard = raw.map((card) => {
    const dish = dishOf(card.title);
    return card.lines.map((l): Candidate => {
      const { name, count } = cleanName(text(l.cells[0]));
      const structured = isNumber(l.cells[1]) && Number(l.cells[1]!.value) > 0 && isNumber(l.cells[3]) && isNumber(l.cells[4]);
      const body = structured ? specLine(l.cells, totalsBySheet.get(card.sheet)!) : costLine(l.cells, count);
      const g = amountOf(l.cells[6]);
      return {
        ...body,
        baseName: PER_DISH.has(name) ? `${dish.slice(0, Math.max(1, MAX_ITEM_NAME - name.length - 1))}·${name}` : name,
        sourceName: firstLine(text(l.cells[0])),
        sheetCents: g === null ? null : cents(g),
        row: l.row,
        source: `${card.sheet} 第 ${l.row} 行`,
      };
    });
  });

  // 2. 同名的按折算单价分成几种：用得多的用原名，别的加价格后缀
  const groups = new Map<string, { spec: ItemSpec; members: Candidate[] }[]>();
  for (const cand of candByCard.flat()) {
    const variants = groups.get(cand.baseName) ?? [];
    groups.set(cand.baseName, variants);
    const v = variants.find((x) => sameCost(x.spec, cand.spec));
    if (v) v.members.push(cand);
    else variants.push({ spec: cand.spec, members: [cand] });
  }
  const items: PlannedItem[] = [];
  const itemOf = new Map<Candidate, number>();
  const taken = new Set<string>();
  const existingByName = new Map(existing.map((e) => [e.name.trim(), e]));
  for (const [base, variants] of groups) {
    // 原名给有价格的、用得多的那一种（都一样时给先出现的）
    const rank = (v: (typeof variants)[number]) => (v.spec.priceCents > 0 ? 1_000_000 : 0) + v.members.length;
    const main = variants.reduce((best, v) => (rank(v) > rank(best) ? v : best), variants[0]!);
    for (const v of variants) {
      const first = v.members[0]!;
      let name = base.length > MAX_ITEM_NAME ? base.slice(0, MAX_ITEM_NAME) : base;
      let renamed: string | undefined = base.length > MAX_ITEM_NAME ? `名字超过 ${MAX_ITEM_NAME} 个字，截短了` : undefined;
      if (v !== main) {
        name = withSuffix(base, specLabel(v.spec));
        renamed = `表里「${base}」有几种价格，这一种加了后缀`;
      }
      // ERP 里已有同名的：计量单位一样（按件的不管称呼）就沿用，不一样的加后缀另建
      let ex = taken.has(name) ? undefined : existingByName.get(name);
      if (ex && ex.unit !== v.spec.unit) {
        name = withSuffix(name, specLabel(v.spec));
        renamed = `ERP 里的「${ex.name}」计量单位不一样，另建一样`;
        ex = taken.has(name) ? undefined : existingByName.get(name);
        if (ex && ex.unit !== v.spec.unit) ex = undefined;
      }
      name = ex ? name : uniqueName(name, new Set([...taken, ...existingByName.keys()]), MAX_ITEM_NAME);
      taken.add(name);
      const idx = items.length;
      items.push({
        ...(ex ? { unit: ex.unit, pack: v.spec.pack, sizeMilli: ex.sizeMilli, pcLabel: ex.pcLabel, priceCents: ex.priceCents } : v.spec),
        name,
        sourceName: first.sourceName,
        source: first.source,
        priceFrom: first.priceFrom,
        ...(first.fromCard ? { fromCard: first.fromCard } : {}),
        ...(ex ? { existing: ex, sheet: v.spec } : {}),
        ...(renamed ? { renamed } : {}),
        cards: 0,
      });
      for (const m of v.members) itemOf.set(m, idx);
    }
  }

  // 3. 每张卡：同一样原料写了两行的合成一行；按原料的采购价算；西厨房加「损耗及调味料」
  let surchargeIdx: number | null = null;
  const cardNames = new Set<string>();
  const cards = raw.map((card, ci): PlannedCard => {
    const lines: PlannedLine[] = [];
    const merged: string[] = [];
    for (const cand of candByCard[ci]!) {
      const idx = itemOf.get(cand)!;
      const same = lines.find((l) => l.item === idx);
      if (same) {
        same.qtyMilli += cand.qtyMilli;
        same.sheetCents = same.sheetCents === null && cand.sheetCents === null ? null : (same.sheetCents ?? 0) + (cand.sheetCents ?? 0);
        merged.push(items[idx]!.name);
        continue;
      }
      lines.push({ item: idx, qtyMilli: cand.qtyMilli, cents: 0, sheetCents: cand.sheetCents, row: cand.row });
    }
    for (const l of lines) {
      const it = items[l.item]!;
      l.cents = itemLineCents(l.qtyMilli, it.priceCents, it.sizeMilli);
    }
    const rawSum = lines.reduce((n, l) => n + l.cents, 0);
    const surchargeBp = surchargeOf(card);
    if (surchargeBp > 0) {
      surchargeIdx ??= addSurchargeItem(items, existingByName, taken);
      const it = items[surchargeIdx]!;
      const qtyMilli = Math.round((rawSum * surchargeBp) / 1000);
      lines.push({ item: surchargeIdx, qtyMilli, cents: itemLineCents(qtyMilli, it.priceCents, it.sizeMilli), sheetCents: null, row: null });
    }
    for (const l of lines) items[l.item]!.cards += 1;
    let name = card.title.slice(0, MAX_CARD_NAME);
    if (!card.title) errors.push(`${card.sheet} 第 ${card.row} 行：这张卡没有菜名`);
    else if (card.title.length > MAX_CARD_NAME) errors.push(`${card.sheet} 第 ${card.row} 行「${card.title}」：菜名最多 ${MAX_CARD_NAME} 个字`);
    name = uniqueName(name, cardNames, MAX_CARD_NAME);
    cardNames.add(name);
    if (!lines.length) errors.push(`${card.sheet} 第 ${card.row} 行「${card.title}」：没有原料`);
    if (lines.length > MAX_CARD_LINES) errors.push(`${card.sheet} 第 ${card.row} 行「${card.title}」：原料最多 ${MAX_CARD_LINES} 行`);
    for (const l of lines) {
      if (l.qtyMilli > MAX_QTY_MILLI) errors.push(`${card.sheet} 第 ${l.row} 行：用量太大了`);
    }
    return {
      sheet: card.sheet,
      row: card.row,
      name,
      title: card.title,
      lines,
      surchargeBp,
      totalCents: lines.reduce((n, l) => n + l.cents, 0),
      sheetTotalCents: card.totalCents,
      sheetRawCents: card.rawCents,
      merged,
    };
  });

  for (const it of items) {
    if (it.existing) continue;
    if (it.pack.length > MAX_PACK) errors.push(`${it.source}「${it.sourceName}」：采购单位「${it.pack}」太长`);
    if (it.sizeMilli < 1 || it.sizeMilli > MAX_SIZE_MILLI) errors.push(`${it.source}「${it.sourceName}」：规格不对`);
    if (it.priceCents < 0 || it.priceCents > MAX_PRICE_CENTS) errors.push(`${it.source}「${it.sourceName}」：购入价钱不对`);
  }
  const sheets = [...new Set(raw.map((c) => c.sheet))].map((name) => ({ name, cards: raw.filter((c) => c.sheet === name).length }));
  return { sheets, items, cards, errors };
}

/**
 * 这张卡的总成本加没加损耗、调味料的百分比：表里的总成本离「原料成本 + 那几行」比离「原料成本」近才算加了
 * （西厨房的总成本是公式求和；点心那张调味料一行有数，总成本却是手写的原料合计，没加）
 */
function surchargeOf(card: RawCard): number {
  const extras = card.extras.filter((x) => x.yuan !== null && x.yuan > 0);
  if (!extras.length || card.totalCents === null || card.rawCents === null) return 0;
  const withExtras = card.rawCents + extras.reduce((n, x) => n + cents(x.yuan!), 0);
  return Math.abs(card.totalCents - withExtras) < Math.abs(card.totalCents - card.rawCents) ? extras.reduce((n, x) => n + x.bp, 0) : 0;
}

function addSurchargeItem(items: PlannedItem[], existingByName: Map<string, ExistingItem>, taken: Set<string>): number {
  const ex = existingByName.get(SURCHARGE_ITEM.name);
  const usable = ex && ex.unit === 'pc' && ex.sizeMilli === SURCHARGE_ITEM.sizeMilli && ex.priceCents === SURCHARGE_ITEM.priceCents ? ex : undefined;
  const name = usable ? SURCHARGE_ITEM.name : uniqueName(SURCHARGE_ITEM.name, new Set([...taken, ...existingByName.keys()]), MAX_ITEM_NAME);
  taken.add(name);
  items.push({ ...SURCHARGE_ITEM, name, sourceName: SURCHARGE_ITEM.name, source: '表里「原料损耗成本」「调味料成本」两行', priceFrom: 'surcharge', ...(usable ? { existing: usable } : {}), cards: 0 });
  return items.length - 1;
}
