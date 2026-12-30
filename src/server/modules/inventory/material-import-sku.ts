// 按门店《SKU 录入》表导入（店主 2026-12-26「我需要能按照表里的 SKU 录入表先录入」「需要严格按照里面必填和选填的规则来，如果不对需要提醒」，docs/ERP_V11.md 第 4.4 节）。
// 规则照这份表「录入检查」那一列的公式，只是一次把这一行的问题都说出来，不是只说第一个；必填与单位换算和新建 SKU 共用 @shared/material-rules。
// 只做纯函数，不碰数据库；预览与写入（锁里）用同一份。

import type { MaterialImportDuplicateGroup, MaterialImportDuplicatePick, MaterialImportDuplicateRow } from '@shared/inventory';
import { effectiveManageMode, type ManageMode } from '@shared/material-categories';
import { MANAGE_MODE_SHEET_NAMES, SKU_SHEET_REQUIRED, skuProblems } from '@shared/material-rules';
import { formatAmount } from '@shared/money';
import { parseQty, qtyDecimals } from '@shared/quantity';
import { isMeasuredUnit, matchCategory, tidyName } from '@shared/material-rules';
import { codesAfter } from './category-write';
import { roundYuanToCents, scmCode, type ImportLine, type MaterialSheetFormat } from '../../spreadsheets/inventory/material-import-format';

export interface SkuCategory {
  id: number;
  code: string;
  majorName: string;
  name: string;
  manageMode: ManageMode;
  active: boolean;
}
export interface SkuRefs {
  categories: readonly SkuCategory[];
  suppliers: readonly { id: number; code: string; name: string; active: boolean }[];
}

/** 按表更新时表里这个编码已有的那一样：空着的格子照它的算，不当成漏填 */
export interface KnownSku {
  code: string;
  categoryId: number | null;
  /** 单独定的管法，null = 照小类；effectiveMode 是算下来现在的 */
  manageMode: ManageMode | null;
  effectiveMode: ManageMode;
  specification: string;
  inventoryUnit: string;
  decimals: number;
  purchaseUnit: string;
  purchaseFactorMilli: number;
  issueUnit: string;
  issueFactorMilli: number;
  defaultSupplierId: number | null;
  expiryTracked: boolean;
  shelfLifeDays: number | null;
}

/** 表里的列名 → 认列时用的规范名；没列的两边一样 */
const CANON: Record<string, string> = { 商品名称: '名称', 规格型号: '规格', 采购换算: '换算' };
/** 必填的列表里缺了哪几列 */
export const missingSkuColumns = (fmt: MaterialSheetFormat) => SKU_SHEET_REQUIRED.filter((c) => !fmt.has(CANON[c] ?? c));

/** 系统没有单独一栏的，原样记进备注 */
const TO_NOTE = ['常用部门', '默认仓库', '是否可售', '库存上限', '采购周期（天）', '最小采购量', '会计科目'];
const NOTE_MAX = 200;
/** 管理类型 → 管法；「周转用品」里毛巾浴服这类小类本来就按布草管，其余按耐用 */
const MODES: Record<string, (ofCategory: ManageMode) => ManageMode> = {
  消耗品: () => 'consume',
  周转用品: (own) => (own === 'linen' ? 'linen' : 'durable'),
  耐用工具: () => 'durable',
  设备设施: () => 'durable',
  零售商品: () => 'goods',
};
const label = (c: { code: string; name: string }) => `${c.code} ${c.name}`;

