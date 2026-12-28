// 对客按摩双 APK（包房按摩 / 休息按摩）与包房钟控面板 APK 的免登录 6 位设备码后台配对（店主 2026-12-23 / 2026-12-28，docs/ROOM_TERMINAL.md 第 11–12 节）：
//   · 设备不用终端号账号登录：第一次打开领一把设备钥匙（Cookie，库里只存 sha256）和一个 6 位设备码（终端号）；
//   · 管理员在后台「包房终端」页输入设备上显示的 6 位设备码、手动选位置（房间 / 床位）绑定——绑定要「维护技师名册」；
//   · 路径与模式严格隔离：
//       - 对客按摩（mode IN ('room', 'lounge')）：只认 Cookie yuzu_gm_device，仅用于 /api/room-terminal/guest-massage/*；
//       - 包房钟控（mode = 'panel'）：只认 Cookie yuzu_panel_device，仅用于 /api/room-terminal/*（不含 guest-massage）；
//   · 绑好以后每次请求凭钥匙认出位置：读会话那一步（app.ts）认出设备，换成这个位置在用的终端（room_terminals 一行）背后的终端号账号经办，
//     没有登录会话，不会因 12 小时不用、Cookie 48 小时到期、改终端号密码而掉线；
//   · 电视 / 面板的 IP 会变（门店 2026-12-23 实测开关机从 172.10.0.3 变成 172.10.0.6），不按 IP 认，只记下来源地址给后台核对。

import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { GUEST_MASSAGE_MODES } from '@shared/guest-massage';
import {
  GM_DEVICE_COOKIE,
  GM_DEVICE_MODE_LABELS,
  GM_DEVICE_OFFLINE_SECONDS,
  GM_PAIR_CODE_ALPHABET,
  GM_PAIR_CODE_MINUTES,
  GM_PAIR_CODE_PATTERN,
  normalizePairCode,
  PANEL_DEVICE_COOKIE,
  type GuestMassageDeviceLookup,
  type GuestMassageDeviceRow,
  type GuestMassageDevicesView,
  type GuestMassageDeviceState,
  type GuestMassagePositions,
  type PairedDeviceMode,
} from '@shared/guest-massage-device';
import { can } from '@shared/permissions';
import { isLobbyBusinessType } from '@shared/room-center';
import { DEVICE_KEY_PATTERN } from '@shared/room-terminal';
import { isTechnicianBusinessType, spaceLabel } from '@shared/spaces';
import { isUniqueViolation, type Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import { resolveStaffActor } from '../auth/session';
import { AttemptLimiter } from '../lib/attempt-limiter';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { AppError, conflict, notFound, unprocessable } from '../lib/errors';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { businessDate, setTxTimeouts } from './frontdesk';
import { groupDispatchOf } from './room-dispatch';
import { bindRoomTypes, boundOf, deviceOf, type Bound } from './room-terminal';

/** 设备钥匙的 Cookie：对客按摩只发给 /api/room-terminal/guest-massage，包房钟控只发给 /api/room-terminal（脚本读不到），一年且每次顺延 */
export { GM_DEVICE_COOKIE, PANEL_DEVICE_COOKIE };
export const GM_DEVICE_PATH = '/api/room-terminal/guest-massage';
export const PANEL_DEVICE_PATH = '/api/room-terminal';
const PANEL_DEVICE_URL = '/api/room-terminal/panel-device';
const COOKIE_DAYS = 365;
/** 最近在线、最近来源地址最多每 60 秒记一次 */
const SEEN_THROTTLE_SECONDS = 60;
const GUEST_ROOM_TYPE = '客房';
const PANEL_MODES = ['panel'] as const satisfies readonly PairedDeviceMode[];

/** 领号按来源地址限次：同一个出口 10 分钟最多领 120 个（全店电视与钟控面板一起重新领号也够用；正常一只 APK 只领一次） */
const enrollLimiter = new AttemptLimiter(120, 10 * 60_000);

/** 读会话那一步认出的设备（app.ts 在对客按摩或包房钟控的接口上写入） */
export interface GuestMassageDeviceAuth {
  id: number;
  storeId: number;
  mode: PairedDeviceMode;
  status: 'pending' | 'bound' | 'ended';
  spaceId: number | null;
  /** 已绑、这个位置还有在用的终端：下单 / 上下钟等照旧挂在这一行上；否则为 null */
  bound: Bound | null;
  /** 背后的终端号账号（只在 bound 不为空时有）；停用、没权限的为 null */
  actor: Actor | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** 对客按摩 APK 的设备（Cookie yuzu_gm_device 认出的，仅 room / lounge）；别的接口、没带钥匙的为 null */
    gmDevice: GuestMassageDeviceAuth | null;
    /** 包房钟控面板 APK 的设备（Cookie yuzu_panel_device 认出的，仅 panel）；别的接口、没带钥匙的为 null */
    panelDevice: GuestMassageDeviceAuth | null;
  }
}

/** 以前用终端号登录绑好的：登录还没过期时认出的终端号账号与位置 */
export interface LegacyBinding {
  staffId: number;
  terminalId: number;
  spaceId: number;
}

const keyHashOf = (key: string | undefined): string | null => (key && DEVICE_KEY_PATTERN.test(key) ? createHash('sha256').update(key).digest('hex') : null);

/** 对客按摩的接口（yuzu_gm_device 钥匙只在这些接口上认） */
export const isGuestMassageDevicePath = (path: string) => path === GM_DEVICE_PATH || path.startsWith(`${GM_DEVICE_PATH}/`);

