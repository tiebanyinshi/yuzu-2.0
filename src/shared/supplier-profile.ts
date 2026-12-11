// 供应商入库资料与结算资料（ERP 供应链模块优化需求 10，店主 2026-12-10《供应商入库信息表模版》，docs/ERP_SUPPLY_1209.md 第 7 节）：
// 档案对话框与模版导入共用的选项、校验和导入类型。迁移 664 的 CHECK 与这里一致。

export const SUPPLIER_ENTITY_TYPES = ['domestic', 'individual', 'overseas', 'person', 'other'] as const;
export type SupplierEntityType = (typeof SUPPLIER_ENTITY_TYPES)[number];
export const SUPPLIER_ENTITY_LABELS: Record<SupplierEntityType, string> = { domestic: '境内企业', individual: '个体工商户', overseas: '境外企业', person: '个人', other: '其他' };
/** 这两类按营业执照登记，要填统一社会信用代码（模版：「境内登记主体必填」） */
export const CREDIT_CODE_REQUIRED: readonly SupplierEntityType[] = ['domestic', 'individual'];
/** 个人没有统一社会信用代码：这一项不许填（免得把身份证号填进来） */
export const PERSON_NO_CREDIT_CODE = '个人没有统一社会信用代码，这一项留空（不要填身份证号）';

export const SUPPLY_MODES = ['stock', 'custom', 'both', 'service', 'other'] as const;
export type SupplyMode = (typeof SUPPLY_MODES)[number];
export const SUPPLY_MODE_LABELS: Record<SupplyMode, string> = { stock: '现货', custom: '定制', both: '现货及定制', service: '服务', other: '其他' };

/** 合同上的结算方式；记账照旧看挂账 / 现付（settlement） */
export const PAY_TERMS = ['prepay', 'cod', 'monthly', 'other'] as const;
export type PayTerms = (typeof PAY_TERMS)[number];
export const PAY_TERMS_LABELS: Record<PayTerms, string> = { prepay: '预付', cod: '货到付款', monthly: '月结', other: '其他' };
/** 模版写了结算方式、表里没写挂账 / 现付时按这个记账（待店主确认，ES13）：预付、货到付款不挂账 */
export const PAY_TERMS_SETTLEMENT: Record<PayTerms, 'credit' | 'cash'> = { prepay: 'cash', cod: 'cash', monthly: 'credit', other: 'credit' };

/** 档案里的入库资料与结算资料（不含收款账户：那三项照旧另改另复核） */
export interface SupplierProfile {
  entityType: SupplierEntityType | '';
  creditCode: string;
  categories: string;
  stores: string;
  supplyMode: SupplyMode | '';
  mainGoods: string;
  email: string;
  address: string;
  buyer: string;
  attachmentUrl: string;
  payTerms: PayTerms | '';
  /** 账期（天）；空 = 没有或没填 */
  paymentDays: number | null;
  currency: string;
  invoiceTypes: string;
  settlementNote: string;
}

export const EMPTY_SUPPLIER_PROFILE: SupplierProfile = {
  entityType: '',
  creditCode: '',
  categories: '',
  stores: '',
  supplyMode: '',
  mainGoods: '',
  email: '',
  address: '',
  buyer: '',
  attachmentUrl: '',
  payTerms: '',
  paymentDays: null,
  currency: 'CNY',
  invoiceTypes: '',
  settlementNote: '',
};

/** 各项最多几个字（与迁移 664 一致） */
export const SUPPLIER_PROFILE_LIMITS = {
  categories: 100,
  stores: 100,
  mainGoods: 100,
  email: 100,
  address: 100,
  buyer: 20,
  attachmentUrl: 500,
  invoiceTypes: 40,
  settlementNote: 200,
} as const;

/**
 * 看不见的字符：零宽空格、零宽连接符、BOM、软连字符、方向标记等。从网页（企查查、天眼查一类）、聊天记录复制来的文字常夹着，
 * 屏幕上看不出来，长度却多一位（店主 2026-12-11 导入时「统一社会信用代码要 18 位（现在 19 位）」）
 */
