// 康美部员工出单项目数据统计与多场景提成计算（店主 2026-12-19 确认方案）：
//   · 权限强控：查看与导出仅限「康美出单统计」（kangmeiSales.read，默认店主、店总、总经办、康美部负责人 kangmei.lead，绝不给普通员工 kangmei.staff）；
//     规则配置仅限「康美出单提成规则」（kangmeiSales.config）或「修改经营规则设置」（settings.manage）。
//   · 人员范围：仅统计康美部员工（岗位 kangmei.*、职责含 kangmei、或所属部门为「康美部」）；
//   · 数据边界：房态详情「提成人 / 扩钟人」（room_credit_marks）归技师口径，绝不混入；
//     首单取 room_registrations.seller_no / seller_name，房内后续「加项目 / 加钟」默认继承所属登记单首单开单员，
//     若 bill_line_sellers 记有独立指定的出单员则优先按独立指定人核算；
//   · 计提口径：按出单项目数（不按钟数）、默认挂账原价（折扣/优惠券/免单由门店承担）、默认分段算（超额累进）阶梯；
//     结账计正、反结账冲负、退项作废不计，按结账时刻生效版本核算；另单列在店未结账预计列。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEFAULT_STORE_TIMEZONE } from '@shared/business-date';
import type { PriceTier, TierPrice } from '@shared/catalog';
import {
  allocateCheckoutLevelDiscounts,
  computeKangmeiSales,
  DEFAULT_KANGMEI_RULES,
  formatRateBp,
  isOrderCountableForVolume,
  KANGMEI_BASE_KINDS,
  KANGMEI_LINE_SOURCE_LABELS,
  KANGMEI_LINE_SOURCES,
  KANGMEI_MAX_CATEGORY_RULES,
  KANGMEI_MAX_ITEM_RULES,
  KANGMEI_MAX_PRICE_TIERS,
  KANGMEI_MAX_RATE_BP,
  KANGMEI_MAX_VOLUME_TIERS,
  KANGMEI_ROOM_ADD_MODES,
  KANGMEI_RULE_MODES,
  KANGMEI_VOLUME_CALCS,
  KANGMEI_VOLUME_COMBINES,
  KANGMEI_VOLUME_PERIODS,
  normalizeKangmeiRules,
  unsettledBusinessDate,
  validateKangmeiRules,
  type CheckoutDiscountPayment,
  type CheckoutGroupBuyOffset,
  type CheckoutLineForAlloc,
  type ComputedKangmeiLine,
  type KangmeiCommissionRules,
  type KangmeiCommissionSettings,
  type KangmeiLineSource,
  type KangmeiOrderEval,
  type KangmeiRuleCatalogItem,
  type KangmeiRuleOpLookup,
  type KangmeiRuleVersion,
  type KangmeiSalesSummary,
  type KangmeiStaffDetailResult,
  type KangmeiStaffProfile,
  type RawKangmeiOrderLine,
} from '@shared/kangmei-sales';
import { formatAmount } from '@shared/money';
import { readSnapshot, type Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Deps } from '../lib/context';
import { csvReply, toCsv } from '../lib/csv';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { lockSettings } from '../lib/rule-settings';
import { currentStoreId, DEFAULT_STORE_ID, storeIn } from '../lib/store-context';
import { parse } from '../lib/validate';
import { pricesColumn } from './pricing';
import { reportClock, reportPeriod } from './reports';
import { loadSettings } from './settings';

interface RuleVersionRow {
  id: number;
  storeId: number;
  rules: KangmeiCommissionRules;
  effectiveAt: string;
  note: string;
  createdByName: string | null;
}

const rateBpSchema = z.number().int('比例最多两位小数').min(0, '比例不能为负').max(KANGMEI_MAX_RATE_BP, '比例不能超过 100%');
const nonNegCents = z.number().int('金额请填到分').min(0, '金额不能为负').max(100_000_000, '金额过大');

export const KangmeiRulesSchema = z.object({
  commissionEnabled: z.boolean().default(true),
  mode: z.enum(KANGMEI_RULE_MODES),
  baseKind: z.enum(KANGMEI_BASE_KINDS),
  volumeCalc: z.enum(KANGMEI_VOLUME_CALCS),
  volumePeriod: z.enum(KANGMEI_VOLUME_PERIODS),
  volumeCombine: z.enum(KANGMEI_VOLUME_COMBINES),
  roomAddSellerMode: z.enum(KANGMEI_ROOM_ADD_MODES),
  volumeMinUnitPrice: nonNegCents,
  defaultRateBp: rateBpSchema,
  maxRateBp: rateBpSchema,
  itemRules: z
    .array(z.object({ itemId: z.number().int().positive(), rateBp: rateBpSchema, countForVolume: z.boolean().default(true) }))
    .max(KANGMEI_MAX_ITEM_RULES, `指定项目最多 ${KANGMEI_MAX_ITEM_RULES} 项`)
    .default([]),
  categoryRules: z
    .array(z.object({ category: z.string().trim().min(1).max(40), rateBp: rateBpSchema, countForVolume: z.boolean().default(true) }))
    .max(KANGMEI_MAX_CATEGORY_RULES, `项目分类最多 ${KANGMEI_MAX_CATEGORY_RULES} 项`)
    .default([]),
  priceTiers: z
    .array(z.object({ minCents: nonNegCents, maxCents: nonNegCents.nullable(), rateBp: rateBpSchema }))
    .max(KANGMEI_MAX_PRICE_TIERS, `价格区间最多 ${KANGMEI_MAX_PRICE_TIERS} 档`)
    .default([]),
  volumeTiers: z
    .array(
      z.object({
        minCount: z.number().int().min(1).max(100_000),
        maxCount: z.number().int().min(1).max(100_000).nullable(),
        rateBp: rateBpSchema,
        label: z.string().trim().max(20).default(''),
      }),
    )
    .max(KANGMEI_MAX_VOLUME_TIERS, `出单量阶梯最多 ${KANGMEI_MAX_VOLUME_TIERS} 档`)
    .default([]),
});

const SaveRulesInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  expectedVersionId: z.number().int().positive().nullable().optional(),
  rules: KangmeiRulesSchema,
  note: z.string().trim().max(100, '说明最多 100 字').default(''),
});

const OpKeyParams = z.object({
  key: z.uuid('操作编号格式不正确'),
});

const SimulateInput = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  rules: KangmeiRulesSchema,
});

const FilterQuery = z.object({
  category: z.string().trim().max(40).optional(),
  itemIds: z
    .string()
    .regex(/^\d{1,12}(,\d{1,12}){0,199}$/, '指定的项目编号不正确')
    .optional(),
  minPrice: z.coerce.number().int().min(0).max(100_000_000).optional(),
  maxPrice: z.coerce.number().int().min(0).max(100_000_000).optional(),
  source: z.enum(KANGMEI_LINE_SOURCES).optional(),
  simulateVersionId: z.coerce.number().int().positive().optional(),
});

const ExportQuery = FilterQuery.extend({
  kind: z.enum(['summary', 'lines', 'items']).default('summary'),
  sellers: z.string().trim().max(2000).optional(),
});

// ───────────────────────── 规则版本读写 ─────────────────────────

async function loadRuleVersions(db: Db, storeId: number): Promise<RuleVersionRow[]> {
  return db<RuleVersionRow[]>`
    SELECT v.id, v.store_id::int AS store_id, v.rules, v.effective_at, v.note, s.display_name AS created_by_name
    FROM kangmei_commission_rule_versions v
    LEFT JOIN staff s ON s.id = v.created_by
    WHERE v.store_id = ${storeId}
    ORDER BY v.effective_at, v.id`;
}

function rulesAt(list: readonly RuleVersionRow[], at: Date): { rules: KangmeiCommissionRules; versionId: number | null } {
  let pick: RuleVersionRow | undefined;
  const ts = at.getTime();
  for (const v of list) if (new Date(v.effectiveAt).getTime() <= ts) pick = v;
  return pick ? { rules: normalizeKangmeiRules(pick.rules), versionId: Number(pick.id) } : { rules: DEFAULT_KANGMEI_RULES, versionId: null };
}

