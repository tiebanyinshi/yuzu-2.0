// OA-14 即时通讯：会话与消息（docs/OA.md 第 17 节；需求文档六（一）、九（二）第 6 条）。员工端「办公 → 消息」。
//   · 单聊：同两个人只有一个（direct_key）；群聊：群名 + 成员（连自己 3–500 人），建群的人是群主，带操作编号（oa_im_group：查回、确认作废走 /api/erp/ops）。
//   · 消息：文本（含表情）、图片、文件（OA-03 附件，只有会话成员看得到）；发送带操作编号（同一个人同一个编号只有一条，原样重提返回原来那一条）。
//   · 撤回：发的人、2 分钟内（服务端时间）；撤回以后原内容不再给出。@：群聊里 @成员 / @所有人，被 @ 的人收到站内通知。
//   · 历史分页（before）、取新消息与最近的撤回（after，页面每 3 秒取一次）、上报读到哪一条（只往前走）。
//   · 已读回执、统一实时通道、新消息进站内通知在 OA-15；通讯录、群管理在 OA-16（群管理的接口在 im-groups.ts，解散了的群这里不让发、不让上报以外的写）。
// 加锁（docs/LOCKING.md「即时通讯」）：发消息 = 会话行（FOR UPDATE）→ 消息 → 附件行 → 通知；撤回 = 消息行（FOR UPDATE）；已读 = 自己的成员行。

import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import {
  IM_GROUP_MAX,
  IM_GROUP_MIN,
  IM_GROUP_NAME_MAX,
  IM_PAGE,
  IM_REPLY_PREVIEW_MAX,
  IM_REPLY_REVOKED,
  IM_REVOKE_MINUTES,
  IM_TEXT_MAX,
  imPreview,
  type ImConversationDetail,
  type ImConversationItem,
  type ImConversationList,
  type ImMessage,
  type ImMessageKind,
  type ImMessagePage,
  type ImPollResult,
  type ImPrefs,
  type ImRead,
  type ImSync,
  type ImMemberSource,
  type ImRole,
  type ImSent,
} from '@shared/oa-im';
import { isUniqueViolation, type Db, type Fragment, type Tx } from '../../db';
import { guard } from '../../auth/guard';
import type { Actor, Deps } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { idParam, parse } from '../../lib/validate';
import { attachmentsOf, bindAttachments, registerAttachmentRef } from './attachments';
import { avatarUrls } from './avatars';
import { erpOpAbandoned } from '../erp-ops';
import { notify, registerNotificationVisibility } from './notifications';
import { NOT_EMPLOYEE_ROLES } from './org';

/**
 * 只有在职员工能用即时通讯：平板（电子菜单）、他店等专用账号、系统账号、已离职的一律拒绝（Codex 安全审查 3a3892f）。
 * 登录检查之后再按库里的账号与员工档案核对一次（专用账号的会话不能靠直接调接口进来）
 */
const loggedIn = guard();
export function employeeOnly(db: Db): preHandlerAsyncHookHandler {
  return async function (req, reply) {
    await loggedIn.call(this, req, reply);
    if ((NOT_EMPLOYEE_ROLES as readonly string[]).includes(req.actor.role) || !(await onDutyIds(db, [req.actor.id])).length) {
      throw forbidden('这个账号不能用即时通讯');
    }
  };
}
const REF = 'oa_im_message';
/** 不带 since 取新消息时一并给出最近几分钟里撤回的（撤回只能在发出后 2 分钟内） */
const REVOKED_WINDOW_MINUTES = IM_REVOKE_MINUTES + 3;
/** 按 since 取撤回时往前多看一点：撤回的事务早于 since 开始、晚于它提交的也不漏（重复给出不要紧） */
const REVOKED_OVERLAP_SECONDS = 60;
/** 建群限额（Codex 安全审查 accf8fb）：每人 10 分钟内最多建几个、一天最多建几个 */
const GROUP_QUOTA = { burst: 10, burstMinutes: 10, daily: 30 };

/**
 * 群成员与员工在职、部门的同步锁（OA-16，Codex 审查 1adec4f、ae2d4b6）：迁移 224 的触发器（员工的岗位、启用、角色、在职一变）
 * 进出群之前拿它；建群、拉人在读在职名单、写成员之前也拿它。拿了它再锁会话行，所以整个事务（包括一次导入很多员工）
 * 不会和离职、拉人互相等成环；读到的在职名单是在途的离职、调岗都提交以后的。员工变动不常有，串行的代价可以接受。
 */
export async function lockMembershipSync(tx: Tx): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('oa_im_dept_sync', 0))`;
}

/** 拿到成员同步锁以后再核对一次请求的人还在职（预检查在锁外，等锁期间可能被停用、办了离职，Codex 审查 fd91220） */
export async function assertActorOnDuty(tx: Tx, me: number): Promise<void> {
  if (!(await onDutyIds(tx, [me])).length) throw forbidden('这个账号不能用即时通讯');
}

/**
 * 建群限额（Codex 安全审查 accf8fb）：一个人不能在短时间里拉一大堆群把别人的会话列表刷掉；按人串行核对。
 * 普通建群与建部门群共用（部门群也算，Codex 审查 1adec4f；打开已有的部门群不算）
 */
export async function assertGroupQuota(tx: Tx, me: number): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`oa_im_group_quota:${me}`}, 0))`;
  const [made] = await tx<{ burst: number; daily: number }[]>`
    SELECT count(*) FILTER (WHERE created_at > now() - make_interval(mins => ${GROUP_QUOTA.burstMinutes}))::int AS burst,
           count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS daily
    FROM oa_im_conversations WHERE created_by = ${me} AND kind = 'group' AND created_at > now() - interval '1 day'`;
  if (made!.burst >= GROUP_QUOTA.burst || made!.daily >= GROUP_QUOTA.daily) {
    throw unprocessable('GROUP_QUOTA', `建群太频繁：每人 ${GROUP_QUOTA.burstMinutes} 分钟内最多建 ${GROUP_QUOTA.burst} 个、一天最多 ${GROUP_QUOTA.daily} 个，请稍后再建`);
  }
}

/** 在职员工（与审批转交选人同一个名单）；s = staff，p = staff_profiles */
export const onDuty = (db: Db) => db`s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active'`;

