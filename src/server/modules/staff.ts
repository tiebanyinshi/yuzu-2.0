import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ALL_PERMISSIONS, DUTIES, LOCKED_PERMISSIONS, ROLES, can, dutyConflict, permissionsOf, type Duty, type Permission, type Role } from '@shared/permissions';
import { isPositionKey, isTopAccount, positionOf, type PositionKey } from '@shared/positions';
import { EMP_NO_PATTERN, PHONE_PATTERN, type OrgDepartmentBrief } from '@shared/oa';
import { maskPhone } from '@shared/labels';
import type { StaffRecord } from '@shared/types';
import { isForeignKeyViolation, isUniqueViolation, type Db, type Tx } from '../db';
import { guardAny } from '../auth/guard';
import { loadRoleOverrides, positionFrom, sanitizeAdjust } from '../auth/role-permissions';
import { checkPasswordStrength, generateTempPassword, hashPassword } from '../auth/password';
import { destroyStaffSessions } from '../auth/session';
import { writeAudit } from '../lib/audit';
import { likeContains } from '../lib/like';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { assertFundsHandedOver } from './advance-controls';
import { homeDepartmentSql } from '../lib/dept-warehouse';
import { allowedStores } from './stores';
import type { Deps } from '../lib/context';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import type { Actor } from '../lib/context';
import { idParam, parse } from '../lib/validate';

const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_.-]{2,32}$/, '账号需为 2–32 位小写字母、数字或 _ . -');

/** 专用账号：后台把老账号改成专用账号时也不用再选岗（Codex 审查 4e118c1） */
const isSpecialRole = (role: Role) => role === 'tablet' || role === 'other_store' || role === 'designer' || role === 'room_terminal';
const EMPTY_ADJUST = { add: [] as Permission[], remove: [] as Permission[] };

// 专用账号（8.1.18，GW3）：点餐平板、他店查询、设计师不是组织里的岗位，照旧按旧岗位建。
// 组织里的账号一律「部门 → 岗位」（position）；旧岗位（role + duties）只留给脚本与测试用（后台页面不再提供）。
const permissionList = z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]], '有不认识的权限，请刷新页面后重试')).max(ALL_PERMISSIONS.length);
const AdjustInput = z.object({ add: permissionList.default([]), remove: permissionList.default([]) });
// 写在代码里的岗位，或组织架构里新建的部门的岗位（8.2.41）；库里有没有这个岗位在事务里核对（lockPosition）
const positionInput = z.custom<PositionKey>((v) => isPositionKey(v), '请选择岗位');
const phoneInput = z.string().trim().regex(PHONE_PATTERN, '手机号为 11 位数字');
const empNoInput = z.string().trim().regex(EMP_NO_PATTERN, '工号为 1–20 位字母、数字、- 或 _').nullable();

const CreateInput = z.object({
  /**
   * 手机号（8.2.41，店主 2026-11-30「账号信息不可以随便起，只能是手机号」）：组织里的账号用手机号当登录账号，同时记进员工档案。
   * 后台页面只给手机号；username 只留给专用账号（平板、他店、设计师）与脚本、测试
   */
  phone: phoneInput.optional(),
  username: username.optional(),
  /** 工号（选填，记进员工档案） */
  empNo: empNoInput.optional(),
  displayName: z.string().trim().min(1, '请填写姓名').max(32, '姓名最多 32 个字'),
  /** 新岗位（8.1.18）：先选部门、再选负责人 / 员工，系统按岗位套用管理员级别与权限模板 */
  position: positionInput.optional(),
  /** 专用账号（或脚本、测试按旧岗位建）；有 position 时不看 */
  role: z.enum(ROLES, '请选择岗位').optional(),
  /** 库存与采购职责（旧岗位）；有 position 时按岗位自动填 */
  duties: z.array(z.enum(DUTIES)).max(DUTIES.length).default([]),
  /** 个人微调（只有超级管理员能给，GW8） */
  permissionAdjust: AdjustInput.optional(),
  /** 所属部门（v0.7.8：部门申购只能给自己的部门提需求单） */
  // 不给就是岗位所在的部门（docs/DEPT_ORG.md）；null = 不设
  departmentId: z.number().int().positive().nullable().optional(),
  /** 不填则自动生成临时密码；员工首次登录必须修改 */
  password: z.string().optional(),
});

