// 首页（v0.6.1 华住会范式 × v0.6.2 四层空间景深）：
// 沉浸头图 + 三段切角悬浮预订舱（宝安/福田跨店隔离）+ 动态黑胡桃会员资产条/游客破冰双浮卡 + 在店行程动态条
// + 5 宫格金刚区 + 「当季精选」横滑推荐卡（直连真实 /v1/prices）+ 三境漫游 + 门店雅致信息卡 + 右下角悬浮「池里管家」气泡（直达 /pages/support/index）。
// 会员端提醒（RQ-014）防串单防线与工作室版面兜底完整保留。
import type { MpBanner, MpFoodBill, MpHome, MpMe, MpPrices, MpStore, MpStudioAction } from '../../../../src/shared/mp';
import { imageUrl, latestBindVersion, member, messageOf, show, watchBindVersion } from '../../utils/api';
import { appData } from '../../utils/app-state';
import { cardView } from '../../utils/member-card';
import type { CardView } from '../../utils/member-card';
import { navMetrics } from '../../utils/nav';
import { loadNotices, markRead } from '../../utils/notices';
import type { NoticeView } from '../../utils/notices';
import { buildFeaturedPicks } from '../../utils/prices';
import type { FeaturedPick } from '../../utils/prices';
import { yuan } from '../../utils/format';
import { currentStudio, currentThemeStyle, refreshStudio, studioAssetUrl, watchStudio } from '../../utils/studio';
import { prepareScreenRender, runMpStudioAction, screenUsesMemberField } from '../../utils/studio-style';
import type { RenderScreen } from '../../utils/studio-style';
import { fetchSupportUnread } from '../../utils/support';

type Banner = MpBanner & { src: string };
type BookTab = 'technician' | 'space' | 'instore';
const HERO_RPX = 620;

