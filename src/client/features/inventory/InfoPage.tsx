// 信息管理（店主 2026-12-09《ERP 供应链模块优化》需求 4，docs/ERP_SUPPLY_1209.md 第 5 节）：
// 物料档案、供应商档案、部门档案、用料与扣料原来在「库存」的「档案」「用料与扣料」两个页签里，采购商城还有一页供应商档案；
// 现在收成一个 ERP 模块。每个页签里还是原来那一块（接口、权限、保存都没变），数据一条不动。
// 旧地址 /inventory/master（带着查询参数，入库页「新建物料」靠它）、/inventory/usage、/erp/shop/suppliers 跳过来。

import { Navigate, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { INFO_PATH } from '@shared/erp';
import type { ShopCatalog } from '@shared/shop';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { PageHeader } from '../../components/AppShell';
import { SubNav, useSubTabs, type SubTab } from '../../components/SubNav';
import { Segmented } from '../../components/ui';
import { ShopSuppliersPage } from '../shop/ShopMasterPages';
import { MasterSection, type MasterSectionKey } from './MasterTab';
import { UsageTab } from './UsageTab';

const TABS: readonly SubTab[] = [
  { key: 'materials', label: '物料档案', testId: 'info-tab-materials' },
  { key: 'suppliers', label: '供应商档案', testId: 'info-tab-suppliers' },
  { key: 'departments', label: '部门档案', testId: 'info-tab-departments' },
  { key: 'usage', label: '用料与扣料', testId: 'info-tab-usage' },
];

export function InfoPage() {
  const can = useCan();
  const tabs = can('inventory.read') ? TABS : [];
  const { active, redirect } = useSubTabs(tabs, INFO_PATH);
  if (tabs.length === 0) return <Navigate to="/erp" replace />;
  if (redirect) return <Navigate to={redirect} replace />;
  return (
    <>
      <PageHeader dateMode="calendar" title="信息管理" subtitle="物料、供应商、部门档案与用料扣料；入库、盘点、采购、成本卡都从这里取档案" />
      <SubNav tabs={tabs} base={INFO_PATH} active={active} label="信息管理的页签" className="shrink-0 px-5 md:px-7" />
      {active === 'usage' ? <UsageTab /> : active === 'suppliers' ? <SupplierViews /> : <MasterSection section={active as MasterSectionKey} />}
    </>
  );
}

/**
 * 供应商档案：维护（准入、证照、收款账户、合同）是库存原来那一块；采购商城原来的「供应商档案」（合作品类、在架 SKU、报价、交期）
 * 并进来做第二个视图，只给原来看得到它的人（商城的 SKU 维护或审核），ERP 关着「采购商城」时没有
 */
function SupplierViews() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const shopOn = session.erpModules.includes('shop');
  const catalog = useQuery({ queryKey: ['shop', 'catalog', null], queryFn: () => api.get<ShopCatalog>('/api/erp/shop/catalog'), enabled: shopOn });
  const c = catalog.data;
  const canShop = shopOn && !!c && (c.me.canManageSku || c.me.canApproveSku);
  const view = canShop && params.get('view') === 'shop' ? 'shop' : 'archive';
  const switcher = canShop ? (
    <Segmented<'archive' | 'shop'>
      size="sm"
      className="mb-3"
      value={view}
      onChange={(v) => setParams(v === 'shop' ? { view: 'shop' } : {}, { replace: true })}
      ariaLabel="供应商档案的视图"
      options={[
        { value: 'archive', label: '档案维护' },
        { value: 'shop', label: '商城报价与 SKU' },
      ]}
    />
  ) : null;
  if (view === 'shop' && c)
    return (
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-7" data-testid="info-suppliers-shop">
        {switcher}
        <ShopSuppliersPage catalog={c} />
      </div>
    );
  return <MasterSection section="suppliers" extra={switcher} />;
}