async function loadKangmeiCatalog(db: Db): Promise<{ items: KangmeiRuleCatalogItem[]; categories: string[] }> {
  const rows = await db<{ id: number; name: string; category: string; price: number; prices: TierPrice[] | null }[]>`
    SELECT i.id, i.name, i.category, i.price, ${pricesColumn(db)} AS prices
    FROM service_items i
    WHERE i.active AND i.dish_deleted_at IS NULL AND i.technician_required
    ORDER BY i.sort_order, i.id`;
  const items: KangmeiRuleCatalogItem[] = rows.map((r) => {
    const tiers = Array.isArray(r.prices) ? r.prices : [];
    const findTier = (t: PriceTier) => tiers.find((x) => x.tier === t)?.price ?? null;
    return {
      id: Number(r.id),
      name: r.name,
      category: r.category || '未分类',
      priceCents: Number(r.price),
      professionalCents: findTier('professional'),
      premiumCents: findTier('premium'),
    };
  });
  const categories = [...new Set(items.map((x) => x.category))];
  return { items, categories };
}

export async function kangmeiCommissionSettings(db: Db): Promise<KangmeiCommissionSettings> {
  const list = await loadRuleVersions(db, currentStoreId());
  const toVer = (v: RuleVersionRow): KangmeiRuleVersion => ({
    id: Number(v.id),
    rules: normalizeKangmeiRules(v.rules),
    effectiveAt: new Date(v.effectiveAt).toISOString(),
    note: v.note,
    createdByName: v.createdByName,
  });
  const latest = list.at(-1);
  const { items, categories } = await loadKangmeiCatalog(db);
  return {
    current: latest ? toVer(latest) : { id: null, rules: DEFAULT_KANGMEI_RULES, effectiveAt: null, note: '默认规则（待确认）', createdByName: null },
    history: list.slice(-20).reverse().map(toVer),
    items,
    categories,
  };
}

// ───────────────────────── 康美部员工名册与别名归并 ─────────────────────────

interface RosterResolution {
  roster: KangmeiStaffProfile[];
  aliasToKey: Map<string, string>;
}

const normAlias = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** 加载本店康美部员工名册（仅康美部；把工号 emp_no 与登录名 username 归并到同一位员工下） */
async function loadKangmeiRoster(db: Db): Promise<RosterResolution> {
  const storeId = currentStoreId();
  const staffRows = await db<
    {
      id: number;
      username: string;
      displayName: string;
      position: string | null;
      active: boolean;
      profileEmpNo: string | null;
      canteenEmpNo: string | null;
      canteenUsername: string | null;
    }[]
  >`
    SELECT s.id, s.username, s.display_name, s.position, s.active,
           pf.emp_no AS profile_emp_no, ce.emp_no AS canteen_emp_no, ce.username AS canteen_username
    FROM staff s
    LEFT JOIN departments d ON d.id = s.department_id
    LEFT JOIN staff_profiles pf ON pf.staff_id = s.id
    LEFT JOIN staffmp_canteen_links lk ON lk.staff_id = s.id
    LEFT JOIN canteen_employees ce ON ce.id = lk.employee_id
    WHERE NOT s.system
      AND (s.position IN ('kangmei.lead', 'kangmei.staff') OR 'kangmei' = ANY(s.duties) OR d.name = '康美部')
      AND (
        EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = s.id AND ss.store_id = ${storeId})
        OR (NOT EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = s.id) AND ${storeId} = ${DEFAULT_STORE_ID})
      )
    ORDER BY s.active DESC, s.id`;

  const roster: KangmeiStaffProfile[] = [];
  const aliasToKey = new Map<string, string>();
  const usedCanteenEmpNos = new Set<string>();

  for (const s of staffRows) {
    const empNo = (s.canteenEmpNo || s.profileEmpNo || '').trim().toUpperCase();
    const sellerKey = empNo ? empNo.toLowerCase() : s.username.trim().toLowerCase();
    const sellerNo = empNo || s.username.trim();
    const title = s.position === 'kangmei.lead' ? '康美部负责人' : '康美部员工';
    roster.push({ sellerKey, sellerNo, name: s.displayName || sellerNo, title, active: s.active });
    for (const alias of [s.username, s.profileEmpNo, s.canteenEmpNo, s.canteenUsername]) {
      const k = normAlias(alias);
      if (k) aliasToKey.set(k, sellerKey);
    }
    if (s.canteenEmpNo) usedCanteenEmpNos.add(s.canteenEmpNo.toUpperCase());
  }

  // 独立在员工名单（canteen_employees）中归属「康美部」、尚未绑定系统账号的员工也纳入
  const extraCanteen = await db<{ empNo: string; name: string; username: string | null; active: boolean }[]>`
    SELECT ce.emp_no, ce.name, ce.username, ce.active
    FROM canteen_employees ce
    JOIN departments d ON d.id = ce.department_id
    WHERE d.name = '康美部'
    ORDER BY ce.active DESC, ce.id`;
  for (const ce of extraCanteen) {
    const upper = ce.empNo.trim().toUpperCase();
    if (usedCanteenEmpNos.has(upper) || aliasToKey.has(normAlias(upper))) continue;
    const sellerKey = upper.toLowerCase();
    roster.push({ sellerKey, sellerNo: upper, name: ce.name, title: '康美部员工', active: ce.active });
    aliasToKey.set(normAlias(upper), sellerKey);
    if (ce.username) aliasToKey.set(normAlias(ce.username), sellerKey);
  }

  return { roster, aliasToKey };
}

// ───────────────────────── 出单明细查询（绝不读取 room_credit_marks） ─────────────────────────

interface DbOrderRow {
  sign: 1 | -1;
  checkoutId: number | null;
  checkoutNo: string | null;
  checkoutAt: Date | string;
  businessDate: string;
  /** 正向结账原本所在的营业日（反结账 -1 行用它定位原周期，精准还原原单提成） */
  origBusinessDate: string;
  lineId: number;
  tagCode: string;
  roomLabel: string;
  itemId: number | null;
  itemName: string;
  category: string | null;
  tier: PriceTier | null;
  unitPrice: number;
  quantity: number;
  listAmount: number;
  netAmount: number;
  postedAt: Date | string;
  sessionId: number | null;
  clockExtension: boolean;
  regSessionId: number | null;
  regKind: string | null;
  regSellerNo: string | null;
  regSellerName: string | null;
  overrideSellerNo: string | null;
  overrideSellerName: string | null;
  posterUsername: string | null;
  posterName: string | null;
  isBatchArrange: boolean;
}

