// 小程序在线客服数据层（方案 B 全自研闭环）：
//   · 优先对接网关 /v1/support/* 实时接口（智能初诊、排队转人工、人工专员对话、评价与回访工单）；
//   · 网关暂未升级或门店离线时，自动平滑降级为本地智能问答与留言暂存模式，保证页面永远可用不白屏。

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
import { isApiError, isOffline, member } from './api';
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
      '池里宝安店门票按在店时长计费：12 小时 / 24 小时浴票按门店当日公示单价结算；1 米以下儿童免门票（随成人进入对应宾区）。会员享免费延时留宿权益（L1 云润 2 小时、L2 观澜及以上 4 小时）。',
    keywords: ['门票', '浴票', '票价', '过夜', '儿童', '孩子', '价格', '多少钱'],
    card: {
      kind: 'guide',
      kicker: '价目与权益直达',
      title: '查看门店最新公示价目',
      desc: '含门票、SPA 疗愈与晚餐自助公示价',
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
      '储值会员卡消费按门店扣款规则从本金与赠金账户自动扣减，消费明细可在「我的 → 余额与流水」随时查看。赠金按单笔实充档位发放（L1 赠 5%、L2 赠 8%、L3 赠 10%）。',
    keywords: ['余额', '赠金', '本金', '扣款', '充值', '续充', '会员卡'],
  },
  {
    id: 'gift',
    question: '我的待领取礼遇和券码怎么用？',
    answer:
      '入档礼与首次入会迎宾礼可在「我的 → 待领取礼遇」查看核销码，到店后在池里宝安店前厅礼宾台出示核销码领取（核销即失效）。',
    keywords: ['礼遇', '礼品', '核销', '券', '白茶', '迎宾礼'],
    card: {
      kind: 'gift',
      kicker: '礼遇核销',
      title: '查看待领取礼遇与核销码',
      desc: '池里宝安店 · 前厅礼宾台出示核销',
      primaryLabel: '待领取礼遇',
      primaryAction: 'open_gifts',
      secondaryLabel: '转人工咨询',
      secondaryAction: 'transfer',
    },
  },
  {
    id: 'dining',
    question: '晚餐自助和店内点餐时间是什么时候？',
    answer:
      '门店提供时令简餐、单点餐食及晚餐自助（¥399/位）。在店就餐可扫桌码点单并挂至手牌统一结算；L2 观澜及以上会员每月获赠臻选晚餐券。',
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
      secondaryLabel: '提交留言单',
      secondaryAction: 'leave_msg',
    },
  },
];

const LOCAL_TICKETS_KEY = 'tq_support_local_tickets_v1';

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
  const localTickets = readLocalTickets();
  return {
    open: true,
    notice: '',
    humanOnline: true,
    humanHours: '10:00–24:00',
    welcomeText: '欢迎致询池里宝安店官方客服部。点击下方高频问题即刻获取答案，也可直接输入提问或随时转接人工专员。',
    offlineHint: '当前为非人工服务时段（人工在线 10:00–24:00），您可提交留言，客服部上班后将优先回电处理。',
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
    openTicketsCount: localTickets.filter((t) => t.status !== 'resolved').length,
  };
}

export function buildLocalBotReply(text: string, faqId?: string): { text: string; card: MpSupportCard | null } {
  const clean = text.trim();
  if (!faqId && /转人工|人工客服|人工|真人|经理|主管/.test(clean)) {
    return {
      text: '好的，马上为您安排池里客服部人工专员接待（在线时段 10:00–24:00）。点击下方按钮即可发起转接或提交留电回访：',
      card: {
        kind: 'transfer',
        kicker: '人工服务通道',
        title: '转接池里客服部人工专员',
        desc: '当前网络处于本地预演模式，也可直接提交留言或拨打门店电话',
        primaryLabel: '立即转人工',
        primaryAction: 'transfer',
        secondaryLabel: '提交留言单',
        secondaryAction: 'leave_msg',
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
    text: '关于「' + clean.slice(0, 18) + (clean.length > 18 ? '…' : '') + '」，我暂未匹配到标准条款。建议直接点击下方转人工或提交留言单，由池里客服部专员为您一对一核实。',
    card: {
      kind: 'transfer',
      kicker: '人工服务通道',
      title: '一键转接客服部人工专员',
      desc: '您的对话记录将完整保留，无需重复描述',
      primaryLabel: '立即转人工',
      primaryAction: 'transfer',
      secondaryLabel: '提交留言单',
      secondaryAction: 'leave_msg',
    },
  };
}

export function readLocalTickets(): MpSupportTicket[] {
  try {
    const raw = wx.getStorageSync(LOCAL_TICKETS_KEY) as MpSupportTicket[] | '';
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function saveLocalTicket(input: { source: MpSupportTicketSource; topic: MpSupportTopic; phone: string; content: string }): MpSupportTicket {
  const now = new Date();
  const pad = (n: number) => (n < 10 ? '0' + n : String(n));
  const day = '' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate());
  const suffix = String(Math.floor(Math.random() * 900) + 100);
  const ticket: MpSupportTicket = {
    id: Date.now(),
    ticketNo: 'CS-' + day + '-' + suffix,
    source: input.source,
    topic: input.topic,
    phone: input.phone,
    content: input.content,
    status: 'open',
    handlerName: '已登记至客服部',
    handleNote: '',
    handledAt: null,
    createdAt: now.toISOString(),
  };
  const next = [ticket].concat(readLocalTickets()).slice(0, 30);
  try {
    wx.setStorageSync(LOCAL_TICKETS_KEY, next);
  } catch {
    // 存储空间不足时忽略持久化，仅内存返回
  }
  return ticket;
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
