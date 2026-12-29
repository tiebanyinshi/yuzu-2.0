// 小程序在线客服数据层（方案 B 全自研闭环）：
//   · 对接网关 /v1/support/* 实时接口（智能初诊、排队转人工、人工专员对话、评价与回访工单）；
//   · 门店或网关暂不可达时，仅提供本地常见问答参考，绝不在本机编造未入库的假工单号；
//   · 提交留言工单遵守「结果待确认」（AGENTS.md）：发送前保存并读回原编号与原请求（存不了不发），
//     遇到断网、超时、5xx 或门店连不上时保留原编号与原请求，仅允许原样重提直至门店系统明确回话后立即清理。

import type {
  MpSupportCard,
  MpSupportContextCardOption,
  MpSupportFeedback,
  MpSupportMessage,
  MpSupportMode,
  MpSupportSessionView,
  MpSupportTicket,
  MpSupportTicketSource,
  MpSupportTopic,
  MpSupportUnread,
} from '../../../src/shared/mp';
import { isApiError, isOffline, member, messageOf } from './api';
import { beginFlight, clearStoredIf, endFlight, inFlight, readStored, saveStored, uncertain } from './pending-store';
import { uuid } from './uuid';

export interface SupportTopicOption {
  id: MpSupportTopic;
  title: string;
  desc: string;
}

export const SUPPORT_TOPICS: SupportTopicOption[] = [
  { id: 'bill', title: '账单与余额', desc: '扣款核对、退款、发票' },
  { id: 'booking', title: '预约与改期', desc: '技师、派对房、车接' },
  { id: 'perk', title: '权益与领礼', desc: '等级升阶、赠券核销' },
  { id: 'feedback', title: '体验与建议', desc: '服务反馈、主管回访' },
];

export const POSITIVE_RATE_TAGS = ['响应及时', '解答清晰', '态度温润', '问题已解决'];
export const NEGATIVE_RATE_TAGS = ['等待较久', '未解决问题', '需进一步核实', '希望主管回访'];

interface FallbackFaq {
  id: string;
  question: string;
  answer: string;
  keywords: string[];
  card?: MpSupportCard;
}

const FALLBACK_FAQS: FallbackFaq[] = [
  {
    id: 'ticket',
    question: '门票价格、过夜与儿童政策怎么算？',
    answer:
      '池里宝安店门票按在店时长计费：12 小时 / 24 小时浴票按门店当日公示单价结算；1 米以下儿童免门票（随成人进入对应宾区）。会员延时留宿等礼遇以门店当前权益清单为准。',
    keywords: ['门票', '浴票', '票价', '过夜', '儿童', '孩子', '价格', '多少钱'],
    card: {
      kind: 'guide',
      kicker: '价目与权益直达',
      title: '查看门店最新公示价目',
      desc: '含门票、SPA 疗愈与餐饮公示价',
      primaryLabel: '看门店价目',
      primaryAction: 'open_prices',
      secondaryLabel: '转人工咨询',
      secondaryAction: 'transfer',
    },
  },
  {
    id: 'balance',
    question: '会员卡余额和赠金怎么扣款？',
    answer:
      '储值会员卡消费按门店扣款规则从本金与赠金账户自动扣减，消费明细可在「我的 → 余额与流水」随时查看。充值赠金按充值后所在会员档级及门店当前生效规则自动核算，以到账时为准。',
    keywords: ['余额', '赠金', '本金', '扣款', '充值', '续充', '会员卡'],
  },
  {
    id: 'gift',
    question: '我的待领取礼遇和券码怎么用？',
    answer:
      '门店发放的可用礼券与礼遇可在「我的 → 我的券」或「待领取礼遇」查看真实核销码与有效期，到店后向前厅出示核销使用。',
    keywords: ['礼遇', '礼品', '核销', '券', '白茶', '迎宾礼'],
    card: {
      kind: 'gift',
      kicker: '礼遇核销',
      title: '查看门店可用礼券与核销码',
      desc: '池里宝安店 · 到店向前厅出示核销',
      primaryLabel: '查看我的券',
      primaryAction: 'open_coupons',
      secondaryLabel: '转人工咨询',
      secondaryAction: 'transfer',
    },
  },
  {
    id: 'dining',
    question: '晚餐自助和店内点餐时间是什么时候？',
    answer:
      '门店提供时令简餐、单点餐食及晚餐自助，具体餐品与公示价可在价目表查看。在店就餐可扫桌码点单并挂至手牌统一结算；达标档级会员按门店当前权益清单获赠对应餐饮礼券。',
    keywords: ['晚餐', '自助', '吃饭', '点餐', '餐饮', '水果'],
  },
  {
    id: 'store',
    question: '池里宝安店地址、停车与营业时间？',
    answer:
      '池里宝安店全天 24 小时营业，客服部人工在线时段为每日 10:00–24:00。支持地下停车场，离店前凭手牌或会员码在前厅办理停车抵扣。',
    keywords: ['地址', '在哪', '停车', '营业时间', '电话', '位置'],
  },
  {
    id: 'refund',
    question: '消费账单有疑问或申请售后退款',
    answer:
      '非常抱歉给您带来不便！涉及账单差错、消费退款、退卡核验或服务建议，建议直接点击「转人工」接入客服部人工专员为您一对一核实跟进。',
    keywords: ['退', '退款', '退卡', '差评', '投诉', '多扣', '不满'],
    card: {
      kind: 'transfer',
      kicker: '优先转接 · 客服部',
      title: '转接池里客服部人工专员',
      desc: '支持同步您的会员档案与账单，专员第一时间核实处理',
      primaryLabel: '立即转人工',
      primaryAction: 'transfer',
      secondaryLabel: '拨打门店电话',
      secondaryAction: 'call_store',
    },
  },
];

