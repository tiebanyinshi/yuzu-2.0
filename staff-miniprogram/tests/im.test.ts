// 消息（src/utils/im.ts，员工小程序 1.7.0）：摘要与已读回执对着门店系统核对；合并消息、取新消息的位置、气泡、会话列表的一行、@ 人、
// 没收到结果的消息存在手机上（读回核对、按会话分开、不发了就删）。

import { beforeEach, describe, expect, it } from 'vitest';
import type { ImMember, ImMessage } from '../../src/shared/oa-im';
import { IM_POLL_MS, IM_REVOKE_MINUTES, IM_TEXT_MAX, imPreview as storePreview, readersOf as storeReaders } from '../../src/shared/oa-im';
import {
  applyMention,
  bubbleOf,
  convRow,
  dropPendingMessage,
  imPreview,
  loadPendingMessages,
  mentionCandidates,
  mentionQuery,
  mentionsOf,
  mergeMessages,
  nextCursor,
  POLL_MS,
  readersOf,
  receiptText,
  REVOKE_MINUTES,
  savePendingMessage,
  syncKey,
  TEXT_MAX,
} from '../src/utils/im';
import { installFakeWx } from './fake-wx';

const msg = (id: number, over: Partial<ImMessage> = {}): ImMessage =>
  ({ id, conversationId: 1, senderId: 2, senderName: '阿乙', kind: 'text', body: `m${id}`, attachment: null, mentions: [], mentionAll: false, createdAt: '2026-11-30T08:00:00Z', revoked: false, ...over }) as ImMessage;
const member = (staffId: number, name: string): ImMember => ({ staffId, name, role: 'member', source: 'manual' });

describe('和门店系统一样的几处', () => {
  it('上限、摘要、已读回执', () => {
    expect([POLL_MS, REVOKE_MINUTES, TEXT_MAX]).toEqual([IM_POLL_MS, IM_REVOKE_MINUTES, IM_TEXT_MAX]);
    for (const m of [
      { kind: 'text' as const, body: '你好', revoked: false, senderName: '阿甲' },
      { kind: 'image' as const, body: '', revoked: false, senderName: '阿甲' },
      { kind: 'file' as const, body: '', revoked: false, senderName: '阿甲', fileName: '排班.xlsx' },
      { kind: 'text' as const, body: 'x', revoked: true, senderName: '阿甲' },
    ])
      expect(imPreview(m)).toBe(storePreview(m));
    const members = [member(1, '甲'), member(2, '乙'), member(3, '丙')];
    const reads = [
      { staffId: 2, lastRead: 10 },
      { staffId: 3, lastRead: 5 },
    ];
    expect(readersOf(8, members, reads)).toEqual(storeReaders(8, members, reads));
  });
});

describe('合并、位置、回执', () => {
  it('按编号合并，门店系统给的为准；撤回的抹掉内容；按编号排好', () => {
    const merged = mergeMessages([msg(3), msg(1)], [msg(2), msg(3, { body: '改了' })], [1]);
    expect(merged.map((m) => [m.id, m.body, m.revoked])).toEqual([
      [1, '', true],
      [2, 'm2', false],
      [3, '改了', false],
    ]);
  });

  it('取新消息的位置只看取到的', () => {
    expect(nextCursor(5, [msg(7), msg(6)])).toBe(7);
    expect(nextCursor(5, [])).toBe(5);
  });

  it('已读回执：单聊已读 / 未读；群聊全部已读 / N 人已读 / 还没人读（不算自己）', () => {
    const two = [member(1, '甲'), member(2, '乙')];
    expect(receiptText('direct', 9, two, [{ staffId: 2, lastRead: 9 }], 1)).toBe('已读');
    expect(receiptText('direct', 9, two, [{ staffId: 2, lastRead: 8 }], 1)).toBe('未读');
    const three = [member(1, '甲'), member(2, '乙'), member(3, '丙')];
    const reads = (a: number, b: number) => [
      { staffId: 1, lastRead: 99 },
      { staffId: 2, lastRead: a },
      { staffId: 3, lastRead: b },
    ];
    expect(receiptText('group', 9, three, reads(9, 9), 1)).toBe('全部已读');
    expect(receiptText('group', 9, three, reads(9, 1), 1)).toBe('1 人已读');
    expect(receiptText('group', 9, three, reads(1, 1), 1)).toBe('还没人读');
  });
});

