// 会员等级与规则总览：
// 档名、累计充值门槛、赠金比例与升阶/保级周期消费门槛均从门店生效规则 /v1/membership-rules 实时生成，确保与后台充值入账算法完全一致。
import type { MpMembershipRules } from '../../../../src/shared/mp';
import { DEFAULT_SERVER_MEMBERSHIP_RULES, buildMembershipTiers } from '../../config/membership-catalog';
import type { MembershipTierConfig } from '../../config/membership-catalog';
import { show } from '../../utils/api';
import { appData } from '../../utils/app-state';
import { currentThemeStyle } from '../../utils/studio';

interface CompareTierItem extends MembershipTierConfig {
  expanded: boolean;
  nextGrade: number | null;
  nextLabel: string;
}

function buildItems(rules: MpMembershipRules, expandedMap: Record<number, boolean>): CompareTierItem[] {
  const list = buildMembershipTiers(rules).slice(1);
  return list.map((tier, idx) => {
    const next = list[idx + 1] || null;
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
    cycleDays: DEFAULT_SERVER_MEMBERSHIP_RULES.cycleDays,
    enjoyPct: DEFAULT_SERVER_MEMBERSHIP_RULES.enjoyPct,
    honorPct: DEFAULT_SERVER_MEMBERSHIP_RULES.honorPct,
    rulesStale: false,
    tiers: buildItems(DEFAULT_SERVER_MEMBERSHIP_RULES, { 1: true }),
  },
  expandedMap: { 1: true } as Record<number, boolean>,
  activeRules: DEFAULT_SERVER_MEMBERSHIP_RULES as MpMembershipRules,

  onLoad(options: { grade?: string }) {
    const targetGrade = Number(options && options.grade);
    const maxGrade = this.activeRules.grades.length - 1;
    if (targetGrade >= 1 && targetGrade <= maxGrade) {
      this.expandedMap = { [targetGrade]: true };
      this.setData({
        themeStyle: currentThemeStyle(),
        activeGrade: targetGrade,
        tiers: buildItems(this.activeRules, this.expandedMap),
        scrollTarget: 'tier-' + targetGrade,
      });
    } else {
      this.setData({ themeStyle: currentThemeStyle() });
    }
    this.loadServerRules();
  },

  onShow() {
    this.loadServerRules();
  },

  async loadServerRules() {
    try {
      const { data, stale } = await show<MpMembershipRules>('/v1/membership-rules');
      if (data && Array.isArray(data.grades) && data.grades.length > 1) {
        this.activeRules = data;
        const maxGrade = data.grades.length - 1;
        const activeGrade = Math.max(1, Math.min(maxGrade, this.data.activeGrade));
        this.setData({
          activeGrade,
          cycleDays: data.cycleDays,
          enjoyPct: data.enjoyPct,
          honorPct: data.honorPct,
          rulesStale: stale,
          tiers: buildItems(data, this.expandedMap),
        });
      }
    } catch {
      // 网关未升级或离线时沿用与后端默认规则一致的兜底表
    }
  },

  onNavTap(e: WechatMiniprogram.TouchEvent) {
    const grade = Number((e.currentTarget.dataset as { grade?: number }).grade);
    if (!grade) return;
    this.expandedMap[grade] = true;
    this.setData(
      {
        activeGrade: grade,
        tiers: buildItems(this.activeRules, this.expandedMap),
        scrollTarget: '',
      },
      () => {
        this.setData({ scrollTarget: 'tier-' + grade });
      },
    );
  },

  onToggleTier(e: WechatMiniprogram.TouchEvent) {
    const grade = Number((e.currentTarget.dataset as { grade?: number }).grade);
    if (!grade) return;
    this.expandedMap[grade] = !this.expandedMap[grade];
    this.setData({
      activeGrade: grade,
      tiers: buildItems(this.activeRules, this.expandedMap),
    });
  },

  onJumpNext(e: WechatMiniprogram.TouchEvent) {
    const nextGrade = Number((e.currentTarget.dataset as { next?: number }).next);
    if (!nextGrade) return;
    this.expandedMap[nextGrade] = true;
    this.setData(
      {
        activeGrade: nextGrade,
        tiers: buildItems(this.activeRules, this.expandedMap),
        scrollTarget: '',
      },
      () => {
        this.setData({ scrollTarget: 'tier-' + nextGrade });
      },
    );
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
