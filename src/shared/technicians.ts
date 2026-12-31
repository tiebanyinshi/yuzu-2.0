// 技师（S6 第一步，v0.7.0）：技师名册、挂技师项目时选技师（点钟 / 轮钟）、技师业绩。
// 钟房看板、轮钟排队、上下钟计时与提成在第二步（ROADMAP 第 10 节）。
//
// 技师等级对应价目表的价格档（12.08 起只留专业、资深两档，资深即原「优选」档）：开启「价格跟技师等级」时，选了技师就按他的等级取价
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

/**
 * 技师等级两档（技师项目与提成 12.08，店主 2026-12-08，docs/TECH_COMMISSION_1208.md 第 3 节）：专业、资深（原「优选」改名，
 * 价目表的「资深价」本来就对到这一档，PC7）。数据库里还没迁的「标准」照常能用，写「标准（待改）」，门店在名册里批量改（TK1）
 */
export const TECH_GRADES = ['professional', 'premium'] as const;
export type TechGrade = (typeof TECH_GRADES)[number];
export const TECH_GRADE_LABELS: Record<TechGrade, string> = { professional: '专业', premium: '资深' };
export const isTechGrade = (g: string): g is TechGrade => (TECH_GRADES as readonly string[]).includes(g);

/** 需要技师的项目、技师等级上价格档的叫法：资深（不是菜品规格的「优选」）；旧的「标准」档照写标准 */
export const TECH_TIER_LABELS: Record<PriceTier, string> = { standard: '标准', professional: '专业', premium: '资深' };

/** 一个项目的价格档叫法：需要技师的叫「专业 / 资深」，菜品等照旧「标准 / 专业 / 优选」 */
export const tierLabelsOf = (item: { technicianRequired?: boolean }) => (item.technicianRequired ? TECH_TIER_LABELS : PRICE_TIER_LABELS);

/** 等级的叫法：专业 / 资深；还没迁的标准写「标准（待改）」 */
export const gradeName = (grade: PriceTier) => (isTechGrade(grade) ? TECH_GRADE_LABELS[grade] : '标准（待改）');
export const gradeLabel = (grade: PriceTier) => (isTechGrade(grade) ? `${TECH_GRADE_LABELS[grade]}技师` : '标准技师（待改等级）');

/** 技师可做单品 ID 上限（MC1，店主 2026-12-31 从 300 放宽至 500） */
export const MAX_TECH_SKILL_ITEMS = 500;

/** 技师单独会做的一个项目（MC1）：名字、分类、唯一项目分类 ID 随项目当前的走 */
export interface TechSkillItem {
  id: number;
  name: string;
  category: string;
  roomGroupId?: number | null;
}

/** 编辑技师「能做的项目」里的一类（MC1）：按唯一项目分类分组，列这一类在用、要技师的项目；tiers 是项目有哪几档价 */
export interface TechSkillGroup {
  groupId?: number | null;
  category: string;
  items: { id: number; name: string; tiers: PriceTier[] }[];
}

