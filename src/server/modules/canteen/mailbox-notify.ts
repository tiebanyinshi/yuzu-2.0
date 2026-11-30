// 柚子信箱的新留言提醒（8.2.44，店主 2026-11-30「信箱人事来回，并且小程序里面人事账号会有专门的提醒」）：
// 员工在「跟柚子说」里发一条，给有「柚子饭堂：柚子信箱」（canteen.mailbox）的同事各发一条站内通知（WCP 的通知，员工小程序里看得到）。
// 总裁、技术支持部（全部权限）不发，免得每条留言都打扰；没看过的只留一条、内容换成最新的那条（同一件事 ref 相同）。

import { can } from '@shared/permissions';
import type { Db } from '../../db';
import { resolveStaffActor } from '../../auth/session';
import { notify } from '../oa';

const PERMISSION = 'canteen.mailbox';

/** 有柚子信箱权限的在职同事（按岗位的建议权限、岗位调整与个人微调算，不含总裁与全部权限的岗位） */
export async function mailboxHolders(db: Db): Promise<number[]> {
  // 先按库里提到这项权限的地方粗筛，再逐个按算好的权限核对
  const candidates = await db<{ id: number }[]>`
    SELECT st.id FROM staff st
    WHERE st.active AND NOT st.system AND st.role <> 'owner'
      AND NOT EXISTS (SELECT 1 FROM position_catalog pc WHERE pc.key = st.position AND pc.all_permissions)
      AND (EXISTS (SELECT 1 FROM position_suggestions ps WHERE ps.position_key = st.position AND ps.permission = ${PERMISSION})
           OR st.permission_adjust::text LIKE ${`%${PERMISSION}%`}
           OR coalesce((SELECT value::text FROM settings WHERE key = 'position_permissions'), '') LIKE ${`%${PERMISSION}%`}
           -- 还在用旧岗位的账号（8.2.45，Codex 审查 #99）：店总默认有，旧岗位的权限表加过的也算
           OR (st.position IS NULL AND (st.role = 'store_manager' OR coalesce((SELECT value::text FROM settings WHERE key = 'role_permissions'), '') LIKE ${`%${PERMISSION}%`})))
    ORDER BY st.id`;
  const ids: number[] = [];
  for (const c of candidates) {
    const r = await resolveStaffActor(db, Number(c.id), null);
    if (r && can(r.actor, PERMISSION)) ids.push(Number(c.id));
  }
  return ids;
}

/** 新留言：提醒有柚子信箱权限的同事（在发留言的事务里写） */
export async function notifyMailbox(db: Db, from: string, content: string): Promise<void> {
  await notify(db, await mailboxHolders(db), {
    kind: 'system',
    title: '柚子信箱有新留言',
    body: `${from}：${content.slice(0, 80)}`,
    link: '/admin/canteen?tab=mailbox',
    ref: { type: 'canteen_mailbox', id: 0 },
  });
}
