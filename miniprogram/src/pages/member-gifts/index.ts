// 待领取礼遇列表（需求六）：
// 会员关闭充值成功页后，仍可在此查看所有待领取与已领取礼遇；点击任意礼遇直达独立整页核销码。
import { envVersion } from '../../config/env';
import { loadMemberPerks, recordRechargeCompletion } from '../../utils/member-perks';
import type { MemberGiftItem } from '../../utils/member-perks';
import { currentThemeStyle } from '../../utils/studio';

Page({
  data: {
    themeStyle: '',
    tab: 'pending' as 'pending' | 'claimed',
    pendingList: [] as MemberGiftItem[],
    claimedList: [] as MemberGiftItem[],
    currentList: [] as MemberGiftItem[],
    isTrialEnv: false,
  },

  onLoad() {
    this.setData({
      themeStyle: currentThemeStyle(),
      isTrialEnv: envVersion() !== 'release',
    });
  },

  onShow() {
    this.refresh();
  },

  refresh() {
    const perks = loadMemberPerks();
    const pendingList = perks.gifts.filter((g) => g.status === 'pending');
    const claimedList = perks.gifts.filter((g) => g.status === 'claimed');
    const tab = this.data.tab;
    this.setData({
      pendingList,
      claimedList,
      currentList: tab === 'pending' ? pendingList : claimedList,
    });
  },

  onTab(e: WechatMiniprogram.TouchEvent) {
    const tab = (e.currentTarget.dataset as { tab?: 'pending' | 'claimed' }).tab || 'pending';
    this.setData({
      tab,
      currentList: tab === 'pending' ? this.data.pendingList : this.data.claimedList,
    });
  },

  onOpenVerify(e: WechatMiniprogram.TouchEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id || '';
    wx.navigateTo({ url: id ? `/pages/gift-verify/index?id=${encodeURIComponent(id)}` : '/pages/gift-verify/index' });
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },

  /** 体验版便捷演示：无真实充值记录时一键生成首充入档礼遇，直接查看整页核销码 */
  onDemoGrant() {
    recordRechargeCompletion({
      orderNo: 'DEMO' + String(Date.now()).slice(-8),
      prevGrade: 0,
      afterGrade: 2,
      amountCents: 1500000,
      bonusCents: 120000,
      referrerName: '王客户经理',
    });
    this.setData({ tab: 'pending' });
    this.refresh();
    wx.showToast({ title: '已生成演示待领取礼遇', icon: 'none' });
  },
});
