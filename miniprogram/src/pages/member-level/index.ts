// 会籍中心（一级 Tab 3，v0.6.1 华住会范式 × v0.6.2 四层空间景深）：
// 顶部常驻 L0–L5 切换胶囊 + 3D 叠层立体卡 + 双列权益矩阵（亮瓷白已解锁 vs 柔砂虚线待升阶）。
// 作为一级 Tab 页时，onShow 自动消费 appData() 跨页目标等级并刷新真实 /v1/me；未绑定态仍可优雅浏览全档位。
import type { MpHome, MpMe } from '../../../../src/shared/mp';
import {
  MEMBERSHIP_TIERS,
  getTierConfig,
  normalizeToFiveTierGrade,
} from '../../config/membership-catalog';
import type { BenefitActionKind, BenefitStage, CatalogBenefit, MembershipTierConfig } from '../../config/membership-catalog';
import { member, show } from '../../utils/api';
import { appData } from '../../utils/app-state';
import { yuan } from '../../utils/format';
import { currentThemeStyle, refreshStudio } from '../../utils/studio';

interface BenefitView extends CatalogBenefit {
  stageShort: string;
}

interface StageSection {
  key: string;
  title: string;
  isHonor: boolean;
  unlocked: boolean;
  items: BenefitView[];
}

interface NextStageHint {
  nextName: string;
  visitsText: string;
  spendText: string;
  reachedMax: boolean;
  progressPct: number;
}

const TIER_WATERMARKS: Record<number, string> = {
  0: '溪',
  1: '云',
  2: '澜',
  3: '岳',
  4: '海',
  5: '归',
};

function stageRankOf(stageName: string): number {
  if (stageName.indexOf('尊') >= 0) return 2;
  if (stageName.indexOf('享') >= 0) return 1;
  return 0;
}

function buildStageSections(tier: MembershipTierConfig, isMine: boolean, currentRank: number): StageSection[] {
  const order: BenefitStage[] = tier.hasStages ? ['入档即享', '享阶可享', '尊阶可享'] : ['入档即享'];
  return order
    .map((stage) => {
      const items: BenefitView[] = tier.benefits
        .filter((b) => b.stage === stage)
        .map((b) => ({ ...b, stageShort: b.stage.slice(0, 2) }));
      const title =
        stage === '入档即享'
          ? tier.grade === 1
            ? '入档即享（本档不分阶）'
            : '入档即享'
          : stage === '享阶可享'
            ? '享阶礼遇'
            : '尊阶礼遇';
      const needRank = stage === '尊阶可享' ? 2 : stage === '享阶可享' ? 1 : 0;
      return {
        key: stage,
        title,
        isHonor: stage === '尊阶可享',
        unlocked: isMine && (!tier.hasStages || currentRank >= needRank),
        items,
      };
    })
    .filter((s) => s.items.length > 0);
}

