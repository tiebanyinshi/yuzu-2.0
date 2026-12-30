// 物料批量导入（8.3.14 ERP V1.1 FR-04，docs/ERP_V11.md 第 4 节）：下载模板 → 选 CSV 或 Excel → 预览逐行校验 → 写入。
//
// 与供应商导入（imports.ts）不同的地方（需求原文）：
//   · 编码已存在的跳过并提示（不报错、不覆盖）；有问题的行不建、其余照常建——结果写明建了几样、跳过与失败的行号和原因，
//     导入记录里留着这份结果（erp_imports.result），事后还能查；
//   · 每一行照手工建物料的同一套校验（MaterialInput），默认供应商按编码找。
// 同一个文件（按内容摘要）只写入一次，写入带操作编号（页面先存在本机，结果待确认时按编号查回或确认作废，AGENTS.md）。
// 并发：不锁物料表，每行 INSERT … ON CONFLICT DO NOTHING——编码在这期间被别人建了的同样记为跳过，条形码撞了的记为失败。
// SKU 物料信息导入（店主 2026-12-11「从同一张表格导入商品和报价」，ES28，docs/ERP_SUPPLY_1209.md 第 17 节）：
//   · 表头有「未税单价（元）」的，一行写了供应商或单价的同一行一并建这一家的报价（规矩同商城 SKU 导入，shop-quote-row.ts）：
//     报价编码编成「物品编码-供应商编码」，建成草稿或（预览里勾了）待审核，上架照旧要另一位有「采购规则」权限的同事审核；
//   · 物品已有（追加时编码已有）的：物品资料不改，报价照建——已经导过物品的表加上报价几列再导一次就行；
//   · 报价有问题的整行不导（物品也不建、不改），这家供应商已有这样物品的报价的不重复建（提醒）；
//   · 表里有报价要有维护商城 SKU 的权限（purchase.manage）、ERP 开着采购商城，否则整份不导。
//   报价在建完、改完物料以后一句 INSERT … ON CONFLICT DO NOTHING 建（不锁 SKU、供应商，同新建 SKU；docs/LOCKING.md）。
// 店主 2026-12-11（「A+C，全部覆盖允许再写一次，多确认一次就行」，docs/ERP_SUPPLY_1209.md 第 18 节）：
//   · ES35：SCM 表「处理结果：待确认」、新编号还没定的行，有原物品编号的先用原物品编号导入，备注开头记「新编号待确认」（物品资料按它筛）；
//     新编号定了以后表里填上、原物品编号不变，再导入就按原物品编号改成新编号、备注那几个字去掉；原物品编号也空着的照旧不导入；
//   · ES36：全部覆盖同一个文件可以再写一次：页面多确认一次、带上确认时看到的最近那次导入记录（repeatOf），记第几次重写（erp_imports.repeat_no，迁移 666）。
// 店主 2026-12-26（「加上同名提醒」，ES51，同上第 27 节）：要新建的行名称和规格与已有物料、或表里前面一行相同的，逐行选是不是同一样，
//   没选完不写（material-import-same.ts）；选了是同一样的不新建——追加时原物料不改，全部覆盖时原物料按这一行更新、改成表里的编码。
// 店主 2026-12-27（「改成自动接号」「流水号不按表格的走，不是必填项」，ES79，docs/ERP_V11.md 第 4.4 节）：《SKU 录入》表新建的由系统按小类接着编号，
//   表里的流水号不看，编码只用来认已有的那一样。写入时先锁住用到的小类（排在物料前面），号是锁里照现在的物料排的。
// 店主 2026-12-27（「全部覆盖太危险了，能不能加一个退回上一个版本」，ES85，docs/ERP_V11.md 第 4.8 节）：全部覆盖改之前先留底，能退回（material-import-revert.ts）。

// 店主 2026-12-27（「三样都做」，docs/ERP_V11.md 第 4.7 节）：
//   · 按表更新：导出来的表改完导回来。编码已有的只改真改了的几项，空着的格子不改；没有的新建；表里没有的物料不动、不停用；
//   · 表里带的商品图跟着进去（material-import-pictures.ts）：三种方式都是加到已有图的后面，追加时编码已有的资料不改、图照加。

import { usageMaterials } from './usage-materials';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  MATERIAL_IMPORT_COLUMNS,
  MATERIAL_IMPORT_MAX_ROWS,
  MATERIAL_QUOTE_COLUMNS,
  MATERIAL_IMPORT_MODES,
  MATERIAL_IMPORT_REQUIRED,
  PENDING_CODE_NOTE,
  hasPendingCode,
  type MaterialCodeChoice,
  type MaterialCodeColumn,
  type MaterialImportDuplicateGroup,
  type MaterialImportDuplicatePick,
  type MaterialImportFormulaError,
  type MaterialImportIssue,
  type MaterialImportMode,
  type MaterialImportOldMatch,
  MATERIAL_IMPORT_MAX_IMAGES,
  type MaterialImportPreview,
  type MaterialImportQuote,
  type MaterialImportResult,
  type MaterialImportSameName,
  type MaterialImportSamePick,
  type Material,
  type MaterialSheetKind,
} from '@shared/inventory';
import { effectiveManageMode, isIssuedCode, ownCodeIn, type ManageMode } from '@shared/material-categories';
import { isExportedSheet, unitProblems } from '@shared/material-rules';
import { SIMILAR_LIMIT, specKey } from '@shared/material-similar';
import { sameUnit, tidyName } from '@shared/material-rules';
import { can } from '@shared/permissions';
import { SHOP_SKU_STATUS_LABELS, type ShopSkuStatus } from '@shared/shop';
import { parseYuan } from '@shared/money';
import { fitsDecimals, parseQty } from '@shared/quantity';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import type { Sheet } from '../../lib/sheet-read';
import { prepareImport, readMaterialFile } from '../../spreadsheets/run';
import { encoding, oneFile, sheetFile } from '../../lib/sheet-upload';
import { parse } from '../../lib/validate';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { withTx } from '../../lib/tx';
import { replyOnce, replyXlsx } from '../../lib/replies';
import { toColumns } from '../../lib/columns';
import { enabledErpModules } from '../erp';
import { loadQuoteRefs, readQuote, type QuoteFields, type QuoteRefs } from '../shop-quote-row';
import { categoryCodes, lockCategories } from './category-write';
import { MaterialInput } from './master';
import { matchSameNames } from './material-import-same';
import {
  choiceProblem,
  codeChoiceNeeded,
  codeColumns,
  materialFormat,
  roundYuanToCents,
  scmCategory,
  scmCode,
  scmNote,
  suggestedChoice,
  type ImportLine,
  type ImportPatch,
  type MaterialSheetFormat,
} from '../../spreadsheets/inventory/material-import-format';
import { changesOf } from './material-import-changes';
import { addPictures, crowded, loadUploaded, type PicturePlan } from './material-import-pictures';
import { canSeePrices } from './price-guard';
import { findFormulaErrors, markFormulaErrors, sayFormulaErrors, sayQuoteFormulaErrors, sumFormulaErrors } from './material-import-formulas';
import { keepKnownCodes, missingSkuColumns, numberRows, readSkuLine, resolveDuplicateRows, type SkuCategory, type SkuRefs } from './material-import-sku';
import { latestRevertibleSql, registerMaterialImportRevertRoutes, takeSnapshot, type StoredRevert } from './material-import-revert';
import { materialImportTemplate } from './material-import-template';

const FileFields = sheetFile(200).extend({
  encoding,
  mode: z.enum(MATERIAL_IMPORT_MODES, '导入方式只能选：追加、按表更新、全部覆盖').default('append'),
  /** 追加时原物品编号已有的：true = 覆盖（原物料改成新编号、按表更新），false = 跳过（店主 2026-12-05「需要提醒是否覆盖」） */
  overwriteOld: z.boolean().default(false),
  /** 编码列的用途（店主 2026-12-10：表里有多个编码时由导入的人选哪一列当 SKU 编码）；不给的按表头猜，两列以上都像 SKU 编码时必须给 */
  columns: z
    .object({
      code: z.number().int().min(0).max(500),
      oldCode: z.number().int().min(0).max(500).nullable().default(null),
      barcode: z.number().int().min(0).max(500).nullable().default(null),
    })
    .nullable()
    .default(null),
  /** 一并建的报价建成待审核（同点「提交」）；false 建成草稿（ES28） */
  submitQuotes: z.boolean().default(false),
  /** 名称和规格相同的行选的是不是同一样（ES51）：same = 是哪一样的编码，null = 不是、照建；seen = 选的时候列出来的几样 */
  sameNames: z
    .array(z.object({ row: z.number().int().positive(), same: z.string().max(16).nullable(), seen: z.array(z.string().max(16)).max(SIMILAR_LIMIT) }))
    .max(MATERIAL_IMPORT_MAX_ROWS)
    .default([]),
  /** 表内重复项（名称、规格、品牌都一样）确认每组只导入一项，其余重复行跳过；false = 还没确认 */
  dedupeRows: z.boolean().default(false),
  /** 表内重复项每组保留哪一行（未指定的默认保留首行） */
  keepRows: z
    .array(z.object({ firstRow: z.number().int().positive(), keepRow: z.number().int().positive() }))
    .max(MATERIAL_IMPORT_MAX_ROWS)
    .default([]),
  /** 表里带图的：浏览器按每张图的校验码算的指纹（图片本体不随表格上传）；表格一样、图换过的不算同一个文件 */
  mediaKey: z.string().max(64).default(''),
});
const PICK_ONE = { message: '请选择一个 CSV 或 Excel 文件', path: ['csv'] };
const FileInput = FileFields.refine(oneFile, PICK_ONE);
const ApplyInput = FileFields.extend({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 表里的图：文件里的路径 → 传好的图片编号（没传上来的不在里面，写入时写明是哪几行） */
  images: z
    .array(z.object({ path: z.string().max(200), imageId: z.number().int().positive() }))
    .max(MATERIAL_IMPORT_MAX_IMAGES, `一次最多导 ${MATERIAL_IMPORT_MAX_IMAGES} 张图，请分几份导`)
    .default([]),
  /** 全部覆盖要页面上再确认一次（会停用表里没有的物料） */
  confirmReplace: z.boolean().default(false),
  /**
   * 同一个文件再按全部覆盖写一次（店主 2026-12-11「全部覆盖允许再写一次，多确认一次就行」，ES36）：页面确认时看到的最近那次导入记录。
   * 不给的照旧「同一个文件只写一次」，拿回原来那次；给了的要与锁里查到的最近一次一样，不一样（这期间别人又写过）请重新预览
   */
  repeatOf: z.number().int().positive().nullable().default(null),
})
  .refine(oneFile, PICK_ONE)
  .refine((f) => f.mode !== 'replace' || f.confirmReplace, { message: '全部覆盖会停用表里没有的物料，请先在页面上确认', path: ['confirmReplace'] });

const YES = new Set(['是', '管', 'Y', 'y', 'yes', 'YES', '1', '√', '✓']);
const NO = new Set(['', '否', '不管', 'N', 'n', 'no', 'NO', '0']);
/** 按表更新和全部覆盖记成同一类：都会改已有的、都能再写一次；是哪一种写在记录的 mode 里 */
const KIND: Record<MaterialImportMode, string> = { append: 'materials', update: 'materials_replace', replace: 'materials_replace' };
const SKIP_HINT = '追加不改已有的，要改请选「按表更新」，或在 SKU 维护里改';

