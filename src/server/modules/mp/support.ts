// 小程序在线客服与客服部坐席工作台（方案 B 全自研闭环，小程序线）：
//   · 顾客端（/api/mp/support/*，未绑定游客与已绑定会员均可访问）：
//     获取未读摘要、进入/初始化会话、发消息（智能初诊自动答复 / 人工中直推坐席）、消息轻反馈、转人工（按门店时区校验人工时段）、
//     取消排队、结束会话、服务评价（低分勾选主管回访自动建工单）、提交/查看留言工单、拉取本人可发送的账单卡片；
//   · 客服部坐席端（/api/admin/mp/support/*，权限 mp.support）：
//     工作台会话队列（排队待接入 / 我接待中 / 全部）、会话详情与会员 360° 档案（余额/等级/可用券/近期流水）、
//     接入会话（行锁防抢单）、回复文本或业务卡片、转交同事、结束会话、处理留言/回访工单、配置客服规则。
//
// 锁约定：
//   · 按微信用户：pg_advisory_xact_lock(hashtext('mp_support:' || openid))，防止并发重复建会话或转人工竞态；
//   · 按会话行：SELECT ... FROM mp_support_sessions WHERE id = $1 FOR UPDATE，防止两名客服同时接入同一会话。

import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { businessDateOf, minuteOfDay } from '@shared/business-date';
import { DEDUCTION_RULE_LABELS, ENTRY_TYPE_LABELS } from '@shared/labels';
import {
  DEFAULT_MP_SUPPORT_RULES,
  MP_SUPPORT_RULES_KEY,
  MP_SUPPORT_TOPIC_LABELS,
  type MpLedgerRow,
  type MpSupportAdminData,
  type MpSupportAdminSessionDetail,
  type MpSupportAdminSessionRow,
  type MpSupportAdminTicketRow,
  type MpSupportAgentOption,
  type MpSupportCard,
  type MpSupportContextCardOption,
  type MpSupportFeedback,
  type MpSupportMemberSummary,
  type MpSupportMessage,
  type MpSupportMode,
  type MpSupportRules,
  type MpSupportSessionView,
  type MpSupportTicket,
  type MpSupportTicketSource,
  type MpSupportTicketStatus,
  type MpSupportTopic,
  type MpSupportUnread,
} from '@shared/mp';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { saveRuleSetting } from '../../lib/rule-settings';
import { setTxTimeouts } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { memberCoupons } from '../coupons';
import { listLedger } from '../ledger';
import { memberGradeInfo } from '../membership';
import { loadSettings } from '../settings';
import { activeBinding } from './member';
import { mpToday } from './public';
import { loadSupportRules } from './rules';

// ───────────────────────── 时间与工具 ─────────────────────────

const SUPPORT_HHMM = /^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;
const TRANSFER_INTENT_RE = /转人工|人工客服|人工|真人|找人|找经理|找主管|人工坐席/;
const REFUND_INTENT_RE = /退款|退卡|差评|投诉|多扣|扣错|投诉建议|举报/;

