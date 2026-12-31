import { isBigVariance, isWeightUnit, MEASURE_FACTOR_MAX_MILLI, MEASURE_UNIT_MAX, measureOf, receiptMeasureText, type InvDoc, type InvDocType, type Material } from '@shared/inventory';
import type { LineDraft } from './docDraft';
import { formatQty, lineAmountCents, parseQty } from '@shared/quantity';
import { resolveQty, type UnitInfo } from './qtyEntry';
import { poLineDue, type PoLine, type PurchaseOrder } from '@shared/purchasing';
import type { FormScope, useScopeData } from './docFormScope';
import type { ReceiptPriceHint } from '@shared/receipt-price';
import { parseYuan } from '@shared/money';

// ───────────────────────── 收货的计量方式与点数单位（2026-12-13） ─────────────────────────

/**
 * 收货行怎么点数（店主 2026-12-13「按台数、按重量，或者自定义填写单位收货」，docs/ERP_SUPPLY_1209.md 第 24 节）：
 * 自定义单位，或按重量收、库存单位又不是重量单位的，库管填单位与「1 个单位 = 多少库存单位」；
 * 这个单位放在数量框「大单位」那一档（与采购单位同一套换算），入库照旧按库存单位记。
 */
export function receiptMeasureInfo(m: Pick<Material, 'inventoryUnit' | 'weighed'>, l: Pick<LineDraft, 'measure' | 'measureUnit' | 'measureFactor'>) {
  const measure = l.measure ?? measureOf({ inventoryUnit: m.inventoryUnit }, m.weighed);
  /** 库存单位本身就是重量单位（或称重的物料）：按重量不用另填单位 */
  const weightNative = m.weighed || isWeightUnit(m.inventoryUnit);
  // 这样的物料明细上已经记了另一个重量单位的（接口登记的，如 kg 的肉按斤收）：照原单位与换算，不丢——丢了以后按斤带回来的数
  // 会被当成采购单位的数（Codex 审查 1875829）；单位下拉里选回「kg（不换算）」才去掉
  const otherWeightUnit = measure === 'weight' && weightNative && !!(l.measureUnit ?? '').trim();
  const needsUnit = measure === 'custom' || (measure === 'weight' && (!weightNative || otherWeightUnit));
  if (!needsUnit) return { measure, weightNative, needsUnit, unit: null as string | null, factorMilli: null as number | null, error: null as string | null };
  const unit = (l.measureUnit ?? '').trim();
  const factorText = (l.measureFactor ?? '').trim();
  const factorMilli = factorText ? parseQty(factorText, 3) : null;
  let error: string | null = null;
  if (!unit) error = measure === 'weight' ? '请选重量单位' : '请填单位名称（如 包、托、桶）';
  else if (unit.length > MEASURE_UNIT_MAX) error = `单位最多 ${MEASURE_UNIT_MAX} 个字`;
  else if (measure === 'weight' && !isWeightUnit(unit)) error = '按重量登记要选重量单位';
  else if (unit === m.inventoryUnit) error = weightNative ? `单位和库存单位一样，请选「${m.inventoryUnit}（不换算）」` : `单位和库存单位一样（${m.inventoryUnit}），不用换算：请直接选按台/件数`;
  else if (!factorText) error = `请填 1 ${unit}折合多少${m.inventoryUnit}`;
  else if (factorMilli === null || factorMilli <= 0 || factorMilli > MEASURE_FACTOR_MAX_MILLI) error = '换算要是大于 0 的数，最多 3 位小数';
  return { measure, weightNative, needsUnit, unit: unit || null, factorMilli: error ? null : factorMilli, error };
}

type MeasureInfo = ReturnType<typeof receiptMeasureInfo>;

// 显式点数单位优先；普通采购行按下单时的包装，其他行照档案。显示和解析共用这一份。
function receiptUnitTier(m: UnitInfo, info: MeasureInfo, pl?: PoLine): UnitInfo {
  const { inventoryUnit, decimals } = m;
  if (info.needsUnit) return { inventoryUnit, decimals, purchaseUnit: info.unit ?? inventoryUnit, purchaseFactorMilli: info.factorMilli ?? 1000 };
  return pl ? { inventoryUnit, decimals, purchaseUnit: pl.purchaseUnit, purchaseFactorMilli: pl.factorMilli } : m;
}

