import { createHash, randomBytes } from 'node:crypto';
import { permissionsOf, VERIFIED_POSITION_PERMISSIONS, type Duty, type Role } from '@shared/permissions';
import type { Db } from '../db';
import type { Actor } from '../lib/context';
import { DEFAULT_STORE_ID } from '../lib/store-context';
import { knownPermissions, overridesOf, positionFrom, sanitizeAdjust } from './role-permissions';

export const SESSION_COOKIE = 'yuzu_sid';

/** 正常会话令牌由 randomBytes(32).toString('base64url') 生成，严格 43 位 base64url（无填充） */
const SESSION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** 在查库前 O(1) 过滤畸形/超长 Cookie（先比长度，超长串连正则都不跑） */
export const isValidSessionTokenFormat = (token: string): boolean => token.length === 43 && SESSION_TOKEN_RE.test(token);

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
/** 会话令牌的摘要（换门店时按它找会话） */
export const hashSessionToken = hashToken;
/** 哪一处登录的短标记（记在账单明细上，分得清同一个账号的两处登录）：再摘要一次、只取 16 位，认不回令牌，也对不上会话表 */
export const loginMark = (token: string) => hashToken(`login:${hashToken(token)}`).slice(0, 16);

/**
 * 建会话。门店定在登录这一刻最近用过的那家（SP09、MD23，店主 2026-12-25 已定）：之后同一个账号在别处换门店，这一处不跟着变。
 * 一家都进不了的记空，由 resolveSession 当没登录
 */
export async function createSession(db: Db, staffId: number, ttlHours: number, meta: { ip?: string; userAgent?: string }): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db`
    INSERT INTO sessions (token_hash, staff_id, expires_at, ip, user_agent, store_id)
    VALUES (${hashToken(token)}, ${staffId}, now() + make_interval(hours => ${ttlHours}),
            ${meta.ip ?? null}, ${meta.userAgent?.slice(0, 200) ?? null},
            (SELECT ${storeIdsOf(db)}[1] FROM staff st WHERE st.id = ${staffId}))`;
  return token;
}

/** 拼一个账号（Actor）要读的列：权限按店主在后台调整后的岗位权限现算，能进的门店按最近用过的排 */
type ActorRow = Actor & {
  active: boolean;
  overrides: unknown;
  positionOverrides: unknown;
  suggested: string[] | null;
  inCatalog: boolean;
  permissionAdjust: unknown;
  financeHides: unknown;
  storeIds: number[];
  selfChosen: boolean;
};
const actorColumns = (db: Db) => db`
  st.id, st.username, st.display_name, st.role, st.duties, st.must_change_password, st.active,
  st.position, st.permission_adjust, st.needs_position, st.position_chosen_at IS NOT NULL AS self_chosen,
  (SELECT value FROM settings WHERE key = 'role_permissions') AS overrides,
  (SELECT value FROM settings WHERE key = 'position_permissions') AS position_overrides,
  (SELECT array_agg(ps.permission) FROM position_suggestions ps WHERE ps.position_key = st.position) AS suggested,
  EXISTS (SELECT 1 FROM position_catalog pc WHERE pc.key = st.position AND NOT pc.all_permissions) AS in_catalog,
  (SELECT value FROM settings WHERE key = 'finance_hides_marketing_cost') AS finance_hides,
  ${storeIdsOf(db)} AS store_ids`;

function actorOf(row: ActorRow, preferredStoreId: number | null): Actor {
  const role = row.role as Role;
  const duties = (row.duties ?? []) as Duty[];
  const position = positionFrom(row.position);
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role,
    duties,
    mustChangePassword: row.mustChangePassword,
    position,
    needsPosition: row.needsPosition === true,
    // 按店主在后台调整后的岗位权限（每次请求重新计算，改完立即生效）
    // 「有财务职责的账号看不到营销成本」（HY14）没设过的按默认（是）
    permissions: permissionsOf(
      { role, duties, position, adjust: sanitizeAdjust(row.permissionAdjust) },
      overridesOf(row.overrides, row.positionOverrides, position && row.inCatalog ? { [position]: knownPermissions(row.suggested ?? []) } : undefined),
      {
        financeExclusion: row.financeHides !== false,
      },
      // 自己选的岗位、后台还没核实：管账号与权限的两项不生效（8.2.45）
    ).filter((p) => !(row.selfChosen && VERIFIED_POSITION_PERMISSIONS.includes(p))),
    storeId: effectiveStore(preferredStoreId, (row.storeIds ?? []).map(Number)),
  };
}

/**
 * 会话还没定门店（MD23 之前就登录着的），或定的那家进不去了：改记能进的第一家，之后不再跟着这个账号别处换店变。
 * 只在还是刚才读到的那个值时改：几个请求同时来、或正好撞上换店，后到的等在这一行上，醒来看到已经改过就不盖，
 * 并拿回库里最终那一家。撞上退出登录时改不到行，这一次请求照能进的第一家处理完
 */
async function pinStore(db: Db, tokenHash: string, seen: number | null, storeId: number): Promise<number> {
  const [row] = await db<{ storeId: number }[]>`
    UPDATE sessions SET store_id = CASE WHEN store_id IS NOT DISTINCT FROM ${seen}::bigint THEN ${storeId}::bigint ELSE store_id END
    WHERE token_hash = ${tokenHash} RETURNING store_id`;
  return row?.storeId ?? storeId;
}