/** 一并建的一条报价：materialId 为 null 的是这次新建的物料，写入时按编码找回 id */
interface QuoteReady {
  row: number;
  code: string;
  materialId: number | null;
  materialName: string;
  skuCode: string;
  f: QuoteFields;
}
/** categoryId、manageMode：《SKU 录入》表选好的小类与管法；别的表没有，小类按分类文字与编码认。numberIn 有值的编码由系统编 */
type Ready = { row: number; code: string; name: string; input: z.infer<typeof MaterialInput>; categoryId: number | null; manageMode: ManageMode | null; numberIn: ImportLine['numberIn'] };
/** perInventoryUnit：参考价是按库存单位写的（SCM 表的年采购单价），写入时按换算折成每个采购单位的价 */
type Upd = { row: number; id: number; code: string; name: string; from: string | null; patch: ImportPatch; perInventoryUnit: boolean; numberIn: ImportLine['numberIn']; changes?: string[] };
type Existing = Pick<
  Material,
  'id' | 'code' | 'name' | 'specification' | 'active' | 'inventoryUnit' | 'decimals' | 'hasMoves' | 'barcode' | 'stockMilli' | 'tracked' | 'note' | 'category' | 'location'
> &
  Pick<Material, 'purchaseUnit' | 'purchaseFactorMilli' | 'refPriceCents' | 'defaultSupplierId' | 'lowStockMilli' | 'expiryTracked' | 'shelfLifeDays'> & {
    formerCodes: string[];
    mergedIntoId: number | null;
    brand: string;
    issueUnit: string;
    issueFactorMilli: number;
    categoryId: number | null;
    /** 单独定的管法；ofCategory 是小类的 */
    manageMode: ManageMode | null;
    ofCategory: ManageMode | null;
    imageCount: number;
    usedInRecipe: boolean;
  };
interface Plan {
  sheet: Sheet;
  format: MaterialSheetKind;
  codeColumns: MaterialCodeColumn[];
  /** 按的编码列用途；null = 两列以上像 SKU 编码、还没选（这时下面都是空的） */
  codeChoice: MaterialCodeChoice | null;
  ready: Ready[];
  updates: Upd[];
  deactivate: Existing[];
  skipped: MaterialImportIssue[];
  failed: MaterialImportIssue[];
  warnings: MaterialImportIssue[];
  formulaErrors: MaterialImportFormulaError[];
  oldMatches: MaterialImportOldMatch[];
  /** 名称和规格相同、问是不是同一样的行（ES51）；staleSame：选了是同一样、现在已经对不上的行 */
  sameNames: MaterialImportSameName[];
  staleSame: number[];
  /** 表内名称、规格、品牌都一样的重复组；staleDuplicates：指定保留行对不上的组 */
  duplicateGroups: MaterialImportDuplicateGroup[];
  staleDuplicates: number[];
  /** 这次读到的全部已有物料（写入时核对是不是都锁住了） */
  seenIds: number[];
  /** 表里带了报价几列；quotes 是一并建的报价（ES28） */
  quoteMode: boolean;
  quotes: QuoteReady[];
  /** 系统编的号：行号 → 编码（ES79） */
  numbers: Map<number, string>;
  /** 按表更新时一项都没改的几行 */
  unchanged: number;
  /** 表里带图的行：加到哪一样物料上 */
  pictures: PicturePlan[];
}

/** 计划时要的：今天（报价有效期）、导入的人能不能建报价（权限与采购商城开关）、看不看得到单价 */
interface PlanCtx {
  today: string;
  canQuote: boolean;
  prices: boolean;
}

const FIELD_LABELS: Record<string, string> = {
  code: '编码',
  name: '名称',
  category: '分类',
  specification: '规格',
  inventoryUnit: '库存单位',
  decimals: '小数位',
  purchaseUnit: '采购单位',
  purchaseFactorMilli: '换算',
  refPriceCents: '参考价',
  lowStockMilli: '低库存提醒',
  barcode: '条形码',
  brand: '品牌',
  issueUnit: '领用单位',
  issueFactorMilli: '领用换算',
  location: '库位',
  shelfLifeDays: '保质期天数',
  note: '备注',
};

/** 编码一样的两边是不是同一样：名称一样，规格有一边没写也算（写了「通用」的算写了：和「加长」是两样） */
const sameThing = (m: { name: string; specification: string }, l: ImportLine) => {
  const [a, b] = [m.specification, l.patch.specification ?? ''];
  return tidyName(m.name) === tidyName(l.name) && (!a || !b || specKey(a) === specKey(b));
};
const hasQuote = (cell: (name: string) => string) => MATERIAL_QUOTE_COLUMNS.some((c) => cell(c) !== '');

/** 一行读成文件里写的值与问题（不看库；编码有没有、条形码撞没撞在后面看） */
function readLine(r: Sheet['rows'][number], fmt: MaterialSheetFormat, supplierByCode: Map<string, { id: number; active: boolean }>): ImportLine {
  const cell = (name: string) => {
    const i = fmt.col.get(name);
    return i === undefined ? '' : (r.cells[i] ?? '').trim();
  };
  const scm = fmt.kind === 'scm';
  const oldCode = scm ? scmCode(cell('原编码')) : cell('原编码');
  const p: string[] = [];
  const w: string[] = [];
  let code = scm ? scmCode(cell('编码')) : cell('编码');
  // 新编号待确认（店主 2026-12-11「A+C」，ES35）：有原物品编号的先用原物品编号导入、备注记「新编号待确认」，
  // 新编号定了以后表里填上、原物品编号不变，再导入就按「原物品编号对上的改成新编号」改过去；原物品编号也空着的照旧不导入
  const waiting = scm && !code && cell('处理结果').includes('待确认');
  const pendingCode = waiting && oldCode !== '';
  if (pendingCode) {
    code = oldCode;
    w.push(`新编号还没定（处理结果：待确认）：先用原物品编号 ${oldCode} 导入，备注记「${PENDING_CODE_NOTE}」；新编号定了以后表里填上、原物品编号不变，再导入就改成新编号`);
  } else if (scm && !code) p.push(waiting ? '新编号还没定（处理结果：待确认），原物品编号也空着：定了编号再导入' : '编码空着');
  const decimalsText = cell('小数位');
  const decimals = decimalsText === '' ? null : /^[0-3]$/.test(decimalsText) ? Number(decimalsText) : NaN;
  if (Number.isNaN(decimals)) p.push(`小数位「${decimalsText}」只能是 0–3`);
  const d = decimals === null || Number.isNaN(decimals) ? 3 : decimals;
  const factorText = cell('换算');
  const factor = factorText === '' ? null : parseQty(factorText, 3);
  if (factorText !== '' && (factor === null || factor <= 0)) p.push(`换算「${factorText}」要是大于 0 的数（1 个采购单位合多少库存单位）`);
  const priceText = cell('参考价（元）').replace(/[¥￥元]/g, '');
  const price = priceText === '' ? null : scm ? (roundYuanToCents(priceText) ?? NaN) : (parseYuan(priceText) ?? NaN);
  if (price !== null && (Number.isNaN(price) || price < 0)) p.push(`参考价「${priceText}」不对（写元${scm ? '' : '，最多 2 位小数'}）`);
  const lowText = cell('低库存提醒');
  const low = lowText === '' ? null : parseQty(lowText, d);
  if (lowText !== '' && (low === null || low < 0)) p.push(`低库存提醒「${lowText}」不对（最多 ${d} 位小数）`);
  const supplierCode = cell('默认供应商编码');
  const supplier = supplierCode ? supplierByCode.get(supplierCode) : undefined;
  if (supplierCode && !supplier) p.push(`没有编码为 ${supplierCode} 的供应商`);
  else if (supplier && !supplier.active) p.push(`供应商 ${supplierCode} 已停用`);
  const expiryText = cell('管效期');
  const expiry = YES.has(expiryText) ? true : NO.has(expiryText) ? false : null;
  if (expiry === null) p.push(`管效期「${expiryText}」写「是」或「否」（空着按否）`);
  const shelfText = cell('保质期天数');
  const shelf = shelfText === '' ? null : /^\d+$/.test(shelfText) ? Number(shelfText) : NaN;
  if (Number.isNaN(shelf)) p.push(`保质期天数「${shelfText}」要是整数`);
  const category = scm ? scmCategory(cell('大类'), cell('子类')) : cell('分类');
  const tableNote = scm ? scmNote({ user: cell('使用对象'), status: cell('采购状态'), area: cell('区域'), purpose: cell('用途'), note: cell('备注') }) : cell('备注');
  const note = pendingCode ? [PENDING_CODE_NOTE, tableNote].filter(Boolean).join('；') : tableNote;
  return {
    pendingCode,
    numberIn: null,
    quoteCell: hasQuote(cell) ? cell : null,
    row: r.row,
    code,
    oldCode: oldCode !== code ? oldCode : '',
    name: cell('名称'),
    problems: p,
    warnings: w,
    patch: {
      category: category || null,
      specification: cell('规格') || null,
      inventoryUnit: cell('库存单位') || null,
      decimals: decimals === null || Number.isNaN(decimals) ? null : decimals,
      purchaseUnit: cell('采购单位') || null,
      purchaseFactorMilli: factor !== null && factor > 0 ? factor : null,
      refPriceCents: price !== null && !Number.isNaN(price) && price >= 0 ? price : null,
      defaultSupplierId: supplier?.active ? supplier.id : null,
      lowStockMilli: low !== null && low >= 0 ? low : null,
      expiryTracked: expiryText === '' ? null : expiry,
      shelfLifeDays: shelf === null || Number.isNaN(shelf) ? null : shelf,
      location: cell('库位') || null,
      barcode: cell('条形码') || null,
      note: note || null,
      brand: null,
      issueUnit: null,
      issueFactorMilli: null,
      categoryId: null,
      manageMode: undefined,
      active: null,
    },
  };
}

