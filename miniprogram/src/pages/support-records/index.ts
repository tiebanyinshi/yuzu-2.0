// 客服部历史咨询与留言工单记录页（仅展示门店系统真实持久化记录，离线时诚实提示，不读取本地假工单）

import type { MpSupportTicket } from '../../../../src/shared/mp';
import { isOffline, messageOf } from '../../utils/api';
import { currentThemeStyle } from '../../utils/studio';
import { canFallbackError, clearLegacyLocalTickets, fetchSupportTickets, formatShortDateTime, ticketStatusLabel, topicLabel } from '../../utils/support';

interface TicketRow extends MpSupportTicket {
  statusText: string;
  topicText: string;
  timeText: string;
}

function decorate(list: MpSupportTicket[]): TicketRow[] {
  return list.map((t) => ({
    ...t,
    statusText: ticketStatusLabel(t.status),
    topicText: topicLabel(t.topic),
    timeText: formatShortDateTime(t.createdAt),
  }));
}

Page({
  data: {
    themeStyle: '',
    loading: true,
    offline: false,
    errorMsg: '',
    tickets: [] as TicketRow[],
  },

  onLoad() {
    clearLegacyLocalTickets();
    this.setData({ themeStyle: currentThemeStyle() });
  },

  onShow() {
    this.load();
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },

  async load() {
    this.setData({ loading: true, offline: false, errorMsg: '' });
    try {
      const list = await fetchSupportTickets();
      this.setData({ loading: false, offline: false, errorMsg: '', tickets: decorate(list) });
    } catch (e) {
      const offline = isOffline(e) || canFallbackError(e);
      this.setData({
        loading: false,
        offline,
        errorMsg: offline ? '门店客服系统暂时连不上，暂时无法读取留言与工单记录，请稍后再试。' : messageOf(e),
        tickets: [],
      });
    }
  },

  onBackToChat() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
      return;
    }
    wx.navigateTo({ url: '/pages/support/index' });
  },
});
