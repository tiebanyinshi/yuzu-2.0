// 采购商城（8.1.32，店主 2026-11-24：商城模块并进柚子、由我们开发，docs/MALL_V8132.md）：商品目录与多供应商比选、采购清单、
// 商城外自主申请、我的采购需求、供应链需求池、SKU 维护与审核。提交生成同一种采购需求单（XQ，来源「商城」）。
// 金额一律整数分，数量千分之一单位；含税价 = 未税价 ×（1 + 税率），按分四舍五入。

import { shiftDate } from './labels';
import { formatYuan } from './money';
import { formatQty, parseQty } from './quantity';

export type ShopSkuStatus = 'draft' | 'pending' | 'approved' | 'disabled';
export const SHOP_SKU_STATUS_LABELS: Record<ShopSkuStatus, string> = { draft: '草稿', pending: '待审核', approved: '已上架', disabled: '已停用' };

/** 为什么不能采购（按这个顺序取第一个）；全都不是 = 可采购 */
export type ShopBlock = 'core_pending' | 'draft' | 'pending' | 'disabled' | 'supplier' | 'unit' | 'expired' | 'store';
export const SHOP_BLOCK_LABELS: Record<ShopBlock, string> = {
  core_pending: '改价审核中',
  draft: '草稿',
  pending: '待审核上架',
  disabled: '已停用',
  supplier: '供应商未准入',
  unit: '物料的采购单位改过了，要重新审核上架',
  expired: '价格已过期',
  store: '这家门店不适用',
};

/** 比价页含起订量不足的阻断原因 */
export type ShopCompareBlock = ShopBlock | 'below_moq';
export const SHOP_COMPARE_BLOCK_LABELS: Record<ShopCompareBlock, string> = {
  ...SHOP_BLOCK_LABELS,
  below_moq: '未达起订量',
};

/** 含税单价（分）：未税 ×（1 + 税率），整数四舍五入到分（避免浮点误差） */
/**
 * 没有所属部门时的提示（8.2.32 R7）：说清是自己的员工档案；能替别的部门提的（店主、采购审核）选了部门就能提交，多一句。
 * 服务端提交前路由预览与商城页面共用
 */
export const missingDeptText = (canPickDepartment: boolean) =>
  canPickDepartment ? '你的员工档案还没有所属部门，补齐后才能提交；也可以先在上面选申请部门。' : '你的员工档案还没有所属部门，补齐后才能提交。';

export function grossCents(priceCents: number, taxRateBp: number): number {
  if (priceCents <= 0) return 0;
  return Number((BigInt(priceCents) * BigInt(10_000 + taxRateBp) + 5_000n) / 10_000n);
}

/** 货款含税额（分）：ceil(未税单价 × 数量 × (1 + 税率))，纯整数运算，禁止浮点累加 */
export function lineGoodsCents(priceCents: number, taxRateBp: number, qtyMilli: number): number {
  if (priceCents <= 0 || qtyMilli <= 0) return 0;
  const num = BigInt(priceCents) * BigInt(qtyMilli) * BigInt(10_000 + taxRateBp);
  const den = 10_000_000n;
  return Number((num + den - 1n) / den);
}

/** 一行的含税总成本（分）：ceil(未税单价 × 数量 × (1 + 税率)) + 运费（运费每次采购固定一笔，不随数量叠加）；比价页与清单复用同一个函数，保证 0 分误差 */
export function lineGrossCents(priceCents: number, taxRateBp: number, qtyMilli: number, freightCents: number): number {
  return lineGoodsCents(priceCents, taxRateBp, qtyMilli) + freightCents;
}

/** 税率（基点）格式化，如 1300 → "13%"、350 → "3.5%"、0 → "0%" */
export function formatTaxRate(taxRateBp: number): string {
  const whole = Math.floor(taxRateBp / 100);
  const frac = taxRateBp % 100;
  if (frac === 0) return `${whole}%`;
  return `${whole}.${String(frac).padStart(2, '0').replace(/0+$/, '')}%`;
}

/** 一个规格的报价：价、税、起订、交期、运费、有效期与适用门店 */
interface ShopQuote {
  skuCode: string;
  priceVersion: number;
  priceCents: number;
  taxRateBp: number;
  grossCents: number;
  moqMilli: number;
  leadDays: number;
  freightCents: number;
  validUntil: string;
  /** 适用门店（空 = 全部） */
  stores: { id: number; name: string }[];
}

export interface ShopOffer extends ShopQuote {
  skuId: number;
  supplier: { id: number; name: string; admission: string };
  status: ShopSkuStatus;
  corePending: boolean;
  /** 在选的门店能不能采购；不能的写原因 */
  block: ShopBlock | null;
}

export interface ShopItem {
  /** imageIds：商品图（8.1.50，最多 6 张，第 1 张是封面；地址 shopImageUrl(id)，没有为空）；formerCodes：换过的旧编码，搜索用 */
  material: { id: number; code: string; formerCodes?: string[]; name: string; category: string; specification: string; unit: string; note: string; imageIds: number[] };
  offers: ShopOffer[];
  /** 可采购的报价里最低的含税单价（没有可采购的为空） */
  fromGrossCents: number | null;
  purchasable: number;
}

