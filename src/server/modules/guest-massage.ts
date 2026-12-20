// 对客按摩双 APK（包房按摩 / 休息按摩，店主 2026-12-19 方式 C + 2026-12-20 实时钟房同步与二次确认加钟）：
//   · 独立路由组 /api/room-terminal/guest-massage/*（复用包房终端设备 Cookie 作用域 /api/room-terminal，与现有座位屏 /api/room-terminal/seat 互不干扰）；
//   · 同房间多 APK 共存：支持包房按摩（com.yuzu.roommassage）与休息按摩（com.yuzu.loungemassage）共享同一间房的终端绑定（yuzu_gm_space Cookie）；
//   · 实时钟房同步：GET /api/room-terminal/guest-massage/live 长轮询，≤ 0.5 秒自动推送全量在岗/上钟中/即将上班（≤ 10 分钟）挂牌技师、下班移除与改价；
//   · 下单前强制由员工刷固定权限卡（massage_unlock_cards）解锁，签发一次性短时凭证（guest_massage_unlocks）；
//   · 方式 C + 预约与加钟：
//       - 首次下单仅整项下单（quantity = 1）；支持正在上钟与即将上班（≤ 10 分钟）技师提前下单预约（可选 scheduledAt）；
//       - 休息按摩直连床位空闲/排下一钟挂账派钟（postChargesTx + seat_orders），远期预约或即将上班技师 0.5 秒推送康美「项目安排」；
//       - 包房按摩暂不扣账，0.5 秒实时推送至康美「项目安排」一键带入排房出单；
//       - 二次确认加钟（POST /api/room-terminal/guest-massage/extend）：必须再次由服务员刷权限卡解锁 + 客人刷手牌，严格按后台 singleClockMaxMinutes（默认 70 分钟）
//         与 clock_kind 区分加单钟/加双钟动态算价，实时挂账顺延钟单时长，并 0.5 秒双向推送康美与全店对客屏。

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { defaultTier, type ClockKind } from '@shared/catalog';
import { EXTEND_MODES, itemClockCategory, plannedEndIso, quoteExtension, type ExtendMode } from '@shared/clockroom';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import {
  GUEST_MASSAGE_CANCEL_REASON_MAX,
  GUEST_MASSAGE_CATALOG_LIVE_WAIT_SECONDS,
  GUEST_MASSAGE_CONFIG_KEY,
  GUEST_MASSAGE_LIVE_WAIT_SECONDS,
  GUEST_MASSAGE_MODES,
  GUEST_MASSAGE_UNLOCK_TTL_MAX,
  GUEST_MASSAGE_UNLOCK_TTL_MIN,
  normalizeGuestMassageConfig,
  type GuestMassageActiveSession,
  type GuestMassageAdminView,
  type GuestMassageCatalogLivePayload,
  type GuestMassageConfig,
  type GuestMassageDeskOrder,
  type GuestMassageLivePayload,
  type GuestMassageMode,
  type GuestMassageOrderKind,
  type GuestMassageOrderView,
  type GuestMassageTagCheck,
  type GuestMassageUnlockView,
  type MassageUnlockCardRow,
} from '@shared/guest-massage';
import { ROLE_LABELS } from '@shared/labels';
import { can } from '@shared/permissions';
import { isLobbyBusinessType } from '@shared/room-center';
import { DEVICE_KEY_PATTERN, maskTag, ROOM_TERMINAL_DEVICE_COOKIE } from '@shared/room-terminal';
import { isTechnicianBusinessType, spaceLabel } from '@shared/spaces';
import { canServe, tierFor } from '@shared/technicians';
import { isUniqueViolation, type Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { lockCardBindings } from '../lib/card-bindings';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { saveRuleSetting } from '../lib/rule-settings';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { idParam, parse, positiveCents } from '../lib/validate';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, loadBills, lockVisits, runIdempotent, setTxTimeouts } from './frontdesk';
import { readBlobBuffer } from './blobs';
import { busySessionOf, loadClockroomRules, lockQueue, offStatus, statusMap } from './clockroom';
import { extensionLine } from './clockroom-extend';
import {
  findUpcomingShiftWindow,
  guestMassageCatalogStamp,
  guestMassageView,
  loadExtendableSessions,
  loadGuestMassageConfig,
  type BoundSpaceInfo,
  type UpcomingShiftHit,
} from './guest-massage-catalog';
import {
  GUEST_MASSAGE_CATALOG_RECHECK_MS,
  GUEST_MASSAGE_LIVE_RECHECK_MS,
  waitForGuestMassageCatalogChange,
  waitForGuestMassageChange,
  wakeGuestMassageCatalogWatchers,
  wakeGuestMassageWatchers,
} from './guest-massage-live';
import { itemCategoryOptions } from './item-room-groups';
import { loadPricedItems, priceLine } from './pricing';
import { groupDispatchOf } from './room-dispatch';
import { bindDevice, bindOptions, bindWindowOf, deviceOf, requireBound, type Bound } from './room-terminal';
import { loadTechnicianRules, loadTechnicians } from './technicians';

export { guestMassageView, loadGuestMassageConfig };

/** 同房双 APK 共绑 Cookie（不踢掉另一只 APK 或包房终端），只发给 /api/room-terminal 路径 */
export const GUEST_MASSAGE_COBIND_COOKIE = 'yuzu_gm_space';
const COBIND_COOKIE_DAYS = 365;
const COBIND_PATTERN = /^(\d+):([0-9a-f]{32})$/;
const UNLOCK_TOKEN_PATTERN = /^[0-9a-f]{64}$/;
const GUEST_ROOM_TYPE = '客房';
const MAX_SCHEDULE_AHEAD_MS = 12 * 60 * 60_000;
const MAX_SCHEDULE_PAST_MS = 5 * 60_000;

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');
const maskCardUid = (uid: string) => (uid.length <= 4 ? uid : `••••${uid.slice(-4)}`);

const staffInStore = (db: Db, store: number) => db`(EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND x.store_id = ${store})
  OR (NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) AND ${store}::bigint = ${DEFAULT_STORE_ID}::bigint))`;

const CardUidInput = z.string('请刷卡').transform(normalizeCardUid).pipe(z.string().regex(CARD_UID_PATTERN, '没读清这张卡：请贴近读卡器感应区再刷一次'));
const ModeSchema = z.enum(GUEST_MASSAGE_MODES, '按摩模式不正确');

// ───────────────────────── 终端绑定与同房共存 ─────────────────────────

/** 读这台对客按摩 APK 绑定的空间：优先标准终端 Cookie，其次同房共绑 Cookie（yuzu_gm_space） */
async function resolveBoundSpace(db: Db, req: FastifyRequest): Promise<BoundSpaceInfo> {
  const actor = req.actor;
  const store = currentStoreId();
  let bound: Bound | null = null;
  try {
    bound = await requireBound(db, actor, deviceOf(req));
  } catch {
    bound = null;
  }
  if (!bound) {
    const raw = req.cookies[GUEST_MASSAGE_COBIND_COOKIE];
    const m = raw ? COBIND_PATTERN.exec(raw) : null;
    if (m) {
      const tid = Number(m[1]);
      const prefix = m[2]!;
      const [row] = await db<{ id: number; spaceId: number; note: string; deviceHash: string | null }[]>`
        SELECT id, space_id, note, device_hash FROM room_terminals
        WHERE id = ${tid} AND staff_id = ${actor.id} AND store_id = ${store} AND active`;
      if (row?.deviceHash && row.deviceHash.length >= 32) {
        const expected = Buffer.from(row.deviceHash.slice(0, 32), 'utf8');
        const actual = Buffer.from(prefix, 'utf8');
        if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
          bound = { id: Number(row.id), spaceId: Number(row.spaceId), note: row.note, byDevice: true };
        }
      }
    }
  }
  if (!bound) throw conflict('TERMINAL_NOT_BOUND', '这台设备还没绑房间 / 床位：请用终端号登录后选定房间或床位');
  const [sp] = await db<{ code: string; displayName: string; businessType: string }[]>`
    SELECT coalesce(bed_no, code) AS code, display_name, business_type FROM spaces WHERE id = ${bound.spaceId} AND store_id = ${store}`;
  if (!sp) throw conflict('TERMINAL_NOT_BOUND', '绑定的房间已不存在，请重新绑定');
  const label = isLobbyBusinessType(sp.businessType) ? sp.code : spaceLabel(sp.code, sp.displayName);
  return { ...bound, code: sp.code, label, businessType: sp.businessType };
}

