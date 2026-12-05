// 打卡页的样子（docs/STAFF_MP.md 第 2.2、2.8 节，SP13、SP15）：一律照门店系统回的「下一张卡」（nextPunch）——小程序不另写一套考勤判断。
//   · 主线 8.3.68 起任意时间都能打（店主 2026-12-05）：当天有班次的第一次是上班卡，之后是下班卡，打过下班卡还能再打一次更新；
//     主按钮上的字照门店系统给的「打上班卡 / 打下班卡 / 更新下班卡」；
//   · 上班卡：主按钮；
//   · 下班卡：已到下班时间才是主按钮；没到下班时间只有文字按钮「提前下班」，点了先确认「会记早退」（SP15）；
//   · 待打、打完、休息、没进考勤组：不给按钮，写清楚；
//   · 考勤组要刷脸（1.6.0 起，店主 2026-11-30「员工个人功能都放进小程序」）：人脸录入通过了的先刷脸再打（needFace；1.13.0 起实时画面
//     直接刷、不转头，打卡带 faceChallengeId；摄像头打不开的退回自拍一张）；选了不用人脸的（faceOptedOut）自拍一张、由人事核对；
//     还没录、还在等审核、被退回的不给按钮，写清楚并给「去人脸录入」（faceEntry）；
//   · 页面开着跨过了「下一张卡」的时间段（能打的窗口关了、等的窗口开了）：门店系统回的那一张不作数了，不给按钮，
//     页面去门店系统重新取（hintExpiresAt；Codex 审查 #53）。

import type { NextPunchHint, OaPunch, PunchSlotView, PunchToday } from '../../../src/shared/oa';