/** 包房钟控的接口（yuzu_panel_device 钥匙只在这些接口上认，严格排除 guest-massage 子路径） */
export const isRoomPanelDevicePath = (path: string) => (path === PANEL_DEVICE_PATH || path.startsWith(`${PANEL_DEVICE_PATH}/`)) && !isGuestMassageDevicePath(path);

/** 账号 s 在不在这家店（与 room-terminal.ts 同一个口径） */
const staffInStore = (db: Db, store: number) => db`(EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND x.store_id = ${store})
  OR (NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) AND ${store}::bigint = ${DEFAULT_STORE_ID}::bigint))`;

/** 终端号账号能不能替这台设备经办：在这家店、在用、有「包房终端」权限 */
async function terminalActorOf(db: Db, staffId: number, storeId: number): Promise<Actor | null> {
  const r = await resolveStaffActor(db, staffId, storeId);
  if (!r || r.actor.storeId !== storeId || !can(r.actor, 'technician.roomTerminal')) return null;
  return r.actor;
}

/**
 * 读会话那一步（app.ts，频率限制之前）：对客按摩的接口上带了 yuzu_gm_device 钥匙的，认出是哪只对客按摩 APK（仅 room/lounge）；
 * 绑着、这个位置有在用的终端、背后的终端号账号能用时，经办人换成这个账号（这些接口不看登录会话）。
 */
export async function authenticateGuestMassageDevice(req: FastifyRequest, db: Db): Promise<void> {
  const device = await findDeviceByKey(db, keyHashOf(req.cookies[GM_DEVICE_COOKIE]), req.ip, GUEST_MASSAGE_MODES);
  if (!device) return;
  req.deviceMark = `gm${device.id}`;
  req.gmDevice = device;
  if (device.actor) {
    // 这些接口以设备为准：同一台电视上 2026-12-23 以前留下的登录不再参与
    req.actor = device.actor;
    req.hasSession = false;
    req.login = undefined;
  }
}

/**
 * 读会话那一步（app.ts，频率限制之前）：包房钟控接口上带了 yuzu_panel_device 钥匙的，认出是哪台包房钟控面板（仅 panel）；
 * 绑着、这个位置有在用的终端、背后的终端号账号能用时，经办人换成这个账号（频率限制按单台面板算，不按门店出口 IP）。
 */
export async function authenticateRoomPanelDevice(req: FastifyRequest, db: Db): Promise<void> {
  const device = await findDeviceByKey(db, keyHashOf(req.cookies[PANEL_DEVICE_COOKIE]), req.ip, PANEL_MODES);
  if (!device) return;
  req.deviceMark = `rp${device.id}`;
  req.panelDevice = device;
  if (device.actor) {
    req.actor = device.actor;
    req.hasSession = false;
    req.login = undefined;
  }
}

/** 按钥匙摘要与允许的模式集合认出设备（顺便每 60 秒记一次最近在线与来源地址）；认不出为 null */
async function findDeviceByKey(db: Db, hash: string | null, ip: string | undefined, allowedModes: readonly PairedDeviceMode[]): Promise<GuestMassageDeviceAuth | null> {
  if (!hash) return null;
  const [d] = await db<
    {
      id: number;
      storeId: number;
      mode: PairedDeviceMode;
      status: 'pending' | 'bound' | 'ended';
      spaceId: number | null;
      stale: boolean;
      terminalId: number | null;
      staffId: number | null;
      note: string | null;
    }[]
  >`
    SELECT d.id, d.store_id, d.mode, d.status, d.space_id,
           (d.last_seen_at IS NULL OR d.last_seen_at < now() - make_interval(secs => ${SEEN_THROTTLE_SECONDS})) AS stale,
           rt.id AS terminal_id, rt.staff_id, rt.note
    FROM guest_massage_devices d
    LEFT JOIN room_terminals rt ON d.status = 'bound' AND rt.space_id = d.space_id AND rt.store_id = d.store_id AND rt.active
    WHERE d.key_hash = ${hash} AND d.mode = ANY(${[...allowedModes]}::text[])`;
  if (!d) return null;
  const storeId = Number(d.storeId);
  const bound: Bound | null = d.terminalId === null ? null : { id: Number(d.terminalId), spaceId: Number(d.spaceId), note: d.note ?? '', byDevice: true };
  const actor = bound && d.staffId !== null ? await terminalActorOf(db, Number(d.staffId), storeId) : null;
  if (d.stale) await db`UPDATE guest_massage_devices SET last_seen_at = now(), last_ip = ${(ip ?? '').slice(0, 64)} WHERE id = ${d.id}`;
  return { id: Number(d.id), storeId, mode: d.mode, status: d.status, spaceId: d.spaceId === null ? null : Number(d.spaceId), bound, actor };
}

/**
 * 对客按摩终端接口的守卫：认出的设备已绑、背后的终端号账号能用 → 放行；认出了设备但没绑好 → 明确告诉页面去看设备状态；
 * 没带设备钥匙的照旧按登录（2026-12-23 以前用终端号登录、在电视上绑的，登录过期以前还能用）
 */
export function guestMassageTerminalGuard(legacy: preHandlerAsyncHookHandler): preHandlerAsyncHookHandler {
  return async function (this: FastifyInstance, req, reply) {
    const d = req.gmDevice;
    if (d) {
      if (d.bound && d.actor) return;
      if (d.bound) throw new AppError(403, 'TERMINAL_ACCOUNT_OFF', '这台电视背后的终端号账号停用了：请店长在后台处理');
      throw conflict('TERMINAL_NOT_BOUND', '这台电视还没绑位置：请管理员在后台输入电视上显示的终端号');
    }
    return legacy.call(this, req, reply);
  };
}

