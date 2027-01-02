// 对客按摩双 APK（包房按摩 / 休息按摩）实时钟房目录、下一班次预告与在钟加钟视图（店主 2026-12-20 升级）：
//   · 直接同步系统钟房（clockroomBoard + technician_schedule + technician_shifts），全量展示在职、挂牌、未停牌的在岗/上钟中/即将上班（≤ 10 分钟）技师，
//     不再因缺少照片或未勾对客展示而隐藏；照片只给开了「对客展示」的（JF22、GM16），没有照片的由前端渲染工号占位卡；
//   · 技师下班下牌后立即从墙面移除，并实时刷出下一班次技师，与钟房保持 ≤ 0.5 秒同步；
//   · 项目价格与加钟单双钟规则（singleClockMaxMinutes 默认 70 分钟，以及 service_items.clock_kind）完全跟随系统价目与后台钟房规则；
//   · 附带当前绑定空间（或按客人手牌查回）的可加钟钟单及单/双钟实时加钟价，供二次确认加钟使用；
//   · guestMassageCatalogStamp 以单次轻量指纹 + 10 分钟开班临界时刻驱动 /live 长轮询，变更 0.5 秒内自动推送。

import { createHash } from 'node:crypto';
import { businessDayStart } from '@shared/business-date';
import { defaultTier, type ClockKind, type PriceTier } from '@shared/catalog';
import { extensionOptionsFor, extensionTier, itemClockCategory, plannedEndIso, techFilterOf, type BoardTechnician, type ClockroomRules } from '@shared/clockroom';
import {
  DEFAULT_GUEST_MASSAGE_CONFIG,
  displayGroupNameFor,
  durationOptionsOf,
  groupRefsForMode,
  GUEST_MASSAGE_CONFIG_KEY,
  GUEST_MASSAGE_UPCOMING_WINDOW_MINUTES,
  guestDisplayGroupLabel,
  itemMatchesMode,
  normalizeGuestMassageConfig,
  reconcileGuestMassageConfigWithGroups,
  type GuestMassageActiveSession,
  type GuestMassageConfig,
  type GuestMassageGroupRef,
  type GuestMassageItem,
  type GuestMassageMode,
  type GuestMassageTech,
  type GuestMassageTechPriceQuote,
  type GuestMassageView,
} from '@shared/guest-massage';
import { shiftDate } from '@shared/labels';
import { isLobbyBusinessType } from '@shared/room-center';
import { maskTag } from '@shared/room-terminal';
import { spaceLabel } from '@shared/spaces';
import { shiftWindow, techCallName } from '@shared/technician-admin';
import { hiredDaysOf } from '@shared/technician-ranking';
import { canServe, gradeLabel, TECH_TIER_LABELS, tierFor } from '@shared/technicians';
import type { Db } from '../db';
import type { Deps } from '../lib/context';
import { sharedRead } from '../lib/shared-read';
import { currentStoreId } from '../lib/store-context';
import { settingRow } from '../lib/store-settings';
import { clockroomBoard, loadClockroomRules, statusMap } from './clockroom';
import { businessDate } from './frontdesk';
import { itemRoomGroupOptions } from './item-room-groups';
import { loadPricedItems, priceLine } from './pricing';
import { loadSettings } from './settings';
import { approvedLeavesOn, scheduleOn, type DaySchedule } from './technician-day';
import { loadRankingRules } from './technician-ranking';
import { loadTechnicians } from './technicians';

export interface BoundSpaceInfo {
  id: number;
  spaceId: number;
  note: string;
  byDevice: boolean;
  code: string;
  label: string;
  businessType: string;
}

export interface UpcomingShiftHit {
  shiftId: number;
  shiftName: string;
  startAt: Date;
  inMinutes: number;
}

export interface CatalogStamp {
  version: string;
  /** 下一次有技师进入或离开「开班前 10 分钟」窗口的时刻（毫秒）；无则 null */
  nextBoundaryMs: number | null;
}

