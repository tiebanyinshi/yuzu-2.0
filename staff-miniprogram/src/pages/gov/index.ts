// 业财法审批（员工小程序 1.5.0，店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）：
// 三个页签——待我审批、我发起的、知会我的（GET /api/gf/docs?box=todo|mine|cc，网页同一套）；下面「发起」选报销、出差、招待、通用事项。
// 用印证照、微信特批、零星采购、合同、付款这些在电脑上的 WCP 后台办。

import type { GfDocCard } from '../../../../src/shared/govflow';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { BOXES, cardRow, NEW_TYPES } from '../../utils/gov';
import type { CardRow, GovBox } from '../../utils/gov';
import { requireMe, toLogin } from '../../utils/guard';
import { largeTextOn } from '../../utils/prefs';

let seq = 0;

Page({
  data: {
    large: false,
    tabs: BOXES,
    box: 'todo' as GovBox,
    state: 'loading',
    error: '',
    rows: [] as CardRow[],
    todoCount: 0,
  },

  onLoad(q: Record<string, string | undefined>) {
    if (q.box === 'mine' || q.box === 'cc' || q.box === 'todo') this.setData({ box: q.box });
    this.setData({ large: largeTextOn() });
  },

  async onShow() {
    const me = await requireMe();
    if (!me) return;
    this.load();
  },

  async load() {
    const my = ++seq;
    const box = this.data.box;
    try {
      const list = await call<GfDocCard[]>('GET', `/gf/docs?box=${box}`);
      if (my !== seq) return;
      const rows = list.map((d) => cardRow(box, d));
      this.setData({ state: rows.length ? 'ready' : 'empty', error: '', rows, todoCount: box === 'todo' ? list.filter((d) => d.canAct).length : this.data.todoCount });
    } catch (e) {
      if (my !== seq) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  onTab(e: WechatMiniprogram.TouchEvent) {
    const box = e.currentTarget.dataset.box as GovBox;
    if (box === this.data.box) return;
    this.setData({ box, state: 'loading', rows: [] });
    this.load();
  },

  onOpen(e: WechatMiniprogram.TouchEvent) {
    wx.navigateTo({ url: `/pages/gov-doc/index?id=${e.currentTarget.dataset.id}` });
  },

  onNew() {
    wx.showActionSheet({
      itemList: NEW_TYPES.map((t) => t.label),
      success: (r) => {
        const t = NEW_TYPES[r.tapIndex];
        if (t) wx.navigateTo({ url: `/pages/gov-new/index?type=${t.type}` });
      },
    });
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
});