// ───────────────────────── 电视：领号、看状态 ─────────────────────────

function newPairCode(): string {
  let code = '';
  for (let i = 0; i < 6; i += 1) code += GM_PAIR_CODE_ALPHABET[randomInt(GM_PAIR_CODE_ALPHABET.length)];
  return code;
}

const setDeviceCookie = (deps: Deps, req: FastifyRequest, reply: FastifyReply, key: string, cookieName = GM_DEVICE_COOKIE, path = GM_DEVICE_PATH) =>
  reply.setCookie(cookieName, key, {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.protocol === 'https' || deps.config.cookieSecure,
    path,
    maxAge: COOKIE_DAYS * 86_400,
  });

/** 已绑设备的位置名称（电视 / 面板顶上显示） */
async function spaceLabelOf(db: Db, spaceId: number): Promise<string> {
  const [sp] = await db<{ code: string; displayName: string; businessType: string }[]>`
    SELECT coalesce(bed_no, code) AS code, display_name, business_type FROM spaces WHERE id = ${spaceId}`;
  if (!sp) return '';
  return isLobbyBusinessType(sp.businessType) ? sp.code : spaceLabel(sp.code, sp.displayName);
}

async function deviceStateFor(deps: Deps, d: GuestMassageDeviceAuth | null, legacy: () => Promise<LegacyBinding | null>): Promise<GuestMassageDeviceState> {
  const { sql, config } = deps;
  const timezone = config.timezone;
  if (d) {
    if (d.status === 'pending') {
      const [p] = await sql<{ code: string; expiresAt: string }[]>`SELECT pair_code AS code, pair_expires_at AS expires_at FROM guest_massage_devices WHERE id = ${d.id}`;
      if (p) return { state: 'pending', timezone, mode: d.mode, code: p.code, expiresAt: new Date(p.expiresAt).toISOString(), serverTime: new Date().toISOString() };
    }
    if (d.status === 'bound' && d.bound && d.actor) return { state: 'bound', timezone, mode: d.mode, staffId: d.actor.id, label: await spaceLabelOf(sql, d.bound.spaceId) };
    if (d.status === 'bound' && d.bound) return { state: 'account_off', timezone };
    if (d.status === 'bound') return { state: 'ended', timezone, reason: '这个位置的终端在后台解绑了' };
    const [e] = await sql<{ reason: string }[]>`SELECT end_reason AS reason FROM guest_massage_devices WHERE id = ${d.id}`;
    return { state: 'ended', timezone, reason: e?.reason || '已解绑' };
  }
  const old = await legacy();
  if (old) return { state: 'legacy', timezone, staffId: old.staffId };
  return { state: 'none', timezone };
}

/** GET /device：这只对客按摩 APK 现在的状态（不用登录） */
export async function deviceState(deps: Deps, req: FastifyRequest, legacy: () => Promise<LegacyBinding | null>): Promise<GuestMassageDeviceState> {
  return deviceStateFor(deps, req.gmDevice, legacy);
}

const EnrollInput = z.object({ mode: z.enum(GUEST_MASSAGE_MODES, '按摩模式不正确') });

async function enrollDeviceFor(deps: Deps, req: FastifyRequest, current: GuestMassageDeviceAuth | null, mode: PairedDeviceMode): Promise<{ key: string | null }> {
  const ip = (req.ip ?? '').slice(0, 64);
  const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 200);
  const expiresAt = () => new Date(Date.now() + GM_PAIR_CODE_MINUTES * 60_000);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await deps.sql.begin(async (tx) => {
        await setTxTimeouts(tx);
        if (current) {
          const [d] = await tx<{ status: 'pending' | 'bound' | 'ended'; expired: boolean; spaceId: number | null; storeId: number }[]>`
            SELECT status, pair_expires_at <= now() AS expired, space_id, store_id FROM guest_massage_devices WHERE id = ${current.id} FOR UPDATE`;
          if (d?.status === 'pending') {
            if (d.expired) await tx`UPDATE guest_massage_devices SET pair_code = ${newPairCode()}, pair_expires_at = ${expiresAt()} WHERE id = ${current.id}`;
            return { key: null };
          }
          if (d?.status === 'bound') {
            // 锁住以后再看位置上还有没有在用的终端（读会话那一步看到的可能已经变了）
            const [rt] = await tx<{ id: number }[]>`SELECT id FROM room_terminals WHERE space_id = ${d.spaceId} AND store_id = ${d.storeId} AND active`;
            if (rt) return { key: null };
            await tx`UPDATE guest_massage_devices SET status = 'ended', ended_at = now(), end_reason = '位置的终端解绑后重新领号' WHERE id = ${current.id}`;
          }
        }
        enrollLimiter.check(`ip:${ip}`);
        const key = randomBytes(32).toString('base64url');
        await tx`
          INSERT INTO guest_massage_devices (store_id, mode, key_hash, pair_code, pair_expires_at, first_ip, last_ip, user_agent, last_seen_at)
          VALUES (${DEFAULT_STORE_ID}, ${mode}, ${keyHashOf(key)}, ${newPairCode()}, ${expiresAt()}, ${ip}, ${ip}, ${userAgent}, now())`;
        enrollLimiter.fail(`ip:${ip}`);
        return { key };
      });
    } catch (error) {
      // 终端号撞上了别人正在用的号（约九亿分之一）：换一个号再来
      if (attempt < 3 && isUniqueViolation(error, 'guest_massage_devices_pair_code_uq')) continue;
      throw error;
    }
  }
}