/** 建档、调整两组大类小类各认一次；stay：已有物料本来就在里面的小类，停用了也不拦（不是这次选的） */
function readCategory(major: string, minor: string, what: string, refs: SkuRefs, p: string[], w: string[], stay: (c: SkuCategory) => boolean = () => false): SkuCategory | null {
  if (!major || !minor) {
    p.push(what ? `${what}大类和${what}小类要一起填` : `没选${!major && !minor ? '建档大类和建档小类' : !major ? '建档大类' : '建档小类'}`);
    return null;
  }
  const cat = matchCategory(minor, refs.categories);
  if (!cat) {
    p.push(`${what || '建档'}小类「${minor}」在分类字典里没有`);
    return null;
  }
  const digits = /^\d{2}(?!\d)/.exec(major.normalize('NFKC'))?.[0];
  if (digits ? digits !== cat.code.slice(0, 2) : tidyName(major) !== tidyName(cat.majorName)) {
    p.push(`${what || '建档'}大类「${major}」和小类「${minor}」对不上`);
    return null;
  }
  if (!cat.active && !stay(cat)) p.push(`小类「${label(cat)}」已停用，请换一个，或到「分类与编码」启用`);
  const written = minor.normalize('NFKC').replace(/^\d{4}\s*/, '');
  if (written && !minor.includes('/') && tidyName(written) !== tidyName(cat.name)) w.push(`小类 ${cat.code} 在系统里叫「${cat.name}」，表里写的是「${written}」：按编码归`);
  return cat;
}

/** 元 → 分：系统记到分，更细的四舍五入并提醒；不到 1 分的不带 */
function readPrice(text: string, p: string[], w: string[]): number | null {
  if (!text) return null;
  const cents = roundYuanToCents(text);
  if (cents === undefined) {
    p.push(`参考采购价「${text}」不对（写元，0 或更大的数）`);
    return null;
  }
  const more = /\.\d\d(\d+)/.exec(text)?.[1] ?? '';
  // Excel 存小数的零头（9.350000000000001、9.349999999999999）不算写得更细
  if (!/[1-9]/.test(more) || /^(0{6,}|9{6,})/.test(more)) return cents;
  if (cents === 0) {
    w.push(`参考采购价 ${text} 元不到 1 分钱，没带进来：换成大一点的采购单位再填`);
    return null;
  }
  w.push(`参考采购价 ${text} 元，系统记到分，按 ${formatAmount(cents)} 元记`);
  return cents;
}

/** 数量：没填 null，填得不对也是 null 并写明 */
function readQty(name: string, text: string, p: string[]): number | null {
  if (!text) return null;
  const v = parseQty(text, 3);
  if (v !== null && v >= 0) return v;
  p.push(`${name}「${text}」不对（0 或更大的数，最多 3 位小数）`);
  return null;
}

const ONE = 1000;
/** 换算没写：单位没换的照原来的，换成和库存单位一样的是 1，换成别的单位要写 */
const keepFactor = (typed: string, unit: string, had: { unit: string; factor: number }, stock: string) =>
  typed ? parseQty(typed, 3) : !unit || unit === had.unit ? (had.unit ? had.factor : ONE) : unit === stock ? ONE : null;

/** 已有的那一样：表里空着的照它现在的，凑齐了再核对单位和换算（以前建的可能没有领用单位，不拦） */
function fillKnown(cell: (name: string) => string, had: KnownSku) {
  const inventoryUnit = cell('库存单位') || had.inventoryUnit;
  return {
    name: cell('名称'),
    specification: cell('规格') || had.specification || '通用',
    inventoryUnit,
    purchaseUnit: cell('采购单位') || had.purchaseUnit,
    purchaseFactorMilli: keepFactor(cell('换算'), cell('采购单位'), { unit: had.purchaseUnit, factor: had.purchaseFactorMilli }, inventoryUnit),
    issueUnit: cell('领用单位') || had.issueUnit || inventoryUnit,
    issueFactorMilli: keepFactor(cell('领用换算'), cell('领用单位'), { unit: had.issueUnit, factor: had.issueFactorMilli }, inventoryUnit),
  };
}

/**
 * 一行读成要写的值与问题（不看库：编码、条码、同名撞没撞在后面看）。
 * known：按表更新时按编码找已有的那一样；找到的空着的格子不改
 */
