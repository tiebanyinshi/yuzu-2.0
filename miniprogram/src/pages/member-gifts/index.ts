// 待领取礼遇列表（直连门店 /v1/coupons 真实持久化券记录，严禁在本地编造未入库礼遇或核销码）：
// 点击任意礼遇直达独立整页核销码，前台可直接扫码或手输核销。
import { isApiError, isOffline, messageOf } from '../../utils/api';
import { fetchServerGifts } from '../../utils/member-perks';
import type { MemberGiftItem } from '../../utils/member-perks';
import { currentThemeStyle } from '../../utils/studio';

type PageState = 'loading' | 'ready' | 'unbound' | 'offline' | 'error';

Page({
  data: {
    themeStyle: '',
    state: 'loading' as PageState,
    message: '',
    tab: 'pending' as 'pending' | 'claimed',
    pendingList: [] as MemberGiftItem[],
    claimedList: [] as MemberGiftItem[],
    currentList: [] as MemberGiftItem[],
  },

  onLoad() {
    this.setData({ themeStyle: currentThemeStyle() });
  },

  onShow() {
    this.refresh();
  },

  onHide() {
    this.setData({ state: 'loading', pendingList: [], claimedList: [], currentList: [] });
  },

  onPullDownRefresh() {
    this.refresh().then(() => wx.stopPullDownRefresh());
  },

  async refresh() {
    try {
      const gifts = await fetchServerGifts();
      const pendingList = gifts.filter((g) => g.status === 'pending');
      const claimedList = gifts.filter((g) => g.status === 'claimed');
      const tab = this.data.tab;
      this.setData({
        state: 'ready',
        message: '',
        pendingList,
        claimedList,
        currentList: tab === 'pending' ? pendingList : claimedList,
      });
    } catch (e) {
      if (isApiError(e) && e.code === 'MP_NOT_BOUND') {
        this.setData({ state: 'unbound', pendingList: [], claimedList: [], currentList: [] });
      } else {
        this.setData({
          state: isOffline(e) ? 'offline' : 'error',
          message: messageOf(e),
          pendingList: [],
          claimedList: [],
          currentList: [],
        });
      }
    }
  },

  onTab(e: WechatMiniprogram.TouchEvent) {
    const tab = (e.currentTarget.dataset as { tab?: 'pending' | 'claimed' }).tab || 'pending';
    this.setData({
      tab,
      currentList: tab === 'pending' ? this.data.pendingList : this.data.claimedList,
    });
  },

  onOpenVerify(e: WechatMiniprogram.TouchEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id || '';
    wx.navigateTo({ url: id ? `/pages/gift-verify/index?id=${encodeURIComponent(id)}` : '/pages/gift-verify/index' });
  },

  onGoBind() {
    wx.switchTab({ url: '/pages/me/index' });
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },
});
