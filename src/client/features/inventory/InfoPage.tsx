// 物料和供应商报价共用 SKU 维护。保留旧地址带来的新建参数、返回地址和指定物料。
import { useMemo } from 'react';
import { Navigate, useLocation, useParams, useSearchParams } from 'react-router';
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
import { MasterSection, type MaterialQuotes } from './MasterTab';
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
  const { tab } = useParams();
  const { search } = useLocation();
  const tabs = readable ? [SKUS, CATEGORIES, SUPPLIERS, DEPARTMENTS] : [];
  const { active, redirect } = useSubTabs(tabs, INFO_PATH);
  const catalog = useShopCatalog(readable && shopOn && active === 'skus');
  if (tab === 'usage') return <Navigate to={`${USAGE_PATH}${search}`} replace />;
  if (tabs.length === 0) return <Navigate to="/erp" replace />;
  if (tab === 'materials') return <Navigate to={`${INFO_PATH}${search}`} replace />;
  if (tab === 'skus') {
    const query = new URLSearchParams(search);
    query.delete('view');
    return <Navigate to={query.size ? `${SKU_ADMIN_PATH}&${query}` : SKU_ADMIN_PATH} replace />;
  }
  if (redirect) return <Navigate to={redirect} replace />;
  let body;
  if (active === 'skus')
    body = <SkuViews catalog={catalog.data} shopOn={shopOn} loading={catalog.isPending && shopOn} failed={!!catalog.error} retry={() => void catalog.refetch()} retrying={catalog.isFetching} />;
  else if (active === 'categories') body = <CategoriesTab />;
  else body = <MasterSection section={active === 'suppliers' ? 'suppliers' : 'departments'} />;
  return (
    <>
      <PageHeader dateMode="calendar" title="信息管理" />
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
  const canQuotes = shopOn && !!c && (c.me.canManageSku || c.me.canApproveSku);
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
