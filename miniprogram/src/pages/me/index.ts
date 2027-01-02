// 我的：绑定会员（MP6：用微信验证过的手机号，对上门店的会员档案才绑；对不上不建会员，MP3）、会员卡（会员体系 v2 的档阶与进度）、
// 余额（本金、赠金）、会员码、充值（线上充值开着时，第二期 2a）、流水、券、解绑与换号。会员相关的数字不存本机，门店连不上时显示「门店系统连接中」。
import type { MpHome, MpMe, MpReminderOptions, MpStore, MpStudioAction } from '../../../../src/shared/mp';
import { appVersion } from '../../config/env';
import { isOffline, member, messageOf, mockUser, mockWechat, show, switchMockUser } from '../../utils/api';
import { appData } from '../../utils/app-state';
import { clearBindPending, dropUnreadableWhenBound, readBindPending, resolveBindPending, sendBind } from '../../utils/bind-pending';
import type { BindOutcome } from '../../utils/bind-pending';
import { cardView } from '../../utils/member-card';
import type { CardView } from '../../utils/member-card';
import { clearLegacyLocalPerks } from '../../utils/member-perks';
import { loadReminders, remindButton, remindHint, remindTap, retryPendingReminders } from '../../utils/reminders';
import type { ReminderTarget } from '../../utils/reminders';
import { currentStudio, currentThemeStyle, refreshStudio, studioAssetUrl, watchStudio } from '../../utils/studio';
import { prepareScreenRender, runMpStudioAction } from '../../utils/studio-style';
import type { RenderScreen } from '../../utils/studio-style';
import { fetchSupportUnread } from '../../utils/support';
import { parkingHelp, parkingStatus } from '../../utils/parking';
import { uuid } from '../../utils/uuid';
import { readStored } from '../../utils/pending-store';

/** 模拟微信（开发版）换人之前要确认完的「结果待确认」记录（绑定的另外处理） */
const MOCK_PENDING_KEYS = ['tq_recharge_pending', 'tq_coupon_pending', 'tq_reminder_pending', 'tq_invite_create_pending', 'tq_invite_claim_pending', 'tq_food_order_pending', 'tq_booking_pending'];

const NO_REMIND = { show: false, set: false, text: '' };

const PHASE2_ME: Record<string, { title: string; desc: string }> = {
  corp: {
    title: 'ToB 企业尊享双身份',
    desc: '企业尊享双身份切换、企业团购报价单与对公专票申请暂未线上开放，请联系前厅或会员管家协助对接。',
  },
  parking: parkingHelp,
};

type State = 'loading' | 'unbound' | 'notmember' | 'pending' | 'unreadable' | 'bound' | 'offline' | 'error';