Page({
  data: {
    themeStyle: '',
    studioScreen: null as RenderScreen | null,
    statusBar: 20,
    bar: 44,
    capsuleRight: 96,
    /** 滚过版头后导航栏变成暖石宣纸底、黑字标志 */
    solid: false,
    status: 'loading' as 'loading' | 'ready' | 'error',
    message: '',
    stale: false,
    stores: [] as MpStore[],
    storeIndex: 0,
    store: null as MpStore | null,
    homeName: '',
    actCount: 0,
    banners: [] as Banner[],
    current: 0,
    heroImage: '',
    /** 首页悬浮预订舱分段：约技师/SPA、约派对包房、在店/行程 */
    bookTab: 'technician' as BookTab,
    /** 动态会员资产条（已绑定真实资产 / 未绑定显示破冰双卡） */
    memberBound: false,
    homeCard: null as CardView | null,
    /** 在店动态提示条（真实 /v1/food/bill） */
    inStoreOpen: false,
    inStoreTag: '',
    inStoreTotal: '',
    /** 「当季精选」横滑推荐卡（真实 /v1/prices） */
    featuredPicks: [] as FeaturedPick[],
    /** 右下角悬浮「池里管家」未读角标 */
    supportOpen: true,
    supportUnread: 0,
    /** 会员端提醒：弹着的几条；有券的提醒时多一个「看我的券」 */
    notices: [] as NoticeView[],
    noticeOpen: false,
    noticeCoupon: false,
  },
  heroPx: 300,
  noticeAt: 0,
  noticeBusy: false,
  dismissed: [] as number[],
  noticeVersion: -1,
  noticeAgain: false,
  noticeRound: 0,
  noticeShown: true,
  stopWatch: null as (() => void) | null,
  stopStudio: null as (() => void) | null,
  studioCard: null as CardView | null,
  studioCardVersion: -1,
  homeMemberVersion: -1,

  onLoad() {
    this.stopWatch = watchBindVersion((v) => this.onBindVersion(v));
    this.syncStudio();
    this.stopStudio = watchStudio(() => {
      this.syncStudio();
      this.maybeLoadStudioMember();
    });
    const n = navMetrics();
    let width = 375;
    try {
      width = wx.getWindowInfo().windowWidth || width;
    } catch {
      // 用默认宽度
    }
    this.heroPx = (HERO_RPX * width) / 750 - n.statusBar - n.bar;
    this.setData({ statusBar: n.statusBar, bar: n.bar, capsuleRight: n.capsuleRight });
    refreshStudio().catch(() => undefined);
    this.load();
    this.maybeLoadStudioMember();
  },

  onUnload() {
    if (this.stopWatch) this.stopWatch();
    if (this.stopStudio) this.stopStudio();
    this.stopWatch = null;
    this.stopStudio = null;
    this.noticeShown = false;
  },

  onShow() {
    this.noticeShown = true;
    refreshStudio().catch(() => undefined);
    this.maybeLoadStudioMember();
    if (this.data.status === 'ready') {
      this.loadHomeMember();
      this.loadFeaturedPrices();
      this.syncSupportUnread();
    }
    if (Date.now() - this.noticeAt > 30000) this.loadNotices();
  },

  onHide() {
    const pending = this.data.noticeOpen || this.noticeBusy;
    this.noticeShown = false;
    this.noticeRound += 1;
    if (this.studioCard) {
      this.studioCard = null;
      this.studioCardVersion = -1;
      this.syncStudio();
    }
    if (this.data.memberBound || this.data.inStoreOpen) {
      this.homeMemberVersion = -1;
      this.setData({ memberBound: false, homeCard: null, inStoreOpen: false, inStoreTag: '', inStoreTotal: '' });
    }
    if (this.data.noticeOpen) this.setData({ noticeOpen: false, notices: [], noticeCoupon: false });
    if (pending) this.noticeAt = 0;
  },

  onBindVersion(v: number) {
    if (this.studioCard && this.studioCardVersion < v) {
      this.studioCard = null;
      this.studioCardVersion = -1;
      this.syncStudio();
      if (this.noticeShown) this.maybeLoadStudioMember();
    }
    if (this.data.memberBound && this.homeMemberVersion < v) {
      this.homeMemberVersion = -1;
      this.setData({ memberBound: false, homeCard: null, inStoreOpen: false, inStoreTag: '', inStoreTotal: '' });
      if (this.noticeShown && this.data.status === 'ready') this.loadHomeMember();
    }
    if (!this.data.noticeOpen || this.noticeVersion >= v) return;
    this.setData({ noticeOpen: false, notices: [], noticeCoupon: false });
    if (!this.noticeBusy) this.loadNotices();
  },

  onPullDownRefresh() {
    Promise.all([
      refreshStudio().catch(() => null),
      this.load(),
      this.maybeLoadStudioMember(),
      this.loadFeaturedPrices(),
      this.syncSupportUnread(),
    ]).then(() => wx.stopPullDownRefresh());
  },

  async loadNotices(retry = false) {
    if (!this.noticeShown) {
      this.noticeAt = 0;
      return;
    }
    if (this.noticeBusy) {
      this.noticeAgain = true;
      return;
    }
    this.noticeBusy = true;
    this.noticeAt = Date.now();
    const round = this.noticeRound;
    let stale = false;
    try {
      const got = await loadNotices();
      if (round !== this.noticeRound || !this.noticeShown) {
        this.noticeAt = 0;
        return;
      }
      if (got === null) return;
      if (got.bindVersion !== null && got.bindVersion < latestBindVersion()) {
        stale = true;
        return;
      }
      const notices = got.bindVersion === null ? [] : got.notices.filter((n) => this.dismissed.indexOf(n.id) < 0);
      this.noticeVersion = got.bindVersion === null ? -1 : got.bindVersion;
      this.setData({ notices, noticeOpen: notices.length > 0, noticeCoupon: notices.some((n) => n.coupon) });
    } finally {
      this.noticeBusy = false;
      const again = this.noticeAgain || (stale && !retry);
      this.noticeAgain = false;
      if (again) this.loadNotices(stale);
    }
  },

  onNoticeOk() {
    const ids = this.data.notices.map((n) => n.id);
    this.setData({ noticeOpen: false, notices: [], noticeCoupon: false });
    this.noticeAt = Date.now();
    this.dismissed = this.dismissed.concat(ids).slice(-100);
    markRead(ids, this.noticeVersion);
  },

  onNoticeCoupons() {
    this.onNoticeOk();
    wx.navigateTo({ url: '/pages/coupons/index' });
  },

  onNoticeHold() {
    return;
  },

  async load() {
    if (!this.data.stores.length) this.setData({ status: 'loading' });
    try {
      const { data, stale } = await show<MpHome>('/v1/home');
      const stores = data.stores;
      const home = stores.filter((s) => s.isHome)[0];
      const keep = this.data.store ? stores.map((s) => s.code).indexOf(this.data.store.code) : -1;
      const storeIndex = keep >= 0 ? keep : Math.max(0, home ? stores.indexOf(home) : 0);
      this.setData({
        status: stores.length ? 'ready' : 'error',
        message: stores.length ? '' : '门店信息正在整理，请稍后再看',
        stale,
        stores,
        homeName: home ? home.name : '本店',
        banners: data.banners.map((b) => ({ ...b, src: imageUrl(b.imageId) })),
        current: 0,
      });
      this.pickStore(storeIndex);
      if (stores.length) {
        this.loadHomeMember();
        this.loadFeaturedPrices();
        this.syncSupportUnread();
      }
    } catch (e) {
      if (this.data.stores.length) wx.showToast({ title: messageOf(e), icon: 'none' });
      else this.setData({ status: 'error', message: messageOf(e) });
    }
  },

  /** 真实拉取当前会员资产与在店手牌动态（失败/离线/未绑定时优雅展示游客破冰双卡，不串单） */
  async loadHomeMember() {
    const round = this.noticeRound;
    try {
      const me = await member<MpMe>('GET', '/v1/me');
      if (!this.noticeShown || round !== this.noticeRound) return;
      if (typeof me.bindVersion === 'number' && me.bindVersion < latestBindVersion()) return;
      if (me.bound && me.member) {
        this.homeMemberVersion = typeof me.bindVersion === 'number' ? me.bindVersion : -1;
        this.setData({ memberBound: true, homeCard: cardView(me.member) });
        this.loadInStoreBanner(round);
      } else {
        this.homeMemberVersion = -1;
        this.setData({ memberBound: false, homeCard: null, inStoreOpen: false, inStoreTag: '', inStoreTotal: '' });
      }
    } catch {
      if (!this.noticeShown || round !== this.noticeRound) return;
      this.homeMemberVersion = -1;
      this.setData({ memberBound: false, homeCard: null, inStoreOpen: false, inStoreTag: '', inStoreTotal: '' });
    }
  },

  async loadInStoreBanner(round: number) {
    try {
      const bill = await member<MpFoodBill>('GET', '/v1/food/bill');
      if (!this.noticeShown || round !== this.noticeRound || !this.data.memberBound) return;
      if (bill.open) {
        this.setData({
          inStoreOpen: true,
          inStoreTag: bill.tagCode || '在店',
          inStoreTotal: yuan(bill.total),
        });
      } else {
        this.setData({ inStoreOpen: false, inStoreTag: '', inStoreTotal: '' });
      }
    } catch {
      if (!this.noticeShown || round !== this.noticeRound) return;
      this.setData({ inStoreOpen: false, inStoreTag: '', inStoreTotal: '' });
    }
  },

  async loadFeaturedPrices() {
    try {
      const { data } = await show<MpPrices>('/v1/prices');
      const featuredPicks = buildFeaturedPicks(data, 6);
      this.setData({ featuredPicks });
    } catch {
      // 取不到价目时不显示推荐横滑轨，不阻断首页
    }
  },

  syncSupportUnread() {
    fetchSupportUnread()
      .then((u) => {
        this.setData({ supportOpen: u.open, supportUnread: u.unreadCount });
      })
      .catch(() => undefined);
  },

  pickStore(index: number) {
    const store = this.data.stores[index] || null;
    if (!store) return;
    const acts = (store.latitude !== null && store.longitude !== null ? 1 : 0) + (store.phone ? 1 : 0) + (store.isHome ? 1 : 0);
    this.setData({ storeIndex: index, store, actCount: acts, heroImage: store.imageId ? imageUrl(store.imageId) : '' });
    this.syncStudio();
  },

  syncStudio() {
    const active = currentStudio();
    const themeStyle = currentThemeStyle();
    const studioScreen = active
      ? prepareScreenRender(active.doc, 'home', { store: this.data.store, card: this.studioCard }, studioAssetUrl)
      : null;
    this.setData({ themeStyle, studioScreen });
  },

  async maybeLoadStudioMember() {
    const active = currentStudio();
    if (!active || !screenUsesMemberField(active.doc.screens.home)) {
      if (this.studioCard) {
        this.studioCard = null;
        this.studioCardVersion = -1;
        this.syncStudio();
      }
      return;
    }
    const round = this.noticeRound;
    try {
      const me = await member<MpMe>('GET', '/v1/me');
      if (!this.noticeShown || round !== this.noticeRound) return;
      if (typeof me.bindVersion === 'number' && me.bindVersion < latestBindVersion()) return;
      this.studioCard = me.bound && me.member ? cardView(me.member) : null;
      this.studioCardVersion = typeof me.bindVersion === 'number' ? me.bindVersion : -1;
      this.syncStudio();
    } catch {
      if (!this.noticeShown || round !== this.noticeRound) return;
      this.studioCard = null;
      this.studioCardVersion = -1;
      this.syncStudio();
    }
  },

  onStudioAction(e: WechatMiniprogram.CustomEvent<MpStudioAction>) {
    runMpStudioAction(e && e.detail, {
      store: this.data.store,
      cardFrozen: !!(this.studioCard && this.studioCard.frozen),
      currentRoute: 'pages/home/index',
    });
  },

  onStore(e: WechatMiniprogram.TouchEvent) {
    this.pickStore(Number(e.currentTarget.dataset.index));
  },

  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const solid = e.scrollTop > this.heroPx;
    if (solid === this.data.solid) return;
    this.setData({ solid });
    wx.setNavigationBarColor({ frontColor: solid ? '#000000' : '#ffffff', backgroundColor: '#EEE8DD' }).catch(() => undefined);
  },

  onBookTab(e: WechatMiniprogram.TouchEvent) {
    const tab = String((e.currentTarget.dataset as { tab?: string }).tab || '') as BookTab;
    if (tab === 'technician' || tab === 'space' || tab === 'instore') {
      this.setData({ bookTab: tab });
    }
  },

  onBookAction() {
    if (!this.data.store || !this.data.store.isHome) {
      this.onSwitchHomeStore();
      return;
    }
    if (this.data.bookTab === 'instore') {
      wx.switchTab({ url: '/pages/trip/index' });
      return;
    }
    const kind = this.data.bookTab === 'space' ? 'space' : 'technician';
    wx.navigateTo({ url: `/pages/booking/index?kind=${kind}` });
  },

  onToggleStore() {
    if (this.data.stores.length < 2) return;
    const next = (this.data.storeIndex + 1) % this.data.stores.length;
    this.pickStore(next);
  },

  onSwitchHomeStore() {
    const homeIdx = this.data.stores.findIndex((s) => s.isHome);
    if (homeIdx >= 0) this.pickStore(homeIdx);
  },

  onBannerChange(e: WechatMiniprogram.SwiperChange) {
    this.setData({ current: e.detail.current });
  },

  onBanner(e: WechatMiniprogram.TouchEvent) {
    const b = this.data.banners[Number(e.currentTarget.dataset.index)];
    if (!b) return;
    if (b.link === 'prices') wx.navigateTo({ url: '/pages/prices/index' });
    else if (b.link === 'guide') wx.navigateTo({ url: '/pages/guide/index' });
    else if (b.link === 'store') wx.pageScrollTo({ selector: '#store', offsetTop: -(this.data.statusBar + this.data.bar + 8), duration: 300 });
  },

  onNavigate() {
    const s = this.data.store;
    if (!s || s.latitude === null || s.longitude === null) return;
    wx.openLocation({ latitude: s.latitude, longitude: s.longitude, name: '汤崎 TOUCHILL ' + s.name, address: s.address, scale: 16 });
  },

  onCall() {
    const s = this.data.store;
    if (!s || !s.phone) return;
    wx.makePhoneCall({ phoneNumber: s.phone.replace(/[^\d+-]/g, '') }).catch(() => undefined);
  },

  onGuide() {
    wx.navigateTo({ url: '/pages/guide/index' });
  },

  onPillar(e: WechatMiniprogram.TouchEvent) {
    const p = String(e.currentTarget.dataset.p);
    if (p === 'experience') {
      wx.navigateTo({ url: '/pages/guide/index' });
      return;
    }
    appData().pricesTab = p === 'taste' ? 'tickets' : 'wellness';
    wx.navigateTo({ url: '/pages/prices/index' });
  },

  onPickFeatured(e: WechatMiniprogram.TouchEvent) {
    const ds = e.currentTarget.dataset as { tab?: string; itemid?: string };
    const itemId = Number(ds.itemid || 0);
    if (ds.tab && ds.tab !== 'tickets' && ds.tab !== 'cat:餐饮' && itemId > 0) {
      wx.navigateTo({ url: `/pages/booking/index?kind=technician&itemId=${itemId}` });
      return;
    }
    if (ds.tab) appData().pricesTab = ds.tab;
    wx.navigateTo({ url: '/pages/prices/index' });
  },

  onCode() {
    wx.navigateTo({ url: '/pages/code/index' });
  },

  onMe() {
    wx.switchTab({ url: '/pages/me/index' });
  },

  onTrip() {
    wx.switchTab({ url: '/pages/trip/index' });
  },

  onBookings() {
    wx.switchTab({ url: '/pages/trip/index' });
  },

  onBill() {
    wx.navigateTo({ url: '/pages/bill/index' });
  },

  onFood() {
    wx.navigateTo({ url: '/pages/food/index' });
  },

  onCoupons() {
    wx.navigateTo({ url: '/pages/coupons/index' });
  },

  onInvite() {
    wx.navigateTo({ url: '/pages/invite/index' });
  },

  onInviteClaim() {
    wx.navigateTo({ url: '/pages/invite-claim/index' });
  },

  onCompareTiers() {
    wx.navigateTo({ url: '/pages/tier-compare/index' });
  },

  onMemberLevel() {
    wx.switchTab({ url: '/pages/member-level/index' });
  },

  onPrices() {
    wx.navigateTo({ url: '/pages/prices/index' });
  },

  onSupport() {
    wx.navigateTo({ url: '/pages/support/index' });
  },

  onContact() {
    if (this.data.store && this.data.store.phone) this.onCall();
    else wx.pageScrollTo({ selector: '#store', offsetTop: -(this.data.statusBar + this.data.bar + 8), duration: 300 });
  },

  onShareAppMessage() {
    return { title: '汤崎 TOUCHILL · 都市新旅生活目的地', path: '/pages/home/index' };
  },

  onShareTimeline() {
    return { title: '汤崎 TOUCHILL · 都市新旅生活目的地' };
  },
});
