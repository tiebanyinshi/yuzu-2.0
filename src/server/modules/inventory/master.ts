// 档案：部门、供应商、物料。停用而不删除，历史单据始终可追溯。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { REPLENISH_MODE_LABELS, REPLENISH_MODES, type Department, type Material, type Supplier } from '@shared/inventory';
import { fitsDecimals, formatQty } from '@shared/quantity';
import { notifyErpReview } from '../govflow/index';
import { isUniqueViolation, type Db, type Sql, type Tx } from '../../db';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { sharedRead } from '../../lib/shared-read';
import { idParam, parse } from '../../lib/validate';
import { CENTRAL_WAREHOUSE_ID, type CoAcceptor } from '@shared/inventory';
import type { DepartmentMembers } from '@shared/dept-items';
import { ROLE_LABELS } from '@shared/labels';
import { isIssuedCode, type ManageMode } from '@shared/material-categories';
import type { Duty, Role } from '@shared/permissions';
import { isPositionKey, positionLabel } from '@shared/positions';
import { assertCodeNotFormer, categoryCodes, inactiveCategory, type LockedCategory } from './category-write';
import { coverFor, infoPendingSql, loadInventorySettings, todayIn, usageByMaterial, usageSince } from './common';
import { assertChannelKey, ChannelKey } from './purchase-rules';
import {
  CREDIT_CODE_REQUIRED,
  creditCodeProblem,
  isEmail,
  isHttpUrl,
  joinList,
  normalizeCreditCode,
  PAY_TERMS,
  PERSON_NO_CREDIT_CODE,
  stripInvisible,
  SUPPLIER_ENTITY_TYPES,
  SUPPLIER_PROFILE_LIMITS,
  SUPPLY_MODES,
} from '@shared/supplier-profile';
import { lockSettings } from '../../lib/rule-settings';
import { priceGuard } from './price-guard';
import { storeTimeZone } from '../../lib/dates';
import { withTx } from '../../lib/tx';
import { onDuplicate } from '../../lib/duplicate';

const MATERIAL_COLUMNS = (db: Db) => db`
  m.id, m.code, m.name, m.category, m.specification, m.inventory_unit, m.decimals, m.purchase_unit,
  m.purchase_factor_milli, m.ref_price_cents, (m.ref_price_cents IS NOT NULL) AS has_ref_price, m.default_supplier_id, s.name AS default_supplier_name,
  m.low_stock_milli, m.cover_days, m.counter_use, m.weighed, m.expiry_tracked, m.shelf_life_days, m.replenish_mode, m.replenish_rev, m.tracked, m.active, m.stock_milli, m.location, m.barcode, m.low_stock_remind_at, m.expiry_remind_days,
  (SELECT mi.image_id FROM material_images mi WHERE mi.material_id = m.id AND mi.sort_no = 1) AS cover_image_id,
  (SELECT coalesce(sum(ws.stock_milli), 0) FROM warehouse_stock ws WHERE ws.material_id = m.id) AS dept_stock_milli,
  (m.low_stock_milli IS NOT NULL AND m.tracked AND m.replenish_mode <> 'on_demand' AND m.stock_milli < m.low_stock_milli) AS is_low,
  (m.last_move_id IS NOT NULL) AS has_moves,
  (m.last_move_id IS NOT NULL OR EXISTS (SELECT 1 FROM stock_moves sm WHERE sm.material_id = m.id)) AS any_moves,
  (SELECT created_at FROM stock_moves WHERE id = m.last_move_id) AS last_move_at,
  m.note, m.is_synthetic, m.category_id, m.manage_mode, m.former_codes, (m.old_stock_id IS NOT NULL) AS from_old_stock, ${infoPendingSql(db)} AS info_pending, m.merged_into_id,
  coalesce(m.manage_mode, (SELECT mc.manage_mode FROM material_categories mc WHERE mc.id = m.category_id), 'consume') AS effective_mode`;

/**
 * 总仓的日均用量、可用天数与提醒（#22，v0.7.12）：设了提醒天数且近期有用量的按可用天数，否则按固定的低库存提醒数量。
 * 不给门店时区时不算用量（可用天数为空，提醒按固定数量）。
 */
async function withCover(db: Db, rows: Material[], timeZone?: string): Promise<Material[]> {
  if (!timeZone) return rows.map((m) => ({ ...m, dailyUsageMilli: 0, daysOfCover: null }));
  const { usageWindowDays } = await loadInventorySettings(db);
  const used = await usageByMaterial(db, CENTRAL_WAREHOUSE_ID, usageSince(timeZone, usageWindowDays));
  return rows.map((m) => ({ ...m, ...coverFor(m.stockMilli, used.get(m.id) ?? 0, usageWindowDays, m) }));
}

export async function listMaterials(db: Db, opts: { includeInactive?: boolean; trackedOnly?: boolean; timeZone?: string } = {}): Promise<Material[]> {
  const rows = await db<Material[]>`
    SELECT ${MATERIAL_COLUMNS(db)} FROM materials m LEFT JOIN suppliers s ON s.id = m.default_supplier_id
    WHERE true
      ${opts.includeInactive ? db`` : db`AND m.active`}
      ${opts.trackedOnly ? db`AND m.tracked` : db``}
    ORDER BY m.tracked DESC, m.code`;
  return withCover(db, rows, opts.timeZone);
}

export async function getMaterial(db: Db, id: number, timeZone?: string): Promise<Material> {
  const [row] = await db<Material[]>`
    SELECT ${MATERIAL_COLUMNS(db)} FROM materials m LEFT JOIN suppliers s ON s.id = m.default_supplier_id WHERE m.id = ${id}`;
  if (!row) throw notFound('物料不存在');
  return (await withCover(db, [row], timeZone))[0]!;
}

/** 供应商的入库资料与结算资料（迁移 664），按 SupplierProfile 的字段名 */
export const SUPPLIER_PROFILE_JSON = (db: Db) => db`
  json_build_object('entityType', entity_type, 'creditCode', credit_code, 'categories', categories, 'stores', stores, 'supplyMode', supply_mode,
                    'mainGoods', main_goods, 'email', email, 'address', address, 'buyer', buyer, 'attachmentUrl', attachment_url,
                    'payTerms', pay_terms, 'paymentDays', payment_days, 'currency', currency, 'invoiceTypes', invoice_types, 'settlementNote', settlement_note)`;

