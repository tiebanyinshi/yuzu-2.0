// 康美养生页包房呼叫提示音（店主 2026-12-18 确认：仅康美养生页右上角提示，新增提示音）
// 使用 Web Audio API 本地合成双音「叮咚」服务铃：零外部音频文件依赖、离线可用、完全遵循页面 CSP。
// 遵循浏览器自动播放限制：首次点击/按键自动解锁 AudioContext；未解锁时返回 'blocked'，由弹窗引导一键点开。

import type { Permission } from '@shared/permissions';
import type { ServiceCall } from '@shared/room-terminal';

/** 有权在康美养生页实时接收呼叫弹窗并响应的权限集合（与服务端 /api/room-terminals/calls/live 保持一致） */
const ROOM_CALL_VIEW_PERMISSIONS: readonly Permission[] = ['technician.dispatch', 'technician.manage', 'frontdesk.operate', 'room.operate', 'room.arrange', 'room.dispatch'];

const ROOM_CALL_ACK_PERMISSIONS: readonly Permission[] = ['technician.dispatch', 'frontdesk.operate', 'room.operate', 'room.arrange', 'room.dispatch'];

export function canViewRoomCalls(can: (p: Permission) => boolean): boolean {
  return ROOM_CALL_VIEW_PERMISSIONS.some((p) => can(p));
}

export function canAckRoomCalls(can: (p: Permission) => boolean): boolean {
  return ROOM_CALL_ACK_PERMISSIONS.some((p) => can(p));
}

export const CALL_SOUND_MUTED_KEY = 'yuzu.roomCallSoundMuted';

/**
 * 找出「本次新到达、待响应、且未在本机关掉」的呼叫编号。
 * 首次加载时由调用方先把初始列表全部记入 seenIds，避免刷新页面对旧呼叫重复响铃。
 */
export function detectNewPendingCallIds(seenIds: ReadonlySet<number>, calls: readonly Pick<ServiceCall, 'id' | 'status'>[], closedIds: readonly number[]): number[] {
  const closed = new Set(closedIds);
  const fresh: number[] = [];
  for (const c of calls) {
    if (c.status === 'pending' && !seenIds.has(c.id) && !closed.has(c.id)) {
      fresh.push(c.id);
    }
  }
  return fresh;
}

export function readCallSoundMuted(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(CALL_SOUND_MUTED_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeCallSoundMuted(muted: boolean): boolean {
  try {
    if (typeof window === 'undefined') return false;
    if (muted) window.localStorage.setItem(CALL_SOUND_MUTED_KEY, '1');
    else window.localStorage.removeItem(CALL_SOUND_MUTED_KEY);
    return true;
  } catch {
    return false;
  }
}

type AudioCtor = typeof AudioContext;
type WindowWithAudio = Window & { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };

function audioContextCtor(): AudioCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as WindowWithAudio;
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export type CallChimeOutcome = 'played' | 'blocked' | 'unsupported';

export interface CallChimePlayer {
  readonly supported: boolean;
  unlock: () => Promise<boolean>;
  play: () => Promise<CallChimeOutcome>;
  dispose: () => void;
}

/** 合成柔和清脆的双音服务铃（A5 880Hz → D6 1174.66Hz），音量适中不刺耳 */
function scheduleChimeTones(ctx: AudioContext): void {
  const now = ctx.currentTime;
  const notes: readonly { freq: number; offset: number; duration: number; peak: number }[] = [
    { freq: 880, offset: 0, duration: 0.28, peak: 0.2 },
    { freq: 1174.66, offset: 0.16, duration: 0.44, peak: 0.22 },
  ];
  for (const n of notes) {
    const start = now + n.offset;
    const stop = start + n.duration;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(n.freq, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(n.peak, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, stop);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(stop + 0.02);
  }
}

export function createCallChimePlayer(): CallChimePlayer {
  const Ctor = audioContextCtor();
  let ctx: AudioContext | null = null;

  const ensureContext = (): AudioContext | null => {
    if (!Ctor) return null;
    if (!ctx || ctx.state === 'closed') {
      try {
        ctx = new Ctor();
      } catch {
        ctx = null;
      }
    }
    return ctx;
  };

  const unlock = async (): Promise<boolean> => {
    const c = ensureContext();
    if (!c) return false;
    if (c.state === 'suspended') {
      try {
        await c.resume();
      } catch {
        return false;
      }
    }
    return c.state === 'running';
  };

  const play = async (): Promise<CallChimeOutcome> => {
    const c = ensureContext();
    if (!c) return 'unsupported';
    if (c.state === 'suspended') {
      try {
        await c.resume();
      } catch {
        return 'blocked';
      }
    }
    if (c.state !== 'running') return 'blocked';
    try {
      scheduleChimeTones(c);
      return 'played';
    } catch {
      return 'blocked';
    }
  };

  const dispose = (): void => {
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
    ctx = null;
  };

  return { supported: Ctor !== null, unlock, play, dispose };
}
