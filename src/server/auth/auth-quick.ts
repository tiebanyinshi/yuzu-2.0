// 当场授权的快捷方式（8.3.29，店主 2026-12-03《发卡台与收银台优化 PRD》I17，D4；docs/CASHIER_V8326.md 第 11 节）。
//
//   · 刷权限卡：员工的「权限卡芯片号」（staff.auth_card_uid，全库唯一）。店主在后台「员工账号」绑、解绑；绑卡先拿芯片号绑定锁
//     （与手牌绑卡、手牌导入、技师绑工牌同一把，这里把每家门店的都拿上，按门店编号从小到大），一张卡不能既是手牌或技师工牌、又是权限卡；
//   · 点选授权人 + 6 位授权密码：系统生成、当场显示一次（照点单密码：不让自己挑，撞上别人的就等于知道了别人的），
//     库里只存 scrypt 摘要；店主在后台给人生成、重置、收回，本人在「修改密码」页自己重新生成。先点选授权人再输密码，
//     不靠密码认人（不同经理撞码、盲猜一串六位数都没用）；输错与登录共用限次（按这位授权人的账号 + 来源地址记），
//   · 手机号 + 登录密码（原来的写法）照旧：不带 mode 的请求按它；
//   · 三种都要授权人在职、岗位能授权这项（grants.ts 核对），失败记审计（卡号只记后四位）。
// 加锁：生成、收回授权密码锁这位员工一行；绑卡：芯片号绑定锁（每家门店）→ 这位员工一行。
// 版本号（Codex 审查 43ecd49）：生成、收回、绑、解绑都带上读到的 staff.auth_quick_version，锁住这一行后核对，对不上就拒绝
// （AUTH_QUICK_STALE），成了加 1。超时、断网后：原样重提（之前那次生效了，重提就对不上被拒；没生效就这一次生效），
// 或者「作废那一次」（abandonAuthQuick：版本号还是原来的就加 1，还在路上的那次再到也对不上）。所以晚到的旧请求不会覆盖后来的改动。
// 给别人管（不是本人）的，锁住目标后再核对目标账号与门店范围（modules/staff.ts 的 assertStaffManageTarget，与重置登录密码同一套）。
// 店主 2026-12-04 CQ4「这个功能先去除，暂时不用」：8.3.50 起关（@shared/grants 的 QUICK_AUTH_ENABLED）。关着时刷卡、授权密码两种方式
// 一律拒（QUICK_AUTH_OFF，不碰库、不记失败次数），不能再生成授权密码、绑权限卡；收回、解绑、作废、看状态照旧（把已有的收回来）。

import { z } from 'zod';
import { AUTH_PIN_LENGTH, QUICK_AUTH_ENABLED, type Approver, type AuthQuickStatus, type GrantPurpose } from '@shared/grants';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import { isTechSupportPosition, WCP_DISCOUNT_TIER_SHORT_LABELS, wcpDiscountTierOf } from '@shared/line-discount';
import { ROLE_LABELS } from '@shared/labels';
import { can, type Duty, type Permission, type Role } from '@shared/permissions';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { assertStaffManageTarget } from '../modules/staff';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { parse } from '../lib/validate';
import { randomPin } from '../lib/pins';
import { checkLock, clearFailures, recordFailure } from './lockout';
import { loginForAudit, resolveLogin } from './login-lookup';
import { hashPassword, verifyPassword } from './password';
import { subjectOf } from './role-permissions';

/** 核对授权人要的员工资料（算权限、写审计） */
export interface ApproverRow {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  duties: Duty[] | null;
  position: unknown;
  permissionAdjust: unknown;
  active: boolean;
}

const APPROVER_COLUMNS = (db: Db) => db`s.id, s.username, s.display_name, s.role, s.duties, s.position, s.permission_adjust, s.active`;

export const ApproverCredentials = z.preprocess(
  (raw) => (raw && typeof raw === 'object' && !('mode' in raw) ? { ...raw, mode: 'password' } : raw),
  z.discriminatedUnion(
    'mode',
    [
      z.object({
        mode: z.literal('password'),
        // 8.2.41 起写「授权人手机号」：手机号与原来的账号名都认（login-lookup.ts）
        username: z.string('请输入授权人手机号').trim().toLowerCase().min(1, '请输入授权人手机号'),
        password: z.string('请输入授权人密码').min(1, '请输入授权人密码'),
      }),
      z.object({ mode: z.literal('card'), cardUid: z.string('请刷权限卡').trim().min(1, '请刷权限卡').max(64, '没认出这张卡，请再刷一次') }),
      z.object({
        mode: z.literal('pin'),
        staffId: z.number('请先点选授权人').int().positive('请先点选授权人'),
        pin: z.string('请输入授权密码').regex(new RegExp(`^[0-9]{${AUTH_PIN_LENGTH}}$`), `授权密码是 ${AUTH_PIN_LENGTH} 位数字`),
      }),
    ],
    '请选择授权方式',
  ),
);
export type ApproverCredentialsInput = z.infer<typeof ApproverCredentials>;

