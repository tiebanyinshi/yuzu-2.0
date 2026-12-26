// 技师手机端：一人一机设备绑定与小程序换机审批（docs/TECH_MOBILE.md）。
// 加锁顺序（docs/LOCKING.md「技师手机端」）：
//   1. 设备标识咨询锁 tech_mobile_device_key:<deviceKey>（涉及新设备键时）
//   2. 员工账号咨询锁 tech_mobile_staff:<staffId>
//   3. 行锁 tech_mobile_rebind_requests → tech_mobile_devices（按 id 升序）
// 严禁先锁员工再锁设备标识，避免与另一员工绑定同一台手机反向加锁。

import { z } from 'zod';
import { departmentName, isPositionKey, isTopAccount, positionOf } from '@shared/positions';
import {
  maskDeviceKey,
  TECH_MOBILE_DEVICE_HEADER,
  TECH_MOBILE_MODEL_HEADER,
  TECH_MOBILE_OS_HEADER,
  type TechMobileDeviceAdminRow,
  type TechMobileDeviceInfo,
  type TechMobileDevicesAdminView,
  type TechMobileDeviceState,
  type TechMobileRebindRow,
} from '@shared/tech-mobile';
import type { FastifyRequest } from 'fastify';
import type { Db, Sql, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Actor } from '../../lib/context';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { onDuplicate } from '../../lib/duplicate';
import { notify, orgScope, storeCond } from '../oa';
import { dropStaffMpSessions } from '../staffmp';
import { loadTechMobileSettings, storeRecipientsFor } from './settings';

export interface RequestDeviceMeta {
  deviceKey: string;
  deviceModel: string;
  deviceOs: string;
}

const cleanStr = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function deviceMetaFromHeaders(req: FastifyRequest): RequestDeviceMeta {
  return {
    deviceKey: cleanStr(req.headers[TECH_MOBILE_DEVICE_HEADER], 128),
    deviceModel: cleanStr(req.headers[TECH_MOBILE_MODEL_HEADER], 80),
    deviceOs: cleanStr(req.headers[TECH_MOBILE_OS_HEADER], 80),
  };
}

async function lockDeviceAndStaff(tx: Tx, deviceKey: string | null, staffId: number) {
  if (deviceKey) await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`tech_mobile_device_key:${deviceKey}`}, 0))`;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`tech_mobile_staff:${staffId}`}, 0))`;
}

export async function getActiveDevice(db: Db, staffId: number): Promise<(TechMobileDeviceInfo & { rawKey: string }) | null> {
  const [row] = await db<
    {
      id: number;
      deviceKey: string;
      deviceModel: string;
      deviceOs: string;
      boundAt: Date | string;
      lastSeenAt: Date | string;
    }[]
  >`
    SELECT id, device_key, device_model, device_os, bound_at, last_seen_at
    FROM tech_mobile_devices
    WHERE staff_id = ${staffId} AND revoked_at IS NULL
    LIMIT 1`;
  if (!row) return null;
  return {
    id: Number(row.id),
    rawKey: row.deviceKey,
    deviceKeyMask: maskDeviceKey(row.deviceKey),
    deviceModel: row.deviceModel,
    deviceOs: row.deviceOs,
    boundAt: new Date(row.boundAt).toISOString(),
    lastSeenAt: new Date(row.lastSeenAt).toISOString(),
  };
}

export async function getDeviceState(db: Db, staffId: number, deviceKey: string): Promise<{ state: TechMobileDeviceState; active: TechMobileDeviceInfo | null }> {
  const settings = await loadTechMobileSettings(db);
  const active = await getActiveDevice(db, staffId);
  const info: TechMobileDeviceInfo | null = active
    ? { id: active.id, deviceKeyMask: active.deviceKeyMask, deviceModel: active.deviceModel, deviceOs: active.deviceOs, boundAt: active.boundAt, lastSeenAt: active.lastSeenAt }
    : null;
  if (!settings.strictDeviceBind) return { state: active ? (deviceKey && active.rawKey === deviceKey ? 'matched' : 'bypass') : 'bypass', active: info };
  if (!active) return { state: 'unbound', active: null };
  if (deviceKey && active.rawKey === deviceKey) return { state: 'matched', active: info };
  return { state: 'mismatch', active: info };
}