const GuestBindInput = z.object({
  deviceKey: z.string('缺少设备钥匙，请刷新后重试').regex(DEVICE_KEY_PATTERN, '设备钥匙不正确，请刷新后重试'),
  spaceId: z.number('请选择房号 / 床位').int().positive('请选择房号 / 床位'),
  replace: z.boolean().default(false),
  /** 同终端号下已有终端绑在这间房时共绑（不踢掉另一只 APK 或包房终端） */
  coBind: z.boolean().default(true),
});

/** 对客按摩 APK 绑房：支持技师房、休息大厅床位与客房；同终端号已在用的房间默认共绑，互不踢出 */
async function bindGuestMassageDevice(deps: Deps, req: FastifyRequest, reply: FastifyReply, raw: unknown, ctx: OpContext): Promise<{ mode: 'primary' | 'cobind' }> {
  const input = parse(GuestBindInput, raw);
  const bindable = await bindWindowOf(deps.sql, req);
  const store = currentStoreId();
  const actor = ctx.actor;
  const setCookie = (name: string, value: string) =>
    reply.setCookie(name, value, {
      httpOnly: true,
      sameSite: 'strict',
      secure: req.protocol === 'https' || deps.config.cookieSecure,
      path: '/api/room-terminal',
      maxAge: COBIND_COOKIE_DAYS * 86_400,
    });

  if (input.coBind && !input.replace && actor.role === 'room_terminal' && bindable.secondsLeft > 0) {
    const [existing] = await deps.sql<{ id: number; spaceId: number; deviceHash: string | null }[]>`
      SELECT id, space_id, device_hash FROM room_terminals
      WHERE space_id = ${input.spaceId} AND staff_id = ${actor.id} AND store_id = ${store} AND active AND device_hash IS NOT NULL
      ORDER BY id DESC LIMIT 1`;
    if (existing?.deviceHash && existing.deviceHash.length >= 32) {
      const [sp] = await deps.sql<{ businessType: string; active: boolean; deleted: boolean }[]>`
        SELECT business_type, active, deleted_at IS NOT NULL AS deleted FROM spaces WHERE id = ${input.spaceId} AND store_id = ${store}`;
      if (
        sp &&
        sp.active &&
        !sp.deleted &&
        (isTechnicianBusinessType(sp.businessType) || isLobbyBusinessType(sp.businessType) || sp.businessType === GUEST_ROOM_TYPE || (await groupDispatchOf(deps.sql, input.spaceId)))
      ) {
        setCookie(GUEST_MASSAGE_COBIND_COOKIE, `${Number(existing.id)}:${existing.deviceHash.slice(0, 32)}`);
        return { mode: 'cobind' };
      }
    }
  }

  const key = await bindDevice(deps, { deviceKey: input.deviceKey, spaceId: input.spaceId, replace: input.replace }, ctx, bindable, req.cookies[ROOM_TERMINAL_DEVICE_COOKIE] ?? null, {
    allowGuestRooms: true,
  });
  setCookie(ROOM_TERMINAL_DEVICE_COOKIE, key);
  reply.clearCookie(GUEST_MASSAGE_COBIND_COOKIE, { path: '/api/room-terminal' });
  return { mode: 'primary' };
}

// ───────────────────────── 配置写入 ─────────────────────────

const ConfigInput = z.object({
  roomGroups: z.array(z.string().trim().min(1).max(20)).max(40).default([]),
  loungeGroups: z.array(z.string().trim().min(1).max(20)).max(40).default([]),
  unlockTtlSeconds: z.number().int().min(GUEST_MASSAGE_UNLOCK_TTL_MIN).max(GUEST_MASSAGE_UNLOCK_TTL_MAX).default(60),
  showPriceOnConfirm: z.boolean().default(true),
});

export async function saveGuestMassageConfig(deps: Deps, raw: unknown, ctx: OpContext): Promise<GuestMassageConfig> {
  const input = parse(ConfigInput, raw);
  const saved = await saveRuleSetting(
    deps.sql,
    GUEST_MASSAGE_CONFIG_KEY,
    (tx) => loadGuestMassageConfig(tx),
    () => normalizeGuestMassageConfig(input),
    ctx,
  );
  wakeGuestMassageCatalogWatchers();
  return saved;
}

// ───────────────────────── 员工固定权限卡管理（后台） ─────────────────────────

const BindUnlockCardInput = z.object({
  staffId: z.number('请选择员工').int().positive('请选择员工'),
  cardUid: CardUidInput,
  label: z.string().trim().max(40, '卡片备注最多 40 个字').default(''),
});

export async function listGuestMassageAdmin(deps: Deps, actor: Actor): Promise<GuestMassageAdminView> {
  const { sql } = deps;
  const store = currentStoreId();
  const [config, allGroups, cardRows, staffRows] = await Promise.all([
    loadGuestMassageConfig(sql),
    itemCategoryOptions(sql),
    sql<
      {
        id: number;
        staffId: number;
        staffName: string;
        staffRole: string;
        staffActive: boolean;
        cardUid: string;
        label: string;
        active: boolean;
        createdByName: string;
        createdAt: Date;
        revokedByName: string | null;
        revokedAt: Date | null;
      }[]
    >`
      SELECT c.id::int AS id, c.staff_id::int AS staff_id, st.display_name AS staff_name, st.role AS staff_role, st.active AS staff_active,
             c.card_uid, c.label, c.active, cb.display_name AS created_by_name, c.created_at,
             rb.display_name AS revoked_by_name, c.revoked_at
      FROM massage_unlock_cards c
      JOIN staff st ON st.id = c.staff_id
      JOIN staff cb ON cb.id = c.created_by
      LEFT JOIN staff rb ON rb.id = c.revoked_by
      WHERE c.store_id = ${store} AND c.active
      ORDER BY c.id DESC`,
    sql<{ id: number; displayName: string; role: string }[]>`
      SELECT s.id::int AS id, s.display_name, s.role
      FROM staff s
      WHERE s.active AND NOT s.system AND s.role NOT IN ('tablet', 'room_terminal') AND ${staffInStore(sql, store)}
      ORDER BY (s.role = 'owner') DESC, s.display_name, s.id`,
  ]);

  const cards: MassageUnlockCardRow[] = cardRows.map((r) => ({
    id: r.id,
    staffId: r.staffId,
    staffName: r.staffName,
    staffRoleLabel: ROLE_LABELS[r.staffRole as keyof typeof ROLE_LABELS] ?? r.staffRole,
    staffActive: r.staffActive,
    cardHint: maskCardUid(r.cardUid),
    label: r.label,
    active: r.active,
    createdByName: r.createdByName,
    createdAt: new Date(r.createdAt).toISOString(),
    revokedByName: r.revokedByName,
    revokedAt: r.revokedAt ? new Date(r.revokedAt).toISOString() : null,
  }));

  return {
    config,
    allGroups,
    cards,
    staffOptions: staffRows.map((s) => ({
      id: s.id,
      displayName: s.displayName,
      roleLabel: ROLE_LABELS[s.role as keyof typeof ROLE_LABELS] ?? s.role,
    })),
    canManageCards: can(actor, 'staff.manage') || can(actor, 'technician.manage') || can(actor, 'settings.manage'),
    canEditConfig: can(actor, 'settings.manage') || can(actor, 'technician.manage'),
  };
}