/** 快捷授权关着（CQ4，8.3.50）时的拒绝 */
const quickAuthOff = (message: string) => new AppError(422, 'QUICK_AUTH_OFF', `快捷授权暂时不用了（店主 2026-12-04），${message}`);

// 没有这个人、没有授权密码时也算一次摘要，响应时间与「密码不对」差不多
let dummyHash: Promise<string> | null = null;
const dummyVerify = async (pin: string) => {
  dummyHash ??= hashPassword('yuzu-auth-pin-dummy');
  await verifyPassword(pin, await dummyHash);
};

/**
 * 核对授权人（三种方式之一），通过了返回这位员工；不通过记一次失败（与登录共用限次）、写审计、抛 403。
 * 岗位能不能授权这项、能不能本人授权由调用方（grants.ts）接着核对。
 */
export async function authenticateApprover(db: Db, input: ApproverCredentialsInput, req: { actorId: number; ip: string; purpose: GrantPurpose }): Promise<ApproverRow> {
  const fail = async (lockKey: string, who: Record<string, unknown>, reason: string, error: AppError): Promise<never> => {
    recordFailure(lockKey, req.ip);
    await writeAudit(db, { staffId: req.actorId, action: 'auth_failed', detail: { purpose: req.purpose, mode: input.mode, ...who, reason }, ip: req.ip });
    throw error;
  };
  const failed = (message: string) => new AppError(403, 'AUTH_FAILED', message);
  const inactive = () => failed('授权人账号已停用');
  if (input.mode !== 'password' && !QUICK_AUTH_ENABLED) throw quickAuthOff('请输授权人手机号与登录密码');

  if (input.mode === 'password') {
    // 授权人的手机号或原来的账号名；输错限次按认出来的账号记（与登录共用一份计数）
    const target = await resolveLogin(db, input.username);
    const lockKey = target?.username ?? input.username;
    checkLock(lockKey, req.ip);
    const [row] = target ? await db<(ApproverRow & { passwordHash: string })[]>`SELECT ${APPROVER_COLUMNS(db)}, s.password_hash FROM staff s WHERE s.id = ${target.id}` : [];
    const ok = row ? await verifyPassword(input.password, row.passwordHash) : false;
    const who = { username: loginForAudit(input.username) };
    if (!row || !ok) return fail(lockKey, who, !row ? 'unknown_user' : 'bad_password', failed('授权人手机号或密码不正确'));
    if (!row.active) return fail(lockKey, who, 'inactive', inactive());
    clearFailures(lockKey, req.ip);
    const { passwordHash: _hash, ...approver } = row;
    return approver;
  }

  if (input.mode === 'pin') {
    const [row] = await db<(ApproverRow & { authPinHash: string | null; system: boolean })[]>`
      SELECT ${APPROVER_COLUMNS(db)}, s.auth_pin_hash, s.system FROM staff s WHERE s.id = ${input.staffId}`;
    // 输错限次按这位授权人的账号记（与登录、手机号 + 密码的授权共用一份计数）
    const lockKey = row?.username ?? `auth-pin:${input.staffId}`;
    checkLock(lockKey, req.ip);
    const who = { approverId: input.staffId };
    if (!row || row.system) {
      await dummyVerify(input.pin);
      return fail(lockKey, who, 'unknown_user', failed('授权密码不正确'));
    }
    if (!row.authPinHash) {
      await dummyVerify(input.pin);
      return fail(lockKey, who, 'no_pin', failed(`「${row.displayName}」还没有授权密码，请刷权限卡，或用「其他方式」输手机号与登录密码`));
    }
    if (!(await verifyPassword(input.pin, row.authPinHash))) return fail(lockKey, who, 'bad_pin', failed('授权密码不正确'));
    if (!row.active) return fail(lockKey, who, 'inactive', inactive());
    clearFailures(lockKey, req.ip);
    const { authPinHash: _hash, system: _system, ...approver } = row;
    return approver;
  }

  // 刷权限卡：读卡器给的芯片号（大小写、空格、分隔符照手牌的写法整理）
  const uid = normalizeCardUid(input.cardUid);
  const lockKey = `auth-card:${uid}`;
  checkLock(lockKey, req.ip);
  const who = { card: `…${uid.slice(-4)}` };
  const [row] = CARD_UID_PATTERN.test(uid) ? await db<ApproverRow[]>`SELECT ${APPROVER_COLUMNS(db)} FROM staff s WHERE s.auth_card_uid = ${uid} AND NOT s.system` : [];
  if (!row) return fail(lockKey, who, 'unknown_card', failed('这张卡没有绑授权人（权限卡由店主在后台「员工账号」里绑）'));
  if (!row.active) return fail(lockKey, { ...who, approverId: row.id }, 'inactive', inactive());
  clearFailures(lockKey, req.ip);
  return row;
}

