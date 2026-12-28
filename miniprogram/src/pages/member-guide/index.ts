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
    const phone = this.data.storePhone;
    if (phone) {
      wx.showModal({
        title: '联系会员客服',
        content: `池里宝安店专属会员客服电话：${phone}。已经到店的客人，也可以直接请前厅同事协助。`,
        confirmText: '拨打电话',
        success: (res) => {
          if (res.confirm) wx.makePhoneCall({ phoneNumber: phone });
        },
      });
      return;
    }
    wx.showModal({
      title: '联系会员客服',
      content: '如果您对余额、赠券或预约有疑问，请直接请前厅同事协助，或前往门店礼宾台咨询。',
      showCancel: false,
    });
  },
});
