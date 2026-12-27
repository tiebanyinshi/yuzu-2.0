import { describe, expect, it } from 'vitest';
import { NETCAFE_INDICATORS, NETCAFE_OFFLINE_MS, netcafeIndicator, type NetcafeReport } from '../src/shared/netcafe-monitor';

const now = Date.parse('2026-12-27T15:59:59Z');
const active: NetcafeReport = { lastState: 'active', lastSeenAt: new Date(now - 1).toISOString(), conflictAt: null };

describe('休闲娱乐看板的电脑状态', () => {
  it('没绑、在线、重启中分别显示，提醒不取代台位状态', () => {
    expect(netcafeIndicator(null, false, now)).toBe('unbound');
    expect(netcafeIndicator(active, true, now)).toBe('online');
    expect(netcafeIndicator({ ...active, lastState: 'locked' }, false, now)).toBe('online');
    expect(netcafeIndicator({ ...active, lastState: 'restarting' }, false, now)).toBe('restarting');
    expect(netcafeIndicator(active, false, now)).toBe('idle_unlocked');
    expect(NETCAFE_INDICATORS.idle_unlocked.warning).toBe(true);
  });

  it('从最后报到算起整两分钟离线，过时的解锁报告不提醒，计时中的离线必须提醒', () => {
    expect(netcafeIndicator({ ...active, lastSeenAt: new Date(now - NETCAFE_OFFLINE_MS + 1).toISOString() }, true, now)).toBe('online');
    for (const lastSeenAt of [null, new Date(now + 1000).toISOString(), new Date(now - NETCAFE_OFFLINE_MS).toISOString(), 'invalid']) {
      expect(netcafeIndicator({ ...active, lastSeenAt }, false, now)).toBe('offline');
      expect(netcafeIndicator({ ...active, lastSeenAt }, true, now)).toBe('active_offline');
    }
    expect(NETCAFE_INDICATORS.active_offline.warning).toBe(true);
  });

  it('不同电脑同时报到先提示冲突，过期后恢复按最新报到显示', () => {
    expect(netcafeIndicator({ ...active, conflictAt: new Date(now - 1).toISOString() }, false, now)).toBe('conflict');
    expect(netcafeIndicator({ ...active, conflictAt: new Date(now - NETCAFE_OFFLINE_MS).toISOString() }, true, now)).toBe('online');
  });
});