/** 用手工建物料的同一套校验核一遍（更新已有的：单位、小数位没写的按原物料的算） */
function validate(l: ImportLine, scm: boolean, target: Existing | null) {
  const pt = l.patch;
  const unit = pt.inventoryUnit ?? target?.inventoryUnit ?? (scm ? '个' : '');
  const raw = {
    // 系统编号的先用占位过校验，都核对完再发号
    code: l.code || (l.numberIn ? `${l.numberIn.code}0000` : ''),
    name: l.name,
    category: pt.category ?? '',
    specification: pt.specification ?? '',
    inventoryUnit: unit,
    decimals: pt.decimals ?? target?.decimals ?? 0,
    purchaseUnit: pt.purchaseUnit ?? unit,
    purchaseFactorMilli: pt.purchaseFactorMilli ?? 1000,
    refPriceCents: pt.refPriceCents,
    defaultSupplierId: pt.defaultSupplierId,
    lowStockMilli: pt.lowStockMilli,
    expiryTracked: pt.expiryTracked ?? false,
    shelfLifeDays: pt.shelfLifeDays,
    location: pt.location ?? '',
    barcode: pt.barcode ?? '',
    note: pt.note ?? '',
    brand: pt.brand ?? undefined,
    issueUnit: pt.issueUnit ?? undefined,
    issueFactorMilli: pt.issueFactorMilli ?? undefined,
    active: pt.active ?? true,
  };
  const checked = MaterialInput.safeParse(raw);
  if (!checked.success) {
    for (const issue of checked.error.issues) {
      // 编码空着的前面已经写了原因（新编号待确认），不再重复「请填写物料编码」
      if (issue.path[0] === 'code' && !l.code && l.problems.length) continue;
      const label = FIELD_LABELS[String(issue.path[0] ?? '')];
      const msg = label && !issue.message.includes(label) ? `${label}：${issue.message}` : issue.message;
      if (!l.problems.includes(msg)) l.problems.push(msg);
    }
  }
  // 旧模板可以只改单位或小数位。核对最终要落库的组合，不能用新建时的默认值代替原换算。
  // 不动单位和精度的行照旧能更新名称、备注；历史档案的空领用单位按库存单位理解。
  if (checked.success && !l.problems.length) {
    const purchaseUnit = pt.purchaseUnit ?? target?.purchaseUnit ?? unit;
    const purchaseFactorMilli = pt.purchaseFactorMilli ?? target?.purchaseFactorMilli ?? 1000;
    const issueUnit = pt.issueUnit ?? target?.issueUnit ?? '';
    const issueFactorMilli = pt.issueFactorMilli ?? target?.issueFactorMilli ?? 1000;
    if (
      !target ||
      unit !== target.inventoryUnit ||
      raw.decimals < target.decimals ||
      purchaseUnit !== target.purchaseUnit ||
      purchaseFactorMilli !== target.purchaseFactorMilli ||
      issueUnit !== target.issueUnit ||
      issueFactorMilli !== target.issueFactorMilli
    ) {
      l.problems.push(...unitProblems({ inventoryUnit: unit, purchaseUnit, purchaseFactorMilli, issueUnit: issueUnit || unit, issueFactorMilli }));
      if (!fitsDecimals(purchaseFactorMilli, raw.decimals)) l.problems.push('采购换算的小数位超过了库存单位允许的精度');
      if (!fitsDecimals(issueFactorMilli, raw.decimals)) l.problems.push('领用换算的小数位超过了库存单位允许的精度');
      const low = pt.lowStockMilli ?? target?.lowStockMilli;
      if (low != null && !fitsDecimals(low, raw.decimals)) l.problems.push('低库存提醒的小数位超过了库存单位允许的精度');
    }
  }
  return checked.success ? checked.data : null;
}

/** 「新编号待确认；员工用；…」去掉开头那几个字 */
const dropPendingNote = (note: string) => note.slice(PENDING_CODE_NOTE.length).replace(/^[；;，,\s]+/, '');

const loadExisting = (db: Db) => db<Existing[]>`
  SELECT m.id, m.code, m.name, m.specification, m.active, m.inventory_unit, m.decimals,
         (m.last_move_id IS NOT NULL OR EXISTS (SELECT 1 FROM stock_moves s WHERE s.material_id = m.id)) AS has_moves, u.material_id IS NOT NULL AS used_in_recipe,
         m.barcode, m.stock_milli, m.tracked, m.note, m.former_codes, m.merged_into_id, m.brand, m.category, m.category_id, m.manage_mode, c.manage_mode AS of_category,
         m.purchase_unit, m.purchase_factor_milli, m.issue_unit, m.issue_factor_milli, m.ref_price_cents, m.default_supplier_id, m.low_stock_milli,
         m.expiry_tracked, m.shelf_life_days, m.location,
         (SELECT count(*)::int FROM material_images mi WHERE mi.material_id = m.id) AS image_count
  FROM materials m LEFT JOIN material_categories c ON c.id = m.category_id
  LEFT JOIN (${usageMaterials(db)}) u ON u.material_id = m.id ORDER BY m.id`;

/** 两列以上像 SKU 编码、还没选。《SKU 录入》表没有编码那一列的不算：编码由系统编 */
const noCodePicked = (p: Pick<Plan, 'codeChoice' | 'codeColumns'>) => p.codeChoice === null && codeChoiceNeeded(p.codeColumns);

/** 认表头、定编码列：导入的人选了的照选的（核一遍），没选的按表头猜；两列以上都像 SKU 编码又没选的 choice 是 null */
function sheetFormat(sheet: Sheet, columns: MaterialCodeChoice | null | undefined) {
  const cols = codeColumns(sheet.header, sheet.rows);
  const why = columns && choiceProblem(cols, columns);
  if (why) throw unprocessable('CODE_COLUMN_INVALID', why);
  const choice = columns ?? (codeChoiceNeeded(cols) ? null : suggestedChoice(cols));
  return { cols, choice, fmt: materialFormat(sheet.header, choice) };
}
const loadSkuCategories = (db: Db) => db<SkuCategory[]>`SELECT id, code, major_name, name, manage_mode, active FROM material_categories ORDER BY code`;

/** 《SKU 录入》表要在哪几个小类里编号：写入前先锁住（排在物料前面，docs/LOCKING.md） */
async function numberingCategories(db: Db, sheet: Sheet, columns: MaterialCodeChoice | null | undefined): Promise<number[]> {
  const { fmt } = sheetFormat(sheet, columns);
  if (fmt.kind !== 'sku') return [];
  const refs = { categories: await loadSkuCategories(db), suppliers: [] };
  return [...new Set(sheet.rows.flatMap((r) => readSkuLine(r, fmt, refs, () => false).numberIn?.id ?? []))];
}

