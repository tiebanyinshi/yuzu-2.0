// 需求五 & 六：各等级对应会员管家名单与到店领礼配置
// 后台上线独立接口后可直接替换为服务端下发，字段结构保持一致。

export interface ButlerProfile {
  id: string;
  /** 管家完整姓名 */
  name: string;
  /** 管家头衔 */
  title: string;
  /** 对应会员等级（1–5） */
  grade: number;
  /** 企业微信二维码图片 URL（后台维护真实企微图后直接展示，支持长按识别） */
  wecomQrUrl: string;
  /** 兜底企微编码（无图片 URL 时用于在 Canvas 绘制演示码） */
  wecomCode: string;
}

export interface TierGiftTemplate {
  grade: number;
  name: string;
  store: string;
  method: string;
}

/** 后台可维护：各等级对应的管家名单、管家姓名和企业微信二维码 */
export const BUTLER_ROSTER_BY_GRADE: Record<number, ButlerProfile[]> = {
  1: [
    { id: 'bt-l1-1', name: '林知夏', title: 'L1 云润专属管家', grade: 1, wecomQrUrl: '', wecomCode: '9101001100220033' },
    { id: 'bt-l1-2', name: '陈思琪', title: 'L1 云润专属管家', grade: 1, wecomQrUrl: '', wecomCode: '9101001100220044' },
  ],
  2: [
    { id: 'bt-l2-1', name: '沈清禾', title: 'L2 观澜专属管家', grade: 2, wecomQrUrl: '', wecomCode: '9202001100220055' },
    { id: 'bt-l2-2', name: '顾明川', title: 'L2 观澜专属管家', grade: 2, wecomQrUrl: '', wecomCode: '9202001100220066' },
  ],
  3: [
    { id: 'bt-l3-1', name: '温景然', title: 'L3 望岳专属管家', grade: 3, wecomQrUrl: '', wecomCode: '9303001100220077' },
    { id: 'bt-l3-2', name: '许婉宁', title: 'L3 望岳专属管家', grade: 3, wecomQrUrl: '', wecomCode: '9303001100220088' },
  ],
  4: [
    { id: 'bt-l4-1', name: '周砚辞', title: 'L4 山海私人管家', grade: 4, wecomQrUrl: '', wecomCode: '9404001100220099' },
  ],
  5: [
    { id: 'bt-l5-1', name: '陆星河', title: 'L5 归墟首席管家', grade: 5, wecomQrUrl: '', wecomCode: '9505001100220011' },
  ],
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
    method: '到店向前厅或专属管家出示核销码领取，核销即失效',
  },
  5: {
    grade: 5,
    name: '归墟私藏年份普洱礼盒',
    store: '池里宝安店 · 3F 归墟秘境贵宾厅',
    method: '到店向首席管家出示核销码领取，核销即失效',
  },
};

export function pickButlerForGrade(grade: number, seed: number): ButlerProfile | null {
  const g = Math.max(0, Math.min(5, Math.trunc(grade)));
  if (g <= 0) return null;
  const list = BUTLER_ROSTER_BY_GRADE[g] || BUTLER_ROSTER_BY_GRADE[1];
  if (!list || !list.length) return null;
  const idx = Math.abs(Math.trunc(seed)) % list.length;
  return list[idx] ?? list[0] ?? null;
}

export function giftTemplateForGrade(grade: number): TierGiftTemplate | null {
  return TIER_GIFT_TEMPLATES[Math.trunc(grade)] || null;
}
