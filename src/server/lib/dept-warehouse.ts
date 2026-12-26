// 每个部门一个小仓，部门跟着组织架构走（docs/DEPT_ORG.md）。员工账号、组织架构、部门档案都用的几条规则放在这里，免得几个模块互相引用。

import { formatQty } from '@shared/quantity';
import type { Db, Tx } from '../db';
import { conflict, unprocessable } from './errors';

/**
 * 岗位所在的部门在部门档案里是哪一行：员工的「领料小仓」没另外指定的就是它。
 * 写成子查询，直接放进建账号、换岗位的那一句里；没有岗位的专用账号、总裁（公司那一行不算部门）得到空。
 */
export const homeDepartmentSql = (db: Db, position: string | null) => db`
  (SELECT d.id FROM position_catalog pc JOIN departments d ON d.org_key = pc.department AND d.active WHERE pc.key = ${position})`;

/** 停用部门前：它的小仓没有存货、没有待确认的单据 */
export async function assertDeptWarehouseEmpty(tx: Tx, departmentId: number) {
  const left = await tx<{ name: string; stockMilli: number; inventoryUnit: string }[]>`
    SELECT m.name, ws.stock_milli, m.inventory_unit FROM warehouse_stock ws
    JOIN warehouses w ON w.id = ws.warehouse_id JOIN materials m ON m.id = ws.material_id
    WHERE w.department_id = ${departmentId} AND ws.stock_milli > 0 ORDER BY m.code LIMIT 6`;
  if (left.length > 0) {
    throw unprocessable(
      'DEPT_STOCK_NOT_EMPTY',
      `这个部门的小仓还有存货（${left
        .slice(0, 5)
        .map((r) => `${r.name} ${formatQty(r.stockMilli)} ${r.inventoryUnit}`)
        .join('、')}${left.length > 5 ? ' 等' : ''}），请先退回总仓或盘点到 0 再停用`,
    );
  }
  const [pending] = await tx<{ docNo: string }[]>`
    SELECT d.doc_no FROM inv_docs d JOIN warehouses w ON w.id = d.warehouse_id
    WHERE w.department_id = ${departmentId} AND d.status IN ('submitted', 'awaiting_supplier') ORDER BY d.id LIMIT 1`;
  if (pending) throw unprocessable('DEPT_DOCS_PENDING', `这个部门的小仓还有待确认的单据 ${pending.docNo}，请先确认或退回再停用`);
}

/** 组织架构里删部门（modules/oa/org.ts，同一个事务）：小仓要先清空；部门档案停用、和组织架构脱开，历史单据照旧查得到 */
export async function closeOrgDepartment(tx: Tx, orgKey: string) {
  const [d] = await tx<{ id: number; active: boolean }[]>`SELECT id, active FROM departments WHERE org_key = ${orgKey} FOR UPDATE`;
  if (!d) return;
  if (d.active) await assertDeptWarehouseEmpty(tx, d.id);
  const [using] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM staff WHERE department_id = ${d.id} AND active`;
  if (using!.n > 0) throw conflict('DEPT_HAS_MEMBERS', `还有 ${using!.n} 位别的部门的员工「领料小仓」选的是这个部门，先在「员工账号」里改成他们自己的部门再删`);
  await tx`UPDATE departments SET active = false, org_key = NULL, sort_order = sort_order + 1000 WHERE id = ${d.id}`;
}