/** 为已结账明细叠加分摊结账单级优惠（整单 discount、会员折扣 member_discount、门店券 store_coupon），更新 row.netAmount */
async function applyCheckoutDiscounts(db: Db, rows: DbOrderRow[]): Promise<void> {
  const checkoutAtById = new Map<number, Date>();
  for (const r of rows) {
    if (r.checkoutId !== null) {
      const id = Number(r.checkoutId);
      if (!checkoutAtById.has(id)) checkoutAtById.set(id, new Date(r.checkoutAt));
    }
  }
  const checkoutIds = [...checkoutAtById.keys()];
  if (checkoutIds.length === 0) return;

  const payRows = await db<{ checkoutId: number; method: 'discount' | 'member_discount' | 'store_coupon'; amount: number; couponLines: number[] | null }[]>`
    SELECT checkout_id, method, amount, coupon_lines
    FROM checkout_payments
    WHERE checkout_id IN ${db(checkoutIds)}
      AND method IN ('discount', 'member_discount', 'store_coupon')
      AND amount > 0
    ORDER BY checkout_id, id`;
  if (payRows.length === 0) return;

  const paymentsByCheckout = new Map<number, CheckoutDiscountPayment[]>();
  for (const p of payRows) {
    const cid = Number(p.checkoutId);
    const list = paymentsByCheckout.get(cid) ?? [];
    list.push({
      method: p.method,
      amount: Number(p.amount),
      lineIds: Array.isArray(p.couponLines) ? p.couponLines.map(Number) : null,
    });
    paymentsByCheckout.set(cid, list);
  }
  const affectedIds = [...paymentsByCheckout.keys()];

  const allLines = await db<{ checkoutId: number; lineId: number; listAmount: number; afterLineDiscount: number }[]>`
    SELECT k.id AS checkout_id, l.id AS line_id, l.amount AS list_amount,
           greatest(0, l.amount - coalesce((
             SELECT d.list_amount - d.final_amount FROM bill_line_discounts d
             WHERE d.line_id = l.id AND d.created_at <= k.created_at AND (d.revoked_at IS NULL OR d.revoked_at > k.created_at)
             ORDER BY d.id DESC LIMIT 1
           ), 0))::int AS after_line_discount
    FROM checkouts k
    JOIN checkout_bills cb ON cb.checkout_id = k.id
    JOIN bill_lines l ON l.bill_id = cb.bill_id AND l.posted_at <= k.created_at AND (l.voided_at IS NULL OR l.voided_at > k.created_at)
    WHERE k.id IN ${db(affectedIds)}
    ORDER BY k.id, l.id`;

  const linesByCheckout = new Map<number, CheckoutLineForAlloc[]>();
  for (const l of allLines) {
    const cid = Number(l.checkoutId);
    const list = linesByCheckout.get(cid) ?? [];
    list.push({ lineId: Number(l.lineId), listAmount: Number(l.listAmount), afterLineDiscount: Number(l.afterLineDiscount) });
    linesByCheckout.set(cid, list);
  }

  const gbRows = await db<{ checkoutId: number; amount: number; boundLineIds: number[] | null }[]>`
    SELECT gb.checkout_id, gb.amount, gb.bound_line_ids
    FROM group_buy_coupons gb
    JOIN checkouts k ON k.id = gb.checkout_id
    WHERE gb.checkout_id IN ${db(affectedIds)}
      AND gb.bound_line_ids IS NOT NULL
      AND gb.registered_at <= k.created_at
      AND (gb.voided_at IS NULL OR gb.voided_at > k.created_at)
    ORDER BY gb.checkout_id, gb.id`;
  const gbByCheckout = new Map<number, CheckoutGroupBuyOffset[]>();
  for (const g of gbRows) {
    if (!Array.isArray(g.boundLineIds) || g.boundLineIds.length === 0) continue;
    const cid = Number(g.checkoutId);
    const list = gbByCheckout.get(cid) ?? [];
    list.push({ amount: Number(g.amount), lineIds: g.boundLineIds.map(Number) });
    gbByCheckout.set(cid, list);
  }

  const netByCheckoutLine = new Map<string, number>();
  for (const cid of affectedIds) {
    const alloc = allocateCheckoutLevelDiscounts(linesByCheckout.get(cid) ?? [], paymentsByCheckout.get(cid) ?? [], gbByCheckout.get(cid) ?? []);
    for (const [lineId, net] of alloc.entries()) netByCheckoutLine.set(`${cid}:${lineId}`, net);
  }

  for (const r of rows) {
    if (r.checkoutId === null) continue;
    const key = `${Number(r.checkoutId)}:${Number(r.lineId)}`;
    const net = netByCheckoutLine.get(key);
    if (net !== undefined) r.netAmount = net;
  }
}

/** 查询区间内已结账（+1）与反结账冲回（-1）的康美项目出单明细（绝不触碰技师侧 room_credit_marks） */
async function loadSettledOrderRows(db: Db, from: string, to: string): Promise<DbOrderRow[]> {
  const rows = await db<DbOrderRow[]>`
    WITH k AS (
      SELECT id, checkout_no, created_at, business_date, business_date AS orig_business_date, 1 AS sign, store_id
      FROM checkouts
      WHERE business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
      UNION ALL
      SELECT id, checkout_no, created_at, void_business_date AS business_date, business_date AS orig_business_date, -1 AS sign, store_id
      FROM checkouts
      WHERE void_business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 'store_id')}
    )
    SELECT k.sign, k.id AS checkout_id, k.checkout_no, k.created_at AS checkout_at,
           k.business_date::text AS business_date, k.orig_business_date::text AS orig_business_date,
           l.id AS line_id, h.code AS tag_code, coalesce(sp.bed_no, sp.code, '') AS room_label,
           l.item_id, l.name AS item_name, i.category, l.tier, l.unit_price, l.quantity,
           l.amount AS list_amount,
           greatest(0, l.amount - coalesce((
             SELECT d.list_amount - d.final_amount FROM bill_line_discounts d
             WHERE d.line_id = l.id AND d.created_at <= k.created_at AND (d.revoked_at IS NULL OR d.revoked_at > k.created_at)
             ORDER BY d.id DESC LIMIT 1
           ), 0))::int AS net_amount,
           l.posted_at, l.session_id, l.clock_extension,
           r.session_id AS reg_session_id, r.kind AS reg_kind, r.seller_no AS reg_seller_no, r.seller_name AS reg_seller_name,
           bls.seller_no AS override_seller_no, bls.seller_name AS override_seller_name,
           poster.username AS poster_username, poster.display_name AS poster_name,
           EXISTS (SELECT 1 FROM audit_logs a WHERE a.action = 'room_center_batch_register' AND a.store_id = k.store_id AND a.created_at BETWEEN r.opened_at - interval '2 seconds' AND r.opened_at + interval '2 seconds' AND a.staff_id = r.opened_by) AS is_batch_arrange
    FROM k
    JOIN checkout_bills cb ON cb.checkout_id = k.id
    JOIN bill_lines l ON l.bill_id = cb.bill_id AND l.posted_at <= k.created_at AND (l.voided_at IS NULL OR l.voided_at > k.created_at)
    JOIN visits v ON v.id = cb.visit_id
    JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN service_items i ON i.id = l.item_id
    LEFT JOIN bill_line_sellers bls ON bls.bill_line_id = l.id
    LEFT JOIN LATERAL (
      SELECT rr.id, rr.space_id, rr.session_id, rr.kind, rr.seller_no, rr.seller_name, rr.opened_at, rr.opened_by
      FROM room_registrations rr
      WHERE rr.visit_id = v.id
        AND (
          (l.session_id IS NOT NULL AND rr.session_id = l.session_id)
          OR rr.opened_at <= l.posted_at + interval '5 seconds'
        )
      ORDER BY coalesce(l.session_id IS NOT NULL AND rr.session_id = l.session_id, false) DESC, rr.opened_at DESC, rr.id DESC
      LIMIT 1
    ) r ON true
    LEFT JOIN spaces sp ON sp.id = r.space_id
    LEFT JOIN staff poster ON poster.id = l.posted_by
    WHERE (l.source = 'therapist' OR coalesce(i.technician_required, false))
      AND (bls.id IS NOT NULL OR r.id IS NOT NULL)
    ORDER BY k.business_date, k.created_at, k.id, l.id`;
  await applyCheckoutDiscounts(db, rows);
  return rows;
}