const photoUrl = (photoId: number) => `/api/room-terminal/guest-massage/photos/${photoId}`;
const UPCOMING_WINDOW_MS = GUEST_MASSAGE_UPCOMING_WINDOW_MINUTES * 60_000;

export async function loadGuestMassageConfig(db: Db): Promise<GuestMassageConfig> {
  const row = await settingRow<unknown>(db, GUEST_MASSAGE_CONFIG_KEY);
  return row ? normalizeGuestMassageConfig(row.value) : { ...DEFAULT_GUEST_MASSAGE_CONFIG };
}

/**
 * 扫描当前营业日（若接近次日营业日切换，一并扫描次日）中，距离开班 ≤ 10 分钟内的下一班次排班，
 * 同时算出最近一次会触发「进入/离开 10 分钟窗口」的临界时刻（毫秒），让 /live 长轮询按点精准唤醒。
 */
async function scanUpcomingShifts(
  db: Db,
  deps: Deps,
  today: string,
  at: Date,
  todaySchedule?: Map<number, DaySchedule>,
): Promise<{ upcoming: Map<number, UpcomingShiftHit>; nextBoundaryMs: number | null }> {
  const nowMs = at.getTime();
  const tz = deps.config.timezone;
  const startHour = (await loadSettings(db)).businessDayStartHour;
  const todaySched = todaySchedule ?? (await scheduleOn(db, today));
  const todayLeaves = new Set((await approvedLeavesOn(db, today)).map((l) => l.technicianId));

  const upcoming = new Map<number, UpcomingShiftHit>();
  let nextBoundaryMs: number | null = null;
  const considerBoundary = (ts: number) => {
    if (ts > nowMs && (nextBoundaryMs === null || ts < nextBoundaryMs)) nextBoundaryMs = ts;
  };

  const scanDay = (isoDate: string, sched: Map<number, DaySchedule>, leaves: ReadonlySet<number>) => {
    const dayZero = businessDayStart(isoDate, tz, 0).getTime();
    for (const [techId, day] of sched) {
      if (day.rest || !day.shift || leaves.has(techId)) continue;
      const { start } = shiftWindow(dayZero, startHour, day.shift);
      const diff = start - nowMs;
      if (diff >= 0 && diff <= UPCOMING_WINDOW_MS) {
        const prev = upcoming.get(techId);
        if (!prev || start < prev.startAt.getTime()) {
          upcoming.set(techId, {
            shiftId: day.shift.id,
            shiftName: day.shift.name,
            startAt: new Date(start),
            inMinutes: Math.max(0, Math.ceil(diff / 60_000)),
          });
        }
        // 开班后离开预告窗口（若届时仍未上牌）
        considerBoundary(start + 1_000);
      } else if (diff > UPCOMING_WINDOW_MS) {
        // 距离进入 10 分钟预告窗口的精确时刻
        considerBoundary(start - UPCOMING_WINDOW_MS + 100);
      }
    }
  };

  scanDay(today, todaySched, todayLeaves);

  const tomorrow = shiftDate(today, 1);
  const tomorrowStartMs = businessDayStart(tomorrow, tz, startHour).getTime();
  if (tomorrowStartMs - nowMs <= UPCOMING_WINDOW_MS + 60_000) {
    const [nextSched, nextLeaves] = await Promise.all([scheduleOn(db, tomorrow), approvedLeavesOn(db, tomorrow)]);
    scanDay(tomorrow, nextSched, new Set(nextLeaves.map((l) => l.technicianId)));
  } else {
    considerBoundary(tomorrowStartMs - UPCOMING_WINDOW_MS - 30_000);
  }

  return { upcoming, nextBoundaryMs };
}

/** 查某位技师此刻是否处于「下一班次 10 分钟内即将上班」窗口（下单校验与目录视图共用同一口径） */
export async function findUpcomingShiftWindow(db: Db, deps: Deps, techId: number, at: Date): Promise<UpcomingShiftHit | null> {
  const today = await businessDate(db, deps, at);
  const { upcoming } = await scanUpcomingShifts(db, deps, today, at);
  return upcoming.get(techId) ?? null;
}

