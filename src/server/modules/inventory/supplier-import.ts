// 供应商按模版导入（ERP 供应链模块优化需求 10，店主 2026-12-10《供应商入库信息表模版》，docs/ERP_SUPPLY_1209.md 第 7 节）：
// 下载模板 → 新增供应商的同事填「供应商主档」、应付岗填「结算资料」（可以同一个文件，也可以以后单独交）→ 预览 → 写入。
//
//   · 主档：已有的（统一社会信用代码、编码或全称对上）、资料又与档案不一样的，预览里逐家问更新（覆盖）还是不更新（追加），
//     每一家都要选了才能写入（店主 2026-12-10「已有的不能跳过，需要提示和选择是否更新」「也需要支持覆盖和追加」）；更新时表里空着的
//     格子不改原来的（ES20），准入不动。新的一律「待审核」——准入要没过期的营业执照，导入带不了，
//     由新增的人在档案里补登证照、负责人看过再准入（2026-12-10 追加需求：资料由新增的人填，负责人只管理与审批）；
//     写「停用」的建成停用；编码空着的写入时按 S + 流水号编（ES14）。
//   · 结算资料：对上这份表里新建的或档案里已有的供应商，写结算方式、账期、币种、可开票类型、结算备注（已有的同样要选了更新才写）；
//     收款账户照「收款账户」的规矩（CW28）：记成导入的人改的、要另一人复核才进批量付款（店主导入的算复核过）。只有应付岗能交。
//   · 有问题的供应商（店主 2026-12-11，ES32「只导入没有错误项」「只导入没问题的供应商或取消导入」）：默认整份不写；预览里同意跳过的，
//     写入时带上 skip（有问题的那几行），锁里重新算出来有问题的行要与它一模一样才写其余的（预览以后多了、少了都请重新预览）。
//     按「家」算：同一家供应商的主档行、结算资料行（以及与它重复的行）里有一行有问题，整家都不写（新的不建、已有的不更新），
//     其余几行记一条「整家不导入」；跳过的行记在导入记录的 rejected 里。表头缺列、结算资料没有应付权限挡住整份（wholeFile）。
//   · 同一个文件只写入一次；写入带操作编号，结果待确认照 AGENTS.md。
// 锁（docs/LOCKING.md）：操作编号的咨询锁 → 同一个文件的咨询锁 → 选了更新的已有供应商的行（按编号升序 FOR NO KEY UPDATE）→
// 供应商表 SHARE ROW EXCLUSIVE（与旧的供应商导入同一把，挡住这期间别人新建、改供应商：自动编号不撞、查重在锁里）→
// 锁里重新算一遍、核对每一家的版本 → 新建、更新 → 导入记录 → 审计。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can } from '@shared/permissions';
import {
  CREDIT_CODE_REQUIRED,
  creditCodeProblem,
  importSkipOf,
  isHttpUrl,
  joinList,
  normalizeCreditCode,
  PAY_TERMS_LABELS,
  PAY_TERMS_SETTLEMENT,
  PERSON_NO_CREDIT_CODE,
  readImportEmail,
  stripInvisible,
  SUPPLIER_AUTO_CODE_PREFIX,
  SUPPLIER_ENTITY_LABELS,
  SUPPLIER_IMPORT_MAX_ROWS,
  SUPPLIER_PROFILE_LIMITS,
  SUPPLIER_TEMPLATE_MAIN_COLUMNS,
  SUPPLIER_TEMPLATE_MAIN_REQUIRED,
  SUPPLIER_TEMPLATE_SETTLE_COLUMNS,
  SUPPLIER_TEMPLATE_STATUSES,
  SUPPLY_MODE_LABELS,
  type PayTerms,
  type SupplierEntityType,
  type SupplierProfileImportBadSupplier,
  type SupplierProfileImportChange,
  type SupplierProfileImportChoice,
  type SupplierProfileImportExisting,
  type SupplierProfileImportIssue,
  type SupplierProfileImportLine,
  type SupplierProfileImportPreview,
  type SupplierProfileImportResult,
  type SupplierProfileImportSettleLine,
  type SupplyMode,
} from '@shared/supplier-profile';
import type { Db } from '../../db';
import { guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { attachment } from '../../lib/csv';
import type { Actor, Deps } from '../../lib/context';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { readSheet, type Sheet } from '../../lib/sheet-read';
import { parse } from '../../lib/validate';
import { buildWorkbook, type WbSheet } from '../../lib/xlsx';
import { todayIn } from '../../lib/dates';
import { normalizeDate } from '@shared/opening-import';
import { erpOpAbandoned } from '../erp-ops';
import { setTxTimeouts } from './common';

/** 导入记录的种类：与旧的供应商导入（/payables/import）同一种，导入记录里一起列；这一种带结果（result） */
const KIND = 'suppliers';
const MAIN = '供应商主档';
const SETTLE = '结算资料';
const NOTE_MAX = 200;

const FileFields = z.object({
  fileName: z.string().trim().min(1, '缺少文件名').max(200, '文件名太长'),
  csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  encoding: z.string().max(16).default(''),
});
const oneFile = (f: { csv?: string; xlsxBase64?: string }) => !!f.csv !== !!f.xlsxBase64;
const FileInput = FileFields.refine(oneFile, { message: '请选择一个 CSV 或 Excel 文件', path: ['csv'] });
const Choice = z.object({ supplierId: z.number().int().positive(), version: z.string().min(1).max(20), update: z.boolean() });
const Rows = z.array(z.number().int().positive()).max(SUPPLIER_IMPORT_MAX_ROWS, '跳过的行太多，请分批导入');
const ApplyInput = FileFields.extend({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 档案里已有、资料不一样的每一家：更新（覆盖）还是不更新（追加） */
  choices: z
    .array(Choice)
    .max(SUPPLIER_IMPORT_MAX_ROWS * 2, '选择太多，请分批导入')
    .default([]),
  /** 同意跳过的有问题的行（预览里的那几行）；不带就是有问题整份不写 */
  skip: z.object({ main: Rows, settle: Rows }).optional(),
}).refine(oneFile, { message: '请选择一个 CSV 或 Excel 文件', path: ['csv'] });
type FileData = z.output<typeof FileInput>;

// ───────────────────────── 读表 ─────────────────────────

/** 表头写法放宽：去空格、半角括号当全角、去掉标必填的星号 */
const headName = (h: string) =>
  stripInvisible(h)
    .replace(/\s+/g, '')
    .replace(/\(/g, '（')
    .replace(/\)/g, '）')
    .replace(/^\*+|\*+$/g, '');
const isMainHeader = (cells: string[]) => {
  const h = cells.map(headName);
  return h.includes('供应商全称') && h.includes('主体类型');
};
const isSettleHeader = (cells: string[]) => {
  const h = cells.map(headName);
  return h.includes('供应商全称') && (h.includes('结算方式') || h.includes('银行账号'));
};

/** 说明里提到、模版表头没有的几列：有就记进备注（ES16） */
const MAIN_EXTRA = ['供应商简称', '境外注册号', '供应商角色'] as const;

/** 店主 2026-12-10 同意在模板最后加的两列：填了号码就直接登记营业执照（与档案里「补登 / 换证」同一张表），批量准入不用再补登 */
const LICENSE_NO = '营业执照号码';
const LICENSE_UNTIL = '营业执照有效期至';
const LICENSE_NO_MAX = 64;
const LONG_TERM = ['长期', '长期有效', '永久', '无固定期限'];
const isLicenseUntil = (header: string[]) => header.filter((h) => headName(h) === LICENSE_UNTIL);

/** 有效期至：2028-12-31、2028/12/31、2028.12.31、2028年12月31日；空着或写「长期」是长期（null）；看不懂的是 undefined */
function licenseUntil(text: string): string | null | undefined {
  const t = text.replace(/\s+/g, '');
  if (t === '' || LONG_TERM.includes(t)) return null;
  return normalizeDate(t.replace(/[年月]/g, '-').replace(/日$/, '')) ?? undefined;
}

interface License {
  no: string;
  validUntil: string | null;
}
const licenseText = (l: License | null) => (l ? `${l.no}，有效期至 ${l.validUntil ?? '长期'}` : '（没有）');

interface Book {
  sha256: string;
  main: Sheet | null;
  settle: Sheet | null;
}

/** 两张表：Excel 按工作表名读（没有这个名字的按表头找）；CSV 只有一张，按表头认是主档还是结算资料 */
function readBook(f: { csv?: string; xlsxBase64?: string }): Book {
  if (f.csv !== undefined) {
    const sheet = readSheet(f, { findHeader: (c) => isMainHeader(c) || isSettleHeader(c), dateColumnsFor: isLicenseUntil });
    const main = isMainHeader(sheet.header);
    if (!main && !isSettleHeader(sheet.header)) throw unprocessable('IMPORT_COLUMNS', '认不出表头：第一行要有「供应商全称」「主体类型」（主档）或「供应商全称」「结算方式」（结算资料）');
    return { sha256: sheet.sha256, main: main ? sheet : null, settle: main ? null : sheet };
  }
  let names: string[] = [];
  // 一张表整张空着（只交结算资料、或只交主档）当没交
  const tryRead = (opts: Parameters<typeof readSheet>[1]) => {
    try {
      return readSheet(f, opts);
    } catch (error) {
      if (error instanceof AppError && error.code === 'IMPORT_EMPTY') return null;
      throw error;
    }
  };
  const first = tryRead({ sheetName: MAIN, findHeader: isMainHeader, anySheet: true, dateColumnsFor: isLicenseUntil, onWorkbook: (book) => (names = book.sheets.map((s) => s.name.trim())) });
  if (names.includes(MAIN) && first && !isMainHeader(first.header)) throw unprocessable('IMPORT_COLUMNS', `「${MAIN}」认不出表头：第 1 行要有「供应商全称」「主体类型」（照模板，不要改列名）`);
  const named = names.includes(SETTLE) ? tryRead({ sheetName: SETTLE, findHeader: isSettleHeader }) : null;
  if (named && !isSettleHeader(named.header)) throw unprocessable('IMPORT_COLUMNS', `「${SETTLE}」认不出表头：第 1 行要有「供应商全称」「结算方式」（照模板，不要改列名）`);
  const main = first && isMainHeader(first.header) ? first : null;
  // 没有「结算资料」这个名字的表、但读到的那张是结算资料（只交结算资料、表名改了）
  const settle = named ?? (first && !main && isSettleHeader(first.header) ? first : null);
  const any = main ?? settle;
  if (!any) {
    if (!first) throw unprocessable('IMPORT_EMPTY', '文件是空的');
    throw unprocessable('IMPORT_COLUMNS', `认不出表头：要有「${MAIN}」或「${SETTLE}」工作表（照模板，第 1 行是表头）`);
  }
  return { sha256: any.sha256, main, settle };
}

/** 按列名取值的工具；不认识的列名记进提醒 */
function columns(sheet: Sheet, known: readonly string[], sheetName: string, notices: string[]) {
  const names = sheet.header.map(headName);
  const at = new Map<string, number>();
  names.forEach((n, i) => {
    if (n && !at.has(n)) at.set(n, i);
  });
  const unknown = names.filter((n) => n && !known.includes(n));
  if (unknown.length) notices.push(`「${sheetName}」的 ${unknown.map((n) => `「${n}」`).join('')} 不是模板里的列，没有读`);
  return {
    has: (name: string) => at.has(name),
    get: (r: Sheet['rows'][number], name: string) => {
      const i = at.get(name);
      // 每一格都先去掉看不见的字符（店主 2026-12-11：从网页复制的全称夹着零宽空格，对不上档案里同名的那家）
      return i === undefined ? '' : stripInvisible(r.cells[i] ?? '').trim();
    },
    link: (r: Sheet['rows'][number], name: string) => {
      const i = at.get(name);
      return i === undefined ? null : (r.links[i] ?? null);
    },
  };
}

const fromLabel = <T extends string>(labels: Record<T, string>, text: string): T | undefined => (Object.keys(labels) as T[]).find((k) => labels[k] === text);
const CURRENCY_WORDS: Record<string, string> = { 人民币: 'CNY', RMB: 'CNY', 美元: 'USD', 港币: 'HKD', 港元: 'HKD', 澳门元: 'MOP', 欧元: 'EUR', 日元: 'JPY', 英镑: 'GBP', 新台币: 'TWD' };
const tooLong = (label: string, max: number) => `${label}最多 ${max} 个字`;
/** 提醒里引用表里写的字：太长的截一段 */
const clip = (text: string, max = 30) => (text.length > max ? `${text.slice(0, max)}…` : text);

// ───────────────────────── 算一遍（预览与写入共用；写入在锁里再算） ─────────────────────────

/** 档案里的一家：比对用的各项与版本（行的 xmin，改了任何一项都会变，与复核收款账户的 rowVersion 同一种） */
interface Existing {
  id: number;
  code: string;
  name: string;
  contact: string;
  phone: string;
  note: string;
  active: boolean;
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
  paymentDays: number | null;
  currency: string;
  invoiceTypes: string;
  settlementNote: string;
  bankPayee: string;
  bankName: string;
  bankAccount: string;
  version: string;
}

interface Bank {
  payee: string;
  bankName: string;
  account: string;
}

interface Settle {
  row: number;
  name: string;
  payTerms: PayTerms | '';
  paymentDays: number | null;
  /** 空着的为空：新建的按 CNY，已有的不改 */
  currency: string;
  invoiceTypes: string;
  settlementNote: string;
  bank: Bank | null;
}

interface Create {
  row: number;
  name: string;
  code: string;
  contact: string;
  phone: string;
  note: string;
  active: boolean;
  entityType: SupplierEntityType;
  creditCode: string;
  categories: string;
  stores: string;
  supplyMode: SupplyMode | '';
  mainGoods: string;
  email: string;
  address: string;
  buyer: string;
  attachmentUrl: string;
  /** 表里填了营业执照号码的：新建时一起登记 */
  license: License | null;
  settle: Settle | null;
}

/** 主档、结算资料能改已有供应商的哪几项（键与 Existing 一样；表里空着的不改原来的，ES20） */
const MAIN_FIELDS = [
  'name',
  'entityType',
  'creditCode',
  'categories',
  'contact',
  'phone',
  'stores',
  'supplyMode',
  'mainGoods',
  'email',
  'address',
  'buyer',
  'attachmentUrl',
  'active',
  'note',
] as const;
const SETTLE_FIELDS = ['payTerms', 'paymentDays', 'currency', 'invoiceTypes', 'settlementNote'] as const;
type MainField = (typeof MAIN_FIELDS)[number];
type SettleField = (typeof SETTLE_FIELDS)[number];
type Patch<K extends keyof Existing> = Partial<Pick<Existing, K>>;

const FIELD_LABELS: Record<MainField | SettleField, string> = {
  name: '供应商全称',
  entityType: '主体类型',
  creditCode: '统一社会信用代码',
  categories: '供货品类',
  contact: '联系人',
  phone: '联系电话',
  stores: '适用门店',
  supplyMode: '供货方式',
  mainGoods: '主供商品或服务',
  email: '联系邮箱',
  address: '所在地及地址',
  buyer: '我方采购负责人',
  attachmentUrl: '资质附件链接',
  active: '状态',
  note: '备注',
  payTerms: '结算方式',
  paymentDays: '账期（天）',
  currency: '结算币种',
  invoiceTypes: '可开票类型',
  settlementNote: '结算备注',
};
/** 写库用的列名（库连接只把读出来的列转成驼峰，写的时候照列名） */
const COLUMN: Record<MainField | SettleField, string> = {
  name: 'name',
  entityType: 'entity_type',
  creditCode: 'credit_code',
  categories: 'categories',
  contact: 'contact',
  phone: 'phone',
  stores: 'stores',
  supplyMode: 'supply_mode',
  mainGoods: 'main_goods',
  email: 'email',
  address: 'address',
  buyer: 'buyer',
  attachmentUrl: 'attachment_url',
  active: 'active',
  note: 'note',
  payTerms: 'pay_terms',
  paymentDays: 'payment_days',
  currency: 'currency',
  invoiceTypes: 'invoice_types',
  settlementNote: 'settlement_note',
};

function shown(field: MainField | SettleField, value: unknown): string {
  if (value === '' || value === null || value === undefined) return '（空）';
  if (field === 'active') return value ? '启用' : '停用';
  if (field === 'entityType') return SUPPLIER_ENTITY_LABELS[value as SupplierEntityType];
  if (field === 'supplyMode') return SUPPLY_MODE_LABELS[value as SupplyMode];
  if (field === 'payTerms') return PAY_TERMS_LABELS[value as PayTerms];
  // 档案里原来夹着看不见的字符的（以前从网页复制进来的）：改前改后看着一样，写明白
  if (typeof value === 'string' && stripInvisible(value) !== value) return `${stripInvisible(value)}（夹着看不见的字符）`;
  return String(value);
}

/** 表里填了、与档案不一样的几项（空着的不改原来的） */
function diff<K extends MainField | SettleField>(ex: Existing, fields: readonly K[], wanted: Patch<K>): Patch<K> {
  const out: Patch<K> = {};
  for (const k of fields) {
    const v = wanted[k];
    if (v === '' || v === null || v === undefined) continue;
    if (ex[k] !== v) out[k] = v;
  }
  return out;
}

const tail = (account: string) => (account ? `尾号 ${account.slice(-4)}` : '（空）');
const bankText = (payee: string, bankName: string, account: string) => (account ? `${payee}，${bankName}，${tail(account)}` : '（空）');

/** 表里对上的一家已有供应商：主档、结算资料各要改什么 */
interface Touch {
  existing: Existing;
  matchedBy: string;
  mainRow: number | null;
  settleRow: number | null;
  main: Patch<MainField>;
  settle: Patch<SettleField>;
  bank: Bank | null;
  /** 表里的营业执照档案里还没有（号码、有效期都一样的才算有）：选了更新就登记；now 是档案里最近登记的一张 */
  license: { add: License; now: License | null } | null;
}

const hasChanges = (t: Touch) => Object.keys(t.main).length > 0 || Object.keys(t.settle).length > 0 || t.bank !== null || t.license !== null;

function changesOf(t: Touch): SupplierProfileImportChange[] {
  const ex = t.existing;
  const out: SupplierProfileImportChange[] = [];
  for (const k of MAIN_FIELDS) if (k in t.main) out.push({ label: FIELD_LABELS[k], before: shown(k, ex[k]), after: shown(k, t.main[k]) });
  for (const k of SETTLE_FIELDS) if (k in t.settle) out.push({ label: FIELD_LABELS[k], before: shown(k, ex[k]), after: shown(k, t.settle[k]) });
  if (t.bank) out.push({ label: '收款账户', before: bankText(ex.bankPayee, ex.bankName, ex.bankAccount), after: bankText(t.bank.payee, t.bank.bankName, t.bank.account) });
  if (t.license) out.push({ label: '营业执照', before: licenseText(t.license.now), after: `${licenseText(t.license.add)}（另登记一张，原来的不撤）` });
  return out;
}

interface Plan {
  book: Book;
  mainCount: number;
  settleCount: number;
  issues: SupplierProfileImportIssue[];
  notices: string[];
  lines: SupplierProfileImportLine[];
  settleLines: SupplierProfileImportSettleLine[];
  creates: Create[];
  /** 档案里对上的已有供应商（资料一样的 hasChanges 为 false） */
  touched: Touch[];
  /** 有问题、整家不导入的供应商 */
  badSuppliers: SupplierProfileImportBadSupplier[];
}

async function plan(db: Db, f: FileData, actor: Actor, today: string): Promise<Plan> {
  const book = readBook(f);
  const issues: Plan['issues'] = [];
  const notices: string[] = [];
  /** 挡住整份的（表头、权限）：跳过有问题的行也写不了 */
  const wholeFile = (sheet: SupplierProfileImportIssue['sheet'], row: number, message: string) => issues.push({ sheet, row, message, wholeFile: true });
  const existing = await db<Existing[]>`
    SELECT id, code, name, contact, phone, note, active, entity_type, credit_code, categories, stores, supply_mode, main_goods, email, address, buyer,
           attachment_url, pay_terms, payment_days, currency, invoice_types, settlement_note, bank_payee, bank_name, bank_account, xmin::text AS version
    FROM suppliers ORDER BY id`;
  const byCode = new Map(existing.map((s) => [s.code, s]));
  const byCredit = new Map(existing.filter((s) => s.creditCode !== '').map((s) => [s.creditCode, s]));
  const byName = new Map<string, Existing>();
  // 档案里的全称也按去掉看不见的字符认（以前夹着零宽空格存进来的，表里干净的全称照样对得上；按表更新时全称算一项改动，存成干净的）
  for (const s of existing) if (!byName.has(stripInvisible(s.name))) byName.set(stripInvisible(s.name), s);
  // 档案里登记着（没撤下）的营业执照，按登记先后
  const licensesOf = new Map<number, License[]>();
  const licenseRows = await db<{ supplierId: number; licenseNo: string; validUntil: string | null }[]>`
    SELECT supplier_id, license_no, valid_until::text AS valid_until FROM supplier_licenses WHERE kind = 'business' AND removed_at IS NULL ORDER BY id`;
  for (const l of licenseRows) {
    const id = Number(l.supplierId);
    licensesOf.set(id, [...(licensesOf.get(id) ?? []), { no: l.licenseNo, validUntil: l.validUntil }]);
  }
  const touched = new Map<number, Touch>();
  /** 同一家供应商的几行连在一起（ES32 整家不导入）：[这一行, 同一家的另一行或档案里那一家] */
  const sameSupplier: [string, string][] = [];

  // ── 主档 ──
  const creates: Create[] = [];
  const lines: SupplierProfileImportLine[] = [];
  const startedPending: number[] = [];
  const expiredLicense: number[] = [];
  const badEmail: string[] = [];
  const severalEmail: number[] = [];
  let mainCount = 0;
  if (book.main) {
    const sheet = book.main;
    const bad = (row: number, message: string) => issues.push({ sheet: MAIN, row, message, wholeFile: false });
    const col = columns(sheet, [...SUPPLIER_TEMPLATE_MAIN_COLUMNS, ...MAIN_EXTRA], MAIN, notices);
    const missing = [...SUPPLIER_TEMPLATE_MAIN_REQUIRED, '统一社会信用代码'].filter((c) => !col.has(c));
    if (missing.length) wholeFile(MAIN, sheet.headerRow, `表头缺少：${missing.join('、')}（照模板的表头，不要改列名）`);
    const rows = sheet.rows.filter((r) => r.cells.some((c) => c.trim() !== ''));
    if (rows.length > SUPPLIER_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一份最多 ${SUPPLIER_IMPORT_MAX_ROWS} 家，请分批导入`);
    const seenCredit = new Map<string, number>();
    const seenCode = new Map<string, number>();
    const seenName = new Map<string, number>();
    /** 档案里的一家第一次在第几行对上（那一行有问题也算：后面再对上它的是重复） */
    const matchedRow = new Map<number, number>();
    for (const r of rows) {
      const g = (name: string) => col.get(r, name);
      const name = g('供应商全称');
      if (!name) {
        bad(r.row, '没写供应商全称（只读填了全称的行；不要的行整行删掉）');
        continue;
      }
      mainCount += 1;
      const problems: string[] = [];
      if (name.length > 40) problems.push(tooLong('供应商全称', 40));
      const entityText = g('主体类型');
      const entityType = fromLabel(SUPPLIER_ENTITY_LABELS, entityText);
      if (!entityText) problems.push('没选主体类型');
      else if (!entityType) problems.push(`主体类型「${entityText}」不在下拉里（境内企业、个体工商户、境外企业、个人、其他）`);
      const creditCode = normalizeCreditCode(g('统一社会信用代码'));
      const creditProblem = creditCodeProblem(creditCode);
      if (entityType === 'person' && creditCode) problems.push(PERSON_NO_CREDIT_CODE);
      // 带上读到的代码：多一位、少一位的照着找（看不见的字符、全角已经去掉、换掉了）
      else if (creditProblem) problems.push(`${creditProblem}：${creditCode}`);
      else if (entityType && CREDIT_CODE_REQUIRED.includes(entityType) && !creditCode) problems.push(`${SUPPLIER_ENTITY_LABELS[entityType]}要填统一社会信用代码`);
      const categories = joinList(g('供货品类'));
      if (!categories) problems.push('没写供货品类');
      else if (categories.length > SUPPLIER_PROFILE_LIMITS.categories) problems.push(tooLong('供货品类', SUPPLIER_PROFILE_LIMITS.categories));
      const contact = g('联系人');
      if (!contact) problems.push('没写联系人');
      else if (contact.length > 40) problems.push(tooLong('联系人', 40));
      const phone = g('联系电话');
      if (!phone) problems.push('没写联系电话');
      else if (phone.length > 32) problems.push(tooLong('联系电话', 32));
      const stores = joinList(g('适用门店'));
      if (!stores) problems.push('没写适用门店');
      else if (stores.length > SUPPLIER_PROFILE_LIMITS.stores) problems.push(tooLong('适用门店', SUPPLIER_PROFILE_LIMITS.stores));
      const modeText = g('供货方式');
      const supplyMode = modeText ? fromLabel(SUPPLY_MODE_LABELS, modeText) : '';
      if (supplyMode === undefined) problems.push(`供货方式「${modeText}」不在下拉里（现货、定制、现货及定制、服务、其他）`);
      const mainGoods = g('主供商品或服务');
      if (mainGoods.length > SUPPLIER_PROFILE_LIMITS.mainGoods) problems.push(tooLong('主供商品或服务', SUPPLIER_PROFILE_LIMITS.mainGoods));
      // 邮箱选填（店主 2026-12-11）：写「无」的当没填；认不出的这一项不导入、预览里提醒，不拦整份
      const emailText = g('联系邮箱');
      const { email, note: emailNote } = readImportEmail(emailText);
      if (emailNote === 'bad') badEmail.push(`第 ${r.row} 行「${clip(emailText)}」`);
      else if (emailNote === 'several') severalEmail.push(r.row);
      const address = g('所在地及地址');
      if (address.length > SUPPLIER_PROFILE_LIMITS.address) problems.push(tooLong('所在地及地址', SUPPLIER_PROFILE_LIMITS.address));
      const buyer = g('我方采购负责人');
      if (buyer.length > SUPPLIER_PROFILE_LIMITS.buyer) problems.push(tooLong('我方采购负责人', SUPPLIER_PROFILE_LIMITS.buyer));
      // 单元格写的是「营业执照」之类、链接挂在超链接上的，用超链接的地址
      const urlText = g('资质附件链接');
      const urlLink = col.link(r, '资质附件链接');
      const attachmentUrl = urlText && !isHttpUrl(urlText) && urlLink && isHttpUrl(urlLink) ? urlLink : urlText;
      if (attachmentUrl && !isHttpUrl(attachmentUrl)) problems.push('资质附件链接要以 http:// 或 https:// 开头');
      else if (attachmentUrl.length > SUPPLIER_PROFILE_LIMITS.attachmentUrl) problems.push(tooLong('资质附件链接', SUPPLIER_PROFILE_LIMITS.attachmentUrl));
      const status = g('供应商状态');
      if (status && !(SUPPLIER_TEMPLATE_STATUSES as readonly string[]).includes(status)) problems.push(`供应商状态「${status}」不在下拉里（待审核、启用、停用）`);
      const code = g('供应商编码');
      if (code.length > 16) problems.push(tooLong('供应商编码', 16));
      const licenseNo = g(LICENSE_NO);
      const untilText = g(LICENSE_UNTIL);
      let license: License | null = null;
      if (licenseNo) {
        const validUntil = licenseUntil(untilText);
        if (licenseNo.length > LICENSE_NO_MAX) problems.push(tooLong(LICENSE_NO, LICENSE_NO_MAX));
        else if (validUntil === undefined) problems.push(`营业执照有效期至「${untilText}」看不懂：写成 2028-12-31 这样的日期，长期的写「长期」或空着`);
        else {
          license = { no: licenseNo, validUntil };
          if (validUntil !== null && validUntil < today) expiredLicense.push(r.row);
        }
      } else if (untilText) problems.push('写了营业执照有效期，没写营业执照号码');
      const extras = MAIN_EXTRA.map((c) => [c, g(c)] as const).filter(([c, v]) => v !== '' && !(c === '供应商简称' && v === name));
      const note = [g('备注'), ...extras.map(([c, v]) => `${c.replace('供应商', '')}：${v}`)].filter(Boolean).join('；');
      if (note.length > NOTE_MAX) problems.push(`备注${extras.length ? '（连同简称、境外注册号、角色）' : ''}最多 ${NOTE_MAX} 个字`);

      // 同一份表里重复
      const dupOf = (map: Map<string, number>, key: string, label: string) => {
        if (!key) return;
        const first = map.get(key);
        if (first !== undefined) {
          problems.push(`${label}与第 ${first} 行重复`);
          sameSupplier.push([`${MAIN}:${r.row}`, `${MAIN}:${first}`]);
        } else map.set(key, r.row);
      };
      dupOf(seenName, name, '供应商全称');
      dupOf(seenCredit, creditCode, '统一社会信用代码');
      dupOf(seenCode, code, '供应商编码');

      // 与档案里已有的比对：同一个主体只建一家；对上的在预览里问要不要按表更新（店主 2026-12-10）
      const credit = creditCode ? byCredit.get(creditCode) : undefined;
      const coded = code ? byCode.get(code) : undefined;
      const named = byName.get(name);
      let match: { existing: Existing; matchedBy: string } | null = null;
      if (credit) {
        if (coded && coded.id !== credit.id) problems.push(`编码 ${code} 是「${coded.name}」的，统一社会信用代码却是 ${credit.code}「${credit.name}」的，对不上`);
        else match = { existing: credit, matchedBy: '统一社会信用代码' };
      } else if (coded) {
        if (stripInvisible(coded.name) !== name) problems.push(`编码 ${code} 已经是「${coded.name}」的了，全称对不上（新的供应商编码请空着；改名请填统一社会信用代码对上）`);
        else if (coded.creditCode && creditCode) problems.push(`编码 ${code} 的「${coded.name}」登记的统一社会信用代码是 ${coded.creditCode}，与表里的不一样`);
        else match = { existing: coded, matchedBy: '编码' };
      } else if (named) {
        if (named.creditCode && creditCode) problems.push(`全称「${name}」已经有一家（编码 ${named.code}），统一社会信用代码不一样：同名的两家请在全称里区分`);
        else match = { existing: named, matchedBy: '全称' };
      }

      const base = { row: r.row, name, code, entityType: entityType ?? ('' as const), creditCode, contact, phone, license: license !== null, settlement: false };
      if (match) {
        const ex = match.existing;
        sameSupplier.push([`${MAIN}:${r.row}`, `old:${ex.id}`]);
        const prior = touched.get(ex.id);
        const firstRow = matchedRow.get(ex.id);
        if (firstRow !== undefined) problems.push(`与第 ${firstRow} 行对上的是档案里同一家（${ex.code}「${ex.name}」）`);
        else matchedRow.set(ex.id, r.row);
        const main = diff(ex, MAIN_FIELDS, {
          name,
          entityType: entityType ?? '',
          creditCode,
          categories,
          contact,
          phone,
          stores,
          supplyMode: supplyMode ?? '',
          mainGoods,
          email,
          address,
          buyer,
          attachmentUrl,
          // 写「停用」的停用、写「启用」的启用；「待审核」与空着的不改（准入只在档案里由负责人点）
          active: status === '停用' ? false : status === '启用' ? true : undefined,
          note,
        });
        if (main.name !== undefined) {
          const other = byName.get(main.name);
          if (other && other.id !== ex.id) problems.push(`全称改成「${main.name}」会与档案里的 ${other.code} 同名`);
        }
        if ((main.entityType ?? ex.entityType) === 'person' && (main.creditCode ?? ex.creditCode)) problems.push(`档案里 ${ex.code} 登记了统一社会信用代码，改成个人要先在档案里清掉`);
        const line = { ...base, outcome: { kind: 'existing' as const, supplierId: ex.id, existingCode: ex.code, existingName: ex.name, matchedBy: match.matchedBy, changed: false } };
        for (const message of problems) bad(r.row, message);
        // 有问题的这一行不改档案（跳过有问题的行写入时也不写）；同一家前面没问题的那一行照旧
        if (problems.length) {
          lines.push({ ...line, bad: true });
          continue;
        }
        const known = licensesOf.get(ex.id) ?? [];
        const addLicense = license && !known.some((l) => l.no === license.no && l.validUntil === license.validUntil) ? license : null;
        touched.set(ex.id, {
          existing: ex,
          matchedBy: match.matchedBy,
          mainRow: r.row,
          settleRow: prior?.settleRow ?? null,
          main,
          settle: prior?.settle ?? {},
          bank: prior?.bank ?? null,
          license: addLicense ? { add: addLicense, now: known.at(-1) ?? null } : null,
        });
        lines.push({ ...line, bad: false });
        continue;
      }
      for (const message of problems) bad(r.row, message);
      const ok = problems.length === 0 && !!entityType && supplyMode !== undefined;
      if (status === '启用' && ok) startedPending.push(r.row);
      lines.push({ ...base, outcome: { kind: 'create', status: status === '停用' ? 'inactive' : 'pending' }, bad: !ok });
      if (!ok) continue;
      creates.push({
        row: r.row,
        name,
        code,
        contact,
        phone,
        note,
        active: status !== '停用',
        entityType,
        creditCode,
        categories,
        stores,
        supplyMode,
        mainGoods,
        email,
        address,
        buyer,
        attachmentUrl,
        license,
        settle: null,
      });
    }
    if (startedPending.length) notices.push(`第 ${startedPending.join('、')} 行写了「启用」：新建的供应商先「待审核」，负责人看过营业执照再准入`);
    if (badEmail.length)
      notices.push(
        `联系邮箱认不出、这一项没有导入（邮箱选填，不影响别的写入；要记的改好表再导，或写入后在档案里补）：${badEmail.slice(0, 5).join('、')}${badEmail.length > 5 ? ` 等 ${badEmail.length} 行` : ''}`,
      );
    if (severalEmail.length) notices.push(`第 ${severalEmail.join('、')} 行的联系邮箱写了不止一个、或夹着别的字：只记第一个邮箱`);
    if (expiredLicense.length) notices.push(`第 ${expiredLicense.join('、')} 行的营业执照已经过期：照样登记，但负责人准入不了，要先换新证`);
  }

  // ── 结算资料 ──
  const settleLines: SupplierProfileImportSettleLine[] = [];
  let settleCount = 0;
  if (book.settle) {
    const sheet = book.settle;
    const bad = (row: number, message: string) => issues.push({ sheet: SETTLE, row, message, wholeFile: false });
    const col = columns(sheet, SUPPLIER_TEMPLATE_SETTLE_COLUMNS, SETTLE, notices);
    if (!col.has('供应商全称')) wholeFile(SETTLE, sheet.headerRow, '表头缺少：供应商全称（照模板的表头，不要改列名）');
    const rows = sheet.rows.filter((r) => r.cells.some((c) => c.trim() !== ''));
    if (rows.length > SUPPLIER_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一份最多 ${SUPPLIER_IMPORT_MAX_ROWS} 家，请分批导入`);
    if (rows.length && !can(actor, 'payable.manage')) {
      wholeFile(SETTLE, sheet.headerRow, '结算资料要应付岗（有「登记期初未付、付款、核销与供应商退款」权限的同事）导入：请把这张表的内容删掉再导，或交给应付岗');
    }
    // 主档里有问题的行不当对象：结算资料对上它的（按编码或全称）跟着跳过，免得落到档案里别的供应商上
    const good = lines.filter((l) => !l.bad);
    const newByName = new Map(good.filter((l) => l.outcome.kind === 'create').map((l) => [l.name, l]));
    const newByCode = new Map(good.filter((l) => l.outcome.kind === 'create' && l.code).map((l) => [l.code, l]));
    const seenTarget = new Map<string, number>();
    for (const r of rows) {
      const g = (name: string) => col.get(r, name);
      const name = g('供应商全称');
      const code = g('供应商编码');
      if (!name && !code) {
        bad(r.row, '没写供应商全称（只读填了全称的行；不要的行整行删掉）');
        continue;
      }
      settleCount += 1;
      const problems: string[] = [];
      // 对上供应商：先按编码，再按全称；这份主档里新建的优先，再是主档里对上的已有的、档案里的
      let target: SupplierProfileImportSettleLine['target'] | null = null;
      let targetExisting: Existing | null = null;
      let matchedBy = '';
      let targetCreate: SupplierProfileImportLine | null = null;
      const badMain = lines.find((l) => l.bad && ((code && (l.code === code || (l.outcome.kind === 'existing' && l.outcome.existingCode === code))) || (name && l.name === name)));
      const fromNew = (code && newByCode.get(code)) || (!code && name ? newByName.get(name) : undefined);
      const mainLine = good.find((l) => l.outcome.kind === 'existing' && ((code && (l.code === code || l.outcome.existingCode === code)) || (!code && l.name === name)));
      const old = code ? byCode.get(code) : name ? byName.get(name) : undefined;
      if (badMain) {
        // 对上的主档那一行有问题：整家不导入，这一行也不写（wholeSupplier 记一条「整家不导入」）
        sameSupplier.push([`${SETTLE}:${r.row}`, `${MAIN}:${badMain.row}`]);
        const o = badMain.outcome;
        target = o.kind === 'existing' ? { kind: 'existing', supplierId: o.supplierId, code: o.existingCode, name: o.existingName } : { kind: 'new', mainRow: badMain.row };
      } else if (fromNew) {
        sameSupplier.push([`${SETTLE}:${r.row}`, `${MAIN}:${fromNew.row}`]);
        if (name && fromNew.name !== name) problems.push(`编码 ${code} 在主档第 ${fromNew.row} 行是「${fromNew.name}」，全称对不上`);
        targetCreate = fromNew;
        target = { kind: 'new', mainRow: fromNew.row };
      } else if (mainLine?.outcome.kind === 'existing' || old) {
        const ex = mainLine?.outcome.kind === 'existing' ? touched.get(mainLine.outcome.supplierId)!.existing : old!;
        sameSupplier.push([`${SETTLE}:${r.row}`, `old:${ex.id}`]);
        if (code && name && stripInvisible(ex.name) !== name && mainLine?.name !== name) problems.push(`编码 ${code} 是「${ex.name}」的，全称对不上`);
        targetExisting = ex;
        matchedBy = mainLine ? touched.get(ex.id)!.matchedBy : code ? '编码' : '全称';
        target = { kind: 'existing', supplierId: ex.id, code: ex.code, name: ex.name };
      } else {
        problems.push(code ? `对不上供应商：主档里没有、档案里也没有编码 ${code}` : `对不上供应商：主档里没有、档案里也没有「${name}」（编码还没分配的，全称要与主档一字不差）`);
      }
      const key = targetCreate ? `new:${targetCreate.row}` : targetExisting ? `old:${targetExisting.id}` : null;
      if (key) {
        const first = seenTarget.get(key);
        if (first !== undefined) problems.push(`与第 ${first} 行是同一家供应商（一家只写一行）`);
        else seenTarget.set(key, r.row);
      }

      const termsText = g('结算方式');
      const payTerms = termsText ? fromLabel(PAY_TERMS_LABELS, termsText) : '';
      if (payTerms === undefined) problems.push(`结算方式「${termsText}」不在下拉里（预付、货到付款、月结、其他）`);
      const daysText = g('账期（天）');
      let paymentDays: number | null = null;
      if (daysText) {
        if (!/^\d{1,3}$/.test(daysText) || Number(daysText) > 365) problems.push('账期写 0–365 的整数天');
        else paymentDays = Number(daysText);
      }
      const currencyText = g('结算币种');
      const currency = currencyText ? (CURRENCY_WORDS[currencyText] ?? currencyText.toUpperCase()) : '';
      if (currency && !/^[A-Z]{3}$/.test(currency)) problems.push(`结算币种「${currencyText}」要写三位币种代码，如 CNY、USD`);
      const invoiceTypes = joinList(g('可开票类型'));
      if (invoiceTypes.length > SUPPLIER_PROFILE_LIMITS.invoiceTypes) problems.push(tooLong('可开票类型', SUPPLIER_PROFILE_LIMITS.invoiceTypes));
      const settlementNote = g('备注');
      if (settlementNote.length > SUPPLIER_PROFILE_LIMITS.settlementNote) problems.push(tooLong('备注', SUPPLIER_PROFILE_LIMITS.settlementNote));
      const payee = g('收款户名');
      const bankName = g('开户银行及支行');
      const accountText = g('银行账号');
      const account = accountText.replace(/[\s-]/g, '');
      let bank: Bank | null = null;
      if (payee || bankName || accountText) {
        if (!payee || !bankName || !accountText) problems.push('收款户名、开户银行及支行、银行账号三项要一起填（不付款建档的三项都空着）');
        else if (!/^[0-9]{8,32}$/.test(account)) problems.push('银行账号要 8–32 位数字（Excel 把长数字变成了科学计数法的，请把这一列设成文本重新填）');
        else if (payee.length > 60) problems.push(tooLong('收款户名', 60));
        else if (bankName.length > 60) problems.push(tooLong('开户银行及支行', 60));
        else bank = { payee, bankName, account };
      }

      for (const message of problems) bad(r.row, message);
      const shownName = targetCreate?.name ?? targetExisting?.name ?? name;
      if (target && payTerms !== undefined) settleLines.push({ row: r.row, name: shownName, target, payTerms, paymentDays, currency, bank: bank !== null, bad: problems.length > 0 });
      if (problems.length || payTerms === undefined) continue;
      const settle: Settle = { row: r.row, name, payTerms, paymentDays, currency, invoiceTypes, settlementNote, bank };
      if (targetCreate) {
        targetCreate.settlement = true;
        const c = creates.find((x) => x.row === targetCreate.row);
        if (c) c.settle = settle;
      } else if (targetExisting) {
        const ex = targetExisting;
        const prior = touched.get(ex.id);
        if (mainLine) mainLine.settlement = true;
        const sameBank = bank && bank.payee === ex.bankPayee && bank.bankName === ex.bankName && bank.account === ex.bankAccount;
        touched.set(ex.id, {
          existing: ex,
          matchedBy: prior?.matchedBy ?? matchedBy,
          mainRow: prior?.mainRow ?? null,
          settleRow: r.row,
          main: prior?.main ?? {},
          settle: diff(ex, SETTLE_FIELDS, { payTerms, paymentDays, currency, invoiceTypes, settlementNote }),
          bank: bank && !sameBank ? bank : null,
          license: prior?.license ?? null,
        });
      }
    }
    const banks = settleLines.filter((l) => l.bank).length;
    if (banks)
      notices.push(actor.role === 'owner' ? `${banks} 家带了收款账户：店主导入的直接算复核过` : `${banks} 家带了收款账户：写入后要另一位应付或店主在供应商的「收款账户」里复核，批量付款才用它`);
  }
  if (!book.main && !book.settle) throw unprocessable('IMPORT_EMPTY', '文件是空的');
  if (mainCount === 0 && settleCount === 0 && issues.length === 0) throw unprocessable('IMPORT_EMPTY', '表里没有填了供应商全称的行');
  const badSuppliers = wholeSupplier(sameSupplier, issues, lines, settleLines, creates, touched);

  const all = [...touched.values()];
  for (const l of lines) if (l.outcome.kind === 'existing' && !l.bad) l.outcome.changed = hasChanges(touched.get(l.outcome.supplierId)!);
  const changed = all.filter(hasChanges).length;
  if (all.length) {
    notices.push(
      `档案里已有 ${all.length} 家${changed ? `：${changed} 家的资料与表里不一样，请在下面逐家选更新还是不更新` : ''}${all.length - changed ? `${changed ? '；' : '：'}${all.length - changed} 家与档案一样，不用动` : ''}。更新时表里空着的格子不改原来的`,
    );
  }
  return { book, mainCount, settleCount, issues, notices, lines, settleLines, creates, touched: all, badSuppliers };
}

/**
 * 整家不导入（店主 2026-12-11「只导入没问题的供应商」，ES32）：把同一家的行连起来（主档行、对上它的结算资料行、重复的行、对上档案里同一家的行），
 * 其中有一行有问题（挡住整份的不算），这一家的其余行记一条「整家不导入」、标成有问题，新的不建、已有的不更新。
 * 改 issues、lines、settleLines、creates、touched；返回有问题的那几家（预览里列出来提醒）
 */
function wholeSupplier(
  links: [string, string][],
  issues: SupplierProfileImportIssue[],
  lines: SupplierProfileImportLine[],
  settleLines: SupplierProfileImportSettleLine[],
  creates: Create[],
  touched: Map<number, Touch>,
): SupplierProfileImportBadSupplier[] {
  const up = new Map<string, string>();
  const root = (k: string): string => {
    let r = k;
    while (up.has(r)) r = up.get(r)!;
    return r;
  };
  for (const [a, b] of links) {
    const [ra, rb] = [root(a), root(b)];
    if (ra !== rb) up.set(ra, rb);
  }
  const own = issues.filter((i) => !i.wholeFile);
  const keyOf = (sheet: SupplierProfileImportIssue['sheet'], row: number) => `${sheet}:${row}`;
  /** 每一家（按根）里有问题的行：先出现的在前 */
  const badOf = new Map<string, SupplierProfileImportIssue[]>();
  for (const i of own) {
    const r = root(keyOf(i.sheet, i.row));
    badOf.set(r, [...(badOf.get(r) ?? []), i]);
  }
  if (!badOf.size) return [];
  const where = (list: SupplierProfileImportIssue[]) => [...new Set(list.map((i) => `${i.sheet}第 ${i.row} 行`))].join('、');
  const hit = new Set(own.map((i) => keyOf(i.sheet, i.row)));
  const follow = (sheet: SupplierProfileImportIssue['sheet'], row: number) => {
    const k = keyOf(sheet, row);
    const bad = badOf.get(root(k));
    if (!bad) return false;
    if (!hit.has(k)) {
      issues.push({ sheet, row, message: `同一家供应商在${where(bad)}有问题：整家不导入，这一行跟着不写`, wholeFile: false });
      hit.add(k);
    }
    return true;
  };
  for (const l of lines) if (follow(MAIN, l.row)) l.bad = true;
  for (const l of settleLines) if (follow(SETTLE, l.row)) l.bad = true;
  for (let i = creates.length - 1; i >= 0; i--) if (badOf.has(root(keyOf(MAIN, creates[i]!.row)))) creates.splice(i, 1);
  for (const id of touched.keys()) if (badOf.has(root(`old:${id}`))) touched.delete(id);
  issues.sort((a, b) => Number(b.wholeFile) - Number(a.wholeFile) || (a.sheet === b.sheet ? a.row - b.row : a.sheet === MAIN ? -1 : 1));
  // 一家一条：名字取主档那一行的全称，没有主档行的取结算资料那一行的；按这一家在表里最早的一行排
  const order = (x: { sheet: string; row: number }) => (x.sheet === MAIN ? 0 : 1_000_000) + x.row;
  const out: { first: number; item: SupplierProfileImportBadSupplier }[] = [];
  for (const [r, bad] of badOf) {
    const members = [...lines.filter((l) => root(keyOf(MAIN, l.row)) === r), ...settleLines.filter((l) => root(keyOf(SETTLE, l.row)) === r)];
    const places = [...bad.map((i) => ({ sheet: i.sheet, row: i.row })), ...members.map((m) => ({ sheet: 'target' in m ? SETTLE : MAIN, row: m.row }))].sort((a, b) => order(a) - order(b));
    const rows = [...new Set(places.map((x) => `${x.sheet}第 ${x.row} 行`))].join('、');
    out.push({ first: order(places[0]!), item: { name: members.find((m) => m.name)?.name ?? '', rows, reasons: [...new Set(bad.map((i) => i.message))] } });
  }
  return out.sort((a, b) => a.first - b.first).map((x) => x.item);
}

/** 预览里要选的一家 */
function existingOf(t: Touch): SupplierProfileImportExisting {
  return {
    supplierId: t.existing.id,
    code: t.existing.code,
    name: t.existing.name,
    mainRow: t.mainRow,
    settleRow: t.settleRow,
    matchedBy: t.matchedBy,
    changes: changesOf(t),
    bank: t.bank !== null,
    version: t.existing.version,
  };
}

async function duplicateOf(db: Db, sha256: string): Promise<SupplierProfileImportPreview['duplicateOf']> {
  const [row] = await db<NonNullable<SupplierProfileImportPreview['duplicateOf']>[]>`
    SELECT i.id, i.created_at, s.display_name AS created_by_name FROM erp_imports i JOIN staff s ON s.id = i.created_by
    WHERE i.kind = ${KIND} AND i.file_sha256 = ${sha256}`;
  return row ? { ...row, id: Number(row.id) } : null;
}

/** 两张表各要什么权限：主档要「维护物料、供应商、部门档案」，结算资料要应付岗（结算资料那一条在 plan 里报成问题行） */
function assertMainPermission(actor: Actor, p: Plan) {
  if (p.mainCount > 0 && !can(actor, 'inventory.master')) throw forbidden('导入供应商主档要有「维护物料、供应商、部门档案」：只交结算资料的，把主档那张表的内容删掉再导');
}

export async function previewSupplierProfileImport(deps: Deps, raw: unknown, actor: Actor): Promise<SupplierProfileImportPreview> {
  const f = parse(FileInput, raw);
  const p = await plan(deps.sql, f, actor, todayIn(deps.config.timezone));
  assertMainPermission(actor, p);
  return {
    fileName: f.fileName,
    fileSha256: p.book.sha256,
    mainCount: p.mainCount,
    settleCount: p.settleCount,
    createCount: p.creates.length,
    existingCount: p.touched.length,
    issues: p.issues,
    badSuppliers: p.badSuppliers,
    notices: p.notices,
    lines: p.lines,
    settleLines: p.settleLines,
    existing: p.touched.filter(hasChanges).map(existingOf),
    duplicateOf: await duplicateOf(deps.sql, p.book.sha256),
  };
}

interface StoredResult {
  template: 'supplier_profile';
  created: SupplierProfileImportResult['created'];
  /** 2026-12-10 以后才有（店主要已有的也能选着更新） */
  updated?: SupplierProfileImportResult['updated'];
  skipped: SupplierProfileImportResult['skipped'];
  settled: SupplierProfileImportResult['settled'];
  /** 2026-12-10 模板加营业执照两列以后才有 */
  licensed?: SupplierProfileImportResult['licensed'];
  /** 2026-12-11 能跳过有问题的行以后才有（ES32） */
  rejected?: SupplierProfileImportResult['rejected'];
}

export async function getSupplierProfileImport(db: Db, importId: number): Promise<SupplierProfileImportResult> {
  const [row] = await db<{ id: number; fileName: string; result: StoredResult; createdByName: string; createdAt: string }[]>`
    SELECT i.id, i.file_name, i.result, s.display_name AS created_by_name, i.created_at
    FROM erp_imports i JOIN staff s ON s.id = i.created_by
    WHERE i.id = ${importId} AND i.kind = ${KIND} AND i.result ->> 'template' = 'supplier_profile'`;
  if (!row) throw notFound('导入记录不存在');
  return {
    id: Number(row.id),
    fileName: row.fileName,
    created: row.result.created,
    updated: row.result.updated ?? [],
    skipped: row.result.skipped,
    settled: row.result.settled,
    licensed: row.result.licensed ?? [],
    rejected: row.result.rejected ?? [],
    createdByName: row.createdByName,
    createdAt: row.createdAt,
  };
}

export async function listSupplierProfileImports(db: Db): Promise<SupplierProfileImportResult[]> {
  const rows = await db<{ id: number }[]>`
    SELECT id FROM erp_imports WHERE kind = ${KIND} AND result ->> 'template' = 'supplier_profile' ORDER BY id DESC LIMIT 30`;
  const out: SupplierProfileImportResult[] = [];
  for (const r of rows) out.push(await getSupplierProfileImport(db, Number(r.id)));
  return out;
}

/**
 * 每一家资料不一样的已有供应商都要有选择（店主 2026-12-10：已有的不能跳过，要提示、选要不要更新），
 * 选择带的版本要与锁里重新读到的一样（预览以后有人改过这家、或者表里对上的变了，都要重新预览）
 */
function decide(p: Plan, choices: SupplierProfileImportChoice[]) {
  const chosen = new Map(choices.map((c) => [c.supplierId, c]));
  const changed = p.touched.filter(hasChanges);
  const missing = changed.filter((t) => !chosen.has(t.existing.id));
  if (missing.length) {
    const names = missing.slice(0, 5).map((t) => `${t.existing.code}「${t.existing.name}」`);
    throw unprocessable('CHOICE_REQUIRED', `档案里已有的 ${missing.length} 家资料与表里不一样（${names.join('、')}${missing.length > 5 ? ' 等' : ''}）：请在预览里逐家选更新还是不更新`);
  }
  const byId = new Map(changed.map((t) => [t.existing.id, t]));
  const stale = choices.filter((c) => byId.get(c.supplierId)?.existing.version !== c.version);
  if (stale.length) throw conflict('IMPORT_STALE', '预览以后供应商档案有改动（有人改了要更新的那几家，或表里对上的变了）：请重新预览、重新选择');
  return {
    update: changed.filter((t) => chosen.get(t.existing.id)!.update),
    keep: changed.filter((t) => !chosen.get(t.existing.id)!.update),
    same: p.touched.filter((t) => !hasChanges(t)),
  };
}

/**
 * 有问题的行（ES32）：没带 skip 的整份不写；带了的要与锁里重新算出来的一模一样（预览以后有人改了档案，多出、少了有问题的行都请重新预览），
 * 挡住整份的（表头、权限）带了也不写。返回跳过的行，记进导入记录
 */
function rejectedOf(p: Plan, skip: { main: number[]; settle: number[] } | undefined): SupplierProfileImportResult['rejected'] {
  const whole = p.issues.filter((i) => i.wholeFile);
  if (whole.length) throw unprocessable('IMPORT_INVALID', `${whole.map((i) => i.message).join('；')}：整份没有写入`, { issues: p.issues.slice(0, 200) });
  if (!skip) {
    if (p.issues.length) throw unprocessable('IMPORT_INVALID', `有 ${p.issues.length} 处问题，整份没有写入：请按预览改好表再导，或在预览里选跳过有问题的行`, { issues: p.issues.slice(0, 200) });
    return [];
  }
  const now = importSkipOf(p.issues);
  const same = (a: number[], b: number[]) => {
    const sorted = [...new Set(b)].sort((x, y) => x - y);
    return a.length === sorted.length && a.every((v, i) => v === sorted[i]);
  };
  if (!same(now.main, skip.main) || !same(now.settle, skip.settle)) throw conflict('IMPORT_STALE', '预览以后有问题的行变了（档案有人改过，或表里对上的变了）：请重新预览，看清要跳过哪几行再写入');
  const nameOf = (sheet: SupplierProfileImportIssue['sheet'], row: number) => (sheet === MAIN ? p.lines.find((l) => l.row === row)?.name : p.settleLines.find((l) => l.row === row)?.name) ?? '';
  const out = new Map<string, SupplierProfileImportResult['rejected'][number]>();
  for (const i of p.issues) {
    const key = `${i.sheet}:${i.row}`;
    const had = out.get(key);
    if (had) had.reason = `${had.reason}；${i.message}`;
    else out.set(key, { sheet: i.sheet, row: i.row, name: nameOf(i.sheet, i.row), reason: i.message });
  }
  return [...out.values()].sort((x, y) => (x.sheet === y.sheet ? x.row - y.row : x.sheet === MAIN ? -1 : 1));
}

/** 写入：整份在一个事务里；同一个文件只写一次（重复提交得到原来那次的结果） */
export async function applySupplierProfileImport(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ import: SupplierProfileImportResult; replayed: boolean }> {
  const f = parse(ApplyInput, raw);
  const requestHash = hashRequest({ ...f, clientKey: undefined, kind: 'supplier_profile' });
  const r = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, f.clientKey);
    const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`
      SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${f.clientKey}`;
    if (seen) {
      if (seen.opType !== 'erp_import' || seen.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次导入，请刷新页面后重新选择文件');
      return { id: Number(seen.refId), replayed: true };
    }
    await assertNotFenced(tx, f.clientKey, 'erp_import', erpOpAbandoned);
    const sha256 = readBook(f).sha256;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`erp_import:${KIND}:${sha256}`}, 0))`;
    const keep = (importId: number) => tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${f.clientKey}, 'erp_import', ${requestHash}, ${importId}, ${actor.id})`;
    const dup = await duplicateOf(tx, sha256);
    if (dup) {
      await keep(dup.id);
      return { id: dup.id, replayed: true };
    }
    // 选了更新的几家先按编号锁住行，再锁表：与编辑、准入、改收款账户一样先锁行再改，免得锁了表再等行锁时与它们互相等
    const updateIds = [...new Set(f.choices.filter((c) => c.update).map((c) => c.supplierId))].sort((x, y) => x - y);
    if (updateIds.length) await tx`SELECT id FROM suppliers WHERE id = ANY(${updateIds}::bigint[]) ORDER BY id FOR NO KEY UPDATE`;
    // 挡住这期间别人新建、改供应商（与旧的供应商导入同一把）：锁住以后再算一遍，查重、自动编号与版本核对都在锁里
    await tx`LOCK TABLE suppliers IN SHARE ROW EXCLUSIVE MODE`;
    const p = await plan(tx, f, actor, todayIn(deps.config.timezone));
    assertMainPermission(actor, p);
    const rejected = rejectedOf(p, f.skip);
    const d = decide(p, f.choices);
    if (!p.creates.length && !d.update.length)
      throw unprocessable('IMPORT_NOTHING', `没有要写的：没有新的供应商，档案里已有的 ${p.touched.length} 家都不更新${rejected.length ? `，有问题的 ${rejected.length} 行跳过` : ''}`);

    // 编码空着的按 S + 流水号：接着档案与这份表里 S 开头的最大号往下编
    const [top] = await tx<{ n: string }[]>`SELECT coalesce(max(substring(code FROM 2)::numeric), 0)::text AS n FROM suppliers WHERE code ~ ${`^${SUPPLIER_AUTO_CODE_PREFIX}[0-9]{1,15}$`}`;
    let next = Math.max(Number(top!.n), ...p.creates.map((c) => new RegExp(`^${SUPPLIER_AUTO_CODE_PREFIX}([0-9]{1,15})$`).exec(c.code)?.[1] ?? '0').map(Number)) + 1;
    const owner = actor.role === 'owner';
    const created: SupplierProfileImportResult['created'] = [];
    const createdIds: number[] = [];
    const settled: SupplierProfileImportResult['settled'] = [];
    const licensed: SupplierProfileImportResult['licensed'] = [];
    for (const c of p.creates) {
      const code = c.code || `${SUPPLIER_AUTO_CODE_PREFIX}${String(next++).padStart(3, '0')}`;
      const s = c.settle;
      const bank = s?.bank ?? null;
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO suppliers (code, name, contact, phone, note, settlement, reconcile_cycle, active, admission,
                               entity_type, credit_code, categories, stores, supply_mode, main_goods, email, address, buyer, attachment_url,
                               pay_terms, payment_days, currency, invoice_types, settlement_note,
                               bank_payee, bank_name, bank_account, bank_changed_by, bank_changed_at, bank_verified_by, bank_verified_at)
        VALUES (${code}, ${c.name}, ${c.contact}, ${c.phone}, ${c.note}, ${s?.payTerms ? PAY_TERMS_SETTLEMENT[s.payTerms] : 'credit'}, 'monthly', ${c.active}, 'pending',
                ${c.entityType}, ${c.creditCode}, ${c.categories}, ${c.stores}, ${c.supplyMode}, ${c.mainGoods}, ${c.email}, ${c.address}, ${c.buyer}, ${c.attachmentUrl},
                ${s?.payTerms ?? ''}, ${s?.paymentDays ?? null}, ${s?.currency || 'CNY'}, ${s?.invoiceTypes ?? ''}, ${s?.settlementNote ?? ''},
                ${bank?.payee ?? ''}, ${bank?.bankName ?? ''}, ${bank?.account ?? ''}, ${bank ? actor.id : null}, ${bank ? tx`now()` : null},
                ${bank && owner ? actor.id : null}, ${bank && owner ? tx`now()` : null})
        RETURNING id`;
      created.push({ row: c.row, code, name: c.name });
      createdIds.push(Number(row!.id));
      if (s) settled.push({ row: s.row, code, name: c.name, bank: !!bank });
      if (bank) await bankAudit(tx, actor, row!.id, bank, '', owner, ip);
      if (c.license) {
        await registerLicense(tx, actor, Number(row!.id), c.name, c.license, ip);
        licensed.push({ row: c.row, code, name: c.name });
      }
    }

    // 选了更新的已有供应商：表里填了、与档案不一样的几项按表改（空着的不改）；收款账户照 CW28 记成导入的人改的、待另一人复核
    const updated: SupplierProfileImportResult['updated'] = [];
    for (const t of d.update) {
      const ex = t.existing;
      const cols: Record<string, unknown> = {};
      for (const [k, v] of Object.entries({ ...t.main, ...t.settle }) as [MainField | SettleField, unknown][]) cols[COLUMN[k]] = v;
      if (t.settle.payTerms) cols.settlement = PAY_TERMS_SETTLEMENT[t.settle.payTerms];
      const bank = t.bank;
      const bankSet = bank
        ? tx`bank_payee = ${bank.payee}, bank_name = ${bank.bankName}, bank_account = ${bank.account}, bank_changed_by = ${actor.id}, bank_changed_at = now(),
             bank_verified_by = ${owner ? actor.id : null}, bank_verified_at = ${owner ? tx`now()` : null},`
        : tx``;
      if (Object.keys(cols).length) await tx`UPDATE suppliers SET ${tx(cols as never)}, ${bankSet} updated_at = now() WHERE id = ${ex.id}`;
      else await tx`UPDATE suppliers SET ${bankSet} updated_at = now() WHERE id = ${ex.id}`;
      const changes = changesOf(t);
      updated.push({ code: ex.code, name: t.main.name ?? ex.name, fields: changes.map((c) => c.label) });
      if (t.settleRow !== null && (Object.keys(t.settle).length || bank)) settled.push({ row: t.settleRow, code: ex.code, name: t.main.name ?? ex.name, bank: !!bank });
      await writeAudit(tx, {
        staffId: actor.id,
        action: 'inventory_master_saved',
        targetType: 'supplier',
        targetId: ex.id,
        detail: { via: 'supplier_import', changes: changes.filter((c) => c.label !== '收款账户' && c.label !== '营业执照') },
        ip,
      });
      if (bank) await bankAudit(tx, actor, ex.id, bank, ex.bankAccount, owner, ip);
      if (t.license) {
        await registerLicense(tx, actor, ex.id, t.main.name ?? ex.name, t.license.add, ip);
        licensed.push({ row: t.mainRow ?? 0, code: ex.code, name: t.main.name ?? ex.name });
      }
    }
    const skipped: SupplierProfileImportResult['skipped'] = [
      ...d.same.map((t) => ({ row: t.mainRow ?? t.settleRow ?? 0, code: t.existing.code, name: t.existing.name, reason: '资料与档案一样' })),
      ...d.keep.map((t) => ({ row: t.mainRow ?? t.settleRow ?? 0, code: t.existing.code, name: t.existing.name, reason: '选了不更新' })),
    ].sort((x, y) => x.row - y.row);
    const result: StoredResult = {
      template: 'supplier_profile',
      created,
      updated,
      skipped,
      settled: settled.sort((x, y) => x.row - y.row),
      licensed: licensed.sort((x, y) => x.row - y.row),
      rejected,
    };
    const [rec] = await tx<{ id: number }[]>`
      INSERT INTO erp_imports (kind, file_name, file_sha256, row_count, total_cents, created_by, result)
      VALUES (${KIND}, ${f.fileName}, ${sha256}, ${p.mainCount + p.settleCount}, 0, ${actor.id}, ${tx.json(result as never)})
      RETURNING id`;
    const importId = Number(rec!.id);
    // 与旧的供应商导入一样记下是哪次导入建的（导入记录只追加、要等建完才写得出结果，所以建完再补这一列）
    if (createdIds.length) await tx`UPDATE suppliers SET import_id = ${importId} WHERE id = ANY(${createdIds}::bigint[])`;
    await keep(importId);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'erp_import',
      targetType: 'erp_import',
      targetId: importId,
      detail: {
        kind: KIND,
        template: 'supplier_profile',
        fileName: f.fileName,
        created: created.map((c) => c.code),
        updated: updated.map((u) => u.code),
        skipped: skipped.length,
        settled: settled.map((s) => s.code),
        bankChanged: settled.filter((s) => s.bank).length,
        licensed: licensed.map((l) => l.code),
        rejected: rejected.map((r) => `${r.sheet}:${r.row}`),
        sha256,
      },
      ip,
    });
    return { id: importId, replayed: false };
  });
  return { import: await getSupplierProfileImport(deps.sql, r.id), replayed: r.replayed };
}

/** 登记营业执照：与档案里「补登 / 换证」同一张表、同一种审计（op 记成 import）；供应商一行已锁（选了更新的）或是这次新建的 */
async function registerLicense(tx: Db, actor: Actor, supplierId: number, supplierName: string, l: License, ip?: string) {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO supplier_licenses (supplier_id, kind, name, license_no, valid_until, added_by)
    VALUES (${supplierId}, 'business', '', ${l.no}, ${l.validUntil}, ${actor.id})
    RETURNING id`;
  await writeAudit(tx, {
    staffId: actor.id,
    action: 'supplier_license',
    targetType: 'supplier',
    targetId: supplierId,
    detail: { op: 'import', supplier: supplierName, licenseId: row!.id, kind: 'business', licenseNo: l.no, validUntil: l.validUntil },
    ip,
  });
}

