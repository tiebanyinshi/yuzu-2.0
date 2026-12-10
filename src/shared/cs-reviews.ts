// CRM「客服」板块 · 差评评查与部门联动（店主 2026-12-09，KF1–KF12，docs/CS_REVIEWS.md）。
// 客服部登记各部门差评 → 公示栏全店可看 → 客服部按顺序评查 → 每次登记、转发、评查更新都强制抄送差评所在部门的负责人（站内通知）
// → 负责人在「差评公示」里看、回复整改，回传到客服部的评查流水。页面、接口、演示数据共用这里的口径。

export const CS_STATUSES = ['pending', 'checking', 'rectifying', 'closed'] as const;
export type CsStatus = (typeof CS_STATUSES)[number];
export const CS_STATUS_LABELS: Record<CsStatus, string> = { pending: '待评查', checking: '已核实', rectifying: '整改中', closed: '已闭环' };

/** 状态只能按顺序往下走（KF4）：待评查 → 已核实 → 整改中 / 已闭环，整改中 → 已闭环；已闭环是终态 */
export const CS_NEXT: Record<CsStatus, readonly CsStatus[]> = { pending: ['checking'], checking: ['rectifying', 'closed'], rectifying: ['closed'], closed: [] };
/** 从 from 能不能改到 to（不改状态、只改结论与责任人也算能） */
export const canMoveStatus = (from: CsStatus, to: CsStatus): boolean => from !== 'closed' && (from === to || CS_NEXT[from].includes(to));

/** 没闭环、登记超过这么多小时的标红（KF9，代码包「超过 48 小时未处理」的口径） */
export const CS_OVERDUE_HOURS = 48;
/** 转发时能选的反馈时限（小时）；不限为 null */
export const CS_DUE_HOURS = [24, 48] as const;
/** 近一个月：今天往前 30 天（含今天） */
export const CS_MONTH_DAYS = 30;

export const CS_MAX_CONTENT = 1000;
export const CS_MAX_SUMMARY = 1000;
export const CS_MAX_NOTE = 1000;
export const CS_MAX_OWNER = 40;
export const CS_MAX_FORWARD_NOTE = 500;
export const CS_MAX_IMAGES = 4;
/** 一次转发、批量闭环最多几条 */
export const CS_MAX_BATCH = 100;
/** 一次转发最多几位收件人（抄送的负责人另算） */
export const CS_MAX_RECIPIENTS = 20;
/** 批量闭环自动补的结论与责任人（代码包 batchBar.reviewRule） */
export const CS_BATCH_CLOSE_NOTE = '客服部批量复核完成，已闭环。';
export const CS_BATCH_CLOSE_OWNER = '客服部';

export type CsSendKind = 'submit' | 'forward' | 'review';
export const CS_SEND_KIND_LABELS: Record<CsSendKind, string> = { submit: '登记差评', forward: '转发抄送', review: '评查更新' };
export type CsEventKind = 'submit' | 'review' | 'forward' | 'reply';
export const CS_EVENT_KIND_LABELS: Record<CsEventKind, string> = { submit: '登记', review: '评查', forward: '转发', reply: '部门回复' };

/** 组织架构里的一个部门与它现在的负责人（KF5：指定的在职主管，没指定按本部门在职负责人里最早建的） */
export interface CsDepartment {
  key: string;
  name: string;
  head: { id: number; name: string } | null;
}

/** 这位员工在差评这件事上是谁：所在部门、是哪几个部门的负责人、能不能管 */
export interface CsMe {
  deptKey: string | null;
  deptName: string | null;
  /** 我是哪几个部门的负责人（能回复这几个部门的差评） */
  headOf: string[];
  canManage: boolean;
}

export interface CsImage {
  id: number;
  url: string;
  thumbUrl: string | null;
}

/** 公示栏、队列的一行 */
export interface CsReviewRow {
  id: number;
  occurredOn: string;
  deptKey: string;
  deptName: string;
  content: string;
  summary: string;
  status: CsStatus;
  note: string;
  ownerName: string;
  version: number;
  createdAt: string;
  createdByName: string;
  images: CsImage[];
  /** 没闭环、登记超过 48 小时 */
  overdue: boolean;
  /** 抄送给这个部门负责人的最近一次：谁、看过没有；还没抄送过为 null */
  headCc: { name: string; hasHead: boolean; readAt: string | null } | null;
  /** 最近一次转发选的反馈时限；没有为 null */
  replyDueAt: string | null;
  lastReplyAt: string | null;
  /** 没闭环，部门还没回复（或最近一次转发以后还没回复） */
  needsReply: boolean;
  /** needsReply 且过了反馈时限（KF9 标红） */
  replyOverdue: boolean;
  /** 部门回复了、客服部还没再评查过：待客服部复核 */
  replyToCheck: boolean;
}

export interface CsReviewPage {
  items: CsReviewRow[];
  nextCursor: string | null;
}

export interface CsRecipient {
  role: 'to' | 'cc';
  staffId: number | null;
  deptKey: string | null;
  name: string;
  readAt: string | null;
}

export interface CsEvent {
  id: number;
  kind: CsEventKind;
  status: CsStatus | null;
  note: string;
  ownerName: string;
  planDate: string | null;
  staffName: string;
  createdAt: string;
  /** 这一步发给了谁（登记、转发、评查更新） */
  recipients: CsRecipient[];
}

export interface CsReviewDetail extends CsReviewRow {
  events: CsEvent[];
  /** 我能不能回复（我是这个部门现在的负责人、还没闭环） */
  canReply: boolean;
  /** 这个部门现在的负责人 */
  head: { id: number; name: string } | null;
}

export interface CsStats {
  monthFrom: string;
  monthTo: string;
  monthCount: number;
  monthDepts: number;
  open: number;
  overdue: number;
  total: number;
  closed: number;
  /** 闭环率（整数百分比，分母是全部） */
  closeRate: number;
  sends: number;
  ccRead: number;
  ccUnread: number;
  /** 抄送时部门没有负责人的次数 */
  ccNoHead: number;
  replied: number;
  replyToCheck: number;
  /** 近一个月按部门的条数（多的在前，同数按部门名） */
  byDept: { deptKey: string; deptName: string; n: number }[];
}

export interface CsSendLog {
  id: number;
  kind: CsSendKind;
  note: string;
  dueAt: string | null;
  staffName: string;
  createdAt: string;
  reviews: { id: number; deptName: string; occurredOn: string }[];
  recipients: CsRecipient[];
}

export interface CsSendPage {
  items: CsSendLog[];
  nextCursor: string | null;
}

/** 收件人候选：在职员工 */
export interface CsStaffOption {
  id: number;
  name: string;
  deptName: string;
}

/** 批量闭环的结果 */
export interface CsBatchResult {
  closed: number[];
  /** 没闭环的：待评查的不能直接闭环（KF4），已经闭环的不用再闭 */
  skipped: { id: number; reason: string }[];
}

/** 近一个月按部门排名（多的在前，同数按部门名的拼音顺序） */
export function rankDepts<T extends { deptName: string; n: number }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => b.n - a.n || a.deptName.localeCompare(b.deptName, 'zh-Hans-CN-u-co-pinyin'));
}
