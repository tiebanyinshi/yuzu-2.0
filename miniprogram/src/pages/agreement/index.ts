// 《会员储值服务协议》全文与订单确认记录回看页（模块四）：
// - 从充值确认页打开：阅读全文，返回时保留所选金额
// - 从订单详情 / 余额流水带 orderNo 打开：展示该笔订单当时确认的时间、协议版本与全文快照
import {
  CURRENT_AGREEMENT,
  findOrderAgreementRecord,
  listAgreementRecords,
} from '../../utils/agreement';
import type { AgreementDoc, OrderAgreementRecord } from '../../utils/agreement';
import { yuan } from '../../utils/format';
import { currentThemeStyle } from '../../utils/studio';

interface RecordSummary {
  orderNo: string;
  amountText: string;
  bonusText: string;
  confirmedAt: string;
  version: string;
}

Page({
  data: {
    themeStyle: '',
    doc: CURRENT_AGREEMENT as AgreementDoc,
    fromRecharge: false,
    selectedAmountText: '',
    snapshot: null as RecordSummary | null,
    history: [] as RecordSummary[],
  },

  onLoad(options: { orderNo?: string; from?: string; amountText?: string }) {
    const themeStyle = currentThemeStyle();
    const orderNo = (options && options.orderNo) || '';
    const fromRecharge = !!(options && options.from === 'recharge');
    const selectedAmountText = (options && options.amountText) ? decodeURIComponent(options.amountText) : '';

    const toSummary = (r: OrderAgreementRecord): RecordSummary => ({
      orderNo: r.orderNo,
      amountText: yuan(r.amountCents),
      bonusText: r.bonusCents > 0 ? yuan(r.bonusCents) : '¥0.00',
      confirmedAt: r.confirmedAt,
      version: r.version,
    });

    if (orderNo) {
      const rec = findOrderAgreementRecord(orderNo);
      if (rec) {
        this.setData({
          themeStyle,
          doc: rec.doc,
          fromRecharge: false,
          snapshot: toSummary(rec),
        });
        return;
      }
    }

    const history = !fromRecharge ? listAgreementRecords().map(toSummary) : [];
    this.setData({
      themeStyle,
      doc: CURRENT_AGREEMENT,
      fromRecharge,
      selectedAmountText,
      history,
    });
  },

  onSelectHistory(e: WechatMiniprogram.TouchEvent) {
    const orderNo = (e.currentTarget.dataset as { orderNo?: string }).orderNo || '';
    const rec = findOrderAgreementRecord(orderNo);
    if (!rec) return;
    this.setData({
      doc: rec.doc,
      snapshot: {
        orderNo: rec.orderNo,
        amountText: yuan(rec.amountCents),
        bonusText: rec.bonusCents > 0 ? yuan(rec.bonusCents) : '¥0.00',
        confirmedAt: rec.confirmedAt,
        version: rec.version,
      },
    });
  },

  onBack() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/me/index' }) });
  },
});