/** 查指定空间或指定来访当前活跃的钟单（含实时计划下钟时刻与单/双钟加钟选项） */
export async function loadExtendableSessions(db: Db, filter: { spaceId?: number; visitId?: number }, opts: { clockRules?: ClockroomRules; at?: Date } = {}): Promise<GuestMassageActiveSession[]> {
  if (filter.spaceId === undefined && filter.visitId === undefined) return [];
  const store = currentStoreId();
  const [clockRules, rows] = await Promise.all([
    opts.clockRules ? Promise.resolve(opts.clockRules) : loadClockroomRules(db),
    db<
      {
        id: number;
        sessionNo: string;
        status: 'waiting' | 'serving';
        spaceCode: string | null;
        spaceDisplayName: string | null;
        spaceBusinessType: string | null;
        tagCode: string;
        itemId: number;
        itemName: string;
        itemDuration: number | null;
        clockKind: ClockKind | null;
        techId: number;
        techNo: string;
        techName: string;
        techNickname: string;
        origTier: PriceTier | null;
        clocks: number;
        minutes: number;
        startedAt: Date | null;
        pausedAt: Date | null;
        pausedSeconds: number;
      }[]
    >`
      SELECT s.id::int AS id, s.session_no, s.status,
             coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_display_name, sp.business_type AS space_business_type,
             h.code AS tag_code, s.item_id::int AS item_id, i.name AS item_name, i.duration_minutes AS item_duration, i.clock_kind,
             s.technician_id::int AS tech_id, t.tech_no, t.name AS tech_name, t.nickname AS tech_nickname,
             (SELECT l.tier FROM bill_lines l WHERE l.session_id = s.id ORDER BY l.id LIMIT 1) AS orig_tier,
             s.clocks::int AS clocks, s.minutes::int AS minutes, s.started_at, s.paused_at, s.paused_seconds::int AS paused_seconds
      FROM technician_sessions s
      JOIN visits v ON v.id = s.visit_id
      JOIN hand_tags h ON h.id = v.tag_id
      JOIN service_items i ON i.id = s.item_id
      JOIN technicians t ON t.id = s.technician_id
      LEFT JOIN spaces sp ON sp.id = s.space_id
      WHERE s.store_id = ${store}
        AND v.status = 'open'
        AND s.status IN ('waiting', 'serving')
        ${filter.spaceId !== undefined ? db`AND s.space_id = ${filter.spaceId}` : db``}
        ${filter.visitId !== undefined ? db`AND s.visit_id = ${filter.visitId}` : db``}
      ORDER BY (s.status = 'serving') DESC, coalesce(s.started_at, s.created_at), s.id`,
  ]);
  if (rows.length === 0) return [];

  const atMs = (opts.at ?? new Date()).getTime();
  const pricedMap = await loadPricedItems(
    db,
    rows.map((r) => r.itemId),
  );

  return rows.map((r) => {
    const pricedItem = pricedMap.get(r.itemId);
    const itemMinutes = r.itemDuration ?? clockRules.defaultMinutes;
    const clockCategory = itemClockCategory(itemMinutes, clockRules.singleClockMaxMinutes, r.clockKind);
    let tierLabel = '';
    let extendOptions: GuestMassageActiveSession['extendOptions'] = [];
    if (pricedItem && pricedItem.active) {
      const tiers = pricedItem.prices.map((p) => p.tier);
      const keptTier = r.origTier ? extensionTier(r.origTier, tiers) : defaultTier(pricedItem.prices);
      if (keptTier) {
        try {
          const q = priceLine(pricedItem, keptTier, 1, '');
          tierLabel = pricedItem.prices.length > 1 ? `${TECH_TIER_LABELS[keptTier]}价` : '';
          extendOptions = extensionOptionsFor(itemMinutes, q.unitPrice, clockRules.singleClockMaxMinutes, r.clockKind);
        } catch {
          extendOptions = [];
        }
      }
    }
    const spLabel = r.spaceCode ? (isLobbyBusinessType(r.spaceBusinessType ?? '') ? r.spaceCode : spaceLabel(r.spaceCode, r.spaceDisplayName ?? '')) : '未指定房间';
    return {
      sessionId: r.id,
      sessionNo: r.sessionNo,
      status: r.status,
      spaceLabel: spLabel,
      tagHint: maskTag(r.tagCode),
      itemId: r.itemId,
      itemName: r.itemName,
      techId: r.techId,
      techNo: r.techNo,
      techName: techCallName({ name: r.techName, nickname: r.techNickname }),
      tierLabel,
      clocks: r.clocks,
      minutes: r.minutes,
      startedAt: r.startedAt ? new Date(r.startedAt).toISOString() : null,
      plannedEnd: plannedEndIso({ startedAt: r.startedAt, minutes: r.minutes, pausedSeconds: r.pausedSeconds, pausedAt: r.pausedAt }, atMs),
      pausedAt: r.pausedAt ? new Date(r.pausedAt).toISOString() : null,
      pausedSeconds: r.pausedSeconds,
      clockCategory,
      extendOptions,
    };
  });
}

