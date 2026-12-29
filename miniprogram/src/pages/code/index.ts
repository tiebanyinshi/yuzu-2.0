// 会员码页（双页签）：
//   · 「会员码」页签：门店系统签发，每 60 秒换一次（前一分钟的也认），到前台出示认人；
//   · 「到店领礼核销码」页签：直连门店系统 /v1/coupons 真实持久化核销券码（Code128B/C 条形码 + ISO 二维码），严禁本地编造假码。
// 打开时调亮屏幕、不息屏，离开时恢复原来的亮度并清理码数据（离开后才回来的亮度回调不再调亮）。
import type { MpMe, MpMemberCode } from '../../../../src/shared/mp';
import { isApiError, isOffline, member, messageOf } from '../../utils/api';
import { drawBarcode } from '../../utils/barcode';
import { groupCode } from '../../utils/format';
import { fetchServerGifts } from '../../utils/member-perks';
import type { MemberGiftItem } from '../../utils/member-perks';
import { drawQr, encodeCode, encodeDigits } from '../../utils/qr';

type CodeTab = 'member' | 'gift';
type GiftState = 'loading' | 'ready' | 'unbound' | 'offline' | 'error';

const QR_RPX = 440;
const GIFT_BAR_W_RPX = 500;
const GIFT_BAR_H_RPX = 90;
const GIFT_QR_RPX = 340;