export function readSkuLine(
  r: { row: number; cells: string[] },
  fmt: MaterialSheetFormat,
  refs: SkuRefs,
  hasQuote: (cell: (name: string) => string) => boolean,
  known: (code: string) => KnownSku | undefined = () => undefined,
): ImportLine {
  const cell = (name: string) => {
    const i = fmt.col.get(name);
    return i === undefined ? '' : (r.cells[i] ?? '').trim();
  };
  const p: string[] = [];
  const w: string[] = [];
  const written = scmCode(cell('编码'));
  const had = known(written);
  const [major, minor] = [cell('建档大类'), cell('建档小类')];
  // 以前导出来的表，换过小类的把编码那个小类写在建档两格：停用了也不拦
  const filed = had && !major && !minor ? null : readCategory(major, minor, '', refs, p, w, (c) => !!had && (c.id === had.categoryId || had.code.startsWith(c.code)));
  // 填了「调整小类」的归到调整后的小类，编码也用那个小类的（店主 2026-12-27，DA83）；表里的流水号不看（ES79）
  const [toMajor, toMinor] = [cell('调整大类'), cell('调整小类')];
  const category = toMajor || toMinor ? readCategory(toMajor, toMinor, '调整', refs, p, w, (c) => c.id === had?.categoryId) : filed;

  const inventoryUnit = cell('库存单位');
  const purchaseFactorMilli = parseQty(cell('换算'), 3);
  const issueFactorMilli = parseQty(cell('领用换算'), 3);
  const expiryText = cell('管效期');
  const expiryTracked = expiryText === '是' ? true : expiryText === '否' ? false : null;
  if (expiryText && expiryTracked === null) p.push(`管理效期「${expiryText}」只能写「是」或「否」`);
  const shelfText = cell('保质期天数').replace(/^(\d+)\.0+$/, '$1');
  const shelfLifeDays = /^[1-9]\d*$/.test(shelfText) ? Number(shelfText) : null;
  if (shelfText && shelfLifeDays === null) p.push(`保质期（天）「${shelfText}」要是大于 0 的整数`);
  const basics = { name: cell('名称'), specification: cell('规格'), inventoryUnit, purchaseUnit: cell('采购单位'), purchaseFactorMilli, issueUnit: cell('领用单位'), issueFactorMilli };
  const filled = had && fillKnown(cell, had);
  if (filled) {
    // 效期只核对这次改的：原来就管效期、没填天数的不拦
    const turnedOn = expiryTracked && !had!.expiryTracked && had!.shelfLifeDays === null;
    p.push(...skuProblems({ ...filled, expiryTracked: turnedOn || (expiryTracked === false && shelfText) ? expiryTracked : null, shelfLifeDays }));
  } else p.push(...skuProblems({ ...basics, expiryTracked: shelfText && shelfLifeDays === null ? null : expiryTracked, shelfLifeDays }));

  const refPriceCents = readPrice(cell('参考价（元）').replace(/[¥￥元,，\s]/g, ''), p, w);
  const lowStockMilli = readQty('安全库存', cell('低库存提醒'), p);
  const upper = readQty('库存上限', cell('库存上限'), p);
  if (lowStockMilli !== null && upper !== null && lowStockMilli > upper) p.push('安全库存比库存上限还大');
  // 选填的对不上不拦这一行：先不带，说清楚
  const supplierText = cell('默认供应商');
  const supplier = supplierText ? refs.suppliers.find((s) => s.code === supplierText || tidyName(s.name) === tidyName(supplierText)) : undefined;
  if (supplierText && !supplier?.active && !(supplier && supplier.id === had?.defaultSupplierId)) w.push(`默认供应商「${supplierText}」${supplier ? '已停用' : '在供应商档案里没有'}，没带进来`);
  const typeText = cell('管理类型');
  // 已有的：写的就是现在的管法，不算改（改了小类的照新小类走）
  const mode = had && typeText === MANAGE_MODE_SHEET_NAMES[had.effectiveMode] ? undefined : MODES[typeText];
  if (typeText && !MODES[typeText]) w.push(`管理类型「${typeText}」认不出，按小类的管法`);
  const status = cell('启用状态');
  if (!['', '启用', '停用', '待确认'].includes(status)) p.push(`启用状态「${status}」只能写「启用」「停用」或「待确认」`);
  if (status === '待确认' && !had) w.push('启用状态是「待确认」：先按停用建，定了以后在 SKU 维护里启用');
  const note = [...TO_NOTE.filter((c) => cell(c)).map((c) => `${c}：${cell(c)}`), cell('备注')].filter(Boolean).join('；');
  if (note.length > NOTE_MAX) w.push(`备注太长，只留前 ${NOTE_MAX} 个字`);

  const ofCategory = effectiveManageMode(null, category?.manageMode);
  const picked = mode?.(ofCategory);
  // 换了小类、管理类型那一格还是原来的：照新小类走，说一声（真要单独定的，换完再填一次）
  if (had && typeText && !mode && MODES[typeText] && had.manageMode === null && category && category.id !== had.categoryId && MODES[typeText](ofCategory) !== ofCategory) {
    w.push(`小类换成了 ${category.code} ${category.name}，管理类型跟着变成「${MANAGE_MODE_SHEET_NAMES[ofCategory]}」；要单独定成「${typeText}」，换好小类以后再导一次`);
  }
  const needed = Math.max(0, ...[purchaseFactorMilli, issueFactorMilli, lowStockMilli].map((v) => qtyDecimals(v ?? 0)));
  const decimals = Math.max(isMeasuredUnit(inventoryUnit) ? 2 : 0, needed);
  return {
    row: r.row,
    // 只用来认是不是已有的那一样（keepKnownCodes）：新建的由系统编，表里的编码和流水号不用（店主 2026-12-27，ES79）
    code: written,
    oldCode: scmCode(cell('原编码')),
    name: basics.name,
    problems: p,
    warnings: w,
    quoteCell: hasQuote(cell) ? cell : null,
    pendingCode: false,
    numberIn: category && { id: category.id, code: category.code, name: category.name },
    patch: {
      category: null,
      specification: basics.specification || null,
      inventoryUnit: inventoryUnit || null,
      // 已有的：单位没换就不动小数位，除非表里的数要更多位
      decimals: !had || (inventoryUnit && inventoryUnit !== had.inventoryUnit) ? decimals : needed > had.decimals ? needed : null,
      purchaseUnit: basics.purchaseUnit || null,
      // 已有的：换算空着、单位换成和库存单位一样的，换算跟着改成 1
      purchaseFactorMilli: filled ? filled.purchaseFactorMilli : purchaseFactorMilli,
      refPriceCents,
      defaultSupplierId: supplier?.active ? supplier.id : null,
      lowStockMilli,
      expiryTracked,
      shelfLifeDays,
      location: cell('库位') || null,
      barcode: cell('条形码') || null,
      note: note.slice(0, NOTE_MAX) || null,
      brand: cell('品牌') || null,
      issueUnit: basics.issueUnit || null,
      issueFactorMilli: filled ? (basics.issueUnit || cell('领用换算') ? filled.issueFactorMilli : null) : issueFactorMilli,
      categoryId: category?.id ?? null,
      // 和小类的管法一样的不单独记，以后小类改了跟着走
      manageMode: picked === undefined ? undefined : picked === ofCategory ? null : picked,
      active: status === '' || (had && status === '待确认') ? null : status === '启用',
    },
  };
}

