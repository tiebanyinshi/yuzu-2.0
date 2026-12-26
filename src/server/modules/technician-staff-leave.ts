// 员工端休假申请（技师 12.02，docs/TECH_V1202.md 第 5 节）：技师在 WCP（员工小程序或网页的「审批 → 请假」）照钉钉那样提交请假，
// 领导审批通过以后，同一个事务里同步成这位技师「已批准」的休假单——钟房、排位、全部上牌、整班上班都按它把人排除，不用再线下找人改。
//   · 要先在「技师管理 → 名册」里把技师绑到他的员工账号（technicians.staff_id）；没绑、已停用的不同步，OA 照常通过；
//   · 日期按请假单的开始、结束日期（半天也按那一整天算，待确认）；已经过去的日子不管，从今天开始；全部过去的不建；
//   · 这几天已经有待审批、已批准的技师休假单的不再建（照原来那张），记一条审计说明；
//   · 休假含今天、这位技师正在钟上或有派了没上的钟：拒绝这次通过（与在技师管理里批准同一个规则），提示先下钟或转钟再批。
// 一张审批单只同步一次：休假单的操作编号由审批单编号算出来（md5），同一张再到这里撞唯一约束就跳过。
// 加锁（docs/LOCKING.md「办公审批」「钟房」）：在审批的锁之后拿技师队列锁 → 技师一行 → 休假单；钟房的事务从不反过来锁审批与假期余额。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDateOf } from '@shared/business-date';
import { LEAVE_TYPE_LABELS, leaveRangeText, type LeaveType } from '@shared/technician-admin';
import type { ApprovalForm, HalfDay } from '@shared/oa-approval';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Deps } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId, DEFAULT_STORE_ID, inRowStore } from '../lib/store-context';
import { takenAs } from '../lib/taken';
import { withTx } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { NOT_EMPLOYEE_ROLES } from './oa';
import { loadSettings } from './settings';
import { lockQueue, syncLeaveToday } from './clockroom';

/** OA 的假种名 → 技师休假单的类型（名字里有「病」算病假、「年」算年假、「调休」「轮休」「休息」算调休，其余算事假；待确认） */
export function techLeaveTypeOf(name: string): LeaveType {
  if (name.includes('病')) return 'sick';
  if (name.includes('年')) return 'annual';
  if (/调休|轮休|休息/.test(name)) return 'rest';
  return 'personal';
}