/** 我在不在这个会话里（没退出） */
async function memberOf(db: Db, conversationId: number, staffId: number): Promise<{ kind: 'direct' | 'group'; name: string | null } | null> {
  const [c] = await db<{ kind: 'direct' | 'group'; name: string | null }[]>`
    SELECT c.kind, c.name FROM oa_im_conversations c JOIN oa_im_members m ON m.conversation_id = c.id
    WHERE c.id = ${conversationId} AND m.staff_id = ${staffId} AND m.left_at IS NULL`;
  return c ?? null;
}

// 即时通讯的通知（@ 提醒挂在那一条消息上，OA-15 的新消息通知挂在会话上）：只给现在还在那个会话里、还能用即时通讯的人看
// （通知列表与未读数都按这个筛）
registerNotificationVisibility(
  'im_message',
  (db, staffId) => db`
  EXISTS (
     SELECT 1 FROM oa_im_members m
     JOIN staff s ON s.id = m.staff_id LEFT JOIN staff_profiles p ON p.staff_id = s.id
     WHERE m.staff_id = ${staffId} AND m.left_at IS NULL AND ${onDuty(db)}
       AND m.conversation_id = CASE oa_notifications.ref_type
         WHEN 'oa_im_message' THEN (SELECT conversation_id FROM oa_im_messages WHERE id = oa_notifications.ref_id)
         WHEN 'oa_im_conversation' THEN oa_notifications.ref_id END)`,
);

// 聊天文件：只有这个会话现在的成员、而且现在还能用即时通讯（在职员工，不是专用账号）才看得到；撤回了的不再给
registerAttachmentRef(
  REF,
  async (db, actor, refId) => {
    if ((NOT_EMPLOYEE_ROLES as readonly string[]).includes(actor.role)) return false;
    const [ok] = await db`
    SELECT 1 FROM oa_im_messages msg
    JOIN oa_im_members m ON m.conversation_id = msg.conversation_id AND m.staff_id = ${actor.id} AND m.left_at IS NULL
    JOIN staff s ON s.id = m.staff_id LEFT JOIN staff_profiles p ON p.staff_id = s.id
    WHERE msg.id = ${refId} AND msg.revoked_at IS NULL AND ${onDuty(db)}`;
    return !!ok;
  },
  { strict: true },
);

type MessageRow = {
  id: number;
  conversationId: number;
  senderId: number;
  senderName: string;
  kind: ImMessageKind;
  body: string;
  attachmentId: number | null;
  mentions: (number | string)[];
  mentionAll: boolean;
  createdAt: Date;
  revokedAt: Date | null;
  replyToId: number | null;
  replyKind: ImMessageKind | null;
  replyBody: string | null;
  replyRevoked: boolean | null;
  replySender: string | null;
  replyFile: string | null;
};

/**
 * 我看得到的消息（CH2、CH4，只对自己）：清空、删除聊天到哪一条以后的，去掉我自己隐藏的。
 * msg = oa_im_messages；我不在会话里时清空位置按 0 算（调用方已核对过是成员）
 */
const visibleTo = (db: Db, me: number) => db`
  msg.id > COALESCE((SELECT cleared_message_id FROM oa_im_members WHERE conversation_id = msg.conversation_id AND staff_id = ${me}), 0)
  AND NOT EXISTS (SELECT 1 FROM oa_im_message_hides h WHERE h.staff_id = ${me} AND h.message_id = msg.id)`;

async function loadMessages(db: Db, where: Fragment, order: Fragment, limit: number): Promise<ImMessage[]> {
  const rows = await db<MessageRow[]>`
    SELECT msg.id, msg.conversation_id, msg.sender_id, s.display_name AS sender_name, msg.kind, msg.body, msg.attachment_id,
           msg.mentions, msg.mention_all, msg.created_at, msg.revoked_at,
           msg.reply_to_id, rm.kind AS reply_kind, rm.body AS reply_body, rm.revoked_at IS NOT NULL AS reply_revoked,
           rs.display_name AS reply_sender, ra.file_name AS reply_file
    FROM oa_im_messages msg JOIN staff s ON s.id = msg.sender_id
    LEFT JOIN oa_im_messages rm ON rm.id = msg.reply_to_id
    LEFT JOIN staff rs ON rs.id = rm.sender_id
    LEFT JOIN oa_attachments ra ON ra.id = rm.attachment_id
    WHERE ${where} ORDER BY ${order} LIMIT ${limit}`;
  const avatars = await avatarUrls(
    db,
    rows.map((r) => Number(r.senderId)),
  );
  const withFile = rows.filter((r) => r.attachmentId !== null && !r.revokedAt).map((r) => Number(r.id));
  const files = withFile.length ? await attachmentsOf(db, { type: REF, id: withFile }) : [];
  return rows.map((r) => {
    const revoked = !!r.revokedAt;
    return {
      id: Number(r.id),
      conversationId: Number(r.conversationId),
      senderId: Number(r.senderId),
      senderName: r.senderName,
      kind: r.kind,
      body: revoked ? '' : r.body,
      attachment: revoked || r.attachmentId === null ? null : (files.find((f) => f.id === Number(r.attachmentId)) ?? null),
      mentions: r.mentions.map(Number),
      mentionAll: r.mentionAll,
      createdAt: new Date(r.createdAt).toISOString(),
      revoked,
      senderAvatarUrl: avatars.get(Number(r.senderId)) ?? null,
      // 引用回复（CH5）：被引用的撤回了写「原消息已撤回」，不再给原文
      reply:
        r.replyToId === null
          ? null
          : {
              id: Number(r.replyToId),
              senderName: r.replySender ?? '',
              preview: r.replyRevoked
                ? IM_REPLY_REVOKED
                : imPreview({ kind: r.replyKind ?? 'text', body: r.replyBody ?? '', revoked: false, senderName: r.replySender ?? '', fileName: r.replyFile }).slice(0, IM_REPLY_PREVIEW_MAX),
            },
    };
  });
}

type ListRow = {
  id: number;
  lastMessageId: string | null;
  kind: 'direct' | 'group';
  name: string | null;
  lastMessageAt: Date;
  memberCount: number;
  peerId: number | null;
  peerName: string | null;
  lmKind: ImMessageKind | null;
  lmBody: string | null;
  lmRevoked: boolean | null;
  lmSender: string | null;
  lmFile: string | null;
  unread: number;
  mentioned: boolean;
  dissolved: boolean;
  pinned: boolean;
  muted: boolean;
};

