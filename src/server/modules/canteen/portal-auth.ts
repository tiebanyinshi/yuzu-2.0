// 员工食堂 · 饭堂账号的登录核对与会话（docs/CANTEEN.md 第 8 节）：账号（工号、用户名或手机号）+ 密码、30 天会话。
// 8.2.47 柚子饭堂网页停用：网页的开通、登录、改密码、换头像都删了；这里只剩员工小程序（过渡期的饭堂账号登录、用旧饭堂账号对上）
// 还在调的核对与会话，员工小程序线停用那两条以后一起删（docs/V8247_CANTEEN_RETIRE.md）。
//
// 锁：只锁那位员工一行（失败计数串行）。

import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { normalizeEmpNo, normalizePhone, PHONE } from '@shared/canteen';
import { verifyPassword } from '../../auth/password';
import type { Db, Sql, Tx } from '../../db';
import { AppError, unauthorized } from '../../lib/errors';
import { setTxTimeouts } from '../../lib/tx';
import { parse } from '../../lib/validate';
import type { CanteenSessionEmployee } from './types';

/** 30 天不用重新登录，用着就顺延（K7） */
export const CANTEEN_SESSION_DAYS = 30;
/** 同一工号连续输错 5 次锁 15 分钟（K8） */
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
/** 饭堂会话令牌在库里存的摘要（员工小程序用饭堂账号登录时记「是员工小程序发的」要用，docs/ACCOUNT_UNIFY.md 第 4 节） */
export const canteenTokenHash = hashToken;

export async function createCanteenSession(db: Db, employeeId: number, meta: { ip?: string; userAgent?: string }): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db`
    INSERT INTO canteen_sessions (token_hash, employee_id, expires_at, ip, user_agent)
    VALUES (${hashToken(token)}, ${employeeId}, now() + make_interval(days => ${CANTEEN_SESSION_DAYS}), ${meta.ip ?? null}, ${meta.userAgent?.slice(0, 200) ?? null})`;
  return token;
}

/**
 * 校验会话：员工停用、会话过期都不认；有效时顺延（每小时最多写一次）。renewed 为 true 时调用方要把浏览器的 Cookie 也顺延，
 * 否则库里顺延了、浏览器还是在登录 30 天后丢掉 Cookie
 */
export async function resolveCanteenSession(db: Db, token: string): Promise<{ me: CanteenSessionEmployee; renewed: boolean } | null> {
  const [row] = await db<(CanteenSessionEmployee & { active: boolean; tokenHash: string; stale: boolean })[]>`
    SELECT s.token_hash, e.id, e.emp_no, e.name, e.role, e.avatar, e.department_id, e.code_epoch, e.active,
           s.last_seen_at < now() - interval '1 hour' AS stale
    FROM canteen_sessions s JOIN canteen_employees e ON e.id = s.employee_id
    WHERE s.token_hash = ${hashToken(token)} AND s.expires_at > now()`;
  if (!row || !row.active) return null;
  if (row.stale) {
    await db`
      UPDATE canteen_sessions SET last_seen_at = now(), expires_at = now() + make_interval(days => ${CANTEEN_SESSION_DAYS})
      WHERE token_hash = ${row.tokenHash}`;
    await db`UPDATE canteen_employees SET last_seen_at = now() WHERE id = ${row.id}`;
  }
  return {
    me: { id: row.id, empNo: row.empNo, name: row.name, role: row.role, avatar: row.avatar, departmentId: row.departmentId, codeEpoch: row.codeEpoch },
    renewed: row.stale,
  };
}

export async function destroyCanteenSession(db: Db, token: string): Promise<void> {
  await db`DELETE FROM canteen_sessions WHERE token_hash = ${hashToken(token)}`;
}

const LoginInput = z
  .object({
    /** 工号、用户名或手机号 */
    account: z.string('请输入账号').max(40).optional(),
    /** 老版本的柚子饭堂只传工号 */
    empNo: z.string('请输入工号').max(40).optional(),
    password: z.string('请输入密码').max(200),
  })
  .refine((x) => (x.account ?? x.empNo ?? '').trim() !== '', '请输入账号');

/** 登录要用的那一行（已加锁） */
export interface LoginRow {
  id: number;
  active: boolean;
  passwordHash: string | null;
  failedLogins: number;
  lockedMinutes: number | null;
}

/**
 * 按账号找人并锁住那一行：像手机号的先按手机号（没有再当工号找，后台可能用了一串数字当工号）；
 * 否则先按用户名（不分大小写）、再按工号。用户名与工号在登记、加人时就不许撞（K13），撞了也是用户名优先。
 */