describe('气泡与会话列表', () => {
  const now = Date.parse('2026-11-30T08:01:00Z');
  it('自己的 2 分钟内能撤回；撤回的写谁撤回；@ 我', () => {
    expect(bubbleOf(msg(1, { senderId: 1 }), 1, now)).toMatchObject({ mine: true, canRevoke: true, mentionMe: false });
    expect(bubbleOf(msg(1, { senderId: 1 }), 1, now + 2 * 60000).canRevoke).toBe(false);
    expect(bubbleOf(msg(1, { senderId: 1, revoked: true }), 1, now)).toMatchObject({ text: '你撤回了一条消息', canRevoke: false });
    expect(bubbleOf(msg(1, { revoked: true }), 1, now).text).toBe('阿乙撤回了一条消息');
    expect(bubbleOf(msg(1, { mentions: [1] }), 1, now).mentionMe).toBe(true);
    expect(bubbleOf(msg(1, { mentionAll: true }), 1, now).mentionMe).toBe(true);
    expect(bubbleOf(msg(1, { kind: 'system', senderId: 1 }), 1, now)).toMatchObject({ system: true, canRevoke: false });
  });

  it('会话列表：未读超过 99 写 99+；同步的签名', () => {
    const item = { id: 1, kind: 'group' as const, title: '前厅群', peerId: null, memberCount: 5, preview: 'x', lastMessageAt: '2026-11-30T08:00:00Z', unread: 120, mentioned: true, dissolved: false };
    expect(convRow(item)).toMatchObject({ unread: '99+', mentioned: true, group: true });
    expect(convRow({ ...item, unread: 0 }).unread).toBe('');
    expect(syncKey({ unread: 1, lastMessageId: 9, revokedAt: null })).not.toBe(syncKey({ unread: 1, lastMessageId: 9, revokedAt: '2026-11-30T08:00:00Z' }));
  });
});

describe('@ 人', () => {
  const members = [member(1, '我'), member(2, '小菲'), member(3, '阿古')];
  it('正在打的 @、候选（所有人在前，不含自己）、选了替换', () => {
    expect(mentionQuery('开会 @小')).toBe('小');
    expect(mentionQuery('开会 @')).toBe('');
    expect(mentionQuery('开会 @小菲 好')).toBeNull();
    expect(mentionCandidates(members, '', 1).map((c) => c.name)).toEqual(['所有人', '小菲', '阿古']);
    expect(mentionCandidates(members, '古', 1).map((c) => c.id)).toEqual([3]);
    expect(applyMention('开会 @小', '小菲')).toBe('开会 @小菲 ');
  });
  it('发出去时只算还留在文字里的', () => {
    const picked = [
      { id: 2, name: '小菲' },
      { id: 0, name: '所有人' },
      { id: 3, name: '阿古' },
    ];
    expect(mentionsOf('@小菲 @所有人 开会', picked)).toEqual({ mentions: [2], mentionAll: true });
    expect(mentionsOf('开会', picked)).toEqual({ mentions: [], mentionAll: false });
  });
});

describe('没收到结果的消息', () => {
  beforeEach(() => installFakeWx());
  it('存下读回、按会话分开、不发了就删', () => {
    const m = { clientKey: 'k1', kind: 'text' as const, body: '在吗', attachmentId: null, mentions: [], mentionAll: false, at: 1 };
    expect(savePendingMessage(7, 1, m)).toBe(true);
    expect(savePendingMessage(7, 1, { ...m, clientKey: 'k2', body: '开会' })).toBe(true);
    expect(loadPendingMessages(7, 1).map((x) => x.clientKey)).toEqual(['k1', 'k2']);
    expect(loadPendingMessages(7, 2)).toEqual([]);
    expect(loadPendingMessages(8, 1)).toEqual([]);
    dropPendingMessage(7, 1, 'k1');
    expect(loadPendingMessages(7, 1).map((x) => x.clientKey)).toEqual(['k2']);
    dropPendingMessage(7, 1, 'k2');
    expect(loadPendingMessages(7, 1)).toEqual([]);
  });
});
