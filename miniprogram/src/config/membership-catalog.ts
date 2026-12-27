// 池里宝安店会员体系统一权益配置（单一事实来源）：
// 等级总览（对比会员权益）、个人等级页（L0–L5）及充值页共用同一份配置，确保门槛、赠金、新增项、变化项、阶位与领取地点完全一致。

export type BenefitStage = '入档即享' | '享阶可享' | '尊阶可享';

export type BenefitActionKind = 'coupons' | 'booking' | 'code' | 'service' | 'compare' | 'none';

export interface CatalogBenefit {
  id: string;
  name: string;
  /** 入档即享 / 享阶可享 / 尊阶可享 */
  stage: BenefitStage;
  /** 相比上一档首次出现的项目加「本档新增」 */
  isNew?: boolean;
  /** 额度变高的直接写变化，如「晚餐券每月 1 张 → 2 张」 */
  upgradeNote?: string;
  /** 权益正文说明（统一用正文色） */
  desc: string;
  /** 默认可用次数与有效期文案（接入本人接口后由实时数据覆盖/补充） */
  defaultQuota: string;
  /** 需到店领取的写明领取地点 */
  pickupPlace?: string;
  /** 本人页面对应操作按钮 */
  actionKind: BenefitActionKind;
  actionLabel?: string;
}

export interface MembershipTierConfig {
  /** 0–5 对应 L0–L5 */
  grade: number;
  code: string;
  name: string;
  /** 单笔实充门槛（分），L0 为 0 */
  thresholdCents: number;
  thresholdText: string;
  /** 单笔实充赠金（分）与比例 */
  bonusCents: number;
  bonusRateText: string;
  bonusText: string;
  /** 明确注明对应单笔实充金额，避免误以为累计升档也会补赠 */
  bonusNote: string;
  /** L0 / L1 不分阶；L2–L5 分入档即享、享阶、尊阶 */
  hasStages: boolean;
  stageSummary: string;
  /** 视觉主题色：从浅青、青绿、深青过渡到深蓝、墨金 */
  accentColor: string;
  headerBg: string;
  isGoldTheme?: boolean;
  /** 收起态展示的代表礼遇（3 条） */
  highlights: string[];
  /** 全量适用权益（含线上专属会员客服） */
  benefits: CatalogBenefit[];
  /** 演示/兜底用的下一阶要求（本人页面优先展示接口返回的真实消费进度） */
  defaultNextStage?: {
    nextName: string;
    visitsNeed: number;
    spendNeedCents: number;
  };
}

