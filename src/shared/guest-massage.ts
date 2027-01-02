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
/** 钟房快速撤销休息按摩直连单的窗口（分钟）：超时或已上钟后改走钟房「取消派钟 / 退钟」 */
export const SEAT_CANCEL_MINUTES = 2;
export const SEAT_CANCEL_REASON_MAX = 60;
export const SEAT_CANCEL_REASONS = ['客人说不是本人下的', '客人改主意了', '技师今天做不了', '项目做不了'] as const;

/** 未手工配置分类映射时的智能默认关键字（按系统项目分类名称匹配） */
export const DEFAULT_ROOM_GROUP_KEYWORDS = ['SPA', 'spa', '康美', '康养', '康疗', '中医', '中式理疗', '面护', '头疗', '包房足浴', '足浴包房'] as const;
export const DEFAULT_LOUNGE_GROUP_KEYWORDS = ['足浴', '足疗', '足部', '采耳', '大堂按摩', '修脚'] as const;
const LOUNGE_STRICT_ITEM_RE = /足|脚|腿|修脚|采耳|耳道|耳烛|耳/;

/** 唯一项目分类的轻量引用（供对客双 APK 按 category_id 关联与读取 guestDisplayName） */
export interface GuestMassageGroupRef {
  id: number;
  name: string;
  venueScope?: import('./item-room-groups').ItemVenueScope;
  guestDisplayName?: string | null;
}

/** 仅限包房按摩 APK 展示的系统分类（未按 ID 显式配置时的默认关键字兜底） */
export function isRoomOnlyMassageGroup(groupName: string): boolean {
  return groupName.trim().includes('包房');
}

/** 对客按摩 APK 项目分类展示名：优先读唯一分类的 guestDisplayName（如「中医 → 中式理疗」），空则显示系统分类名 */
export function guestDisplayGroupLabel(group: string | Pick<GuestMassageGroupRef, 'name' | 'guestDisplayName'>, mode: GuestMassageMode = 'room'): string {
  if (typeof group !== 'string') {
    const custom = group.guestDisplayName?.trim();
    return custom || group.name.trim();
  }
  const name = group.trim();
  if (mode === 'room' && name === '中医') return '中式理疗';
  return name;
}

export interface GuestMassageConfig {
  /** 包房按摩勾选的唯一项目分类 ID（MC3 主键关联，空数组时兼容读 roomGroups 或按默认关键字匹配） */
  roomGroupIds?: number[];
  /** 休息按摩勾选的唯一项目分类 ID（MC3 主键关联） */
  loungeGroupIds?: number[];
  /** 包房按摩勾选的系统项目分类名（兼容历史读取） */
  roomGroups: string[];
  /** 休息按摩勾选的系统项目分类名（兼容历史读取） */
  loungeGroups: string[];
  /** 权限卡单次解锁有效期（秒） */
  unlockTtlSeconds: number;
  /** 确认安排页是否显示项目参考标价 */
  showPriceOnConfirm: boolean;
}

export const DEFAULT_GUEST_MASSAGE_CONFIG: GuestMassageConfig = {
  roomGroupIds: [],
  loungeGroupIds: [],
  roomGroups: [],
  loungeGroups: [],
  unlockTtlSeconds: GUEST_MASSAGE_UNLOCK_TTL_DEFAULT,
  showPriceOnConfirm: true,
};

const cleanGroupIdList = (raw: unknown): number[] => {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (const x of raw) {
    const n = typeof x === 'number' ? x : typeof x === 'string' && /^[1-9]\d*$/.test(x) ? Number(x) : NaN;
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
    if (out.length >= 40) break;
  }
  return out;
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
  const roomGroupIds = cleanGroupIdList(r.roomGroupIds);
  const loungeGroupIds = cleanGroupIdList(r.loungeGroupIds);
  const roomGroups = cleanGroupList(r.roomGroups);
  const rawLoungeGroups = cleanGroupList(r.loungeGroups);
  const loungeGroups: string[] = [];
  const migratedRoomGroups: string[] = [];
  for (const g of rawLoungeGroups) {
    if (isRoomOnlyMassageGroup(g)) migratedRoomGroups.push(g);
    else loungeGroups.push(g);
  }
  // 历史后台配置曾将「足浴包房」等包房分类勾在休息按摩下时，自动迁出并在包房按摩手工清单非空时迁入包房按摩
  if (migratedRoomGroups.length > 0 && roomGroups.length > 0) {
    for (const g of migratedRoomGroups) {
      if (!roomGroups.includes(g) && roomGroups.length < 40) roomGroups.push(g);
    }
  }
  return {
    roomGroupIds,
    loungeGroupIds,
    roomGroups,
    loungeGroups,
    unlockTtlSeconds,
    showPriceOnConfirm: typeof r.showPriceOnConfirm === 'boolean' ? r.showPriceOnConfirm : true,
  };
}