export const listSuppliers = (db: Db, includeInactive = false) =>
  db<Supplier[]>`
    SELECT id, code, name, contact, phone, note, settlement, reconcile_cycle, reconcile_since::text AS reconcile_since,
           -- 旧的途径键按三类显示（8.0.1，CG08）：档案下次保存时存成三类之一
           CASE WHEN default_channel IS NULL OR default_channel IN ('supplier', 'online') THEN default_channel ELSE 'self' END AS default_channel,
           contracted,
           (SELECT count(*)::int FROM supplier_contract_files f WHERE f.supplier_id = suppliers.id AND f.removed_at IS NULL) AS contract_files,
           -- 准入与证照（8.0.7 A2，迁移 097）：在用的证照里最早到期的
           admission, admission_note,
           (SELECT min(l.valid_until)::text FROM supplier_licenses l WHERE l.supplier_id = suppliers.id AND l.removed_at IS NULL) AS license_due,
           -- 收款账户（8.0.21 批量付款）：完整账号不发到页面，只给后四位
           bank_payee, bank_name, right(bank_account, 4) AS bank_account_tail,
           -- 收款账户的复核（8.0.21 安全审查后补，迁移 151）：谁改的、谁复核的
           CASE WHEN bank_account = '' THEN 'none' WHEN bank_verified_at IS NULL THEN 'pending' ELSE 'verified' END AS bank_status,
           bank_changed_by, (SELECT display_name FROM staff WHERE id = suppliers.bank_changed_by) AS bank_changed_by_name, bank_changed_at,
           (SELECT display_name FROM staff WHERE id = suppliers.bank_verified_by) AS bank_verified_by_name, bank_verified_at,
           -- 这一行的版本（行的 xmin，改了任何一项都会变）：复核时带回来，对不上就是看完以后又被改过（Codex 审查 ee51abe 后补）
           suppliers.xmin::text AS row_version,
           -- 入库资料与结算资料（ERP 供应链模块优化需求 10，迁移 664）
           ${SUPPLIER_PROFILE_JSON(db)} AS profile,
           active, is_synthetic FROM suppliers
    ${includeInactive ? db`` : db`WHERE active`} ORDER BY active DESC, code`;

export const listDepartments = (db: Db, includeInactive = false) =>
  db<Department[]>`
    SELECT d.id, d.name, d.active, d.sort_order,
           CASE WHEN h.id IS NULL THEN NULL ELSE json_build_object('id', h.id, 'name', h.display_name, 'active', h.active) END AS head
    FROM departments d LEFT JOIN staff h ON h.id = d.head_id
    ${includeInactive ? db`` : db`WHERE d.active`} ORDER BY d.active DESC, d.sort_order, d.id`;

/**
 * 部门成员（店主 2026-12-23，docs/DEPT_ITEMS.md 第 1 节）：领料小仓设成这个部门的人、这个部门的主管，加上组织架构里同名部门的人。
 * 两份部门名单各管各的（部门档案管小仓，组织架构管岗位），只能按名称对上；没设或设成别的部门的标出来，去「员工账号」里改。
 */
export async function departmentMembers(db: Db, id: number): Promise<DepartmentMembers> {
  const [d] = await db<{ headId: number | null; orgKey: string | null }[]>`
    SELECT d.head_id, (SELECT o.key FROM org_departments o WHERE trim(o.name) = trim(d.name) ORDER BY o.id LIMIT 1) AS org_key FROM departments d WHERE d.id = ${id}`;
  if (!d) throw notFound('部门不存在');
  const rows = await db<{ id: number; name: string; position: string | null; departmentId: number | null; departmentName: string | null }[]>`
    SELECT s.id, s.display_name AS name, s.position, s.department_id, w.name AS department_name
    FROM staff s LEFT JOIN departments w ON w.id = s.department_id LEFT JOIN position_catalog pc ON pc.key = s.position
    WHERE s.active AND NOT s.system AND (s.department_id = ${id} OR s.id = ${d.headId} OR pc.department = ${d.orgKey})
    ORDER BY (s.id = ${d.headId}) DESC NULLS LAST, (s.department_id = ${id}) DESC NULLS LAST, s.display_name, s.id`;
  return {
    members: rows.map((r) => ({
      id: r.id,
      name: r.name,
      positionLabel: isPositionKey(r.position) ? positionLabel(r.position) : '',
      usesWarehouse: r.departmentId === id,
      otherWarehouse: r.departmentId === id ? null : r.departmentName,
      isHead: r.id === d.headId,
    })),
    orgMatched: d.orgKey !== null,
  };
}

const text = (max: number, label: string) => z.string().trim().max(max, `${label}最多 ${max} 个字`);
const required = (max: number, label: string) => text(max, label).min(1, `请填写${label}`);

export const MaterialInput = z
  .object({
    code: required(16, '物料编码'),
    name: required(40, '物料名称'),
    category: text(16, '分类').default(''),
    specification: text(80, '规格').default(''),
    inventoryUnit: required(8, '库存单位'),
    decimals: z.number().int().min(0).max(3).default(0),
    purchaseUnit: required(8, '采购单位'),
    purchaseFactorMilli: z.number('请填写换算数量').int().positive('换算数量必须大于 0').max(1_000_000_000),
    refPriceCents: z.number().int().nonnegative().max(100_000_000).nullable().default(null),
    defaultSupplierId: z.number().int().positive().nullable().default(null),
    lowStockMilli: z.number().int().nonnegative().max(1_000_000_000_000).nullable().default(null),
    /** 提醒天数（#22，v0.7.12）：可用天数少于它时提醒；为空按固定的低库存提醒数量 */
    coverDays: z.number('提醒天数必须是数字').int('提醒天数要是整数').min(1, '提醒天数至少 1 天').max(90, '提醒天数最多 90 天').nullable().default(null),
    /** 台面日耗品（#14，v0.7.13）：领到部门即算耗用，部门小仓不留结存 */
    counterUse: z.boolean().default(false),
    /** 称重（#14，v0.7.13）：按实际称重记数量，至少 1 位小数 */
    weighed: z.boolean().default(false),
    /** 效期管理（8.0.7 3.3）：收货要填到期日；保质期天数（填了的按生产日期自动算到期日） */
    expiryTracked: z.boolean().default(false),
    shelfLifeDays: z.number('保质期要填天数').int('保质期要填整天数').min(1, '保质期至少 1 天').max(3650, '保质期最多 3650 天').nullable().default(null),
    /** 补货方式（迁移 161）：新建不填按自动识别，修改不填保持原样（旧页面、导入、别处的调用） */
    replenishMode: z.enum(REPLENISH_MODES, '补货方式只能选：自动识别、常备、按需采购').optional(),
    tracked: z.boolean().default(true),
    active: z.boolean().default(true),
    note: text(200, '备注').default(''),
    /** 库位（8.1.20，迁移 200）：新建不填为空，修改不填保持原样（出入库台账导入也会写） */
    location: text(20, '库位').optional(),
    /** 低库存提醒时间（8.3.16 FR-09，迁移 792）：'HH:MM' 每天这个时间提醒，空 = 实时；修改不带这个字段保持原样 */
    lowStockRemindAt: z
      .string('提醒时间不正确')
      .trim()
      .refine((v) => v === '' || /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v), '提醒时间写成 HH:MM（如 09:00），空着 = 实时')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    /** 保质期提前几天提醒（8.3.16 FR-10）：空 = 按全店默认；修改不带这个字段保持原样 */
    expiryRemindDays: z.number('提前天数要是数字').int('提前天数要是整数').min(1, '提前天数至少 1 天').max(365, '提前天数最多 365 天').nullable().optional(),
    /** 对外条形码（8.3.12 FR-05，迁移 789）：扫码或手填，4–32 位字母、数字或横线；空字符串 = 不填；修改不带这个字段保持原样 */
    barcode: z
      .string('条形码不正确')
      .trim()
      .refine((v) => v === '' || /^[0-9A-Za-z-]{4,32}$/.test(v), '条形码是 4–32 位字母、数字或横线')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
  })
  .refine((m) => fitsDecimals(m.purchaseFactorMilli, m.decimals), {
    message: '换算数量的小数位超过了库存单位允许的精度',
    path: ['purchaseFactorMilli'],
  })
  .refine((m) => m.lowStockMilli === null || fitsDecimals(m.lowStockMilli, m.decimals), {
    message: '低库存阈值的小数位超过了库存单位允许的精度',
    path: ['lowStockMilli'],
  })
  .refine((m) => !m.weighed || m.decimals >= 1, {
    message: '称重的物料按实际重量记，小数位至少 1 位（例如斤保留 2 位）',
    path: ['decimals'],
  });