// ───────────────────────── 明细行 ─────────────────────────

type Resolved = ReturnType<typeof resolveQty>;

export interface Row {
  line: LineDraft;
  m: Material | undefined;
  qty?: Resolved;
  error: string | null;
  ready: boolean;
  after?: number | null;
  amount?: number | null;
  rejected?: number | null;
  gap?: number | null;
  maxReturn?: number | null;
  book?: number | null;
  diff?: number | null;
  /** 盘点大差异（v0.7.30） */
  big?: boolean;
  /** 没填、勾了「和账面一样」的（总仓盘点） */
  same?: boolean;
  accepted?: Resolved | null;
  delivered?: Resolved | null;
  price?: number | null;
  srcLine?: InvDoc['lines'][number];
  poLine?: PoLine;
  receiptTier?: UnitInfo;
}

/** 输入仅含本次渲染的单据、库存快照与已取得的权限结果。逐行计算不发请求，不写草稿。 */
interface RowContext {
  type: InvDocType;
  materials: ReadonlyMap<number, Material>;
  source?: InvDoc;
  scope: Pick<FormScope, 'kind'>;
  data: Pick<ReturnType<typeof useScopeData>, 'countBig' | 'weighTolerancePct'>;
  sameIds: ReadonlySet<number>;
  poLines: ReadonlyMap<number, PoLine>;
  pos: readonly PurchaseOrder[];
  posReady: boolean;
  urgent: boolean;
  showPrice: boolean;
  editing: boolean;
  priceHints: ReadonlyMap<number, ReceiptPriceHint>;
}

