// 42。额度池与 gf_quota_ledger 一样按费用部门共享。一个部门每周只有一份，不能按门店重复发。
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import type { GfRole } from '@shared/govflow';
import type { PettyQuotaView } from '@shared/govflow-petty';
import { can } from '@shared/permissions';
import type { Db, Sql } from '../../db';
import type { Actor } from '../../lib/context';
import { dateIn, clockIn, todayIn } from '../../lib/dates';
import { forbidden } from '../../lib/errors';
import { eachIsolated } from '../../lib/throttle';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { notify, NOT_EMPLOYEE_ROLES } from '../oa/index';
import { loadMembers, rolesOf } from './engine';

export const OVERSIGHT: GfRole[] = ['internal_control', 'finance_chief', 'cfo', 'chairman', 'finance_reviewer'];
type View = (db: Db, deptId: number, name: string, day: string) => Promise<PettyQuotaView>;

export async function quotaScope(db: Db, actor: Actor, day: string) {
  const [me] = await db<{ departmentId: number | null }[]>`SELECT department_id FROM staff WHERE id=${actor.id} AND active`;
  const admin = can(actor, 'gf.roles');
  const depts = await db<{ id: number; name: string; headId: number | null }[]>`SELECT id,name,head_id FROM departments WHERE active ORDER BY sort_order,id`;
  const allowed = [];
  for (const d of depts) {
    const roles = await rolesOf(db, actor.id, day, { entityId: null, departmentId: d.id });
    const oversee = admin || roles.some((r) => OVERSIGHT.includes(r));
    if (oversee || d.headId === actor.id || d.id === me?.departmentId) allowed.push({ id: d.id, name: d.name, oversee, propose: roles.includes('internal_control') });
  }
  return allowed;
}

export async function publishQuotaWeeks(sql: Sql, tz: string, view: View, now = new Date()) {
  const day = dateIn(now, tz);
  const start = new Date(day + 'T00:00:00Z');
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const week = start.toISOString().slice(0, 10);
  // 周一 09:00 起，宕机恢复时按实际采集日补发本周。绝不用当前数倒填往周。
  if (day === week && clockIn(tz, now) < '09:00') return 0;
  const due = await sql<{ id: number }[]>`SELECT id FROM departments d WHERE active
    AND NOT EXISTS (SELECT 1 FROM gf_quota_weeks w WHERE w.department_id=d.id AND week_start=${week}) ORDER BY id`;
  let published = 0;
  await eachIsolated(
    due,
    async ({ id }) => {
      const sent = await withTx(sql, async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`gf_quota:${id}`},0))`;
        const [dept] = await tx<{ name: string; headId: number | null }[]>`SELECT name, head_id FROM departments WHERE id=${id} AND active FOR SHARE`;
        if (!dept) return false;
        const snapshot = await view(tx, id, dept.name, day);
        const [row] = await tx<{ id: number }[]>`INSERT INTO gf_quota_weeks (department_id,week_start,captured_on,snapshot)
        VALUES (${id},${week},${day},${tx.json(snapshot as never)})
        ON CONFLICT (department_id,week_start) DO NOTHING RETURNING id`;
        if (!row) return false;
        const members = await loadMembers(tx, null, id, day);
        const managers = OVERSIGHT.flatMap((role) => members[role] ?? []);
        if (dept.headId) managers.push(dept.headId);
        const staff = await tx<{ id: number }[]>`SELECT s.id FROM staff s LEFT JOIN staff_profiles p ON p.staff_id=s.id
        WHERE s.active AND NOT s.system AND s.role NOT IN ${tx(NOT_EMPLOYEE_ROLES)}
          AND coalesce(p.status,'active')='active' AND (s.department_id=${id} OR s.id=ANY(${managers}::bigint[])) ORDER BY s.id`;
        // 通知不带金额。调岗或授权到期后，即使保留旧站内信，点开仍按当前权限取数。
        await notify(
          tx,
          staff.map((s) => s.id),
          {
            kind: 'system',
            title: '备用金额度周公示',
            body: `${dept.name} · ${day} 发布，请核对本周额度和待办`,
            link: `/oa/gov?box=petty&week=${week}&dept=${id}`,
            ref: { type: 'gf_quota_week', id: row.id },
          },
        );
        return true;
      });
      if (sent) published++;
    },
    (d) => `部门 ${d.id}`,
  );
  return published;
}

export function registerQuotaHistory(app: FastifyInstance, sql: Sql, tz: string, staffOnly: preHandlerAsyncHookHandler) {
  app.get('/api/gf/petty/weeks', { preHandler: staffOnly }, async (req) => {
    const { departmentId, week } = parse(z.object({ departmentId: z.coerce.number().int().positive().optional(), week: z.iso.date().optional() }), req.query);
    const departments = await quotaScope(sql, req.actor, todayIn(tz));
    const ids = departments.filter((d) => !departmentId || d.id === departmentId).map((d) => d.id);
    if (departmentId && !ids.length) throw forbidden('只能回看本部门或授权范围内的公示');
    if (!ids.length) return { departments, weeks: [], rows: [] };
    const weeks = (await sql<{ day: string }[]>`SELECT DISTINCT week_start::text AS day FROM gf_quota_weeks WHERE department_id IN ${sql(ids)} ORDER BY day DESC`).map((w) => w.day);
    const selected = week ?? weeks[0];
    if (!selected) return { departments, weeks, rows: [] };
    const rows = await sql<{ snapshot: PettyQuotaView; sent: number; seen: number; received: boolean; readAt: Date | null }[]>`
      SELECT w.snapshot,count(n.id)::int AS sent,count(n.read_at)::int AS seen,
        count(n.id) FILTER (WHERE n.staff_id=${req.actor.id})>0 AS received,
        max(n.read_at) FILTER (WHERE n.staff_id=${req.actor.id}) AS read_at
      FROM gf_quota_weeks w LEFT JOIN oa_notifications n ON n.ref_type='gf_quota_week' AND n.ref_id=w.id
      WHERE w.department_id IN ${sql(ids)} AND w.week_start=${selected} GROUP BY w.id ORDER BY w.department_id`;
    return {
      departments,
      weeks,
      rows: rows.map((r) => ({
        ...r,
        sent: departments.some((d) => d.id === r.snapshot.departmentId && d.oversee) ? r.sent : null,
        seen: departments.some((d) => d.id === r.snapshot.departmentId && d.oversee) ? r.seen : null,
      })),
    };
  });
}
