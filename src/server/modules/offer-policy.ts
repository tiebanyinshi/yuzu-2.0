// ES55。有效供应商按本店、当天即时算，不能把昨天的选择直接当成今天的采购依据。
// SQL 别名约定与 SKU_COLS 一致，m 物料、k 报价、sp 供应商。
import type { Db } from '../db';
import { storeTimeZone, todayIn } from '../lib/dates';
import { currentStoreId } from '../lib/store-context';
import { unprocessable } from '../lib/errors';

// 兼容旧库同一对有多份上架报价的情况，按审核时间和编号确定最新一份。新审核会同时停用旧报价。
export const latestOffer = (db: Db) => db`NOT EXISTS (
  SELECT 1 FROM mall_skus newer
   WHERE newer.material_id = k.material_id AND newer.supplier_id = k.supplier_id AND newer.status = 'approved'
     AND (coalesce(newer.approved_at,newer.created_at),newer.id) > (coalesce(k.approved_at,k.created_at),k.id)
)`;

export const eligibleOffer = (db: Db, day: string, store: number) => db`
  m.active AND m.tracked AND sp.active AND sp.admission='approved'
  AND k.status='approved' AND NOT k.core_pending AND k.valid_until>=${day}::date
  AND (cardinality(k.store_ids)=0 OR ${store} = ANY(k.store_ids))
  AND m.purchase_unit=k.unit AND m.purchase_factor_milli=k.unit_factor_milli
  AND ${latestOffer(db)}`;

// 档案只保存采购明确选过的偏好。自动选中不落库，多一家时不会把第一家误认为人工指定。
export const preferredSupplier = (db: Db, day = todayIn(storeTimeZone()), store = currentStoreId()) => db`(
  SELECT CASE WHEN count(*)=1 THEN min(k.supplier_id)
              ELSE max(k.supplier_id) FILTER (WHERE k.supplier_id=m.default_supplier_id) END
  FROM mall_skus k JOIN suppliers sp ON sp.id=k.supplier_id
  WHERE k.material_id=m.id AND ${eligibleOffer(db, day, store)}
)`;

export async function checkPreference(db: Db, materialId: number, supplierId: number) {
  const [row] = await db`SELECT k.id FROM materials m JOIN mall_skus k ON k.material_id=m.id
    JOIN suppliers sp ON sp.id=k.supplier_id
    WHERE m.id=${materialId} AND k.supplier_id=${supplierId} AND ${eligibleOffer(db, todayIn(storeTimeZone()), currentStoreId())}`;
  if (!row) throw unprocessable('SUPPLIER_OFFER_REQUIRED', '请从本店有效报价中选择默认供应商，或先留空');
}