function parseMinutes(hhmm: string): number {
  if (hhmm === '24:00') return 1440;
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

/** 按门店时区判断此刻是否在客服部人工在线时段内 */
export function isHumanOnlineAt(rules: Pick<MpSupportRules, 'humanStart' | 'humanEnd'>, timeZone: string, at = new Date()): boolean {
  const start = parseMinutes(SUPPORT_HHMM.test(rules.humanStart) ? rules.humanStart : '10:00');
  const end = parseMinutes(SUPPORT_HHMM.test(rules.humanEnd) ? rules.humanEnd : '24:00');
  if (start === end) return true;
  const min = minuteOfDay(at, timeZone);
  if (start < end) return min >= start && min < end;
  return min >= start || min < end;
}

export function formatHumanHours(rules: Pick<MpSupportRules, 'humanStart' | 'humanEnd'>): string {
  return `${rules.humanStart}–${rules.humanEnd}`;
}

function maskPhone(phone: string | null | undefined): string {
  const s = (phone ?? '').trim();
  if (/^\d{11}$/.test(s)) return `${s.slice(0, 3)}****${s.slice(7)}`;
  return s;
}

function maskOpenid(openid: string): string {
  if (openid.length <= 8) return openid;
  return `${openid.slice(0, 4)}…${openid.slice(-4)}`;
}

function previewText(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 60 ? `${clean.slice(0, 60)}…` : clean;
}

function formatYuanCents(cents: number): string {
  const v = cents / 100;
  return `¥${v.toLocaleString('zh-CN', { minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** 规范化卡片 JSON（忽略 undefined 并按键名排序），避免 PostgreSQL jsonb 键重排导致幂等误判 */
function canonicalCard(card: MpSupportCard | null | undefined): string {
  if (!card) return '';
  const entries = Object.entries(card)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(Object.fromEntries(entries));
}

const lockSupportOpenid = (tx: Tx, openid: string) => tx`SELECT pg_advisory_xact_lock(hashtext(${`mp_support:${openid}`}))`;

interface SessionRow {
  id: number;
  openid: string;
  bindingId: number | null;
  memberId: number | null;
  mode: MpSupportMode;
  topic: MpSupportTopic;
  syncProfile: boolean;
  assignedStaffId: number | null;
  queuedAt: string | null;
  claimedAt: string | null;
  closedAt: string | null;
  memberUnreadCount: number;
  staffUnreadCount: number;
  lastMessageAt: string;
  lastMessagePreview: string;
  ratingScore: number | null;
  ratingTags: string[] | null;
  ratingCallback: boolean;
  ratedAt: string | null;
  createdAt: string;
}

interface MessageRow {
  id: number;
  sessionId: number;
  senderRole: MpSupportMessage['senderRole'];
  senderName: string;
  content: string;
  card: MpSupportCard | null;
  feedback: MpSupportFeedback | null;
  createdAt: string;
}

function toMessage(r: MessageRow): MpSupportMessage {
  return {
    id: Number(r.id),
    sessionId: Number(r.sessionId),
    senderRole: r.senderRole,
    senderName: r.senderName,
    content: r.content,
    card: r.card ?? null,
    feedback: r.feedback ?? null,
    createdAt: r.createdAt,
  };
}

async function homeStoreBrief(db: Db): Promise<{ name: string; hours: string; address: string; phone: string }> {
  const [s] = await db<{ name: string; hours: string; address: string; phone: string }[]>`
    SELECT name, hours, address, phone FROM mp_stores WHERE visible ORDER BY is_home DESC, sort_order, id LIMIT 1`;
  return s ?? { name: '池里宝安店', hours: '24 小时全天营业', address: '', phone: '' };
}

async function loadMemberSummary(deps: Deps, memberId: number): Promise<MpSupportMemberSummary | null> {
  const [m] = await deps.sql<{ id: number; memberNo: string; name: string; phone: string | null; principalBalance: number; bonusBalance: number }[]>`
    SELECT id, member_no, name, phone, principal_balance, bonus_balance FROM members WHERE id = ${memberId}`;
  if (!m) return null;
  const today = await mpToday(deps.sql, deps.config.timezone);
  const [grade, coupons] = await Promise.all([memberGradeInfo(deps.sql, memberId, today), memberCoupons(deps.sql, memberId, today)]);
  return {
    memberId: Number(m.id),
    memberNo: m.memberNo,
    name: m.name,
    phoneMasked: maskPhone(m.phone),
    gradeLabel: grade.label,
    grade: grade.state.grade,
    principalBalance: m.principalBalance,
    bonusBalance: m.bonusBalance,
    availableCoupons: coupons.counts.available ?? 0,
  };
}

async function staffDisplay(db: Db, staffId: number | null): Promise<{ name: string; code: string } | null> {
  if (!staffId) return null;
  const [s] = await db<{ id: number; displayName: string; username: string }[]>`SELECT id, display_name, username FROM staff WHERE id = ${staffId}`;
  if (!s) return null;
  return { name: s.displayName, code: `CS-${String(s.id).padStart(2, '0')}` };
}

async function queuePositionOf(db: Db, session: SessionRow): Promise<number> {
  if (session.mode !== 'queued') return 0;
  const [r] = await db<{ pos: number }[]>`
    SELECT count(*)::int AS pos FROM mp_support_sessions
    WHERE mode = 'queued' AND (queued_at < ${session.queuedAt ?? session.createdAt} OR (queued_at = ${session.queuedAt ?? session.createdAt} AND id <= ${session.id}))`;
  return Math.max(1, r?.pos ?? 1);
}

/** 找当前未关闭会话，若无则创建一条智能接待会话（同一微信并发安全） */
async function ensureOpenSession(tx: Tx, openid: string): Promise<SessionRow> {
  const binding = await activeBinding(tx, openid);
  const [existing] = await tx<SessionRow[]>`
    SELECT id, openid, binding_id, member_id, mode, topic, sync_profile, assigned_staff_id,
           queued_at, claimed_at, closed_at, member_unread_count, staff_unread_count,
           last_message_at, last_message_preview, rating_score, rating_tags, rating_callback, rated_at, created_at
    FROM mp_support_sessions WHERE openid = ${openid} AND mode <> 'closed' FOR UPDATE`;
  if (existing) {
    if (binding && (existing.bindingId !== binding.id || existing.memberId !== binding.memberId)) {
      await tx`UPDATE mp_support_sessions SET binding_id = ${binding.id}, member_id = ${binding.memberId}, updated_at = now() WHERE id = ${existing.id}`;
      return { ...existing, bindingId: binding.id, memberId: binding.memberId };
    }
    return existing;
  }
  const [created] = await tx<SessionRow[]>`
    INSERT INTO mp_support_sessions (openid, binding_id, member_id, mode)
    VALUES (${openid}, ${binding?.id ?? null}, ${binding?.memberId ?? null}, 'bot')
    RETURNING id, openid, binding_id, member_id, mode, topic, sync_profile, assigned_staff_id,
              queued_at, claimed_at, closed_at, member_unread_count, staff_unread_count,
              last_message_at, last_message_preview, rating_score, rating_tags, rating_callback, rated_at, created_at`;
  return created!;
}

/** 读用于前端展示的会话（优先未关闭；若刚结束且未评价则展示最近那一条，便于提交评价） */
async function latestDisplaySession(tx: Tx, openid: string): Promise<SessionRow> {
  const [open] = await tx<SessionRow[]>`
    SELECT id, openid, binding_id, member_id, mode, topic, sync_profile, assigned_staff_id,
           queued_at, claimed_at, closed_at, member_unread_count, staff_unread_count,
           last_message_at, last_message_preview, rating_score, rating_tags, rating_callback, rated_at, created_at
    FROM mp_support_sessions WHERE openid = ${openid} AND mode <> 'closed' FOR UPDATE`;
  if (open) {
    const binding = await activeBinding(tx, openid);
    if (binding && (open.bindingId !== binding.id || open.memberId !== binding.memberId)) {
      await tx`UPDATE mp_support_sessions SET binding_id = ${binding.id}, member_id = ${binding.memberId}, updated_at = now() WHERE id = ${open.id}`;
      return { ...open, bindingId: binding.id, memberId: binding.memberId };
    }
    return open;
  }
  const [recentClosed] = await tx<SessionRow[]>`
    SELECT id, openid, binding_id, member_id, mode, topic, sync_profile, assigned_staff_id,
           queued_at, claimed_at, closed_at, member_unread_count, staff_unread_count,
           last_message_at, last_message_preview, rating_score, rating_tags, rating_callback, rated_at, created_at
    FROM mp_support_sessions
    WHERE openid = ${openid} AND mode = 'closed' AND rated_at IS NULL AND assigned_staff_id IS NOT NULL
      AND closed_at > now() - interval '24 hours'
    ORDER BY id DESC LIMIT 1`;
  if (recentClosed) return recentClosed;
  return ensureOpenSession(tx, openid);
}

// ───────────────────────── 智能客服知识库匹配 ─────────────────────────

export function matchSupportBotReply(opts: {
  text: string;
  faqId?: string;
  rules: MpSupportRules;
  humanOnline: boolean;
  store: { name: string; hours: string; address: string; phone: string };
  member: MpSupportMemberSummary | null;
}): { text: string; card: MpSupportCard | null } {
  const trimmed = opts.text.trim();
  const hoursText = formatHumanHours(opts.rules);

  if (!opts.faqId && TRANSFER_INTENT_RE.test(trimmed)) {
    return opts.humanOnline
      ? {
          text: `好的，马上为您安排池里客服部人工专员接待（在线时段 ${hoursText}）。点击下方按钮即可快速转接：`,
          card: {
            kind: 'transfer',
            kicker: '人工服务通道',
            title: '转接池里客服部人工专员',
            desc: '支持同步会员档案与历史对话，无需重复说明',
            primaryLabel: '立即转人工',
            primaryAction: 'transfer',
            secondaryLabel: '提交留言回电',
            secondaryAction: 'leave_msg',
          },
        }
      : {
          text: opts.rules.offlineHint,
          card: {
            kind: 'leave_msg',
            kicker: '非人工时段保障',
            title: '提交留言，客服部上班优先回电',
            desc: `人工服务时段：${hoursText}`,
            primaryLabel: '填写留言单',
            primaryAction: 'leave_msg',
            secondaryLabel: '拨打门店电话',
            secondaryAction: 'call_store',
          },
        };
  }

  const faq =
    (opts.faqId ? opts.rules.faqs.find((f) => f.id === opts.faqId) : null) ??
    opts.rules.faqs.find((f) => f.keywords.some((k) => k && trimmed.includes(k)));

  if (faq) {
    if (faq.id === 'refund' || REFUND_INTENT_RE.test(trimmed)) {
      return {
        text: faq.answer,
        card: {
          kind: 'transfer',
          kicker: '优先转接 · 客服部',
          title: opts.humanOnline ? '一键接入人工专员核实处理' : '提交留言由客服部优先回电',
          desc: '可携带最近消费账单，客服专员一对一跟进闭环',
          primaryLabel: opts.humanOnline ? '立即转人工' : '提交留言单',
          primaryAction: opts.humanOnline ? 'transfer' : 'leave_msg',
          secondaryLabel: '发送账单核对',
          secondaryAction: 'send_bill',
        },
      };
    }
    if (faq.id === 'store') {
      const lines = [
        `${opts.store.name}服务信息：`,
        `· 营业时间：${opts.store.hours || '24 小时全天营业'}（客服人工在线 ${hoursText}）`,
        opts.store.address ? `· 门店地址：${opts.store.address}` : '· 门店停车：支持地下停车场，离店前凭手牌/会员码在前厅办理抵扣',
        opts.store.phone ? `· 门店专线：${opts.store.phone}` : '',
      ].filter(Boolean);
      return {
        text: lines.join('\n'),
        card: {
          kind: 'guide',
          kicker: '门店礼宾指引',
          title: opts.store.name,
          desc: opts.store.address || '如需路线、停车或专车接待协助，可随时转人工',
          primaryLabel: opts.store.phone ? '拨打门店电话' : '转人工协助',
          primaryAction: opts.store.phone ? 'call_store' : 'transfer',
          secondaryLabel: '转人工协助',
          secondaryAction: 'transfer',
        },
      };
    }
    if (faq.id === 'balance' && opts.member) {
      const total = opts.member.principalBalance + opts.member.bonusBalance;
      return {
        text: faq.answer,
        card: {
          kind: 'guide',
          kicker: '当前会员账务',
          title: `可用余额 ${formatYuanCents(total)}`,
          desc: `本金 ${formatYuanCents(opts.member.principalBalance)} · 赠金 ${formatYuanCents(opts.member.bonusBalance)}（${opts.member.gradeLabel}）`,
          primaryLabel: '发账单核对',
          primaryAction: 'send_bill',
          secondaryLabel: '转人工核查',
          secondaryAction: 'transfer',
        },
      };
    }
    if (faq.id === 'ticket') {
      return {
        text: faq.answer,
        card: {
          kind: 'guide',
          kicker: '价目与权益直达',
          title: '查看门店最新公示价目',
          desc: '含 12H / 24H 浴票、SPA 疗愈与晚餐自助公示价',
          primaryLabel: '看门店价目',
          primaryAction: 'open_prices',
          secondaryLabel: '转人工咨询',
          secondaryAction: 'transfer',
        },
      };
    }
    if (faq.id === 'gift') {
      return {
        text: faq.answer,
        card: {
          kind: 'gift',
          kicker: '礼遇与赠券',
          title: opts.member ? `可用赠券 ${opts.member.availableCoupons} 张` : '查看待领取礼遇与核销码',
          desc: '到店向前厅礼宾台出示核销码即可核销领取',
          primaryLabel: '待领取礼遇',
          primaryAction: 'open_gifts',
          secondaryLabel: '转人工咨询',
          secondaryAction: 'transfer',
        },
      };
    }
    return { text: faq.answer, card: null };
  }

  return {
    text: `关于「${trimmed.slice(0, 20)}${trimmed.length > 20 ? '…' : ''}」，我暂未匹配到标准条款。为了给您最准确的答复，建议直接转接池里客服部人工专员为您核实处理。`,
    card: opts.humanOnline
      ? {
          kind: 'transfer',
          kicker: '人工服务通道',
          title: '一键转接客服部人工专员',
          desc: '您的对话记录将完整同步给专员，无需重复描述',
          primaryLabel: '立即转人工',
          primaryAction: 'transfer',
          secondaryLabel: '提交留言单',
          secondaryAction: 'leave_msg',
        }
      : {
          kind: 'leave_msg',
          kicker: '非人工时段保障',
          title: '提交留言给客服部',
          desc: `人工服务时段 ${hoursText}，上班后优先回电`,
          primaryLabel: '填写留言单',
          primaryAction: 'leave_msg',
          secondaryLabel: '拨打门店电话',
          secondaryAction: 'call_store',
        },
  };
}

// ───────────────────────── 顾客端接口（/api/mp/support/*） ─────────────────────────

/** 「我的」页轻量未读摘要 */
export async function getSupportUnread(deps: Deps, openid: string): Promise<MpSupportUnread> {
  const rules = await loadSupportRules(deps.sql);
  const humanOnline = isHumanOnlineAt(rules, deps.config.timezone);
  const humanHours = formatHumanHours(rules);
  if (!rules.enabled) {
    return { open: false, unreadCount: 0, mode: 'bot', agentName: null, lastReplyPreview: '', humanOnline, humanHours };
  }
  const [row] = await deps.sql<{ mode: MpSupportMode; memberUnreadCount: number; lastMessagePreview: string; assignedStaffId: number | null }[]>`
    SELECT mode, member_unread_count, last_message_preview, assigned_staff_id
    FROM mp_support_sessions WHERE openid = ${openid} AND mode <> 'closed' LIMIT 1`;
  if (!row) {
    return { open: true, unreadCount: 0, mode: 'bot', agentName: null, lastReplyPreview: '', humanOnline, humanHours };
  }
  const agent = await staffDisplay(deps.sql, row.assignedStaffId);
  return {
    open: true,
    unreadCount: row.memberUnreadCount,
    mode: row.mode,
    agentName: agent?.name ?? null,
    lastReplyPreview: row.lastMessagePreview,
    humanOnline,
    humanHours,
  };
}

async function buildSupportSessionView(
  deps: Deps,
  openid: string,
  rules: MpSupportRules,
  store: { name: string; hours: string; address: string; phone: string },
  session: SessionRow,
): Promise<MpSupportSessionView> {
  const humanOnline = isHumanOnlineAt(rules, deps.config.timezone);
  const humanHours = formatHumanHours(rules);
  const [messages, queuePosition, agent, binding, ticketCount] = await Promise.all([
    deps.sql<MessageRow[]>`
      SELECT id, session_id, sender_role, sender_name, content, card, feedback, created_at
      FROM mp_support_messages WHERE session_id = ${session.id} ORDER BY id ASC LIMIT 120`,
    queuePositionOf(deps.sql, session),
    staffDisplay(deps.sql, session.assignedStaffId),
    activeBinding(deps.sql, openid),
    deps.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM mp_support_tickets WHERE openid = ${openid} AND status <> 'resolved'`,
  ]);
  // 解绑后历史会话仍留存绑定关联供客服部追溯，但顾客端仅在当前绑定仍有效且匹配时返回会员摘要
  const member = binding && session.memberId === binding.memberId ? await loadMemberSummary(deps, binding.memberId) : null;

  return {
    open: rules.enabled,
    notice: rules.enabled ? '' : '在线客服暂未开放，如需协助请拨打门店电话或前往前厅礼宾台。',
    humanOnline,
    humanHours,
    welcomeText: rules.welcomeText,
    offlineHint: rules.offlineHint,
    storePhone: store.phone,
    faqs: rules.faqs.map((f) => ({ id: f.id, question: f.question })),
    session: {
      id: Number(session.id),
      mode: session.mode,
      topic: session.topic,
      syncProfile: session.syncProfile,
      queuePosition,
      agentName: agent?.name ?? null,
      agentCode: agent?.code ?? null,
      rated: session.ratedAt !== null,
      ratingScore: session.ratingScore,
      ratingCallback: session.ratingCallback,
      closedAt: session.closedAt,
    },
    member,
    messages: messages.map(toMessage),
    openTicketsCount: ticketCount[0]?.n ?? 0,
  };
}