export interface ShopCatalog {
  storeId: number;
  stores: { id: number; name: string; entityId: number | null }[];
  entities: { id: number; name: string }[];
  /** 能替别的部门提的（店主、采购审核）选部门用；其他人为空 */
  departments: { id: number; name: string }[];
  categories: { name: string; count: number }[];
  items: ShopItem[];
  purposes: string[];
  me: {
    departmentId: number | null;
    departmentName: string | null;
    canPickDepartment: boolean;
    canPool: boolean;
    canManageSku: boolean;
    canApproveSku: boolean;
    canEditMaster: boolean;
    /**
     * 看不看得到价（店主 2026-12-13，shared/request-prices.ts）：看不到的人，目录、比价、清单里的单价、运费、金额都是空的（类型上仍写数字），
     * 各家报价的先后由服务端排好（能下单的在前、便宜的在前）；页面按这一项不显示价格、不按价格重排
     */
    seesPrices: boolean;
  };
  today: string;
}

export const SHOP_CUSTOM_UNITS = ['个', '条', '件', '套', '箱', '台', '卷', '瓶', '包', '批', '其他'] as const;

export interface ShopSku extends ShopQuote {
  id: number;
  material: { id: number; code: string; name: string; unit: string };
  supplier: { id: number; name: string; admission: string };
  status: ShopSkuStatus;
  corePending: boolean;
  note: string;
  submittedByName: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  version: number;
  /** 待审的核心改动 */
  pendingChange: { id: number; after: ShopSkuCore; reason: string; requestedByName: string; requestedAt: string } | null;
}

/** 核心信息（改了要审核） */
export interface ShopSkuCore {
  priceCents: number;
  taxRateBp: number;
  moqMilli: number;
  freightCents: number;
  validUntil: string;
  storeIds: number[];
}

export const SHOP_TAX_RATES = [1300, 900, 600, 300, 100, 0] as const;
/** 与服务端 CatalogSubmit / CustomSubmit 一致的数量上限：1,000,000 单位（1,000,000,000 milli） */
export const SHOP_MAX_QTY_MILLI = 1_000_000_000;

/** 比价页单条报价（结构对齐 FR-01 第 6 条，后端切 GET /api/erp/shop/offers 时前端零改动） */
export interface ShopCompareOffer extends ShopQuote {
  skuId: number;
  supplierId: number;
  supplierName: string;
  admission: string;
  admitted: boolean;
  estimatedArrival: string;
  storeIds: number[];
  purchasable: boolean;
  blockReason: ShopCompareBlock | null;
  /** 货款含税额（不含运费） */
  goodsCents: number;
  /** 含税总成本 = lineGoodsCents + freightCents */
  totalCents: number;
}

export interface ShopCompareResult {
  material: ShopItem['material'] | null;
  storeId: number;
  storeName: string;
  today: string;
  updatedAt: string;
  qtyMilli: number;
  offers: ShopCompareOffer[];
  recommendedSkuId: number | null;
  recommendReason: string | null;
  /** 看不看得到价（同 ShopCatalog.me.seesPrices）：看不到时 offers 里的金额是空的，先后与推荐由服务端按总成本排好 */
  seesPrices: boolean;
}

/** 比价页初始数量（与提交上限一致）：优先取 URL ?qty=（超上限按 SHOP_MAX_QTY_MILLI 截断并标记 clamped），否则取可采购报价最小起订量，兜底 1 单位 */
export function resolveCompareQtyMilli(item: ShopItem | undefined, queryQty: string | null): { qtyMilli: number; clamped: boolean } {
  if (queryQty) {
    const parsed = parseQty(queryQty);
    if (parsed !== null && parsed > 0) {
      if (parsed > SHOP_MAX_QTY_MILLI) return { qtyMilli: SHOP_MAX_QTY_MILLI, clamped: true };
      return { qtyMilli: parsed, clamped: false };
    }
  }
  if (!item || item.offers.length === 0) return { qtyMilli: 1000, clamped: false };
  const ok = item.offers.filter((o) => o.block === null);
  const pool = ok.length > 0 ? ok : item.offers;
  return { qtyMilli: Math.min(SHOP_MAX_QTY_MILLI, Math.min(...pool.map((o) => o.moqMilli))), clamped: false };
}

export interface ShopCartLine {
  skuId: number;
  priceVersion: number;
  qtyMilli: number;
}

/**
 * 按物品下单的一行（店主 2026-12-12 ES38）：物品资料里有、这家门店现在没有能下单的报价的物品，不走自主申请，
 * 不指定供应商、没有价，按物品的采购单位提；提交后先核库（有货领用、没货提议平替、都没有再转采购）
 */
export interface ShopMaterialCartLine {
  materialId: number;
  qtyMilli: number;
}