/** 解析并逐行校验（预览与写入用同一套；写入时在事务里、锁住以后再算一次） */
type PlanInput = { columns?: MaterialCodeChoice | null; sameNames: MaterialImportSamePick[]; keepRows?: MaterialImportDuplicatePick[] };
async function plan(db: Db, sheet: Awaited<ReturnType<typeof readMaterialFile>>, f: PlanInput, mode: MaterialImportMode, overwriteOld: boolean, ctx: PlanCtx): Promise<Plan> {
  const { pics } = sheet;
  /** 会改已有的：全部覆盖、按表更新 */
  const edits = mode !== 'append';
  if (sheet.rows.length === 0) throw unprocessable('IMPORT_EMPTY', '文件里只有表头，没有要导入的行');
  if (sheet.rows.length > MATERIAL_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一份文件最多 ${MATERIAL_IMPORT_MAX_ROWS} 行，请分批导入`);
  // 两列以上都像 SKU 编码又没选的，先不逐行核对，等选
  const { cols, choice, fmt } = sheetFormat(sheet, f.columns);
  const empty = {
    ready: [],
    updates: [],
    deactivate: [],
    skipped: [],
    failed: [],
    warnings: [],
    formulaErrors: [],
    oldMatches: [],
    sameNames: [],
    staleSame: [],
    duplicateGroups: [],
    staleDuplicates: [],
    seenIds: [],
    quoteMode: false,
    quotes: [],
    numbers: new Map<number, string>(),
    unchanged: 0,
    pictures: [],
  };
  if (!choice && codeChoiceNeeded(cols)) return { sheet, format: fmt.kind, codeColumns: cols, codeChoice: null, ...empty };
  const scm = fmt.kind === 'scm';
  const sku = fmt.kind === 'sku';
  if (sku) {
    const missing = missingSkuColumns(fmt);
    if (missing.length) throw unprocessable('IMPORT_HEADER', `这是《SKU 录入》表的格式，必填的列还缺「${missing.join('」「')}」：请下载模板照着补上`);
  }
  // 《SKU 录入》表的编码由系统编，那一列可以没有
  const required = sku ? [] : scm ? ['编码', '名称'] : [...MATERIAL_IMPORT_REQUIRED];
  const missing = required.filter((c) => !fmt.has(c));
  if (missing.length) {
    throw unprocessable('IMPORT_HEADER', `表头缺少「${missing.join('」「')}」列（认得的表：下载的模板、SCM 商品分类明细、物资编码总表；或原来的列：${MATERIAL_IMPORT_COLUMNS.join('、')}）`);
  }
  // 带报价（ES28）：有「未税单价」列才算；报价要写是哪一家
  const quoteMode = fmt.has('未税单价（元）');
  if (quoteMode && !fmt.has('供应商编码') && !fmt.has('供应商名称')) {
    throw unprocessable('IMPORT_HEADER', '表头有「未税单价（元）」，缺「供应商编码」（或「供应商名称」）列：报价要写是哪一家供应商的');
  }
  const existing = await loadExisting(db);
  const byCode = new Map(existing.map((m) => [m.code, m]));
  /** 换编码之前用过的旧编码 → 是哪一样：不再给别的物品；拿换码以前的表来导，按旧编码也对得上 */
  const formerOwner = new Map(existing.flatMap((m) => m.formerCodes.map((c) => [c, m] as const)));
  const byAnyCode = (code: string) => (code ? (byCode.get(code) ?? formerOwner.get(code)) : undefined);
  const issuedPrefixes = await categoryCodes(db);
  /**
   * 更新以后的编码：《SKU 录入》表换了小类的换成新小类的（DA83），空着 = 下面发号；小类没动的，已经按现在的规则发过的八位编码不改，
   * 表里写的是它换掉的旧编码的，也照旧用现在的
   */
  const codeFor = (m: Existing, l: ImportLine) => {
    if (l.numberIn && l.numberIn.id !== m.categoryId) return ownCodeIn(m, l.numberIn.code) ?? '';
    return isIssuedCode(m.code, issuedPrefixes) || formerOwner.get(l.code)?.id === m.id ? m.code : l.code;
  };
  const barcodeOwner = new Map(existing.filter((m) => m.barcode).map((m) => [m.barcode!, m.id]));
  const suppliers = await db<{ id: number; code: string; name: string; active: boolean }[]>`SELECT id, code, name, active FROM suppliers`;
  const supplierByCode = new Map(suppliers.map((s) => [s.code, s]));
  const refs: SkuRefs | null = sku ? { suppliers, categories: await loadSkuCategories(db) } : null;
  const bad = findFormulaErrors(sheet, fmt, quoteMode);
  /** 按表更新：编码已有的，空着的格子照现在的，不当成漏填 */
  const known = (code: string) => {
    const m = mode === 'update' ? byAnyCode(code) : undefined;
    return m && { ...m, effectiveMode: effectiveManageMode(m.manageMode, m.ofCategory) };
  };
  const lines = bad.rows.map((r) => (refs ? readSkuLine(r, fmt, refs, hasQuote, known) : readLine(r, fmt, supplierByCode)));
  for (const l of lines) markFormulaErrors(l, bad.byRow.get(l.row));
  // 一并建报价（ES28）：表里有报价的要有维护商城 SKU 的权限、ERP 开着采购商城
  if (!quoteMode) for (const l of lines) l.quoteCell = null;
  const quoteLines = lines.filter((l) => l.quoteCell).length;
  if (quoteLines && !ctx.canQuote) {
    throw unprocessable('IMPORT_QUOTE_FORBIDDEN', `表里有 ${quoteLines} 行带了供应商报价：建报价要有维护商城 SKU 的权限，ERP 也要开着采购商城。请把报价几列删掉再导，或请能维护报价的同事导入`);
  }
  const quoteOf = quoteLines ? await quoteChecker(db, ctx.today) : null;

  const skipped: MaterialImportIssue[] = [];
  const oldMatches: Plan['oldMatches'] = [];
  const target = new Map<ImportLine, Existing>();
  const claimed = new Set<number>();
  const seenCodes = new Map<string, number>();
  /** 《SKU 录入》表：写的编码是别的物品的，新建时另外编号、说一声 */
  const foreign = new Map<ImportLine, { code: string; m: Existing }>();
  if (sku) {
    // 按表更新、系统导出来的表照编码认，名称规格可以改；别的编码、名称规格都对得上的才算已有的那一样
    if (mode === 'update' || isExportedSheet(sheet)) for (const l of lines) l.code = byAnyCode(l.code) ? l.code : '';
    else {
      for (const l of lines) {
        const m = byAnyCode(l.code);
        if (m && !sameThing(m, l)) foreign.set(l, { code: l.code, m });
      }
      keepKnownCodes(lines, (l) => (foreign.has(l) ? undefined : byAnyCode(l.code)));
    }
  }
  for (const l of lines) {
    if (l.code && seenCodes.has(l.code)) l.problems.push(`编码 ${l.code} 与第 ${seenCodes.get(l.code)} 行重复`);
    if (l.code) seenCodes.set(l.code, l.row);
  }
  const categoryLabel = (id: number | null) => {
    if (id === null) return '';
    const c = refs?.categories.find((x) => x.id === id);
    return c ? `${c.code} ${c.name}` : '';
  };
  // 以前建重了的（名称、规格、品牌都一样，编码不同）按表更新时照样各改各的，只看新写的行；提醒后每组只导入保留的那一行，其余跳过
  const dup = sku
    ? resolveDuplicateRows(
        lines.filter((l) => !known(l.code)),
        f.keepRows ?? [],
        { category: categoryLabel, hasPictures: (row) => pics.byRow.has(row), showPrices: ctx.prices },
      )
    : { groups: [], dropped: new Map<ImportLine, number>(), stale: [] };
  for (const [l, keptRow] of dup.dropped) {
    skipped.push({ ...at(l), message: `和第 ${keptRow} 行的名称、规格、品牌都一样，重复项只导入第 ${keptRow} 行，这一行跳过` });
  }
  /** 追加时编码已有的行：物料不动（ES28 起这一行的报价照建，挂在已有的物料上） */
  const hits = new Map<ImportLine, Existing>();
  /** 追加时原编码已有、没勾覆盖的行 → 是哪一样（只给同名那一步认） */
  const keptOld = new Map<ImportLine, Existing>();
  const live = lines.filter((l) => {
    if (dup.dropped.has(l)) return false;
    const hit = byAnyCode(l.code);
    const old = byAnyCode(l.oldCode);
    if (mode === 'append' && hit) {
      hits.set(l, hit);
      return false;
    }
    if (mode === 'append' && old) {
      oldMatches.push({ row: l.row, code: l.code, name: l.name, from: old.code, fromName: old.name });
      if (!overwriteOld) {
        skipped.push({ row: l.row, code: l.code, message: `原物品编号 ${l.oldCode} 已有物料「${old.name}」，跳过（要覆盖请在预览里勾「覆盖原编号的物料」）` });
        keptOld.set(l, old);
        return false;
      }
    }
    return true;
  });
  // 全部覆盖：先按编码对上已有的，再按原物品编号对上还没被别的行对上的（改成新编号）；追加时勾了覆盖的只按原物品编号对
  if (edits) {
    for (const l of live) {
      const hit = l.code ? byCode.get(l.code) : undefined;
      if (hit && !l.problems.length) {
        target.set(l, hit);
        claimed.add(hit.id);
      }
    }
    // 表是换编码以前的：按旧编码对，前面没有别的行对上的才算
    for (const l of live) {
      const hit = target.has(l) || l.problems.length ? undefined : formerOwner.get(l.code);
      if (hit && !byCode.has(l.code) && !claimed.has(hit.id)) {
        target.set(l, hit);
        claimed.add(hit.id);
      }
    }
  }
  if (edits || overwriteOld) {
    for (const l of live) {
      if (target.has(l) || l.problems.length || !l.oldCode || byAnyCode(l.code)) continue;
      const old = byAnyCode(l.oldCode);
      if (old && !claimed.has(old.id)) {
        target.set(l, old);
        claimed.add(old.id);
      }
    }
  }
  // 追加：原编号的物料已经被前面一行对上了的，这一行跳过（不另建一个新编码的同一样东西）
  const unmatched =
    mode === 'append'
      ? live.filter((l) => {
          const old = byAnyCode(l.oldCode);
          if (!old || target.has(l) || l.problems.length) return true;
          skipped.push({ row: l.row, code: l.code, message: `原物品编号 ${l.oldCode} 的物料已由别的行覆盖，跳过` });
          return false;
        })
      : live;
  // 要新建的行里名称和规格与已有的（或表里前面一行）相同的：照选的走，没选的等着（ES51）
  const same = matchSameNames({
    mode: edits ? 'replace' : 'append',
    // 已经并到别的物品的不算同名的（docs/OLD_STOCK.md 第 5 节）：它不能再启用
    existing: existing.filter((m) => m.mergedIntoId === null),
    landed: new Map([...keptOld, ...hits, ...target]),
    fresh: unmatched.filter((l) => !target.has(l) && !l.problems.length && !formerOwner.has(l.code)),
    claimed,
    picks: f.sameNames,
    // 《SKU 录入》表：表里自己重名的上面按「名称、规格、品牌都一样」拦过了；还没换成八位新编码的那一样，选了是同一样就换成系统编的新编码、按表补齐
    withinSheet: !sku,
    adoptable: sku ? (m) => !isIssuedCode(m.code, issuedPrefixes) : undefined,
  });
  for (const [l, m] of same.adopts) target.set(l, m);
  const live2 = unmatched.filter((l) => !same.stays.has(l) && !same.joins.has(l));
  // 报价（ES28）：按行的先后核对（同一样物品同一家供应商在表里重复的，后面那一行有问题）；挂在哪一样物料上——
  // 编码已有、不动的那一样，按表更新的那一样，或这次新建的（写入时按编码找回）
  const quoteRes = new Map<ImportLine, QuoteCheck>();
  if (quoteOf) {
    const fresh = new Set(live2);
    for (const l of lines) {
      if (!l.quoteCell) continue;
      const hit = hits.get(l);
      const t = target.get(l);
      const stay = same.stays.get(l);
      const lead = same.joins.get(l);
      // 按表更新的会重新启用，只看是不是库存物料；不动的那一样还要在用
      if (hit) quoteRes.set(l, quoteOf(l, { ...hit, code: l.code }));
      else if (t) quoteRes.set(l, quoteOf(l, { ...t, code: sku ? codeFor(t, l) : l.code, active: true }));
      // 选了是同一样的：报价挂在那一样上，编码也用它的（ES51）
      else if (stay) quoteRes.set(l, quoteOf(l, { ...stay, active: stay.active || claimed.has(stay.id) }));
      else if (lead) quoteRes.set(l, quoteOf(l, { id: null, code: lead.code, name: lead.name, active: true, tracked: true }));
      else if (fresh.has(l)) quoteRes.set(l, quoteOf(l, { id: null, code: l.code, name: l.name, active: true, tracked: true }));
    }
    for (const [l, q] of quoteRes) q.problems = sayQuoteFormulaErrors(q.problems, bad.byRow.get(l.row));
  }
  const quotes: QuoteReady[] = [];
  const nowIs = (code: string, m: Existing) => (m.code === code ? '' : `（换过编码，现在是 ${m.code}）`);
  const seenBarcodes = new Map<string, number>();
  const ready: Ready[] = [];
  const updates: Upd[] = [];
  const failed: MaterialImportIssue[] = [];
  const warnings: MaterialImportIssue[] = [];
  // 表里写了它的编码、名称规格对不上的：可能是改了名称的同一样，不当成「表里没有」停用
  const protectedIds = new Set<number>([...foreign.values()].map((x) => x.m.id));
  /** 《SKU 录入》表没写编码的行有问题：按名称认它原来是哪一样，全部覆盖时不停用 */
  const byName = new Map<string, Existing[]>();
  if (sku && mode === 'replace') for (const m of existing) byName.set(tidyName(m.name), [...(byName.get(tidyName(m.name)) ?? []), m]);
  // 表里的图（material-import-pictures.ts）：m 是已有的那一样，null = 这次新建的 code
  const pictures: PicturePlan[] = [];
  const onPicture = new Map<string | number, number>();
  const picture = (l: ImportLine, m: Existing | null, code: string, name: string): number => {
    const paths = pics.byRow.get(l.row);
    if (!paths) return 0;
    if (m && (!m.tracked || m.mergedIntoId !== null)) {
      warnings.push({ row: l.row, code: l.code, message: `「${m.name}」${m.tracked ? '已经并到别的物品了' : '是候选物料'}，图没带进来` });
      return 0;
    }
    pictures.push({ row: l.row, code, name, existing: m !== null, materialId: m?.id ?? null, paths });
    const key = m?.id ?? (code || `第 ${l.row} 行`);
    const now = onPicture.get(key) ?? m?.imageCount ?? 0;
    warnings.push(...crowded(l.row, l.code, now, paths.length));
    onPicture.set(key, now + paths.length);
    return paths.length;
  };
  warnings.push(...pics.issues);
  const names = {
    category: (id: number) => {
      const c = refs?.categories.find((x) => x.id === id);
      return c ? `${c.code} ${c.name}` : '';
    },
    supplier: (id: number) => suppliers.find((s) => s.id === id)?.name ?? '',
    prices: ctx.prices,
  };
  let unchanged = 0;
  for (const [l, hit] of hits) {
    const qr = quoteRes.get(l);
    for (const message of qr?.warnings ?? []) warnings.push({ row: l.row, code: l.code, message });
    if (qr?.problems.length) failed.push({ row: l.row, code: l.code, message: `编码 ${l.code} 已有物料「${hit.name}」、资料不改；${qr.problems.join('；')}` });
    else {
      const images = picture(l, hit, hit.code, hit.name);
      const also = [qr?.ready && '报价照建', images > 0 && `${images} 张图照加`].filter(Boolean).join('、');
      skipped.push({ row: l.row, code: l.code, message: `编码 ${l.code} 已有物料${nowIs(l.code, hit)}，${also ? `资料不改（${SKIP_HINT}）；这一行的${also}` : `跳过（${SKIP_HINT}）`}` });
      if (qr?.ready) quotes.push(qr.ready);
    }
  }
  for (const [l, m] of same.stays) {
    const what = `和已有的 ${m.code}「${m.name}」${m.active ? '' : '（已停用）'}选了是同一样`;
    if (keepQuote(l, what, quoteRes.get(l), { skipped, failed, warnings, quotes })) picture(l, m, m.code, m.name);
  }
  for (const l of live2) {
    const t = target.get(l) ?? null;
    /** 还没选是不是同一样的：条形码和对上的那一样相同的不算问题，选了「不是」再说 */
    const waiting = same.waiting.get(l);
    const lead = waiting && same.asks.get(l)!.matches.find((m) => !m.existing);
    const former = l.code ? formerOwner.get(l.code) : undefined;
    if (former && former.id !== t?.id) l.problems.push(`编码 ${l.code} 是「${former.name}」（现在是 ${former.code}）换编码之前用过的，不能再给别的物品`);
    const bc = l.patch.barcode;
    if (bc && barcodeOwner.has(bc) && barcodeOwner.get(bc) !== t?.id && !waiting?.some((m) => m.id === barcodeOwner.get(bc))) l.problems.push(`条形码 ${bc} 已用在别的物料上`);
    else if (bc && seenBarcodes.has(bc) && seenBarcodes.get(bc) !== lead?.row) l.problems.push(`条形码 ${bc} 与第 ${seenBarcodes.get(bc)} 行重复`);
    if (bc) seenBarcodes.set(bc, l.row);
    if (t) {
      // 按表更新：表里没写启用还是停用的，照它现在的（全部覆盖照旧重新启用）
      if (mode === 'update') l.patch.active ??= t.active;
      if (t.mergedIntoId !== null) l.problems.push(`「${t.name}」（${t.code}）已经并到别的物品了，不能再启用`);
      const fileUnit = l.patch.inventoryUnit;
      const lockedUnit = t.hasMoves || t.usedInRecipe;
      const unitReason = t.hasMoves ? '已有库存流水' : '有在用配方或待扣用料';
      // 《SKU 录入》表的换算、参考价、安全库存都按表里的库存单位写的：单位改不了的，这几样也不动
      if ((sku || t.usedInRecipe) && lockedUnit && fileUnit && !sameUnit(fileUnit, t.inventoryUnit)) {
        Object.assign(l.patch, { decimals: null, purchaseUnit: null, purchaseFactorMilli: null, issueUnit: null, issueFactorMilli: null, refPriceCents: null, lowStockMilli: null });
        l.warnings.push('换算、领用单位、参考价、安全库存是按表里的库存单位写的，也不改');
      } else if (sku && lockedUnit && fileUnit) {
        // 同一个单位两种写法（公斤、千克）：跟着资料里的写法，不然领用、采购单位看着像另一个单位
        if (l.patch.issueUnit === fileUnit) l.patch.issueUnit = t.inventoryUnit;
        if (l.patch.purchaseUnit === fileUnit) l.patch.purchaseUnit = t.inventoryUnit;
      }
      // 已有库存流水的不能改库存单位、不能减少小数位（同手工改物料，master.ts）
      if (lockedUnit && l.patch.inventoryUnit && l.patch.inventoryUnit !== t.inventoryUnit) {
        l.warnings.push(`${unitReason}，库存单位保持「${t.inventoryUnit}」不改（表里写的是「${l.patch.inventoryUnit}」）`);
        l.patch.inventoryUnit = null;
      }
      if (lockedUnit && l.patch.decimals !== null && l.patch.decimals < t.decimals) {
        l.warnings.push(`${unitReason}，小数位保持 ${t.decimals} 不减少`);
        l.patch.decimals = null;
      }
      // SCM 表的单价按表里的单位算：单位与库存单位对不上（单位没改成）的，折算不了，参考价不改（Codex 审查 e255fc2）
      const unit = l.patch.inventoryUnit ?? t.inventoryUnit;
      if (scm && l.patch.refPriceCents !== null && fileUnit && fileUnit !== unit) {
        l.warnings.push(`单价是按「${fileUnit}」算的，库存单位是「${unit}」，参考价不改`);
        l.patch.refPriceCents = null;
      }
      // 先用原物品编号导入的（ES35）定了新编号、这一行不再待确认：备注里那几个字去掉（表里备注空着、原样保留的那种也去掉）
      if (!l.pendingCode && l.patch.note === null && hasPendingCode(t.note)) l.patch.note = dropPendingNote(t.note);
    } else if (scm && !l.patch.inventoryUnit) l.warnings.push('单位空着，暂按「个」建，请到物料档案核对（还没有出入库前可以改单位）');
    const input = validate(l, scm, t);
    const qr = quoteRes.get(l);
    if (qr) {
      l.problems.push(...qr.problems);
      l.warnings.push(...qr.warnings);
    }
    for (const message of l.warnings) warnings.push({ ...at(l), message });
    if (l.problems.length || !input) {
      // 有问题的行：全部覆盖时它对得上的原物料保留不动、不停用
      const keep = byAnyCode(l.code) ?? byAnyCode(l.oldCode) ?? t;
      const other = foreign.get(l)?.m;
      const mine = !edits ? [] : keep ? [keep] : [...new Set([...(other ? [other] : []), ...(byName.get(tidyName(l.name)) ?? [])])];
      for (const m of mine) protectedIds.add(m.id);
      const kept = mine.length ? `（原物料 ${mine.map((m) => `${m.code}「${m.name}」`).join('、')}保留不动）` : '';
      failed.push({ row: l.row, code: l.code, name: l.name, message: sayFormulaErrors(l.problems, bad.byRow.get(l.row)).join('；') + kept });
      // 没选的行自己有问题：不用选了，改好表再导；对上的那几样可能就是它，全部覆盖时也不停用
      if (waiting) same.asks.delete(l);
      for (const m of waiting ?? []) protectedIds.add(m.id);
      continue;
    }
    if (waiting) {
      // 还没选：不新建，对上的那几样全部覆盖时也先不算停用
      for (const m of waiting) protectedIds.add(m.id);
      continue;
    }
    if (qr?.ready) quotes.push(qr.ready);
    if (t) {
      const code = codeFor(t, l);
      // 早就换成八位新编码的，不再记「新编号待确认」
      if (l.pendingCode && code !== l.code) l.patch.note = dropPendingNote(l.patch.note ?? '') || null;
      if (same.adopts.has(l) && l.code && code !== l.code) warnings.push({ row: l.row, code: l.code, message: `按你选的更新 ${t.code}「${t.name}」；编码由系统编，不用表里的 ${l.code}` });
      const u: Upd = { row: l.row, id: t.id, code, name: l.name, from: code === t.code ? null : t.code, patch: l.patch, perInventoryUnit: scm, numberIn: l.numberIn };
      picture(l, t, code, l.name);
      // 按表更新只写真改了的：导出来只动了几样，别的几千样不算更新
      if (mode === 'update') {
        // 还没换新编码的那一样，编码等下面发了号再写进改动里
        if (!code || changesOf(t, u, names).length) updates.push(u);
        else unchanged += 1;
      } else updates.push(u);
    } else {
      // 参考价按采购单位记：SCM 表的单价是每个库存单位的，表里另写了换算的折成每个采购单位的价（四舍五入到分，只用整数算）
      if (scm && input.refPriceCents !== null && input.purchaseFactorMilli !== 1000) input.refPriceCents = Math.floor((input.refPriceCents * input.purchaseFactorMilli + 500) / 1000);
      ready.push({ row: l.row, code: l.code, name: l.name, input, categoryId: l.patch.categoryId, manageMode: l.patch.manageMode ?? null, numberIn: l.numberIn });
      picture(l, null, l.code, l.name);
      const other = foreign.get(l);
      if (other) {
        warnings.push({
          ...at(l),
          message: `表里写的编码 ${other.code} 是「${other.m.name}${other.m.specification ? ` ${other.m.specification}` : ''}」的，这一行当新物品另外编号；要改那一样的资料，请选「按表更新」`,
        });
      }
    }
  }
  // 选了和表里前面一行是同一样的：不新建；前面那一行有问题没导入的，这一行也不导入
  const badRows = new Set(failed.map((x) => x.row));
  for (const [l, lead] of same.joins) {
    if (badRows.has(lead.row)) failed.push({ row: l.row, code: l.code, name: l.name, message: `选了和第 ${lead.row} 行是同一样，第 ${lead.row} 行有问题没导入，这一行也不导入` });
    else if (keepQuote(l, `和表里第 ${lead.row} 行「${lead.name}」选了是同一样`, quoteRes.get(l), { skipped, failed, warnings, quotes })) {
      const m = target.get(lead) ?? null;
      picture(l, m, m ? codeFor(m, lead) : lead.code, lead.name);
    }
  }
  // 都核对完了才发号：有问题的、不新建的行不占号
  const numbers = numberRows(
    [...ready, ...updates].filter((x) => !x.code),
    [...byCode.keys(), ...formerOwner.keys()],
  );
  putNumbers(numbers, { ready, updates, quotes, warnings, pictures });
  if (mode === 'update') {
    const byId = new Map(existing.map((m) => [m.id, m]));
    for (const u of updates) u.changes = changesOf(byId.get(u.id)!, u, names);
  }
  // 表里没有的停用（对上了、但那一行有问题的不更新也不停用，claimed 里已经算上）
  const deactivate = mode === 'replace' ? existing.filter((m) => m.active && !claimed.has(m.id) && !protectedIds.has(m.id)) : [];
  const byRow = (a: { row: number }, b: { row: number }) => a.row - b.row;
  return {
    sheet,
    format: fmt.kind,
    codeColumns: cols,
    codeChoice: choice,
    ready,
    updates,
    deactivate,
    skipped: skipped.sort(byRow),
    failed: failed.sort(byRow),
    warnings: warnings.sort(byRow),
    formulaErrors: sumFormulaErrors(bad.byRow, new Set(skipped.map((x) => x.row))),
    oldMatches,
    sameNames: [...same.asks.values()].sort(byRow),
    staleSame: same.stale,
    duplicateGroups: dup.groups,
    staleDuplicates: dup.stale,
    seenIds: existing.map((m) => m.id),
    quoteMode,
    quotes: quotes.sort(byRow),
    numbers,
    unchanged,
    pictures: pictures.sort(byRow),
  };
}

/** 编码还没定的行，页面照名称认 */
const at = (l: ImportLine) => ({ row: l.row, code: l.code, ...(l.code ? {} : { name: l.name }) });

/** 发好的号写回要建、要更新的行，和它们的报价、提醒 */
function putNumbers(numbers: ReadonlyMap<number, string>, to: Pick<Plan, 'ready' | 'updates' | 'quotes' | 'warnings' | 'pictures'>) {
  for (const x of [...to.ready, ...to.updates, ...to.quotes, ...to.warnings, ...to.pictures]) {
    const code = numbers.get(x.row);
    if (!code) continue;
    x.code = code;
    if ('input' in x) x.input.code = code;
    if ('skuCode' in x) x.skuCode = `${code}-${x.f.supplier.code}`;
  }
}

/** 选了是同一样、不新建的一行（ES51）：物品不动；这一行带了报价的照建，报价有问题的记成有问题（返回 false） */
function keepQuote(l: ImportLine, what: string, qr: QuoteCheck | undefined, out: Pick<Plan, 'skipped' | 'failed' | 'warnings' | 'quotes'>): boolean {
  for (const message of qr?.warnings ?? []) out.warnings.push({ ...at(l), message });
  if (qr?.problems.length) {
    out.failed.push({ row: l.row, code: l.code, name: l.name, message: `${what}，不新建；${qr.problems.join('；')}` });
    return false;
  }
  if (qr?.ready) out.quotes.push(qr.ready);
  out.skipped.push({ ...at(l), message: `${what}，不新建${qr?.ready ? '；这一行的报价照建' : ''}` });
  return true;
}

/** 一行报价的核对结果：problems 有内容的整行不导；ready 为 null 的不建报价（没问题时是这家已有这样物品的报价） */
interface QuoteCheck {
  problems: string[];
  warnings: string[];
  ready: QuoteReady | null;
}

/**
 * 报价的核对（ES28）：读一次供应商、门店、已有的报价，返回逐行核对的函数（按行的先后调，表里重复的后面那一行有问题）。
 * m 是这一行的报价挂的物料：id 为 null 的是这次新建的；code 是报价编码的前半截
 */
async function quoteChecker(db: Db, today: string) {
  const refs: QuoteRefs = await loadQuoteRefs(db);
  const skus = await db<{ skuCode: string; materialId: number; supplierId: number; status: ShopSkuStatus }[]>`SELECT sku_code, material_id, supplier_id, status FROM mall_skus`;
  const skuCodes = new Set(skus.map((k) => k.skuCode));
  const skuOf = new Map(skus.map((k) => [`${Number(k.materialId)}|${Number(k.supplierId)}`, k]));
  const seen = new Map<string, number>();
  return (l: ImportLine, m: { id: number | null; code: string; name: string; active: boolean; tracked: boolean }): QuoteCheck => {
    const q = readQuote(l.quoteCell!, refs, today);
    const problems = q.problems.map((x) => `报价：${x}`);
    const warnings = q.warnings.map((x) => `报价：${x}`);
    if (!q.quote) return { problems, warnings, ready: null };
    const sup = q.quote.supplier;
    if (!m.active || !m.tracked) problems.push(`报价：物料「${m.name}」已停用或不是库存物料，不能挂报价`);
    // 同一样已有物料可能由两行对上（旧编码、选了是同一样）：按物料认，不按表里的编码认
    const key = `${m.id ?? `new:${m.code || `第 ${l.row} 行`}`}|${sup.id}`;
    const first = seen.get(key);
    if (first !== undefined) problems.push(`报价：与第 ${first} 行是同一样物品、同一家供应商`);
    else seen.set(key, l.row);
    const had = m.id !== null ? skuOf.get(`${m.id}|${sup.id}`) : undefined;
    if (had && !problems.length) {
      warnings.push(`「${sup.name}」已有这样物品的报价 ${had.skuCode}（${SHOP_SKU_STATUS_LABELS[had.status]}），不重复建；改价请到「供应商报价」里改`);
      return { problems, warnings, ready: null };
    }
    // 编码还没发的先占位（一样长、不会有人用），发了号再换
    const skuCode = `${m.code || `${l.numberIn?.code}0000`}-${sup.code}`;
    if (skuCode.length > 40) problems.push(`报价：报价编码 ${skuCode} 超过 40 个字（物品编码加供应商编码太长）`);
    else if (skuCodes.has(skuCode)) problems.push(`报价：报价编码 ${skuCode} 已被别的报价用了`);
    if (problems.length) return { problems, warnings, ready: null };
    return { problems, warnings, ready: { row: l.row, code: m.code, materialId: m.id, materialName: m.name, skuCode, f: q.quote } };
  };
}

async function duplicateOf(db: Db, sha256: string, mode: MaterialImportMode): Promise<MaterialImportPreview['duplicateOf']> {
  // 按表更新、全部覆盖可以重写（ES36，迁移 666）：取最近的一次
  const [row] = await db<NonNullable<MaterialImportPreview['duplicateOf']>[]>`
    SELECT i.id, i.created_at, s.display_name AS created_by_name, i.repeat_no, coalesce(i.result->>'mode', 'append') AS mode FROM erp_imports i JOIN staff s ON s.id = i.created_by
    WHERE i.kind = ${KIND[mode]} AND i.file_sha256 = ${sha256} ORDER BY i.repeat_no DESC LIMIT 1`;
  return row ? { ...row, id: Number(row.id) } : null;
}

/** 今天（报价有效期）、看不看得到单价，与导入的人能不能一并建报价：要有维护商城 SKU 的权限、ERP 开着采购商城（ES28） */
async function planCtx(deps: Deps, actor: Actor): Promise<PlanCtx> {
  return { today: todayIn(deps.config.timezone), canQuote: can(actor, 'purchase.manage') && (await enabledErpModules(deps.sql)).has('shop'), prices: canSeePrices(actor) };
}

const quoteView = (q: QuoteReady): MaterialImportQuote => ({
  row: q.row,
  code: q.code,
  materialName: q.materialName,
  supplierName: q.f.supplier.name,
  skuCode: q.skuCode,
  priceCents: q.f.priceCents,
  taxRateBp: q.f.taxRateBp,
  existingMaterial: q.materialId !== null,
});

export async function previewMaterialImport(deps: Deps, raw: unknown, actor: Actor): Promise<MaterialImportPreview> {
  const f = parse(FileInput, raw);
  const p = await plan(deps.sql, await readMaterialFile(f), f, f.mode, f.overwriteOld, await planCtx(deps, actor));
  return {
    fileName: f.fileName,
    fileSha256: p.sheet.sha256,
    encoding: f.xlsxBase64 ? 'Excel' : f.encoding || 'UTF-8',
    rowCount: p.sheet.rows.length,
    mode: f.mode,
    format: p.format,
    ready: p.ready.map(({ row, code, name }) => ({ row, code, name })),
    updates: p.updates.map(({ row, code, name, from, changes }) => ({ row, code, name, from, changes })),
    deactivate: p.deactivate.map((m) => ({ code: m.code, name: m.name, hasStock: Number(m.stockMilli) !== 0 })),
    skipped: p.skipped,
    failed: p.failed,
    warnings: p.warnings,
    formulaErrors: p.formulaErrors,
    oldMatches: p.oldMatches,
    overwriteOld: f.mode === 'append' && f.overwriteOld,
    sameNames: p.sameNames,
    duplicateGroups: p.duplicateGroups,
    codeColumns: p.codeColumns,
    codeChoice: p.codeChoice,
    needsCodeChoice: noCodePicked(p),
    quoteMode: p.quoteMode,
    quotes: p.quotes.map(quoteView),
    submitQuotes: f.submitQuotes,
    duplicateOf: await duplicateOf(deps.sql, p.sheet.sha256, f.mode),
    unchanged: p.unchanged,
    pictures: p.pictures.map(({ row, code, name, existing, paths }) => ({ row, code, name, existing, paths })),
  };
}

interface StoredResult {
  mode?: MaterialImportMode;
  createdCount: number;
  updatedCount?: number;
  renamedCount?: number;
  deactivated?: { code: string; name: string }[];
  skipped: MaterialImportIssue[];
  failed: MaterialImportIssue[];
  warnings?: MaterialImportIssue[];
  /** 一并建的报价（ES28；以前的记录没有） */
  quoteCount?: number;
  quoteSubmitted?: boolean;
  quoteSkuIds?: number[];
  quoteLost?: MaterialImportIssue[];
  /** 系统编的号（ES79；以前的记录没有） */
  numbered?: { row: number; code: string; name: string }[];
  /** 加了几张商品图、几样物料（2026-12-27 起） */
  imageCount?: number;
  imageMaterials?: number;
}

export async function getMaterialImport(db: Db, importId: number, listLimit = Infinity): Promise<MaterialImportResult> {
  const [row] = await db<
    {
      id: number;
      fileName: string;
      rowCount: number;
      result: StoredResult | null;
      repeatNo: number;
      createdByName: string;
      createdAt: string;
      latest: boolean | null;
      hasSnapshot: boolean;
      revert: StoredRevert | null;
      revertedByName: string | null;
      revertedAt: string | null;
    }[]
  >`
    SELECT i.id, i.file_name, i.row_count, i.result, i.repeat_no, s.display_name AS created_by_name, i.created_at,
           i.id = ${latestRevertibleSql(db)} AS latest, n.import_id IS NOT NULL AS has_snapshot, v.result AS revert, vs.display_name AS reverted_by_name, v.created_at AS reverted_at
    FROM erp_imports i JOIN staff s ON s.id = i.created_by
    LEFT JOIN material_import_snapshots n ON n.import_id = i.id LEFT JOIN material_import_reverts v ON v.import_id = i.id LEFT JOIN staff vs ON vs.id = v.created_by
    WHERE i.id = ${importId} AND i.kind IN ('materials', 'materials_replace')`;
  if (!row) throw notFound('导入记录不存在');
  const r: StoredResult = row.result ?? { createdCount: 0, skipped: [], failed: [] };
  const deactivated = r.deactivated ?? [];
  return {
    id: Number(row.id),
    fileName: row.fileName,
    rowCount: row.rowCount,
    mode: r.mode ?? 'append',
    createdCount: r.createdCount,
    updatedCount: r.updatedCount ?? 0,
    renamedCount: r.renamedCount ?? 0,
    deactivatedCount: deactivated.length,
    deactivated: deactivated.slice(0, listLimit),
    numberedCount: r.numbered?.length ?? 0,
    numbered: r.numbered?.slice(0, listLimit) ?? [],
    skipped: r.skipped,
    failed: r.failed,
    warnings: r.warnings ?? [],
    quoteCount: r.quoteCount ?? 0,
    quoteSubmitted: r.quoteSubmitted ?? false,
    quoteLost: r.quoteLost ?? [],
    repeatNo: row.repeatNo,
    imageCount: r.imageCount ?? 0,
    imageMaterials: r.imageMaterials ?? 0,
    createdByName: row.createdByName,
    createdAt: row.createdAt,
    revert: row.revert && { ...row.revert, createdByName: row.revertedByName!, createdAt: row.revertedAt!, keptCount: row.revert.kept.length, kept: row.revert.kept.slice(0, listLimit) },
    ...revertState(!row.revert && (row.hasSnapshot || r.mode === 'replace'), row.hasSnapshot, !!row.latest),
  };
}

/** 能不能退回（ES85、ES86）：追加导入、退回过的都不写；没留底的、后面还有没退的写为什么 */
function revertState(ask: boolean, hasSnapshot: boolean, latest: boolean): Pick<MaterialImportResult, 'canRevert' | 'revertBlocked'> {
  if (!ask) return { canRevert: false, revertBlocked: null };
  if (!hasSnapshot) return { canRevert: false, revertBlocked: '那时还没有退回功能，没留底，退不了' };
  return latest ? { canRevert: true, revertBlocked: null } : { canRevert: false, revertBlocked: '后面还有一次导入没退，先退那次' };
}

export async function listMaterialImports(db: Db): Promise<MaterialImportResult[]> {
  const rows = await db<{ id: number }[]>`SELECT id FROM erp_imports WHERE kind IN ('materials', 'materials_replace') ORDER BY id DESC LIMIT 50`;
  const out: MaterialImportResult[] = [];
  for (const r of rows) out.push(await getMaterialImport(db, Number(r.id), 200));
  return out;
}

/** 系统编的号刚被别处手填用掉：整笔没写，换下一个号再来 */
class NumberTaken extends Error {}

/** 新建：一句插完；编码或条形码在预览之后被别人用了的，记成跳过或失败 */
async function insertRows(tx: Tx, rows: Ready[], importId: number) {
  const skipped: MaterialImportIssue[] = [];
  const failed: MaterialImportIssue[] = [];
  const ids = new Map<string, number>();
  if (!rows.length) return { created: 0, ids, skipped, failed };
  const data = rows.map(({ input: m, categoryId, manageMode }, ord) => ({
    ord,
    ...toColumns({ ...m, categoryId, manageMode, brand: m.brand ?? '', issueUnit: m.issueUnit ?? '', issueFactorMilli: m.issueFactorMilli ?? 1000 }),
    location: m.location ?? '',
    barcode: m.barcode ?? null,
  }));
  const hit = await tx<{ id: number; code: string }[]>`
    INSERT INTO materials (code, name, category, specification, inventory_unit, decimals, purchase_unit, purchase_factor_milli,
                           ref_price_cents, default_supplier_id, low_stock_milli, cover_days, counter_use, weighed, expiry_tracked, shelf_life_days,
                           replenish_mode, tracked, active, note, location, barcode, import_id, category_id, manage_mode, brand, issue_unit, issue_factor_milli)
    SELECT x.code, x.name, coalesce(mc.major_name || '/' || mc.name, x.category), x.specification, x.inventory_unit, x.decimals, x.purchase_unit, x.purchase_factor_milli,
           x.ref_price_cents, x.default_supplier_id, x.low_stock_milli, NULL, false, false, x.expiry_tracked, x.shelf_life_days,
           'auto', true, x.active, x.note, x.location, x.barcode, ${importId},
           mc.id, x.manage_mode, x.brand, x.issue_unit, x.issue_factor_milli
    FROM jsonb_to_recordset(${tx.json(data as never)}) AS x(ord int, code text, name text, category text, specification text, inventory_unit text,
         decimals smallint, purchase_unit text, purchase_factor_milli bigint, ref_price_cents bigint, default_supplier_id bigint, low_stock_milli bigint,
         expiry_tracked boolean, shelf_life_days int, note text, location text, barcode text, active boolean, category_id bigint, manage_mode text,
         brand text, issue_unit text, issue_factor_milli bigint)
    -- 归到小类：《SKU 录入》表选好的照它；别的表分类那段字就是「大类/小类」或「四位编码 + 名称」（门店《SKU 录入》表的写法）的照它；没写的看编码是不是八位新编码
    LEFT JOIN LATERAL (
      SELECT c.id, c.major_name, c.name FROM material_categories c
      WHERE c.id = x.category_id OR (x.category_id IS NULL AND c.active) AND (c.major_name || '/' || c.name = x.category OR c.code || ' ' || c.name = x.category OR (x.category = '' AND x.code ~ ('^' || c.code || '[0-9]{4}$')))
      ORDER BY c.code LIMIT 1
    ) mc ON true
    ORDER BY x.ord
    ON CONFLICT DO NOTHING
    RETURNING id, code`;
  for (const h of hit) ids.set(h.code, Number(h.id));
  const done = new Set(hit.map((h) => h.code));
  const missed = rows.filter((r) => !done.has(r.code));
  if (missed.length) {
    // 预览之后、写入之前别人刚建了同编码（或用了同一个条形码）的物料
    const taken = new Map((await tx<{ code: string; name: string }[]>`SELECT code, name FROM materials WHERE code = ANY(${missed.map((r) => r.code)}::text[])`).map((r) => [r.code, r.name]));
    for (const { row, code, input, numberIn } of missed) {
      const other = taken.get(code);
      if (other !== undefined && numberIn) throw new NumberTaken();
      if (other !== undefined) skipped.push({ row, code, message: `编码 ${code} 已有物料，跳过（${SKIP_HINT}）` });
      else failed.push({ row, code, message: `条形码 ${input.barcode} 已用在别的物料上` });
    }
  }
  return { created: done.size, ids, skipped, failed };
}

/**
 * 一并建的报价（ES28）：一句 INSERT … ON CONFLICT DO NOTHING（同商城 SKU 导入的新建）；报价按的采购单位与换算照物料现在的抄，
 * 勾了一并提交的建成待审核（同点「提交」）。这次新建的物料按编码找回 id；没建成的、报价编码刚被别人用了的记成没建
 */
async function insertQuotes(tx: Tx, quotes: QuoteReady[], newIds: Map<string, number>, submit: boolean, actorId: number) {
  const lost: MaterialImportIssue[] = [];
  const go: (QuoteReady & { materialId: number })[] = [];
  for (const q of quotes) {
    const materialId = q.materialId ?? newIds.get(q.code);
    if (materialId) go.push({ ...q, materialId });
    else lost.push({ row: q.row, code: q.code, message: '物品没建成，这一行的报价也没建' });
  }
  if (!go.length) return { ids: [] as number[], lost };
  const data = go.map((q, ord) => ({ ord, ...toColumns(q.f), material_id: q.materialId, supplier_id: q.f.supplier.id, sku_code: q.skuCode }));
  const hit = await tx<{ id: number; skuCode: string }[]>`
    INSERT INTO mall_skus (material_id, supplier_id, sku_code, price_cents, tax_rate_bp, moq_milli, lead_days, freight_cents, valid_until, store_ids, note, created_by,
                           unit, unit_factor_milli, status, submitted_by, submitted_at)
    SELECT x.material_id, x.supplier_id, x.sku_code, x.price_cents, x.tax_rate_bp, x.moq_milli, x.lead_days, x.freight_cents, x.valid_until,
           ARRAY(SELECT jsonb_array_elements_text(x.store_ids)::bigint), '', ${actorId}, m.purchase_unit, m.purchase_factor_milli,
           ${submit ? 'pending' : 'draft'}, ${submit ? actorId : null}, ${submit ? tx`now()` : null}
    FROM jsonb_to_recordset(${tx.json(data as never)}) AS x(ord int, material_id bigint, supplier_id bigint, sku_code text, price_cents bigint, tax_rate_bp int,
         moq_milli bigint, lead_days int, freight_cents bigint, valid_until date, store_ids jsonb)
    JOIN materials m ON m.id = x.material_id
    ORDER BY x.ord
    ON CONFLICT DO NOTHING
    RETURNING id, sku_code`;
  const done = new Set(hit.map((h) => h.skuCode));
  for (const q of go) if (!done.has(q.skuCode)) lost.push({ row: q.row, code: q.code, message: `报价编码 ${q.skuCode} 刚被别人用了，报价没建` });
  return { ids: hit.map((h) => Number(h.id)), lost };
}

/** 全部覆盖：按表更新已有的（表里没写的保持原样，原物品编号对上的改成新编号），并重新启用 */
async function updateRows(tx: Tx, rows: Upd[]) {
  if (!rows.length) return;
  const data = rows.map(({ id, code, name, patch, perInventoryUnit }) => ({ ...toColumns(patch), id, code, name, per_inv: perInventoryUnit, mode_given: patch.manageMode !== undefined }));
  await tx`
    UPDATE materials m SET code = x.code, name = x.name,
           -- 改了编号的，旧编码记下来照样搜得到；已经归到小类的，文字分类由小类决定，表里的那段字不改它
           former_codes = CASE WHEN m.code = x.code THEN m.former_codes ELSE array_append(array_remove(m.former_codes, x.code), m.code) END,
           category = CASE WHEN x.category_id IS NOT NULL THEN (SELECT c.major_name || '/' || c.name FROM material_categories c WHERE c.id = x.category_id)
                           WHEN m.category_id IS NULL THEN coalesce(x.category, m.category) ELSE m.category END,
           category_id = coalesce(x.category_id, m.category_id), manage_mode = CASE WHEN x.mode_given THEN x.manage_mode ELSE m.manage_mode END,
           brand = coalesce(x.brand, m.brand), issue_unit = coalesce(x.issue_unit, m.issue_unit), issue_factor_milli = coalesce(x.issue_factor_milli, m.issue_factor_milli),
           specification = coalesce(x.specification, m.specification),
           inventory_unit = coalesce(x.inventory_unit, m.inventory_unit), decimals = coalesce(x.decimals, m.decimals),
           purchase_unit = coalesce(x.purchase_unit, m.purchase_unit), purchase_factor_milli = coalesce(x.purchase_factor_milli, m.purchase_factor_milli),
           -- 参考价按采购单位记；SCM 表的单价是每个库存单位的，按（表里或原有的）换算折成每个采购单位的价，整数四舍五入（Codex 审查 e255fc2）
           ref_price_cents = CASE WHEN x.ref_price_cents IS NULL THEN m.ref_price_cents
                                  WHEN x.per_inv THEN (x.ref_price_cents * coalesce(x.purchase_factor_milli, m.purchase_factor_milli) + 500) / 1000
                                  ELSE x.ref_price_cents END,
           default_supplier_id = coalesce(x.default_supplier_id, m.default_supplier_id),
           low_stock_milli = coalesce(x.low_stock_milli, m.low_stock_milli), expiry_tracked = coalesce(x.expiry_tracked, m.expiry_tracked),
           shelf_life_days = coalesce(x.shelf_life_days, m.shelf_life_days), location = coalesce(x.location, m.location),
           barcode = coalesce(x.barcode, m.barcode), note = coalesce(x.note, m.note), active = coalesce(x.active, true), updated_at = now()
    FROM jsonb_to_recordset(${tx.json(data as never)}) AS x(id bigint, per_inv boolean, code text, name text, category text, specification text, inventory_unit text,
         decimals smallint, purchase_unit text, purchase_factor_milli bigint, ref_price_cents bigint, default_supplier_id bigint, low_stock_milli bigint,
         expiry_tracked boolean, shelf_life_days int, location text, barcode text, note text, category_id bigint, mode_given boolean, manage_mode text,
         brand text, issue_unit text, issue_factor_milli bigint, active boolean)
    WHERE m.id = x.id`;
}

/** 名称和规格相同的行都要选过（ES51）；预览以后对不上了的（那一样改了名、别人刚建了同名的）请重新预览再选 */
function assertSamePicked(p: Plan) {
  const left = p.sameNames.filter((x) => !x.decided);
  if (left.length) {
    const rows = left.slice(0, 5).map((x) => `第 ${x.row} 行「${x.name}」`);
    throw unprocessable('CHOICE_REQUIRED', `有 ${left.length} 行名称和规格与已有的相同（${rows.join('、')}${left.length > 5 ? ' 等' : ''}），还没选是不是同一样：请重新预览，选好再写入`);
  }
  if (p.staleSame.length) throw conflict('IMPORT_STALE', `预览以后物品资料有改动，第 ${p.staleSame.slice(0, 5).join('、')} 行选的「同一样」对不上了：请重新预览、重新选`);
}

/** 表内重复项要提醒并确认每组只导入一项；指定的保留行对不上请重新预览 */
function assertDuplicatesConfirmed(p: Plan, f: { dedupeRows: boolean }) {
  if (p.staleDuplicates.length) {
    throw conflict('IMPORT_STALE', `表内重复项的保留行选择对不上了（第 ${p.staleDuplicates.slice(0, 5).join('、')} 行），请重新预览后再确认`);
  }
  if (p.duplicateGroups.length && !f.dedupeRows) {
    const names = p.duplicateGroups.slice(0, 5).map((g) => `「${g.name}」（第 ${g.rows.map((r) => r.row).join('、')} 行）`);
    throw unprocessable(
      'CHOICE_REQUIRED',
      `表里有 ${p.duplicateGroups.length} 项重复（${names.join('、')}${p.duplicateGroups.length > 5 ? ' 等' : ''}）：请先核对重复提醒，确认「重复项只导入一项」后再写入，或取消导入改好表再导`,
    );
  }
}

/**
 * 写入：整份在一个事务里；同一个文件同一种方式只写一次（重复提交得到原来那次的结果）。
 * 按表更新、全部覆盖例外（ES36）：页面多确认一次、带上确认时看到的最近那次（repeatOf），同一个文件可以再写，记第几次重写
 */
export async function applyMaterialImport(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ import: MaterialImportResult; replayed: boolean }> {
  const f = parse(ApplyInput, raw);
  const mode = f.mode;
  // 没有同名要选的、没带图、没确认表内去重的不进摘要：这一版之前记下、结果待确认的原请求照旧对得上
  const requestHash = hashRequest({
    ...f,
    clientKey: undefined,
    sameNames: f.sameNames.length ? f.sameNames : undefined,
    dedupeRows: f.dedupeRows || undefined,
    keepRows: f.keepRows.length ? f.keepRows : undefined,
    images: f.images.length ? f.images : undefined,
    mediaKey: f.mediaKey || undefined,
    kind: KIND[mode],
  });
  const ctx = await planCtx(deps, actor);
  // 在事务外仅读文件。重试或加锁后重算都复用同一份内容，资料与图片归属仍在锁里核对。
  const prepared = await prepareImport(readMaterialFile(f));
  let numbered = false;
  const once = async (tx: Tx) => {
    const op = { key: f.clientKey, type: 'erp_import', requestHash, staffId: actor.id } as const;
    const seen = await claimOp(tx, op, { mismatch: '该操作编号已用于另一次导入，请刷新页面后重新选择文件' });
    if (seen !== null) return { id: seen, replayed: true };
    const first = prepared();
    const uploaded = await loadUploaded(tx, f.images);
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`erp_import:${KIND[mode]}:${first.sha256}`}, 0))`;
    // 物料导入一份一份来：两份表同时导、各有一样同名的，后一份在锁里看得到前一份刚建的，会停下来问（ES51）
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('erp_import:materials', 0))`;
    const keep = (importId: number) => saveErpOp(tx, op, importId);
    const dup = await duplicateOf(tx, first.sha256, mode);
    let repeatNo = 0;
    if (dup && (mode === 'append' || f.repeatOf === null)) {
      await keep(dup.id);
      return { id: dup.id, replayed: true };
    }
    if (dup) {
      if (dup.id !== f.repeatOf) throw conflict('IMPORT_STALE', '这个文件刚又被人导入过，请重新预览、核对以后再确认');
      repeatNo = dup.repeatNo + 1;
    }
    // 要编号的小类先锁住，排在物料前面：同时在这个小类里新建、归类的排队取号（和手工新建同一个顺序，docs/LOCKING.md）
    const numbering = await lockCategories(tx, await numberingCategories(tx, first, f.columns), true);
    // 全部覆盖要改、要停用已有的物料：按 id 升序锁住全部物料（与库存收发同一个顺序，docs/LOCKING.md），锁住以后再算一遍
    // 追加时勾了「覆盖原编号的物料」也要改已有的物料，同样先锁
    // 锁完再读：读到的物料里有锁之后才提交的新物料，就把它们也锁上（id 更大，仍是升序）再算一遍，直到读到的都在锁里（Codex 审查 e255fc2）
    // 选了和已有的是同一样的也会改到它（《SKU 录入》表：旧编码的换成新编码）
    // 给已有的物料加图也先锁：和商品图的整组换、批量导入商品图串行（它们也先锁物料行）
    const locking = mode !== 'append' || uploaded.size > 0 || f.overwriteOld || f.sameNames.some((x) => x.same !== null);
    const locked = new Set<number>();
    const lockIds = async (ids: number[] | null) => {
      const rows =
        ids === null
          ? await tx<{ id: number }[]>`SELECT id FROM materials ORDER BY id FOR UPDATE`
          : await tx<{ id: number }[]>`SELECT id FROM materials WHERE id = ANY(${ids}::bigint[]) ORDER BY id FOR UPDATE`;
      for (const r of rows) locked.add(Number(r.id));
      for (const id of ids ?? []) locked.add(id);
    };
    if (locking) await lockIds(null);
    let p = await plan(tx, first, f, mode, f.overwriteOld, ctx);
    for (let unlocked = p.seenIds.filter((id) => !locked.has(id)); locking && unlocked.length; unlocked = p.seenIds.filter((id) => !locked.has(id))) {
      await lockIds(unlocked);
      p = await plan(tx, first, f, mode, f.overwriteOld, ctx);
    }
    if (noCodePicked(p)) throw unprocessable('CODE_COLUMN_REQUIRED', '表里有两列以上像编码，请在预览里选哪一列当 SKU 编码');
    assertDuplicatesConfirmed(p, f);
    assertSamePicked(p);
    numbered = p.numbers.size > 0;
    // 锁小类之前有人改了小类的编码：这一份照新的分类重新核对
    if ([...p.ready, ...p.updates].some((x) => p.numbers.has(x.row) && !numbering.has(x.numberIn!.id))) throw conflict('IMPORT_STALE', '预览以后分类有改动，请重新预览');
    const withImages = p.pictures.some((x) => x.paths.some((path) => uploaded.has(path)));
    if (!p.ready.length && !p.updates.length && !p.quotes.length && !withImages) {
      throw unprocessable(
        'IMPORT_NOTHING',
        `没有能导入的物料${p.quoteMode ? '和报价' : ''}：${p.skipped.length} 行编码已存在、${p.failed.length} 行有问题${p.unchanged ? `、${p.unchanged} 行和现在一样` : ''}`,
        {
          skipped: p.skipped,
          failed: p.failed,
        },
      );
    }
    // 导入记录只追加，结果要在建完物料后一次写进去：先取好记录编号，物料记着它，最后再写导入记录（物料到导入记录的外键推迟到提交时核对，迁移 791）
    const [seq] = await tx<{ id: number }[]>`SELECT nextval(pg_get_serial_sequence('erp_imports', 'id'))::bigint AS id`;
    const importId = Number(seq!.id);
    // 改已有物料的导入（追加以外）改之前先留底，导错了能退回（店主 2026-12-27，ES85，material-import-revert.ts）
    const deactivatedIds = p.deactivate.map((m) => Number(m.id));
    const saveSnapshot = mode === 'append' ? null : await takeSnapshot(tx, p.seenIds, deactivatedIds);
    if (deactivatedIds.length) await tx`UPDATE materials SET active = false, updated_at = now() WHERE id = ANY(${deactivatedIds}::bigint[])`;
    await updateRows(tx, p.updates);
    const done = await insertRows(tx, p.ready, importId);
    const quoted = await insertQuotes(tx, p.quotes, done.ids, f.submitQuotes, actor.id);
    const added = await addPictures(tx, p.pictures, done.ids, uploaded);
    const result: StoredResult = {
      mode,
      createdCount: done.created,
      updatedCount: p.updates.length,
      renamedCount: p.updates.filter((u) => u.from).length,
      deactivated: p.deactivate.map((m) => ({ code: m.code, name: m.name })),
      skipped: [...p.skipped, ...done.skipped].sort((a, b) => a.row - b.row),
      failed: [...p.failed, ...done.failed].sort((a, b) => a.row - b.row),
      warnings: [...p.warnings, ...added.lost].sort((a, b) => a.row - b.row),
      imageCount: added.images,
      imageMaterials: added.materials,
      quoteCount: quoted.ids.length,
      quoteSubmitted: f.submitQuotes,
      quoteSkuIds: quoted.ids,
      quoteLost: quoted.lost.sort((a, b) => a.row - b.row),
      numbered: [...p.ready.filter((x) => done.ids.has(x.code)), ...p.updates]
        .filter((x) => p.numbers.has(x.row))
        .map(({ row, code, name }) => ({ row, code, name }))
        .sort((a, b) => a.row - b.row),
    };
    if (!done.created && !p.updates.length && !quoted.ids.length && !added.images) {
      // 只有图要加、这几张图都已经有了
      if (withImages && !p.ready.length && !p.quotes.length) throw unprocessable('IMPORT_NOTHING', '表里的图这几样物料都已经有了，没有要加的');
      throw unprocessable('IMPORT_NOTHING', '没有能建的物料：要建的编码或条形码刚被别人用了，请重新预览', { ...result });
    }
    await tx`
      INSERT INTO erp_imports (id, kind, file_name, file_sha256, row_count, total_cents, created_by, result, repeat_no)
      VALUES (${importId}, ${KIND[mode]}, ${f.fileName}, ${p.sheet.sha256}, ${p.sheet.rows.length}, 0, ${actor.id}, ${tx.json(result as never)}, ${repeatNo})`;
    await saveSnapshot?.(importId);
    await keep(importId);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'erp_import',
      targetType: 'erp_import',
      targetId: importId,
      detail: {
        kind: KIND[mode],
        mode,
        fileName: f.fileName,
        rows: p.sheet.rows.length,
        created: done.created,
        updated: result.updatedCount,
        renamed: result.renamedCount,
        deactivated: result.deactivated!.length,
        skipped: result.skipped.length,
        failed: result.failed.length,
        ...(p.numbers.size ? { numbered: result.numbered!.length } : {}),
        // 名称和规格相同的：选了几行是同一样、几行照建（ES51）
        ...(p.sameNames.length ? { sameItem: p.sameNames.filter((x) => x.same !== null).length, sameNameKept: p.sameNames.filter((x) => x.same === null).length } : {}),
        // 表内重复项：确认每组只导入一项（跳过多少行）
        ...(p.duplicateGroups.length ? { dedupedGroups: p.duplicateGroups.length, dedupedSkipped: p.duplicateGroups.reduce((n, g) => n + g.rows.length - 1, 0) } : {}),
        quotes: quoted.ids.length,
        quoteSkuIds: quoted.ids,
        quoteSubmitted: f.submitQuotes,
        ...(added.images ? { images: added.images, imageMaterials: added.materials } : {}),
        sha256: p.sheet.sha256,
        repeatNo,
      },
      ip,
    });
    return { id: importId, replayed: false };
  };
  for (let tries = 1; ; tries += 1) {
    try {
      const r = await withTx(deps.sql, once);
      return { import: await getMaterialImport(deps.sql, r.id), replayed: r.replayed };
    } catch (error) {
      // 手工改编码不锁小类，刚好用掉了排好的号：前一次整笔没写，照现在的重新排（同手工新建，material-save.ts）
      if (!(error instanceof NumberTaken) && !(numbered && isUniqueViolation(error, 'materials_code_key'))) throw error;
      if (tries >= 3) throw conflict('IMPORT_STALE', '要编的号一直被别人先用掉，请重新预览再写入');
    }
  }
}

export function registerMaterialImportRoutes(app: FastifyInstance, deps: Deps) {
  const master = guard('inventory.master');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/inventory/material-imports/template', { preHandler: master }, async (_req, reply) => replyXlsx(reply, 'SKU物料信息导入模板.xlsx', await materialImportTemplate(deps.sql)));
  app.get('/api/inventory/material-imports', { preHandler: master }, async () => listMaterialImports(deps.sql));
  app.get('/api/inventory/material-imports/:id', { preHandler: master }, async (req) => getMaterialImport(deps.sql, parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id));
  app.post('/api/inventory/material-imports/preview', { preHandler: master, bodyLimit }, async (req) => previewMaterialImport(deps, req.body, req.actor));
  app.post('/api/inventory/material-imports', { preHandler: master, bodyLimit }, async (req, reply) => replyOnce(reply, await applyMaterialImport(deps, req.body, req.actor, req.ip)));
  registerMaterialImportRevertRoutes(app, deps, (id) => getMaterialImport(deps.sql, id));
}