/** 查询本店在店未结账的有效康美项目出单明细（绝不触碰已结账单与技师提成人表） */
async function loadUnsettledOrderRows(db: Db): Promise<DbOrderRow[]> {
  return db<DbOrderRow[]>`
    SELECT 1 AS sign, NULL::bigint AS checkout_id, NULL::text AS checkout_no, l.posted_at AS checkout_at,
           ''::text AS business_date, ''::text AS orig_business_date,
           l.id AS line_id, h.code AS tag_code, coalesce(sp.bed_no, sp.code, '') AS room_label,
           l.item_id, l.name AS item_name, i.category, l.tier, l.unit_price, l.quantity,
           l.amount AS list_amount,
           greatest(0, l.amount - coalesce((
             SELECT d.list_amount - d.final_amount FROM bill_line_discounts d
             WHERE d.line_id = l.id AND d.status = 'active'
             ORDER BY d.id DESC LIMIT 1
           ), 0))::int AS net_amount,
           l.posted_at, l.session_id, l.clock_extension,
           r.session_id AS reg_session_id, r.kind AS reg_kind, r.seller_no AS reg_seller_no, r.seller_name AS reg_seller_name,
           bls.seller_no AS override_seller_no, bls.seller_name AS override_seller_name,
           poster.username AS poster_username, poster.display_name AS poster_name,
           false AS is_batch_arrange
    FROM bill_lines l
    JOIN visits v ON v.bill_id = l.bill_id
    JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN service_items i ON i.id = l.item_id
    LEFT JOIN bill_line_sellers bls ON bls.bill_line_id = l.id
    LEFT JOIN LATERAL (
      SELECT rr.id, rr.space_id, rr.session_id, rr.kind, rr.seller_no, rr.seller_name, rr.opened_at, rr.opened_by
      FROM room_registrations rr
      WHERE rr.visit_id = v.id
        AND (
          (l.session_id IS NOT NULL AND rr.session_id = l.session_id)
          OR rr.opened_at <= l.posted_at + interval '5 seconds'
        )
      ORDER BY coalesce(l.session_id IS NOT NULL AND rr.session_id = l.session_id, false) DESC, rr.opened_at DESC, rr.id DESC
      LIMIT 1
    ) r ON true
    LEFT JOIN spaces sp ON sp.id = r.space_id
    LEFT JOIN staff poster ON poster.id = l.posted_by
    WHERE v.status = 'open'
      AND v.store_id = ${currentStoreId()}
      AND l.status = 'active'
      AND (l.source = 'therapist' OR coalesce(i.technician_required, false))
      AND (bls.id IS NOT NULL OR r.id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1 FROM checkout_bills cb JOIN checkouts k ON k.id = cb.checkout_id
        WHERE cb.bill_id = l.bill_id AND k.voided_at IS NULL AND l.posted_at <= k.created_at
      )
    ORDER BY l.posted_at, l.id`;
}

/** 判定明细归属出单员与来源标签：优先 bill_line_sellers 独立指定，否则按规则继承首单开单员或操作人 */
function resolveRowSeller(
  row: DbOrderRow,
  rules: KangmeiCommissionRules,
  aliasToKey: ReadonlyMap<string, string>,
  rosterByKey: ReadonlyMap<string, KangmeiStaffProfile>,
): { sellerKey: string; sellerNo: string; sellerName: string; source: KangmeiLineSource } | null {
  const isPrimarySession = row.regSessionId !== null && row.sessionId !== null && Number(row.regSessionId) === Number(row.sessionId) && !row.clockExtension;
  let rawNo: string | null = null;
  let source: KangmeiLineSource;

  if (row.overrideSellerNo) {
    rawNo = row.overrideSellerNo;
    source = row.clockExtension ? 'extend_override' : 'add_override';
  } else if (!isPrimarySession && (row.clockExtension || (row.regSessionId !== null && row.sessionId !== null && Number(row.regSessionId) !== Number(row.sessionId)))) {
    rawNo = rules.roomAddSellerMode === 'operator' ? row.posterUsername || row.regSellerNo : row.regSellerNo;
    source = row.clockExtension ? 'extend_inherit' : 'add_inherit';
  } else {
    rawNo = row.regSellerNo;
    if (row.regKind === 'backfill') source = 'backfill';
    else source = row.isBatchArrange ? 'arrange' : 'room_open';
  }

  const key = aliasToKey.get(normAlias(rawNo));
  if (!key) return null;
  const profile = rosterByKey.get(key);
  if (!profile) return null;
  return { sellerKey: key, sellerNo: profile.sellerNo, sellerName: profile.name, source };
}

export interface KangmeiSalesFilter {
  category?: string;
  itemIds?: number[];
  minPrice?: number;
  maxPrice?: number;
  source?: KangmeiLineSource;
}

function matchesFilter(line: ComputedKangmeiLine, f: KangmeiSalesFilter): boolean {
  if (f.category && line.category !== f.category) return false;
  if (f.itemIds && f.itemIds.length > 0 && (line.itemId === null || !f.itemIds.includes(line.itemId))) return false;
  if (f.minPrice !== undefined && line.unitPrice < f.minPrice) return false;
  if (f.maxPrice !== undefined && line.unitPrice > f.maxPrice) return false;
  if (f.source && line.source !== f.source) return false;
  return true;
}

function hasFilter(f: KangmeiSalesFilter): boolean {
  return !!(f.category || (f.itemIds && f.itemIds.length > 0) || f.minPrice !== undefined || f.maxPrice !== undefined || f.source);
}

