// 我的排班（docs/STAFF_MP.md 第 2.4 节）：按月看每一天上什么班（今天标出来），上下月切换；请假、缺勤、休息照门店系统给的状态写。
// WCP RD-06（与网页一致，1.2.2）：每一天只写班次名或「休」，点开这一天看时间；第二天 00:00 上班的标「今晚」；
// 下面一块「班次信息」默认收起，点开列出这家门店启用的全部班次（名称、上下班、跨天写「次日」、休息段）。
// 接口：GET /api/oa/me/schedule?month=YYYY-MM、GET /api/oa/me/shifts（WCP 网页同一套）。

import type { MySchedule, MyShiftInfo } from '../../../../src/shared/oa';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import type { DayRow, ShiftInfoRow } from '../../utils/attendance';
import { dayRows, shiftInfoRows } from '../../utils/attendance';
import { requireMe, toLogin } from '../../utils/guard';
import { monthLabel, shiftMonth } from '../../utils/month';
import { largeTextOn } from '../../utils/prefs';

Page({
  data: {
    large: false,
    month: '',
    monthText: '',
    state: 'loading',
    error: '',
    rows: [] as DayRow[],
    workDays: 0,
    /** 点开看时间的那一天 */
    selected: '',
    /** 「班次信息」：默认收起，第一次点开才去取 */
    shiftsOpen: false,
    shiftState: 'idle',
    shiftError: '',
    shiftRows: [] as ShiftInfoRow[],
    /** 能给别人排班的（人事、部门经理、被授权的人）：上面给「排班管理」（1.4.0） */
    canManage: false,
  },

  async onShow() {
    this.setData({ large: largeTextOn() });
    const me = await requireMe();
    if (!me) return;
    if (!this.data.month) this.setData({ month: me.today.slice(0, 7) });
    this.setData({ canManage: me.entries.indexOf('scheduleManage') >= 0 });
    this.load();
  },

  onManage() {
    wx.navigateTo({ url: '/pages/schedule-manage/index' });
  },

  async load() {
    const month = this.data.month;
    this.setData({ monthText: monthLabel(month) });
    try {
      const s = await call<MySchedule>('GET', `/oa/me/schedule?month=${month}`);
      // 连点上下月时只认最后一次
      if (month !== this.data.month) return;
      const workDays = s.days.filter((d) => d.items.length > 0).length;
      this.setData({ rows: dayRows(s), workDays, state: workDays ? 'ready' : 'empty', error: '' });
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      if (month === this.data.month) this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  onPrev() {
    this.setData({ month: shiftMonth(this.data.month, -1), state: 'loading' });
    this.load();
  },

  onNext() {
    this.setData({ month: shiftMonth(this.data.month, 1), state: 'loading' });
    this.load();
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },

  /** 点一天：在这一行下面看时间，再点收起 */
  onDay(e: WechatMiniprogram.TouchEvent) {
    const date = String(e.currentTarget.dataset.date || '');
    this.setData({ selected: this.data.selected === date ? '' : date });
  },

  onToggleShifts() {
    const open = !this.data.shiftsOpen;
    this.setData({ shiftsOpen: open });
    if (open && this.data.shiftState !== 'ready') this.loadShifts();
  },

  async loadShifts() {
    this.setData({ shiftState: 'loading', shiftError: '' });
    try {
      const rows = shiftInfoRows(await call<MyShiftInfo[]>('GET', '/oa/me/shifts'));
      this.setData({ shiftRows: rows, shiftState: rows.length ? 'ready' : 'empty' });
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ shiftState: isOffline(e) ? 'offline' : 'error', shiftError: messageOf(e) });
    }
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
});
