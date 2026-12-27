// 网吧 N1。沿用包房设备的两分钟离线口径，只在休闲娱乐看板提醒，不自动停表或改变开台状态。
export const NETCAFE_OFFLINE_MS = 120_000;
export type NetcafeMachineState = 'locked' | 'active' | 'restarting';
export type NetcafeIndicator = 'online' | 'offline' | 'unbound' | 'restarting' | 'conflict' | 'active_offline' | 'idle_unlocked';

export const NETCAFE_INDICATORS: Record<NetcafeIndicator, { text: string; warning: boolean }> = {
  online: { text: '电脑在线', warning: false },
  offline: { text: '电脑离线', warning: false },
  unbound: { text: '电脑未绑定', warning: false },
  restarting: { text: '电脑重启中', warning: false },
  conflict: { text: '电脑报到冲突', warning: true },
  active_offline: { text: '计时中，电脑离线', warning: true },
  idle_unlocked: { text: '未开台，电脑已解锁', warning: true },
};

export interface NetcafeReport {
  lastSeenAt: string | null;
  lastState: NetcafeMachineState;
  conflictAt: string | null;
}

/** 门店系统判定，时间来自服务器。过期的解锁报告不能当作电脑现在还在操作。 */
export function netcafeIndicator(report: NetcafeReport | null, inUse: boolean, now: number): NetcafeIndicator {
  if (!report) return 'unbound';
  const recent = (at: string | null) => {
    if (!at) return false;
    const age = now - Date.parse(at);
    return age >= 0 && age < NETCAFE_OFFLINE_MS;
  };
  if (recent(report.conflictAt)) return 'conflict';
  if (!recent(report.lastSeenAt)) return inUse ? 'active_offline' : 'offline';
  if (!inUse && report.lastState === 'active') return 'idle_unlocked';
  if (report.lastState === 'restarting') return 'restarting';
  return 'online';
}
