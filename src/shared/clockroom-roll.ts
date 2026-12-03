// 整班上下班（技师 12.02，docs/TECH_V1202.md 第 2 节）：钟房按班次一次点到。
//   · 整班上班：这一班今天排了的技师每人默认「上班」，可以改成「休假」或「推迟」；确定后上班的上牌、排到各自工种的队尾；
//   · 整班下班：默认「下班」，还要接着做的记「加班」（留在牌上，只管今天）；在钟上、派了没上的记成「下钟后下牌」，手上的钟都结束后自动下牌。
// 每一次点到留一份记录（谁点的、几点、每位记成什么、实际结果），记在钟房日志里（只追加）。

import type { TechShift } from './technician-admin';
import type { TechState } from './clockroom';

export const ROLL_MODES = ['on', 'off'] as const;
export type RollMode = (typeof ROLL_MODES)[number];
export const ROLL_MODE_LABELS: Record<RollMode, string> = { on: '整班上班', off: '整班下班' };

/** 整班上班每位可以记的：上班、休假（只管今天）、推迟（之后单独上牌，排到本队队尾） */
export const ROLL_ON_MARKS = ['on', 'leave', 'late'] as const;
/** 整班下班每位可以记的：下班（在钟上的记成下钟后下牌）、加班（留在牌上，只管今天） */
export const ROLL_OFF_MARKS = ['off', 'overtime'] as const;
export type RollMark = (typeof ROLL_ON_MARKS)[number] | (typeof ROLL_OFF_MARKS)[number];
export const ROLL_MARK_LABELS: Record<RollMark, string> = { on: '上班', leave: '休假', late: '推迟', off: '下班', overtime: '加班' };

/**
 * 每位实际的结果（服务端按点到那一刻的状态定，页面上的状态可能已经过时）：
 * signed_in 上了牌；already 本来就是（已在牌上 / 已下牌 / 已休假）；leave 记了休假；late 推迟；signed_out 下了牌；
 * after 下钟后下牌（还在钟上或派了没上）；overtime 加班；suspended 停牌中、leave_approved 在已批准的休假里、busy 在钟上不能休假——这三种没动
 */
export const ROLL_RESULTS = ['signed_in', 'already', 'leave', 'late', 'signed_out', 'after', 'overtime', 'suspended', 'leave_approved', 'busy'] as const;
export type RollResult = (typeof ROLL_RESULTS)[number];
export const ROLL_RESULT_LABELS: Record<RollResult, string> = {
  signed_in: '已上牌',
  already: '本来就是，没动',
  leave: '记休假',
  late: '推迟，之后单独上牌',
  signed_out: '已下牌',
  after: '在钟上，下钟后自动下牌',
  overtime: '加班，留在牌上',
  suspended: '停牌中，没动',
  leave_approved: '在已批准的休假里，没动',
  busy: '在钟上，不能记休假',
};
/** 没照着记的动（页面标黄提醒） */
export const ROLL_SKIPPED: readonly RollResult[] = ['suspended', 'leave_approved', 'busy'];

/** 点到名单上的一位 */
export interface RollRow {
  technicianId: number;
  techNo: string;
  name: string;
  kind: string;
  state: TechState;
  suspended: boolean;
  /** 在钟上 / 派了没上（客人还在店）；没有为 null */
  busy: { sessionNo: string; status: 'waiting' | 'serving' } | null;
  approvedLeave: boolean;
  offAfterSession: boolean;
  overtime: boolean;
  /** 页面默认记成什么：整班上班默认上班，整班下班默认下班 */
  mark: RollMark;
  /** 现在照默认点下去会怎样（与服务端同一套规则）：页面上提前写出来 */
  expect: RollResult;
}

export interface RollShift {
  shift: Pick<TechShift, 'id' | 'name' | 'startMinute' | 'endMinute'>;
  rows: RollRow[];
}

/** 一次点到的记录 */
export interface RollRecord {
  /** 那一次的操作编号 */
  id: string;
  mode: RollMode;
  shiftName: string;
  at: string;
  staffName: string;
  lines: { techNo: string; name: string; mark: RollMark; result: RollResult }[];
}

export interface ShiftRollView {
  businessDate: string;
  mode: RollMode;
  /** 今天排了班的班次（按班次的先后），每个班次下是排了这一班的在职技师（按工号） */
  shifts: RollShift[];
  /** 今天的点到记录（新的在前） */
  rolls: RollRecord[];
}

/** 这一位照 mark 点下去会怎样（服务端写入与页面提示共用） */
export function rollResult(
  mode: RollMode,
  mark: RollMark,
  t: { state: TechState; suspended: boolean; approvedLeave: boolean; busy: { status: 'waiting' | 'serving' } | null; overtime?: boolean },
): RollResult {
  if (t.suspended) return 'suspended';
  if (t.approvedLeave) return 'leave_approved';
  if (mode === 'on') {
    if (mark === 'late') return 'late';
    if (mark === 'leave') return t.state === 'leave' ? 'already' : t.busy ? 'busy' : 'leave';
    return t.state === 'on' || t.state === 'rest' ? 'already' : 'signed_in';
  }
  // 下班：没上牌、记了休假的本来就不在牌上
  if (t.state === 'off' || t.state === 'leave') return 'already';
  if (mark === 'overtime') return t.overtime ? 'already' : 'overtime';
  return t.busy ? 'after' : 'signed_out';
}