export type MaterialInputData = z.input<typeof MaterialInput>;

const ReplenishModeInput = z.object({
  mode: z.enum(REPLENISH_MODES, '补货方式只能选：自动识别、常备、按需采购'),
  /**
   * 页面看到的补货方式版本号（materials.replenish_rev，每改一次加一）：对不上就拒绝，不盖掉后来的修改——
   * 哪怕这之后补货方式改走又改回了原来的值（只比值认不出来；测试会话在 44ddeb5 上复验报的边界）
   */
  expectedRev: z.number('请带上页面上看到的补货方式版本号').int().min(0),
});

export const SupplierInput = z.object({
  code: required(16, '供应商编码'),
  // 从网页复制的名称常夹着零宽空格之类看不见的字符：先去掉（店主 2026-12-11，与按模板导入一致）
  name: z.string().transform(stripInvisible).pipe(required(40, '供应商名称')),
  contact: text(40, '联系人').default(''),
  phone: text(32, '电话').default(''),
  note: text(200, '备注').default(''),
  /** 结算方式（v0.7.7）：挂账 / 现付；新建不填按挂账，修改不填保持原样 */
  settlement: z.enum(['credit', 'cash']).optional(),
  /** 挂账的对账方式（#23，v0.7.13）：月结 / 按批次；新建不填按月结，修改不填保持原样 */
  reconcileCycle: z.enum(['monthly', 'batch']).optional(),
  /** 默认采购途径（v0.7.29，E1；8.0.1 起只有三类）：新建不填为空（按「供应商」），修改不填保持原样，传 null 清掉 */
  defaultChannel: ChannelKey.nullable().optional(),
  /** 签约 / 未签约（8.0.1，CG08）：新建不填为未签约，修改不填保持原样 */
  contracted: z.boolean().optional(),
  /**
   * 收款账户（8.0.21 批量付款，CW18）：8.0.21 安全审查后不在这里改（采购也能存供应商档案），
   * 由应付岗在 PUT /api/inventory/suppliers/:id/bank 里改、另一人复核（CW28）；这里传了和现在一样的照旧接受，不一样的拒绝
   */
  bankPayee: text(60, '收款户名').optional(),
  bankName: text(60, '收款开户行').optional(),
  bankAccount: z.string().optional(),
  /** 入库资料与结算资料（需求 10，迁移 664）：新建不填按空的，修改不填保持原样，传了整份替换 */
  profile: z.lazy(() => ProfileInput).optional(),
  active: z.boolean().default(true),
});

/** 入库资料与结算资料（@shared/supplier-profile，与迁移 664 的 CHECK 一致）；模版导入用同一套 */
export const ProfileInput = z
  .object({
    entityType: z.enum(['', ...SUPPLIER_ENTITY_TYPES], '主体类型只能选：境内企业、个体工商户、境外企业、个人、其他').default(''),
    creditCode: z
      .string()
      .default('')
      .transform(normalizeCreditCode)
      .superRefine((v, ctx) => {
        const problem = creditCodeProblem(v);
        if (problem) ctx.addIssue({ code: 'custom', message: problem });
      }),
    categories: z.string().default('').transform(joinList).pipe(text(SUPPLIER_PROFILE_LIMITS.categories, '供货品类')),
    stores: z.string().default('').transform(joinList).pipe(text(SUPPLIER_PROFILE_LIMITS.stores, '适用门店')),
    supplyMode: z.enum(['', ...SUPPLY_MODES], '供货方式只能选：现货、定制、现货及定制、服务、其他').default(''),
    mainGoods: text(SUPPLIER_PROFILE_LIMITS.mainGoods, '主供商品或服务').default(''),
    email: text(SUPPLIER_PROFILE_LIMITS.email, '联系邮箱')
      .refine((v) => v === '' || isEmail(v), '联系邮箱的格式不对')
      .default(''),
    address: text(SUPPLIER_PROFILE_LIMITS.address, '所在地及地址').default(''),
    buyer: text(SUPPLIER_PROFILE_LIMITS.buyer, '我方采购负责人').default(''),
    attachmentUrl: text(SUPPLIER_PROFILE_LIMITS.attachmentUrl, '资质附件链接')
      .refine((v) => v === '' || isHttpUrl(v), '资质附件链接要以 http:// 或 https:// 开头')
      .default(''),
    payTerms: z.enum(['', ...PAY_TERMS], '结算方式只能选：预付、货到付款、月结、其他').default(''),
    paymentDays: z.number('账期要是天数').int('账期要是整数天').min(0, '账期不能为负').max(365, '账期最多 365 天').nullable().default(null),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, '结算币种写三位币种代码，如 CNY、USD')
      .default('CNY'),
    invoiceTypes: text(SUPPLIER_PROFILE_LIMITS.invoiceTypes, '可开票类型').default(''),
    settlementNote: text(SUPPLIER_PROFILE_LIMITS.settlementNote, '结算备注').default(''),
  })
  .refine((p) => !(CREDIT_CODE_REQUIRED as readonly string[]).includes(p.entityType) || p.creditCode !== '', {
    message: '境内企业、个体工商户要填统一社会信用代码',
    path: ['creditCode'],
  })
  .refine((p) => p.entityType !== 'person' || p.creditCode === '', { message: PERSON_NO_CREDIT_CODE, path: ['creditCode'] });
export type ProfileData = z.output<typeof ProfileInput>;

/** 信用代码已经有别的供应商用着：报出是哪一家（唯一索引 suppliers_credit_code_uq 兜底） */
export async function assertCreditCodeFree(db: Db, creditCode: string, selfId: number | null) {
  if (creditCode === '') return;
  const [other] = await db<{ code: string; name: string }[]>`
    SELECT code, name FROM suppliers WHERE credit_code = ${creditCode} AND id IS DISTINCT FROM ${selfId}`;
  if (other) throw conflict('CREDIT_CODE_EXISTS', `统一社会信用代码 ${creditCode} 已经是供应商 ${other.code}「${other.name}」的了（同一个主体只建一家）`);
}

