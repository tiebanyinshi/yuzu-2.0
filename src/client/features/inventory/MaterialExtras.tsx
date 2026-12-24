// 物料档案上原来只在采购商城「物料主档」里有的两样（店主 2026-12-09《ERP 供应链模块优化》需求 1，docs/ERP_SUPPLY_1209.md）：
//   · 商品图（8.1.50）：编辑物料时整组换；
//   · 批量导入商品图（K27-6 ②）；
// （批量改分类 2026-12-25 起改成归到小类，不再在这里）
// 两处物料入口去重后只留物料档案，这两样挪过来；接口、权限、操作编号与「结果待确认」照旧用采购商城的（/api/erp/shop/materials…，
// 类型 shop_master），所以采购商城模块关着时不显示这几样。

import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { Skeleton } from '../../components/ui';
import { MaterialImagesEditor } from '../shop/ProductImage';
import { ShopImageImportButton } from '../shop/ShopImageImport';
import { useShopMasterWrite } from '../shop/useShopMasterWrite';
import { useInvalidateInventory } from './queries';

/** 能不能用这几样：采购商城模块开着、有「物料档案」权限 */
function useMaterialShopTools(): boolean {
  const session = useSession();
  const can = useCan();
  return session.erpModules.includes('shop') && can('inventory.master');
}

/** 结果待确认的商品图（与采购商城同一类，只列自己的） */
export function MaterialShopPending() {
  const session = useSession();
  const invalidate = useInvalidateInventory();
  if (!useMaterialShopTools()) return null;
  return <ErpPendingPanel types={['shop_master']} filter={(op) => op.staffId === session.staff.id} onFound={() => void invalidate()} className="mb-3" />;
}

/** 列表上方：批量导入商品图（批量改分类 2026-12-25 起改成归到小类，见 categories/MaterialClassify.tsx） */
export function MaterialShopToolbar() {
  const { blocked } = useShopMasterWrite();
  return useMaterialShopTools() ? <ShopImageImportButton disabled={blocked} /> : null;
}

/** 编辑物料时的商品图：单独保存（与商城原来的「物料主档 → 维护」同一个部件、同一个保存接口） */
export function MaterialImagesSection({ materialId, name }: { materialId: number; name: string }) {
  const enabled = useMaterialShopTools();
  const { run, busy, blocked } = useShopMasterWrite();
  // 只取这一样物料的图片编号（不带商城报价）；有「物料档案」权限就取得到，与保存商品图同一个权限（Antigravity 审查）
  const q = useQuery({
    queryKey: ['shop', 'materials', materialId, 'images'],
    queryFn: () => api.get<{ imageIds: number[] }>(`/api/erp/shop/materials/${materialId}/images`),
    enabled,
  });
  if (!enabled) return null;
  return (
    <div className="border-t border-line pt-3 sm:col-span-6" data-testid="material-images">
      {q.data ? (
        <MaterialImagesEditor key={q.data.imageIds.join(',')} materialId={materialId} name={name} imageIds={q.data.imageIds} canEdit run={run} busy={busy} blocked={blocked} />
      ) : q.error ? (
        <LoadFailed title="商品图没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} testId="material-images-failed" />
      ) : (
        <Skeleton className="h-24" />
      )}
    </div>
  );
}