export interface Technician {
  id: number;
  techNo: string;
  name: string;
  gender: 'male' | 'female';
  /** 等级，对应价目表的价格档 */
  grade: PriceTier;
  /** 显式全能开关（MC1，店主 2026-12-31）：true = 全店在用需技师项目都能做；false = 仅 skillItems 中的单品可做（空 = 0 项） */
  allItems: boolean;
  /** 旧整类技能字段（MC1 起废弃作只读留存，不再用于运行时派钟判断） */
  skills: string[];
  /** 可做的具体单品列表（MC1 纯单品存储，按 item.id 精准匹配） */
  skillItems: TechSkillItem[];
  active: boolean;
  sortOrder: number;
  note: string;
  isSynthetic: boolean;
  /** 停牌（8.0.8）：停牌的时刻与原因，没停牌为 null。停牌的不能上牌、不能派钟，一直停到复牌 */
  suspendedAt: string | null;
  suspendedReason: string | null;
  /** 花名（8.1.15）：没有为空，叫号、钟房里有花名的显示花名 */
  nickname: string;
  /** 技师类型（8.1.15：足浴 / 按摩 / SPA……清单在技师管理里维护）；没设为空。这是主工种，提成照它（技师板块第 4 批） */
  kind: string;
  /** 兼做工种（技师板块第 4 批，迁移 996，JF1）：主工种之外还会做的，可以多个、不含主工种；钟房排位里这几个工种的队里都有他 */
  extraKinds: string[];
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
  /** 对客资料（技师板块第 5 批，迁移 708）：一句话简介、擅长标签、对客展示开关（JF22，默认关） */
  intro: string;
  skillTags: string[];
  customerVisible: boolean;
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
 * 技师等级在这个项目上取哪一档：项目有他这一档才取，没有为 null（做不了）。
 * 1206-04（店主 2026-12-06）：等级与档位严格对应——专业技师只做专业档、优选技师只做优选档；
 * 标准技师不做只有专业 / 优选两档价的项目（取代 1205-10 的「标准技师按专业档做」，docs/PENDING_DECISIONS.md RE04）
 */
export function gradeTier(grade: PriceTier, tiers: readonly PriceTier[]): PriceTier | null {
  return tiers.includes(grade) ? grade : null;
}

/** 未挂牌（1205-10）时说的一句；服务端拒绝上牌、排班、派钟时原样返回 */
export const unlistedText = (t: Pick<Technician, 'techNo' | 'name'>) => `${t.techNo} 号 ${t.name} 未挂牌，不能上牌 / 排班 / 派钟；先在技师管理里设为挂牌`;

/** 一位技师最多几个兼做工种（迁移 996 的 CHECK 同一个数） */
export const MAX_EXTRA_KINDS = 8;

/** 这位技师在哪几个工种的队里：主工种在前（没设主工种的是「未分工种」那一队，空字符串），再是兼做的 */
export const kindsOfTech = (t: Pick<Technician, 'kind' | 'extraKinds'>): string[] => {
  const main = t.kind.trim();
  return [main, ...(t.extraKinds ?? []).filter((k) => k && k !== main)];
};

/** 排位（技师板块第 4 批，JF1）：总排位与在各工种队里排第几 */
export interface QueueRank {
  /** 总排位：全店一条总队里排第几 */
  total: number;
  /** 各工种的排位：总队里会这个工种（主或兼）的人依次数 */
  byKind: Record<string, number>;
}

/**
 * 按总队的先后（order：在岗的人按排位值排好）算每个人的总排位与各工种排位。
 * 某工种的排位 = 总队里会这个工种的人依次数，所以兼做几个工种的人在几列里都有一个号；派走一次排到总队队尾，几列都到队尾
 */
export function rankQueue(order: readonly number[], kindsOf: (id: number) => readonly string[]): Map<number, QueueRank> {
  const out = new Map<number, QueueRank>();
  const seen = new Map<string, number>();
  order.forEach((id, i) => {
    const byKind: Record<string, number> = {};
    for (const k of new Set(kindsOf(id))) {
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      byKind[k] = n;
    }
    out.set(id, { total: i + 1, byKind });
  });
  return out;
}

/** 手机端、看板上的一句：「足疗第 2 · 总第 5」；不分工种的店只写「第 5」 */
export function queueRankText(kind: string, rank: QueueRank | null | undefined): string {
  if (!rank) return '';
  const own = rank.byKind[kind];
  if (!kind || own === undefined) return `第 ${rank.total} 位`;
  return `${kind}第 ${own} · 总第 ${rank.total}`;
}

/** 是否不是全能技师（MC1：仅 allItems === true 才是全部都能做；allItems === false 按 skillItems 精准判断，空数组 = 0 项可做） */
export const skillsLimited = (t: { allItems?: boolean }) => !t.allItems;

/** 这位技师会不会做这个项目（MC1，不看等级）：allItems === true 全能；否则仅 skillItems 中包含 item.id 才可做 */
export const servesItem = (t: { allItems?: boolean; skillItems: readonly Pick<TechSkillItem, 'id'>[] }, item: { id: number; category?: string }) =>
  Boolean(t.allItems) || t.skillItems.some((x) => x.id === item.id);

/** 名册、钟房里「会做」那一栏的字：全能为「全部」，按单品列项目名，0 项为「未配置（0 项）」 */
export const skillsText = (t: { allItems?: boolean; skillItems: readonly Pick<TechSkillItem, 'name'>[] }) =>
  t.allItems ? '全部' : t.skillItems.length > 0 ? t.skillItems.map((x) => x.name).join('、') : '未配置（0 项）';

/**
 * 这位技师能不能做这个项目（MC1）：allItems === true 全部需技师项目可做；否则按 skillItems 精准匹配（空数组 = 0 项可做）；
 * 价格跟等级时，多档项目要有他这一档的价格（gradeTier，严格对档位）；只有一个价的项目哪个等级都能做
 */
export function canServe(
  t: { allItems?: boolean; skillItems: readonly Pick<TechSkillItem, 'id' | 'category'>[]; grade: PriceTier; active: boolean },
  item: { id: number; category: string; prices: { tier: PriceTier }[] },
  tierByGrade: boolean,
): string | null {
  if (!t.active) return '已停用';
  const category = item.category || '其他';
  if (!servesItem(t, item)) {
    if (t.skillItems.length === 0) return '暂未配置可做项目';
    return t.skillItems.some((x) => x.category === category) ? `「${category}」里不做这一项` : `不做「${category}」`;
  }
  if (
    tierByGrade &&
    item.prices.length > 1 &&
    !gradeTier(
      t.grade,
      item.prices.map((p) => p.tier),
    )
  )
    return `这个项目没有${TECH_TIER_LABELS[t.grade]}档价格`;
  return null;
}

/** 这个等级做不了这个项目（编辑技师时把这样的项目标出来）：价格跟等级、项目分档、没有他这一档 */
export const gradeCantDo = (grade: PriceTier, tiers: readonly PriceTier[], tierByGrade: boolean) => tierByGrade && tiers.length > 1 && !gradeTier(grade, tiers);

/** 编辑技师「能做的项目」（MC1）：把技师当前勾选的单品 ID 在选项里标出（allItems 模式由开关独立控制） */
export function pickedSkillIds(t: { allItems?: boolean; skillItems: readonly Pick<TechSkillItem, 'id'>[] } | null, groups: readonly TechSkillGroup[]): number[] {
  if (!t) return [];
  const single = new Set(t.skillItems.map((x) => x.id));
  return groups.flatMap((g) => g.items.filter((i) => single.has(i.id)).map((i) => i.id));
}

/**
 * 勾上的项目编号收成要保存的数据（MC1）：纯单品落库，绝不折叠为整类 skills，避免新品上架自动误开通
 */
export function skillsFromPicked(picked: ReadonlySet<number>, groups: readonly TechSkillGroup[]): { skills: string[]; skillItemIds: number[] } {
  const ids = new Set<number>();
  for (const g of groups) {
    for (const i of g.items) if (picked.has(i.id)) ids.add(i.id);
  }
  return {
    skills: [],
    skillItemIds: [...ids],
  };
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
    queue: { state: 'on' | 'rest' | 'off' | 'leave'; busy: boolean; position: number | null; rank?: QueueRank | null; booking?: TechnicianBookingHint | null };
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
  /** 项目分类（全部收银项目的；钟房筛选等用。编辑技师「能做的项目」用 skillOptions） */
  categories: string[];
  /** 编辑技师「能做的项目」的选项（1206-04）：只列在用、要技师的项目，按分类分组 */
  skillOptions: TechSkillGroup[];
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
    /** 提成（v0.7.1；有「看技师提成」权限才返回）：基本提成、点钟奖励、合计；pending 其中待确认的扩钟（12.08，按建议金额算进合计，没有时不给） */
    commission?: { base: number; bonus: number; total: number; pending?: number };
  }[];
  totals: { clocks: number; designated: number; rotation: number; call: number; extension: number; amount: number; commission?: { base: number; bonus: number; total: number; pending?: number } };
  /** 需要技师、但挂账时没有指定技师的明细（规则不要求必须选技师时会有） */
  unassigned: { clocks: number; amount: number };
}

/** 技师接下来的预约（8.1.38）：几点开始；locked = 已到「开始前锁定」的时候，派钟、前台选技师都当作已约 */
export interface TechnicianBookingHint {
  startsAt: string;
  locked: boolean;
  /** 从这一刻起锁给预约的客人（开始前锁定的提前量算进去了）；看板写的时候都带 */
  lockFrom?: string;
}

/**
 * 现在派一钟（minutes 分钟）会不会撞上他接下来的预约：和服务端派钟同一个算法（booking-guard.ts：钟做到锁定那一刻以后就冲突）。
 * 只看「现在锁没锁」不够：一小时后有预约的，派他一个 90 分钟的照样被拒（试营业前排查，2026-12-31）
 */
export const bookingInWay = (b: TechnicianBookingHint | null | undefined, nowMs: number, minutes: number): boolean =>
  !!b && (b.locked || new Date(b.lockFrom ?? b.startsAt).getTime() < nowMs + minutes * 60_000);