/** 构造已应用筛选条件的汇总视图（保持员工的周期阶梯档位与全月有效出单一致，不因筛选单分类而失真） */
function applyDisplayFilters(full: { summary: KangmeiSalesSummary; linesBySeller: Map<string, ComputedKangmeiLine[]> }, filter: KangmeiSalesFilter, roster: readonly KangmeiStaffProfile[]) {
  if (!hasFilter(filter)) return full;
  const filteredBySeller = new Map<string, ComputedKangmeiLine[]>();
  const oldStaffByKey = new Map(full.summary.staffRows.map((s) => [s.sellerKey, s]));
  const staffMap = new Map<string, (typeof full.summary.staffRows)[number]>();
  const itemMap = new Map<string, (typeof full.summary.itemRows)[number]>();
  const catMap = new Map<string, { orderCount: number; amount: number; commission: number }>();

  const ensureStaff = (k: string) => {
    const had = staffMap.get(k);
    if (had) return had;
    const base = oldStaffByKey.get(k)!;
    const row = {
      ...base,
      orderCount: 0,
      designatedCount: 0,
      amount: 0,
      designatedAmount: 0,
      priceTierAmount: 0,
      baseCommission: 0,
      bonusCommission: 0,
      totalCommission: 0,
      avgRateBp: 0,
      unsettled: { orderCount: 0, amount: 0, baseCommission: 0, bonusCommission: 0, totalCommission: 0 },
    };
    staffMap.set(k, row);
    return row;
  };
  for (const p of roster) if (p.active && oldStaffByKey.has(p.sellerKey)) ensureStaff(p.sellerKey);

  let voidCount = 0;
  let highPriceAmount = 0;
  let maxEffectiveRateBp = 0;
  let designatedCount = 0;
  let designatedAmount = 0;
  let priceTierCount = 0;
  let priceTierAmount = 0;

  for (const [sellerKey, lines] of full.linesBySeller.entries()) {
    const kept = lines.filter((l) => matchesFilter(l, filter));
    filteredBySeller.set(sellerKey, kept);
    for (const l of kept) {
      const s = ensureStaff(sellerKey);
      if (l.settled) {
        if (l.sign === -1) voidCount += 1;
        s.orderCount += l.sign;
        s.amount += l.baseAmount;
        s.baseCommission += l.baseCommission;
        s.bonusCommission += l.bonusCommission;
        s.totalCommission += l.totalCommission;
        if (l.baseMatch === 'item' || l.baseMatch === 'category') {
          s.designatedCount += l.sign;
          s.designatedAmount += l.baseAmount;
          designatedCount += l.sign;
          designatedAmount += l.baseAmount;
        } else {
          s.priceTierAmount += l.baseAmount;
          priceTierCount += l.sign;
          priceTierAmount += l.baseAmount;
        }
        if (l.unitPrice >= 100_000) highPriceAmount += l.baseAmount;
        if (l.sign === 1 && l.effectiveRateBp > maxEffectiveRateBp) maxEffectiveRateBp = l.effectiveRateBp;

        const ik = l.itemId !== null ? `id:${l.itemId}` : `name:${l.itemName}`;
        const ir = itemMap.get(ik) ?? {
          itemId: l.itemId,
          itemName: l.itemName,
          category: l.category || '未分类',
          orderCount: 0,
          amount: 0,
          totalCommission: 0,
          avgRateBp: 0,
          unsettledCount: 0,
          unsettledCommission: 0,
        };
        ir.orderCount += l.sign;
        ir.amount += l.baseAmount;
        ir.totalCommission += l.totalCommission;
        itemMap.set(ik, ir);

        const ck = l.category || '未分类';
        const cr = catMap.get(ck) ?? { orderCount: 0, amount: 0, commission: 0 };
        cr.orderCount += l.sign;
        cr.amount += l.baseAmount;
        cr.commission += l.totalCommission;
        catMap.set(ck, cr);
      } else {
        s.unsettled.orderCount += 1;
        s.unsettled.amount += l.baseAmount;
        s.unsettled.baseCommission += l.baseCommission;
        s.unsettled.bonusCommission += l.bonusCommission;
        s.unsettled.totalCommission += l.totalCommission;

        const ik = l.itemId !== null ? `id:${l.itemId}` : `name:${l.itemName}`;
        const ir = itemMap.get(ik) ?? {
          itemId: l.itemId,
          itemName: l.itemName,
          category: l.category || '未分类',
          orderCount: 0,
          amount: 0,
          totalCommission: 0,
          avgRateBp: 0,
          unsettledCount: 0,
          unsettledCommission: 0,
        };
        ir.unsettledCount += 1;
        ir.unsettledCommission += l.totalCommission;
        itemMap.set(ik, ir);
      }
    }
  }

  let orderCount = 0;
  let amount = 0;
  let baseCommission = 0;
  let bonusCommission = 0;
  let totalCommission = 0;
  let unsettledOrderCount = 0;
  let unsettledAmount = 0;
  let unsettledCommission = 0;
  let tieredStaffCount = 0;

  const staffRows = [...staffMap.values()].map((s) => {
    s.avgRateBp = s.amount > 0 ? Math.round((s.totalCommission * 10_000) / s.amount) : 0;
    if (s.tierRateBp > 0 && s.orderCount > 0) tieredStaffCount += 1;
    orderCount += s.orderCount;
    amount += s.amount;
    baseCommission += s.baseCommission;
    bonusCommission += s.bonusCommission;
    totalCommission += s.totalCommission;
    unsettledOrderCount += s.unsettled.orderCount;
    unsettledAmount += s.unsettled.amount;
    unsettledCommission += s.unsettled.totalCommission;
    return s;
  });
  staffRows.sort((a, b) => b.totalCommission - a.totalCommission || b.amount - a.amount || a.sellerNo.localeCompare(b.sellerNo));

  const itemRows = [...itemMap.values()]
    .map((x) => ({ ...x, avgRateBp: x.amount > 0 ? Math.round((x.totalCommission * 10_000) / x.amount) : 0 }))
    .sort((a, b) => b.amount - a.amount || b.orderCount - a.orderCount);
  const categories = [...catMap.entries()]
    .map(([category, v]) => ({ category, orderCount: v.orderCount, amount: v.amount, commission: v.commission, shareBp: amount > 0 ? Math.round((v.amount * 10_000) / amount) : 0 }))
    .sort((a, b) => b.amount - a.amount);

  return {
    summary: {
      ...full.summary,
      totals: {
        ...full.summary.totals,
        orderCount,
        voidCount,
        amount,
        designatedCount,
        designatedAmount,
        priceTierCount,
        priceTierAmount,
        highPriceAmount,
        baseCommission,
        bonusCommission,
        totalCommission,
        avgRateBp: amount > 0 ? Math.round((totalCommission * 10_000) / amount) : 0,
        tieredStaffCount,
        maxEffectiveRateBp,
        unsettledOrderCount,
        unsettledAmount,
        unsettledCommission,
      },
      staffRows,
      itemRows,
      categories,
    },
    linesBySeller: filteredBySeller,
  };
}

