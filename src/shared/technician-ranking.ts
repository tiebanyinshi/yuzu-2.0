// 技师榜单（技师板块第 5 批，店主 2026-12-16，docs/TECH_1216.md 第 6、7 节；JF11–JF14、JF18、JF22、JF25，改了 TR1、TR3、TR8）：
// 对客屏（座位屏、大堂屏）用的三张榜——新人榜、人气榜、综合榜——与「全部技师」。服务端与页面共用。
//
// 共同口径：近 N 个营业日（默认 7，后台 7 / 14 / 30）、只算已下钟的钟单；窗口是今天之前的 N 个整营业日（不含今天），
// 一个营业日之内名次不变，营业日切换时才换（门店时区，客人看着不跳）；空闲、在忙是实时的。
// 名次怎么排在 rankBoards 里（纯函数，tests/technician-ranking-rules.test.ts 核对）；数从哪来在 server/modules/technician-ranking.ts。

// ───────────────────────── 后台口径（设置 technician_ranking，按店存） ─────────────────────────

export const RANKING_WINDOW_CHOICES = [7, 14, 30] as const;
export type RankingWindowDays = (typeof RANKING_WINDOW_CHOICES)[number];
/** 新人榜最多置顶几位（JF12） */
export const MAX_PINNED_NEWCOMERS = 3;
/** 人气值每一样的权重：0–10 的整数（JF11） */
export const MAX_RANKING_WEIGHT = 10;
export const RANKING_MIN_CLOCKS_MAX = 50;
export const RANKING_BOARD_SIZE_RANGE = [3, 30] as const;
export const RANKING_NEWCOMER_DAYS_RANGE = [7, 365] as const;
/** 名册的对客资料：一句话简介最多 40 字；擅长标签最多 6 个、每个最多 8 字（迁移 708 的约束与这里一致） */
export const MAX_TECH_INTRO = 40;
export const MAX_SKILL_TAGS = 6;
export const MAX_SKILL_TAG = 8;
/** 每位技师最多 3 张照片：第 1 张是封面（JF22，docs/TECH_1216.md 第 5.4 节） */
export const TECH_PHOTO_SLOTS = [1, 2, 3] as const;
export type TechPhotoSlot = (typeof TECH_PHOTO_SLOTS)[number];
export const TECH_PHOTO_SLOT_LABELS: Record<TechPhotoSlot, string> = { 1: '正面照（封面）', 2: '工作照', 3: '生活照' };

export interface RankingWeights {
  /** 点钟 */
  designated: number;
  /** call 钟（系统里的「扩钟」） */
  call: number;
  /** 加钟 */
  extension: number;
}

/** 对客屏上显示哪些（2027-01-02 店主取消技师星级，star 固定为 false） */
export interface RankingDisplay {
  star: boolean;
  status: boolean;
  popularity: boolean;
  overallClocks: boolean;
}

export interface TechnicianRankingRules {
  /** 统计周期（营业日） */
  windowDays: RankingWindowDays;
  /** 入职多少天以内算新人（含入职当天，默认 90） */
  newcomerDays: number;
  /** 新人榜置顶的技师（按先后，最多 3 位，写「店长推荐」）；不再是新人、不能上榜的自动不显示 */
  pinnedNewcomers: number[];
  weights: RankingWeights;
  /** 综合榜（出单量）算不算加钟（默认算） */
  overallIncludesExtension: boolean;
  /** 近 N 天至少几钟才上榜（默认 1；置顶的新人不受这一条限制） */
  minClocks: number;
  /** 每榜显示几位（默认 10）；「全部技师」不限 */
  boardSize: number;
  display: RankingDisplay;
}

export const DEFAULT_TECHNICIAN_RANKING_RULES: TechnicianRankingRules = {
  windowDays: 7,
  newcomerDays: 90,
  pinnedNewcomers: [],
  weights: { designated: 1, call: 1, extension: 1 },
  overallIncludesExtension: true,
  minClocks: 1,
  boardSize: 10,
  display: { star: false, status: true, popularity: true, overallClocks: false },
};

