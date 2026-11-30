// 跟柚子说与柚子信箱（src/utils/feedback.ts，员工小程序 1.8.0）：种类、上限与门店系统一样；发之前的核对；我说过的、信箱里一条怎么显示。

import { describe, expect, it } from 'vitest';
import type { CanteenFeedbackRow, MyFeedbackRow } from '../../src/shared/canteen';
import { FEEDBACK_KIND_LABELS as STORE_LABELS, FEEDBACK_KINDS as STORE_KINDS, FEEDBACK_LIMITS } from '../../src/shared/canteen';
import { FEEDBACK_KIND_LABELS, FEEDBACK_KINDS, FEEDBACK_MAX, FEEDBACK_PER_DAY, feedbackError, mailboxView, myFeedbackView, REPLY_MAX, replyError, unreadText } from '../src/utils/feedback';

const now = new Date('2026-12-01T06:00:00Z');

describe('跟柚子说与柚子信箱（1.8.0）', () => {
  it('种类、字数、每天几条与门店系统一样', () => {
    expect(FEEDBACK_KINDS).toEqual([...STORE_KINDS]);
    expect(FEEDBACK_KIND_LABELS).toEqual(STORE_LABELS);
    expect([FEEDBACK_MAX, REPLY_MAX, FEEDBACK_PER_DAY]).toEqual([FEEDBACK_LIMITS.content, FEEDBACK_LIMITS.reply, FEEDBACK_LIMITS.perDay]);
  });

  it('发之前核对：空的、超字数的不发（按字算，不按字节）', () => {
    expect(feedbackError('  ')).toBe('写点什么吧');
    expect(feedbackError('柚'.repeat(500))).toBe('');
    expect(feedbackError('柚'.repeat(501))).toContain('500');
    expect(replyError('')).toBe('写一句回信');
    expect(replyError('好'.repeat(301))).toContain('300');
  });

  it('我说过的：回了、看过、还没看', () => {
    const base: MyFeedbackRow = { id: 1, kind: 'wish', content: '想要夜宵', createdAt: '2026-12-01T05:00:00Z', read: false, reply: null, repliedAt: null };
    expect(myFeedbackView(base, now)).toMatchObject({ kind: '想要柚子做的', status: '柚子还没看', tone: 'neutral', reply: '' });
    expect(myFeedbackView({ ...base, read: true }, now)).toMatchObject({ status: '柚子看过了', tone: 'info' });
    expect(myFeedbackView({ ...base, read: true, reply: '安排上', repliedAt: '2026-12-01T05:30:00Z' }, now)).toMatchObject({ status: '柚子回信了', tone: 'success', reply: '安排上' });
  });

  it('信箱里一条：没看过的标出来；谁看过、谁回的', () => {
    const row: CanteenFeedbackRow = {
      id: 3,
      employeeId: 9,
      name: '小王',
      empNo: 'A1',
      avatar: '🍊',
      kind: 'chat',
      content: '今天的汤好喝',
      createdAt: '2026-12-01T04:00:00Z',
      readAt: null,
      readByName: null,
      reply: null,
      repliedAt: null,
      repliedByName: null,
    };
    expect(mailboxView(row, now)).toMatchObject({ unread: true, readBy: '', kind: '碎碎念', replyMeta: '' });
    const done = mailboxView({ ...row, readAt: '2026-12-01T04:10:00Z', readByName: '人事小李', reply: '谢谢', repliedAt: '2026-12-01T04:20:00Z', repliedByName: '人事小李' }, now);
    expect(done).toMatchObject({ unread: false, readBy: '人事小李', reply: '谢谢' });
    expect(done.replyMeta).toContain('人事小李');
    expect([unreadText(0), unreadText(5), unreadText(120)]).toEqual(['', '5', '99+']);
  });
});
