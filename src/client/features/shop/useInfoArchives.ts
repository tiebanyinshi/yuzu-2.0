// 物料、供应商档案 2026-12-09 并进 ERP「信息管理」（《ERP 供应链模块优化》需求 1、4），那里要「查看库存」。
// 采购商城的链接与旧地址（/erp/shop/materials、/erp/shop/suppliers）按它决定去哪：进得去的去信息管理；
// 进不去的（只有采购或 SKU 审核权限）供应商照旧在商城里看，物料说明去哪、找谁开（Antigravity 审查）。
// 店主 2026-12-10：SKU 维护（/erp/shop/skus）也收进信息管理（docs/ERP_SUPPLY_1209.md 第 13 节），同样按它走。

import { SKU_ADMIN_PATH } from '@shared/erp';
import { useCan, useSession } from '../../lib/session';

export function useInfoArchives(): boolean {
  const session = useSession();
  const can = useCan();
  return session.erpModules.includes('info') && can('inventory.read');
}

/** SKU 维护的地址：进得去信息管理的去那里，进不去的照旧在商城里 */
export const skuAdminPath = (canInfo: boolean) => (canInfo ? SKU_ADMIN_PATH : '/erp/shop/skus');