/** 构造包房按摩 / 休息按摩对客整页实时数据（直接跟随系统钟房、排班、价目与加钟规则） */
export async function guestMassageView(deps: Deps, bound: BoundSpaceInfo, mode: GuestMassageMode): Promise<GuestMassageView> {
  const { sql } = deps;
  const store = currentStoreId();
  const [rawConfig, roomGroupOpts, board, rankingRules] = await Promise.all([
    loadGuestMassageConfig(sql),
    itemRoomGroupOptions(sql, { onlyRoom: true }),
    sharedRead(sql, 'clockroom', () => clockroomBoard(sql, deps)),
    loadRankingRules(sql),
  ]);
  const config = reconcileGuestMassageConfigWithGroups(rawConfig, roomGroupOpts);

  const at = new Date(board.serverTime);
  const nowMs = at.getTime();
  const clockRules = board.rules;
  const rules = board.techRules;

  // 1) 下一班次 10 分钟内即将上班扫描（复用 board.technicians 已有今日排班 + 临近跨日时补扫次日）
  const todaySched = new Map<number, DaySchedule>();
  for (const bt of board.technicians) {
    if (bt.shiftToday || bt.restToday) {
      todaySched.set(bt.id, { rest: bt.restToday, shift: bt.shiftToday });
    }
  }
  const [{ upcoming }, photoRows, activeSessions] = await Promise.all([
    scanUpcomingShifts(sql, deps, board.businessDate, at, todaySched),
    sql<{ id: number; intro: string; skillTags: string[]; customerVisible: boolean; photoId: number | null; photo2Id: number | null; photo3Id: number | null }[]>`
      SELECT id::int AS id, intro, skill_tags, customer_visible, photo_id::int AS photo_id, photo2_id::int AS photo2_id, photo3_id::int AS photo3_id
      FROM technicians
      WHERE store_id = ${store} AND active AND listed`,
    loadExtendableSessions(sql, { spaceId: bound.spaceId }, { clockRules, at }),
  ]);

  const profileById = new Map(photoRows.map((p) => [p.id, p]));
  const sessionById = new Map(board.sessions.map((s) => [s.id, s]));
  const pinnedSet = new Set(rankingRules.pinnedNewcomers);

  // 2) 直接从系统钟房构造在墙技师：
  //    · 空闲（on 无钟）：status = 'idle'
  //    · 上钟中 / 待上钟 / 暂离：status = 'busy'，其中 serving 带精确 plannedEndAt 与 freeInMinutes
  //    · 已下班/未上牌但下一班次距离开班 ≤ 10 分钟内：status = 'upcoming'，带 upcomingAt、upcomingInMinutes 与 shiftName
  //    · 已下班/未上牌（不在 10 分钟内）、休假、停牌、未挂牌：立即从墙面隐藏
  interface WallCandidate {
    bt: BoardTechnician;
    status: 'idle' | 'busy' | 'upcoming';
    freeInMinutes: number | null;
    plannedEndAt: string | null;
    upcomingInMinutes: number | null;
    upcomingAt: string | null;
    shiftName: string | null;
  }

  const wallCandidates: WallCandidate[] = [];
  for (const bt of board.technicians) {
    // 已停用、未挂牌、停牌中、或已标「下钟后下牌（offAfterSession）」的技师不再接新钟，直接从墙面隐藏
    if (!bt.active || !bt.listed || bt.suspendedAt || bt.offAfterSession) continue;
    const filter = techFilterOf(bt);
    if (filter === 'suspended' || filter === 'leave') continue;

    if (filter === 'idle' || filter === 'brought') {
      wallCandidates.push({
        bt,
        status: 'idle',
        freeInMinutes: null,
        plannedEndAt: null,
        upcomingInMinutes: null,
        upcomingAt: null,
        shiftName: bt.shiftToday?.name ?? null,
      });
      continue;
    }

    if (filter === 'serving' || filter === 'waiting' || filter === 'rest') {
      const sess = bt.busy ? sessionById.get(bt.busy.sessionId) : undefined;
      const plannedEndAt = filter === 'serving' ? (sess?.plannedEnd ?? null) : null;
      const freeInMinutes = plannedEndAt !== null ? Math.max(0, Math.ceil((Date.parse(plannedEndAt) - nowMs) / 60_000)) : null;
      wallCandidates.push({
        bt,
        status: 'busy',
        freeInMinutes,
        plannedEndAt,
        upcomingInMinutes: null,
        upcomingAt: null,
        shiftName: bt.shiftToday?.name ?? null,
      });
      continue;
    }

    // filter === 'off'：只在距离下一班次开班 ≤ 10 分钟内展示，已下班/其他时段立即移除
    const hit = upcoming.get(bt.id);
    if (hit) {
      wallCandidates.push({
        bt,
        status: 'upcoming',
        freeInMinutes: null,
        plannedEndAt: null,
        upcomingInMinutes: hit.inMinutes,
        upcomingAt: hit.startAt.toISOString(),
        shiftName: hit.shiftName,
      });
    }
  }

  // 排序：空闲（按钟房总排位）→ 即将上班（按距离开班分钟升序）→ 上钟中（按预计下钟剩余分钟升序，无下钟时刻靠后）→ 名册顺序
  const rankOrder = (s: WallCandidate['status']) => (s === 'idle' ? 0 : s === 'upcoming' ? 1 : 2);
  wallCandidates.sort((a, b) => {
    const r = rankOrder(a.status) - rankOrder(b.status);
    if (r !== 0) return r;
    if (a.status === 'idle') {
      const pa = a.bt.totalPosition ?? a.bt.position ?? 9999;
      const pb = b.bt.totalPosition ?? b.bt.position ?? 9999;
      if (pa !== pb) return pa - pb;
    } else if (a.status === 'upcoming') {
      const ua = a.upcomingInMinutes ?? 9999;
      const ub = b.upcomingInMinutes ?? 9999;
      if (ua !== ub) return ua - ub;
    } else {
      const fa = a.freeInMinutes ?? 9999;
      const fb = b.freeInMinutes ?? 9999;
      if (fa !== fb) return fa - fb;
    }
    return a.bt.sortOrder - b.bt.sortOrder || a.bt.techNo.localeCompare(b.bt.techNo, undefined, { numeric: true }) || a.bt.id - b.bt.id;
  });

  const techDetails = await loadTechnicians(
    sql,
    wallCandidates.map((c) => c.bt.id),
  );

  // 3) 读取在用、需技师、固定价且非浴区（venue_scope = 'room'）项目，按唯一分类 ID（MC3）筛选，并按对客展示名渲染
  const groupRefs: GuestMassageGroupRef[] = roomGroupOpts.map((g) => ({ id: g.id, name: g.name, guestDisplayName: g.guestDisplayName }));
  const activeGroupRefs = groupRefsForMode(groupRefs, mode, config);
  const activeGroupIds = new Set(activeGroupRefs.map((g) => g.id));
  const activeGroupNames = new Set(activeGroupRefs.map((g) => g.name));

  const rawItems = await sql<
    { id: number; name: string; category: string; roomGroupId: number | null; groupName: string; guestDisplayName: string | null; durationMinutes: number | null; clockKind: ClockKind | null }[]
  >`
    SELECT i.id::int AS id, i.name, btrim(i.category) AS category, i.room_group_id::int AS room_group_id,
           coalesce(g.name, nullif(btrim(i.category), ''), '其他') AS group_name,
           g.guest_display_name, i.duration_minutes, i.clock_kind
    FROM service_items i
    LEFT JOIN item_room_groups g ON g.id = i.room_group_id
    WHERE i.active AND i.technician_required AND i.dish_deleted_at IS NULL AND i.price_mode = 'fixed'
      AND coalesce(g.venue_scope, 'room') = 'room'
    ORDER BY coalesce(g.sort_order, 9999), coalesce(i.catalog_sort, i.sort_order), i.sort_order, i.id`;

  const modeItems = rawItems.filter((it) => {
    const allowed = it.roomGroupId != null ? activeGroupIds.has(it.roomGroupId) : activeGroupNames.has(it.groupName);
    return allowed && itemMatchesMode({ groupName: it.groupName, name: it.name }, mode, config);
  });
  const pricedMap = await loadPricedItems(
    sql,
    modeItems.map((it) => it.id),
  );

  const techItemsMap = new Map<number, number[]>();
  const items: GuestMassageItem[] = [];
  const groupOrder: string[] = [];
  const hasExplicitLounge = (config.loungeGroupIds?.length ?? 0) > 0 || config.loungeGroups.length > 0;

  for (const row of modeItems) {
    const pricedItem = pricedMap.get(row.id);
    if (!pricedItem) continue;
    const base = defaultTier(pricedItem.prices);
    if (!base) continue;

    const itemMinutes = row.durationMinutes ?? clockRules.defaultMinutes;
    const clockCategory = itemClockCategory(itemMinutes, clockRules.singleClockMaxMinutes, row.clockKind);
    const tierPrices = pricedItem.prices.map((p) => p.price).filter((p) => p > 0);
    if (tierPrices.length === 0) continue;

    const baseQuote = priceLine(pricedItem, base, 1, '');
    const defaultExtendOptions = extensionOptionsFor(itemMinutes, baseQuote.unitPrice, clockRules.singleClockMaxMinutes, row.clockKind);
    const minPriceCents = Math.min(...tierPrices);
    const maxPriceCents = Math.max(...tierPrices);

    const priceByTech: Record<number, GuestMassageTechPriceQuote> = {};
    const techIds: number[] = [];

    for (const c of wallCandidates) {
      const full = techDetails.get(c.bt.id);
      if (!full || canServe(full, pricedItem, rules.tierByGrade)) continue;
      const tier = tierFor(full, pricedItem, base, rules.tierByGrade);
      try {
        const q = priceLine(pricedItem, tier, 1, '');
        priceByTech[c.bt.id] = {
          priceCents: q.unitPrice,
          tierLabel: pricedItem.prices.length > 1 ? `${TECH_TIER_LABELS[tier]}价` : '',
          extendOptions: extensionOptionsFor(itemMinutes, q.unitPrice, clockRules.singleClockMaxMinutes, row.clockKind),
        };
        techIds.push(c.bt.id);
        const list = techItemsMap.get(c.bt.id) ?? [];
        list.push(row.id);
        techItemsMap.set(c.bt.id, list);
      } catch {
        continue;
      }
    }

    const displayGroup =
      mode === 'lounge' && !hasExplicitLounge ? displayGroupNameFor(row, mode, config) : guestDisplayGroupLabel({ name: row.groupName, guestDisplayName: row.guestDisplayName }, mode);
    if (!groupOrder.includes(displayGroup)) groupOrder.push(displayGroup);

    items.push({
      id: row.id,
      name: pricedItem.name,
      groupName: displayGroup,
      category: pricedItem.category || row.category || '其他',
      durationMinutes: row.durationMinutes,
      clockKind: row.clockKind,
      clockCategory,
      minPriceCents,
      maxPriceCents,
      defaultExtendOptions,
      priceByTech,
      techIds,
    });
  }

  // 将唯一项目分类顺序映射为对客展示名顺序并去重（优先读 item_room_groups.guest_display_name）
  const activeDisplayGroups: string[] = [];
  for (const g of activeGroupRefs) {
    const label = guestDisplayGroupLabel(g, mode);
    if (!activeDisplayGroups.includes(label)) activeDisplayGroups.push(label);
  }

  // 分类排序：休息按摩未手工指定时固定「足浴」「采耳」顺序；其余按唯一项目分类顺序保留有项目的展示分类
  const orderedGroups =
    mode === 'lounge' && !hasExplicitLounge
      ? [...groupOrder].sort((a, b) => {
          const rank = (g: string) => (g === '足浴' ? 0 : g === '采耳' ? 1 : 2);
          return rank(a) - rank(b);
        })
      : activeDisplayGroups.filter((g) => groupOrder.includes(g));
  const groups = orderedGroups.length > 0 ? orderedGroups : activeDisplayGroups;

  const techs: GuestMassageTech[] = wallCandidates.map((c) => {
    const p = profileById.get(c.bt.id);
    // 照片要本人签字同意（「对客展示」，JF22）才给客人看；没开的人照旧列出、能选，页面显示工号占位卡（GM16）
    const photos = p?.customerVisible ? [p.photoId, p.photo2Id, p.photo3Id].filter((id): id is number => id !== null).map(photoUrl) : [];
    return {
      id: c.bt.id,
      techNo: c.bt.techNo,
      name: techCallName(c.bt),
      kind: c.bt.kind || '技师',
      gradeLabel: gradeLabel(c.bt.grade),
      star: c.bt.star,
      photos,
      intro: p?.intro ?? '',
      specialties: p?.skillTags ?? [],
      status: c.status,
      freeInMinutes: c.freeInMinutes,
      plannedEndAt: c.plannedEndAt,
      upcomingInMinutes: c.upcomingInMinutes,
      upcomingAt: c.upcomingAt,
      shiftName: c.shiftName,
      hiredDays: hiredDaysOf(c.bt.hiredOn, board.businessDate),
      isRecommended: pinnedSet.has(c.bt.id),
      itemIds: techItemsMap.get(c.bt.id) ?? [],
    };
  });

  return {
    serverTime: at.toISOString(),
    mode,
    space: { id: bound.spaceId, code: bound.code, label: bound.label, businessType: bound.businessType },
    config,
    clockRules: { singleClockMaxMinutes: clockRules.singleClockMaxMinutes, defaultMinutes: clockRules.defaultMinutes },
    groups,
    durations: durationOptionsOf(items),
    items,
    techs,
    activeSessions,
  };
}

