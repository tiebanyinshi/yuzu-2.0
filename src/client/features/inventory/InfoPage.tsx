// 信息管理（店主 2026-12-09《ERP 供应链模块优化》需求 4，docs/ERP_SUPPLY_1209.md 第 5 节）：
// 物料档案、供应商档案、部门档案、用料与扣料原来在「库存」的「档案」「用料与扣料」两个页签里，采购商城还有一页供应商档案；
// 现在收成一个 ERP 模块。每个页签里还是原来那一块（接口、权限、保存都没变），数据一条不动。
// 旧地址 /inventory/master（带着查询参数，入库页「新建物料」靠它）、/erp/shop/suppliers 跳过来。
// 店主 2026-12-13（第 26 节）：「用料与扣料」页签拎出去，做成导航里单独的一项（排在成本卡上面，/erp/usage）；/erp/info/usage 跳过去。
// 店主 2026-12-10（第 13 节）：采购商城的「SKU 维护」（上架、改价审核）也收进来做一个页签，旧地址 /erp/shop/skus 跳过来。
// 店主 2026-12-11（第 16 节）：供应商档案的「档案维护」「商城报价与 SKU」两个视图合成一个（ES33）。
// 店主 2026-12-10（第 14 节）：「sku维护和物料档案功能冗余了、只保留SKU维护板块在信息管理模块」——物料档案页签拿掉，并进「SKU 维护」：
// 一样东西一个 SKU 编码（就是物料编码），「物品资料」是原来的物料档案（谁都能看，维护照旧要档案权限），
// 「供应商报价」是原来商城的 SKU 维护（各家报价、上架与改价审核，只给能维护或审核报价的人，看不到价格的同事没有这一块）。
// 库里照旧两层（物料、报价），出入库、采购、配方都挂在物料上，一条不动。旧地址 /erp/info/materials 跳到这里。

import { useMemo } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { INFO_PATH, SKU_ADMIN_PATH, USAGE_PATH } from '@shared/erp';
import type { ShopCatalog, ShopSku } from '@shared/shop';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { PageHeader } from '../../components/AppShell';
import { LoadFailed } from '../../components/LoadFailed';
import { SubNav, useSubTabs, type SubTab } from '../../components/SubNav';
import { Segmented, Skeleton } from '../../components/ui';
import { SkuAdmin } from '../shop/SkuAdmin';
import { CategoriesTab } from './categories/CategoriesTab';
import { MasterSection, type MasterSectionKey, type MaterialQuotes } from './MasterTab';
import { useMaterials } from './queries';

/** SKU 维护（物品资料 + 供应商报价）排第一，地址就是 /erp/info；原来的 /erp/info/skus（报价）跳到 /erp/info?view=quotes */
const SKUS: SubTab = { key: 'skus', label: 'SKU 维护', testId: 'info-tab-skus' };
const CATEGORIES: SubTab = { key: 'categories', label: '分类与编码', testId: 'info-tab-categories' };
const SUPPLIERS: SubTab = { key: 'suppliers', label: '供应商档案', testId: 'info-tab-suppliers' };
const DEPARTMENTS: SubTab = { key: 'departments', label: '部门档案', testId: 'info-tab-departments' };

/** 采购商城的目录（带着「我」能不能维护、审核 SKU）：ERP 开着采购商城才取；SKU 维护用 */
function useShopCatalog(enabled: boolean) {
  return useQuery({ queryKey: ['shop', 'catalog', null], queryFn: () => api.get<ShopCatalog>('/api/erp/shop/catalog'), enabled });
}

