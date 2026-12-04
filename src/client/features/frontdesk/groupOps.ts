// 团队接待（8.3.38）新建预订、批量导入、负责人签字的「结果待确认」（Codex 审查 c9f0843，AGENTS.md 开发约定）：
// 记录与重提的做法在 lib/localOps.ts（员工培训、汤崎学堂共用）：发以前把原编号与原请求存进本机并读回核对，存不了就不发；
// 没收到结果的在发卡台「团队」页签与「团队预订」页上方列出来，只能原样重提——三处都带操作编号，
// 服务端按原请求的摘要核对，原样重提返回第一次的结果，内容不同的拒绝。
// 前台电脑多人轮流用：记录带经办人，只列、只重提本人的（服务端也只认原经办人重提）。

import { useCallback, useMemo } from 'react';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';

// 重提时服务端说「正在保存」（第一次的还没提交完）：不能断定结果，记录留着，过一会儿再原样重提就返回原来那一笔
const ops = createLocalOps('yuzu.groupOps.v1', { stillRunning: ['IN_PROGRESS'] });
type GroupOpInput = Omit<LocalOp, 'createdAt' | 'staffId'>;

/** 本人没确认的团队接待操作 */
export function useGroupOps(): LocalOp[] {
  const me = useSession().staff.id;
  const all = ops.useOps();
  return useMemo(() => all.filter((op) => op.staffId === me), [all, me]);
}

/** 发一次团队接待的写操作（新的或原样重提），记录带上现在登录的人 */
export function useGroupOp() {
  const me = useSession().staff.id;
  return useCallback(<T = unknown>(op: GroupOpInput) => ops.send<T>({ ...op, staffId: me }), [me]);
}