const BANK_SEPARATE = () => unprocessable('SUPPLIER_BANK_SEPARATE', '收款账户不在供应商档案里改：请应付岗在供应商的「收款账户」里改（改了要另一人复核才能批量付款）');

/** 收款账户：户名、开户行、账号（账号去掉空格与短横） */
const BankInput = z.object({
  bankPayee: text(60, '收款户名').min(1, '请填写收款户名'),
  bankName: text(60, '收款开户行').min(1, '请填写收款开户行'),
  /** 页面上只看得到后四位：要改就整个重填，空着不改 */
  bankAccount: z
    .string()
    .transform((v) => v.replace(/[\s-]/g, ''))
    .refine((v) => v === '' || /^[0-9]{8,32}$/.test(v), '收款账号是 8–32 位数字')
    .default(''),
});
export type SupplierInputData = z.input<typeof SupplierInput>;

const DepartmentInput = z.object({
  name: required(16, '部门名称'),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  // 部门主管（8.0.17，LC1）：没带这一项的保持原样（旧页面、别处的调用）；null = 不设
  headId: z.number().int().positive().nullable().optional(),
});

/** 主管要是在职的员工 */
async function assertHead(db: Db, headId: number | null | undefined) {
  if (headId == null) return;
  const [s] = await db<{ active: boolean }[]>`SELECT active FROM staff WHERE id = ${headId}`;
  if (!s?.active) throw unprocessable('HEAD_INVALID', '选的部门主管不存在或已停用，请重新选择');
}

/** 停用部门前：它的小仓没有存货、没有待确认的单据 */
async function assertDeptWarehouseEmpty(tx: Tx, departmentId: number) {
  const left = await tx<{ name: string; stockMilli: number; inventoryUnit: string }[]>`
    SELECT m.name, ws.stock_milli, m.inventory_unit FROM warehouse_stock ws
    JOIN warehouses w ON w.id = ws.warehouse_id JOIN materials m ON m.id = ws.material_id
    WHERE w.department_id = ${departmentId} AND ws.stock_milli > 0 ORDER BY m.code LIMIT 6`;
  if (left.length > 0) {
    throw unprocessable(
      'DEPT_STOCK_NOT_EMPTY',
      `这个部门的小仓还有存货（${left
        .slice(0, 5)
        .map((r) => `${r.name} ${formatQty(r.stockMilli)} ${r.inventoryUnit}`)
        .join('、')}${left.length > 5 ? ' 等' : ''}），请先退回总仓或盘点到 0 再停用`,
    );
  }
  const [pending] = await tx<{ docNo: string }[]>`
    SELECT d.doc_no FROM inv_docs d JOIN warehouses w ON w.id = d.warehouse_id
    WHERE w.department_id = ${departmentId} AND d.status IN ('submitted', 'awaiting_supplier') ORDER BY d.id LIMIT 1`;
  if (pending) throw unprocessable('DEPT_DOCS_PENDING', `这个部门的小仓还有待确认的单据 ${pending.docNo}，请先确认或退回再停用`);
}

/** 归类与管法（docs/DEPT_ASSETS.md 第 3.1 节）：没带的保持原样。category 是已经锁住的小类，null = 不归类 */
export interface MaterialClassify {
  category?: LockedCategory | null;
  manageMode?: ManageMode | null;
}
type MaterialData = z.output<typeof MaterialInput>;
interface SaveExtra {
  isSynthetic?: boolean;
  keepRefPrice?: boolean;
  classify?: MaterialClassify;
}

export async function saveMaterial(db: Sql, id: number | null, raw: MaterialInputData, extra: SaveExtra = {}): Promise<number> {
  const m = parse(MaterialInput, raw);
  try {
    return id === null ? await insertMaterial(db, m, extra) : await db.begin(async (tx) => updateMaterial(tx, id, m, extra));
  } catch (error) {
    throw materialError(error);
  }
}

/** 并到别的物品的（docs/OLD_STOCK.md 第 4 节）不能再启用：它的库存已经在那一样上 */
export const mergedMaterial = (name: string) => conflict('MATERIAL_MERGED', `「${name}」已经并到别的物品了，不能再启用`);

export function materialError(error: unknown): unknown {
  if (isUniqueViolation(error, 'materials_code_key')) return conflict('CODE_EXISTS', '物料编码已存在');
  if (isUniqueViolation(error, 'materials_barcode_uq')) return conflict('BARCODE_EXISTS', '这个条形码已经用在别的物料上了');
  return error;
}

export async function insertMaterial(db: Db, m: MaterialData, extra: SaveExtra = {}): Promise<number> {
  await assertCodeNotFormer(db, m.code, null);
  const cat = extra.classify?.category ?? null;
  const [row] = await db<{ id: number }[]>`
    INSERT INTO materials (code, name, category, specification, inventory_unit, decimals, purchase_unit, purchase_factor_milli,
                           ref_price_cents, default_supplier_id, low_stock_milli, cover_days, counter_use, weighed, expiry_tracked, shelf_life_days,
                           replenish_mode, tracked, active, note, is_synthetic, location, barcode, low_stock_remind_at, expiry_remind_days, category_id, manage_mode)
    VALUES (${m.code}, ${m.name}, ${cat?.text ?? m.category}, ${m.specification}, ${m.inventoryUnit}, ${m.decimals}, ${m.purchaseUnit},
            ${m.purchaseFactorMilli}, ${m.refPriceCents}, ${m.defaultSupplierId}, ${m.lowStockMilli}, ${m.coverDays}, ${m.counterUse}, ${m.weighed},
            ${m.expiryTracked}, ${m.shelfLifeDays}, ${m.replenishMode ?? 'auto'}, ${m.tracked}, ${m.active}, ${m.note}, ${extra.isSynthetic ?? false}, ${m.location ?? ''}, ${m.barcode ?? null}, ${m.lowStockRemindAt ?? null}, ${m.expiryRemindDays ?? null},
            ${cat?.id ?? null}, ${extra.classify?.manageMode ?? null})
    RETURNING id`;
  return Number(row!.id);
}

