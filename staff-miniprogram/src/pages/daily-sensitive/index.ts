// 敏感操作日报（员工小程序 1.11.0，店主 2026-12-04「小程序做一个吧……目前只有总经办及以上还有技术支持部能看」；docs/STAFF_MP.md 第 11.2 节）：
// 按营业日看门票降档、打折、优惠 / 免单、反结账、退项、退款单这类操作——各类几笔、净额、每一笔的时间单号说明。
// 与日结「敏感操作汇总」、每天的日报通知同一份（主线 GET /api/oa/daily-sensitive）；只看不改。
// 不带日期进来看上一个营业日（与日报通知发的那天一致）；通知点开带那天的日期。最近 14 天在上面一排，更早的用「换一天」（最多 92 天）。
// 谁能看由门店系统当场核对：换了岗位的回 403，整页写原因。

import type { DailySensitiveDay } from '../../../../src/shared/daily-sensitive';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { shiftDate } from '../../utils/canteen';
import type { DayChip, ReportView, SensitiveOpsReport } from '../../utils/daily-sensitive';
import { dateOfParam, dayChips, reportView } from '../../utils/daily-sensitive';
import { requireMe, toLogin } from '../../utils/guard';
import { largeTextOn } from '../../utils/prefs';

/** 换日期、下拉刷新撞在一起时只认最新的 */
let seq = 0;

Page({
  data: {
    large: false,
    state: 'loading' as 'loading' | 'locked' | 'ready' | 'error' | 'offline',
    error: '',
    locked: '',
    /** 现在看的营业日；空的是「上一个营业日」，由门店系统定 */
    date: '',
    /** 能选的最近一天（上一个营业日）与最早一天 */
    latest: '',
    earliest: '',
    view: null as ReportView | null,
    chips: [] as DayChip[],
    days: [] as DailySensitiveDay[],
  },

  onLoad(q: Record<string, string | undefined>) {
    this.setData({ large: largeTextOn(), date: dateOfParam(q.date) });
  },

  async onShow() {
    if (!(await requireMe())) return;
    this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },

  async load() {
    const my = ++seq;
    const date = this.data.date;
    try {
      const r = await call<SensitiveOpsReport>('GET', `/oa/daily-sensitive${date ? `?date=${date}` : ''}`);
      if (my !== seq) return;
      const latest = this.data.latest || (date ? '' : r.date);
      this.setData({ state: 'ready', error: '', date: r.date, latest, view: reportView(r), chips: dayChips(this.data.days, r.date) });
      if (!this.data.days.length) this.loadDays();
    } catch (e) {
      if (my !== seq) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      if (isApiError(e) && e.status === 403) return this.setData({ state: 'locked', locked: messageOf(e) });
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  /** 最近 14 天每天几笔（上面一排）；没取到不要紧，照样能用「换一天」 */
  async loadDays() {
    try {
      const { days } = await call<{ days: DailySensitiveDay[] }>('GET', '/oa/daily-sensitive/days?limit=14');
      if (!days.length) return;
      const latest = days[0]!.date;
      this.setData({ days, latest, earliest: shiftDate(latest, -91), chips: dayChips(days, this.data.date) });
    } catch {
      // 下拉刷新会再取
    }
  },

  onChip(e: WechatMiniprogram.BaseEvent) {
    const date = String(e.currentTarget.dataset.date);
    if (date === this.data.date) return;
    this.setData({ date, state: 'loading', chips: dayChips(this.data.days, date) });
    this.load();
  },

  onDate(e: WechatMiniprogram.PickerChange) {
    this.setData({ date: String(e.detail.value), state: 'loading' });
    this.load();
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },
});