export interface ShopCart {
  storeId: number | null;
  lines: ShopCartLine[];
  /** 按物品下单的行（ES38）；本机存的旧清单没有这一项，读出来按空的算（normalizeShopCart） */
  materialLines: ShopMaterialCartLine[];
}

/** 本机存的清单读出来：旧版本存的没有 materialLines，格式不对的当空清单 */
export function normalizeShopCart(raw: unknown): ShopCart {
  const empty: ShopCart = { storeId: null, lines: [], materialLines: [] };
  if (!raw || typeof raw !== 'object') return empty;
  const r = raw as Partial<ShopCart>;
  const storeId = typeof r.storeId === 'number' ? r.storeId : null;
  const lines = Array.isArray(r.lines) ? r.lines.filter((l) => l && Number.isSafeInteger(l.skuId) && Number.isSafeInteger(l.priceVersion) && Number.isSafeInteger(l.qtyMilli)) : [];
  const materialLines = Array.isArray(r.materialLines) ? r.materialLines.filter((l) => l && Number.isSafeInteger(l.materialId) && Number.isSafeInteger(l.qtyMilli) && l.qtyMilli > 0) : [];
  return { storeId, lines, materialLines };
}

/** 清单一共几行（选了报价的 + 按物品下单的） */
export const shopCartCount = (cart: ShopCart) => cart.lines.length + cart.materialLines.length;

/**
 * 按物品下单加进清单（纯函数，ES38）：同一样物品已经按物品加过的数量合在一起；按报价加过的不再另加（返回 has_offer_line，
 * 请到清单里改那一行）；清单是另一家门店的先清空再加（与选报价一样，清单按门店算）
 */
export function addMaterialCartLine(
  cart: ShopCart,
  material: { id: number; skuIds: readonly number[] },
  qtyMilli: number,
  storeId: number,
): { kind: 'has_offer_line' } | { kind: 'added' | 'merged'; cart: ShopCart; qtyMilli: number } {
  const same = cart.storeId === null || cart.storeId === storeId;
  const base: ShopCart = same ? cart : { storeId, lines: [], materialLines: [] };
  const skuSet = new Set(material.skuIds);
  if (base.lines.some((l) => skuSet.has(l.skuId))) return { kind: 'has_offer_line' };
  const has = base.materialLines.find((l) => l.materialId === material.id);
  const total = Math.min(SHOP_MAX_QTY_MILLI, (has?.qtyMilli ?? 0) + qtyMilli);
  const materialLines = has ? base.materialLines.map((l) => (l.materialId === material.id ? { ...l, qtyMilli: total } : l)) : [...base.materialLines, { materialId: material.id, qtyMilli: total }];
  return { kind: has ? 'merged' : 'added', cart: { storeId, lines: base.lines, materialLines }, qtyMilli: total };
}

export type ShopCompareSort = 'total' | 'unit' | 'lead';

export interface ShopCompareFilters {
  freeShippingOnly: boolean;
  purchasableOnly: boolean;
  admittedOnly: boolean;
}

/**
 * 构造推荐解释（只解释，不自动选中、不隐藏其他行）；服务端 GET /api/erp/shop/offers 与前端聚合共用。
 * amounts: false（下单人看不到价，店主 2026-12-13）：照样按总成本比，说明里不写省了多少钱
 */
export function compareRecommendReason(sortedPurchasable: readonly ShopCompareOffer[], opts: { amounts?: boolean } = {}): string | null {
  const best = sortedPurchasable[0];
  if (!best) return null;
  const second = sortedPurchasable[1];
  if (!second) return '当前唯一可采购报价';
  const saved = second.totalCents - best.totalCents;
  const leadDiff = best.leadDays - second.leadDays;
  const leadText = leadDiff > 0 ? `，交期多 ${leadDiff} 天` : leadDiff < 0 ? `，交期少 ${Math.abs(leadDiff)} 天` : '，交期相同';
  if (saved > 0) return opts.amounts === false ? `综合成本最低${leadText}` : `比次低省 ${formatYuan(saved)}${leadText}`;
  if (leadDiff < 0) return `与次低总成本相同，交期少 ${Math.abs(leadDiff)} 天`;
  return '当前含税总成本最低';
}

/** 比价页排序与筛选（可采购行始终排在阻断行之前） */
export function filterAndSortCompareOffers(offers: readonly ShopCompareOffer[], sort: ShopCompareSort, filters: ShopCompareFilters): ShopCompareOffer[] {
  const filtered = offers.filter((o) => {
    if (filters.freeShippingOnly && o.freightCents !== 0) return false;
    if (filters.purchasableOnly && !o.purchasable) return false;
    if (filters.admittedOnly && !o.admitted) return false;
    return true;
  });
  return [...filtered].sort((a, b) => {
    if (a.purchasable !== b.purchasable) return a.purchasable ? -1 : 1;
    if (sort === 'unit') {
      if (a.grossCents !== b.grossCents) return a.grossCents - b.grossCents;
      if (a.totalCents !== b.totalCents) return a.totalCents - b.totalCents;
    } else if (sort === 'lead') {
      if (a.leadDays !== b.leadDays) return a.leadDays - b.leadDays;
      if (a.totalCents !== b.totalCents) return a.totalCents - b.totalCents;
    } else {
      if (a.totalCents !== b.totalCents) return a.totalCents - b.totalCents;
      if (a.leadDays !== b.leadDays) return a.leadDays - b.leadDays;
    }
    return a.skuId - b.skuId;
  });
}