export async function updateMaterial(tx: Tx, id: number, m: MaterialData, extra: SaveExtra = {}): Promise<number> {
  // 锁物料行：与库存收发串行（改成台面日耗品时核对的部门小仓结存不会在核对后又变）
  // 任何一个仓有流水都算（部门小仓的初始库存、急采也会先于总仓有流水，v0.7.11）
  const [before] = await tx<
    {
      inventoryUnit: string;
      decimals: number;
      hasMoves: boolean;
      tracked: boolean;
      counterUse: boolean;
      replenishMode: string;
      code: string;
      category: string;
      categoryId: number | null;
      mergedIntoId: number | null;
    }[]
  >`
    SELECT code, category, category_id, inventory_unit, decimals, (last_move_id IS NOT NULL OR EXISTS (SELECT 1 FROM stock_moves WHERE material_id = ${id})) AS has_moves,
           tracked, counter_use, replenish_mode, merged_into_id
    FROM materials WHERE id = ${id} FOR UPDATE`;
  if (!before) throw notFound('物料不存在');
  if (before.mergedIntoId !== null && m.active) throw mergedMaterial(m.name);
  // 已有流水的物料不能改库存单位、不能减少小数位，否则会改写历史数量的含义；增加小数位不影响历史（例如改成称重，v0.7.13）
  if (before.hasMoves && (before.inventoryUnit !== m.inventoryUnit || m.decimals < before.decimals)) {
    throw unprocessable('UNIT_LOCKED', '该物料已有库存流水，库存单位不能再改、小数位只能增加；包装变化请修改采购单位与换算');
  }
  if (before.hasMoves && before.tracked && !m.tracked) {
    throw unprocessable('TRACKED_LOCKED', '该物料已有库存流水，不能改为候选物料；不再使用请停用');
  }
  // 改成台面日耗品（#14，v0.7.13）：之后领到部门即算耗用，部门小仓不留结存，所以各部门小仓要先清零
  if (m.counterUse && !before.counterUse) {
    const left = await tx<{ name: string; stockMilli: number }[]>`
      SELECT d.name, ws.stock_milli FROM warehouse_stock ws JOIN warehouses w ON w.id = ws.warehouse_id JOIN departments d ON d.id = w.department_id
      WHERE ws.material_id = ${id} AND ws.stock_milli > 0 ORDER BY d.sort_order, d.id LIMIT 6`;
    if (left.length > 0) {
      throw unprocessable(
        'COUNTER_USE_DEPT_STOCK',
        `${left
          .slice(0, 5)
          .map((r) => `${r.name} ${formatQty(r.stockMilli)} ${m.inventoryUnit}`)
          .join('、')}${left.length > 5 ? ' 等' : ''} 的小仓里还有这个物料，请先在部门小仓登记耗用或退回总仓，再改成台面日耗品`,
      );
    }
  }
  // 换了编码：旧编码记下来，按旧编码照样搜得到；归了类的，文字分类由小类决定，旧页面带来的那段字不算
  if (before.code !== m.code) {
    // 按现在的规则发过的八位编码不再变（店主 2026-12-26）；多半是页面打开以后别人刚归类换了码
    if (isIssuedCode(before.code, await categoryCodes(tx))) throw conflict('CODE_ISSUED', `编码 ${before.code} 已经发出去了，不能再改；刚换过编码的请刷新页面再改别的`);
    await assertCodeNotFormer(tx, m.code, id);
  }
  const picked = extra.classify?.category;
  if (picked && !picked.active && Number(before.categoryId) !== picked.id) throw inactiveCategory(picked);
  const category = picked ? picked.text : picked === undefined && before.categoryId !== null ? before.category : m.category;
  await tx`
    UPDATE materials SET former_codes = CASE WHEN code = ${m.code} THEN former_codes ELSE array_append(array_remove(former_codes, ${m.code}), code) END,
           category_id = ${picked === undefined ? tx`category_id` : (picked?.id ?? null)},
           manage_mode = ${extra.classify?.manageMode === undefined ? tx`manage_mode` : extra.classify.manageMode},
           code = ${m.code}, name = ${m.name}, category = ${category}, specification = ${m.specification},
           inventory_unit = ${m.inventoryUnit}, decimals = ${m.decimals}, purchase_unit = ${m.purchaseUnit},
           purchase_factor_milli = ${m.purchaseFactorMilli}, ref_price_cents = ${extra.keepRefPrice ? tx`ref_price_cents` : m.refPriceCents},
           default_supplier_id = ${m.defaultSupplierId}, low_stock_milli = ${m.lowStockMilli}, cover_days = ${m.coverDays},
           counter_use = ${m.counterUse}, weighed = ${m.weighed}, expiry_tracked = ${m.expiryTracked}, shelf_life_days = ${m.shelfLifeDays}, tracked = ${m.tracked},
           replenish_mode = coalesce(${m.replenishMode ?? null}, replenish_mode),
           -- 补货方式变了就把它的版本号加一（迁移 161）：补货建议页上没等到回音的旧请求晚到时会被拒绝
           replenish_rev = replenish_rev + ${m.replenishMode !== undefined && before && m.replenishMode !== before.replenishMode ? 1 : 0},
           active = ${m.active}, note = ${m.note}, location = coalesce(${m.location ?? null}, location),
           barcode = ${m.barcode === undefined ? tx`barcode` : m.barcode},
           low_stock_remind_at = ${m.lowStockRemindAt === undefined ? tx`low_stock_remind_at` : m.lowStockRemindAt},
           expiry_remind_days = ${m.expiryRemindDays === undefined ? tx`expiry_remind_days` : m.expiryRemindDays}, updated_at = now()
    WHERE id = ${id}`;
  return id;
}

export async function saveSupplier(db: Db, id: number | null, raw: SupplierInputData, extra: { isSynthetic?: boolean; today?: string; admission?: 'pending' | 'approved' } = {}): Promise<number> {
  const s = parse(SupplierInput, raw);
  // 改成按批次对账的那天（#23，v0.7.13）：之前的收货不提醒对账
  const today = extra.today ?? null;
  const cycle = s.reconcileCycle ?? null;
  await assertChannelKey(db, s.defaultChannel);
  if (id === null && [s.bankPayee, s.bankName, s.bankAccount].some((v) => (v ?? '').trim() !== '')) throw BANK_SEPARATE();
  if (id !== null && (s.bankPayee !== undefined || s.bankName !== undefined || s.bankAccount !== undefined)) {
    const [cur] = await db<{ bankPayee: string; bankName: string; bankAccount: string }[]>`SELECT bank_payee, bank_name, bank_account FROM suppliers WHERE id = ${id}`;
    const account = s.bankAccount?.replace(/[\s-]/g, '');
    if (
      cur &&
      ((s.bankPayee !== undefined && s.bankPayee !== cur.bankPayee) ||
        (s.bankName !== undefined && s.bankName !== cur.bankName) ||
        (account !== undefined && account !== '' && account !== cur.bankAccount))
    )
      throw BANK_SEPARATE();
  }
  if (s.profile) await assertCreditCodeFree(db, s.profile.creditCode, id);
  try {
    if (id === null) {
      const p = s.profile ?? parse(ProfileInput, {});
      const [row] = await db<{ id: number }[]>`
        INSERT INTO suppliers (code, name, contact, phone, note, settlement, reconcile_cycle, reconcile_since, default_channel, contracted, active, is_synthetic, admission,
                               ${profileColumns(db)})
        VALUES (${s.code}, ${s.name}, ${s.contact}, ${s.phone}, ${s.note}, ${s.settlement ?? 'credit'}, ${cycle ?? 'monthly'},
                ${cycle === 'batch' ? db`${today ?? todayIn(storeTimeZone())}::date` : null}, ${s.defaultChannel ?? null}, ${s.contracted ?? false}, ${s.active}, ${extra.isSynthetic ?? false},
                ${extra.admission ?? 'approved'}, ${profileValues(db, p)})
        RETURNING id`;
      return row!.id;
    }
    const rows = await db`
      UPDATE suppliers SET code = ${s.code}, name = ${s.name}, contact = ${s.contact}, phone = ${s.phone}, note = ${s.note},
             ${s.profile ? profileSet(db, s.profile) : db``}
             settlement = coalesce(${s.settlement ?? null}, settlement),
             default_channel = ${s.defaultChannel === undefined ? db`default_channel` : s.defaultChannel},
             contracted = coalesce(${s.contracted ?? null}, contracted),
             reconcile_since = CASE WHEN ${cycle}::text = 'batch' AND reconcile_cycle <> 'batch' THEN ${today ?? todayIn(storeTimeZone())}::date
                                    ELSE reconcile_since END,
             reconcile_cycle = coalesce(${cycle}::text, reconcile_cycle),
             active = ${s.active}, updated_at = now()
      WHERE id = ${id} RETURNING id`;
    if (rows.length === 0) throw notFound('供应商不存在');
    return id;
  } catch (error) {
    if (isUniqueViolation(error, 'suppliers_code_key')) throw conflict('CODE_EXISTS', '供应商编码已存在');
    if (isUniqueViolation(error, 'suppliers_credit_code_uq')) throw conflict('CREDIT_CODE_EXISTS', '这个统一社会信用代码已经有供应商了（同一个主体只建一家）');
    throw error;
  }
}