/**
 * 轻量钟房+价目+班次指纹（供 /api/room-terminal/guest-massage/live 长轮询比对）：
 * 涵盖所有影响 APK 展示的表变化，并加上当前 10 分钟预告窗口内技师集合；
 * 任何技师上下牌/上下钟/加钟/暂停/换班/改价或进入 10 分钟开班窗口都会立即改变 version。
 */
export async function guestMassageCatalogStamp(deps: Deps, spaceId: number, mode: GuestMassageMode): Promise<CatalogStamp> {
  // 多台客屏一起重连或被叫醒时，只合并本店同时到来的公共读取。时间取自这次查库，空间和模式仍逐台计算。
  const { content, nextBoundaryMs } = await sharedRead(deps.sql, 'guest-massage-catalog', () => catalogContent(deps));
  const version = createHash('sha256').update(`v3|${mode}|${spaceId}|${content}`).digest('hex').slice(0, 16);
  return { version, nextBoundaryMs };
}

async function catalogContent(deps: Deps) {
  const { sql } = deps;
  const store = currentStoreId();
  const [nowRow] = await sql<{ now: Date }[]>`SELECT now() AS now`;
  const at = new Date(nowRow!.now);
  const today = await businessDate(sql, deps, at);

  const [fpRows, statuses, { upcoming, nextBoundaryMs }] = await Promise.all([
    sql<{ fp: string }[]>`
      SELECT concat_ws('|',
        coalesce((SELECT max(id)::text FROM technician_events), '0'),
        coalesce((
          SELECT string_agg(
            concat_ws(':', s.id, s.technician_id, s.item_id, coalesce(s.space_id, 0), s.status, s.clocks, s.minutes,
                      coalesce(extract(epoch FROM s.started_at)::bigint, 0),
                      coalesce(extract(epoch FROM s.paused_at)::bigint, 0), s.paused_seconds),
            ',' ORDER BY s.id
          )
          FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
          WHERE s.store_id = ${store} AND v.status = 'open' AND s.status IN ('waiting', 'serving')
        ), ''),
        coalesce((
          SELECT count(*)::text || ':' || coalesce(max(extract(epoch FROM ts.updated_at))::text, '0')
          FROM technician_status ts JOIN technicians t ON t.id = ts.technician_id
          WHERE t.store_id = ${store} AND t.active
        ), '0'),
        coalesce((
          SELECT count(*)::text || ':' || coalesce(max(extract(epoch FROM updated_at))::text, '0')
          FROM technicians WHERE store_id = ${store}
        ), '0'),
        coalesce((
          SELECT count(*)::text || ':' || coalesce(max(extract(epoch FROM c.updated_at))::text, '0')
          FROM technician_schedule c JOIN technicians t ON t.id = c.technician_id
          WHERE t.store_id = ${store} AND c.work_date >= ${today}::date
        ), '0'),
        coalesce((
          SELECT count(*)::text || ':' || coalesce(max(extract(epoch FROM updated_at))::text, '0')
          FROM technician_shifts WHERE store_id = ${store}
        ), '0'),
        coalesce((
          SELECT string_agg(id::text || ':' || status, ',' ORDER BY id)
          FROM technician_leaves WHERE store_id = ${store} AND to_date >= ${today}::date
        ), ''),
        coalesce((
          SELECT count(*)::text || ':' || coalesce(max(extract(epoch FROM updated_at))::text, '0')
          FROM service_items WHERE technician_required
        ), '0'),
        coalesce((
          SELECT count(*)::text || ':' || coalesce(sum(price)::text, '0')
          FROM service_item_prices
        ), '0'),
        coalesce((
          SELECT count(*)::text || ':' || coalesce(max(extract(epoch FROM updated_at))::text, '0')
          FROM service_item_store_prices WHERE store_id = ${store}
        ), '0'),
        coalesce((
          SELECT count(*)::text || ':' || coalesce(max(extract(epoch FROM updated_at))::text, '0')
          FROM item_room_groups
        ), '0'),
        coalesce((
          SELECT string_agg(key || ':' || extract(epoch FROM updated_at)::text, ',' ORDER BY key)
          FROM settings WHERE key IN (${GUEST_MASSAGE_CONFIG_KEY}, 'clockroom_rules', 'technician_rules', 'business_day_start_hour', 'technician_ranking')
        ), ''),
        coalesce((
          SELECT string_agg(key || ':' || extract(epoch FROM updated_at)::text, ',' ORDER BY key)
          FROM store_settings WHERE store_id = ${store} AND key IN (${GUEST_MASSAGE_CONFIG_KEY}, 'clockroom_rules', 'technician_rules', 'business_day_start_hour', 'technician_ranking')
        ), '')
      ) AS fp`,
    statusMap(sql, today),
    scanUpcomingShifts(sql, deps, today, at),
  ]);

  // 仅未上牌技师受 10 分钟开班窗口影响；把当前处于窗口里的技师及开班时间戳算进版本指纹
  const upcomingKey = [...upcoming.entries()]
    .filter(([techId]) => (statuses.get(techId)?.state ?? 'off') === 'off')
    .sort((a, b) => a[0] - b[0])
    .map(([techId, hit]) => `${techId}@${hit.startAt.getTime()}`)
    .join(',');

  return { content: `${today}|${fpRows[0]?.fp ?? ''}|${upcomingKey}`, nextBoundaryMs };
}
