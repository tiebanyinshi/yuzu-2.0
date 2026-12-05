// 打卡页（src/utils/punch.ts）：照门店系统回的「下一张卡」画按钮；下班卡没到下班时间只有「提前下班」（SP15）；
// 要刷脸、没进考勤组的不给按钮（SP13）；结果的一句话。

import { describe, expect, it } from 'vitest';
import { punchTag as mainPunchTag, type NextPunchHint, type OaPunch, type PunchToday } from '../../src/shared/oa';
import { clockOfEpochMinute, faceBlocked, HINT_STALE, hintExpiresAt, punchResultText, punchTag, punchView } from '../src/utils/punch';

const DAY = 20784 * 1440; // 2026-11-27 的 0 点（1970 起第几分钟）
const at = (h: number, m = 0) => DAY + h * 60 + m;

const hint = (over: Partial<NextPunchHint>): NextPunchHint => ({
  action: 'in',
  label: '打上班卡',
  detail: '早班 09:00–18:00',
  shiftId: 1,
  shiftName: '早班',
  businessDate: '2026-11-27',
  windowFrom: null,
  windowTo: null,
  inWindow: true,
  outworkAllowed: false,
  ...over,
});

const today = (now: number, next: NextPunchHint, group: Partial<NonNullable<PunchToday['group']>> | null = {}): PunchToday =>
  ({
    now,
    today: '2026-11-27',
    group: group === null ? null : { id: 1, name: '前厅', gpsRequired: false, faceRequired: false, locations: [], ...group },
    face: 'none',
    slots: [
      {
        date: '2026-11-27',
        shiftId: 1,
        name: '早班',
        startMinute: 540,
        endMinute: 1080,
        windows: { start: at(9), end: at(18), inFrom: at(7), inTo: at(10), lateAfter: at(9), outFrom: at(17), outTo: at(20) },
        in: null,
        out: null,
      },
    ],
    punches: [],
    nextPunch: next,
  }) as PunchToday;

describe('打卡页的按钮', () => {
  it('上班卡：主按钮上班打卡；时间按门店的钟', () => {
    const v = punchView(today(at(8, 55), hint({})));
    expect(v).toMatchObject({ primary: 'in', early: false, blocked: '', clock: '08:55' });
  });

  it('下班卡：到了下班时间是主按钮；没到只有「提前下班」并写会记早退几分钟', () => {
    expect(punchView(today(at(18, 2), hint({ action: 'out', label: '打下班卡' })))).toMatchObject({ primary: 'out', early: false });
    const early = punchView(today(at(17, 20), hint({ action: 'out', label: '打下班卡' })));
    expect(early).toMatchObject({ primary: null, early: true, earlyMinutes: 40 });
    // 按本机时钟往前走：同一份数据到了 18:00 就变成主按钮
    expect(punchView(today(at(17, 20), hint({ action: 'out' })), at(18, 0)).primary).toBe('out');
  });

  it('待打、打完、休息：不给按钮，写门店系统的话', () => {
    for (const action of ['wait', 'done', 'rest'] as const) {
      const v = punchView(today(at(12), hint({ action, label: `x-${action}`, detail: 'd' })));
      expect(v).toMatchObject({ primary: null, early: false, label: `x-${action}`, detail: 'd' });
    }
  });

  it('没进考勤组：不给按钮，写清楚找谁', () => {
    expect(punchView(today(at(9), hint({ action: 'no_group' }), null)).blocked).toContain('考勤组');
  });

  it('要刷脸的考勤组（1.6.0）：人脸录入没通过的不给按钮、给「去人脸录入」；通过了的照常给按钮，要先自拍', () => {
    for (const face of ['none', 'pending', 'rejected'] as const) {
      const v = punchView({ ...today(at(9), hint({}), { faceRequired: true }), face });
      expect(v, face).toMatchObject({ primary: null, faceEntry: true, needFace: false, blocked: faceBlocked(face) });
    }
    expect(faceBlocked('pending')).toContain('等人事审核');
    expect(faceBlocked('rejected')).toContain('被退回');
    const ok = punchView({ ...today(at(9), hint({}), { faceRequired: true }), face: 'approved' });
    expect(ok).toMatchObject({ primary: 'in', blocked: '', needFace: true, faceMode: 'live', faceEntry: false });
    // 不要人脸的考勤组照旧
    expect(punchView(today(at(9), hint({}))).needFace).toBe(false);
    expect(punchView(today(at(9), hint({}))).faceMode).toBeNull();
  });

  it('人脸 2.0（1.13.0）：选了不用人脸的不挡、改成自拍一张；录入通过的刷脸', () => {
    for (const face of ['none', 'pending', 'rejected', 'approved'] as const) {
      const v = punchView({ ...today(at(9), hint({}), { faceRequired: true }), face, faceOptedOut: true });
      expect(v, face).toMatchObject({ primary: 'in', blocked: '', needFace: true, faceMode: 'selfie', faceEntry: false });
    }
    expect(faceBlocked('none')).toContain('按提示录一遍');
  });

  it('页面开着跨过了「下一张卡」的时间段：旧按钮不给、写正在重新取（Codex 对 02d8a3d 的 P2）', () => {
    // 07:00 起可打上班卡：06:59 打开页面，过了 07:00 门店系统回的「待打」不作数了
    const wait = hint({ action: 'wait', label: '待打上班卡', windowFrom: at(7), windowTo: at(10) });
    expect(hintExpiresAt(wait)).toBe(at(7));
    expect(punchView(today(at(6, 59), wait), at(6, 59))).toMatchObject({ primary: null, label: '待打上班卡' });
    expect(punchView(today(at(6, 59), wait), at(7, 0))).toMatchObject({ primary: null, early: false, detail: HINT_STALE });
    // 上班卡 10:00 前可打：10:00 那一分钟还给按钮，10:01 起不给（等重新取到的）
    const open = hint({ action: 'in', windowFrom: at(7), windowTo: at(10) });
    expect(hintExpiresAt(open)).toBe(at(10, 1));
    expect(punchView(today(at(9, 58), open), at(10, 0)).primary).toBe('in');
    expect(punchView(today(at(9, 58), open), at(10, 1))).toMatchObject({ primary: null, detail: HINT_STALE });
    // 下班卡窗口过了：「提前下班」也不给
    const out = hint({ action: 'out', windowFrom: at(17), windowTo: at(20) });
    expect(punchView(today(at(19, 59), out), at(20, 1))).toMatchObject({ primary: null, early: false, detail: HINT_STALE });
    // 打完、休息、没时间段的：一直作数
    for (const action of ['done', 'rest'] as const) expect(hintExpiresAt(hint({ action, windowFrom: null, windowTo: null }))).toBeNull();
  });

  it('要定位、能外勤照门店系统的', () => {
    expect(punchView(today(at(9), hint({ outworkAllowed: true }), { gpsRequired: true }))).toMatchObject({ needGps: true, outworkAllowed: true });
  });
});