/** 纯日期字符串前一天（YYYY-MM-DD → YYYY-MM-DD） */
function prevDayStr(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! - 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/** 某营业日所在自然月的最后一天（YYYY-MM-DD） */
function monthEndStr(ymd: string): string {
  const [y, m] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m!, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/** 将 DB 行转为引擎输入行 */
function toRawSettledLines(
  rows: readonly DbOrderRow[],
  versions: readonly RuleVersionRow[],
  overrideRules: KangmeiCommissionRules | null,
  aliasToKey: ReadonlyMap<string, string>,
  rosterByKey: ReadonlyMap<string, KangmeiStaffProfile>,
  reversals?: ReadonlyMap<string, KangmeiOrderEval>,
): RawKangmeiOrderLine[] {
  const out: RawKangmeiOrderLine[] = [];
  for (const row of rows) {
    const picked = overrideRules ? { rules: overrideRules, versionId: null } : rulesAt(versions, new Date(row.checkoutAt));
    const resolved = resolveRowSeller(row, picked.rules, aliasToKey, rosterByKey);
    if (!resolved) continue;
    const checkoutId = row.checkoutId === null ? null : Number(row.checkoutId);
    const lineId = Number(row.lineId);
    const clKey = `${checkoutId ?? 0}:${lineId}`;
    out.push({
      sign: row.sign,
      settled: true,
      checkoutId,
      checkoutNo: row.checkoutNo,
      checkoutAt: new Date(row.checkoutAt).toISOString(),
      businessDate: row.businessDate,
      lineId,
      tagCode: row.tagCode,
      roomLabel: row.roomLabel,
      sellerKey: resolved.sellerKey,
      sellerNo: resolved.sellerNo,
      sellerName: resolved.sellerName,
      source: resolved.source,
      itemId: row.itemId === null ? null : Number(row.itemId),
      itemName: row.itemName,
      category: row.category || '未分类',
      tier: row.tier,
      unitPrice: Number(row.unitPrice),
      quantity: Number(row.quantity),
      listAmount: Number(row.listAmount),
      netAmount: Number(row.netAmount),
      postedAt: new Date(row.postedAt).toISOString(),
      ruleVersionId: picked.versionId,
      rules: picked.rules,
      ...(row.sign === -1 && reversals?.has(clKey) ? { reversalOf: reversals.get(clKey) } : {}),
    });
  }
  return out;
}

/**
 * 为跨窗反结账冲回行恢复原正向结账单在原周期实际算得的提成与序号（防止跨月/跨期反结账按冲回当期空桶少扣阶梯加成）。
 * 仅在当前窗口存在未配对 -1 行时触发，常态下零额外查询。
 */
async function resolveCrossWindowReversals(params: {
  db: Db;
  from: string;
  settledDb: readonly DbOrderRow[];
  versions: readonly RuleVersionRow[];
  activeRules: KangmeiCommissionRules;
  activeVersionId: number | null;
  simulated: boolean;
  overrideRules: KangmeiCommissionRules | null;
  roster: readonly KangmeiStaffProfile[];
  aliasToKey: ReadonlyMap<string, string>;
  rosterByKey: ReadonlyMap<string, KangmeiStaffProfile>;
}): Promise<Map<string, KangmeiOrderEval>> {
  const { db, from, settledDb, versions, activeRules, activeVersionId, simulated, overrideRules, roster, aliasToKey, rosterByKey } = params;
  const netByKey = new Map<string, number>();
  for (const r of settledDb) {
    const k = `${r.checkoutId ?? 0}:${r.lineId}`;
    netByKey.set(k, (netByKey.get(k) ?? 0) + r.sign);
  }
  const unpairedVoids = settledDb.filter((r) => r.sign === -1 && (netByKey.get(`${r.checkoutId ?? 0}:${r.lineId}`) ?? 0) < 0);
  if (unpairedVoids.length === 0) return new Map();

  // 按原结账单的周期聚合成最少查询区间（截止到本次查询窗前一天，确保反映原单在本次冲回之前的真实计提）
  const priorLimit = prevDayStr(from);
  const periods = new Map<string, { pFrom: string; pTo: string; keys: Set<string> }>();
  for (const v of unpairedVoids) {
    const picked = overrideRules ? { rules: overrideRules } : rulesAt(versions, new Date(v.checkoutAt));
    const origDate = v.origBusinessDate || v.businessDate;
    let pFrom = origDate;
    let pTo = origDate;
    if (picked.rules.volumePeriod === 'month') {
      pFrom = `${origDate.slice(0, 8)}01`;
      const mEnd = monthEndStr(origDate);
      pTo = mEnd < priorLimit ? mEnd : priorLimit;
    }
    if (pTo < pFrom) pTo = pFrom;
    const pk = `${pFrom}..${pTo}`;
    const entry = periods.get(pk) ?? { pFrom, pTo, keys: new Set<string>() };
    entry.keys.add(`${v.checkoutId ?? 0}:${v.lineId}`);
    periods.set(pk, entry);
  }

  const out = new Map<string, KangmeiOrderEval>();
  for (const { pFrom, pTo, keys } of periods.values()) {
    const origRows = await loadSettledOrderRows(db, pFrom, pTo);
    const rawOrig = toRawSettledLines(origRows, versions, overrideRules, aliasToKey, rosterByKey);
    const origComputed = computeKangmeiSales({
      from: pFrom,
      to: pTo,
      roster,
      settledLines: rawOrig,
      unsettledLines: [],
      activeRules,
      ruleVersionId: activeVersionId,
      simulated,
      overrideRules,
    });
    for (const lines of origComputed.linesBySeller.values()) {
      for (const l of lines) {
        if (l.sign !== 1 || !l.settled) continue;
        const k = `${l.checkoutId ?? 0}:${l.lineId}`;
        if (!keys.has(k)) continue;
        const rawMatch = rawOrig.find((x) => x.sign === 1 && `${x.checkoutId ?? 0}:${x.lineId}` === k);
        const ruleUsed = overrideRules ?? rawMatch?.rules ?? activeRules;
        out.set(k, {
          baseAmount: l.baseAmount,
          baseMatch: l.baseMatch,
          baseRateBp: l.baseRateBp,
          bonusRateBp: l.bonusRateBp,
          effectiveRateBp: l.effectiveRateBp,
          tierLabel: l.tierLabel,
          baseCommission: l.baseCommission,
          bonusCommission: l.bonusCommission,
          totalCommission: l.totalCommission,
          countForVolume: isOrderCountableForVolume(ruleUsed, { itemId: l.itemId, category: l.category, unitPrice: l.unitPrice }),
          formula: l.formula,
          orderRank: l.orderRank,
        });
      }
    }
  }
  return out;
}

/** 构造康美出单统计全量结果（单次只读快照） */
export async function computeKangmeiSalesReport(
  db: Db,
  params: {
    from: string;
    to: string;
    clock?: { tz: string; startHour: number };
    filter?: KangmeiSalesFilter;
    simulateRules?: KangmeiCommissionRules | null;
    simulateVersionId?: number;
  },
): Promise<{ summary: KangmeiSalesSummary; linesBySeller: Map<string, ComputedKangmeiLine[]> }> {
  const { from, to, filter = {} } = params;
  const storeId = currentStoreId();
  const [versions, { roster, aliasToKey }, settledDb, unsettledDb, settings] = await Promise.all([
    loadRuleVersions(db, storeId),
    loadKangmeiRoster(db),
    loadSettledOrderRows(db, from, to),
    loadUnsettledOrderRows(db),
    params.clock ? Promise.resolve(null) : loadSettings(db),
  ]);
  const storeClock = params.clock ?? { tz: DEFAULT_STORE_TIMEZONE, startHour: settings!.businessDayStartHour };
  const rosterByKey = new Map(roster.map((r) => [r.sellerKey, r]));

  const latest = versions.at(-1);
  const activeRules = latest ? normalizeKangmeiRules(latest.rules) : DEFAULT_KANGMEI_RULES;
  const activeVersionId = latest ? Number(latest.id) : null;

  let overrideRules: KangmeiCommissionRules | null = params.simulateRules ?? null;
  let simulated = overrideRules !== null;
  if (!overrideRules && params.simulateVersionId !== undefined) {
    const picked = versions.find((v) => Number(v.id) === params.simulateVersionId);
    if (!picked) throw badRequest('要试算的历史规则版本不存在');
    overrideRules = normalizeKangmeiRules(picked.rules);
    simulated = true;
  }

  // 若按自然月累计且查询起始日不是月初 1 号，预先算好本月 1 号到 from 前一天已累计的净有效出单数（严格复用 isOrderCountableForVolume，保证 countForVolume 排除项与正文完全一致）
  const effectiveForPeriod = overrideRules ?? activeRules;
  const priorCounts = new Map<string, number>();
  if (effectiveForPeriod.volumePeriod === 'month' && from.slice(8, 10) !== '01') {
    const monthStart = `${from.slice(0, 8)}01`;
    const priorTo = prevDayStr(from);
    if (priorTo >= monthStart) {
      const priorRows = await loadSettledOrderRows(db, monthStart, priorTo);
      for (const row of priorRows) {
        const picked = overrideRules ? { rules: overrideRules } : rulesAt(versions, new Date(row.checkoutAt));
        const resolved = resolveRowSeller(row, picked.rules, aliasToKey, rosterByKey);
        if (!resolved) continue;
        const countable = isOrderCountableForVolume(picked.rules, {
          itemId: row.itemId === null ? null : Number(row.itemId),
          category: row.category || '未分类',
          unitPrice: Number(row.unitPrice),
        });
        if (!countable) continue;
        const composite = `${resolved.sellerKey}::${row.businessDate.slice(0, 7)}`;
        priorCounts.set(composite, (priorCounts.get(composite) ?? 0) + row.sign);
      }
    }
  }

  const reversals = await resolveCrossWindowReversals({
    db,
    from,
    settledDb,
    versions,
    activeRules,
    activeVersionId,
    simulated,
    overrideRules,
    roster,
    aliasToKey,
    rosterByKey,
  });

  const settledLines = toRawSettledLines(settledDb, versions, overrideRules, aliasToKey, rosterByKey, reversals);
  const settledNetByLine = new Map<number, number>();
  for (const l of settledLines) settledNetByLine.set(l.lineId, (settledNetByLine.get(l.lineId) ?? 0) + l.sign);

  const unsettledLines: RawKangmeiOrderLine[] = [];
  for (const row of unsettledDb) {
    const lineId = Number(row.lineId);
    if ((settledNetByLine.get(lineId) ?? 0) > 0) continue;
    const bDate = unsettledBusinessDate(row.postedAt, storeClock);
    if (bDate < from || bDate > to) continue;
    const rules = overrideRules ?? activeRules;
    const resolved = resolveRowSeller(row, rules, aliasToKey, rosterByKey);
    if (!resolved) continue;
    unsettledLines.push({
      sign: 1,
      settled: false,
      checkoutId: null,
      checkoutNo: null,
      checkoutAt: new Date(row.postedAt).toISOString(),
      businessDate: bDate,
      lineId,
      tagCode: row.tagCode,
      roomLabel: row.roomLabel,
      sellerKey: resolved.sellerKey,
      sellerNo: resolved.sellerNo,
      sellerName: resolved.sellerName,
      source: resolved.source,
      itemId: row.itemId === null ? null : Number(row.itemId),
      itemName: row.itemName,
      category: row.category || '未分类',
      tier: row.tier,
      unitPrice: Number(row.unitPrice),
      quantity: Number(row.quantity),
      listAmount: Number(row.listAmount),
      netAmount: Number(row.netAmount),
      postedAt: new Date(row.postedAt).toISOString(),
      ruleVersionId: simulated ? null : activeVersionId,
      rules,
    });
  }

  const computed = computeKangmeiSales({
    from,
    to,
    roster,
    settledLines,
    unsettledLines,
    activeRules,
    ruleVersionId: activeVersionId,
    simulated,
    overrideRules,
    priorCounts,
  });

  return applyDisplayFilters(computed, filter, roster);
}

// ───────────────────────── 三类 CSV 导出（无钟数列、仅康美部） ─────────────────────────

const yuanNum = (c: number) => `${c < 0 ? '-' : ''}${formatAmount(c).replaceAll(',', '')}`;

export function buildKangmeiExportCsv(
  report: { summary: KangmeiSalesSummary; linesBySeller: Map<string, ComputedKangmeiLine[]> },
  kind: 'summary' | 'lines' | 'items',
  sellerKeys: readonly string[] | null,
  tz: string,
): { csv: string; count: number; filename: string } {
  const { summary, linesBySeller } = report;
  const commissionOff = !summary.activeRules.commissionEnabled;
  const pickedStaff = sellerKeys ? summary.staffRows.filter((r) => sellerKeys.includes(r.sellerKey)) : summary.staffRows;

  if (kind === 'summary') {
    if (commissionOff) {
      const rows: (string | number)[][] = [['岗位', '工号', '姓名', '有效出单数', '出单总额（元）', '均单价（元）', '待结出单数', '待结总额（元）']];
      let totOrders = 0;
      let totAmount = 0;
      let totUnOrd = 0;
      let totUnAmt = 0;
      for (const r of pickedStaff) {
        const avgUnit = r.orderCount > 0 ? Math.round(r.amount / r.orderCount) : 0;
        rows.push([r.title, r.sellerNo, r.name, r.orderCount, yuanNum(r.amount), yuanNum(avgUnit), r.unsettled.orderCount, yuanNum(r.unsettled.amount)]);
        totOrders += r.orderCount;
        totAmount += r.amount;
        totUnOrd += r.unsettled.orderCount;
        totUnAmt += r.unsettled.amount;
      }
      const totAvgUnit = totOrders > 0 ? Math.round(totAmount / totOrders) : 0;
      rows.push([`康美部合计（${summary.from} 至 ${summary.to}）`, '', `${pickedStaff.length} 人`, totOrders, yuanNum(totAmount), yuanNum(totAvgUnit), totUnOrd, yuanNum(totUnAmt)]);
      return { csv: toCsv(rows), count: pickedStaff.length, filename: `康美出单汇总_仅统计_${summary.from}_${summary.to}.csv` };
    }
    const rows: (string | number)[][] = [
      [
        '岗位',
        '工号',
        '姓名',
        '有效出单数',
        '出单总额（元）',
        '指定项金额（元）',
        '价格档金额（元）',
        '命中阶梯',
        '基础提成（元）',
        '阶梯加成（元）',
        '应发提成合计（元）',
        '待结出单数',
        '待结预计提成（元）',
      ],
    ];
    let totOrders = 0;
    let totAmount = 0;
    let totDesig = 0;
    let totPrice = 0;
    let totBase = 0;
    let totBonus = 0;
    let totComm = 0;
    let totUnOrd = 0;
    let totUnComm = 0;
    for (const r of pickedStaff) {
      rows.push([
        r.title,
        r.sellerNo,
        r.name,
        r.orderCount,
        yuanNum(r.amount),
        yuanNum(r.designatedAmount),
        yuanNum(r.priceTierAmount),
        r.tierLabel ? `${r.tierLabel}${r.tierRateBp > 0 ? ` (+${formatRateBp(r.tierRateBp)})` : ''}` : '',
        yuanNum(r.baseCommission),
        yuanNum(r.bonusCommission),
        yuanNum(r.totalCommission),
        r.unsettled.orderCount,
        yuanNum(r.unsettled.totalCommission),
      ]);
      totOrders += r.orderCount;
      totAmount += r.amount;
      totDesig += r.designatedAmount;
      totPrice += r.priceTierAmount;
      totBase += r.baseCommission;
      totBonus += r.bonusCommission;
      totComm += r.totalCommission;
      totUnOrd += r.unsettled.orderCount;
      totUnComm += r.unsettled.totalCommission;
    }
    rows.push([
      `康美部合计（${summary.from} 至 ${summary.to}）`,
      '',
      `${pickedStaff.length} 人`,
      totOrders,
      yuanNum(totAmount),
      yuanNum(totDesig),
      yuanNum(totPrice),
      '',
      yuanNum(totBase),
      yuanNum(totBonus),
      yuanNum(totComm),
      totUnOrd,
      yuanNum(totUnComm),
    ]);
    return { csv: toCsv(rows), count: pickedStaff.length, filename: `康美出单提成汇总_${summary.from}_${summary.to}.csv` };
  }

  if (kind === 'items') {
    if (commissionOff) {
      const rows: (string | number)[][] = [['项目分类', '项目名称', '有效出单数', '出单总额（元）', '均单价（元）', '在店待结单数']];
      for (const it of summary.itemRows) {
        const avgUnit = it.orderCount > 0 ? Math.round(it.amount / it.orderCount) : 0;
        rows.push([it.category, it.itemName, it.orderCount, yuanNum(it.amount), yuanNum(avgUnit), it.unsettledCount]);
      }
      return { csv: toCsv(rows), count: summary.itemRows.length, filename: `康美出单项目统计_仅统计_${summary.from}_${summary.to}.csv` };
    }
    const rows: (string | number)[][] = [['项目分类', '项目名称', '有效出单数', '出单总额（元）', '提成支出总额（元）', '综合提成率', '在店待结单数', '待结预计提成（元）']];
    for (const it of summary.itemRows) {
      rows.push([it.category, it.itemName, it.orderCount, yuanNum(it.amount), yuanNum(it.totalCommission), formatRateBp(it.avgRateBp), it.unsettledCount, yuanNum(it.unsettledCommission)]);
    }
    return { csv: toCsv(rows), count: summary.itemRows.length, filename: `康美出单项目分析_${summary.from}_${summary.to}.csv` };
  }

  const fmtTime = (iso: string) => new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false, timeZone: tz }).format(new Date(iso));
  const targetKeys = new Set(pickedStaff.map((s) => s.sellerKey));
  const allLines: ComputedKangmeiLine[] = [];
  for (const [k, list] of linesBySeller.entries()) {
    if (targetKeys.has(k)) allLines.push(...list);
  }
  allLines.sort((a, b) => b.checkoutAt.localeCompare(a.checkoutAt) || b.lineId - a.lineId);

  if (commissionOff) {
    const rows: (string | number)[][] = [['营业日', '时间', '结账单号', '手牌号', '房号', '工号', '员工姓名', '项目名称', '项目分类', '单价（元）', '数量', '统计金额（元）', '归属来源', '状态']];
    for (const l of allLines) {
      rows.push([
        l.businessDate,
        fmtTime(l.checkoutAt),
        l.checkoutNo ?? '',
        l.tagCode,
        l.roomLabel,
        l.sellerNo,
        l.sellerName,
        l.itemName,
        l.category,
        yuanNum(l.unitPrice),
        l.sign * l.quantity,
        yuanNum(l.baseAmount),
        KANGMEI_LINE_SOURCE_LABELS[l.source],
        !l.settled ? '在店待结账' : l.sign === -1 ? '反结账冲回' : '已结账',
      ]);
    }
    return { csv: toCsv(rows), count: allLines.length, filename: `康美出单核对明细_仅统计_${summary.from}_${summary.to}.csv` };
  }

  const rows: (string | number)[][] = [
    ['营业日', '时间', '结账单号', '手牌号', '房号', '工号', '员工姓名', '项目名称', '项目分类', '单价（元）', '数量', '计提金额（元）', '归属来源', '提成比例', '提成金额（元）', '状态', '计算公式'],
  ];
  for (const l of allLines) {
    rows.push([
      l.businessDate,
      fmtTime(l.checkoutAt),
      l.checkoutNo ?? '',
      l.tagCode,
      l.roomLabel,
      l.sellerNo,
      l.sellerName,
      l.itemName,
      l.category,
      yuanNum(l.unitPrice),
      l.sign * l.quantity,
      yuanNum(l.baseAmount),
      KANGMEI_LINE_SOURCE_LABELS[l.source],
      formatRateBp(l.effectiveRateBp),
      yuanNum(l.totalCommission),
      !l.settled ? '在店待结账' : l.sign === -1 ? '反结账冲回' : '已结账',
      l.formula,
    ]);
  }
  return { csv: toCsv(rows), count: allLines.length, filename: `康美出单核对明细_${summary.from}_${summary.to}.csv` };
}

