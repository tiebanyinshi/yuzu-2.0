// 员工食堂（员工小程序 1.10.0，店主 2026-12-04）：扫码核餐、改菜单、最近一星期每一餐的用餐人数。
// 只有出品部与高级权限部门（总裁、技术支持部、总经办）打得开（门店系统给 canteenHub）；别的部门点进来写清楚找谁。

import type { CountTable, HubRow } from '../../utils/hub';
import { countTable, HUB_LOCKED, hubView, loadCanteenCounts } from '../../utils/hub';
import { isApiError, isOffline, messageOf } from '../../utils/api';
import { requireMe, toLogin } from '../../utils/guard';
import { openPage } from '../../utils/nav';
import { largeTextOn } from '../../utils/prefs';

let seq = 0;

Page({
  data: {
    large: false,
    state: 'loading' as 'loading' | 'locked' | 'ready',
    locked: HUB_LOCKED.canteen,
    rows: [] as HubRow[],
    noCard: false,
    countState: 'loading' as 'loading' | 'ready' | 'error' | 'offline',
    countError: '',
    table: null as CountTable | null,
  },

  onLoad() {
    this.setData({ large: largeTextOn() });
  },

  async onShow() {
    const me = await requireMe();
    if (!me) return;
    const v = hubView('canteen', me.entries);
    if (!v.open) return this.setData({ state: 'locked' });
    this.setData({ state: 'ready', rows: v.rows, noCard: v.noCard });
    this.loadCounts();
  },

  async onPullDownRefresh() {
    if (this.data.state === 'ready') await this.loadCounts();
    wx.stopPullDownRefresh();
  },

  async loadCounts() {
    const my = ++seq;
    if (!this.data.table) this.setData({ countState: 'loading' });
    try {
      const c = await loadCanteenCounts();
      if (my !== seq) return;
      this.setData({ countState: 'ready', countError: '', table: countTable(c) });
    } catch (e) {
      if (my !== seq) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      // 门店系统说打不开（换了岗位）：整页改成锁着
      if (isApiError(e) && e.status === 403) return this.setData({ state: 'locked', locked: messageOf(e) });
      this.setData({ countState: isOffline(e) ? 'offline' : 'error', countError: messageOf(e) });
    }
  },

  onRetry() {
    this.loadCounts();
  },

  onRow(e: WechatMiniprogram.TouchEvent) {
    const page = String((e.currentTarget.dataset as { page: string }).page || '');
    if (page) openPage(page);
  },
});
