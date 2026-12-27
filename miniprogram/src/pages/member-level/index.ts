// 会员中心，L0 至 L5 各有一页（模块二）：
// 进入默认打开本人等级页；点「查看其他等级」可预览其余五页，预览时保留「我的等级」标识。
// L0 青溪展示免费注册身份、可用服务、客服入口与「查看储值会员权益」；
// L1 云润不分阶，列出入档即享权益；
// L2 观澜至 L5 归墟按入档即享、享阶、尊阶展示，页首写明当前阶位、会籍有效期及升阶进度（到店次数或累计消费任一达标即可升阶）。
import type { MpHome, MpMe } from '../../../../src/shared/mp';
import {
  MEMBERSHIP_TIERS,
  getTierConfig,
  normalizeToFiveTierGrade,
} from '../../config/membership-catalog';
import type { BenefitActionKind, BenefitStage, CatalogBenefit, MembershipTierConfig } from '../../config/membership-catalog';
import { member, show } from '../../utils/api';
import { yuan } from '../../utils/format';
import { currentThemeStyle } from '../../utils/studio';

interface StageSection {
  key: string;
  title: string;
  isHonor: boolean;
  unlocked: boolean;
  items: CatalogBenefit[];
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
      const items = tier.benefits.filter((b) => b.stage === stage);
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
    showSwitcher: false,
    tier: getTierConfig(0) as MembershipTierConfig,
    tierWatermark: TIER_WATERMARKS[0] || '溪',
    sections: buildStageSections(getTierConfig(0), true, 0) as StageSection[],
    nextStageHint: null as NextStageHint | null,
    storePhone: '',
  },
  requestedGrade: null as number | null,
  meData: null as MpMe['member'] | null,

  onLoad(options: { grade?: string; preview?: string }) {
    this.setData({ themeStyle: currentThemeStyle() });
    if (options && options.grade !== undefined && options.grade !== '') {
      const g = Number(options.grade);
      if (g >= 0 && g <= 5) this.requestedGrade = g;
    }
    if (options && options.preview === '1') {
      this.setData({ showSwitcher: true });
    }
    this.loadStorePhone();
    this.loadMe();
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
    let myGrade = 0;
    let myStageName = '';
    let myCycleEnd = '';
    try {
      const res = await member<MpMe>('GET', '/v1/me');
      if (res.bound && res.member) {
        this.meData = res.member;
        myGrade = normalizeToFiveTierGrade(res.member.grade.grade, res.member.grade.gradeName);
        if (myGrade >= 2) {
          myStageName = res.member.grade.tierName ? res.member.grade.tierName + '阶' : '初阶';
        }
        myCycleEnd = res.member.grade.cycleEnd || '';
      }
    } catch {
      // 未绑定或离线时默认按 L0 青溪展示，仍可自由浏览全部六个等级页
    }

    const myTier = getTierConfig(myGrade);
    const myLabel = myStageName ? `${myTier.code} ${myTier.name} · ${myStageName}` : `${myTier.code} ${myTier.name}`;
    const targetGrade = this.requestedGrade !== null ? this.requestedGrade : myGrade;

    this.setData({
      loading: false,
      myGrade,
      myLabel,
      myStageName,
      myCycleEnd,
    });
    this.renderGrade(targetGrade);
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
    const isMine = grade === this.data.myGrade;
    const rank = isMine ? stageRankOf(this.data.myStageName) : 0;
    wx.setNavigationBarTitle({
      title: isMine ? `我的会员 · ${tier.code} ${tier.name}` : `预览 · ${tier.code} ${tier.name}`,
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

  onToggleSwitcher() {
    this.setData({ showSwitcher: !this.data.showSwitcher });
  },

  onSelectGrade(e: WechatMiniprogram.TouchEvent) {
    const grade = Number((e.currentTarget.dataset as { grade?: number }).grade);
    if (Number.isNaN(grade)) return;
    this.renderGrade(grade);
  },

  onBackToMine() {
    this.renderGrade(this.data.myGrade);
  },

  onBenefitAction(e: WechatMiniprogram.TouchEvent) {
    const kind = (e.currentTarget.dataset as { kind?: BenefitActionKind }).kind;
    if (kind === 'coupons') wx.navigateTo({ url: '/pages/coupons/index' });
    else if (kind === 'booking') wx.navigateTo({ url: '/pages/bookings/index' });
    else if (kind === 'code') wx.navigateTo({ url: '/pages/code/index' });
    else if (kind === 'compare') wx.navigateTo({ url: '/pages/tier-compare/index' });
    else if (kind === 'service') this.onContactService();
  },

  onContactService() {
    const phone = this.data.storePhone;
    if (phone) {
      wx.showModal({
        title: '联系会员客服',
        content: `池里宝安店专属会员客服电话：${phone}。到店客人也可直接请前厅同事协助。`,
        confirmText: '拨打电话',
        success: (res) => {
          if (res.confirm) wx.makePhoneCall({ phoneNumber: phone });
        },
      });
      return;
    }
    wx.showModal({
      title: '联系会员客服',
      content: '如果您对余额、赠券或预约有疑问，请直接联系前厅同事或前往门店礼宾台协助处理。',
      showCancel: false,
    });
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