export function InfoPage() {
  const can = useCan();
  const session = useSession();
  const readable = can('inventory.read');
  const shopOn = session.erpModules.includes('shop');
  const catalog = useShopCatalog(readable && shopOn);
  const c = catalog.data;
  const { tab } = useParams();
  const tabs = readable ? [SKUS, CATEGORIES, SUPPLIERS, DEPARTMENTS] : [];
  const { active, redirect } = useSubTabs(tabs, INFO_PATH);
  // 用料与扣料 2026-12-13 拎成导航里单独的一项：旧地址 /erp/info/usage 跳过去（先于权限判断：没有「查看库存」的由那一页送回 ERP 首页）
  if (tab === 'usage') return <Navigate to={USAGE_PATH} replace />;
  if (tabs.length === 0) return <Navigate to="/erp" replace />;
  if (tab === 'skus') return <Navigate to={SKU_ADMIN_PATH} replace />;
  if (redirect) return <Navigate to={redirect} replace />;
  let body;
  if (active === 'skus')
    body = <SkuViews catalog={c} shopOn={shopOn} loading={catalog.isPending && shopOn} failed={!!catalog.error} retry={() => void catalog.refetch()} retrying={catalog.isFetching} />;
  else if (active === 'categories') body = <CategoriesTab />;
  // 供应商档案只有一个视图（店主 2026-12-11「档案维护和商城报价与SKU功能冗余、只留一个」，ES33）：商城那个视图独有的报价、历史采购并进档案；
  // 原来的 ?view=shop 地址照样打开这里
  else if (active === 'suppliers') body = <MasterSection section="suppliers" />;
  else body = <MasterSection section={active as MasterSectionKey} />;
  return (
    <>
      <PageHeader dateMode="calendar" title="信息管理" subtitle="SKU（物品资料与供应商报价）、分类与编码、供应商与部门档案；入库、盘点、采购、成本卡都从这里取档案" />
      <SubNav tabs={tabs} base={INFO_PATH} active={active} label="信息管理的页签" className="shrink-0 px-5 md:px-7" />
      {body}
    </>
  );
}

/**
 * SKU 维护（店主 2026-12-10 物料档案并进来）：「物品资料」= 原来的物料档案，「供应商报价」= 原来商城的 SKU 维护。
 * 报价一块只给能维护或审核报价的人（ERP 开着采购商城时）；地址 ?view=quotes 直接到报价，&material=<物料> 只看那一样的
 */
function SkuViews({
  catalog: c,
  shopOn,
  loading,
  failed,
  retry,
  retrying,
}: {
  catalog: ShopCatalog | undefined;
  shopOn: boolean;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  retrying: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const canQuotes = !!c && (c.me.canManageSku || c.me.canApproveSku);
  const wantQuotes = params.get('view') === 'quotes';
  const skus = useQuery({ queryKey: ['shop', 'skus'], queryFn: () => api.get<ShopSku[]>('/api/erp/shop/skus'), enabled: canQuotes });
  const materials = useMaterials(true);
  const quotes = useMemo<MaterialQuotes | undefined>(() => {
    if (!canQuotes || !skus.data) return undefined;
    const by = new Map<number, { total: number; onSale: number }>();
    for (const s of skus.data) {
      const q = by.get(s.material.id) ?? { total: 0, onSale: 0 };
      q.total += 1;
      if (s.status === 'approved') q.onSale += 1;
      by.set(s.material.id, q);
    }
    return { of: (id) => by.get(id) ?? { total: 0, onSale: 0 }, open: (id) => setParams({ view: 'quotes', material: String(id) }) };
  }, [canQuotes, skus.data, setParams]);
  // 直接打开 ?view=quotes（商城旧地址跳过来的）：目录还没取回来时先等，取不回来写明，不当成没有报价这一块
  if (wantQuotes && shopOn && !c)
    return <div className="px-5 py-4 md:px-7">{failed ? <LoadFailed title="SKU 维护没有取回来" onRetry={retry} retrying={retrying} /> : loading ? <Skeleton className="h-64" /> : null}</div>;
  const view = canQuotes && wantQuotes ? 'quotes' : 'items';
  const switcher = canQuotes ? (
    <Segmented<'items' | 'quotes'>
      size="sm"
      className="mb-3"
      value={view}
      onChange={(v) => setParams(v === 'quotes' ? { view: 'quotes' } : {}, { replace: true })}
      ariaLabel="SKU 维护的视图"
      options={[
        { value: 'items', label: '物品资料' },
        { value: 'quotes', label: '供应商报价' },
      ]}
    />
  ) : null;
  if (view === 'quotes' && c) {
    const materialId = Number(params.get('material'));
    const name = materials.data?.find((m) => m.id === materialId)?.name ?? skus.data?.find((s) => s.material.id === materialId)?.material.name;
    const material = materialId > 0 ? { id: materialId, name: name ?? `物料 ${materialId}` } : null;
    return (
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-7" data-testid="info-skus">
        {switcher}
        <SkuAdmin catalog={c} material={material} onClearMaterial={() => setParams({ view: 'quotes' }, { replace: true })} />
      </div>
    );
  }
  return <MasterSection section="materials" extra={switcher} quotes={quotes} />;
}