/** 强绑定门禁：开启一人一机时，未绑定返回 DEVICE_UNBOUND，设备不匹配返回 DEVICE_MISMATCH */
export async function assertDeviceReady(db: Db, staffId: number, meta: RequestDeviceMeta): Promise<void> {
  const settings = await loadTechMobileSettings(db);
  if (!settings.strictDeviceBind) return;
  const active = await getActiveDevice(db, staffId);
  if (!active) {
    throw new AppError(403, 'DEVICE_UNBOUND', '当前账号尚未绑定手机设备，请先在技师手机端确认绑定本机');
  }
  if (!meta.deviceKey || active.rawKey !== meta.deviceKey) {
    throw new AppError(403, 'DEVICE_MISMATCH', '当前手机与账号已绑定设备不一致（一人一机），请先在小程序提交换机审批', {
      boundDeviceModel: active.deviceModel || '已绑定设备',
      boundAt: active.boundAt,
    });
  }
  // 轻量更新活跃时间（超过 5 分钟才写，避免高频写库）
  if (Date.now() - Date.parse(active.lastSeenAt) > 5 * 60_000) {
    await db`
      UPDATE tech_mobile_devices
      SET last_seen_at = now(),
          device_model = CASE WHEN ${meta.deviceModel} <> '' THEN ${meta.deviceModel} ELSE device_model END,
          device_os = CASE WHEN ${meta.deviceOs} <> '' THEN ${meta.deviceOs} ELSE device_os END
      WHERE id = ${active.id} AND revoked_at IS NULL`;
  }
}

const BindDeviceInput = z.object({
  deviceKey: z.string('缺少设备标识').trim().min(8, '设备标识无效').max(128, '设备标识过长'),
  deviceModel: z.string().trim().max(80).default(''),
  deviceOs: z.string().trim().max(80).default(''),
});

/** 首次绑定当前手机（一人一机：一账号仅一台，一机仅一人） */
export async function bindMyDevice(sql: Sql, actor: Actor, raw: unknown, ip: string): Promise<TechMobileDeviceInfo> {
  const input = parse(BindDeviceInput, raw);
  return withTx(sql, async (tx) => {
    await lockDeviceAndStaff(tx, input.deviceKey, actor.id);
    const [mine] = await tx<{ id: number; deviceKey: string; deviceModel: string; deviceOs: string; boundAt: Date | string; lastSeenAt: Date | string }[]>`
      SELECT id, device_key, device_model, device_os, bound_at, last_seen_at
      FROM tech_mobile_devices WHERE staff_id = ${actor.id} AND revoked_at IS NULL FOR UPDATE`;
    if (mine) {
      if (mine.deviceKey === input.deviceKey) {
        return {
          id: Number(mine.id),
          deviceKeyMask: maskDeviceKey(mine.deviceKey),
          deviceModel: mine.deviceModel,
          deviceOs: mine.deviceOs,
          boundAt: new Date(mine.boundAt).toISOString(),
          lastSeenAt: new Date(mine.lastSeenAt).toISOString(),
        };
      }
      throw conflict('DEVICE_ALREADY_BOUND', '你的账号已绑定其他手机，更换设备请先提交换机审批');
    }
    const [other] = await tx<{ displayName: string }[]>`
      SELECT s.display_name FROM tech_mobile_devices d JOIN staff s ON s.id = d.staff_id
      WHERE d.device_key = ${input.deviceKey} AND d.revoked_at IS NULL LIMIT 1`;
    if (other) {
      throw conflict('DEVICE_TAKEN', `这台手机已绑定给同事「${other.displayName}」（一人一机），请先由管理员解绑或使用本人手机`);
    }
    const [created] = await tx<{ id: number; boundAt: Date | string; lastSeenAt: Date | string }[]>`
      INSERT INTO tech_mobile_devices (staff_id, device_key, device_model, device_os)
      VALUES (${actor.id}, ${input.deviceKey}, ${input.deviceModel}, ${input.deviceOs})
      RETURNING id, bound_at, last_seen_at`;
    const id = Number(created!.id);
    const [tech] = await tx<{ id: number }[]>`SELECT id FROM technicians WHERE staff_id = ${actor.id} AND active LIMIT 1`;
    if (tech) {
      await tx`
          INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
          VALUES (${currentStoreId()}, ${tech.id}, 'device_bound', 'mobile', 'system', ${maskDeviceKey(input.deviceKey)},
                  ${`绑定本人设备 ${input.deviceModel || '手机'}（${input.deviceOs || '未知系统'}）`}, ${actor.id})`;
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_device_bound',
      targetType: 'tech_mobile_device',
      targetId: id,
      detail: { deviceKeyMask: maskDeviceKey(input.deviceKey), deviceModel: input.deviceModel, deviceOs: input.deviceOs },
      ip,
    });
    return {
      id,
      deviceKeyMask: maskDeviceKey(input.deviceKey),
      deviceModel: input.deviceModel,
      deviceOs: input.deviceOs,
      boundAt: new Date(created!.boundAt).toISOString(),
      lastSeenAt: new Date(created!.lastSeenAt).toISOString(),
    };
  }).catch(
    onDuplicate({
      tech_mobile_devices_staff_active_uq: () => conflict('DEVICE_ALREADY_BOUND', '你的账号已绑定其他手机，更换设备请先提交换机审批'),
      tech_mobile_devices_key_active_uq: () => conflict('DEVICE_TAKEN', '这台手机已绑定给其他同事（一人一机），不能重复绑定'),
    }),
  );
}

