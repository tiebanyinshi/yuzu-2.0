// 员工小程序自己的接口（docs/STAFF_MP.md 第 8.1 节）：只挂在员工小程序端口上。
//   GET  /api/staffmp/info           不用登录：门店名、版本 + SHA、实例标识、开没开、微信一键登录能不能用
//   POST /api/staffmp/auth/wechat    微信 code 换会话：绑过的直接进，没绑过的回 unbound
//   POST /api/staffmp/auth/login     账号密码登录；带着微信 code 且 bind 为真时顺带绑上（绑不上照样登录）。
//                                    过渡期（开关 canteenLogin）WCP 账号不对时再按柚子饭堂的账号核对（canteen-login.ts，docs/ACCOUNT_UNIFY.md 第 4 节）
//   POST /api/staffmp/auth/password  改密码（第一次登录要改的也走这里）；别处的登录全部退出，这台留着
//   POST /api/staffmp/auth/logout    退出；unbind 为真时同时解开这个微信
//   GET  /api/staffmp/me             我是谁
//   POST /api/staffmp/media          短时地址（培训视频、附件缩略图给 <video>、<image> 用，media.ts）

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Role } from '@shared/permissions';
import type { StaffMpInfo, StaffMpLoginReply, StaffMpMe, StaffMpMediaLink, StaffMpWechatReply } from '@shared/staffmp';
import { checkLock, clearFailures, recordFailure } from '../../auth/lockout';
import { loginForAudit, resolveLogin } from '../../auth/login-lookup';
import { checkPasswordStrength, hashPassword, verifyPassword } from '../../auth/password';
import { destroySession, destroyStaffSessions, hashSessionToken } from '../../auth/session';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { AppError, badRequest, unauthorized } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { loadSettings } from '../settings';
import { bindWechat, buildMe, eligibilityOf, issueSession, resolveStaffMpSession, unbindWechat } from './auth';
import { issueTicket } from './media';
import type { CanteenSessionEmployee } from '../canteen';
import { destroyCanteenSession } from '../canteen';
import { canteenReady } from './canteen';
import { buildCanteenMe, checkCanteenCredentials, issueCanteenOnlySession, linkedStaffOf, resolveCanteenOnlySession } from './canteen-login';
import { loadStaffMpEnabled, loadStaffMpSettings } from './settings';
import { wechatReady, type Code2Session } from './wechat';

declare module 'fastify' {
  interface FastifyRequest {
    /** 员工小程序端口：这次请求带的令牌（退出、改密码时用） */
    staffmpToken?: string;
    /** 员工小程序端口：用柚子饭堂账号登录的饭堂身份（没有 WCP 账号，req.actor 为空；canteen-login.ts） */
    canteenOnly?: CanteenSessionEmployee | null;
  }
}

const WechatInput = z.object({ code: z.string().trim().min(1, '缺少微信登录凭证').max(128), mode: z.enum(['login', 'peek']).default('login') });
const LoginInput = z.object({
  // 8.2.41 起登录页写「手机号」（店主 2026-11-30）：手机号与原来的账号名都认（auth/login-lookup.ts）；过渡期的饭堂账号照旧
  username: z.string().trim().toLowerCase().min(1, '请输入手机号').max(32),
  password: z.string().min(1, '请输入密码').max(128),
  code: z.string().trim().max(128).optional(),
  bind: z.boolean().default(true),
  // 这个微信绑着别人时，员工确认了「改绑给我」（第 6 节）
  replace: z.boolean().default(false),
});
const PasswordInput = z.object({ currentPassword: z.string().min(1, '请输入当前密码'), newPassword: z.string() });
const LogoutInput = z.object({ unbind: z.boolean().default(false) });
const MediaInput = z.object({ kind: z.enum(['training', 'attachment', 'thumb']), id: z.number().int().positive(), v: z.number().int().positive().optional() });

