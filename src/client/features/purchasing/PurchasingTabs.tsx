// 采购的二级页签（8.0.18，docs/IA_V8017.md 第 3.3 节）：原来采购页右上角一排 9 个按钮，各开一个子页，
// 进了子页只能点「返回」再换一个。现在每个子页顶上都是同一排页签，地址没变（/purchasing/flow、/purchasing/sourcing……）。
// 采购规则不在这里：规则收进了「ERP 设置」。「流程进度」页签店主 2026-12-09 移除（《ERP 供应链模块优化》需求 2，docs/ERP_SUPPLY_1209.md）。

import { canReadPurchaseOrders } from '../erp/access';
import { useCan } from '../../lib/session';
import { SubNav, type SubTab } from '../../components/SubNav';
import { usePendingPriceDocs } from '../inventory/receipt-price-queries';
import { useSuggestions } from './queries';

export type PurchasingTabKey = 'orders' | 'sourcing' | 'suggestions' | 'ordered' | 'urgent' | 'compare' | 'scores' | 'prices' | 'import';

export function PurchasingTabs({ active }: { active: PurchasingTabKey }) {
  const can = useCan();
  const read = canReadPurchaseOrders(can);
  const manage = can('purchase.manage');
  // 补货建议（v0.7.29）：有要补的物料时页签上带数量
  const suggestions = useSuggestions(read);
  // 入库价格和采购单不一样、等采购确认的（docs/DEPT_ASSETS.md 第 6 节）
  const prices = usePendingPriceDocs(manage);
  // 标识沿用原来那排按钮的（自动化用例按它们找）
  const tabs: SubTab[] = [
    { key: 'orders', hidden: !read, label: '采购单', to: '/purchasing', testId: 'purchasing-tab-orders' },
    { key: 'sourcing', hidden: !read, label: '询价比价', to: '/purchasing/sourcing', testId: 'sourcing-link' },
    { key: 'suggestions', hidden: !read, label: '补货建议', to: '/purchasing/suggestions', testId: 'suggestions-link', badge: suggestions.data?.count },
    { key: 'ordered', hidden: !read, label: '下单物料', to: '/purchasing/ordered', testId: 'ordered-link' },
    { key: 'urgent', hidden: !read, label: '急采', to: '/purchasing/urgent', testId: 'urgent-link' },
    ...(manage ? [{ key: 'prices', label: '价格确认', to: '/purchasing/prices', testId: 'prices-link', badge: prices.data?.length }] : []),
    { key: 'compare', hidden: !read && !manage, label: '供应商比价', to: '/purchasing/compare', testId: 'compare-link' },
    { key: 'scores', hidden: !read && !manage, label: '供应商评分', to: '/purchasing/scores', testId: 'scores-link' },
    ...(can('request.review') ? [{ key: 'import', label: '集采导入', to: '/purchasing/import', testId: 'request-import-link' }] : []),
  ];
  return (
    <div className="shrink-0 px-5 md:px-7" data-testid="purchasing-tabs">
      <SubNav tabs={tabs} base="/purchasing" active={active} label="采购的页签" />
    </div>
  );
}