export interface PunchView {
  /** 门店的此刻，HH:MM（大字） */
  clock: string;
  label: string;
  detail: string;
  /** 实心主按钮：上班打卡 / 下班打卡；不给按钮为 null */
  primary: 'in' | 'out' | null;
  /** 主按钮上的字：门店系统给的「打上班卡 / 打下班卡 / 更新下班卡」（8.3.68 起已打过下班卡还能再打一次更新） */
  primaryText: string;
  /** 文字按钮「提前下班」（会记早退） */
  early: boolean;
  /** 早退会记多少分钟（提前下班的确认框里写） */
  earlyMinutes: number;
  /** 现在打不了卡的原因（没进考勤组；要刷脸但人脸录入还没通过） */
  blocked: string;
  /** 这个考勤组打卡要人脸（人脸录入已通过的刷脸；选了不用人脸的自拍一张） */
  needFace: boolean;
  /** 人脸 2.0（1.13.0）：live 刷脸（实时画面，不转头）；selfie 自拍一张（选了不用人脸的）；不要人脸为 null */
  faceMode: 'live' | 'selfie' | null;
  /** 打不了是因为人脸录入没通过：页面给「去人脸录入」 */
  faceEntry: boolean;
  /** 要定位 */
  needGps: boolean;
  outworkAllowed: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');
const mod = (m: number) => ((m % 1440) + 1440) % 1440;
/** 「1970-01-01 起第几分钟」→ HH:MM */
export const clockOfEpochMinute = (m: number) => `${pad(Math.floor(mod(m) / 60))}:${pad(mod(m) % 60)}`;

/** 下一张卡对应的那一条排班 */
export function slotOf(today: Pick<PunchToday, 'slots'>, hint: Pick<NextPunchHint, 'shiftId' | 'businessDate'>): PunchSlotView | null {
  return today.slots.find((s) => s.shiftId === hint.shiftId && s.date === hint.businessDate) ?? null;
}

/**
 * 门店系统回的「下一张卡」从哪一分钟起不作数（要重新取）：能打的（上班、下班）过了窗口的最后一分钟，待打的到了窗口开始；
 * 打完、休息、没进考勤组的没有时间段，返回 null
 */
export function hintExpiresAt(hint: Pick<NextPunchHint, 'action' | 'windowFrom' | 'windowTo'>): number | null {
  if ((hint.action === 'in' || hint.action === 'out') && hint.windowTo !== null) return hint.windowTo + 1;
  if (hint.action === 'wait' && hint.windowFrom !== null) return hint.windowFrom;
  return null;
}

/** 过了时间段、还没重新取到的那一句 */
export const HINT_STALE = '打卡时间段变了，正在重新取；一直没变就下拉刷新';

/** 要刷脸的考勤组、人脸录入还没通过时的那一句（与网页打卡页同一个意思） */
export function faceBlocked(face: PunchToday['face']): string {
  if (face === 'pending') return '这个考勤组打卡要人脸，你的人脸录入还在等人事审核：通过以后才能打卡';
  if (face === 'rejected') return '这个考勤组打卡要人脸，你的人脸录入被退回了：看看原因，重新录一次';
  return '这个考勤组打卡要人脸：先去「人脸录入」按提示录一遍（也可以选不用人脸、改用自拍），人事审核通过以后才能打卡';
}

/** 打卡页显示什么（纯函数；now 是门店的「第几分钟」，按本机时钟往前走） */
export function punchView(today: PunchToday, now: number = today.now): PunchView {
  const hint = today.nextPunch;
  const base: PunchView = {
    clock: clockOfEpochMinute(now),
    label: hint.label,
    detail: hint.detail,
    primary: null,
    primaryText: hint.label,
    early: false,
    earlyMinutes: 0,
    blocked: '',
    needGps: !!today.group?.gpsRequired,
    outworkAllowed: hint.outworkAllowed,
    needFace: false,
    faceMode: null,
    faceEntry: false,
  };
  if (!today.group || hint.action === 'no_group') return { ...base, blocked: '你还没进考勤组，打不了卡：请找人事把你加进考勤组' };
  if (today.group.faceRequired) {
    if (today.faceOptedOut) {
      // 选了不用人脸（人脸 2.0，FV6）：拍一张自拍，由人事核对
      base.needFace = true;
      base.faceMode = 'selfie';
    } else {
      if (today.face !== 'approved') return { ...base, faceEntry: true, blocked: faceBlocked(today.face) };
      base.needFace = true;
      base.faceMode = 'live';
    }
  }
  const expires = hintExpiresAt(hint);
  if (expires !== null && now >= expires) return { ...base, detail: HINT_STALE };
  if (hint.action === 'in') return { ...base, primary: 'in' };
  if (hint.action === 'out') {
    const slot = slotOf(today, hint);
    const end = slot ? slot.windows.end : null;
    if (end !== null && now < end) return { ...base, early: true, earlyMinutes: end - now };
    return { ...base, primary: 'out' };
  }
  return base;
}

/** 打卡结果的一句话：09:02 上班卡 · 准时 / 迟到 3 分钟 / 早退 10 分钟 */
export function punchResultText(p: Pick<OaPunch, 'localTime' | 'kind' | 'lateMinutes' | 'earlyMinutes' | 'outwork'>): string {
  const kind = p.kind === 'in' ? '上班卡' : p.kind === 'out' ? '下班卡' : p.kind === 'outside' ? '窗口外打卡' : '休息日打卡';
  const tail = p.lateMinutes ? `迟到 ${p.lateMinutes} 分钟` : p.earlyMinutes ? `早退 ${p.earlyMinutes} 分钟` : p.kind === 'in' || p.kind === 'out' ? '准时' : '已记下';
  return `${p.localTime} ${kind} · ${tail}${p.outwork ? ' · 外勤' : ''}`;
}

/** 打卡结果的颜色（主线 8.3.68，店主 2026-12-05「迟到、早退、缺打卡等情况，注意用不同颜色区分」）：正常绿、迟到黄、早退橙、休息日打卡灰 */
export type PunchTone = 'pine' | 'yuzu' | 'ember' | 'clay' | 'neutral';

/**
 * 一次打卡的结果与颜色，照抄主线 src/shared/oa.ts 的 punchTag（小程序只能 import type；tests/punch.test.ts 逐个核对一模一样）。
 * 页面上 tone 对 app.wxss 的令牌：pine 绿、yuzu 黄、ember 橙、clay 红褐、neutral 灰
 */
export function punchTag(p: Pick<OaPunch, 'kind' | 'lateMinutes' | 'earlyMinutes'>): { text: string; tone: PunchTone } {
  if (p.kind === 'in') return p.lateMinutes ? { text: `迟到 ${p.lateMinutes} 分钟`, tone: 'yuzu' } : { text: '正常上班', tone: 'pine' };
  if (p.kind === 'out') return p.earlyMinutes ? { text: `早退 ${p.earlyMinutes} 分钟`, tone: 'ember' } : { text: '正常下班', tone: 'pine' };
  if (p.kind === 'rest') return { text: '休息日打卡', tone: 'neutral' };
  return { text: '窗口外', tone: 'neutral' };
}
