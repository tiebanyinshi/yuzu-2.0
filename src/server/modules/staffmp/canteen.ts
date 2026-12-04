// 吃饭与巡场（员工小程序线 E，docs/STAFF_MP.md 第 5.4 节，SP10）：员工小程序用系统账号登录，柚子饭堂与巡场用饭堂自己的员工名单。
// 这里按 staffmp_canteen_links 找到这位员工的饭堂身份，照调饭堂与巡场原来的函数（规则一样：一人一餐一次、码 30 秒一换、巡场一轮一次）。
//   · 对上：没对上的在小程序里开通一张饭卡（用系统账号的姓名），或人事在后台按手机号对好（admin.ts）；
//     第 4 批饭堂账号停用以后不再认旧饭堂账号密码（/canteen/link 回 410，员工小程序 1.8.2）。饭堂的职责只看 WCP 岗位（dutiesOf）；
//   · 每个请求当场核对：员工食堂开着、门店系统配了饭卡码的密钥、对上的饭卡还启用着；巡场另看「安保巡场」开着、这个人在不在名单里。
// 加锁（docs/LOCKING.md 第 11 节「员工小程序」）：对上、开通先拿这位员工的咨询锁（staffmp_staff:<编号>），一人一个、一卡一人由主键与唯一约束兜底。
// WCP 应用工作台第 3 批（员工小程序 1.8.0，docs/V8242_APP_WORKBENCH.md 第 3 节）：跟柚子说（员工发留言、看回信）、改菜单、柚子信箱（看、标看过、回信），
// 照调饭堂原来的函数（规则、锁、操作编号都在那里）；谁能改菜单、核餐、看信箱见 dutiesOf。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { businessDateOf } from '@shared/business-date';
import type { CanteenMe } from '@shared/canteen';
import { canteenDutiesOf, mealAt } from '@shared/canteen';
import { can } from '@shared/permissions';
import { isPositionKey, positionOf } from '@shared/positions';
import type { StaffMpCanteenCounts, StaffMpCanteenStatus } from '@shared/staffmp';
import type { Db, Sql, Tx } from '../../db';
import { isUniqueViolation } from '../../db';
import type { Actor, Deps } from '../../lib/context';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { AppError, conflict, unauthorized } from '../../lib/errors';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import type { CanteenSessionEmployee } from '../canteen';
import {
  canteenToday,
  dailyCounts,
  createEmployee,
  employeeCodeKey,
  likeDish,
  listFeedback,
  listMenus,
  loadCanteenSettings,
  MAILBOX_PAGE_LIMIT,
  markFeedbackRead,
  mealsThisMonth,
  myFeedback,
  recordCheckin,
  replyFeedback,
  saveMenu,
  searchPeople,
  submitFeedback,
  unreadFeedbackCount,
  voidCheckin,
} from '../canteen';
import { enabledErpModules } from '../erp';
import { patrolAccess, patrolDayPortal, patrolPermsOf, recordPatrolCheckin } from '../patrol';

/** 员工食堂开着、门店系统配了饭卡码的密钥（没配就生成不了码钥匙） */
export async function canteenReady(db: Db, config: Deps['config']): Promise<boolean> {
  if (!config.canteen.codeSecret) return false;
  return (await enabledErpModules(db)).has('canteen');
}

/** 这位员工对上的饭堂身份（饭卡停用了、没对上的为空） */
export async function linkedEmployee(db: Db, staffId: number): Promise<CanteenSessionEmployee | null> {
  const [row] = await db<CanteenSessionEmployee[]>`
    SELECT e.id, e.emp_no, e.name, e.role, e.avatar, e.department_id, e.code_epoch
    FROM staffmp_canteen_links l JOIN canteen_employees e ON e.id = l.employee_id
    WHERE l.staff_id = ${staffId} AND e.active`;
  return row ? { ...row, id: Number(row.id), departmentId: row.departmentId == null ? null : Number(row.departmentId) } : null;
}

type CanteenEntry =
  | 'canteen'
  | 'canteenFeedback'
  | 'canteenMenuEdit'
  | 'canteenScan'
  | 'canteenMailbox'
  | 'patrol'
  | 'patrolLog'
  | 'patrolLocked'
  | 'canteenHub'
  | 'canteenHubLocked'
  | 'patrolHub'
  | 'patrolHubLocked';

