// 供应商在采购商城里的报价与采购（店主 2026-12-11，ES33）：供应商档案原来分「档案维护」「商城报价与 SKU」两个视图，同一批供应商两份列表、
// 两处改联系人与停用；合成一个以后，商城那个视图独有的（这家的报价、历史采购）放进档案对话框，列表上写在架报价几条。
// 只给原来看得到商城视图的人（能维护或审核报价：「编制与提交采购单」或「维护采购规则」），ERP 关着采购商城时没有。

import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { formatYuan } from '@shared/money';
import { formatQty } from '@shared/quantity';
import { formatTaxRate, SHOP_SKU_STATUS_LABELS, type ShopSupplierDetail, type ShopSupplierRow } from '@shared/shop';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { LoadFailed } from '../../components/LoadFailed';
import { Badge, Skeleton } from '../../components/ui';
import { skuAdminPath, useInfoArchives } from './useInfoArchives';

/** 看得到商城报价的人（与接口 /api/erp/shop/suppliers 的权限一样） */
export function useShopQuoteAccess(): boolean {
  const session = useSession();
  const can = useCan();
  return session.erpModules.includes('shop') && (can('purchase.manage') || can('purchase.rules'));
}

/** 各家供应商在商城里的报价条数（列表上用）；看不到的不取 */
export function useShopSupplierRows(enabled: boolean) {
  return useQuery({ queryKey: ['shop', 'suppliers'], queryFn: () => api.get<ShopSupplierRow[]>('/api/erp/shop/suppliers'), enabled });
}

/** 一家供应商的报价列表（商城的供应商详情与档案对话框共用） */
export function SupplierQuoteList({ skus, onNavigate }: { skus: ShopSupplierDetail['skus']; onNavigate?: () => void }) {
  const to = skuAdminPath(useInfoArchives());
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[13.5px] font-bold text-ink">商城报价（{skus.length}）</h4>
        <Link to={to} onClick={onNavigate} className="text-[12.5px] font-semibold text-pine hover:underline">
          去 SKU 维护 →
        </Link>
      </div>
      {skus.length === 0 ? (
        <p className="text-[12.5px] text-ink-3">这家还没有报价：在「SKU 维护 → 供应商报价」里导入或新建，审核上架后商城里才买得到。</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {skus.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <p className="font-semibold text-ink [overflow-wrap:anywhere]">
                  {k.materialName}（{k.skuCode}）
                </p>
                <p className="text-[12.5px] text-ink-3">
                  含税 {formatYuan(k.grossCents)}/{k.unit}（税 {formatTaxRate(k.taxRateBp)}）· 起订 {formatQty(k.moqMilli)} {k.unit} · 交期 {k.leadDays} 天 · 有效至 {k.validUntil}
                </p>
              </div>
              <Badge tone={k.status === 'approved' ? 'pine' : k.status === 'pending' ? 'ember' : 'neutral'}>{SHOP_SKU_STATUS_LABELS[k.status]}</Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 档案对话框里的一块：历史采购与这家的报价（取商城的供应商详情，与商城里同一份缓存） */
export function SupplierShopSection({ supplierId, onNavigate }: { supplierId: number; onNavigate?: () => void }) {
  const q = useQuery({ queryKey: ['shop', 'supplier', supplierId], queryFn: () => api.get<ShopSupplierDetail>(`/api/erp/shop/suppliers/${supplierId}`) });
  return (
    <section className="space-y-3 border-t border-line pt-3 text-[13px] sm:col-span-3" data-testid="supplier-shop-section">
      {q.isPending ? (
        <Skeleton className="h-24" />
      ) : q.error || !q.data ? (
        <LoadFailed title="这家的商城报价没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : (
        <>
          <p className="text-ink-2">
            历史采购 <b className="num text-ink">{q.data.history.orderCount}</b> 单 · 合计 <b className="num text-ink">{formatYuan(q.data.history.totalAmountCents)}</b>
          </p>
          <SupplierQuoteList skus={q.data.skus} onNavigate={onNavigate} />
        </>
      )}
    </section>
  );
}
