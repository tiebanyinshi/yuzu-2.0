// 物料档案上原来只在采购商城「物料主档」里有的三样（店主 2026-12-09《ERP 供应链模块优化》需求 1，docs/ERP_SUPPLY_1209.md）：
//   · 商品图（8.1.50）：编辑物料时整组换；
//   · 批量导入商品图（K27-6 ②）；
//   · 勾选几样受管物料批量改分类。
// 两处物料入口去重后只留物料档案，这三样挪过来；接口、权限、操作编号与「结果待确认」照旧用采购商城的（/api/erp/shop/materials…，
// 类型 shop_master），所以采购商城模块关着时不显示这几样。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { Button, Field, Input, Skeleton } from '../../components/ui';
import { MaterialImagesEditor } from '../shop/ProductImage';
import { ShopImageImportButton } from '../shop/ShopImageImport';
import { useShopMasterWrite } from '../shop/useShopMasterWrite';
import { useInvalidateInventory } from './queries';

/** 能不能用这几样：采购商城模块开着、有「物料档案」权限 */
export function useMaterialShopTools(): boolean {
  const session = useSession();
  const can = useCan();
  return session.erpModules.includes('shop') && can('inventory.master');
}

/** 结果待确认的商品图、批量改分类（与采购商城同一类，只列自己的） */
export function MaterialShopPending() {
  const session = useSession();
  const invalidate = useInvalidateInventory();
  if (!useMaterialShopTools()) return null;
  return <ErpPendingPanel types={['shop_master']} filter={(op) => op.staffId === session.staff.id} onFound={() => void invalidate()} className="mb-3" />;
}

/** 列表上方：批量导入商品图、批量改分类（勾选了才有） */
export function MaterialShopToolbar({ picked, onDone }: { picked: number[]; onDone: () => void }) {
  const { run, busy, blocked } = useShopMasterWrite();
  const invalidate = useInvalidateInventory();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState('');
  if (!useMaterialShopTools()) return null;
  const apply = async () => {
    const cat = category.trim();
    const status = await run<{ id: number; updated: number }>(
      {
        method: 'POST',
        url: '/api/erp/shop/materials/batch-category',
        body: { materialIds: picked, category: cat },
        summary: `批量修改 ${picked.length} 个物料分类为「${cat || '未分类'}」`,
        okTitle: `已将 ${picked.length} 个物料分类更新为「${cat || '未分类'}」`,
      },
      () => {
        setCategory('');
        onDone();
      },
    );
    if (status !== 'error') {
      setOpen(false);
      void invalidate();
    }
  };
  return (
    <>
      {picked.length > 0 && (
        <Button size="sm" variant="secondary" disabled={blocked} onClick={() => setOpen(true)} data-testid="material-batch-category">
          批量改分类（已选 {picked.length}）
        </Button>
      )}
      <ShopImageImportButton disabled={blocked} />
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`批量修改 ${picked.length} 个物料的分类`}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={busy} disabled={blocked} onClick={() => void apply()} data-testid="material-batch-category-save">
              确认修改
            </Button>
          </>
        }
      >
        <Field label="目标分类名称（留空则归入未分类）" htmlFor="material-batch-cat">
          <Input id="material-batch-cat" maxLength={16} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="例如：客用耗材" />
        </Field>
      </Dialog>
    </>
  );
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
