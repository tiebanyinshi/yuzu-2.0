// 《会员服务须知》（模块三）：
// 入口放在会员中心和权益详情页；正文用客人会问的问题做小标题，答案紧跟操作入口。
import type { MpHome } from '../../../../src/shared/mp';
import { show } from '../../utils/api';
import { currentThemeStyle } from '../../utils/studio';

Page({
  data: {
    themeStyle: '',
    storePhone: '',
  },

  onLoad() {
    this.setData({ themeStyle: currentThemeStyle() });
    show<MpHome>('/v1/home')
      .then(({ data }) => {
        const home = data.stores.find((s) => s.isHome) || data.stores[0];
        if (home && home.phone) this.setData({ storePhone: home.phone });
      })
      .catch(() => undefined);
  },

  onMyLevel() {
    wx.navigateTo({ url: '/pages/member-level/index' });
  },

  onBenefits() {
    wx.navigateTo({ url: '/pages/benefits/index' });
  },

  onCompare() {
    wx.navigateTo({ url: '/pages/tier-compare/index' });
  },

  onCoupons() {
    wx.navigateTo({ url: '/pages/coupons/index' });
  },

  onCode() {
    wx.navigateTo({ url: '/pages/code/index' });
  },

  onRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },

  onAgreement() {
    wx.navigateTo({ url: '/pages/agreement/index' });
  },

  onContactService() {
    wx.navigateTo({ url: '/pages/support/index' });
  },
});
