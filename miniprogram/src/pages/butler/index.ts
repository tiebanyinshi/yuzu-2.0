// 联系会员管家（需求五变更版）：
// 会员完成注册或登录、阅读并同意《会员储值服务协议》并充值成功后，可在会员中心点击「联系会员管家」，
// 查看管家官方企业微信二维码。所有会员等级统一使用该官方号，由管家团队接待。
// 官方二维码图片由 yuzu 系统后台统一上传和更换，小程序优先展示后台下发图片，未上传前展示体验兜底码。
import type { MpMe } from '../../../../src/shared/mp';
import { resolveOfficialButler } from '../../config/butler-catalog';
import type { OfficialButlerConfig } from '../../config/butler-catalog';
import { normalizeToFiveTierGrade } from '../../config/membership-catalog';
import { member } from '../../utils/api';
import { loadMemberPerks } from '../../utils/member-perks';
import { drawQr, encodeDigits } from '../../utils/qr';
import { currentThemeStyle } from '../../utils/studio';

const QR_RPX = 368;

Page({
  data: {
    themeStyle: '',
    loading: true,
    unlocked: false,
    butler: resolveOfficialButler() as OfficialButlerConfig,
    qrPx: 184,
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
    this.loadOfficialButler();
  },

  async loadOfficialButler() {
    let grade: number | undefined;
    let remoteQrUrl: string | undefined;
    try {
      const me = await member<MpMe>('GET', '/v1/me');
      if (me.bound && me.member) {
        grade = normalizeToFiveTierGrade(me.member.grade.grade, me.member.grade.gradeName);
        // 预留：yuzu 后台上线统一官方二维码配置字段后自动读取
        const ext = me.member as unknown as { officialButlerQrUrl?: string };
        if (ext && typeof ext.officialButlerQrUrl === 'string') {
          remoteQrUrl = ext.officialButlerQrUrl;
        }
      }
    } catch {
      // 未绑定或离线时仍读取本机储值解锁状态
    }
    const perks = loadMemberPerks(grade);
    const butler = resolveOfficialButler(remoteQrUrl);
    const unlocked = perks.butlerUnlocked || (typeof grade === 'number' && grade > 0);
    this.setData(
      {
        loading: false,
        unlocked,
        butler,
      },
      () => {
        if (unlocked && !butler.wecomQrUrl) {
          this.drawOfficialQr(butler.fallbackCode);
        }
      },
    );
  },

  drawOfficialQr(code: string) {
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
    if (b.wecomQrUrl) {
      wx.previewImage({ urls: [b.wecomQrUrl], current: b.wecomQrUrl });
      return;
    }
    wx.showToast({ title: '长按识别二维码，添加会员管家', icon: 'none' });
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },
});
