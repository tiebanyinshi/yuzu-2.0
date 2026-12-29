// 客户端小程序「客服咨询」聊天室（方案 B 全自研闭环）：
// 支持高频问答秒答、自由对话、一键转接客服部人工专员、同步会员档案、发送消费账单/礼遇卡片、
// 非人工时段提交留言单、人工会话 3 秒轻量轮询以及结束后 5 星满意度评价与主管回访。

import type {
  MpHome,
  MpSupportCard,
  MpSupportCardAction,
  MpSupportContextCardOption,
  MpSupportFeedback,
  MpSupportMemberSummary,
  MpSupportMode,
  MpSupportSessionView,
  MpSupportTopic,
} from '../../../../src/shared/mp';
import { isApiError, messageOf, show } from '../../utils/api';
import { fetchServerGifts } from '../../utils/member-perks';
import { uncertain } from '../../utils/pending-store';
import { currentThemeStyle } from '../../utils/studio';
import {
  NEGATIVE_RATE_TAGS,
  POSITIVE_RATE_TAGS,
  SUPPORT_TOPICS,
  buildFallbackSession,
  buildLocalBotReply,
  canFallbackError,
  clearLegacyLocalTickets,
  decorateMessages,
  fetchSupportContextCards,
  fetchSupportSession,
  postSupportCancelQueue,
  postSupportClose,
  postSupportFeedback,
  postSupportMessage,
  postSupportRate,
  postSupportTransfer,
  readPendingSupportTicket,
  sendSupportTicket,
  statusHeaderOf,
} from '../../utils/support';
import type { PendingSupportTicket, RenderMessage, SupportTicketDraft } from '../../utils/support';

type SheetKind = '' | 'transfer' | 'leaveMsg' | 'cards';

interface RateTagOption {
  label: string;
  selected: boolean;
}

function buildRateTags(score: number, picked: string[]): RateTagOption[] {
  const pool = score >= 4 ? POSITIVE_RATE_TAGS : NEGATIVE_RATE_TAGS;
  return pool.map((label) => ({ label, selected: picked.indexOf(label) >= 0 }));
}

