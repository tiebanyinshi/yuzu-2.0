// 消息（员工小程序 1.7.0，店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）：照网页 WCP 的即时通讯
// （src/client/features/oa/ImPages.tsx）——与网页一样短轮询（门店系统没有长连接）：会话列表每 3 秒问一次同步（未读、最新一条、最近撤回），
// 变了才取列表；打开的会话每 3 秒取一次新消息（after 是取到的最大编号，自己刚发的不算进去，免得跳过别人更早的；since 是上次同步的时间，接着取撤回）。
// 这里是不依赖界面的部分：几样与门店系统一样的（摘要、已读回执，tests/im.test.ts 对着门店系统核对）、合并消息、气泡怎么显示、@ 人、
// 发出去没收到结果的消息存在手机上（按人、按会话；与网页一样可以「重发」（同一个操作编号）或「不发了」——不发了只是不再管，
// 门店系统其实收到了的下一次取新消息就会出来，2 分钟内还能撤回）。

import type { ImConversationDetail, ImConversationItem, ImMember, ImMessage, ImMessageKind, ImRead, ImRole } from '../../../src/shared/oa-im';
import { shortTime } from './format';

/** 打开的会话、会话列表多久问一次（与门店系统 IM_POLL_MS 一样） */
export const POLL_MS = 3000;
/** 发出后几分钟内能撤回；一条文字最多几个字（与门店系统一样） */
export const REVOKE_MINUTES = 2;
export const TEXT_MAX = 2000;

/** 消息摘要（会话列表；与门店系统 imPreview 一样） */
export function imPreview(m: { kind: ImMessageKind; body: string; revoked: boolean; senderName: string; fileName?: string | null }): string {
  if (m.revoked) return `${m.senderName}撤回了一条消息`;
  if (m.kind === 'image') return '[图片]';
  if (m.kind === 'file') return `[文件] ${m.fileName ?? ''}`.trim();
  return m.body;
}

/** 自己发的一条消息谁读了、谁没读（与门店系统 readersOf 一样） */
export function readersOf<M extends { staffId: number }>(messageId: number, members: readonly M[], reads: readonly ImRead[]): { read: M[]; unread: M[] } {
  const pos = new Map(reads.map((r) => [r.staffId, r.lastRead]));
  const others = members.filter((m) => pos.has(m.staffId));
  return { read: others.filter((m) => pos.get(m.staffId)! >= messageId), unread: others.filter((m) => pos.get(m.staffId)! < messageId) };
}

/** 单聊：已读 / 未读；群聊：全部已读 / N 人已读 / 还没人读 */
export function receiptText(kind: 'direct' | 'group', messageId: number, members: readonly ImMember[], reads: readonly ImRead[], meId: number): string {
  const { read, unread } = readersOf(
    messageId,
    members.filter((m) => m.staffId !== meId),
    reads.filter((r) => r.staffId !== meId),
  );
  if (kind === 'direct') return read.length ? '已读' : '未读';
  if (!read.length && !unread.length) return '';
  if (!unread.length) return '全部已读';
  return read.length ? `${read.length} 人已读` : '还没人读';
}