Page({
  data: {
    themeStyle: '',
    loading: true,
    bound: false,
    allTiers: MEMBERSHIP_TIERS.map((t) => ({
      grade: t.grade,
      code: t.code,
      name: t.name,
      accentColor: t.accentColor,
    })),
    myGrade: 0,
    myLabel: 'L0 青溪',
    myStageName: '',
    myCycleEnd: '',
    viewingGrade: 0,
    isMine: true,
    tier: getTierConfig(0) as MembershipTierConfig,
    tierWatermark: TIER_WATERMARKS[0] || '溪',
    sections: buildStageSections(getTierConfig(0), true, 0) as StageSection[],
    nextStageHint: null as NextStageHint | null,
    storePhone: '',
  },
  requestedGrade: null as number | null,
  hasLoadedOnce: false,
  meData: null as MpMe['member'] | null,

  onLoad(options: { grade?: string; preview?: string }) {
    this.setData({ themeStyle: currentThemeStyle() });
    if (options && options.grade !== undefined && options.grade !== '') {
      const g = Number(options.grade);
      if (g >= 0 && g <= 5) this.requestedGrade = g;
    }
    this.loadStorePhone();
    this.loadMe();
  },

  onShow() {
    this.setData({ themeStyle: currentThemeStyle() });
    refreshStudio().catch(() => undefined);
    const shared = appData();
    if (shared && typeof shared.memberLevelGrade === 'number' && shared.memberLevelGrade >= 0 && shared.memberLevelGrade <= 5) {
      this.requestedGrade = shared.memberLevelGrade;
      shared.memberLevelGrade = null;
      shared.memberLevelPreview = false;
    } else if (shared && shared.memberLevelPreview) {
      shared.memberLevelPreview = false;
    }
    if (this.hasLoadedOnce) this.loadMe();
  },

  onPullDownRefresh() {
    this.loadMe().then(() => wx.stopPullDownRefresh());
  },

  loadStorePhone() {
    show<MpHome>('/v1/home')
      .then(({ data }) => {
        const home = data.stores.find((s) => s.isHome) || data.stores[0];
        if (home && home.phone) this.setData({ storePhone: home.phone });
      })
      .catch(() => undefined);
  },

  async loadMe() {
    let bound = false;
    let myGrade = 0;
    let myStageName = '';
    let myCycleEnd = '';
    this.meData = null;
    try {
      const res = await member<MpMe>('GET', '/v1/me');
      if (res.bound && res.member) {
        bound = true;
        this.meData = res.member;
        myGrade = normalizeToFiveTierGrade(res.member.grade.grade, res.member.grade.gradeName);
        if (myGrade >= 2) {
          myStageName = res.member.grade.tierName ? res.member.grade.tierName + '阶' : '初阶';
        }
        myCycleEnd = res.member.grade.cycleEnd || '';
      }
    } catch {
      // 未绑定或离线时默认按 L0 青溪优雅展示，仍可自由浏览全部六个等级
    }

    const myTier = getTierConfig(myGrade);
    const myLabel = myStageName ? `${myTier.code} ${myTier.name} · ${myStageName}` : `${myTier.code} ${myTier.name}`;
    const targetGrade = this.requestedGrade !== null ? this.requestedGrade : this.hasLoadedOnce ? this.data.viewingGrade : myGrade;
    const consumeRequested = this.requestedGrade !== null;
    this.requestedGrade = null;
    this.hasLoadedOnce = true;

    this.setData({
      loading: false,
      bound,
      myGrade,
      myLabel,
      myStageName,
      myCycleEnd,
    });
    this.renderGrade(consumeRequested ? targetGrade : targetGrade >= 0 && targetGrade <= 5 ? targetGrade : myGrade);
  },

  computeNextStageHint(tier: MembershipTierConfig, isMine: boolean): NextStageHint | null {
    if (!isMine || !tier.hasStages) return null;
    const g = this.meData && this.meData.grade;
    if (g && g.targets) {
      const spend = g.cycleSpendCents || 0;
      if (spend < g.targets.enjoy) {
        const need = Math.max(0, g.targets.enjoy - spend);
        const visits = Math.max(1, Math.ceil(need / 150000));
        const pct = g.targets.enjoy > 0 ? Math.max(8, Math.min(96, Math.round((spend * 100) / g.targets.enjoy))) : 12;
        return {
          nextName: '享阶',
          visitsText: `${visits} 次`,
          spendText: yuan(need),
          reachedMax: false,
          progressPct: pct,
        };
      }
      if (spend < g.targets.honor) {
        const need = Math.max(0, g.targets.honor - spend);
        const visits = Math.max(1, Math.ceil(need / 150000));
        const pct = g.targets.honor > 0 ? Math.max(12, Math.min(96, Math.round((spend * 100) / g.targets.honor))) : 50;
        return {
          nextName: '尊阶',
          visitsText: `${visits} 次`,
          spendText: yuan(need),
          reachedMax: false,
          progressPct: pct,
        };
      }
      return { nextName: '尊阶', visitsText: '', spendText: '', reachedMax: true, progressPct: 100 };
    }
    if (tier.defaultNextStage) {
      return {
        nextName: tier.defaultNextStage.nextName,
        visitsText: `${tier.defaultNextStage.visitsNeed} 次`,
        spendText: yuan(tier.defaultNextStage.spendNeedCents),
        reachedMax: false,
        progressPct: 32,
      };
    }
    return { nextName: '尊阶', visitsText: '', spendText: '', reachedMax: true, progressPct: 100 };
  },

  renderGrade(grade: number) {
    const tier = getTierConfig(grade);
    const isMine = this.data.bound && grade === this.data.myGrade;
    const rank = isMine ? stageRankOf(this.data.myStageName) : 0;
    wx.setNavigationBarTitle({
      title: this.data.bound
        ? isMine
          ? `会籍 · ${tier.code} ${tier.name}`
          : `预览 · ${tier.code} ${tier.name}`
        : `会籍预览 · ${tier.code} ${tier.name}`,
    });
    this.setData({
      viewingGrade: grade,
      isMine,
      tier,
      tierWatermark: TIER_WATERMARKS[tier.grade] || tier.name.slice(0, 1),
      sections: buildStageSections(tier, isMine, rank),
      nextStageHint: this.computeNextStageHint(tier, isMine),
    });
  },

  onSelectGrade(e: WechatMiniprogram.TouchEvent) {
    const grade = Number((e.currentTarget.dataset as { grade?: number }).grade);
    if (Number.isNaN(grade)) return;
    this.renderGrade(grade);
  },

  onBackToMine() {
    this.renderGrade(this.data.myGrade);
  },

  onGoBind() {
    wx.switchTab({ url: '/pages/me/index' });
  },

  onBenefitAction(e: WechatMiniprogram.TouchEvent) {
    const kind = (e.currentTarget.dataset as { kind?: BenefitActionKind }).kind;
    if (kind === 'coupons') wx.navigateTo({ url: '/pages/coupons/index' });
    else if (kind === 'booking') wx.navigateTo({ url: '/pages/booking/index' });
    else if (kind === 'code') wx.navigateTo({ url: '/pages/code/index' });
    else if (kind === 'compare') wx.navigateTo({ url: '/pages/tier-compare/index' });
    else if (kind === 'service') this.onContactService();
  },

  onContactService() {
    wx.navigateTo({ url: '/pages/support/index' });
  },

  onGoCompare() {
    wx.navigateTo({ url: '/pages/tier-compare/index' });
  },

  onGoGuide() {
    wx.navigateTo({ url: '/pages/member-guide/index' });
  },

  onGoRecharge() {
    wx.navigateTo({ url: '/pages/recharge/index' });
  },

  onGoBenefits() {
    wx.navigateTo({ url: '/pages/benefits/index' });
  },
});
