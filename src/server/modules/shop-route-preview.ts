// 采购商城：提交前的审批路由预览（FR-02，从 shop.ts 拆出来，2026-12-12 ES38 起也看按物品下单的行）。只读，不加锁。

import { z } from 'zod';
import { formatYuan } from '@shared/money';
import { REQUEST_PRIORITIES } from '@shared/requests';
import { lineGrossCents, missingDeptText, SHOP_MAX_QTY_MILLI, type ShopRoutePreview, type ShopRoutePreviewHint, type ShopRoutePreviewNode } from '@shared/shop';
import type { Actor, Deps } from '../lib/context';
import { forbidden } from '../lib/errors';
import { clockIn, todayIn } from '../lib/dates';
import { parse } from '../lib/validate';
import { loadPurchaseRules } from './inventory/purchase-rules';
import { vendor, storeEntity, supplierTaken, buyerTaken, purchaseDeptId, loadGfRules } from './govflow/index';
import { deptPettyToday } from './mall';
import { pettyBalances, pettyOccupied } from './petty-uses';
import { allowedStores } from './stores';
import { myContext } from './requests';
import { requestLimits, routeOf } from './request-route';
import { seesRequestPricesNow } from './requester-prices';

const RoutePreviewQuery = z.object({
  storeId: z.coerce.number().int().positive('门店编号不正确'),
  departmentId: z.coerce.number().int().positive().optional(),
  paymentIntent: z.enum(['company_direct', 'dept_petty']).default('company_direct'),
  priority: z.enum(REQUEST_PRIORITIES).default('normal'),
  kind: z.enum(['catalog', 'custom']).default('catalog'),
  /** 清单行：skuId:qtyMilli 以逗号分隔，如 "11:10000,15:5000" */
  lines: z.string().max(1600).optional(),
  /** 按物品下单的行（ES38）：materialId:qtyMilli 以逗号分隔 */
  materials: z.string().max(1600).optional(),
});

function parsePreviewLines(raw: string | undefined): { skuId: number; qtyMilli: number }[] {
  if (!raw || !raw.trim()) return [];
  const out: { skuId: number; qtyMilli: number }[] = [];
  for (const part of raw.split(',').slice(0, 50)) {
    const m = /^([1-9]\d*):([1-9]\d*)$/.exec(part.trim());
    if (!m) continue;
    const skuId = Number(m[1]);
    const qtyMilli = Math.min(SHOP_MAX_QTY_MILLI, Number(m[2]));
    if (Number.isSafeInteger(skuId) && Number.isSafeInteger(qtyMilli)) out.push({ skuId, qtyMilli });
  }
  return out;
}

