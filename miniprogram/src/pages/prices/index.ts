// 价目表：门票（按票种单价展示）与价目表项目（按分类，各档价格），直接读门店系统的价目表，后台改价这里跟着变；
// 项目介绍与图片在后台「微信小程序 → 项目介绍」补。
import type { MpPrices } from '../../../../src/shared/mp';
import { imageUrl, messageOf, show } from '../../utils/api';
import { appData } from '../../utils/app-state';
import type { PriceRow, PriceTab } from '../../utils/prices';
import { resolveTab, rowsOf, tabsOf } from '../../utils/prices';

Page({
  data: {
    status: 'loading' as 'loading' | 'ready' | 'error',
    message: '',
    stale: false,
    tabs: [] as PriceTab[],
    tab: '',
    title: '',
    tiers: '',
    rows: [] as PriceRow[],
  },
  prices: null as MpPrices | null,

  onLoad() {
    this.load();
  },

  onShow() {
    // 首页的 TASTE、WELLNESS 跳过来时打开对应的分类
    const want = appData().pricesTab;
    appData().pricesTab = null;
    if (want) this.wanted = want;
    if (this.prices && this.wanted) {
      const key = resolveTab(this.data.tabs, this.wanted);
      this.wanted = null;
      if (key) this.pick(key);
    }
  },
  wanted: null as string | null,

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },

  async load() {
    if (!this.prices) this.setData({ status: 'loading' });
    try {
      const { data, stale } = await show<MpPrices>('/v1/prices');
      this.prices = data;
      const tabs = tabsOf(data);
      const wanted = resolveTab(tabs, this.wanted);
      this.wanted = null;
      const keep = tabs.some((t) => t.key === this.data.tab) ? this.data.tab : '';
      const key = wanted || keep || (tabs[0] ? tabs[0].key : '');
      this.setData({ status: tabs.length ? 'ready' : 'error', message: tabs.length ? '' : '价目表正在整理，请到前台咨询', stale, tabs });
      if (key) this.pick(key);
    } catch (e) {
      if (this.prices) wx.showToast({ title: messageOf(e), icon: 'none' });
      else this.setData({ status: 'error', message: messageOf(e) });
    }
  },

  pick(key: string) {
    if (!this.prices) return;
    const tab = this.data.tabs.filter((t) => t.key === key)[0];
    const { rows, tiers } = rowsOf(this.prices, key, imageUrl);
    this.setData({ tab: key, title: tab ? tab.label : '', tiers, rows });
  },

  onTab(e: WechatMiniprogram.TouchEvent) {
    this.pick(String(e.currentTarget.dataset.key));
  },

  onImage(e: WechatMiniprogram.TouchEvent) {
    const src = String(e.currentTarget.dataset.src);
    wx.previewImage({ urls: [src], current: src });
  },

  onBook(e: WechatMiniprogram.TouchEvent) {
    const ds = e.currentTarget.dataset as { itemid?: string; category?: string };
    const itemId = Number(ds.itemid || 0);
    if (ds.category === '餐饮') {
      wx.navigateTo({ url: '/pages/food/index' });
      return;
    }
    const url = itemId > 0 ? `/pages/booking/index?kind=technician&itemId=${itemId}` : '/pages/booking/index?kind=technician';
    wx.navigateTo({ url });
  },

  onShareAppMessage() {
    return { title: '汤崎 TOUCHILL · 价目表', path: '/pages/prices/index' };
  },
});