export const MEMBERSHIP_TIERS: MembershipTierConfig[] = [
  {
    grade: 0,
    code: 'L0',
    name: '青溪',
    thresholdCents: 0,
    thresholdText: '免费注册',
    bonusCents: 0,
    bonusRateText: '',
    bonusText: '免费注册会员',
    bonusNote: '储值入档后即可解锁 L1 至 L5 对应礼遇与赠金',
    hasStages: false,
    stageSummary: '免费注册身份',
    accentColor: '#6E655A',
    headerBg: 'linear-gradient(135deg, #6E655A 0%, #4A433B 100%)',
    highlights: ['免费注册池里宝安店会员', '基础服务预约与到店指引', '线上专属会员客服'],
    benefits: [
      {
        id: 'l0-identity',
        name: '免费注册会员身份',
        stage: '入档即享',
        desc: '绑定会员档案后，可随时查询消费流水、账单与可用券码。',
        defaultQuota: '长期有效',
        actionKind: 'code',
        actionLabel: '出示会员码',
      },
      {
        id: 'l0-booking',
        name: '门店基础服务预约',
        stage: '入档即享',
        desc: '支持在小程序提前预约技师、休闲项目与派对房。',
        defaultQuota: '开放预约',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l0-cs',
        name: '线上专属会员客服',
        stage: '入档即享',
        desc: '对余额、赠券、预约或到店流程有疑问，可随时联系会员客服协助。',
        defaultQuota: '每日 10:00–24:00',
        actionKind: 'service',
        actionLabel: '联系客服',
      },
    ],
  },
  {
    grade: 1,
    code: 'L1',
    name: '云润',
    thresholdCents: 500000,
    thresholdText: '单笔实充 ¥5,000',
    bonusCents: 25000,
    bonusRateText: '5%',
    bonusText: '单笔实充赠 ¥250（5%）',
    bonusNote: '赠金对应单笔实充金额，累计升档不补赠',
    hasStages: false,
    stageSummary: '本档不分阶 · 入档即享全部权益',
    accentColor: '#4B8F8C',
    headerBg: 'linear-gradient(135deg, #5AA09C 0%, #3E7F7D 100%)',
    highlights: ['本档不分阶，入档即享全项礼遇', '每月浴票礼遇券 1 张', '免费延时留宿 2 小时与迎宾果茶'],
    benefits: [
      {
        id: 'l1-bath',
        name: '每月浴票礼遇券',
        stage: '入档即享',
        isNew: true,
        desc: '每月赠送 1 张浴票礼遇券，本人到店向前厅出示券码核销。',
        defaultQuota: '本月可用 1 张 · 当月有效',
        actionKind: 'coupons',
        actionLabel: '查看券码',
      },
      {
        id: 'l1-tea',
        name: '到店迎宾手作果茶',
        stage: '入档即享',
        isNew: true,
        desc: '每次本人到店可免费享用时令手作果茶 1 杯。',
        defaultQuota: '每次到店 1 杯',
        pickupPlace: '前厅水吧凭会员码领取',
        actionKind: 'code',
        actionLabel: '出示会员码',
      },
      {
        id: 'l1-delay',
        name: '免费延时留宿 2 小时',
        stage: '入档即享',
        isNew: true,
        desc: '超出基础浴票时长后自动减免 2 小时超时费，结账时自动生效。',
        defaultQuota: '会籍期内不限次',
        actionKind: 'code',
        actionLabel: '出示会员码',
      },
      {
        id: 'l1-cs',
        name: '线上专属会员客服',
        stage: '入档即享',
        desc: '专属客服优先响应预约、餐位、余额与券码问题。',
        defaultQuota: '每日 10:00–24:00',
        actionKind: 'service',
        actionLabel: '联系客服',
      },
    ],
  },
  {
    grade: 2,
    code: 'L2',
    name: '观澜',
    thresholdCents: 1500000,
    thresholdText: '单笔实充 ¥15,000',
    bonusCents: 120000,
    bonusRateText: '8%',
    bonusText: '单笔实充赠 ¥1,200（8%）',
    bonusNote: '赠金对应单笔实充金额，累计升档不补赠',
    hasStages: true,
    stageSummary: '分入档即享 / 享阶 / 尊阶',
    accentColor: '#2D7A6E',
    headerBg: 'linear-gradient(135deg, #358C7D 0%, #23635A 100%)',
    highlights: ['臻选晚餐券每月 1 张', '免费延时留宿 2 小时 → 4 小时', '1 级 VIP 专属更衣柜（享阶可享）'],
    defaultNextStage: { nextName: '尊阶', visitsNeed: 2, spendNeedCents: 320000 },
    benefits: [
      {
        id: 'l2-bath',
        name: '每月浴票礼遇券',
        stage: '入档即享',
        upgradeNote: '每月 1 张 → 2 张',
        desc: '每月赠送 2 张浴票礼遇券，本人及同行 1 位亲友均可使用。',
        defaultQuota: '本月可用 2 张 · 当月有效',
        actionKind: 'coupons',
        actionLabel: '查看券码',
      },
      {
        id: 'l2-dinner',
        name: '臻选晚餐券',
        stage: '入档即享',
        isNew: true,
        desc: '每月 1 张，适用于池里宝安店晚间自助餐或指定主厨套餐。',
        defaultQuota: '本月可用 1 张 · 当月有效',
        actionKind: 'coupons',
        actionLabel: '查看券码',
      },
      {
        id: 'l2-delay',
        name: '免费延时留宿',
        stage: '入档即享',
        upgradeNote: '2 小时 → 4 小时',
        desc: '离店结账出示会员码自动抵扣，超出基础浴票免费延时 4 小时。',
        defaultQuota: '会籍期内不限次',
        actionKind: 'code',
        actionLabel: '出示会员码',
      },
      {
        id: 'l2-tea',
        name: '到店迎宾手作果茶',
        stage: '入档即享',
        desc: '每次本人到店可免费享用时令手作果茶 1 杯。',
        defaultQuota: '每次到店 1 杯',
        pickupPlace: '前厅水吧凭会员码领取',
        actionKind: 'code',
        actionLabel: '出示会员码',
      },
      {
        id: 'l2-locker',
        name: '精选 1 级 VIP 更衣柜',
        stage: '享阶可享',
        isNew: true,
        desc: '享阶及以上会员本人到店，优先安排 1 级 VIP 专属更衣柜。',
        defaultQuota: '每次到店可用',
        pickupPlace: '前厅礼宾台核验领取手牌',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l2-birthday',
        name: '年度生日专属礼遇',
        stage: '尊阶可享',
        isNew: true,
        desc: '生日前 3 天自动发放生日伴手礼兑换券与双人浴票礼遇券。',
        defaultQuota: '每年 1 次',
        pickupPlace: '前厅礼宾台核销领取礼盒',
        actionKind: 'coupons',
        actionLabel: '查看券码',
      },
      {
        id: 'l2-cs',
        name: '线上专属会员客服',
        stage: '入档即享',
        desc: '一对一专属会员顾问响应预约、餐位及账务问题。',
        defaultQuota: '每日 10:00–24:00',
        actionKind: 'service',
        actionLabel: '联系客服',
      },
    ],
  },
  {
    grade: 3,
    code: 'L3',
    name: '望岳',
    thresholdCents: 3000000,
    thresholdText: '单笔实充 ¥30,000',
    bonusCents: 300000,
    bonusRateText: '10%',
    bonusText: '单笔实充赠 ¥3,000（10%）',
    bonusNote: '赠金对应单笔实充金额，累计升档不补赠',
    hasStages: true,
    stageSummary: '分入档即享 / 享阶 / 尊阶',
    accentColor: '#1D5C63',
    headerBg: 'linear-gradient(135deg, #276E75 0%, #16484E 100%)',
    highlights: ['晚餐券每月 1 张 → 2 张', '精选 60 分钟理疗体验券（每月 1 张）', '私密包厢提前 48 小时优先预留（享阶可享）'],
    defaultNextStage: { nextName: '享阶', visitsNeed: 3, spendNeedCents: 680000 },
    benefits: [
      {
        id: 'l3-bath',
        name: '每月浴票礼遇券',
        stage: '入档即享',
        upgradeNote: '每月 2 张 → 3 张',
        desc: '每月赠送 3 张浴票礼遇券，本人及同行亲友通用。',
        defaultQuota: '本月可用 3 张 · 当月有效',
        actionKind: 'coupons',
        actionLabel: '查看券码',
      },
      {
        id: 'l3-dinner',
        name: '臻选晚餐券',
        stage: '入档即享',
        upgradeNote: '每月 1 张 → 2 张',
        desc: '每月 2 张，晚间自助餐或指定主厨套餐均可核销。',
        defaultQuota: '本月可用 2 张 · 当月有效',
        actionKind: 'coupons',
        actionLabel: '查看券码',
      },
      {
        id: 'l3-therapy',
        name: '精选 60 分钟理疗体验券',
        stage: '入档即享',
        isNew: true,
        desc: '每月 1 张，可预约指定足道或肩颈经络理疗项目。',
        defaultQuota: '本月可用 1 张 · 当月有效',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l3-delay',
        name: '免费延时留宿',
        stage: '入档即享',
        desc: '超出基础浴票免费延时 4 小时，结账出示会员码自动抵扣。',
        defaultQuota: '会籍期内不限次',
        actionKind: 'code',
        actionLabel: '出示会员码',
      },
      {
        id: 'l3-room',
        name: '私密包厢优先预留',
        stage: '享阶可享',
        isNew: true,
        desc: '享阶及以上支持周末及节假日高峰期包厢提前 48 小时锁定。',
        defaultQuota: '每月可用 2 次',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l3-invite',
        name: '好友体验邀请礼遇',
        stage: '尊阶可享',
        isNew: true,
        desc: '每月可邀请 1 位好友体验低一档会员礼遇 7 天。',
        defaultQuota: '本月可用 1 次',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l3-cs',
        name: '线上专属会员客服',
        stage: '入档即享',
        desc: '专属会员管家提供行程、包厢与技师预约定制协助。',
        defaultQuota: '每日 10:00–24:00',
        actionKind: 'service',
        actionLabel: '联系客服',
      },
    ],
  },
  {
    grade: 4,
    code: 'L4',
    name: '山海',
    thresholdCents: 6000000,
    thresholdText: '单笔实充 ¥60,000',
    bonusCents: 900000,
    bonusRateText: '15%',
    bonusText: '单笔实充赠 ¥9,000（15%）',
    bonusNote: '赠金对应单笔实充金额，累计升档不补赠',
    hasStages: true,
    stageSummary: '分入档即享 / 享阶 / 尊阶',
    accentColor: '#1B3B5A',
    headerBg: 'linear-gradient(135deg, #274C73 0%, #152E4A 100%)',
    highlights: ['晚餐券每月 2 张 → 4 张', '90 分钟首席芳疗 SPA 体验券', '高阶独立 VIP 更衣间（享阶可享）'],
    defaultNextStage: { nextName: '尊阶', visitsNeed: 2, spendNeedCents: 1200000 },
    benefits: [
      {
        id: 'l4-bath',
        name: '每月浴票礼遇券',
        stage: '入档即享',
        upgradeNote: '每月 3 张 → 4 张',
        desc: '每月赠送 4 张浴票礼遇券，本人及同行亲友通用。',
        defaultQuota: '本月可用 4 张 · 当月有效',
        actionKind: 'coupons',
        actionLabel: '查看券码',
      },
      {
        id: 'l4-dinner',
        name: '臻选晚餐券',
        stage: '入档即享',
        upgradeNote: '每月 2 张 → 4 张',
        desc: '每月 4 张，含海鲜刺身档口专属席位礼遇。',
        defaultQuota: '本月可用 4 张 · 当月有效',
        actionKind: 'coupons',
        actionLabel: '查看券码',
      },
      {
        id: 'l4-spa',
        name: '90 分钟芳疗 SPA 体验券',
        stage: '入档即享',
        isNew: true,
        desc: '每月 1 张，可预约首席芳疗师 90 分钟全身精油舒缓护理。',
        defaultQuota: '本月可用 1 张 · 当月有效',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l4-locker',
        name: '高阶独立 VIP 更衣间',
        stage: '享阶可享',
        isNew: true,
        desc: '配备独立洗浴与私人衣帽寄存空间，无需排队等候。',
        defaultQuota: '每次到店可用',
        pickupPlace: '前厅 VIP 礼宾专通道引领',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l4-gift',
        name: '节气定制礼盒',
        stage: '尊阶可享',
        isNew: true,
        desc: '每季度赠送池里定制香薰或时令茶礼 1 套。',
        defaultQuota: '本季可领 1 套',
        pickupPlace: '前厅礼宾台核销领取',
        actionKind: 'code',
        actionLabel: '出示会员码',
      },
      {
        id: 'l4-cs',
        name: '线上专属会员客服',
        stage: '入档即享',
        desc: '专属私人管家快速响应全店预约、私宴与账户咨询。',
        defaultQuota: '每日 10:00–24:00',
        actionKind: 'service',
        actionLabel: '联系客服',
      },
    ],
  },
  {
    grade: 5,
    code: 'L5',
    name: '归墟',
    thresholdCents: 15000000,
    thresholdText: '单笔实充 ¥150,000',
    bonusCents: 2700000,
    bonusRateText: '18%',
    bonusText: '单笔实充赠 ¥27,000（18%）',
    bonusNote: '赠金对应单笔实充金额，累计升档不补赠',
    hasStages: true,
    stageSummary: '分入档即享 / 享阶 / 尊阶',
    accentColor: '#262018',
    headerBg: 'linear-gradient(135deg, #3A2F23 0%, #1C1712 100%)',
    isGoldTheme: true,
    highlights: ['巴厘岛双栖悦享 SPA（尊阶可享）', '全年本人无限次尊享浴票 + 亲友 6 张/月', '专属商务专车接送（享阶可享）'],
    benefits: [
      {
        id: 'l5-bath',
        name: '全年本人无限次尊享浴票',
        stage: '入档即享',
        upgradeNote: '每月 4 张 → 本人无限次 + 亲友 6 张/月',
        desc: '本人全年到店免浴票，每月另享 6 张同行亲友浴票礼遇券。',
        defaultQuota: '本月亲友券可用 6 张',
        actionKind: 'coupons',
        actionLabel: '查看券码',
      },
      {
        id: 'l5-dinner',
        name: '臻选晚餐券与私宴礼遇',
        stage: '入档即享',
        upgradeNote: '每月 4 张 → 6 张',
        desc: '每月 6 张晚餐券，并支持预约主厨定制私宴席位。',
        defaultQuota: '本月可用 6 张 · 当月有效',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l5-car',
        name: '专属商务专车接送',
        stage: '享阶可享',
        isNew: true,
        desc: '宝安及南山核心区域提前 2 小时预约，享专车点对点接送服务。',
        defaultQuota: '本月可用 2 次',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l5-bali',
        name: '巴厘岛双栖悦享 SPA',
        stage: '尊阶可享',
        isNew: true,
        desc: '归墟尊阶专属双人 120 分钟顶奢水疗套房体验，含双人定制芳疗与私汤时光。',
        defaultQuota: '每季度可用 1 次',
        pickupPlace: '3F 归墟秘境水疗套房签到',
        actionKind: 'booking',
        actionLabel: '预约服务',
      },
      {
        id: 'l5-gift',
        name: '年度高定私享伴手礼',
        stage: '尊阶可享',
        isNew: true,
        desc: '门店周年及会员生日尊享高定私享礼盒。',
        defaultQuota: '每年 2 次',
        pickupPlace: '前厅 VIP 贵宾厅领取或顺丰寄送',
        actionKind: 'code',
        actionLabel: '出示会员码',
      },
      {
        id: 'l5-cs',
        name: '1v1 首席会员管家',
        stage: '入档即享',
        desc: '直连值班经理与首席会员管家，全流程专属服务。',
        defaultQuota: '全时段专属响应',
        actionKind: 'service',
        actionLabel: '联系客服',
      },
    ],
  },
];