const UpdateInput = z.object({
  displayName: z.string().trim().min(1, '请填写姓名').max(32, '姓名最多 32 个字'),
  position: positionInput.nullable().optional(),
  role: z.enum(ROLES, '请选择岗位').optional(),
  duties: z.array(z.enum(DUTIES)).max(DUTIES.length).default([]),
  /** 不传保持原样 */
  permissionAdjust: AdjustInput.optional(),
  /** 不传保持原样，传 null 清空 */
  departmentId: z.number().int().positive().nullable().optional(),
  active: z.boolean(),
  /**
   * 手机号与工号（8.2.41：员工账号里也能改，与组织架构的员工档案是同一份）：不传保持原样。手机号改了，用手机号当登录账号的账号
   * 登录账号跟着改。带上打开时档案的版本，别人先改过就不能覆盖
   */
  phone: phoneInput.nullable().optional(),
  empNo: empNoInput.optional(),
  profileVersion: z.number().int().nonnegative().optional(),
});

/**
 * 员工账号名单的筛选（WCP RD-03，服务端过滤）：q 按姓名或账号模糊匹配；deptKeys 是组织架构里的部门（已展开成含全部子部门），
 * 员工按岗位所在的部门算（与组织架构的成员一致）
 */
export interface StaffListFilter {
  q?: string;
  deptKeys?: string[];
}

export async function listStaff(db: Db, filter: StaffListFilter = {}): Promise<StaffRecord[]> {
  const q = filter.q?.trim() ?? '';
  const rows = await db<(Omit<StaffRecord, 'canOrderPin'> & { permissionAdjust: unknown })[]>`
    SELECT s.id, s.username, s.display_name, s.role, s.duties, s.department_id, d.name AS department_name, s.active, s.must_change_password,
           s.position, s.permission_adjust, s.needs_position, s.position_chosen_at,
           s.last_login_at, s.created_at,
           -- 点单密码（8.0.10）：只给有没有、哪天生成的，不含密码
           (SELECT p.set_at FROM staff_order_pins p WHERE p.staff_id = s.id) AS order_pin_set_at,
           -- 当场授权（8.3.29）：授权密码哪天生成的、有没有权限卡，不含密码与芯片号
           s.auth_pin_updated_at AS auth_pin_set_at, s.auth_card_uid IS NOT NULL AS has_auth_card, s.auth_quick_version,
           -- 员工档案的手机号、工号（8.2.41：员工账号里也能改）
           pf.phone, pf.emp_no, coalesce(pf.version, 0) AS profile_version
    FROM staff s LEFT JOIN departments d ON d.id = s.department_id LEFT JOIN staff_profiles pf ON pf.staff_id = s.id
    -- 系统账号（小程序线上收款的经办人，v0.7.26）不出现在员工名单里
    WHERE NOT s.system
      ${q ? db`AND (s.display_name ILIKE ${likeContains(q)} OR s.username ILIKE ${likeContains(q)} OR coalesce(pf.phone, '') ILIKE ${likeContains(q)} OR coalesce(pf.emp_no, '') ILIKE ${likeContains(q)})` : db``}
      ${filter.deptKeys ? db`AND EXISTS (SELECT 1 FROM position_catalog pc WHERE pc.key = s.position AND pc.department = ANY(${filter.deptKeys}::text[]))` : db``}
    ORDER BY s.active DESC, (s.role = 'owner') DESC, s.id`;
  const overrides = await loadRoleOverrides(db);
  return rows.map((r) => {
    const position = positionFrom(r.position);
    const adjust = sanitizeAdjust(r.permissionAdjust);
    const perms = permissionsOf({ role: r.role, duties: r.duties ?? [], position, adjust }, overrides);
    return {
      ...r,
      position,
      permissionAdjust: adjust ?? { add: [], remove: [] },
      profileVersion: Number(r.profileVersion),
      canOrderPin: r.role !== 'tablet' && r.role !== 'room_terminal' && perms.includes('dining.order') && perms.includes('frontdesk.operate'),
    };
  });
}

/**
 * 岗位还在不在（8.2.41：组织架构里新建的部门可以删，岗位跟着删）：对这个岗位加共享锁再核对，
 * 与删部门（先锁部门、再锁它的岗位、再数用它的账号）互斥，账号不会挂在一个刚删掉的岗位上
 */
export async function lockPosition(tx: Tx, position: PositionKey): Promise<void> {
  const [row] = await tx`SELECT key FROM position_catalog WHERE key = ${position} FOR SHARE`;
  if (!row) throw unprocessable('POSITION_INVALID', '这个岗位已经没有了（部门可能刚删掉），请刷新后重新选部门与岗位', { field: 'position' });
}

/**
 * 员工档案的手机号改了以后（8.2.41）：用手机号当登录账号的账号（登录账号就是 11 位手机号的），登录账号跟着改成新手机号；
 * 别的账号的登录账号已经是这个手机号的拒绝（不然按手机号登录认不清是谁）。调用前已经锁住这位员工
 */
