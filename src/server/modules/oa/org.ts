// OA-01 组织架构与员工档案（docs/OA.md 第 4 节，OA1–OA5）。
// 部门：写在代码里的部门（8.1.18 的 15 个，8.2.41 加保安部、技术支持部）随岗位体系（下设岗位，不能删）；WCP RD-04（店主 2026-11-29，
// docs/V8232_WCP.md）起可以新建、改名、换上级。8.2.41（店主 2026-11-30，docs/V8241_ACCOUNTS.md 第 2 节）起新建的部门同时建「负责人」「员工」
// 两个岗位（position_catalog）与默认的建议权限，改名时岗位名跟着改；删除只限没有子部门、没有账号用它的岗位、没被别处引用的自建部门（Q1）。
// 选主管按姓名 / 工号 / 账号在服务端搜（全公司，Q2）。员工档案（工号、手机号、入职 / 离职日期）与账号一对一。
// 办理离职 = 档案记离职、账号停用、登录会话作废；考勤、审批、工资条等历史都不删。
// 加锁顺序（docs/LOCKING.md「组织架构与员工档案」）：在职店主行 → 目标员工行 → 员工档案行 → 部门行（按 key）。

import { randomInt } from 'node:crypto';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import {
  departmentOfPosition,
  EMP_NO_PATTERN,
  ORG_DEPT_NAME_MAX,
  PHONE_PATTERN,
  wouldCycle,
  type EmployeeProfile,
  type EmploymentStatus,
  type OrgDepartmentNode,
  type OrgOverview,
  type OrgStaffHit,
} from '@shared/oa';
import { CUSTOM_DEFAULTS, customPositionTitle, isCustomDepartment, isTopAccount, ORG_DEPARTMENTS, setCustomDepartmentNames, type PositionKey } from '@shared/positions';
import { isForeignKeyViolation, isUniqueViolation, type Db, type Tx } from '../../db';
import { maskPhone } from '@shared/labels';
import { can, type Duty, type Role } from '@shared/permissions';
import { guardAny } from '../../auth/guard';
import { subjectOf } from '../../auth/role-permissions';
import { destroyStaffSessions } from '../../auth/session';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { likeContains } from '../../lib/like';
import { DEFAULT_STORE_ID } from '../../lib/store-context';
import { dateSchema, idParam, parse } from '../../lib/validate';
import { erpOpAbandoned } from '../erp-ops';
import { allowedStores } from '../stores';
import { applyLoginPhone } from '../staff';

/**
 * 管组织架构的人（OA-01 的组织架构接口，OA-16 看全员手机号、改可见范围、建 / 打开任意部门群）：总裁（staff.manage），或有 hr.org、岗位由后台给的人。
 * 自己选成人力负责人（hr.org 随岗位来）、后台还没核实的不算（Codex 安全审查 fd91220）
 */
export async function managesOrg(db: Db, actor: Actor): Promise<boolean> {
  // 按库里现在的岗位、角色、个人微调重算权限（不用请求开始时会话里存的那份：在成员同步锁里调用时，等锁期间刚调岗的要按调岗后算，
  // Codex 审查 4bd532c）
  const [me] = await db<{ role: Role; duties: Duty[] | null; position: unknown; permissionAdjust: unknown; active: boolean; selfChosen: boolean }[]>`
    SELECT role, duties, position, permission_adjust, active, position_chosen_at IS NOT NULL AS self_chosen FROM staff WHERE id = ${actor.id}`;
  if (!me?.active) return false;
  const now = await subjectOf(db, me);
  // 自己选的岗位、后台还没核实的，「管理员工账号」也不算（8.2.45，Codex 审查 #99）
  if (can(now, 'staff.manage') && !me.selfChosen) return true;
  return can(now, 'hr.org') && !me.selfChosen;
}

/**
 * 组织架构接口的门：有 hr.org / staff.manage，而且按库里现在的权限、岗位是后台核实过的（managesOrg）。
 * 自己选成人力负责人的老账号（hr.org 随岗位来）不能改部门主管、员工档案（Codex 安全审查 4bd532c：
 * 不然可以把自己指定成某个部门的主管，OA-16 认指定的主管，就进得了那个部门群）
 */
const guardOrg = guardAny('hr.org', 'staff.manage');
function canManageOrg(db: Db): preHandlerAsyncHookHandler {
  return async function (req, reply) {
    await guardOrg.call(this, req, reply);
    if (!(await managesOrg(db, req.actor))) throw forbidden('你的岗位还没由后台核实，不能管组织架构');
  };
}

/**
 * 专用账号（点餐平板、他店查询、设计师）不是员工：不进组织架构，也不用办公（考勤、审批、即时通讯）。
 * 与 staff.ts 的 isSpecialRole 同一份名单（设计师 OA-14 安全审查 8a64f95 补上）
 */
export const NOT_EMPLOYEE_ROLES = ['tablet', 'other_store', 'designer', 'room_terminal'];

