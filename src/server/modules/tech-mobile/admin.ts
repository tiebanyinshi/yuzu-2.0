// 后台「WCP 应用工作台 → 技师手机端」（/api/admin/tech-mobile/*，docs/TECH_MOBILE.md）：
//   GET  /api/admin/tech-mobile/overview                  今日概览、预约接钟回执看板与统计
//   PUT  /api/admin/tech-mobile/settings                  保存应用设置（techMobile.manage）
//   GET  /api/admin/tech-mobile/links                     技师名册与 WCP 员工账号关联（含手机号/姓名自动匹配建议）
//   PUT  /api/admin/tech-mobile/links/:technicianId       关联或解绑技师对应的 WCP 员工账号（复用 technicians.staff_id）
//   GET  /api/admin/tech-mobile/devices                   已绑定设备与换机审批列表
//   POST /api/admin/tech-mobile/devices/:id/unbind        管理员强制解绑设备并下线旧会话（techMobile.deviceApprove）
//   POST /api/admin/tech-mobile/rebind-requests/:id/decide 审批员工换机申请（techMobile.deviceApprove）
//   GET  /api/admin/tech-mobile/disputes                  提成申诉列表（techMobile.manage）
//   POST /api/admin/tech-mobile/disputes/:id/resolve      复核处理提成申诉（techMobile.manage）

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { departmentName, isPositionKey, positionOf } from '@shared/positions';
import type { TechMobileAdminOverview, TechMobileLinkRow, TechMobileLinksView } from '@shared/tech-mobile';
import { readSnapshot } from '../../db';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { conflict, notFound } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { onDuplicate } from '../../lib/duplicate';
import { businessDate } from '../frontdesk';
import { NOT_EMPLOYEE_ROLES, onDuty, orgScope, storeCond } from '../oa';
import { lockTechAdmin } from '../technician-admin';
import { mirrorExistingTechSchedulesToOa } from '../technician-oa-sync';
import { adminForceUnbindDevice, decideRebindRequest, listDevicesAdmin } from './devices';
import { listDisputes, resolveDispute } from './service';
import { loadTechMobileSettings, saveTechMobileSettings } from './settings';

const SettingsPatchInput = z.object({
  enabled: z.boolean().optional(),
  strictDeviceBind: z.boolean().optional(),
  showCommission: z.boolean().optional(),
  allowDecline: z.boolean().optional(),
  allowDispute: z.boolean().optional(),
  notifyOnDispatch: z.boolean().optional(),
  notifyOnBooking: z.boolean().optional(),
  dispatchAcceptEnabled: z.boolean().optional(),
});

const TechIdParam = z.object({ technicianId: z.coerce.number().int().positive() });
const LinkStaffInput = z.object({ staffId: z.number('请选择员工账号').int().positive('请选择员工账号').nullable() });

function maskPhone(phone: string | null | undefined): string {
  const s = (phone ?? '').trim();
  if (s.length < 7) return s;
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
}

type TodayBooking = TechMobileAdminOverview['todayBookings'][number];