/**
 * 结合当前唯一项目分类主表校准对客按摩双 APK 分类配置（兼容 1194 迁移遗留在 loungeGroupIds 中的「包房足浴」等包房分类）：
 *   · 自动将 loungeGroupIds / loungeGroups 中含「包房」的分类移出休息按摩；
 *   · 若包房按摩已手工勾选分类清单（roomGroupIds / roomGroups 非空），将移出的包房分类自动并入包房按摩；
 *   · 同步刷新 roomGroups / loungeGroups 名称镜像，不改动未迁移过且被后台主动取消的包房勾选项。
 */
export function reconcileGuestMassageConfigWithGroups(config: GuestMassageConfig, allGroups: readonly Pick<GuestMassageGroupRef, 'id' | 'name' | 'venueScope'>[]): GuestMassageConfig {
  const roomOnly = allGroups.filter((g) => !g.venueScope || g.venueScope === 'room');
  const byId = new Map(roomOnly.map((g) => [g.id, g]));
  const byName = new Map(roomOnly.map((g) => [g.name.trim(), g]));

  const rawRoomIds =
    (config.roomGroupIds?.length ?? 0) > 0 ? config.roomGroupIds!.filter((id) => byId.has(id)) : config.roomGroups.map((n) => byName.get(n.trim())?.id).filter((id): id is number => id !== undefined);

  const rawLoungeIds =
    (config.loungeGroupIds?.length ?? 0) > 0
      ? config.loungeGroupIds!.filter((id) => byId.has(id))
      : config.loungeGroups.map((n) => byName.get(n.trim())?.id).filter((id): id is number => id !== undefined);

  const loungeGroupIds: number[] = [];
  const migratedToRoomIds: number[] = [];
  for (const id of rawLoungeIds) {
    const g = byId.get(id)!;
    if (isRoomOnlyMassageGroup(g.name)) {
      if (!migratedToRoomIds.includes(id)) migratedToRoomIds.push(id);
    } else if (!loungeGroupIds.includes(id)) {
      loungeGroupIds.push(id);
    }
  }

  // 若 normalizeGuestMassageConfig 已先行将旧名称字段中的包房分类迁进 roomGroups，也一并补齐其主键 ID
  if (rawRoomIds.length > 0) {
    for (const name of config.roomGroups) {
      if (!isRoomOnlyMassageGroup(name)) continue;
      const g = byName.get(name.trim());
      if (g && !rawRoomIds.includes(g.id) && !migratedToRoomIds.includes(g.id)) {
        migratedToRoomIds.push(g.id);
      }
    }
  }

  const roomGroupIds = [...new Set(rawRoomIds)];
  if (migratedToRoomIds.length > 0 && roomGroupIds.length > 0) {
    for (const id of migratedToRoomIds) {
      if (!roomGroupIds.includes(id) && roomGroupIds.length < 40) roomGroupIds.push(id);
    }
  }

  const hasKnownGroups = roomOnly.length > 0;
  return {
    ...config,
    roomGroupIds,
    loungeGroupIds,
    roomGroups: roomGroupIds.length > 0 ? roomGroupIds.map((id) => byId.get(id)!.name) : hasKnownGroups ? [] : config.roomGroups,
    loungeGroups: loungeGroupIds.length > 0 ? loungeGroupIds.map((id) => byId.get(id)!.name) : hasKnownGroups ? [] : config.loungeGroups.filter((n) => !isRoomOnlyMassageGroup(n)),
  };
}

/** 按唯一项目分类对象判断归属哪种 APK 模式（MC3：优先按 category_id 匹配，排除非 room 浴区分类，休息按摩硬性排除包房分类） */
export function groupObjMatchesMode(g: GuestMassageGroupRef, mode: GuestMassageMode, config: GuestMassageConfig): boolean {
  if (g.venueScope && g.venueScope !== 'room') return false;
  if (mode === 'lounge' && isRoomOnlyMassageGroup(g.name)) return false;
  const configuredIds = mode === 'room' ? (config.roomGroupIds ?? []) : (config.loungeGroupIds ?? []);
  if (configuredIds.length > 0) return configuredIds.includes(g.id);
  return groupMatchesMode(g.name, mode, config);
}

/** 某个系统项目分类名归属哪种 APK 模式（未按 ID 配置时的兼容判断） */
export function groupMatchesMode(groupName: string, mode: GuestMassageMode, config: GuestMassageConfig): boolean {
  const name = groupName.trim();
  if (!name) return false;
  if (mode === 'lounge' && isRoomOnlyMassageGroup(name)) return false;
  const configured = mode === 'room' ? config.roomGroups : config.loungeGroups;
  if (configured.length > 0) return configured.includes(name);
  const keywords = mode === 'room' ? DEFAULT_ROOM_GROUP_KEYWORDS : DEFAULT_LOUNGE_GROUP_KEYWORDS;
  return keywords.some((kw) => name.includes(kw));
}

/**
 * 休息按摩未手工指定分类映射时，在大堂通用分类（如「大堂按摩」）内只保留足浴/采耳相关项目；
 * 后台手工勾选了分类（ID 或名称）则完全按勾选分类展示。
 */