const parentKeyInput = z
  .string()
  .regex(/^[a-z]+$/, '上级部门不正确')
  .nullable();
const deptName = z.string('请填部门名称').trim().min(1, '请填部门名称').max(ORG_DEPT_NAME_MAX, `部门名称最多 ${ORG_DEPT_NAME_MAX} 个字`);
const DeptInput = z.object({
  /** 改名（WCP RD-04）；不给不改 */
  name: deptName.optional(),
  parentKey: parentKeyInput,
  headStaffId: z.number().int().positive().nullable(),
  version: z.number().int().positive(),
});
const DeptCreateInput = z.object({
  /** 操作编号（Codex 审查 4acb976 的 P1）：页面先存在本机再发，没收到结果时查回、原样重提或确认作废 */
  clientKey: z.uuid('缺少操作编号，请刷新页面后重试'),
  name: deptName,
  /** 不选 = 建成顶级部门 */
  parentKey: parentKeyInput.default(null),
  headStaffId: z.number().int().positive().nullable().default(null),
});
const DeptDeleteInput = z.object({ version: z.number().int().positive() });
/**
 * 调整层级（店主 2026-12-07「需要支持在 WCP 模块进行手动分组更改，需要支持整组移动排布」）：页面上拖动、上移下移、升降级、移到别的部门下面，
 * 一次保存整棵树——全部部门按先序（父部门后面紧跟它的子部门）排成一列、各写上级；整组移动就是只改那一个部门的上级，下面的跟着走。
 * versions 是页面打开时每个部门的版本：有变动的部门要对得上（别人先改过就拒绝）。带操作编号（业务类型 oa_org_layout，迁移 920）：
 * 同一编号原样重提返回结果、不再改；确认作废过的编号晚到也不生效
 */
const LayoutInput = z.object({
  /** 操作编号（Codex 审查 #295 P1）：页面先存在本机再发，没收到结果时查回、原样重提或确认作废 */
  clientKey: z.uuid('缺少操作编号，请刷新页面后重试'),
  items: z
    .array(z.object({ key: z.string().regex(/^[a-z]+$/, '部门不正确'), parentKey: parentKeyInput }))
    .min(1, '没有部门')
    .max(500, '部门太多'),
  versions: z.record(z.string(), z.number().int().positive()),
});
const StaffSearchQuery = z.object({ q: z.string().trim().max(40, '搜索词最多 40 个字').default('') });
/** 岗位体系里的 15 个部门：下设岗位，员工按岗位归属，不能删；公司必须在最上面，其余要有上级（与以前一样） */
const BUILTIN = new Set<string>(ORG_DEPARTMENTS.map((d) => d.key));
const ProfileInput = z.object({
  empNo: z.string().trim().regex(EMP_NO_PATTERN, '工号为 1–20 位字母、数字、- 或 _').nullable(),
  phone: z.string().trim().regex(PHONE_PATTERN, '手机号为 11 位数字').nullable(),
  hireDate: dateSchema('入职日期').nullable(),
  /** 8.3.64 职位与职级：不带 = 不改 */
  jobTitleId: z.number().int().positive().nullable().optional(),
  grade: z.string().trim().max(20, '职级最多 20 个字').nullable().optional(),
  version: z.number().int().nonnegative(),
});
const LeaveInput = z.object({ leaveDate: dateSchema('离职日期'), version: z.number().int().nonnegative() });
const RehireInput = z.object({ version: z.number().int().nonnegative() });
const keyParam = z.object({ key: z.string().regex(/^[a-z]+$/, '部门不正确') });

/**
 * 门店范围（Codex 安全审查 19dacb2，与 PUT /api/staff/:id 的负责人范围同一个规则）：总裁（staff.manage）看、改全店；
 * 只有 hr.org 的（人力行政部负责人）只看、只改挂的门店都在自己能进的门店里的员工（没挂门店的按本店算），
 * 也不能给总裁办离职、复职、改档案。部门的上下级与主管是全公司的，照旧能改，但指定的主管也要在自己的范围里。
 */
export type OrgScope = { all: true } | { all: false; stores: number[] };

export async function orgScope(db: Db, actor: Actor): Promise<OrgScope> {
  // 全店：总裁、技术支持部（最高权限）；人事有「管理员工账号」（8.2.44）照旧只管自己门店的（多门店隔离，Codex 安全审查 19dacb2）
  if (can(actor, 'staff.manage') && isTopAccount(actor.role, actor.position)) return { all: true };
  return { all: false, stores: (await allowedStores(db, actor)).map((x) => Number(x.id)) };
}

/** 员工在不在范围里的条件；s 是 staff 表 */
export function storeCond(db: Db, scope: OrgScope) {
  if (scope.all) return db`true`;
  return db`(NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND NOT (x.store_id = ANY(${scope.stores}::bigint[])))
    AND (EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) OR ${DEFAULT_STORE_ID}::bigint = ANY(${scope.stores}::bigint[])))`;
}

