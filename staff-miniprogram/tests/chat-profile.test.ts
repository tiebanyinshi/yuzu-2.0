// 员工小程序 1.17.0（店主 2026-12-06 CH1–CH7，主线 #261）：头像地址、会话列表的置顶 / 免打扰 / 左滑、引用回复、个人资料的几行。

import { describe, expect, it } from 'vitest';
import type { ImConversationItem, ImMessage } from '../../src/shared/oa-im';
import type { MyProfile } from '../../src/shared/oa-profile';
import { avatarRef } from '../src/utils/avatar';
import { bubbleOf, convRow, swipeOf } from '../src/utils/im';
import { IM_REPLY_REVOKED, replyDraftOf, withRevoked } from '../src/utils/im-reply';
import { deptText, profileViewRows } from '../src/utils/profile';

const item: ImConversationItem = {
  id: 7,
  kind: 'direct',
  title: '阿丽',
  peerId: 2,
  memberCount: 2,
  preview: '好的',
  lastMessageAt: '2026-12-06T09:00:00+08:00',
  unread: 3,
  mentioned: false,
  dissolved: false,
};

const msg = (id: number, over: Partial<ImMessage> = {}): ImMessage => ({
  id,
  conversationId: 7,
  senderId: 2,
  senderName: '阿丽',
  senderAvatarUrl: null,
  kind: 'text',
  body: `第 ${id} 条`,
  attachment: null,
  mentions: [],
  mentionAll: false,
  createdAt: '2026-12-06T09:00:00+08:00',
  revoked: false,
  reply: null,
  ...over,
});

describe('头像地址', () => {
  it('附件地址（经端口改写过的也认）→ 换哪个附件；不是附件地址的不换', () => {
    expect(avatarRef('/api/oa/attachments/12/thumb')).toEqual({ kind: 'thumb', id: 12 });
    expect(avatarRef('/api/staffmp/oa/attachments/12')).toEqual({ kind: 'attachment', id: 12 });
    expect(avatarRef(null)).toBeNull();
    expect(avatarRef('https://example.com/a.png')).toBeNull();
  });
});

describe('会话列表（CH2、CH3）', () => {
  it('置顶、免打扰、对方头像；门店系统给了最后一条的编号才能左滑删除', () => {
    expect(convRow(item)).toMatchObject({ pinned: false, muted: false, avatarUrl: '', lastMessageId: null });
    expect(convRow({ ...item, pinned: true, muted: true, avatarUrl: '/api/oa/attachments/3/thumb', lastMessageId: 41 })).toMatchObject({
      pinned: true,
      muted: true,
      avatarUrl: '/api/oa/attachments/3/thumb',
      lastMessageId: 41,
    });
  });
  it('左滑：横着 40px 以上、竖着不到 30px 才算', () => {
    expect(swipeOf(-60, 5)).toBe('open');
    expect(swipeOf(60, 5)).toBe('close');
    expect(swipeOf(-30, 0)).toBeNull();
    expect(swipeOf(-80, 40)).toBeNull();
  });
});

describe('引用回复（CH5）', () => {
  it('气泡带引用与发送人头像', () => {
    const b = bubbleOf(msg(5, { senderAvatarUrl: '/api/oa/attachments/9/thumb', reply: { id: 3, senderName: '大卫', preview: '今晚谁值班' } }), 1);
    expect(b.reply).toEqual({ id: 3, senderName: '大卫', preview: '今晚谁值班' });
    expect(b.avatarUrl).toBe('/api/oa/attachments/9/thumb');
  });
  it('被引用的撤回了：摘要换成「原消息已撤回」，别的原样（同一个对象）', () => {
    const a = msg(5, { reply: { id: 3, senderName: '大卫', preview: '今晚谁值班' } });
    const b = msg(6);
    const out = withRevoked([a, b], [3]);
    expect(out[0]!.reply!.preview).toBe(IM_REPLY_REVOKED);
    expect(out[1]).toBe(b);
    expect(withRevoked([a], [])[0]).toBe(a);
  });
  it('输入框上的引用摘要：文字压成一行、过长截断；图片、文件写类型', () => {
    expect(replyDraftOf(msg(1, { body: '第一行\n第二行' })).preview).toBe('第一行 第二行');
    expect(replyDraftOf(msg(1, { body: '字'.repeat(70) })).preview).toBe(`${'字'.repeat(60)}…`);
    expect(replyDraftOf(msg(1, { kind: 'image', body: '' })).preview).toBe('[图片]');
  });
});

describe('个人资料（CH6）', () => {
  const p: MyProfile = {
    staffId: 3,
    name: '大卫',
    empNo: 'E3',
    departmentPath: ['深圳市汤崎酒店管理有限公司', '汤崎·汤泉生活', '前厅部'],
    positionName: '前厅经理',
    jobTitleName: null,
    grade: 'M2',
    phone: '13800000000',
    hireDate: '2024-03-01',
    stores: ['汤崎', '新生乐园'],
    avatarUrl: null,
  };
  it('部门路径不写公司；空的写「—」；手机号带说明', () => {
    expect(deptText(p.departmentPath)).toBe('汤崎·汤泉生活 / 前厅部');
    expect(deptText(['深圳市汤崎酒店管理有限公司'])).toBe('深圳市汤崎酒店管理有限公司');
    const rows = profileViewRows(p);
    expect(rows.map((r) => [r.label, r.value])).toEqual([
      ['姓名', '大卫'],
      ['工号', 'E3'],
      ['部门', '汤崎·汤泉生活 / 前厅部'],
      ['岗位', '前厅经理'],
      ['职务', '—'],
      ['职级', 'M2'],
      ['手机号', '13800000000'],
      ['入职日期', '2024-03-01'],
      ['门店', '汤崎、新生乐园'],
    ]);
    expect(rows[6]!.note).toBe('仅自己与有权限的同事可见');
  });
});