type RawRebindRow = Omit<TechMobileRebindRow, 'department' | 'positionTitle' | 'oldDeviceModel' | 'newDeviceKeyMask'> & {
  position: string | null;
  oldDeviceModel: string | null;
  newDeviceKey: string;
};

/** 岗位写成页面上看的部门、职务两栏；没有岗位的都为空 */
function positionColumns(position: string | null): { department: string | null; positionTitle: string | null } {
  const pos = isPositionKey(position) ? positionOf(position) : null;
  return { department: pos ? departmentName(pos.department) || null : null, positionTitle: pos?.title ?? null };
}

function mapRebindRow({ position, newDeviceKey, ...r }: RawRebindRow): TechMobileRebindRow {
  return { ...r, ...positionColumns(position), oldDeviceModel: r.oldDeviceModel ?? '', newDeviceKeyMask: maskDeviceKey(newDeviceKey) };
}

const REBIND_SELECT = (db: Db) => db`
  SELECT r.id, r.staff_id, s.display_name AS staff_name, s.username, s.position,
         t.tech_no, t.name AS tech_name,
         od.device_model AS old_device_model, od.bound_at AS old_bound_at,
         r.new_device_key, r.new_device_model, r.new_device_os,
         r.reason, r.status, ds.display_name AS decided_by_name, r.decided_at, r.decision_note, r.created_at
  FROM tech_mobile_rebind_requests r
  JOIN staff s ON s.id = r.staff_id
  LEFT JOIN technicians t ON t.staff_id = r.staff_id AND t.active
  LEFT JOIN tech_mobile_devices od ON od.id = r.old_device_id
  LEFT JOIN staff ds ON ds.id = r.decided_by`;

export async function listMyRebindRequests(db: Db, staffId: number): Promise<TechMobileRebindRow[]> {
  const rows = await db<RawRebindRow[]>`
    ${REBIND_SELECT(db)}
    WHERE r.staff_id = ${staffId}
    ORDER BY r.id DESC LIMIT 20`;
  return rows.map(mapRebindRow);
}

async function myRebindRequest(db: Db, staffId: number, id: number): Promise<TechMobileRebindRow> {
  const found = (await listMyRebindRequests(db, staffId)).find((x) => x.id === id);
  if (!found) throw notFound('换机申请不存在');
  return found;
}

const RebindSubmitInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
  reason: z.string('请填写换机原因').trim().min(2, '换机原因至少 2 个字').max(200, '换机原因最多 200 字'),
  newDeviceKey: z
    .string()
    .trim()
    .max(128)
    .refine((v) => v === '' || v.length >= 8, '新设备标识无效')
    .default(''),
  newDeviceModel: z.string().trim().max(80).default(''),
  newDeviceOs: z.string().trim().max(80).default(''),
});

/** 员工在汤崎 OA 小程序中提交换机审批 */
export async function submitRebindRequest(sql: Sql, actor: Actor, raw: unknown, ip: string): Promise<TechMobileRebindRow> {
  const input = parse(RebindSubmitInput, raw);
  const storeId = actor.storeId ?? currentStoreId();
  const id = await withTx(sql, async (tx) => {
    await lockDeviceAndStaff(tx, input.newDeviceKey || null, actor.id);
    // 幂等重提：同一个 clientKey 返回原申请单
    const [existing] = await tx<{ id: number; staffId: number }[]>`
      SELECT id, staff_id FROM tech_mobile_rebind_requests WHERE client_key = ${input.clientKey}`;
    if (existing) {
      if (Number(existing.staffId) !== actor.id) throw conflict('IDEMPOTENCY_CONFLICT', '操作编号冲突，请刷新后重试');
      return Number(existing.id);
    }
    const [pending] = await tx<{ id: number }[]>`
      SELECT id FROM tech_mobile_rebind_requests WHERE staff_id = ${actor.id} AND status = 'pending' FOR UPDATE`;
    if (pending) throw conflict('REBIND_PENDING', '你已经有一条待审批的换机申请，请等待主管审批或先撤回后再提交');
    const [oldDev] = await tx<{ id: number; deviceKey: string }[]>`
      SELECT id, device_key FROM tech_mobile_devices WHERE staff_id = ${actor.id} AND revoked_at IS NULL FOR UPDATE`;
    if (!oldDev) throw conflict('DEVICE_NOT_BOUND', '当前账号尚未绑定设备，直接绑定当前手机即可，无需提交换机审批');
    if (input.newDeviceKey) {
      if (input.newDeviceKey === oldDev.deviceKey) {
        throw badRequest('当前就是已绑定的设备，无需换机审批');
      }
      const [taken] = await tx<{ displayName: string }[]>`
        SELECT s.display_name FROM tech_mobile_devices d JOIN staff s ON s.id = d.staff_id
        WHERE d.device_key = ${input.newDeviceKey} AND d.revoked_at IS NULL AND d.staff_id <> ${actor.id} LIMIT 1`;
      if (taken) throw conflict('DEVICE_TAKEN', `新手机已绑定给同事「${taken.displayName}」，请先解绑后再申请换机`);
    }
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO tech_mobile_rebind_requests (store_id, staff_id, old_device_id, new_device_key, new_device_model, new_device_os, reason, client_key)
      VALUES (${storeId}, ${actor.id}, ${oldDev.id}, ${input.newDeviceKey}, ${input.newDeviceModel}, ${input.newDeviceOs}, ${input.reason}, ${input.clientKey})
      RETURNING id`;
    const reqId = Number(row!.id);
    const [tech] = await tx<{ id: number; techNo: string }[]>`SELECT id, tech_no FROM technicians WHERE staff_id = ${actor.id} AND active LIMIT 1`;
    if (tech) {
      await tx`
        INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
        VALUES (${storeId}, ${tech.id}, 'device_rebind_requested', 'mobile', 'admin', ${`HJ-${reqId}`},
                ${`提交换机审批：${input.reason}${input.newDeviceModel ? `（新机 ${input.newDeviceModel}）` : ''}`.slice(0, 300)}, ${actor.id})`;
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_rebind_requested',
      targetType: 'tech_mobile_rebind_request',
      targetId: reqId,
      detail: { reason: input.reason, newDeviceModel: input.newDeviceModel, newDeviceKeyMask: maskDeviceKey(input.newDeviceKey) },
      ip,
    });
    const approvers = (await storeRecipientsFor(tx, storeId, 'techMobile.deviceApprove')).filter((sid) => sid !== actor.id);
    if (approvers.length) {
      await notify(tx, approvers, {
        kind: 'approval_todo',
        title: `技师手机端换机审批：${actor.displayName}${tech ? `（${tech.techNo} 号）` : ''}`,
        body: `换机原因：${input.reason}${input.newDeviceModel ? `；新设备：${input.newDeviceModel}` : ''}`,
        link: '/admin/tech-mobile?tab=devices',
        ref: { type: 'tech_mobile_rebind', id: reqId },
      });
    }
    return reqId;
  });
  return myRebindRequest(sql, actor.id, id);
}

/** 员工撤回自己待审批的换机申请 */
export async function withdrawMyRebindRequest(sql: Sql, actor: Actor, id: number, ip: string): Promise<TechMobileRebindRow> {
  await withTx(sql, async (tx) => {
    await lockDeviceAndStaff(tx, null, actor.id);
    const [r] = await tx<{ id: number; staffId: number; status: string }[]>`
      SELECT id, staff_id, status FROM tech_mobile_rebind_requests WHERE id = ${id} FOR UPDATE`;
    if (!r || Number(r.staffId) !== actor.id) throw notFound('换机申请不存在');
    if (r.status !== 'pending') throw conflict('REBIND_DECIDED', '这条换机申请已处理，不能再撤回');
    await tx`UPDATE tech_mobile_rebind_requests SET status = 'withdrawn', decided_by = ${actor.id}, decided_at = now(), decision_note = '员工自行撤回' WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_rebind_decided',
      targetType: 'tech_mobile_rebind_request',
      targetId: id,
      detail: { decision: 'withdrawn' },
      ip,
    });
  });
  return myRebindRequest(sql, actor.id, id);
}

