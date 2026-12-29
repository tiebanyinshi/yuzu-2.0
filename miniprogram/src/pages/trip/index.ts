// 行程中心（一级 Tab 2，v0.6.1 华住会范式 × v0.6.2 四层空间景深）：
// 合二为一整合「在店智慧手牌卡」（直连 /v1/food/bill）与「我的预约」（直连 /v1/bookings，支持待确认 / 待到店 / 历史筛选、取消与到店提醒）。
// 二期能力（多人手牌切换、在店一键加钟、0 秒预退房、免费停车录车牌，关联主线 Issue #1083）仅作诚实引导入口，绝不造假数据或假提交。
import type { MpBookingHome, MpFoodBill, MpHome, MpReminderOptions } from '../../../../src/shared/mp';
import { isOffline, latestBindVersion, member, messageOf, show, watchBindVersion } from '../../utils/api';
import { bookingItemView, readBookingPending, resolveBookingPending, sendCancel } from '../../utils/bookings';
import type { BookingItemView, BookingOutcome } from '../../utils/bookings';
import { billLines } from '../../utils/food';
import type { BillLineView } from '../../utils/food';
import { shopTime, yuan } from '../../utils/format';
import { loadReminders, remindButton, remindTap } from '../../utils/reminders';
import { currentThemeStyle, refreshStudio } from '../../utils/studio';
import { uuid } from '../../utils/uuid';

type PageState = 'loading' | 'ready' | 'pending' | 'unreadable' | 'offline' | 'error';
type BookingFilter = 'all' | 'pending' | 'confirmed' | 'history';
type BookingRow = BookingItemView & { remind: { show: boolean; set: boolean; text: string } };

interface Phase2Notice {
  title: string;
  desc: string;
}

const PHASE2_FEATURES: Record<string, Phase2Notice> = {
  bands: {
    title: '多人同行手牌切换',
    desc: '多人关联手牌切换暂未线上开放，请联系前厅或会员管家为您核对同行手牌账单。',
  },
  parking: {
    title: '免费停车录车牌',
    desc: '免费停车线上录车牌暂未线上开放，请离店前联系前厅或会员管家办理停车减免。',
  },
  fastout: {
    title: '0 秒预退房',
    desc: '线上预退房暂未线上开放，请前往前厅出示会员码办理快速结账与开票。',
  },
  extend: {
    title: '在店一键加钟',
    desc: '线上一键加钟暂未线上开放，请联系房内服务人员、前厅或会员管家协助安排加钟。',
  },
};

const NO_REMIND = { show: false, set: false, text: '' };

function filterBookings(rows: BookingRow[], filter: BookingFilter): BookingRow[] {
  if (filter === 'all') return rows;
  if (filter === 'pending') return rows.filter((r) => r.status === 'pending');
  if (filter === 'confirmed') return rows.filter((r) => r.status === 'confirmed');
  return rows.filter((r) => r.status === 'arrived' || r.status === 'cancelled' || r.status === 'no_show');
}

