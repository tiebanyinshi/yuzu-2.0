// 部门档案（docs/DEPT_ORG.md，店主 2026-12-26「每一个部门一个小仓」）：每个部门一个小仓，部门跟着组织架构走。
// 组织架构里新建、改名、调顺序，这里跟着变（迁移 1145 的触发器 org_departments_link）；用过的停用而不删除，历史单据始终可追溯；
// 不在组织架构里的旧部门：名字起错的归到真正的部门，从来没用过的删掉（docs/DEPT_ORG.md 第 7 节）。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DepartmentMembers } from '@shared/dept-items';
import type { Department } from '@shared/inventory';
import { isPositionKey, positionLabel } from '@shared/positions';
import type { Db, Sql, Tx } from '../../db';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { assertDeptWarehouseEmpty } from '../../lib/dept-warehouse';
import { onDuplicate } from '../../lib/duplicate';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { idParam, parse } from '../../lib/validate';
import { assertFundsHandedOver } from '../advance-controls';

const listDepartments = (db: Db, includeInactive = false) =>
  db<Department[]>`
    SELECT d.id, d.name, d.active, d.sort_order, d.org_key,
           EXISTS (SELECT 1 FROM settings WHERE key = 'canteen' AND value -> 'departmentId' = to_jsonb(d.id)) AS canteen,
           CASE WHEN h.id IS NULL THEN NULL ELSE json_build_object('id', h.id, 'name', h.display_name, 'active', h.active) END AS head,
           CASE WHEN oh.id IS NULL THEN NULL ELSE json_build_object('id', oh.id, 'name', oh.display_name) END AS org_head
    FROM departments d LEFT JOIN staff h ON h.id = d.head_id
      LEFT JOIN org_departments o ON o.key = d.org_key
      LEFT JOIN staff oh ON oh.id = o.head_staff_id AND oh.active AND oh.id IS DISTINCT FROM d.head_id
    ${includeInactive ? db`` : db`WHERE d.active`} ORDER BY d.active DESC, d.sort_order, d.id`;

/**
 * 部门成员（店主 2026-12-23，docs/DEPT_ITEMS.md 第 1 节）：领料小仓设成这个部门的人、这个部门的主管，加上组织架构里这个部门的人。
 * 领料小仓设成别的部门的标出来，去「员工账号」里改。
 */
async function departmentMembers(db: Db, id: number): Promise<DepartmentMembers> {
  const [d] = await db<{ headId: number | null; orgKey: string | null }[]>`SELECT head_id, org_key FROM departments WHERE id = ${id}`;
  if (!d) throw notFound('部门不存在');
  const rows = await db<{ id: number; name: string; position: string | null; departmentId: number | null; departmentName: string | null }[]>`
    SELECT s.id, s.display_name AS name, s.position, s.department_id, w.name AS department_name
    FROM staff s LEFT JOIN departments w ON w.id = s.department_id LEFT JOIN position_catalog pc ON pc.key = s.position
    WHERE s.active AND NOT s.system AND (s.department_id = ${id} OR s.id = ${d.headId} OR pc.department = ${d.orgKey})
    ORDER BY (s.id = ${d.headId}) DESC NULLS LAST, (s.department_id = ${id}) DESC NULLS LAST, s.display_name, s.id`;
  return {
    members: rows.map((r) => ({
      id: r.id,
      name: r.name,
      positionLabel: isPositionKey(r.position) ? positionLabel(r.position) : '',
      usesWarehouse: r.departmentId === id,
      otherWarehouse: r.departmentId === id ? null : r.departmentName,
      isHead: r.id === d.headId,
    })),
    orgMatched: d.orgKey !== null,
  };
}

const DepartmentInput = z.object({
  name: z.string().trim().min(1, '请填写部门名称').max(40),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  // 部门主管（8.0.17，LC1）：没带这一项的保持原样（旧页面、别处的调用）；null = 不设
  headId: z.number().int().positive().nullable().optional(),
});

/** 主管要是在职的员工 */
async function assertHead(db: Db, headId: number | null | undefined) {
  if (headId == null) return;
  const [s] = await db<{ active: boolean }[]>`SELECT active FROM staff WHERE id = ${headId}`;
  if (!s?.active) throw unprocessable('HEAD_INVALID', '选的部门主管不存在或已停用，请重新选择');
}

