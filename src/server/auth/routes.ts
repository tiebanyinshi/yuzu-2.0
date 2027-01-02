import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEFAULT_MP_RULES, MP_RULES_KEY, type MpRules } from '@shared/mp';
import { businessDateOf } from '@shared/business-date';
import { DEFAULT_FRONTDESK_RULES, type FrontdeskRules } from '@shared/frontdesk';
import { permissionsOf, VERIFIED_POSITION_PERMISSIONS } from '@shared/permissions';
import { ADMIN_LEVEL_LABELS, positionOf, selfSelectablePositions } from '@shared/positions';
import { loadRoleOverrides, positionFrom, sanitizeAdjust } from './role-permissions';
import type { SessionInfo } from '@shared/types';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps } from '../lib/context';
import { AppError, badRequest, unauthorized, unprocessable } from '../lib/errors';
import { homeDepartmentSql } from '../lib/dept-warehouse';
import { parse } from '../lib/validate';
import { businessDay, loadSettings, loadSettingsWith } from '../modules/settings';
import { sharedRead } from '../lib/shared-read';
import { loadTechnicianRules } from '../modules/technicians';
import { loadDiningRules } from '../modules/dining';
import { loadRoomRules } from '../modules/rooms';
import { emenuEnabled } from '../modules/emenu/core';
import { leaveDesk } from '../modules/frontdesk';
import { enabledErpModules } from '../modules/erp';
import { sessionOnly } from './guard';
import { checkLock, clearFailures, recordFailure } from './lockout';
import { loginForAudit, resolveLogin } from './login-lookup';
import { checkPasswordStrength, hashPassword, verifyPassword } from './password';
import { SESSION_COOKIE, createSession, destroySession, destroyStaffSessions, hashSessionToken, resolveSession, resolveStaffActor, storeIdsOf } from './session';
import { DEFAULT_STORE_ID, runInStore } from '../lib/store-context';
import { allowedStores, switchStore } from '../modules/stores';

// 8.2.41 起登录页写「手机号」（店主 2026-11-30）：字段名照旧叫 username，手机号与原来的账号名都认（login-lookup.ts）
const LoginInput = z.object({
  username: z.string().trim().toLowerCase().min(1, '请输入手机号'),
  password: z.string().min(1, '请输入密码'),
});

const ChangePasswordInput = z.object({
  currentPassword: z.string().min(1, '请输入当前密码'),
  newPassword: z.string(),
});

export async function buildSessionInfo(deps: Deps, actor: Actor): Promise<SessionInfo> {
  // 按这位员工的当前门店算（登录、换店时请求本身还在原来的门店上下文里，8.0.22）
  return runInStore(actor.storeId ?? DEFAULT_STORE_ID, () => sessionInfoInStore(deps, actor));
}

/** 首屏的门店公共数据。每批只合并到达后才开始的读取，身份、权限、能去的门店和负责的部门仍逐人取。 */
async function sessionStoreInfo(sql: Deps['sql']) {
  const { settings, rows } = await loadSettingsWith(sql, ['technician_rules', 'dining_rules', 'room_rules', 'emenu_rules', 'erp_modules', 'frontdesk_rules', MP_RULES_KEY]);
  const mp = rows.row<Partial<MpRules> | null>(MP_RULES_KEY)?.value;
  const [synthetic] = await sql<
    { exists: boolean }[]
  >`SELECT (EXISTS (SELECT 1 FROM members WHERE is_synthetic) OR EXISTS (SELECT 1 FROM materials WHERE is_synthetic) OR EXISTS (SELECT 1 FROM hand_tags WHERE is_synthetic)) AS exists`;
  return {
    settings,
    hasSyntheticData: synthetic?.exists ?? false,
    technicians: (await loadTechnicianRules(rows)).enabled,
    dining: (await loadDiningRules(rows)).enabled,
    unplacedReminder: rows.row<Partial<FrontdeskRules> | null>('frontdesk_rules')?.value?.unplacedReminder ?? DEFAULT_FRONTDESK_RULES.unplacedReminder,
    rooms: (await loadRoomRules(rows)).enabled,
    emenu: await emenuEnabled(rows),
    erpModules: [...(await enabledErpModules(rows))],
    miniProgram: { ...DEFAULT_MP_RULES, ...mp }.enabled,
    customDepartments: await sql<{ key: string; name: string }[]>`SELECT key, name FROM org_departments WHERE key ~ '^x[a-z]{9}$' ORDER BY sort, key`,
  };
}

