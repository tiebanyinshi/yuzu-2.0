/**
 * 康美养生 · 排队等房二级页面（/crm/room-center/waits，店主 2026-12-19 确认）：
 * - 从「康美养生」页头「排队等房」按钮进入，左上角「← 返回康美养生」返回；不新开侧栏模块，侧栏高亮留在「康美养生」；
 * - 登记排队等房时必选目标房型：若该房型仍有空闲可用房间，实时拦下并提示空房号、引导直接去安排开房；
 * - 满房时支持勾选「加入 VIP 队列」，并按《康美养生 VIP 优先服务方案 V1.0》严格展示 2:1 实际插队顺序、名额占用，
 *   以及普通客人主动反馈且系统核实等满 20 分钟后的手动「加入优先保护」（保留原排队时间，不自动转入）；
 * - 全设备自适应：PC / 商米 D3 Pro / 平板横屏（>= lg）为左右双栏独立滚动，手持机（360px 商米 V3）与窄屏自动切为顶部页签单栏、无横向溢出。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { ArrowLeft, ArrowRight, CheckCircle2, Clock, ShieldCheck, Sparkles, X } from 'lucide-react';
import { itemDurationText, type PriceTier } from '@shared/catalog';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import { stuckInRoom, type RoomCard, type RoomCenterBoard, type RoomGuestLookup } from '@shared/room-center';
import { heldText, heldTooLong, type RoomWaitView } from '@shared/room-waits';
import { TECH_TIER_LABELS } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { canJoinPriorityProtection, predictPriorityOrder, PRIORITY_PROTECT_MINUTES, VIP_CUT_IN_LIMIT, waitBucketKey, waitedMinutesAt } from '@shared/vip-priority-queue';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { HeldMark, useHeldTexts, useRecordHold } from '../../components/RecordHold';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { api, ApiError, errorMessage, isRejected } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { useCatalog } from '../../lib/queries';
import { useServerNow } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { PendingPanel, ROOM_WAIT_URL, useFrontdeskOp } from '../frontdesk/pending';
import { PrintButton } from '../print/PrintButton';
import { triggerRoomAutoPrint } from '../print/silentPrint';
import { lookupCard } from '../frontdesk/TagCardInput';
import { useDeskCardSwipe } from './deskCard';
import { canSeeRooms } from '../../components/storeNav';
import { useLatestOnly } from './deskLatest';
import { FRONTLINE_PATHS } from './frontlinePaths';
import { canHost, fitsItem, isDual, prefersItem, roomItemsFor, roomName, waitableCategories, waitFound } from './roomDeskModel';
import { useRefreshRoomCenter, useRoomCenter } from './roomQueries';
import { WaitPendings } from './RoomDeskWaits';

const EMPTY_ITEMS: ServiceItem[] = [];
const EMPTY_ROOMS: RoomCard[] = [];
const EMPTY_WAITS: RoomWaitView[] = [];
const LEGACY_TAB = 'any';

type TabKey = number | typeof LEGACY_TAB;

export function RoomWaitsPage() {
  const session = useSession();
  const can = useCan();
  const navigate = useNavigate();
  const toast = useToast();
  const boardQ = useRoomCenter();
  const catalogQ = useCatalog();
  const refresh = useRefreshRoomCenter();
  const board = boardQ.data;
  const now = useServerNow(board?.serverTime, 20_000);
  // 每次进入排队等房二级页立即拉取最新房态，避免 5 秒缓存导致刚空出或刚占满的房间状态滞后
  const refetchBoard = boardQ.refetch;
  useEffect(() => {
    void refetchBoard();
  }, [refetchBoard]);

  const canEnter = canSeeRooms(session) || can('room.arrange') || can('room.dispatch');
  const canOp = can('room.arrange') || (can('technician.dispatch') && can('frontdesk.operate'));
  const vipEnabled = board?.vipQueue?.enabled !== false;

  const rooms = board?.rooms ?? EMPTY_ROOMS;
  const waits = board?.waits ?? EMPTY_WAITS;
  const autoExcluded = useMemo(() => new Set(board?.autoExcluded ?? []), [board?.autoExcluded]);
  const heldSpaceIds = useMemo(() => new Set(waits.filter((w) => w.status === 'held' && w.heldSpaceId !== null).map((w) => w.heldSpaceId!)), [waits]);

  /** 能排队等房的房型：里面有能安排技师的房间的（按小时收的足浴包房也算） */
  const waitCategories = useMemo(() => waitableCategories(board?.categories ?? [], rooms, waits), [board?.categories, rooms, waits]);

  /** 窄屏切换：排队列表 / 新增排队 */
  const [mobilePane, setMobilePane] = useState<'list' | 'form'>('list');

  // ── 左侧：新增排队等房表单状态 ──
  const [tagText, setTagText] = useState('');
  const [guest, setGuest] = useState<RoomGuestLookup | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupErr, setLookupErr] = useState<string | null>(null);
  const [itemSearch, setItemSearch] = useState('');
  const [itemId, setItemId] = useState<number | null>(null);
  const [tier, setTier] = useState<PriceTier | null>(null);
  const [targetCatId, setTargetCatId] = useState<number | null>(null);
  const [vip, setVip] = useState(false);
  const tagInputRef = useRef<HTMLInputElement>(null);

  // ── 右侧：队列查看与操作状态 ──
  const [activeTab, setActiveTab] = useState<TabKey | null>(null);
  const [protectTarget, setProtectTarget] = useState<RoomWaitView | null>(null);
  const [cancelTarget, setCancelTarget] = useState<RoomWaitView | null>(null);
  const [actBusy, setActBusy] = useState(false);
  // 先占住（防并发 BK29）：别处正在取消、保护同一位排队的，当场问
  const heldTexts = useHeldTexts('wait', boardQ.refetch);
  const acting = protectTarget ?? cancelTarget;
  const heldAsk = useRecordHold({
    kind: 'wait',
    act: 'handle',
    id: acting?.id ?? null,
    name: `手牌 ${acting?.tagCode ?? ''} 的排队`,
    why: '两边一起改，后点的会没改成。',
    locked: actBusy,
    onDrop: () => (setProtectTarget(null), setCancelTarget(null)),
  });
  const [lastWait, setLastWait] = useState<{ id: number; tagCode: string; categoryName: string; itemName: string; held: boolean } | null>(null);

  const items = useMemo(() => roomItemsFor(catalogQ.data?.items ?? EMPTY_ITEMS, guest?.zone ?? null), [catalogQ.data?.items, guest?.zone]);
  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => it.name.toLowerCase().includes(q) || (it.catalogCode ?? '').toLowerCase().includes(q) || (it.roomGroup ?? it.category).toLowerCase().includes(q));
  }, [items, itemSearch]);
  const selectedItem = useMemo(() => (itemId === null ? null : (items.find((i) => i.id === itemId) ?? null)), [items, itemId]);

  /** 某房型下能做当前项目的房间（若未选项目则列该房型下全部可排技师/床位的房） */
  const roomsOfCategory = useCallback(
    (catId: number, it: ServiceItem | null) => {
      const key = `c${catId}`;
      return rooms.filter((r) => r.categoryKey === key && canHost({ ...r, status: 'free' }) && (!it || fitsItem(it, r)));
    },
    [rooms],
  );

  /** 某房型此刻真正空闲、未留房、可立即安排项目的空房 */
  const freeRoomsOfCategory = useCallback(
    (catId: number, it: ServiceItem | null) => roomsOfCategory(catId, it).filter((r) => r.status === 'free' && r.spaceId !== null && !heldSpaceIds.has(r.spaceId) && !autoExcluded.has(r.spaceId)),
    [roomsOfCategory, heldSpaceIds, autoExcluded],
  );

  /** 当前项目适配的房型列表（按是否首选排序，再保持后台房型顺序） */
  const categoryStats = useMemo(
    () =>
      waitCategories.map((c) => {
        const fitting = roomsOfCategory(c.id, selectedItem);
        const free = freeRoomsOfCategory(c.id, selectedItem);
        const allFree = freeRoomsOfCategory(c.id, null);
        const preferred = selectedItem ? fitting.some((r) => prefersItem(selectedItem, r)) : false;
        const waitingCount = waits.filter((w) => w.status === 'waiting' && w.targetCategoryId === c.id).length;
        return { cat: c, fitting, free, allFree, preferred, waitingCount, compatible: selectedItem ? fitting.length > 0 : true };
      }),
    [waitCategories, roomsOfCategory, freeRoomsOfCategory, selectedItem, waits],
  );

  const selectedCatStat = useMemo(() => categoryStats.find((s) => s.cat.id === targetCatId) ?? null, [categoryStats, targetCatId]);

  // 选中项目变动时：若当前房型为空或不兼容，自动挑首选或第一个兼容房型；若双价项目且未选档位则默认专业档
  useEffect(() => {
    if (!selectedItem) return;
    if (isDual(selectedItem)) {
      setTier((cur) => (cur === 'professional' || cur === 'premium' ? cur : 'professional'));
    } else {
      setTier(null);
    }
    const compat = categoryStats.filter((s) => s.compatible);
    if (!compat.length) return;
    if (targetCatId !== null && compat.some((s) => s.cat.id === targetCatId)) return;
    const pick = compat.find((s) => s.preferred && s.free.length === 0) ?? compat.find((s) => s.preferred) ?? compat.find((s) => s.free.length === 0) ?? compat[0];
    if (pick) setTargetCatId(pick.cat.id);
  }, [selectedItem, categoryStats, targetCatId]);

  // 初始默认选中第一个项目与第一个房型（仅在页面初次加载数据后）
  useEffect(() => {
    if (itemId === null && items.length > 0) setItemId(items[0]!.id);
  }, [itemId, items]);
  useEffect(() => {
    if (targetCatId === null && waitCategories.length > 0) setTargetCatId(waitCategories[0]!.id);
  }, [targetCatId, waitCategories]);

  // ── 刷卡器 & 手牌查询 ──
  const tagNow = useRef(tagText);
  tagNow.current = tagText;
  // 连着刷两张、没等结果就改了手牌：只认最后那一张，先刷的后回来不盖掉（内测复盘，2027-01-01）——原来框里写 B、排进去的是 A
  const latest = useLatestOnly();
  const doLookup = useCallback(
    async (raw: string) => {
      const mine = latest.take();
      const trimmed = raw.trim();
      if (!trimmed) {
        setGuest(null);
        setLookupErr(null);
        setLookupBusy(false);
        return;
      }
      setLookupBusy(true);
      setLookupErr(null);
      try {
        let code = normalizeTagCode(trimmed);
        if (!TAG_CODE_PATTERN.test(code) && CARD_UID_PATTERN.test(normalizeCardUid(trimmed))) {
          const hit = await lookupCard(normalizeCardUid(trimmed));
          if (!mine()) return;
          if (hit && 'tagCode' in hit && typeof hit.tagCode === 'string') code = hit.tagCode;
        }
        if (!TAG_CODE_PATTERN.test(code)) {
          setGuest(null);
          setLookupErr('手牌号格式不正确（例如 A023、H088）');
          return;
        }
        setTagText(code);
        const found = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(code)}`);
        if (!mine()) return;
        setGuest(found);
        setLookupErr(null);
      } catch (e) {
        if (!mine()) return;
        setGuest(null);
        setLookupErr(errorMessage(e));
      } finally {
        if (mine()) setLookupBusy(false);
      }
    },
    [latest],
  );

  useDeskCardSwipe({
    active: canOp && !protectTarget && !cancelTarget,
    opKey: `room-waits:${guest?.visitId ?? 'none'}`,
    onTag: (hit) => {
      setMobilePane('form');
      setTagText(hit.code);
      setGuest(null); // 上一位不留着：查回来以前点「确认」排的是他，框里写的已经是这一张
      void doLookup(hit.code);
    },
    onMessage: (m) => {
      if (m.tone === 'error') toast({ tone: 'error', title: m.text });
    },
  });

  // ── 提交排队（走前台「结果待确认」保障） ──
  const waitOp = useFrontdeskOp<RoomCenterBoard | true>({
    type: 'room_wait',
    visitId: guest?.visitId ?? null,
    staffName: session.staff.displayName,
    pick: waitFound,
  });
  const clearOpError = waitOp.clearError;
  useEffect(() => clearOpError(), [guest?.visitId, targetCatId, itemId, clearOpError]);

  const existingWait = useMemo(() => (guest ? (waits.find((w) => w.visitId === guest.visitId) ?? null) : null), [guest, waits]);

  const submitWait = async () => {
    if (!canOp || !guest || !selectedItem || !selectedCatStat || waitOp.busy || waitOp.pending) return;
    if (selectedCatStat.free.length > 0) return;
    if (existingWait) {
      toast({ tone: 'info', title: `手牌 ${guest.tagCode} 已在排队等房`, body: `当前项目：${existingWait.itemName}` });
      return;
    }
    const targetId = selectedCatStat.cat.id;
    const useVip = vipEnabled && vip;
    const res = await waitOp.submit((key) => ({
      url: ROOM_WAIT_URL,
      body: {
        clientKey: key,
        visitId: guest.visitId,
        itemId: selectedItem.id,
        tier: isDual(selectedItem) ? (tier ?? 'professional') : null,
        targetCategoryId: targetId,
        vip: useVip,
      },
      tagCodes: [guest.tagCode],
      summary: `排队等房 · ${selectedCatStat.cat.name} · ${selectedItem.name}${useVip ? '（VIP）' : ''}`,
      amount: null,
    }));
    if (!res) {
      // 若提交瞬间有房间空出来，服务端会返回 ROOM_CATEGORY_AVAILABLE，马上刷新看板展示空房引导
      refresh();
      return;
    }
    if (res !== true) {
      refresh(res);
      const created = res.waits.find((w) => w.visitId === guest.visitId);
      setLastWait(created ? { id: created.id, tagCode: guest.tagCode, categoryName: selectedCatStat.cat.name, itemName: selectedItem.name, held: created.status === 'held' } : null);
      if (created) triggerRoomAutoPrint(`/print/room-wait/${created.id}`, created.status === 'held' ? '排房到号领位单' : '排队等房凭条', toast);
    } else {
      refresh();
      setLastWait(null);
    }
    toast({
      tone: 'success',
      title: `手牌 ${guest.tagCode} 已加入「${selectedCatStat.cat.name}」排队`,
      body: useVip ? '已进入优先服务队列（按 2:1 规则优先留房）' : '房间空出后将自动留房并提醒员工',
    });
    setActiveTab(targetId);
    if (tagNow.current !== tagText) return; // 提交的这会儿已经换了下一位：不清掉他
    setGuest(null);
    setTagText('');
    setVip(false);
    setMobilePane('list');
  };

  // ── 右侧队列数据 ──
  const heldWaits = useMemo(() => waits.filter((w) => w.status === 'held' && w.heldSpaceId !== null), [waits]);
  const waitingWaits = useMemo(() => waits.filter((w) => w.status === 'waiting'), [waits]);
  const hasLegacyWaiting = useMemo(() => waitingWaits.some((w) => w.targetCategoryId === null || w.targetCategoryId === undefined), [waitingWaits]);

  // 自动选择右侧默认页签（有排队的房型优先，否则跟随左侧目标房型）
  const resolvedTab: TabKey | null = useMemo(() => {
    if (activeTab === LEGACY_TAB) return hasLegacyWaiting ? LEGACY_TAB : (waitCategories[0]?.id ?? null);
    if (typeof activeTab === 'number' && waitCategories.some((c) => c.id === activeTab)) return activeTab;
    const withWaiting = waitCategories.find((c) => waitingWaits.some((w) => w.targetCategoryId === c.id));
    if (withWaiting) return withWaiting.id;
    if (hasLegacyWaiting) return LEGACY_TAB;
    return targetCatId ?? waitCategories[0]?.id ?? null;
  }, [activeTab, hasLegacyWaiting, waitCategories, waitingWaits, targetCatId]);

  const tabWaits = useMemo(() => {
    if (resolvedTab === null) return EMPTY_WAITS;
    if (resolvedTab === LEGACY_TAB) return waitingWaits.filter((w) => w.targetCategoryId === null || w.targetCategoryId === undefined);
    return waitingWaits.filter((w) => w.targetCategoryId === resolvedTab);
  }, [waitingWaits, resolvedTab]);

  const bucketKey = waitBucketKey(resolvedTab === LEGACY_TAB || resolvedTab === null ? null : resolvedTab);
  const usedCutIns = board?.waitCutIns?.[bucketKey] ?? 0;

  const orderedQueue = useMemo(
    () =>
      predictPriorityOrder(
        tabWaits.map((w) => ({
          id: w.id,
          vip: Boolean(w.vip),
          priorityProtected: Boolean(w.priorityProtected),
          since: w.createdAt,
          wait: w,
        })),
        usedCutIns,
        vipEnabled,
      ),
    [tabWaits, usedCutIns, vipEnabled],
  );

  const activeTabName = resolvedTab === LEGACY_TAB ? '未指定房型' : (waitCategories.find((c) => c.id === resolvedTab)?.name ?? '');

  // ── 手动加入优先保护 & 取消排队 ──
  const confirmProtect = async () => {
    if (!protectTarget || actBusy) return;
    setActBusy(true);
    try {
      const next = await api.post<RoomCenterBoard>(`/api/room-center/waits/${protectTarget.id}/protect`, {});
      refresh(next);
      toast({
        tone: 'success',
        title: `手牌 ${protectTarget.tagCode} 已加入优先保护`,
        body: '已进入优先服务队列并保留原排队时间，仅本次安排有效',
      });
      setProtectTarget(null);
    } catch (e) {
      toast({ tone: 'error', title: '未能加入优先保护', body: errorMessage(e) });
      if (e instanceof ApiError && (e.code === 'WAIT_NOT_WAITING' || e.status === 404)) setProtectTarget(null);
      refresh();
    } finally {
      setActBusy(false);
    }
  };

  const confirmCancel = async () => {
    if (!cancelTarget || actBusy) return;
    setActBusy(true);
    try {
      const next = await api.post<RoomCenterBoard>(`/api/room-center/waits/${cancelTarget.id}/cancel`, {});
      refresh(next);
      toast({
        tone: 'success',
        title: `已取消手牌 ${cancelTarget.tagCode} 的排队等房`,
        body: cancelTarget.heldSpaceId ? '留给这位客人的房间已自动释放给下一位' : undefined,
      });
      setCancelTarget(null);
    } catch (e) {
      if (isRejected(e)) toast({ tone: 'error', title: '排队没取消成', body: errorMessage(e) });
      else toast({ tone: 'info', title: '取消结果待确认', body: `${errorMessage(e)}，请刷新确认` });
      refresh();
      setCancelTarget(null);
    } finally {
      setActBusy(false);
    }
  };

  const goArrangeFreeRoom = (room: RoomCard) => {
    const q = new URLSearchParams();
    q.set('room', room.code);
    if (guest) q.set('tag', guest.tagCode);
    navigate(`${FRONTLINE_PATHS.rooms}?${q.toString()}`);
  };

  const goArrangeHeldWait = (w: RoomWaitView) => {
    navigate(`${FRONTLINE_PATHS.rooms}?arrangeWait=${w.id}`);
  };

  if (!canEnter) return <Navigate to="/crm" replace />;
  if (boardQ.isError) {
    return (
      <LoadFailed title="排队等房数据加载失败" onRetry={() => void boardQ.refetch()}>
        {errorMessage(boardQ.error)}
      </LoadFailed>
    );
  }

  const freeRooms = selectedCatStat?.free ?? EMPTY_ROOMS;
  const freeCodesPreview =
    freeRooms.length <= 4
      ? freeRooms.map((r) => r.code).join('、')
      : `${freeRooms
          .slice(0, 4)
          .map((r) => r.code)
          .join('、')} 等 ${freeRooms.length} 间`;
  const hasFree = freeRooms.length > 0;
  const submitDisabled = !canOp || !guest || stuckInRoom(guest) || !!existingWait || !selectedItem || !selectedCatStat || !selectedCatStat.compatible || hasFree || waitOp.busy || !!waitOp.pending;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-x-hidden bg-paper" data-testid="room-waits-page">
      {/* 二级页顶栏：仅保留返回康美养生、页面标题与实时统计，无多余门店/部门副标题 */}
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <Button size="sm" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />} onClick={() => navigate(FRONTLINE_PATHS.rooms)} data-testid="room-waits-back">
          返回康美养生
        </Button>
        <h1 className="text-[16px] font-bold text-ink" data-testid="room-waits-title">
          排队等房
        </h1>
        <div className="ml-auto flex flex-wrap items-center gap-2 text-[13px] text-ink-2" data-testid="room-waits-summary">
          <span className="num">
            已留房 <strong className="font-bold text-pine">{heldWaits.length}</strong> 间
          </span>
          <span className="text-ink-4" aria-hidden>
            ·
          </span>
          <span className="num">
            等候中 <strong className="font-bold text-ink">{waitingWaits.length}</strong> 位
          </span>
        </div>
      </header>

      {/* 窄屏 / 手持机（< lg）：页签切换「排队列表」与「新增排队」，避免长页面来回滑动 */}
      {canOp && (
        <div className="shrink-0 border-b border-line bg-paper-2/60 px-4 py-2 lg:hidden" data-testid="room-waits-mobile-switch">
          <Segmented
            value={mobilePane}
            onChange={(v) => setMobilePane(v as 'list' | 'form')}
            ariaLabel="切换排队列表或新增排队"
            className="w-full"
            options={[
              { value: 'list', label: `排队列表 (${waitingWaits.length + heldWaits.length})` },
              { value: 'form', label: '新增排队等房' },
            ]}
          />
        </div>
      )}

      {boardQ.isPending ? (
        <div className="grid flex-1 gap-4 p-4 lg:grid-cols-12 lg:p-6">
          <Skeleton className="h-72 lg:col-span-5" />
          <Skeleton className="h-72 lg:col-span-7" />
        </div>
      ) : (
        <main className="relative grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-3 sm:p-4 lg:grid-cols-12 lg:overflow-hidden lg:p-6">
          {/* 左栏：新增排队等房 */}
          {canOp && (
            <section
              className={cn('flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[14px] border border-line bg-card lg:col-span-5', mobilePane === 'form' ? 'flex' : 'hidden lg:flex')}
              data-testid="room-waits-form"
            >
              <div className="shrink-0 border-b border-line bg-paper-2/60 px-4 py-3">
                <h2 className="text-[14.5px] font-bold text-ink">新增排队等房</h2>
              </div>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                {/* 1. 手牌号（仅保留手牌输入与查询，支持刷卡器，不列多余手牌快捷列表） */}
                <div>
                  <label htmlFor="wait-tag-input" className="mb-1.5 block text-[13px] font-semibold text-ink-2">
                    手牌号
                  </label>
                  <div className="flex items-stretch gap-2">
                    <Input
                      ref={tagInputRef}
                      id="wait-tag-input"
                      value={tagText}
                      invalid={!!lookupErr}
                      placeholder="输入或刷在店客人的手牌号"
                      autoComplete="off"
                      autoCapitalize="characters"
                      enterKeyHint="search"
                      onChange={(e) => {
                        latest.drop();
                        setLookupBusy(false);
                        setTagText(e.target.value);
                        setGuest(null);
                        setLookupErr(null);
                      }}
                      onBlur={() => {
                        if (tagText.trim() && !guest && !lookupBusy) void doLookup(tagText);
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' || composing(e)) return;
                        e.preventDefault();
                        void doLookup(tagText);
                      }}
                      className="min-w-0 flex-1"
                      data-testid="wait-tag-input"
                    />
                    <Button variant="secondary" loading={lookupBusy} disabled={!tagText.trim()} onClick={() => void doLookup(tagText)} data-testid="wait-tag-lookup">
                      查询
                    </Button>
                  </div>

                  {lookupErr && (
                    <p className="mt-1.5 text-[12.5px] font-medium text-clay" role="alert" data-testid="wait-tag-error">
                      {lookupErr}
                    </p>
                  )}

                  {guest && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-paper-2 px-3 py-2 text-[13px]" data-testid="wait-guest-card">
                      <span className="min-w-0 font-semibold text-ink">
                        {guest.tagCode} · {guest.guest}
                        {guest.profile.gender ? <span className="font-normal text-ink-3"> · {guest.profile.gender}</span> : null}
                      </span>
                      {guest.memberGradeLabel && <Badge tone="yuzu">{guest.memberGradeLabel}</Badge>}
                    </div>
                  )}

                  {guest && stuckInRoom(guest) && (
                    <Notice tone="warning" className="mt-2" title={`手牌 ${guest.tagCode} 已在 ${guest.registeredIn}`}>
                      客人已在房间内，如需换房请返回「康美养生」直接办理换房，无需排队等房。
                    </Notice>
                  )}

                  {existingWait && (
                    <Notice tone="warning" className="mt-2" title={`手牌 ${existingWait.tagCode} 已在排队等房（${existingWait.itemName}）`}>
                      一位客人同时只排一个；如需更换项目或房型，请先在右侧取消原排队。
                    </Notice>
                  )}
                </div>

                {/* 2. 安排项目 */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label htmlFor="wait-item-select" className="text-[13px] font-semibold text-ink-2">
                      安排项目
                    </label>
                    {items.length > 10 && (
                      <input
                        type="search"
                        value={itemSearch}
                        onChange={(e) => setItemSearch(e.target.value)}
                        placeholder="筛选项目…"
                        aria-label="筛选项目"
                        className="h-7 w-32 rounded-md border border-line bg-paper px-2 text-[12px] text-ink outline-none focus:border-pine"
                        data-testid="wait-item-search"
                      />
                    )}
                  </div>
                  <Select
                    id="wait-item-select"
                    value={itemId ?? ''}
                    onChange={(e) => setItemId(e.target.value ? Number(e.target.value) : null)}
                    className="h-11 text-[13.5px] font-medium"
                    data-testid="wait-item-select"
                  >
                    {!filteredItems.length && <option value="">暂无匹配的项目</option>}
                    {filteredItems.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.name}（{itemDurationText(it)}）
                      </option>
                    ))}
                  </Select>
                  {selectedItem && isDual(selectedItem) && (
                    <div className="mt-2 flex items-center gap-2">
                      <span className="text-[12.5px] text-ink-3">档次</span>
                      <Segmented
                        value={tier ?? 'professional'}
                        onChange={(v) => setTier(v as PriceTier)}
                        ariaLabel="选择项目档次"
                        options={[
                          { value: 'professional', label: TECH_TIER_LABELS.professional },
                          { value: 'premium', label: TECH_TIER_LABELS.premium },
                        ]}
                      />
                    </div>
                  )}
                </div>

                {/* 3. 目标房型 */}
                <div>
                  <span className="mb-1.5 block text-[13px] font-semibold text-ink-2">目标房型</span>
                  {!categoryStats.length ? (
                    <Notice tone="info" title="暂无可用房型">
                      当前门店未配置康美养生房型，请在后台维护房型后再使用排队等房。
                    </Notice>
                  ) : (
                    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="目标房型" data-testid="wait-category-grid">
                      {categoryStats.map((s) => {
                        const active = targetCatId === s.cat.id;
                        const isFull = s.free.length === 0;
                        return (
                          <button
                            key={s.cat.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            disabled={!s.compatible}
                            onClick={() => {
                              setTargetCatId(s.cat.id);
                              setActiveTab(s.cat.id);
                            }}
                            className={cn(
                              'tap relative flex min-h-11 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                              active ? 'border-pine bg-pine-soft/45 font-bold text-ink ring-1 ring-pine/30' : 'border-line bg-paper hover:border-line-strong text-ink-2',
                            )}
                            data-testid={`wait-cat-${s.cat.id}`}
                          >
                            <span className="min-w-0 truncate">{s.cat.name}</span>
                            {!s.compatible ? (
                              <span className="shrink-0 rounded bg-paper-3 px-1.5 py-0.5 text-[12px] font-medium text-ink-3">不做</span>
                            ) : isFull ? (
                              <span className="shrink-0 rounded bg-clay-soft px-1.5 py-0.5 text-[12px] font-semibold text-clay">已满</span>
                            ) : (
                              <span className="num shrink-0 rounded bg-pine-soft px-1.5 py-0.5 text-[12px] font-semibold text-pine">空闲 {s.free.length} 间</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 4. 未满房拦截提示 vs 满房排队准备 */}
                {selectedCatStat && !selectedCatStat.compatible && selectedItem && (
                  <Notice tone="error" title={`「${selectedCatStat.cat.name}」不支持「${selectedItem.name}」`}>
                    请选择其他支持该项目的目标房型。
                  </Notice>
                )}

                {selectedCatStat && selectedCatStat.compatible && hasFree && (
                  <div className="space-y-3 rounded-xl border border-yuzu bg-yuzu-soft/50 p-3.5" role="status" data-testid="wait-free-block">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-pine" aria-hidden />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="text-[13.5px] font-bold text-ink">
                          还有空闲的「{selectedCatStat.cat.name}」（{freeCodesPreview}），不需要排队等房
                        </p>
                        <p className="text-[12.5px] text-ink-2">可直接返回康美养生为客人安排空闲房间。</p>
                      </div>
                    </div>
                    <Button variant="primary" className="w-full" icon={<ArrowRight className="size-4" aria-hidden />} onClick={() => goArrangeFreeRoom(freeRooms[0]!)} data-testid="wait-go-free-room">
                      去安排空闲的 {freeRooms[0]!.code}
                    </Button>
                  </div>
                )}

                {selectedCatStat && selectedCatStat.compatible && !hasFree && (
                  <>
                    <div className="rounded-xl border border-pine/30 bg-pine-soft/40 p-3 text-[12.5px]" data-testid="wait-full-ready">
                      <p className="font-bold text-pine">「{selectedCatStat.cat.name}」已满，可以登记排队等房</p>
                      <p className="mt-1 text-ink-2">
                        当前该房型排队 <span className="num font-semibold text-ink">{selectedCatStat.waitingCount}</span> 位，房间空出后按 VIP 优先服务（2:1）自动留房并提醒员工。
                      </p>
                    </div>

                    {vipEnabled && (
                      <label
                        className={cn(
                          'tap relative flex cursor-pointer items-center justify-between gap-3 rounded-xl border p-3 transition-colors',
                          vip ? 'border-ember bg-ember/8' : 'border-line bg-paper',
                        )}
                        data-testid="wait-vip-toggle"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13.5px] font-bold text-ink">加入 VIP 队列</span>
                            <Badge tone="ember">优先服务</Badge>
                          </div>
                          <p className="mt-0.5 text-[12px] text-ink-3">进优先服务队列，与优先保护客人按原登记时间先后排序</p>
                        </div>
                        <input type="checkbox" checked={vip} onChange={(e) => setVip(e.target.checked)} className="size-5 shrink-0 accent-pine" data-testid="wait-vip-checkbox" />
                      </label>
                    )}

                    <PendingPanel
                      op={waitOp}
                      onResolved={() => {
                        refresh();
                        toast({ tone: 'success', title: '排队等房已核对生效' });
                        setGuest(null);
                        setTagText('');
                        setVip(false);
                      }}
                    />

                    {waitOp.state.phase === 'error' && (
                      <Notice tone="error" title="未能加入排队" data-testid="wait-submit-error">
                        {waitOp.state.message}
                      </Notice>
                    )}

                    <Button variant="primary" size="lg" className="w-full" loading={waitOp.busy} disabled={submitDisabled} onClick={() => void submitWait()} data-testid="wait-submit-btn">
                      确认加入排队等房
                    </Button>

                    {lastWait && waits.some((w) => w.id === lastWait.id) && (
                      <Notice tone="success" title={`手牌 ${lastWait.tagCode} 已排入「${lastWait.categoryName}」`} data-testid="wait-submit-done">
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <PrintButton path={`/print/room-wait/${lastWait.id}`} size="sm" testId="wait-print-latest">
                            {lastWait.held ? '打印领位单' : '打印排队凭条'}
                          </PrintButton>
                          <Button size="sm" variant="ghost" onClick={() => setLastWait(null)}>
                            关闭
                          </Button>
                        </div>
                      </Notice>
                    )}
                  </>
                )}
              </div>
            </section>
          )}

          {/* 右栏：已留房待安排 + 当前排队列表 */}
          <section
            className={cn('flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto', canOp ? 'lg:col-span-7' : 'lg:col-span-12', !canOp || mobilePane === 'list' ? 'flex' : 'hidden lg:flex')}
            data-testid="room-waits-right"
          >
            {canOp && <WaitPendings exceptVisitId={guest?.visitId ?? null} staffName={session.staff.displayName} onResolved={() => refresh()} />}

            {/* 已留房待安排 */}
            {heldWaits.length > 0 && (
              <div className="shrink-0 overflow-hidden rounded-[14px] border border-pine/35 bg-card" data-testid="room-waits-held-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-pine/20 bg-pine-soft/45 px-4 py-2.5">
                  <h2 className="text-[14px] font-bold text-pine">已留房待安排（{heldWaits.length} 间）</h2>
                  <span className="text-[12px] text-pine/85">房间已锁定，他人不可抢占</span>
                </div>
                <ul className="divide-y divide-line">
                  {heldWaits.map((w) => {
                    const room = rooms.find((r) => r.spaceId === w.heldSpaceId) ?? null;
                    return (
                      <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" data-testid={`room-wait-held-item-${w.id}`}>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[14px] font-bold text-ink">
                              {room ? roomName(room) : '已留房间'} 留给手牌 {w.tagCode}
                              {w.guest ? `（${w.guest}）` : ''}
                            </span>
                            {w.vip && <Badge tone="ember">VIP</Badge>}
                            {w.priorityProtected && <Badge tone="yuzu">优先保护</Badge>}
                          </div>
                          <p className="num text-[12.5px] text-ink-3">
                            {w.targetCategoryName ? `${w.targetCategoryName} · ` : ''}
                            {w.itemName} · 原登记 {formatTime(w.createdAt)}
                            {w.heldAt && (
                              <>
                                {' · '}
                                <span className={cn(heldTooLong(w, now) && 'font-bold text-ember-deep')} data-testid={`room-wait-held-for-${w.id}`}>
                                  {heldText(w, now)}
                                </span>
                              </>
                            )}
                          </p>
                          <HeldMark text={heldTexts.get(String(w.id))} testId={`room-wait-held-by-${w.id}`} />
                        </div>
                        {canOp && (
                          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
                            <PrintButton path={`/print/room-wait/${w.id}`} size="sm" testId={`room-wait-held-print-${w.id}`}>
                              打印领位单
                            </PrintButton>
                            <Button size="sm" variant="primary" onClick={() => goArrangeHeldWait(w)} data-testid={`room-wait-held-arrange-${w.id}`}>
                              安排进房
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setCancelTarget(w)} data-testid={`room-wait-held-cancel-${w.id}`}>
                              取消
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {/* 当前排队列表 */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-line bg-card" data-testid="room-waits-queue-card">
              <div className="shrink-0 space-y-2.5 border-b border-line bg-paper-2/60 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[14.5px] font-bold text-ink">当前排队列表</h2>
                  <span className="text-[12px] text-ink-3">按房间空出后的实际留房顺序排列</span>
                </div>

                {/* 房型筛选标签 */}
                <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="按房型查看排队" data-testid="room-waits-tabs">
                  {categoryStats.map((s) => {
                    const active = resolvedTab === s.cat.id;
                    const countLabel = s.waitingCount > 0 ? `排${s.waitingCount}` : s.allFree.length > 0 ? `${s.allFree.length}空` : '满';
                    return (
                      <button
                        key={s.cat.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActiveTab(s.cat.id)}
                        className={cn(
                          'tap relative inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] transition-colors',
                          active ? 'border-pine bg-pine text-white font-semibold' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                        )}
                        data-testid={`room-waits-tab-${s.cat.id}`}
                      >
                        <span>{s.cat.name}</span>
                        <span className={cn('num text-[12px]', active ? 'text-white/90' : s.waitingCount > 0 ? 'font-semibold text-clay' : s.allFree.length > 0 ? 'text-pine' : 'text-ink-3')}>
                          （{countLabel}）
                        </span>
                      </button>
                    );
                  })}
                  {hasLegacyWaiting && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={resolvedTab === LEGACY_TAB}
                      onClick={() => setActiveTab(LEGACY_TAB)}
                      className={cn(
                        'tap relative inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] transition-colors',
                        resolvedTab === LEGACY_TAB ? 'border-pine bg-pine text-white font-semibold' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                      )}
                      data-testid="room-waits-tab-any"
                    >
                      未指定房型
                    </button>
                  )}
                </div>
              </div>

              {/* 2:1 实际插队名额状态栏 */}
              {vipEnabled && activeTabName && (
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-paper px-4 py-2 text-[12.5px]" data-testid="room-waits-quota-bar">
                  <span className="num font-semibold text-ink">
                    {activeTabName} · 实际插队名额：{usedCutIns} / {VIP_CUT_IN_LIMIT}
                  </span>
                  <span className="text-ink-3">
                    {usedCutIns >= VIP_CUT_IN_LIMIT ? '已连续插队 2 位，下间空房将先留给更早登记的普通客人' : `普通客先登记时，还可先留房给 ${VIP_CUT_IN_LIMIT - usedCutIns} 位后登记优先客人`}
                  </span>
                </div>
              )}

              {/* 排队行列表 */}
              <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
                {orderedQueue.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-1.5 py-10 text-center" data-testid="room-waits-empty">
                    <Clock className="size-6 text-ink-4" aria-hidden />
                    <p className="text-[13.5px] font-semibold text-ink-2">{activeTabName ? `「${activeTabName}」当前没有排队等候的客人` : '当前没有排队等候的客人'}</p>
                    <p className="text-[12.5px] text-ink-3">满房后可登记排队等房，空房清理完成将按优先规则自动留房。</p>
                  </div>
                ) : (
                  <ol className="space-y-2.5" data-testid="room-waits-list">
                    {orderedQueue.map((step, idx) => {
                      const w = step.entry.wait;
                      const waited = waitedMinutesAt(w.createdAt, now);
                      const isFirst = idx === 0;
                      const canProtect = canOp && canJoinPriorityProtection({ vip: w.vip, priorityProtected: w.priorityProtected, since: w.createdAt }, now);
                      const needMore = Math.max(0, PRIORITY_PROTECT_MINUTES - waited);
                      return (
                        <li
                          key={w.id}
                          className={cn('rounded-xl border p-3 transition-colors', isFirst ? 'border-pine/50 bg-pine-soft/25' : 'border-line bg-paper')}
                          data-testid={`room-wait-row-${w.id}`}
                          data-wait-tag={w.tagCode}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                              <span
                                className={cn(
                                  'num mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[12.5px] font-bold',
                                  isFirst ? 'bg-pine text-white' : 'bg-paper-3 text-ink-2',
                                )}
                                aria-label={`排第 ${idx + 1} 位`}
                              >
                                {idx + 1}
                              </span>
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[14px] font-bold text-ink">
                                    手牌 {w.tagCode}
                                    {w.guest ? ` · ${w.guest}` : ''}
                                  </span>
                                  {w.vip ? (
                                    <Badge tone="ember">
                                      <Sparkles className="mr-0.5 size-3" aria-hidden />
                                      VIP
                                    </Badge>
                                  ) : w.priorityProtected ? (
                                    <Badge tone="yuzu">
                                      <ShieldCheck className="mr-0.5 size-3" aria-hidden />
                                      优先保护
                                    </Badge>
                                  ) : (
                                    <Badge tone="neutral">普通</Badge>
                                  )}
                                  <span className="text-[13px] text-ink-2">{w.itemName}</span>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
                                  <span className="num text-ink-3">
                                    原登记 {formatTime(w.createdAt)} · 已等{' '}
                                    <strong className={cn('font-semibold', waited >= PRIORITY_PROTECT_MINUTES && !w.vip && !w.priorityProtected ? 'text-clay' : 'text-ink-2')}>{waited} 分钟</strong>
                                  </span>
                                  <span className={cn('font-medium', step.cutIn ? 'text-ember-deep' : isFirst ? 'text-pine' : 'text-ink-3')}>
                                    {step.reason}
                                    {isFirst ? ' · 下间空房优先留给此位' : ''}
                                  </span>
                                </div>
                                <HeldMark text={heldTexts.get(String(w.id))} testId={`room-wait-held-by-${w.id}`} />
                              </div>
                            </div>

                            {canOp && (
                              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                <PrintButton path={`/print/room-wait/${w.id}`} size="sm" testId={`room-wait-print-${w.id}`}>
                                  打凭条
                                </PrintButton>
                                {!w.vip &&
                                  !w.priorityProtected &&
                                  (canProtect ? (
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      icon={<ShieldCheck className="size-3.5" aria-hidden />}
                                      onClick={() => setProtectTarget(w)}
                                      data-testid={`room-wait-protect-${w.id}`}
                                    >
                                      加入优先保护
                                    </Button>
                                  ) : (
                                    <span className="num rounded-md bg-paper-2 px-2 py-1 text-[12px] text-ink-3" data-testid={`room-wait-protect-locked-${w.id}`}>
                                      未满 {PRIORITY_PROTECT_MINUTES} 分钟（还差 {needMore} 分）
                                    </span>
                                  ))}
                                <Button size="sm" variant="ghost" icon={<X className="size-3.5" aria-hidden />} onClick={() => setCancelTarget(w)} data-testid={`room-wait-cancel-${w.id}`}>
                                  取消
                                </Button>
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </div>
          </section>
        </main>
      )}

      {heldAsk}
      {/* 确认弹窗：普通客人等满 20 分钟手动加入优先保护 */}
      <Dialog
        open={!!protectTarget}
        onClose={() => !actBusy && setProtectTarget(null)}
        title="确认加入优先保护"
        description={protectTarget ? `手牌 ${protectTarget.tagCode}${protectTarget.guest ? ` · ${protectTarget.guest}` : ''} · ${protectTarget.itemName}` : undefined}
        footer={
          <>
            <Button variant="secondary" disabled={actBusy} onClick={() => setProtectTarget(null)}>
              取消
            </Button>
            <Button variant="primary" loading={actBusy} onClick={() => void confirmProtect()} data-testid="room-wait-protect-confirm">
              确认加入优先保护
            </Button>
          </>
        }
      >
        {protectTarget && (
          <div className="space-y-2.5 text-[13.5px] text-ink-2">
            <p className="num">
              原排队登记时间：<strong className="text-ink">{formatTime(protectTarget.createdAt)}</strong>（已等候{' '}
              <strong className="text-ink">{waitedMinutesAt(protectTarget.createdAt, now)} 分钟</strong>，已满 {PRIORITY_PROTECT_MINUTES} 分钟）。
            </p>
            <ul className="list-disc space-y-1 pl-5 text-[13px]">
              <li>仅在客人主动反馈等候较长后手动操作，系统不会自动转入。</li>
              <li>加入后进入优先服务队列，与 VIP 客人同等优先，按原排队时间先后排序（保留原登记时间）。</li>
              <li>仅本次排队安排有效，不改变客人会员等级。</li>
            </ul>
          </div>
        )}
      </Dialog>

      {/* 确认弹窗：取消排队等房 */}
      <Dialog
        open={!!cancelTarget}
        onClose={() => !actBusy && setCancelTarget(null)}
        title="确认取消排队等房"
        description={cancelTarget ? `手牌 ${cancelTarget.tagCode}${cancelTarget.guest ? ` · ${cancelTarget.guest}` : ''} · ${cancelTarget.itemName}` : undefined}
        footer={
          <>
            <Button variant="secondary" disabled={actBusy} onClick={() => setCancelTarget(null)}>
              不取消
            </Button>
            <Button variant="danger" loading={actBusy} onClick={() => void confirmCancel()} data-testid="room-wait-cancel-confirm">
              确认取消排队
            </Button>
          </>
        }
      >
        <p className="text-[13.5px] text-ink-2">
          {cancelTarget?.heldSpaceId ? '取消后，留给这位客人的空闲房间将自动释放并留给下一位符合条件的排队客人。' : '取消后这位客人将移出当前排队等房队列，如需等房可重新登记。'}
        </p>
      </Dialog>
    </div>
  );
}