/** 校验会话并返回库里是否存在未过期会话行（用于区分「真无效/已登出/已过期令牌」与「门店或员工临时停用，恢复后应立即生效」） */
export async function resolveSessionOutcome(db: Db, token: string, ttlHours: number): Promise<{ actor: Actor | null; rowFound: boolean }> {
  const rows = await db<(ActorRow & { tokenHash: string; stale: boolean; sessionStoreId: number | null })[]>`
    SELECT s.token_hash, s.last_seen_at < now() - interval '1 minute' AS stale, s.store_id AS session_store_id, ${actorColumns(db)}
    FROM sessions s JOIN staff st ON st.id = s.staff_id
    WHERE s.token_hash = ${hashToken(token)} AND s.expires_at > now()`;
  const row = rows[0];
  if (!row) return { actor: null, rowFound: false };
  if (!row.active) return { actor: null, rowFound: true };
  const storeIds = (row.storeIds ?? []).map(Number);
  // 挂的门店都停用了：不再落到本店（8.1.52），当作没登录；会话记的门店也不动，门店恢复后照常
  if (!storeIds.length) return { actor: null, rowFound: true };
  if (row.stale) {
    await db`
      UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(hours => ${ttlHours})
      WHERE token_hash = ${row.tokenHash}`;
  }
  const pinned = row.sessionStoreId != null && storeIds.includes(row.sessionStoreId);
  return { actor: actorOf(row, pinned ? row.sessionStoreId : await pinStore(db, row.tokenHash, row.sessionStoreId, storeIds[0]!)), rowFound: true };
}

/** 校验会话；有效时顺延过期时间（滑动过期，最多每分钟写一次）；门店没定或进不去了的就在这里定住。 */
export async function resolveSession(db: Db, token: string, ttlHours: number): Promise<Actor | null> {
  return (await resolveSessionOutcome(db, token, ttlHours)).actor;
}

/**
 * 不经浏览器会话、按员工编号现拼一个账号（8.1.31 采购商城的服务端调用，docs/MALL_V8131.md 第 2 节）：每次请求都重查，
 * 员工在 ERP 停用、改了权限马上生效。停用或不存在的为空；storeIds 是能进的门店（按最近用过的排）。
 * preferredStoreId 给了且能进就用它，不然用能进的第一家（与会话一样）。
 */
export async function resolveStaffActor(db: Db, staffId: number, preferredStoreId: number | null): Promise<{ actor: Actor; storeIds: number[] } | null> {
  const rows = await db<ActorRow[]>`SELECT ${actorColumns(db)} FROM staff st WHERE st.id = ${staffId}`;
  const row = rows[0];
  if (!row || !row.active || !(row.storeIds ?? []).length) return null;
  return { actor: actorOf(row, preferredStoreId), storeIds: (row.storeIds ?? []).map(Number) };
}

/**
 * 员工能进的门店（8.0.22，docs/MULTISTORE_V8022.md 第 2 节），按「最近用过的在前、再按排序」：
 * 店主是全部启用的门店；别人是挂着的、启用的门店；没挂任何门店的按本店算。
 */
export function storeIdsOf(db: Db) {
  return db`(
    CASE WHEN st.role = 'owner' THEN
      (SELECT coalesce(array_agg(x.id ORDER BY ss2.last_used_at DESC NULLS LAST, x.sort_order, x.id), '{}')
       FROM stores x LEFT JOIN staff_stores ss2 ON ss2.store_id = x.id AND ss2.staff_id = st.id WHERE x.active)
    ELSE
      coalesce(
        (SELECT array_agg(x.id ORDER BY ss.last_used_at DESC NULLS LAST, x.sort_order, x.id)
         FROM staff_stores ss JOIN stores x ON x.id = ss.store_id AND x.active WHERE ss.staff_id = st.id),
        CASE WHEN EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = st.id) THEN '{}'::bigint[] ELSE ARRAY[${DEFAULT_STORE_ID}]::bigint[] END)
    END)`;
}

/**
 * 会话里选的门店还能进就用它；不然用能进的第一家（最近用过的），会话解析时随即改记这一家（pinStore）。
 * 一家都进不了的（挂的门店都停用了）不再落到本店（8.1.52 后端评估第 7 节：会串店）——会话解析、商城认人直接当作没登录，
 * 登录时拒绝（NO_STORE）；这里的兜底只给没有门店信息的调用方。
 */
export function effectiveStore(sessionStoreId: number | null, storeIds: number[]): number {
  if (sessionStoreId != null && storeIds.includes(Number(sessionStoreId))) return Number(sessionStoreId);
  return storeIds[0] ?? DEFAULT_STORE_ID;
}

export async function destroySession(db: Db, token: string): Promise<void> {
  await db`DELETE FROM sessions WHERE token_hash = ${hashToken(token)}`;
}

export async function destroyStaffSessions(db: Db, staffId: number, exceptToken?: string): Promise<void> {
  if (exceptToken) {
    await db`DELETE FROM sessions WHERE staff_id = ${staffId} AND token_hash <> ${hashToken(exceptToken)}`;
  } else {
    await db`DELETE FROM sessions WHERE staff_id = ${staffId}`;
  }
}

export async function purgeExpiredSessions(db: Db): Promise<void> {
  await db`DELETE FROM sessions WHERE expires_at < now() - interval '1 day'`;
}