/** 员工小程序工作台里的两个部门模块（员工小程序 1.10.0） */
export type StaffMpModule = 'canteen' | 'patrol';
const MODULE_DEPARTMENT: Record<StaffMpModule, string> = { canteen: 'kitchen', patrol: 'security' };
/** 高级权限部门：总裁（公司）、技术支持部、总经办（店主 2026-12-04） */
const SENIOR_DEPARTMENTS: readonly string[] = ['company', 'tech', 'gmo'];
const MODULE_LOCKED: Record<StaffMpModule, string> = {
  canteen: '员工食堂只有出品部能用（总裁、技术支持部、总经办也能打开）',
  patrol: '安保巡场只有保安部能用（总裁、技术支持部、总经办也能打开）',
};

/**
 * 员工食堂、安保巡场两个模块谁能打开（店主 2026-12-04「这两个功能模块，都只有对应的部门能打开，除了高级权限部门」）：
 * 员工食堂只给出品部，安保巡场只给保安部，总裁、技术支持部、总经办两个都能打开。按岗位所在的部门认，岗位权限里另外给了别的部门的
 * 不算（人力行政部负责人默认有「安保巡场：看巡场清单」，后台网页照旧能看，小程序里打不开）。模块里的每一样照旧还要各自的权限：
 * 改菜单 canteen.menu、核餐 canteen.checkin、看巡场 patrol.read、扫码巡场 patrol.manage（或保安部）
 */
export function moduleOpen(actor: Pick<Actor, 'role' | 'position'>, module: StaffMpModule): boolean {
  if (!actor.position || !isPositionKey(actor.position)) return actor.role === 'owner';
  const department: string = positionOf(actor.position).department;
  return SENIOR_DEPARTMENTS.includes(department) || department === MODULE_DEPARTMENT[module];
}

/** 柚子饭堂的三样职责：改菜单、核餐（扫饭卡码、手动登记、撤销）、柚子信箱（看、标看过、回信） */
export interface CanteenDutyFlags {
  menu: boolean;
  checkin: boolean;
  mailbox: boolean;
}

/** 饭堂的三项职责权限（8.2.44，迁移 781；岗位权限页「员工工作台」一组） */
const DUTY_PERMISSIONS = ['canteen.menu', 'canteen.checkin', 'canteen.mailbox'] as const;

/**
 * 谁能做饭堂的三样事（WCP 应用工作台第 3 批；店主 2026-11-30「食堂负责人还厨师的职责……全部去除，会由出品部的成员获得」）：
 * 只认 WCP 岗位的 canteen.menu / canteen.checkin / canteen.mailbox（8.2.44 起，岗位默认给出品部、人力行政部；canteenDutiesOf），
 * 饭卡上的饭堂角色（厨师、负责人）不再给职责（第 4 批，员工小程序 1.8.2）。
 * 改菜单、核餐还要有对上的饭卡（菜单、登记按饭卡记谁做的），柚子信箱按 WCP 账号记谁看过、谁回的，不要饭卡。
 */
export function dutiesOf(actor: Actor, e: CanteenSessionEmployee | null): CanteenDutyFlags {
  const d = canteenDutiesOf(DUTY_PERMISSIONS.filter((p) => can(actor, p)));
  // 改菜单、核餐在「员工食堂」模块里：还要模块打得开（出品部与高级权限部门，1.10.0）；柚子信箱在人事，不看模块
  const hub = moduleOpen(actor, 'canteen');
  return { menu: !!e && hub && d.menu, checkin: !!e && hub && d.checkin, mailbox: d.mailbox };
}

/** 巡场能做什么：要「安保巡场」模块打得开（保安部与高级权限部门，1.10.0），再按巡场模块自己的规矩（岗位 + 权限） */
async function patrolOf(db: Db, employeeId: number, actor: Actor): Promise<{ scan: boolean; view: boolean }> {
  if (!moduleOpen(actor, 'patrol')) return { scan: false, view: false };
  return patrolAccess(db, employeeId, patrolPermsOf(actor));
}