export function resolveDocRows(lines: readonly LineDraft[], { type, materials, source, scope, data, sameIds, poLines, pos, posReady, urgent, showPrice, editing, priceHints }: RowContext): Row[] {
  const sourceLines = new Map(source?.lines.map((line) => [line.id, line]));
  const orderedMaterials = posReady ? new Set(pos.flatMap((p) => p.lines.map((x) => x.materialId))) : undefined;
  return lines.map((l): Row => {
    const m = materials.get(l.materialId);
    const srcLine = l.sourceLineId == null ? undefined : sourceLines.get(l.sourceLineId);
    if (!m) return { line: l, m: undefined, error: '物料不存在', ready: false };
    const qty = resolveQty(l.qty, m);
    let errorText: string | null = qty.error;
    let ready = false;
    let after: number | null = null;
    let amount: number | null = null;
    let rejected: number | null = null;
    /** 送达减合格实收：待判 + 拒收（8.2.6） */
    let gap: number | null = null;
    let maxReturn: number | null = null;
    let book: number | null = null;
    let diff: number | null = null;
    let big = false;
    let same = false;
    let accepted: ReturnType<typeof resolveQty> | null = null;
    let delivered: ReturnType<typeof resolveQty> | null = null;
    let price: number | null = null;
    let receiptTier: UnitInfo | undefined;

    switch (type) {
      case 'opening':
        ready = qty.milli !== null;
        after = qty.milli;
        break;
      case 'issue':
      case 'direct_use':
      case 'damage':
        ready = qty.milli !== null && qty.milli > 0;
        if (qty.milli !== null) {
          after = m.stockMilli - qty.milli;
          if (after < 0) errorText = `库存不足，当前 ${formatQty(m.stockMilli)} ${m.inventoryUnit}`;
        }
        if (qty.milli === 0) errorText = '数量必须大于 0';
        break;
      case 'issue_return':
      case 'supplier_return':
        // 台面日耗品领到部门即算耗用，不能退回（v0.7.13）
        // 迁移前的领料没进部门小仓，退回只进总仓，不受限制
        if (type === 'issue_return' && m.counterUse && source?.warehouse?.kind === 'department' && qty.milli !== null && qty.milli > 0) {
          errorText = '台面日耗品领到即算耗用，不能退回';
        }
        if (srcLine) {
          maxReturn = srcLine.qtyMilli - srcLine.returnedMilli;
          if (qty.milli !== null && qty.milli > maxReturn) errorText = errorText ?? `最多 ${formatQty(Math.max(0, maxReturn))} ${m.inventoryUnit}`;
          if (qty.milli !== null) {
            after = m.stockMilli + (type === 'issue_return' ? qty.milli : -qty.milli);
            if (after < 0) errorText = errorText ?? `库存不足，当前 ${formatQty(m.stockMilli)} ${m.inventoryUnit}`;
          }
          if (type === 'supplier_return' && qty.milli !== null && srcLine.priceCents !== null) {
            amount = lineAmountCents(qty.milli, srcLine.priceCents, srcLine.factorMilli);
          }
        }
        ready = qty.milli !== null && qty.milli > 0;
        break;
      case 'count':
        book = l.bookMilli ?? m.stockMilli;
        same = scope.kind !== 'dept' && !l.qty.text.trim() && sameIds.has(l.materialId);
        if (same) diff = 0;
        else if (qty.milli !== null) diff = qty.milli - book;
        ready = same || qty.milli !== null;
        if (l.stale) errorText = '盘点后又有收发，需重新核对账面';
        // 大差异（v0.7.30）：差异超过账面的 2% 或差异金额超过 ¥500，要写原因类别与说明（部门小仓看不到参考价，只按比例；服务端照两样核对）
        big = diff !== null && isBigVariance(book, diff, m.refPriceCents === null ? null : lineAmountCents(Math.abs(diff), m.refPriceCents, m.purchaseFactorMilli), data.countBig);
        if (big && (!l.diffReason || (l.diffNote ?? '').trim().length < 2)) errorText = errorText ?? '大差异：请选原因类别并写说明（至少 2 个字）';
        break;
      case 'receipt': {
        const pl = l.poLineId ? poLines.get(l.poLineId) : undefined;
        // 未取回原行时不能先按当前档案显示、换算草稿。
        if (l.poLineId != null && !pl && !posReady) return { line: l, m, error: '正在核对采购单', ready: false };
        if (l.poLineId != null && (!pl || pl.materialId !== m.id)) return { line: l, m, error: '采购行已变，请重新选择采购单', ready: false };
        if (pl && (pl.inventoryUnit !== m.inventoryUnit || (l.poPack && l.poPack.inventoryUnit !== pl.inventoryUnit))) {
          return { line: l, m, error: '库存单位已变，请联系采购核对后再收货', ready: false };
        }
        if (pl && l.poPack && (l.poPack.purchaseUnit !== pl.purchaseUnit || l.poPack.factorMilli !== pl.factorMilli)) {
          return { line: l, m, error: '采购单包装已变，请删除此行后重新带入', ready: false };
        }
        const mi = receiptMeasureInfo(m, l);
        receiptTier = receiptUnitTier(m, mi, pl);
        delivered = resolveQty(l.delivered, receiptTier);
        accepted = l.acceptedTouched ? resolveQty(l.accepted, receiptTier) : delivered;
        // 单价：急采填成交价；看得到入库价格的，没有采购单的按票据填（空着按参考价），按采购单收的只在和送货单不一样时填实际价
        price = urgent || (showPrice && (!pl || l.priceMode === 'differs')) ? parseYuan(l.price) : null;
        errorText = mi.error ?? delivered.error ?? accepted.error;
        // 关联采购单后另加的行（IB7）：采购单以外的物品不能另加（服务端同样核对）
        if (!pl && posReady) {
          if (orderedMaterials?.has(m.id)) errorText = '这个物品在采购单里，请在采购单带出的那一行收';
          else errorText = '采购单以外的物品不能另加，请让采购补开采购单';
        }
        if (pl) {
          // 称重物料按实际称重收货，可以比订购数量多出容差（v0.7.13）
          const due = poLineDue(pl);
          const cap = m.weighed ? due + Math.floor((due * data.weighTolerancePct) / 100) : due;
          maxReturn = cap - pl.receivedMilli;
          if (accepted.milli !== null && accepted.milli > maxReturn) {
            errorText = m.weighed
              ? `超出称重容差 ${data.weighTolerancePct}%（最多还能收 ${formatQty(Math.max(0, maxReturn))} ${m.inventoryUnit}）`
              : `超出采购单未到数量（还差 ${formatQty(Math.max(0, maxReturn))} ${m.inventoryUnit}）`;
          }
        }
        if (delivered.milli !== null && accepted.milli !== null) {
          gap = delivered.milli - accepted.milli;
          const hold = l.hold?.trim() ? parseQty(l.hold) : 0;
          rejected = gap - (hold ?? 0);
          if (gap < 0) errorText = '合格实收不能多于送达';
          else if (hold === null || rejected < 0) errorText = errorText ?? '待判不能多于送达减合格实收';
          else if (rejected > 0 && !l.rejectReason.trim()) errorText = errorText ?? '请填写拒收原因';
          else if (l.redeliver.trim() && (parseQty(l.redeliver) === null || parseQty(l.redeliver)! > rejected)) errorText = errorText ?? '待补不能多于拒收数量';
          // 管效期的物料（8.0.7 3.3）：到期日必填，填了生产日期、有保质期的可以不填
          else if (m.expiryTracked && !l.expiresOn && !(l.producedOn && m.shelfLifeDays)) errorText = errorText ?? `「${m.name}」管效期，请填到期日`;
          // 按台 / 件数登记要整数（8.3.13 FR-02）
          else if (mi.measure === 'count' && (delivered.milli % 1000 !== 0 || accepted.milli % 1000 !== 0))
            errorText = errorText ?? `${receiptMeasureText('count', m.inventoryUnit)}登记要填整数（${m.inventoryUnit}）；有小数的请选按重量或自定义单位`;
          after = m.stockMilli + accepted.milli;
        }
        // 货架（P02、P03）：这个仓有货架档案时每行必选；选的货架停用了或不属于这个仓要重选（服务端同样逐行核对）
        if (urgent) {
          if (l.price.trim() && price === null) errorText = errorText ?? '单价格式不正确';
          if (!l.price.trim()) errorText = errorText ?? `请填写单价（元/${m.purchaseUnit}）`;
          if (accepted.milli !== null && price !== null) amount = lineAmountCents(accepted.milli, price, m.purchaseFactorMilli);
        } else if (showPrice && (!pl || l.priceMode === 'differs')) {
          if (l.price.trim() && price === null) errorText = errorText ?? '价格格式不正确';
          else if (pl && price === null) errorText = errorText ?? '请填送货单上的价，或选「一样」';
          else if (!pl && !editing && price === null && m.hasRefPrice === false) errorText = errorText ?? `请照票据填单价（元/${m.purchaseUnit}）：这样东西没有参考价`;
        } else if (!pl && !editing && m.hasRefPrice === false) {
          // 没有采购单的行按物料参考价记账：没有参考价的服务端会拒绝，这里先说明（修改已有的单沿用原来的单价，由服务端核对）
          errorText = errorText ?? '这个物料没有采购单、也没有参考价，系统不知道按什么价入账：请让采购先开采购单，或在物料档案里填参考价';
        }
        if (showPrice && accepted.milli !== null) {
          // 金额照入账的价算：按采购单收的一律按采购价，不一样的等采购确认
          const charge = pl ? pl.priceCents : (price ?? priceHints.get(m.id)?.refPriceCents ?? null);
          if (charge != null) amount = lineAmountCents(accepted.milli, charge, pl?.factorMilli ?? m.purchaseFactorMilli);
        }
        ready = delivered.milli !== null && delivered.milli > 0 && accepted.milli !== null && (!urgent || price !== null) && !errorText;
        break;
      }
    }
    return {
      line: l,
      m,
      qty,
      error: errorText,
      ready: ready && !errorText,
      after,
      amount,
      rejected,
      gap,
      maxReturn,
      book,
      diff,
      big,
      same,
      accepted,
      delivered,
      price,
      srcLine,
      receiptTier,
      poLine: l.poLineId ? poLines.get(l.poLineId) : undefined,
    };
  });
}