/** 取到的新消息合进来：按编号，门店系统给的为准；撤回的抹掉内容；按编号从小到大 */
export function mergeMessages(current: readonly ImMessage[], incoming: readonly ImMessage[], revoked: readonly number[] = []): ImMessage[] {
  const byId = new Map<number, ImMessage>();
  for (const m of current) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  for (const id of revoked) {
    const m = byId.get(id);
    if (m && !m.revoked) byId.set(id, { ...m, revoked: true, body: '', attachment: null });
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/** 取新消息的位置：只看取到的（历史、取新消息），自己刚发出去的不算（免得跳过别人在它之前发的） */
export const nextCursor = (cursor: number, fetched: readonly ImMessage[]) => fetched.reduce((m, x) => Math.max(m, x.id), cursor);

export interface Bubble {
  id: number;
  mine: boolean;
  system: boolean;
  kind: ImMessageKind;
  sender: string;
  /** 1.15.0：头像（名字第一个字）；点头像去员工资料页（自己的去个人资料） */
  senderId: number;
  initial: string;
  /** 1.17.0（CH1）：发送人的头像（门店系统的地址；页面换成短时地址放在 avatar） */
  avatarUrl: string;
  avatar: string;
  /** 1.17.0（CH5）：引用的那一条（撤回了 preview 写「原消息已撤回」） */
  reply: { id: number; senderName: string; preview: string } | null;
  text: string;
  /** 图片、文件 */
  attachmentId: number;
  hasThumb: boolean;
  fileName: string;
  time: string;
  revoked: boolean;
  /** @ 了我（或 @所有人） */
  mentionMe: boolean;
  /** 现在还能撤回（自己的、没撤回、2 分钟内；按本机时钟估，门店系统照样核对） */
  canRevoke: boolean;
}

export function bubbleOf(m: ImMessage, meId: number, now: number = Date.now()): Bubble {
  const mine = m.senderId === meId;
  const system = m.kind === 'system';
  return {
    id: m.id,
    mine,
    system,
    kind: m.kind,
    sender: m.senderName,
    senderId: m.senderId,
    initial: m.senderName.trim().charAt(0) || '·',
    avatarUrl: m.senderAvatarUrl ?? '',
    avatar: '',
    reply: m.reply ? { id: m.reply.id, senderName: m.reply.senderName, preview: m.reply.preview } : null,
    text: m.revoked ? `${mine ? '你' : m.senderName}撤回了一条消息` : m.body,
    attachmentId: m.attachment ? m.attachment.id : 0,
    hasThumb: !!m.attachment && m.attachment.hasThumb,
    fileName: m.attachment ? m.attachment.fileName : '',
    time: shortTime(m.createdAt, new Date(now)),
    revoked: m.revoked,
    mentionMe: !mine && !system && !m.revoked && (m.mentionAll || m.mentions.indexOf(meId) >= 0),
    canRevoke: mine && !system && !m.revoked && now - Date.parse(m.createdAt) < REVOKE_MINUTES * 60000,
  };
}

export interface ConvRow {
  id: number;
  title: string;
  preview: string;
  time: string;
  unread: string;
  mentioned: boolean;
  dissolved: boolean;
  group: boolean;
  /** 1.17.0（CH3，只对自己）：置顶、免打扰（免打扰的未读写灰的） */
  pinned: boolean;
  muted: boolean;
  /** 单聊对方的头像（门店系统的地址；页面换成短时地址放在 avatar） */
  avatarUrl: string;
  avatar: string;
  /** 列表上显示到的最后一条（左滑删除时的 upTo）；门店系统没给的为 null，列表上不出「删除」 */
  lastMessageId: number | null;
}

/** 会话列表的一行：未读超过 99 写 99+ */
export function convRow(c: ImConversationItem & { lastMessageId?: number }, now: Date = new Date()): ConvRow {
  return {
    id: c.id,
    title: c.title,
    preview: c.preview,
    time: shortTime(c.lastMessageAt, now),
    unread: c.unread > 99 ? '99+' : c.unread > 0 ? String(c.unread) : '',
    mentioned: c.mentioned,
    dissolved: c.dissolved,
    group: c.kind === 'group',
    pinned: !!c.pinned,
    muted: !!c.muted,
    avatarUrl: c.avatarUrl ?? '',
    avatar: '',
    lastMessageId: typeof c.lastMessageId === 'number' ? c.lastMessageId : null,
  };
}

/** 左滑：横着划过 40px 以上、竖着不到 30px 才算（免得上下滑列表时误开） */
export function swipeOf(dx: number, dy: number): 'open' | 'close' | null {
  if (Math.abs(dy) >= 30 || Math.abs(dx) < 40) return null;
  return dx < 0 ? 'open' : 'close';
}

/** 同步的签名：未读、最新一条、最近撤回，任一变了再取会话列表 */
export const syncKey = (s: { unread: number; lastMessageId: number; revokedAt: string | null }) => `${s.unread}:${s.lastMessageId}:${s.revokedAt ?? ''}`;

/** 底部「消息」页签（第 2 个）上的未读合计 */
export function setMessagesBadge(unread: number): void {
  if (unread > 0) wx.setTabBarBadge({ index: 1, text: unread > 99 ? '99+' : String(unread), fail: () => undefined });
  else wx.removeTabBarBadge({ index: 1, fail: () => undefined });
}

// ── @ 人 ──

/** 「所有人」用 0 */
export const MENTION_ALL = 0;

/** 正在打的 @：文字最后是「@某某」（还没打空格）时给出 @ 后面的字，不是的为 null */
export function mentionQuery(text: string): string | null {
  const m = /@([^\s@]*)$/.exec(text);
  return m ? m[1]! : null;
}

/** @ 谁：所有人在最前，其余的群成员（不含自己）按名字里有没有这几个字筛 */
export function mentionCandidates(members: readonly ImMember[], query: string, meId: number): { id: number; name: string }[] {
  const all = [{ id: MENTION_ALL, name: '所有人' }].concat(members.filter((m) => m.staffId !== meId).map((m) => ({ id: m.staffId, name: m.name })));
  return all.filter((c) => !query || c.name.indexOf(query) >= 0).slice(0, 20);
}

/** 选了一个：把最后的「@某某」换成「@名字 」 */
export const applyMention = (text: string, name: string) => text.replace(/@([^\s@]*)$/, `@${name} `);

/** 发出去时：选过的人里名字还留在文字里的才算 @；「@所有人」留着就是 @所有人 */
export function mentionsOf(text: string, picked: readonly { id: number; name: string }[]): { mentions: number[]; mentionAll: boolean } {
  const mentions: number[] = [];
  let mentionAll = false;
  for (const p of picked) {
    if (text.indexOf(`@${p.name}`) < 0) continue;
    if (p.id === MENTION_ALL) mentionAll = true;
    else if (mentions.indexOf(p.id) < 0) mentions.push(p.id);
  }
  return { mentions, mentionAll };
}

// ── 没收到结果的消息（存在手机上，按人、按会话） ──

export interface PendingMessage {
  clientKey: string;
  kind: 'text' | 'image' | 'file';
  body: string;
  attachmentId: number | null;
  /** 发文件时的文件名（「没发出去」那里写） */
  fileName?: string;
  mentions: number[];
  mentionAll: boolean;
  at: number;
  /** 1.17.0（CH5）：引用回复的那一条（原样重提时照原值带上） */
  replyTo?: number | null;
}

const pendingKey = (staffId: number, conversationId: number) => `wcp_im_pending:${staffId}:${conversationId}`;

export function loadPendingMessages(staffId: number, conversationId: number): PendingMessage[] {
  try {
    const v = wx.getStorageSync(pendingKey(staffId, conversationId)) as PendingMessage[] | '';
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 存下并读回核对；存不下返回 false（就不发） */
export function savePendingMessage(staffId: number, conversationId: number, m: PendingMessage): boolean {
  const k = pendingKey(staffId, conversationId);
  try {
    const list = loadPendingMessages(staffId, conversationId).filter((x) => x.clientKey !== m.clientKey);
    list.push(m);
    wx.setStorageSync(k, list);
    const back = loadPendingMessages(staffId, conversationId);
    return back.some((x) => x.clientKey === m.clientKey && x.body === m.body && x.attachmentId === m.attachmentId);
  } catch {
    return false;
  }
}

export function dropPendingMessage(staffId: number, conversationId: number, clientKey: string): void {
  try {
    const list = loadPendingMessages(staffId, conversationId).filter((x) => x.clientKey !== clientKey);
    if (list.length) wx.setStorageSync(pendingKey(staffId, conversationId), list);
    else wx.removeStorageSync(pendingKey(staffId, conversationId));
  } catch {
    // 删不掉：下次照样显示「没发出去」，可以再点「不发了」
  }
}

// ── 群（1.7.1）：建群、群设置；规则与门店系统 shared/oa-im 一样（tests/im.test.ts 对着核对），门店系统照样当场核对 ──

/** 群聊连自己至少几人、最多几人；群名、群公告最多几个字 */
export const GROUP_MIN = 3;
export const GROUP_MAX = 500;
export const GROUP_NAME_MAX = 30;
export const NOTICE_MAX = 500;

/** 群主、管理员：拉人、改群名、发公告 */
export const canManageGroup = (role: ImRole) => role === 'owner' || role === 'admin';

/** 能不能把 target 移出群：群主移管理员与成员，管理员只移成员；部门同步进来的不能移；不能移自己 */
export function canKick(me: { staffId: number; role: ImRole }, target: ImMember): boolean {
  if (target.staffId === me.staffId || target.source === 'dept') return false;
  if (me.role === 'owner') return target.role !== 'owner';
  return me.role === 'admin' && target.role === 'member';
}

/** 成员身份的小标签 */
export const roleTag = (m: ImMember) => (m.role === 'owner' ? '群主' : m.role === 'admin' ? '管理员' : m.source === 'dept' ? '本部门' : '');

export type MemberAction = '发消息' | '设为管理员' | '取消管理员' | '转让群主' | '移出群聊';

/** 点一位成员能做什么（自己没有；解散了的群只能发消息） */
export function memberActions(me: { staffId: number; role: ImRole }, target: ImMember, dissolved: boolean): MemberAction[] {
  if (target.staffId === me.staffId) return [];
  const out: MemberAction[] = ['发消息'];
  if (dissolved) return out;
  if (me.role === 'owner' && target.role !== 'owner') out.push(target.role === 'admin' ? '取消管理员' : '设为管理员', '转让群主');
  if (canKick(me, target)) out.push('移出群聊');
  return out;
}

/** 能不能自己退：解散了的随时能退；群主要先转让；按部门进部门群的不能退 */
export function leaveRule(d: Pick<ImConversationDetail, 'kind' | 'dissolved' | 'myRole' | 'members'>, meId: number): { canLeave: boolean; why: string } {
  if (d.kind !== 'group') return { canLeave: false, why: '' };
  if (d.dissolved) return { canLeave: true, why: '' };
  if (d.myRole === 'owner') return { canLeave: false, why: '你是群主：要先把群主转让给别人才能退' };
  const mine = d.members.find((m) => m.staffId === meId);
  if (mine && mine.source === 'dept') return { canLeave: false, why: '你是按部门进的部门群，不能自己退；调到别的部门会自动出群' };
  return { canLeave: true, why: '' };
}

/** 建群前核对：群名、人数（连自己） */
export function groupDraftError(name: string, picked: number): string {
  if (!name.trim()) return '请填写群名';
  if ([...name.trim()].length > GROUP_NAME_MAX) return `群名最多 ${GROUP_NAME_MAX} 个字`;
  if (picked + 1 < GROUP_MIN) return `群聊连自己至少 ${GROUP_MIN} 人；两个人请直接单聊`;
  if (picked + 1 > GROUP_MAX) return `一个群最多 ${GROUP_MAX} 人`;
  return '';
}

// ── 发文件（1.7.1）：从微信聊天里选一个文件，先传成附件（与门店系统能收的格式一样），再发 ──

/** 单个附件最多多大（与门店系统 ATTACHMENT_MAX_BYTES 一样） */
export const FILE_MAX_BYTES = 10 * 1024 * 1024;

/** 能发的文件：扩展名 → 类型（与门店系统附件能收的一样；图片走「图片」） */
export const FILE_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  txt: 'text/plain',
  csv: 'text/csv',
};

/** 选好的文件能不能发：不能的给一句话，能的给类型 */
export function fileCheck(name: string, size: number): { mime: string; error: '' } | { mime: ''; error: string } {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  const mime = FILE_MIME[ext];
  if (!mime) return { mime: '', error: '只能发 PDF、Word、Excel、PPT、文本、CSV 或 zip；图片请点「图片」' };
  if (size > FILE_MAX_BYTES) return { mime: '', error: '文件不能超过 10MB' };
  if (size <= 0) return { mime: '', error: '这个文件是空的' };
  return { mime, error: '' };
}

/** 聊天里的时间分隔（1.15.0，店主 2026-12-06 确认的预览）：第一条、与上一条隔了 5 分钟以上的，上面写一行时间；别的不写 */
export const TIME_GAP_MS = 5 * 60000;
export function timeSeparators(msgs: readonly { createdAt: string }[], now: Date = new Date()): string[] {
  return msgs.map((m, i) => {
    const at = Date.parse(m.createdAt);
    const prev = i > 0 ? Date.parse(msgs[i - 1]!.createdAt) : NaN;
    return i === 0 || isNaN(prev) || isNaN(at) || at - prev >= TIME_GAP_MS ? shortTime(m.createdAt, now) : '';
  });
}