/** 未读合计（会话列表角标、统一同步接口共用）：免打扰的会话不算（CH3）；清空以前的不算（CH2） */
const unreadTotal = (db: Db, me: number) => db`
  SELECT count(*)::int AS unread FROM oa_im_members m
  JOIN oa_im_messages u ON u.conversation_id = m.conversation_id AND u.id > GREATEST(m.last_read_message_id, m.cleared_message_id)
    AND u.sender_id <> ${me} AND u.kind <> 'system'
  WHERE m.staff_id = ${me} AND m.left_at IS NULL AND NOT m.muted`;

async function listConversations(db: Db, me: number, q: string | undefined): Promise<ImConversationList> {
  const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const rows = await db<ListRow[]>`
    SELECT c.id, c.last_message_id, c.kind, c.name, c.last_message_at, c.dissolved_at IS NOT NULL AS dissolved, m.pinned, m.muted,
           (SELECT count(*) FROM oa_im_members x WHERE x.conversation_id = c.id AND x.left_at IS NULL)::int AS member_count,
           peer.staff_id AS peer_id, ps.display_name AS peer_name,
           lm.kind AS lm_kind, lm.body AS lm_body, lm.revoked_at IS NOT NULL AS lm_revoked, ls.display_name AS lm_sender, la.file_name AS lm_file,
           (SELECT count(*) FROM oa_im_messages u
            WHERE u.conversation_id = c.id AND u.id > GREATEST(m.last_read_message_id, m.cleared_message_id) AND u.sender_id <> ${me} AND u.kind <> 'system')::int AS unread,
           EXISTS (SELECT 1 FROM oa_im_messages u
                   WHERE u.conversation_id = c.id AND u.id > GREATEST(m.last_read_message_id, m.cleared_message_id) AND u.sender_id <> ${me} AND u.revoked_at IS NULL
                     AND (u.mention_all OR ${me}::bigint = ANY(u.mentions))) AS mentioned
    FROM oa_im_members m
    JOIN oa_im_conversations c ON c.id = m.conversation_id
    LEFT JOIN LATERAL (SELECT staff_id FROM oa_im_members WHERE conversation_id = c.id AND staff_id <> ${me} ORDER BY staff_id LIMIT 1) peer ON c.kind = 'direct'
    LEFT JOIN staff ps ON ps.id = peer.staff_id
    LEFT JOIN oa_im_messages lm ON lm.id = c.last_message_id AND lm.id > m.cleared_message_id
      AND NOT EXISTS (SELECT 1 FROM oa_im_message_hides h WHERE h.staff_id = ${me} AND h.message_id = lm.id)
    LEFT JOIN staff ls ON ls.id = lm.sender_id
    LEFT JOIN oa_attachments la ON la.id = lm.attachment_id
    WHERE m.staff_id = ${me} AND m.left_at IS NULL
      -- 删除聊天（CH2）：会话的最新一条还没超过删除时的那一条就不在我的列表里
      AND (m.hidden_message_id IS NULL OR c.last_message_id > m.hidden_message_id)
      ${
        like
          ? db`AND (c.name ILIKE ${like} OR ps.display_name ILIKE ${like}
                    OR EXISTS (SELECT 1 FROM oa_im_members x JOIN staff xs ON xs.id = x.staff_id
                               WHERE x.conversation_id = c.id AND x.left_at IS NULL AND xs.display_name ILIKE ${like})
                    OR EXISTS (SELECT 1 FROM oa_im_messages t
                               WHERE t.conversation_id = c.id AND t.kind = 'text' AND t.revoked_at IS NULL AND t.body ILIKE ${like}))`
          : db``
      }
    ORDER BY m.pinned DESC, c.last_message_at DESC, c.id DESC
    LIMIT 200`;
  const avatars = await avatarUrls(
    db,
    rows.filter((r) => r.peerId !== null).map((r) => Number(r.peerId)),
  );
  const items = rows.map(
    (r): ImConversationItem => ({
      id: Number(r.id),
      kind: r.kind,
      title: r.kind === 'group' ? (r.name ?? '') : (r.peerName ?? ''),
      peerId: r.peerId === null ? null : Number(r.peerId),
      memberCount: r.memberCount,
      preview: r.lmKind ? imPreview({ kind: r.lmKind, body: r.lmBody ?? '', revoked: !!r.lmRevoked, senderName: r.lmSender ?? '', fileName: r.lmFile }) : '',
      lastMessageAt: new Date(r.lastMessageAt).toISOString(),
      lastMessageId: Number(r.lastMessageId ?? 0),
      unread: r.unread,
      mentioned: r.mentioned,
      dissolved: r.dissolved,
      pinned: r.pinned,
      muted: r.muted,
      avatarUrl: r.peerId === null ? null : (avatars.get(Number(r.peerId)) ?? null),
    }),
  );
  // 未读合计按全部会话算（列表只给最近 200 个，不能拿它加，Codex 审查 15f56d2）；免打扰的不算（CH3）
  const [total] = await db<{ unread: number }[]>`${unreadTotal(db, me)}`;
  return { items, unread: total!.unread };
}