export async function applyLoginPhone(tx: Tx, staffId: number, phone: string | null): Promise<void> {
  if (!phone) return;
  const [other] = await tx<{ id: number }[]>`SELECT id FROM staff WHERE username = ${phone} AND id <> ${staffId}`;
  if (other) throw conflict('PHONE_EXISTS', '这个手机号已经是另一个账号的登录账号');
  const [me] = await tx<{ username: string }[]>`SELECT username FROM staff WHERE id = ${staffId}`;
  if (me && PHONE_PATTERN.test(me.username) && me.username !== phone) {
    try {
      await tx`UPDATE staff SET username = ${phone}, updated_at = now() WHERE id = ${staffId}`;
    } catch (error) {
      if (isUniqueViolation(error, 'staff_username_key')) throw conflict('PHONE_EXISTS', '这个手机号已经是另一个账号的登录账号');
      throw error;
    }
  }
}

/**
 * 在员工账号里改手机号、工号（8.2.41）：与组织架构的「员工档案」同一份（staff_profiles），带版本；手机号改了，登录账号跟着改（applyLoginPhone）。
 * 调用前已经锁住这位员工；这里锁员工档案
 */
async function updateProfile(tx: Tx, id: number, input: { phone?: string | null; empNo?: string | null; version: number }, actorId: number) {
  const [profile] = await tx<{ version: number; phone: string | null; empNo: string | null; status: string }[]>`
    SELECT version, phone, emp_no, status FROM staff_profiles WHERE staff_id = ${id} FOR UPDATE`;
  if ((profile?.version ?? 0) !== input.version) throw conflict('VERSION_CONFLICT', '这位员工的手机号或工号刚被别人改过，请刷新后再改');
  const phone = input.phone === undefined ? (profile?.phone ?? null) : input.phone;
  const empNo = input.empNo === undefined ? (profile?.empNo ?? null) : input.empNo;
  if (phone === (profile?.phone ?? null) && empNo === (profile?.empNo ?? null)) return;
  if (phone !== null && phone !== profile?.phone) await applyLoginPhone(tx, id, phone);
  await tx`
    INSERT INTO staff_profiles (staff_id, emp_no, phone, updated_by) VALUES (${id}, ${empNo}, ${phone}, ${actorId})
    ON CONFLICT (staff_id) DO UPDATE SET emp_no = EXCLUDED.emp_no, phone = EXCLUDED.phone,
      version = staff_profiles.version + 1, updated_at = now(), updated_by = EXCLUDED.updated_by`;
}

/** 员工档案的唯一约束 → 给人看的话 */
export function profileConflict(error: unknown): unknown {
  if (isUniqueViolation(error, 'staff_profiles_emp_no_key')) return conflict('EMP_NO_EXISTS', '这个工号已经有人用了');
  if (isUniqueViolation(error, 'staff_profiles_phone_key')) return conflict('PHONE_EXISTS', '这个手机号已经是另一位在职员工的');
  if (isUniqueViolation(error, 'staff_username_key')) return conflict('PHONE_EXISTS', '这个手机号已经开过账号了');
  return error;
}

/** 组织架构里一个部门与它下面的全部子部门（按上级部门往下展开；UNION 去重，数据里万一绕成环也不会死循环） */
export async function orgSubtree(db: Db, key: string): Promise<string[]> {
  const rows = await db<{ key: string }[]>`
    WITH RECURSIVE sub AS (
      SELECT key FROM org_departments WHERE key = ${key}
      UNION
      SELECT d.key FROM org_departments d JOIN sub ON d.parent_key = sub.key
    ) SELECT key FROM sub`;
  return rows.map((r) => r.key);
}

const ListQuery = z.object({
  q: z.string().trim().max(40, '搜索词最多 40 个字').optional(),
  dept: z
    .string()
    .regex(/^[a-z]+$/, '部门不正确')
    .optional(),
});

/**
 * 能管哪些员工账号（8.1.18，GW6）：有「管理员工账号」的（总裁）管全部；有「管理本部门员工账号」的负责人只管本部门的「员工」岗位，
 * 能建、改姓名与领料小仓、停用、重置密码，不能改岗位权限、不能给个人微调。
 */
/**
 * all：全部部门、全部岗位（总裁、技术支持部碰不了的另见 assertTopAccount）。stores：有「管理员工账号」的人事（8.2.44）只管
 * 挂的门店都在自己能进的门店里的员工（多门店隔离照旧，Codex 安全审查 49a64d0）；总裁、技术支持部没有这个限制。
 */
type StaffScope = { all: true; stores?: number[] } | { all: false; position: PositionKey; stores: number[]; departmentIds: number[] };
/**
 * 多门店（Codex 安全审查 49a64d0）：负责人只管挂的门店都在自己能进的门店里的员工——
 * 不然登录店 A 的负责人能重置只挂店 B 的同部门员工的密码，再拿这个账号进店 B。没挂门店的员工按本店算。
 */
