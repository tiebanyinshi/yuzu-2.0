// 会籍中心（一级 Tab 3）：
// 顶部常驻门店生效档位（L0–L6）切换胶囊 + 3D 叠层立体卡 + 双列权益与规则矩阵；
// 所有档位名称、门槛、赠金比例与升阶/保级进度均直接对接 /v1/membership-rules 与 /v1/me，离开页面自动清理本人隐私进度。
import type { MpHome, MpMe, MpMembershipRules } from '../../../../src/shared/mp';
import {
  DEFAULT_SERVER_MEMBERSHIP_RULES,
  buildMembershipTiers,
  getTierConfig,
  tierWatermarkOf,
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
  spendText: string;
  reachedMax: boolean;
  progressPct: number;
}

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
      const title = stage === '入档即享' ? '入档即享' : stage === '享阶可享' ? '享阶礼遇' : '尊阶礼遇';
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

const DEFAULT_TIERS = buildMembershipTiers(DEFAULT_SERVER_MEMBERSHIP_RULES);

Page({
  data: {
    themeStyle: '',
    loading: true,
    bound: false,
    allTiers: DEFAULT_TIERS.map((t) => ({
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
    isMine: false,
    tier: getTierConfig(0, DEFAULT_TIERS) as MembershipTierConfig,
    tierWatermark: tierWatermarkOf(0, '青溪'),
    sections: buildStageSections(getTierConfig(0, DEFAULT_TIERS), false, 0) as StageSection[],
    nextStageHint: null as NextStageHint | null,
    storePhone: '',
  },
  requestedGrade: null as number | null,
  hasLoadedOnce: false,
  meData: null as MpMe['member'] | null,
  tiers: DEFAULT_TIERS as MembershipTierConfig[],

  onLoad(options: { grade?: string; preview?: string }) {
    this.setData({ themeStyle: currentThemeStyle() });
    if (options && options.grade !== undefined && options.grade !== '') {
      const g = Number(options.grade);
      if (!Number.isNaN(g) && g >= 0 && g <= 6) this.requestedGrade = Math.trunc(g);
    }
    this.loadStorePhone();
    this.loadMe();
  },

  onShow() {
    this.setData({ themeStyle: currentThemeStyle() });
    refreshStudio().catch(() => undefined);
    const shared = appData();
    const maxGrade = this.tiers.length - 1;
    if (shared && typeof shared.memberLevelGrade === 'number' && shared.memberLevelGrade >= 0 && shared.memberLevelGrade <= maxGrade) {
      this.requestedGrade = Math.trunc(shared.memberLevelGrade);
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

    const [rulesRes, meRes] = await Promise.all([
      show<MpMembershipRules>('/v1/membership-rules').catch(() => null),
      member<MpMe>('GET', '/v1/me').catch(() => null),
    ]);

    if (rulesRes && rulesRes.data && Array.isArray(rulesRes.data.grades) && rulesRes.data.grades.length > 0) {
      this.tiers = buildMembershipTiers(rulesRes.data);
    }
    const maxGrade = this.tiers.length - 1;

    if (meRes && meRes.bound && meRes.member) {
      bound = true;
      this.meData = meRes.member;
      myGrade = Math.max(0, Math.min(maxGrade, Math.trunc(meRes.member.grade.grade)));
      if (myGrade >= 1) {
        myStageName = meRes.member.grade.tierName ? meRes.member.grade.tierName + '阶' : '初阶';
      }
      myCycleEnd = meRes.member.grade.cycleEnd || '';
    }

    const myTier = getTierConfig(myGrade, this.tiers);
    const myLabel = myStageName ? `${myTier.code} ${myTier.name} · ${myStageName}` : `${myTier.code} ${myTier.name}`;
    const targetGrade = this.requestedGrade !== null ? this.requestedGrade : this.hasLoadedOnce ? this.data.viewingGrade : myGrade;
    const consumeRequested = this.requestedGrade !== null;
    this.requestedGrade = null;
    this.hasLoadedOnce = true;

    this.setData({
      loading: false,
      bound,
      allTiers: this.tiers.map((t) => ({
        grade: t.grade,
        code: t.code,
        name: t.name,
        accentColor: t.accentColor,
      })),
      myGrade,
      myLabel,
      myStageName,
      myCycleEnd,
    });
    const clampedTarget = Math.max(0, Math.min(maxGrade, consumeRequested ? targetGrade : targetGrade >= 0 ? targetGrade : myGrade));
    this.renderGrade(clampedTarget);
  },

  computeNextStageHint(tier: MembershipTierConfig, isMine: boolean): NextStageHint | null {
    if (!isMine || !tier.hasStages) return null;
    const g = this.meData && this.meData.grade;
    if (!g || !g.targets) return null;
    const spend = g.cycleSpendCents || 0;
    if (spend < g.targets.enjoy) {
      const need = Math.max(0, g.targets.enjoy - spend);
      const pct = g.targets.enjoy > 0 ? Math.max(4, Math.min(99, Math.round((spend * 100) / g.targets.enjoy))) : 0;
      return {
        nextName: '享阶',
        spendText: yuan(need),
        reachedMax: false,
        progressPct: pct,
      };
    }
    if (spend < g.targets.honor) {
      const need = Math.max(0, g.targets.honor - spend);
      const pct = g.targets.honor > 0 ? Math.max(10, Math.min(99, Math.round((spend * 100) / g.targets.honor))) : 50;
      return {
        nextName: '尊阶',
        spendText: yuan(need),
        reachedMax: false,
        progressPct: pct,
      };
    }
    return { nextName: '尊阶', spendText: '', reachedMax: true, progressPct: 100 };
  },

  renderGrade(grade: number) {
    const tier = getTierConfig(grade, this.tiers);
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
      viewingGrade: tier.grade,
      isMine,
      tier,
      tierWatermark: tierWatermarkOf(tier.grade, tier.name),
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