/**
 * 锁住员工行之后另起一句核对门店范围（Codex 审查 f036fc2）：调店（PUT /api/staff/:id/stores）先锁员工行再改 staff_stores，
 * 写在加锁那一句里的子查询用的是等锁之前的快照，等到锁以后照旧按调店前的门店放行；分开写，读到的是调店提交后的
 */
async function inStoreScope(tx: Tx, staffId: number, scope: OrgScope): Promise<boolean> {
  if (scope.all) return true;
  const [row] = await tx<{ ok: boolean }[]>`SELECT ${storeCond(tx, scope)} AS ok FROM staff s WHERE s.id = ${staffId}`;
  return row?.ok === true;
}

interface EmployeeRow {
  staffId: number;
  username: string;
  name: string;
  position: PositionKey | null;
  active: boolean;
  createdAt: Date;
  empNo: string | null;
  phone: string | null;
  hireDate: string | null;
  leaveDate: string | null;
  status: EmploymentStatus | null;
  version: number | null;
  jobTitleId: number | null;
  jobTitleName: string | null;
  grade: string | null;
  inScope: boolean;
}

async function employeeRows(db: Db, scope: OrgScope): Promise<EmployeeRow[]> {
  return db<EmployeeRow[]>`
    SELECT s.id AS staff_id, s.username, s.display_name AS name, s.position, s.active, s.created_at,
           p.emp_no, p.phone, p.hire_date::text AS hire_date, p.leave_date::text AS leave_date, p.status, p.version,
           p.job_title_id, j.name AS job_title_name, p.grade,
           ${storeCond(db, scope)} AS in_scope
    FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id LEFT JOIN oa_job_titles j ON j.id = p.job_title_id
    WHERE NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES})
    ORDER BY s.id`;
}

const toProfile = (r: EmployeeRow): EmployeeProfile => ({
  staffId: r.staffId,
  username: r.username,
  name: r.name,
  position: r.position,
  department: departmentOfPosition(r.position),
  active: r.active,
  empNo: r.empNo,
  phone: r.phone,
  hireDate: r.hireDate,
  leaveDate: r.leaveDate,
  status: r.status ?? 'active',
  version: r.version ?? 0,
  jobTitleId: r.jobTitleId === null ? null : Number(r.jobTitleId),
  jobTitleName: r.jobTitleName,
  grade: r.grade,
});

/** 在职：账号启用、档案不是离职 */
const isOnDuty = (e: EmployeeProfile) => e.active && e.status === 'active';

/** 部门实际的主管（OA3）：指定的在职就用指定的；否则本部门在职负责人里最早建的；总经办取总经办岗位，公司取总裁 */
export function effectiveHead(dept: { key: string; headStaffId: number | null }, employees: readonly EmployeeProfile[]): OrgDepartmentNode['head'] {
  const onDuty = employees.filter(isOnDuty);
  if (dept.headStaffId) {
    const e = onDuty.find((x) => x.staffId === dept.headStaffId);
    if (e) return { id: e.staffId, name: e.name, empNo: e.empNo, designated: true };
  }
  const leadKey = dept.key === 'company' ? 'president' : dept.key === 'gmo' ? 'gmo' : `${dept.key}.lead`;
  const lead = onDuty.filter((e) => e.position === leadKey).sort((a, b) => a.staffId - b.staffId)[0];
  return lead ? { id: lead.staffId, name: lead.name, empNo: lead.empNo, designated: false } : null;
}

/** 整份组织架构；主管与人数按全店算，员工名单只给范围里的（看不到别的门店员工的手机号等） */
export async function loadOrg(db: Db, scope: OrgScope = { all: true }): Promise<OrgOverview> {
  const rows = await employeeRows(db, scope);
  const employees = rows.map(toProfile);
  const visible = new Set(rows.filter((r) => r.inScope).map((r) => r.staffId));
  const depts = await db<{ key: string; name: string; parentKey: string | null; headStaffId: number | null; version: number }[]>`
    SELECT key, name, parent_key, head_staff_id, version FROM org_departments ORDER BY sort, key`;
  // 岗位名里的自建部门名（只用来显示，lib/org-names.ts）：组织架构每次读写以后都是最新的
  setCustomDepartmentNames(depts);
  const departments = depts.map((d) => ({
    ...d,
    head: effectiveHead(d, employees),
    builtin: BUILTIN.has(d.key),
    memberCount: employees.filter((e) => isOnDuty(e) && e.department === d.key).length,
  }));
  return { departments, employees: employees.filter((e) => visible.has(e.staffId)) };
}

/** 锁住在职店主行（与 PUT /api/staff/:id 同一个顺序），保证办理离职后至少还有一位在职总裁 */
async function lockOwners(tx: Tx) {
  await tx`SELECT id FROM staff WHERE role = 'owner' FOR NO KEY UPDATE`;
}