async function staffScope(db: Db, actor: Actor): Promise<StaffScope> {
  if (can(actor, 'staff.manage')) {
    if (isTopAccount(actor.role, actor.position)) return { all: true };
    return { all: true, stores: (await allowedStores(db, actor)).map((x) => Number(x.id)) };
  }
  if (can(actor, 'staff.dept') && actor.position && actor.position !== 'president' && actor.position !== 'gmo') {
    const dept = positionOf(actor.position).department;
    const stores = (await allowedStores(db, actor)).map((x) => Number(x.id));
    // 领料小仓（Codex 安全审查 4e118c1）：负责人只能给员工配本部门的小仓、自己档案里的那个小仓（或不配），别的部门的小仓只有总裁能配
    const own = await db<{ id: number }[]>`
      SELECT id FROM departments WHERE org_key = ${dept} UNION SELECT department_id FROM staff WHERE id = ${actor.id} AND department_id IS NOT NULL`;
    return { all: false, position: `${dept}.staff` as PositionKey, stores, departmentIds: own.map((d) => d.id) };
  }
  throw forbidden('只能管理本部门员工的账号；您还没有部门岗位，请联系总裁');
}
const inScope = (scope: StaffScope, position: PositionKey | null | undefined) => scope.all || position === scope.position;

/**
 * 最高权限的账号（总裁、技术支持部，8.2.44）：开、改、重置密码只有最高权限的人自己能做。人事有「管理员工账号」（店主 2026-11-30）
 * 也不行，免得把自己或别人升成超级管理员、或者拿走总裁的账号。
 */
function assertTopAccount(actor: Actor, ...accounts: { role: string; position: string | null | undefined }[]) {
  if (isTopAccount(actor.role, actor.position)) return;
  if (accounts.some((a) => isTopAccount(a.role, a.position))) throw forbidden('总裁、技术支持部的账号只有总裁能开、能改');
}

/**
 * 给别人管授权密码、权限卡（8.3.29，Codex 审查 43ecd49）前的目标核对，写的时候在锁住这位员工以后、同一事务里调（读状态也查一遍）：
 * 与重置登录密码同一套——总裁、技术支持部的只有最高权限的人能管，人事只管挂的门店都在自己能进的门店里的员工。
 */
export async function assertStaffManageTarget(tx: Db, actor: Actor, staffId: number): Promise<void> {
  const scope = await staffScope(tx, actor);
  const [target] = await tx<{ role: string; position: string | null }[]>`SELECT role, position FROM staff WHERE id = ${staffId}`;
  if (!target) throw notFound('员工不存在');
  assertTopAccount(actor, target);
  const rows = await tx`SELECT 1 FROM staff s WHERE s.id = ${staffId} AND NOT s.system AND ${scopeCond(tx, scope)}`;
  if (rows.length === 0) throw forbidden(scope.all ? '只能管理自己能进的门店的员工' : '负责人只能管理本部门「员工」岗位、本门店的账号');
}

/** 负责人给员工配的领料小仓：只能是本部门的、自己的那个或不配 */
function assertDeptStock(scope: StaffScope, departmentId: number | null | undefined) {
  if (scope.all || departmentId === undefined || departmentId === null) return;
  if (!scope.departmentIds.includes(departmentId)) throw forbidden('负责人只能给员工配本部门的领料小仓；别的部门的小仓请总裁配');
}

/** 负责人范围内的员工（本部门员工岗位、挂的门店都在负责人能进的门店里、没有总裁给的个人加权与别的部门小仓）的条件；s 是 staff 表 */
function storeReach(db: Db, stores: number[]) {
  return db`(NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND NOT (x.store_id = ANY(${stores}::bigint[])))
    AND (EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) OR ${DEFAULT_STORE_ID}::bigint = ANY(${stores}::bigint[])))`;
}
function scopeCond(db: Db, scope: StaffScope) {
  if (scope.all) return scope.stores ? storeReach(db, scope.stores) : db`true`;
  // 总裁单独加过权限、或配了别的部门小仓的员工也不归负责人管：不然负责人重置密码就能用上总裁给的例外（Codex 安全审查 6dfff92）
  return db`(s.position = ${scope.position}
    AND coalesce(jsonb_array_length(s.permission_adjust->'add'), 0) = 0
    AND (s.department_id IS NULL OR s.department_id = ANY(${scope.departmentIds}::bigint[]))
    AND NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND NOT (x.store_id = ANY(${scope.stores}::bigint[])))
    AND (EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) OR ${DEFAULT_STORE_ID}::bigint = ANY(${scope.stores}::bigint[])))`;
}
async function scopedIds(db: Db, scope: StaffScope): Promise<Set<number>> {
  const rows = await db<{ id: number }[]>`SELECT s.id FROM staff s WHERE NOT s.system AND ${scopeCond(db, scope)}`;
  return new Set(rows.map((r) => Number(r.id)));
}
async function scopedList(db: Db, scope: StaffScope, filter: StaffListFilter = {}) {
  const list = await listStaff(db, filter);
  if (scope.all && !scope.stores) return list;
  const ids = await scopedIds(db, scope);
  return list.filter((x) => ids.has(Number(x.id)));
}