/** 「我是谁」里吃饭、巡场的入口（工作台按它显示；每个接口照旧当场核对） */
export async function canteenEntries(db: Db, config: Deps['config'], actor: Actor): Promise<CanteenEntry[]> {
  if (!(await canteenReady(db, config))) return [];
  return canteenEntriesFor(db, config, await linkedEmployee(db, actor.id), actor);
}

/**
 * 按 WCP 账号对上的饭卡给吃饭、巡场的入口。员工食堂没开的一样都没有；没有饭卡的（还没对上）有「饭卡码」（进去开通），
 * 柚子信箱不看饭卡
 */
export async function canteenEntriesFor(db: Db, config: Deps['config'], e: CanteenSessionEmployee | null, actor: Actor): Promise<CanteenEntry[]> {
  if (!(await canteenReady(db, config))) return [];
  const duties = dutiesOf(actor, e);
  // 两个模块的格子人人有（店主 2026-11-30「入口照样显示，点开提示看不了」），打不开的给 *Locked（1.10.0）
  const out: CanteenEntry[] = ['canteen', moduleOpen(actor, 'canteen') ? 'canteenHub' : 'canteenHubLocked'];
  const patrolOn = (await enabledErpModules(db)).has('patrol');
  if (patrolOn) out.push(moduleOpen(actor, 'patrol') ? 'patrolHub' : 'patrolHubLocked');
  if (duties.mailbox) out.push('canteenMailbox');
  if (!e) return out;
  out.push('canteenFeedback');
  if (duties.menu) out.push('canteenMenuEdit');
  if (duties.checkin) out.push('canteenScan');
  if (patrolOn) {
    const a = await patrolOf(db, e.id, actor);
    if (a.scan) out.push('patrol');
    if (a.view) out.push('patrolLog');
    // 1.9.0 以前的版本按它显示锁着的「扫码巡场」（店主 2026-11-30）
    if (!a.scan && !a.view) out.push('patrolLocked');
  }
  return out;
}

const PatrolDayQuery = z.object({ date: z.string().optional() });
const MenusQuery = z.object({ from: z.string().optional(), to: z.string().optional(), drafts: z.enum(['1']).optional() });
const MenuParams = z.object({ date: z.string(), meal: z.string() });
const PeopleQuery = z.object({ q: z.string().optional() });

/**
 * 开通饭卡时用的工号：人事档案的工号（大写、合法），再是 S + 系统账号编号，再是 S + 编号 + -2…-5，取第一个「还没被饭堂名单用掉、
 * 或者那张就是这个人自己在小程序开通的」（建好了、记对上时出错；两次请求同时到、前一次已经对上了）：
 * 饭堂的 createEmployee 对同工号同姓名同部门同角色回原来那张（created: false），link 对同一张不报错，这样重试与并发都落在同一张饭卡上，
 * 不会多开一张（不用锁：同时点几次选出来的都是同一个工号，Codex 审查 #53）；
 * 别人的饭卡（不是这个人开的、对给了别人的、停用的）一概跳过，不会因为姓名一样就对给他。都用掉了就不开，请人事安排
 */
async function empNoFor(db: Db, staffId: number, name: string): Promise<string> {
  const [p] = await db<{ empNo: string | null }[]>`SELECT emp_no FROM staff_profiles WHERE staff_id = ${staffId}`;
  const fromProfile = (p?.empNo ?? '').toUpperCase();
  const candidates = [...(/^[A-Z0-9][A-Z0-9-]{0,15}$/.test(fromProfile) ? [fromProfile] : []), `S${staffId}`, ...[2, 3, 4, 5].map((n) => `S${staffId}-${n}`)];
  for (const empNo of candidates) {
    const [taken] = await db<{ mine: boolean }[]>`
      SELECT (e.created_by = ${staffId} AND e.name = ${name} AND e.role = 'staff' AND e.department_id IS NULL AND e.active
              AND NOT EXISTS (SELECT 1 FROM staffmp_canteen_links l WHERE l.employee_id = e.id AND l.staff_id <> ${staffId})) AS mine
      FROM canteen_employees e WHERE e.emp_no = ${empNo}`;
    if (!taken || taken.mine) return empNo;
  }
  throw conflict('CANTEEN_EMP_NO_TAKEN', '饭堂名单里你的工号都被别的同事用了，开不了：请找食堂负责人或人事给你开饭卡');
}

