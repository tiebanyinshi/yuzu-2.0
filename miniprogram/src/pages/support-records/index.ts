// 客服部历史咨询与留言工单记录页

import type { MpSupportTicket } from '../../../../src/shared/mp';
import { currentThemeStyle } from '../../utils/studio';
import { canFallbackError, fetchSupportTickets, formatShortDateTime, readLocalTickets, ticketStatusLabel, topicLabel } from '../../utils/support';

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
    tickets: [] as TicketRow[],
  },

  onLoad() {
    this.setData({ themeStyle: currentThemeStyle() });
  },

  onShow() {
    this.load();
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },

  async load() {
    try {
      const list = await fetchSupportTickets();
      this.setData({ loading: false, tickets: decorate(list) });
    } catch (e) {
      if (canFallbackError(e)) {
        this.setData({ loading: false, tickets: decorate(readLocalTickets()) });
        return;
      }
      this.setData({ loading: false, tickets: [] });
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
