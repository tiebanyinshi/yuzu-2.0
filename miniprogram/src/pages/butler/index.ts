// 我的管家（需求五）：
// 充值成功后按充值后的会员等级自动分配专属管家；点击展示管家完整姓名和企业微信二维码，
// 提示「长按识别二维码，添加您的专属管家」。
import type { MpMe } from '../../../../src/shared/mp';
import type { ButlerProfile } from '../../config/butler-catalog';
import { normalizeToFiveTierGrade } from '../../config/membership-catalog';
import { member } from '../../utils/api';
import { loadMemberPerks } from '../../utils/member-perks';
import { drawQr, encodeDigits } from '../../utils/qr';
import { currentThemeStyle } from '../../utils/studio';

const QR_RPX = 360;

Page({
  data: {
    themeStyle: '',
    loading: true,
    butler: null as ButlerProfile | null,
    initial: '',
    qrPx: 180,
  },

  onLoad() {
    let width = 375;
    try {
      width = wx.getWindowInfo().windowWidth || width;
    } catch {
      // 使用默认宽度
    }
    this.setData({
      themeStyle: currentThemeStyle(),
      qrPx: Math.round((QR_RPX * width) / 750),
    });
  },

  onShow() {
    this.loadButler();
  },

  async loadButler() {
    let grade: number | undefined;
    try {
      const me = await member<MpMe>('GET', '/v1/me');
      if (me.bound && me.member) {
        grade = normalizeToFiveTierGrade(me.member.grade.grade, me.member.grade.gradeName);
      }
    } catch {
      // 未绑定或离线时仍读取本机已分配状态
    }
    const perks = loadMemberPerks(grade);
    const butler = perks.butler;
    this.setData(
      {
        loading: false,
        butler,
        initial: butler ? butler.name.slice(0, 1) : '',
      },
      () => {
        if (butler && !butler.wecomQrUrl) {
          this.drawWecomQr(butler.wecomCode);
        }
      },
    );
  },

  drawWecomQr(code: string) {
    this.createSelectorQuery()
      .select('#butler-qr')
      .fields({ node: true, size: true })
      .exec((res: { node?: WechatMiniprogram.Canvas; width?: number }[]) => {
        const r = res && res[0];
        if (!r || !r.node) return;
        let dpr = 2;
        try {
          dpr = wx.getWindowInfo().pixelRatio || 2;
        } catch {
          // 默认 2 倍屏
        }
        const px = r.width || this.data.qrPx;
        r.node.width = Math.round(px * dpr);
        r.node.height = Math.round(px * dpr);
        const ctx = r.node.getContext('2d');
        if (!ctx) return;
        drawQr(ctx, encodeDigits(code), r.node.width, '#1D332E', '#FFFFFF');
      });
  },

  onPreviewQr() {
    const b = this.data.butler;
    if (b && b.wecomQrUrl) {
      wx.previewImage({ urls: [b.wecomQrUrl], current: b.wecomQrUrl });
      return;
    }
    wx.showToast({ title: '长按识别二维码添加管家', icon: 'none' });
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },
});
