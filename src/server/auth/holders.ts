// 有某项权限的在职同事（按岗位的建议权限、岗位调整与个人微调算）：给「提醒有这项权限的人」用（柚子信箱新留言、人脸活体连续失败等）。
// 不含店主账号、系统账号与全部权限的岗位（总裁、技术支持部），免得每件小事都打扰。

import { can, type Permission } from '@shared/permissions';
import type { Db } from '../db';
import { resolveStaffActor } from './session';

/** 有这项权限的在职同事；storeId 给了就只要挂在这家门店的 */
export async function permissionHolders(db: Db, permission: Permission, opts: { storeId?: number } = {}): Promise<number[]> {
  // 先按库里提到这项权限的地方粗筛，再逐个按算好的权限核对
  const candidates = await db<{ id: number }[]>`
    SELECT st.id FROM staff st
    WHERE st.active AND NOT st.system AND st.role <> 'owner'
      AND NOT EXISTS (SELECT 1 FROM position_catalog pc WHERE pc.key = st.position AND pc.all_permissions)
      ${opts.storeId === undefined ? db`` : db`AND EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = st.id AND ss.store_id = ${opts.storeId})`}
      AND (EXISTS (SELECT 1 FROM position_suggestions ps WHERE ps.position_key = st.position AND ps.permission = ${permission})
           OR st.permission_adjust::text LIKE ${`%${permission}%`}
           OR coalesce((SELECT value::text FROM settings WHERE key = 'position_permissions'), '') LIKE ${`%${permission}%`}
           -- 还在用旧岗位的账号（8.2.45，Codex 审查 #99）：店总默认有，旧岗位的权限表加过的也算
           OR (st.position IS NULL AND (st.role = 'store_manager' OR coalesce((SELECT value::text FROM settings WHERE key = 'role_permissions'), '') LIKE ${`%${permission}%`})))
    ORDER BY st.id`;
  const ids: number[] = [];
  for (const c of candidates) {
    const r = await resolveStaffActor(db, Number(c.id), null);
    if (r && can(r.actor, permission)) ids.push(Number(c.id));
  }
  return ids;
}