export function registerTechMobileAdminRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const anyAdmin = guardAny('techMobile.manage', 'techMobile.deviceApprove');
  const manageGuard = guard('techMobile.manage');
  const approveGuard = guard('techMobile.deviceApprove');

  app.get('/api/admin/tech-mobile/overview', { preHandler: anyAdmin }, async (req): Promise<TechMobileAdminOverview> => {
    return readSnapshot(sql, async (tx) => {
      const storeId = currentStoreId();
      const today = await businessDate(tx, deps, new Date());
      const scope = await orgScope(tx, req.actor);
      const [settings, techStats, devCount, rebindCount, disputeCount, todayBookings] = await Promise.all([
        loadTechMobileSettings(tx),
        tx<{ total: number; linked: number }[]>`
          SELECT count(*)::int AS total, count(staff_id)::int AS linked
          FROM technicians WHERE active AND store_id = ${storeId}`,
        tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM tech_mobile_devices d JOIN staff s ON s.id = d.staff_id
          WHERE d.revoked_at IS NULL AND ${storeCond(tx, scope)}`,
        tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM tech_mobile_rebind_requests r JOIN staff s ON s.id = r.staff_id
          WHERE r.status = 'pending' AND ${storeCond(tx, scope)}`,
        tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM tech_mobile_disputes WHERE store_id = ${storeId} AND status = 'open'`,
        tx<(Omit<TodayBooking, 'itemName'> & { itemName: string | null })[]>`
          SELECT b.id, b.booking_no, b.starts_at, b.guest_name, b.tag_code,
                 t.tech_no, t.name AS tech_name, i.name AS item_name,
                 b.status, b.stage, b.tech_confirm_status, b.tech_confirm_pushed_at,
                 b.tech_confirmed_at, cs.display_name AS tech_confirmed_by_name, b.tech_decline_reason
          FROM bookings b
          LEFT JOIN technicians t ON t.id = b.technician_id
          LEFT JOIN service_items i ON i.id = b.item_id
          LEFT JOIN staff cs ON cs.id = b.tech_confirmed_by
          WHERE b.kind = 'technician' AND b.store_id = ${storeId} AND b.business_date = ${today} AND b.status <> 'cancelled'
          ORDER BY b.starts_at ASC, b.id DESC`,
      ]);
      const bookings: TodayBooking[] = todayBookings.map((b) => ({ ...b, itemName: b.itemName ?? '技师项目' }));
      return {
        today,
        settings,
        counts: {
          activeTechnicians: techStats[0]?.total ?? 0,
          linkedTechnicians: techStats[0]?.linked ?? 0,
          boundDevices: devCount[0]?.n ?? 0,
          pendingRebinds: rebindCount[0]?.n ?? 0,
          openDisputes: disputeCount[0]?.n ?? 0,
          todayBookingsPending: bookings.filter((b) => b.techConfirmStatus === 'pending').length,
          todayBookingsConfirmed: bookings.filter((b) => b.techConfirmStatus === 'confirmed').length,
          todayBookingsDeclined: bookings.filter((b) => b.techConfirmStatus === 'declined').length,
        },
        todayBookings: bookings,
      };
    });
  });

  app.put('/api/admin/tech-mobile/settings', { preHandler: manageGuard }, async (req) => {
    const patch = parse(SettingsPatchInput, req.body);
    return sql.begin(async (tx) => {
      const saved = await saveTechMobileSettings(tx, patch, req.actor.id);
      await writeAudit(tx, { staffId: req.actor.id, action: 'tech_mobile_settings_saved', detail: patch as Record<string, unknown>, ip: req.ip });
      return saved;
    });
  });

  // 技师名册 ↔ WCP 员工账号关联（含按手机号/姓名自动推荐）
  app.get('/api/admin/tech-mobile/links', { preHandler: manageGuard }, async (req): Promise<TechMobileLinksView> => {
    return readSnapshot(sql, async (tx) => {
      const storeId = currentStoreId();
      const scope = await orgScope(tx, req.actor);
      const [techs, staffs] = await Promise.all([
        tx<
          {
            id: number;
            techNo: string;
            name: string;
            nickname: string;
            kind: string;
            phone: string;
            staffId: number | null;
          }[]
        >`
          SELECT id, tech_no, name, nickname, kind, phone, staff_id
          FROM technicians WHERE active AND store_id = ${storeId}
          ORDER BY sort_order, tech_no, id`,
        tx<
          {
            id: number;
            displayName: string;
            username: string;
            position: string | null;
            phone: string | null;
            deviceBound: boolean;
            linkedTechNo: string | null;
          }[]
        >`
          SELECT s.id, s.display_name, s.username, s.position, p.phone,
                 EXISTS (SELECT 1 FROM tech_mobile_devices d WHERE d.staff_id = s.id AND d.revoked_at IS NULL) AS device_bound,
                 (SELECT t.tech_no FROM technicians t WHERE t.staff_id = s.id AND t.active LIMIT 1) AS linked_tech_no
          FROM staff s
          LEFT JOIN staff_profiles p ON p.staff_id = s.id
          WHERE ${onDuty(tx)} AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND ${storeCond(tx, scope)}
          ORDER BY (s.position IN ('wellness.staff', 'wellness.lead')) DESC, s.display_name, s.id`,
      ]);
      const staffById = new Map(staffs.map((s) => [Number(s.id), s]));
      const takenIds = new Set(
        techs
          .map((t) => t.staffId)
          .filter((x): x is number => x !== null)
          .map(Number),
      );
      const freeStaffs = staffs.filter((s) => !takenIds.has(Number(s.id)));

      const rows: TechMobileLinkRow[] = techs.map((t) => {
        const linkedStaff = t.staffId !== null ? staffById.get(Number(t.staffId)) : null;
        const pos = linkedStaff && isPositionKey(linkedStaff.position) ? positionOf(linkedStaff.position) : null;
        let sug: TechMobileLinkRow['suggestion'] = null;
        if (!linkedStaff) {
          const cleanPhone = t.phone.replace(/\s+/g, '');
          const byPhone = cleanPhone ? freeStaffs.filter((s) => (s.phone ?? '').replace(/\s+/g, '') === cleanPhone) : [];
          const byName = freeStaffs.filter((s) => s.displayName === t.name);
          const pick = byPhone.length === 1 ? byPhone[0] : byName.length === 1 ? byName[0] : null;
          if (pick) {
            const pPos = isPositionKey(pick.position) ? positionOf(pick.position) : null;
            sug = { staffId: Number(pick.id), displayName: pick.displayName, username: pick.username, positionTitle: pPos?.title ?? null };
          }
        }
        return {
          technicianId: Number(t.id),
          techNo: t.techNo,
          name: t.name,
          nickname: t.nickname,
          kind: t.kind,
          phoneMask: maskPhone(t.phone),
          linked: linkedStaff
            ? {
                staffId: Number(linkedStaff.id),
                displayName: linkedStaff.displayName,
                username: linkedStaff.username,
                positionTitle: pos?.title ?? null,
                department: pos ? departmentName(pos.department) || null : null,
                deviceBound: linkedStaff.deviceBound,
              }
            : null,
          suggestion: sug,
        };
      });

      return {
        rows,
        staffOptions: staffs.map((s) => {
          const pos = isPositionKey(s.position) ? positionOf(s.position) : null;
          return {
            id: Number(s.id),
            displayName: s.displayName,
            username: s.username,
            positionTitle: pos?.title ?? null,
            department: pos ? departmentName(pos.department) || null : null,
            linkedTechNo: s.linkedTechNo,
          };
        }),
      };
    });
  });

  app.put('/api/admin/tech-mobile/links/:technicianId', { preHandler: manageGuard }, async (req) => {
    const { technicianId } = parse(TechIdParam, req.params);
    const { staffId } = parse(LinkStaffInput, req.body);
    const scope = await orgScope(sql, req.actor);
    await withTx(sql, async (tx) => {
      if (staffId !== null) await lockTechAdmin(tx);
      const [t] = await tx<{ techNo: string; name: string; staffId: number | null; active: boolean }[]>`
        SELECT tech_no, name, staff_id, active FROM technicians WHERE id = ${technicianId} AND store_id = ${currentStoreId()} FOR UPDATE`;
      if (!t) throw notFound('技师不存在');
      const before = t.staffId === null ? null : Number(t.staffId);
      if (before === staffId) return;
      let staffName = '';
      if (staffId !== null) {
        const [s] = await tx<{ id: number; displayName: string }[]>`
          SELECT s.id, s.display_name FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
          WHERE s.id = ${staffId} AND ${onDuty(tx)} AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND ${storeCond(tx, scope)}`;
        if (!s) throw notFound('员工账号不存在、已离职或不在当前管理门店范围内');
        staffName = s.displayName;
        const [taken] = await tx<{ techNo: string; name: string }[]>`SELECT tech_no, name FROM technicians WHERE staff_id = ${staffId} AND id <> ${technicianId}`;
        if (taken) throw conflict('STAFF_LINKED', `${staffName} 已关联 ${taken.techNo} 号 ${taken.name}，一个员工账号只能关联一位技师`);
      }
      await tx`UPDATE technicians SET staff_id = ${staffId}, updated_at = now() WHERE id = ${technicianId}`;
      if (staffId !== null && t.active) {
        const today = await businessDate(tx, deps, new Date());
        await mirrorExistingTechSchedulesToOa(tx, technicianId, staffId, today, req.actor.id);
      }
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'technician_saved',
        targetType: 'technician',
        targetId: technicianId,
        detail: {
          via: 'tech_mobile_admin',
          before: { staffId: before },
          after: { staffId },
          summary: `${t.techNo} 号 ${t.name}${staffId === null ? '解除 WCP 员工关联' : `关联 WCP 员工「${staffName}」`}`,
        },
        ip: req.ip,
      });
    }).catch(onDuplicate({ technicians_staff_id_uq: () => conflict('STAFF_LINKED', '这个员工账号刚刚被关联给了另一位技师，请刷新后重试') }));
    return { ok: true };
  });

  app.get('/api/admin/tech-mobile/devices', { preHandler: anyAdmin }, async (req) => listDevicesAdmin(sql, req.actor));

  app.post('/api/admin/tech-mobile/devices/:id/unbind', { preHandler: approveGuard }, async (req) => adminForceUnbindDevice(sql, req.actor, parse(idParam, req.params).id, req.body, req.ip));

  app.post('/api/admin/tech-mobile/rebind-requests/:id/decide', { preHandler: approveGuard }, async (req) => decideRebindRequest(sql, req.actor, parse(idParam, req.params).id, req.body, req.ip));

  app.get('/api/admin/tech-mobile/disputes', { preHandler: manageGuard }, async (req) => ({
    disputes: await listDisputes(sql, req.actor, { adminAll: true }),
  }));

  app.post('/api/admin/tech-mobile/disputes/:id/resolve', { preHandler: manageGuard }, async (req) => resolveDispute(sql, req.actor, parse(idParam, req.params).id, req.body, req.ip));
}