export async function detailOf(db: Db, id: number, me: number): Promise<ImConversationDetail> {
  const c = await memberOf(db, id, me);
  if (!c) throw notFound('会话不存在');
  const members = await db<{ staffId: number; name: string; role: ImRole; source: ImMemberSource; lastRead: number; pinned: boolean; muted: boolean }[]>`
    SELECT m.staff_id, s.display_name AS name, m.role, m.source, m.last_read_message_id AS last_read, m.pinned, m.muted
    FROM oa_im_members m JOIN staff s ON s.id = m.staff_id
    WHERE m.conversation_id = ${id} AND m.left_at IS NULL
    ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.joined_at, m.staff_id`;
  const peer = members.find((m) => Number(m.staffId) !== me);
  const avatars = await avatarUrls(
    db,
    members.map((m) => Number(m.staffId)),
  );
  const mine = members.find((m) => Number(m.staffId) === me);
  const [extra] = await db<{ deptKey: string | null; notice: string | null; noticeBy: string | null; noticeAt: Date | null; dissolved: boolean }[]>`
    SELECT c.dept_key, c.notice, ns.display_name AS notice_by, c.notice_at, c.dissolved_at IS NOT NULL AS dissolved
    FROM oa_im_conversations c LEFT JOIN staff ns ON ns.id = c.notice_by WHERE c.id = ${id}`;
  return {
    id,
    kind: c.kind,
    title: c.kind === 'group' ? (c.name ?? '') : (peer?.name ?? ''),
    members: members.map((m) => ({ staffId: Number(m.staffId), name: m.name, role: m.role, source: m.source, avatarUrl: avatars.get(Number(m.staffId)) ?? null })),
    lastReadMessageId: Number(mine?.lastRead ?? 0),
    deptKey: extra!.deptKey,
    notice: extra!.notice ? { text: extra!.notice, byName: extra!.noticeBy ?? '', at: new Date(extra!.noticeAt!).toISOString() } : null,
    dissolved: extra!.dissolved,
    myRole: mine?.role ?? 'member',
    pinned: !!mine?.pinned,
    muted: !!mine?.muted,
  };
}

/** 一位在职员工（单聊对象、群成员） */
export async function onDutyIds(db: Db, ids: readonly number[]): Promise<number[]> {
  if (!ids.length) return [];
  const rows = await db<{ id: number }[]>`SELECT s.id FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id WHERE s.id IN ${db([...ids])} AND ${onDuty(db)}`;
  return rows.map((r) => Number(r.id));
}

const ListQuery = z.object({ q: z.string().trim().max(30).optional() });
const DirectInput = z.object({ staffId: z.number().int().positive() });
const GroupInput = z.object({
  clientKey: z.string().uuid(),
  name: z.string().trim().min(1, '请填写群名').max(IM_GROUP_NAME_MAX, `群名最多 ${IM_GROUP_NAME_MAX} 个字`),
  memberIds: z.array(z.number().int().positive()).max(IM_GROUP_MAX),
});
const SendInput = z.object({
  clientKey: z.string().uuid(),
  kind: z.enum(['text', 'image', 'file']),
  body: z.string().max(IM_TEXT_MAX, `一条消息最多 ${IM_TEXT_MAX} 个字`).default(''),
  attachmentId: z.number().int().positive().nullable().default(null),
  mentions: z.array(z.number().int().positive()).max(IM_GROUP_MAX).default([]),
  mentionAll: z.boolean().default(false),
  /** 引用回复（CH5）：同一会话里的一条 */
  replyTo: z.number().int().positive().nullable().default(null),
});
/** 清空、删除聊天（CH2）：清到页面上已经显示到的这一条（之后到的新消息不清）；同一位置重提结果一样 */
const ClearInput = z.object({ upTo: z.number().int().nonnegative() });
const BeforeQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  /** 查找聊天记录（CH7）：会话里文字含这几个字的，最近的 30 条 */
  q: z.string().trim().min(1).max(30).optional(),
});
const PrefsInput = z.object({ pinned: z.boolean().optional(), muted: z.boolean().optional() }).refine((x) => x.pinned !== undefined || x.muted !== undefined, '要改置顶还是免打扰');
const AfterQuery = z.object({ after: z.coerce.number().int().min(0), since: z.string().datetime({ offset: true }).optional() });
const ReadInput = z.object({ upTo: z.number().int().min(0) });

