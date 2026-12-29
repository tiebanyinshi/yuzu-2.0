// 联系会员管家：
// 储值入档会员可在此查看官方会员管家团队联系方式。
// 若后台已下发正式企微二维码图片，直接展示图片供长按识别；未配置时严禁渲染占位假二维码，明确展示不可用提示并提供在线客服与门店电话替代渠道。
import type { MpHome, MpMe } from '../../../../src/shared/mp';
import { resolveOfficialButler } from '../../config/butler-catalog';
import type { OfficialButlerConfig } from '../../config/butler-catalog';
import { isOffline, member, messageOf, show } from '../../utils/api';
import { currentThemeStyle } from '../../utils/studio';

Page({
  data: {
    themeStyle: '',
    loading: true,
    unlocked: false,
    hasQr: false,
    errorMsg: '',
    storePhone: '',
    butler: resolveOfficialButler() as OfficialButlerConfig,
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

  onShow() {
    this.loadOfficialButler();
  },

  onHide() {
    this.setData({ loading: true, unlocked: false, hasQr: false, errorMsg: '' });
  },

  async loadOfficialButler() {
    let unlocked = false;
    let remoteQrUrl: string | undefined;
    let errorMsg = '';
    try {
      const me = await member<MpMe>('GET', '/v1/me');
      if (me.bound && me.member) {
        unlocked = me.member.grade.grade > 0;
        // 预留：yuzu 后台上线统一官方二维码配置字段后自动读取
        const ext = me.member as unknown as { officialButlerQrUrl?: string };
        if (ext && typeof ext.officialButlerQrUrl === 'string') {
          remoteQrUrl = ext.officialButlerQrUrl;
        }
      }
    } catch (e) {
      errorMsg = isOffline(e) ? '门店系统连接中，暂时无法核验会员等级' : messageOf(e);
    }
    const butler = resolveOfficialButler(remoteQrUrl);
    this.setData({
      loading: false,
      unlocked,
      hasQr: !!butler.wecomQrUrl,
      errorMsg,
      butler,
    });
  },

  onPreviewQr() {
    const b = this.data.butler;
    if (!b.wecomQrUrl) return;
    wx.previewImage({ urls: [b.wecomQrUrl], current: b.wecomQrUrl });
  },

  onGoSupport() {
    wx.navigateTo({ url: '/pages/support/index' });
  },

  onCallStore() {
    const phone = this.data.storePhone;
    if (!phone) {
      this.onGoSupport();
      return;
    }
    wx.makePhoneCall({ phoneNumber: phone.replace(/[^\d+-]/g, '') }).catch(() => undefined);
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },
});
