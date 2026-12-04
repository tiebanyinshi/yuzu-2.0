// 技师超时（技师 12.02，docs/TECH_V1202.md 第 4 节）：
//   · 准备超时（叫号到房）：从派钟（叫号）起，到到房核对通过（8.2.37）或上钟为止，超过后台「钟房规则」的叫号超时分钟数（默认 5）算一次；
//   · 下钟超时：上钟后过了计划时长（含加钟）再超过「下钟超时」分钟数（默认 10）才下钟，算一次。
// 钟房「叫号记录」页签看今天每一次叫号；「技师业绩」里的「超时统计」按日期段看哪些技师经常超时（林经理看数据，中房盯现场）。

import type { CallType } from './technicians';

/**
 * 到房的时刻：要核对手牌的按核对通过（8.2.37），其余按上钟；结账时一起收尾、从没上过钟的（上钟、下钟记在同一刻）不算到房。
 * 叫号记录页签与播报记录（8.3.44，ClockCall.arrivedAt）同一个口径
 */
export const arrivalOf = (r: { tagCheckedAt: string | Date | null; startedAt: string | Date | null; endedAt: string | Date | null }): Date | null => {
  if (r.tagCheckedAt) return new Date(r.tagCheckedAt);
  if (!r.startedAt) return null;
  if (r.endedAt && new Date(r.endedAt).getTime() === new Date(r.startedAt).getTime()) return null;
  return new Date(r.startedAt);
};

/** 今天的一次叫号（派钟）：叫号记录页签的一行 */
export interface CallLogRow {
  sessionId: number;
  sessionNo: string;
  technicianId: number;
  techNo: string;
  techName: string;
  tagCode: string;
  itemName: string;
  callType: CallType;
  room: string | null;
  /** 派钟（叫号）的时刻 */
  calledAt: string;
  /** 到房：到房核对通过或上钟的时刻；还没到为 null */
  arrivedAt: string | null;
  /** 到房用了几分钟（还没到的是已经叫了几分钟；取消的到取消为止） */
  minutes: number;
  late: boolean;
  status: 'waiting' | 'serving' | 'done' | 'cancelled' | 'rejected';
  /** 谁派的 */
  staffName: string;
  /** 之后又手动叫了几次 */
  recalls: number;
}

export interface CallLogTech {
  technicianId: number;
  techNo: string;
  techName: string;
  calls: number;
  late: number;
  /** 平均几分钟到房（只算到了的；没有为 null） */
  avgMinutes: number | null;
}

export interface CallLog {
  businessDate: string;
  serverTime: string;
  callLateMinutes: number;
  rows: CallLogRow[];
  byTech: CallLogTech[];
  /** 全店今天超时几次 */
  late: number;
}

/** 超时统计的一位技师（按日期段） */
export interface TimeoutTechRow {
  technicianId: number;
  techNo: string;
  techName: string;
  kind: string;
  /** 这段时间派给他的钟（不含取消、退钟的） */
  sessions: number;
  /** 准备超时（叫号到房超时）几次、平均到房分钟、最长 */
  prepLate: number;
  prepAvgMinutes: number | null;
  prepMaxMinutes: number | null;
  /** 下钟超时几次、超出计划平均几分钟（只算超时的那几次） */
  overrun: number;
  overrunAvgMinutes: number | null;
}

/** 超时的一张钟单（明细，最多列 200 张，按超出得多的在前） */
export interface TimeoutSession {
  sessionNo: string;
  businessDate: string;
  techNo: string;
  techName: string;
  itemName: string;
  kind: 'prep' | 'overrun';
  /** 准备超时：到房用了几分钟；下钟超时：比计划多做了几分钟 */
  minutes: number;
}

export interface TimeoutReport {
  from: string;
  to: string;
  callLateMinutes: number;
  overrunMinutes: number;
  /** 有超时的在前（准备超时 + 下钟超时多的在前），没超时的也列出来 */
  rows: TimeoutTechRow[];
  sessions: TimeoutSession[];
  totals: { sessions: number; prepLate: number; overrun: number };
}

export const TIMEOUT_KIND_LABELS: Record<TimeoutSession['kind'], string> = { prep: '准备超时', overrun: '下钟超时' };