Page({
  data: {
    themeStyle: '',
    loading: true,
    open: true,
    notice: '',
    fallbackMode: false,
    humanOnline: true,
    humanHours: '10:00–24:00',
    welcomeText: '',
    storePhone: '',
    faqs: [] as { id: string; question: string }[],
    sessionId: 0,
    mode: 'bot' as MpSupportMode,
    queuePosition: 0,
    agentName: '' as string,
    agentCode: '' as string,
    agentAvatar: '服',
    statusTitle: '池里官方客服',
    statusDesc: '24h 智能接待 · 人工 10:00–24:00',
    statusDot: 'online',
    greetName: '尊贵的客人',
    member: null as MpSupportMemberSummary | null,
    messages: [] as RenderMessage[],
    openTicketsCount: 0,
    scrollAnchor: '',
    draft: '',
    sending: false,
    toolboxOpen: false,
    sheet: '' as SheetKind,
    topics: SUPPORT_TOPICS,
    selectedTopic: 'bill' as MpSupportTopic,
    syncProfile: true,
    transferring: false,
    leavePhone: '',
    leaveContent: '',
    leaving: false,
    pendingTicket: null as PendingSupportTicket | null,
    pendingTicketUnreadable: false,
    cardsLoading: false,
    contextCards: [] as MpSupportContextCardOption[],
    showRateCard: false,
    rated: false,
    ratingCallback: false,
    starList: [1, 2, 3, 4, 5],
    rateScore: 5,
    ratePicked: ['响应及时', '解答清晰'] as string[],
    rateTagOptions: buildRateTags(5, ['响应及时', '解答清晰']),
    rateNeedCallback: false,
    ratingSubmitting: false,
  },

  pollTimer: 0 as number,
  polling: false,
  localSeq: 1000,

  onLoad() {
    clearLegacyLocalTickets();
    this.syncPendingTicket();
    this.setData({ themeStyle: currentThemeStyle() });
    show<MpHome>('/v1/home')
      .then(({ data }) => {
        const home = data.stores.filter((s) => s.isHome)[0] || data.stores[0];
        if (home && home.phone && !this.data.storePhone) {
          this.setData({ storePhone: home.phone });
        }
      })
      .catch(() => undefined);
  },

  onShow() {
    this.syncPendingTicket();
    this.loadSession(true);
  },

  syncPendingTicket() {
    const r = readPendingSupportTicket();
    if (r.state === 'pending') {
      this.setData({
        pendingTicket: r.pending,
        pendingTicketUnreadable: false,
        selectedTopic: r.pending.topic,
        leavePhone: r.pending.phone,
        leaveContent: r.pending.content,
      });
    } else if (r.state === 'unreadable') {
      this.setData({ pendingTicket: null, pendingTicketUnreadable: true });
    } else {
      this.setData({ pendingTicket: null, pendingTicketUnreadable: false });
    }
  },

  onHide() {
    this.stopPoll();
  },

  onUnload() {
    this.stopPoll();
  },

  stopPoll() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = 0;
    }
  },

  syncPollTimer() {
    const shouldPoll = !this.data.fallbackMode && (this.data.mode === 'queued' || this.data.mode === 'active');
    if (shouldPoll && !this.pollTimer) {
      this.pollTimer = setInterval(() => {
        if (this.polling || this.data.sending) return;
        this.polling = true;
        fetchSupportSession()
          .then((view) => this.applySessionView(view, false))
          .catch(() => undefined)
          .finally(() => {
            this.polling = false;
          });
      }, 3000) as unknown as number;
    } else if (!shouldPoll) {
      this.stopPoll();
    }
  },

  async loadSession(scrollToBottom: boolean) {
    try {
      const view = await fetchSupportSession();
      this.setData({ fallbackMode: false });
      this.applySessionView(view, scrollToBottom);
    } catch (e) {
      if (canFallbackError(e)) {
        const fb = buildFallbackSession(this.data.storePhone);
        this.setData({ fallbackMode: true });
        if (this.data.messages.length === 0) {
          this.applySessionView(fb, scrollToBottom);
        } else {
          this.setData({ loading: false });
          this.syncPollTimer();
        }
        return;
      }
      this.setData({ loading: false, open: false, notice: messageOf(e) });
    }
  },

  applySessionView(view: MpSupportSessionView, forceScroll: boolean) {
    const prevCount = this.data.messages.length;
    const decorated = decorateMessages(view.messages, view.member ? view.member.name : undefined);
    const s = view.session;
    const header = statusHeaderOf(s.mode, view.humanOnline, view.humanHours, s.queuePosition, s.agentName, s.agentCode);
    const greetName = view.member ? view.member.name + '（' + view.member.gradeLabel + '）' : '尊贵的客人';
    const showRateCard = s.mode === 'closed' && !!s.closedAt;
    const nextAnchor = forceScroll || decorated.length > prevCount ? (showRateCard ? 'sp-rate-box' : 'sp-bottom') : '';

    this.setData({
      loading: false,
      open: view.open,
      notice: view.notice,
      humanOnline: view.humanOnline,
      humanHours: view.humanHours,
      welcomeText: view.welcomeText,
      storePhone: view.storePhone || this.data.storePhone,
      faqs: view.faqs,
      sessionId: s.id,
      mode: s.mode,
      queuePosition: s.queuePosition,
      agentName: s.agentName || '',
      agentCode: s.agentCode || '',
      agentAvatar: s.agentName ? s.agentName.charAt(0) : '服',
      statusTitle: header.title,
      statusDesc: header.desc,
      statusDot: header.dotClass,
      greetName,
      member: view.member,
      messages: decorated,
      openTicketsCount: view.openTicketsCount,
      showRateCard,
      rated: s.rated,
      ratingCallback: s.ratingCallback,
      scrollAnchor: nextAnchor,
    });
    this.syncPollTimer();
  },

  scrollBottom() {
    this.setData({ scrollAnchor: '' }, () => {
      this.setData({ scrollAnchor: this.data.showRateCard ? 'sp-rate-box' : 'sp-bottom' });
    });
  },

  appendLocalMessage(role: 'member' | 'bot' | 'staff' | 'system', content: string, card: MpSupportCard | null = null, senderName = '') {
    this.localSeq += 1;
    const added = decorateMessages(
      [
        {
          id: this.localSeq,
          sessionId: this.data.sessionId || 1,
          senderRole: role,
          senderName: senderName || (role === 'member' ? '我' : role === 'bot' ? '池里官方客服' : '系统'),
          content,
          card,
          feedback: null,
          createdAt: new Date().toISOString(),
        },
      ],
      this.data.member ? this.data.member.name : undefined,
    );
    this.setData({ messages: this.data.messages.concat(added) });
    this.scrollBottom();
  },

  onDraftInput(e: WechatMiniprogram.Input) {
    this.setData({ draft: e.detail.value });
  },

  onToggleToolbox() {
    this.setData({ toolboxOpen: !this.data.toolboxOpen });
  },

  onTapFaq(e: WechatMiniprogram.TouchEvent) {
    const ds = e.currentTarget.dataset as { id?: string; q?: string };
    if (!ds.q) return;
    this.sendMessage(ds.q, ds.id);
  },

  onSend() {
    const text = (this.data.draft || '').trim();
    if (!text) return;
    this.sendMessage(text);
  },

  async sendMessage(text: string, faqId?: string, card?: MpSupportCard | null) {
    if (this.data.sending) return;
    this.setData({ draft: '', toolboxOpen: false, sending: true });

    if (this.data.fallbackMode) {
      this.appendLocalMessage('member', text, card || null);
      setTimeout(() => {
        const reply = buildLocalBotReply(text, faqId);
        this.appendLocalMessage('bot', reply.text, reply.card);
        this.setData({ sending: false });
      }, 320);
      return;
    }

    try {
      const res = await postSupportMessage(text, { faqId, card: card || null });
      this.setData({ sending: false });
      this.applySessionView(res.session, true);
    } catch (e) {
      this.setData({ sending: false });
      if (canFallbackError(e)) {
        this.setData({ fallbackMode: true });
        this.appendLocalMessage('member', text, card || null);
        const reply = buildLocalBotReply(text, faqId);
        this.appendLocalMessage('bot', reply.text, reply.card);
        return;
      }
      wx.showToast({ title: messageOf(e), icon: 'none' });
    }
  },

  async onTapFeedback(e: WechatMiniprogram.TouchEvent) {
    const ds = e.currentTarget.dataset as { id?: number; kind?: MpSupportFeedback };
    const id = Number(ds.id);
    const kind = ds.kind;
    if (!id || (kind !== 'helpful' && kind !== 'unhelpful')) return;

    const updated = this.data.messages.map((m) => (m.id === id ? { ...m, feedback: kind } : m));
    this.setData({ messages: updated });

    if (!this.data.fallbackMode) {
      postSupportFeedback(id, kind).catch(() => undefined);
    }
    if (kind === 'unhelpful') {
      this.onOpenTransfer();
    } else {
      wx.showToast({ title: '感谢反馈，很高兴帮到您', icon: 'none' });
    }
  },

  onTapCardAction(e: WechatMiniprogram.TouchEvent) {
    const ds = e.currentTarget.dataset as { action?: MpSupportCardAction; label?: string };
    const action = ds.action || 'none';
    if (action === 'transfer') this.onOpenTransfer();
    else if (action === 'leave_msg') this.onOpenLeaveMsg();
    else if (action === 'open_prices') wx.navigateTo({ url: '/pages/prices/index' });
    else if (action === 'open_gifts') wx.navigateTo({ url: '/pages/member-gifts/index' });
    else if (action === 'open_coupons') wx.navigateTo({ url: '/pages/coupons/index' });
    else if (action === 'open_records') this.onOpenRecords();
    else if (action === 'call_store') this.onCallStore();
    else if (action === 'send_bill') this.onOpenCardPicker();
  },

  onOpenTransfer() {
    if (this.data.mode === 'active') {
      wx.showToast({ title: '当前已在人工专员接待中', icon: 'none' });
      return;
    }
    if (!this.data.humanOnline) {
      this.onOpenLeaveMsg();
      return;
    }
    this.setData({ toolboxOpen: false, sheet: 'transfer' });
  },

  onOpenLeaveMsg() {
    this.syncPendingTicket();
    this.setData({ toolboxOpen: false, sheet: 'leaveMsg' });
  },

  onCloseSheet() {
    this.setData({ sheet: '' });
  },

  onNoop() {
    // 阻止点击半屏抽屉内容冒泡关闭遮罩
  },

  onPickTopic(e: WechatMiniprogram.TouchEvent) {
    const id = (e.currentTarget.dataset as { id?: MpSupportTopic }).id;
    if (id) this.setData({ selectedTopic: id });
  },

  onToggleSyncProfile() {
    this.setData({ syncProfile: !this.data.syncProfile });
  },

  async onConfirmTransfer() {
    if (this.data.transferring) return;
    this.setData({ transferring: true });

    try {
      const res = await postSupportTransfer(this.data.selectedTopic, this.data.syncProfile);
      this.setData({ transferring: false, fallbackMode: false, sheet: res.offHours ? 'leaveMsg' : '' });
      this.applySessionView(res.session, true);
      wx.showToast({
        title: res.offHours ? '当前非人工时段，可留言回电' : '已进入客服部人工排队',
        icon: 'none',
      });
    } catch (e) {
      this.setData({ transferring: false });
      if (uncertain(e)) {
        this.setData({ fallbackMode: true, sheet: '' });
        this.showOfflineActionModal('转接结果待确认', '网络或门店连接中断，暂时无法确认是否已进入人工排队。');
        return;
      }
      if (isApiError(e) && (e.code === 'NOT_FOUND' || e.status === 404)) {
        this.setData({ fallbackMode: true, sheet: '' });
        this.showOfflineActionModal('暂未开放线上转人工', '当前网关暂未同步客服转人工接口，本次未发起转接。');
        return;
      }
      wx.showToast({ title: messageOf(e), icon: 'none' });
    }
  },

  async onCancelQueue() {
    if (this.data.fallbackMode) {
      this.setData({ mode: 'bot' });
      return;
    }
    try {
      const view = await postSupportCancelQueue();
      this.applySessionView(view, true);
      wx.showToast({ title: '已取消排队', icon: 'none' });
    } catch (e) {
      wx.showToast({ title: messageOf(e), icon: 'none' });
    }
  },

  onCloseSession() {
    wx.showModal({
      title: '结束本次人工咨询？',
      content: '结束后可对本次客服部服务进行打分，后续有需要随时可以再次发起咨询。',
      confirmText: '结束会话',
      success: (res) => {
        if (!res.confirm) return;
        postSupportClose()
          .then((view) => this.applySessionView(view, true))
          .catch((e) => wx.showToast({ title: messageOf(e), icon: 'none' }));
      },
    });
  },

  onLeavePhoneInput(e: WechatMiniprogram.Input) {
    if (this.data.pendingTicket || this.data.pendingTicketUnreadable) return;
    this.setData({ leavePhone: e.detail.value });
  },

  onLeaveContentInput(e: WechatMiniprogram.Input) {
    if (this.data.pendingTicket || this.data.pendingTicketUnreadable) return;
    this.setData({ leaveContent: e.detail.value });
  },

  async onSubmitLeaveMsg() {
    if (this.data.leaving) return;
    const stored = readPendingSupportTicket();
    if (stored.state === 'unreadable') {
      this.setData({ pendingTicket: null, pendingTicketUnreadable: true });
      this.showPendingUnreadableModal();
      return;
    }

    let draft: SupportTicketDraft;
    if (stored.state === 'pending') {
      this.setData({
        pendingTicket: stored.pending,
        pendingTicketUnreadable: false,
        selectedTopic: stored.pending.topic,
        leavePhone: stored.pending.phone,
        leaveContent: stored.pending.content,
      });
      draft = stored.pending;
    } else {
      const phone = (this.data.leavePhone || '').trim();
      const content = (this.data.leaveContent || '').trim();
      if (phone.length < 6 || phone.indexOf('*') >= 0) {
        wx.showToast({ title: '请填写方便接听的完整联系电话', icon: 'none' });
        return;
      }
      if (content.length < 2) {
        wx.showToast({ title: '请填写您的咨询或反馈内容', icon: 'none' });
        return;
      }
      const source = this.data.humanOnline ? 'callback_request' : 'offline_message';
      draft = { source, topic: this.data.selectedTopic, phone, content };
    }

    this.setData({ leaving: true });
    const outcome = await sendSupportTicket(draft);
    this.setData({ leaving: false });

    if (outcome.kind === 'submitted') {
      this.setData({
        fallbackMode: false,
        sheet: '',
        leaveContent: '',
        pendingTicket: null,
        pendingTicketUnreadable: false,
      });
      wx.showToast({
        title: (outcome.replayed ? '门店已收到留言，工单 ' : '已生成工单 ') + outcome.ticket.ticketNo,
        icon: 'none',
      });
      await this.loadSession(true);
      return;
    }

    if (outcome.kind === 'pending') {
      this.setData({
        fallbackMode: !outcome.rejectedOnReplay,
        pendingTicket: outcome.pending,
        pendingTicketUnreadable: false,
        selectedTopic: outcome.pending.topic,
        leavePhone: outcome.pending.phone,
        leaveContent: outcome.pending.content,
      });
      this.showPendingTicketModal(outcome.message, !!outcome.rejectedOnReplay);
      return;
    }

    if (outcome.kind === 'unreadable') {
      this.setData({ pendingTicket: null, pendingTicketUnreadable: true });
      this.showPendingUnreadableModal();
      return;
    }

    this.setData({ pendingTicket: null, pendingTicketUnreadable: false });
    if (outcome.code === 'NOT_FOUND') {
      this.setData({ fallbackMode: true });
      this.showOfflineActionModal('暂未开放线上留言', '当前网关暂未同步客服留言接口，本次未提交，已为您保留已填内容。');
      return;
    }
    wx.showToast({ title: outcome.message, icon: 'none' });
  },

  showPendingTicketModal(reason: string, rejectedOnReplay: boolean) {
    const phone = this.data.storePhone;
    if (rejectedOnReplay) {
      const tail = phone ? '，或拨打门店电话 ' + phone + ' 核实。' : '，或联系前厅核实。';
      wx.showModal({
        title: '提交结果待确认',
        content: '按原编号重提被门店拒绝（' + reason + '），仍不能断定首次提交是否已生效。已保留原编号与内容，请先到「记录」查看' + tail,
        showCancel: true,
        cancelText: '知道了',
        confirmText: '查看记录',
        success: (res) => {
          if (res.confirm) this.onOpenRecords();
        },
      });
      return;
    }
    const tail = phone ? '，或拨打门店电话 ' + phone + '。' : '。';
    wx.showModal({
      title: '提交结果待确认',
      content: '网络或门店连接中断，暂时无法确认门店是否已收到这条留言。已保留本次原编号与内容，不会重复建单；点击「重新确认提交」将按原编号重提，您也可到「记录」查看' + tail,
      showCancel: true,
      cancelText: '稍后再看',
      confirmText: '重新确认提交',
      success: (res) => {
        if (res.confirm) this.onSubmitLeaveMsg();
      },
    });
  },

  showPendingUnreadableModal() {
    const phone = this.data.storePhone;
    const tail = phone ? '，或拨打门店电话 ' + phone + ' 核实。' : '。';
    wx.showModal({
      title: '待确认记录暂时读不出来',
      content: '手机上有一条尚未确认结果的留言记录暂时读不出来，为避免重复提交，本次未发送。请稍后重试或到「记录」查看' + tail,
      showCancel: true,
      cancelText: '知道了',
      confirmText: '查看记录',
      success: (res) => {
        if (res.confirm) this.onOpenRecords();
      },
    });
  },

  showOfflineActionModal(title: string, reason: string) {
    const phone = this.data.storePhone;
    const tail = phone ? '请稍后重试，或直接拨打门店电话 ' + phone + '。' : '请稍后重试，或到店联系前厅。';
    wx.showModal({
      title,
      content: reason + tail,
      showCancel: !!phone,
      cancelText: '稍后重试',
      confirmText: phone ? '拨打门店电话' : '知道了',
      success: (res) => {
        if (phone && res.confirm) this.onCallStore();
      },
    });
  },

  async onOpenCardPicker() {
    this.setData({ toolboxOpen: false, sheet: 'cards', cardsLoading: true });
    if (this.data.fallbackMode) {
      this.setData({ cardsLoading: false, contextCards: [] });
      return;
    }
    try {
      const list = await fetchSupportContextCards();
      this.setData({ cardsLoading: false, contextCards: list });
    } catch {
      this.setData({ cardsLoading: false, contextCards: [] });
    }
  },

  onSendPickedCard(e: WechatMiniprogram.TouchEvent) {
    const idx = Number((e.currentTarget.dataset as { idx?: number }).idx);
    const item = this.data.contextCards[idx];
    if (!item) return;
    this.setData({ sheet: '' });
    const card: MpSupportCard = {
      kind: 'bill',
      kicker: item.kicker,
      title: item.title,
      desc: item.desc,
    };
    this.sendMessage('帮我核对一下这笔记录：' + item.title, undefined, card);
  },

  async onSendGiftCard() {
    this.setData({ toolboxOpen: false });
    let pendingName = '';
    let pendingDesc = '';
    if (!this.data.fallbackMode) {
      try {
        const list = await fetchServerGifts();
        const usable = list.filter((g) => g.usable)[0];
        if (usable) {
          pendingName = usable.name;
          pendingDesc = usable.source + (usable.validText ? ' · ' + usable.validText : '');
        }
      } catch {
        // 读取券列表失败时发通用礼遇咨询卡
      }
    }
    const card: MpSupportCard = pendingName
      ? {
          kind: 'gift',
          kicker: '发送可用礼券卡片',
          title: pendingName,
          desc: pendingDesc,
          primaryLabel: '打开待领取礼遇',
          primaryAction: 'open_gifts',
        }
      : {
          kind: 'gift',
          kicker: '礼遇核销咨询',
          title: '查询我的会员礼遇与券码',
          desc: '池里宝安店前厅核销使用',
          primaryLabel: '查看我的券',
          primaryAction: 'open_coupons',
        };
    this.sendMessage(pendingName ? '我想咨询这张礼券的使用方式：' + pendingName : '我想咨询会员礼遇与券码怎么使用', 'gift', card);
  },

  onCallStore() {
    this.setData({ toolboxOpen: false });
    const phone = this.data.storePhone;
    if (phone) {
      wx.makePhoneCall({ phoneNumber: phone });
      return;
    }
    wx.showModal({
      title: '门店客服协助',
      content: '暂未获取到门店专线号码，您可直接在本页发消息或提交回电留言，客服部同事将尽快联系您。',
      showCancel: false,
    });
  },

  onOpenRecords() {
    wx.navigateTo({ url: '/pages/support-records/index' });
  },

  // ── 服务结束评价 ──

  onPickStar(e: WechatMiniprogram.TouchEvent) {
    const score = Number((e.currentTarget.dataset as { score?: number }).score);
    if (!score || score < 1 || score > 5) return;
    const nextPicked = score >= 4 ? ['响应及时', '解答清晰'] : ['需进一步核实'];
    this.setData({
      rateScore: score,
      ratePicked: nextPicked,
      rateTagOptions: buildRateTags(score, nextPicked),
      rateNeedCallback: score <= 3,
    });
  },

  onToggleRateTag(e: WechatMiniprogram.TouchEvent) {
    const label = (e.currentTarget.dataset as { label?: string }).label;
    if (!label) return;
    const cur = this.data.ratePicked.slice();
    const i = cur.indexOf(label);
    if (i >= 0) cur.splice(i, 1);
    else cur.push(label);
    this.setData({
      ratePicked: cur,
      rateTagOptions: buildRateTags(this.data.rateScore, cur),
    });
  },

  onToggleRateCallback() {
    this.setData({ rateNeedCallback: !this.data.rateNeedCallback });
  },

  async onSubmitRating() {
    if (this.data.ratingSubmitting || !this.data.sessionId) return;
    this.setData({ ratingSubmitting: true });
    try {
      const cleanPhone = (this.data.leavePhone || '').trim();
      const res = await postSupportRate({
        sessionId: this.data.sessionId,
        score: this.data.rateScore,
        tags: this.data.ratePicked,
        needCallback: this.data.rateScore <= 3 && this.data.rateNeedCallback,
        phone: cleanPhone && cleanPhone.indexOf('*') < 0 ? cleanPhone : undefined,
      });
      this.setData({ ratingSubmitting: false });
      this.applySessionView(res.session, true);
      wx.showToast({
        title: res.callbackTicketNo ? '已安排客服主管回访' : '感谢您的评价',
        icon: 'success',
      });
    } catch (e) {
      this.setData({ ratingSubmitting: false });
      wx.showToast({ title: messageOf(e), icon: 'none' });
    }
  },

  onStartNewConsult() {
    this.setData({ showRateCard: false, mode: 'bot' });
    this.loadSession(true);
  },
});
