// 门店会员体系权益展示配置：
// 档名、累计充值门槛、赠送比例与升阶/保级周期消费门槛均直接由后端生效规则 /v1/membership-rules 生成；
// 离线或旧网关兜底值严格与 src/shared/membership.ts 的 DEFAULT_MEMBERSHIP_RULES（L0–L6）一致，绝不虚标未生效的赠金比例或单笔实充口径。
import type { MpMembershipGradeRule, MpMembershipRules } from '../../../src/shared/mp';
import { percentOfBp, price } from '../utils/format';

export type BenefitStage = '入档即享' | '享阶可享' | '尊阶可享';

export type BenefitActionKind = 'coupons' | 'booking' | 'code' | 'service' | 'compare' | 'none';

export interface CatalogBenefit {
  id: string;
  name: string;
  /** 入档即享 / 享阶可享 / 尊阶可享 */
  stage: BenefitStage;
  /** 相比上一档首次出现的项目加「本档新增」 */
  isNew?: boolean;
  /** 变化提示 */
  upgradeNote?: string;
  /** 权益正文说明 */
  desc: string;
  /** 默认可用次数与有效期文案（实际可享项目以「本月可享」/v1/benefits 为准） */
  defaultQuota: string;
  /** 需到店核验的地点说明 */
  pickupPlace?: string;
  /** 本人页面对应操作按钮 */
  actionKind: BenefitActionKind;
  actionLabel?: string;
}

export interface MembershipTierConfig {
  /** 0–6 对应 L0–L6 */
  grade: number;
  code: string;
  name: string;
  /** 滚动会籍周期内累计充值门槛（分），L0 为 0 */
  thresholdCents: number;
  thresholdText: string;
  /** 赠送比例（万分比，500 = 5%）与按门槛估算赠金（分） */
  bonusBp: number;
  bonusCents: number;
  bonusRateText: string;
  bonusText: string;
  /** 准确口径说明（滚动周期累计升档、按充值后所在档比例发放） */
  bonusNote: string;
  /** L0 不分阶；L1–L6 均按本档周期净储值消费分初 / 享 / 尊三阶 */
  hasStages: boolean;
  stageSummary: string;
  enjoySpendCents: number;
  honorSpendCents: number;
  /** 视觉主题色 */
  accentColor: string;
  headerBg: string;
  isGoldTheme?: boolean;
  /** 收起态展示的代表说明（3 条） */
  highlights: string[];
  /** 权益与规则说明（实际发放与次数以门店实时「本月可享」与「我的券」为准） */
  benefits: CatalogBenefit[];
}

interface TierTheme {
  accentColor: string;
  headerBg: string;
  isGoldTheme?: boolean;
  watermark: string;
}

const TIER_THEMES: TierTheme[] = [
  { accentColor: '#6E655A', headerBg: 'linear-gradient(135deg, #6E655A 0%, #4A433B 100%)', watermark: '溪' },
  { accentColor: '#4B8F8C', headerBg: 'linear-gradient(135deg, #5AA09C 0%, #3E7F7D 100%)', watermark: '涧' },
  { accentColor: '#3A8279', headerBg: 'linear-gradient(135deg, #47968B 0%, #2D6E66 100%)', watermark: '影' },
  { accentColor: '#2D7A6E', headerBg: 'linear-gradient(135deg, #358C7D 0%, #23635A 100%)', watermark: '澜' },
  { accentColor: '#1D5C63', headerBg: 'linear-gradient(135deg, #276E75 0%, #16484E 100%)', watermark: '岳' },
  { accentColor: '#1B3B5A', headerBg: 'linear-gradient(135deg, #274C73 0%, #152E4A 100%)', watermark: '海' },
  { accentColor: '#262018', headerBg: 'linear-gradient(135deg, #3A2F23 0%, #1C1712 100%)', isGoldTheme: true, watermark: '归' },
];

/** 与 src/shared/membership.ts 中 DEFAULT_MEMBERSHIP_RULES 完全一致的兜底默认值 */
export const DEFAULT_SERVER_MEMBERSHIP_RULES: MpMembershipRules = {
  grades: [
    { grade: 0, name: '青溪', thresholdCents: 0, bonusBp: 0, enjoySpendCents: 0, honorSpendCents: 0 },
    { grade: 1, name: '云涧', thresholdCents: 500000, bonusBp: 0, enjoySpendCents: 150000, honorSpendCents: 300000 },
    { grade: 2, name: '潭影', thresholdCents: 1000000, bonusBp: 500, enjoySpendCents: 300000, honorSpendCents: 600000 },
    { grade: 3, name: '观澜', thresholdCents: 3000000, bonusBp: 800, enjoySpendCents: 900000, honorSpendCents: 1800000 },
    { grade: 4, name: '望岳', thresholdCents: 5000000, bonusBp: 1000, enjoySpendCents: 1500000, honorSpendCents: 3000000 },
    { grade: 5, name: '山海', thresholdCents: 10000000, bonusBp: 1500, enjoySpendCents: 3000000, honorSpendCents: 6000000 },
    { grade: 6, name: '归墟', thresholdCents: 30000000, bonusBp: 1800, enjoySpendCents: 9000000, honorSpendCents: 18000000 },
  ],
  enjoyPct: 30,
  honorPct: 60,
  cycleDays: 365,
  graceDays: 90,
  firstRechargeMinCents: 500000,
  topUpMinCents: 500000,
};