/** 这位员工在不在当前门店上班（没登记门店的算默认门店的，同员工名单的口径） */
const inCurrentStore = (db: Db) => {
  const store = currentStoreId();
  return db`(EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND x.store_id = ${store})
    OR (NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) AND ${store}::bigint = ${DEFAULT_STORE_ID}::bigint))`;
};

/**
 * 授权弹窗里点选的授权人：本店在职、能授权这项（岗位权限 permission）的人；excludeId（不能由本人授权的用途）不列。
 * excludeTechSupport（WCP-D7）：收银优惠当场授权默认不列技术支持部（tech.lead / tech.staff）。
 * 只给名字、岗位、有没有授权密码与权限卡，不给芯片号。按岗位从高到低、再按名字。
 */
export async function listApprovers(db: Db, permission: Permission, excludeId: number | null, opts: { excludeTechSupport?: boolean } = {}): Promise<Approver[]> {
  const rows = await db<(ApproverRow & { hasPin: boolean; hasCard: boolean })[]>`
    SELECT ${APPROVER_COLUMNS(db)}, s.auth_pin_hash IS NOT NULL AS has_pin, s.auth_card_uid IS NOT NULL AS has_card
    FROM staff s
    WHERE s.active AND NOT s.system AND s.role NOT IN ('tablet', 'room_terminal') AND ${inCurrentStore(db)}
    ORDER BY (s.role = 'owner') DESC, s.display_name, s.id`;
  const out: Approver[] = [];
  for (const r of rows) {
    if (r.id === excludeId) continue;
    const pos = typeof r.position === 'string' ? r.position : null;
    if (opts.excludeTechSupport && isTechSupportPosition(pos)) continue;
    if (!can(await subjectOf(db, r), permission)) continue;
    const roleLabel = opts.excludeTechSupport ? WCP_DISCOUNT_TIER_SHORT_LABELS[wcpDiscountTierOf({ role: r.role, position: pos })] : (ROLE_LABELS[r.role] ?? r.role);
    out.push({ id: r.id, name: r.displayName, roleLabel, hasPin: r.hasPin, hasCard: r.hasCard });
  }
  return out;
}

export async function authQuickStatus(db: Db, staffId: number): Promise<AuthQuickStatus> {
  const [row] = await db<{ pinSetAt: string | null; hasCard: boolean; version: number }[]>`
    SELECT auth_pin_updated_at AS pin_set_at, auth_card_uid IS NOT NULL AS has_card, auth_quick_version AS version FROM staff WHERE id = ${staffId}`;
  return { hasPin: !!row?.pinSetAt, pinSetAt: row?.pinSetAt ? new Date(row.pinSetAt).toISOString() : null, hasCard: row?.hasCard ?? false, version: row?.version ?? 0 };
}

/** 谁在改：本人改自己的（「修改密码」页）不核对目标；给别人管的要核对目标账号与门店范围 */
export type AuthQuickBy = 'self' | 'manager';

const VersionInput = z.object({ version: z.number('请刷新后再试（缺版本号）').int().min(0) });
type LockedStaff = { active: boolean; system: boolean; role: Role; displayName: string; authCardUid: string | null; hasPin: boolean; version: number };