/**
 * 停用不在组织架构里的部门：领料小仓还设成它的人，改成自己岗位所在的部门。手上有没结清的公司款的先结清（与改员工账号同一条规则）。
 * 锁顺序照改员工账号：店主 → 员工（id 升序）→ 部门，所以在锁部门之前先锁好人（docs/LOCKING.md「部门档案跟着组织架构」）。
 */
async function lockMembers(tx: Tx, departmentIds: number[]): Promise<number[]> {
  await tx`SELECT id FROM staff WHERE role = 'owner' ORDER BY id FOR NO KEY UPDATE`;
  return (await tx<{ id: number }[]>`SELECT id FROM staff WHERE department_id IN ${tx(departmentIds)} ORDER BY id FOR NO KEY UPDATE`).map((s) => s.id);
}
async function moveStaffHome(tx: Tx, departmentId: number, locked: readonly number[]) {
  const rows = await tx<{ id: number; own: number }[]>`
    SELECT s.id, own.id AS own FROM staff s JOIN position_catalog pc ON pc.key = s.position JOIN departments own ON own.org_key = pc.department AND own.active
    WHERE s.department_id = ${departmentId} ORDER BY s.id`;
  if (rows.some((s) => !locked.includes(s.id))) throw conflict('VERSION_CONFLICT', '刚有人的领料小仓改成了这个部门，请再点一次');
  for (const s of rows) {
    await assertFundsHandedOver(tx, s.id);
    await tx`UPDATE staff SET department_id = ${s.own}, updated_at = now() WHERE id = ${s.id}`;
  }
  return rows.length;
}

/** 归到、删除只对不在组织架构里的旧部门；组织架构里的到「组织架构」删，员工食堂留着 */
async function lockOld(tx: Tx, id: number, alsoLock: number[] = []) {
  const rows = await tx<{ id: number; name: string; active: boolean; orgKey: string | null }[]>`
    SELECT id, name, active, org_key FROM departments WHERE id IN ${tx([id, ...alsoLock])} ORDER BY id FOR UPDATE`;
  const old = rows.find((d) => d.id === id);
  if (!old) throw notFound('这个部门已经删掉或归到别的部门了，刷新看一下');
  if (old.orgKey !== null) throw unprocessable('DEPT_IN_ORG', `「${old.name}」在组织架构里，要改名、删除请到「组织架构」`);
  const [canteen] = await tx`SELECT 1 FROM settings WHERE key = 'canteen' AND value -> 'departmentId' = to_jsonb(${id}::bigint)`;
  if (canteen) throw unprocessable('DEPT_CANTEEN', `「${old.name}」是员工餐用的小仓，不能删除或归到别的部门`);
  return { old, rows };
}

/**
 * 旧部门其实就是组织架构里的某个部门、只是名字起错了（店主 2026-12-26「其实SPA就是康美部的，之前命名不对」，docs/DEPT_ORG.md 第 7 节）：
 * 旧的一行换上新名称，库存、单据、人都跟着，一行不搬。那个部门自己也用过的合不到一起，拦下说清怎么办。
 */
async function takeDepartment(sql: Sql, id: number, intoId: number) {
  return sql.begin(async (tx) => {
    await lockMembers(tx, [id, intoId]);
    const { old, rows } = await lockOld(tx, id, [intoId]);
    const into = rows.find((d) => d.id === intoId);
    if (!into?.active || into.orgKey === null) throw unprocessable('DEPT_TARGET_INVALID', '要归到的部门不在组织架构里或已经停用，请重新选');
    const [r] = await tx<{ ok: boolean }[]>`SELECT yuzu_take_department(${id}, ${intoId}) AS ok`;
    if (!r!.ok) {
      throw unprocessable('DEPT_TARGET_USED', `「${into.name}」的小仓已经在用，两边的记录合不到一起：先把「${old.name}」剩下的货退库、再领到「${into.name}」，然后停用「${old.name}」`);
    }
    return { op: 'take', from: old.name, into: into.name };
  });
}
/** 从来没用过的旧部门：连空小仓一起删。领料小仓还设成它的人先换到自己岗位的部门 */
async function dropDepartment(sql: Sql, id: number) {
  return sql.begin(async (tx) => {
    const members = await lockMembers(tx, [id]);
    const { old } = await lockOld(tx, id);
    const moved = await moveStaffHome(tx, id, members);
    const [r] = await tx<{ ok: boolean }[]>`SELECT yuzu_drop_department(${id}) AS ok`;
    if (!r!.ok) throw unprocessable('DEPT_USED', `「${old.name}」用过，有单据、人员或设置挂在上面，不能直接删：选它其实是哪个部门，归过去`);
    return { op: 'drop', from: old.name, staffMoved: moved };
  });
}

