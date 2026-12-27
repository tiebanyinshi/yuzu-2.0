// 选物料、选供应商的公共部件（client/components/ItemPicker）用的分类（店主 2026-12-27「支持分大小类去选中或手动输入搜索」）。
// 各页的名单照旧各取各的（谁能看哪些物料、供应商由那些接口管），这里只补「哪个编号属于哪一类」和用来搜的旧编码、条形码。
//   · 在职员工登录就能取：不带名称、价格、库存、联系人、账户。平板、他店、设计师这些专用账号不能取。
//   · 停用的也给：筛历史单据时会选到。
//   · 供应商属于哪几类：档案里写的供货品类，加上常用供应商是它的物料、商城里它在售的 SKU 所在的小类。

import type { FastifyInstance } from 'fastify';
import { splitCategory, supplierGroups, toPickBrief, type PickGroup, type PickGroupsBrief } from '@shared/pick-groups';
import type { Db } from '../../db';
import { guard } from '../../auth/guard';
import type { Deps } from '../../lib/context';
import { NOT_EMPLOYEE_ROLES } from '../../lib/employee-roles';
import { forbidden } from '../../lib/errors';
import { sharedRead } from '../../lib/shared-read';

const loadTable = (db: Db) => db<PickGroup[]>`SELECT major_name AS major, name AS minor FROM material_categories ORDER BY code`;

/** 归了小类的照分类表的名字，没归的照原来的文字分类 */
const groupOf = (r: { major: string | null; minor: string | null; category: string }): PickGroup => (r.major && r.minor ? { major: r.major, minor: r.minor } : splitCategory(r.category));

async function materialGroups(db: Db): Promise<PickGroupsBrief> {
  const table = await loadTable(db);
  const rows = await db<{ id: number; category: string; major: string | null; minor: string | null; keys: string }[]>`
    SELECT m.id, m.category, c.major_name AS major, c.name AS minor, concat_ws(' ', m.barcode, nullif(array_to_string(m.former_codes, ' '), '')) AS keys
    FROM materials m LEFT JOIN material_categories c ON c.id = m.category_id`;
  return toPickBrief(
    table,
    rows.map((r) => ({ id: Number(r.id), groups: [groupOf(r)], keys: r.keys })),
  );
}

async function supplierPickGroups(db: Db): Promise<PickGroupsBrief> {
  const table = await loadTable(db);
  const suppliers = await db<{ id: number; code: string; categories: string }[]>`SELECT id, code, categories FROM suppliers`;
  const goods = await db<{ supplierId: number; category: string; major: string | null; minor: string | null }[]>`
    SELECT DISTINCT g.supplier_id, CASE WHEN c.id IS NULL THEN m.category ELSE '' END AS category, c.major_name AS major, c.name AS minor
    FROM (SELECT default_supplier_id AS supplier_id, id AS material_id FROM materials WHERE active AND default_supplier_id IS NOT NULL
          UNION SELECT supplier_id, material_id FROM mall_skus WHERE status = 'approved') g
      JOIN materials m ON m.id = g.material_id AND m.active LEFT JOIN material_categories c ON c.id = m.category_id`;
  const sells = new Map<number, PickGroup[]>();
  for (const g of goods) {
    const group = groupOf(g);
    if (group.major) sells.set(Number(g.supplierId), [...(sells.get(Number(g.supplierId)) ?? []), group]);
  }
  return toPickBrief(
    table,
    suppliers.map((s) => ({ id: Number(s.id), groups: [...supplierGroups(s.categories, table), ...(sells.get(Number(s.id)) ?? [])], keys: s.code })),
  );
}

export function registerPickGroupRoutes(app: FastifyInstance, { sql }: Deps) {
  for (const [kind, load] of [
    ['materials', materialGroups],
    ['suppliers', supplierPickGroups],
  ] as const) {
    app.get(`/api/inventory/pick-groups/${kind}`, { preHandler: guard() }, async (req) => {
      if (NOT_EMPLOYEE_ROLES.includes(req.actor.role)) throw forbidden('这个账号不能看物料与供应商的分类');
      return sharedRead(sql, `pick-groups:${kind}`, () => load(sql));
    });
  }
}
