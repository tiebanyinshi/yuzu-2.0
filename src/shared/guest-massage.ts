// 对客按摩双 APK（包房按摩 / 休息按摩，店主 2026-12-19 方式 C + 2026-12-20 实时钟房同步升级）：
//   · 包房按摩（mode = 'room'）：SPA / 康美 / 康养 / 康疗 / 中医 / 面护 / 头疗，仅保留项目分类筛选（取消按时长筛选）；
//     实时跟随系统钟房（≤ 0.5 秒推送，无需手动刷新），展示全量在岗/上钟中/即将上班（≤ 10 分钟）挂牌技师（无照片显示工号占位卡）；
//     支持正在上钟与即将上班技师提前下单预约（带预计/约定时间）；首次下单仅整项下单，客人要求加钟时需服务员权限卡二次确认后再行加钟
//     （> 70 分钟或双钟项目按后台 singleClockMaxMinutes / clock_kind 规则区分加单钟/加双钟，价格随之变动并实时同步康美）。
//   · 休息按摩（mode = 'lounge'）：严格聚焦足浴 / 采耳；空闲技师直接挂账派钟到当前床位并 0.5 秒推送康美；
//     在钟技师可排下一钟或预约时间，即将上班技师推送康美衔接；二次确认加钟同上实时挂账并通知康美。

import type { ClockKind } from './catalog';
import type { ExtendMode, ExtendOption } from './clockroom';
import type { Permission } from './permissions';

export const GUEST_MASSAGE_MODES = ['room', 'lounge'] as const;
export type GuestMassageMode = (typeof GUEST_MASSAGE_MODES)[number];

export const GUEST_MASSAGE_MODE_META: Record<GuestMassageMode, { title: string; subtitle: string; badge: string; fulfillment: GuestMassageFulfillment }> = {
  room: {
    title: '包房按摩',
    subtitle: 'PRIVATE MASSAGE',
    badge: '包房专享',
    fulfillment: 'arrange_queue',
  },
  lounge: {
    title: '休息按摩',
    subtitle: 'LOUNGE MASSAGE',
    badge: '足浴 · 采耳',
    fulfillment: 'dispatched',
  },
};

export type GuestMassageFulfillment = 'arrange_queue' | 'dispatched';
export type GuestMassageOrderStatus = 'pending' | 'dispatched' | 'arranged' | 'cancelled';
export type GuestMassageOrderKind = 'new' | 'extend';

export const GUEST_MASSAGE_ORDER_STATUS_LABELS: Record<GuestMassageOrderStatus, string> = {
  pending: '待康美排房',
  dispatched: '已直连派钟',
  arranged: '已排房出单',
  cancelled: '已取消',
};

/** 门店设置键：包房按摩 / 休息按摩系统项目分类映射与解锁规则 */
export const GUEST_MASSAGE_CONFIG_KEY = 'guest_massage_config';

/** 员工固定权限卡单次解锁默认有效秒数 */
export const GUEST_MASSAGE_UNLOCK_TTL_DEFAULT = 60;
export const GUEST_MASSAGE_UNLOCK_TTL_MIN = 15;
export const GUEST_MASSAGE_UNLOCK_TTL_MAX = 300;
/** 对客屏钟房实时长轮询单次等待秒数（≤ 0.5 秒自动推送） */
export const GUEST_MASSAGE_CATALOG_LIVE_WAIT_SECONDS = 25;
/** 下一班次技师提前预告窗口（分钟）：距离开班 ≤ 10 分钟内显示 */
export const GUEST_MASSAGE_UPCOMING_WINDOW_MINUTES = 10;
/** 康美实时长轮询等待秒数 */
export const GUEST_MASSAGE_LIVE_WAIT_SECONDS = 25;
/** 下单完成页自动回首页秒数 */
export const GUEST_MASSAGE_DONE_RESET_SECONDS = 20;
/** 整屏无操作自动复位秒数 */
export const GUEST_MASSAGE_IDLE_RESET_SECONDS = 90;
/** 取消待排房单的原因最大长度 */
export const GUEST_MASSAGE_CANCEL_REASON_MAX = 60;
export const GUEST_MASSAGE_CANCEL_REASONS = ['客人改主意了', '暂满房改约其他时间', '项目或技师需调整', '非本人误刷'] as const;