export function registerDepartmentRoutes(app: FastifyInstance, { sql }: Deps) {
  // 选部门主管用的名单（8.0.17，LC1）：在职的员工
  app.get(
    '/api/inventory/department-head-options',
    { preHandler: guard('inventory.department') },
    async () => sql<{ id: number; name: string }[]>`SELECT id, display_name AS name FROM staff WHERE active ORDER BY role = 'owner' DESC, display_name, id`,
  );

  // 部门：库存之外，费用报销（只有费用职责的员工也要选部门）与需求单也要用
  app.get('/api/inventory/departments', { preHandler: guardAny('inventory.read', 'expense.read', 'request.create', 'request.review') }, async (req) => {
    const { all } = parse(z.object({ all: z.enum(['0', '1']).optional() }), req.query ?? {});
    return listDepartments(sql, all === '1');
  });
  // 部门成员：员工通讯录在职员工都能看，这里只多出领料小仓，与部门列表同一组权限
  app.get('/api/inventory/departments/:id/members', { preHandler: guardAny('inventory.read', 'inventory.department') }, async (req) => departmentMembers(sql, parse(idParam, req.params).id));
  // 单独的小仓（不对应组织架构里的部门，例如员工食堂）：页面上不再提供，新部门在组织架构里建
  app.post('/api/inventory/departments', { preHandler: guard('inventory.department') }, async (req) => {
    const d = parse(DepartmentInput, req.body);
    await assertHead(sql, d.headId);
    const [row] = await sql<{ id: number }[]>`
        INSERT INTO departments (name, active, sort_order, head_id) VALUES (${d.name}, ${d.active}, ${d.sortOrder}, ${d.headId ?? null}) RETURNING id`.catch(
      onDuplicate(() => conflict('NAME_EXISTS', '部门名称已存在')),
    );
    await writeAudit(sql, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'department', targetId: row!.id, detail: d, ip: req.ip });
    return listDepartments(sql, true);
  });
  app.put('/api/inventory/departments/:id', { preHandler: guard('inventory.department') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const d = parse(DepartmentInput, req.body);
    let moved = 0;
    await sql
      .begin(async (tx) => {
        const members = d.active ? [] : await lockMembers(tx, [id]);
        // 停用前小仓要清空、没有待确认的单据（v0.7.11）；部门行排他锁与收发时的共享锁串行
        const [cur] = await tx<{ active: boolean; name: string; orgKey: string | null }[]>`SELECT active, name, org_key FROM departments WHERE id = ${id} FOR UPDATE`;
        if (!cur) throw notFound('部门不存在');
        // 名称与顺序跟着组织架构
        if (cur.orgKey !== null && d.name !== cur.name) throw unprocessable('DEPT_NAME_FROM_ORG', '部门名称跟着组织架构走，请到「组织架构」里改');
        if (cur.active && !d.active) {
          await assertDeptWarehouseEmpty(tx, id);
          if (cur.orgKey === null) moved = await moveStaffHome(tx, id, members);
        }
        await assertHead(tx, d.headId);
        // 主管：没带这一项的保持原样；改主管只锁部门这一行，已经提交的需求单记着当时的主管（新主管也能确认，见 requests.ts）
        await tx`UPDATE departments SET name = ${d.name}, active = ${d.active}${cur.orgKey === null ? tx`, sort_order = ${d.sortOrder}` : tx``}${d.headId === undefined ? tx`` : tx`, head_id = ${d.headId}`} WHERE id = ${id}`;
      })
      .catch(onDuplicate(() => conflict('NAME_EXISTS', '部门名称已存在')));
    await writeAudit(sql, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'department', targetId: id, detail: moved ? { ...d, staffMoved: moved } : d, ip: req.ip });
    return listDepartments(sql, true);
  });
  const logged = async (req: FastifyRequest, id: number, detail: Record<string, unknown>) => {
    await writeAudit(sql, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'department', targetId: id, detail, ip: req.ip });
    return listDepartments(sql, true);
  };
  app.post('/api/inventory/departments/:id/take', { preHandler: guard('inventory.department') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { intoId } = parse(z.object({ intoId: z.number('请选要归到的部门').int().positive() }), req.body);
    return logged(req, id, await takeDepartment(sql, id, intoId));
  });
  app.post('/api/inventory/departments/:id/delete', { preHandler: guard('inventory.department') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return logged(req, id, await dropDepartment(sql, id));
  });
}