async function sessionInfoInStore({ sql, config }: Deps, actor: Actor): Promise<SessionInfo> {
  const { settings, ...common } = await sharedRead(sql, 'session:store', () => sessionStoreInfo(sql));
  const stores = await allowedStores(sql, actor);
  const storeId = actor.storeId ?? DEFAULT_STORE_ID;
  const [current] = stores.some((s) => s.id === storeId)
    ? stores.filter((s) => s.id === storeId)
    : await sql<{ id: number; code: string; name: string }[]>`SELECT id, code, name FROM stores WHERE id = ${storeId}`;
  const { storeName, ...rules } = settings;
  return {
    staff: {
      id: actor.id,
      username: actor.username,
      displayName: actor.displayName,
      role: actor.role,
      duties: actor.duties,
      mustChangePassword: actor.mustChangePassword,
      position: actor.position ?? null,
      needsPosition: actor.needsPosition === true,
    },
    permissions: actor.permissions ?? (await permissionsOfStaff(sql, actor, settings.financeHidesMarketingCost)),
    storeName,
    ...(config.netcafe?.storeId === storeId && ['dev', 'demo', 'test'].includes(config.instance) ? { netcafeEnabled: true, ...(config.netcafe.features?.length ? { netcafeDesk: true } : {}) } : {}),
    store: current ?? { id: storeId, code: '', name: storeName },
    stores,
    rules,
    today: businessDateOf(new Date(), config.timezone, settings.businessDayStartHour),
    calendarToday: businessDateOf(new Date(), config.timezone, 0),
    timezone: config.timezone,
    env: config.env,
    version: config.version,
    commit: config.commit,
    instance: config.instance,
    ...common,
    headOf: (await sql<{ id: number }[]>`SELECT id FROM departments WHERE head_id = ${actor.id} ORDER BY sort_order, id`).map((d) => Number(d.id)),
  };
}

/** 登录、选岗以后会话里还没算好权限时：按员工档案（岗位、个人微调）与后台调整算 */
async function permissionsOfStaff(sql: Deps['sql'], actor: Actor, financeExclusion: boolean) {
  // 与会话里算的同一份（岗位建议权限、自选岗位没核实的去掉管账号与权限两项，8.2.45 Codex 审查 #101）：登录、选岗位的回复与之后每次请求一致
  const resolved = await resolveStaffActor(sql, actor.id, null);
  if (resolved?.actor.permissions) return resolved.actor.permissions;
  const [row] = await sql<{ permissionAdjust: unknown; selfChosen: boolean }[]>`
    SELECT permission_adjust, position_chosen_at IS NOT NULL AS self_chosen FROM staff WHERE id = ${actor.id}`;
  return permissionsOf({ role: actor.role, duties: actor.duties, position: actor.position ?? null, adjust: sanitizeAdjust(row?.permissionAdjust) }, await loadRoleOverrides(sql), {
    financeExclusion,
  }).filter((p) => !(row?.selfChosen && VERIFIED_POSITION_PERMISSIONS.includes(p)));
}

const ChoosePositionInput = z.object({ position: z.string().min(1, '请选择岗位') });

