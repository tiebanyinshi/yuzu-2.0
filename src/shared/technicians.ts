// 技师（S6 第一步，v0.7.0）：技师名册、挂技师项目时选技师（点钟 / 轮钟）、技师业绩。
// 钟房看板、轮钟排队、上下钟计时与提成在第二步（ROADMAP 第 10 节）。
//
// 汤崎价目表的「标准 / 专业 / 优选」三档对应技师等级：开启「价格跟技师等级」时，选了技师就按他的等级取价
// （只有一档价格的项目不分等级，都按这一档）。规则先按汤泉常见做法设默认值，标「待确认」，店主在后台改。

import { PRICE_TIER_LABELS, type PriceTier } from './catalog';

// 8.2.2：扩钟（call 钟）单独一类——场外预约的客人到店后上的钟；做完、出单后技师排位不动（上牌时排第几，做完还是第几）。
// 加钟（同一张钟单上后加的钟）不是上钟方式，记在明细的 clock_extension 上，报表与提成单列（docs/V8222_TECHNICIANS.md 第 1 节）
export const CALL_TYPES = ['rotation', 'designated', 'call'] as const;
export type CallType = (typeof CALL_TYPES)[number];
export const CALL_TYPE_LABELS: Record<CallType, string> = { rotation: '轮钟', designated: '点钟', call: '扩钟' };
/** 选上钟方式的几项（页面上的选项按这个顺序） */
export const CALL_TYPE_OPTIONS: readonly CallType[] = ['rotation', 'designated', 'call'];
/** 明细上的叫法：加钟的写「加钟」，其余按上钟方式 */
export const clockKindLabel = (callType: CallType, extension: boolean) => (extension ? '加钟' : CALL_TYPE_LABELS[callType]);

/** 星级（8.2.2）：1–10 星，与价格档（等级）分开；提成可以按星级定 */
export const MAX_TECH_STAR = 10;

/** 工号：1–6 位数字或字母，例如 08、A12 */
export const TECH_NO_PATTERN = /^[0-9A-Za-z]{1,6}$/;
export const MAX_TECH_NAME = 16;

export const gradeLabel = (grade: PriceTier) => `${PRICE_TIER_LABELS[grade]}技师`;

export interface Technician {
  id: number;
  techNo: string;
  name: string;
  gender: 'male' | 'female';
  /** 等级，对应价目表的价格档 */
  grade: PriceTier;
  /** 可做的项目分类；空为全部需要技师的项目 */
  skills: string[];
  active: boolean;
  sortOrder: number;
  note: string;
  isSynthetic: boolean;
  /** 停牌（8.0.8）：停牌的时刻与原因，没停牌为 null。停牌的不能上牌、不能派钟，一直停到复牌 */
  suspendedAt: string | null;
  suspendedReason: string | null;
  /** 花名（8.1.15）：没有为空，叫号、钟房里有花名的显示花名 */
  nickname: string;
  /** 技师类型（8.1.15：足浴 / 按摩 / SPA……清单在技师管理里维护）；没设为空 */
  kind: string;
  /** 入职、离职日期（8.1.15，YYYY-MM-DD）；没填为 null */
  hiredOn: string | null;
  leftOn: string | null;
  /** 组别（8.1.15，一位技师一个组）；没分组为 null */
  groupId: number | null;
  /** 身高（厘米）、体重（公斤）、星级（8.2.2）；没填为 null。手机号不在这里（打码后只在名册里给，TechnicianAdmin） */
  heightCm: number | null;
  weightKg: number | null;
  star: number | null;
  /** 挂牌（1205-10，8.3.91）：未挂牌的不能上牌、排班、派钟（服务端核对）；新技师默认挂牌 */
  listed: boolean;
}

export interface TechnicianRules {
  /** 技师功能：关闭时前台挂账与升级前完全一样（默认关闭） */
  enabled: boolean;
  /** 挂「需要技师」的项目必须选技师（默认是） */
  requireTechnician: boolean;
  /** 价格跟技师等级：选了技师按他的等级取价（默认是，待确认） */
  tierByGrade: boolean;
  /** 选技师时默认的上钟方式（默认轮钟，待确认） */
  defaultCallType: CallType;
  /** 技师榜单多久取一次（秒，10–300，默认 30；docs/TECH_RANKING.md TR7） */
  rankingRefreshSeconds: number;
}

/** 技师榜单刷新间隔可选的几档（秒） */
export const RANKING_REFRESH_CHOICES = [10, 15, 30, 60, 120, 300] as const;

export const DEFAULT_TECHNICIAN_RULES: TechnicianRules = {
  // 8.0.20：功能开关都默认开（店主 2026-11-14，docs/PENDING_DECISIONS.md KG1–KG4）；要关在设置页关
  enabled: true,
  requireTechnician: true,
  tierByGrade: true,
  defaultCallType: 'rotation',
  rankingRefreshSeconds: 30,
};

/** 明细上的技师（随明细留存；作废的明细照样显示是谁做的） */
export interface LineTechnician {
  id: number;
  techNo: string;
  name: string;
  callType: CallType;
}

