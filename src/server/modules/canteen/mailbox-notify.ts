// 柚子信箱的新留言提醒（8.2.44，店主 2026-11-30「信箱人事来回，并且小程序里面人事账号会有专门的提醒」）：
// 员工在「跟柚子说」里发一条，给有「柚子饭堂：柚子信箱」（canteen.mailbox）的同事各发一条站内通知（WCP 的通知，员工小程序里看得到）。
// 总裁、技术支持部（全部权限）不发，免得每条留言都打扰；没看过的只留一条、内容换成最新的那条（同一件事 ref 相同）。

import type { Db } from '../../db';
import { permissionHolders } from '../../auth/holders';
import { notify } from '../oa';

const PERMISSION = 'canteen.mailbox';

/** 有柚子信箱权限的在职同事（按岗位的建议权限、岗位调整与个人微调算，不含总裁与全部权限的岗位） */
export async function mailboxHolders(db: Db): Promise<number[]> {
  return permissionHolders(db, PERMISSION);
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