/** 入库资料的列（迁移 664）：新建时与 profileValues 一一对应 */
export const profileColumns = (db: Db) =>
  db`entity_type, credit_code, categories, stores, supply_mode, main_goods, email, address, buyer, attachment_url, pay_terms, payment_days, currency, invoice_types, settlement_note`;
export const profileValues = (db: Db, p: ProfileData) =>
  db`${p.entityType}, ${p.creditCode}, ${p.categories}, ${p.stores}, ${p.supplyMode}, ${p.mainGoods}, ${p.email}, ${p.address}, ${p.buyer}, ${p.attachmentUrl},
     ${p.payTerms}, ${p.paymentDays}, ${p.currency}, ${p.invoiceTypes}, ${p.settlementNote}`;
const profileSet = (db: Db, p: ProfileData) =>
  db`entity_type = ${p.entityType}, credit_code = ${p.creditCode}, categories = ${p.categories}, stores = ${p.stores}, supply_mode = ${p.supplyMode},
     main_goods = ${p.mainGoods}, email = ${p.email}, address = ${p.address}, buyer = ${p.buyer}, attachment_url = ${p.attachmentUrl},
     pay_terms = ${p.payTerms}, payment_days = ${p.paymentDays}, currency = ${p.currency}, invoice_types = ${p.invoiceTypes}, settlement_note = ${p.settlementNote},`;

const SettingsInput = z.object({
  scopeName: required(20, '库存范围名称'),
  priceBasis: required(20, '价格口径'),
  /** 急采上限（#19）：8.0.1 起按采购规则里急采分级的最高一档（CG05），这里传了也不用（旧页面还会带上） */
  urgentCapCents: z.number().int().optional(),
  /** 免确认门槛（分，#18，v0.7.12）：0（全部要确认）到 100 万元 */
  approvalThresholdCents: z.number().int().min(0, '免确认门槛不能为负').max(100_000_000, '免确认门槛不能超过 100 万元'),
  /** 可用天数的用量统计天数（#22，v0.7.12）：7 到 90 天 */
  usageWindowDays: z.number().int().min(7, '用量至少按近 7 天统计').max(90, '用量最多按近 90 天统计'),
  /** 称重收货容差与盘点、对账提醒（#14、#23，v0.7.13）；不传的保持原样 */
  weighTolerancePct: z.number().int('称重收货容差要是整数').min(0, '称重收货容差不能为负').max(30, '称重收货容差最多 30%').optional(),
  stocktakeDay: z.number().int().min(1, '盘点日要在 1 到 28 号之间').max(28, '盘点日要在 1 到 28 号之间').optional(),
  stocktakeGraceDays: z.number().int().min(0, '宽限天数不能为负').max(27, '宽限天数最多 27 天').optional(),
  monthlyReconDay: z.number().int().min(1, '对账日要在 1 到 28 号之间').max(28, '对账日要在 1 到 28 号之间').optional(),
  monthlyReconGraceDays: z.number().int().min(0, '宽限天数不能为负').max(27, '宽限天数最多 27 天').optional(),
  batchReconGraceDays: z.number().int().min(0, '宽限天数不能为负').max(30, '宽限天数最多 30 天').optional(),
  /** 盘点大差异（v0.7.30，A8）：差异超过账面的百分比（1–50）、差异金额（分，¥1 到 ¥10 万）；不传的保持原样 */
  assetCountMonths: z
    .number()
    .int()
    .refine((n) => [1, 2, 3, 4, 6, 12].includes(n), '设备和虚拟资产的盘点间隔只能是 1、2、3、4、6、12 个月')
    .optional(),
  countBigPct: z.number().int('大差异的比例要是整数').min(1, '大差异的比例至少 1%').max(50, '大差异的比例最多 50%').optional(),
  countBigCents: z.number().int().min(100, '大差异的金额至少 ¥1').max(10_000_000, '大差异的金额最多 ¥10 万').optional(),
  /** 库管入库（8.1.9，KR6）：不传的保持原样 */
  directReceipt: z.boolean().optional(),
  oldStock: z.boolean().optional(),
  approvalRules: z.object({
    purchase_order: z.boolean(),
    damage: z.boolean(),
    supplier_return: z.boolean(),
    payment: z.boolean(),
    opening: z.boolean(),
  }),
});

/**
 * 改供应商收款账户（应付岗，payable.manage）：锁供应商一行（FOR NO KEY UPDATE）再写；记下谁改的。
 * 店主改的直接算复核过；别人改的要另一位应付或店主复核（verifySupplierBank）以后，批量付款才用它。
 */
export async function saveSupplierBank(db: Sql, id: number, raw: unknown, actor: Actor, ip?: string) {
  const b = parse(BankInput, raw);
  await db.begin(async (tx) => {
    const [cur] = await tx<{ bankPayee: string; bankName: string; bankAccount: string }[]>`
      SELECT bank_payee, bank_name, bank_account FROM suppliers WHERE id = ${id} FOR NO KEY UPDATE`;
    if (!cur) throw notFound('供应商不存在');
    const account = b.bankAccount || cur.bankAccount;
    if (!account) throw unprocessable('SUPPLIER_BANK_ACCOUNT', '请填写收款账号（8–32 位数字）');
    if (b.bankPayee === cur.bankPayee && b.bankName === cur.bankName && account === cur.bankAccount) return;
    const self = actor.role === 'owner';
    await tx`
      UPDATE suppliers SET bank_payee = ${b.bankPayee}, bank_name = ${b.bankName}, bank_account = ${account},
             bank_changed_by = ${actor.id}, bank_changed_at = now(),
             bank_verified_by = ${self ? actor.id : null}, bank_verified_at = ${self ? tx`now()` : null}, updated_at = now()
      WHERE id = ${id}`;
    if (self) await notifyErpReview(tx, id);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'supplier_bank',
      targetType: 'supplier',
      targetId: id,
      detail: { op: 'change', bankPayee: b.bankPayee, bankName: b.bankName, tail: account.slice(-4), beforeTail: cur.bankAccount.slice(-4), verified: self },
      ip,
    });
  });
}