const INVISIBLE = /[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
/** 只去掉看不见的字符（全称、联系人这类文字用：不做全角转半角，「（集团）」的全角括号照原样） */
export const stripInvisible = (text: string) => text.replace(INVISIBLE, '');
/** 去掉看不见的字符、全角转半角（NFKC：全角的字母、数字、＠、．都换成半角；只用在信用代码、邮箱这类只有半角的项） */
export const plainText = (text: string) => stripInvisible(text.normalize('NFKC'));

/** 信用代码：去掉看不见的字符与空格、全角转半角、转大写 */
export const normalizeCreditCode = (text: string) => plainText(text).replace(/\s+/g, '').toUpperCase();

const CREDIT_CHARS = '0123456789ABCDEFGHJKLMNPQRTUWXY';
const CREDIT_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

/** 统一社会信用代码（GB 32100-2015）：18 位数字或大写字母（不用 I、O、Z、S、V），最后一位是校验位；空的不在这里管 */
export function creditCodeProblem(code: string): string | null {
  if (code === '') return null;
  if (code.length !== 18) return `统一社会信用代码要 18 位（现在 ${code.length} 位）`;
  if (![...code].every((c) => CREDIT_CHARS.includes(c))) return '统一社会信用代码只有数字和大写字母（不用 I、O、Z、S、V）';
  const sum = CREDIT_WEIGHTS.reduce((s, w, i) => s + CREDIT_CHARS.indexOf(code[i]!) * w, 0);
  const check = (31 - (sum % 31)) % 31;
  if (CREDIT_CHARS[check] !== code[17]) return '统一社会信用代码的最后一位（校验位）对不上，请照营业执照核对';
  return null;
}

/** 多个品类、门店：顿号、逗号、分号、斜杠、换行都当分隔，存成顿号分隔、去重 */
export function joinList(text: string): string {
  const parts = text
    .split(/[、，,；;/\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(parts)].join('、');
}

export const isEmail = (text: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
export const isHttpUrl = (text: string) => /^https?:\/\/\S+$/i.test(text);

/** 「联系邮箱」写的「无」「暂无」「不详」之类当没填（只有标点的「-」「/」「—」也是） */
const NO_EMAIL = /^(?:无|暂无|没有|无邮箱|暂无邮箱|没有邮箱|空|不详|未知|未提供|n\/?a|none|null|nil)$/i;
const EMAIL_SEP = /[\s,，;；、/|]+/;

/**
 * 按模板导入时读「联系邮箱」（店主 2026-12-11：邮箱选填、不是必要项——格式不对的这一项不导入、预览里提醒，不拦整份）：
 *   · 空着、只有标点、写「无」「暂无」之类的当没填（none）；
 *   · 全角的＠．换成半角，去掉看不见的字符与 mailto:；
 *   · 写了几个邮箱、或邮箱旁边夹着别的字的，记第一个邮箱（several）；
 *   · 一个邮箱也认不出的不记（bad）。
 */
export function readImportEmail(raw: string): { email: string; note: 'none' | 'ok' | 'several' | 'bad' } {
  const text = plainText(raw).trim();
  if (/^[\p{P}\p{S}\s]*$/u.test(text) || NO_EMAIL.test(text)) return { email: '', note: 'none' };
  const parts = text
    .split(EMAIL_SEP)
    .map((part) => part.replace(/^mailto:/i, ''))
    .filter(Boolean);
  const found = parts.find((part) => isEmail(part) && part.length <= SUPPLIER_PROFILE_LIMITS.email);
  if (found === undefined) return { email: '', note: 'bad' };
  return { email: found, note: parts.length > 1 ? 'several' : 'ok' };
}

// ───────────────────────── 按模版导入（信息管理 → 供应商档案 → 导入） ─────────────────────────

/** 「供应商主档」表的列（模版原样；按列名找，顺序不限） */
export const SUPPLIER_TEMPLATE_MAIN_COLUMNS = [
  '供应商全称',
  '主体类型',
  '统一社会信用代码',
  '供货品类',
  '联系人',
  '联系电话',
  '适用门店',
  '供货方式',
  '主供商品或服务',
  '联系邮箱',
  '所在地及地址',
  '我方采购负责人',
  '资质附件链接',
  '供应商状态',
  '供应商编码',
  '备注',
  // 店主 2026-12-10 同意加的两列（放在最后，模板原来的列与下拉位置不变）：填了就直接登记营业执照，批量准入不用再补登
  '营业执照号码',
  '营业执照有效期至',
] as const;
/** 模版写明必填的（统一社会信用代码另按主体类型核对） */
export const SUPPLIER_TEMPLATE_MAIN_REQUIRED = ['供应商全称', '主体类型', '供货品类', '联系人', '联系电话', '适用门店'] as const;
/** 「结算资料」表的列 */
export const SUPPLIER_TEMPLATE_SETTLE_COLUMNS = ['供应商全称', '供应商编码', '结算方式', '账期（天）', '结算币种', '可开票类型', '收款户名', '开户银行及支行', '银行账号', '备注'] as const;
/** 模版的供应商状态 */
export const SUPPLIER_TEMPLATE_STATUSES = ['待审核', '启用', '停用'] as const;
/** 编码空着的自动编号：S + 流水号（与现有的 S001 一样，至少 3 位；待店主确认，ES14） */
export const SUPPLIER_AUTO_CODE_PREFIX = 'S';
export const SUPPLIER_IMPORT_MAX_ROWS = 2000;

/** 预览里的一家（主档的一行） */
export interface SupplierProfileImportLine {
  row: number;
  name: string;
  /** 表里写的编码；空着的为空（写入时自动编号） */
  code: string;
  entityType: SupplierEntityType | '';
  creditCode: string;
  contact: string;
  phone: string;
  /**
   * 新建：一律先「待审核」（准入要没过期的营业执照：表里填了营业执照号码的一起登记，负责人看过再准入），表里写「停用」的建成停用；
   * 已有：档案里对上的那家（统一社会信用代码、编码或全称）。资料不一样的在预览里问要不要更新（店主 2026-12-10），一样的不用动
   */
  outcome: { kind: 'create'; status: 'pending' | 'inactive' } | { kind: 'existing'; supplierId: number; existingCode: string; existingName: string; matchedBy: string; changed: boolean };
  /** 这一行填了营业执照号码（新建的一起登记；已有的号码或有效期不一样的，选了更新另登记一张） */
  license: boolean;
  /** 结算资料里有没有这一家的一行 */
  settlement: boolean;
  /** 这一行有问题（见 issues）：跳过有问题的行写入时不写它（店主 2026-12-11，ES32） */
  bad: boolean;
}

/** 预览里结算资料的一行 */
export interface SupplierProfileImportSettleLine {
  row: number;
  name: string;
  /** 对上的供应商：这份表里新建的（编码可能还没有）或已有的 */
  target: { kind: 'new'; mainRow: number } | { kind: 'existing'; supplierId: number; code: string; name: string };
  payTerms: PayTerms | '';
  paymentDays: number | null;
  /** 空着的为空（新建的按 CNY，已有的不改） */
  currency: string;
  /** 带了收款账户（写入后待另一人复核；店主导入的直接算复核过） */
  bank: boolean;
  /** 这一行有问题（见 issues），或同一家供应商别的行有问题（整家不导入）：跳过有问题的行写入时不写它 */
  bad: boolean;
}

/** 会改的一项：原来 → 表里（收款账号只显示后四位） */
export interface SupplierProfileImportChange {
  label: string;
  before: string;
  after: string;
}

/**
 * 档案里已有、表里的资料与档案不一样的一家（店主 2026-12-10「已有的不能跳过，需要提示和选择是否更新」「也需要支持覆盖和追加」）：
 * 预览列出会改的几项，写入前每一家都要选更新（覆盖）还是不更新（追加）。表里空着的格子不改原来的（ES20，待确认）。
 */
export interface SupplierProfileImportExisting {
  supplierId: number;
  code: string;
  name: string;
  /** 主档、结算资料里是第几行（这张表里没有的为 null） */
  mainRow: number | null;
  settleRow: number | null;
  /** 怎么对上的：统一社会信用代码 / 编码 / 全称 */
  matchedBy: string;
  changes: SupplierProfileImportChange[];
  /** 改了收款账户（写入后待另一人复核） */
  bank: boolean;
  /** 这一家预览时的版本：写入时带回来，对不上就是预览以后有人改过，要重新预览 */
  version: string;
}

/** 写入时对每一家已有的选择：update = 按表更新（覆盖），否则不动（追加） */
export interface SupplierProfileImportChoice {
  supplierId: number;
  version: string;
  update: boolean;
}

export interface SupplierProfileImportIssue {
  sheet: '供应商主档' | '结算资料';
  row: number;
  message: string;
  wholeFile: boolean;
}

/** 写入时同意跳过的行（预览里有问题的那几行，主档、结算资料各一组） */
export interface SupplierProfileImportSkip {
  main: number[];
  settle: number[];
}

/** 有问题、整家不导入的一家供应商（店主 2026-12-11「导入之后识别有问题的项需要提醒」，ES32）：rows 是这一家在表里的几行，reasons 是问题 */
export interface SupplierProfileImportBadSupplier {
  /** 全称（主档那一行的；只有结算资料行的取那一行的；对不上的可能是空的） */
  name: string;
  rows: string;
  reasons: string[];
}

/** 预览里要跳过的行：不挡整份的问题所在的行，按表分开、去重、升序 */
export function importSkipOf(issues: SupplierProfileImportIssue[]): SupplierProfileImportSkip {
  const rows = (sheet: SupplierProfileImportIssue['sheet']) => [...new Set(issues.filter((i) => !i.wholeFile && i.sheet === sheet).map((i) => i.row))].sort((a, b) => a - b);
  return { main: rows('供应商主档'), settle: rows('结算资料') };
}

export interface SupplierProfileImportPreview {
  fileName: string;
  fileSha256: string;
  /** 主档、结算资料各有几行（只算填了供应商全称的） */
  mainCount: number;
  settleCount: number;
  /** 会新建几家（有问题的行不算）；档案里对上几家（其中资料不一样、要选的在 existing 里） */
  createCount: number;
  existingCount: number;
  /**
   * 有问题的地方；sheet 是哪张表。店主 2026-12-11（ES32）：有问题的行可以跳过、其余照写（写入时带上 skip，要与锁里重新算出来的一样）；
   * wholeFile 的（表头缺列、结算资料没有应付权限）挡住整份，跳过也写不了
   */
  issues: SupplierProfileImportIssue[];
  /** 有问题、整家不导入的几家（同一家有一行有问题，整家都不写；挡住整份的不在这里） */
  badSuppliers: SupplierProfileImportBadSupplier[];
  /** 不挡写入的提醒（表头多出来没读的列、写了启用但要负责人准入……） */
  notices: string[];
  lines: SupplierProfileImportLine[];
  settleLines: SupplierProfileImportSettleLine[];
  /** 档案里已有、资料不一样的：每一家都要选更新还是不更新 */
  existing: SupplierProfileImportExisting[];
  duplicateOf: { id: number; createdAt: string; createdByName: string } | null;
}

/** 导入记录（erp_imports.result 里留的这一份） */
export interface SupplierProfileImportResult {
  id: number;
  fileName: string;
  /** 新建的：编码与全称 */
  created: { row: number; code: string; name: string }[];
  /** 按表更新了的已有供应商：改了哪几项 */
  updated: { code: string; name: string; fields: string[] }[];
  /** 没动的已有供应商（资料一样，或选了不更新） */
  skipped: { row: number; code: string; name: string; reason: string }[];
  /** 结算资料写进了哪几家；bank：改了收款账户（待另一人复核，店主导入的算复核过） */
  settled: { row: number; code: string; name: string; bank: boolean }[];
  /** 登记了营业执照的（新建的、选了更新的） */
  licensed: { row: number; code: string; name: string }[];
  /** 有问题、跳过没写的行（店主 2026-12-11，ES32；以前的导入记录没有这一项） */
  rejected: { sheet: SupplierProfileImportIssue['sheet']; row: number; name: string; reason: string }[];
  createdByName: string;
  createdAt: string;
}