/** 锁这位员工一行，核对版本号与（给别人管的）目标；不核对在职（解绑、收回、作废对停用的也能做） */
async function lockAuthQuick(tx: Tx, staffId: number, version: number, ctx: OpContext, by: AuthQuickBy): Promise<LockedStaff> {
  const [s] = await tx<LockedStaff[]>`
    SELECT active, system, role, display_name, auth_card_uid, auth_pin_hash IS NOT NULL AS has_pin, auth_quick_version AS version
    FROM staff WHERE id = ${staffId} FOR UPDATE`;
  if (!s || s.system) throw notFound('员工不存在');
  if (by === 'manager') await assertStaffManageTarget(tx, ctx.actor, staffId);
  if (s.version !== version) {
    throw conflict('AUTH_QUICK_STALE', `${s.displayName}的授权密码、权限卡刚刚改过（也可能是之前那次已经生效），已经是新的状态；请看清现在的情况再操作`);
  }
  return s;
}

/** 生成授权密码、绑卡还要：在职、不是点餐平板与包房终端（设备账号） */
function assertIssuable(s: LockedStaff, what: string) {
  if (!s.active) throw new AppError(422, 'STAFF_INACTIVE', `这位员工已停用，不能${what}`);
  if (s.role === 'tablet') throw new AppError(422, 'NOT_FOR_TABLET', `「点餐平板」是设备账号，不能${what}`);
  if (s.role === 'room_terminal') throw new AppError(422, 'NOT_FOR_TABLET', `「包房终端」是设备账号，不能${what}`);
}

/** 给一位员工生成（或重置）授权密码，返回这一次的密码（只在这里出现一次，库里只有摘要）；旧密码马上失效 */
export async function setAuthPin(deps: Deps, staffId: number, raw: unknown, ctx: OpContext, by: AuthQuickBy): Promise<{ pin: string; setAt: string; version: number }> {
  if (!QUICK_AUTH_ENABLED) throw quickAuthOff('不能再生成授权密码（已有的可以收回）');
  const { version } = parse(VersionInput, raw ?? {});
  const pin = randomPin();
  const hash = await hashPassword(pin);
  const done = await deps.sql.begin(async (tx) => {
    const s = await lockAuthQuick(tx, staffId, version, ctx, by);
    assertIssuable(s, '生成授权密码');
    const [row] = await tx<{ setAt: string; version: number }[]>`
      UPDATE staff SET auth_pin_hash = ${hash}, auth_pin_updated_at = now(), auth_quick_version = auth_quick_version + 1, updated_at = now()
      WHERE id = ${staffId} RETURNING auth_pin_updated_at AS set_at, auth_quick_version AS version`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'auth_pin_set',
      targetType: 'staff',
      targetId: staffId,
      detail: { summary: `${by === 'self' ? '自己重新生成' : `给${s.displayName}生成`}授权密码` },
      ip: ctx.ip,
    });
    return { setAt: new Date(row!.setAt).toISOString(), version: row!.version };
  });
  return { pin, ...done };
}

/** 收回一位员工的授权密码（之后不能再点选他输密码授权）；本来就没有的照样算成功（版本号不变） */
export async function clearAuthPin(deps: Deps, staffId: number, raw: unknown, ctx: OpContext): Promise<AuthQuickStatus> {
  const { version } = parse(VersionInput, raw ?? {});
  await deps.sql.begin(async (tx) => {
    const s = await lockAuthQuick(tx, staffId, version, ctx, 'manager');
    if (!s.hasPin) return;
    await tx`UPDATE staff SET auth_pin_hash = NULL, auth_pin_updated_at = NULL, auth_quick_version = auth_quick_version + 1, updated_at = now() WHERE id = ${staffId}`;
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'auth_pin_cleared', targetType: 'staff', targetId: staffId, detail: { summary: `收回${s.displayName}的授权密码` }, ip: ctx.ip });
  });
  return authQuickStatus(deps.sql, staffId);
}

/**
 * 作废还没回音的那一次（超时、断网后不想原样重提时）：版本号还是那次带的，就加 1——那次请求晚到也对不上、不会生效；
 * 已经变了（那次生效了，或者别人改过）就不动。都返回现在的状态，页面按它显示。
 */