/**
 * 复核收款账户：带上页面看到的后四位与这一行的版本（rowVersion）——户名、开户行、账号哪一项在看完以后被改过（哪怕换成同样后四位的账号），
 * 版本都对不上、拒绝，免得复核了没看过的内容（Codex 审查 ee51abe 后补）；改账户的本人不能复核（店主除外）
 */
export async function verifySupplierBank(db: Sql, id: number, raw: unknown, actor: Actor, ip?: string) {
  const { tail, rowVersion } = parse(
    z.object({ tail: z.string().regex(/^[0-9]{4}$/, '请带上页面看到的账号后四位'), rowVersion: z.string('请刷新后重新核对').regex(/^[0-9]{1,20}$/, '请刷新后重新核对') }),
    raw,
  );
  await db.begin(async (tx) => {
    const [cur] = await tx<{ bankAccount: string; changedBy: number | null; verifiedAt: Date | null; rowVersion: string }[]>`
      SELECT bank_account, bank_changed_by AS changed_by, bank_verified_at AS verified_at, xmin::text AS row_version FROM suppliers WHERE id = ${id} FOR NO KEY UPDATE`;
    if (!cur) throw notFound('供应商不存在');
    if (!cur.bankAccount) throw unprocessable('SUPPLIER_BANK_ACCOUNT', '这家供应商还没有收款账户');
    if (cur.bankAccount.slice(-4) !== tail || cur.rowVersion !== rowVersion) throw conflict('SUPPLIER_BANK_CHANGED', '供应商档案（收款账户）刚被改过，请刷新后重新核对');
    if (cur.verifiedAt) return;
    if (cur.changedBy !== null && Number(cur.changedBy) === actor.id && actor.role !== 'owner') throw forbidden('改收款账户的人不能自己复核：请另一位应付或店主跟供应商核对后复核');
    await tx`UPDATE suppliers SET bank_verified_by = ${actor.id}, bank_verified_at = now(), updated_at = now() WHERE id = ${id}`;
    await notifyErpReview(tx, id);
    await writeAudit(tx, { staffId: actor.id, action: 'supplier_bank', targetType: 'supplier', targetId: id, detail: { op: 'verify', tail }, ip });
  });
}