/** 存的设置可能是旧的或缺项：缺的按默认补（嵌套的两项各自补；2027-01-02 取消星级后 display.star 固定为 false） */
export function withRankingDefaults(raw: Partial<TechnicianRankingRules> | null | undefined): TechnicianRankingRules {
  const d = DEFAULT_TECHNICIAN_RANKING_RULES;
  const v = raw ?? {};
  return { ...d, ...v, weights: { ...d.weights, ...v.weights }, display: { ...d.display, ...v.display, star: false }, pinnedNewcomers: [...(v.pinnedNewcomers ?? d.pinnedNewcomers)] };
}

// ───────────────────────── 对客屏读的数据（给座位屏，第 6 批） ─────────────────────────

export const CUSTOMER_BOARDS = ['popular', 'overall', 'newcomer'] as const;
export type CustomerBoard = (typeof CUSTOMER_BOARDS)[number];
export const CUSTOMER_BOARD_LABELS: Record<CustomerBoard | 'all', string> = { popular: '人气榜', overall: '综合榜', newcomer: '新人榜', all: '全部技师' };

/** 对客的状态：空闲 / 在忙（服务中、已派待上、暂离）/ 今天休息（休假、今天没上牌，JF25：照片变灰、不能下单） */
export type CustomerTechStatus = 'idle' | 'busy' | 'rest';
export const CUSTOMER_STATUS_LABELS: Record<CustomerTechStatus, string> = { idle: '空闲', busy: '服务中', rest: '今天休息' };

/** 一位技师在对客屏上的资料（不带姓名、手机、客人、房间；名字是花名，没有花名用名册上的名字） */
export interface CustomerTech {
  id: number;
  techNo: string;
  name: string;
  kind: string;
  /** 技师等级：professional 专业 / premium 资深（价格档跟着它） */
  grade: string;
  gradeLabel: string;
  /** 星级（后台关了「星级」或没填为 null） */
  star: number | null;
  /** 照片地址，按第 1、2、3 张的顺序，空的跳过；第一张是封面 */
  photos: string[];
  intro: string;
  skillTags: string[];
  /** 状态（后台关了「空闲 / 服务中」时仍给，页面只是不写字；今天休息的照样灰显） */
  status: CustomerTechStatus;
  /** 在忙的大约几分钟后空（在钟上的按计划下钟，向上取整）；待上钟、暂离、空闲的为 null */
  freeInMinutes: number | null;
  /** 入职第几天（入职当天是第 1 天）；没填入职日期为 null */
  hiredDays: number | null;
  /** 在本店几年（满一年才算，不满为 0）；没填入职日期为 null */
  yearsInStore: number | null;
  /** 人气值（统计周期内，按权重）；后台关了「人气值」为 null */
  popularity: number | null;
  /** 统计周期内的出单量（综合榜口径）；后台没开「综合榜写钟数」为 null */
  clocks: number | null;
}

/** 榜上的一格 */
export interface CustomerRankEntry {
  techId: number;
  /** 名次（1 起）；新人榜置顶的为 null（写「店长推荐」） */
  rank: number | null;
  /** 前三名的标识（三张榜都给，JF13）；置顶的不给 */
  podium: 1 | 2 | 3 | null;
  pinned: boolean;
  /**
   * 屏上右边写的那一项：新人榜 = 入职天数；人气榜 = 人气值（后台关了为 null）；
   * 综合榜 = 出单量（仅后台开了「综合榜写钟数」时给出，否则为 null）
   */
  value: number | null;
}

export interface CustomerRankingView {
  serverTime: string;
  businessDate: string;
  /** 统计窗口：起止营业日（含），不含今天 */
  window: { days: number; from: string; to: string };
  /** 页面多久取一次状态（秒，技师规则里的「技师榜单刷新间隔」） */
  refreshSeconds: number;
  display: RankingDisplay;
  newcomerDays: number;
  /** 工种筛选：名册的工种字典顺序，只列榜上有人的 */
  kinds: string[];
  /** 出现在任何一张榜或「全部技师」里的技师 */
  techs: CustomerTech[];
  boards: Record<CustomerBoard, CustomerRankEntry[]>;
  /** 全部技师：今天在店的（空闲在前，其次快空的），不限人数 */
  all: number[];
}