async function lockEmployee(tx: Tx, id: number, scope: OrgScope) {
  const [row] = await tx<{ id: number; system: boolean; role: string; position: string | null }[]>`SELECT id, system, role, position FROM staff WHERE id = ${id} FOR NO KEY UPDATE`;
  if (!row || row.system || NOT_EMPLOYEE_ROLES.includes(row.role) || !(await inStoreScope(tx, id, scope))) throw notFound('员工不存在');
  if (!scope.all && isTopAccount(row.role, row.position)) throw forbidden('总裁、技术支持部的档案、离职与复职只有总裁能办');
  const [profile] = await tx<{ version: number; status: EmploymentStatus; hireDate: string | null }[]>`
    SELECT version, status, hire_date::text AS hire_date FROM staff_profiles WHERE staff_id = ${id} FOR UPDATE`;
  return profile ?? null;
}

function assertVersion(profile: { version: number } | null, version: number) {
  if ((profile?.version ?? 0) !== version) throw conflict('VERSION_CONFLICT', '这份档案刚被别人改过，请刷新后再改');
}

function translateUnique(error: unknown): never {
  if (isUniqueViolation(error, 'staff_profiles_emp_no_key')) throw conflict('EMP_NO_EXISTS', '这个工号已经有人用了');
  if (isUniqueViolation(error, 'staff_profiles_phone_key')) throw conflict('PHONE_EXISTS', '这个手机号已经是另一位在职员工的');
  if (isUniqueViolation(error, 'staff_username_key')) throw conflict('PHONE_EXISTS', '这个手机号已经是另一个账号的登录账号');
  throw error;
}

type DeptRow = { key: string; name: string; parentKey: string | null; headStaffId: number | null; version: number };

/** 按 key 锁住全部部门（LOCKING「组织架构与员工档案」：改上级与主管、新建、删除、离职清主管都是这个顺序） */
async function lockDepartments(tx: Tx): Promise<DeptRow[]> {
  return tx<DeptRow[]>`SELECT key, name, parent_key, head_staff_id, version FROM org_departments ORDER BY key FOR UPDATE`;
}

/**
 * 要指定的主管：先锁住这位员工与他的档案（与办理离职互斥：离职先锁员工再清部门主管），在职、在门店范围里才行；
 * 锁顺序（LOCKING 第 9 节）员工 → 员工档案 → 部门，所以在锁部门之前调
 */
async function lockHead(tx: Tx, headStaffId: number | null, scope: OrgScope) {
  if (!headStaffId) return;
  const [head] = await tx<{ id: number }[]>`SELECT id FROM staff WHERE id = ${headStaffId} AND active AND NOT system FOR SHARE`;
  if (head && !(await inStoreScope(tx, head.id, scope))) throw unprocessable('HEAD_INVALID', '主管要选一位在职员工');
  const [profile] = head ? await tx<{ status: EmploymentStatus }[]>`SELECT status FROM staff_profiles WHERE staff_id = ${head.id} FOR SHARE` : [];
  if (!head || profile?.status === 'left') throw unprocessable('HEAD_INVALID', '主管要选一位在职员工');
}

/** 上级部门：岗位体系的部门照旧（公司在最上面、其余要有上级）；新建的部门可以是顶级；不能选自己或自己下面的部门（防成环） */
function checkParent(rows: readonly DeptRow[], key: string, parentKey: string | null) {
  if (key === 'company' ? parentKey !== null : BUILTIN.has(key) && !parentKey) throw unprocessable('PARENT_INVALID', '公司在最上面，其余部门都要选上级部门');
  if (parentKey && !rows.some((r) => r.key === parentKey)) throw unprocessable('PARENT_INVALID', '上级部门不存在');
  if (wouldCycle(new Map(rows.map((r) => [r.key, r.parentKey])), key, parentKey)) throw unprocessable('PARENT_CYCLE', '上级部门不能选自己或自己下面的部门');
}

/**
 * 部门不重名（去掉首尾空白、不分大小写）。在锁住全部部门之后另起一句查：两个人同时新建同名部门时，
 * 后一个等到锁以后这一句读得到前一个刚提交的那一行（写在加锁那一句里读的是等锁之前的快照）
 */
async function assertNameFree(tx: Tx, name: string, exceptKey: string | null) {
  const [dup] = await tx<{ key: string }[]>`
    SELECT key FROM org_departments WHERE lower(btrim(name)) = lower(btrim(${name})) AND key IS DISTINCT FROM ${exceptKey} LIMIT 1`;
  if (dup) throw conflict('DEPT_NAME_EXISTS', `已经有叫「${name}」的部门了，换个名字`);
}

/**
 * 自建部门的两个岗位（8.2.41）：岗位名 = 部门名 + 负责人 / 员工，建议权限按 CUSTOM_DEFAULTS（之后在「分部门岗位职权配置」里改）。
 * 与新建部门在同一个事务里（部门已经按 key 锁住）
 */