const LEGACY_LOCAL_TICKETS_KEY = 'tq_support_local_tickets_v1';

/** 清理早期版本遗留在本地的离线留言缓存（避免明文手机号与未入库假工单残留） */
export function clearLegacyLocalTickets(): void {
  try {
    wx.removeStorageSync(LEGACY_LOCAL_TICKETS_KEY);
  } catch {
    // 忽略测试环境无 storage
  }
}

export function formatClock(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const hh = String(d.getHours());
  const mm = String(d.getMinutes());
  return (hh.length < 2 ? '0' + hh : hh) + ':' + (mm.length < 2 ? '0' + mm : mm);
}

export function formatShortDateTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ');
  const pad = (n: number) => (n < 10 ? '0' + n : String(n));
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

export function canFallbackError(e: unknown): boolean {
  if (isOffline(e)) return true;
  return isApiError(e) && (e.code === 'NOT_FOUND' || e.status === 404 || e.status === 503);
}

export function defaultUnread(): MpSupportUnread {
  return {
    open: true,
    unreadCount: 0,
    mode: 'bot',
    agentName: null,
    lastReplyPreview: '',
    humanOnline: true,
    humanHours: '10:00–24:00',
  };
}

export function buildFallbackSession(storePhone: string): MpSupportSessionView {
  clearLegacyLocalTickets();
  return {
    open: true,
    notice: '',
    humanOnline: true,
    humanHours: '10:00–24:00',
    welcomeText: '门店客服系统连接中，当前仅展示常见问答参考；转人工与提交留言需网络恢复后使用，或直接致电前厅。',
    offlineHint: '门店客服系统暂时不可达，请稍后重试或直接致电门店前厅。',
    storePhone: storePhone || '',
    faqs: FALLBACK_FAQS.map((f) => ({ id: f.id, question: f.question })),
    session: {
      id: 1,
      mode: 'bot',
      topic: 'other',
      syncProfile: true,
      queuePosition: 0,
      agentName: null,
      agentCode: null,
      rated: false,
      ratingScore: null,
      ratingCallback: false,
      closedAt: null,
    },
    member: null,
    messages: [],
    openTicketsCount: 0,
  };
}

