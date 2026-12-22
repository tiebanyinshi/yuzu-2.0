// 03、25、26、33。两个入口使用同一套占用口径。商城记录仍由原需求单管理，撤销后自然释放。
import { assertSupplyOpen, assertUnlinkedSupplyOpen } from '../supplier-eligibility';
import { lineGrossCents, grossCents } from '@shared/shop';
import type { Db } from '../../db';
import { storeTimeZone } from '../../lib/dates';
import { conflict, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import type { LineWrite } from '../requests';

export const normSupplier = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
export async function storeEntity(db: Db, lock = false, storeId = currentStoreId()) {
  const [row] = await db<
    { entityId: number }[]
  >`SELECT s.entity_id FROM stores s JOIN legal_entities e ON e.id=s.entity_id WHERE s.id=${storeId} AND s.active AND e.active ${lock ? db`FOR SHARE OF s, e` : db``}`;
  if (!row?.entityId) throw unprocessable('GF_PETTY_ENTITY', '请先核对当前门店的有效经营主体');
  return Number(row.entityId);
}

export async function lockDepts(db: Db, ids: number[]) {
  for (const id of [...new Set(ids)].sort((a, b) => a - b)) await db`SELECT pg_advisory_xact_lock(hashtextextended(${`gf_quota:${id}`},0))`;
}

// 同一经营主体下别名可以新增。申请共享锁、维护独占锁，再按规范键升序锁当天的供应商。
export async function lockNames(db: Db, entity: number, write = false) {
  const key = `gf_alias:${entity}`;
  if (write) await db`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`;
  else await db`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key},0))`;
}
export interface Vendor {
  id: number | null;
  key: string;
  names: string[];
}
export async function vendor(db: Db, entity: number, raw: string, byId?: number): Promise<Vendor> {
  const key = normSupplier(raw);
  const matches = await db<{ id: number; name: string; code: string; creditCode: string; active: boolean }[]>`
 SELECT s.id,s.name,s.code,s.credit_code,s.active FROM suppliers s WHERE ${
   byId != null
     ? db`s.id=${byId}`
     : db`
 lower(regexp_replace(normalize(s.name,NFKC),'[[:space:]]+','','g'))=${key}
 OR lower(s.code)=${key} OR (s.credit_code<>'' AND lower(s.credit_code)=${key})
 OR EXISTS(SELECT 1 FROM gf_suppliers g WHERE g.credit_code<>'' AND g.credit_code=s.credit_code AND lower(regexp_replace(normalize(g.name,NFKC),'[[:space:]]+','','g'))=${key})
 OR EXISTS(SELECT 1 FROM gf_petty_aliases a WHERE a.entity_id=${entity} AND a.supplier_id=s.id AND a.name_key=${key})`
 }
 ORDER BY s.id LIMIT 2`;
  if (matches.length > 1) throw conflict('GF_PETTY_AMBIGUOUS', '供应商名称对应多份档案，请由供应链核对统一信用代码。');
  const m = matches[0];
  if (!m && byId == null) {
    await assertUnlinkedSupplyOpen(db, key);
    return { id: null, key, names: [key] };
  }
  if (!m?.active) throw unprocessable('SUPPLIER_INACTIVE', '供应商已停用或不存在，请核实后再申请。');
  await assertSupplyOpen(db, Number(m.id));
  const aliases = await db<{ name: string }[]>`SELECT name_key AS name FROM gf_petty_aliases WHERE entity_id=${entity} AND supplier_id=${m.id}
 UNION ALL SELECT name FROM gf_suppliers WHERE credit_code<>'' AND credit_code=${m.creditCode}`;
  return { id: Number(m.id), key: `erp:${m.id}`, names: [...new Set([m.name, m.code, m.creditCode, ...aliases.map((a) => a.name)].filter(Boolean).map(normSupplier))] };
}
export async function lockVendors(db: Db, entity: number, day: string, vs: Vendor[]) {
  for (const key of [...new Set(vs.map((v) => v.key))].sort()) await db`SELECT pg_advisory_xact_lock(hashtextextended(${`gf_petty_supplier:${entity}:${day}:${key}`},0))`;
}
export async function purchaseDeptId(db: Db) {
  const [p] = await db<{ value: number }[]>`SELECT value FROM gf_settings WHERE key='purchase_dept_id'`;
  return p ? Number(p.value) : null;
}
export async function buyerDepartment(db: Db, actorId: number) {
  const [b] = await db<{ departmentId: number | null }[]>`SELECT department_id FROM staff WHERE id=${actorId}`;
  return b?.departmentId == null ? null : Number(b.departmentId);
}

// 商城新单采用与报价预览相同的行价及运费。旧行只有含税参考价，按原价和数量换算，不二次加税。
function mallRows(db: Db, day: string) {
  return db`SELECT r.id,r.department_id,coalesce(r.petty_buyer_dept,s.department_id) AS buyer_dept,
   coalesce(r.entity_id,st.entity_id) AS entity_id,l.supplier_id,l.qty_milli,
   coalesce(r.petty_day,(r.created_at AT TIME ZONE ${storeTimeZone()})::date) AS biz_date,
   CASE WHEN l.petty_unit_cents IS NOT NULL THEN ceil(l.petty_unit_cents::numeric*l.qty_milli*(10000+coalesce(l.tax_rate_bp,0))/10000000)
     ELSE ceil(l.qty_milli::numeric*coalesce(l.ref_price_cents,0)/1000) END + coalesce(l.freight_cents,0) AS amount
   FROM purchase_request_lines l JOIN purchase_requests r ON r.id=l.request_id LEFT JOIN stores st ON st.id=r.store_id LEFT JOIN staff s ON s.id=r.requester_id
   WHERE r.source='mall' AND r.payment_intent='dept_petty' AND r.status NOT IN ('draft','cancelled','rejected')
   AND (r.petty_day IS NULL OR r.petty_day<=${day}::date + interval '1 month')`;
}
export async function mallTaken(db: Db, deptId: number, day: string) {
  const [r] = await db<{ daily: string; monthly: string }[]>`
 SELECT coalesce(sum(amount) FILTER(WHERE biz_date=${day}::date),0)::text AS daily,coalesce(sum(amount),0)::text AS monthly
 FROM (${mallRows(db, day)}) m WHERE department_id=${deptId}
 AND biz_date>=${day.slice(0, 7) + '-01'}::date AND biz_date<${day.slice(0, 7) + '-01'}::date+interval '1 month'`;
  return { day: Number(r!.daily), month: Number(r!.monthly) };
}

export async function supplierTaken(db: Db, entity: number, v: Vendor, day: string) {
  const [gf] = await db<{ amount: string; qty: string; unknown: boolean }[]>`
 SELECT coalesce(sum(amount_cents),0)::text AS amount,coalesce(sum((payload->>'qty')::bigint),0)::text AS qty,bool_or(entity_id IS NULL) AS unknown
 FROM gf_docs d WHERE d.doc_type='petty_purchase' AND (d.entity_id=${entity} OR d.entity_id IS NULL) AND d.payload->>'day'=${day}
   AND (d.payload->>'supplierKey'=${v.key} OR (NOT (d.payload ? 'erpSupplierId') AND lower(normalize(d.payload->>'supplierKey',NFKC)) IN ${db(v.names)}))
   AND d.withdrawn_at IS NULL AND NOT EXISTS(SELECT 1 FROM gf_flows f WHERE f.doc_id=d.id AND f.status='rejected' AND f.round=(SELECT max(round) FROM gf_flows g WHERE g.doc_id=d.id))`;
  const [m] =
    v.id == null
      ? []
      : await db<{ amount: string; qty: string; unknown: boolean }[]>`
 SELECT coalesce(sum(amount),0)::text AS amount,ceil(coalesce(sum(qty_milli),0)/1000)::text AS qty,bool_or(entity_id IS NULL) AS unknown
 FROM (${mallRows(db, day)}) x WHERE (entity_id=${entity} OR entity_id IS NULL) AND supplier_id=${v.id} AND biz_date=${day}::date`;
  if (gf?.unknown || m?.unknown) throw unprocessable('GF_PETTY_LEGACY', '该供应商今天有未注明经营主体的旧单。请先找财务核对，或转正式采购。');
  return { amount: Number(gf!.amount) + Number(m?.amount ?? 0), qty: Number(gf!.qty) + Number(m?.qty ?? 0), mall: Number(m?.amount ?? 0) };
}
export async function buyerTaken(db: Db, entity: number, dept: number, day: string) {
  const [r] = await db<{ total: string }[]>`SELECT (
 (SELECT coalesce(sum(amount_cents),0) FROM gf_docs d JOIN staff s ON s.id=d.created_by
 WHERE d.doc_type='petty_purchase' AND d.entity_id=${entity} AND d.payload->>'day'=${day} AND d.withdrawn_at IS NULL
 AND coalesce((d.payload->>'buyerDepartment')::bigint,s.department_id)=${dept}
 AND NOT EXISTS(SELECT 1 FROM gf_flows f WHERE f.doc_id=d.id AND f.status='rejected' AND f.round=(SELECT max(round) FROM gf_flows g WHERE g.doc_id=d.id)))
 +(SELECT coalesce(sum(amount),0) FROM (${mallRows(db, day)}) x WHERE x.entity_id=${entity} AND x.biz_date=${day}::date AND x.buyer_dept=${dept})
 )::text AS total`;
  return Number(r!.total);
}

export async function priceMallLines(db: Db, lines: LineWrite[], store: number, day: string) {
  const codes = lines.map((l) => l.mallSkuCode ?? '').filter(Boolean);
  const skus = codes.length
    ? await db<{ skuCode: string; priceCents: number; priceVersion: number; supplierId: number; materialId: number; taxRateBp: number; freightCents: number }[]>`
 SELECT k.sku_code,k.price_cents,k.price_version,k.supplier_id,k.material_id,k.tax_rate_bp,k.freight_cents FROM mall_skus k
 WHERE k.sku_code IN ${db(codes)} AND k.status='approved' AND NOT k.core_pending AND (k.valid_until IS NULL OR k.valid_until>=${day}::date)
 AND (cardinality(k.store_ids)=0 OR ${store}=ANY(k.store_ids)) ORDER BY k.id FOR SHARE`
    : [];
  const groups = new Map<number, number>();
  for (const l of lines) {
    if (!l.supplierId || !l.refPriceCents) throw unprocessable('MALL_PETTY_UNPRICED', '请先确定供应商和报价，或保留清单转正式采购，不能按零元占用备用金。');
    const k = skus.find((s) => s.skuCode === l.mallSkuCode);
    if (
      !k ||
      Number(k.supplierId) !== l.supplierId ||
      Number(k.materialId) !== l.materialId ||
      l.priceVersion !== `V${k.priceVersion}` ||
      grossCents(Number(k.priceCents), k.taxRateBp) !== l.refPriceCents ||
      k.taxRateBp !== l.taxRateBp ||
      Number(k.freightCents) !== l.freightCents
    )
      throw unprocessable('MALL_PETTY_PRICE', '当前供应商报价或适用门店与清单不符，请刷新有效报价或转正式采购。');
    l.pettyUnitCents = Number(k.priceCents);
    groups.set(l.supplierId, (groups.get(l.supplierId) ?? 0) + lineGrossCents(l.pettyUnitCents, k.taxRateBp, l.qtyMilli, Number(k.freightCents)));
  }
  return groups;
}