export interface DuplicateRowsResult {
  /** 至少出现 2 次的重复组（按首次出现的行号排） */
  groups: MaterialImportDuplicateGroup[];
  /** 每组里除保留行外要跳过的重复行 → 保留哪一行 */
  dropped: Map<ImportLine, number>;
  /** 请求里指定了保留行但对不上的 firstRow（表变了或行号无效） */
  stale: number[];
}

/**
 * 名称、规格、品牌都一样的行按组归出来（只看自己没有其他问题的行）：
 * 默认每组保留最先出现的那一行，也可按 picks 指定保留组里的哪一行；其余重复行记入 dropped 跳过，不再当失败行拦住。
 */
export function resolveDuplicateRows(
  lines: readonly ImportLine[],
  picks: readonly MaterialImportDuplicatePick[],
  meta: { category: (id: number | null) => string; hasPictures: (row: number) => boolean; showPrices: boolean },
): DuplicateRowsResult {
  const byKey = new Map<string, ImportLine[]>();
  for (const l of lines) {
    if (l.problems.length || !l.name || !l.patch.specification) continue;
    const key = [l.name, l.patch.specification, l.patch.brand ?? ''].map(tidyName).join('\n');
    const bucket = byKey.get(key);
    if (bucket) bucket.push(l);
    else byKey.set(key, [l]);
  }
  const pickMap = new Map(picks.map((p) => [p.firstRow, p.keepRow]));
  const groups: MaterialImportDuplicateGroup[] = [];
  const dropped = new Map<ImportLine, number>();
  const stale: number[] = [];
  const validFirstRows = new Set<number>();

  for (const bucket of byKey.values()) {
    if (bucket.length < 2) continue;
    const first = bucket[0]!;
    validFirstRows.add(first.row);
    const wanted = pickMap.get(first.row);
    let keepRow = first.row;
    if (wanted !== undefined) {
      if (bucket.some((l) => l.row === wanted)) keepRow = wanted;
      else stale.push(first.row);
    }
    const rows: MaterialImportDuplicateRow[] = bucket.map((l) => ({
      row: l.row,
      code: l.code,
      category: l.numberIn ? `${l.numberIn.code} ${l.numberIn.name}` : meta.category(l.patch.categoryId),
      unit: l.patch.inventoryUnit ?? '',
      refPriceCents: meta.showPrices ? l.patch.refPriceCents : null,
      hasQuote: l.quoteCell !== null,
      hasPictures: meta.hasPictures(l.row),
    }));
    groups.push({
      firstRow: first.row,
      name: first.name,
      specification: first.patch.specification ?? '',
      brand: first.patch.brand ?? '',
      rows,
      keepRow,
    });
    for (const l of bucket) {
      if (l.row !== keepRow) dropped.set(l, keepRow);
    }
  }
  for (const p of picks) {
    if (!validFirstRows.has(p.firstRow) && !stale.includes(p.firstRow)) stale.push(p.firstRow);
  }
  groups.sort((a, b) => a.firstRow - b.firstRow);
  return { groups, dropped, stale };
}

