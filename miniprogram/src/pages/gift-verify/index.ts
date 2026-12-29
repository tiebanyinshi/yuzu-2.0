// 礼遇核销码独立整页（直连门店 /v1/coupons 真实持久化券码与核销状态）：
// - 条形码（Code 128B/C）与二维码（ISO Alphanumeric/Numeric）均编码门店系统真实持久化券码，前台可直接扫码核销；
// - 刷新操作实时回查门店系统状态，严禁在本地编造或篡改核销码与核销状态；
// - 打开自动调亮屏幕不息屏，离开恢复并清理内存态。
import { isApiError, isOffline, messageOf } from '../../utils/api';
import { drawBarcode } from '../../utils/barcode';
import { fetchServerGifts } from '../../utils/member-perks';
import type { MemberGiftItem } from '../../utils/member-perks';
import { drawQr, encodeCode } from '../../utils/qr';
import { currentThemeStyle } from '../../utils/studio';

const BAR_W_RPX = 520;
const BAR_H_RPX = 96;
const QR_RPX = 368;

type PageState = 'loading' | 'ready' | 'unbound' | 'offline' | 'error';

Page({
  data: {
    themeStyle: '',
    state: 'loading' as PageState,
    message: '',
    gifts: [] as MemberGiftItem[],
    index: 0,
    current: null as MemberGiftItem | null,
    pendingCount: 0,
    canPrev: false,
    canNext: false,
    barW: 260,
    barH: 48,
    qrPx: 184,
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
    this.setData({ state: 'loading', gifts: [], current: null, pendingCount: 0 });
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

  async syncList(showRefreshToast = false) {
    try {
      const gifts = await fetchServerGifts();
      if (!this.visible) return;
      let index = this.data.index;
      if (this.requestedId) {
        const found = gifts.findIndex((g) => g.id === this.requestedId);
        if (found >= 0) index = found;
        this.requestedId = '';
      }
      if (index >= gifts.length) index = Math.max(0, gifts.length - 1);
      const current = gifts[index] || null;
      const pendingCount = gifts.filter((g) => g.usable).length;

      this.setData(
        {
          state: 'ready',
          message: '',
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
      if (showRefreshToast) wx.showToast({ title: '已同步最新核销状态', icon: 'none' });
    } catch (e) {
      if (!this.visible) return;
      if (isApiError(e) && e.code === 'MP_NOT_BOUND') {
        this.setData({ state: 'unbound', gifts: [], current: null, pendingCount: 0 });
      } else {
        this.setData({
          state: isOffline(e) ? 'offline' : 'error',
          message: messageOf(e),
          gifts: [],
          current: null,
          pendingCount: 0,
        });
      }
    }
  },

  drawCodes(gift: MemberGiftItem) {
    const fg = !gift.usable ? '#ACA298' : '#1D1915';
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
          if (qctx) drawQr(qctx, encodeCode(gift.code), qrRes.node.width, fg, '#FFFFFF');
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
    if (!c || !c.usable) return;
    wx.setClipboardData({
      data: c.code,
      success: () => wx.showToast({ title: '已复制核销码', icon: 'none' }),
    });
  },

  onRefresh() {
    this.syncList(true);
  },

  onGoBind() {
    wx.switchTab({ url: '/pages/me/index' });
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },
});
