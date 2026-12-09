// 物料档案上原来只在采购商城「物料主档」里有的三样（店主 2026-12-09《ERP 供应链模块优化》需求 1，docs/ERP_SUPPLY_1209.md）：
//   · 商品图（8.1.50）：编辑物料时整组换；
//   · 批量导入商品图（K27-6 ②）；
//   · 勾选几样受管物料批量改分类。
// 两处物料入口去重后只留物料档案，这三样挪过来；接口、权限、操作编号与「结果待确认」照旧用采购商城的（/api/erp/shop/materials…，
// 类型 shop_master），所以采购商城模块关着时不显示这几样。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ShopMaterialRow } from '@shared/shop';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Dialog } from '../../components/Overlay';
import { Button, Field, Input } from '../../components/ui';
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

/** 编辑物料时的商品图：单独保存（与商城原来的「物料主档 → 维护」同一个部件、同一个接口） */
export function MaterialImagesSection({ materialId, name }: { materialId: number; name: string }) {
  const enabled = useMaterialShopTools();
  const { run, busy, blocked } = useShopMasterWrite();
  // 商城的物料主档列表带着每样物料的商品图编号（受管物料才有）
  const list = useQuery({ queryKey: ['shop', 'materials'], queryFn: () => api.get<ShopMaterialRow[]>('/api/erp/shop/materials'), enabled });
  if (!enabled) return null;
  const row = list.data?.find((m) => m.id === materialId);
  if (!row) return null;
  return (
    <div className="border-t border-line pt-3 sm:col-span-6" data-testid="material-images">
      <MaterialImagesEditor key={row.imageIds.join(',')} materialId={materialId} name={name} imageIds={row.imageIds} canEdit run={run} busy={busy} blocked={blocked} />
    </div>
  );
}
