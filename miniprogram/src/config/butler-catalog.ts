// 需求五（充值后联系会员管家）& 需求六（到店领礼配置）
// 客户端小程序侧配置：所有会员等级统一使用官方会员管家企业微信二维码，由管家团队接待。
// 官方二维码图片由 yuzu 系统后台统一上传和更换，小程序优先展示后台下发的二维码地址，未配置时使用本地兜底展示。

export interface OfficialButlerConfig {
  /** 官方接待名称 */
  name: string;
  /** 英文眉标 */
  eyebrow: string;
  /** 团队接待说明 */
  role: string;
  /** 页面标准提示文案 */
  hint: string;
  /** 官方企业微信二维码图片 URL（对接 yuzu 后台统一上传/更换接口后动态注入） */
  wecomQrUrl: string;
  /** 后台暂未上传正式企微图片时的体验版兜底码 */
  fallbackCode: string;
}

export interface TierGiftTemplate {
  grade: number;
  name: string;
  store: string;
  method: string;
}

/** 全等级统一的官方会员管家配置（所有 L1–L5 储值会员共用同一个官方号） */
export const OFFICIAL_BUTLER: OfficialButlerConfig = {
  name: '会员管家团队',
  eyebrow: 'OFFICIAL CONCIERGE',
  role: '池里宝安店 · 官方企业微信统一接待',
  hint: '长按识别二维码，添加会员管家。如需预约服务或咨询会员权益，欢迎联系我们。',
  wecomQrUrl: '',
  fallbackCode: '9900202600018888',
};

/** 首次入会礼：每人仅发放一次 */
export const FIRST_JOIN_GIFT_TEMPLATE: TierGiftTemplate = {
  grade: 0,
  name: '池里首次入会迎宾礼',
  store: '池里宝安店 · 前厅礼宾台',
  method: '到店向前厅出示核销码领取，核销即失效',
};

/** 各档入档 / 升档可到店领取的会员礼 */
export const TIER_GIFT_TEMPLATES: Record<number, TierGiftTemplate> = {
  1: {
    grade: 1,
    name: '云润手作香氛礼盒',
    store: '池里宝安店 · 前厅礼宾台',
    method: '到店向前厅出示核销码领取，核销即失效',
  },
  2: {
    grade: 2,
    name: '观澜白茶品茗礼盒',
    store: '池里宝安店 · 前厅礼宾台',
    method: '到店向前厅出示核销码领取，核销即失效',
  },
  3: {
    grade: 3,
    name: '望岳手作沉香礼盒',
    store: '池里宝安店 · VIP 接待台',
    method: '到店向 VIP 接待员出示核销码领取，核销即失效',
  },
  4: {
    grade: 4,
    name: '山海定制真丝睡袍',
    store: '池里宝安店 · VIP 贵宾厅',
    method: '到店向前厅或管家团队出示核销码领取，核销即失效',
  },
  5: {
    grade: 5,
    name: '归墟私藏年份普洱礼盒',
    store: '池里宝安店 · 3F 归墟秘境贵宾厅',
    method: '到店向管家团队出示核销码领取，核销即失效',
  },
};

/** 获取官方会员管家配置（支持传入 yuzu 后台下发的最新官方二维码 URL 覆盖默认占位） */
export function resolveOfficialButler(remoteQrUrl?: string | null): OfficialButlerConfig {
  const url = typeof remoteQrUrl === 'string' ? remoteQrUrl.trim() : '';
  return {
    ...OFFICIAL_BUTLER,
    wecomQrUrl: url || OFFICIAL_BUTLER.wecomQrUrl,
  };
}

export function giftTemplateForGrade(grade: number): TierGiftTemplate | null {
  return TIER_GIFT_TEMPLATES[Math.trunc(grade)] || null;
}