const DecideRebindInput = z.object({
  decision: z.enum(['approve', 'reject'], '请选择批准或驳回'),
  note: z.string().trim().max(200, '审批说明最多 200 字').default(''),
});

/** 审批人（保健部负责人 / 人事负责人 / 总经办 / 总裁）审批员工换机申请 */
export async function decideRebindRequest(sql: Sql, actor: Actor, id: number, raw: unknown, ip: string): Promise<TechMobileRebindRow> {
  const input = parse(DecideRebindInput, raw);
  if (input.decision === 'reject' && input.note.length < 2) {
    throw badRequest('驳回换机申请请填写驳回原因（至少 2 个字）', { field: 'note' });
  }
  const scope = await orgScope(sql, actor);
  const [peek] = await sql<{ staffId: number; newDeviceKey: string }[]>`
    SELECT r.staff_id, r.new_device_key
    FROM tech_mobile_rebind_requests r JOIN staff s ON s.id = r.staff_id
    WHERE r.id = ${id} AND ${storeCond(sql, scope)} AND (${scope.all} OR s.role <> 'owner')`;
  if (!peek) throw notFound('换机申请不存在，或不在你的管理门店范围内');

  const staffId = Number(peek.staffId);
  await withTx(sql, async (tx) => {
    await lockDeviceAndStaff(tx, peek.newDeviceKey || null, staffId);
    const [ok] = await tx`
      SELECT 1 FROM staff s WHERE s.id = ${staffId} AND ${storeCond(tx, scope)} AND (${scope.all} OR s.role <> 'owner')`;
    if (!ok) throw notFound('换机申请不在你的管理门店范围内');
    const [reqRow] = await tx<{ id: number; storeId: number; status: string; newDeviceKey: string; newDeviceModel: string; newDeviceOs: string; reason: string }[]>`
      SELECT id, store_id, status, new_device_key, new_device_model, new_device_os, reason
      FROM tech_mobile_rebind_requests WHERE id = ${id} FOR UPDATE`;
    if (!reqRow) throw notFound('换机申请不存在');
    if (reqRow.status !== 'pending') throw conflict('REBIND_DECIDED', '这条换机申请已经被处理过，请刷新');

    const [tech] = await tx<{ id: number }[]>`SELECT id FROM technicians WHERE staff_id = ${staffId} AND active LIMIT 1`;

    if (input.decision === 'approve') {
      // 检查新设备有没有在这期间被别人绑定
      if (reqRow.newDeviceKey) {
        const [taken] = await tx<{ displayName: string }[]>`
          SELECT s.display_name FROM tech_mobile_devices d JOIN staff s ON s.id = d.staff_id
          WHERE d.device_key = ${reqRow.newDeviceKey} AND d.revoked_at IS NULL AND d.staff_id <> ${staffId} LIMIT 1`;
        if (taken) throw conflict('DEVICE_TAKEN', `新手机目前绑定在同事「${taken.displayName}」名下，请先解绑后再批准`);
      }
      // 1. 吊销原设备绑定
      await tx`
        UPDATE tech_mobile_devices
        SET revoked_at = now(), revoke_reason = 'rebind_approved', revoked_by = ${actor.id}
        WHERE staff_id = ${staffId} AND revoked_at IS NULL`;
      // 2. 若申请带了新设备标识，直接自动绑定新设备；未带则释放名额让员工在新手机首次绑定
      if (reqRow.newDeviceKey) {
        await tx`
          INSERT INTO tech_mobile_devices (staff_id, device_key, device_model, device_os)
          VALUES (${staffId}, ${reqRow.newDeviceKey}, ${reqRow.newDeviceModel}, ${reqRow.newDeviceOs})`;
      }
      // 3. 强制清退该员工在旧手机上的员工小程序会话（避免旧手机继续操作）
      await dropStaffMpSessions(tx, staffId);
      await tx`
        UPDATE tech_mobile_rebind_requests
        SET status = 'approved', decided_by = ${actor.id}, decided_at = now(), decision_note = ${input.note}
        WHERE id = ${id}`;
      if (tech) {
        await tx`
          INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
          VALUES (${reqRow.storeId}, ${tech.id}, 'device_rebind_decided', 'admin', 'mobile', ${`HJ-${id}`},
                  ${`换机审批已通过${reqRow.newDeviceKey ? `，已切换至新设备 ${reqRow.newDeviceModel || ''}` : '，旧设备已解绑，请在新手机绑定'}`.slice(0, 300)}, ${actor.id})`;
      }
      await notify(tx, [staffId], {
        kind: 'approval_result',
        title: '技师手机端换机审批已通过',
        body: reqRow.newDeviceKey
          ? `你的换机申请已由 ${actor.displayName} 批准，新设备（${reqRow.newDeviceModel || '新手机'}）已生效，请在新手机重新登录使用。`
          : `你的换机申请已由 ${actor.displayName} 批准，原设备已解绑，请在新手机登录汤崎 OA 进入技师手机端绑定。`,
        link: '/pages/tech-mobile/index',
        ref: { type: 'tech_mobile_rebind_result', id },
      });
    } else {
      await tx`
        UPDATE tech_mobile_rebind_requests
        SET status = 'rejected', decided_by = ${actor.id}, decided_at = now(), decision_note = ${input.note}
        WHERE id = ${id}`;
      if (tech) {
        await tx`
          INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
          VALUES (${reqRow.storeId}, ${tech.id}, 'device_rebind_decided', 'admin', 'mobile', ${`HJ-${id}`},
                  ${`换机审批已驳回：${input.note}`.slice(0, 300)}, ${actor.id})`;
      }
      await notify(tx, [staffId], {
        kind: 'approval_result',
        title: '技师手机端换机审批未通过',
        body: `${actor.displayName} 驳回了你的换机申请，原因：${input.note}`,
        link: '/pages/tech-mobile/index',
        ref: { type: 'tech_mobile_rebind_result', id },
      });
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_rebind_decided',
      targetType: 'tech_mobile_rebind_request',
      targetId: id,
      detail: { decision: input.decision, targetStaffId: staffId, note: input.note },
      ip,
    });
  });

  const rows = await listAdminRebindRequests(sql, actor, id);
  const found = rows[0];
  if (!found) throw notFound('换机申请不存在');
  return found;
}