/** 打开客服咨询页 / 轮询拉取最新消息（自动清零顾客端未读数） */
export async function getSupportSession(deps: Deps, openid: string): Promise<MpSupportSessionView> {
  const [rules, store] = await Promise.all([loadSupportRules(deps.sql), homeStoreBrief(deps.sql)]);
  const humanOnline = isHumanOnlineAt(rules, deps.config.timezone);
  const humanHours = formatHumanHours(rules);
  if (!rules.enabled) {
    return {
      open: false,
      notice: '在线客服暂未开放，如需协助请拨打门店电话或前往前厅礼宾台。',
      humanOnline,
      humanHours,
      welcomeText: rules.welcomeText,
      offlineHint: rules.offlineHint,
      storePhone: store.phone,
      faqs: [],
      session: { id: 0, mode: 'closed', topic: 'other', syncProfile: true, queuePosition: 0, agentName: null, agentCode: null, rated: false, ratingScore: null, ratingCallback: false, closedAt: null },
      member: null,
      messages: [],
      openTicketsCount: 0,
    };
  }

  const session = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockSupportOpenid(tx, openid);
    const s = await latestDisplaySession(tx, openid);
    if (s.memberUnreadCount > 0) {
      await tx`UPDATE mp_support_sessions SET member_unread_count = 0, updated_at = now() WHERE id = ${s.id}`;
    }
    return s;
  });

  return buildSupportSessionView(deps, openid, rules, store, session);
}

const CardInput = z
  .object({
    kind: z.enum(['guide', 'transfer', 'leave_msg', 'bill', 'gift', 'booking', 'callback', 'context']),
    kicker: z.string().trim().max(40),
    title: z.string().trim().max(80),
    desc: z.string().trim().max(200),
    primaryLabel: z.string().trim().max(30).optional(),
    primaryAction: z.enum(['transfer', 'leave_msg', 'open_prices', 'open_gifts', 'open_coupons', 'open_records', 'call_store', 'send_bill', 'none']).optional(),
    secondaryLabel: z.string().trim().max(30).optional(),
    secondaryAction: z.enum(['transfer', 'leave_msg', 'open_prices', 'open_gifts', 'open_coupons', 'open_records', 'call_store', 'send_bill', 'none']).optional(),
  })
  .nullable()
  .optional();

const MemberSendInput = z.object({
  clientKey: z.uuid('消息编号不正确'),
  content: z.string().trim().min(1, '请输入咨询内容').max(600, '单条消息最多 600 字'),
  faqId: z.string().trim().max(32).optional(),
  card: CardInput,
});

