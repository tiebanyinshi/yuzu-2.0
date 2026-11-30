// 过渡期：柚子饭堂的账号也能登录员工小程序（店主 2026-11-29「现在我就需要过渡期饭堂账号能登录 WCP，有开关」，
// docs/ACCOUNT_UNIFY.md 第 4 节，UA1）。开关在「WCP 设置 → 员工小程序」（settings.ts 的 canteenLogin，默认开）。
//   · 登录框先按 WCP 账号核对；不对再按饭堂账号核对（走饭堂原来的找人、锁行、失败计数，routes.ts）；
//   · 饭卡对上了 WCP 账号、这次的饭堂密码也够 WCP 的规则（至少 8 位、字母加数字）：登成那个 WCP 账号，同一个人、同一套权限；
//   · 没对上（人事还没开 WCP 账号）、或者饭堂密码太简单：只发一个「饭堂身份」的会话——就是饭堂原来的会话（canteen_sessions，30 天滑动），
//     另记一笔「是员工小程序发的」（staffmp_canteen_sessions，迁移 652）。它没有 WCP 身份（没有 req.actor），只能进下面这几条接口：
//     吃饭（饭卡码、菜单、点赞；负责人扫码登记）和巡场（巡场名单里的人），别的一律 403 CANTEEN_ONLY。
//     饭堂密码太简单的不让它进 WCP：工资条、审批比吃饭要紧，6 位的饭堂密码只换得到它原来就能做的事。
// 加锁：核对饭堂密码时只锁那张饭卡一行（与饭堂网页登录同一个做法、各自一个事务），不同时拿员工的锁。

import { businessDateOf } from '@shared/business-date';
import type { StaffMpMe } from '@shared/staffmp';
import type { Db, Sql } from '../../db';
import type { Deps } from '../../lib/context';
import type { AppError } from '../../lib/errors';
import { DEFAULT_STORE_ID } from '../../lib/store-context';
import { setTxTimeouts, withTx } from '../../lib/tx';
import type { CanteenSessionEmployee } from '../canteen';
import { canteenTokenHash, createCanteenSession, findLoginRow, resolveCanteenSession, verifyLoginRow } from '../canteen';
import { canteenEntriesFor } from './canteen';

/** 饭堂身份的会话能进的接口（方法 + 路由）；不在这里的一律 403 CANTEEN_ONLY（tests/staffmp-canteen-login.test.ts 逐条核对） */
export const CANTEEN_ONLY_ROUTES: ReadonlySet<string> = new Set([
  // 登录相关：手机上还存着饭堂身份的令牌时也能重新登录、看「我是谁」、退出
  'POST /api/staffmp/auth/login',
  'POST /api/staffmp/auth/wechat',
  'POST /api/staffmp/auth/logout',
  'GET /api/staffmp/me',
  // 吃饭：饭卡码、菜单、点赞
  'GET /api/staffmp/canteen/status',
  'GET /api/staffmp/canteen/me',
  'GET /api/staffmp/canteen/menus',
  'PUT /api/staffmp/canteen/likes',
  // 跟柚子说；改菜单（接口里照旧核对是不是厨师、负责人）——柚子信箱要 WCP 账号，不在这里
  'GET /api/staffmp/canteen/feedback',
  'POST /api/staffmp/canteen/feedback',
  'PUT /api/staffmp/canteen/menus/:date/:meal',
  // 核餐：扫码登记、手动登记、撤销（接口里照旧核对是不是负责人）
  'GET /api/staffmp/canteen/today',
  'GET /api/staffmp/canteen/people',
  'POST /api/staffmp/canteen/checkins',
  'POST /api/staffmp/canteen/checkins/:id/void',
  // 巡场（接口里照旧按巡场名单核对）
  'GET /api/staffmp/canteen/patrol/day',
  'POST /api/staffmp/canteen/patrol/checkins',
]);

