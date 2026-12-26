// 库管直接下单（店主 2026-12-25「仓库下单即可」，docs/DEPT_ASSETS.md 第 7.2 节）：没货要买的常规物资，
// 有默认供应商、有价格、合计不到询价门槛的，按供应商合成一张采购单，库管点一下就下；其余写明为什么，交给采购。
// 只跳过「要有审核需求单的权限才能转采购单」这一条，采购单自己的规矩（询价门槛、供应商准入、审批规则）照旧。
// 加锁：操作编号（keeper_order）→ 需求单（id 升序）→ 单号，都在 createPo 里。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ToBuy, ToBuyGroup, ToBuyLine } from '@shared/dept-request';
import { lineAmountCents, toBaseQty } from '@shared/quantity';
import { readSnapshot, type Db } from '../db';
import { guardAny } from '../auth/guard';
import type { Actor, Deps } from '../lib/context';
import { todayIn } from '../lib/dates';
import { conflict } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { parse } from '../lib/validate';
import { createPo, loadInventorySettings, loadPurchaseRules, packsFor, priceBaseline } from './inventory';
import { openLines } from './requests';

/** 一张采购单最多几样 */
const MAX_LINES = 100;

interface OrderLine {
  materialId: number;
  purchaseQtyMilli: number;
  priceCents: number;
  requestLineIds: number[];
}
type Plan = ToBuyGroup & { order: OrderLine[] };

async function toBuyPlan(db: Db, timezone: string): Promise<{ groups: Plan[]; forPurchaser: ToBuy['forPurchaser'] }> {
  const open = await openLines(db);
  const ids = [...new Set(open.flatMap((l) => (l.materialId === null ? [] : [Number(l.materialId)])))];
  const mats = new Map(
    (
      await db<
        { id: number; inventoryUnit: string; purchaseUnit: string; factorMilli: number; decimals: number; refPriceCents: number | null; supplierId: number | null; supplierName: string | null }[]
      >`
        SELECT m.id, m.inventory_unit, m.purchase_unit, m.purchase_factor_milli AS factor_milli, m.decimals, m.ref_price_cents, s.id AS supplier_id, s.name AS supplier_name
        FROM materials m LEFT JOIN suppliers s ON s.id = m.default_supplier_id AND s.active WHERE m.id = ANY(${ids}::bigint[]) AND m.active AND m.tracked`
    ).map((m) => [Number(m.id), m]),
  );
  const { priceBasis } = await loadInventorySettings(db);
  const { quoteThresholdCents } = await loadPurchaseRules(db);
  const why = new Map<string, number>();
  const skip = (reason: string) => why.set(reason, (why.get(reason) ?? 0) + 1);
  // 同一样东西几个部门都要的合成一行
  const byMaterial = new Map<number, { baseMilli: number; lines: ToBuyLine[] }>();
  for (const l of open) {
    const m = l.materialId === null ? undefined : mats.get(Number(l.materialId));
    const left = Number(l.qtyMilli) - l.issuedQtyMilli - l.heldQtyMilli;
    const base = !m ? null : l.unit === m.inventoryUnit ? left : l.unit === m.purchaseUnit ? toBaseQty(left, Number(m.factorMilli)) : null;
    if (!m) skip('是新东西，要先找供应商');
    else if (base === null || base <= 0) skip('单位换算不过来');
    else if (!m.supplierId) skip('没有设默认供应商');
    else if (l.plan || (l.supplier && Number(l.supplier.id) !== Number(m.supplierId))) skip('指定了别的供应商');
    else {
      const at = byMaterial.get(Number(m.id)) ?? { baseMilli: 0, lines: [] };
      at.baseMilli += base;
      at.lines.push({
        lineId: Number(l.id),
        requestId: Number(l.requestId),
        docNo: l.requestNo,
        departmentName: l.department.name,
        name: l.materialName ?? l.name,
        materialId: Number(m.id),
        qtyMilli: left,
        unit: l.unit,
      });
      byMaterial.set(Number(m.id), at);
    }
  }
  const groups = new Map<number, Plan & { totalCents: number }>();
  const today = todayIn(timezone);
  for (const [materialId, at] of byMaterial) {
    const m = mats.get(materialId)!;
    const factorMilli = Number(m.factorMilli);
    const packs = packsFor(at.baseMilli, factorMilli, m.decimals);
    const last = await priceBaseline(db, { materialId, purchaseUnit: m.purchaseUnit, factorMilli, priceBasis }, { onOrBefore: today });
    const priceCents = Number(last?.priceCents ?? m.refPriceCents ?? 0);
    if (!packs || priceCents <= 0) {
      for (const _l of at.lines) skip(packs ? '没有价格' : '单位换算不过来');
      continue;
    }
    const supplierId = Number(m.supplierId);
    const g = groups.get(supplierId) ?? { supplier: { id: supplierId, name: m.supplierName! }, lines: [], order: [], overQuote: false, totalCents: 0 };
    g.lines.push(...at.lines);
    g.order.push({ materialId, purchaseQtyMilli: packs.purchaseMilli, priceCents, requestLineIds: at.lines.map((l) => l.lineId).sort((a, b) => a - b) });
    g.totalCents += lineAmountCents(packs.baseMilli, priceCents, factorMilli);
    groups.set(supplierId, g);
  }
  return {
    groups: [...groups.values()]
      .map(({ totalCents, ...g }) => ({ ...g, overQuote: quoteThresholdCents > 0 && totalCents >= quoteThresholdCents }))
      .sort((a, b) => a.supplier.name.localeCompare(b.supplier.name, 'zh-CN')),
    forPurchaser: [...why].map(([w, count]) => ({ why: w, count })).sort((a, b) => b.count - a.count),
  };
}