/** 按岗位定旧岗位与职责（只给按旧岗位判断的几处用）；没有岗位的专用账号与旧岗位照原样 */
function resolveRole(input: { position?: PositionKey | null; role?: Role; duties?: Duty[] }): { position: PositionKey | null; role: Role; duties: Duty[] } {
  if (input.position) {
    const def = positionOf(input.position);
    return { position: input.position, role: def.legacyRole, duties: [...def.duties] };
  }
  if (!input.role) throw badRequest('请选择部门与岗位', { field: 'position' });
  return { position: null, role: input.role, duties: input.duties ?? [] };
}

/** 个人微调：只留认识的权限；总裁专属的不能加 */
function cleanAdjust(adjust: { add: Permission[]; remove: Permission[] } | undefined) {
  if (!adjust) return undefined;
  const locked = adjust.add.find((p) => LOCKED_PERMISSIONS.includes(p));
  if (locked) throw badRequest('「管理员工账号」「修改经营规则设置」「导入旧系统会员余额」只属于总裁，不能单独给', { field: 'permissionAdjust' });
  return { add: [...new Set(adjust.add)].sort(), remove: [...new Set(adjust.remove)].sort() };
}

const uniqueDuties = (duties: Duty[] = []) => [...new Set(duties)].sort();

/** 分岗不兼任（#17，v0.7.12）：仓库、采购、部门、财务（含成本）、负责人五组，职责只能在一组里；店主不受限 */
function assertDutiesCompatible(role: Role, duties: readonly Duty[]) {
  // 他店查询（v0.7.23）只查会员档阶，不带库存与采购职责（带了就会多出 ERP 的权限）
  if (role === 'other_store' && duties.length) throw unprocessable('DUTY_CONFLICT', '「他店查询」只查会员档阶，不能带库存与采购职责', { field: 'duties' });
  // 点餐平板（8.0.10）是放在餐桌上的设备账号，只能打开点餐页，不带职责（带了就会多出 ERP 的权限）
  if (role === 'tablet' && duties.length) throw unprocessable('DUTY_CONFLICT', '「点餐平板」只用来打开点餐页，不能带库存与采购职责', { field: 'duties' });
  // 设计师（8.1.1）只进工作台，不带职责（带了就会多出 ERP 的权限）
  if (role === 'designer' && duties.length) throw unprocessable('DUTY_CONFLICT', '「设计师」只进工作台改版面，不能带库存与采购职责', { field: 'duties' });
  // 包房终端（店主 2026-12-09；2026-12-14 起全店共用一个，叫终端号）是技师房里的设备登录用的账号，只能打开包房终端，不带职责
  if (role === 'room_terminal' && duties.length) throw unprocessable('DUTY_CONFLICT', '「包房终端」只用来打开包房终端，不能带库存与采购职责', { field: 'duties' });
  const groups = dutyConflict(role, duties);
  if (groups) {
    throw unprocessable('DUTY_CONFLICT', `仓库、采购、部门、财务（含成本）、负责人不兼任：这名员工的职责跨了「${groups}」，请只保留其中一组`, { field: 'duties' });
  }
}