export async function bindMassageUnlockCard(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(BindUnlockCardInput, raw);
  const store = currentStoreId();
  let createdId = 0;
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockCardBindings(tx);
      const [staff] = await tx<{ id: number; displayName: string; active: boolean; system: boolean; role: string }[]>`
        SELECT id::int AS id, display_name, active, system, role FROM staff WHERE id = ${input.staffId} FOR SHARE`;
      if (!staff || staff.system || !staff.active) throw notFound('员工不存在或已停用');
      if (staff.role === 'tablet' || staff.role === 'room_terminal') {
        throw unprocessable('UNLOCK_CARD_DEVICE_ACCOUNT', '设备专用账号不能绑定员工权限卡');
      }
      const [tag] = await tx<{ code: string }[]>`
        SELECT code FROM hand_tags WHERE store_id = ${store} AND card_uid = ${input.cardUid} AND deleted_at IS NULL`;
      if (tag) throw conflict('CARD_IS_TAG', `这张卡已是手牌 ${tag.code} 的芯片，不能当员工权限卡`);
      const [tech] = await tx<{ techNo: string; name: string }[]>`
        SELECT tech_no, name FROM technicians WHERE store_id = ${store} AND card_uid = ${input.cardUid}`;
      if (tech) throw conflict('CARD_IS_TECH_BADGE', `这张卡已是 ${tech.techNo} 号技师 ${tech.name} 的工牌，不能当员工权限卡`);
      const [auth] = await tx<{ displayName: string }[]>`SELECT display_name FROM staff WHERE auth_card_uid = ${input.cardUid}`;
      if (auth) throw conflict('CARD_IS_AUTH', `这张卡已绑为 ${auth.displayName} 的旧权限卡，请先解绑后再用`);
      const [existing] = await tx<{ staffName: string }[]>`
        SELECT s.display_name AS staff_name FROM massage_unlock_cards c JOIN staff s ON s.id = c.staff_id
        WHERE c.store_id = ${store} AND c.card_uid = ${input.cardUid} AND c.active`;
      if (existing) throw conflict('UNLOCK_CARD_TAKEN', `这张权限卡已绑定给 ${existing.staffName}，请先停用再重新绑定`);

      const at = ctx.at ?? new Date();
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO massage_unlock_cards (store_id, staff_id, card_uid, label, active, created_by, created_at)
        VALUES (${store}, ${staff.id}, ${input.cardUid}, ${input.label}, true, ${ctx.actor.id}, ${at})
        RETURNING id::int AS id`;
      createdId = row!.id;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'massage_unlock_card_saved',
        targetType: 'massage_unlock_card',
        targetId: createdId,
        detail: { staffId: staff.id, staffName: staff.displayName, cardHint: maskCardUid(input.cardUid), label: input.label },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    });
  } catch (e) {
    if (isUniqueViolation(e, 'massage_unlock_cards_store_uid_uq')) throw conflict('UNLOCK_CARD_TAKEN', '这张权限卡已在用，请先停用再重新绑定');
    throw e;
  }
  return createdId;
}

export async function revokeMassageUnlockCard(deps: Deps, id: number, ctx: OpContext): Promise<void> {
  const store = currentStoreId();
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [card] = await tx<{ id: number; active: boolean; staffId: number; cardUid: string }[]>`
      SELECT id::int AS id, active, staff_id::int AS staff_id, card_uid FROM massage_unlock_cards
      WHERE id = ${id} AND store_id = ${store} FOR UPDATE`;
    if (!card) throw notFound('权限卡记录不存在');
    if (!card.active) return;
    const at = ctx.at ?? new Date();
    await tx`UPDATE massage_unlock_cards SET active = false, revoked_by = ${ctx.actor.id}, revoked_at = ${at} WHERE id = ${card.id}`;
    await tx`UPDATE guest_massage_unlocks SET revoked_at = ${at} WHERE card_id = ${card.id} AND used_at IS NULL AND revoked_at IS NULL`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'massage_unlock_card_revoked',
      targetType: 'massage_unlock_card',
      targetId: card.id,
      detail: { staffId: card.staffId, cardHint: maskCardUid(card.cardUid) },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
}

// ───────────────────────── 员工刷固定权限卡解锁 & 客人刷手牌校验 ─────────────────────────

const UnlockInput = z.object({ cardUid: CardUidInput });
const LockInput = z.object({ unlockToken: z.string().regex(UNLOCK_TOKEN_PATTERN, '解锁凭证格式不正确') });

export async function unlockGuestMassage(deps: Deps, bound: BoundSpaceInfo, raw: unknown, ctx: OpContext): Promise<GuestMassageUnlockView> {
  const { cardUid } = parse(UnlockInput, raw);
  const store = currentStoreId();
  const cfg = await loadGuestMassageConfig(deps.sql);
  const token = randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(token);
  let out!: GuestMassageUnlockView;

  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [card] = await tx<{ id: number; staffId: number; staffName: string; staffActive: boolean; label: string }[]>`
      SELECT c.id::int AS id, c.staff_id::int AS staff_id, s.display_name AS staff_name, s.active AS staff_active, c.label
      FROM massage_unlock_cards c JOIN staff s ON s.id = c.staff_id
      WHERE c.store_id = ${store} AND c.card_uid = ${cardUid} AND c.active`;
    if (!card) throw unprocessable('UNLOCK_CARD_UNKNOWN', '未识别为有效的员工固定权限卡：请由服务员在后台「包房终端」先绑定固定权限卡');
    if (!card.staffActive) throw unprocessable('UNLOCK_CARD_STAFF_INACTIVE', `权限卡所属员工（${card.staffName}）已停用，无法解锁`);

    const at = ctx.at ?? new Date();
    const expiresAt = new Date(at.getTime() + cfg.unlockTtlSeconds * 1000);
    await tx`
      UPDATE guest_massage_unlocks SET revoked_at = ${at}
      WHERE terminal_id = ${bound.id} AND store_id = ${store} AND used_at IS NULL AND revoked_at IS NULL`;
    await tx`
      INSERT INTO guest_massage_unlocks (store_id, terminal_id, card_id, staff_id, token_hash, expires_at, created_at)
      VALUES (${store}, ${bound.id}, ${card.id}, ${card.staffId}, ${tokenHash}, ${expiresAt}, ${at})`;
    await writeAudit(tx, {
      staffId: card.staffId,
      action: 'guest_massage_unlocked',
      targetType: 'space',
      targetId: bound.spaceId,
      detail: { terminalId: bound.id, space: bound.label, cardId: card.id, cardHint: maskCardUid(cardUid), ttlSeconds: cfg.unlockTtlSeconds },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    out = {
      unlockToken: token,
      staffId: card.staffId,
      staffName: card.staffName,
      cardLabel: card.label,
      expiresAt: expiresAt.toISOString(),
      serverTime: at.toISOString(),
    };
  });
  return out;
}

export async function revokeGuestMassageUnlock(deps: Deps, bound: BoundSpaceInfo, raw: unknown): Promise<void> {
  const { unlockToken } = parse(LockInput, raw);
  const hash = sha256Hex(unlockToken);
  const store = currentStoreId();
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await tx`
      UPDATE guest_massage_unlocks SET revoked_at = now()
      WHERE token_hash = ${hash} AND terminal_id = ${bound.id} AND store_id = ${store} AND used_at IS NULL AND revoked_at IS NULL`;
  });
}

interface TagHit {
  tagId: number;
  tagCode: string;
  visitId: number;
}

async function resolveGuestTag(db: Db, uid: string): Promise<TagHit> {
  const store = currentStoreId();
  const [tag] = await db<{ id: number; code: string; locked: boolean; active: boolean }[]>`
    SELECT id::int AS id, code, locked, active FROM hand_tags WHERE store_id = ${store} AND card_uid = ${uid} AND deleted_at IS NULL`;
  if (!tag || !tag.active) throw unprocessable('SEAT_TAG_UNKNOWN', '没认出这张客人手牌：请把手牌贴近感应区再刷一次');
  if (tag.locked) throw conflict('SEAT_TAG_LOCKED', '这张手牌暂时不能下单，请联系服务员');
  const [visit] = await db<{ id: number; memberStatus: string | null }[]>`
    SELECT v.id::int AS id, m.status AS member_status FROM visits v LEFT JOIN members m ON m.id = v.member_id
    WHERE v.tag_id = ${tag.id} AND v.status = 'open' AND v.store_id = ${store}`;
  if (!visit) throw conflict('SEAT_TAG_NOT_IN_STORE', '这张手牌不在店（已结账或未发牌），请联系服务员');
  if (visit.memberStatus === 'frozen') throw conflict('SEAT_MEMBER_FROZEN', '这位会员账户已冻结，请联系服务员');
  return { tagId: tag.id, tagCode: tag.code, visitId: visit.id };
}

async function lockValidUnlock(tx: Db, bound: BoundSpaceInfo, unlockToken: string, at: Date): Promise<{ id: number; cardId: number; staffId: number; staffName: string }> {
  const hash = sha256Hex(unlockToken);
  const store = currentStoreId();
  const [u] = await tx<{ id: number; cardId: number; staffId: number; staffName: string; expiresAt: Date; usedAt: Date | null; revokedAt: Date | null }[]>`
    SELECT u.id::int AS id, u.card_id::int AS card_id, u.staff_id::int AS staff_id, s.display_name AS staff_name,
           u.expires_at, u.used_at, u.revoked_at
    FROM guest_massage_unlocks u JOIN staff s ON s.id = u.staff_id
    WHERE u.token_hash = ${hash} AND u.terminal_id = ${bound.id} AND u.store_id = ${store}
    FOR UPDATE OF u`;
  if (!u || u.revokedAt) throw conflict('UNLOCK_REQUIRED', '下单功能未解锁或已重新锁定：请先呼叫服务员刷固定权限卡解锁');
  if (u.usedAt) throw conflict('UNLOCK_EXPIRED', '本次权限卡解锁已使用：如需继续操作请服务员重新刷权限卡');
  if (new Date(u.expiresAt).getTime() <= at.getTime()) throw conflict('UNLOCK_EXPIRED', '权限卡解锁已超时失效：请服务员重新刷权限卡解锁');
  return { id: u.id, cardId: u.cardId, staffId: u.staffId, staffName: u.staffName };
}

async function assertUnlockAliveReadonly(db: Db, bound: BoundSpaceInfo, unlockToken: string): Promise<void> {
  const store = currentStoreId();
  const [u] = await db<{ expiresAt: Date; usedAt: Date | null; revokedAt: Date | null }[]>`
    SELECT expires_at, used_at, revoked_at FROM guest_massage_unlocks
    WHERE token_hash = ${sha256Hex(unlockToken)} AND terminal_id = ${bound.id} AND store_id = ${store}`;
  if (!u || u.revokedAt || u.usedAt || new Date(u.expiresAt).getTime() <= Date.now()) {
    throw conflict('UNLOCK_EXPIRED', '权限卡解锁已失效，请服务员重新刷固定权限卡解锁');
  }
}

export async function checkGuestMassageTag(deps: Deps, bound: BoundSpaceInfo, raw: unknown): Promise<GuestMassageTagCheck> {
  const input = parse(z.object({ cardUid: CardUidInput, unlockToken: z.string().regex(UNLOCK_TOKEN_PATTERN, '缺少有效的员工权限卡解锁凭证') }), raw);
  await assertUnlockAliveReadonly(deps.sql, bound, input.unlockToken);
  const hit = await resolveGuestTag(deps.sql, input.cardUid);
  return { tagHint: maskTag(hit.tagCode) };
}

/** 二次确认加钟查手牌名下在钟钟单（不消费解锁凭证，供客人选定加单钟 / 加双钟后再刷卡提交） */
export async function lookupGuestTagSessions(deps: Deps, bound: BoundSpaceInfo, raw: unknown): Promise<{ tagHint: string; sessions: GuestMassageActiveSession[] }> {
  const input = parse(z.object({ cardUid: CardUidInput, unlockToken: z.string().regex(UNLOCK_TOKEN_PATTERN, '缺少有效的员工权限卡解锁凭证') }), raw);
  await assertUnlockAliveReadonly(deps.sql, bound, input.unlockToken);
  const hit = await resolveGuestTag(deps.sql, input.cardUid);
  const sessions = await loadExtendableSessions(deps.sql, { visitId: hit.visitId });
  return { tagHint: maskTag(hit.tagCode), sessions };
}

// ───────────────────────── 订单读视图 ─────────────────────────

const orderSelectSql = (db: Db) => db`
  SELECT o.id::int AS id, o.client_key, o.mode, o.order_kind, o.extend_mode, o.scheduled_at, o.target_session_id::int AS target_session_id,
         o.fulfillment, o.status,
         o.source_space_id::int AS source_space_id,
         coalesce(sp.bed_no, sp.code) AS source_code, sp.display_name AS source_display_name, sp.business_type AS source_business_type,
         o.visit_id::int AS visit_id, h.code AS tag_code,
         coalesce(nullif(m.name, ''), nullif(v.guest_label, ''), '散客') AS guest_name,
         o.technician_id::int AS tech_id, t.tech_no, coalesce(nullif(t.nickname, ''), t.name) AS tech_name,
         o.item_id::int AS item_id, i.name AS item_name, o.item_category, o.duration_minutes,
         o.amount_cents, ub.display_name AS unlocked_by_name, o.created_at,
         o.session_id::int AS session_id, o.seat_order_id::int AS seat_order_id,
         asp.code AS arranged_code, asp.display_name AS arranged_display_name,
         ab.display_name AS arranged_by_name, o.arranged_at,
         ack.display_name AS acked_by_name, o.acked_at,
         o.cancel_reason
  FROM guest_massage_orders o
  JOIN spaces sp ON sp.id = o.source_space_id
  JOIN visits v ON v.id = o.visit_id
  JOIN hand_tags h ON h.id = o.tag_id
  LEFT JOIN members m ON m.id = v.member_id
  JOIN technicians t ON t.id = o.technician_id
  JOIN service_items i ON i.id = o.item_id
  JOIN staff ub ON ub.id = o.unlocked_by
  LEFT JOIN spaces asp ON asp.id = o.arranged_space_id
  LEFT JOIN staff ab ON ab.id = o.arranged_by
  LEFT JOIN staff ack ON ack.id = o.acked_by`;

interface OrderDbRow {
  id: number;
  clientKey: string;
  mode: GuestMassageMode;
  orderKind: GuestMassageOrderKind;
  extendMode: ExtendMode | null;
  scheduledAt: Date | null;
  targetSessionId: number | null;
  fulfillment: 'arrange_queue' | 'dispatched';
  status: 'pending' | 'dispatched' | 'arranged' | 'cancelled';
  sourceSpaceId: number;
  sourceCode: string;
  sourceDisplayName: string;
  sourceBusinessType: string;
  visitId: number;
  tagCode: string;
  guestName: string;
  techId: number;
  techNo: string;
  techName: string;
  itemId: number;
  itemName: string;
  itemCategory: string;
  durationMinutes: number | null;
  amountCents: number;
  unlockedByName: string;
  createdAt: Date;
  sessionId: number | null;
  seatOrderId: number | null;
  arrangedCode: string | null;
  arrangedDisplayName: string | null;
  arrangedByName: string | null;
  arrangedAt: Date | null;
  ackedByName: string | null;
  ackedAt: Date | null;
  cancelReason: string;
}

const toDeskOrder = (r: OrderDbRow): GuestMassageDeskOrder => ({
  id: r.id,
  clientKey: r.clientKey,
  mode: r.mode,
  orderKind: r.orderKind,
  extendMode: r.extendMode,
  scheduledAt: r.scheduledAt ? new Date(r.scheduledAt).toISOString() : null,
  targetSessionId: r.targetSessionId,
  fulfillment: r.fulfillment,
  status: r.status,
  sourceSpaceId: r.sourceSpaceId,
  sourceSpaceLabel: isLobbyBusinessType(r.sourceBusinessType) ? r.sourceCode : spaceLabel(r.sourceCode, r.sourceDisplayName),
  tagHint: maskTag(r.tagCode),
  tagCode: r.tagCode,
  visitId: r.visitId,
  guestName: r.guestName,
  techId: r.techId,
  techNo: r.techNo,
  techName: r.techName,
  itemId: r.itemId,
  itemName: r.itemName,
  itemCategory: r.itemCategory,
  durationMinutes: r.durationMinutes,
  amountCents: Number(r.amountCents),
  unlockedByName: r.unlockedByName,
  createdAt: new Date(r.createdAt).toISOString(),
  seatOrderId: r.seatOrderId,
  sessionId: r.sessionId,
  arrangedSpaceLabel: r.arrangedCode ? spaceLabel(r.arrangedCode, r.arrangedDisplayName ?? '') : null,
  arrangedByName: r.arrangedByName,
  arrangedAt: r.arrangedAt ? new Date(r.arrangedAt).toISOString() : null,
  ackedByName: r.ackedByName,
  ackedAt: r.ackedAt ? new Date(r.ackedAt).toISOString() : null,
  cancelReason: r.cancelReason,
});

const toGuestOrder = (r: OrderDbRow): GuestMassageOrderView => {
  const { tagCode: _tc, visitId: _vid, guestName: _gn, seatOrderId: _so, sessionId: _sid, ...rest } = toDeskOrder(r);
  return rest;
};

async function findOrderByKey(db: Db, terminalId: number, key: string): Promise<OrderDbRow | null> {
  const [r] = await db<OrderDbRow[]>`
    ${orderSelectSql(db)}
    WHERE o.client_key = ${key} AND o.terminal_id = ${terminalId} AND o.store_id = ${currentStoreId()}`;
  return r ?? null;
}

/** 校验在墙挂牌技师：在职、未离职、未停牌、已挂牌（不再因无照片或未勾对客展示拦下） */
async function loadWallTech(db: Db, techId: number) {
  const t = (await loadTechnicians(db, [techId])).get(techId);
  if (!t || !t.active || t.leftOn || t.suspendedAt || !t.listed) return null;
  return t;
}

async function servingPlannedEndOf(db: Db, techId: number, at: Date): Promise<Date | null> {
  const [row] = await db<{ startedAt: Date | null; minutes: number; pausedSeconds: number; pausedAt: Date | null }[]>`
    SELECT s.started_at, s.minutes::int AS minutes, s.paused_seconds::int AS paused_seconds, s.paused_at
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
    WHERE s.technician_id = ${techId} AND s.status = 'serving' AND v.status = 'open' AND v.store_id = ${currentStoreId()}
    ORDER BY s.id LIMIT 1`;
  if (!row) return null;
  const iso = plannedEndIso(row, at.getTime());
  return iso ? new Date(iso) : null;
}

// ───────────────────────── 方式 C 首次整项下单（含上钟中/即将上班提前预约） ─────────────────────────

const PlaceOrderInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请返回重试'),
  mode: ModeSchema,
  unlockToken: z.string('下单前需先由员工刷固定权限卡解锁').regex(UNLOCK_TOKEN_PATTERN, '权限卡解锁凭证无效，请员工重新刷权限卡'),
  cardUid: CardUidInput,
  technicianId: z.number().int().positive(),
  itemId: z.number().int().positive(),
  expectedTotal: positiveCents('参考标价'),
  /** 可选预约时间（上钟中 / 即将上班技师提前下单或预约稍后时段） */
  scheduledAt: z.iso.datetime({ offset: true, message: '预约时间格式不正确' }).nullish(),
});

function parseScheduledAt(raw: string | null | undefined, at: Date): Date | null {
  if (!raw) return null;
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) throw unprocessable('INVALID_SCHEDULED_AT', '预约时间格式不正确');
  const nowMs = at.getTime();
  if (ts < nowMs - MAX_SCHEDULE_PAST_MS) throw unprocessable('INVALID_SCHEDULED_AT', '预约时间已过，请重新选择预约时间');
  if (ts > nowMs + MAX_SCHEDULE_AHEAD_MS) throw unprocessable('INVALID_SCHEDULED_AT', '预约时间需在当前时间 12 小时以内');
  return new Date(ts);
}

/**
 * 方式 C 统一下单入口（首次下单严格 1 份整项，支持空闲/上钟中/10 分钟内即将上班技师提前下单预约）：
 *   · 休息按摩（mode = 'lounge'）且在可派钟床位、非即将上班且未选自定义远期时间：直连挂账派钟（忙碌技师排下一钟 queued=true）+ 0.5 秒推送康美；
 *   · 包房按摩（mode = 'room'），或即将上班（未上牌）/ 选了远期预约时间：暂不扣账，写待康美排房单（含 scheduled_at）并 0.5 秒推送康美「项目安排」。
 */
export async function placeGuestMassageOrder(deps: Deps, bound: BoundSpaceInfo, raw: unknown, ctx: OpContext): Promise<GuestMassageOrderView> {
  const input = parse(PlaceOrderInput, raw);
  const store = currentStoreId();
  const atOuter = ctx.at ?? new Date();

  // 原样重提优先查回（必须在预约时间窗校验之前，避免响应丢失超过 5 分钟后重试误报 422 INVALID_SCHEDULED_AT 并丢掉待确认记录）
  const replay = await findOrderByKey(deps.sql, bound.id, input.clientKey);
  if (replay) {
    if (replay.orderKind !== 'new' || replay.mode !== input.mode || replay.techId !== input.technicianId || replay.itemId !== input.itemId || Number(replay.amountCents) !== input.expectedTotal) {
      throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一笔下单，请重新选择后再刷卡');
    }
    return toGuestOrder(replay);
  }

  const requestedSchedule = parseScheduledAt(input.scheduledAt, atOuter);

  const [itemMeta] = await deps.sql<{ id: number; name: string; groupName: string; durationMinutes: number | null; active: boolean; technicianRequired: boolean; priceMode: string }[]>`
    SELECT i.id::int AS id, i.name, coalesce(g.name, nullif(btrim(i.category), ''), '其他') AS group_name,
           i.duration_minutes, i.active, i.technician_required, i.price_mode
    FROM service_items i LEFT JOIN item_room_groups g ON g.id = i.room_group_id
    WHERE i.id = ${input.itemId} AND i.dish_deleted_at IS NULL`;
  if (!itemMeta || !itemMeta.active || !itemMeta.technicianRequired || itemMeta.priceMode !== 'fixed') {
    throw unprocessable('ITEM_UNAVAILABLE', '该项目暂不可在对客屏下单，请换选其他项目');
  }

  const rules = await loadTechnicianRules(deps.sql);
  const pricedItem = (await loadPricedItems(deps.sql, [input.itemId])).get(input.itemId);
  if (!pricedItem) throw unprocessable('ITEM_UNAVAILABLE', '该项目尚未配置价目，请联系服务员');

  const canDirectSpace = input.mode === 'lounge' && (isLobbyBusinessType(bound.businessType) || isTechnicianBusinessType(bound.businessType) || (await groupDispatchOf(deps.sql, bound.spaceId)));

  // 预判是否走直连派钟：休息按摩可派钟床位，且技师当前已在牌上、客人未指定远期预约时间
  let useDirectDispatch = false;
  if (canDirectSpace && !requestedSchedule) {
    const todayPre = await businessDate(deps.sql, deps, atOuter);
    const stPre = ((await statusMap(deps.sql, todayPre)).get(input.technicianId) ?? offStatus).state;
    useDirectDispatch = stPre !== 'off' && stPre !== 'leave';
  }

  if (useDirectDispatch) {
    // ── 方式 A：休息按摩（在岗空闲 / 在钟排下一钟）→ 直连挂账派钟 + seat_orders + guest_massage_orders + 0.5 秒推康美 ──
    const { clientKey: key, unlockToken: _tok, ...hashPayload } = input;
    const requestHash = hashRequest({ op: 'guest_massage_lounge', spaceId: bound.spaceId, ...hashPayload });
    const { PostInput, postChargesTx } = await loadBills();

    await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
      const at = ctx.at ?? new Date();
      const hit = await resolveGuestTag(tx, input.cardUid);
      const visit = (await lockVisits(tx, [hit.visitId])).get(hit.visitId)!;
      assertOpen(visit);
      if (Number(visit.tagId) !== hit.tagId) throw conflict('SEAT_TAG_NOT_IN_STORE', '这张手牌刚刚换了客人，请联系服务员');
      assertBillUnlocked(visit);
      await tx`SELECT id FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
      await lockQueue(tx);
      const unlock = await lockValidUnlock(tx, bound, input.unlockToken, at);

      const tech = await loadWallTech(tx, input.technicianId);
      if (!tech) throw conflict('SEAT_TECH_UNAVAILABLE', '这位技师暂不可下单，请换选其他技师');
      if (canServe(tech, pricedItem, rules.tierByGrade)) throw conflict('SEAT_TECH_UNAVAILABLE', '这位技师暂不做该项目，请重新选择');
      const today = await businessDate(tx, deps, at);
      const stInfo = (await statusMap(tx, today)).get(tech.id) ?? offStatus;
      if (stInfo.state === 'off' || stInfo.state === 'leave') {
        throw conflict('SEAT_TECH_OFF', `${tech.techNo} 号技师当前已下班或休假，请刷新确认后再选`);
      }
      const busy = stInfo.state === 'rest' || (await busySessionOf(tx, tech.id)) !== null;
      const estReady = busy ? await servingPlannedEndOf(tx, tech.id, at) : null;

      const posted = await postChargesTx(
        tx,
        deps,
        visit.id,
        parse(PostInput, {
          clientKey: key,
          lines: [{ itemId: input.itemId, quantity: 1, technicianId: tech.id, callType: 'designated' }],
          expectedTotal: input.expectedTotal,
        }),
        { key, requestHash, backfill: null },
        ctx,
        { session: { dispatch: { startNow: false, spaceId: bound.spaceId, via: 'seat' } } },
      );
      const [line] = await tx<{ sessionId: number | null }[]>`
        SELECT session_id::int AS session_id FROM bill_lines WHERE post_key = ${key} AND session_id IS NOT NULL ORDER BY id LIMIT 1`;
      if (!line?.sessionId) throw conflict('SEAT_DISPATCH_FAILED', '未能派出钟单，请联系服务员');

      const [seatRow] = await tx<{ id: number }[]>`
        INSERT INTO seat_orders (store_id, terminal_id, space_id, visit_id, tag_id, technician_id, item_id, session_id, amount_cents, queued, client_key, created_by, created_at)
        VALUES (${store}, ${bound.id}, ${bound.spaceId}, ${visit.id}, ${hit.tagId}, ${tech.id}, ${input.itemId}, ${line.sessionId}, ${posted.total}, ${busy}, ${key}, ${ctx.actor.id}, ${at})
        RETURNING id::int AS id`;

      const [orderRow] = await tx<{ id: number }[]>`
        INSERT INTO guest_massage_orders (
          store_id, mode, order_kind, scheduled_at, fulfillment, status, terminal_id, source_space_id, visit_id, tag_id, technician_id, item_id,
          item_category, duration_minutes, amount_cents, unlocked_by, unlock_card_id, session_id, seat_order_id, client_key, created_by, created_at
        )
        VALUES (
          ${store}, 'lounge', 'new', ${estReady}, 'dispatched', 'dispatched', ${bound.id}, ${bound.spaceId}, ${visit.id}, ${hit.tagId}, ${tech.id}, ${input.itemId},
          ${itemMeta.groupName}, ${itemMeta.durationMinutes}, ${posted.total}, ${unlock.staffId}, ${unlock.cardId}, ${line.sessionId}, ${seatRow!.id}, ${key}, ${ctx.actor.id}, ${at}
        )
        RETURNING id::int AS id`;

      await tx`UPDATE guest_massage_unlocks SET used_at = ${at} WHERE id = ${unlock.id}`;
      await writeAudit(tx, {
        staffId: unlock.staffId,
        action: 'guest_massage_order_placed',
        targetType: 'visit',
        targetId: visit.id,
        detail: {
          orderId: orderRow!.id,
          mode: 'lounge',
          fulfillment: 'dispatched',
          queued: busy,
          scheduledAt: estReady ? estReady.toISOString() : null,
          space: bound.label,
          tag: hit.tagCode,
          technician: `${tech.techNo} 号 ${tech.name}`,
          item: itemMeta.name,
          amount: posted.total,
          sessionId: line.sessionId,
          unlockedBy: unlock.staffName,
        },
        ip: ctx.ip,
        businessDate: today,
      });
      return visit.id;
    });

    wakeGuestMassageWatchers();
    wakeGuestMassageCatalogWatchers();
    const created = await findOrderByKey(deps.sql, bound.id, input.clientKey);
    if (!created) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已被使用，请返回重新下单');
    return toGuestOrder(created);
  }

  // ── 方式 B：包房按摩，或休息按摩的「即将上班 / 指定预约时间」单 → 暂不扣账，0.5 秒推送康美「项目安排」 ──
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const at = ctx.at ?? new Date();
      const hit = await resolveGuestTag(tx, input.cardUid);
      const [visit] = await tx<{ id: number; status: string; tagId: number }[]>`
        SELECT id::int AS id, status, tag_id::int AS tag_id FROM visits WHERE id = ${hit.visitId} FOR SHARE`;
      if (!visit || visit.status !== 'open' || visit.tagId !== hit.tagId) {
        throw conflict('SEAT_TAG_NOT_IN_STORE', '这张手牌状态刚有变化，请联系服务员');
      }
      const unlock = await lockValidUnlock(tx, bound, input.unlockToken, at);

      const tech = await loadWallTech(tx, input.technicianId);
      if (!tech) throw conflict('SEAT_TECH_UNAVAILABLE', '这位技师暂不可下单，请换选其他技师');
      if (canServe(tech, pricedItem, rules.tierByGrade)) throw conflict('SEAT_TECH_UNAVAILABLE', '这位技师暂不做该项目，请重新选择');

      const today = await businessDate(tx, deps, at);
      const stInfo = (await statusMap(tx, today)).get(tech.id) ?? offStatus;
      if (stInfo.state === 'leave') throw conflict('SEAT_TECH_OFF', `${tech.techNo} 号技师今天休假，请换选其他技师`);
      if (stInfo.offAfter && stInfo.state !== 'off') {
        throw conflict('SEAT_TECH_OFF', `${tech.techNo} 号技师已到下班（下钟后下牌），不再接新钟，请换选其他技师`);
      }

      let upcomingHit: UpcomingShiftHit | null = null;
      if (stInfo.state === 'off') {
        upcomingHit = await findUpcomingShiftWindow(tx, deps, tech.id, at);
        if (!upcomingHit) throw conflict('SEAT_TECH_OFF', `${tech.techNo} 号技师已下班或未上牌，请换选其他技师`);
      }

      const busy = stInfo.state === 'rest' || (await busySessionOf(tx, tech.id)) !== null;
      const defaultSchedule = requestedSchedule ?? (upcomingHit ? upcomingHit.startAt : busy ? await servingPlannedEndOf(tx, tech.id, at) : null);

      const base = defaultTier(pricedItem.prices);
      if (!base) throw unprocessable('ITEM_UNAVAILABLE', '该项目尚未配置价目，请联系服务员');
      const tier = tierFor(tech, pricedItem, base, rules.tierByGrade);
      const priced = priceLine(pricedItem, tier, 1, '');
      if (priced.unitPrice !== input.expectedTotal) {
        throw conflict('PRICE_CHANGED', '该项目标价刚刚调整，请刷新后核对再提交');
      }

      const [orderRow] = await tx<{ id: number }[]>`
        INSERT INTO guest_massage_orders (
          store_id, mode, order_kind, scheduled_at, fulfillment, status, terminal_id, source_space_id, visit_id, tag_id, technician_id, item_id,
          item_category, duration_minutes, amount_cents, unlocked_by, unlock_card_id, client_key, created_by, created_at
        )
        VALUES (
          ${store}, ${input.mode}, 'new', ${defaultSchedule}, 'arrange_queue', 'pending', ${bound.id}, ${bound.spaceId}, ${visit.id}, ${hit.tagId}, ${tech.id}, ${input.itemId},
          ${itemMeta.groupName}, ${itemMeta.durationMinutes}, ${priced.unitPrice}, ${unlock.staffId}, ${unlock.cardId}, ${input.clientKey}, ${ctx.actor.id}, ${at}
        )
        RETURNING id::int AS id`;

      await tx`UPDATE guest_massage_unlocks SET used_at = ${at} WHERE id = ${unlock.id}`;
      await writeAudit(tx, {
        staffId: unlock.staffId,
        action: 'guest_massage_order_placed',
        targetType: 'visit',
        targetId: visit.id,
        detail: {
          orderId: orderRow!.id,
          mode: input.mode,
          fulfillment: 'arrange_queue',
          scheduledAt: defaultSchedule ? defaultSchedule.toISOString() : null,
          upcomingShift: upcomingHit?.shiftName ?? null,
          space: bound.label,
          tag: hit.tagCode,
          technician: `${tech.techNo} 号 ${tech.name}`,
          item: itemMeta.name,
          amount: priced.unitPrice,
          unlockedBy: unlock.staffName,
        },
        ip: ctx.ip,
        businessDate: today,
      });
    });
  } catch (e) {
    if (isUniqueViolation(e, 'guest_massage_orders_client_key_uq')) {
      const again = await findOrderByKey(deps.sql, bound.id, input.clientKey);
      if (
        again &&
        again.orderKind === 'new' &&
        again.mode === input.mode &&
        again.techId === input.technicianId &&
        again.itemId === input.itemId &&
        Number(again.amountCents) === input.expectedTotal
      ) {
        return toGuestOrder(again);
      }
      throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一笔下单，请重新选择后再刷卡');
    }
    throw e;
  }

  wakeGuestMassageWatchers();
  const created = await findOrderByKey(deps.sql, bound.id, input.clientKey);
  if (!created) throw conflict('IDEMPOTENCY_CONFLICT', '未能查回下单结果，请联系服务员');
  return toGuestOrder(created);
}

