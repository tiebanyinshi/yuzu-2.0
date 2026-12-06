// OA-14 即时通讯（docs/OA.md 第 17 节）：会话、消息的类型与上限，服务端与页面共用。

import type { OaAttachment } from './oa';

export const IM_TEXT_MAX = 2000;
export const IM_GROUP_NAME_MAX = 30;
/** 群成员上限（含群主，文档：MVP 500 人） */
export const IM_GROUP_MAX = 500;
/** 群聊连自己至少几个人 */
export const IM_GROUP_MIN = 3;
/** 撤回：发出后几分钟内 */
export const IM_REVOKE_MINUTES = 2;
/** 一次取几条历史 */
export const IM_PAGE = 30;
/** 会话打开时多久取一次新消息、会话列表多久刷新一次（文档：短轮询间隔不超过 5 秒） */
export const IM_POLL_MS = 3000;
export const IM_LIST_POLL_MS = 3000;

export type ImConversationKind = 'direct' | 'group';
export type ImMessageKind = 'text' | 'image' | 'file' | 'system';
export type ImRole = 'owner' | 'admin' | 'member';

export interface ImMember {
  staffId: number;
  name: string;
  role: ImRole;
  /** 头像（CH1，员工自己换的；没换过为空，页面画姓名头像）。服务端总会给；可选是为了旧的调用方（员工小程序）不用跟着改 */
  avatarUrl?: string | null;
  /** 进群方式（OA-16）：manual 建群、拉人 / dept 部门群按部门同步进来的（不能被踢、不能自己退） */
  source: ImMemberSource;
}
export type ImMemberSource = 'manual' | 'dept';
/** 群公告最多几个字 */
export const IM_NOTICE_MAX = 500;

/** 会话列表的一行 */
export interface ImConversationItem {
  id: number;
  kind: ImConversationKind;
  /** 群名；单聊是对方的名字 */
  title: string;
  /** 单聊的对方 */
  peerId: number | null;
  memberCount: number;
  /** 最后一条消息的摘要（撤回的写「某某撤回了一条消息」） */
  preview: string;
  lastMessageAt: string;
  /**
   * 会话现在的最新一条消息编号（没有消息为 0）：列表上左滑删除、清空时当 `upTo`（列表显示到这一条，之后来的新消息不清）。
   * 服务端总会给；可选是为了旧的调用方（员工小程序）不用跟着改
   */
  lastMessageId?: number;
  unread: number;
  /** 读到的位置之后有人 @ 我（或 @所有人） */
  mentioned: boolean;
  /** 群已解散（OA-16）：只能看历史 */
  dissolved: boolean;
  /** CH3（只对自己）：置顶的排前；免打扰的未读不算进总数、不发新消息提醒 */
  pinned?: boolean;
  muted?: boolean;
  /** 单聊对方的头像（CH1；群聊为空）。这三项服务端总会给；可选是为了旧的调用方（员工小程序）不用跟着改 */
  avatarUrl?: string | null;
}
export interface ImConversationList {
  items: ImConversationItem[];
  /** 全部会话的未读合计（办公首页角标）；免打扰的会话不算（CH3） */
  unread: number;
}

export interface ImMessage {
  id: number;
  conversationId: number;
  senderId: number;
  senderName: string;
  /** 发送人的头像（CH1；没换过为空） */
  senderAvatarUrl: string | null;
  kind: ImMessageKind;
  /** 撤回的为空 */
  body: string;
  attachment: OaAttachment | null;
  mentions: number[];
  mentionAll: boolean;
  createdAt: string;
  revoked: boolean;
  /** 引用回复（CH5）：被引用的那一条；它撤回了 preview 写「原消息已撤回」 */
  reply: ImReplyRef | null;
}
export interface ImReplyRef {
  id: number;
  senderName: string;
  preview: string;
}
/** 引用里摘要的长度 */
export const IM_REPLY_PREVIEW_MAX = 60;
export const IM_REPLY_REVOKED = '原消息已撤回';