/** 创建员工账号（CLI 与接口共用）。 */
export async function createStaff(
  db: Db,
  input: {
    username: string;
    displayName: string;
    role: Role;
    duties?: Duty[];
    /** 领料小仓；不给就是岗位所在的部门（docs/DEPT_ORG.md），null = 不设 */
    departmentId?: number | null;
    password: string;
    /** 事先算好的散列（OA-02 批量开通：几百个账号的散列在事务外先算，事务里不做长时间的计算）；给了就不再用 password 算 */
    passwordHash?: string;
    mustChangePassword: boolean;
    /** 新岗位（8.1.18）；给了就按岗位定 role 与 duties */
    position?: PositionKey | null;
    permissionAdjust?: { add: Permission[]; remove: Permission[] };
  },
): Promise<number> {
  const r = input.position ? resolveRole({ position: input.position }) : { position: null, role: input.role, duties: input.duties ?? [] };
  try {
    const [row] = await db<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, duties, department_id, password_hash, must_change_password, position, permission_adjust)
      VALUES (${input.username}, ${input.displayName}, ${r.role}, ${uniqueDuties(r.duties)}, ${input.departmentId === undefined ? homeDepartmentSql(db, r.position) : input.departmentId},
              ${input.passwordHash ?? (await hashPassword(input.password))}, ${input.mustChangePassword}, ${r.position}, ${db.json((input.permissionAdjust ?? {}) as never)})
      RETURNING id`;
    return row!.id;
  } catch (error) {
    if (isUniqueViolation(error, 'staff_username_key')) throw conflict('USERNAME_EXISTS', '这个账号已存在');
    if (isForeignKeyViolation(error)) throw unprocessable('DEPARTMENT_INVALID', '所属部门不存在');
    throw error;
  }
}

export function registerStaffRoutes(app: FastifyInstance, { sql }: Deps) {
  // 不带参数是全部（各处的员工下拉照旧）；带 q / dept 时在服务端筛（WCP RD-03：账号多时不只搜当前页）
  app.get('/api/staff', { preHandler: guardAny('staff.manage', 'staff.dept') }, async (req) => {
    const query = parse(ListQuery, req.query ?? {});
    const scope = await staffScope(sql, req.actor);
    const deptKeys = query.dept ? await orgSubtree(sql, query.dept) : undefined;
    return scopedList(sql, scope, { q: query.q, deptKeys });
  });

  // 员工账号页的部门筛选：组织架构的部门树（只有名字与上下级，不带成员；负责人也能看，部门名改了这里跟着变）
  app.get('/api/staff/departments', { preHandler: guardAny('staff.manage', 'staff.dept') }, async (): Promise<OrgDepartmentBrief[]> => {
    return sql<OrgDepartmentBrief[]>`SELECT key, name, parent_key FROM org_departments ORDER BY sort, key`;
  });

  app.post('/api/staff', { preHandler: guardAny('staff.manage', 'staff.dept') }, async (req, reply) => {
    const input = parse(CreateInput, req.body);
    const scope = await staffScope(sql, req.actor);
    const resolved = resolveRole(input);
    if (!scope.all && (resolved.position !== scope.position || input.permissionAdjust)) throw forbidden('负责人只能给本部门建「员工」岗位的账号，不能单独调权限');
    assertTopAccount(req.actor, { role: resolved.role, position: resolved.position });
    assertDeptStock(scope, input.departmentId);
    // 登录账号（8.2.41）：给了手机号就用手机号；没给的只能是专用账号与脚本、测试按旧办法给的账号名
    if (input.phone && input.username && input.username !== input.phone) throw badRequest('登录账号就是手机号，不用另起', { field: 'username' });
    const login = input.phone ?? input.username;
    if (!login) throw badRequest('请填写手机号', { field: 'phone' });
    if (!input.phone && input.empNo) throw badRequest('工号要和手机号一起填', { field: 'empNo' });
    // 组织里的岗位（GW1）：后台页面只给「部门 → 岗位」与专用账号；旧岗位只留给脚本与测试
    if (!resolved.position) assertDutiesCompatible(resolved.role, resolved.duties);
    const permissionAdjust = cleanAdjust(input.permissionAdjust);
    const password = input.password || generateTempPassword();
    const weak = checkPasswordStrength(password);
    if (weak) throw badRequest(weak, { field: 'password' });
    // 散列在事务外先算好（事务里不做长时间的计算）
    const passwordHash = await hashPassword(password);
    let id = 0;
    try {
      await sql.begin(async (tx) => {
        if (resolved.position) await lockPosition(tx, resolved.position);
        if (input.phone) {
          const [taken] = await tx<{ username: string }[]>`SELECT username FROM staff WHERE username = ${input.phone}`;
          if (taken) throw conflict('PHONE_EXISTS', '这个手机号已经开过账号了');
        }
        id = await createStaff(tx, {
          ...input,
          ...resolved,
          username: login,
          permissionAdjust: isSpecialRole(resolved.role) ? EMPTY_ADJUST : permissionAdjust,
          password,
          passwordHash,
          mustChangePassword: true,
        });
        // 员工档案（OA-01）：手机号、工号与账号一起建，组织架构里看得到、按手机号登录认得出
        if (input.phone) {
          await tx`INSERT INTO staff_profiles (staff_id, emp_no, phone, updated_by) VALUES (${id}, ${input.empNo ?? null}, ${input.phone}, ${req.actor.id})`;
        }
        // 新员工挂在建他的那家门店（8.0.22，docs/MULTISTORE_V8022.md 第 1 节；员工档案里可以再改成几家）
        await tx`INSERT INTO staff_stores (staff_id, store_id) VALUES (${id}, ${currentStoreId()}) ON CONFLICT DO NOTHING`;
        await writeAudit(tx, {
          staffId: req.actor.id,
          action: 'staff_created',
          targetType: 'staff',
          targetId: id,
          detail: {
            username: input.phone ? maskPhone(login) : login,
            empNo: input.empNo ?? null,
            position: resolved.position,
            role: resolved.role,
            duties: resolved.duties,
            permissionAdjust,
          },
          ip: req.ip,
        });
      });
    } catch (error) {
      throw profileConflict(error);
    }
    reply.code(201);
    return { id, temporaryPassword: password };
  });

  app.put('/api/staff/:id', { preHandler: guardAny('staff.manage', 'staff.dept') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(UpdateInput, req.body);
    const scope = await staffScope(sql, req.actor);
    const permissionAdjust = cleanAdjust(input.permissionAdjust);
    if (!scope.all && permissionAdjust) throw forbidden('只有总裁能单独调某个人的权限');
    assertDeptStock(scope, input.departmentId);
    // 手机号、工号（8.2.41）：员工档案是人事的事，负责人改不了（在「组织架构」里由人事改，或总裁在这里改）
    const profileChange = input.phone !== undefined || input.empNo !== undefined;
    if (profileChange && !scope.all) throw forbidden('手机号、工号请人事在「组织架构」里改，或请总裁在这里改');
    if (profileChange && input.profileVersion === undefined) throw badRequest('缺少档案版本，请刷新页面后再改');
    try {
      await sql.begin(async (tx) => {
        // 锁住全部店主行，保证并发修改时仍至少保留一位在职店主。
        // FOR NO KEY UPDATE（8.0.19，原来是 FOR UPDATE）：改员工的事务之间照旧互相串行，但不再挡住引用店主的写入——
        // 审计、设备事件等记经办人的外键检查要对店主行加 KEY SHARE，FOR UPDATE 会让全店所有店主经手的写入等这个事务提交
        await tx`SELECT id FROM staff WHERE role = 'owner' FOR NO KEY UPDATE`;
        const [before] = await tx<
          { departmentId: number | null; role: Role; duties: Duty[]; active: boolean; displayName: string; system: boolean; position: string | null; permissionAdjust: unknown }[]
        >`
        SELECT department_id, role, duties, active, display_name, system, position, permission_adjust FROM staff WHERE id = ${id} FOR NO KEY UPDATE`;
        if (!before || before.system) throw notFound('员工不存在');
        // OA-01：办过离职的只能在「组织架构」办理复职（核对手机号、清离职日期），这里不能直接启用（Codex 审查 f5465fe）。锁顺序：员工 → 员工档案
        if (input.active && !before.active) {
          const [profile] = await tx<{ status: string }[]>`SELECT status FROM staff_profiles WHERE staff_id = ${id} FOR SHARE`;
          if (profile?.status === 'left') throw unprocessable('EMPLOYEE_LEFT', '这位员工已办理离职，请在「组织架构」里办理复职');
        }
        const beforePosition = positionFrom(before.position);
        // 不传岗位与旧岗位：岗位不变（负责人改本部门员工的姓名、停用时）
        const resolved =
          input.position === undefined && input.role === undefined
            ? { position: beforePosition, role: before.role, duties: before.duties ?? [] }
            : resolveRole({ position: input.position, role: input.role, duties: input.duties });
        if (!scope.all && (!inScope(scope, beforePosition) || !inScope(scope, resolved.position) || !(await scopedIds(tx, scope)).has(id))) {
          throw forbidden('负责人只能管理本部门「员工」岗位、本门店的账号');
        }
        if (scope.all && scope.stores && !(await scopedIds(tx, scope)).has(id)) throw forbidden('只能管理挂在自己能进的门店里的员工账号');
        assertTopAccount(req.actor, { role: before.role, position: before.position }, { role: resolved.role, position: resolved.position });
        // 停用的员工不用先改职责（停用后没有任何权限）
        if (input.active && !resolved.position) assertDutiesCompatible(resolved.role, resolved.duties);
        // 总裁不能取消自己的总裁；人事等别的人改自己时角色照旧（8.2.44 起人事也能改账号）
        if (id === req.actor.id && (!input.active || (before.role === 'owner' && resolved.role !== 'owner'))) {
          throw unprocessable('SELF_LOCKOUT', '不能停用自己或取消自己的总裁（店主）岗位');
        }
        const positionChanged = resolved.position !== beforePosition;
        if (before.active && (!input.active || positionChanged || isSpecialRole(resolved.role) || (input.departmentId !== undefined && input.departmentId !== before.departmentId)))
          await assertFundsHandedOver(tx, id);
        // 换到的岗位还在（组织架构里新建的部门可以删，8.2.41）；锁顺序：员工 → 员工档案 → 岗位（LOCKING「组织架构与员工档案」）
        if (profileChange) await updateProfile(tx, id, { phone: input.phone, empNo: input.empNo, version: input.profileVersion! }, req.actor.id);
        if (positionChanged && resolved.position) await lockPosition(tx, resolved.position);
        if (input.departmentId) {
          const [dept] = await tx<{ id: number }[]>`SELECT id FROM departments WHERE id = ${input.departmentId}`;
          if (!dept) throw unprocessable('DEPARTMENT_INVALID', '所属部门不存在');
        }
        await tx`
        UPDATE staff SET display_name = ${input.displayName}, role = ${resolved.role}, duties = ${uniqueDuties(resolved.duties)},
               -- 没说改成哪个小仓的：换了岗位、原来用的是原岗位的部门（或没设），跟着换成新岗位的部门
               department_id = ${
                 input.departmentId !== undefined
                   ? input.departmentId
                   : positionChanged
                     ? tx`CASE WHEN department_id IS NULL OR department_id = ${homeDepartmentSql(tx, beforePosition)} THEN ${homeDepartmentSql(tx, resolved.position)} ELSE department_id END`
                     : tx`department_id`
               },
               position = ${resolved.position},
               -- 改成专用账号（点餐平板、他店查询、设计师）清掉个人微调：专用账号的编辑框不显示微调，留着就是看不见的加权（Codex 审查 072a6e3）
               permission_adjust = ${isSpecialRole(resolved.role) ? tx.json(EMPTY_ADJUST as never) : permissionAdjust ? tx.json(permissionAdjust as never) : tx`permission_adjust`},
               -- 后台给了岗位就不用自己再选（GW7）；改过岗位的不再标「自选岗位」
               needs_position = ${resolved.position || isSpecialRole(resolved.role) ? false : tx`needs_position`},
               position_chosen_at = ${positionChanged ? null : tx`position_chosen_at`},
               active = ${input.active}, updated_at = now()
        WHERE id = ${id}`;
        const [owners] = await tx<{ count: number }[]>`SELECT count(*) AS count FROM staff WHERE role = 'owner' AND active`;
        if (!owners || owners.count < 1) throw unprocessable('LAST_OWNER', '至少需要保留一位在职店主');
        if (!input.active) await destroyStaffSessions(tx, id);
        await writeAudit(tx, {
          staffId: req.actor.id,
          action: 'staff_updated',
          targetType: 'staff',
          targetId: id,
          // 手机号只记打码的（与员工档案的审计一样）
          detail: { before, after: { ...input, phone: input.phone ? maskPhone(input.phone) : input.phone, ...resolved, permissionAdjust } },
          ip: req.ip,
        });
      });
    } catch (error) {
      throw profileConflict(error);
    }
    // 负责人只拿得到本部门、本门店员工的名单（与 GET 同一个范围）
    return scopedList(sql, scope);
  });

  app.post('/api/staff/:id/reset-password', { preHandler: guardAny('staff.manage', 'staff.dept') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const scope = await staffScope(sql, req.actor);
    if (!scope.all) {
      const [row] = await sql<{ position: string | null }[]>`SELECT position FROM staff WHERE id = ${id} AND NOT system`;
      if (!row) throw notFound('员工不存在');
      if (!inScope(scope, positionFrom(row.position)) || !(await scopedIds(sql, scope)).has(id)) throw forbidden('负责人只能管理本部门「员工」岗位、本门店的账号');
    }
    const password = generateTempPassword();
    const hash = await hashPassword(password);
    await sql.begin(async (tx) => {
      // 先锁住这位员工（与调店 PUT /api/staff/:id/stores、改员工串行），再用新的语句核对范围并写入：
      // 范围写进 UPDATE（上面的核对在事务外、又隔着算密码摘要），这期间总裁改了岗位或调了店，负责人这一次就不生效（Codex 审查 4e118c1）
      const [target] = await tx<{ role: string; position: string | null }[]>`SELECT role, position FROM staff WHERE id = ${id} FOR NO KEY UPDATE`;
      if (target) assertTopAccount(req.actor, target);
      const rows = await tx`
        UPDATE staff s SET password_hash = ${hash}, must_change_password = true, updated_at = now()
        WHERE s.id = ${id} AND NOT s.system AND ${scopeCond(tx, scope)} RETURNING s.id`;
      if (rows.length === 0) throw scope.all ? notFound('员工不存在') : forbidden('负责人只能管理本部门「员工」岗位、本门店的账号');
      await destroyStaffSessions(tx, id);
      await writeAudit(tx, { staffId: req.actor.id, action: 'staff_password_reset', targetType: 'staff', targetId: id, ip: req.ip });
    });
    return { temporaryPassword: password };
  });
}