export function itemMatchesMode(item: { groupName: string; name: string }, mode: GuestMassageMode, config: GuestMassageConfig): boolean {
  if (mode !== 'lounge' || (config.loungeGroupIds?.length ?? 0) > 0 || config.loungeGroups.length > 0) return true;
  if (item.groupName.includes('足') || item.groupName.includes('耳')) return true;
  return LOUNGE_STRICT_ITEM_RE.test(item.name);
}

/** 对客展示分类名：优先读唯一分类的 guestDisplayName；休息按摩未手工指定时归为直观的「足浴 / 采耳」 */
export function displayGroupNameFor(item: { groupName: string; guestDisplayName?: string | null; name: string }, mode: GuestMassageMode, config: GuestMassageConfig): string {
  const custom = item.guestDisplayName?.trim();
  if (mode === 'room') return custom || guestDisplayGroupLabel(item.groupName, mode);
  if ((config.loungeGroupIds?.length ?? 0) > 0 || config.loungeGroups.length > 0) return custom || item.groupName;
  if (item.groupName.includes('采耳') || item.groupName.includes('耳')) return '采耳';
  if (item.groupName.includes('足') || item.groupName.includes('修脚')) return '足浴';
  if (/采耳|耳道|耳烛|耳/.test(item.name)) return '采耳';
  if (/足|脚|腿|修脚/.test(item.name)) return '足浴';
  return custom || item.groupName;
}

/** 在给定系统项目分类对象清单中筛选出当前模式展示的大类列表（MC3：按 ID 关联 + 自动校准遗留包房分类 + 排除浴区分类） */
export function groupRefsForMode(allGroups: readonly GuestMassageGroupRef[], mode: GuestMassageMode, config: GuestMassageConfig): GuestMassageGroupRef[] {
  const effective = reconcileGuestMassageConfigWithGroups(config, allGroups);
  const roomOnly = allGroups.filter((g) => !g.venueScope || g.venueScope === 'room');
  const matched = roomOnly.filter((g) => groupObjMatchesMode(g, mode, effective));
  if (matched.length > 0) return matched;
  return mode === 'lounge' ? roomOnly.filter((g) => !isRoomOnlyMassageGroup(g.name)) : [...roomOnly];
}

/** 在给定系统项目分类名称清单中筛选出当前模式展示的大类列表（兼容旧调用） */
export function groupsForMode(allGroups: readonly string[], mode: GuestMassageMode, config: GuestMassageConfig): string[] {
  const matched = allGroups.filter((g) => groupMatchesMode(g, mode, config));
  if (matched.length > 0) return matched;
  return mode === 'lounge' ? allGroups.filter((g) => !isRoomOnlyMassageGroup(g)) : [...allGroups];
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
  /** 累计已结束暂停秒数（供对客终端按共享口径精确计算距离下钟剩余时间） */
  pausedSeconds?: number;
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

/** 双 APK 技师核对工号与客人手牌上钟结果 */
export interface GuestMassageClockStartResult {
  sessionId: number;
  sessionNo: string;
  status: 'serving';
  techNo: string;
  techName: string;
  itemName: string;
  spaceLabel: string;
  tagHint: string;
  startedAt: string;
  plannedEnd: string | null;
  byCardSwipe: boolean;
}

/** 双 APK 技师输入工号下钟结果（距离结束超过 5 分钟时带提前下钟标记与钟房提醒状态） */
export interface GuestMassageClockFinishResult {
  sessionId: number;
  sessionNo: string;
  status: 'done';
  techNo: string;
  techName: string;
  itemName: string;
  spaceLabel: string;
  endedAt: string;
  earlyFinish: boolean;
  earlyRemainingMinutes: number;
  earlyReason: string | null;
  notifiedClockroom: boolean;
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
  /** 休息按摩直连下单时技师在忙，排该技师的下一钟 */
  queued: boolean;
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
  sessionId: number | null;
}

/** 钟房「休息按摩新单」2 分钟快速撤销条目（由 guest_massage_orders 直连单驱动，已彻底移除旧 seat_orders 表） */
export interface SeatOrderAdmin extends Pick<
  GuestMassageOrderView,
  'id' | 'clientKey' | 'techId' | 'techNo' | 'techName' | 'itemId' | 'itemName' | 'amountCents' | 'queued' | 'createdAt' | 'cancelReason'
> {
  status: 'placed' | 'cancelled';
  bedLabel: string;
  sessionId: number;
  sessionStatus: 'waiting' | 'serving' | 'done' | 'cancelled';
  tagCode: string;
  /** 撤销截止时刻（下单后 SEAT_CANCEL_MINUTES 分钟）；钟单已经开始或已撤销时为 null */
  cancellableUntil: string | null;
  cancelledBy: string | null;
  cancelledAt: string | null;
}

export interface SeatOrderList {
  serverTime: string;
  orders: SeatOrderAdmin[];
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
  /** 仅房厅（venueScope === 'room'）的唯一项目分类完整选项（MC3 按 ID 勾选与展示对客名） */
  groups?: import('./item-room-groups').ItemRoomGroupOption[];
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
