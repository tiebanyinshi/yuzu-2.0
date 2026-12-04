// 安保巡场（员工小程序 1.10.0，店主 2026-12-04）：扫码巡场、巡场记录。
// 只有保安部与高级权限部门（总裁、技术支持部、总经办）打得开（门店系统给 patrolHub）；里面扫码、看记录照旧按巡场的规矩（岗位 + 权限）。

import type { HubRow } from '../../utils/hub';
import { HUB_LOCKED, hubView } from '../../utils/hub';
import { requireMe } from '../../utils/guard';
import { openPage } from '../../utils/nav';
import { largeTextOn } from '../../utils/prefs';

Page({
  data: {
    large: false,
    state: 'loading' as 'loading' | 'locked' | 'ready',
    locked: HUB_LOCKED.patrol,
    rows: [] as HubRow[],
    noCard: false,
  },

  onLoad() {
    this.setData({ large: largeTextOn() });
  },

  async onShow() {
    const me = await requireMe();
    if (!me) return;
    const v = hubView('patrol', me.entries);
    if (!v.open) return this.setData({ state: 'locked' });
    this.setData({ state: 'ready', rows: v.rows, noCard: v.noCard });
  },

  async onPullDownRefresh() {
    await this.onShow();
    wx.stopPullDownRefresh();
  },

  onRow(e: WechatMiniprogram.TouchEvent) {
    const page = String((e.currentTarget.dataset as { page: string }).page || '');
    if (page) openPage(page);
  },
});