// ───────────────────────── HTTP 路由注册 ─────────────────────────

function parseFilter(raw: z.infer<typeof FilterQuery>): KangmeiSalesFilter {
  return {
    category: raw.category || undefined,
    itemIds: raw.itemIds ? [...new Set(raw.itemIds.split(',').map(Number))] : undefined,
    minPrice: raw.minPrice,
    maxPrice: raw.maxPrice,
    source: raw.source,
  };
}

export function registerKangmeiSalesRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const readGuard = guard('kangmeiSales.read');
  const configGuard = guardAny('kangmeiSales.config', 'settings.manage');

  app.get('/api/kangmei/sales/summary', { preHandler: readGuard }, async (req): Promise<KangmeiSalesSummary> => {
    const fq = parse(FilterQuery, req.query ?? {});
    const { c, today } = await reportClock(deps);
    const { from, to } = reportPeriod(req.query, today);
    const res = await readSnapshot(sql, (tx) => computeKangmeiSalesReport(tx, { from, to, clock: c, filter: parseFilter(fq), simulateVersionId: fq.simulateVersionId }));
    return res.summary;
  });

  app.post('/api/kangmei/sales/simulate', { preHandler: readGuard }, async (req): Promise<KangmeiSalesSummary> => {
    const body = parse(SimulateInput, req.body);
    const problem = validateKangmeiRules(body.rules);
    if (problem) throw unprocessable('INVALID_KANGMEI_RULES', problem);
    const { c, today } = await reportClock(deps);
    const { from, to } = reportPeriod({ from: body.from, to: body.to }, today);
    const res = await readSnapshot(sql, (tx) => computeKangmeiSalesReport(tx, { from, to, clock: c, simulateRules: body.rules }));
    return res.summary;
  });

  app.get('/api/kangmei/sales/staff/:sellerKey/lines', { preHandler: readGuard }, async (req): Promise<KangmeiStaffDetailResult> => {
    const { sellerKey } = parse(z.object({ sellerKey: z.string().trim().min(1).max(40) }), req.params);
    const fq = parse(FilterQuery, req.query ?? {});
    const { c, today } = await reportClock(deps);
    const { from, to } = reportPeriod(req.query, today);
    const res = await readSnapshot(sql, (tx) => computeKangmeiSalesReport(tx, { from, to, clock: c, filter: parseFilter(fq), simulateVersionId: fq.simulateVersionId }));
    const key = sellerKey.toLowerCase();
    const staff = res.summary.staffRows.find((r) => r.sellerKey === key);
    if (!staff) throw notFound('未找到该康美部员工或不在本店康美部名册内');
    return { from, to, staff, lines: res.linesBySeller.get(key) ?? [] };
  });

  app.get('/api/kangmei/sales/export.csv', { preHandler: readGuard }, async (req, reply) => {
    const eq = parse(ExportQuery, req.query ?? {});
    const { c, today } = await reportClock(deps);
    const { from, to } = reportPeriod(req.query, today);
    const res = await readSnapshot(sql, (tx) => computeKangmeiSalesReport(tx, { from, to, clock: c, filter: parseFilter(eq), simulateVersionId: eq.simulateVersionId }));
    const picked = eq.sellers
      ? [
          ...new Set(
            eq.sellers
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean),
          ),
        ]
      : null;
    if (picked && !picked.every((k) => res.summary.staffRows.some((r) => r.sellerKey === k))) {
      throw badRequest('勾选的员工里有不在当前康美部名单里的，请刷新后重试');
    }
    const { csv, count, filename } = buildKangmeiExportCsv(res, eq.kind, picked, c.tz);
    await writeAudit(sql, {
      staffId: req.actor.id,
      action: 'export',
      targetType: 'kangmei_sales',
      targetId: `${from}~${to}`,
      detail: { from, to, kind: eq.kind, rows: count, picked: !!picked },
      ip: req.ip,
    });
    return csvReply(reply, filename, csv);
  });

  app.get('/api/admin/kangmei/commission-rules', { preHandler: guardAny('kangmeiSales.read', 'kangmeiSales.config', 'settings.manage') }, async () =>
    readSnapshot(sql, (tx) => kangmeiCommissionSettings(tx)),
  );

  app.get('/api/admin/kangmei/commission-rules/ops/:key', { preHandler: configGuard }, async (req): Promise<KangmeiRuleOpLookup> => {
    const { key } = parse(OpKeyParams, req.params);
    const storeId = currentStoreId();
    const [row] = await sql<RuleVersionRow[]>`
      SELECT v.id, v.store_id::int AS store_id, v.rules, v.effective_at, v.note, s.display_name AS created_by_name
      FROM kangmei_commission_rule_versions v
      LEFT JOIN staff s ON s.id = v.created_by
      WHERE v.client_key = ${key} AND v.store_id = ${storeId}`;
    if (!row) return { found: false, version: null };
    return {
      found: true,
      version: {
        id: Number(row.id),
        rules: normalizeKangmeiRules(row.rules),
        effectiveAt: new Date(row.effectiveAt).toISOString(),
        note: row.note,
        createdByName: row.createdByName,
      },
    };
  });

  app.put('/api/admin/kangmei/commission-rules', { preHandler: configGuard }, async (req) => {
    const { clientKey, expectedVersionId, rules, note } = parse(SaveRulesInput, req.body);
    const problem = validateKangmeiRules(rules);
    if (problem) throw unprocessable('INVALID_KANGMEI_RULES', problem);
    const itemIds = [...new Set(rules.itemRules.map((x) => x.itemId))];
    if (itemIds.length > 0) {
      const found = await sql<{ id: number }[]>`SELECT id FROM service_items WHERE id IN ${sql(itemIds)}`;
      if (found.length !== itemIds.length) throw badRequest('有指定的项目不存在，请刷新后重试');
    }
    const storeId = currentStoreId();
    const reqHash = hashRequest({ storeId, expectedVersionId: expectedVersionId ?? null, rules, note });
    return sql.begin(async (tx) => {
      await lockOpKey(tx, clientKey);
      const [existing] = await tx<{ id: number; storeId: number; requestHash: string }[]>`
        SELECT id, store_id::int AS store_id, request_hash
        FROM kangmei_commission_rule_versions
        WHERE client_key = ${clientKey}`;
      if (existing) {
        if (existing.storeId !== storeId || existing.requestHash !== reqHash) {
          throw conflict('IDEMPOTENCY_CONFLICT', '同一个操作编号已用于另一份提成规则，请刷新页面核对后再重新发布');
        }
        return kangmeiCommissionSettings(tx);
      }
      await lockSettings(tx);
      const cur = await kangmeiCommissionSettings(tx);
      if (expectedVersionId !== undefined && cur.current.id !== expectedVersionId) {
        throw conflict('KANGMEI_RULES_CONFLICT', '提成规则刚被其他管理员更新并发布，请刷新核对最新规则后再修改');
      }
      const before = cur.current.rules;
      const effectiveAt = new Date();
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO kangmei_commission_rule_versions (rules, note, created_by, effective_at, store_id, client_key, request_hash)
        VALUES (${tx.json(rules as never)}, ${note}, ${req.actor.id}, ${effectiveAt}, ${storeId}, ${clientKey}, ${reqHash})
        RETURNING id`;
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'settings_updated',
        targetType: 'settings',
        targetId: row!.id,
        detail: { key: 'kangmei_commission_rules', before, after: rules, note, clientKey },
        ip: req.ip,
      });
      return kangmeiCommissionSettings(tx);
    });
  });
}