/**
 * 看不到价的人的比价页排序与筛选（店主 2026-12-13）：报价已经由服务端按「可采购优先 → 含税总成本 → 交期」排好、金额是空的，
 * 这里不碰价格：默认照来的先后（只保证可采购的在前），选「交期最短」才按交期重排；没有「只看包邮」
 */
export function keepOrderCompareOffers(offers: readonly ShopCompareOffer[], sort: ShopCompareSort, filters: Omit<ShopCompareFilters, 'freeShippingOnly'>): ShopCompareOffer[] {
  const filtered = offers.filter((o) => (!filters.purchasableOnly || o.purchasable) && (!filters.admittedOnly || o.admitted));
  return [...filtered].sort((a, b) => {
    if (a.purchasable !== b.purchasable) return a.purchasable ? -1 : 1;
    return sort === 'lead' ? a.leadDays - b.leadDays : 0;
  });
}

/** 查清单里是否已有该物料的某家报价（仅同门店有效） */
export function findMaterialCartLine(cart: ShopCart, storeId: number, materialSkuIds: readonly number[]): ShopCartLine | null {
  if (cart.storeId !== null && cart.storeId !== storeId) return null;
  const set = new Set(materialSkuIds);
  return cart.lines.find((l) => set.has(l.skuId)) ?? null;
}

/**
 * 比价页「选这家」写入清单（纯函数）：
 * - 清单属于另一门店且非空 → 除非 allowResetOtherStore 为 true，否则返回 cross_store（不静默覆写）；
 * - 该物料已在清单 → 原位替换（保留 1 行、不重复计运费，去掉同物料可能残留的其他 SKU）；
 * - 该物料不在清单 → 追加一行。
 */
export function applyCompareCartSelection(
  cart: ShopCart,
  offer: Pick<ShopCompareOffer, 'skuId' | 'priceVersion'>,
  materialSkuIds: readonly number[],
  qtyMilli: number,
  storeId: number,
  allowResetOtherStore = false,
  /** 这样物品：清单里按物品下单的那一行（ES38）选了报价以后换成这家，不留两行 */
  materialId: number | null = null,
): { kind: 'cross_store' } | { kind: 'added' | 'updated' | 'replaced'; cart: ShopCart; replacedSkuId?: number } {
  const otherStore = shopCartCount(cart) > 0 && cart.storeId !== null && cart.storeId !== storeId;
  if (otherStore && !allowResetOtherStore) return { kind: 'cross_store' };
  const baseLines = otherStore ? [] : cart.lines;
  const hadMaterialLine = !otherStore && materialId !== null && cart.materialLines.some((l) => l.materialId === materialId);
  const materialLines = otherStore ? [] : cart.materialLines.filter((l) => l.materialId !== materialId);
  const matSet = new Set(materialSkuIds);
  const existingIdx = baseLines.findIndex((l) => matSet.has(l.skuId));
  const nextLine: ShopCartLine = { skuId: offer.skuId, priceVersion: offer.priceVersion, qtyMilli };
  if (existingIdx >= 0) {
    const prev = baseLines[existingIdx]!;
    const lines: ShopCartLine[] = [];
    for (let i = 0; i < baseLines.length; i += 1) {
      if (i === existingIdx) lines.push(nextLine);
      else if (!matSet.has(baseLines[i]!.skuId)) lines.push(baseLines[i]!);
    }
    return {
      kind: prev.skuId === offer.skuId ? 'updated' : 'replaced',
      cart: { storeId, lines, materialLines },
      replacedSkuId: prev.skuId === offer.skuId ? undefined : prev.skuId,
    };
  }
  return {
    kind: hadMaterialLine ? 'replaced' : 'added',
    cart: { storeId, lines: [...baseLines, nextLine], materialLines },
  };
}

