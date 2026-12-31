// 康美养生页包房呼叫提示音（店主 2026-12-18 确认：仅康美养生页右上角提示，新增提示音）：
// 核对「新到达待响应呼叫」识别逻辑与康美权限判定——首屏已有呼叫不乱响，已响应/已完成/已取消/本机已关闭不响，仅新到待响应触发。

import { describe, expect, it } from 'vitest';
import { canAckRoomCalls, canViewRoomCalls, detectNewPendingCallIds } from '../src/client/features/frontline/callAlertSound';
import type { Permission } from '../src/shared/permissions';

describe('康美养生包房呼叫提示音判定', () => {
  it('仅对新到达且未在本机关掉的 pending 呼叫触发响铃', () => {
    const seen = new Set<number>([10, 11]);
    const calls = [
      { id: 10, status: 'pending' as const },
      { id: 11, status: 'acked' as const },
      { id: 12, status: 'pending' as const },
      { id: 13, status: 'acked' as const },
      { id: 14, status: 'done' as const },
      { id: 15, status: 'cancelled' as const },
      { id: 16, status: 'pending' as const },
    ];
    expect(detectNewPendingCallIds(seen, calls, [16])).toEqual([12]);
  });

  it('首屏已有呼叫全部记入 seen 后不重复响铃，之后新到呼叫正常触发', () => {
    const seen = new Set<number>([20, 21]);
    expect(
      detectNewPendingCallIds(
        seen,
        [
          { id: 20, status: 'pending' },
          { id: 21, status: 'pending' },
        ],
        [],
      ),
    ).toEqual([]);
    expect(
      detectNewPendingCallIds(
        seen,
        [
          { id: 20, status: 'pending' },
          { id: 21, status: 'acked' },
          { id: 22, status: 'pending' },
          { id: 23, status: 'pending' },
        ],
        [],
      ),
    ).toEqual([22, 23]);
  });

  it('康美部仅持 room.arrange 或 room.dispatch 也能接收并响应呼叫；前台与客房权限不再准入（店主 2026-12-30）', () => {
    const only = (perm: Permission) => (p: Permission) => p === perm;
    expect(canViewRoomCalls(only('room.arrange'))).toBe(true);
    expect(canAckRoomCalls(only('room.arrange'))).toBe(true);
    expect(canViewRoomCalls(only('room.dispatch'))).toBe(true);
    expect(canAckRoomCalls(only('room.dispatch'))).toBe(true);
    expect(canViewRoomCalls(only('technician.dispatch'))).toBe(true);
    expect(canAckRoomCalls(only('technician.dispatch'))).toBe(true);
    expect(canViewRoomCalls(only('technician.manage'))).toBe(true);
    expect(canAckRoomCalls(only('technician.manage'))).toBe(false);
    expect(canViewRoomCalls(only('frontdesk.operate'))).toBe(false);
    expect(canAckRoomCalls(only('frontdesk.operate'))).toBe(false);
    expect(canViewRoomCalls(only('room.operate'))).toBe(false);
    expect(canAckRoomCalls(only('room.operate'))).toBe(false);
    expect(canViewRoomCalls(only('technician.roomTerminal'))).toBe(false);
  });
});
