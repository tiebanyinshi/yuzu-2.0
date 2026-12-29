import { DEFAULT_COUNT_BIG_CENTS, DEFAULT_COUNT_BIG_PCT, type DeptStockMeta, type InvDocType, type Material, type WarehouseStockRow } from '@shared/inventory';
import { useInvSettings, useMaterials, useSuppliers } from './queries';
import { useDeptMeta, useDeptStock } from '../dept-stock/queries';
import { useMemo } from 'react';

// ───────────────────────── 入口：库存（总仓）或本部门小仓（v0.7.11） ─────────────────────────

/**
 * 表单服务于哪个入口：库存页（总仓、领料与退回、按采购单收货）、本部门小仓（部门的初始库存、耗用、报损、盘点），
 * 或急采（8.0.1 起由采购在「采购 → 急采」登记，CG05：数据按总仓，给哪个部门买的在表头选）
 */
export interface FormScope {
  /** direct：库管入库（8.1.9，docs/ERP_V819.md 第 3 节）：与总仓收货一样，只是不选采购单、直接选物料（单价由系统取，页面不填，2026-12-13） */
  kind: 'central' | 'dept' | 'urgent' | 'direct';
  dept: { id: number; name: string; warehouseId: number } | null;
  /** 单据接口 */
  api: string;
  home: string;
  docLink: (id: number) => string;
  newLink: (type: InvDocType) => string;
}

export const CENTRAL_SCOPE: FormScope = {
  kind: 'central',
  dept: null,
  api: '/api/inventory/docs',
  home: '/inventory',
  docLink: (id) => `/inventory/docs?doc=${id}`,
  newLink: (t) => `/inventory/new/${t}`,
};

/** 急采（8.0.1，CG05）：走库存单据接口（带 urgent 与部门），回到「采购 → 急采」 */
export const URGENT_SCOPE: FormScope = {
  kind: 'urgent',
  dept: null,
  api: '/api/inventory/docs',
  home: '/purchasing/urgent',
  docLink: (id) => `/purchasing/urgent?doc=${id}`,
  newLink: () => '/purchasing/urgent/new',
};

/** 库管入库（8.1.9，KR1）：走库存单据接口（带 direct），回到库存 */
export const DIRECT_SCOPE: FormScope = {
  kind: 'direct',
  dept: null,
  api: '/api/inventory/docs',
  home: '/inventory',
  docLink: (id) => `/inventory/docs?doc=${id}`,
  newLink: () => '/inventory/direct/new',
};

export function deptScope(dept: { id: number; name: string; warehouseId: number }): FormScope {
  return {
    kind: 'dept',
    dept,
    api: '/api/erp/dept-stock/docs',
    home: `/erp/dept-assets?dept=${dept.id}`,
    docLink: (id) => `/erp/dept-assets?dept=${dept.id}&doc=${id}`,
    newLink: (t) => `/erp/dept-assets/new/${t}?dept=${dept.id}`,
  };
}

/** 部门小仓能登记的单据：耗用、报损、盘点、初始库存（领料与退回由仓库登记；急采 8.0.1 起由采购登记） */
export const DEPT_DOC_TYPES: InvDocType[] = ['direct_use', 'damage', 'count', 'opening'];

/** 部门小仓的物料：部门的员工看不到总仓结存与参考价，库存按本部门小仓 */
export function deptMaterial(m: DeptStockMeta['materials'][number], row: WarehouseStockRow | undefined): Material {
  return {
    ...m,
    refPriceCents: null,
    lowStockRemindAt: null,
    expiryRemindDays: null,
    defaultSupplierId: null,
    defaultSupplierName: null,
    lowStockMilli: null,
    coverDays: row?.coverDays ?? null,
    tracked: true,
    active: true,
    stockMilli: row?.stockMilli ?? 0,
    deptStockMilli: 0,
    effectiveMode: row?.manageMode,
    formerCodes: row?.formerCodes,
    isLow: row?.isLow ?? false,
    dailyUsageMilli: row?.dailyUsageMilli ?? 0,
    daysOfCover: row?.daysOfCover ?? null,
    hasMoves: !!row,
    anyMoves: !!row,
    lastMoveAt: row?.lastMoveAt ?? null,
    note: '',
    location: '',
    barcode: null,
    coverImageId: null,
    isSynthetic: false,
    // 部门小仓不分批（V17）
    expiryTracked: false,
    shelfLifeDays: null,
    replenishMode: row?.replenishMode ?? 'auto',
    replenishRev: 0,
  };
}

/** 按入口取表单要的数据：总仓走库存接口；部门小仓走 /api/erp/dept-stock（部门的员工没有「查看库存」） */
export function useScopeData(scope: FormScope) {
  // 急采按总仓的数据（采购有「查看库存」）
  const central = scope.kind !== 'dept';
  const materialsQ = useMaterials(true, central);
  const suppliersQ = useSuppliers(false, central);
  const settingsQ = useInvSettings(central);
  const meta = useDeptMeta(!central);
  const stock = useDeptStock(central ? null : scope.dept!.id);
  const deptMaterials = useMemo(() => {
    if (central || !meta.data || !stock.data) return undefined;
    const rows = new Map(stock.data.map((r) => [r.materialId, r]));
    return meta.data.materials.map((m) => deptMaterial(m, rows.get(m.id)));
  }, [central, meta.data, stock.data]);
  return {
    materials: central ? materialsQ.data : deptMaterials,
    refetchMaterials: () => (central ? materialsQ.refetch() : stock.refetch()),
    suppliers: central ? suppliersQ.data : meta.data?.suppliers,
    approvalRules: central ? settingsQ.data?.approvalRules : meta.data?.approvalRules,
    urgentCapCents: central ? settingsQ.data?.urgentCapCents : meta.data?.urgentCapCents,
    /** 称重收货容差（%，v0.7.13）：按采购单收货只在总仓 */
    weighTolerancePct: central ? (settingsQ.data?.weighTolerancePct ?? 10) : 10,
    /** 库管入库开着（8.1.9）：总仓收货可以不关联采购单（2026-12-07 P02，IB8） */
    directReceipt: central ? settingsQ.data?.directReceipt === true : false,
    /** 耗用经办人能选的员工（8.0.7 2.3，部门小仓；总仓的耗用默认是自己） */
    staff: central ? undefined : meta.data?.staff,
    /** 盘点大差异（v0.7.30，A8） */
    countBig: {
      countBigPct: (central ? settingsQ.data?.countBigPct : meta.data?.countBigPct) ?? DEFAULT_COUNT_BIG_PCT,
      countBigCents: (central ? settingsQ.data?.countBigCents : meta.data?.countBigCents) ?? DEFAULT_COUNT_BIG_CENTS,
    },
  };
}