/** 将 catalog 已返回的报价聚合成比价页结构；默认按「可采购优先 → 含税总成本升序 → 交期升序」排序 */
export function buildCompareOffers(catalog: ShopCatalog, materialId: number, qtyMilli: number, updatedAt: string): ShopCompareResult {
  const storeName = catalog.stores.find((s) => s.id === catalog.storeId)?.name ?? `门店 ${catalog.storeId}`;
  const item = catalog.items.find((i) => i.material.id === materialId);
  const seesPrices = catalog.me.seesPrices;
  if (!item) {
    return { material: null, storeId: catalog.storeId, storeName, today: catalog.today, updatedAt, qtyMilli, offers: [], recommendedSkuId: null, recommendReason: null, seesPrices };
  }
  const offers: ShopCompareOffer[] = item.offers.map((o) => {
    const blockReason: ShopCompareBlock | null = o.block ?? (qtyMilli < o.moqMilli ? 'below_moq' : null);
    const goodsCents = lineGoodsCents(o.priceCents, o.taxRateBp, qtyMilli);
    const totalCents = lineGrossCents(o.priceCents, o.taxRateBp, qtyMilli, o.freightCents);
    return {
      skuId: o.skuId,
      skuCode: o.skuCode,
      priceVersion: o.priceVersion,
      supplierId: o.supplier.id,
      supplierName: o.supplier.name,
      admission: o.supplier.admission,
      admitted: o.supplier.admission === 'approved',
      priceCents: o.priceCents,
      taxRateBp: o.taxRateBp,
      grossCents: o.grossCents,
      freightCents: o.freightCents,
      moqMilli: o.moqMilli,
      leadDays: o.leadDays,
      estimatedArrival: shiftDate(catalog.today, o.leadDays),
      validUntil: o.validUntil,
      storeIds: o.stores.map((s) => s.id),
      stores: o.stores,
      purchasable: blockReason === null,
      blockReason,
      goodsCents,
      totalCents,
    };
  });
  // 看不到价（店主 2026-12-13）：这里没有价可比，照目录里服务端排好的先后，只把这个数量下买不了的挪到后面；推荐等服务端的比价结果
  const sorted = seesPrices
    ? filterAndSortCompareOffers(offers, 'total', { freeShippingOnly: false, purchasableOnly: false, admittedOnly: false })
    : keepOrderCompareOffers(offers, 'total', { purchasableOnly: false, admittedOnly: false });
  const ok = sorted.filter((o) => o.purchasable);
  return {
    material: item.material,
    storeId: catalog.storeId,
    storeName,
    today: catalog.today,
    updatedAt,
    qtyMilli,
    offers: sorted,
    recommendedSkuId: seesPrices ? (ok[0]?.skuId ?? null) : null,
    recommendReason: seesPrices ? compareRecommendReason(ok) : null,
    seesPrices,
  };
}

/** 目录首页一次排出来的卡片数（店主 2026-12-11 ES37：物品资料都进商城，几千样一次全排会卡）；往下翻到底再接着排这么多 */
export const SHOP_CATALOG_PAGE = 60;

/** 自主申请预先填好的几项 */
export interface ShopCustomPrefill {
  name: string;
  details: string;
  /** 采购单位；超过自主申请的 8 个字时为空（照原来的默认） */
  unit: string | null;
  expectedCategory: string;
}

/**
 * 商城里还没有报价的物品点「自主申请」（店主 2026-12-11 ES37）：带上物品资料的名称、规格与 SKU 编码、采购单位、分类，
 * 部门只要填数量和理由。超出自主申请字数上限的不带（单位 8 个字、分类 32 个字），名称、说明按上限截断（100、1000 个字，同 shop.ts CustomSubmit）。
 */
export function customPrefillOf(m: Pick<ShopItem['material'], 'code' | 'name' | 'specification' | 'unit' | 'category'>): ShopCustomPrefill {
  const spec = m.specification.trim();
  const unit = m.unit.trim();
  const category = m.category.trim();
  return {
    name: m.name.trim().slice(0, 100),
    details: [spec && `规格：${spec}`, `SKU 编码：${m.code}`].filter(Boolean).join('；').slice(0, 1000),
    unit: unit && unit.length <= 8 ? unit : null,
    expectedCategory: category.length <= 32 ? category : '',
  };
}

export interface ShopCardMeta {
  fastestLeadDays: number | null;
  hasFreeShipping: boolean;
  minMoqMilli: number | null;
}

/** 商品卡摘要信息（FR-09）：只统计当前门店可采购报价的最快交期、是否含包邮与最小起订量 */
export function catalogCardSummary(item: ShopItem): ShopCardMeta {
  const ok = item.offers.filter((o) => o.block === null);
  if (ok.length === 0) return { fastestLeadDays: null, hasFreeShipping: false, minMoqMilli: null };
  return {
    fastestLeadDays: Math.min(...ok.map((o) => o.leadDays)),
    hasFreeShipping: ok.some((o) => o.freightCents === 0),
    minMoqMilli: Math.min(...ok.map((o) => o.moqMilli)),
  };
}

export type ShopCartIssueKind = 'store' | 'missing' | 'blocked' | 'price_changed' | 'below_moq' | 'duplicate';

export interface ShopCartIssue {
  key: string;
  skuId: number | null;
  /** 按物品下单的行（ES38）出的问题：定位用 */
  materialId?: number;
  kind: ShopCartIssueKind;
  label: string;
  detail: string;
}

