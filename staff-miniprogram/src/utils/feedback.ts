// 跟柚子说与柚子信箱（员工小程序 1.8.0，WCP 应用工作台第 3 批，docs/V8242_APP_WORKBENCH.md 第 3 节）：
//   · 跟柚子说：有饭卡的员工给柚子写「想要柚子做的」或「碎碎念」（每人每天最多 20 条，一条最多 500 字），看柚子看过没有、回了什么；
//   · 柚子信箱：管柚子信箱的同事（8.2.44 起是人事）看留言（没看过的在前）、标看过、回一句话（再回一次是改回信）。
// 规则都在门店系统 canteen/feedback.ts；这里是不依赖界面的部分（几样与门店系统一样的，tests/feedback.test.ts 对着核对）。

import type { CanteenFeedbackList, CanteenFeedbackRow, FeedbackKind, MyFeedbackRow } from '../../../src/shared/canteen';
import { call } from './api';
import { shortTime } from './format';

export const FEEDBACK_KINDS: FeedbackKind[] = ['wish', 'chat'];
export const FEEDBACK_KIND_LABELS: Record<FeedbackKind, string> = { wish: '想要柚子做的', chat: '碎碎念' };
/** 一条最多几个字、回信最多几个字、每人每天最多几条（与门店系统 FEEDBACK_LIMITS 一样） */
export const FEEDBACK_MAX = 500;
export const REPLY_MAX = 300;
export const FEEDBACK_PER_DAY = 20;

export const loadMyFeedback = () => call<MyFeedbackRow[]>('GET', '/canteen/feedback');

export type MailboxFilter = 'unread' | 'all' | 'replied';
export const MAILBOX_FILTERS: { key: MailboxFilter; label: string }[] = [
  { key: 'unread', label: '没看过' },
  { key: 'all', label: '全部' },
  { key: 'replied', label: '回过的' },
];
export const loadMailbox = (status: MailboxFilter) => call<CanteenFeedbackList>('GET', `/canteen/mailbox?status=${status}`);
export const markMailboxRead = (id: number) => call<CanteenFeedbackRow>('POST', `/canteen/mailbox/${id}/read`, {});

/** 发之前核对：写了几个字、有没有超 */
export function feedbackError(content: string): string {
  const n = [...content.trim()].length;
  if (!n) return '写点什么吧';
  if (n > FEEDBACK_MAX) return `最多 ${FEEDBACK_MAX} 个字`;
  return '';
}

export function replyError(reply: string): string {
  const n = [...reply.trim()].length;
  if (!n) return '写一句回信';
  if (n > REPLY_MAX) return `回信最多 ${REPLY_MAX} 个字`;
  return '';
}

export interface MyFeedbackView {
  id: number;
  kind: string;
  content: string;
  time: string;
  /** 柚子回了 / 柚子看过了 / 还没看 */
  status: string;
  tone: 'success' | 'info' | 'neutral';
  reply: string;
  replyTime: string;
}

export function myFeedbackView(r: MyFeedbackRow, now: Date = new Date()): MyFeedbackView {
  return {
    id: r.id,
    kind: FEEDBACK_KIND_LABELS[r.kind] ?? r.kind,
    content: r.content,
    time: shortTime(r.createdAt, now),
    status: r.reply ? '柚子回信了' : r.read ? '柚子看过了' : '柚子还没看',
    tone: r.reply ? 'success' : r.read ? 'info' : 'neutral',
    reply: r.reply ?? '',
    replyTime: r.repliedAt ? shortTime(r.repliedAt, now) : '',
  };
}

export interface MailboxView {
  id: number;
  name: string;
  avatar: string;
  kind: string;
  content: string;
  time: string;
  unread: boolean;
  /** 谁看过（没看过为空） */
  readBy: string;
  reply: string;
  /** 「某某 · 11-30 14:20 回」 */
  replyMeta: string;
}

export function mailboxView(r: CanteenFeedbackRow, now: Date = new Date()): MailboxView {
  return {
    id: r.id,
    name: r.name,
    avatar: r.avatar,
    kind: FEEDBACK_KIND_LABELS[r.kind] ?? r.kind,
    content: r.content,
    time: shortTime(r.createdAt, now),
    unread: !r.readAt,
    readBy: r.readAt ? (r.readByName ?? '') : '',
    reply: r.reply ?? '',
    replyMeta: r.reply ? [r.repliedByName ?? '', r.repliedAt ? `${shortTime(r.repliedAt, now)} 回` : ''].filter(Boolean).join(' · ') : '',
  };
}

/** 工作台、首页上柚子信箱的提醒：没看过的条数（超过 99 写 99+） */
export const unreadText = (n: number) => (n > 99 ? '99+' : n > 0 ? String(n) : '');