function bonusTextOf(g: MpMembershipGradeRule): { bonusCents: number; bonusRateText: string; bonusText: string } {
  if (g.grade === 0) {
    return { bonusCents: 0, bonusRateText: '', bonusText: '免费注册会员' };
  }
  if (g.bonusBp <= 0) {
    return { bonusCents: 0, bonusRateText: '0%', bonusText: '本档无充值赠金' };
  }
  const rateText = percentOfBp(g.bonusBp);
  const sampleCents = Math.floor((g.thresholdCents * g.bonusBp) / 10000);
  return {
    bonusCents: sampleCents,
    bonusRateText: rateText,
    bonusText: `本档充值赠 ${rateText}（充 ${price(g.thresholdCents)} 赠 ${price(sampleCents)}）`,
  };
}

function buildTierBenefits(g: MpMembershipGradeRule, rules: MpMembershipRules, prevBonusBp: number): CatalogBenefit[] {
  const code = `L${g.grade}`;
  if (g.grade === 0) {
    return [
      {
        id: 'l0-identity',
        name: '免费注册会员身份',
        stage: '入档即享',
        desc: '绑定门店会员档案后，可随时查询余额流水、手牌账单与可用券码。',
        defaultQuota: '长期有效',
        actionKind: 'code',
        actionLabel: '出示会员码',
      },
      {
        id: 'l0-booking',
        name: '门店基础服务预约',
        stage: '入档即享',
        desc: '支持在小程序提前预约技师项目与派对包房，实时查看预约进度。',
        defaultQuota: '开放预约',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l0-cs',
        name: '线上专属会员客服',
        stage: '入档即享',
        desc: '对余额、赠券、预约或到店流程有疑问，可随时联系客服部专员。',
        defaultQuota: '人工 10:00–24:00',
        actionKind: 'service',
        actionLabel: '联系客服',
      },
    ];
  }

  const rateText = g.bonusBp > 0 ? percentOfBp(g.bonusBp) : '0%';
  const prevRateText = prevBonusBp > 0 ? percentOfBp(prevBonusBp) : '';
  const items: CatalogBenefit[] = [
    {
      id: `${code.toLowerCase()}-recharge-bonus`,
      name: g.bonusBp > 0 ? `充值赠金 ${rateText}` : '储值入档与会籍保障',
      stage: '入档即享',
      isNew: g.bonusBp > 0 && prevBonusBp <= 0,
      upgradeNote: g.bonusBp > prevBonusBp && prevBonusBp > 0 ? `${prevRateText} → ${rateText}` : undefined,
      desc:
        g.bonusBp > 0
          ? `滚动 ${rules.cycleDays} 天累计充值满 ${price(g.thresholdCents)} 入档；充值后处于本档时，本笔实收按 ${rateText} 自动发放赠金（以到账时门店生效规则为准）。`
          : `滚动 ${rules.cycleDays} 天累计充值满 ${price(g.thresholdCents)} 入档；本档不额外发放充值赠金，后续累计升至更高档按新档比例核算。`,
      defaultQuota: `会籍周期 ${rules.cycleDays} 天`,
      actionKind: 'compare',
      actionLabel: '查看明细',
    },
    {
      id: `${code.toLowerCase()}-coupons`,
      name: '门店已发布档级券与礼遇',
      stage: '入档即享',
      desc: '入档及每月自动发放门店已发布的对应档级权益券，具体券项、张数与有效期以「本月可享」及「我的券」实时数据为准。',
      defaultQuota: '以实时发放为准',
      actionKind: 'coupons',
      actionLabel: '查看券码',
    },
    {
      id: `${code.toLowerCase()}-enjoy`,
      name: `享阶进阶（周期消费满 ${price(g.enjoySpendCents)}）`,
      stage: '享阶可享',
      desc: `会籍周期内净储值消费达到本档门槛的 ${rules.enjoyPct}%（${price(g.enjoySpendCents)}）自动升享阶；到期达享阶未达尊阶时享 ${rules.graceDays} 天补充期。`,
      defaultQuota: `门槛 ${rules.enjoyPct}%`,
      actionKind: 'code',
      actionLabel: '出示会员码',
    },
    {
      id: `${code.toLowerCase()}-honor`,
      name: `尊阶与自动保级（周期消费满 ${price(g.honorSpendCents)}）`,
      stage: '尊阶可享',
      desc: `会籍周期内净储值消费达到本档门槛的 ${rules.honorPct}%（${price(g.honorSpendCents)}）自动升尊阶，周期届满自动保级续期 ${rules.cycleDays} 天。`,
      defaultQuota: `门槛 ${rules.honorPct}%`,
      actionKind: 'booking',
      actionLabel: '预约服务',
    },
    {
      id: `${code.toLowerCase()}-cs`,
      name: '线上专属会员客服',
      stage: '入档即享',
      desc: '可在线查询本档实时权益、核对账单或一键转接客服部人工专员。',
      defaultQuota: '人工 10:00–24:00',
      actionKind: 'service',
      actionLabel: '联系客服',
    },
  ];
  return items;
}