const LOGIN_COLS = (tx: Tx) => tx`
  id, active, password_hash, failed_logins,
  CASE WHEN locked_until > now() THEN ceil(extract(epoch FROM locked_until - now()) / 60)::int END AS locked_minutes`;

/**
 * 登录名（工号与自己登记的用户名，不分大小写，登录时两个都认）的咨询锁：自己登记、后台加人、粘贴一批、改工号，
 * 在核对「两边不撞」之前先取这把锁，同时来的两个不会都以为没撞（库里的唯一索引各管一列，管不到两列之间）。
 * 一次要取好几个的（粘贴一批）按大写排好序再取，免得互相等。
 */
export async function lockLoginNames(tx: Tx, names: string[]): Promise<void> {
  for (const name of [...new Set(names.map((n) => n.toUpperCase()))].sort()) {
    await tx`SELECT pg_advisory_xact_lock(hashtext('canteen-login-name'), hashtext(${name}))`;
  }
}

export async function findLoginRow(tx: Tx, rawAccount: string): Promise<LoginRow | undefined> {
  const account = rawAccount.trim();
  const phone = normalizePhone(account);
  if (PHONE.test(phone)) {
    const [byPhone] = await tx<LoginRow[]>`SELECT ${LOGIN_COLS(tx)} FROM canteen_employees WHERE phone = ${phone} FOR UPDATE`;
    if (byPhone) return byPhone;
  }
  const [row] = await tx<LoginRow[]>`
    SELECT ${LOGIN_COLS(tx)} FROM canteen_employees
    WHERE lower(username) = lower(${account}) OR emp_no = ${normalizeEmpNo(account)}
    ORDER BY (lower(username) = lower(${account})) IS TRUE DESC, id
    LIMIT 1 FOR UPDATE`;
  return row;
}

/**
 * 核对密码（调用方已锁住那一行）：输错 5 次锁 15 分钟；还没开通的提示用开通码。
 * 失败计数要提交，所以错误作为返回值交给调用方、在事务外抛。
 */
export async function verifyLoginRow(tx: Tx, e: LoginRow | undefined, password: string): Promise<{ error: AppError } | { ok: true }> {
  if (!e) return { error: unauthorized('账号或密码不对') };
  if (e.lockedMinutes) return { error: new AppError(429, 'ACCOUNT_LOCKED', `密码输错太多次了，请 ${e.lockedMinutes} 分钟后再试`) };
  if (!e.passwordHash) {
    return { error: unauthorized('账号或密码不对') };
  }
  if (!(await verifyPassword(password, e.passwordHash))) {
    const failed = e.failedLogins + 1;
    const lock = failed >= MAX_FAILURES;
    await tx`
      UPDATE canteen_employees SET failed_logins = ${lock ? 0 : failed},
             locked_until = CASE WHEN ${lock} THEN now() + make_interval(mins => ${LOCK_MINUTES}) ELSE locked_until END
      WHERE id = ${e.id}`;
    return {
      error: lock
        ? new AppError(429, 'ACCOUNT_LOCKED', `密码输错 ${MAX_FAILURES} 次，锁 ${LOCK_MINUTES} 分钟；忘了密码请用 WCP 账号登录`)
        : unauthorized(`账号或密码不对（再错 ${MAX_FAILURES - failed} 次会锁 ${LOCK_MINUTES} 分钟）`),
    };
  }
  if (!e.active) return { error: new AppError(403, 'EMPLOYEE_INACTIVE', '这个账号已停用，有问题请找管理员') };
  await tx`UPDATE canteen_employees SET failed_logins = 0, locked_until = NULL, last_seen_at = now() WHERE id = ${e.id}`;
  return { ok: true };
}

/** 账号（工号、用户名或手机号）+ 密码登录：输错 5 次锁 15 分钟；还没开通的提示用开通码 */
export async function loginCanteen(sql: Sql, raw: unknown, meta: { ip?: string; userAgent?: string }): Promise<{ token: string; employeeId: number }> {
  const input = parse(LoginInput, raw);
  const result = await sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const e = await findLoginRow(tx, input.account ?? input.empNo ?? '');
    const checked = await verifyLoginRow(tx, e, input.password);
    if ('error' in checked) return checked;
    return { token: await createCanteenSession(tx, e!.id, meta), employeeId: e!.id };
  });
  // 失败计数要提交，所以错误在事务外抛
  if ('error' in result) throw result.error;
  return result;
}