Page({
  data: {
    activeTab: 'member' as CodeTab,
    state: 'loading' as 'loading' | 'ready' | 'unbound' | 'offline' | 'error',
    message: '',
    digits: '',
    left: 60,
    who: '',
    qrPx: 220,
    /** 到店领礼核销码双页签数据（直连 /v1/coupons 真实券码） */
    giftState: 'loading' as GiftState,
    giftMessage: '',
    gifts: [] as MemberGiftItem[],
    giftIndex: 0,
    giftCurrent: null as MemberGiftItem | null,
    pendingGiftCount: 0,
    giftCanPrev: false,
    giftCanNext: false,
    giftBarW: 250,
    giftBarH: 45,
    giftQrPx: 170,
  },
  timer: 0 as unknown as ReturnType<typeof setInterval> | 0,
  refreshAt: 0,
  busy: false,
  brightness: -1,
  visible: false,

  onLoad(options?: { tab?: string }) {
    let width = 375;
    try {
      width = wx.getWindowInfo().windowWidth || width;
    } catch {
      // 用默认宽度
    }
    this.setData({
      activeTab: options && options.tab === 'gift' ? 'gift' : 'member',
      qrPx: Math.round((QR_RPX * width) / 750),
      giftBarW: Math.round((GIFT_BAR_W_RPX * width) / 750),
      giftBarH: Math.round((GIFT_BAR_H_RPX * width) / 750),
      giftQrPx: Math.round((GIFT_QR_RPX * width) / 750),
    });
    member<MpMe>('GET', '/v1/me')
      .then((me) => {
        if (me.member) this.setData({ who: me.member.name + ' · ' + me.member.grade.label });
      })
      .catch(() => undefined);
  },

  onShow() {
    this.visible = true;
    this.screen(true);
    this.syncGifts();
    this.refresh();
    if (!this.timer) this.timer = setInterval(() => this.tick(), 1000);
  },

  onHide() {
    this.stop();
  },

  onUnload() {
    this.stop();
  },

  stop() {
    this.visible = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = 0;
    this.screen(false);
    this.setData({
      digits: '',
      gifts: [],
      giftCurrent: null,
      pendingGiftCount: 0,
      giftState: 'loading',
    });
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

  onTab(e: WechatMiniprogram.TouchEvent) {
    const tab = String((e.currentTarget.dataset as { tab?: string }).tab || '') as CodeTab;
    if (tab !== 'member' && tab !== 'gift') return;
    if (tab === this.data.activeTab) return;
    this.setData({ activeTab: tab }, () => {
      if (tab === 'member') {
        if (this.data.state === 'ready' && this.data.digits) {
          this.draw(this.data.digits.replace(/\s/g, ''));
        } else {
          this.refresh();
        }
      } else {
        this.syncGifts();
      }
    });
  },

  async refresh() {
    if (this.busy) return;
    this.busy = true;
    try {
      const c = await member<MpMemberCode>('POST', '/v1/code', {});
      if (!this.visible) {
        this.busy = false;
        return;
      }
      let ms = Date.parse(c.expiresAt) - Date.now();
      if (!isFinite(ms) || ms < 5000 || ms > c.refreshSeconds * 1000) ms = c.refreshSeconds * 1000;
      this.refreshAt = Date.now() + ms;
      this.setData({ state: 'ready', digits: groupCode(c.code), left: Math.ceil(ms / 1000) }, () => {
        if (this.data.activeTab === 'member') this.draw(c.code);
      });
    } catch (e) {
      this.refreshAt = Date.now() + 15000;
      if (this.visible) {
        if (isApiError(e) && e.code === 'MP_NOT_BOUND') this.setData({ state: 'unbound', digits: '' });
        else this.setData({ state: isOffline(e) ? 'offline' : 'error', message: messageOf(e), digits: '' });
      }
    }
    this.busy = false;
  },

  tick() {
    const left = Math.max(0, Math.ceil((this.refreshAt - Date.now()) / 1000));
    if (left !== this.data.left && this.data.state === 'ready') this.setData({ left });
    if (left <= 0) this.refresh();
  },

  draw(code: string) {
    this.createSelectorQuery()
      .select('#qr')
      .fields({ node: true, size: true })
      .exec((res: { node?: WechatMiniprogram.Canvas; width?: number }[]) => {
        const r = res && res[0];
        if (!r || !r.node) return;
        let dpr = 2;
        try {
          dpr = wx.getWindowInfo().pixelRatio || 2;
        } catch {
          // 用 2 倍
        }
        const px = r.width || this.data.qrPx;
        r.node.width = Math.round(px * dpr);
        r.node.height = Math.round(px * dpr);
        const ctx = r.node.getContext('2d');
        ctx.scale(dpr, dpr);
        drawQr(ctx as unknown as Parameters<typeof drawQr>[0], encodeDigits(code), px);
      });
  },

  // ── 到店领礼核销码（门店真实 /v1/coupons）──

  async syncGifts(showToast = false) {
    try {
      const gifts = await fetchServerGifts();
      if (!this.visible) return;
      let idx = this.data.giftIndex;
      if (idx >= gifts.length) idx = Math.max(0, gifts.length - 1);
      const firstUsable = gifts.findIndex((g) => g.usable);
      if (!this.data.giftCurrent && firstUsable >= 0) idx = firstUsable;
      const giftCurrent = gifts[idx] || null;
      const pendingGiftCount = gifts.filter((g) => g.usable).length;

      this.setData(
        {
          giftState: 'ready',
          giftMessage: '',
          gifts,
          giftIndex: idx,
          giftCurrent,
          pendingGiftCount,
          giftCanPrev: idx > 0,
          giftCanNext: idx < gifts.length - 1,
        },
        () => {
          if (this.data.activeTab === 'gift' && giftCurrent) this.drawGiftCodes(giftCurrent);
        },
      );
      if (showToast) wx.showToast({ title: '已同步最新核销状态', icon: 'none' });
    } catch (e) {
      if (!this.visible) return;
      if (isApiError(e) && e.code === 'MP_NOT_BOUND') {
        this.setData({ giftState: 'unbound', giftMessage: '', gifts: [], giftCurrent: null, pendingGiftCount: 0 });
      } else {
        this.setData({
          giftState: isOffline(e) ? 'offline' : 'error',
          giftMessage: messageOf(e),
          gifts: [],
          giftCurrent: null,
          pendingGiftCount: 0,
        });
      }
    }
  },

  drawGiftCodes(gift: MemberGiftItem) {
    const fg = !gift.usable ? '#ACA298' : '#1D1915';
    let dpr = 2;
    try {
      dpr = wx.getWindowInfo().pixelRatio || 2;
    } catch {
      // 默认 2 倍
    }
    this.createSelectorQuery()
      .select('#code-gift-barcode')
      .fields({ node: true, size: true })
      .select('#code-gift-qr')
      .fields({ node: true, size: true })
      .exec((res: { node?: WechatMiniprogram.Canvas; width?: number; height?: number }[]) => {
        const barRes = res && res[0];
        if (barRes && barRes.node) {
          const bw = barRes.width || this.data.giftBarW;
          const bh = barRes.height || this.data.giftBarH;
          barRes.node.width = Math.round(bw * dpr);
          barRes.node.height = Math.round(bh * dpr);
          const bctx = barRes.node.getContext('2d');
          if (bctx) drawBarcode(bctx, gift.code, barRes.node.width, barRes.node.height, fg, '#FFFFFF');
        }
        const qrRes = res && res[1];
        if (qrRes && qrRes.node) {
          const qpx = qrRes.width || this.data.giftQrPx;
          qrRes.node.width = Math.round(qpx * dpr);
          qrRes.node.height = Math.round(qpx * dpr);
          const qctx = qrRes.node.getContext('2d');
          if (qctx) drawQr(qctx, encodeCode(gift.code), qrRes.node.width, fg, '#FFFFFF');
        }
      });
  },

  onGiftPrev() {
    if (!this.data.giftCanPrev) return;
    this.switchGiftIndex(this.data.giftIndex - 1);
  },

  onGiftNext() {
    if (!this.data.giftCanNext) return;
    this.switchGiftIndex(this.data.giftIndex + 1);
  },

  switchGiftIndex(nextIdx: number) {
    const gifts = this.data.gifts;
    if (nextIdx < 0 || nextIdx >= gifts.length) return;
    const giftCurrent = gifts[nextIdx] || null;
    this.setData(
      {
        giftIndex: nextIdx,
        giftCurrent,
        giftCanPrev: nextIdx > 0,
        giftCanNext: nextIdx < gifts.length - 1,
      },
      () => {
        if (giftCurrent) this.drawGiftCodes(giftCurrent);
      },
    );
  },

  onGiftCopy() {
    const c = this.data.giftCurrent;
    if (!c || !c.usable) return;
    wx.setClipboardData({
      data: c.code,
      success: () => wx.showToast({ title: '已复制核销码', icon: 'none' }),
    });
  },

  onGiftRefresh() {
    this.syncGifts(true);
  },

  onOpenGiftFull() {
    const c = this.data.giftCurrent;
    wx.navigateTo({ url: c ? `/pages/gift-verify/index?id=${encodeURIComponent(c.id)}` : '/pages/gift-verify/index' });
  },

  onGoGiftsList() {
    wx.navigateTo({ url: '/pages/member-gifts/index' });
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },

  onBind() {
    wx.switchTab({ url: '/pages/me/index' });
  },
});