export async function sendMemberSupportMessage(deps: Deps, openid: string, raw: unknown): Promise<{ session: MpSupportSessionView; replayed: boolean }> {
  const input = parse(MemberSendInput, raw);
  const [rules, store] = await Promise.all([loadSupportRules(deps.sql), homeStoreBrief(deps.sql)]);
  if (!rules.enabled) throw new AppError(403, 'SUPPORT_DISABLED', '在线客服暂未开放');
  const humanOnline = isHumanOnlineAt(rules, deps.config.timezone);

  // 先在事务外预读可能用到的会员摘要，避免事务内长查询
  const binding = await activeBinding(deps.sql, openid);
  const memberSummary = binding ? await loadMemberSummary(deps, binding.memberId) : null;

  let replayed = false;
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockSupportOpenid(tx, openid);
      const [existing] = await tx<
        { id: number; openid: string; senderRole: MpSupportMessage['senderRole']; content: string; card: MpSupportCard | null }[]
      >`
        SELECT m.id, s.openid, m.sender_role, m.content, m.card
        FROM mp_support_messages m
        JOIN mp_support_sessions s ON s.id = m.session_id
        WHERE m.client_key = ${input.clientKey}`;
      if (existing) {
        // 同一个编号重提：只认同一个微信发出的、角色和内容完全一致的消息，防止跨用户撞号静默吞请求
        const same =
          existing.openid === openid &&
          existing.senderRole === 'member' &&
          existing.content === input.content &&
          canonicalCard(existing.card) === canonicalCard(input.card);
        if (!same) throw conflict('CLIENT_KEY_REUSED', '这条消息的编号已经用过，请重新发送');
        replayed = true;
        return;
      }
      const session = await ensureOpenSession(tx, openid);
      const senderName = memberSummary ? memberSummary.name : '小程序访客';
      const cardJson = input.card ? tx.json(input.card as never) : null;
      await tx`
        INSERT INTO mp_support_messages (session_id, client_key, sender_role, sender_name, content, card)
        VALUES (${session.id}, ${input.clientKey}, 'member', ${senderName}, ${input.content}, ${cardJson})`;

      if (session.mode === 'bot') {
        const bot = matchSupportBotReply({
          text: input.content,
          faqId: input.faqId,
          rules,
          humanOnline,
          store,
          member: memberSummary,
        });
        const botCard = bot.card ? tx.json(bot.card as never) : null;
        await tx`
          INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content, card)
          VALUES (${session.id}, 'bot', '池里官方客服', ${bot.text}, ${botCard})`;
        await tx`
          UPDATE mp_support_sessions
          SET last_message_at = now(), last_message_preview = ${previewText(bot.text)}, updated_at = now()
          WHERE id = ${session.id}`;
      } else {
        await tx`
          UPDATE mp_support_sessions
          SET staff_unread_count = staff_unread_count + 1,
              last_message_at = now(),
              last_message_preview = ${previewText(input.content)},
              updated_at = now()
          WHERE id = ${session.id}`;
      }
    });
  } catch (error) {
    if (isUniqueViolation(error, 'mp_support_messages_client_key_key')) {
      throw conflict('CLIENT_KEY_REUSED', '这条消息的编号已经用过，请重新发送');
    }
    throw error;
  }

  return { session: await getSupportSession(deps, openid), replayed };
}

const FeedbackInput = z.object({ feedback: z.enum(['helpful', 'unhelpful']) });

export async function feedbackSupportMessage(deps: Deps, openid: string, messageId: number, raw: unknown): Promise<{ ok: true }> {
  const { feedback } = parse(FeedbackInput, raw);
  const [msg] = await deps.sql<{ id: number; senderRole: string; openid: string }[]>`
    SELECT m.id, m.sender_role, s.openid
    FROM mp_support_messages m JOIN mp_support_sessions s ON s.id = m.session_id
    WHERE m.id = ${messageId}`;
  if (!msg || msg.openid !== openid) throw notFound('消息不存在');
  if (msg.senderRole !== 'bot') throw badRequest('仅支持评价智能客服回复');
  await deps.sql`UPDATE mp_support_messages SET feedback = ${feedback} WHERE id = ${messageId}`;
  return { ok: true };
}

const TransferInput = z.object({
  topic: z.enum(['bill', 'booking', 'perk', 'feedback', 'other']).default('other'),
  syncProfile: z.boolean().default(true),
});

export async function requestHumanSupport(deps: Deps, openid: string, raw: unknown): Promise<{ offHours: boolean; session: MpSupportSessionView }> {
  const input = parse(TransferInput, raw);
  const rules = await loadSupportRules(deps.sql);
  if (!rules.enabled) throw new AppError(403, 'SUPPORT_DISABLED', '在线客服暂未开放');
  const humanOnline = isHumanOnlineAt(rules, deps.config.timezone);
  const binding = await activeBinding(deps.sql, openid);
  const memberSummary = binding && input.syncProfile ? await loadMemberSummary(deps, binding.memberId) : null;

  if (!humanOnline) {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockSupportOpenid(tx, openid);
      const session = await ensureOpenSession(tx, openid);
      const card: MpSupportCard = {
        kind: 'leave_msg',
        kicker: '非人工时段 · 客服部',
        title: `提交留言，客服部上班优先回电`,
        desc: `人工服务时段：${formatHumanHours(rules)}`,
        primaryLabel: '填写留言单',
        primaryAction: 'leave_msg',
        secondaryLabel: '继续智能咨询',
        secondaryAction: 'none',
      };
      await tx`
        INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content, card)
        VALUES (${session.id}, 'bot', '池里官方客服', ${rules.offlineHint}, ${tx.json(card as never)})`;
      await tx`
        UPDATE mp_support_sessions SET topic = ${input.topic}, sync_profile = ${input.syncProfile}, last_message_at = now(), last_message_preview = ${previewText(rules.offlineHint)}, updated_at = now()
        WHERE id = ${session.id}`;
    });
    return { offHours: true, session: await getSupportSession(deps, openid) };
  }

  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockSupportOpenid(tx, openid);
    const session = await ensureOpenSession(tx, openid);
    if (session.mode === 'active') return;
    if (session.mode === 'queued') {
      await tx`UPDATE mp_support_sessions SET topic = ${input.topic}, sync_profile = ${input.syncProfile}, updated_at = now() WHERE id = ${session.id}`;
      return;
    }
    await tx`
      UPDATE mp_support_sessions
      SET mode = 'queued', topic = ${input.topic}, sync_profile = ${input.syncProfile},
          queued_at = now(), staff_unread_count = staff_unread_count + 1,
          last_message_at = now(), last_message_preview = ${`请求转人工（${MP_SUPPORT_TOPIC_LABELS[input.topic]}）`}, updated_at = now()
      WHERE id = ${session.id}`;
    await tx`
      INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content)
      VALUES (${session.id}, 'system', '系统', ${`正在为您转接客服部人工专员（主题：${MP_SUPPORT_TOPIC_LABELS[input.topic]}），请稍候…`})`;
    if (memberSummary) {
      const total = memberSummary.principalBalance + memberSummary.bonusBalance;
      const ctxCard: MpSupportCard = {
        kind: 'context',
        kicker: `已同步会员档案 · ${MP_SUPPORT_TOPIC_LABELS[input.topic]}`,
        title: `${memberSummary.name} · ${memberSummary.gradeLabel}（NO. ${memberSummary.memberNo}）`,
        desc: `可用余额 ${formatYuanCents(total)} · 可用券 ${memberSummary.availableCoupons} 张`,
      };
      await tx`
        INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content, card)
        VALUES (${session.id}, 'system', '系统', '已将您的会员档案同步给客服部专员，免去重复报卡号', ${tx.json(ctxCard as never)})`;
    }
  });

  return { offHours: false, session: await getSupportSession(deps, openid) };
}

export async function cancelSupportQueue(deps: Deps, openid: string): Promise<MpSupportSessionView> {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockSupportOpenid(tx, openid);
    const [session] = await tx<SessionRow[]>`SELECT * FROM mp_support_sessions WHERE openid = ${openid} AND mode = 'queued' FOR UPDATE`;
    if (!session) return;
    await tx`
      UPDATE mp_support_sessions SET mode = 'bot', queued_at = NULL, updated_at = now() WHERE id = ${session.id}`;
    await tx`
      INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content)
      VALUES (${session.id}, 'system', '系统', '已取消人工排队，恢复由池里官方智能客服继续为您服务')`;
  });
  return getSupportSession(deps, openid);
}

