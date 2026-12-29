import { CENTRAL_WAREHOUSE_ID, INV_DOC_META, type InvDocType } from '@shared/inventory';
import { can, type Permission } from '@shared/permissions';
import type { Db } from '../../db';
import type { Actor } from '../../lib/context';
import { badRequest, forbidden, unprocessable } from '../../lib/errors';
import { canOperateDept, departmentWarehouse, warehouseInfo } from './common';
import type { ParsedDocBody } from './doc-request';

/** 走审批中心的物资单据（v0.7.30）：报损、退供应商、初始库存、盘点；急采的验收（仓库到部门验收）不在审批中心 */
const APPROVAL_INV_TYPES: readonly InvDocType[] = ['damage', 'supplier_return', 'opening', 'count'];

export const inApprovalCenter = (doc: { docType: InvDocType; urgent: boolean }) => !doc.urgent && APPROVAL_INV_TYPES.includes(doc.docType);

// ───────────────────────── 权限 ─────────────────────────

const OPERATE_PERMISSION: Record<InvDocType, Permission> = {
  opening: 'inventory.operate',
  receipt: 'inventory.operate',
  issue: 'inventory.operate',
  issue_return: 'inventory.operate',
  direct_use: 'inventory.operate',
  damage: 'inventory.operate',
  count: 'inventory.operate',
  supplier_return: 'supplierReturn.create',
  // 调拨（8.0.22）：调出、调入由「调拨」生成
  transfer_out: 'inventory.operate',
  transfer_in: 'inventory.operate',
};

/** 单据动的仓（领料、退回是部门小仓那一头；迁移前的领料、退回为空） */
export interface WarehouseRef {
  id: number;
  kind: 'central' | 'department' | 'store_main';
  departmentId: number | null;
  name: string;
  active: boolean;
}

/**
 * 谁能登记（v0.7.11 两级库存，见 docs/WAREHOUSES.md）：总仓的单据与领料、退回要「物资经办」（退供应商：物资经办或采购经办）；
 * 部门小仓：本部门的部门申购（初始库存、耗用、报损、盘点、退供应商），财务成本岗可给任何部门盘点、登记耗用；店主不限。
 * 急采（进部门小仓的收货）8.0.1 起收拢到采购（采购组整改 05，CG05）：只有「编制与提交采购单」的（与店主）能登记，部门、仓库都不能。
 */
export async function assertCanOperate(db: Db, actor: Actor, type: InvDocType, wh: WarehouseRef | null, urgent?: boolean) {
  // 收货进部门小仓但不是急采（2026-12-09 需求 3：库管收货时选了部门小仓）：与进总仓的收货一样要「物资经办」
  const central = !wh || wh.kind === 'central' || type === 'issue' || type === 'issue_return' || (type === 'receipt' && urgent === false);
  if (central) {
    if (!can(actor, OPERATE_PERMISSION[type])) throw forbidden(`当前账号没有「${INV_DOC_META[type].title}」的职责`);
    return;
  }
  if (actor.role === 'owner') return;
  if (type === 'receipt') {
    if (can(actor, 'purchase.manage')) return;
    throw forbidden('急采统一由采购在「采购 → 急采」登记（8.0.1 起部门、仓库不再登记急采）');
  }
  if ((type === 'count' || type === 'direct_use') && can(actor, 'deptStock.audit')) return;
  if (type === 'supplier_return' && can(actor, 'supplierReturn.create')) return;
  if (await canOperateDept(db, actor, wh.departmentId, wh.id)) return;
  throw forbidden(`只有${wh.name}所属部门的部门申购${type === 'count' || type === 'direct_use' ? '或财务成本岗' : ''}可以登记`);
}

export async function warehouseRef(db: Db, warehouseId: number | null): Promise<WarehouseRef | null> {
  if (warehouseId === null) return null;
  const w = await warehouseInfo(db, warehouseId);
  if (!w) throw unprocessable('WAREHOUSE_NOT_FOUND', '仓库不存在，请刷新后重试');
  return w;
}

/**
 * 收货可以进的仓（2026-12-09 需求 3）：总仓或在用的部门小仓。门店主仓（第二家店）不收供应商的货，走门店间调拨（8.0.22）；
 * 停用的部门小仓不能再进货
 */
async function receiptWarehouse(db: Db, warehouseId: number): Promise<WarehouseRef> {
  const w = await warehouseRef(db, warehouseId);
  if (w!.kind === 'store_main') throw unprocessable('RECEIPT_WAREHOUSE_INVALID', `${w!.name}不收供应商的货，请用门店间调拨`);
  if (!w!.active) throw unprocessable('RECEIPT_WAREHOUSE_INVALID', `${w!.name}已停用，不能入库`);
  return w!;
}

/** 盘点单记下的库位（别的单据是空数组） */
export const countLocationsOf = (body: ParsedDocBody): string[] => (body.docType === 'count' ? body.locations : []);

/** 收货是不是急采（别的单据不看这一项） */
export const urgentOf = (body: ParsedDocBody) => (body.docType === 'receipt' ? body.urgent : undefined);

/** 新建、编辑时按输入算这张单动的仓 */
export async function warehouseOfBody(db: Db, body: ParsedDocBody): Promise<WarehouseRef | null> {
  switch (body.docType) {
    case 'opening':
    case 'direct_use':
    case 'damage':
    case 'count':
      return warehouseRef(db, body.warehouseId);
    case 'receipt': {
      if (!body.urgent) return receiptWarehouse(db, body.warehouseId ?? CENTRAL_WAREHOUSE_ID);
      if (!body.departmentId) throw badRequest('急采要选是哪个部门买的');
      const w = await departmentWarehouse(db, body.departmentId);
      if (!w) throw unprocessable('WAREHOUSE_NOT_FOUND', '这个部门还没有小仓，请刷新后重试');
      if (body.warehouseId !== null && body.warehouseId !== w.id) throw badRequest('急采进给哪个部门买的那个小仓，不能另选仓库');
      return warehouseRef(db, w.id);
    }
    case 'issue': {
      const w = await departmentWarehouse(db, body.departmentId);
      if (!w) throw unprocessable('WAREHOUSE_NOT_FOUND', '这个部门还没有小仓，请刷新后重试');
      return warehouseRef(db, w.id);
    }
    case 'issue_return':
    case 'supplier_return': {
      const [src] = await db<{ warehouseId: number | null }[]>`SELECT warehouse_id FROM inv_docs WHERE id = ${body.sourceDocId}`;
      return warehouseRef(db, src?.warehouseId ?? null);
    }
  }
}