export interface ShopCartGroupedRow {
  line: ShopCartLine;
  item: ShopItem | null;
  offer: ShopOffer | null;
  unit: string;
  goodsCents: number;
  freightCents: number;
  totalCents: number;
  moqReached: boolean;
  moqShortfallMilli: number;
  moqPercent: number;
  problemKind: Exclude<ShopCartIssueKind, 'store'> | null;
  problem: string | null;
}

export interface ShopCartSupplierGroup {
  key: string;
  supplierId: number | null;
  supplierName: string;
  admission: string | null;
  rows: ShopCartGroupedRow[];
  goodsCents: number;
  freightCents: number;
  subtotalCents: number;
}

/** 按物品下单的一行（ES38）：没有供应商、没有价，提交后先核库 */
export interface ShopCartMaterialRow {
  line: ShopMaterialCartLine;
  item: ShopItem | null;
  unit: string;
  problemKind: 'missing' | 'duplicate' | null;
  problem: string | null;
}

export interface ShopCartSummary {
  sameStore: boolean;
  groups: ShopCartSupplierGroup[];
  /** 按物品下单的行（ES38）：单列一组「先核库，供应商与价格由采购定」，不算进金额 */
  materialRows: ShopCartMaterialRow[];
  issues: ShopCartIssue[];
  /** 选了报价的行与按物品下单的行一共几行 */
  lineCount: number;
  goodsCents: number;
  freightCents: number;
  totalCents: number;
  priceChangedSkuIds: number[];
}

/** 采购清单按供应商分组并汇总问题与金额（FR-06）：复用 lineGoodsCents / lineGrossCents，保证组小计之和严格等于总计且与比价页 0 分误差 */
export function groupShopCart(catalog: ShopCatalog, cart: ShopCart): ShopCartSummary {
  const sameStore = cart.storeId === null || cart.storeId === catalog.storeId;
  const issues: ShopCartIssue[] = [];
  if (!sameStore) {
    const cartStoreName = catalog.stores.find((s) => s.id === cart.storeId)?.name;
    issues.push({
      key: 'store',
      skuId: null,
      kind: 'store',
      label: '门店不一致',
      detail: cartStoreName ? `这份清单是按「${cartStoreName}」加的，请切回该门店或清空重选` : '这份清单是按另一家门店加的，请在首页把门店换回来再提交，或清空重选',
    });
  }

  const groupMap = new Map<string, ShopCartSupplierGroup>();
  const priceChangedSkuIds: number[] = [];

  for (const line of cart.lines) {
    const item = catalog.items.find((i) => i.offers.some((o) => o.skuId === line.skuId)) ?? null;
    const offer = item?.offers.find((o) => o.skuId === line.skuId) ?? null;
    const unit = item?.material.unit ?? '';
    const goodsCents = offer ? lineGoodsCents(offer.priceCents, offer.taxRateBp, line.qtyMilli) : 0;
    const freightCents = offer?.freightCents ?? 0;
    const totalCents = offer ? lineGrossCents(offer.priceCents, offer.taxRateBp, line.qtyMilli, freightCents) : 0;

    let problemKind: Exclude<ShopCartIssueKind, 'store'> | null = null;
    let problem: string | null = null;
    if (!offer) {
      problemKind = 'missing';
      problem = '这条报价已经没有了';
    } else if (offer.block) {
      problemKind = 'blocked';
      problem = SHOP_BLOCK_LABELS[offer.block];
    } else if (offer.priceVersion !== line.priceVersion) {
      problemKind = 'price_changed';
      // 看不到价的人（店主 2026-12-13）：不说「新价」，只说报价变了要再确认一次
      problem = catalog.me.seesPrices ? '加清单以后改过价：请确认新价' : '加清单以后这家的报价有变动：请确认后再提交';
      priceChangedSkuIds.push(line.skuId);
    } else if (line.qtyMilli < offer.moqMilli) {
      problemKind = 'below_moq';
      problem = `低于起订量 ${formatQty(offer.moqMilli)}${unit ? ` ${unit}` : ''}`;
    }

    const moqMilli = offer?.moqMilli ?? 0;
    const moqReached = !offer || line.qtyMilli >= moqMilli;
    const moqShortfallMilli = offer && line.qtyMilli < moqMilli ? moqMilli - line.qtyMilli : 0;
    const moqPercent = !offer || moqMilli <= 0 ? 100 : Math.min(100, Math.floor((line.qtyMilli * 100) / moqMilli));

    const name = item?.material.name ?? `SKU ${line.skuId}`;
    if (problem && problemKind) {
      issues.push({
        key: `${problemKind}-${line.skuId}`,
        skuId: line.skuId,
        kind: problemKind,
        label: name,
        detail: problem,
      });
    }

    const gKey = offer ? `sup-${offer.supplier.id}` : 'unknown';
    let group = groupMap.get(gKey);
    if (!group) {
      group = {
        key: gKey,
        supplierId: offer?.supplier.id ?? null,
        supplierName: offer?.supplier.name ?? '失效或已下架报价',
        admission: offer?.supplier.admission ?? null,
        rows: [],
        goodsCents: 0,
        freightCents: 0,
        subtotalCents: 0,
      };
      groupMap.set(gKey, group);
    }
    group.rows.push({
      line,
      item,
      offer,
      unit,
      goodsCents,
      freightCents,
      totalCents,
      moqReached,
      moqShortfallMilli,
      moqPercent,
      problemKind,
      problem,
    });
    group.goodsCents += goodsCents;
    group.freightCents += freightCents;
    group.subtotalCents += totalCents;
  }

  // 按物品下单的行（ES38）：物品停用了（目录里没有了）、同一样物品又按报价加了一行的要先处理
  const offerMaterials = new Set(cart.lines.flatMap((l) => catalog.items.filter((i) => i.offers.some((o) => o.skuId === l.skuId)).map((i) => i.material.id)));
  const materialRows: ShopCartMaterialRow[] = cart.materialLines.map((line) => {
    const item = catalog.items.find((i) => i.material.id === line.materialId) ?? null;
    let problemKind: ShopCartMaterialRow['problemKind'] = null;
    let problem: string | null = null;
    if (!item) {
      problemKind = 'missing';
      problem = '这样物品已经停用或不在商城里了';
    } else if (offerMaterials.has(line.materialId)) {
      problemKind = 'duplicate';
      problem = '这样物品又按供应商报价加了一行：删掉一行，数量合在留下的那行';
    }
    if (problemKind && problem)
      issues.push({ key: `${problemKind}-m${line.materialId}`, skuId: null, materialId: line.materialId, kind: problemKind, label: item?.material.name ?? `物品 ${line.materialId}`, detail: problem });
    return { line, item, unit: item?.material.unit ?? '', problemKind, problem };
  });

  const groups = [...groupMap.values()];
  const goodsCents = groups.reduce((s, g) => s + g.goodsCents, 0);
  const freightCents = groups.reduce((s, g) => s + g.freightCents, 0);
  const totalCents = groups.reduce((s, g) => s + g.subtotalCents, 0);

  return {
    sameStore,
    groups,
    materialRows,
    issues,
    lineCount: shopCartCount(cart),
    goodsCents,
    freightCents,
    totalCents,
    priceChangedSkuIds,
  };
}