export function registerMasterRoutes(app: FastifyInstance, { sql, config }: Deps) {
  const all = (q: unknown) => (q as { all?: string }).all === '1';

  app.get('/api/inventory/settings', { preHandler: guard('inventory.read') }, async () => loadInventorySettings(sql));
  app.put('/api/inventory/settings', { preHandler: guard('settings.manage') }, async (req) => {
    const s = parse(SettingsInput, req.body);
    await sql.begin(async (tx) => {
      // 与其他规则保存串行，在锁里读当前值（没提交的周期规则沿用它；v0.7.22 修正：原来在锁外读，两人同时保存会互相覆盖）
      await lockSettings(tx);
      const before = await loadInventorySettings(tx);
      const entries: [string, unknown][] = [
        ['inventory_scope_name', s.scopeName],
        ['inventory_price_basis', s.priceBasis],
        ['inventory_approval_threshold_cents', s.approvalThresholdCents],
        ['inventory_usage_window_days', s.usageWindowDays],
        ['inventory_approval_rules', s.approvalRules],
        ['inventory_direct_receipt', s.directReceipt ?? before.directReceipt],
        ['inventory_old_stock', s.oldStock ?? before.oldStock],
        [
          'inventory_cycle_rules',
          {
            weighTolerancePct: s.weighTolerancePct ?? before.weighTolerancePct,
            stocktakeDay: s.stocktakeDay ?? before.stocktakeDay,
            stocktakeGraceDays: s.stocktakeGraceDays ?? before.stocktakeGraceDays,
            monthlyReconDay: s.monthlyReconDay ?? before.monthlyReconDay,
            monthlyReconGraceDays: s.monthlyReconGraceDays ?? before.monthlyReconGraceDays,
            batchReconGraceDays: s.batchReconGraceDays ?? before.batchReconGraceDays,
            countBigPct: s.countBigPct ?? before.countBigPct,
            countBigCents: s.countBigCents ?? before.countBigCents,
            assetCountMonths: s.assetCountMonths ?? before.assetCountMonths,
          },
        ],
      ];
      for (const [key, value] of entries) {
        await tx`
          INSERT INTO settings (key, value, updated_by) VALUES (${key}, ${tx.json(value as never)}, ${req.actor.id})
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
      }
      await writeAudit(tx, { staffId: req.actor.id, action: 'inventory_settings_updated', detail: { before, after: s }, ip: req.ip });
    });
    return loadInventorySettings(sql);
  });

  // 单价保密（8.3.14 FR-08）：看不到单价的人，物料的参考价返回为空（priceGuard）；改物料时参考价保持原样，不会被空值盖掉
  app.get('/api/inventory/materials', { preHandler: guard('inventory.read'), preSerialization: priceGuard }, async (req) => {
    const includeInactive = all(req.query);
    return sharedRead(sql, `materials:${includeInactive}`, () => listMaterials(sql, { includeInactive, timeZone: config.timezone }));
  });
  app.get('/api/inventory/materials/:id', { preHandler: guard('inventory.read'), preSerialization: priceGuard }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getMaterial(sql, id, config.timezone);
  });
  // 只改补货方式（迁移 161，docs/ERP_PURCHASING.md 第 5.1 节）：补货建议页上一键「定为按需采购 / 设为常备 / 改回自动识别」。
  // 与改房态同一个思路（合并前 Codex 审查 e3cfbd0、测试会话在 44ddeb5 上的复验）：
  //   · 等锁、执行有时限（setTxTimeouts）——等不到锁回 BUSY、明确没生效；
  //   · 带上页面看到的补货方式版本号，对不上拒绝（REPLENISH_MODE_CHANGED）——晚到的旧请求不会盖掉后来的修改，
  //     改走又改回原来的值也认得出来（版本号每改一次加一，物料档案的整份保存改了补货方式也加）；
  //   · 已经是要改成的值照常返回（原样重提不报错、不重复记审计、不加版本号）。
  // 只锁这一个物料行、只改这两列，不带操作编号。
  app.put('/api/inventory/materials/:id/replenish-mode', { preHandler: guard('inventory.master') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { mode, expectedRev } = parse(ReplenishModeInput, req.body);
    await withTx(sql, async (tx) => {
      const [before] = await tx<{ name: string; replenishMode: (typeof REPLENISH_MODES)[number]; replenishRev: number }[]>`
        SELECT name, replenish_mode, replenish_rev FROM materials WHERE id = ${id} FOR NO KEY UPDATE`;
      if (!before) throw notFound('物料不存在');
      if (before.replenishMode === mode) return;
      if (before.replenishRev !== expectedRev) {
        throw conflict(
          'REPLENISH_MODE_CHANGED',
          `「${before.name}」的补货方式在这之后又被改过（现在是「${REPLENISH_MODE_LABELS[before.replenishMode].title}」），这次没有再改；页面已经刷新，要改请再点一次`,
          { current: before.replenishMode, rev: before.replenishRev },
        );
      }
      await tx`UPDATE materials SET replenish_mode = ${mode}, replenish_rev = replenish_rev + 1, updated_at = now() WHERE id = ${id}`;
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'inventory_master_saved',
        targetType: 'material',
        targetId: id,
        detail: { replenishMode: mode, before: before.replenishMode },
        ip: req.ip,
      });
    });
    return getMaterial(sql, id, config.timezone);
  });

  app.get('/api/inventory/suppliers', { preHandler: guard('inventory.read') }, async (req) => listSuppliers(sql, all(req.query)));
  app.post('/api/inventory/suppliers', { preHandler: guard('inventory.master') }, async (req, reply) => {
    // 页面上新建的供应商是「待准入」（8.0.7 A2，V1）：负责人登记营业执照后准入；种子、导入照旧按已准入
    const id = await saveSupplier(sql, null, req.body as SupplierInputData, { today: todayIn(config.timezone), admission: 'pending' });
    await writeAudit(sql, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'supplier', targetId: id, detail: parse(SupplierInput, req.body), ip: req.ip });
    reply.code(201);
    return listSuppliers(sql, true);
  });
  app.put('/api/inventory/suppliers/:id', { preHandler: guard('inventory.master') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await saveSupplier(sql, id, req.body as SupplierInputData, { today: todayIn(config.timezone) });
    await writeAudit(sql, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'supplier', targetId: id, detail: parse(SupplierInput, req.body), ip: req.ip });
    return listSuppliers(sql, true);
  });

  // 收款账户（8.0.21 安全审查后补，CW28）：应付岗改、另一人复核
  app.put('/api/inventory/suppliers/:id/bank', { preHandler: guard('payable.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await saveSupplierBank(sql, id, req.body, req.actor, req.ip);
    return listSuppliers(sql, true);
  });
  app.post('/api/inventory/suppliers/:id/bank/verify', { preHandler: guard('payable.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    await verifySupplierBank(sql, id, req.body, req.actor, req.ip);
    return listSuppliers(sql, true);
  });

  // 收货时一起验收的采购经办（#17，v0.7.11）：在职的采购经办与店主（服务端只认这些，CO_ACCEPTOR_INVALID）。
  // 8.2.32 R8：每人带岗位（选项写「姓名（岗位）」）与是不是采购 / 仓库的验收角色：职责里有采购经办或物资经办、或外联部（采购库存）的岗位。
  // 店主账号按权限什么都能做，但不算验收角色（测试服上好几个店主账号会把名单撑长），页面默认不列，「显示全部」里有
  app.get('/api/inventory/co-acceptors', { preHandler: guard('inventory.read') }, async (): Promise<CoAcceptor[]> => {
    const rows = await sql<{ id: number; displayName: string; role: Role; duties: Duty[] | null; position: string | null }[]>`
      SELECT id, display_name, role, duties, position FROM staff
      WHERE active AND (role = 'owner' OR 'purchase' = ANY (duties)) ORDER BY role = 'owner', display_name`;
    return rows.map((r) => {
      const duties = r.duties ?? [];
      const position = isPositionKey(r.position) ? r.position : null;
      return {
        id: Number(r.id),
        displayName: r.displayName,
        positionLabel: positionLabel(position) || ROLE_LABELS[r.role],
        receiving: duties.includes('purchase') || duties.includes('stock') || !!position?.startsWith('outreach.'),
      };
    });
  });

  // 选部门主管用的名单（8.0.17，LC1）：在职的员工
  app.get(
    '/api/inventory/department-head-options',
    { preHandler: guard('inventory.department') },
    async () => sql<{ id: number; name: string }[]>`SELECT id, display_name AS name FROM staff WHERE active ORDER BY role = 'owner' DESC, display_name, id`,
  );

  // 部门：库存之外，费用报销（只有费用职责的员工也要选部门）与需求单也要用
  app.get('/api/inventory/departments', { preHandler: guardAny('inventory.read', 'expense.read', 'request.create', 'request.review') }, async (req) => listDepartments(sql, all(req.query)));
  // 部门成员：员工通讯录在职员工都能看，这里只多出领料小仓，与部门列表同一组权限
  app.get('/api/inventory/departments/:id/members', { preHandler: guardAny('inventory.read', 'inventory.department') }, async (req) => departmentMembers(sql, parse(idParam, req.params).id));
  app.post('/api/inventory/departments', { preHandler: guard('inventory.department') }, async (req) => {
    const d = parse(DepartmentInput, req.body);
    await assertHead(sql, d.headId);
    const [row] = await sql<{ id: number }[]>`
        INSERT INTO departments (name, active, sort_order, head_id) VALUES (${d.name}, ${d.active}, ${d.sortOrder}, ${d.headId ?? null}) RETURNING id`.catch(
      onDuplicate(() => conflict('NAME_EXISTS', '部门名称已存在')),
    );
    await writeAudit(sql, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'department', targetId: row!.id, detail: d, ip: req.ip });
    return listDepartments(sql, true);
  });
  app.put('/api/inventory/departments/:id', { preHandler: guard('inventory.department') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const d = parse(DepartmentInput, req.body);
    await sql
      .begin(async (tx) => {
        // 停用前小仓要清空、没有待确认的单据（v0.7.11）；部门行排他锁与收发时的共享锁串行
        const [cur] = await tx<{ active: boolean }[]>`SELECT active FROM departments WHERE id = ${id} FOR UPDATE`;
        if (!cur) throw notFound('部门不存在');
        if (cur.active && !d.active) await assertDeptWarehouseEmpty(tx, id);
        await assertHead(tx, d.headId);
        // 主管：没带这一项的保持原样；改主管只锁部门这一行，已经提交的需求单记着当时的主管（新主管也能确认，见 requests.ts）
        await tx`UPDATE departments SET name = ${d.name}, active = ${d.active}, sort_order = ${d.sortOrder}${d.headId === undefined ? tx`` : tx`, head_id = ${d.headId}`} WHERE id = ${id}`;
      })
      .catch(onDuplicate(() => conflict('NAME_EXISTS', '部门名称已存在')));
    await writeAudit(sql, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'department', targetId: id, detail: d, ip: req.ip });
    return listDepartments(sql, true);
  });
}
