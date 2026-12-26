// 按门店《SKU 录入》表导入（店主 2026-12-26「我需要能按照表里的 SKU 录入表先录入」「需要严格按照里面必填和选填的规则来，如果不对需要提醒」，docs/ERP_V11.md 第 4.4 节）。
// 规则照这份表「录入检查」那一列的公式，只是一次把这一行的问题都说出来，不是只说第一个；必填与单位换算和新建 SKU 共用 @shared/material-rules。
// 只做纯函数，不碰数据库；预览与写入（锁里）用同一份。

import { effectiveManageMode, type ManageMode } from '@shared/material-categories';
import { SKU_SHEET_REQUIRED, skuProblems } from '@shared/material-rules';
import { formatAmount } from '@shared/money';
import { parseQty, qtyDecimals } from '@shared/quantity';
import { isMeasuredUnit, matchCategory, tidyName } from '@shared/old-stock';
import { roundYuanToCents, scmCode, type ImportLine, type MaterialSheetFormat } from './material-import-format';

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

/** 建档、调整两组大类小类各认一次 */
function readCategory(major: string, minor: string, what: string, refs: SkuRefs, p: string[], w: string[]): SkuCategory | null {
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
  if (!cat.active) p.push(`小类「${label(cat)}」已停用，请换一个，或到「分类与编码」启用`);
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

/** 一行读成要写的值与问题（不看库：编码、条码、同名撞没撞在后面看） */
export function readSkuLine(r: { row: number; cells: string[] }, fmt: MaterialSheetFormat, refs: SkuRefs, hasQuote: (cell: (name: string) => string) => boolean): ImportLine {
  const cell = (name: string) => {
    const i = fmt.col.get(name);
    return i === undefined ? '' : (r.cells[i] ?? '').trim();
  };
  const p: string[] = [];
  const w: string[] = [];
  const filed = readCategory(cell('建档大类'), cell('建档小类'), '', refs, p, w);
  // 编码 = 小类四位 + 流水四位；表里那一列是公式，存成别的格式时可能是空的，按这两格算
  const serialText = cell('流水号').replace(/^(\d+)\.0+$/, '$1');
  const serial = /^\d{1,4}$/.test(serialText) ? Number(serialText) : 0;
  if (!serial) p.push(serialText ? `流水号「${serialText}」不对，要填 1–9999 的整数` : '没填流水号（1–9999，同一个小类里不重复）');
  const written = scmCode(cell('编码'));
  const code = filed && serial ? `${filed.code}${String(serial).padStart(4, '0')}` : written;
  if (written && written !== code) p.push(`SKU编码 ${written} 和小类、流水号对不上（按小类和流水号是 ${code}）`);
  // 发码以后改分类：编码照建档小类，归到调整后的小类
  const [toMajor, toMinor] = [cell('调整大类'), cell('调整小类')];
  const category = toMajor || toMinor ? readCategory(toMajor, toMinor, '调整', refs, p, w) : filed;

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
  p.push(...skuProblems({ ...basics, expiryTracked: shelfText && shelfLifeDays === null ? null : expiryTracked, shelfLifeDays }));

  const refPriceCents = readPrice(cell('参考价（元）').replace(/[¥￥元,，\s]/g, ''), p, w);
  const lowStockMilli = readQty('安全库存', cell('低库存提醒'), p);
  const upper = readQty('库存上限', cell('库存上限'), p);
  if (lowStockMilli !== null && upper !== null && lowStockMilli > upper) p.push('安全库存比库存上限还大');
  // 选填的对不上不拦这一行：先不带，说清楚
  const supplierText = cell('默认供应商');
  const supplier = supplierText ? refs.suppliers.find((s) => s.code === supplierText || tidyName(s.name) === tidyName(supplierText)) : undefined;
  if (supplierText && !supplier?.active) w.push(`默认供应商「${supplierText}」${supplier ? '已停用' : '在供应商档案里没有'}，没带进来`);
  const typeText = cell('管理类型');
  const mode = MODES[typeText];
  if (typeText && !mode) w.push(`管理类型「${typeText}」认不出，按小类的管法`);
  const status = cell('启用状态');
  if (!['', '启用', '停用', '待确认'].includes(status)) p.push(`启用状态「${status}」只能写「启用」「停用」或「待确认」`);
  if (status === '待确认') w.push('启用状态是「待确认」：先按停用建，定了以后在 SKU 维护里启用');
  const note = [...TO_NOTE.filter((c) => cell(c)).map((c) => `${c}：${cell(c)}`), cell('备注')].filter(Boolean).join('；');
  if (note.length > NOTE_MAX) w.push(`备注太长，只留前 ${NOTE_MAX} 个字`);

  const ofCategory = effectiveManageMode(null, category?.manageMode);
  const picked = mode?.(ofCategory);
  return {
    row: r.row,
    code,
    oldCode: scmCode(cell('原编码')),
    name: basics.name,
    problems: p,
    warnings: w,
    quoteCell: hasQuote(cell) ? cell : null,
    pendingCode: false,
    patch: {
      category: null,
      specification: basics.specification || null,
      inventoryUnit: inventoryUnit || null,
      decimals: Math.max(isMeasuredUnit(inventoryUnit) ? 2 : 0, ...[purchaseFactorMilli, issueFactorMilli, lowStockMilli].map((v) => qtyDecimals(v ?? 0))),
      purchaseUnit: basics.purchaseUnit || null,
      purchaseFactorMilli,
      refPriceCents,
      defaultSupplierId: supplier?.active ? supplier.id : null,
      lowStockMilli,
      expiryTracked,
      shelfLifeDays,
      location: null,
      barcode: cell('条形码') || null,
      note: note.slice(0, NOTE_MAX) || null,
      brand: cell('品牌') || null,
      issueUnit: basics.issueUnit || null,
      issueFactorMilli,
      categoryId: category?.id ?? null,
      // 和小类的管法一样的不单独记，以后小类改了跟着走
      manageMode: picked === undefined ? undefined : picked === ofCategory ? null : picked,
      active: status === '' ? null : status === '启用',
    },
  };
}

/** 名称、规格、品牌都一样：表里只能有一行（两份同样的东西库存会分开记） */
export function markSameRows(lines: readonly ImportLine[]) {
  const seen = new Map<string, number>();
  for (const l of lines) {
    if (!l.name || !l.patch.specification) continue;
    const key = [l.name, l.patch.specification, l.patch.brand ?? ''].map(tidyName).join('\n');
    const first = seen.get(key);
    if (first === undefined) seen.set(key, l.row);
    else l.problems.push(`和第 ${first} 行的名称、规格、品牌都一样：是同一样只留一行，不是就把规格写清楚`);
  }
}

/** 编码被别的东西占了时，这个小类接下来能用的号（已有的、换掉的旧编码、这份表里写的都算用过）；给过的记进 used，下一行不再给同一个 */
export function nextFreeSerial(code: string, used: Set<string>): string {
  const prefix = code.slice(0, 4);
  let top = 0;
  for (const c of used) if (c.length === 8 && c.startsWith(prefix)) top = Math.max(top, Number(c.slice(4)) || 0);
  if (top >= 9999) return '';
  used.add(`${prefix}${String(top + 1).padStart(4, '0')}`);
  return `，流水号可以改成 ${top + 1}`;
}
