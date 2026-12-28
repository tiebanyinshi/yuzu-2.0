// 服务器时钟（v0.7.7；测试会话复测 v0.7.6 的 P2：前台电脑时钟不准时，转单窗口第一次显示按本机时间判断能不能转）。
// 前台、餐饮、饭堂终端按服务器时间判断时限与在店时长，不信任本机时钟：
//   · 每个带 serverTime 的接口响应，在收到的那一刻扣掉一半往返延迟记下锚点（不是等页面显示时才算，缓存里的旧数据不会算偏）；
//   · 锚点以本机单调时钟（performance.now()）推进：系统后台 NTP 对时或手动改表导致 Date.now() 跳变时，
//     serverNowMs() 保持连续不跳变，并通知连接层立刻重探 /api/ping 重新核对；
//   · 网络波动产生的高延迟样本（往返超过 MAX_SYNC_RTT_MS）：已有低延迟锚点时不再用来覆盖校准，避免上下行不对称延迟拉偏；
//     冷启动（尚无锚点）、优于现有高延迟锚点、锚点陈旧或偏差远超往返延迟（如休眠唤醒）时照常校准；
//   · 页面第一次显示就用这个校准时间，不先按本机时间；差值达到半秒以上时马上重新显示，不靠定时刷新。

import { useEffect, useState, useSyncExternalStore } from 'react';

/** 往返超过这个毫秒数的样本，上下行延迟可能严重不对称；已有低延迟锚点时丢弃 */
export const MAX_SYNC_RTT_MS = 3_000;
/** 超过这个时长未收到新核验时，即使新样本延迟偏高也允许刷新 */
const STALE_ANCHOR_MS = 30 * 60_000;
/** 墙钟相对单调时钟跳变超过该阈值时，通知连接层立即重探一次 /api/ping */
const WALL_JUMP_RESYNC_MS = 5_000;
/** 同一轮时钟跳变通知的最短间隔（防抖） */
const JUMP_RESYNC_COOLDOWN_MS = 15_000;
/** 与当前估算差不到半秒时不通知页面重绘 */
const NOTIFY_THRESHOLD_MS = 500;
/** 墙钟相对单调时钟的偏差小于此值时按锚点原始时差算（避免 0.x ms 微抖） */
const SKEW_JUMP_THRESHOLD_MS = 1_000;

interface ClockAnchor {
  serverMs: number;
  monoMs: number;
  wallMs: number;
  rttMs: number;
  verifiedMonoMs: number;
}

export interface ServerTimeSampleOptions {
  /** 此次请求的网络往返耗时（毫秒）；未传按 0 处理 */
  rttMs?: number;
  /** 对应 serverTime 时刻的本机单调时钟（通常为 receivedMono - rttMs / 2）；未传取当前 performance.now() */
  sampleMonoMs?: number;
}

let anchor: ClockAnchor | null = null;
let version = 0;
let lastJumpNotifyMono = -Infinity;
let jumpNotifyQueued = false;
const listeners = new Set<() => void>();
const jumpListeners = new Set<() => void>();

const monoNow = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

function notifyClockJump(nowMono: number) {
  if (jumpListeners.size === 0 || jumpNotifyQueued) return;
  if (nowMono - lastJumpNotifyMono < JUMP_RESYNC_COOLDOWN_MS) return;
  lastJumpNotifyMono = nowMono;
  jumpNotifyQueued = true;
  queueMicrotask(() => {
    jumpNotifyQueued = false;
    for (const fn of jumpListeners) fn();
  });
}

/** 订阅本机墙钟异常跳变（NTP 自动对时、手动改表、休眠唤醒）：连接层据此立刻重探 /api/ping 重新校准 */
export function onClockJump(fn: () => void): () => void {
  jumpListeners.add(fn);
  return () => {
    jumpListeners.delete(fn);
  };
}

/**
 * 接口响应收到时记下服务器时间锚点；返回是否更新了对外时间（差值 ≥ 500ms 或首次校准）。
 * 已有低延迟锚点时丢弃往返超过 MAX_SYNC_RTT_MS 的高延迟样本（除非偏差远超往返延迟，如休眠唤醒，或锚点陈旧）。
 */