/** 未手工配置分类映射时的智能默认关键字（按系统项目分类名称匹配） */
export const DEFAULT_ROOM_GROUP_KEYWORDS = ['SPA', 'spa', '康美', '康养', '康疗', '中医', '面护', '头疗', '足浴包房'] as const;
export const DEFAULT_LOUNGE_GROUP_KEYWORDS = ['足浴', '足疗', '足部', '采耳', '大堂按摩', '修脚'] as const;
const LOUNGE_STRICT_ITEM_RE = /足|脚|腿|修脚|采耳|耳道|耳烛|耳/;

export interface GuestMassageConfig {
  /** 包房按摩勾选的系统项目分类（空数组 = 按默认关键字自动匹配） */
  roomGroups: string[];
  /** 休息按摩勾选的系统项目分类（空数组 = 按默认关键字自动匹配） */
  loungeGroups: string[];
  /** 权限卡单次解锁有效期（秒） */
  unlockTtlSeconds: number;
  /** 确认安排页是否显示项目参考标价 */
  showPriceOnConfirm: boolean;
}

export const DEFAULT_GUEST_MASSAGE_CONFIG: GuestMassageConfig = {
  roomGroups: [],
  loungeGroups: [],
  unlockTtlSeconds: GUEST_MASSAGE_UNLOCK_TTL_DEFAULT,
  showPriceOnConfirm: true,
};

const cleanGroupList = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const x of raw) {
    if (typeof x !== 'string') continue;
    const s = x.trim();
    if (s && s.length <= 20 && !out.includes(s)) out.push(s);
    if (out.length >= 40) break;
  }
  return out;
};

export function normalizeGuestMassageConfig(raw: unknown): GuestMassageConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_GUEST_MASSAGE_CONFIG };
  const r = raw as Record<string, unknown>;
  const ttlRaw = typeof r.unlockTtlSeconds === 'number' && Number.isFinite(r.unlockTtlSeconds) ? Math.round(r.unlockTtlSeconds) : GUEST_MASSAGE_UNLOCK_TTL_DEFAULT;
  const unlockTtlSeconds = Math.min(GUEST_MASSAGE_UNLOCK_TTL_MAX, Math.max(GUEST_MASSAGE_UNLOCK_TTL_MIN, ttlRaw));
  return {
    roomGroups: cleanGroupList(r.roomGroups),
    loungeGroups: cleanGroupList(r.loungeGroups),
    unlockTtlSeconds,
    showPriceOnConfirm: typeof r.showPriceOnConfirm === 'boolean' ? r.showPriceOnConfirm : true,
  };
}

/** 某个系统项目分类名归属哪种 APK 模式（优先按后台勾选，未配置时按关键字默认识别；休息按摩默认排除带「包房」的分类） */
export function groupMatchesMode(groupName: string, mode: GuestMassageMode, config: GuestMassageConfig): boolean {
  const configured = mode === 'room' ? config.roomGroups : config.loungeGroups;
  if (configured.length > 0) return configured.includes(groupName);
  const name = groupName.trim();
  if (!name) return false;
  if (mode === 'lounge' && name.includes('包房')) return false;
  const keywords = mode === 'room' ? DEFAULT_ROOM_GROUP_KEYWORDS : DEFAULT_LOUNGE_GROUP_KEYWORDS;
  return keywords.some((kw) => name.includes(kw));
}

/**
 * 休息按摩未手工指定分类映射时，在大堂通用分类（如「大堂按摩」）内只保留足浴/采耳相关项目；
 * 后台手工勾选了分类则完全按勾选分类展示。
 */
export function itemMatchesMode(item: { groupName: string; name: string }, mode: GuestMassageMode, config: GuestMassageConfig): boolean {
  if (mode !== 'lounge' || config.loungeGroups.length > 0) return true;
  if (item.groupName.includes('足') || item.groupName.includes('耳')) return true;
  return LOUNGE_STRICT_ITEM_RE.test(item.name);
}

/** 休息按摩未手工指定时，把大堂通用分类内项目归为直观的「足浴 / 采耳」展示分类名 */
export function displayGroupNameFor(item: { groupName: string; name: string }, mode: GuestMassageMode, config: GuestMassageConfig): string {
  if (mode !== 'lounge' || config.loungeGroups.length > 0) return item.groupName;
  if (item.groupName.includes('采耳') || item.groupName.includes('耳')) return '采耳';
  if (item.groupName.includes('足') || item.groupName.includes('修脚')) return '足浴';
  if (/采耳|耳道|耳烛|耳/.test(item.name)) return '采耳';
  if (/足|脚|腿|修脚/.test(item.name)) return '足浴';
  return item.groupName;
}