export async function routePreview(deps: Deps, actor: Actor, raw: unknown): Promise<ShopRoutePreview> {
  const q = parse(RoutePreviewQuery, raw ?? {});
  const db = deps.sql;
  const tz = deps.config.timezone;
  const today = todayIn(tz);

  const allowed = (await allowedStores(db, actor)).map((s) => Number(s.id));
  if (!allowed.includes(q.storeId)) throw forbidden('你不能查看这家门店的审批路由');

  // 看不到价的人（店主 2026-12-13，shared/request-prices.ts）：门槛、额度照样按金额判断，提示里不写本单的金额；estimateCents 由藏价钩子换成空
  const [rules, me, seesPrices] = await Promise.all([loadPurchaseRules(db), myContext(db, actor), seesRequestPricesNow(db, actor)]);
  const canPickDept = actor.role === 'owner' || me.canReview;
  const deptId = canPickDept ? (q.departmentId ?? me.departmentId) : me.departmentId;

  const hints: ShopRoutePreviewHint[] = [];

  // 1) 部门主管确认节点（与 createMallRequest 调 deptConfirmFor(..., true) 完全同口径）
  let deptNode: ShopRoutePreviewNode;
  if (!deptId) {
    deptNode = { key: 'dept_confirm', label: '部门主管确认', role: '待补所属部门', status: 'blocked' };
    hints.push({ code: 'missing_department', tone: 'warning', text: missingDeptText(canPickDept) });
  } else {
    const [d] = await db<{ name: string; headId: number | null; headName: string | null; headActive: boolean | null }[]>`
      SELECT d.name, d.head_id, h.display_name AS head_name, h.active AS head_active
      FROM departments d LEFT JOIN staff h ON h.id = d.head_id WHERE d.id = ${deptId}`;
    if (!d) {
      deptNode = { key: 'dept_confirm', label: '部门主管确认', role: '部门不存在', status: 'blocked' };
    } else if (!d.headId || !d.headActive) {
      deptNode = { key: 'dept_confirm', label: '部门主管确认', role: `${d.name}未设主管（跳过）`, status: 'skipped' };
    } else if (actor.id === Number(d.headId) || actor.role === 'owner') {
      deptNode = { key: 'dept_confirm', label: '部门主管确认', role: `${d.headName}（提交即确认）`, status: 'auto' };
    } else {
      deptNode = { key: 'dept_confirm', label: '部门主管确认', role: d.headName ?? '部门主管', status: 'active' };
    }
  }

  // 2) 核库节点与金额/同日同供应商提示（与 enterStockCheck 完全同口径）
  let stockNode: ShopRoutePreviewNode;
  let estimateCents: number | null = null;
  const hasUnpriced = q.kind === 'custom';

  if (q.kind === 'custom') {
    stockNode = { key: 'stock_check', label: '核库', role: '自主申请无编码，直进审核', status: 'skipped' };
    hints.push({
      code: 'unpriced_custom',
      tone: q.paymentIntent === 'dept_petty' ? 'warning' : 'info',
      text:
        q.paymentIntent === 'dept_petty'
          ? '自主申请暂无供应商报价，不能占用部门备用金。请选择已核价商品，或转正式采购。'
          : '待寻源，金额待定：自主申请提交后由采购归类寻源报价，同日累计与部门日额度在报价后由 ERP 核验。',
    });
  } else {
    const lineSpecs = parsePreviewLines(q.lines);
    // 按物品下单的行（ES38）：在用的库存物料不看结存都先核库（与 enterStockCheck 同口径）
    const materialIds = [...new Set(parsePreviewLines(q.materials).map((l) => l.skuId))];
    const byMaterial = materialIds.length ? (await db<{ n: number }[]>`SELECT count(*)::int AS n FROM materials WHERE id IN ${db(materialIds)} AND active AND tracked`)[0]!.n : 0;
    const skuIds = [...new Set(lineSpecs.map((l) => l.skuId))];
    const skuRows = skuIds.length
      ? await db<
          {
            id: number;
            supplierId: number;
            supplierName: string;
            priceCents: number;
            taxRateBp: number;
            freightCents: number;
            materialActive: boolean;
            tracked: boolean;
            stockMilli: number;
          }[]
        >`
          SELECT k.id, k.supplier_id, sp.name AS supplier_name, k.price_cents, k.tax_rate_bp, k.freight_cents,
                 m.active AS material_active, m.tracked, m.stock_milli
          FROM mall_skus k JOIN suppliers sp ON sp.id = k.supplier_id JOIN materials m ON m.id = k.material_id
          WHERE k.id IN ${db(skuIds)}`
      : [];
    const bySku = new Map(skuRows.map((r) => [Number(r.id), r]));

    let sumCents = 0;
    let hasCentralStock = false;
    const bySupplier = new Map<number, { name: string; cents: number }>();

    for (const l of lineSpecs) {
      const k = bySku.get(l.skuId);
      if (!k) continue;
      const lineCents = lineGrossCents(Number(k.priceCents), k.taxRateBp, l.qtyMilli, Number(k.freightCents));
      sumCents += lineCents;
      if (k.materialActive && k.tracked && Number(k.stockMilli) > 0) hasCentralStock = true;
      const sid = Number(k.supplierId);
      const prev = bySupplier.get(sid);
      bySupplier.set(sid, { name: k.supplierName, cents: (prev?.cents ?? 0) + lineCents });
    }
    estimateCents = sumCents;
    if (byMaterial > 0) {
      hints.push({
        code: 'unpriced_material',
        tone: 'info',
        text: `按物品下单的 ${byMaterial} 行没有价：采购先核库（仓库有的直接领用，没货的提议平替、你们确认），都没有再由采购寻源报价；预计金额不含这几行。`,
      });
    }

    if (q.priority === 'urgent') {
      stockNode = { key: 'stock_check', label: '核库', role: '紧急件跳过核库', status: 'skipped' };
    } else if (!rules.stockCheckEnabled) {
      stockNode = { key: 'stock_check', label: '核库', role: '规则未开启核库', status: 'skipped' };
    } else if (hasCentralStock) {
      stockNode = { key: 'stock_check', label: '核库', role: `采购核库（${rules.stockCheckHours} 小时时限）`, status: 'active' };
    } else if (byMaterial > 0) {
      stockNode = { key: 'stock_check', label: '核库', role: `采购核库：有货领用、没货提议平替（${rules.stockCheckHours} 小时时限）`, status: 'active' };
    } else {
      stockNode = { key: 'stock_check', label: '核库', role: '总仓无结存，直进审核', status: 'skipped' };
    }

    // 同日同供应商累计与采购日累计 3 万元提示（只读参考，非承诺）
    const supIds = [...bySupplier.keys()];
    const todayRows = supIds.length
      ? await db<{ supplierId: number; reqCount: number; cents: string }[]>`
          SELECT l.supplier_id, count(DISTINCT r.id)::int AS req_count,
                 coalesce(sum(round((l.qty_milli::numeric * coalesce(l.ref_price_cents, 0)) / 1000)), 0)::bigint::text AS cents
          FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
          WHERE r.store_id = ${q.storeId} AND r.status NOT IN ('draft', 'cancelled', 'rejected')
            AND (r.created_at AT TIME ZONE ${tz})::date = ${today}::date
            AND l.supplier_id IN ${db(supIds)}
          GROUP BY l.supplier_id`
      : [];
    const todayBySup = new Map(todayRows.map((r) => [Number(r.supplierId), { count: Number(r.reqCount), cents: Number(r.cents) }]));
    for (const [sid, cur] of bySupplier) {
      const prev = todayBySup.get(sid);
      if (prev && prev.count > 0) {
        hints.push({
          code: 'same_day_merge',
          tone: 'info',
          text: seesPrices
            ? `可能触发同日同供应商累计合并：「${cur.name}」今日已有 ${prev.count} 张需求单，含本单预计累计 ${formatYuan(prev.cents + cur.cents)}（以 ERP 核验为准）。`
            : `可能触发同日同供应商累计合并：「${cur.name}」今日已有 ${prev.count} 张需求单（累计金额以 ERP 核验为准）。`,
        });
      }
    }

    if (q.paymentIntent === 'dept_petty') {
      const entity = await storeEntity(db, false, q.storeId);
      const thresholds = await loadGfRules(db);
      const pd = await purchaseDeptId(db);
      let formal = pd !== null && Number(me.departmentId) === pd && (await buyerTaken(db, entity, pd, today)) + sumCents > thresholds.purchaseDeptDailyCents;
      for (const [sid, cur] of bySupplier) {
        const prior = await supplierTaken(db, entity, await vendor(db, entity, '', sid), today);
        if (prior.amount + cur.cents > thresholds.pettySupplierDailyCents) formal = true;
      }
      if (formal || byMaterial > 0)
        hints.push({
          code: 'petty_formal',
          tone: 'warning',
          text: formal ? '同一经营主体的供应商或采购部门今日累计超过零采限额，请保留清单转正式采购。' : '清单还有未核价物品，请先确定报价或改走正式采购。',
        });
    }
    if (rules.quoteThresholdCents > 0 && sumCents >= rules.quoteThresholdCents) {
      hints.push({
        code: 'quote_threshold',
        tone: 'info',
        text: seesPrices
          ? `本单预计金额已达询价门槛（${formatYuan(rules.quoteThresholdCents)}），采购环节按规则需至少 ${rules.minQuotes} 家比价核验。`
          : `本单预计金额已达询价门槛，采购环节按规则需至少 ${rules.minQuotes} 家比价核验。`,
      });
    }
  }

  // 常规物资不用审批、超量由总经办批（docs/DEPT_ASSETS.md 第 7 节）：与 createMallRequest 的 decideRoute 同一份算法
  let route: 'standard' | 'auto' | 'gmo' = 'standard';
  if (q.kind !== 'custom' && deptId && q.paymentIntent !== 'dept_petty' && rules.approvalFreeDays > 0) {
    const skus = parsePreviewLines(q.lines);
    const byItem = parsePreviewLines(q.materials);
    const lines = [
      ...(skus.length
        ? (
            await db<{ id: number; materialId: number; unit: string; name: string }[]>`
            SELECT k.id, k.material_id, k.unit, m.name FROM mall_skus k JOIN materials m ON m.id = k.material_id WHERE k.id IN ${db(skus.map((l) => l.skuId))}`
          ).map((k) => ({ materialId: Number(k.materialId), unit: k.unit, name: k.name, qtyMilli: skus.find((l) => l.skuId === Number(k.id))!.qtyMilli }))
        : []),
      ...(byItem.length
        ? (await db<{ id: number; unit: string; name: string }[]>`SELECT id, purchase_unit AS unit, name FROM materials WHERE id IN ${db(byItem.map((l) => l.skuId))}`).map((m) => ({
            materialId: Number(m.id),
            unit: m.unit,
            name: m.name,
            qtyMilli: byItem.find((l) => l.skuId === Number(m.id))!.qtyMilli,
          }))
        : []),
    ];
    if (lines.length) {
      const { items, regular } = await requestLimits(db, tz, deptId, lines);
      const r = routeOf(items, regular, true);
      route = r.route === 'gmo' && actor.role === 'owner' ? 'auto' : r.route;
      if (r.route !== 'standard') {
        hints.unshift({
          code: route === 'auto' ? 'route_auto' : 'route_over',
          tone: route === 'auto' ? 'info' : 'warning',
          text: route === 'auto' ? '常规物资，不用审批：提交后仓库有的直接发，没有的转采购。' : `${r.note}。请在备注里写明为什么要这么多。`,
        });
      }
    }
  }

  // 3) 每日截单提醒
  if (route === 'standard' && rules.cutoffEnabled && clockIn(tz) >= rules.cutoffTime) {
    hints.push({
      code: 'cutoff',
      tone: 'info',
      text: `当前已过每日截单时间（${rules.cutoffTime}），预计最早次日由采购审核通过。`,
    });
  }

  // 4) 部门备用金支付提示（读取 8.1.42 统一部门备用金可用余额）
  if (q.paymentIntent === 'dept_petty') {
    if (deptId) {
      const [bal, occ, quota] = await Promise.all([pettyBalances(db, deptId), pettyOccupied(db, deptId), deptPettyToday(db, deptId, tz, today)]);
      const avail = (bal.get(deptId) ?? 0) - (occ.get(deptId) ?? 0);
      hints.push({
        code: 'petty_cash',
        tone: estimateCents !== null && avail < estimateCents ? 'warning' : 'info',
        text: `拟用部门备用金支付：当前可用余额 ${formatYuan(avail)}，实际占用与报销核销由 ERP 核验。`,
      });
      if (quota.monthTaken + (estimateCents ?? 0) > quota.monthLimit) hints.push({ code: 'dept_monthly_quota', tone: 'warning', text: '申请月备用金额度不足，请转正式采购或发起专项审批。' });
      const after = quota.taken + (estimateCents ?? 0);
      // 日额度的上限是规定，照写；今日已用、含本单多少都是按价格算出来的（只提过一张单就能倒推出单价），看不到价的人不给，只说超没超
      const used = seesPrices ? `：今日已用 ${formatYuan(quota.taken)}，含本单 ${formatYuan(after)}` : '';
      hints.push({
        code: 'dept_daily_quota',
        tone: after > quota.limit ? 'warning' : 'info',
        text:
          after > quota.limit
            ? `${seesPrices ? '' : '今日已用的加上本单，'}超过部门零星采购日额度 ${formatYuan(quota.limit)}${used}。不能用部门备用金提交，请改公司直付，或按业财法走紧急特批。`
            : `部门零星采购日额度 ${formatYuan(quota.limit)}${seesPrices ? used : '：今日已用的加上本单还没有超'}。`,
      });
    } else {
      hints.push({ code: 'petty_cash', tone: 'info', text: '拟用部门备用金支付：备用金额度与可用余额由 ERP 按所属部门核验。' });
    }
  }

  // 5) FR-02 必含文案：紧急程度仅用于排序，不构成紧急特批
  hints.push({
    code: 'urgency_rule',
    tone: q.priority === 'urgent' ? 'warning' : 'neutral',
    text: '紧急程度仅用于排序，不构成紧急特批；正式紧急采购审批需按制度另行认定。',
  });

  const nodes: ShopRoutePreviewNode[] = [
    ...(route === 'standard'
      ? [deptNode, stockNode, { key: 'purchase_review', label: '采购审核', role: '采购审核', status: 'active' } as const]
      : [
          { key: 'dept_confirm', label: '部门主管确认', role: '不用', status: 'skipped' } as const,
          { key: 'stock_check', label: '留货', role: '提交就留，仓库按留好的发', status: 'auto' } as const,
          route === 'gmo'
            ? ({ key: 'purchase_review', label: '总经办审批', role: '超过免审批天数', status: 'active' } as const)
            : ({ key: 'purchase_review', label: '采购审核', role: '不用', status: 'skipped' } as const),
        ]),
    { key: 'po_order', label: '下单', role: rules.requestPoDirect ? '采购下单（免二次审）' : '采购下单', status: 'active' },
    { key: 'receive', label: '到货', role: '门店 / 仓库验收', status: 'active' },
  ];

  return { nodes, hints, estimateCents, hasUnpriced };
}
