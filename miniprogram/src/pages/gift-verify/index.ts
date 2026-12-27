// 礼遇核销码独立整页（需求六 + 隐奢美学升级版）：
// - 整页高留白布局：品牌印章 → 艺术字礼遇名 → Code128C 条形码 + 核销号与复制 → 大尺寸二维码与左右切换 → 待使用共 N 张胶囊 → 刷新可用券码
// - 打开自动调亮屏幕不息屏，离开恢复；核销后状态变为「已领取」，码置灰并盖「已核销」印章不可复用。
import { envVersion } from '../../config/env';
import { drawBarcode } from '../../utils/barcode';
import { loadMemberPerks, redeemGift, refreshGiftCode } from '../../utils/member-perks';
import type { MemberGiftItem } from '../../utils/member-perks';
import { drawQr, encodeDigits } from '../../utils/qr';
import { currentThemeStyle } from '../../utils/studio';

const BAR_W_RPX = 520;
const BAR_H_RPX = 96;
const QR_RPX = 368;

Page({
  data: {
    themeStyle: '',
    gifts: [] as MemberGiftItem[],
    index: 0,
    current: null as MemberGiftItem | null,
    pendingCount: 0,
    canPrev: false,
    canNext: false,
    barW: 260,
    barH: 48,
    qrPx: 184,
    isTrialEnv: false,
  },
  requestedId: '',
  brightness: -1,
  visible: false,

  onLoad(options: { id?: string }) {
    let width = 375;
    try {
      width = wx.getWindowInfo().windowWidth || width;
    } catch {
      // 默认宽度
    }
    this.requestedId = (options && options.id) || '';
    this.setData({
      themeStyle: currentThemeStyle(),
      barW: Math.round((BAR_W_RPX * width) / 750),
      barH: Math.round((BAR_H_RPX * width) / 750),
      qrPx: Math.round((QR_RPX * width) / 750),
      isTrialEnv: envVersion() !== 'release',
    });
  },

  onShow() {
    this.visible = true;
    this.screen(true);
    this.syncList();
  },

  onHide() {
    this.visible = false;
    this.screen(false);
  },

  onUnload() {
    this.visible = false;
    this.screen(false);
  },

  screen(on: boolean) {
    wx.setKeepScreenOn({ keepScreenOn: on }).catch(() => undefined);
    if (on) {
      wx.getScreenBrightness({
        success: (r) => {
          if (!this.visible) return;
          if (this.brightness < 0) this.brightness = r.value;
          wx.setScreenBrightness({ value: 1 }).catch(() => undefined);
        },
      });
    } else if (this.brightness >= 0) {
      wx.setScreenBrightness({ value: this.brightness }).catch(() => undefined);
      this.brightness = -1;
    }
  },

  syncList() {
    const perks = loadMemberPerks();
    const gifts = perks.gifts;
    let index = this.data.index;
    if (this.requestedId) {
      const found = gifts.findIndex((g) => g.id === this.requestedId);
      if (found >= 0) index = found;
      this.requestedId = '';
    }
    if (index >= gifts.length) index = Math.max(0, gifts.length - 1);
    const current = gifts[index] || null;
    const pendingCount = gifts.filter((g) => g.status === 'pending').length;

    this.setData(
      {
        gifts,
        index,
        current,
        pendingCount,
        canPrev: index > 0,
        canNext: index < gifts.length - 1,
      },
      () => {
        if (current) this.drawCodes(current);
      },
    );
  },

  drawCodes(gift: MemberGiftItem) {
    const isClaimed = gift.status === 'claimed';
    const fg = isClaimed ? '#ACA298' : '#1D1915';
    let dpr = 2;
    try {
      dpr = wx.getWindowInfo().pixelRatio || 2;
    } catch {
      // 默认 2 倍屏
    }

    this.createSelectorQuery()
      .select('#gift-barcode')
      .fields({ node: true, size: true })
      .select('#gift-qr')
      .fields({ node: true, size: true })
      .exec((res: { node?: WechatMiniprogram.Canvas; width?: number; height?: number }[]) => {
        const barRes = res && res[0];
        if (barRes && barRes.node) {
          const bw = barRes.width || this.data.barW;
          const bh = barRes.height || this.data.barH;
          barRes.node.width = Math.round(bw * dpr);
          barRes.node.height = Math.round(bh * dpr);
          const bctx = barRes.node.getContext('2d');
          if (bctx) drawBarcode(bctx, gift.code, barRes.node.width, barRes.node.height, fg, '#FFFFFF');
        }
        const qrRes = res && res[1];
        if (qrRes && qrRes.node) {
          const qpx = qrRes.width || this.data.qrPx;
          qrRes.node.width = Math.round(qpx * dpr);
          qrRes.node.height = Math.round(qpx * dpr);
          const qctx = qrRes.node.getContext('2d');
          if (qctx) drawQr(qctx, encodeDigits(gift.code), qrRes.node.width, fg, '#FFFFFF');
        }
      });
  },

  onPrev() {
    if (!this.data.canPrev) return;
    this.switchIndex(this.data.index - 1);
  },

  onNext() {
    if (!this.data.canNext) return;
    this.switchIndex(this.data.index + 1);
  },

  switchIndex(nextIdx: number) {
    const gifts = this.data.gifts;
    if (nextIdx < 0 || nextIdx >= gifts.length) return;
    const current = gifts[nextIdx] || null;
    this.setData(
      {
        index: nextIdx,
        current,
        canPrev: nextIdx > 0,
        canNext: nextIdx < gifts.length - 1,
      },
      () => {
        if (current) this.drawCodes(current);
      },
    );
  },

  onCopy() {
    const c = this.data.current;
    if (!c || c.status === 'claimed') return;
    wx.setClipboardData({
      data: c.code,
      success: () => wx.showToast({ title: '已复制核销码', icon: 'none' }),
    });
  },

  onRefresh() {
    const c = this.data.current;
    if (!c) return;
    if (c.status === 'claimed') {
      wx.showToast({ title: '该礼遇已核销失效', icon: 'none' });
      return;
    }
    const updated = refreshGiftCode(c.id);
    if (!updated) return;
    this.syncList();
    wx.showToast({ title: '已刷新可用券码', icon: 'none' });
  },

  /** 体验版演示前厅扫码核销，验证核销后状态变更为「已领取」且码立即失效 */
  onDemoRedeem() {
    const c = this.data.current;
    if (!c || c.status === 'claimed') return;
    wx.showModal({
      title: '模拟前厅扫码核销',
      content: `确认核销「${c.name}」？核销后状态立即更新为「已领取」，核销码将失效且不可再次使用。`,
      confirmText: '确认核销',
      success: (r) => {
        if (!r.confirm) return;
        const res = redeemGift(c.id);
        if (res.ok) {
          this.syncList();
          wx.showToast({ title: '已核销，码已失效', icon: 'success' });
        }
      },
    });
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },
});