/** 按后端实时规则 /v1/membership-rules 生成完整 L0–L6 档位展示数据 */
export function buildMembershipTiers(rules?: MpMembershipRules | null): MembershipTierConfig[] {
  const active = rules && Array.isArray(rules.grades) && rules.grades.length > 0 ? rules : DEFAULT_SERVER_MEMBERSHIP_RULES;
  return active.grades.map((g, idx) => {
    const theme = TIER_THEMES[g.grade] || TIER_THEMES[TIER_THEMES.length - 1]!;
    const prevBonusBp = idx > 0 ? (active.grades[idx - 1]?.bonusBp ?? 0) : 0;
    const bonus = bonusTextOf(g);
    const hasStages = g.grade > 0;
    const thresholdText = g.grade === 0 ? '免费注册' : `滚动 ${active.cycleDays} 天累计充 ${price(g.thresholdCents)}`;
    const bonusNote =
      g.grade === 0
        ? `滚动 ${active.cycleDays} 天累计储值达标自动升档，可连跳`
        : g.bonusBp > 0
          ? `滚动 ${active.cycleDays} 天累计达标升档，本笔按充后所在档赠 ${bonus.bonusRateText}（以到账时为准）`
          : `滚动 ${active.cycleDays} 天累计达标入档，本档无充值赠金（以到账时为准）`;
    const stageSummary = hasStages
      ? `分初 / 享（${price(g.enjoySpendCents)}）/ 尊（${price(g.honorSpendCents)}）`
      : '免费注册身份';
    const highlights =
      g.grade === 0
        ? ['免费注册门店会员身份', '支持在线预约技师与派对包房', '在线查询消费流水与联系会员客服']
        : [
            bonus.bonusText,
            `周期消费满 ${price(g.enjoySpendCents)} 升享阶，满 ${price(g.honorSpendCents)} 升尊阶并保级`,
            '实时可享礼遇与赠券以「本月可享」及「我的券」为准',
          ];

    return {
      grade: g.grade,
      code: `L${g.grade}`,
      name: g.name,
      thresholdCents: g.thresholdCents,
      thresholdText,
      bonusBp: g.bonusBp,
      bonusCents: bonus.bonusCents,
      bonusRateText: bonus.bonusRateText,
      bonusText: bonus.bonusText,
      bonusNote,
      hasStages,
      stageSummary,
      enjoySpendCents: g.enjoySpendCents,
      honorSpendCents: g.honorSpendCents,
      accentColor: theme.accentColor,
      headerBg: theme.headerBg,
      isGoldTheme: theme.isGoldTheme,
      highlights,
      benefits: buildTierBenefits(g, active, prevBonusBp),
    };
  });
}

export function tierWatermarkOf(grade: number, name?: string): string {
  const theme = TIER_THEMES[Math.trunc(grade)];
  if (theme) return theme.watermark;
  return (name || '池').slice(0, 1);
}

/** 离线兜底档位列表（与后端 DEFAULT_MEMBERSHIP_RULES L0–L6 严格一致） */
export const MEMBERSHIP_TIERS: MembershipTierConfig[] = buildMembershipTiers(DEFAULT_SERVER_MEMBERSHIP_RULES);

/** 仅含储值档位（L1–L6） */
export const RECHARGE_TIERS: MembershipTierConfig[] = MEMBERSHIP_TIERS.slice(1);

export function getTierConfig(grade: number, tiers: MembershipTierConfig[] = MEMBERSHIP_TIERS): MembershipTierConfig {
  const list = tiers.length > 0 ? tiers : MEMBERSHIP_TIERS;
  const idx = Math.max(0, Math.min(list.length - 1, Math.trunc(grade)));
  return list[idx] ?? list[0]!;
}

/** 根据累计充值金额（分）匹配对应的最高储值档位（支持传入实时规则生成的 tiers） */
export function matchTierByRechargeCents(amountCents: number, tiers: MembershipTierConfig[] = RECHARGE_TIERS): MembershipTierConfig | null {
  let matched: MembershipTierConfig | null = null;
  for (const tier of tiers) {
    if (tier.thresholdCents > 0 && amountCents >= tier.thresholdCents) matched = tier;
  }
  return matched;
}