export function registerAuthRoutes(app: FastifyInstance, deps: Deps) {
  const { sql, config } = deps;

  const setCookie = (reply: import('fastify').FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      path: '/',
      maxAge: config.sessionTtlHours * 3600 * 4,
    });

  // 登录页使用：门店名称、实例标识与版本；只有开发环境（演示库）且存在演示数据时才提示演示账号
  app.get('/api/public/info', async () => {
    const settings = await loadSettings(sql);
    const [synthetic] = await sql<
      { exists: boolean }[]
    >`SELECT (EXISTS (SELECT 1 FROM members WHERE is_synthetic) OR EXISTS (SELECT 1 FROM materials WHERE is_synthetic) OR EXISTS (SELECT 1 FROM hand_tags WHERE is_synthetic)) AS exists`;
    return {
      storeName: settings.storeName,
      env: config.env,
      version: config.version,
      commit: config.commit,
      instance: config.instance,
      demoHint: config.env === 'development' && (synthetic?.exists ?? false),
    };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const { username: login, password } = parse(LoginInput, req.body);
    // 手机号或原来的账号名（login-lookup.ts）；输错限次按认出来的账号记，用手机号、账号名轮着试也算同一个账号的次数
    const target = await resolveLogin(sql, login);
    const username = target?.username ?? login;
    checkLock(username, req.ip);
    const rows = target ? await sql<{ id: number; passwordHash: string; active: boolean }[]>`SELECT id, password_hash, active FROM staff WHERE id = ${target.id}` : [];
    const staff = rows[0];
    const ok = staff ? await verifyPassword(password, staff.passwordHash) : false;
    if (!staff || !ok || !staff.active) {
      recordFailure(username, req.ip);
      await writeAudit(sql, {
        staffId: staff?.id ?? null,
        action: 'login_failed',
        detail: { username: loginForAudit(login), reason: !staff ? 'unknown_user' : !ok ? 'bad_password' : 'inactive' },
        ip: req.ip,
      });
      if (staff && ok && !staff.active) throw unauthorized('该账号已停用，请联系店主');
      throw unauthorized('手机号或密码不正确');
    }
    // 挂的门店都停用了（8.1.52 后端评估第 7 节）：不再落到本店，直接拒绝，免得看到、写进别家的数据
    const [reach] = await sql<{ storeIds: number[] }[]>`SELECT ${storeIdsOf(sql)} AS store_ids FROM staff st WHERE st.id = ${staff.id}`;
    if (!(reach?.storeIds ?? []).length) {
      await writeAudit(sql, { staffId: staff.id, action: 'login_failed', detail: { username: loginForAudit(login), reason: 'no_store' }, ip: req.ip });
      throw new AppError(403, 'NO_STORE', '这个账号挂的门店都停用了：请让店主在后台「员工」里给它挂一家在营业的门店');
    }
    clearFailures(username, req.ip);
    const token = await createSession(sql, staff.id, config.sessionTtlHours, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    // 回复就用刚建的会话读出来的那一份：页面显示的门店、权限与之后每次请求、写入的是同一家（MD23）
    const actor = await resolveSession(sql, token, config.sessionTtlHours);
    // 核对密码以后账号刚好被停用，或挂的门店刚好都停用了：不算登录成功，再登一次会说明原因
    if (!actor) throw unauthorized();
    await sql`UPDATE staff SET last_login_at = now() WHERE id = ${staff.id}`;
    await writeAudit(sql, { staffId: staff.id, action: 'login', ip: req.ip });
    req.allowSessionCookie?.(token);
    setCookie(reply, token);
    return buildSessionInfo(deps, actor);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await destroySession(sql, token);
    if (req.login) leaveDesk(req.login);
    if (req.hasSession) await writeAudit(sql, { staffId: req.actor.id, action: 'logout', ip: req.ip });
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: sessionOnly }, async (req) => buildSessionInfo(deps, req.actor));
  // 换门店（8.0.22，docs/MULTISTORE_V8022.md 第 2 节）：只能换到自己能进的、启用的门店；页面换完整个重新取数
  app.post('/api/auth/store', { preHandler: sessionOnly }, async (req) => {
    const { storeId } = parse(z.object({ storeId: z.number().int().positive() }), req.body);
    const token = req.cookies[SESSION_COOKIE];
    if (!token) throw unauthorized();
    await switchStore(sql, req.actor, hashSessionToken(token), storeId);
    await writeAudit(sql, { staffId: req.actor.id, action: 'store_switched', targetType: 'store', targetId: storeId, ip: req.ip });
    return buildSessionInfo(deps, { ...req.actor, storeId });
  });
  // 当前营业日（8.0.8，A02）：页面上的「今天」跟着服务端走，过了营业日切换时间不用重新登录就换到新的一天
  app.get('/api/business-day', { preHandler: sessionOnly }, async () => {
    const now = new Date();
    return { today: await businessDay(deps.sql, deps.config.timezone, now), calendarToday: businessDateOf(now, deps.config.timezone, 0) };
  });

  // 老账号第一次登录选新岗位（8.1.18，GW7）：能选的部门与岗位按原来的岗位与职责限定（selfSelectablePositions，店主定方案 B），选完不再提示；
  // 后台员工名单标「自选岗位」，超级管理员核对、可以再改
  app.get('/api/auth/position-options', { preHandler: sessionOnly }, async (req) => {
    const options = selfSelectablePositions(req.actor.role, req.actor.duties).map((p) => ({
      key: p.key,
      department: p.department,
      title: p.title,
      level: p.level,
      levelLabel: ADMIN_LEVEL_LABELS[p.level],
    }));
    return { needsPosition: req.actor.needsPosition === true, options };
  });

  app.post('/api/auth/position', { preHandler: sessionOnly }, async (req) => {
    if (req.actor.mustChangePassword) throw unprocessable('PASSWORD_CHANGE_REQUIRED', '请先修改密码');
    const { position: raw } = parse(ChoosePositionInput, req.body);
    const position = positionFrom(raw);
    const allowed = selfSelectablePositions(req.actor.role, req.actor.duties);
    if (!position || !allowed.some((p) => p.key === position)) throw badRequest('不能选这个岗位，请联系总裁在后台调整', { field: 'position' });
    const def = positionOf(position);
    const updated = await sql.begin(async (tx) => {
      // 只认还要选的账号（两个页面同时提交时第二次不再改）
      const [before] = await tx<{ role: string; duties: string[]; needsPosition: boolean }[]>`
        SELECT role, duties, needs_position FROM staff WHERE id = ${req.actor.id} FOR NO KEY UPDATE`;
      if (!before?.needsPosition) return false;
      await tx`
        UPDATE staff SET position = ${position}, role = ${def.legacyRole}, duties = ${[...def.duties].sort()},
               department_id = coalesce(department_id, ${homeDepartmentSql(tx, position)}),
               needs_position = false, position_chosen_at = now(), updated_at = now()
        WHERE id = ${req.actor.id}`;
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'position_chosen',
        targetType: 'staff',
        targetId: req.actor.id,
        detail: { before: { role: before.role, duties: before.duties }, position },
        ip: req.ip,
      });
      return true;
    });
    if (!updated) throw unprocessable('POSITION_ALREADY_SET', '已经选过岗位了，要改请联系总裁');
    return buildSessionInfo(deps, { ...req.actor, role: def.legacyRole, duties: [...def.duties], position, needsPosition: false, permissions: undefined });
  });

  app.post('/api/auth/change-password', { preHandler: sessionOnly }, async (req) => {
    const { currentPassword, newPassword } = parse(ChangePasswordInput, req.body);
    const weak = checkPasswordStrength(newPassword);
    if (weak) throw badRequest(weak, { field: 'newPassword' });
    if (newPassword === currentPassword) throw badRequest('新密码不能与当前密码相同', { field: 'newPassword' });
    // 核对当前密码与登录共用一份错误次数（CodeQL #27，2026-12-09）：拿到一个登录着的页面，也不能借改密码一直试密码；
    // 错满了这个账号在这个地址的登录一起锁，换着两个入口试也是同一份次数
    checkLock(req.actor.username, req.ip);
    const [row] = await sql<{ passwordHash: string }[]>`SELECT password_hash FROM staff WHERE id = ${req.actor.id}`;
    if (!row || !(await verifyPassword(currentPassword, row.passwordHash))) {
      recordFailure(req.actor.username, req.ip);
      throw badRequest('当前密码不正确', { field: 'currentPassword' });
    }
    clearFailures(req.actor.username, req.ip);
    const hash = await hashPassword(newPassword);
    await sql.begin(async (tx) => {
      await tx`UPDATE staff SET password_hash = ${hash}, must_change_password = false, updated_at = now() WHERE id = ${req.actor.id}`;
      await destroyStaffSessions(tx, req.actor.id, req.cookies[SESSION_COOKIE]);
      await writeAudit(tx, { staffId: req.actor.id, action: 'password_changed', ip: req.ip });
    });
    return buildSessionInfo(deps, { ...req.actor, mustChangePassword: false });
  });
}