Page({
  data: {
    themeStyle: '',
    studioScreen: null as RenderScreen | null,
    state: 'loading' as State,
    message: '',
    card: null as CardView | null,
    homeName: '宝安店',
    binding: false,
    mock: false,
    mockUser: '',
    mockPhone: '',
    version: '',
    /** 绑定状态版本号（/v1/me 给的，点绑定时带上）；没读到之前是 -1 */
    bindVersion: -1,
    /** 到期提醒（第三期 3a）：会籍快到期、进补充期当天 */
    remindMember: NO_REMIND,
    remindGrace: NO_REMIND,
    remindHint: '',
    /** 需求五 & 六：是否已解锁官方会员管家联系、待领取礼遇份数 */
    butlerUnlocked: false,
    pendingGifts: 0,
    /** 客服咨询双入口状态（方案 B：未读角标与最新回复摘要） */
    supportOpen: true,
    supportUnread: 0,
    supportSub: '在线实时对话 · 随时一键转人工',
    storePhone: '',
    /** 二期诚实引导底部弹层（企业尊享双身份、免费停车） */
    phase2Open: false,
    phase2Title: '',
    phase2Desc: '',
    parkingInfo: '',
  },
  helpSeq: 0,
  reminders: null as MpReminderOptions | null,
  homeStore: null as MpStore | null,
  stopStudio: null as (() => void) | null,

  onLoad() {
    clearLegacyLocalPerks();
    this.setData({ version: appVersion() });
    this.syncStudio();
    this.stopStudio = watchStudio(() => this.syncStudio());
    refreshStudio().catch(() => undefined);
    show<MpHome>('/v1/home')
      .then(({ data }) => {
        const home = data.stores.filter((s) => s.isHome)[0];
        this.homeStore = home || data.stores[0] || null;
        if (home) this.setData({ homeName: home.name, storePhone: home.phone || '' });
        this.syncStudio();
      })
      .catch(() => undefined);
  },

  onUnload() {
    this.helpSeq++;
    if (this.stopStudio) this.stopStudio();
    this.stopStudio = null;
  },

  onHide() {
    this.onClosePhase2();
  },

  onShow() {
    // 每次进来都重新问一次已发布版面（定时发布到点立即切换），并读最新的余额、券与客服未读；正在绑定（手机号验证的弹窗刚关掉）的等它回来
    refreshStudio().catch(() => undefined);
    this.syncSupportUnread();
    if (!this.data.binding) this.load();
  },

  syncSupportUnread() {
    fetchSupportUnread()
      .then((u) => {
        const sub =
          u.unreadCount > 0 && u.lastReplyPreview
            ? (u.agentName ? u.agentName + '：' : '官方客服：') + u.lastReplyPreview
            : '在线实时对话 · 随时一键转人工';
        this.setData({
          supportOpen: u.open,
          supportUnread: u.unreadCount,
          supportSub: sub,
        });
      })
      .catch(() => undefined);
  },

  onPullDownRefresh() {
    Promise.all([refreshStudio().catch(() => null), this.load()]).then(() => wx.stopPullDownRefresh());
  },

  syncStudio() {
    const active = currentStudio();
    const themeStyle = currentThemeStyle();
    const studioScreen = active
      ? prepareScreenRender(active.doc, 'member', { store: this.homeStore, card: this.data.card }, studioAssetUrl)
      : null;
    this.setData({ themeStyle, studioScreen });
  },

  async load() {
    if (this.data.state === 'offline' || this.data.state === 'error') this.setData({ state: 'loading' });
    const mock = await mockWechat();
    if (mock !== this.data.mock) this.setData({ mock, mockUser: mock ? mockUser() : '' });
    // 上次点绑定时结果不确定：先请门店系统确认，确认之前不显示绑定按钮
    if (readBindPending().state === 'pending') {
      const outcome = await resolveBindPending();
      if (outcome && outcome.kind === 'pending') {
        this.setData({ state: 'pending', message: outcome.message, card: null });
        this.syncStudio();
        return;
      }
      if (outcome && outcome.kind === 'abandoned') wx.showToast({ title: '上次的绑定没有成功，请重新绑定', icon: 'none' });
    }
    try {
      const me = await member<MpMe>('GET', '/v1/me');
      this.setData({ bindVersion: typeof me.bindVersion === 'number' ? me.bindVersion : -1 });
      if (me.bound && me.member) {
        dropUnreadableWhenBound();
        this.setData({
          state: 'bound',
          card: cardView(me.member),
          butlerUnlocked: me.member.grade.grade > 0,
          pendingGifts: me.member.availableCoupons || 0,
        });
        this.syncStudio();
        this.loadReminders();
        return;
      }
      // 没绑定：手机上的记录读不出来（或又有了没确认的）时先不能绑定，读得出来、确认之后才显示绑定按钮
      const now = readBindPending();
      if (now.state === 'unreadable') this.setData({ state: 'unreadable', card: null, butlerUnlocked: false, pendingGifts: 0 });
      else if (now.state === 'pending') this.setData({ state: 'pending', message: '', card: null, butlerUnlocked: false, pendingGifts: 0 });
      else this.setData({ state: this.data.state === 'notmember' ? 'notmember' : 'unbound', card: null, butlerUnlocked: false, pendingGifts: 0 });
      this.syncStudio();
    } catch (e) {
      this.setData({ state: isOffline(e) ? 'offline' : 'error', message: messageOf(e), card: null, butlerUnlocked: false, pendingGifts: 0 });
      this.syncStudio();
    }
  },

  /** 到期提醒：取不到不影响会员卡；L0、在补充期里的不显示会籍提醒；会籍的设好了才显示「进补充期也提醒我」 */
  async loadReminders() {
    const o = await retryPendingReminders().then(loadReminders);
    this.reminders = o;
    const m = o && o.membership;
    if (!o || !m || !m.cycleEnd || m.inGrace) {
      this.setData({ remindMember: NO_REMIND, remindGrace: NO_REMIND, remindHint: '' });
      return;
    }
    const member = remindButton(o, { kind: 'membership', targetDate: m.cycleEnd });
    this.setData({
      remindMember: member,
      remindGrace: member.set ? remindButton(o, { kind: 'grace', targetDate: m.cycleEnd }) : NO_REMIND,
      remindHint: member.show && !member.set ? remindHint(o, 'membership') : '',
    });
  },

  onRemind(e: WechatMiniprogram.TouchEvent) {
    const kind = (e.currentTarget.dataset as { kind?: string }).kind;
    const m = this.reminders && this.reminders.membership;
    if (!m || !m.cycleEnd || (kind !== 'membership' && kind !== 'grace')) return;
    if ((kind === 'membership' ? this.data.remindMember : this.data.remindGrace).set) return;
    const target: ReminderTarget = { kind, targetDate: m.cycleEnd };
    remindTap(this.reminders, target).then((refresh) => {
      if (refresh) this.loadReminders();
    });
  },

  onPhone(e: WechatMiniprogram.CustomEvent<{ code?: string; errMsg?: string }>) {
    const code = e.detail && e.detail.code;
    if (code) {
      this.bind(code);
      return;
    }
    // 顾客点了「拒绝」：什么也不做
    if (e.detail && e.detail.errMsg && /deny|cancel/.test(e.detail.errMsg)) return;
    wx.showToast({ title: '手机号没验证成功，请再试一次', icon: 'none' });
  },

  async bind(phoneCode: string) {
    if (this.data.binding) return;
    // 还没读到绑定状态（页面刚打开、门店连不上）：先读一次，读不到就不发
    if (this.data.bindVersion < 0) {
      await this.load();
      if (this.data.bindVersion < 0) {
        wx.showToast({ title: '门店系统连接中，请稍后再试', icon: 'none' });
        return;
      }
    }
    // 手机上还有没确认的、或记录读不出来：sendBind 不发新的请求，按它的回答显示
    this.setData({ binding: true });
    // 每次点绑定用新的操作编号（手机号验证的 code 只能用一次）；编号先存在手机上，结果不确定时请门店系统确认
    const outcome = await sendBind(phoneCode, uuid(), this.data.bindVersion);
    this.setData({ binding: false });
    await this.after(outcome);
  },

  /** 绑定（或确认）之后：按门店系统的回答显示 */
  async after(outcome: BindOutcome) {
    if (outcome.kind === 'bound') {
      this.setData({ state: 'loading' });
      wx.showToast({ title: '绑定成功', icon: 'success' });
      await this.load();
    } else if (outcome.kind === 'pending') {
      this.setData({ state: 'pending', message: outcome.message, card: null });
      this.syncStudio();
    } else if (outcome.kind === 'unreadable') {
      this.setData({ state: 'unreadable', card: null });
      this.syncStudio();
    } else if (outcome.kind === 'abandoned') {
      this.setData({ state: 'unbound' });
      wx.showModal({ title: '这次没有绑定', content: '刚才网络不好，门店系统确认这次没有绑上，请再点一次绑定。', showCancel: false });
    } else if (outcome.code === 'NOT_MEMBER') {
      this.setData({ state: 'notmember' });
    } else if (outcome.code === 'BIND_STALE') {
      // 打开页面之后在别处绑过或解绑过：按门店系统现在的样子刷新，要绑再点一次
      wx.showToast({ title: '绑定状态刚刚变过，已刷新', icon: 'none' });
      this.setData({ state: 'loading' });
      await this.load();
    } else {
      wx.showModal({ title: '没有绑定', content: outcome.message, showCancel: false });
    }
  },

  /** 「绑定结果待确认」时再确认一次 */
  async onConfirmPending() {
    if (this.data.binding) return;
    this.setData({ binding: true });
    const outcome = await resolveBindPending();
    this.setData({ binding: false });
    if (outcome) await this.after(outcome);
    else await this.load();
  },

  // ── 模拟微信（开发版、体验版连模拟微信的网关时）──

  onMockPhone(e: WechatMiniprogram.Input) {
    this.setData({ mockPhone: e.detail.value });
  },

  onMockBind() {
    const phone = this.data.mockPhone.replace(/\s/g, '');
    if (!/^1\d{10}$/.test(phone)) {
      wx.showToast({ title: '请填 11 位手机号', icon: 'none' });
      return;
    }
    this.bind('mock-phone-' + phone);
  },

  onMockSwitch() {
    // 别的「结果待确认」也属于原来那个模拟微信：换了以后门店系统认不出这些编号，会当成没办（独立审查 3b/3c 的 P3），没确认完不能换
    const left = MOCK_PENDING_KEYS.filter((k) => readStored(k).state !== 'none');
    if (left.length) {
      wx.showModal({
        title: '先确认完再换',
        content: '这个模拟微信还有没确认的操作（充值、领券、提醒、邀请、点餐或预约）。请先打开那一页点「再确认一次」，确认完再换一个微信。',
        showCancel: false,
      });
      return;
    }
    // 待确认的绑定属于原来那个模拟微信：换了就不再替它确认
    clearBindPending();
    this.setData({ mockUser: switchMockUser(), state: 'loading', card: null });
    this.syncStudio();
    this.load();
  },

  onRetryBind() {
    this.setData({ state: 'unbound' });
  },

  onStudioAction(e: WechatMiniprogram.CustomEvent<MpStudioAction>) {
    runMpStudioAction(e && e.detail, {
      store: this.homeStore,
      cardFrozen: !!(this.data.card && this.data.card.frozen),
      currentRoute: 'pages/me/index',
    });
  },

  // ── 菜单 ──

  onCode() {
    if (this.data.card && this.data.card.frozen) {
      wx.showToast({ title: '会员已冻结，会员码用不了，请到前台咨询', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/code/index' });
  },
  onRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },
  onUpsell() {
    if (this.data.card && this.data.card.recharge && !this.data.card.frozen) {
      wx.navigateTo({ url: '/pages/recharge/index' });
      return;
    }
    wx.navigateTo({ url: '/pages/tier-compare/index' });
  },
  onInvite() {
    wx.navigateTo({ url: '/pages/invite/index' });
  },

  onBookings() {
    wx.switchTab({ url: '/pages/trip/index' });
  },

  onTrip() {
    wx.switchTab({ url: '/pages/trip/index' });
  },

  onFood() {
    wx.navigateTo({ url: '/pages/food/index' });
  },

  onBill() {
    wx.navigateTo({ url: '/pages/bill/index' });
  },

  onInviteClaim() {
    wx.navigateTo({ url: '/pages/invite-claim/index' });
  },

  onCouponCenter() {
    wx.navigateTo({ url: '/pages/coupon-center/index' });
  },
  onLedger() {
    wx.navigateTo({ url: '/pages/ledger/index' });
  },
  onBenefits() {
    wx.navigateTo({ url: '/pages/benefits/index' });
  },
  onCompareTiers() {
    wx.navigateTo({ url: '/pages/tier-compare/index' });
  },
  onMemberLevel() {
    const d = appData();
    d.memberLevelGrade = null;
    d.memberLevelPreview = false;
    wx.switchTab({ url: '/pages/member-level/index' });
  },
  onPreviewLevels() {
    const d = appData();
    d.memberLevelGrade = null;
    d.memberLevelPreview = true;
    wx.switchTab({ url: '/pages/member-level/index' });
  },
  onMemberGuide() {
    wx.navigateTo({ url: '/pages/member-guide/index' });
  },
  onAgreement() {
    wx.navigateTo({ url: '/pages/agreement/index' });
  },
  onButler() {
    wx.navigateTo({ url: '/pages/butler/index' });
  },
  onSupport() {
    this.onClosePhase2();
    wx.navigateTo({ url: '/pages/support/index' });
  },
  async onPhase2Tap(e: WechatMiniprogram.TouchEvent) {
    const key = String((e.currentTarget.dataset as { key?: string }).key || '');
    const info = PHASE2_ME[key];
    if (!info) return;
    const seq = ++this.helpSeq;
    const lookup = key === 'parking' && this.data.state === 'bound';
    this.setData({ phase2Open: true, phase2Title: info.title, phase2Desc: info.desc, parkingInfo: lookup ? '正在查询停车权益…' : '' });
    if (lookup) {
      const parkingInfo = await parkingStatus(this.data.bindVersion);
      if (seq === this.helpSeq) this.setData({ parkingInfo });
    }
  },
  onClosePhase2() {
    this.helpSeq++;
    this.setData({ phase2Open: false, parkingInfo: '' });
  },
  onCallStore() {
    const phone = this.data.storePhone;
    if (!phone) {
      this.onSupport();
      return;
    }
    wx.makePhoneCall({ phoneNumber: phone.replace(/[^\d+-]/g, '') }).catch(() => undefined);
  },
  onHold() {
    return;
  },
  onMemberGifts() {
    wx.navigateTo({ url: '/pages/member-gifts/index' });
  },
  onCoupons() {
    wx.navigateTo({ url: '/pages/coupons/index' });
  },
  onPrices() {
    wx.navigateTo({ url: '/pages/prices/index' });
  },
  onGuide() {
    wx.navigateTo({ url: '/pages/guide/index' });
  },
  onUnbind() {
    wx.navigateTo({ url: '/pages/unbind/index' });
  },
  onHome() {
    wx.switchTab({ url: '/pages/home/index' });
  },
});