export const technicianText = (t: { techNo: string; name: string; callType?: CallType }) => `${t.techNo} 号 ${t.name}${t.callType ? ` · ${CALL_TYPE_LABELS[t.callType]}` : ''}`;

/**
 * 技师等级在这个项目上取哪一档（1205-10）：项目有他这一档就取这一档；标准技师遇到没有标准档、有专业档的项目
 * （价目表的双价按摩、SPA 只有专业、优选两档，PC28 起标准档的价格就是专业价）按专业档；都没有为 null（做不了）
 */
export function gradeTier(grade: PriceTier, tiers: readonly PriceTier[]): PriceTier | null {
  if (tiers.includes(grade)) return grade;
  return grade === 'standard' && tiers.includes('professional') ? 'professional' : null;
}

/** 未挂牌（1205-10）时说的一句；服务端拒绝上牌、排班、派钟时原样返回 */
export const unlistedText = (t: Pick<Technician, 'techNo' | 'name'>) => `${t.techNo} 号 ${t.name} 未挂牌，不能上牌 / 排班 / 派钟；先在技师管理里设为挂牌`;

/** 这位技师能不能做这个项目：可做分类为空表示全部；价格跟等级时，多档项目要有他这一档的价格（标准技师可按专业档，gradeTier） */
export function canServe(t: Pick<Technician, 'skills' | 'grade' | 'active'>, item: { category: string; prices: { tier: PriceTier }[] }, tierByGrade: boolean): string | null {
  if (!t.active) return '已停用';
  const category = item.category || '其他';
  if (t.skills.length > 0 && !t.skills.includes(category)) return `不做「${category}」`;
  if (
    tierByGrade &&
    item.prices.length > 1 &&
    !gradeTier(
      t.grade,
      item.prices.map((p) => p.tier),
    )
  )
    return `这个项目没有${PRICE_TIER_LABELS[t.grade]}档价格`;
  return null;
}

/** 选了技师时的价格档：价格跟等级且项目分档时按技师等级取（gradeTier），否则用所选的档 */
export function tierFor(t: Pick<Technician, 'grade'>, item: { prices: { tier: PriceTier }[] }, chosen: PriceTier, tierByGrade: boolean): PriceTier {
  return tierByGrade && item.prices.length > 1
    ? (gradeTier(
        t.grade,
        item.prices.map((p) => p.tier),
      ) ?? t.grade)
    : chosen;
}

/** 前台选技师用：规则与在职技师（含今日已上的钟数，帮助排轮钟） */
export interface FrontdeskTechnicians {
  rules: TechnicianRules;
  technicians: (Technician & {
    todayClocks: number;
    /** 今天的排位（8.1.37）：上牌状态、在钟上或派了没上、在轮钟队列里排第几（在岗才有） */
    queue: { state: 'on' | 'rest' | 'off' | 'leave'; busy: boolean; position: number | null; booking?: TechnicianBookingHint | null };
  })[];
}

/** 后台「技师」分区 */
export interface TechnicianAdmin {
  rules: TechnicianRules;
  rulesUpdatedAt: string | null;
  rulesUpdatedBy: string | null;
  /** 钟房与轮钟规则（v0.7.1） */
  clockroomRules: import('./clockroom').ClockroomRules;
  clockroomUpdatedAt: string | null;
  clockroomUpdatedBy: string | null;
  /** phoneMasked：打码的手机号（8.2.2，没留为空字符串）；hasPhone 有没有留 */
  technicians: (Technician & { createdAt: string; updatedAt: string; lineCount: number; phoneMasked: string; hasPhone: boolean })[];
  /** 项目分类（技师可做的分类从这里选） */
  categories: string[];
  /** 每个分类下要技师的项目名（1205-10，编辑技师「能做的项目」里提示用） */
  categoryItems: Record<string, string[]>;
  /** 技师类型的清单（8.1.15，技师管理里维护） */
  kinds: string[];
}

/** 技师业绩：时段内结账的技师明细（结账那一刻的明细，时段内反结账的冲回，与部门构成同一口径） */
export interface TechnicianReport {
  from: string;
  to: string;
  rows: {
    technicianId: number;
    techNo: string;
    name: string;
    grade: PriceTier;
    active: boolean;
    /** 钟数（明细数量之和）；点钟、轮钟、扩钟都不含加钟，加钟单列（8.2.2） */
    clocks: number;
    designated: number;
    rotation: number;
    call: number;
    extension: number;
    amount: number;
    /** 提成（v0.7.1；有「看技师提成」权限才返回）：基本提成、点钟奖励、合计 */
    commission?: { base: number; bonus: number; total: number };
  }[];
  totals: { clocks: number; designated: number; rotation: number; call: number; extension: number; amount: number; commission?: { base: number; bonus: number; total: number } };
  /** 需要技师、但挂账时没有指定技师的明细（规则不要求必须选技师时会有） */
  unassigned: { clocks: number; amount: number };
}

/** 技师接下来的预约（8.1.38）：几点开始；locked = 已到「开始前锁定」的时候，派钟、前台选技师都当作已约 */
export interface TechnicianBookingHint {
  startsAt: string;
  locked: boolean;
}