/** 收款账户改了：与「收款账户」接口同一种审计（只记后四位） */
async function bankAudit(tx: Db, actor: Actor, supplierId: number, bank: Bank, before: string, verified: boolean, ip?: string) {
  await writeAudit(tx, {
    staffId: actor.id,
    action: 'supplier_bank',
    targetType: 'supplier',
    targetId: supplierId,
    detail: { op: 'import', bankPayee: bank.payee, bankName: bank.bankName, tail: bank.account.slice(-4), beforeTail: before.slice(-4), verified },
    ip,
  });
}

// ───────────────────────── 模板 ─────────────────────────

/** 模板：照店主 2026-12-10 的《供应商入库信息表模版》——两张录入表（第 1 行表头、第 2 行起填）与填写说明，下拉照原样 */
export function supplierProfileTemplate(): Buffer {
  const head = (cols: readonly string[], required: readonly string[]) => ({ cells: cols.map((c) => ({ v: c, style: required.includes(c) ? ('required' as const) : ('optional' as const) })) });
  const last = SUPPLIER_IMPORT_MAX_ROWS + 1;
  const main: WbSheet = {
    name: MAIN,
    widths: [28, 14, 23, 21, 12, 18, 16, 16, 26, 23, 27, 17, 25, 16, 16, 27, 23, 18],
    freezeRows: 1,
    active: true,
    rows: [head(SUPPLIER_TEMPLATE_MAIN_COLUMNS, [...SUPPLIER_TEMPLATE_MAIN_REQUIRED, '统一社会信用代码'])],
    validations: [
      { sqref: `B2:B${last}`, list: Object.values(SUPPLIER_ENTITY_LABELS), error: '请从下拉里选主体类型' },
      { sqref: `C2:C${last}`, promptTitle: '统一社会信用代码', prompt: '境内企业、个体工商户必填，18 位；个人留空（不要填身份证号）' },
      { sqref: `D2:D${last}`, promptTitle: '供货品类', prompt: '多个品类用顿号分隔' },
      { sqref: `G2:G${last}`, promptTitle: '适用门店', prompt: '如「宝安店」，多个门店用顿号分隔' },
      { sqref: `H2:H${last}`, list: Object.values(SUPPLY_MODE_LABELS), error: '请从下拉里选供货方式' },
      { sqref: `J2:J${last}`, promptTitle: '联系邮箱', prompt: '选填；没有的空着或写「无」' },
      { sqref: `N2:N${last}`, list: [...SUPPLIER_TEMPLATE_STATUSES], promptTitle: '供应商状态', prompt: '导入后一律先「待审核」，负责人看过营业执照、准入后启用', error: '请从下拉里选状态' },
      { sqref: `O2:O${last}`, promptTitle: '供应商编码', prompt: '已有编码的沿用；新供应商空着，导入时按 S + 流水号编' },
      { sqref: `Q2:Q${last}`, promptTitle: '营业执照号码', prompt: '一般就是统一社会信用代码；填了导入时直接登记营业执照，负责人可以直接准入' },
      { sqref: `R2:R${last}`, promptTitle: '营业执照有效期至', prompt: '如 2028-12-31；长期的写「长期」或空着' },
    ],
  };
  const settle: WbSheet = {
    name: SETTLE,
    widths: [28, 18, 17, 13, 14, 18, 25, 26, 26, 26],
    freezeRows: 1,
    rows: [head(SUPPLIER_TEMPLATE_SETTLE_COLUMNS, ['供应商全称'])],
    validations: [
      { sqref: `C2:C${last}`, list: Object.values(PAY_TERMS_LABELS), error: '请从下拉里选结算方式' },
      { sqref: `D2:D${last}`, promptTitle: '账期（天）', prompt: '填 0–365 的整数天；起算点写在备注' },
      { sqref: `E2:E${last}`, promptTitle: '结算币种', prompt: '三位币种代码，如 CNY、USD；空着按 CNY' },
      { sqref: `I2:I${last}`, promptTitle: '银行账号', prompt: '按文本录入（前面加英文单引号），免得长数字变成科学计数法' },
    ],
  };
  const guide: [string, string, string, string][] = [
    [MAIN, '供应商全称', '必填', '按营业执照、注册文件或拟签合同上的主体全称填写，最多 40 个字。只读填了全称的行。'],
    [MAIN, '主体类型', '必填', '选下拉项。'],
    [MAIN, '统一社会信用代码', '境内企业、个体工商户必填', '18 位，按证照填写；导入时用来识别同一个主体（档案里已有的，预览里选要不要按表更新）。个人留空。'],
    [MAIN, '供货品类', '必填', '多个品类用顿号分隔。'],
    [MAIN, '联系人', '必填', '采购业务的主要对接人。'],
    [MAIN, '联系电话', '必填', '可保留区号、国家号和前导零。'],
    [MAIN, '适用门店', '必填', '如「宝安店」，多个门店用顿号分隔。'],
    [MAIN, '供货方式', '选填', '选下拉项。'],
    [MAIN, '主供商品或服务', '选填', '如「布草、定制工服」。'],
    [MAIN, '联系邮箱', '选填', '业务邮箱；没有的空着或写「无」。认不出的邮箱这一项不导入（预览里提醒），不影响别的写入；写了几个的只记第一个。'],
    [MAIN, '所在地及地址', '选填', '国家或地区、省市和地址。'],
    [MAIN, '我方采购负责人', '选填', '我方对接采购或供应链 BP。'],
    [MAIN, '资质附件链接', '选填', '以 http:// 或 https:// 开头的内部附件链接。'],
    [MAIN, '供应商状态', '选填', '导入后一律先「待审核」；写「停用」的建成停用。'],
    [MAIN, '供应商编码', '已有的沿用', '新供应商空着，导入时按 S + 流水号编。'],
    [MAIN, '备注', '选填', '最多 200 个字。表里加了「供应商简称」「境外注册号」「供应商角色」列的，一起记进备注。'],
    [
      MAIN,
      '营业执照号码',
      '选填（准入要有）',
      '一般就是统一社会信用代码。填了导入时直接登记营业执照，负责人可以直接批量准入；没填的要在供应商档案的「补登 / 换证」里登记。照片、扫描件还在档案里上传。',
    ],
    [MAIN, '营业执照有效期至', '填了号码时填写', '如 2028-12-31；长期的写「长期」或空着。已经过期的照样登记，但准入不了。档案里已有的，号码或有效期不一样的另登记一张（原来的不撤）。'],
    [SETTLE, '供应商全称', '必填', '与主档一字不差；档案里已有的供应商也可以只交这张表（预览时选要不要按表更新）。'],
    [SETTLE, '供应商编码', '已分配时填写', '填了按编码对；没填按全称对。'],
    [SETTLE, '结算方式', '按合同填写', '选下拉项。预付、货到付款记成现付，月结、其他记成挂账。'],
    [SETTLE, '账期（天）', '有账期时填写', '0–365 的整数天。'],
    [SETTLE, '结算币种', '按合同填写', '如 CNY、USD；空着按 CNY。'],
    [SETTLE, '可开票类型', '按实际填写', '多个用顿号分隔。'],
    [SETTLE, '收款户名、开户银行及支行、银行账号', '付款建档时三项一起填', '银行账号以文本录入。写入后要另一位应付或店主在供应商的「收款账户」里复核，批量付款才用它。'],
    [SETTLE, '备注', '选填', '账期起算点、分阶段付款条款等，最多 200 个字。'],
  ];
  const help: WbSheet = {
    name: '填写说明',
    widths: [12, 26, 22, 70],
    merges: ['A1:D1', 'A2:D2'],
    rows: [
      { cells: [{ v: '供应商入库模板填写说明', style: 'title' }], height: 24 },
      {
        cells: [
          {
            v: '两个录入页第 1 行是表头，第 2 行起填写，表头不要改。主档由新增供应商的同事填；结算资料由应付岗填，可以同一个文件一起导，也可以以后单独导。档案里已有的供应商，预览时逐家选按表更新（覆盖）还是不动（追加），更新时空着的格子不改原来的。有一行有问题整份不写入，按预览改好再导。',
            style: 'note',
          },
        ],
        height: 44,
      },
      { cells: ['工作表', '表头', '填写要求', '说明'].map((v) => ({ v, style: 'required' as const })) },
      ...guide.map((g) => ({ cells: g.map((v) => ({ v, style: 'body' as const })) })),
    ],
  };
  return buildWorkbook([main, settle, help]);
}

export function registerSupplierProfileImportRoutes(app: FastifyInstance, deps: Deps) {
  // 主档要「维护物料、供应商、部门档案」，结算资料要应付岗：两样有一样就能进，各自在 plan 里核对
  const either = guardAny('inventory.master', 'payable.manage');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/inventory/supplier-imports/template', { preHandler: either }, async (_req, reply) => {
    attachment(reply, '供应商入库信息表.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return reply.send(supplierProfileTemplate());
  });
  app.get('/api/inventory/supplier-imports', { preHandler: either }, async () => listSupplierProfileImports(deps.sql));
  app.get('/api/inventory/supplier-imports/:id', { preHandler: either }, async (req) => getSupplierProfileImport(deps.sql, parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id));
  app.post('/api/inventory/supplier-imports/preview', { preHandler: either, bodyLimit }, async (req) => previewSupplierProfileImport(deps, req.body, req.actor));
  app.post('/api/inventory/supplier-imports', { preHandler: either, bodyLimit }, async (req, reply) => {
    const r = await applySupplierProfileImport(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
}