/** 撤回以后，页面上引用了这几条的回复把摘要换成「原消息已撤回」（不再露出原文，Codex 审查 5a07917）；没变的原样返回同一个对象 */
export function withRevoked<T extends Pick<ImMessage, 'reply'>>(messages: T[], revokedIds: readonly number[]): T[] {
  if (!revokedIds.length) return messages;
  return messages.map((x) => (x.reply && revokedIds.includes(x.reply.id) && x.reply.preview !== IM_REPLY_REVOKED ? { ...x, reply: { ...x.reply, preview: IM_REPLY_REVOKED } } : x));
}

/** 会话设置（CH3，只对自己）：PUT /api/oa/im/conversations/:id/prefs，给哪个改哪个 */
export interface ImPrefs {
  pinned: boolean;
  muted: boolean;
}

export interface ImConversationDetail {
  id: number;
  kind: ImConversationKind;
  title: string;
  members: ImMember[];
  /** 我读到哪一条 */
  lastReadMessageId: number;
  /** OA-16：部门群对应的部门（不是部门群为空） */
  deptKey: string | null;
  /** 群公告 */
  notice: { text: string; byName: string; at: string } | null;
  /** 群已解散：不能再发消息、不能再管 */
  dissolved: boolean;
  /** 我在群里的身份（单聊为成员） */
  myRole: ImRole;
  /** CH3（只对自己） */
  pinned: boolean;
  muted: boolean;
}

/** 群里谁能做什么（OA-16，服务端照这个核对）：群主、管理员拉人、改群名、发公告；群主设管理员、转让、解散；踢人见 canKick */
export function canManageGroup(role: ImRole): boolean {
  return role === 'owner' || role === 'admin';
}
/** 能不能把 target 踢出去：群主踢管理员与成员，管理员只踢成员；部门同步进来的不能踢；不能踢自己 */
export function canKick(me: { staffId: number; role: ImRole }, target: Pick<ImMember, 'staffId' | 'role' | 'source'>): boolean {
  if (target.staffId === me.staffId || target.source === 'dept') return false;
  if (me.role === 'owner') return target.role !== 'owner';
  return me.role === 'admin' && target.role === 'member';
}

/** 一页消息：按编号从小到大；hasMore = 往上还有更早的 */
export interface ImMessagePage {
  messages: ImMessage[];
  hasMore: boolean;
  /** 服务端这一刻的时间：下一次取新消息时带上（since），撤回从这里续传 */
  syncedAt: string;
  /** OA-15：其他成员各读到哪一条（算已读回执） */
  reads: ImRead[];
}
/** 取新消息：after 之后的新消息，与 since（上次同步的时间）以后撤回的 */
export interface ImPollResult {
  messages: ImMessage[];
  /** 已经取到的（after 及以前）里 since 以后撤回的 */
  revoked: number[];
  syncedAt: string;
  reads: ImRead[];
}
/** 一位成员读到哪一条 */
export interface ImRead {
  staffId: number;
  lastRead: number;
}
/** OA-15 统一的同步接口：未读合计、我所在的会话里最新一条消息的编号与最近一次撤回的时间（任一变了再取会话列表） */
export interface ImSync {
  unread: number;
  lastMessageId: number;
  /** 撤回不产生新消息，单看编号发现不了（Codex 审查 38e6250） */
  revokedAt: string | null;
}
/** 自己发的一条消息的已读情况：已读的成员与未读的成员（按读到的位置算） */
export function readersOf<M extends { staffId: number }>(messageId: number, members: readonly M[], reads: readonly ImRead[]): { read: M[]; unread: M[] } {
  const pos = new Map(reads.map((r) => [r.staffId, r.lastRead]));
  const others = members.filter((m) => pos.has(m.staffId));
  return { read: others.filter((m) => pos.get(m.staffId)! >= messageId), unread: others.filter((m) => pos.get(m.staffId)! < messageId) };
}

export interface ImSent {
  message: ImMessage;
  replayed: boolean;
}

/** 消息摘要（会话列表） */
export function imPreview(m: { kind: ImMessageKind; body: string; revoked: boolean; senderName: string; fileName?: string | null }): string {
  if (m.revoked) return `${m.senderName}撤回了一条消息`;
  if (m.kind === 'image') return '[图片]';
  if (m.kind === 'file') return `[文件] ${m.fileName ?? ''}`.trim();
  return m.body;
}
