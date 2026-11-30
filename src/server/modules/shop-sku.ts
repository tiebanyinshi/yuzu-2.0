// 采购商城 SKU 能不能采购（8.1.32 起在 shop.ts；8.2.40 拆出来，按原单再提也要用）：
//   SKU 一行的读取列、「为什么不能采购」的判断（blockOf），与按原单再提时锁住 SKU 再核一遍（assertSkusBuyable）。

import { SHOP_BLOCK_LABELS, type ShopBlock, type ShopSkuStatus } from '@shared/shop';
import type { Db } from '../db';
import { unprocessable } from '../lib/errors';

export interface SkuRow {
  id: number;
  materialId: number;
  supplierId: number;
  supplierName: string;
  admission: string;
  skuCode: string;
  priceCents: number;
  taxRateBp: number;
  moqMilli: number;
  leadDays: number;
  freightCents: number;
  validUntil: string;
  storeIds: number[];
  priceVersion: number;
  status: ShopSkuStatus;
  corePending: boolean;
  supplierActive: boolean;
  /** 报价时的采购单位 */
  unit: string;
  /** 物料现在的采购单位、换算与报价时的一样 */
  unitOk: boolean;
}

export const SKU_COLS = (db: Db) => db`
  k.id, k.material_id, k.supplier_id, sp.name AS supplier_name, sp.admission, sp.active AS supplier_active, k.sku_code, k.price_cents, k.tax_rate_bp,
  k.moq_milli, k.lead_days, k.freight_cents, to_char(k.valid_until, 'YYYY-MM-DD') AS valid_until, k.store_ids, k.price_version, k.status, k.core_pending, k.unit,
  (SELECT m.purchase_unit = k.unit AND m.purchase_factor_milli = k.unit_factor_milli FROM materials m WHERE m.id = k.material_id) AS unit_ok`;

/** 这条 SKU 在这家门店为什么不能采购（能买为空），按原型的顺序取第一个 */
export function blockOf(k: Pick<SkuRow, 'corePending' | 'status' | 'admission' | 'supplierActive' | 'validUntil' | 'storeIds' | 'unitOk'>, storeId: number, today: string): ShopBlock | null {
  if (k.corePending) return 'core_pending';
  if (k.status !== 'approved') return k.status;
  if (k.admission !== 'approved' || !k.supplierActive) return 'supplier';
  if (!k.unitOk) return 'unit';
  if (k.validUntil < today) return 'expired';
  if (k.storeIds.length && !k.storeIds.map(Number).includes(storeId)) return 'store';
  return null;
}

/**
 * 按原单再提（8.2.40，Codex 审查 #86）：选品的行照原单的 SKU，建单的事务里按 SKU 编号锁住（FOR SHARE，与从清单提交同一个先后：按 id 升序）
 * 再核一遍——现在不能采购了拒绝 SKU_UNAVAILABLE，数量低于现在的起订量拒绝 BELOW_MOQ（与从清单提交同一套话）。价格照原单，不在这里比
 */
export async function assertSkusBuyable(db: Db, lines: { mallSkuCode: string | null; name: string; qtyMilli: number }[], storeId: number | null, today: string) {
  const codes = [...new Set(lines.map((l) => l.mallSkuCode).filter((c): c is string => !!c))];
  if (!codes.length) return;
  const rows = await db<(SkuRow & { materialName: string })[]>`
    SELECT ${SKU_COLS(db)}, m.name AS material_name
    FROM mall_skus k JOIN suppliers sp ON sp.id = k.supplier_id JOIN materials m ON m.id = k.material_id
    WHERE k.sku_code IN ${db(codes)} ORDER BY k.id FOR SHARE OF k`;
  const byCode = new Map(rows.map((k) => [k.skuCode, k]));
  for (const l of lines) {
    if (!l.mallSkuCode) continue;
    const k = byCode.get(l.mallSkuCode);
    if (!k) throw unprocessable('SKU_UNAVAILABLE', `「${l.name}」在商城里已经没有了，请删掉这一行或到商城重新选品`);
    const block = blockOf(k, storeId ?? 0, today);
    if (block) throw unprocessable('SKU_UNAVAILABLE', `「${k.materialName}」（${k.supplierName}）现在不能采购：${SHOP_BLOCK_LABELS[block]}，请删掉这一行或到商城换一家`);
    if (l.qtyMilli < Number(k.moqMilli)) throw unprocessable('BELOW_MOQ', `「${k.materialName}」（${k.supplierName}）低于起订量，请改数量`);
  }
}