/** 给库管看的：不带价格（库管不一定看得到采购价） */
export async function toBuy(db: Db, timezone: string): Promise<ToBuy> {
  const p = await toBuyPlan(db, timezone);
  return { groups: p.groups.map(({ order: _o, ...g }) => g), forPurchaser: p.forPurchaser };
}

const OrderInput = z.object({
  clientKey: z.uuid('缺少操作编号，请刷新页面后重试'),
  supplierId: z.number().int().positive(),
  /** 页面上看到的那几行：和现在的不一样就让他刷新，不能只挑几行（免得拆开绕过询价门槛） */
  lineIds: z.array(z.number().int().positive()).min(1).max(500),
});

export interface KeeperOrderResult {
  poId: number;
  docNo: string;
  /** 还要审批的不算下好 */
  approved: boolean;
  replayed: boolean;
}

export async function keeperOrder(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<KeeperOrderResult> {
  const { clientKey, ...input } = parse(OrderInput, raw);
  const lineIds = [...input.lineIds].sort((a, b) => a - b);
  const op = { type: 'keeper_order' as const, requestHash: hashRequest({ supplierId: input.supplierId, lineIds }) };
  // 原样重提认回原来那张：东西已经下过单，再照现在的情况算会对不上
  const already = async (): Promise<KeeperOrderResult | null> => {
    const [row] = await deps.sql<{ opType: string; requestHash: string; staffId: number; id: number; docNo: string; status: string }[]>`
      SELECT k.op_type, k.request_hash, k.staff_id, po.id, po.doc_no, po.status FROM idempotency_keys k LEFT JOIN purchase_orders po ON po.id = k.ref_id WHERE k.key = ${clientKey}`;
    if (!row) return null;
    if (row.opType !== op.type || row.requestHash !== op.requestHash || Number(row.staffId) !== actor.id)
      throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一张不同的单据，请刷新页面后重新下单');
    return { poId: Number(row.id), docNo: row.docNo, approved: row.status === 'approved', replayed: true };
  };
  const before = await already();
  if (before) return before;
  const { groups } = await readSnapshot(deps.sql, (tx) => toBuyPlan(tx, deps.config.timezone));
  const g = groups.find((x) => x.supplier.id === input.supplierId);
  const now = (g?.lines ?? []).map((l) => l.lineId).sort((a, b) => a - b);
  if (!g || now.join() !== lineIds.join()) {
    // 同一编号的另一次可能刚做完
    const same = await already();
    if (same) return same;
    throw conflict('TO_BUY_CHANGED', '要买的东西刚有变化，请刷新后再下单');
  }
  if (g.overQuote) throw conflict('TO_BUY_QUOTE', '合计到了询价门槛，要先询价，请交给采购');
  if (g.order.length > MAX_LINES) throw conflict('TO_BUY_MANY', `一张采购单最多 ${MAX_LINES} 样，请交给采购分开下`);
  const r = await createPo(deps, { clientKey, action: 'submit', supplierId: input.supplierId, orderDate: todayIn(deps.config.timezone), note: '库管按部门申购直接下的单', lines: g.order }, actor, {
    ip,
    keeperOp: op,
  });
  return { poId: Number(r.po.id), docNo: r.po.docNo, approved: r.po.status === 'approved', replayed: r.replayed };
}

export function registerKeeperOrderRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/inventory/to-buy', { preHandler: guardAny('request.stock') }, async () => readSnapshot(deps.sql, (tx) => toBuy(tx, deps.config.timezone)));
  app.post('/api/inventory/to-buy/order', { preHandler: guardAny('request.stock') }, async (req) => keeperOrder(deps, req.body, req.actor, req.ip));
}
