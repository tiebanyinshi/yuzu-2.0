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

/** 信用代码：去掉空格、转大写 */
export const normalizeCreditCode = (text: string) => text.replace(/\s+/g, '').toUpperCase();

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
   * 新建：一律先「待审核」（准入要没过期的营业执照，导入带不了；负责人在档案里看过证照再准入），表里写「停用」的建成停用；
   * 跳过：已有的那家（不覆盖）
   */
  outcome: { kind: 'create'; status: 'pending' | 'inactive' } | { kind: 'skip'; existingCode: string; existingName: string; reason: string };
  /** 结算资料里有没有这一家的一行 */
  settlement: boolean;
}

/** 预览里结算资料的一行 */
export interface SupplierProfileImportSettleLine {
  row: number;
  name: string;
  /** 对上的供应商：这份表里新建的（编码可能还没有）或已有的 */
  target: { kind: 'new'; mainRow: number } | { kind: 'existing'; code: string; name: string };
  payTerms: PayTerms | '';
  paymentDays: number | null;
  currency: string;
  /** 带了收款账户（写入后待另一人复核；店主导入的直接算复核过） */
  bank: boolean;
}

export interface SupplierProfileImportPreview {
  fileName: string;
  fileSha256: string;
  /** 主档、结算资料各有几行（只算填了供应商全称的） */
  mainCount: number;
  settleCount: number;
  /** 会新建几家、跳过几家（已有的不覆盖） */
  createCount: number;
  skipCount: number;
  /** 有问题的行：有任何一行有问题整份不能写入；sheet 是哪张表 */
  issues: { sheet: '供应商主档' | '结算资料'; row: number; message: string }[];
  /** 不挡写入的提醒（表头多出来没读的列、写了启用但要负责人准入……） */
  notices: string[];
  lines: SupplierProfileImportLine[];
  settleLines: SupplierProfileImportSettleLine[];
  duplicateOf: { id: number; createdAt: string; createdByName: string } | null;
}

/** 导入记录（erp_imports.result 里留的这一份） */
export interface SupplierProfileImportResult {
  id: number;
  fileName: string;
  /** 新建的：编码与全称 */
  created: { row: number; code: string; name: string }[];
  /** 跳过的（已有的不覆盖） */
  skipped: { row: number; code: string; name: string; reason: string }[];
  /** 结算资料写进了哪几家；bank：改了收款账户（待另一人复核，店主导入的算复核过） */
  settled: { row: number; code: string; name: string; bank: boolean }[];
  createdByName: string;
  createdAt: string;
}