export function buildLocalBotReply(text: string, faqId?: string): { text: string; card: MpSupportCard | null } {
  const clean = text.trim();
  if (!faqId && /转人工|人工客服|人工|真人|经理|主管/.test(clean)) {
    return {
      text: '门店客服系统当前暂时连不上，暂无法在线转接人工或提交留言工单。请稍后重试，或直接拨打门店电话联系前厅。',
      card: {
        kind: 'transfer',
        kicker: '门店实时坐席暂不可达',
        title: '请稍后重试或致电门店前厅',
        desc: '待网络恢复后可重新接入人工专员或提交留言单',
        primaryLabel: '拨打门店电话',
        primaryAction: 'call_store',
      },
    };
  }
  const hit =
    (faqId ? FALLBACK_FAQS.filter((f) => f.id === faqId)[0] : undefined) ||
    FALLBACK_FAQS.filter((f) => f.keywords.some((k) => clean.indexOf(k) >= 0))[0];
  if (hit) {
    return { text: hit.answer, card: hit.card || null };
  }
  return {
    text: '关于「' + clean.slice(0, 18) + (clean.length > 18 ? '…' : '') + '」，本地问答暂未匹配到标准条目，且门店客服系统当前暂不可达。请稍后重试接入人工，或直接致电门店前厅。',
    card: {
      kind: 'transfer',
      kicker: '门店实时坐席暂不可达',
      title: '请稍后重试或致电门店前厅',
      desc: '待门店系统恢复连接后，可接入人工专员为您一对一核实',
      primaryLabel: '拨打门店电话',
      primaryAction: 'call_store',
    },
  };
}

export function topicLabel(topic: MpSupportTopic): string {
  const found = SUPPORT_TOPICS.filter((t) => t.id === topic)[0];
  return found ? found.title : '其他咨询';
}

export function ticketStatusLabel(status: MpSupportTicket['status']): string {
  if (status === 'open') return '待客服部处理';
  if (status === 'handling') return '客服跟进中';
  return '已回访完结';
}

// ── 远端接口封装 ──

export async function fetchSupportUnread(): Promise<MpSupportUnread> {
  try {
    return await member<MpSupportUnread>('GET', '/v1/support/unread');
  } catch {
    return defaultUnread();
  }
}

export function fetchSupportSession(): Promise<MpSupportSessionView> {
  return member<MpSupportSessionView>('GET', '/v1/support/session');
}

export function postSupportMessage(
  content: string,
  opts: { clientKey?: string; faqId?: string; card?: MpSupportCard | null } = {},
): Promise<{ session: MpSupportSessionView; replayed: boolean }> {
  const body: Record<string, unknown> = {
    clientKey: opts.clientKey || uuid(),
    content,
  };
  if (opts.faqId) body.faqId = opts.faqId;
  if (opts.card) body.card = opts.card;
  return member<{ session: MpSupportSessionView; replayed: boolean }>('POST', '/v1/support/messages', body);
}

export function postSupportFeedback(messageId: number, feedback: MpSupportFeedback): Promise<{ ok: true }> {
  return member<{ ok: true }>('POST', '/v1/support/messages/' + messageId + '/feedback', { feedback });
}

export function postSupportTransfer(topic: MpSupportTopic, syncProfile: boolean): Promise<{ offHours: boolean; session: MpSupportSessionView }> {
  return member<{ offHours: boolean; session: MpSupportSessionView }>('POST', '/v1/support/transfer', { topic, syncProfile });
}

export function postSupportCancelQueue(): Promise<MpSupportSessionView> {
  return member<MpSupportSessionView>('POST', '/v1/support/transfer/cancel', {});
}

export function postSupportClose(): Promise<MpSupportSessionView> {
  return member<MpSupportSessionView>('POST', '/v1/support/close', {});
}

export function postSupportRate(payload: {
  sessionId: number;
  score: number;
  tags: string[];
  needCallback: boolean;
  phone?: string;
}): Promise<{ session: MpSupportSessionView; callbackTicketNo: string | null }> {
  return member<{ session: MpSupportSessionView; callbackTicketNo: string | null }>('POST', '/v1/support/rate', payload);
}

export function fetchSupportTickets(): Promise<MpSupportTicket[]> {
  return member<MpSupportTicket[]>('GET', '/v1/support/tickets');
}

export function postSupportTicket(payload: {
  clientKey?: string;
  source: MpSupportTicketSource;
  topic: MpSupportTopic;
  phone: string;
  content: string;
}): Promise<{ ticket: MpSupportTicket; replayed: boolean }> {
  return member<{ ticket: MpSupportTicket; replayed: boolean }>('POST', '/v1/support/tickets', {
    clientKey: payload.clientKey || uuid(),
    source: payload.source,
    topic: payload.topic,
    phone: payload.phone,
    content: payload.content,
  });
}