describe('文字', () => {
  it('钟点、结果的一句话', () => {
    expect(clockOfEpochMinute(at(9, 5))).toBe('09:05');
    expect(clockOfEpochMinute(at(0, 0) - 1)).toBe('23:59');
    expect(punchResultText({ localTime: '09:02', kind: 'in', lateMinutes: 0, earlyMinutes: 0, outwork: false })).toBe('09:02 上班卡 · 准时');
    expect(punchResultText({ localTime: '09:12', kind: 'in', lateMinutes: 12, earlyMinutes: 0, outwork: true })).toBe('09:12 上班卡 · 迟到 12 分钟 · 外勤');
    expect(punchResultText({ localTime: '17:20', kind: 'out', lateMinutes: 0, earlyMinutes: 40, outwork: false })).toBe('17:20 下班卡 · 早退 40 分钟');
    expect(punchResultText({ localTime: '12:00', kind: 'rest', lateMinutes: 0, earlyMinutes: 0, outwork: false })).toBe('12:00 休息日打卡 · 已记下');
  });
});

describe('任意时间打卡（主线 8.3.68，店主 2026-12-05）', () => {
  it('主按钮上的字照门店系统给的：打上班卡 / 打下班卡 / 更新下班卡', () => {
    expect(punchView(today(at(8, 55), hint({ action: 'in', label: '打上班卡' }))).primaryText).toBe('打上班卡');
    expect(punchView(today(at(18, 30), hint({ action: 'out', label: '打下班卡' })))).toMatchObject({ primary: 'out', primaryText: '打下班卡' });
    expect(punchView(today(at(19, 0), hint({ action: 'out', label: '更新下班卡' })))).toMatchObject({ primary: 'out', primaryText: '更新下班卡' });
  });

  it('没有时间段的上下班卡（windowFrom / windowTo 为空）不会过期', () => {
    expect(hintExpiresAt(hint({ action: 'in', windowFrom: null, windowTo: null }))).toBeNull();
    expect(hintExpiresAt(hint({ action: 'out', windowFrom: null, windowTo: null }))).toBeNull();
  });

  it('结果的颜色与主线 punchTag 一模一样', () => {
    const cases: Pick<OaPunch, 'kind' | 'lateMinutes' | 'earlyMinutes'>[] = [
      { kind: 'in', lateMinutes: 0, earlyMinutes: 0 },
      { kind: 'in', lateMinutes: 7, earlyMinutes: 0 },
      { kind: 'out', lateMinutes: 0, earlyMinutes: 0 },
      { kind: 'out', lateMinutes: 0, earlyMinutes: 15 },
      { kind: 'rest', lateMinutes: 0, earlyMinutes: 0 },
      { kind: 'outside', lateMinutes: 0, earlyMinutes: 0 },
    ];
    for (const c of cases) expect(punchTag(c), JSON.stringify(c)).toEqual(mainPunchTag(c));
    expect(cases.map((c) => punchTag(c).tone)).toEqual(['pine', 'yuzu', 'pine', 'ember', 'neutral', 'neutral']);
  });
});