// ───────────────────────── 二次确认加钟（单/双钟跟随后台规则，0.5 秒同步康美与全店 APK） ─────────────────────────

const ExtendOrderInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请返回重试'),
  mode: ModeSchema,
  unlockToken: z.string('加钟前需先由服务员刷固定权限卡二次确认解锁').regex(UNLOCK_TOKEN_PATTERN, '权限卡解锁凭证无效，请服务员重新刷权限卡'),
  cardUid: CardUidInput,
  sessionId: z.number('请选择要加钟的钟单').int().positive('请选择要加钟的钟单'),
  extendMode: z.enum(EXTEND_MODES, '请选择加单钟或加双钟'),
  expectedTotal: positiveCents('加钟金额'),
});

export async function extendGuestMassageOrder(deps: Deps, bound: BoundSpaceInfo, raw: unknown, ctx: OpContext): Promise<GuestMassageOrderView> {
  const input = parse(ExtendOrderInput, raw);
  const store = currentStoreId();

  // 原样重提优先查回
  const replay = await findOrderByKey(deps.sql, bound.id, input.clientKey);
  if (replay) {
    if (replay.orderKind !== 'extend' || replay.targetSessionId !== input.sessionId || replay.extendMode !== input.extendMode || Number(replay.amountCents) !== input.expectedTotal) {
      throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一笔加钟，请重新选择后再刷卡');
    }
    return toGuestOrder(replay);
  }

  const { clientKey: key, unlockToken: _tok, ...hashPayload } = input;
  const requestHash = hashRequest({ op: 'guest_massage_extend', spaceId: bound.spaceId, ...hashPayload });
  const { PostInput, postChargesTx } = await loadBills();

  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const hit = await resolveGuestTag(tx, input.cardUid);
    // 严格无环锁序：来访 → 账单 → 技师队列 → 钟单(FOR UPDATE) → guest_massage_unlocks(FOR UPDATE)（不碰 space_room_states）
    const visit = (await lockVisits(tx, [hit.visitId])).get(hit.visitId)!;
    assertOpen(visit);
    if (Number(visit.tagId) !== hit.tagId) throw conflict('SEAT_TAG_NOT_IN_STORE', '这张手牌刚刚换了客人，请联系服务员');
    assertBillUnlocked(visit);
    await tx`SELECT id FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    await lockQueue(tx);

    const [sess] = await tx<{ id: number; sessionNo: string; visitId: number; techId: number; itemId: number; spaceId: number | null; status: string }[]>`
      SELECT id::int AS id, session_no, visit_id::int AS visit_id, technician_id::int AS tech_id, item_id::int AS item_id, space_id::int AS space_id, status
      FROM technician_sessions WHERE id = ${input.sessionId} AND store_id = ${store} FOR UPDATE`;
    if (!sess) throw notFound('钟单不存在，请刷新后重试');
    if (sess.visitId !== hit.visitId) throw conflict('SESSION_TAG_MISMATCH', '这张手牌与选中的钟单不是同一位客人，请核对客人手牌后再刷卡');
    if (sess.status !== 'serving') throw conflict('SESSION_NOT_SERVING', '只有正在上钟中的钟单可以加钟（请先等技师上钟）');

    const unlock = await lockValidUnlock(tx, bound, input.unlockToken, at);
    const ext = await extensionLine(tx, sess.id, 1);

    const [itemMeta] = await tx<{ name: string; groupName: string; durationMinutes: number | null; clockKind: ClockKind | null }[]>`
      SELECT i.name, coalesce(g.name, nullif(btrim(i.category), ''), '其他') AS group_name, i.duration_minutes, i.clock_kind
      FROM service_items i LEFT JOIN item_room_groups g ON g.id = i.room_group_id
      WHERE i.id = ${ext.line.itemId}`;
    const clockRules = await loadClockroomRules(tx);
    const itemMinutes = itemMeta?.durationMinutes ?? clockRules.defaultMinutes;
    const cat = itemClockCategory(itemMinutes, clockRules.singleClockMaxMinutes, itemMeta?.clockKind ?? null);
    if (cat === 'single' && input.extendMode === 'double') {
      throw unprocessable('EXTEND_MODE_SINGLE_ONLY', `「${itemMeta?.name ?? '该项目'}」为单钟项目，仅支持加单钟（原价、原时长）`);
    }
    const addMinutes = quoteExtension(itemMinutes, 100, input.extendMode, clockRules.singleClockMaxMinutes, itemMeta?.clockKind ?? null).minutes;

    const posted = await postChargesTx(
      tx,
      deps,
      visit.id,
      parse(PostInput, {
        clientKey: key,
        lines: [{ ...ext.line, extendMode: input.extendMode }],
        expectedTotal: input.expectedTotal,
      }),
      { key, requestHash, backfill: null },
      ctx,
      { session: { extendId: sess.id } },
    );

    const sourceSpaceId = sess.spaceId ?? bound.spaceId;
    const [orderRow] = await tx<{ id: number }[]>`
      INSERT INTO guest_massage_orders (
        store_id, mode, order_kind, extend_mode, target_session_id, fulfillment, status, terminal_id, source_space_id, visit_id, tag_id, technician_id, item_id,
        item_category, duration_minutes, amount_cents, unlocked_by, unlock_card_id, session_id, client_key, created_by, created_at
      )
      VALUES (
        ${store}, ${input.mode}, 'extend', ${input.extendMode}, ${sess.id}, 'dispatched', 'dispatched', ${bound.id}, ${sourceSpaceId}, ${visit.id}, ${hit.tagId}, ${sess.techId}, ${sess.itemId},
        ${itemMeta?.groupName ?? '加钟'}, ${addMinutes}, ${posted.total}, ${unlock.staffId}, ${unlock.cardId}, ${sess.id}, ${key}, ${ctx.actor.id}, ${at}
      )
      RETURNING id::int AS id`;

    await tx`UPDATE guest_massage_unlocks SET used_at = ${at} WHERE id = ${unlock.id}`;
    await writeAudit(tx, {
      staffId: unlock.staffId,
      action: 'guest_massage_extended',
      targetType: 'visit',
      targetId: visit.id,
      detail: {
        orderId: orderRow!.id,
        mode: input.mode,
        sessionId: sess.id,
        sessionNo: sess.sessionNo,
        extendMode: input.extendMode,
        addMinutes,
        space: bound.label,
        tag: hit.tagCode,
        item: itemMeta?.name ?? '',
        amount: posted.total,
        unlockedBy: unlock.staffName,
      },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    return visit.id;
  });

  wakeGuestMassageWatchers();
  wakeGuestMassageCatalogWatchers();
  const created = await findOrderByKey(deps.sql, bound.id, input.clientKey);
  if (!created) throw conflict('IDEMPOTENCY_CONFLICT', '未能查回加钟结果，请联系服务员');
  return toGuestOrder(created);
}

// ───────────────────────── 康美实时推送与「项目安排」承接 ─────────────────────────

export async function liveGuestMassageOrders(db: Db): Promise<GuestMassageLivePayload> {
  const store = currentStoreId();
  const rows = await db<OrderDbRow[]>`
    ${orderSelectSql(db)}
    WHERE o.store_id = ${store}
      AND (o.status = 'pending' OR o.created_at > now() - interval '6 hours')
    ORDER BY o.id DESC
    LIMIT 60`;
  const orders = rows.map(toDeskOrder);
  const version = createHash('sha256')
    .update(JSON.stringify(orders.map((o) => [o.id, o.orderKind, o.extendMode, o.scheduledAt, o.status, o.ackedAt, o.arrangedAt])))
    .digest('hex')
    .slice(0, 16);
  return { serverTime: new Date().toISOString(), version, orders };
}

export async function ackGuestMassageOrder(deps: Deps, id: number, ctx: OpContext): Promise<void> {
  const store = currentStoreId();
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [row] = await tx<{ id: number; ackedAt: Date | null }[]>`
      SELECT id::int AS id, acked_at FROM guest_massage_orders WHERE id = ${id} AND store_id = ${store} FOR UPDATE`;
    if (!row) throw notFound('对客按摩单不存在');
    if (row.ackedAt) return;
    const at = ctx.at ?? new Date();
    await tx`UPDATE guest_massage_orders SET acked_by = ${ctx.actor.id}, acked_at = ${at} WHERE id = ${row.id}`;
  });
  wakeGuestMassageWatchers();
}

const ArrangedInput = z.object({
  spaceId: z.number().int().positive().nullable().default(null),
});

export async function markGuestMassageArranged(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { spaceId } = parse(ArrangedInput, raw ?? {});
  const store = currentStoreId();
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [row] = await tx<{ id: number; status: string; visitId: number }[]>`
      SELECT id::int AS id, status, visit_id::int AS visit_id FROM guest_massage_orders WHERE id = ${id} AND store_id = ${store} FOR UPDATE`;
    if (!row) throw notFound('对客按摩单不存在');
    if (row.status === 'arranged') return;
    if (row.status !== 'pending') throw conflict('ORDER_NOT_PENDING', '这笔单当前不是「待康美排房」状态');
    const at = ctx.at ?? new Date();
    await tx`
      UPDATE guest_massage_orders
      SET status = 'arranged', arranged_space_id = ${spaceId}, arranged_by = ${ctx.actor.id}, arranged_at = ${at},
          acked_by = coalesce(acked_by, ${ctx.actor.id}), acked_at = coalesce(acked_at, ${at})
      WHERE id = ${row.id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'guest_massage_order_arranged',
      targetType: 'visit',
      targetId: row.visitId,
      detail: { orderId: row.id, arrangedSpaceId: spaceId },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  wakeGuestMassageWatchers();
}

const CancelOrderInput = z.object({
  reason: z.string('请填写取消原因').trim().min(2, '取消原因至少 2 个字').max(GUEST_MASSAGE_CANCEL_REASON_MAX, `取消原因最多 ${GUEST_MASSAGE_CANCEL_REASON_MAX} 字`),
});

export async function cancelPendingGuestMassageOrder(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { reason } = parse(CancelOrderInput, raw);
  const store = currentStoreId();
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [row] = await tx<{ id: number; status: string; visitId: number }[]>`
      SELECT id::int AS id, status, visit_id::int AS visit_id FROM guest_massage_orders WHERE id = ${id} AND store_id = ${store} FOR UPDATE`;
    if (!row) throw notFound('对客按摩单不存在');
    if (row.status === 'cancelled') return;
    if (row.status !== 'pending') throw conflict('ORDER_NOT_PENDING', '只有「待康美排房」的单才能直接取消；已派钟的单请在钟房撤销或退钟');
    const at = ctx.at ?? new Date();
    await tx`
      UPDATE guest_massage_orders
      SET status = 'cancelled', cancel_reason = ${reason}, cancelled_by = ${ctx.actor.id}, cancelled_at = ${at},
          acked_by = coalesce(acked_by, ${ctx.actor.id}), acked_at = coalesce(acked_at, ${at})
      WHERE id = ${row.id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'guest_massage_order_cancelled',
      targetType: 'visit',
      targetId: row.visitId,
      detail: { orderId: row.id, reason },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  wakeGuestMassageWatchers();
}

// ───────────────────────── 路由登记 ─────────────────────────

const LiveQuery = z.object({ since: z.string().max(64).optional(), wait: z.enum(['0', '1']).optional() });
const CatalogLiveQuery = z.object({ mode: ModeSchema.default('room'), since: z.string().max(64).optional(), wait: z.enum(['0', '1']).optional() });

export function registerGuestMassageRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const terminal = guard('technician.roomTerminal');
  const boundOfReq = (req: FastifyRequest) => resolveBoundSpace(sql, req);

  // 终端侧：绑房（含客房 + 同房共绑）、快照目录、≤ 0.5 秒实时长轮询目录、照片代理、权限卡解锁、手牌校验、下单与二次确认加钟
  app.get('/api/room-terminal/guest-massage/rooms', { preHandler: terminal }, async (req) => bindOptions(sql, req.actor, await bindWindowOf(sql, req), { allowGuestRooms: true }));
  app.post('/api/room-terminal/guest-massage/bind', { preHandler: terminal }, async (req, reply) => bindGuestMassageDevice(deps, req, reply, req.body, ctxOf(req)));

  app.get('/api/room-terminal/guest-massage', { preHandler: terminal }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { mode } = parse(z.object({ mode: ModeSchema.default('room') }), req.query ?? {});
    return guestMassageView(deps, await boundOfReq(req), mode);
  });

  app.get('/api/room-terminal/guest-massage/live', { preHandler: terminal }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const bound = await boundOfReq(req);
    const q = parse(CatalogLiveQuery, req.query ?? {});
    const deadline = Date.now() + (q.wait === '1' ? GUEST_MASSAGE_CATALOG_LIVE_WAIT_SECONDS * 1000 : 0);
    let gone = false;
    reply.raw.once('close', () => (gone = true));
    for (;;) {
      const stamp = await guestMassageCatalogStamp(deps, bound, q.mode);
      const left = deadline - Date.now();
      if (stamp.version !== q.since || left <= 0 || gone) {
        const view = await guestMassageView(deps, bound, q.mode);
        return { version: stamp.version, view } satisfies GuestMassageCatalogLivePayload;
      }
      const boundaryWait = stamp.nextBoundaryMs !== null ? Math.max(50, stamp.nextBoundaryMs - Date.now()) : left;
      await waitForGuestMassageCatalogChange(Math.min(GUEST_MASSAGE_CATALOG_RECHECK_MS, left, boundaryWait));
    }
  });

  app.get('/api/room-terminal/guest-massage/photos/:id', { preHandler: terminal }, async (req, reply) => {
    await boundOfReq(req);
    const { id } = parse(idParam, req.params);
    const [img] = await sql<{ mime: string; sizeBytes: number; data: Buffer | null; storage: 'db' | 'external'; objectKey: string | null }[]>`
      SELECT p.mime, p.size_bytes, p.data, p.storage, o.key AS object_key
      FROM technician_photos p LEFT JOIN blob_objects o ON o.id = p.object_id
      WHERE p.id = ${id} AND p.store_id = ${currentStoreId()}
        AND EXISTS (SELECT 1 FROM technicians t WHERE p.id IN (t.photo_id, t.photo2_id, t.photo3_id) AND t.store_id = ${currentStoreId()} AND t.active AND t.listed)`;
    if (!img) throw notFound('照片不存在');
    const data = await readBlobBuffer(
      sql,
      deps.config,
      { storage: img.storage, data: img.data, objectKey: img.objectKey, sizeBytes: Number(img.sizeBytes) },
      { staffId: req.actor.id, via: 'technician_photo' },
    );
    reply.header('content-type', img.mime).header('cache-control', 'private, max-age=31536000, immutable');
    return reply.send(data);
  });

  app.post('/api/room-terminal/guest-massage/unlock', { preHandler: terminal }, async (req) => unlockGuestMassage(deps, await boundOfReq(req), req.body, ctxOf(req)));
  app.post('/api/room-terminal/guest-massage/lock', { preHandler: terminal }, async (req) => {
    await revokeGuestMassageUnlock(deps, await boundOfReq(req), req.body);
    return { ok: true };
  });
  app.post('/api/room-terminal/guest-massage/tag', { preHandler: terminal }, async (req) => checkGuestMassageTag(deps, await boundOfReq(req), req.body));
  app.post('/api/room-terminal/guest-massage/tag-sessions', { preHandler: terminal }, async (req) => lookupGuestTagSessions(deps, await boundOfReq(req), req.body));
  app.post('/api/room-terminal/guest-massage/orders', { preHandler: terminal }, async (req) => placeGuestMassageOrder(deps, await boundOfReq(req), req.body, ctxOf(req)));
  app.post('/api/room-terminal/guest-massage/extend', { preHandler: terminal }, async (req) => extendGuestMassageOrder(deps, await boundOfReq(req), req.body, ctxOf(req)));
  app.get('/api/room-terminal/guest-massage/orders/:key', { preHandler: terminal }, async (req) => {
    const b = await boundOfReq(req);
    const { key } = parse(z.object({ key: z.uuid('操作编号不正确') }), req.params);
    const found = await findOrderByKey(sql, b.id, key);
    if (!found) throw notFound('未查到该笔下单记录');
    return toGuestOrder(found);
  });

  // 康美「项目安排」&「康美养生」：0.5 秒长轮询实时新单、加钟变动、知晓、已排房、取消
  const deskReaders = guardAny('room.arrange', 'room.operate', 'technician.dispatch', 'frontdesk.operate');
  const deskHandlers = guardAny('room.arrange', 'room.operate', 'technician.dispatch');

  app.get('/api/guest-massage/orders/live', { preHandler: deskReaders }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = parse(LiveQuery, req.query ?? {});
    const deadline = Date.now() + (q.wait === '1' ? GUEST_MASSAGE_LIVE_WAIT_SECONDS * 1000 : 0);
    let gone = false;
    reply.raw.once('close', () => (gone = true));
    for (;;) {
      const live = await liveGuestMassageOrders(sql);
      const left = deadline - Date.now();
      if (live.version !== q.since || left <= 0 || gone) return live;
      await waitForGuestMassageChange(Math.min(GUEST_MASSAGE_LIVE_RECHECK_MS, left));
    }
  });

  app.post('/api/guest-massage/orders/:id/ack', { preHandler: deskReaders }, async (req) => {
    await ackGuestMassageOrder(deps, parse(idParam, req.params).id, ctxOf(req));
    return liveGuestMassageOrders(sql);
  });
  app.post('/api/guest-massage/orders/:id/arranged', { preHandler: deskHandlers }, async (req) => {
    await markGuestMassageArranged(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return liveGuestMassageOrders(sql);
  });
  app.post('/api/guest-massage/orders/:id/cancel', { preHandler: deskHandlers }, async (req) => {
    await cancelPendingGuestMassageOrder(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return liveGuestMassageOrders(sql);
  });

  // 后台管理：分类映射配置 + 员工固定权限卡绑定/停用
  const adminRead = guardAny('technician.dispatch', 'technician.manage', 'frontdesk.operate', 'room.operate', 'settings.manage', 'staff.manage');
  const cardManage = guardAny('staff.manage', 'technician.manage', 'settings.manage');
  const configManage = guardAny('settings.manage', 'technician.manage');

  app.get('/api/guest-massage/admin', { preHandler: adminRead }, async (req) => listGuestMassageAdmin(deps, req.actor));
  app.put('/api/guest-massage/admin/config', { preHandler: configManage }, async (req) => {
    await saveGuestMassageConfig(deps, req.body, ctxOf(req));
    return listGuestMassageAdmin(deps, req.actor);
  });
  app.post('/api/guest-massage/admin/cards', { preHandler: cardManage }, async (req) => {
    await bindMassageUnlockCard(deps, req.body, ctxOf(req));
    return listGuestMassageAdmin(deps, req.actor);
  });
  app.post('/api/guest-massage/admin/cards/:id/revoke', { preHandler: cardManage }, async (req) => {
    await revokeMassageUnlockCard(deps, parse(idParam, req.params).id, ctxOf(req));
    return listGuestMassageAdmin(deps, req.actor);
  });
}