/**
 * POST /device/enroll：对客按摩 APK 领号（不用登录）。
 *   · 这只 APK 已经有钥匙：待绑的号还没过期 → 原样返回；过期了 → 换一个新号（钥匙不变）；已绑且位置还在 → 什么都不改；
 *   · 没有钥匙、钥匙认不出、已解绑（或位置的终端解绑了）→ 新领一把钥匙和一个号，原来那一行记成「重新领号」。
 * 锁：只锁这只 APK 自己那一行。返回新钥匙（路由写进 Cookie；没换钥匙为 null）
 */
export async function enrollDevice(deps: Deps, req: FastifyRequest, raw: unknown): Promise<{ key: string | null }> {
  const input = parse(EnrollInput, raw);
  return enrollDeviceFor(deps, req, req.gmDevice, input.mode);
}

const AdoptInput = EnrollInput.extend({ clientKey: z.uuid('缺少有效的迁移操作编号').optional() });
const PanelAdoptInput = z.object({ clientKey: z.uuid('缺少有效的迁移操作编号').optional() }).optional();

async function adoptLegacyDeviceFor(
  deps: Deps,
  req: FastifyRequest,
  current: GuestMassageDeviceAuth | null,
  mode: PairedDeviceMode,
  legacy: LegacyBinding,
  ctx: OpContext,
  clientKey?: string,
): Promise<{ key: string | null }> {
  if (current?.status === 'bound' && current.bound) return { key: null };
  const ip = (req.ip ?? '').slice(0, 64);
  const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 200);
  const key = randomBytes(32).toString('base64url');
  const bindKey = clientKey ?? randomUUID();
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const store = currentStoreId();
      const at = ctx.at ?? new Date();
      const [sp] = await tx<{ id: number }[]>`SELECT id FROM spaces WHERE id = ${legacy.spaceId} AND store_id = ${store} FOR UPDATE`;
      const [rt] = await tx<{ id: number }[]>`
        SELECT id FROM room_terminals WHERE id = ${legacy.terminalId} AND space_id = ${legacy.spaceId} AND store_id = ${store} AND active FOR UPDATE`;
      if (!sp || !rt) throw conflict('TERMINAL_NOT_BOUND', '这台设备还没绑位置：请管理员在后台输入设备上显示的 6 位设备码');
      const [taken] = await tx<{ id: number; bindKey: string | null }[]>`
        SELECT id, bind_key FROM guest_massage_devices WHERE space_id = ${legacy.spaceId} AND mode = ${mode} AND status = 'bound' FOR UPDATE`;
      if (taken) {
        // 结果待确认恢复：同一台旧版设备带同一个持久化 clientKey 原样重提（上次已落库但回包/Set-Cookie 丢失），
        // 且调用方仍持有合法同房旧凭证时，在同一行上轮换 key_hash 重发设备钥匙，避免孤儿绑定与退化为人工重配
        if (clientKey && taken.bindKey === clientKey) {
          await tx`
            UPDATE guest_massage_devices
            SET key_hash = ${keyHashOf(key)}, last_ip = ${ip}, user_agent = ${userAgent}, last_seen_at = ${at}
            WHERE id = ${taken.id} AND status = 'bound'`;
          await writeAudit(tx, {
            staffId: ctx.actor.id,
            action: 'guest_massage_device_bind',
            targetType: 'guest_massage_device',
            targetId: Number(taken.id),
            detail: { app: GM_DEVICE_MODE_LABELS[mode], spaceId: legacy.spaceId, terminalId: legacy.terminalId, via: '终端号登录换成设备钥匙（回包重取）' },
            ip: ctx.ip,
            businessDate: await businessDate(tx, deps, at),
          });
          return;
        }
        throw conflict('GM_DEVICE_TAKEN', '这个位置已经有一台用设备钥匙的同种 APK：这台照旧用终端号登录');
      }
      if (clientKey) {
        const [used] = await tx<{ id: number }[]>`SELECT id FROM guest_massage_devices WHERE bind_key = ${clientKey} FOR UPDATE`;
        if (used) {
          throw conflict('IDEMPOTENCY_CONFLICT', '这次迁移的操作编号已经用过：请刷新后重试或改用 6 位设备码绑定');
        }
      }
      if (current) {
        await tx`
          UPDATE guest_massage_devices SET status = 'ended', pair_code = NULL, pair_expires_at = NULL, ended_at = ${at}, end_reason = '终端号登录换成设备钥匙'
          WHERE id = ${current.id} AND status <> 'ended'`;
      }
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO guest_massage_devices (store_id, mode, key_hash, status, space_id, bind_key, bound_by, bound_at, first_ip, last_ip, user_agent, last_seen_at, created_at)
        VALUES (${store}, ${mode}, ${keyHashOf(key)}, 'bound', ${legacy.spaceId}, ${bindKey}, ${ctx.actor.id}, ${at}, ${ip}, ${ip}, ${userAgent}, ${at}, ${at})
        RETURNING id`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'guest_massage_device_bind',
        targetType: 'guest_massage_device',
        targetId: Number(row!.id),
        detail: { app: GM_DEVICE_MODE_LABELS[mode], spaceId: legacy.spaceId, terminalId: legacy.terminalId, via: '终端号登录换成设备钥匙' },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    });
  } catch (error) {
    if (isUniqueViolation(error, 'guest_massage_devices_space_mode_uq')) throw conflict('GM_DEVICE_TAKEN', '这个位置已经有一台用设备钥匙的同种 APK：这台照旧用终端号登录');
    if (isUniqueViolation(error, 'guest_massage_devices_bind_key_uq')) throw conflict('IDEMPOTENCY_CONFLICT', '这次迁移的操作编号已经用过：请刷新后重试或改用 6 位设备码绑定');
    throw error;
  }
  return { key };
}

/**
 * POST /device/adopt：2026-12-23 以前用终端号登录、在电视上绑好的 APK，登录还没过期时自己换成设备钥匙、位置不变
 * （这次更新以后不用到后台一台台重新绑；店主 2026-12-23 的要求是系统更新只刷新、不重新登录）。
 *   · 这只 APK 已经有绑着的钥匙：什么都不改；
 *   · 这个位置已经绑了同种 APK：同一台旧设备带相同 clientKey 重试时轮换钥匙并重发（结果待确认可恢复）；否则拒 GM_DEVICE_TAKEN；
 * 锁：空间一行 → 这个位置在用的终端一行 → 这个位置同种已绑的设备 → 这只 APK 原来的一行（与后台绑定同向）
 */
export async function adoptLegacyDevice(deps: Deps, req: FastifyRequest, raw: unknown, legacy: LegacyBinding, ctx: OpContext): Promise<{ key: string | null }> {
  const input = parse(AdoptInput, raw);
  return adoptLegacyDeviceFor(deps, req, req.gmDevice, input.mode, legacy, ctx, input.clientKey);
}

// ───────────────────────── 后台：查号、绑定、解绑、列表 ─────────────────────────

const CodeInput = z.string('请输入设备上显示的 6 位设备码').transform(normalizePairCode).pipe(z.string().regex(GM_PAIR_CODE_PATTERN, '设备码是 6 位字母和数字：请照设备上显示的输入'));

/** 输入 6 位设备码后先看一眼：是哪只 APK、什么时候、从哪个地址领的号 */
export async function lookupDevice(db: Db, raw: unknown): Promise<GuestMassageDeviceLookup> {
  const { code } = parse(z.object({ code: CodeInput }), raw);
  const [d] = await db<{ mode: PairedDeviceMode; firstIp: string; userAgent: string; createdAt: string; expiresAt: string; expired: boolean }[]>`
    SELECT mode, first_ip, user_agent, created_at, pair_expires_at AS expires_at, pair_expires_at <= now() AS expired
    FROM guest_massage_devices WHERE pair_code = ${code} AND status = 'pending'`;
  if (!d) throw notFound('没有这个设备码：请照设备上现在显示的 6 位码输入');
  if (d.expired) throw conflict('PAIR_CODE_EXPIRED', '这个设备码已经过期：设备上会自动换一个新号，请输入新号');
  return {
    code,
    mode: d.mode,
    firstIp: d.firstIp,
    userAgent: d.userAgent,
    createdAt: new Date(d.createdAt).toISOString(),
    expiresAt: new Date(d.expiresAt).toISOString(),
  };
}

/** 能绑的位置：技师服务房间、休息大厅床位、客房（与原来在电视上绑的范围一样） */
export async function devicePositions(db: Db): Promise<GuestMassagePositions> {
  const types = await bindRoomTypes(db, { allowGuestRooms: true });
  const bound = await db<{ spaceId: number; mode: PairedDeviceMode }[]>`
    SELECT space_id, mode FROM guest_massage_devices WHERE status = 'bound' AND store_id = ${currentStoreId()} ORDER BY space_id, mode`;
  return { types, bound: bound.map((b) => ({ spaceId: Number(b.spaceId), mode: b.mode })) };
}

const BindInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  code: CodeInput,
  spaceId: z.number('请选择位置').int().positive('请选择位置'),
  /** 这个位置已经绑了一台同种 APK：确认换成这一台（原来那台解绑） */
  replace: z.boolean().default(false),
});

/**
 * 后台绑定（要「维护技师名册」）：输入电视上显示的终端号、选位置。
 *   · 按操作编号查回排在最前：同一个编号已经绑上了 → 位置一样的返回原来那一行，不一样的拒绝（IDEMPOTENCY_CONFLICT）；绑上以后又解绑的拒绝（BIND_ENDED）；
 *   · 这个位置已经有在用的终端（包房终端、另一只 APK 绑的）：挂在那一行上，不踢掉它（GM6 同房共存）；没有：用本店的终端号账号建一行；
 *   · 这个位置已经绑了一台同种 APK：要 replace 确认，原来那台解绑。
 * 锁：待绑设备一行（按终端号）→ 空间一行 → 这个位置在用的终端一行 → 这个位置同种已绑的设备；部分唯一索引兜底
 */
export async function bindDevice(deps: Deps, raw: unknown, ctx: OpContext): Promise<GuestMassageDeviceRow> {
  const input = parse(BindInput, raw);
  const store = currentStoreId();
  /** 这个编号做过的那一次绑定：还绑着且内容一样 → 设备编号；内容不一样、已经解绑 → 明确拒绝；没做过 → null */
  const replay = async (db: Db): Promise<number | null> => {
    const [r] = await db<{ id: number; spaceId: number; storeId: number; status: string }[]>`
      SELECT id, space_id, store_id, status FROM guest_massage_devices WHERE bind_key = ${input.clientKey}`;
    if (!r) return null;
    if (Number(r.spaceId) !== input.spaceId || Number(r.storeId) !== store) throw conflict('IDEMPOTENCY_CONFLICT', '这次绑定的编号已经用过：请刷新页面后重新输入终端号');
    if (r.status !== 'bound') throw conflict('BIND_ENDED', '这台电视那次已经绑上了，后来又被解绑或换成了别的：请看电视上的新终端号重新绑');
    return Number(r.id);
  };
  const done = await replay(deps.sql);
  if (done !== null) return deviceRowOf(deps.sql, done);
  let deviceId = 0;
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const at = ctx.at ?? new Date();
      const [dev] = await tx<{ id: number; mode: PairedDeviceMode; keyHash: string; expired: boolean }[]>`
        SELECT id, mode, key_hash, pair_expires_at <= ${at} AS expired FROM guest_massage_devices WHERE pair_code = ${input.code} AND status = 'pending' FOR UPDATE`;
      if (!dev) {
        // 同一个编号的另一次请求刚绑上（号已经清掉）：锁住以后再按编号查一次
        const again = await replay(tx);
        if (again !== null) {
          deviceId = again;
          return;
        }
        throw notFound('没有这个终端号：请照电视上现在显示的号输入');
      }
      if (dev.expired) throw conflict('PAIR_CODE_EXPIRED', '这个终端号已经过期：电视上会自动换一个新号，请输入新号');
      const [sp] = await tx<{ businessType: string; active: boolean; deleted: boolean; code: string; displayName: string }[]>`
        SELECT business_type, active, deleted_at IS NOT NULL AS deleted, coalesce(bed_no, code) AS code, display_name
        FROM spaces WHERE id = ${input.spaceId} AND store_id = ${store} FOR UPDATE`;
      if (!sp) throw notFound('位置不存在');
      const lobby = isLobbyBusinessType(sp.businessType);
      if (!sp.active || sp.deleted || !(isTechnicianBusinessType(sp.businessType) || lobby || sp.businessType === GUEST_ROOM_TYPE || (await groupDispatchOf(tx, input.spaceId)))) {
        throw unprocessable('NOT_TECHNICIAN_ROOM', '只能绑在用的技师服务房间、休息大厅的床位或客房', { field: 'spaceId' });
      }
      const label = lobby ? sp.code : spaceLabel(sp.code, sp.displayName);
      const modeLabel = GM_DEVICE_MODE_LABELS[dev.mode];
      // 这个位置在用的终端：有就挂在它上面（不踢掉包房终端或另一只 APK）；没有就用本店的终端号账号建一行
      const [rt] = await tx<{ id: number; staffId: number }[]>`
        SELECT id, staff_id FROM room_terminals WHERE space_id = ${input.spaceId} AND store_id = ${store} AND active FOR UPDATE`;
      let terminalId: number;
      let accountId: number;
      if (rt) {
        terminalId = Number(rt.id);
        accountId = Number(rt.staffId);
        if (!(await terminalActorOf(tx, accountId, store))) {
          throw unprocessable('TERMINAL_ACCOUNT_OFF', `${label} 现在那台终端用的终端号账号停用了（或没有「包房终端」权限）：先在本页解绑那台终端，再绑这台电视`);
        }
      } else {
        const accounts = await tx<{ id: number }[]>`
          SELECT s.id FROM staff s WHERE s.role = 'room_terminal' AND s.active AND ${staffInStore(tx, store)} ORDER BY s.id`;
        let usable: number | null = null;
        for (const a of accounts) {
          if (await terminalActorOf(tx, Number(a.id), store)) {
            usable = Number(a.id);
            break;
          }
        }
        if (usable === null) throw unprocessable('NO_TERMINAL_ACCOUNT', '本店还没有能用的终端号：先在「员工 → 添加员工 → 专用账号 → 包房终端」建一个，再绑电视');
        accountId = usable;
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO room_terminals (store_id, staff_id, space_id, device_hash, created_by, created_at)
          VALUES (${store}, ${accountId}, ${input.spaceId}, ${dev.keyHash}, ${ctx.actor.id}, ${at}) RETURNING id`;
        terminalId = Number(row!.id);
      }
      const others = await tx<{ id: number }[]>`
        SELECT id FROM guest_massage_devices WHERE space_id = ${input.spaceId} AND mode = ${dev.mode} AND status = 'bound' ORDER BY id FOR UPDATE`;
      if (others.length && !input.replace) {
        throw conflict('GM_DEVICE_TAKEN', `${label} 已经绑了一台「${modeLabel}」：确认换成这台，原来那台就解绑`, { field: 'spaceId' });
      }
      if (others.length) {
        await tx`
          UPDATE guest_massage_devices SET status = 'ended', ended_by = ${ctx.actor.id}, ended_at = ${at}, end_reason = '换成了另一台'
          WHERE id IN ${tx(others.map((o) => Number(o.id)))}`;
      }
      await tx`
        UPDATE guest_massage_devices
        SET status = 'bound', pair_code = NULL, pair_expires_at = NULL, store_id = ${store}, space_id = ${input.spaceId},
            bind_key = ${input.clientKey}, bound_by = ${ctx.actor.id}, bound_at = ${at}
        WHERE id = ${dev.id}`;
      deviceId = Number(dev.id);
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'guest_massage_device_bind',
        targetType: 'guest_massage_device',
        targetId: deviceId,
        detail: {
          app: modeLabel,
          position: label,
          spaceId: input.spaceId,
          terminalId,
          account: accountId,
          ...(others.length ? { replaced: others.map((o) => Number(o.id)) } : {}),
        },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    });
  } catch (error) {
    if (isUniqueViolation(error, 'guest_massage_devices_bind_key_uq') || isUniqueViolation(error, 'guest_massage_devices_space_mode_uq')) {
      const again = await replay(deps.sql);
      if (again !== null) return deviceRowOf(deps.sql, again);
      throw conflict('GM_DEVICE_TAKEN', '这个位置刚刚绑了另一台同种 APK：请刷新后再试', { field: 'spaceId' });
    }
    if (isUniqueViolation(error, 'room_terminals_space_active_uq')) throw conflict('TERMINAL_TAKEN', '这个位置刚刚绑了一台终端：请再点一次绑定', { field: 'spaceId' });
    throw error;
  }
  return deviceRowOf(deps.sql, deviceId);
}