/** 技师详情（点照片弹出的大卡） */
export interface CustomerTechDetail {
  serverTime: string;
  businessDate: string;
  window: { days: number; from: string; to: string };
  display: RankingDisplay;
  tech: CustomerTech;
  /** 在哪几张榜上、第几名（不在榜上的不列） */
  ranks: { board: CustomerBoard; rank: number | null; pinned: boolean }[];
}

// ───────────────────────── 后台表单 ─────────────────────────

/** 后台「对客屏 → 技师榜单」里列的一位技师（只列在职的） */
export interface RankingAdminTech {
  id: number;
  techNo: string;
  name: string;
  kind: string;
  listed: boolean;
  suspended: boolean;
  customerVisible: boolean;
  photoCount: number;
  hiredOn: string | null;
  hiredDays: number | null;
  newcomer: boolean;
  /** 统计周期内的钟数（综合榜口径）与人气值 */
  clocks: number;
  popularity: number;
}

export interface TechnicianRankingAdmin {
  rules: TechnicianRankingRules;
  defaults: TechnicianRankingRules;
  updatedAt: string | null;
  updatedBy: string | null;
  businessDate: string;
  window: { days: number; from: string; to: string };
  technicians: RankingAdminTech[];
  /** 能不能改口径（「修改门店规则」）；能不能补照片、开对客展示（「维护技师名册」） */
  canEdit: boolean;
  canEditRoster: boolean;
}

// ───────────────────────── 名次怎么排（纯函数） ─────────────────────────

/** 一位技师在统计周期内的钟数（已下钟的钟单挂的、没作废的明细；加钟单列，点钟、扩钟、轮钟都不含加钟） */
export interface RankingStats {
  designated: number;
  call: number;
  rotation: number;
  extension: number;
}
export const EMPTY_STATS: RankingStats = { designated: 0, call: 0, rotation: 0, extension: 0 };

export const popularityOf = (s: RankingStats, w: RankingWeights) => s.designated * w.designated + s.call * w.call + s.extension * w.extension;
export const clocksOf = (s: RankingStats, includeExtension: boolean) => s.designated + s.call + s.rotation + (includeExtension ? s.extension : 0);

/** 排名用的一位技师（服务端从名册与钟房算好） */
export interface RankingCandidate {
  id: number;
  techNo: string;
  /** 名册顺序（同分最后按它，越小越前） */
  order: number;
  hiredOn: string | null;
  hiredDays: number | null;
  /** 在职、挂牌、今天没停牌、有照片、开了对客展示（不看钟数） */
  eligible: boolean;
  status: CustomerTechStatus;
  freeInMinutes: number | null;
  star: number | null;
  stats: RankingStats;
}

/** 入职第几天：入职当天是第 1 天；入职日期在今天之后的（填错了）当 0 */
export function hiredDaysOf(hiredOn: string | null, businessDate: string): number | null {
  if (!hiredOn) return null;
  const diff = Math.round((Date.parse(`${businessDate}T00:00:00Z`) - Date.parse(`${hiredOn}T00:00:00Z`)) / 86_400_000);
  return Math.max(0, diff + 1);
}
/** 在本店满几年 */
export function yearsInStoreOf(hiredOn: string | null, businessDate: string): number | null {
  if (!hiredOn) return null;
  const [y1, m1, d1] = hiredOn.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = businessDate.split('-').map(Number) as [number, number, number];
  return Math.max(0, y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0));
}
export const isNewcomer = (hiredDays: number | null, newcomerDays: number) => hiredDays !== null && hiredDays >= 1 && hiredDays <= newcomerDays;