export async function closeMemberSupportSession(deps: Deps, openid: string): Promise<MpSupportSessionView> {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockSupportOpenid(tx, openid);
    const [session] = await tx<SessionRow[]>`SELECT * FROM mp_support_sessions WHERE openid = ${openid} AND mode <> 'closed' FOR UPDATE`;
    if (!session) return;
    await tx`
      UPDATE mp_support_sessions SET mode = 'closed', closed_at = now(), updated_at = now() WHERE id = ${session.id}`;
    await tx`
      INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content)
      VALUES (${session.id}, 'system', '系统', '您已结束本次在线咨询，欢迎为我们的服务打分')`;
  });
  return getSupportSession(deps, openid);
}

const RateInput = z.object({
  sessionId: z.number().int().positive(),
  score: z.number().int().min(1).max(5),
  tags: z.array(z.string().trim().min(1).max(20)).max(6).default([]),
  needCallback: z.boolean().default(false),
  phone: z.string().trim().max(20).optional(),
});

async function generateTicketNo(tx: Tx, timeZone: string, startHour: number): Promise<string> {
  const day = businessDateOf(new Date(), timeZone, startHour).replace(/-/g, '');
  // 按日加事务咨询锁，防止并发提交留言/低分回访时随机工单号撞 UNIQUE
  await tx`SELECT pg_advisory_xact_lock(hashtext(${`mp_support_ticket:${day}`}))`;
  for (let i = 0; i < 6; i++) {
    const suffix = String(randomInt(100, 999));
    const no = `CS-${day}-${suffix}`;
    const [hit] = await tx`SELECT 1 FROM mp_support_tickets WHERE ticket_no = ${no}`;
    if (!hit) return no;
  }
  return `CS-${day}-${String(Date.now()).slice(-4)}`;
}

export async function rateSupportSession(deps: Deps, openid: string, raw: unknown): Promise<{ session: MpSupportSessionView; callbackTicketNo: string | null }> {
  const input = parse(RateInput, raw);
  const [rules, store, settings] = await Promise.all([loadSupportRules(deps.sql), homeStoreBrief(deps.sql), loadSettings(deps.sql)]);
  let callbackTicketNo: string | null = null;

  const ratedSession = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockSupportOpenid(tx, openid);
    const [session] = await tx<SessionRow[]>`
      SELECT id, openid, binding_id, member_id, mode, topic, sync_profile, assigned_staff_id,
             queued_at, claimed_at, closed_at, member_unread_count, staff_unread_count,
             last_message_at, last_message_preview, rating_score, rating_tags, rating_callback, rated_at, created_at
      FROM mp_support_sessions WHERE id = ${input.sessionId} AND openid = ${openid} FOR UPDATE`;
    if (!session) throw notFound('会话不存在');
    if (session.ratedAt) return session;
    if (session.mode !== 'closed') throw conflict('SESSION_NOT_CLOSED', '请先结束本次会话后再评价');
    const [updated] = await tx<SessionRow[]>`
      UPDATE mp_support_sessions
      SET rating_score = ${input.score}, rating_tags = ${tx.json(input.tags as never)},
          rating_callback = ${input.needCallback}, rated_at = now(), updated_at = now()
      WHERE id = ${session.id}
      RETURNING id, openid, binding_id, member_id, mode, topic, sync_profile, assigned_staff_id,
                queued_at, claimed_at, closed_at, member_unread_count, staff_unread_count,
                last_message_at, last_message_preview, rating_score, rating_tags, rating_callback, rated_at, created_at`;
    if (input.needCallback) {
      // 过滤带星号的脱敏手机号，仅在当前仍处于同一有效绑定时关联会员并回填真实档案手机号
      const rawPhone = (input.phone ?? '').trim();
      let phone = rawPhone.includes('*') ? '' : rawPhone;
      const binding = await activeBinding(tx, openid);
      const matchedBinding = binding && session.memberId !== null && Number(binding.memberId) === Number(session.memberId) ? binding : null;
      if (!phone && matchedBinding) {
        const [m] = await tx<{ phone: string | null }[]>`SELECT phone FROM members WHERE id = ${matchedBinding.memberId}`;
        phone = (m?.phone ?? '').trim();
      }
      const no = await generateTicketNo(tx, deps.config.timezone, settings.businessDayStartHour);
      callbackTicketNo = no;
      const content = `会话 #${session.id} 评分 ${input.score} 星（${input.tags.join('、') || '需进一步跟进'}），顾客申请客服部主管电话回访`;
      await tx`
        INSERT INTO mp_support_tickets (ticket_no, openid, binding_id, member_id, session_id, source, topic, phone, content)
        VALUES (${no}, ${openid}, ${matchedBinding?.id ?? null}, ${matchedBinding?.memberId ?? null}, ${session.id}, 'low_rating', ${session.topic}, ${phone}, ${content})`;
      await tx`
        INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content)
        VALUES (${session.id}, 'system', '系统', ${`已登记客服部主管回访单 ${no}，我们将在工作时段 30 分钟内致电您`})`;
    }
    return updated!;
  });

  // 返回刚评价完成的这条会话视图（展示感谢卡片与主管回访单号），待顾客点「发起新咨询」或下次进入再建新会话
  return { session: await buildSupportSessionView(deps, openid, rules, store, ratedSession), callbackTicketNo };
}

const TicketCreateInput = z.object({
  clientKey: z.uuid('留言编号不正确'),
  source: z.enum(['offline_message', 'callback_request']).default('callback_request'),
  topic: z.enum(['bill', 'booking', 'perk', 'feedback', 'other']).default('other'),
  phone: z.string().trim().min(6, '请填写联系电话').max(20, '电话格式不正确'),
  content: z.string().trim().min(2, '请填写咨询或反馈内容').max(500, '留言内容最多 500 字'),
});

export async function createSupportTicket(deps: Deps, openid: string, raw: unknown): Promise<{ ticket: MpSupportTicket; replayed: boolean }> {
  const input = parse(TicketCreateInput, raw);
  const settings = await loadSettings(deps.sql);

  let replayed = false;
  let ticketId: number;
  try {
    ticketId = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockSupportOpenid(tx, openid);
      const binding = await activeBinding(tx, openid);
      // 兜底处理脱敏手机号（如旧端预填本人 138****6219）：仅当与当前有效绑定会员档案号脱敏一致时回填真号，否则拒绝入库
      let resolvedPhone = input.phone;
      if (resolvedPhone.includes('*')) {
        let memberPhone = '';
        if (binding) {
          const [m] = await tx<{ phone: string | null }[]>`SELECT phone FROM members WHERE id = ${binding.memberId}`;
          memberPhone = (m?.phone ?? '').trim();
        }
        if (memberPhone.length < 6 || memberPhone.includes('*') || maskPhone(memberPhone) !== resolvedPhone) {
          throw badRequest('请填写完整有效的联系电话，不要包含星号');
        }
        resolvedPhone = memberPhone;
      }

      const [prev] = await tx<
        { id: number; openid: string; source: MpSupportTicketSource; topic: MpSupportTopic; phone: string; content: string }[]
      >`
        SELECT id, openid, source, topic, phone, content
        FROM mp_support_tickets WHERE client_key = ${input.clientKey}`;
      if (prev) {
        // 同一个编号重提：只认同一个微信、同一份留言内容，防止跨用户越权泄漏工单（IDOR）或静默吞单
        const same =
          prev.openid === openid &&
          prev.source === input.source &&
          prev.topic === input.topic &&
          prev.phone === resolvedPhone &&
          prev.content === input.content;
        if (!same) throw conflict('CLIENT_KEY_REUSED', '这份留言的编号已经用过，请重新提交');
        replayed = true;
        return Number(prev.id);
      }

      const rules = await loadSupportRules(tx);
      if (!rules.enabled) throw new AppError(403, 'SUPPORT_DISABLED', '在线客服暂未开放');

      const [openSess] = await tx<{ id: number }[]>`SELECT id FROM mp_support_sessions WHERE openid = ${openid} AND mode <> 'closed' LIMIT 1`;
      const no = await generateTicketNo(tx, deps.config.timezone, settings.businessDayStartHour);
      const [inserted] = await tx<{ id: number }[]>`
        INSERT INTO mp_support_tickets (ticket_no, client_key, openid, binding_id, member_id, session_id, source, topic, phone, content)
        VALUES (${no}, ${input.clientKey}, ${openid}, ${binding?.id ?? null}, ${binding?.memberId ?? null}, ${openSess?.id ?? null},
                ${input.source}, ${input.topic}, ${resolvedPhone}, ${input.content})
        RETURNING id`;
      if (openSess) {
        await tx`
          INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content)
          VALUES (${openSess.id}, 'system', '系统', ${`留言已提交，客服部工单号 ${no}，专员将在工作时段尽快致电联系您`})`;
      }
      return Number(inserted!.id);
    });
  } catch (error) {
    if (isUniqueViolation(error, 'mp_support_tickets_client_key_key')) {
      throw conflict('CLIENT_KEY_REUSED', '这份留言的编号已经用过，请重新提交');
    }
    throw error;
  }

  const [row] = await deps.sql<(MpSupportTicket & { handlerName: string | null })[]>`
    SELECT t.id, t.ticket_no, t.source, t.topic, t.phone, t.content, t.status,
           s.display_name AS handler_name, t.handle_note, t.handled_at, t.created_at
    FROM mp_support_tickets t LEFT JOIN staff s ON s.id = t.handled_by
    WHERE t.id = ${ticketId} AND t.openid = ${openid}`;
  if (!row) throw notFound('工单不存在');
  return { ticket: { ...row, id: Number(row.id), phone: maskPhone(row.phone) }, replayed };
}