/** 供应商档案列表行（FR-03）：复用 ERP suppliers + supplier_licenses + mall_skus 单一数据源 */
export interface ShopSupplierRow {
  id: number;
  code: string;
  name: string;
  active: boolean;
  admission: string;
  admissionNote: string;
  categories: string[];
  activeSkuCount: number;
  totalSkuCount: number;
  lastPriceChangeAt: string | null;
  avgLeadDays: number | null;
  /** 字段级权限受控：无权限时为 null，页面展示「联系采购获取」 */
  contact: string | null;
  phone: string | null;
  note: string;
}

export interface ShopSupplierDetail extends ShopSupplierRow {
  admissionByName: string | null;
  admissionAt: string | null;
  licenses: { id: number; kind: string; name: string; licenseNo: string; validUntil: string | null; mediaUrl: string | null; addedByName: string; addedAt: string }[];
  skus: {
    id: number;
    skuCode: string;
    materialId: number;
    materialCode: string;
    materialName: string;
    unit: string;
    priceCents: number;
    taxRateBp: number;
    grossCents: number;
    moqMilli: number;
    leadDays: number;
    freightCents: number;
    validUntil: string;
    status: ShopSkuStatus;
    corePending: boolean;
  }[];
  history: { orderCount: number; totalAmountCents: number };
}

/** 集团物料主档列表行（FR-04）：复用 ERP materials + mall_skus 单一数据源；单位变更仍走原 ERP 档案并触发关联 SKU 重审 */
export interface ShopMaterialRow {
  id: number;
  code: string;
  name: string;
  category: string;
  specification: string;
  unit: string;
  inventoryUnit: string;
  note: string;
  active: boolean;
  skuCount: number;
  activeSkuCount: number;
  supplierCount: number;
  lowestGrossCents: number | null;
  /** 商品图（8.1.50）：第 1 张是封面 */
  imageIds: number[];
}

/** 每样物料最多几张商品图（8.1.50，迁移 510） */
export const SHOP_MAX_MATERIAL_IMAGES = 6;

/** 商品图批量导入（8.1.55）：一行一样物料 */
export interface ShopImageImportRow {
  /** 文件里的第几行 */
  row: number;
  materialId: number | null;
  materialCode: string;
  materialName: string;
  /** 这一行表里放了几张图 */
  fileImages: number;
  /** 导入前、导入后各几张 */
  before: number;
  after: number;
  changed: boolean;
  issues: string[];
}

export interface ShopImageImportResult {
  mode: 'append' | 'replace';
  applied: boolean;
  rows: ShopImageImportRow[];
  issueCount: number;
  changedCount: number;
}
/** 商品图的地址：采购商城的人都能看（只给挂在物料上的图） */
export const shopImageUrl = (imageId: number) => `/api/erp/shop/images/${imageId}`;