/** 仅含储值五档（L1–L5），用于「对比会员权益」页与充值页档位匹配 */
export const RECHARGE_TIERS: MembershipTierConfig[] = MEMBERSHIP_TIERS.slice(1);

export function getTierConfig(grade: number): MembershipTierConfig {
  const idx = Math.max(0, Math.min(MEMBERSHIP_TIERS.length - 1, Math.trunc(grade)));
  return MEMBERSHIP_TIERS[idx] ?? MEMBERSHIP_TIERS[0]!;
}

/**
 * 将后端可能返回的 7 档编号（L0–L6）平滑映射到当前池里宝安店 L0–L5 六档体系，
 * 以便体验服演示库与新会员页面无缝衔接。
 */
export function normalizeToFiveTierGrade(backendGrade: number, gradeName?: string): number {
  if (gradeName) {
    const byName = MEMBERSHIP_TIERS.find((t) => t.name === gradeName);
    if (byName) return byName.grade;
  }
  if (backendGrade <= 0) return 0;
  if (backendGrade === 1) return 1;
  if (backendGrade === 2 || backendGrade === 3) return 2;
  if (backendGrade === 4) return 3;
  if (backendGrade === 5) return 4;
  return 5;
}

/** 根据单笔实充金额（分）匹配对应的最高储值档位（无匹配返回 null） */
export function matchTierByRechargeCents(amountCents: number): MembershipTierConfig | null {
  let matched: MembershipTierConfig | null = null;
  for (const tier of RECHARGE_TIERS) {
    if (amountCents >= tier.thresholdCents) matched = tier;
  }
  return matched;
}