export function registerStaffMpRoutes(app: FastifyInstance, deps: Deps, code2session: Code2Session) {
  const { sql, config } = deps;
  const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });
  const signedIn = (req: FastifyRequest): Actor => {
    if (!req.hasSession) throw unauthorized('请先登录');
    return req.actor;
  };
  /** 登录、换会话以后的「我是谁」：按刚发的令牌现解析一次（权限、门店与以后每个请求一样） */
  const meOf = async (token: string): Promise<StaffMpMe> => {
    const actor = await resolveStaffMpSession(sql, token, config.sessionTtlHours);
    if (!actor) throw unauthorized('登录没有成功，请重试');
    return buildMe(deps, actor, token);
  };
  const refuse = async (staffId: number, req: FastifyRequest) => {
    const e = await eligibilityOf(sql, staffId);
    if (!e.ok) {
      await writeAudit(sql, { staffId, action: 'login_failed', detail: { via: 'staffmp', reason: e.code }, ip: req.ip });
      throw new AppError(403, e.code, e.message);
    }
  };

  app.get('/api/staffmp/info', async (): Promise<StaffMpInfo> => {
    const settings = await loadSettings(sql);
    return {
      storeName: settings.storeName,
      version: config.version,
      commit: config.commit,
      instance: config.instance,
      open: await loadStaffMpEnabled(sql),
      wechat: wechatReady(config.staffmp),
      mockWechat: config.staffmp.mockWechat,
      time: new Date().toISOString(),
    };
  });

  app.post('/api/staffmp/auth/wechat', async (req): Promise<StaffMpWechatReply> => {
    const { code, mode } = parse(WechatInput, req.body);
    // 问微信在事务外（不在事务里等外部调用）
    const openid = await code2session(code);
    const [b] = await sql<{ id: number; staffId: number; name: string }[]>`
      SELECT b.id, b.staff_id, s.display_name AS name FROM staffmp_bindings b JOIN staff s ON s.id = b.staff_id
      WHERE b.openid = ${openid} AND b.revoked_at IS NULL`;
    if (!b) return { status: 'unbound' };
    // 只看看：退出以后的登录页用，不登录（拿着这台手机的人看得到这个微信绑着谁）
    if (mode === 'peek') return { status: 'bound', displayName: b.name };
    const staffId = Number(b.staffId);
    await refuse(staffId, req);
    const token = await issueSession(sql, staffId, Number(b.id), config.sessionTtlHours, meta(req));
    // 刚好被解开、换绑了：当作没绑过（小程序去账号密码登录）
    if (!token) return { status: 'unbound' };
    await sql`UPDATE staffmp_bindings SET last_login_at = now() WHERE id = ${b.id}`;
    await sql`UPDATE staff SET last_login_at = now() WHERE id = ${staffId}`;
    await writeAudit(sql, { staffId, action: 'login', detail: { via: 'staffmp', method: 'wechat' }, ip: req.ip });
    return { status: 'ok', token, me: await meOf(token) };
  });

  type LoginInputT = z.infer<typeof LoginInput>;
  /** 登成某个 WCP 账号以后的事：顺带绑微信（问微信在事务外，绑不上不挡登录，第 6 节）、发会话、记审计。WCP 密码、饭堂密码登进对上的 WCP 账号都走这里 */
  const finishStaffLogin = async (
    req: FastifyRequest,
    staffId: number,
    input: LoginInputT,
    how: { method: 'password' | 'canteen_password'; employeeId?: number; viaCanteen?: StaffMpLoginReply['viaCanteen'] },
  ): Promise<StaffMpLoginReply> => {
    let bindingId: number | null = null;
    let bindError: string | null = null;
    if (input.bind && input.code) {
      try {
        const bound = await bindWechat(sql, staffId, await code2session(input.code), { ip: req.ip, replace: input.replace });
        if ('bindingId' in bound) bindingId = bound.bindingId;
        else bindError = `这个微信现在绑着「${bound.taken}」，没有改绑：这次只登录这一次`;
      } catch (error) {
        bindError = error instanceof AppError ? error.message : '这次没绑上微信，下次登录时再试';
        req.log.warn({ err: error }, '员工小程序登录时绑微信没成功');
      }
    }
    let token = await issueSession(sql, staffId, bindingId, config.sessionTtlHours, meta(req));
    if (!token) {
      // 刚绑上就被解开（别处同时改绑了这个微信）：这次不挂绑定，只登录这一次
      bindingId = null;
      bindError = '这个微信刚被改绑了：这次只登录这一次';
      token = (await issueSession(sql, staffId, null, config.sessionTtlHours, meta(req)))!;
    }
    if (bindingId) await sql`UPDATE staffmp_bindings SET last_login_at = now() WHERE id = ${bindingId}`;
    await sql`UPDATE staff SET last_login_at = now() WHERE id = ${staffId}`;
    await writeAudit(sql, { staffId, action: 'login', detail: { via: 'staffmp', method: how.method, ...(how.employeeId ? { employeeId: how.employeeId } : {}) }, ip: req.ip });
    return { token, me: await meOf(token), bound: bindingId !== null, bindError, ...(how.viaCanteen ? { viaCanteen: how.viaCanteen } : {}) };
  };

  /**
   * 饭堂账号密码对了（过渡期，canteen-login.ts）：
   *   · 饭卡对上了 WCP 账号：WCP 账号不能用员工小程序（停用、离职、专用账号）的照 WCP 的原因拒绝，以人事为准（UA6）；
   *     - WCP 账号还是人事给的临时密码（第一次登录要改）：登成那个 WCP 账号（UA4）。这次的饭堂密码够 WCP 的规则（至少 8 位、字母加数字）
   *       就直接变成 WCP 密码；不够的照旧要先改密码，改密码时「现在的密码」填饭堂密码也认（/auth/password）；
   *     - WCP 账号已经有自己的密码：这次的饭堂密码够规则就登成那个 WCP 账号（WCP 密码不动），不够的只给饭堂身份
   *       （6 位的饭堂密码换不到工资条、审批；他用 WCP 密码登录就是全部功能）；
   *   · 没对上：只给饭堂身份。员工食堂没开时饭堂身份什么都做不了，直接说明
   */
  const canteenLogin = async (req: FastifyRequest, employeeId: number, input: LoginInputT): Promise<StaffMpLoginReply> => {
    const staffId = await linkedStaffOf(sql, employeeId);
    if (staffId !== null) {
      await refuse(staffId, req);
      const strong = checkPasswordStrength(input.password) === null;
      const [st] = await sql<{ mustChangePassword: boolean; username: string }[]>`SELECT must_change_password, username FROM staff WHERE id = ${staffId}`;
      if (st?.mustChangePassword) {
        let adopted = false;
        if (strong) {
          const hash = await hashPassword(input.password);
          adopted = await sql.begin(async (tx) => {
            // 只在还是临时密码时改（同时有人改过密码的不盖）；别处用临时密码的登录一起退出
            const [done] = await tx`UPDATE staff SET password_hash = ${hash}, must_change_password = false, updated_at = now() WHERE id = ${staffId} AND must_change_password RETURNING id`;
            if (!done) return false;
            await destroyStaffSessions(tx, staffId);
            await writeAudit(tx, { staffId, action: 'password_changed', detail: { via: 'canteen_adopt', employeeId }, ip: req.ip });
            return true;
          });
        }
        return finishStaffLogin(req, staffId, input, { method: 'canteen_password', employeeId, viaCanteen: { username: st.username, adopted } });
      }
      if (strong) return finishStaffLogin(req, staffId, input, { method: 'canteen_password', employeeId, viaCanteen: { username: st?.username ?? '', adopted: false } });
    }
    if (!(await canteenReady(sql, config))) throw new AppError(503, 'CANTEEN_CLOSED', '饭堂还没开张：柚子饭堂的账号只能用吃饭，请用 WCP 账号登录');
    const token = await issueCanteenOnlySession(sql, employeeId, meta(req));
    const e = await resolveCanteenOnlySession(sql, token);
    if (!e) throw unauthorized('登录没有成功，请重试');
    await writeAudit(sql, {
      staffId: null,
      action: 'login',
      targetType: 'canteen_employee',
      targetId: employeeId,
      detail: { via: 'staffmp', method: 'canteen_password', canteenOnly: true, linked: staffId !== null },
      ip: req.ip,
    });
    return { token, me: await buildCanteenMe(deps, e), bound: false, bindError: input.bind && input.code ? '用柚子饭堂的账号登录不绑微信：下次请再输账号密码' : null };
  };

  app.post('/api/staffmp/auth/login', async (req): Promise<StaffMpLoginReply> => {
    const input = parse(LoginInput, req.body);
    // 手机号或原来的账号名（8.2.41）；与网页共用失败计数，按认出来的账号记（同一个账号在网页和小程序上、用手机号或账号名输错算在一起）
    const target = await resolveLogin(sql, input.username);
    const lockKey = target?.username ?? input.username;
    checkLock(lockKey, req.ip);
    const [staff] = target
      ? await sql<{ id: number; passwordHash: string; active: boolean; role: Role }[]>`
          SELECT id, password_hash, active, role FROM staff WHERE id = ${target.id}`
      : [];
    const ok = staff ? await verifyPassword(input.password, staff.passwordHash) : false;
    if (staff && ok && staff.active) {
      const staffId = Number(staff.id);
      await refuse(staffId, req);
      clearFailures(lockKey, req.ip);
      return finishStaffLogin(req, staffId, input, { method: 'password' });
    }
    // WCP 账号不对（没有这个账号、密码不对）：过渡期再按柚子饭堂的账号核对（饭堂自己的失败计数照记）。
    // WCP 密码对、账号停用的不再试饭堂账号：这个人就是这个 WCP 账号
    if (!(staff && ok) && (await loadStaffMpSettings(sql)).canteenLogin) {
      const c = await checkCanteenCredentials(sql, input.username, input.password);
      if (c.ok) {
        clearFailures(lockKey, req.ip);
        return canteenLogin(req, c.employeeId, input);
      }
      // 饭堂账号锁着、停用了：没有同名的 WCP 账号时照饭堂原来的话说（锁了多久、找管理员）
      if (!staff && c.found && (c.error.status === 429 || c.error.status === 403)) {
        await writeAudit(sql, { staffId: null, action: 'login_failed', detail: { username: loginForAudit(input.username), reason: c.error.code, via: 'staffmp', canteen: true }, ip: req.ip });
        throw c.error;
      }
    }
    recordFailure(lockKey, req.ip);
    const reason = !staff ? 'unknown_user' : !ok ? 'bad_password' : 'inactive';
    await writeAudit(sql, { staffId: staff?.id ?? null, action: 'login_failed', detail: { username: loginForAudit(input.username), reason, via: 'staffmp' }, ip: req.ip });
    if (staff && ok && !staff.active) throw unauthorized('这个账号已停用，请联系管理员');
    throw unauthorized('手机号或密码不正确');
  });

  /**
   * 改密码时「现在的密码」：WCP 密码；过渡期（开关开着）也认对上的饭卡的饭堂密码——用饭堂密码登进还是临时密码的 WCP 账号、
   * 饭堂密码又不够 WCP 规则的人，不知道人事给的临时密码，要用饭堂密码换一个新的（docs/ACCOUNT_UNIFY.md 第 4 节，UA4）
   */
  const currentPasswordOk = async (staffId: number, staffHash: string, currentPassword: string): Promise<boolean> => {
    if (await verifyPassword(currentPassword, staffHash)) return true;
    if (!(await loadStaffMpSettings(sql)).canteenLogin) return false;
    const [c] = await sql<{ passwordHash: string }[]>`
      SELECT e.password_hash FROM staffmp_canteen_links l JOIN canteen_employees e ON e.id = l.employee_id
      WHERE l.staff_id = ${staffId} AND e.active AND e.password_hash IS NOT NULL`;
    return c ? verifyPassword(currentPassword, c.passwordHash) : false;
  };

  app.post('/api/staffmp/auth/password', async (req): Promise<StaffMpMe> => {
    const actor = signedIn(req);
    const { currentPassword, newPassword } = parse(PasswordInput, req.body);
    const weak = checkPasswordStrength(newPassword);
    if (weak) throw badRequest(weak, { field: 'newPassword' });
    if (newPassword === currentPassword) throw badRequest('新密码不能和现在的一样', { field: 'newPassword' });
    const [row] = await sql<{ passwordHash: string }[]>`SELECT password_hash FROM staff WHERE id = ${actor.id}`;
    if (!row || !(await currentPasswordOk(actor.id, row.passwordHash, currentPassword))) throw badRequest('现在的密码不对', { field: 'currentPassword' });
    const hash = await hashPassword(newPassword);
    await sql.begin(async (tx) => {
      await tx`UPDATE staff SET password_hash = ${hash}, must_change_password = false, updated_at = now() WHERE id = ${actor.id}`;
      // 网页、别的手机上的登录全部退出，这台留着
      await destroyStaffSessions(tx, actor.id, req.staffmpToken);
      await writeAudit(tx, { staffId: actor.id, action: 'password_changed', detail: { via: 'staffmp' }, ip: req.ip });
    });
    return buildMe(deps, { ...actor, mustChangePassword: false }, req.staffmpToken ?? null);
  });

  app.post('/api/staffmp/auth/logout', async (req) => {
    const { unbind } = parse(LogoutInput, req.body ?? {});
    // 饭堂身份：删掉这个饭堂会话（没有绑微信，unbind 不用管）
    if (req.canteenOnly) {
      if (req.staffmpToken) await destroyCanteenSession(sql, req.staffmpToken);
      await writeAudit(sql, { staffId: null, action: 'logout', targetType: 'canteen_employee', targetId: req.canteenOnly.id, detail: { via: 'staffmp', canteenOnly: true }, ip: req.ip });
      return { ok: true, unbound: false };
    }
    // 解开微信要知道是谁：登录过期了回 401（小程序悄悄重新登录以后再来），不回「好了」却没解开
    if (unbind && !req.hasSession) throw unauthorized('登录过期了：重新登录以后再解除这个微信');
    if (req.hasSession && unbind) await unbindWechat(sql, req.actor.id, { reason: 'self', ip: req.ip });
    if (req.staffmpToken) await destroySession(sql, req.staffmpToken);
    if (req.hasSession) await writeAudit(sql, { staffId: req.actor.id, action: 'logout', detail: { via: 'staffmp', unbind }, ip: req.ip });
    return { ok: true, unbound: unbind };
  });

  app.get('/api/staffmp/me', async (req): Promise<StaffMpMe> => (req.canteenOnly ? buildCanteenMe(deps, req.canteenOnly) : buildMe(deps, signedIn(req), req.staffmpToken ?? null)));

  // 短时地址：只发给员工小程序的令牌（不发给短时地址自己）；能不能看由原来的接口在打开时当场核对
  app.post('/api/staffmp/media', async (req): Promise<StaffMpMediaLink> => {
    signedIn(req);
    if (!req.staffmpToken) throw unauthorized('请先登录');
    const { kind, id, v } = parse(MediaInput, req.body);
    const { ticket, expiresAt } = issueTicket({ h: hashSessionToken(req.staffmpToken), k: kind, i: id, v: kind === 'training' ? (v ?? null) : null });
    return { url: `/api/staffmp/media/${ticket}`, expiresAt };
  });
}