// ── 留言工单的「结果待确认」（AGENTS.md）：发送前保存并读回原编号与原请求，存不了不发；结果不确定时只可原样重提 ──

export const PENDING_SUPPORT_TICKET_KEY = 'tq_support_ticket_pending';

const VALID_TICKET_SOURCES: readonly MpSupportTicketSource[] = ['offline_message', 'callback_request', 'low_rating'];
const VALID_TICKET_TOPICS: readonly MpSupportTopic[] = ['bill', 'booking', 'perk', 'feedback', 'other'];

export interface SupportTicketDraft {
  source: MpSupportTicketSource;
  topic: MpSupportTopic;
  phone: string;
  content: string;
}

export interface PendingSupportTicket extends SupportTicketDraft {
  clientKey: string;
  at: number;
}

export type PendingSupportTicketRead =
  | { state: 'none' }
  | { state: 'pending'; pending: PendingSupportTicket }
  | { state: 'unreadable' };

export type SupportTicketOutcome =
  /** 门店系统已确认受理（新建或原编号重放命中同一张工单） */
  | { kind: 'submitted'; ticket: MpSupportTicket; replayed: boolean }
  /** 首次提交即被网关或门店明确拒绝（确认未入库），可修改后重填 */
  | { kind: 'rejected'; code: string; message: string }
  /** 提交结果待确认（断网、超时、5xx、STORE_OFFLINE，或重提被拒仍无法排除首次已生效）：原编号与内容已保留，只可原样重提 */
  | { kind: 'pending'; pending: PendingSupportTicket; message: string; rejectedOnReplay?: boolean }
  /** 手机上已有的待确认记录读不出来：不确定上一条是否已提交，先不发新单、也不删原记录 */
  | { kind: 'unreadable'; message: string };

export function readPendingSupportTicket(): PendingSupportTicketRead {
  const r = readStored(PENDING_SUPPORT_TICKET_KEY);
  if (r.state !== 'ok') return r;
  const v = r.value;
  const clientKey = typeof v.clientKey === 'string' ? v.clientKey.trim() : '';
  const source = v.source as MpSupportTicketSource;
  const topic = v.topic as MpSupportTopic;
  const phone = typeof v.phone === 'string' ? v.phone.trim() : '';
  const content = typeof v.content === 'string' ? v.content.trim() : '';
  if (
    !clientKey ||
    VALID_TICKET_SOURCES.indexOf(source) < 0 ||
    VALID_TICKET_TOPICS.indexOf(topic) < 0 ||
    phone.length < 6 ||
    phone.indexOf('*') >= 0 ||
    content.length < 2
  ) {
    return { state: 'unreadable' };
  }
  return {
    state: 'pending',
    pending: {
      clientKey,
      source,
      topic,
      phone,
      content,
      at: Number(v.at) || 0,
    },
  };
}

function savePendingSupportTicket(pending: PendingSupportTicket): boolean {
  const ok = saveStored(PENDING_SUPPORT_TICKET_KEY, {
    clientKey: pending.clientKey,
    source: pending.source,
    topic: pending.topic,
    phone: pending.phone,
    content: pending.content,
    at: pending.at,
  });
  if (!ok) return false;
  const back = readPendingSupportTicket();
  if (
    back.state === 'pending' &&
    back.pending.clientKey === pending.clientKey &&
    back.pending.source === pending.source &&
    back.pending.topic === pending.topic &&
    back.pending.phone === pending.phone &&
    back.pending.content === pending.content
  ) {
    return true;
  }
  clearStoredIf(PENDING_SUPPORT_TICKET_KEY, pending.clientKey);
  return false;
}

const UNREADABLE_TICKET_MSG = '手机上的待确认留言记录暂时读不出来，为避免重复提交，本次未发送。请稍后重试或到「记录」查看。';

const isTransientBusy = (e: unknown): boolean =>
  isApiError(e) && (e.code === 'OVERLOADED' || e.code === 'BUSY' || e.code === 'TOO_MANY' || e.code === 'RATE_LIMITED');