export async function abandonAuthQuick(deps: Deps, staffId: number, raw: unknown, ctx: OpContext, by: AuthQuickBy): Promise<AuthQuickStatus & { voided: boolean }> {
  const { version } = parse(VersionInput, raw ?? {});
  const voided = await deps.sql.begin(async (tx) => {
    const [s] = await tx<{ system: boolean; displayName: string; version: number }[]>`
      SELECT system, display_name, auth_quick_version AS version FROM staff WHERE id = ${staffId} FOR UPDATE`;
    if (!s || s.system) throw notFound('员工不存在');
    if (by === 'manager') await assertStaffManageTarget(tx, ctx.actor, staffId);
    if (s.version !== version) return false;
    await tx`UPDATE staff SET auth_quick_version = auth_quick_version + 1, updated_at = now() WHERE id = ${staffId}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'auth_quick_abandoned',
      targetType: 'staff',
      targetId: staffId,
      detail: { summary: `作废${by === 'self' ? '自己' : s.displayName}授权密码 / 权限卡没回音的那一次操作`, version },
      ip: ctx.ip,
    });
    return true;
  });
  return { ...(await authQuickStatus(deps.sql, staffId)), voided };
}

/**
 * 芯片号绑定锁，每家门店都拿（按门店编号从小到大）：权限卡不分门店，要和每家门店的手牌、技师工牌互斥
 * （手牌绑卡、导入、技师绑工牌只拿自己门店的那把，lib/card-bindings.ts）
 */
async function lockAllCardBindings(tx: Tx) {
  const stores = await tx<{ id: number }[]>`SELECT id FROM stores ORDER BY id`;
  for (const s of stores) await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`yuzu.card_bindings:${s.id}`}, 0))`;
}

/** 这个芯片号已经是哪家门店的手牌、技师工牌或万能卡（不能再当权限卡），没有为 null */
export async function cardTakenElsewhere(db: Db, uid: string): Promise<string | null> {
  const [tag] = await db<{ code: string }[]>`SELECT code FROM hand_tags WHERE card_uid = ${uid} LIMIT 1`;
  if (tag) return `手牌 ${tag.code} 的芯片`;
  const [tech] = await db<{ techNo: string; name: string }[]>`SELECT tech_no, name FROM technicians WHERE card_uid = ${uid} LIMIT 1`;
  if (tech) return `技师 ${tech.techNo} 号 ${tech.name} 的工牌`;
  const [master] = await db<{ code: string; name: string }[]>`SELECT code, name FROM master_hand_tags WHERE card_uid = ${uid} AND deleted_at IS NULL LIMIT 1`;
  return master ? `万能卡 ${master.code}${master.name ? `（${master.name}）` : ''} 的芯片` : null;
}

const CardInput = VersionInput.extend({ cardUid: z.string('请刷卡或输入芯片号').trim().max(64, '芯片号太长').nullable() });

/** 给一位员工绑 / 解绑（cardUid 为 null）权限卡；一张卡只绑一个人，不能是手牌或技师工牌。解绑停用的员工也能解（卡收回来给别人用） */
export async function bindAuthCard(deps: Deps, staffId: number, raw: unknown, ctx: OpContext): Promise<AuthQuickStatus> {
  const input = parse(CardInput, raw);
  const uid = input.cardUid ? normalizeCardUid(input.cardUid) : null;
  if (uid !== null && !CARD_UID_PATTERN.test(uid)) throw badRequest('芯片号要是 4–32 位数字或字母');
  if (uid !== null && !QUICK_AUTH_ENABLED) throw quickAuthOff('不能再绑权限卡（已绑的可以解绑）');
  try {
    await deps.sql.begin(async (tx) => {
      await lockAllCardBindings(tx);
      const s = await lockAuthQuick(tx, staffId, input.version, ctx, 'manager');
      if (uid) assertIssuable(s, '绑权限卡');
      if (s.authCardUid === uid) return;
      if (uid) {
        const taken = await cardTakenElsewhere(tx, uid);
        if (taken) throw conflict('CARD_TAKEN', `这张卡是${taken}，不能当权限卡`);
        const [other] = await tx<{ displayName: string }[]>`SELECT display_name FROM staff WHERE auth_card_uid = ${uid} AND id <> ${staffId}`;
        if (other) throw conflict('AUTH_CARD_TAKEN', `这张卡已经是${other.displayName}的权限卡，先在那位员工上解绑`);
      }
      await tx`UPDATE staff SET auth_card_uid = ${uid}, auth_quick_version = auth_quick_version + 1, updated_at = now() WHERE id = ${staffId}`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: uid ? 'auth_card_bound' : 'auth_card_unbound',
        targetType: 'staff',
        targetId: staffId,
        detail: { summary: `${uid ? '给' : '解绑'}${s.displayName}${uid ? `绑权限卡（尾号 ${uid.slice(-4)}）` : '的权限卡'}` },
        ip: ctx.ip,
      });
    });
  } catch (e) {
    if (isUniqueViolation(e, 'staff_auth_card_uid_uq')) throw conflict('AUTH_CARD_TAKEN', '这张卡已经是别人的权限卡，先在那位员工上解绑');
    throw e;
  }
  return authQuickStatus(deps.sql, staffId);
}