/** 在给定系统项目分类清单中，筛选出当前模式展示的大类列表（保持系统原排序） */
export function groupsForMode(allGroups: readonly string[], mode: GuestMassageMode, config: GuestMassageConfig): string[] {
  const matched = allGroups.filter((g) => groupMatchesMode(g, mode, config));
  if (matched.length > 0) return matched;
  return [...allGroups];
}

export interface GuestMassageTechPriceQuote {
  priceCents: number;
  tierLabel: string;
  /** 按后台单双钟分界（默认 70 分钟）与项目钟型算出的加钟选项 */
  extendOptions: ExtendOption[];
}

export interface GuestMassageItem {
  id: number;
  name: string;
  /** 系统按摩项目分类名（休息按摩默认归类为足浴 / 采耳；手工配置则原样展示系统分类名） */
  groupName: string;
  /** 原收银分类 */
  category: string;
  durationMinutes: number | null;
  /** 项目钟型（后台显式标了 single/double 时有值，否则按 singleClockMaxMinutes 自动判） */
  clockKind: ClockKind | null;
  /** 实际判定的单/双钟类型（跟随后台 singleClockMaxMinutes 规则） */
  clockCategory: ClockKind;
  /** 最低参考标价（分，用于列表或默认展示） */
  minPriceCents: number;
  /** 最高参考标价（分，用于列表展示资深价区间） */
  maxPriceCents: number;
  /** 按默认档位算出的加钟选项（供列表/头图展示单双钟加钟价） */
  defaultExtendOptions: ExtendOption[];
  /** 按技师编号索引的该技师对应档位标价（分）、档位名与加钟选项 */
  priceByTech: Record<number, GuestMassageTechPriceQuote>;
  /** 可做该项目的在墙技师 ID 列表（空闲在前、即将上班其次、上钟中按剩余时间靠后） */
  techIds: number[];
}

export type GuestMassageTechStatus = 'idle' | 'busy' | 'upcoming' | 'off';

export interface GuestMassageTech {
  id: number;
  techNo: string;
  name: string;
  kind: string;
  gradeLabel: string;
  star: number | null;
  photos: string[];
  intro: string;
  specialties: string[];
  status: GuestMassageTechStatus;
  /** 上钟中预计几分钟后下钟（精确到分钟，前端也会按 plannedEndAt 每秒同步倒计时） */
  freeInMinutes: number | null;
  /** 上钟中预计下钟时刻（ISO，含暂停顺延） */
  plannedEndAt: string | null;
  /** 下一班次即将上班（≤ 10 分钟内）还剩几分钟可上钟 */
  upcomingInMinutes: number | null;
  /** 下一班次开班时刻（ISO） */
  upcomingAt: string | null;
  /** 当日排班名称（如「中班」「晚班」） */
  shiftName: string | null;
  hiredDays: number | null;
  isRecommended: boolean;
  /** 该技师可做的当前模式项目 ID 列表 */
  itemIds: number[];
}

/** 当前房间 / 床位（或按客人手牌查回）可发起「二次确认加钟」的在钟记录 */
export interface GuestMassageActiveSession {
  sessionId: number;
  sessionNo: string;
  status: 'waiting' | 'serving';
  spaceLabel: string;
  tagHint: string;
  itemId: number;
  itemName: string;
  techId: number;
  techNo: string;
  techName: string;
  tierLabel: string;
  clocks: number;
  minutes: number;
  startedAt: string | null;
  plannedEnd: string | null;
  pausedAt: string | null;
  /** 单钟 / 双钟判定（跟随后台 singleClockMaxMinutes 与 clock_kind） */
  clockCategory: ClockKind;
  /** 可选加钟档位（单钟 1 项；双钟 2 项：加单钟半价半时长 / 加双钟原价全时长） */
  extendOptions: ExtendOption[];
}