const UnbindInput = z.object({ reason: z.string().trim().min(2, '请填写解绑原因（至少 2 个字）').max(200).default('管理员手动解绑') });

/** 管理员强制解绑设备并下线该员工小程序会话 */
export async function adminForceUnbindDevice(sql: Sql, actor: Actor, deviceId: number, raw: unknown, ip: string): Promise<{ ok: true }> {
  const { reason } = parse(UnbindInput, raw ?? {});
  const scope = await orgScope(sql, actor);
  const [peek] = await sql<{ staffId: number; role: string; position: string | null }[]>`
    SELECT d.staff_id, s.role, s.position
    FROM tech_mobile_devices d JOIN staff s ON s.id = d.staff_id
    WHERE d.id = ${deviceId} AND d.revoked_at IS NULL AND ${storeCond(sql, scope)} AND (${scope.all} OR s.role <> 'owner')`;
  if (!peek) throw notFound('设备绑定记录不存在，或不在你的管理门店范围内');
  if (isTopAccount(peek.role as never, peek.position) && !isTopAccount(actor.role, actor.position)) {
    throw forbidden('只有总裁或技术支持部能解绑顶级账号的设备');
  }
  const staffId = Number(peek.staffId);
  await withTx(sql, async (tx) => {
    await lockDeviceAndStaff(tx, null, staffId);
    const [d] = await tx<{ id: number; deviceModel: string }[]>`
      SELECT id, device_model FROM tech_mobile_devices WHERE id = ${deviceId} AND staff_id = ${staffId} AND revoked_at IS NULL FOR UPDATE`;
    if (!d) throw notFound('该设备已解绑，请刷新');
    await tx`UPDATE tech_mobile_devices SET revoked_at = now(), revoke_reason = 'admin', revoked_by = ${actor.id} WHERE id = ${deviceId}`;
    await dropStaffMpSessions(tx, staffId);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'tech_mobile_device_unbound',
      targetType: 'tech_mobile_device',
      targetId: deviceId,
      detail: { targetStaffId: staffId, deviceModel: d.deviceModel, reason },
      ip,
    });
    await notify(tx, [staffId], {
      kind: 'system',
      title: '技师手机端设备已由管理员解绑',
      body: `${actor.displayName} 解绑了你的设备（${d.deviceModel || '手机'}），原因：${reason}。请在新手机重新登录并绑定。`,
      link: '/pages/tech-mobile/index',
    });
  });
  return { ok: true };
}