export async function listMemberSupportTickets(deps: Deps, openid: string): Promise<MpSupportTicket[]> {
  const rows = await deps.sql<(MpSupportTicket & { handlerName: string | null })[]>`
    SELECT t.id, t.ticket_no, t.source, t.topic, t.phone, t.content, t.status,
           s.display_name AS handler_name, t.handle_note, t.handled_at, t.created_at
    FROM mp_support_tickets t LEFT JOIN staff s ON s.id = t.handled_by
    WHERE t.openid = ${openid}
    ORDER BY t.id DESC LIMIT 30`;
  return rows.map((r) => ({ ...r, id: Number(r.id), phone: maskPhone(r.phone) }));
}

/** 获取顾客可一键发送给客服核对的最近账单卡片（仅已绑定会员） */
export async function listMemberContextCards(deps: Deps, openid: string): Promise<MpSupportContextCardOption[]> {
  const binding = await activeBinding(deps.sql, openid);
  if (!binding) return [];
  const rows = await listLedger(deps.sql, { memberId: binding.memberId, limit: 6 });
  return rows.map((r) => {
    const delta = r.principalDelta + r.bonusDelta;
    const sign = delta >= 0 ? '+' : '-';
    const amt = `${sign}${formatYuanCents(Math.abs(delta))}`;
    const label = ENTRY_TYPE_LABELS[r.entryType] ?? r.entryType;
    return {
      id: `ledger-${r.id}`,
      kind: 'bill' as const,
      kicker: `发送账单 · ${label}`,
      title: `${label} ${amt}`,
      desc: `${r.businessDate}${r.summary ? ` · ${r.summary}` : ''}`,
      amountText: amt,
    };
  });
}

// ───────────────────────── 客服部后台坐席工作台（/api/admin/mp/support/*） ─────────────────────────

const FaqItemSchema = z.object({
  id: z.string().trim().min(1).max(32),
  question: z.string().trim().min(1).max(80),
  answer: z.string().trim().min(1).max(600),
  keywords: z.array(z.string().trim().min(1).max(20)).max(20),
});

const SupportRulesInput = z.object({
  enabled: z.boolean(),
  humanStart: z.string().regex(SUPPORT_HHMM, '开始时间格式应为 HH:MM'),
  humanEnd: z.string().regex(SUPPORT_HHMM, '结束时间格式应为 HH:MM'),
  welcomeText: z.string().trim().min(1, '请填写欢迎语').max(300, '欢迎语最多 300 字'),
  offlineHint: z.string().trim().min(1, '请填写非时段提示语').max(300, '非时段提示语最多 300 字'),
  faqs: z.array(FaqItemSchema).min(1).max(20).optional(),
  version: z.number().int().min(0).optional(),
});

export async function saveSupportRules(deps: Deps, raw: unknown, ctx: OpContext): Promise<MpSupportRules> {
  const input = parse(SupportRulesInput, raw);
  return saveRuleSetting(
    deps.sql,
    MP_SUPPORT_RULES_KEY,
    loadSupportRules,
    (before) => {
      const current = { ...DEFAULT_MP_SUPPORT_RULES, ...before };
      if (input.version !== undefined && input.version !== current.version) {
        throw conflict('VERSION_CONFLICT', '在线客服设置刚被别人改过，请刷新后再保存');
      }
      return {
        enabled: input.enabled,
        humanStart: input.humanStart,
        humanEnd: input.humanEnd,
        welcomeText: input.welcomeText,
        offlineHint: input.offlineHint,
        faqs: input.faqs ?? current.faqs,
        version: current.version + 1,
      };
    },
    ctx,
  );
}