/** 饭堂账号密码核对的结果：对了给饭卡编号；不对给饭堂原来的错误（失败计数已经提交） */
export type CanteenCheck = { ok: true; employeeId: number } | { ok: false; error: AppError; found: boolean };

/** 核对饭堂的账号密码：照饭堂原来的找法（手机号、用户名、工号）与失败计数，不发饭堂网页的会话 */
export async function checkCanteenCredentials(sql: Sql, account: string, password: string): Promise<CanteenCheck> {
  return sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const e = await findLoginRow(tx, account);
    const checked = await verifyLoginRow(tx, e, password);
    if ('error' in checked) return { ok: false as const, error: checked.error, found: !!e };
    return { ok: true as const, employeeId: Number(e!.id) };
  });
}

/** 这张饭卡对上的 WCP 账号（没对上为空） */
export async function linkedStaffOf(db: Db, employeeId: number): Promise<number | null> {
  const [row] = await db<{ staffId: number }[]>`SELECT staff_id FROM staffmp_canteen_links WHERE employee_id = ${employeeId}`;
  return row ? Number(row.staffId) : null;
}

/** 发一个饭堂身份的会话：饭堂会话一行 + 「是员工小程序发的」一行（一个事务里） */
export async function issueCanteenOnlySession(sql: Sql, employeeId: number, meta: { ip?: string; userAgent?: string }): Promise<string> {
  return withTx(sql, async (tx) => {
    const token = await createCanteenSession(tx, employeeId, { ip: meta.ip, userAgent: `staffmp ${meta.userAgent ?? ''}`.trim() });
    await tx`INSERT INTO staffmp_canteen_sessions (token_hash, employee_id) VALUES (${canteenTokenHash(token)}, ${employeeId})`;
    return token;
  });
}

/** 员工小程序端口认的饭堂身份会话：只认员工小程序发的、没过期、饭卡还启用着（用着就顺延，与饭堂网页一样） */
export async function resolveCanteenOnlySession(db: Db, token: string): Promise<CanteenSessionEmployee | null> {
  const [mark] = await db`SELECT 1 FROM staffmp_canteen_sessions WHERE token_hash = ${canteenTokenHash(token)}`;
  if (!mark) return null;
  const found = await resolveCanteenSession(db, token);
  if (!found) return null;
  const e = found.me;
  return { ...e, id: Number(e.id), departmentId: e.departmentId == null ? null : Number(e.departmentId), codeEpoch: Number(e.codeEpoch) };
}

/**
 * 饭堂身份的「我是谁」：照 WCP 账号的样子给（小程序同一套页面），staff.id 用饭卡编号的负数（小程序按它分人存缓存，不会和 WCP 账号撞）；
 * 入口只有吃饭和巡场；canteenOnly 告诉小程序这是饭堂身份、饭卡对没对上 WCP 账号（提示里说怎么用全部功能）
 */
export async function buildCanteenMe({ sql, config }: Deps, e: CanteenSessionEmployee): Promise<StaffMpMe> {
  const [row] = await sql<{ department: string | null; storeName: string | null }[]>`
    SELECT (SELECT name FROM departments WHERE id = ${e.departmentId ?? 0}) AS department,
           (SELECT name FROM stores WHERE id = ${DEFAULT_STORE_ID}) AS store_name`;
  return {
    staff: { id: -e.id, username: '', displayName: e.name, positionTitle: null, department: row?.department ?? null, empNo: e.empNo },
    store: { id: DEFAULT_STORE_ID, name: row?.storeName ?? '' },
    mustChangePassword: false,
    needsPosition: false,
    wechatBound: false,
    entries: await canteenEntriesFor(sql, config, e),
    today: businessDateOf(new Date(), config.timezone, 0),
    build: { version: config.version, commit: config.commit, instance: config.instance },
    canteenOnly: { linked: (await linkedStaffOf(sql, e.id)) !== null },
  };
}