/** 统计窗口：今天之前的 N 个整营业日 */
export function rankingWindow(businessDate: string, days: number): { days: number; from: string; to: string } {
  const at = (n: number) => new Date(Date.parse(`${businessDate}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  return { days, from: at(days), to: at(1) };
}

const podium = (rank: number | null): 1 | 2 | 3 | null => (rank !== null && rank <= 3 ? (rank as 1 | 2 | 3) : null);
const byOrder = (a: RankingCandidate, b: RankingCandidate) => a.order - b.order;

/**
 * 三张榜与「全部技师」（docs/TECH_1216.md 第 6 节）：
 *   · 上榜：eligible 且统计周期内的出单量 ≥ minClocks（新人榜置顶的不看钟数）；
 *   · 新人榜：入职 newcomerDays 天以内的，按出单量排，同分入职晚的在前；置顶的排最前（按设置的先后），名次从下一位起算 1；
 *   · 人气榜：人气值 = 点钟 × 权重 + call 钟 × 权重 + 加钟 × 权重，同分点钟多的在前；人气值为 0 的不上；
 *   · 综合榜：出单量（算不算加钟看设置），同分人气值高的在前；
 *   · 各榜最后都按名册顺序；每榜 boardSize 位；
 *   · 全部技师：eligible 且今天在店的（不看钟数），空闲在前，在忙的按几分钟后空（不知道的排后），再按名册顺序。
 */
export function rankBoards(
  candidates: readonly RankingCandidate[],
  rules: TechnicianRankingRules,
): { boards: Record<CustomerBoard, CustomerRankEntry[]>; all: number[]; popularity: Map<number, number>; clocks: Map<number, number> } {
  const popularity = new Map(candidates.map((c) => [c.id, popularityOf(c.stats, rules.weights)]));
  const clocks = new Map(candidates.map((c) => [c.id, clocksOf(c.stats, rules.overallIncludesExtension)]));
  const pop = (c: RankingCandidate) => popularity.get(c.id)!;
  const clk = (c: RankingCandidate) => clocks.get(c.id)!;
  const ranked = candidates.filter((c) => c.eligible && clk(c) >= rules.minClocks);
  const size = rules.boardSize;
  const numbered = (list: RankingCandidate[], value: (c: RankingCandidate) => number | null): CustomerRankEntry[] =>
    list.slice(0, size).map((c, i) => ({ techId: c.id, rank: i + 1, podium: podium(i + 1), pinned: false, value: value(c) }));

  const popular = numbered(
    ranked.filter((c) => pop(c) > 0).sort((a, b) => pop(b) - pop(a) || b.stats.designated - a.stats.designated || byOrder(a, b)),
    (c) => (rules.display.popularity ? pop(c) : null),
  );
  const overall = numbered(
    [...ranked].sort((a, b) => clk(b) - clk(a) || pop(b) - pop(a) || byOrder(a, b)),
    (c) => (rules.display.overallClocks ? clk(c) : null),
  );

  const newcomer = (c: RankingCandidate) => isNewcomer(c.hiredDays, rules.newcomerDays);
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const pinned = [...new Set(rules.pinnedNewcomers)]
    .slice(0, MAX_PINNED_NEWCOMERS)
    .map((id) => byId.get(id))
    .filter((c): c is RankingCandidate => !!c && c.eligible && newcomer(c));
  const pinnedIds = new Set(pinned.map((c) => c.id));
  const rest = ranked.filter((c) => newcomer(c) && !pinnedIds.has(c.id)).sort((a, b) => clk(b) - clk(a) || (b.hiredOn ?? '').localeCompare(a.hiredOn ?? '') || byOrder(a, b));
  const newcomers: CustomerRankEntry[] = [
    ...pinned.map((c) => ({ techId: c.id, rank: null, podium: null, pinned: true, value: c.hiredDays })),
    ...rest.map((c, i) => ({ techId: c.id, rank: i + 1, podium: podium(i + 1), pinned: false, value: c.hiredDays })),
  ].slice(0, size);

  const statusRank: Record<CustomerTechStatus, number> = { idle: 0, busy: 1, rest: 2 };
  const all = candidates
    .filter((c) => c.eligible && c.status !== 'rest')
    .sort((a, b) => statusRank[a.status] - statusRank[b.status] || (a.freeInMinutes ?? Infinity) - (b.freeInMinutes ?? Infinity) || byOrder(a, b))
    .map((c) => c.id);

  return { boards: { popular, overall, newcomer: newcomers }, all, popularity, clocks };
}

export const technicianPhotoUrl = (id: number | null) => (id === null ? null : `/api/technician-photos/${id}`);

/** 名册上三张照片的地址：按第 1、2、3 张的顺序，空的跳过 */
export const photoUrlsOf = (ids: readonly (number | null)[]) => ids.filter((x): x is number => x !== null).map((x) => technicianPhotoUrl(x)!);