/** 提交留言工单（或原样重提上一条待确认留言）：发送前写并读回原编号与原请求；存不了或旧记录读不出来都不发 */
export async function sendSupportTicket(draft: SupportTicketDraft, clientKey = uuid()): Promise<SupportTicketOutcome> {
  const before = readPendingSupportTicket();
  if (before.state === 'unreadable') {
    return { kind: 'unreadable', message: UNREADABLE_TICKET_MSG };
  }
  let isReplay = false;
  let pending: PendingSupportTicket;
  if (before.state === 'pending') {
    isReplay = true;
    pending = before.pending;
    if (inFlight(pending.clientKey)) {
      return { kind: 'pending', pending, message: '这条留言正在确认提交结果，请稍候片刻再试' };
    }
  } else {
    pending = {
      clientKey,
      source: draft.source,
      topic: draft.topic,
      phone: draft.phone.trim(),
      content: draft.content.trim(),
      at: Date.now(),
    };
    if (!savePendingSupportTicket(pending)) {
      return { kind: 'rejected', code: 'PENDING_STORE_FAILED', message: '手机存储空间不够，这次没有提交，请清理微信存储空间后再试' };
    }
  }

  beginFlight(pending.clientKey);
  try {
    const res = await postSupportTicket(pending);
    clearStoredIf(PENDING_SUPPORT_TICKET_KEY, pending.clientKey);
    return { kind: 'submitted', ticket: res.ticket, replayed: res.replayed };
  } catch (e) {
    if (!isReplay && !uncertain(e) && isApiError(e)) {
      clearStoredIf(PENDING_SUPPORT_TICKET_KEY, pending.clientKey);
      return { kind: 'rejected', code: e.code, message: e.message };
    }
    return {
      kind: 'pending',
      pending,
      message: messageOf(e),
      rejectedOnReplay: isReplay && !uncertain(e) && !isTransientBusy(e),
    };
  } finally {
    endFlight(pending.clientKey);
  }
}

/** 仅用于重提已存在的待确认留言 */
export async function retryPendingSupportTicket(): Promise<SupportTicketOutcome | null> {
  const r = readPendingSupportTicket();
  if (r.state === 'none') return null;
  if (r.state === 'unreadable') return { kind: 'unreadable', message: UNREADABLE_TICKET_MSG };
  return sendSupportTicket(r.pending, r.pending.clientKey);
}

export function fetchSupportContextCards(): Promise<MpSupportContextCardOption[]> {
  return member<MpSupportContextCardOption[]>('GET', '/v1/support/context-cards');
}

export interface RenderMessage extends MpSupportMessage {
  timeText: string;
  isUser: boolean;
  isSystem: boolean;
  isHuman: boolean;
  isBot: boolean;
  avatarChar: string;
}

export function decorateMessages(list: MpSupportMessage[], memberName?: string): RenderMessage[] {
  const userChar = memberName && memberName.length > 0 ? memberName.charAt(0) : '客';
  return list.map((m) => {
    const isUser = m.senderRole === 'member';
    const isSystem = m.senderRole === 'system';
    const isHuman = m.senderRole === 'staff';
    const isBot = m.senderRole === 'bot';
    const staffChar = m.senderName && m.senderName.length > 0 ? m.senderName.charAt(0) : '服';
    return {
      ...m,
      timeText: formatClock(m.createdAt),
      isUser,
      isSystem,
      isHuman,
      isBot,
      avatarChar: isUser ? userChar : isHuman ? staffChar : '池',
    };
  });
}

export function statusHeaderOf(mode: MpSupportMode, humanOnline: boolean, humanHours: string, queuePosition: number, agentName: string | null, agentCode: string | null): {
  title: string;
  desc: string;
  dotClass: string;
} {
  if (mode === 'active') {
    return {
      title: '客服部 · ' + (agentName || '人工专员') + (agentCode ? '（' + agentCode + '）' : ''),
      desc: '人工专员一对一实时服务中',
      dotClass: 'online',
    };
  }
  if (mode === 'queued') {
    return {
      title: '正在转接客服部人工…',
      desc: '前方排队 ' + Math.max(1, queuePosition) + ' 位 · 请稍候片刻',
      dotClass: 'wait',
    };
  }
  if (!humanOnline) {
    return {
      title: '池里官方客服（智能值守）',
      desc: '人工时段 ' + humanHours + ' · 当前支持提交留言',
      dotClass: 'off',
    };
  }
  return {
    title: '池里官方客服',
    desc: '24h 智能接待 · 人工 ' + humanHours,
    dotClass: 'online',
  };
}