export async function supportAdminData(deps: Deps, staffId: number): Promise<MpSupportAdminData> {
  const rules = await loadSupportRules(deps.sql);
  const humanOnline = isHumanOnlineAt(rules, deps.config.timezone);
  const today = await mpToday(deps.sql, deps.config.timezone);

  const [sessions, tickets, agents, closedToday] = await Promise.all([
    deps.sql<(Omit<MpSupportAdminSessionRow, 'openidMask' | 'memberGrade'> & { openid: string })[]>`
      SELECT s.id, s.openid, s.mode, s.topic, s.sync_profile,
             s.member_id, m.member_no, m.name AS member_name,
             s.assigned_staff_id, st.display_name AS assigned_staff_name,
             s.staff_unread_count, s.last_message_at, s.last_message_preview,
             s.queued_at, s.rating_score, s.rating_callback, s.created_at
      FROM mp_support_sessions s
      LEFT JOIN members m ON m.id = s.member_id
      LEFT JOIN staff st ON st.id = s.assigned_staff_id
      WHERE s.mode <> 'closed' OR s.closed_at > now() - interval '7 days'
      ORDER BY CASE s.mode WHEN 'queued' THEN 0 WHEN 'active' THEN 1 WHEN 'bot' THEN 2 ELSE 3 END,
               s.last_message_at DESC
      LIMIT 80`,
    deps.sql<MpSupportAdminTicketRow[]>`
      SELECT t.id, t.ticket_no, t.source, t.topic, t.phone, t.content, t.status,
             st.display_name AS handler_name, t.handle_note, t.handled_at, t.created_at,
             t.member_id, m.member_no, m.name AS member_name, t.session_id
      FROM mp_support_tickets t
      LEFT JOIN members m ON m.id = t.member_id
      LEFT JOIN staff st ON st.id = t.handled_by
      ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'handling' THEN 1 ELSE 2 END, t.id DESC
      LIMIT 80`,
    deps.sql<MpSupportAgentOption[]>`
      SELECT id, display_name, username FROM staff WHERE active ORDER BY display_name, id LIMIT 100`,
    deps.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM mp_support_sessions
      WHERE mode = 'closed' AND closed_at >= (${today}::date::timestamp AT TIME ZONE ${deps.config.timezone})`,
  ]);

  const gradeCache = new Map<number, string>();
  const memberIds = [...new Set(sessions.map((s) => s.memberId).filter((id): id is number => id !== null))];
  await Promise.all(
    memberIds.map(async (mid) => {
      try {
        const g = await memberGradeInfo(deps.sql, mid, today);
        gradeCache.set(mid, g.label);
      } catch {
        // 会员无等级记录时忽略
      }
    }),
  );

  const mappedSessions: MpSupportAdminSessionRow[] = sessions.map((s) => ({
    id: Number(s.id),
    openidMask: maskOpenid(s.openid),
    mode: s.mode,
    topic: s.topic,
    syncProfile: s.syncProfile,
    memberId: s.memberId ? Number(s.memberId) : null,
    memberNo: s.memberNo,
    memberName: s.memberName,
    memberGrade: s.memberId ? (gradeCache.get(Number(s.memberId)) ?? null) : null,
    assignedStaffId: s.assignedStaffId ? Number(s.assignedStaffId) : null,
    assignedStaffName: s.assignedStaffName,
    staffUnreadCount: s.staffUnreadCount,
    lastMessageAt: s.lastMessageAt,
    lastMessagePreview: s.lastMessagePreview,
    queuedAt: s.queuedAt,
    ratingScore: s.ratingScore,
    ratingCallback: s.ratingCallback,
    createdAt: s.createdAt,
  }));

  return {
    rules,
    humanOnline,
    stats: {
      queued: mappedSessions.filter((s) => s.mode === 'queued').length,
      active: mappedSessions.filter((s) => s.mode === 'active').length,
      mine: mappedSessions.filter((s) => s.mode === 'active' && s.assignedStaffId === staffId).length,
      openTickets: tickets.filter((t) => t.status !== 'resolved').length,
      todayClosed: closedToday[0]?.n ?? 0,
    },
    sessions: mappedSessions,
    tickets: tickets.map((t) => ({ ...t, id: Number(t.id), memberId: t.memberId ? Number(t.memberId) : null, sessionId: t.sessionId ? Number(t.sessionId) : null })),
    agents: agents.map((a) => ({ ...a, id: Number(a.id) })),
  };
}

export async function supportAdminSessionDetail(deps: Deps, sessionId: number): Promise<MpSupportAdminSessionDetail> {
  const [row] = await deps.sql<(Omit<MpSupportAdminSessionRow, 'openidMask' | 'memberGrade'> & { openid: string })[]>`
    SELECT s.id, s.openid, s.mode, s.topic, s.sync_profile,
           s.member_id, m.member_no, m.name AS member_name,
           s.assigned_staff_id, st.display_name AS assigned_staff_name,
           s.staff_unread_count, s.last_message_at, s.last_message_preview,
           s.queued_at, s.rating_score, s.rating_callback, s.created_at
    FROM mp_support_sessions s
    LEFT JOIN members m ON m.id = s.member_id
    LEFT JOIN staff st ON st.id = s.assigned_staff_id
    WHERE s.id = ${sessionId}`;
  if (!row) throw notFound('客服会话不存在');

  if (row.staffUnreadCount > 0) {
    await deps.sql`UPDATE mp_support_sessions SET staff_unread_count = 0 WHERE id = ${sessionId}`;
  }

  const [messages, tickets] = await Promise.all([
    deps.sql<MessageRow[]>`
      SELECT id, session_id, sender_role, sender_name, content, card, feedback, created_at
      FROM mp_support_messages WHERE session_id = ${sessionId} ORDER BY id ASC LIMIT 200`,
    deps.sql<(MpSupportTicket & { handlerName: string | null })[]>`
      SELECT t.id, t.ticket_no, t.source, t.topic, t.phone, t.content, t.status,
             st.display_name AS handler_name, t.handle_note, t.handled_at, t.created_at
      FROM mp_support_tickets t LEFT JOIN staff st ON st.id = t.handled_by
      WHERE t.openid = ${row.openid} ORDER BY t.id DESC LIMIT 10`,
  ]);

  let memberProfile: MpSupportAdminSessionDetail['memberProfile'] = null;
  let memberGrade: string | null = null;
  if (row.memberId) {
    const mid = Number(row.memberId);
    const [m] = await deps.sql<{ id: number; memberNo: string; name: string; phone: string | null; status: string; principalBalance: number; bonusBalance: number }[]>`
      SELECT id, member_no, name, phone, status, principal_balance, bonus_balance FROM members WHERE id = ${mid}`;
    if (m) {
      const today = await mpToday(deps.sql, deps.config.timezone);
      const [grade, coupons, settings, ledgerRows] = await Promise.all([
        memberGradeInfo(deps.sql, mid, today),
        memberCoupons(deps.sql, mid, today),
        loadSettings(deps.sql),
        listLedger(deps.sql, { memberId: mid, limit: 5 }),
      ]);
      memberGrade = grade.label;
      const recentLedger: MpLedgerRow[] = ledgerRows.map((r) => ({
        id: r.id,
        kind: r.entryType,
        kindLabel: ENTRY_TYPE_LABELS[r.entryType] ?? r.entryType,
        principalDelta: r.principalDelta,
        bonusDelta: r.bonusDelta,
        principalAfter: r.principalAfter,
        bonusAfter: r.bonusAfter,
        businessDate: r.businessDate,
        createdAt: r.createdAt,
        summary: r.summary,
      }));
      memberProfile = {
        memberId: mid,
        memberNo: m.memberNo,
        name: m.name,
        phone: m.phone ?? '',
        phoneMasked: maskPhone(m.phone),
        status: m.status,
        gradeLabel: grade.label,
        grade: grade.state.grade,
        principalBalance: m.principalBalance,
        bonusBalance: m.bonusBalance,
        availableCoupons: coupons.counts.available ?? 0,
        deductionRule: DEDUCTION_RULE_LABELS[settings.deductionRule].title,
        recentLedger,
      };
    }
  }

  return {
    session: {
      id: Number(row.id),
      openidMask: maskOpenid(row.openid),
      mode: row.mode,
      topic: row.topic,
      syncProfile: row.syncProfile,
      memberId: row.memberId ? Number(row.memberId) : null,
      memberNo: row.memberNo,
      memberName: row.memberName,
      memberGrade,
      assignedStaffId: row.assignedStaffId ? Number(row.assignedStaffId) : null,
      assignedStaffName: row.assignedStaffName,
      staffUnreadCount: 0,
      lastMessageAt: row.lastMessageAt,
      lastMessagePreview: row.lastMessagePreview,
      queuedAt: row.queuedAt,
      ratingScore: row.ratingScore,
      ratingCallback: row.ratingCallback,
      createdAt: row.createdAt,
    },
    messages: messages.map(toMessage),
    memberProfile,
    tickets: tickets.map((t) => ({ ...t, id: Number(t.id) })),
  };
}

export async function claimSupportSession(deps: Deps, sessionId: number, ctx: OpContext): Promise<MpSupportAdminSessionDetail> {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [session] = await tx<SessionRow[]>`SELECT * FROM mp_support_sessions WHERE id = ${sessionId} FOR UPDATE`;
    if (!session) throw notFound('客服会话不存在');
    if (session.mode === 'closed') throw conflict('SESSION_CLOSED', '该会话已结束，无法接入');
    if (session.mode === 'active' && session.assignedStaffId && Number(session.assignedStaffId) !== ctx.actor.id) {
      throw conflict('ALREADY_CLAIMED', '该会话已被其他客服同事接入');
    }
    const alreadyMine = session.mode === 'active' && Number(session.assignedStaffId) === ctx.actor.id;
    if (alreadyMine) return;

    const code = `CS-${String(ctx.actor.id).padStart(2, '0')}`;
    const greet = `您好，我是池里宝安店客服部专员${ctx.actor.displayName}，很高兴为您服务。请问有什么可以马上为您协助处理？`;
    await tx`
      UPDATE mp_support_sessions
      SET mode = 'active', assigned_staff_id = ${ctx.actor.id}, claimed_at = now(),
          staff_unread_count = 0, member_unread_count = member_unread_count + 1,
          last_message_at = now(), last_message_preview = ${previewText(greet)}, updated_at = now()
      WHERE id = ${sessionId}`;
    await tx`
      INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content)
      VALUES (${sessionId}, 'system', '系统', ${`已为您接入客服部人工专员 · ${ctx.actor.displayName}（工号 ${code}）`})`;
    await tx`
      INSERT INTO mp_support_messages (session_id, sender_role, sender_staff_id, sender_name, content)
      VALUES (${sessionId}, 'staff', ${ctx.actor.id}, ${`${ctx.actor.displayName} · 客服部`}, ${greet})`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'mp_support_claimed',
      targetType: 'mp_support_session',
      targetId: sessionId,
      detail: { modeBefore: session.mode },
      ip: ctx.ip,
    });
  });
  return supportAdminSessionDetail(deps, sessionId);
}

const StaffReplyInput = z.object({
  clientKey: z.uuid('消息编号不正确'),
  content: z.string().trim().min(1, '请输入回复内容').max(800, '回复内容最多 800 字'),
  card: CardInput,
});

interface StaffReplyDupRow {
  id: number;
  sessionId: number;
  senderRole: MpSupportMessage['senderRole'];
  senderStaffId: number | null;
  content: string;
  card: MpSupportCard | null;
}

function isMatchingStaffReply(dup: StaffReplyDupRow, sessionId: number, staffId: number, input: z.infer<typeof StaffReplyInput>): boolean {
  return (
    Number(dup.sessionId) === sessionId &&
    dup.senderRole === 'staff' &&
    dup.senderStaffId !== null &&
    Number(dup.senderStaffId) === staffId &&
    dup.content === input.content &&
    canonicalCard(dup.card) === canonicalCard(input.card)
  );
}

export async function replySupportSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext): Promise<MpSupportAdminSessionDetail> {
  const input = parse(StaffReplyInput, raw);
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const [session] = await tx<SessionRow[]>`SELECT * FROM mp_support_sessions WHERE id = ${sessionId} FOR UPDATE`;
      if (!session) throw notFound('客服会话不存在');
      const [dup] = await tx<StaffReplyDupRow[]>`
        SELECT id, session_id, sender_role, sender_staff_id, content, card
        FROM mp_support_messages WHERE client_key = ${input.clientKey}`;
      if (dup) {
        if (!isMatchingStaffReply(dup, sessionId, ctx.actor.id, input)) {
          throw conflict('CLIENT_KEY_REUSED', '这条回复的编号已经用过，请重新发送');
        }
        return;
      }
      if (session.mode === 'closed') throw conflict('SESSION_CLOSED', '该会话已结束，不能继续发送消息');
      const cardJson = input.card ? tx.json(input.card as never) : null;
      await tx`
        INSERT INTO mp_support_messages (session_id, client_key, sender_role, sender_staff_id, sender_name, content, card)
        VALUES (${sessionId}, ${input.clientKey}, 'staff', ${ctx.actor.id}, ${`${ctx.actor.displayName} · 客服部`}, ${input.content}, ${cardJson})`;
      await tx`
        UPDATE mp_support_sessions
        SET mode = 'active',
            assigned_staff_id = coalesce(assigned_staff_id, ${ctx.actor.id}),
            claimed_at = coalesce(claimed_at, now()),
            staff_unread_count = 0,
            member_unread_count = member_unread_count + 1,
            last_message_at = now(),
            last_message_preview = ${previewText(input.content)},
            updated_at = now()
        WHERE id = ${sessionId}`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'mp_support_replied',
        targetType: 'mp_support_session',
        targetId: sessionId,
        detail: { hasCard: !!input.card },
        ip: ctx.ip,
      });
    });
  } catch (error) {
    if (isUniqueViolation(error, 'mp_support_messages_client_key_key')) {
      const [dup] = await deps.sql<StaffReplyDupRow[]>`
        SELECT id, session_id, sender_role, sender_staff_id, content, card
        FROM mp_support_messages WHERE client_key = ${input.clientKey}`;
      if (dup && isMatchingStaffReply(dup, sessionId, ctx.actor.id, input)) {
        return supportAdminSessionDetail(deps, sessionId);
      }
      throw conflict('CLIENT_KEY_REUSED', '这条回复的编号已经用过，请重新发送');
    }
    throw error;
  }
  return supportAdminSessionDetail(deps, sessionId);
}

const TransferAgentInput = z.object({ targetStaffId: z.number().int().positive('请选择接手客服') });

export async function transferSupportSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext): Promise<MpSupportAdminSessionDetail> {
  const { targetStaffId } = parse(TransferAgentInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [session] = await tx<SessionRow[]>`SELECT * FROM mp_support_sessions WHERE id = ${sessionId} FOR UPDATE`;
    if (!session) throw notFound('客服会话不存在');
    if (session.mode === 'closed') throw conflict('SESSION_CLOSED', '该会话已结束');
    const [target] = await tx<{ id: number; displayName: string; active: boolean }[]>`SELECT id, display_name, active FROM staff WHERE id = ${targetStaffId}`;
    if (!target || !target.active) throw notFound('目标客服账号不存在或已停用');
    await tx`
      UPDATE mp_support_sessions
      SET mode = 'active', assigned_staff_id = ${targetStaffId}, staff_unread_count = staff_unread_count + 1, updated_at = now()
      WHERE id = ${sessionId}`;
    await tx`
      INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content)
      VALUES (${sessionId}, 'system', '系统', ${`会话已转交至客服部专员 · ${target.displayName} 继续为您服务`})`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'mp_support_transferred',
      targetType: 'mp_support_session',
      targetId: sessionId,
      detail: { fromStaffId: session.assignedStaffId, toStaffId: targetStaffId },
      ip: ctx.ip,
    });
  });
  return supportAdminSessionDetail(deps, sessionId);
}

export async function closeAdminSupportSession(deps: Deps, sessionId: number, ctx: OpContext): Promise<MpSupportAdminSessionDetail> {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [session] = await tx<SessionRow[]>`SELECT * FROM mp_support_sessions WHERE id = ${sessionId} FOR UPDATE`;
    if (!session) throw notFound('客服会话不存在');
    if (session.mode === 'closed') return;
    await tx`
      UPDATE mp_support_sessions
      SET mode = 'closed', closed_at = now(), staff_unread_count = 0, member_unread_count = member_unread_count + 1,
          last_message_at = now(), last_message_preview = '本次人工服务已结束，欢迎评价', updated_at = now()
      WHERE id = ${sessionId}`;
    await tx`
      INSERT INTO mp_support_messages (session_id, sender_role, sender_name, content)
      VALUES (${sessionId}, 'system', '系统', ${`本次人工服务已结束（接待专员：客服部 · ${ctx.actor.displayName}），欢迎为我们的服务打分`})`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'mp_support_closed',
      targetType: 'mp_support_session',
      targetId: sessionId,
      detail: {},
      ip: ctx.ip,
    });
  });
  return supportAdminSessionDetail(deps, sessionId);
}

const HandleTicketInput = z.object({
  status: z.enum(['open', 'handling', 'resolved']),
  handleNote: z.string().trim().max(400, '处理备注最多 400 字').default(''),
});

export async function handleSupportTicket(deps: Deps, ticketId: number, raw: unknown, ctx: OpContext): Promise<MpSupportAdminTicketRow> {
  const input = parse(HandleTicketInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [ticket] = await tx<{ id: number; status: MpSupportTicketStatus }[]>`SELECT id, status FROM mp_support_tickets WHERE id = ${ticketId} FOR UPDATE`;
    if (!ticket) throw notFound('客服工单不存在');
    await tx`
      UPDATE mp_support_tickets
      SET status = ${input.status}, handle_note = ${input.handleNote}, handled_by = ${ctx.actor.id},
          handled_at = CASE WHEN ${input.status} = 'resolved' THEN now() ELSE handled_at END,
          updated_at = now()
      WHERE id = ${ticketId}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'mp_support_ticket_handled',
      targetType: 'mp_support_ticket',
      targetId: ticketId,
      detail: { status: input.status, handleNote: input.handleNote },
      ip: ctx.ip,
    });
  });

  const [row] = await deps.sql<MpSupportAdminTicketRow[]>`
    SELECT t.id, t.ticket_no, t.source, t.topic, t.phone, t.content, t.status,
           st.display_name AS handler_name, t.handle_note, t.handled_at, t.created_at,
           t.member_id, m.member_no, m.name AS member_name, t.session_id
    FROM mp_support_tickets t
    LEFT JOIN members m ON m.id = t.member_id
    LEFT JOIN staff st ON st.id = t.handled_by
    WHERE t.id = ${ticketId}`;
  return { ...row!, id: Number(row!.id), memberId: row!.memberId ? Number(row!.memberId) : null, sessionId: row!.sessionId ? Number(row!.sessionId) : null };
}