/** createEmployee 回了原来那张（created: false）时再核对一次是这个人开的（选工号到建饭卡之间别人可能用同一个工号、同一个姓名开了一张） */
async function ownCreated(db: Db, staffId: number, employeeId: number): Promise<boolean> {
  const [row] = await db<{ ok: boolean }[]>`SELECT (created_by = ${staffId} AND active) AS ok FROM canteen_employees WHERE id = ${employeeId}`;
  return !!row?.ok;
}

async function lockStaff(db: Db, staffId: number) {
  await db`SELECT pg_advisory_xact_lock(hashtextextended(${`staffmp_staff:${staffId}`}, 0))`;
}

/** 记下对上（一人一个、一卡一人：撞了约束说清楚）；这个人已经对上的就是这一张时不重记，返回 false */
async function link(sql: Sql, staffId: number, employeeId: number, method: 'password' | 'created' | 'admin', by: number, ip: string, check?: (tx: Tx) => Promise<void>): Promise<boolean> {
  try {
    return await withTx(sql, async (tx) => {
      await lockStaff(tx, staffId);
      // 后台对上：拿到锁以后再核对一次范围（只有 hr.org 的只能动自己门店范围里的员工）
      if (check) await check(tx);
      const [had] = await tx<{ employeeId: number }[]>`SELECT employee_id FROM staffmp_canteen_links WHERE staff_id = ${staffId}`;
      // 同一个人对同一张饭卡再记一次（开通的重试、两次请求同时到）：已经是这样了，不报错、不重复记审计
      if (had && Number(had.employeeId) === employeeId) return false;
      if (had) throw conflict('CANTEEN_ALREADY_LINKED', '你已经对上一张饭卡了');
      await tx`INSERT INTO staffmp_canteen_links (staff_id, employee_id, method, linked_by) VALUES (${staffId}, ${employeeId}, ${method}, ${by})`;
      await writeAudit(tx, { staffId: by, action: 'staffmp_canteen_linked', targetType: 'canteen_employee', targetId: employeeId, detail: { staffId, method }, ip });
      return true;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('CANTEEN_TAKEN', '这张饭卡已经对给别的同事了：如果是你的，请找食堂负责人或人事');
    throw error;
  }
}

export function registerStaffMpCanteenRoutes(app: FastifyInstance, deps: Deps, now: () => number = Date.now) {
  const { sql, config } = deps;
  // 与 WCP 员工端的接口同一个关卡（auth/guard）：没登录 401；首次登录没改密码、老账号没选新岗位的，吃饭与巡场的接口一律不放行
  // （小程序会带去改密码、选岗位，但不能只靠小程序：直接调接口也拿不到码钥匙、交不了巡场）
  const ready = { preHandler: guard() };
  const signedIn = (req: FastifyRequest): Actor => {
    if (!req.hasSession) throw unauthorized('请先登录');
    return req.actor;
  };
  const open = async () => {
    if (!(await canteenReady(sql, config))) throw new AppError(503, 'CANTEEN_CLOSED', '饭堂还没开张：请管理员在「ERP 设置 → 模块开关」里打开「员工食堂」');
  };
  /** 这次请求的饭卡：按 WCP 账号对上的找，没对上的回 CANTEEN_NOT_LINKED（小程序去开通） */
  const mine = async (req: FastifyRequest): Promise<CanteenSessionEmployee> => {
    const actor = signedIn(req);
    await open();
    const e = await linkedEmployee(sql, actor.id);
    if (!e) throw conflict('CANTEEN_NOT_LINKED', '还没对上饭卡：先说一下你以前有没有在柚子饭堂登记过');
    return e;
  };
  /** 安保巡场模块（1.10.0）：保安部与高级权限部门才打得开；里面扫码、看记录照旧按巡场模块自己的规矩 */
  const patrolModule = (req: FastifyRequest) => {
    if (!moduleOpen(signedIn(req), 'patrol')) throw new AppError(403, 'FORBIDDEN', MODULE_LOCKED.patrol);
  };
  /** 核餐：要有饭卡、有核餐的职责 */
  const manager = async (req: FastifyRequest) => {
    const e = await mine(req);
    if (!dutiesOf(signedIn(req), e).checkin) throw new AppError(403, 'FORBIDDEN', moduleOpen(signedIn(req), 'canteen') ? '只有管核餐的同事能扫码登记' : MODULE_LOCKED.canteen);
    return e;
  };
  /** 改菜单：要有饭卡、有改菜单的职责 */
  const menuEditor = async (req: FastifyRequest) => {
    const e = await mine(req);
    if (!dutiesOf(signedIn(req), e).menu) throw new AppError(403, 'FORBIDDEN', moduleOpen(signedIn(req), 'canteen') ? '只有管菜单的同事能改菜单' : MODULE_LOCKED.canteen);
    return e;
  };
  /** 柚子信箱：WCP 账号、有柚子信箱的职责（不看饭卡） */
  const mailboxActor = async (req: FastifyRequest): Promise<Actor> => {
    const actor = signedIn(req);
    await open();
    if (!dutiesOf(actor, null).mailbox) throw new AppError(403, 'FORBIDDEN', '只有管柚子信箱的同事能看');
    return actor;
  };
  const patrolOpen = async () => {
    if (!(await enabledErpModules(sql)).has('patrol')) throw new AppError(503, 'PATROL_CLOSED', '巡场还没开：请管理员在「ERP 设置 → 模块开关」里打开「安保巡场」');
  };

  /** 对上了的饭卡与这一餐打过卡没有 */
  const statusOf = async (staffId: number): Promise<StaffMpCanteenStatus> => statusFor(await linkedEmployee(sql, staffId));
  const statusFor = async (e: CanteenSessionEmployee | null): Promise<StaffMpCanteenStatus> => {
    if (!e) return { open: true, linked: false, employee: null, currentMeal: null };
    const current = mealAt((await loadCanteenSettings(sql)).meals, new Date(now()), config.timezone);
    let currentMeal: StaffMpCanteenStatus['currentMeal'] = null;
    if (current) {
      const [hit] = await sql`SELECT 1 FROM canteen_checkins WHERE employee_id = ${e.id} AND meal_date = ${current.date} AND meal = ${current.meal} AND voided_at IS NULL`;
      currentMeal = { meal: current.meal, date: current.date, checkedIn: !!hit };
    }
    return { open: true, linked: true, employee: { name: e.name, empNo: e.empNo, role: e.role }, currentMeal };
  };

  app.get('/api/staffmp/canteen/status', ready, async (req): Promise<StaffMpCanteenStatus> => {
    const actor = signedIn(req);
    if (!(await canteenReady(sql, config))) return { open: false, linked: false, employee: null, currentMeal: null };
    return statusOf(actor.id);
  });

  // 输旧饭堂账号密码对上：第 4 批饭堂账号停用以后不再认（员工小程序 1.8.2）；老版本小程序还会调，回 410 说清楚怎么办
  app.post('/api/staffmp/canteen/link', ready, async (): Promise<never> => {
    throw new AppError(410, 'CANTEEN_WEB_RETIRED', '饭堂账号已停用：请在小程序里点「开通饭卡」，或请人事在后台对上');
  });

  /** 没登记过：用系统账号的姓名开一个普通员工的饭卡（厨师、负责人、巡场部门只由后台安排） */
  app.post('/api/staffmp/canteen/create', ready, async (req): Promise<StaffMpCanteenStatus> => {
    const actor = signedIn(req);
    await open();
    const name = actor.displayName.slice(0, 16);
    if (await linkedEmployee(sql, actor.id)) throw conflict('CANTEEN_ALREADY_LINKED', '你已经对上一张饭卡了');
    // 饭堂的 createEmployee 自己开事务（主线的函数，员工小程序线不改它），所以建饭卡与记对上分两步：
    // 第二步出错以后再点、两次请求同时到（前一次已经对上了），靠 empNoFor 选回同一个工号、createEmployee 回原来那张、
    // link 对同一张不报错，落在同一张饭卡上
    const { employee, created } = await createEmployee(sql, { empNo: await empNoFor(sql, actor.id, name), name, role: 'staff', departmentId: null }, { actor, ip: req.ip });
    if (!created && !(await ownCreated(sql, actor.id, employee.id))) throw conflict('CANTEEN_EMP_NO_TAKEN', '刚好有同事用了这个工号开饭卡：请再点一次「开通饭卡」');
    await link(sql, actor.id, employee.id, 'created', actor.id, req.ip);
    return statusOf(actor.id);
  });

  /** 饭卡码的钥匙与吃饭的基本信息（与柚子饭堂网页的「我是谁」同一套：码钥匙只在这台手机上用来生成饭卡码） */
  app.get('/api/staffmp/canteen/me', ready, async (req): Promise<CanteenMe> => {
    const e = await mine(req);
    const settings = await loadCanteenSettings(sql);
    const at = new Date(now());
    const today = businessDateOf(at, config.timezone, 0);
    const [d] = await sql<{ department: string }[]>`SELECT coalesce(name, '') AS department FROM departments WHERE id = ${e.departmentId ?? 0}`;
    const apps = (await enabledErpModules(sql)).has('patrol') ? await patrolOf(sql, e.id, signedIn(req)) : { scan: false, view: false };
    return {
      employee: { id: e.id, empNo: e.empNo, name: e.name, department: d?.department ?? '', role: e.role, avatar: e.avatar, username: null, source: 'admin' },
      codeKey: employeeCodeKey(config.canteen.codeSecret!, e.id, e.codeEpoch).toString('base64url'),
      codeEpoch: e.codeEpoch,
      serverTime: at.toISOString(),
      today,
      meals: settings.meals,
      mealsThisMonth: await mealsThisMonth(sql, e.id, today),
      apps: [...(apps.scan ? (['patrol'] as const) : []), ...(apps.view ? (['patrolLog'] as const) : [])],
    };
  });

  // 菜单：drafts=1 连没发布的一起（改菜单的人）
  app.get('/api/staffmp/canteen/menus', ready, async (req) => {
    const q = parse(MenusQuery, req.query ?? {});
    const e = q.drafts ? await menuEditor(req) : await mine(req);
    return listMenus(sql, q.from, q.to, { drafts: !!q.drafts, viewerId: e.id });
  });
  // 改菜单：保存、发布、撤回发布某天某餐（带操作编号与版本号，饭堂原来的 saveMenu）
  app.put('/api/staffmp/canteen/menus/:date/:meal', ready, async (req) => {
    const e = await menuEditor(req);
    const p = parse(MenuParams, req.params);
    return saveMenu(sql, e, p.date, p.meal, req.body, config.timezone);
  });

  // ── 跟柚子说（有饭卡的都能用；每人每天最多 20 条、同一个操作编号重发回原来那条，饭堂原来的函数管） ──
  app.get('/api/staffmp/canteen/feedback', ready, async (req) => myFeedback(sql, (await mine(req)).id));
  app.post('/api/staffmp/canteen/feedback', ready, async (req) => submitFeedback(sql, await mine(req), req.body, config.timezone, now()));

  // ── 柚子信箱（与后台同一份：没看过的在前；回信带操作编号，记在 idempotency_keys 的 canteen_reply） ──
  // 首页提醒用：只要没看过的条数
  app.get('/api/staffmp/canteen/mailbox/unread', ready, async (req): Promise<{ unread: number }> => {
    await mailboxActor(req);
    return { unread: await unreadFeedbackCount(sql) };
  });
  app.get('/api/staffmp/canteen/mailbox', ready, async (req) => {
    await mailboxActor(req);
    return listFeedback(sql, req.query, MAILBOX_PAGE_LIMIT);
  });
  app.post('/api/staffmp/canteen/mailbox/:id/read', ready, async (req) => {
    const actor = await mailboxActor(req);
    return markFeedbackRead(sql, parse(idParam, req.params).id, { actor, ip: req.ip });
  });
  app.post('/api/staffmp/canteen/mailbox/:id/reply', ready, async (req) => {
    const actor = await mailboxActor(req);
    return replyFeedback(sql, parse(idParam, req.params).id, req.body, { actor, ip: req.ip });
  });

  app.put('/api/staffmp/canteen/likes', ready, async (req) => likeDish(sql, await mine(req), req.body));

  // ── 核餐（扫码登记、手动登记、撤销） ──
  app.get('/api/staffmp/canteen/today', ready, async (req) => {
    await manager(req);
    return canteenToday(sql, config, now());
  });
  app.get('/api/staffmp/canteen/people', ready, async (req) => {
    await manager(req);
    return searchPeople(sql, config, parse(PeopleQuery, req.query ?? {}).q, now());
  });
  app.post('/api/staffmp/canteen/checkins', ready, async (req) => recordCheckin({ sql, config }, await manager(req), req.body, now()));
  app.post('/api/staffmp/canteen/checkins/:id/void', ready, async (req) => {
    const e = await manager(req);
    return voidCheckin(sql, parse(idParam, req.params).id, req.body, { employee: e }, config.timezone);
  });

  // ── 巡场（巡场部门的人、后台指定能看记录的人；名单当场核对，由巡场原来的函数管） ──
  app.get('/api/staffmp/canteen/patrol/day', ready, async (req) => {
    const e = await mine(req);
    await patrolOpen();
    patrolModule(req);
    return patrolDayPortal(sql, config, e, patrolPermsOf(signedIn(req)), parse(PatrolDayQuery, req.query ?? {}), now());
  });
  app.post('/api/staffmp/canteen/patrol/checkins', ready, async (req) => {
    const e = await mine(req);
    await patrolOpen();
    patrolModule(req);
    return recordPatrolCheckin({ sql, config }, e, patrolPermsOf(signedIn(req)), req.body, now());
  });

  /** 员工食堂：今天往前 7 天每一餐核过餐的人数（撤销的不算；店主 2026-12-04「能直接看一个星期的」）。不要饭卡，只看模块打不打得开 */
  app.get('/api/staffmp/canteen/counts', ready, async (req): Promise<StaffMpCanteenCounts> => {
    const actor = signedIn(req);
    await open();
    if (!moduleOpen(actor, 'canteen')) throw new AppError(403, 'FORBIDDEN', MODULE_LOCKED.canteen);
    const t = await canteenToday(sql, config, now());
    const from = new Date(`${t.today}T00:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 6);
    const days = await dailyCounts(sql, from.toISOString().slice(0, 10), t.today);
    return { today: t.today, meals: t.meals.map((m) => m.meal), days: days.reverse() };
  });
}

/** 后台解开（员工换岗、对错了）：删对上的那一行；饭堂名单与记录不动 */
export async function unlinkCanteen(sql: Sql, staffId: number, by: number, ip: string, check?: (tx: Tx) => Promise<void>): Promise<boolean> {
  return withTx(sql, async (tx) => {
    await lockStaff(tx, staffId);
    if (check) await check(tx);
    const [row] = await tx<{ employeeId: number }[]>`DELETE FROM staffmp_canteen_links WHERE staff_id = ${staffId} RETURNING employee_id`;
    if (!row) return false;
    // 解开（多半是对错了人）：这张饭卡的码钥匙作废（code_epoch 加一，与饭堂停用、改密码同一个做法），
    // 对错的那台手机上存着的码钥匙离线也亮不出能用的码；饭卡本人的手机、网页联网时自动换新钥匙
    await tx`UPDATE canteen_employees SET code_epoch = code_epoch + 1, updated_at = now() WHERE id = ${row.employeeId}`;
    await writeAudit(tx, { staffId: by, action: 'staffmp_canteen_unlinked', targetType: 'canteen_employee', targetId: row.employeeId, detail: { staffId }, ip });
    return true;
  });
}

/** 后台预先对好（按手机号核对过的一批）：已经对上的、饭卡已经对给别人的跳过 */
export async function linkCanteenByAdmin(
  sql: Sql,
  pairs: readonly { staffId: number; employeeId: number }[],
  by: number,
  ip: string,
  check: (tx: Tx, staffId: number) => Promise<void>,
): Promise<{ linked: number; skipped: number }> {
  let linked = 0;
  let skipped = 0;
  for (const p of pairs) {
    try {
      // 已经对上的就是这一张：算跳过（和原来一样），不算新对上
      if (await link(sql, p.staffId, p.employeeId, 'admin', by, ip, (tx) => check(tx, p.staffId))) linked += 1;
      else skipped += 1;
    } catch (error) {
      if (error instanceof AppError && error.status === 409) skipped += 1;
      else throw error;
    }
  }
  return { linked, skipped };
}