export interface GuestMassageView {
  serverTime: string;
  mode: GuestMassageMode;
  space: { id: number; code: string; label: string; businessType: string };
  config: GuestMassageConfig;
  clockRules: { singleClockMaxMinutes: number; defaultMinutes: number };
  /** 系统当前有效的项目大类顺序（仅当前模式包含的分类） */
  groups: string[];
  /** 保留字段兼容旧接口（APK 页面已取消按时长筛选，仅展示项目分类） */
  durations: number[];
  items: GuestMassageItem[];
  techs: GuestMassageTech[];
  /** 当前绑定房间 / 床位正在上钟或待上钟的钟单（供客人要求加钟时发起二次确认加钟） */
  activeSessions: GuestMassageActiveSession[];
}

/** 对客屏实时长轮询回包（≤ 0.5 秒随钟房变更唤醒） */
export interface GuestMassageCatalogLivePayload {
  version: string;
  view: GuestMassageView;
}

/** 提取并排序唯一时长档（分钟） */
export function durationOptionsOf(items: readonly Pick<GuestMassageItem, 'durationMinutes'>[]): number[] {
  const set = new Set<number>();
  for (const it of items) {
    if (typeof it.durationMinutes === 'number' && Number.isFinite(it.durationMinutes) && it.durationMinutes > 0) {
      set.add(Math.round(it.durationMinutes));
    }
  }
  return [...set].sort((a, b) => a - b);
}

/** 按大类（全部 = null）与可选时长（全部 = null）过滤项目 */
export function filterGuestMassageItems<T extends Pick<GuestMassageItem, 'groupName' | 'durationMinutes'>>(items: readonly T[], filter: { group: string | null; duration?: number | null }): T[] {
  const dur = filter.duration ?? null;
  return items.filter((it) => (filter.group === null || it.groupName === filter.group) && (dur === null || it.durationMinutes === dur));
}

export interface GuestMassageUnlockView {
  unlockToken: string;
  staffId: number;
  staffName: string;
  cardLabel: string;
  expiresAt: string;
  serverTime: string;
}

export interface GuestMassageTagCheck {
  tagHint: string;
}

export interface GuestMassageOrderView {
  id: number;
  clientKey: string;
  mode: GuestMassageMode;
  orderKind: GuestMassageOrderKind;
  extendMode: ExtendMode | null;
  scheduledAt: string | null;
  targetSessionId: number | null;
  fulfillment: GuestMassageFulfillment;
  status: GuestMassageOrderStatus;
  sourceSpaceId: number;
  sourceSpaceLabel: string;
  tagHint: string;
  techId: number;
  techNo: string;
  techName: string;
  itemId: number;
  itemName: string;
  itemCategory: string;
  durationMinutes: number | null;
  amountCents: number;
  unlockedByName: string;
  createdAt: string;
  arrangedSpaceLabel: string | null;
  arrangedByName: string | null;
  arrangedAt: string | null;
  ackedByName: string | null;
  ackedAt: string | null;
  cancelReason: string;
}

/** 康美「项目安排」与「康美养生」侧看到的完整订单（含完整手牌号，便于一键带入排房或实时知晓加钟/预约变更） */
export interface GuestMassageDeskOrder extends GuestMassageOrderView {
  tagCode: string;
  visitId: number;
  guestName: string;
  seatOrderId: number | null;
  sessionId: number | null;
}

export interface GuestMassageLivePayload {
  serverTime: string;
  version: string;
  orders: GuestMassageDeskOrder[];
}

export interface MassageUnlockCardRow {
  id: number;
  staffId: number;
  staffName: string;
  staffRoleLabel: string;
  staffActive: boolean;
  cardHint: string;
  label: string;
  active: boolean;
  createdByName: string;
  createdAt: string;
  revokedByName: string | null;
  revokedAt: string | null;
}

export interface GuestMassageAdminView {
  config: GuestMassageConfig;
  allGroups: string[];
  cards: MassageUnlockCardRow[];
  staffOptions: { id: number; displayName: string; roleLabel: string }[];
  canManageCards: boolean;
  canEditConfig: boolean;
}

/** 康美「项目安排」与「康美养生」能接收对客按摩实时新单的权限判定 */
export function canViewGuestMassageOrders(can: (p: Permission) => boolean): boolean {
  return can('room.arrange') || can('room.operate') || can('technician.dispatch') || can('frontdesk.operate');
}

/** 对客按摩订单页是否允许排房/确认/取消 */
export function canHandleGuestMassageOrders(can: (p: Permission) => boolean): boolean {
  return can('room.arrange') || can('room.operate') || can('technician.dispatch');
}
