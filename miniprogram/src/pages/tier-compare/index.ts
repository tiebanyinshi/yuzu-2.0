// 充值前，五个等级在同一页看全（模块一）：
// L1 云润至 L5 归墟按金额从低到高纵向排布，顶部保留档位导航；支持原页展开全部权益、收起或跳至下一档。
import { RECHARGE_TIERS } from '../../config/membership-catalog';
import type { MembershipTierConfig } from '../../config/membership-catalog';
import { appData } from '../../utils/app-state';
import { currentThemeStyle } from '../../utils/studio';

interface CompareTierItem extends MembershipTierConfig {
  expanded: boolean;
  nextGrade: number | null;
  nextLabel: string;
}

function buildItems(expandedMap: Record<number, boolean>): CompareTierItem[] {
  return RECHARGE_TIERS.map((tier, idx) => {
    const next = RECHARGE_TIERS[idx + 1] || null;
    return {
      ...tier,
      expanded: !!expandedMap[tier.grade],
      nextGrade: next ? next.grade : null,
      nextLabel: next ? `${next.code} ${next.name}` : '',
    };
  });
}

Page({
  data: {
    themeStyle: '',
    activeGrade: 1,
    scrollTarget: '',
    tiers: buildItems({ 1: true }),
  },
  expandedMap: { 1: true } as Record<number, boolean>,

  onLoad(options: { grade?: string }) {
    const targetGrade = Number(options && options.grade);
    if (targetGrade >= 1 && targetGrade <= 5) {
      this.expandedMap = { [targetGrade]: true };
      this.setData({
        themeStyle: currentThemeStyle(),
        activeGrade: targetGrade,
        tiers: buildItems(this.expandedMap),
        scrollTarget: 'tier-' + targetGrade,
      });
    } else {
      this.setData({ themeStyle: currentThemeStyle() });
    }
  },

  onNavTap(e: WechatMiniprogram.TouchEvent) {
    const grade = Number((e.currentTarget.dataset as { grade?: number }).grade);
    if (!grade) return;
    this.expandedMap[grade] = true;
    this.setData({
      activeGrade: grade,
      tiers: buildItems(this.expandedMap),
      scrollTarget: '',
    }, () => {
      this.setData({ scrollTarget: 'tier-' + grade });
    });
  },

  onToggleTier(e: WechatMiniprogram.TouchEvent) {
    const grade = Number((e.currentTarget.dataset as { grade?: number }).grade);
    if (!grade) return;
    this.expandedMap[grade] = !this.expandedMap[grade];
    this.setData({
      activeGrade: grade,
      tiers: buildItems(this.expandedMap),
    });
  },

  onJumpNext(e: WechatMiniprogram.TouchEvent) {
    const nextGrade = Number((e.currentTarget.dataset as { next?: number }).next);
    if (!nextGrade) return;
    this.expandedMap[nextGrade] = true;
    this.setData({
      activeGrade: nextGrade,
      tiers: buildItems(this.expandedMap),
      scrollTarget: '',
    }, () => {
      this.setData({ scrollTarget: 'tier-' + nextGrade });
    });
  },

  onViewLevelPage(e: WechatMiniprogram.TouchEvent) {
    const grade = Number((e.currentTarget.dataset as { grade?: number }).grade);
    const data = appData();
    data.memberLevelGrade = grade || 1;
    data.memberLevelPreview = false;
    wx.switchTab({ url: '/pages/member-level/index' });
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },

  onGoGuide() {
    wx.navigateTo({ url: '/pages/member-guide/index' });
  },
});