export async function syncTechnicianLeave(tx: Tx, a: { id: number; applicantId: number; title: string; form: ApprovalForm }, env: { timeZone: string; at: Date; actorId?: number }): Promise<void> {
  const [peek] = await tx<{ id: number; storeId: number }[]>`SELECT id, store_id FROM technicians WHERE staff_id = ${a.applicantId} AND active`;
  if (!peek) return;
  const outerStore = currentStoreId();
  const techStore = Number(peek.storeId);
  try {
    await inRowStore(tx, techStore, async () => {
      await lockQueue(tx);
      const [t] = await tx<{ id: number; techNo: string; name: string; active: boolean; staffId: number | null }[]>`
        SELECT id, tech_no, name, active, staff_id FROM technicians WHERE id = ${peek.id} FOR UPDATE`;
      if (!t || !t.active || Number(t.staffId) !== a.applicantId) return;
      const label = `${t.techNo} 号 ${t.name}`;
      // 谁批的：最后一位审批人（提交即通过的是发起人）；钟房日志、审计都记他
      const approver = env.actorId ?? a.applicantId;
      const today = businessDateOf(env.at, env.timeZone, (await loadSettings(tx)).businessDayStartHour);
      const start = (a.form.start as HalfDay).date;
      const end = (a.form.end as HalfDay).date;
      if (end < today) return;
      const range = { fromDate: start < today ? today : start, toDate: end };
      const audit = (targetId: number | string, action: string, summary: string) =>
        writeAudit(tx, { staffId: approver, action: 'technician_leave', targetType: 'technician_leave', targetId, detail: { action, approvalId: a.id, summary }, businessDate: today });
      const [overlap] = await tx<{ id: number; fromDate: string; toDate: string; status: string }[]>`
        SELECT id, from_date::text AS from_date, to_date::text AS to_date, status FROM technician_leaves
        WHERE technician_id = ${t.id} AND status IN ('pending', 'approved') AND from_date <= ${range.toDate} AND to_date >= ${range.fromDate} ORDER BY id LIMIT 1`;
      if (overlap) {
        await audit(overlap.id, 'oa_skip', `WCP 审批单 ${a.id}（${a.title}）通过，${label}在 ${leaveRangeText(overlap)} 已经有休假单了，没有另建`);
        return;
      }
      const [kind] = await tx<{ name: string }[]>`SELECT name FROM oa_leave_types WHERE id = ${Number(a.form.leaveTypeId)}`;
      const leaveType = techLeaveTypeOf(kind?.name ?? '');
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO technician_leaves (technician_id, from_date, to_date, leave_type, reason, client_key, applied_by, applied_at, status, decided_by, decided_at, decision_note)
        VALUES (${t.id}, ${range.fromDate}, ${range.toDate}, ${leaveType}, ${`WCP ${a.title}`.slice(0, 100)}, md5(${`oa_approval:${a.id}`})::uuid, ${a.applicantId}, ${env.at},
                'approved', ${approver}, ${env.at}, ${`WCP 审批单 ${a.id} 通过`})
        ON CONFLICT (client_key) DO NOTHING
        RETURNING id`;
      if (!row) return;
      const leaveId = Number(row.id);
      // 休假含今天：今天的上牌状态改成休假（在钟上、有派了没上的钟的拒绝这次通过）
      if (range.fromDate <= today) await syncLeaveToday(tx, today, { id: t.id, label }, 'on', leaveId, approver, env.at, 'WCP 请假单');
      await audit(leaveId, 'oa_sync', `WCP 审批单 ${a.id} 通过：${label}${LEAVE_TYPE_LABELS[leaveType]} ${leaveRangeText(range)}，已批准`);
    });
  } finally {
    if (techStore !== outerStore) {
      await tx`SELECT set_config('yuzu.store', ${outerStore === DEFAULT_STORE_ID ? '' : String(outerStore)}, true)`;
    }
  }
}

// ───────────────────────── 技师绑员工账号 ─────────────────────────

const StaffLinkInput = z.object({ staffId: z.number('请选员工账号').int().positive('请选员工账号').nullable() });

/** 能绑的员工账号：在职的员工（不含平板、他店、设计等专用账号），按名字 */
async function staffOptions(db: Db) {
  return db<{ id: number; displayName: string; username: string }[]>`
    SELECT s.id, s.display_name, s.username FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
    WHERE s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active'
    ORDER BY s.display_name, s.id`;
}

export function registerTechnicianStaffRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const manage = { preHandler: guard('technician.manage') };
  app.get('/api/technician-admin/staff-options', manage, async () => ({ staff: await staffOptions(sql) }));
  // 绑定 / 解绑（staffId 为 null）。一位员工最多绑一位技师（唯一索引兜底）；记审计
  app.put('/api/technician-admin/technicians/:id/staff', manage, async (req) => {
    const { id } = parse(idParam, req.params);
    const { staffId } = parse(StaffLinkInput, req.body);
    const mirrorDeps = staffId === null ? null : await Promise.all([import('./technician-admin'), import('./technician-oa-sync')]);
    await withTx(sql, async (tx) => {
      if (mirrorDeps) await mirrorDeps[0].lockTechAdmin(tx);
      const [t] = await tx<{ techNo: string; name: string; staffId: number | null; active: boolean }[]>`
        SELECT tech_no, name, staff_id, active FROM technicians WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
      if (!t) throw notFound('技师不存在');
      const before = t.staffId === null ? null : Number(t.staffId);
      if (before === staffId) return;
      let staffName = '';
      if (staffId !== null) {
        const [s] = (await staffOptions(tx)).filter((x) => Number(x.id) === staffId);
        if (!s) throw notFound('员工账号不存在或已停用，请重新选');
        staffName = s.displayName;
        const [taken] = await tx<{ techNo: string; name: string }[]>`SELECT tech_no, name FROM technicians WHERE staff_id = ${staffId} AND id <> ${id}`;
        if (taken) throw conflict('STAFF_LINKED', `${staffName}已经绑了 ${taken.techNo} 号 ${taken.name}，一个员工账号只能绑一位技师`);
      }
      await tx`UPDATE technicians SET staff_id = ${staffId}, updated_at = now() WHERE id = ${id}`;
      if (mirrorDeps && staffId !== null && t.active) {
        const today = businessDateOf(new Date(), deps.config.timezone, (await loadSettings(tx)).businessDayStartHour);
        await mirrorDeps[1].mirrorExistingTechSchedulesToOa(tx, id, staffId, today, req.actor.id);
      }
      await auditOp(tx, req, {
        action: 'technician_saved',
        targetType: 'technician',
        targetId: id,
        detail: { before: { staffId: before }, after: { staffId }, summary: `${t.techNo} 号 ${t.name}${staffId === null ? '解绑员工账号' : `绑员工账号「${staffName}」`}` },
      });
    }).catch(takenAs('technicians_staff_id_uq', () => conflict('STAFF_LINKED', '这个员工账号刚刚被绑给了另一位技师，请刷新后重选')));
    return { ok: true };
  });
}