/**
 * 追加、全部覆盖时表里写的编码只当线索：find 认得出（系统里就是这个编码、名称规格也一样）的才算已有的那一样，同一样只算一行；
 * 别的（公式按表里的流水号拼的、给了别的东西的）清掉，照名称规格去认，认不出的当新物品编号。按表更新只看编码，不走这里
 */
export function keepKnownCodes<M extends { id: number }>(lines: readonly ImportLine[], find: (l: ImportLine) => M | undefined) {
  const seen = new Set<number>();
  for (const l of lines) {
    const hit = l.code ? find(l) : undefined;
    if (hit && !seen.has(hit.id)) seen.add(hit.id);
    else l.code = '';
  }
}

/**
 * 给要写的行发号：按小类、按行的先后，接着系统里用过的最大号（taken：现在的编码和换掉的旧编码）往下编。
 * 只给真要写的行，有问题的、不新建的不占号。返回行号 → 编码
 */
export function numberRows(rows: readonly { row: number; numberIn: ImportLine['numberIn'] }[], taken: readonly string[]): Map<number, string> {
  const groups = new Map<string, { category: NonNullable<ImportLine['numberIn']>; rows: number[] }>();
  for (const { row, numberIn } of rows) {
    if (!numberIn) continue;
    const g = groups.get(numberIn.code);
    if (g) g.rows.push(row);
    else groups.set(numberIn.code, { category: numberIn, rows: [row] });
  }
  const out = new Map<number, string>();
  for (const [prefix, g] of groups) {
    const used = new Set(taken.filter((c) => /^\d{8}$/.test(c) && c.startsWith(prefix)).map((c) => Number(c.slice(4))));
    const codes = codesAfter(g.category, used, g.rows.length);
    g.rows.sort((x, y) => x - y).forEach((row, i) => out.set(row, codes[i]!));
  }
  return out;
}
