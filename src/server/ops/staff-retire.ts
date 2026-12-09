// 停用旧账号（8.2.41，店主 2026-11-30「除了总裁级别的账号，还有微信审核员那个账号，其他账号请你全部停用」；docs/V8241_ACCOUNTS.md 第 6 节）。
// 命令行 staff-retire：默认只预览，--apply 才写。留下：总裁与技术支持部（全部权限的岗位）、没写岗位的店主账号、--keep 列的账号（微信审核用的那个）、
// --before 那一刻以后建的账号（先批量开通、后停用旧账号时，新开的不动）；专用账号（点餐平板、他店查询、设计师）默认也留着，
// 加 --include-special 才一起停用（平板停了餐桌上就点不了单）。
// 停用 = 账号停用、登录会话作废；建过员工档案的档案记离职（离职日期是今天），手机号让给新开的账号；指定的部门主管清掉（与「办理离职」一样）。
// 和饭卡对上的（汤崎 WCP 的饭卡码、巡场）解开，饭卡留给这个人的新账号重新对上；码钥匙作废（与后台「解开」一样）。
// 记录、单据、考勤等历史都不动，要用回来的在「组织架构」里办理复职（手机号被新账号占了的会被拒绝）。
// 加锁顺序与「办理离职」一样（LOCKING「组织架构与员工档案」）：在职店主行 → 各员工行（按编号）→ 员工档案行 → 全部部门（按 key）。

import { ALL_PERMISSION_POSITIONS } from '@shared/positions';
import type { Db, Sql } from '../db';
import { writeAudit } from '../lib/audit';
import { destroyStaffSessions } from '../auth/session';
import { unlinkCanteen } from '../modules/staffmp';

const SPECIAL_ROLES = ['tablet', 'other_store', 'designer', 'room_terminal'];

export interface RetireRow {
  id: number;
  username: string;
  displayName: string;
  role: string;
  position: string | null;
  createdAt: string;
  /** 为什么留下；空的是要停用的 */
  keep: string | null;
}

export interface RetireOptions {
  /** 留下的账号（登录账号，逗号分开），例如微信审核用的那个 */
  keep: string[];
  /** 专用账号（点餐平板、他店查询、设计师）也停用 */
  includeSpecial: boolean;
  /** 这一刻以后建的账号不动（先批量开通了新账号时用）；不给 = 现在 */
  before: Date;
}

export async function retirePlan(sql: Db, opts: RetireOptions): Promise<RetireRow[]> {
  // 「--before 以后建的」在库里比（时间戳不经过文字再解析）
  const rows = await sql<(Omit<RetireRow, 'keep' | 'createdAt'> & { createdAt: Date; fresh: boolean })[]>`
    SELECT id, username, display_name, role, position, created_at, created_at >= ${opts.before} AS fresh
    FROM staff WHERE active AND NOT system ORDER BY id`;
  const keep = new Set(opts.keep.map((k) => k.trim().toLowerCase()).filter(Boolean));
  return rows.map(({ fresh, ...r }) => ({
    ...r,
    id: Number(r.id),
    createdAt: new Date(r.createdAt).toISOString(),
    keep:
      r.position && ALL_PERMISSION_POSITIONS.includes(r.position as never)
        ? r.position === 'president'
          ? '总裁'
          : '技术支持部（等同超级管理员）'
        : !r.position && r.role === 'owner'
          ? '店主（总裁）'
          : keep.has(r.username)
            ? '指定留下（--keep）'
            : fresh
              ? '--before 以后新建的'
              : SPECIAL_ROLES.includes(r.role) && !opts.includeSpecial
                ? '专用账号（加 --include-special 才停用）'
                : null,
  }));
}

/** 按预览停用；operatorId 记进审计。返回停用了几个、解开了几张饭卡 */
export async function retireApply(sql: Sql, opts: RetireOptions, operatorId: number, today: string): Promise<{ retired: number; unlinked: number }> {
  const ids = await sql.begin(async (tx) => {
    await tx`SELECT id FROM staff WHERE role = 'owner' FOR NO KEY UPDATE`;
    const plan = await retirePlan(tx, opts);
    const ids = plan.filter((r) => !r.keep).map((r) => r.id);
    if (ids.length === 0) return [];
    await tx`SELECT id FROM staff WHERE id = ANY(${ids}::bigint[]) ORDER BY id FOR NO KEY UPDATE`;
    await tx`SELECT staff_id FROM staff_profiles WHERE staff_id = ANY(${ids}::bigint[]) ORDER BY staff_id FOR UPDATE`;
    await tx`UPDATE staff SET active = false, updated_at = now() WHERE id = ANY(${ids}::bigint[])`;
    // 建过档案的记离职（手机号让出来）；离职日期不早于入职日期
    await tx`
      UPDATE staff_profiles SET status = 'left', leave_date = greatest(${today}::date, coalesce(hire_date, ${today}::date)),
        version = version + 1, updated_at = now(), updated_by = ${operatorId}
      WHERE staff_id = ANY(${ids}::bigint[]) AND status = 'active'`;
    await tx`SELECT key FROM org_departments ORDER BY key FOR UPDATE`;
    await tx`UPDATE org_departments SET head_staff_id = NULL, version = version + 1 WHERE head_staff_id = ANY(${ids}::bigint[])`;
    const [owners] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM staff WHERE role = 'owner' AND active`;
    if (!owners || owners.n < 1) throw new Error('停用以后一位在职店主都没有了：请用 --keep 留下店主账号');
    for (const id of ids) {
      await destroyStaffSessions(tx, id);
      await writeAudit(tx, { staffId: operatorId, action: 'staff_updated', targetType: 'staff', targetId: id, detail: { via: 'cli', retired: true, reason: '8.2.41 停用旧账号（店主 2026-11-30）' } });
    }
    return ids;
  });
  return { retired: ids.length, unlinked: await unlinkRetired(sql, operatorId) };
}

/**
 * 停用了的旧账号的饭卡解开（各自一个事务，与后台「解开」同一个做法，staffmp/canteen.ts 的 unlinkCanteen）。
 * 按审计里「这个命令停用的」找：停用那一步提交以后中途断了，重跑一次就补上；后来又启用了的不动
 */
async function unlinkRetired(sql: Sql, operatorId: number): Promise<number> {
  const rows = await sql<{ staffId: number }[]>`
    SELECT DISTINCT l.staff_id FROM staffmp_canteen_links l JOIN staff s ON s.id = l.staff_id
    WHERE NOT s.active AND EXISTS (
      SELECT 1 FROM audit_logs a WHERE a.action = 'staff_updated' AND a.target_type = 'staff' AND a.target_id = s.id::text AND a.detail->>'retired' = 'true')
    ORDER BY l.staff_id`;
  let unlinked = 0;
  for (const r of rows) if (await unlinkCanteen(sql, Number(r.staffId), operatorId, 'cli')) unlinked += 1;
  return unlinked;
}