async function createCustomPositions(tx: Tx, deptKey: string, name: string) {
  for (const [level, sort, rank] of [
    ['lead', 1, 'senior'],
    ['staff', 2, 'admin'],
  ] as const) {
    const key = `${deptKey}.${level}`;
    await tx`
      INSERT INTO position_catalog (key, department, title, level, sort, all_permissions)
      VALUES (${key}, ${deptKey}, ${customPositionTitle(name, level)}, ${rank}, ${sort}, false)`;
    await tx`INSERT INTO position_suggestions (position_key, permission) SELECT ${key}, unnest(${[...CUSTOM_DEFAULTS[level]]}::text[])`;
  }
}

async function renameCustomPositions(tx: Tx, deptKey: string, name: string) {
  for (const level of ['lead', 'staff'] as const) {
    await tx`UPDATE position_catalog SET title = ${customPositionTitle(name, level)} WHERE key = ${`${deptKey}.${level}`}`;
  }
}

export function registerOaOrgRoutes(app: FastifyInstance, { sql }: Deps) {
  const canManage = canManageOrg(sql);
  app.get('/api/oa/org', { preHandler: canManage }, async (req) => loadOrg(sql, await orgScope(sql, req.actor)));

  app.put('/api/oa/org/departments/:key', { preHandler: canManage }, async (req) => {
    const { key } = parse(keyParam, req.params);
    const input = parse(DeptInput, req.body);
    const scope = await orgScope(sql, req.actor);
    await sql.begin(async (tx) => {
      await lockHead(tx, input.headStaffId, scope);
      const rows = await lockDepartments(tx);
      const before = rows.find((r) => r.key === key);
      if (!before) throw notFound('部门不存在');
      if (before.version !== input.version) throw conflict('VERSION_CONFLICT', '这个部门刚被别人改过，请刷新后再改');
      checkParent(rows, key, input.parentKey);
      const name = input.name ?? before.name;
      if (name !== before.name) await assertNameFree(tx, name, key);
      await tx`UPDATE org_departments SET name = ${name}, parent_key = ${input.parentKey}, head_staff_id = ${input.headStaffId}, version = version + 1 WHERE key = ${key}`;
      // 自建部门改名：两个岗位的名字跟着改（写在代码里的部门的岗位名照旧按代码里的）
      if (name !== before.name && isCustomDepartment(key)) await renameCustomPositions(tx, key, name);
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'org_department_updated',
        targetType: 'org_department',
        detail: { key, before, after: { name, parentKey: input.parentKey, headStaffId: input.headStaffId } },
        ip: req.ip,
      });
    });
    return loadOrg(sql, scope);
  });

  // 调整层级（店主 2026-12-07）：整棵树一次保存；锁顺序与改上级一样（按 key 锁全部部门）
  app.put('/api/oa/org/layout', { preHandler: canManage }, async (req) => {
    const input = parse(LayoutInput, req.body);
    const scope = await orgScope(sql, req.actor);
    const requestHash = hashRequest({ op: 'oa_org_layout', items: input.items, versions: input.versions });
    await sql.begin(async (tx) => {
      // 同一个编号排队：原样重提返回现在的组织架构、不再改；内容不同拒绝；确认作废过的拒绝（晚到的原请求不生效）
      await lockOpKey(tx, input.clientKey);
      const [done] = await tx<{ opType: string; requestHash: string }[]>`SELECT op_type, request_hash FROM idempotency_keys WHERE key = ${input.clientKey}`;
      if (done) {
        if (done.opType !== 'oa_org_layout' || done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一次操作，请刷新页面后重新调整');
        return;
      }
      await assertNotFenced(tx, input.clientKey, 'oa_org_layout', erpOpAbandoned);
      const rows = await lockDepartments(tx);
      const sorts = new Map((await tx<{ key: string; sort: number }[]>`SELECT key, sort FROM org_departments`).map((r) => [r.key, Number(r.sort)]));
      const keys = input.items.map((i) => i.key);
      if (new Set(keys).size !== keys.length || keys.length !== rows.length || rows.some((r) => !keys.includes(r.key))) {
        throw conflict('LAYOUT_STALE', '部门刚有人新建或删除过，请刷新后再调整');
      }
      const finalParents = new Map(input.items.map((i) => [i.key, i.parentKey]));
      for (const item of input.items) {
        // 公司在最上面、岗位体系的部门要有上级、上级要存在、不能成环——按调整以后的整棵树核对
        checkParent(
          rows.map((r) => ({ ...r, parentKey: finalParents.get(r.key) ?? null })),
          item.key,
          item.parentKey,
        );
      }
      const before = new Map(rows.map((r) => [r.key, r]));
      const changed = input.items.map((item, i) => ({ ...item, sort: i + 1, row: before.get(item.key)! })).filter((x) => x.row.parentKey !== x.parentKey || sorts.get(x.key) !== x.sort);
      if (changed.some((x) => input.versions[x.key] !== x.row.version)) {
        throw conflict('VERSION_CONFLICT', '有部门刚被别人改过，请刷新后再调整');
      }
      for (const x of [...changed].sort((a, b) => (a.key < b.key ? -1 : 1))) {
        await tx`UPDATE org_departments SET parent_key = ${x.parentKey}, sort = ${x.sort}, version = version + 1 WHERE key = ${x.key}`;
      }
      const moved = changed.filter((x) => x.row.parentKey !== x.parentKey);
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'oa_org_layout', ${requestHash}, ${changed.length}, ${req.actor.id})`;
      if (changed.length) {
        const name = (k: string | null) => (k ? (before.get(k)?.name ?? k) : '最上层');
        await writeAudit(tx, {
          staffId: req.actor.id,
          action: 'org_department_updated',
          targetType: 'org_department',
          detail: {
            summary: `调整组织架构层级：${moved.length ? moved.map((x) => `「${x.row.name}」从「${name(x.row.parentKey)}」移到「${name(x.parentKey)}」`).join('；') : '只调了顺序'}`,
            kind: 'layout',
            moves: moved.map((x) => ({ key: x.key, from: x.row.parentKey, to: x.parentKey })),
            reordered: changed.length,
          },
          ip: req.ip,
        });
      }
    });
    return loadOrg(sql, scope);
  });

  // 新建部门（WCP RD-04）：名称必填、不重名；上级可不选（建成顶级）；可以顺手指定主管。8.2.41 起同时建「负责人」「员工」两个岗位。
  // 带操作编号（Codex 审查 4acb976 的 P1，与 OA-02 批量开通同一套「结果待确认」）：先取编号的咨询锁（与「确认作废」串行），
  // 同一编号同样内容重提返回原来建的那一个（部门后来删了也不再建）；内容不同拒绝；确认作废过的拒绝。编号记在 idempotency_keys，ref_id 是新部门的 id
  app.post('/api/oa/org/departments', { preHandler: canManage }, async (req, reply) => {
    const input = parse(DeptCreateInput, req.body);
    const scope = await orgScope(sql, req.actor);
    const requestHash = hashRequest({ op: 'oa_org_dept_create', name: input.name, parentKey: input.parentKey, headStaffId: input.headStaffId });
    let key: string | null = '';
    let id = 0;
    let replayed = false;
    await sql.begin(async (tx) => {
      await lockOpKey(tx, input.clientKey);
      const [done] = await tx<{ opType: string; requestHash: string; refId: number }[]>`
        SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${input.clientKey}`;
      if (done) {
        if (done.opType !== 'oa_org_dept_create' || done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一次操作，请刷新页面后重新填写');
        const [d] = await tx<{ key: string }[]>`SELECT key FROM org_departments WHERE id = ${done.refId}`;
        key = d?.key ?? null;
        id = Number(done.refId);
        replayed = true;
        return;
      }
      await assertNotFenced(tx, input.clientKey, 'oa_org_dept_create', erpOpAbandoned);
      await lockHead(tx, input.headStaffId, scope);
      const rows = await lockDepartments(tx);
      if (input.parentKey && !rows.some((r) => r.key === input.parentKey)) throw unprocessable('PARENT_INVALID', '上级部门不存在');
      await assertNameFree(tx, input.name, null);
      // 键：「x」打头的 10 个小写字母（与 15 个部门的键不会撞；万一撞了主键约束兜底，请重试）
      const newKey = `x${Array.from({ length: 9 }, () => String.fromCharCode(97 + randomInt(26))).join('')}`;
      key = newKey;
      const [next] = await tx<{ sort: number }[]>`SELECT coalesce(max(sort), 0) + 1 AS sort FROM org_departments`;
      const [created] = await tx<{ id: number }[]>`
        INSERT INTO org_departments (key, name, sort, parent_key, head_staff_id) VALUES (${newKey}, ${input.name}, ${next!.sort}, ${input.parentKey}, ${input.headStaffId})
        RETURNING id`;
      await createCustomPositions(tx, newKey, input.name);
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'org_department_created',
        targetType: 'org_department',
        detail: { key: newKey, name: input.name, parentKey: input.parentKey, headStaffId: input.headStaffId },
        ip: req.ip,
      });
      id = Number(created!.id);
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'oa_org_dept_create', ${requestHash}, ${id}, ${req.actor.id})`;
    });
    reply.code(201);
    // id：新部门的数字编号（结果待确认的「按原内容重新提交」拿它认结果）；key：部门键（部门后来删了为空）
    return { id, key, replayed, org: await loadOrg(sql, scope) };
  });

  // 删除部门（WCP RD-04，Q1）：有子部门、有账号用它的岗位（8.2.41 起含停用的）、写在代码里的部门、岗位权限改过（有变更记录）、
  // 被部门群 / 培训 / 学堂引用的都不能删，写明原因。自建部门的两个岗位与建议权限跟着删
  app.post('/api/oa/org/departments/:key/delete', { preHandler: canManage }, async (req) => {
    const { key } = parse(keyParam, req.params);
    const input = parse(DeptDeleteInput, req.body);
    const scope = await orgScope(sql, req.actor);
    try {
      await sql.begin(async (tx) => {
        const rows = await lockDepartments(tx);
        const before = rows.find((r) => r.key === key);
        if (!before) throw notFound('部门不存在');
        if (before.version !== input.version) throw conflict('VERSION_CONFLICT', '这个部门刚被别人改过，请刷新后再改');
        const kids = rows.filter((r) => r.parentKey === key);
        if (kids.length) throw conflict('DEPT_HAS_CHILDREN', `「${before.name}」下面还有 ${kids.length} 个子部门（${kids.map((k) => k.name).join('、')}），先把它们移到别的部门下面再删`);
        if (BUILTIN.has(key) || !isCustomDepartment(key)) throw conflict('DEPT_HAS_POSITIONS', `「${before.name}」是岗位体系里的部门，不能删；不用了可以改名或换上级`);
        // 先锁住这个部门的岗位（建账号、改岗位时对岗位加共享锁，LOCKING「组织架构与员工档案」），再数用它的账号：
        // 不然数完以后、删岗位以前别人刚好给这个岗位建了账号，账号就挂在一个已经没有的岗位上
        await tx`SELECT key FROM position_catalog WHERE department = ${key} ORDER BY key FOR UPDATE`;
        const [members] = await tx<{ n: number; onDuty: number }[]>`
          SELECT count(*)::int AS n,
                 count(*) FILTER (WHERE s.active AND coalesce(p.status, 'active') = 'active')::int AS on_duty
          FROM staff s JOIN position_catalog pc ON pc.key = s.position
          LEFT JOIN staff_profiles p ON p.staff_id = s.id
          WHERE pc.department = ${key} AND NOT s.system`;
        if (members!.onDuty > 0) throw conflict('DEPT_HAS_MEMBERS', `「${before.name}」还有 ${members!.onDuty} 位在职员工，先把他们转到别的部门（在「员工账号」里改岗位）再删`);
        if (members!.n > 0) throw conflict('DEPT_HAS_MEMBERS', `「${before.name}」的岗位还挂着 ${members!.n} 个停用或离职的账号，先在「员工账号」里把他们改到别的岗位再删；不用了也可以改名或换上级`);
        await tx`DELETE FROM position_suggestions WHERE position_key IN (SELECT key FROM position_catalog WHERE department = ${key})`;
        await tx`DELETE FROM position_catalog WHERE department = ${key}`;
        await tx`DELETE FROM org_departments WHERE key = ${key}`;
        await writeAudit(tx, { staffId: req.actor.id, action: 'org_department_deleted', targetType: 'org_department', detail: { key, before }, ip: req.ip });
      });
    } catch (error) {
      if (isForeignKeyViolation(error, 'position_config_log_position_key_fkey')) {
        throw conflict('DEPT_IN_USE', '这个部门的岗位权限改过（「分部门岗位职权配置」里有变更记录），不能删；不用了可以改名或换上级');
      }
      if (isForeignKeyViolation(error)) throw conflict('DEPT_IN_USE', '这个部门还被部门群、培训或学堂的内容引用着，不能删；不用了可以改名或换上级');
      throw error;
    }
    return loadOrg(sql, scope);
  });

  // 选主管（WCP RD-04）：全公司在职员工按姓名、工号、账号模糊搜（Q2 不限本部门），每次最多 20 个；
  // 只有 hr.org 的（人力行政部负责人）只搜得到自己门店范围里的人（与保存时的核对一致）
  app.get('/api/oa/org/staff-search', { preHandler: canManage }, async (req): Promise<OrgStaffHit[]> => {
    const { q } = parse(StaffSearchQuery, req.query ?? {});
    const scope = await orgScope(sql, req.actor);
    const like = likeContains(q);
    return sql<OrgStaffHit[]>`
      SELECT s.id AS staff_id, s.display_name AS name, s.username, p.emp_no, d.name AS department_name, pc.title AS position_title
      FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
        LEFT JOIN position_catalog pc ON pc.key = s.position LEFT JOIN org_departments d ON d.key = pc.department
      WHERE s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND coalesce(p.status, 'active') = 'active'
        AND ${storeCond(sql, scope)}
        AND (${q === ''} OR s.display_name ILIKE ${like} OR s.username ILIKE ${like} OR coalesce(p.emp_no, '') ILIKE ${like})
      ORDER BY (p.emp_no ILIKE ${q}) DESC NULLS LAST, s.display_name, s.id
      LIMIT 20`;
  });

  app.put('/api/oa/employees/:id/profile', { preHandler: canManage }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(ProfileInput, req.body);
    const scope = await orgScope(sql, req.actor);
    try {
      await sql.begin(async (tx) => {
        const profile = await lockEmployee(tx, id, scope);
        assertVersion(profile, input.version);
        // 手机号就是登录账号的（8.2.41）：登录账号跟着改成新手机号；别的账号的登录账号已经是这个号的拒绝
        await applyLoginPhone(tx, id, input.phone);
        if (input.jobTitleId) {
          const [j] = await tx`SELECT 1 FROM oa_job_titles WHERE id = ${input.jobTitleId} AND active FOR SHARE`;
          if (!j) throw unprocessable('JOB_TITLE_INVALID', '职位不存在或已停用');
        }
        const grade = input.grade === undefined ? undefined : input.grade || null;
        await tx`
          INSERT INTO staff_profiles (staff_id, emp_no, phone, hire_date, updated_by, job_title_id, grade)
          VALUES (${id}, ${input.empNo}, ${input.phone}, ${input.hireDate}, ${req.actor.id}, ${input.jobTitleId ?? null}, ${grade ?? null})
          ON CONFLICT (staff_id) DO UPDATE SET emp_no = EXCLUDED.emp_no, phone = EXCLUDED.phone, hire_date = EXCLUDED.hire_date,
            job_title_id = ${input.jobTitleId === undefined ? tx`staff_profiles.job_title_id` : tx`EXCLUDED.job_title_id`},
            grade = ${grade === undefined ? tx`staff_profiles.grade` : tx`EXCLUDED.grade`},
            version = staff_profiles.version + 1, updated_at = now(), updated_by = EXCLUDED.updated_by`;
        await writeAudit(tx, {
          staffId: req.actor.id,
          action: 'employee_profile_updated',
          targetType: 'staff',
          targetId: id,
          // 审计按经办人的当前门店归档、看审计的不再核对员工范围（Codex 审查 7d52b44）：手机号只记打码的，不把别的门店员工的号码带进审计
          detail: { empNo: input.empNo, phone: input.phone === null ? null : maskPhone(input.phone), hireDate: input.hireDate, jobTitleId: input.jobTitleId, grade },
          ip: req.ip,
        });
      });
    } catch (error) {
      translateUnique(error);
    }
    return loadOrg(sql, scope);
  });

  app.post('/api/oa/employees/:id/leave', { preHandler: canManage }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(LeaveInput, req.body);
    const scope = await orgScope(sql, req.actor);
    if (id === req.actor.id) throw unprocessable('SELF_LEAVE', '不能给自己办理离职');
    await sql.begin(async (tx) => {
      await lockOwners(tx);
      const profile = await lockEmployee(tx, id, scope);
      assertVersion(profile, input.version);
      if (profile?.status === 'left') throw conflict('ALREADY_LEFT', '这位员工已经办过离职');
      if (profile?.hireDate && input.leaveDate < profile.hireDate) throw unprocessable('LEAVE_BEFORE_HIRE', '离职日期不能早于入职日期');
      await tx`
        INSERT INTO staff_profiles (staff_id, status, leave_date, updated_by) VALUES (${id}, 'left', ${input.leaveDate}, ${req.actor.id})
        ON CONFLICT (staff_id) DO UPDATE SET status = 'left', leave_date = EXCLUDED.leave_date,
          version = staff_profiles.version + 1, updated_at = now(), updated_by = EXCLUDED.updated_by`;
      await tx`UPDATE staff SET active = false, updated_at = now() WHERE id = ${id}`;
      const [owners] = await tx<{ count: number }[]>`SELECT count(*)::int AS count FROM staff WHERE role = 'owner' AND active`;
      if (!owners || owners.count < 1) throw unprocessable('LAST_OWNER', '至少需要保留一位在职总裁');
      // 指定的主管离职：这个部门改回按负责人岗位自动取。先按 key 锁住全部部门（与改部门同一个顺序），
      // 一位员工是好几个部门的指定主管时，批量 UPDATE 自己挑的加锁顺序可能与改部门相反而死锁（Codex 审查 f5465fe）
      await tx`SELECT key FROM org_departments ORDER BY key FOR UPDATE`;
      await tx`UPDATE org_departments SET head_staff_id = NULL, version = version + 1 WHERE head_staff_id = ${id}`;
      await destroyStaffSessions(tx, id);
      await writeAudit(tx, { staffId: req.actor.id, action: 'employee_left', targetType: 'staff', targetId: id, detail: { leaveDate: input.leaveDate }, ip: req.ip });
    });
    return loadOrg(sql, scope);
  });

  app.post('/api/oa/employees/:id/rehire', { preHandler: canManage }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(RehireInput, req.body);
    const scope = await orgScope(sql, req.actor);
    try {
      await sql.begin(async (tx) => {
        await lockOwners(tx);
        const profile = await lockEmployee(tx, id, scope);
        assertVersion(profile, input.version);
        if (!profile || profile.status !== 'left') throw conflict('NOT_LEFT', '这位员工没有办过离职');
        await tx`UPDATE staff_profiles SET status = 'active', leave_date = NULL, version = version + 1, updated_at = now(), updated_by = ${req.actor.id} WHERE staff_id = ${id}`;
        await tx`UPDATE staff SET active = true, updated_at = now() WHERE id = ${id}`;
        await writeAudit(tx, { staffId: req.actor.id, action: 'employee_rehired', targetType: 'staff', targetId: id, ip: req.ip });
      });
    } catch (error) {
      translateUnique(error);
    }
    return loadOrg(sql, scope);
  });
}