/** 提交前审批路由预览（FR-02）：由 ERP 后端按真实采购规则、部门主管与总仓结存计算，前端只展示 */
export interface ShopRoutePreviewNode {
  key: 'dept_confirm' | 'stock_check' | 'purchase_review' | 'po_order' | 'receive';
  label: string;
  role: string;
  status: 'active' | 'auto' | 'skipped' | 'blocked';
}

export interface ShopRoutePreviewHint {
  code: string;
  tone: 'info' | 'warning' | 'neutral';
  text: string;
}

export interface ShopRoutePreview {
  nodes: ShopRoutePreviewNode[];
  hints: ShopRoutePreviewHint[];
  estimateCents: number | null;
  hasUnpriced: boolean;
}

/** 供应链后台总览（FR-05 & FR-10 & UX-10）：一次返回 4 统计卡、近 7 日增量与待办明细 */
export interface ShopOverview {
  counts: {
    materials: number;
    activeMaterials: number;
    suppliers: number;
    admittedSuppliers: number;
    activeSkus: number;
    totalSkus: number;
    pendingSkus: number;
    pendingSkuChanges: number;
    pendingSuppliers: number;
    totalTodos: number;
  };
  recent: {
    materialsWeek: number;
    suppliersWeek: number;
    skusWeek: number;
    requestsWeek: number;
  };
  todos: {
    pendingSkus: number;
    pendingSkuChanges: number;
    pendingSuppliers: number;
  };
}

// ───────────────────────── SKU 批量导入（8.3.60，店主 2026-12-05，docs/MALL_V8132.md 第 6 节） ─────────────────────────

/** 模板的列（带 * 的必填；物料、供应商写编码或名称都认，编码优先） */
export const SHOP_SKU_IMPORT_COLUMNS = [
  'SKU编码',
  '物料编码',
  '物料名称',
  '供应商编码',
  '供应商名称',
  '未税单价（元）',
  '税率（%）',
  '起订量',
  '交期（天）',
  '运费（元）',
  '价格有效期至',
  '适用门店',
  '备注',
] as const;
export const SHOP_SKU_IMPORT_REQUIRED = ['SKU编码', '未税单价（元）', '价格有效期至'] as const;
/** 一份最多几行 */
export const SHOP_SKU_IMPORT_MAX_ROWS = 2000;

export interface ShopSkuImportIssue {
  /** 文件里的行号（Excel 的行号；CSV 表头是第 1 行） */
  row: number;
  skuCode: string;
  message: string;
}

/** 预览里能建的一条 */
export interface ShopSkuImportReady {
  row: number;
  skuCode: string;
  materialName: string;
  supplierName: string;
  /** 报价按的采购单位（物料现在的采购单位） */
  unit: string;
  priceCents: number;
  taxRateBp: number;
}

/** 编码已有的一行（店主 2026-12-05「SKU 导入的编码已有时也提醒是否覆盖」） */
export interface ShopSkuImportExisting {
  row: number;
  skuCode: string;
  status: ShopSkuStatus;
  materialName: string;
  supplierName: string;
}

/**
 * 勾了覆盖时一条已有 SKU 怎么改：draft 草稿直接按表改；minor 只改交期、备注（核心信息没变）；
 * change 交期、备注直接改，价格等核心信息提一张「改动」，审核通过才生效（同在 SKU 维护里提改动）
 */
export type ShopSkuImportAction = 'draft' | 'minor' | 'change';
export const SHOP_SKU_IMPORT_ACTION_LABELS: Record<ShopSkuImportAction, string> = { draft: '草稿直接改', minor: '只改交期、备注', change: '提改动待审核' };
export interface ShopSkuImportUpdate {
  row: number;
  skuCode: string;
  action: ShopSkuImportAction;
}

export interface ShopSkuImportPreview {
  fileName: string;
  fileSha256: string;
  rowCount: number;
  ready: ShopSkuImportReady[];
  /** 编码已有的行（不管勾没勾覆盖都列出来，页面上问要不要覆盖） */
  existing: ShopSkuImportExisting[];
  /** 这次预览是不是按「覆盖已有的 SKU」算的 */
  overwrite: boolean;
  /** 勾了覆盖时，已有的那几条怎么改 */
  updates: ShopSkuImportUpdate[];
  skipped: ShopSkuImportIssue[];
  failed: ShopSkuImportIssue[];
  warnings: ShopSkuImportIssue[];
  duplicateOf: { id: number; createdAt: string; createdByName: string } | null;
}

export interface ShopSkuImportResult {
  id: number;
  fileName: string;
  rowCount: number;
  createdCount: number;
  /** 覆盖了几条已有的 SKU（其中提了改动待审核的几条） */
  updatedCount: number;
  changeCount: number;
  /** 建好以后是不是一并提交了审核（否则是草稿） */
  submitted: boolean;
  skipped: ShopSkuImportIssue[];
  failed: ShopSkuImportIssue[];
  warnings: ShopSkuImportIssue[];
  createdByName: string;
  createdAt: string;
}