export async function listAdminRebindRequests(db: Db, actor: Actor, onlyId?: number): Promise<TechMobileRebindRow[]> {
  const scope = await orgScope(db, actor);
  const rows = await db<RawRebindRow[]>`
    ${REBIND_SELECT(db)}
    WHERE ${storeCond(db, scope)} AND (${scope.all} OR s.role <> 'owner')
      ${onlyId === undefined ? db`` : db`AND r.id = ${onlyId}`}
    ORDER BY (r.status = 'pending') DESC, r.id DESC
    LIMIT 100`;
  return rows.map(mapRebindRow);
}

export async function listDevicesAdmin(db: Db, actor: Actor): Promise<TechMobileDevicesAdminView> {
  const scope = await orgScope(db, actor);
  const [settings, devRows, rebindRequests] = await Promise.all([
    loadTechMobileSettings(db),
    db<(Omit<TechMobileDeviceAdminRow, 'department' | 'positionTitle' | 'deviceKeyMask'> & { position: string | null; deviceKey: string })[]>`
      SELECT d.id, d.staff_id, s.display_name, s.username, s.position,
             t.tech_no, t.name AS tech_name,
             d.device_key, d.device_model, d.device_os, d.bound_at, d.last_seen_at
      FROM tech_mobile_devices d
      JOIN staff s ON s.id = d.staff_id
      LEFT JOIN technicians t ON t.staff_id = d.staff_id AND t.active
      WHERE d.revoked_at IS NULL AND ${storeCond(db, scope)} AND (${scope.all} OR s.role <> 'owner')
      ORDER BY d.bound_at DESC, d.id DESC`,
    listAdminRebindRequests(db, actor),
  ]);
  const devices: TechMobileDeviceAdminRow[] = devRows.map(({ position, deviceKey, ...r }) => ({ ...r, ...positionColumns(position), deviceKeyMask: maskDeviceKey(deviceKey) }));
  return { strictDeviceBind: settings.strictDeviceBind, devices, rebindRequests };
}