/** 发一条消息（调用方的事务里，已锁会话行、核对过是成员）；返回编号 */
export async function insertMessage(
  tx: Tx,
  conversationId: number,
  senderId: number,
  m: {
    kind: ImMessageKind;
    body: string;
    attachmentId?: number | null;
    mentions?: number[];
    mentionAll?: boolean;
    clientKey?: string | null;
    hash?: string | null;
    replyTo?: number | null;
  },
): Promise<number> {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO oa_im_messages (conversation_id, sender_id, kind, body, attachment_id, mentions, mention_all, client_key, request_hash, reply_to_id)
    VALUES (${conversationId}, ${senderId}, ${m.kind}, ${m.body}, ${m.attachmentId ?? null}, ${m.mentions ?? []}::bigint[], ${m.mentionAll ?? false},
            ${m.clientKey ?? null}, ${m.hash ?? null}, ${m.replyTo ?? null})
    RETURNING id`;
  const id = Number(row!.id);
  await tx`UPDATE oa_im_conversations SET last_message_id = ${id}, last_message_at = now() WHERE id = ${conversationId}`;
  // 自己发的算自己已读
  await tx`UPDATE oa_im_members SET last_read_message_id = GREATEST(last_read_message_id, ${id}) WHERE conversation_id = ${conversationId} AND staff_id = ${senderId}`;
  return id;
}

async function send(tx: Tx, actor: Actor, conversationId: number, input: z.infer<typeof SendInput>): Promise<{ id: number; replayed: boolean }> {
  const { clientKey, replyTo, ...rest } = input;
  // 不引用的消息照升级前的摘要算（升级前发出、结果待确认的原样重提仍认得，Codex 审查 5a07917）；引用的把被引用那条算进去
  const hash = hashRequest(replyTo === null ? { conversationId, ...rest } : { conversationId, ...rest, replyTo });
  // 会话行锁：同一会话的消息串行（最后一条、编号顺序不乱）
  const [c] = await tx<{ kind: 'direct' | 'group'; name: string | null; dissolved: boolean }[]>`
    SELECT kind, name, dissolved_at IS NOT NULL AS dissolved FROM oa_im_conversations WHERE id = ${conversationId} FOR UPDATE`;
  const [mine] = await tx`SELECT 1 FROM oa_im_members WHERE conversation_id = ${conversationId} AND staff_id = ${actor.id} AND left_at IS NULL`;
  if (!c || !mine) throw notFound('会话不存在或你已经不在这个群里');
  const [seen] = await tx<{ id: number; requestHash: string | null }[]>`
    SELECT id, request_hash FROM oa_im_messages WHERE sender_id = ${actor.id} AND client_key = ${clientKey}`;
  if (seen) {
    if (seen.requestHash !== hash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一条消息，请刷新后重新发送');
    return { id: Number(seen.id), replayed: true };
  }
  // 解散了的群只能看历史（解散以前发出去的那条，原样重提照旧返回，上面已经处理）
  if (c.dissolved) throw unprocessable('GROUP_DISSOLVED', '这个群已经解散，不能再发消息');
  const body = input.kind === 'text' ? input.body.trim() : input.body.trim().slice(0, 200);
  if (input.kind === 'text' && !body) throw unprocessable('MESSAGE_EMPTY', '消息不能是空的');
  if (input.kind !== 'text') {
    if (!input.attachmentId) throw unprocessable('ATTACHMENT_INVALID', '请先选图片或文件');
    const [a] = await tx<{ mime: string }[]>`SELECT mime FROM oa_attachments WHERE id = ${input.attachmentId}`;
    if (input.kind === 'image' && !a?.mime.startsWith('image/')) throw unprocessable('ATTACHMENT_INVALID', '发图片要选一张图片');
  }
  // @：只在群聊里；只认现在的群成员（自己除外）
  let mentions: number[] = [];
  if (c.kind === 'group' && input.mentions.length) {
    const rows = await tx<{ staffId: number }[]>`
      SELECT staff_id FROM oa_im_members WHERE conversation_id = ${conversationId} AND left_at IS NULL AND staff_id IN ${tx([...new Set(input.mentions)])} AND staff_id <> ${actor.id}`;
    mentions = rows.map((r) => Number(r.staffId)).sort((a, b) => a - b);
  }
  const mentionAll = c.kind === 'group' && input.mentionAll;
  // 引用回复（CH5）：只能引用同一会话里的消息（系统提示不能引用）
  if (input.replyTo !== null) {
    const [rm] = await tx<{ conversationId: number; kind: ImMessageKind }[]>`SELECT conversation_id, kind FROM oa_im_messages WHERE id = ${input.replyTo}`;
    if (!rm || Number(rm.conversationId) !== conversationId || rm.kind === 'system') throw unprocessable('REPLY_INVALID', '引用的消息不在这个会话里');
  }
  const id = await insertMessage(tx, conversationId, actor.id, {
    kind: input.kind,
    body,
    attachmentId: input.kind === 'text' ? null : input.attachmentId,
    mentions,
    mentionAll,
    clientKey,
    hash,
    replyTo: input.replyTo,
  });
  if (input.kind !== 'text') await bindAttachments(tx, [input.attachmentId!], actor, { type: REF, id });
  // OA-15 新消息通知：其余还能用即时通讯的成员各一条，同一个会话没读的只留一条（更新时间）；不抄正文（撤回也不留原文）。
  // 一条语句写完（群最多 500 人，不逐人写）
  await tx`
    INSERT INTO oa_notifications (staff_id, kind, title, body, link, ref_type, ref_id)
    SELECT m.staff_id, 'im_message', ${c.kind === 'group' ? `「${c.name ?? ''}」有新消息` : `${actor.displayName}发来新消息`}, '',
           ${`/oa/im/${conversationId}`}, 'oa_im_conversation', ${conversationId}
    FROM oa_im_members m JOIN staff s ON s.id = m.staff_id LEFT JOIN staff_profiles p ON p.staff_id = s.id
    WHERE m.conversation_id = ${conversationId} AND m.left_at IS NULL AND m.staff_id <> ${actor.id} AND NOT m.muted AND ${onDuty(tx)}
    ON CONFLICT (staff_id, kind, ref_type, ref_id) WHERE read_at IS NULL AND ref_type IS NOT NULL
    DO UPDATE SET title = EXCLUDED.title, refreshed_at = now()`;
  // 被 @ 的人：站内通知（强提醒）；只发给现在还能用即时通讯的成员（改成专用账号、离职的不发，Codex 安全审查 93437a4）
  const targets =
    mentionAll || mentions.length
      ? (
          await tx<{ staffId: number }[]>`
            SELECT m.staff_id FROM oa_im_members m JOIN staff s ON s.id = m.staff_id LEFT JOIN staff_profiles p ON p.staff_id = s.id
            WHERE m.conversation_id = ${conversationId} AND m.left_at IS NULL AND m.staff_id <> ${actor.id} AND ${onDuty(tx)}
              ${mentionAll ? tx`` : tx`AND m.staff_id IN ${tx(mentions)}`}`
        ).map((r) => Number(r.staffId))
      : [];
  if (targets.length) {
    await notify(tx, targets, {
      kind: 'im_message',
      title: `${actor.displayName}在「${c.name ?? ''}」里@了${mentionAll ? '所有人' : '你'}`,
      body: input.kind === 'text' ? body.slice(0, 60) : '',
      link: `/oa/im/${conversationId}`,
      // 关联到这一条消息：上报已读时只清读到的位置之前的 @ 通知（Codex 审查 accf8fb）
      ref: { type: 'oa_im_message', id },
    });
  }
  return { id, replayed: false };
}

/** OA-15 已读回执：这个会话现在的其他成员各读到哪一条（页面按它算自己发的每条消息几人已读） */
async function readsOf(db: Db, conversationId: number, me: number): Promise<ImRead[]> {
  const rows = await db<{ staffId: number; lastRead: number }[]>`
    SELECT staff_id, last_read_message_id AS last_read FROM oa_im_members
    WHERE conversation_id = ${conversationId} AND left_at IS NULL AND staff_id <> ${me} ORDER BY staff_id`;
  return rows.map((r) => ({ staffId: Number(r.staffId), lastRead: Number(r.lastRead) }));
}

export function registerOaImRoutes(app: FastifyInstance, { sql }: Deps) {
  const auth = employeeOnly(sql);
  const one = async (id: number) => (await loadMessages(sql, sql`msg.id = ${id}`, sql`msg.id`, 1))[0]!;

  // OA-15 统一的同步接口（短轮询兜底通道）：未读合计与我所在的会话里最新一条消息的编号；页面看到变了再取会话列表
  app.get('/api/oa/im/sync', { preHandler: auth }, async (req): Promise<ImSync> => {
    const me = req.actor.id;
    const [r] = await sql<{ unread: number; lastMessageId: number; revokedAt: Date | null }[]>`
      SELECT (${unreadTotal(sql, me)}) AS unread,
             COALESCE((SELECT max(c.last_message_id) FROM oa_im_members m JOIN oa_im_conversations c ON c.id = m.conversation_id
                       WHERE m.staff_id = ${me} AND m.left_at IS NULL), 0)::bigint AS last_message_id,
             (SELECT max(u.revoked_at) FROM oa_im_members m JOIN oa_im_messages u ON u.conversation_id = m.conversation_id AND u.revoked_at IS NOT NULL
               WHERE m.staff_id = ${me} AND m.left_at IS NULL) AS revoked_at`;
    return { unread: r!.unread, lastMessageId: Number(r!.lastMessageId), revokedAt: r!.revokedAt ? new Date(r!.revokedAt).toISOString() : null };
  });

  app.get('/api/oa/im/conversations', { preHandler: auth }, async (req): Promise<ImConversationList> => {
    const q = parse(ListQuery, req.query ?? {});
    return listConversations(sql, req.actor.id, q.q || undefined);
  });

  // 发起单聊：同两个人只有一个，已经有了就打开原来那个（重复点不要紧）
  app.post('/api/oa/im/direct', { preHandler: auth }, async (req): Promise<{ id: number }> => {
    const { staffId } = parse(DirectInput, req.body);
    const me = req.actor.id;
    if (staffId === me) throw unprocessable('IM_SELF', '不能和自己单聊');
    if (!(await onDutyIds(sql, [staffId])).length) throw notFound('这位同事不存在或已经离职');
    const key = `${Math.min(me, staffId)}:${Math.max(me, staffId)}`;
    const id = await sql.begin(async (tx) => {
      const [made] = await tx<{ id: number }[]>`
        INSERT INTO oa_im_conversations (kind, direct_key, created_by) VALUES ('direct', ${key}, ${me}) ON CONFLICT (direct_key) DO NOTHING RETURNING id`;
      const convId = made ? Number(made.id) : Number((await tx<{ id: number }[]>`SELECT id FROM oa_im_conversations WHERE direct_key = ${key}`)[0]!.id);
      await tx`INSERT INTO oa_im_members (conversation_id, staff_id) VALUES (${convId}, ${me}), (${convId}, ${staffId}) ON CONFLICT DO NOTHING`;
      // 删除过的单聊（CH2）：自己再发起就回到列表（以前的消息照旧不显示）
      await tx`UPDATE oa_im_members SET hidden_message_id = NULL WHERE conversation_id = ${convId} AND staff_id = ${me} AND hidden_message_id IS NOT NULL`;
      return convId;
    });
    return { id };
  });

  // 建群：带操作编号（oa_im_group，结果不确定时查回、原样重提或确认作废）；建群的人是群主
  app.post('/api/oa/im/groups', { preHandler: auth }, async (req, reply): Promise<{ id: number; replayed: boolean }> => {
    const input = parse(GroupInput, req.body);
    const me = req.actor.id;
    const { clientKey, ...rest } = input;
    const hash = hashRequest({ ...rest, memberIds: [...new Set(rest.memberIds)].sort((a, b) => a - b), staffId: me });
    const out = await sql.begin(async (tx): Promise<{ id: number; replayed: boolean }> => {
      await lockOpKey(tx, clientKey);
      const [seen] = await tx<{ opType: string; requestHash: string; refId: number; staffId: number }[]>`
        SELECT op_type, request_hash, ref_id, staff_id FROM idempotency_keys WHERE key = ${clientKey}`;
      if (seen) {
        if (seen.opType !== 'oa_im_group' || seen.requestHash !== hash || Number(seen.staffId) !== me) {
          throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次操作，请刷新页面后重新建群');
        }
        return { id: Number(seen.refId), replayed: true };
      }
      await assertNotFenced(tx, clientKey, 'oa_im_group', erpOpAbandoned);
      // 先拿成员同步锁：读在职名单与写成员之间，别人办不了这几个人的离职（Codex 审查 ae2d4b6）
      await lockMembershipSync(tx);
      await assertActorOnDuty(tx, me);
      await assertGroupQuota(tx, me);
      const wanted = [...new Set(input.memberIds.filter((x) => x !== me))];
      const others = await onDutyIds(tx, wanted);
      if (others.length !== wanted.length) throw unprocessable('MEMBER_INVALID', '有成员不存在或已经离职，请刷新后重选');
      if (others.length + 1 < IM_GROUP_MIN) throw unprocessable('GROUP_TOO_SMALL', `群聊连自己至少 ${IM_GROUP_MIN} 人；两个人请直接单聊`);
      if (others.length + 1 > IM_GROUP_MAX) throw unprocessable('GROUP_TOO_LARGE', `一个群最多 ${IM_GROUP_MAX} 人`);
      const [c] = await tx<{ id: number }[]>`INSERT INTO oa_im_conversations (kind, name, created_by) VALUES ('group', ${input.name}, ${me}) RETURNING id`;
      const convId = Number(c!.id);
      await tx`
        INSERT INTO oa_im_members (conversation_id, staff_id, role)
        SELECT ${convId}, x, CASE WHEN x = ${me} THEN 'owner' ELSE 'member' END FROM unnest(${[me, ...others]}::bigint[]) AS t(x)`;
      await insertMessage(tx, convId, me, { kind: 'system', body: `${req.actor.displayName}创建了群聊「${input.name}」` });
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${clientKey}, 'oa_im_group', ${hash}, ${convId}, ${me})`;
      return { id: convId, replayed: false };
    });
    reply.code(out.replayed ? 200 : 201);
    return out;
  });

  app.get('/api/oa/im/conversations/:id', { preHandler: auth }, async (req): Promise<ImConversationDetail> => detailOf(sql, parse(idParam, req.params).id, req.actor.id));

  // 历史：before 之前的 30 条（不带 before 是最近的 30 条），按编号从小到大
  app.get('/api/oa/im/conversations/:id/messages', { preHandler: auth }, async (req): Promise<ImMessagePage> => {
    const { id } = parse(idParam, req.params);
    const q = parse(BeforeQuery, req.query ?? {});
    if (!(await memberOf(sql, id, req.actor.id))) throw notFound('会话不存在');
    const like = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const rows = await loadMessages(
      sql,
      sql`msg.conversation_id = ${id} AND ${visibleTo(sql, req.actor.id)} ${q.before ? sql`AND msg.id < ${q.before}` : sql``}
          ${like ? sql`AND msg.kind = 'text' AND msg.revoked_at IS NULL AND msg.body ILIKE ${like}` : sql``}`,
      sql`msg.id DESC`,
      IM_PAGE + 1,
    );
    const now = (await sql<{ now: Date }[]>`SELECT now()`)[0]!.now;
    return { messages: rows.slice(0, IM_PAGE).reverse(), hasMore: rows.length > IM_PAGE, syncedAt: new Date(now).toISOString(), reads: await readsOf(sql, id, req.actor.id) };
  });

  // 取新消息（页面每 3 秒一次）：after 之后的，与最近几分钟撤回的
  app.get('/api/oa/im/conversations/:id/poll', { preHandler: auth }, async (req): Promise<ImPollResult> => {
    const { id } = parse(idParam, req.params);
    const { after, since } = parse(AfterQuery, req.query ?? {});
    if (!(await memberOf(sql, id, req.actor.id))) throw notFound('会话不存在');
    const now = (await sql<{ now: Date }[]>`SELECT now()`)[0]!.now;
    const messages = await loadMessages(sql, sql`msg.conversation_id = ${id} AND msg.id > ${after} AND ${visibleTo(sql, req.actor.id)}`, sql`msg.id`, 200);
    // 撤回按「上次同步到什么时候」续传：页面在后台、断网好几分钟回来也补得上（Codex 审查 accf8fb）
    const revoked = await sql<{ id: number }[]>`
      SELECT id FROM oa_im_messages WHERE conversation_id = ${id} AND revoked_at IS NOT NULL AND id <= ${after}
        AND revoked_at > ${since ? sql`${since}::timestamptz - make_interval(secs => ${REVOKED_OVERLAP_SECONDS})` : sql`now() - make_interval(mins => ${REVOKED_WINDOW_MINUTES})`}`;
    return { messages, revoked: revoked.map((r) => Number(r.id)), syncedAt: new Date(now).toISOString(), reads: await readsOf(sql, id, req.actor.id) };
  });

  app.post('/api/oa/im/conversations/:id/messages', { preHandler: auth }, async (req, reply): Promise<ImSent> => {
    const { id } = parse(idParam, req.params);
    const input = parse(SendInput, req.body);
    let out: { id: number; replayed: boolean };
    try {
      out = await sql.begin((tx) => send(tx, req.actor, id, input));
    } catch (error) {
      // 同一个编号同时发到了两个会话（另一个先插进去了）
      if (isUniqueViolation(error, 'oa_im_messages_sender_id_client_key_key')) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一条消息，请刷新后重新发送');
      throw error;
    }
    reply.code(out.replayed ? 200 : 201);
    return { message: await one(out.id), replayed: out.replayed };
  });

  // 撤回：发的人、2 分钟内；已经撤回的照常成功（重复点不要紧）
  app.post('/api/oa/im/messages/:id/revoke', { preHandler: auth }, async (req): Promise<ImMessage> => {
    const { id } = parse(idParam, req.params);
    await sql.begin(async (tx) => {
      const [m] = await tx<{ senderId: number; kind: ImMessageKind; revoked: boolean; late: boolean; conversationId: number }[]>`
        SELECT sender_id, kind, revoked_at IS NOT NULL AS revoked, created_at < now() - make_interval(mins => ${IM_REVOKE_MINUTES}) AS late, conversation_id
        FROM oa_im_messages WHERE id = ${id} FOR UPDATE`;
      if (!m || !(await memberOf(tx, Number(m.conversationId), req.actor.id))) throw notFound('消息不存在');
      if (Number(m.senderId) !== req.actor.id || m.kind === 'system') throw forbidden('只能撤回自己发的消息');
      if (m.revoked) return;
      if (m.late) throw unprocessable('REVOKE_TOO_LATE', `发出超过 ${IM_REVOKE_MINUTES} 分钟的消息不能撤回`);
      await tx`UPDATE oa_im_messages SET revoked_at = now() WHERE id = ${id}`;
      // @ 通知里抄了正文的前几十个字：一并换成撤回提示（已读、未读的都改，Codex 审查 71a6762）
      await tx`
        UPDATE oa_notifications SET body = ${`${req.actor.displayName}撤回了这条消息`}
        WHERE kind = 'im_message' AND ref_type = 'oa_im_message' AND ref_id = ${id}`;
    });
    return one(id);
  });

  // 退出群聊（群主除外：群主要先转让，OA-16）；退出以后看不到这个群，别人看到「某某退出了群聊」。已经退出的照常成功
  app.post('/api/oa/im/conversations/:id/leave', { preHandler: auth }, async (req): Promise<{ ok: true }> => {
    const { id } = parse(idParam, req.params);
    await sql.begin(async (tx) => {
      const [c] = await tx<{ kind: 'direct' | 'group'; dissolved: boolean }[]>`
        SELECT kind, dissolved_at IS NOT NULL AS dissolved FROM oa_im_conversations WHERE id = ${id} FOR UPDATE`;
      const [m] = await tx<{ role: ImRole; source: ImMemberSource; leftAt: Date | null }[]>`
        SELECT role, source, left_at FROM oa_im_members WHERE conversation_id = ${id} AND staff_id = ${req.actor.id}`;
      if (!c || !m) throw notFound('会话不存在');
      if (m.leftAt) return;
      if (c.kind !== 'group') throw unprocessable('IM_LEAVE_DIRECT', '单聊不能退出');
      // 解散了的群谁都能退（只是从会话列表里去掉）；没解散的：群主先转让，部门群里按部门进来的要调岗才出群（OA-16）
      if (!c.dissolved && m.role === 'owner') throw unprocessable('IM_OWNER_LEAVE', '群主不能直接退出：请先把群主转给别人');
      if (!c.dissolved && m.source === 'dept') throw unprocessable('IM_DEPT_MEMBER', '这是部门群，本部门的人不能自己退出；调到别的部门会自动出群');
      await tx`UPDATE oa_im_members SET left_at = now() WHERE conversation_id = ${id} AND staff_id = ${req.actor.id}`;
      await insertMessage(tx, id, req.actor.id, { kind: 'system', body: `${req.actor.displayName}退出了群聊` });
    });
    return { ok: true };
  });

  // 上报读到哪一条（只往前走，不超过这个会话最新的一条）；看过的 @ 通知一并记已读
  app.post('/api/oa/im/conversations/:id/read', { preHandler: auth }, async (req): Promise<{ lastReadMessageId: number }> => {
    const { id } = parse(idParam, req.params);
    const { upTo } = parse(ReadInput, req.body);
    // 先对会话行加共享锁（与发消息的 FOR UPDATE 串行）：在途的发送提交以后再判断「读到底没有」，
    // 不会把它刚刷新的新消息通知当成已读清掉（Codex 审查 38e6250）
    const m = await sql.begin(async (tx) => {
      await tx`SELECT 1 FROM oa_im_conversations WHERE id = ${id} FOR SHARE`;
      const [m] = await tx<{ lastRead: number }[]>`
        UPDATE oa_im_members SET last_read_message_id = GREATEST(last_read_message_id,
                 LEAST(${upTo}, COALESCE((SELECT max(id) FROM oa_im_messages WHERE conversation_id = ${id}), 0)))
        WHERE conversation_id = ${id} AND staff_id = ${req.actor.id} AND left_at IS NULL
        RETURNING last_read_message_id AS last_read`;
      if (!m) throw notFound('会话不存在');
      // 只清读到的位置之前的 @ 通知：那之后刚到、还没看到的照旧提醒（Codex 审查 accf8fb）
      await tx`
        UPDATE oa_notifications n SET read_at = now()
        FROM oa_im_messages msg
        WHERE n.staff_id = ${req.actor.id} AND n.kind = 'im_message' AND n.ref_type = 'oa_im_message' AND n.read_at IS NULL
          AND msg.id = n.ref_id AND msg.conversation_id = ${id} AND msg.id <= ${Number(m.lastRead)}`;
      // 新消息通知：读到了这个会话里别人发的最新一条才记已读（之后又来的照旧提醒）
      await tx`
        UPDATE oa_notifications SET read_at = now()
        WHERE staff_id = ${req.actor.id} AND kind = 'im_message' AND ref_type = 'oa_im_conversation' AND ref_id = ${id} AND read_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM oa_im_messages u WHERE u.conversation_id = ${id} AND u.id > ${Number(m.lastRead)}
                            AND u.sender_id <> ${req.actor.id} AND u.kind <> 'system')`;
      return m;
    });
    return { lastReadMessageId: Number(m.lastRead) };
  });

  /**
   * 删除聊天、清空聊天记录（CH2，只对自己）：以前的消息对我不再显示（清空、删除到会话现在的最新一条），一并算已读、清掉这个会话给我的提醒。
   * 删除聊天还把会话从我的列表里拿掉，之后有新消息重新出现；群聊删了照旧是成员。先对会话行加共享锁（与发消息串行，Codex 审查 38e6250 同一个道理）
   */
  // 清到哪一条由页面给（页面上已经显示到的最后一条），不拿服务端现在的最新一条：结果不确定原样重提时，期间来的新消息不会被一起清掉、标成已读
  // （Codex 审查 5a07917）。位置只往后挪（GREATEST），同一位置重提、旧位置晚到都不改变结果
  const clearFor = async (id: number, me: number, hide: boolean, asked: number) =>
    sql.begin(async (tx) => {
      const [c] = await tx<{ last: number | null }[]>`SELECT last_message_id AS last FROM oa_im_conversations WHERE id = ${id} FOR SHARE`;
      const upTo = Math.min(asked, Number(c?.last ?? 0));
      const [m] = await tx`
        UPDATE oa_im_members SET cleared_message_id = GREATEST(cleared_message_id, ${upTo}),
               last_read_message_id = GREATEST(last_read_message_id, ${upTo})
               ${hide ? tx`, hidden_message_id = GREATEST(COALESCE(hidden_message_id, 0), ${upTo})` : tx``}
        WHERE conversation_id = ${id} AND staff_id = ${me} AND left_at IS NULL RETURNING 1`;
      if (!c || !m) throw notFound('会话不存在');
      await tx`
        UPDATE oa_notifications n SET read_at = now()
        WHERE n.staff_id = ${me} AND n.kind = 'im_message' AND n.read_at IS NULL
          AND ((n.ref_type = 'oa_im_conversation' AND n.ref_id = ${id})
               OR (n.ref_type = 'oa_im_message' AND n.ref_id IN (SELECT msg.id FROM oa_im_messages msg WHERE msg.conversation_id = ${id} AND msg.id <= ${upTo})))`;
      return { ok: true as const };
    });
  app.post('/api/oa/im/conversations/:id/hide', { preHandler: auth }, async (req) => clearFor(parse(idParam, req.params).id, req.actor.id, true, parse(ClearInput, req.body).upTo));
  app.post('/api/oa/im/conversations/:id/clear', { preHandler: auth }, async (req) => clearFor(parse(idParam, req.params).id, req.actor.id, false, parse(ClearInput, req.body).upTo));

  // 置顶、免打扰（CH3，只对自己）：给哪个改哪个
  app.put('/api/oa/im/conversations/:id/prefs', { preHandler: auth }, async (req): Promise<ImPrefs> => {
    const { id } = parse(idParam, req.params);
    const p = parse(PrefsInput, req.body);
    const [m] = await sql<ImPrefs[]>`
      UPDATE oa_im_members SET pinned = COALESCE(${p.pinned ?? null}::boolean, pinned), muted = COALESCE(${p.muted ?? null}::boolean, muted)
      WHERE conversation_id = ${id} AND staff_id = ${req.actor.id} AND left_at IS NULL RETURNING pinned, muted`;
    if (!m) throw notFound('会话不存在');
    return { pinned: m.pinned, muted: m.muted };
  });

  // 删除一条消息（CH4，只删自己看到的，别人不受影响）；已经删过的照常成功
  app.post('/api/oa/im/messages/:id/hide', { preHandler: auth }, async (req): Promise<{ ok: true }> => {
    const { id } = parse(idParam, req.params);
    const [m] = await sql<{ conversationId: number }[]>`SELECT conversation_id FROM oa_im_messages WHERE id = ${id}`;
    if (!m || !(await memberOf(sql, Number(m.conversationId), req.actor.id))) throw notFound('消息不存在');
    await sql`INSERT INTO oa_im_message_hides (staff_id, message_id) VALUES (${req.actor.id}, ${id}) ON CONFLICT DO NOTHING`;
    return { ok: true };
  });
}