export function noteServerTime(serverTime: string, receivedAt: number, options?: ServerTimeSampleOptions): boolean {
  const t = Date.parse(serverTime);
  if (!Number.isFinite(t) || !Number.isFinite(receivedAt)) return false;
  const nowMono = monoNow();
  const rttMs = options?.rttMs !== undefined && Number.isFinite(options.rttMs) ? Math.max(0, options.rttMs) : 0;
  const sampleMono = options?.sampleMonoMs !== undefined && Number.isFinite(options.sampleMonoMs) ? options.sampleMonoMs : nowMono;

  if (anchor !== null && nowMono >= anchor.monoMs) {
    // 晚到的旧请求（中点时刻早于当前锚点）：除非当前锚点是高延迟降级样本且新样本干净，否则丢弃，避免乱序覆盖
    if (sampleMono < anchor.monoMs && !(anchor.rttMs > MAX_SYNC_RTT_MS && rttMs <= MAX_SYNC_RTT_MS)) {
      return false;
    }
    const monoDelta = sampleMono - anchor.monoMs;
    const predicted = anchor.serverMs + monoDelta;
    const delta = t - predicted;
    const highRtt = rttMs > MAX_SYNC_RTT_MS;
    if (highRtt) {
      const improvesDegraded = anchor.rttMs > MAX_SYNC_RTT_MS && rttMs < anchor.rttMs;
      const stale = Math.max(0, sampleMono - anchor.verifiedMonoMs) >= STALE_ANCHOR_MS;
      // 纯网络不对称延迟造成的偏差不可能超过 rttMs / 2；若远超 rttMs，说明锚点确实失效（如系统休眠暂停单调时钟或服务端调表）
      const brokenAnchor = Math.abs(delta) > rttMs + 1_000;
      if (!improvesDegraded && !stale && !brokenAnchor) return false;
    }
    if (Math.abs(delta) < NOTIFY_THRESHOLD_MS) {
      if (!highRtt) {
        if (anchor.rttMs > MAX_SYNC_RTT_MS) {
          anchor = { serverMs: t, monoMs: sampleMono, wallMs: receivedAt, rttMs, verifiedMonoMs: sampleMono };
        } else {
          // 保持 serverMs / monoMs 稳定不微抖，同时刷新核验时间并把墙钟锚点对齐到最新 wallMs（NTP 调表后解除跳变状态）
          const nextWallMs = receivedAt - monoDelta;
          const wallShifted = Math.abs(nextWallMs - anchor.wallMs) >= SKEW_JUMP_THRESHOLD_MS;
          anchor = { ...anchor, wallMs: nextWallMs, rttMs, verifiedMonoMs: sampleMono };
          if (wallShifted) {
            version += 1;
            for (const l of listeners) l();
          }
        }
      }
      return false;
    }
  }

  anchor = { serverMs: t, monoMs: sampleMono, wallMs: receivedAt, rttMs, verifiedMonoMs: sampleMono };
  version += 1;
  for (const l of listeners) l();
  return true;
}

/** 以服务器时间为准的「现在」（毫秒，不订阅）：按单调时钟推进，不受系统改时 / NTP 跳变影响；还没有接口带回服务器时间时按本机时间 */
export function serverNowMs(): number {
  if (anchor === null) return Date.now();
  const nowMono = monoNow();
  const monoElapsed = nowMono - anchor.monoMs;
  if (monoElapsed < 0) return Date.now() + (anchor.serverMs - anchor.wallMs);
  const wallJump = Date.now() - anchor.wallMs - monoElapsed;
  if (Math.abs(wallJump) >= WALL_JUMP_RESYNC_MS) notifyClockJump(nowMono);
  return Math.round(anchor.serverMs + monoElapsed);
}

/** 本机时钟比门店系统快（正）、慢（负）多少毫秒；还没有接口带回服务器时间时为 null（门店终端据此提示「本机钟慢了几分钟」） */
export function localClockSkewMs(): number | null {
  if (anchor === null) return null;
  const nowMono = monoNow();
  const monoElapsed = nowMono - anchor.monoMs;
  if (monoElapsed < 0) return Math.round(anchor.wallMs - anchor.serverMs);
  const nowWall = Date.now();
  const wallJump = nowWall - anchor.wallMs - monoElapsed;
  if (Math.abs(wallJump) >= WALL_JUMP_RESYNC_MS) notifyClockJump(nowMono);
  if (Math.abs(wallJump) < SKEW_JUMP_THRESHOLD_MS) return Math.round(anchor.wallMs - anchor.serverMs);
  return Math.round(nowWall - (anchor.serverMs + monoElapsed));
}

/** 本机钟差一分钟以上时的一句提示（已按门店系统的钟走，只是让人去把设备的自动对时打开）；差得不多为 null */
export function clockSkewText(skewMs: number | null): string | null {
  if (skewMs === null || Math.abs(skewMs) < 60_000) return null;
  const min = Math.round(Math.abs(skewMs) / 60_000);
  return `本机钟${skewMs < 0 ? '慢' : '快'} ${min} 分钟，已按门店系统时间`;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const snapshot = () => version;

/**
 * 以服务器时间为准的「现在」（毫秒）。第一次显示就按服务器时间；时差更新时马上校正；每 step 毫秒刷新一次显示。
 * serverTime：这份数据带回的服务器时间，只在还没有任何接口带回服务器时间时用来估算时差。
 */
export function useServerNow(serverTime: string | undefined, step = 30_000): number {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), step);
    return () => clearInterval(t);
  }, [step]);
  if (anchor !== null) return serverNowMs();
  if (serverTime) {
    const t = Date.parse(serverTime);
    if (Number.isFinite(t)) return t;
  }
  return Date.now();
}