/**
 * 后台解绑一只 APK（要「维护技师名册」）：只改状态（历史留着），电视上重新出终端号。
 * 这个位置的终端是对客按摩电视绑定时建的、这个位置也没有别的电视绑着了 → 那一行终端一起解绑（不留一台虚的终端）。
 * 锁：空间一行 → 这个位置在用的终端一行 → 这只 APK 一行（与绑定的「空间 → 终端 → 已绑设备」同向）
 */
export async function unbindDevice(deps: Deps, id: number, ctx: OpContext): Promise<void> {
  const store = currentStoreId();
  const [pre] = await deps.sql<{ spaceId: number | null }[]>`SELECT space_id FROM guest_massage_devices WHERE id = ${id} AND store_id = ${store}`;
  if (!pre) throw notFound('这台电视不存在');
  if (pre.spaceId === null) return;
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await tx`SELECT id FROM spaces WHERE id = ${pre.spaceId} FOR UPDATE`;
    const [rt] = await tx<{ id: number; ours: boolean }[]>`
      SELECT rt.id, EXISTS (SELECT 1 FROM guest_massage_devices g WHERE g.key_hash = rt.device_hash) AS ours
      FROM room_terminals rt WHERE rt.space_id = ${pre.spaceId} AND rt.store_id = ${store} AND rt.active FOR UPDATE`;
    const [d] = await tx<{ status: string; spaceId: number; mode: PairedDeviceMode }[]>`
      SELECT status, space_id, mode FROM guest_massage_devices WHERE id = ${id} AND store_id = ${store} FOR UPDATE`;
    if (!d || d.status !== 'bound') return;
    const at = ctx.at ?? new Date();
    await tx`UPDATE guest_massage_devices SET status = 'ended', ended_by = ${ctx.actor.id}, ended_at = ${at}, end_reason = '后台解绑' WHERE id = ${id}`;
    let terminalEnded = false;
    if (rt?.ours) {
      const [left] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM guest_massage_devices WHERE space_id = ${d.spaceId} AND status = 'bound'`;
      if (!left?.n) {
        await tx`UPDATE room_terminals SET active = false, ended_by = ${ctx.actor.id}, ended_at = ${at} WHERE id = ${rt.id}`;
        terminalEnded = true;
      }
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'guest_massage_device_unbind',
      targetType: 'guest_massage_device',
      targetId: id,
      detail: { app: GM_DEVICE_MODE_LABELS[d.mode], spaceId: Number(d.spaceId), ...(terminalEnded ? { terminalEnded: Number(rt!.id) } : {}) },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
}

interface DeviceRowSql {
  id: number;
  mode: PairedDeviceMode;
  spaceId: number;
  code: string;
  displayName: string;
  businessType: string;
  boundByName: string | null;
  boundAt: string;
  firstIp: string;
  lastIp: string;
  lastSeenAt: string | null;
  online: boolean;
}

const deviceRowsSql = (db: Db) => db`
  SELECT d.id, d.mode, d.space_id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name, sp.business_type,
         st.display_name AS bound_by_name, d.bound_at, d.first_ip, d.last_ip, d.last_seen_at,
         coalesce(d.last_seen_at > now() - make_interval(secs => ${GM_DEVICE_OFFLINE_SECONDS}), false) AS online
  FROM guest_massage_devices d JOIN spaces sp ON sp.id = d.space_id LEFT JOIN staff st ON st.id = d.bound_by`;

const rowOf = (r: DeviceRowSql): GuestMassageDeviceRow => ({
  id: Number(r.id),
  mode: r.mode,
  spaceId: Number(r.spaceId),
  spaceLabel: isLobbyBusinessType(r.businessType) ? r.code : spaceLabel(r.code, r.displayName),
  boundByName: r.boundByName ?? '',
  boundAt: new Date(r.boundAt).toISOString(),
  firstIp: r.firstIp,
  lastIp: r.lastIp,
  lastSeenAt: r.lastSeenAt ? new Date(r.lastSeenAt).toISOString() : null,
  online: r.online,
});

async function deviceRowOf(db: Db, id: number): Promise<GuestMassageDeviceRow> {
  const [r] = await db<DeviceRowSql[]>`${deviceRowsSql(db)} WHERE d.id = ${id}`;
  if (!r) throw notFound('这台电视不存在');
  return rowOf(r);
}

/** 后台列表：本店在用的对客按摩电视（待绑的号不列出来——要照电视上看到的输入，不能在后台随手点一个绑） */
export async function devicesView(db: Db, canManage: boolean): Promise<GuestMassageDevicesView> {
  const rows = await db<DeviceRowSql[]>`
    ${deviceRowsSql(db)} WHERE d.status = 'bound' AND d.store_id = ${currentStoreId()}
    ORDER BY coalesce(sp.bed_no, sp.code), d.mode`;
  return { serverTime: new Date().toISOString(), canManage, devices: rows.map(rowOf) };
}

// ───────────────────────── 路由 ─────────────────────────

/** 电视这一侧不用登录的两个接口（设备状态、领号）；对客按摩其余接口的守卫见 guestMassageTerminalGuard */
export function registerGuestMassageDeviceRoutes(app: FastifyInstance, deps: Deps, legacyOf: (req: FastifyRequest) => Promise<LegacyBinding | null>) {
  const { sql } = deps;

  /** 发了新钥匙的写上 Cookie，再按这把钥匙（没发新的用原来那把）重新认一次：返回的是这只 APK 现在的状态 */
  const stateWithKey = async (req: FastifyRequest, reply: FastifyReply, key: string | null) => {
    if (key) setDeviceCookie(deps, req, reply, key);
    req.gmDevice = await findDeviceByKey(sql, keyHashOf(key ?? req.cookies[GM_DEVICE_COOKIE]), req.ip, GUEST_MASSAGE_MODES);
    return deviceState(deps, req, async () => null);
  };

  app.get(`${GM_DEVICE_PATH}/device`, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const state = await deviceState(deps, req, () => legacyOf(req));
    // 每次打开页面把钥匙的 Cookie 顺延一年（已经解绑的不再顺延）
    const key = req.cookies[GM_DEVICE_COOKIE];
    if (req.gmDevice && req.gmDevice.status !== 'ended' && key) setDeviceCookie(deps, req, reply, key);
    return state;
  });

  // 领号、换钥匙：频率限制在所有接口前由 onRequest 统一执行（lib/protect.ts：有登录按会话、认出钥匙按设备、都没有按来源地址），
  // 领号另外按来源地址限次（enrollLimiter）
  app.post(`${GM_DEVICE_PATH}/device/enroll`, async (req, reply) => {
    const { key } = await enrollDevice(deps, req, req.body);
    return stateWithKey(req, reply, key);
  });

  app.post(`${GM_DEVICE_PATH}/device/adopt`, async (req, reply) => {
    const legacy = await legacyOf(req);
    if (!legacy) throw conflict('TERMINAL_NOT_BOUND', '这台电视没有用终端号登录并绑好位置：请看电视上的终端号，到后台绑定');
    const { key } = await adoptLegacyDevice(deps, req, req.body, legacy, ctxOf(req));
    return stateWithKey(req, reply, key);
  });

  // 后台：看要能看「包房终端」页；绑定、解绑要「维护技师名册」（与解绑包房终端同一项）
  const read = guardAny('technician.dispatch', 'technician.manage', 'frontdesk.operate', 'room.operate', 'room.arrange', 'room.dispatch');
  const manage = guard('technician.manage');
  const view = (req: FastifyRequest) => devicesView(sql, can(req.actor, 'technician.manage'));

  app.get('/api/guest-massage/devices', { preHandler: read }, async (req) => view(req));
  app.get('/api/guest-massage/devices/lookup', { preHandler: manage }, async (req) => lookupDevice(sql, req.query ?? {}));
  app.get('/api/guest-massage/devices/positions', { preHandler: manage }, async () => devicePositions(sql));
  app.post('/api/guest-massage/devices/bind', { preHandler: manage }, async (req) => bindDevice(deps, req.body, ctxOf(req)));
  app.post('/api/guest-massage/devices/:id/unbind', { preHandler: manage }, async (req) => {
    await unbindDevice(deps, parse(idParam, req.params).id, ctxOf(req));
    return view(req);
  });
}

/** 包房钟控面板 APK 免账号登录的设备状态、领 6 位码与旧登录平滑转换接口（店主 2026-12-28） */
export function registerRoomPanelDeviceRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;

  const legacyOf = async (req: FastifyRequest): Promise<LegacyBinding | null> => {
    if (!req.hasSession || req.panelDevice?.bound || !can(req.actor, 'technician.roomTerminal')) return null;
    const b = await boundOf(sql, req.actor, deviceOf(req));
    return b ? { staffId: req.actor.id, terminalId: b.id, spaceId: b.spaceId } : null;
  };

  const stateWithPanelKey = async (req: FastifyRequest, reply: FastifyReply, key: string | null) => {
    if (key) setDeviceCookie(deps, req, reply, key, PANEL_DEVICE_COOKIE, PANEL_DEVICE_PATH);
    req.panelDevice = await findDeviceByKey(sql, keyHashOf(key ?? req.cookies[PANEL_DEVICE_COOKIE]), req.ip, PANEL_MODES);
    return deviceStateFor(deps, req.panelDevice, async () => null);
  };

  app.get(PANEL_DEVICE_URL, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const state = await deviceStateFor(deps, req.panelDevice, () => legacyOf(req));
    const key = req.cookies[PANEL_DEVICE_COOKIE];
    if (req.panelDevice && req.panelDevice.status !== 'ended' && key) setDeviceCookie(deps, req, reply, key, PANEL_DEVICE_COOKIE, PANEL_DEVICE_PATH);
    return state;
  });

  app.post(`${PANEL_DEVICE_URL}/enroll`, async (req, reply) => {
    const { key } = await enrollDeviceFor(deps, req, req.panelDevice, 'panel');
    return stateWithPanelKey(req, reply, key);
  });

  app.post(`${PANEL_DEVICE_URL}/adopt`, async (req, reply) => {
    const legacy = await legacyOf(req);
    if (!legacy) throw conflict('TERMINAL_NOT_BOUND', '这台面板没有用终端号登录并绑好位置：请看面板上的 6 位设备码，到后台绑定');
    const body = parse(PanelAdoptInput, req.body);
    const { key } = await adoptLegacyDeviceFor(deps, req, req.panelDevice, 'panel', legacy, ctxOf(req), body?.clientKey);
    return stateWithPanelKey(req, reply, key);
  });
}