Page({
  data: {
    themeStyle: '',
    state: 'loading' as PageState,
    message: '',
    flying: false,
    bound: false,
    bookingOpen: false,
    canBook: false,
    bookingNotice: '',
    cancelHours: 2,
    homeName: '宝安店',
    storePhone: '',
    /** 在店智慧手牌（直连 /v1/food/bill） */
    billOpen: false,
    billNotice: '',
    tagCode: '',
    checkedInText: '',
    billLines: [] as BillLineView[],
    billTotal: '',
    billExpanded: false,
    /** 我的预约（直连 /v1/bookings） */
    filter: 'pending' as BookingFilter,
    allBookings: [] as BookingRow[],
    filteredBookings: [] as BookingRow[],
    pendingCount: 0,
    confirmedCount: 0,
    historyCount: 0,
    busy: false,
    /** 二期诚实引导弹层 */
    phase2Open: false,
    phase2Title: '',
    phase2Desc: '',
  },
  bindVersion: -1,
  reminders: null as MpReminderOptions | null,
  hasPickedFilter: false,
  shown: true,
  loadSeq: 0,
  stopWatch: null as (() => void) | null,

  onLoad() {
    this.stopWatch = watchBindVersion((v) => this.onBindVersion(v));
    this.setData({ themeStyle: currentThemeStyle() });
    show<MpHome>('/v1/home')
      .then(({ data }) => {
        const home = data.stores.find((s) => s.isHome) || data.stores[0];
        if (home) {
          this.setData({
            homeName: home.name,
            storePhone: home.phone || '',
          });
        }
      })
      .catch(() => undefined);
  },

  onUnload() {
    if (this.stopWatch) this.stopWatch();
    this.stopWatch = null;
    this.shown = false;
    this.loadSeq += 1;
  },

  onShow() {
    this.shown = true;
    this.setData({ themeStyle: currentThemeStyle() });
    refreshStudio().catch(() => undefined);
    if (!this.data.busy) this.load();
  },

  onHide() {
    this.shown = false;
    this.loadSeq += 1;
    this.clearMemberState('loading');
  },

  onBindVersion(v: number) {
    if (this.bindVersion >= 0 && this.bindVersion < v) {
      this.loadSeq += 1;
      this.clearMemberState('loading');
      if (this.shown && !this.data.busy) this.load();
    }
  },

  clearMemberState(nextState?: PageState, message = '') {
    this.bindVersion = -1;
    this.reminders = null;
    const patch: Record<string, unknown> = {
      bound: false,
      bookingOpen: false,
      canBook: false,
      bookingNotice: '',
      billOpen: false,
      billNotice: '',
      tagCode: '',
      checkedInText: '',
      billLines: [] as BillLineView[],
      billTotal: '',
      billExpanded: false,
      allBookings: [] as BookingRow[],
      filteredBookings: [] as BookingRow[],
      pendingCount: 0,
      confirmedCount: 0,
      historyCount: 0,
    };
    if (nextState) {
      patch.state = nextState;
      patch.message = message;
    }
    this.setData(patch);
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },

  async load(retry = false) {
    const seq = ++this.loadSeq;
    if (readBookingPending().state !== 'none') {
      const outcome = await resolveBookingPending();
      if (seq !== this.loadSeq || !this.shown) return;
      if (outcome && this.afterBookingOutcome(outcome)) return;
    }

    try {
      const [billRes, bookingRes, reminders] = await Promise.all([
        member<MpFoodBill>('GET', '/v1/food/bill').catch((e) => {
          if (isOffline(e)) throw e;
          return { open: false, notice: messageOf(e), tagCode: null, checkedInAt: null, lines: [], total: 0 } as MpFoodBill;
        }),
        member<MpBookingHome>('GET', '/v1/bookings'),
        loadReminders(),
      ]);

      if (seq !== this.loadSeq || !this.shown) return;
      if (bookingRes.bindVersion < latestBindVersion()) {
        this.clearMemberState('loading');
        if (!retry) this.load(true);
        return;
      }

      this.bindVersion = bookingRes.bindVersion;
      this.reminders = reminders;

      const allBookings: BookingRow[] = bookingRes.bookings.map((b) => {
        const v = bookingItemView(b);
        const future = v.open && Date.parse(b.startsAt) > Date.now();
        return { ...v, remind: future ? remindButton(reminders, { kind: 'booking', bookingId: b.id }) : NO_REMIND };
      });
      const pendingCount = allBookings.filter((r) => r.status === 'pending').length;
      const confirmedCount = allBookings.filter((r) => r.status === 'confirmed').length;
      const historyCount = allBookings.filter((r) => r.status === 'arrived' || r.status === 'cancelled' || r.status === 'no_show').length;

      let filter = this.data.filter;
      if (!this.hasPickedFilter) {
        if (pendingCount > 0) filter = 'pending';
        else if (confirmedCount > 0) filter = 'confirmed';
        else if (historyCount > 0) filter = 'history';
        else filter = 'pending';
      }

      const lines = billRes.open ? billLines(billRes) : [];

      this.setData({
        state: 'ready',
        message: '',
        bound: bookingRes.bound,
        bookingOpen: bookingRes.open,
        canBook: bookingRes.canBook,
        bookingNotice: (bookingRes.bound ? bookingRes.notice || bookingRes.bookNotice : bookingRes.notice) || '',
        cancelHours: Math.round(bookingRes.rules.cancelLeadMinutes / 60),
        billOpen: billRes.open,
        billNotice: billRes.notice || '',
        tagCode: billRes.tagCode || '',
        checkedInText: billRes.checkedInAt ? shopTime(billRes.checkedInAt) : '',
        billLines: lines,
        billTotal: billRes.open ? yuan(billRes.total) : '',
        filter,
        allBookings,
        filteredBookings: filterBookings(allBookings, filter),
        pendingCount,
        confirmedCount,
        historyCount,
      });
    } catch (e) {
      if (seq !== this.loadSeq || !this.shown) return;
      this.clearMemberState(isOffline(e) ? 'offline' : 'error', messageOf(e));
    }
  },

  onFilter(e: WechatMiniprogram.TouchEvent) {
    const f = String((e.currentTarget.dataset as { filter?: string }).filter || '') as BookingFilter;
    if (f !== 'all' && f !== 'pending' && f !== 'confirmed' && f !== 'history') return;
    this.hasPickedFilter = true;
    this.setData({
      filter: f,
      filteredBookings: filterBookings(this.data.allBookings, f),
    });
  },

  onToggleBillDetail() {
    this.setData({ billExpanded: !this.data.billExpanded });
  },

  onCancel(e: WechatMiniprogram.TouchEvent) {
    const id = Number((e.currentTarget.dataset as { id?: number }).id);
    const row = this.data.allBookings.find((r) => r.id === id);
    if (!row || !row.cancellable || this.data.busy) return;
    wx.showModal({
      title: '取消这个预约？',
      content: row.title + '，' + row.when + '。取消以后这个时段让给别人；要再约请重新预约。',
      confirmText: '取消预约',
      cancelText: '不取消',
      success: (r) => {
        if (r.confirm) this.cancelBooking(id);
      },
    });
  },

  async cancelBooking(id: number) {
    this.setData({ busy: true });
    const out = await sendCancel(id, this.bindVersion, uuid());
    this.setData({ busy: false });
    if (!this.afterBookingOutcome(out)) this.load();
  },

  afterBookingOutcome(out: BookingOutcome): boolean {
    if (out.kind === 'done') {
      wx.showToast({ title: out.action === 'cancel' ? '取消好了' : '上次的预约已经约上了', icon: 'none' });
      return false;
    }
    if (out.kind === 'pending') {
      this.clearMemberState('pending', out.message);
      this.setData({ flying: !!out.flying });
      return true;
    }
    if (out.kind === 'unreadable') {
      this.clearMemberState('unreadable');
      return true;
    }
    if (out.kind === 'abandoned') {
      wx.showToast({ title: out.action === 'cancel' ? '上次的取消没有办，预约还在' : '上次的预约没有约上', icon: 'none' });
      return false;
    }
    if (out.kind === 'earlier') {
      wx.showModal({ title: '这一次还没办', content: out.message, showCancel: false });
      return false;
    }
    wx.showModal({ title: '没有取消', content: out.message, showCancel: false });
    return false;
  },

  async onRemind(e: WechatMiniprogram.TouchEvent) {
    const id = Number((e.currentTarget.dataset as { id?: number }).id);
    const row = this.data.allBookings.find((r) => r.id === id);
    if (!row || row.remind.set) return;
    if (await remindTap(this.reminders, { kind: 'booking', bookingId: id })) this.load();
  },

  onConfirmPending() {
    this.load();
  },

  onNewBooking() {
    wx.navigateTo({ url: '/pages/booking/index' });
  },

  onBookSpace() {
    wx.navigateTo({ url: '/pages/booking/index?kind=space' });
  },

  onFood() {
    wx.navigateTo({ url: '/pages/food/index' });
  },

  onBill() {
    wx.navigateTo({ url: '/pages/bill/index' });
  },

  onCode() {
    wx.navigateTo({ url: '/pages/code/index' });
  },

  onBind() {
    wx.switchTab({ url: '/pages/me/index' });
  },

  onSupport() {
    this.setData({ phase2Open: false });
    wx.navigateTo({ url: '/pages/support/index' });
  },

  onCallStore() {
    const phone = this.data.storePhone;
    if (!phone) {
      this.onSupport();
      return;
    }
    wx.makePhoneCall({ phoneNumber: phone.replace(/[^\d+-]/g, '') }).catch(() => undefined);
  },

  onPhase2Tap(e: WechatMiniprogram.TouchEvent) {
    const key = String((e.currentTarget.dataset as { key?: string }).key || '');
    const info = PHASE2_FEATURES[key];
    if (!info) return;
    this.setData({
      phase2Open: true,
      phase2Title: info.title,
      phase2Desc: info.desc,
    });
  },

  onClosePhase2() {
    this.setData({ phase2Open: false });
  },

  onHold() {
    return;
  },
});
