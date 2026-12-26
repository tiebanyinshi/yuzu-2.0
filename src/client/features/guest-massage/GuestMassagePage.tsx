// 对客按摩双 APK 主页面（包房按摩 /guest-massage/room · 休息按摩 /guest-massage/lounge，店主 2026-12-19 方式 C + 2026-12-20 实时钟房同步升级）：
//   · 保持汤崎黑金质感，同时完整适配 1600×900 (density=1.5 → 1067×600) 平板与 1920×1080 大屏；
//   · 取消「按项目时长」筛选，仅保留「项目分类」筛选（休息按摩默认聚焦足浴/采耳，包房按摩展示 SPA/中医/头疗等）；
//   · GET /api/room-terminal/guest-massage/live 长轮询 ≤ 0.5 秒实时跟随系统钟房，自动刷新在岗/上钟中/即将上班（≤ 10 分钟）技师，
//     下班技师立即移除并刷出下一班次技师，无照片技师显示黑金工号占位卡；
//   · 项目价格与加钟规则（>70 分钟或双钟区分加单钟/加双钟）全页面同步系统价目；
//   · 支持对正在上钟与即将上班技师提前下单预约；首次下单仅整项下单，加钟通过「我要加钟」走服务员权限卡二次确认；
//   · 两个 APK 均不内置「呼叫服务员」按钮，未解锁前下单/加钟按钮灰态锁定并保留底部文字提醒。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Clock3, Home, LayoutGrid, PlusCircle, RefreshCw, TriangleAlert, UserRound } from 'lucide-react';
import type { ExtendMode } from '@shared/clockroom';
import { createWedgeRecognizer } from '@shared/devices';
import { normalizeCardUid } from '@shared/frontdesk-risk';
import {
  filterGuestMassageItems,
  GUEST_MASSAGE_CATALOG_LIVE_WAIT_SECONDS,
  GUEST_MASSAGE_DONE_RESET_SECONDS,
  GUEST_MASSAGE_IDLE_RESET_SECONDS,
  GUEST_MASSAGE_MODE_META,
  type GuestMassageActiveSession,
  type GuestMassageCatalogLivePayload,
  type GuestMassageItem,
  type GuestMassageMode,
  type GuestMassageOrderView,
  type GuestMassageTech,
  type GuestMassageUnlockView,
  type GuestMassageView,
} from '@shared/guest-massage';
import { formatYuan } from '@shared/money';
import { ApiError, api, errorMessage, isRejected } from '../../lib/api';
import { useServerNow } from '../../lib/serverClock';
import { formatDate, formatTime } from '../../lib/utils';
import type { LocalOp } from '../../lib/localOps';
import { GuestMassageClockPanel } from './GuestMassageClockPanel';
import { GuestMassageConfirmView, GuestMassageProjectDetailView, GuestMassageSubmittedView, GuestMassageTechProfileView, type ScheduleOptionItem } from './GuestMassageConfirmPanel';
import { GuestMassageExtendPanel } from './GuestMassageExtendPanel';
import { TechPhotoCard } from './GuestMassageTechCard';
import { guestMassageExtendOp, guestMassageOpLabel, guestMassageOps, guestMassageOrderOp } from './guestMassageOps';
import { useDragScroll } from './useDragScroll';

type Screen =
  | { kind: 'by_project' }
  | { kind: 'by_tech' }
  | { kind: 'project_detail'; itemId: number }
  | { kind: 'tech_profile'; techId: number }
  | { kind: 'confirm'; itemId: number; techId: number }
  | { kind: 'extend' }
  | { kind: 'clock' }
  | { kind: 'submitted'; order: GuestMassageOrderView };

declare global {
  interface Window {
    onYuzuUsbCardRead?: (uid: string, detail?: { deviceName?: string; source?: string }) => void;
  }
}

/** 独立顶栏时钟组件：每秒刷新日期与时刻，避免触发下方项目/技师滑动列表重渲染 */
function GuestMassageClock({ serverTime }: { serverTime: string | undefined }) {
  const now = useServerNow(serverTime, 1000);
  return (
    <>
      <span>{formatDate(now)}</span>
      <span className="h-3.5 w-px bg-gm-gold/20 2xl:h-4" />
      <span className="text-[20px] font-medium tracking-wider text-gm-ink tabular-nums 2xl:text-[28px]">{formatTime(now)}</span>
    </>
  );
}

function itemPriceRange(it: GuestMassageItem): string {
  return it.maxPriceCents > it.minPriceCents ? `${formatYuan(it.minPriceCents)} 起` : formatYuan(it.minPriceCents);
}

function itemExtendSummary(it: GuestMassageItem): string {
  if (it.defaultExtendOptions.length === 2) {
    return `双钟规则 · 加单钟 ${formatYuan(it.defaultExtendOptions[0]!.unitPrice)} / 加双钟 ${formatYuan(it.defaultExtendOptions[1]!.unitPrice)}`;
  }
  if (it.defaultExtendOptions.length === 1) {
    return `单钟规则 · 加钟 ${formatYuan(it.defaultExtendOptions[0]!.unitPrice)}（${it.defaultExtendOptions[0]!.minutes} 分）`;
  }
  return '';
}

/** 这台电视的位置没了（后台解绑、换了一台）或旧登录过期：交回入口重新问（GuestMassageDeviceGate） */
const isDeviceLost = (e: unknown) => e instanceof ApiError && (e.status === 401 || e.code === 'TERMINAL_NOT_BOUND' || e.code === 'TERMINAL_ACCOUNT_OFF');

/**
 * 对客页面（入口认好设备以后才进来，店主 2026-12-23）：staffId 是这台电视背后的终端号账号（本机「结果待确认」记录按它分）；
 * onLost：位置没了时回入口，入口重新出终端号
 */
export function GuestMassagePage({ mode, staffId, onLost }: { mode: GuestMassageMode; staffId: number; onLost: () => void }) {
  const meta = GUEST_MASSAGE_MODE_META[mode];

  const [view, setView] = useState<GuestMassageView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  // 筛选状态（仅保留项目分类；取消手动翻页，全部改为丝滑上下/左右滑动浏览）
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [idleOnly, setIdleOnly] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [selectedTechId, setSelectedTechId] = useState<number | null>(null);
  const [screen, setScreen] = useState<Screen>({ kind: 'by_project' });

  // 丝滑滑动容器引用（触摸交由浏览器原生合成器，鼠标与红外触摸框带拖拽惯性且防误触）
  const catScroll = useDragScroll('x');
  const projectListScroll = useDragScroll('y');
  const projectTechScroll = useDragScroll('x');
  const byTechListScroll = useDragScroll('x');
  const byTechItemScroll = useDragScroll('y');

  // 提前预约时间选项（上钟中 / 即将上班技师）
  const [scheduleSlotKey, setScheduleSlotKey] = useState<ScheduleOptionItem['key']>('auto');

  // 二次确认加钟状态
  const [lookupSessions, setLookupSessions] = useState<GuestMassageActiveSession[]>([]);
  const [lookupTagHint, setLookupTagHint] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(null);
  const [selectedExtendMode, setSelectedExtendMode] = useState<ExtendMode>('single');

  // 技师上钟 / 下钟面板状态
  const [clockSelectedSessionId, setClockSelectedSessionId] = useState<number | null>(null);
  const [clockSwipedCardUid, setClockSwipedCardUid] = useState<string | null>(null);
  const clearClockSwipedCard = useCallback(() => setClockSwipedCardUid(null), []);

  // 双刷卡解锁与下单/加钟状态
  const [unlock, setUnlock] = useState<GuestMassageUnlockView | null>(null);
  const [cardBusy, setCardBusy] = useState(false);
  const [cardMessage, setCardMessage] = useState<{ tone: 'error' | 'warning' | 'info'; text: string } | null>(null);

  // 结果待确认队列
  const allPending = guestMassageOps.useOps();
  const pending = useMemo(() => allPending.filter((o) => o.staffId === staffId), [allPending, staffId]);
  const [retryingKey, setRetryingKey] = useState<string | null>(null);
  const [pendingMsg, setPendingMsg] = useState<string | null>(null);

  // 解锁倒计时或技师上下钟面板中按秒刷新，平时浏览滑动按 15 秒低频同步（避免每秒全页重渲染造成卡顿）
  const now = useServerNow(view?.serverTime, unlock || screen.kind === 'clock' ? 1000 : 15_000);

  // ── 实时钟房长轮询（≤ 0.5 秒自动推送，无需手动刷新） ──
  const refreshSnapshot = useCallback(async () => {
    try {
      const v = await api.get<GuestMassageView>(`/api/room-terminal/guest-massage?mode=${mode}`, { cache: 'no-store' });
      setView(v);
      setLoadError(null);
    } catch (e) {
      if (isDeviceLost(e)) onLost();
    }
  }, [mode, onLost]);

  useEffect(() => {
    let alive = true;
    let since = '';
    void (async () => {
      while (alive) {
        try {
          const q = since ? `?mode=${mode}&wait=1&since=${encodeURIComponent(since)}` : `?mode=${mode}&wait=0`;
          const live = await api.get<GuestMassageCatalogLivePayload>(`/api/room-terminal/guest-massage/live${q}`, {
            timeoutMs: (GUEST_MASSAGE_CATALOG_LIVE_WAIT_SECONDS + 15) * 1000,
            cache: 'no-store',
          });
          if (!alive) return;
          since = live.version;
          setView(live.view);
          setLoadError(null);
        } catch (e) {
          if (!alive) return;
          if (isDeviceLost(e)) {
            onLost();
            return;
          }
          setLoadError((prev) => prev ?? errorMessage(e));
          since = '';
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [mode, onLost, reloadSeq]);

  useEffect(() => {
    const wake = () => {
      if (document.visibilityState !== 'hidden') void refreshSnapshot();
    };
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [refreshSnapshot]);

  const clearUnlock = useCallback((notifyServer: boolean, currentUnlock: GuestMassageUnlockView | null) => {
    setUnlock(null);
    if (notifyServer && currentUnlock) {
      void api.post('/api/room-terminal/guest-massage/lock', { unlockToken: currentUnlock.unlockToken }).catch(() => undefined);
    }
  }, []);

  const unlockLeftSec = useMemo(() => {
    if (!unlock) return 0;
    return Math.max(0, Math.ceil((new Date(unlock.expiresAt).getTime() - now) / 1000));
  }, [unlock, now]);

  useEffect(() => {
    if (unlock && unlockLeftSec <= 0) {
      setUnlock(null);
      setCardMessage({ tone: 'warning', text: '权限卡解锁已超时，请呼叫服务员再次刷卡解锁' });
    }
  }, [unlock, unlockLeftSec]);

  useEffect(() => {
    if (screen.kind !== 'confirm' && screen.kind !== 'extend' && unlock) {
      clearUnlock(true, unlock);
    }
  }, [screen.kind, unlock, clearUnlock]);

  const resetHome = useCallback(() => {
    setScreen({ kind: 'by_project' });
    setGroupFilter(null);
    setIdleOnly(false);
    projectListScroll.resetScroll();
    projectTechScroll.resetScroll();
    byTechListScroll.resetScroll();
    byTechItemScroll.resetScroll();
    setScheduleSlotKey('auto');
    setLookupSessions([]);
    setLookupTagHint(null);
    setCardMessage(null);
  }, [projectListScroll, projectTechScroll, byTechListScroll, byTechItemScroll]);

  const touchedAt = useRef(Date.now());
  useEffect(() => {
    const bump = () => {
      touchedAt.current = Date.now();
    };
    window.addEventListener('pointerdown', bump, true);
    window.addEventListener('keydown', bump, true);
    return () => {
      window.removeEventListener('pointerdown', bump, true);
      window.removeEventListener('keydown', bump, true);
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (cardBusy) return;
      const elapsedSec = (Date.now() - touchedAt.current) / 1000;
      if (screen.kind === 'submitted' && elapsedSec >= GUEST_MASSAGE_DONE_RESET_SECONDS) {
        resetHome();
      } else if (screen.kind !== 'by_project' && elapsedSec >= GUEST_MASSAGE_IDLE_RESET_SECONDS) {
        resetHome();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cardBusy, screen.kind, resetHome]);

  // ── 目录索引与过滤（只按项目分类，无时长筛选） ──
  const filteredItems = useMemo(() => {
    if (!view) return [];
    return filterGuestMassageItems(view.items, { group: groupFilter });
  }, [view, groupFilter]);

  const currentItem: GuestMassageItem | null = useMemo(() => {
    if (filteredItems.length === 0) return null;
    return filteredItems.find((x) => x.id === selectedItemId) ?? filteredItems[0]!;
  }, [filteredItems, selectedItemId]);

  const techById = useMemo(() => new Map((view?.techs ?? []).map((t) => [t.id, t])), [view]);
  const itemById = useMemo(() => new Map((view?.items ?? []).map((i) => [i.id, i])), [view]);

  const projectTechs = useMemo(() => {
    if (!currentItem) return [];
    const list = currentItem.techIds.map((id) => techById.get(id)).filter((t): t is GuestMassageTech => Boolean(t));
    return idleOnly ? list.filter((t) => t.status === 'idle') : list;
  }, [currentItem, techById, idleOnly]);

  const allSelectableTechs = useMemo(() => {
    if (!view) return [];
    const list = view.techs.filter((t) => t.itemIds.length > 0);
    return idleOnly ? list.filter((t) => t.status === 'idle') : list;
  }, [view, idleOnly]);

  const currentByTech: GuestMassageTech | null = useMemo(() => {
    if (allSelectableTechs.length === 0) return null;
    return allSelectableTechs.find((t) => t.id === selectedTechId) ?? allSelectableTechs[0]!;
  }, [allSelectableTechs, selectedTechId]);

  const currentByTechItems = useMemo(() => {
    if (!currentByTech) return [];
    const raw = currentByTech.itemIds.map((id) => itemById.get(id)).filter((i): i is GuestMassageItem => Boolean(i));
    return filterGuestMassageItems(raw, { group: groupFilter });
  }, [currentByTech, itemById, groupFilter]);

  const extendSessions = useMemo(() => {
    const map = new Map<number, GuestMassageActiveSession>();
    for (const s of view?.activeSessions ?? []) map.set(s.sessionId, s);
    for (const s of lookupSessions) map.set(s.sessionId, s);
    return [...map.values()];
  }, [view, lookupSessions]);

  const selectedExtendSession = useMemo(() => {
    if (extendSessions.length === 0) return null;
    return extendSessions.find((s) => s.sessionId === selectedSessionId) ?? extendSessions.find((s) => s.status === 'serving') ?? extendSessions[0]!;
  }, [extendSessions, selectedSessionId]);

  const selectedClockSession = useMemo(() => {
    const list = view?.activeSessions ?? [];
    if (list.length === 0) return null;
    return list.find((s) => s.sessionId === clockSelectedSessionId) ?? list.find((s) => s.status === 'waiting') ?? list[0]!;
  }, [view, clockSelectedSessionId]);

  useEffect(() => {
    if (!selectedExtendSession) return;
    if (!selectedExtendSession.extendOptions.some((o) => o.mode === selectedExtendMode)) {
      setSelectedExtendMode(selectedExtendSession.extendOptions[0]?.mode ?? 'single');
    }
  }, [selectedExtendSession, selectedExtendMode]);

  const confirmTech = screen.kind === 'confirm' ? (techById.get(screen.techId) ?? null) : null;
  const nowMinuteCeil = Math.ceil(now / 60_000) * 60_000;
  const scheduleOptions: ScheduleOptionItem[] = useMemo(() => {
    if (!confirmTech || (confirmTech.status !== 'busy' && confirmTech.status !== 'upcoming')) return [];
    const anchorMs =
      confirmTech.status === 'upcoming'
        ? confirmTech.upcomingAt
          ? Math.max(nowMinuteCeil + 60_000, Date.parse(confirmTech.upcomingAt))
          : nowMinuteCeil + 10 * 60_000
        : confirmTech.plannedEndAt
          ? Math.max(nowMinuteCeil + 60_000, Date.parse(confirmTech.plannedEndAt))
          : nowMinuteCeil + 15 * 60_000;
    const autoIso = confirmTech.status === 'busy' && mode === 'lounge' ? null : new Date(anchorMs).toISOString();
    const autoLabel =
      confirmTech.status === 'upcoming' ? `开班即上钟（预计 ${formatTime(anchorMs)}）` : mode === 'lounge' ? `排下一钟（预计 ${formatTime(anchorMs)}）` : `下钟即安排（预计 ${formatTime(anchorMs)}）`;
    return [
      { key: 'auto', label: autoLabel, iso: autoIso },
      { key: '+15', label: `+15 分（${formatTime(anchorMs + 15 * 60_000)}）`, iso: new Date(anchorMs + 15 * 60_000).toISOString() },
      { key: '+30', label: `+30 分（${formatTime(anchorMs + 30 * 60_000)}）`, iso: new Date(anchorMs + 30 * 60_000).toISOString() },
      { key: '+60', label: `+60 分（${formatTime(anchorMs + 60 * 60_000)}）`, iso: new Date(anchorMs + 60 * 60_000).toISOString() },
    ];
  }, [confirmTech, mode, nowMinuteCeil]);

  const activeScheduleOption = scheduleOptions.find((o) => o.key === scheduleSlotKey) ?? scheduleOptions[0] ?? null;

  const openSelection = useCallback((itemId: number, techId: number) => {
    setCardMessage(null);
    setScheduleSlotKey('auto');
    setScreen({ kind: 'confirm', itemId, techId });
  }, []);

  const handlePickProjectTech = useCallback(
    (techId: number) => {
      if (!currentItem) return;
      openSelection(currentItem.id, techId);
    },
    [currentItem, openSelection],
  );

  const handleSelectByTech = useCallback(
    (techId: number) => {
      setSelectedTechId(techId);
      byTechItemScroll.resetScroll();
    },
    [byTechItemScroll],
  );

  const openExtendPanel = () => {
    setCardMessage(null);
    setLookupSessions([]);
    setLookupTagHint(null);
    const firstServing = view?.activeSessions.find((s) => s.status === 'serving') ?? view?.activeSessions[0] ?? null;
    setSelectedSessionId(firstServing?.sessionId ?? null);
    setSelectedExtendMode(firstServing?.extendOptions[0]?.mode ?? 'single');
    setScreen({ kind: 'extend' });
  };

  const openClockPanel = () => {
    setCardMessage(null);
    setClockSwipedCardUid(null);
    const first = view?.activeSessions.find((s) => s.status === 'waiting') ?? view?.activeSessions[0] ?? null;
    setClockSelectedSessionId(first?.sessionId ?? null);
    setScreen({ kind: 'clock' });
  };

  // ── 双刷卡处理逻辑（支持「确认安排」「二次确认加钟」以及「技师上钟刷客人手牌」） ──
  const handleCardSwipe = useCallback(
    async (rawUid: string) => {
      if (screen.kind === 'clock') {
        const uid = normalizeCardUid(rawUid);
        if (!uid) return;
        touchedAt.current = Date.now();
        setClockSwipedCardUid(uid);
        return;
      }
      if ((screen.kind !== 'confirm' && screen.kind !== 'extend') || cardBusy) return;
      /** 发出下单、加钟（已记在本机）：成了到「已提交」那一屏；解锁过期的重新解锁，价格、技师刚有变化的取一次最新的 */
      const sendDraft = async (draft: ReturnType<typeof guestMassageOrderOp>, uncertainText: string): Promise<boolean> => {
        setCardBusy(true);
        try {
          const order = await guestMassageOps.send<GuestMassageOrderView>(draft);
          setUnlock(null);
          setScreen({ kind: 'submitted', order });
          void refreshSnapshot();
          return true;
        } catch (e) {
          const code = e instanceof ApiError && isRejected(e) ? e.code : '';
          const unlockGone = code === 'UNLOCK_REQUIRED' || code === 'UNLOCK_EXPIRED';
          const stale = code === 'PRICE_CHANGED' || code === 'SEAT_TECH_OFF';
          if (unlockGone) setUnlock(null);
          if (stale) void refreshSnapshot();
          const uncertain = !isRejected(e) && guestMassageOps.list().some((x) => x.key === draft.key);
          setCardMessage({ tone: unlockGone || stale || uncertain ? 'warning' : 'error', text: uncertain ? uncertainText : errorMessage(e) });
          return false;
        } finally {
          setCardBusy(false);
        }
      };
      const uid = normalizeCardUid(rawUid);
      if (!uid) return;
      touchedAt.current = Date.now();
      setCardMessage(null);

      if (!unlock) {
        setCardBusy(true);
        try {
          const got = await api.post<GuestMassageUnlockView>('/api/room-terminal/guest-massage/unlock', { cardUid: uid });
          setUnlock(got);
          setCardMessage(null);
        } catch (e) {
          setCardMessage({
            tone: 'error',
            text: isRejected(e) ? errorMessage(e) : '权限卡核验超时，请呼叫服务员再次刷卡解锁',
          });
        } finally {
          setCardBusy(false);
        }
        return;
      }

      if (pending.length > 0) {
        setCardMessage({ tone: 'warning', text: '本机有上一笔「结果待确认」的记录，请先在顶部核对或重试后再操作。' });
        return;
      }

      if (screen.kind === 'extend') {
        const sess = selectedExtendSession;
        const opt = sess?.extendOptions.find((o) => o.mode === selectedExtendMode) ?? sess?.extendOptions[0] ?? null;
        if (!sess || sess.status !== 'serving' || !opt) {
          setCardBusy(true);
          try {
            const res = await api.post<{ tagHint: string; sessions: GuestMassageActiveSession[] }>('/api/room-terminal/guest-massage/tag-sessions', {
              unlockToken: unlock.unlockToken,
              cardUid: uid,
            });
            setLookupTagHint(res.tagHint);
            setLookupSessions(res.sessions);
            const serving = res.sessions.find((s) => s.status === 'serving') ?? res.sessions[0] ?? null;
            if (!serving) {
              setCardMessage({ tone: 'warning', text: `手牌 ${res.tagHint} 当前没有正在上钟的钟单，无法办理加钟。` });
            } else if (serving.status !== 'serving') {
              setSelectedSessionId(serving.sessionId);
              setCardMessage({ tone: 'warning', text: `已查到手牌 ${res.tagHint} 的「${serving.itemName}」仍在待上钟，待技师上钟后再办理加钟。` });
            } else {
              setSelectedSessionId(serving.sessionId);
              setSelectedExtendMode(serving.extendOptions[0]?.mode ?? 'single');
              setCardMessage({ tone: 'info', text: `已查到手牌 ${res.tagHint} 正在进行的「${serving.itemName}」，请选定加单钟 / 加双钟后再次轻贴手牌确认加钟。` });
            }
          } catch (e) {
            if (e instanceof ApiError && (e.code === 'UNLOCK_REQUIRED' || e.code === 'UNLOCK_EXPIRED')) {
              setUnlock(null);
            }
            setCardMessage({ tone: 'error', text: errorMessage(e) });
          } finally {
            setCardBusy(false);
          }
          return;
        }

        const extDraft = guestMassageExtendOp(
          {
            mode,
            unlockToken: unlock.unlockToken,
            cardUid: uid,
            sessionId: sess.sessionId,
            extendMode: opt.mode,
            expectedTotal: opt.unitPrice,
          },
          staffId,
        );
        const sent = await sendDraft(extDraft, '网络抖动未收到加钟结果：已在顶部记入「结果待确认」，请点「查回结果 / 原样重提」，勿重复刷卡。');
        if (sent) {
          setLookupSessions([]);
          setLookupTagHint(null);
        }
        return;
      }

      const item = itemById.get(screen.itemId);
      const quote = item?.priceByTech[screen.techId];
      if (!item || !quote) {
        setCardMessage({ tone: 'error', text: '项目价格或技师状态刚有变化，请返回重新选择。' });
        return;
      }

      const opDraft = guestMassageOrderOp(
        {
          mode,
          unlockToken: unlock.unlockToken,
          cardUid: uid,
          technicianId: screen.techId,
          itemId: screen.itemId,
          expectedTotal: quote.priceCents,
          scheduledAt: activeScheduleOption?.iso ?? null,
        },
        staffId,
      );
      await sendDraft(opDraft, '网络抖动未收到下单结果：已在顶部记入「结果待确认」，请点「查回 / 原样重提」，勿重复换单刷卡。');
    },
    [screen, cardBusy, unlock, pending.length, selectedExtendSession, selectedExtendMode, mode, staffId, refreshSnapshot, itemById, activeScheduleOption],
  );

  const swipeRef = useRef(handleCardSwipe);
  swipeRef.current = handleCardSwipe;

  useEffect(() => {
    window.onYuzuUsbCardRead = (uid) => {
      void swipeRef.current(uid);
    };
    return () => {
      if (window.onYuzuUsbCardRead) delete window.onYuzuUsbCardRead;
    };
  }, []);

  useEffect(() => {
    if (screen.kind !== 'confirm' && screen.kind !== 'extend' && screen.kind !== 'clock') return;
    const wedge = createWedgeRecognizer();
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // 技师在上下钟表单内手工键入工号/手牌号/备注时不拦截键盘输入（Android USB 读卡器仍走 window.onYuzuUsbCardRead）
      const activeTag = document.activeElement?.tagName;
      if (screen.kind === 'clock' && (activeTag === 'INPUT' || activeTag === 'TEXTAREA')) return;
      const code = wedge.feed(e.key, e.timeStamp);
      if (code) {
        e.preventDefault();
        e.stopPropagation();
        void swipeRef.current(code);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [screen.kind]);

  const checkPending = async (op: LocalOp) => {
    setRetryingKey(op.key);
    setPendingMsg(null);
    try {
      const order = await api.get<GuestMassageOrderView>(`/api/room-terminal/guest-massage/orders/${op.key}`);
      guestMassageOps.settle(op.key);
      setUnlock(null);
      setScreen({ kind: 'submitted', order });
      void refreshSnapshot();
    } catch (e) {
      setPendingMsg(e instanceof ApiError && e.status === 404 ? '尚未查到已生效记录，请点击「原样重提」核对结果。' : errorMessage(e));
    } finally {
      setRetryingKey(null);
    }
  };

  const retryPending = async (op: LocalOp) => {
    setRetryingKey(op.key);
    setPendingMsg(null);
    try {
      const order = await guestMassageOps.send<GuestMassageOrderView>(op);
      setUnlock(null);
      setScreen({ kind: 'submitted', order });
      void refreshSnapshot();
    } catch (e) {
      setPendingMsg(
        !guestMassageOps.list().some((x) => x.key === op.key)
          ? `原单未生效（${errorMessage(e)}），已清除待确认记录，可重新刷权限卡操作。`
          : `仍未收到结果（${errorMessage(e)}），请稍后重试或联系管理员。`,
      );
    } finally {
      setRetryingKey(null);
    }
  };

  const servingCount = view?.activeSessions.filter((s) => s.status === 'serving').length ?? 0;
  const clockActiveCount = view?.activeSessions.length ?? 0;

  // 技师卡片横向滑动宽度：不超过一屏时均分铺满，超出时露出下一张卡片边缘提示可左右滑动
  const projectTechCardWidth = projectTechs.length > 4 ? 'w-[calc((100%-36px)/4.25)] shrink-0 2xl:w-[calc((100%-48px)/4.25)]' : 'w-[calc((100%-36px)/4)] shrink-0 2xl:w-[calc((100%-48px)/4)]';
  const byTechCardWidth =
    allSelectableTechs.length > 6
      ? 'w-[calc((100%-36px)/4.25)] shrink-0 2xl:w-[calc((100%-80px)/6.3)]'
      : allSelectableTechs.length > 4
        ? 'w-[calc((100%-36px)/4.25)] shrink-0 2xl:w-[calc((100%-80px)/6)]'
        : 'w-[calc((100%-36px)/4)] shrink-0 2xl:w-[calc((100%-80px)/6)]';

  return (
    <div
      className="flex h-dvh w-full flex-col overflow-hidden bg-gm-bg px-5 pb-3 text-gm-ink select-none 2xl:px-10 2xl:pb-6"
      data-testid={`guest-massage-${mode}`}
      data-gm-busy={screen.kind === 'confirm' || screen.kind === 'extend' || screen.kind === 'clock' || unlock !== null || cardBusy || pending.length > 0 ? '1' : '0'}
    >
      {/* 全局顶栏 */}
      <header className="flex h-[46px] shrink-0 items-center justify-between border-b border-gm-gold/10 2xl:h-[74px]">
        <div className="flex items-center gap-3 2xl:gap-5">
          <span className="font-serif text-[20px] tracking-[0.18em] text-gm-ink 2xl:text-[26px]">汤崎</span>
          <span className="h-4 w-px bg-gm-gold/20 2xl:h-5" />
          <span className="inline-flex items-center gap-1.5 rounded-full border border-gm-gold/15 bg-gm-card px-3 py-0.5 text-[12px] text-gm-ink-3 2xl:gap-2 2xl:px-4 2xl:py-1 2xl:text-[15px]">
            <span>{mode === 'lounge' ? '床位' : '房号'}</span>
            <strong className="text-[14px] font-semibold tracking-wider text-gm-ink 2xl:text-[18px]">{view?.space.code ?? '—'}</strong>
          </span>
          <span className="hidden text-[12px] tracking-[0.1em] text-gm-muted sm:inline 2xl:text-[14px]">都市新旅生活目的地</span>
        </div>
        <div className="flex items-center gap-3 text-[12px] text-gm-ink-3 2xl:gap-5 2xl:text-[15px]">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-gm-ok/25 bg-gm-ok/10 px-2.5 py-0.5 text-[12px] text-gm-ok-ink 2xl:px-3 2xl:py-1" data-testid="gm-live-badge">
            <span className="size-1.5 animate-pulse rounded-full bg-gm-ok 2xl:size-2" />
            钟房实时同步
          </span>
          <GuestMassageClock serverTime={view?.serverTime} />
        </div>
      </header>

      {/* 结果待确认横幅 */}
      {pending.length > 0 && (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gm-warn/45 bg-gm-warn/12 px-4 py-2 text-[12px] text-gm-gold-pale 2xl:mt-3 2xl:px-5 2xl:py-3 2xl:text-[14px]"
          data-testid="gm-pending-bar"
        >
          <div className="flex items-center gap-2">
            <TriangleAlert className="size-4 shrink-0 text-gm-warn" aria-hidden />
            <span>
              有 {pending.length} 笔「结果待确认」：{guestMassageOpLabel(pending[0]!) ?? pending[0]!.summary}
              {pendingMsg ? ` · ${pendingMsg}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={retryingKey !== null}
              onClick={() => void checkPending(pending[0]!)}
              className="tap relative rounded-full border border-gm-gold/35 bg-gm-card px-3.5 py-1 text-[12px] text-gm-gold-pale 2xl:px-4 2xl:py-1.5 2xl:text-[13px]"
            >
              查回结果
            </button>
            <button
              type="button"
              disabled={retryingKey !== null}
              onClick={() => void retryPending(pending[0]!)}
              className="tap relative rounded-full bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo px-3.5 py-1 text-[12px] font-semibold text-gm-ink-dark 2xl:px-4 2xl:py-1.5 2xl:text-[13px]"
            >
              原样重提
            </button>
          </div>
        </div>
      )}

      {!view ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4">
          {loadError ? (
            <>
              <p className="text-[16px] text-gm-danger-ink 2xl:text-[18px]">{loadError}</p>
              <button
                type="button"
                onClick={() => setReloadSeq((n) => n + 1)}
                className="tap relative inline-flex items-center gap-2 rounded-full bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo px-6 py-2.5 text-[15px] font-semibold text-gm-ink-dark"
              >
                <RefreshCw className="size-4" aria-hidden />
                重新加载
              </button>
            </>
          ) : (
            <p className="text-[15px] text-gm-muted 2xl:text-[17px]">正在实时连接系统钟房与价目…</p>
          )}
        </div>
      ) : screen.kind === 'submitted' ? (
        <GuestMassageSubmittedView mode={mode} order={screen.order} onHome={resetHome} />
      ) : (
        <>
          {/* 子标题栏 */}
          <div className="flex h-[46px] shrink-0 items-center justify-between gap-3 2xl:h-[70px]">
            <div className="flex items-baseline gap-3 2xl:gap-4">
              <h1 className="font-serif text-[22px] font-medium tracking-wider text-gm-ink 2xl:text-[32px]">
                {screen.kind === 'project_detail'
                  ? '项目详情'
                  : screen.kind === 'tech_profile'
                    ? '技师资料'
                    : screen.kind === 'confirm'
                      ? '确认安排'
                      : screen.kind === 'extend'
                        ? '二次确认加钟'
                        : screen.kind === 'clock'
                          ? '技师上钟 / 下钟'
                          : meta.title}
              </h1>
              <span className="hidden text-[12px] tracking-[0.16em] text-gm-muted uppercase sm:inline 2xl:text-[13px]">
                {screen.kind === 'project_detail'
                  ? 'TREATMENT'
                  : screen.kind === 'tech_profile'
                    ? 'THERAPIST'
                    : screen.kind === 'confirm'
                      ? `${meta.subtitle} · ORDER`
                      : screen.kind === 'extend'
                        ? 'EXTENSION'
                        : screen.kind === 'clock'
                          ? 'TECHNICIAN CLOCK'
                          : meta.subtitle}
              </span>
            </div>

            {(screen.kind === 'by_project' || screen.kind === 'by_tech') && (
              <div className="inline-flex items-center rounded-full border border-gm-gold/15 bg-gm-card-lo p-0.5 2xl:p-1">
                <button
                  type="button"
                  onClick={() => setScreen({ kind: 'by_project' })}
                  data-testid="gm-tab-project"
                  className={`tap relative inline-flex items-center gap-1.5 rounded-full px-4 py-1 text-[13px] font-medium transition 2xl:gap-2 2xl:px-7 2xl:py-2 2xl:text-[16px] ${
                    screen.kind === 'by_project' ? 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo font-semibold text-gm-ink-dark' : 'bg-transparent text-gm-ink-3 hover:text-gm-ink'
                  }`}
                >
                  <LayoutGrid className="size-3.5 2xl:size-4" aria-hidden />
                  按项目选
                </button>
                <button
                  type="button"
                  onClick={() => setScreen({ kind: 'by_tech' })}
                  data-testid="gm-tab-tech"
                  className={`tap relative inline-flex items-center gap-1.5 rounded-full px-4 py-1 text-[13px] font-medium transition 2xl:gap-2 2xl:px-7 2xl:py-2 2xl:text-[16px] ${
                    screen.kind === 'by_tech' ? 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo font-semibold text-gm-ink-dark' : 'bg-transparent text-gm-ink-3 hover:text-gm-ink'
                  }`}
                >
                  <UserRound className="size-3.5 2xl:size-4" aria-hidden />
                  按技师选
                </button>
              </div>
            )}

            <div className="flex items-center gap-2 2xl:gap-3">
              {screen.kind !== 'clock' && (
                <button
                  type="button"
                  onClick={openClockPanel}
                  data-testid="gm-btn-clock"
                  className={`tap relative inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition 2xl:gap-2 2xl:px-5 2xl:py-2 2xl:text-[15px] ${
                    clockActiveCount > 0 ? 'border-gm-ok/60 bg-gm-ok/14 text-gm-ok-ink hover:bg-gm-ok/22' : 'border-gm-gold/25 bg-gm-card text-gm-ink-2 hover:border-gm-gold/55'
                  }`}
                >
                  <Clock3 className="size-3.5 2xl:size-4" aria-hidden />
                  技师上/下钟
                  {clockActiveCount > 0 && <span className="rounded-full bg-gm-ok px-1.5 text-[12px] font-bold text-gm-ok-bg tabular-nums">{clockActiveCount}</span>}
                </button>
              )}

              {screen.kind !== 'extend' && (
                <button
                  type="button"
                  onClick={openExtendPanel}
                  data-testid="gm-btn-extend"
                  className={`tap relative inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition 2xl:gap-2 2xl:px-5 2xl:py-2 2xl:text-[15px] ${
                    servingCount > 0 ? 'border-gm-gold bg-gm-gold/16 text-gm-gold-hi hover:bg-gm-gold/25' : 'border-gm-gold/25 bg-gm-card text-gm-gold-pale hover:border-gm-gold/55'
                  }`}
                >
                  <PlusCircle className="size-3.5 2xl:size-4" aria-hidden />
                  我要加钟
                  {servingCount > 0 && <span className="rounded-full bg-gm-gold px-1.5 text-[12px] font-bold text-gm-ink-dark tabular-nums">{servingCount}</span>}
                </button>
              )}

              {screen.kind !== 'by_project' && screen.kind !== 'by_tech' && (
                <button
                  type="button"
                  onClick={() => setScreen({ kind: 'by_project' })}
                  className="tap relative inline-flex items-center gap-1 bg-transparent px-2.5 py-1.5 text-[13px] text-gm-ink-3 hover:text-gm-ink 2xl:gap-1.5 2xl:px-3 2xl:py-2 2xl:text-[15px]"
                >
                  <ArrowLeft className="size-3.5 2xl:size-4" aria-hidden />
                  上一步
                </button>
              )}

              <button
                type="button"
                onClick={resetHome}
                data-testid="gm-btn-home"
                className="tap relative inline-flex items-center gap-1.5 rounded-full border border-gm-gold/18 bg-gm-card px-3.5 py-1.5 text-[13px] text-gm-ink-2 hover:border-gm-gold/45 2xl:gap-2 2xl:px-5 2xl:py-2 2xl:text-[15px]"
              >
                <Home className="size-3.5 2xl:size-4" aria-hidden />
                返回首页
              </button>
            </div>
          </div>

          {/* 放大 1.5 倍的「项目分类」筛选条（支持分类较多时左右丝滑滑动） */}
          {(screen.kind === 'by_project' || screen.kind === 'by_tech') && (
            <div
              className="mb-2.5 flex h-[54px] shrink-0 items-center justify-between gap-3 rounded-xl border border-gm-gold/12 bg-gm-card px-3.5 2xl:mb-4 2xl:h-[68px] 2xl:px-5"
              data-testid="gm-filter-strip"
            >
              <div ref={catScroll.ref} className="gm-scroll-x relative flex min-w-0 flex-1 items-center gap-2.5 py-1 2xl:gap-3">
                <span className="mr-1 shrink-0 text-[14px] text-gm-muted 2xl:text-[16px]">项目分类</span>
                <button
                  type="button"
                  onClick={() => {
                    setGroupFilter(null);
                    projectListScroll.resetScroll();
                    byTechItemScroll.resetScroll();
                  }}
                  data-testid="gm-cat-all"
                  className={`tap relative inline-flex h-[36px] shrink-0 items-center justify-center rounded-full px-[21px] text-[18px] leading-none transition 2xl:h-[46px] 2xl:px-6 2xl:text-[21px] ${
                    groupFilter === null
                      ? 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo font-semibold text-gm-ink-dark'
                      : 'border border-gm-gold/14 bg-gm-card-hi text-gm-ink-3 hover:border-gm-gold/40'
                  }`}
                >
                  全部
                </button>
                {view.groups.map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => {
                      setGroupFilter(g);
                      projectListScroll.resetScroll();
                      byTechItemScroll.resetScroll();
                    }}
                    data-testid={`gm-cat-${g}`}
                    className={`tap relative inline-flex h-[36px] shrink-0 items-center justify-center rounded-full px-[21px] text-[18px] leading-none transition 2xl:h-[46px] 2xl:px-6 2xl:text-[21px] ${
                      groupFilter === g
                        ? 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo font-semibold text-gm-ink-dark'
                        : 'border border-gm-gold/14 bg-gm-card-hi text-gm-ink-3 hover:border-gm-gold/40'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>
              <span className="hidden shrink-0 text-[12px] text-gm-muted 2xl:inline 2xl:text-[13px]">在岗/即将上班技师 {view.techs.length} 位 · 价格与单双钟规则实时同步系统</span>
            </div>
          )}

          {/* 按项目选：左侧项目上下丝滑滑动，右侧技师左右丝滑滑动 */}
          {screen.kind === 'by_project' && (
            <div className="grid flex-1 min-h-0 grid-cols-[290px_minmax(0,1fr)] gap-4 2xl:grid-cols-[410px_minmax(0,1fr)] 2xl:gap-6">
              <div className="flex min-h-0 flex-col gap-2 2xl:gap-2.5">
                {filteredItems.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-gm-gold/12 bg-gm-card p-6 text-center text-[14px] text-gm-muted 2xl:text-[15px]">
                    当前项目分类下暂无可用项目，请切换分类。
                  </div>
                ) : (
                  <div ref={projectListScroll.ref} data-testid="gm-project-list" className="gm-scroll-y relative flex flex-1 min-h-0 flex-col gap-2 pr-0.5 2xl:gap-2.5">
                    {filteredItems.map((it) => {
                      const active = it.id === currentItem?.id;
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => {
                            setSelectedItemId(it.id);
                            projectTechScroll.resetScroll();
                          }}
                          data-testid={`gm-item-${it.id}`}
                          className={`tap gm-card-gpu relative flex h-[74px] shrink-0 items-center justify-between gap-2.5 rounded-xl border px-3.5 text-left transition-colors 2xl:h-[96px] 2xl:rounded-2xl 2xl:px-4 ${
                            active ? 'border-gm-gold-mid bg-gradient-to-r from-gm-gold-mid/16 to-gm-card' : 'border-gm-gold/10 bg-gm-card hover:border-gm-gold/30'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[15px] font-medium text-gm-ink 2xl:text-[18px]">{it.name}</div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-gm-muted 2xl:mt-1 2xl:gap-2 2xl:text-[13px]">
                              <span>{it.durationMinutes ? `${it.durationMinutes} 分钟` : '标准时长'}</span>
                              <span className="rounded bg-gm-gold/12 px-1.5 py-0.5 text-[12px] text-gm-gold-mid 2xl:px-2">{it.groupName}</span>
                              {it.clockCategory === 'double' && <span className="rounded bg-gm-warm px-1.5 py-0.5 text-[12px] text-gm-gold-pale">双钟</span>}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="text-[14px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[17px]">{itemPriceRange(it)}</span>
                            <ChevronRight className={`size-4 shrink-0 2xl:size-5 ${active ? 'text-gm-gold' : 'text-gm-muted'}`} aria-hidden />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="flex shrink-0 items-center justify-between pt-1 text-[12px] text-gm-muted 2xl:pt-2 2xl:text-[13px]">
                  <span>共 {filteredItems.length} 项</span>
                  {filteredItems.length > 5 && <span>上下滑动查看更多</span>}
                </div>
              </div>

              <div className="flex min-h-0 flex-col">
                {currentItem && (
                  <button
                    type="button"
                    onClick={() => setScreen({ kind: 'project_detail', itemId: currentItem.id })}
                    className="tap relative flex h-[112px] shrink-0 items-center justify-between gap-4 overflow-hidden rounded-xl border border-gm-gold/14 bg-gradient-to-r from-gm-card via-gm-card-hi to-gm-warm px-5 text-left transition hover:border-gm-gold/40 2xl:h-[192px] 2xl:rounded-2xl 2xl:px-9"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-[12px] tracking-[0.14em] text-gm-gold-mid 2xl:gap-2.5 2xl:text-[13px]">
                        <span className="h-px w-4 bg-gm-gold-mid 2xl:w-6" />
                        <span>
                          {currentItem.groupName} · {currentItem.durationMinutes ? `${currentItem.durationMinutes} 分钟` : '门店标准服务'}
                          {currentItem.clockCategory === 'double' ? ' · 双钟项目' : ' · 单钟项目'}
                        </span>
                      </div>
                      <h2 className="mt-1 truncate font-serif text-[24px] font-medium text-gm-ink 2xl:mt-2 2xl:text-[36px]">{currentItem.name}</h2>
                      <p className="mt-1 truncate text-[12px] text-gm-ink-3 2xl:mt-2 2xl:text-[15px]">
                        {itemExtendSummary(currentItem) || (mode === 'room' ? '包房专享疗愈体验，请呼叫服务员解锁后刷手牌下单。' : '休息区专享体验，请呼叫服务员解锁后刷手牌下单。')}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end justify-center gap-1 2xl:gap-2">
                      <div className="font-serif text-[24px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[36px]">
                        {currentItem.maxPriceCents > currentItem.minPriceCents
                          ? `${formatYuan(currentItem.minPriceCents)}–${formatYuan(currentItem.maxPriceCents)}`
                          : formatYuan(currentItem.minPriceCents)}
                      </div>
                      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-gm-gold 2xl:text-[15px]">项目详情与加钟规则 →</span>
                    </div>
                  </button>
                )}

                <div className="mt-2 flex h-[34px] shrink-0 items-center justify-between 2xl:mt-3 2xl:h-[50px]">
                  <div className="flex items-baseline gap-2.5 2xl:gap-3">
                    <h3 className="text-[16px] font-medium text-gm-ink 2xl:text-[22px]">选择技师</h3>
                    <span className="text-[13px] text-gm-muted 2xl:text-[16px]" data-testid="gm-tech-count">
                      {projectTechs.length} 位
                    </span>
                    <span className="hidden text-[12px] text-gm-muted xl:inline 2xl:text-[13px]">上钟中与即将上班（10分钟内）技师支持点击提前预约</span>
                  </div>
                  <div className="flex items-center gap-3 2xl:gap-5">
                    {projectTechs.length > 4 && <span className="text-[12px] text-gm-muted 2xl:text-[13px]">左右滑动查看更多</span>}
                    <button
                      type="button"
                      onClick={() => {
                        setIdleOnly((v) => !v);
                        projectTechScroll.resetScroll();
                      }}
                      data-testid="gm-idle-toggle"
                      className="tap relative inline-flex items-center gap-2 bg-transparent text-[13px] text-gm-ink-3 2xl:gap-2.5 2xl:text-[15px]"
                    >
                      <span>仅看空闲</span>
                      <span
                        className={`flex h-5 w-9 items-center rounded-full border p-0.5 transition 2xl:h-7 2xl:w-12 ${
                          idleOnly ? 'justify-end border-transparent bg-gm-gold-lo' : 'justify-start border-gm-gold/25 bg-gm-warm'
                        }`}
                      >
                        <span className="size-3.5 rounded-full bg-gm-ink 2xl:size-5" />
                      </span>
                    </button>
                  </div>
                </div>

                {projectTechs.length === 0 ? (
                  <div className="mt-1.5 flex flex-1 min-h-0 flex-col items-center justify-center gap-1.5 rounded-2xl border border-gm-gold/12 bg-gm-card text-[14px] text-gm-muted 2xl:mt-2 2xl:text-[16px]">
                    <span>{idleOnly ? '当前暂无空闲技师，可关闭「仅看空闲」查看上钟中及即将上班技师并提前预约。' : '系统钟房当前暂无可做该项目的在岗或即将上班技师。'}</span>
                  </div>
                ) : (
                  <div ref={projectTechScroll.ref} data-testid="gm-tech-list" className="gm-scroll-x relative mt-1.5 flex flex-1 min-h-0 items-stretch gap-3 pb-0.5 2xl:mt-2 2xl:gap-4">
                    {projectTechs.map((t, idx) => {
                      const q = currentItem?.priceByTech[t.id];
                      return (
                        <TechPhotoCard
                          key={t.id}
                          tech={t}
                          rank={idx + 1}
                          now={t.status === 'idle' ? 0 : now}
                          priceCents={q?.priceCents}
                          tierLabel={q?.tierLabel}
                          className={projectTechCardWidth}
                          onPick={handlePickProjectTech}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 按技师选：上方技师左右丝滑滑动，下方项目上下丝滑滑动 */}
          {screen.kind === 'by_tech' && (
            <div className="flex flex-1 min-h-0 flex-col gap-2.5 2xl:gap-4">
              <div className="flex shrink-0 items-center justify-between">
                <div className="flex items-baseline gap-3">
                  <h2 className="text-[16px] font-medium text-gm-ink 2xl:text-[22px]">选择技师</h2>
                  <span className="text-[13px] text-gm-muted 2xl:text-[16px]">{allSelectableTechs.length} 位</span>
                </div>
                <div className="flex items-center gap-3 text-[12px] text-gm-ink-3 2xl:gap-5 2xl:text-[14px]">
                  {allSelectableTechs.length > 4 && <span className="text-gm-muted">左右滑动查看更多</span>}
                  <button
                    type="button"
                    onClick={() => {
                      setIdleOnly((v) => !v);
                      byTechListScroll.resetScroll();
                    }}
                    className="tap relative inline-flex items-center gap-2 bg-transparent text-gm-ink-3"
                  >
                    <span>仅看空闲</span>
                    <span
                      className={`flex h-5 w-9 items-center rounded-full border p-0.5 transition 2xl:h-6 2xl:w-11 ${
                        idleOnly ? 'justify-end border-transparent bg-gm-gold-lo' : 'justify-start border-gm-gold/25 bg-gm-warm'
                      }`}
                    >
                      <span className="size-3.5 rounded-full bg-gm-ink 2xl:size-4" />
                    </span>
                  </button>
                </div>
              </div>

              {allSelectableTechs.length === 0 ? (
                <div className="flex flex-1 min-h-0 items-center justify-center rounded-2xl border border-gm-gold/12 bg-gm-card text-[14px] text-gm-muted 2xl:text-[16px]">
                  当前暂无符合条件的在岗或即将上班技师。
                </div>
              ) : (
                <div ref={byTechListScroll.ref} data-testid="gm-by-tech-list" className="gm-scroll-x relative flex flex-1 min-h-0 items-stretch gap-3 pb-0.5 2xl:gap-4">
                  {allSelectableTechs.map((t, idx) => (
                    <TechPhotoCard
                      key={t.id}
                      tech={t}
                      rank={idx + 1}
                      now={t.status === 'idle' ? 0 : now}
                      selected={t.id === currentByTech?.id}
                      className={byTechCardWidth}
                      onPick={handleSelectByTech}
                    />
                  ))}
                </div>
              )}

              {currentByTech && (
                <div className="shrink-0">
                  <div className="mb-1.5 flex items-center justify-between 2xl:mb-2.5">
                    <div className="flex items-center gap-3 2xl:gap-4">
                      <h3 className="text-[15px] font-medium text-gm-ink 2xl:text-[20px]">
                        {currentByTech.name}（{currentByTech.techNo} 号）的服务项目 <span className="ml-1 text-[12px] text-gm-muted 2xl:text-[15px]">{currentByTechItems.length} 项</span>
                      </h3>
                      <button
                        type="button"
                        onClick={() => setScreen({ kind: 'tech_profile', techId: currentByTech.id })}
                        className="tap relative bg-transparent text-[12px] text-gm-gold hover:underline 2xl:text-[14px]"
                      >
                        技师资料 ›
                      </button>
                    </div>
                    {currentByTechItems.length > 2 && <span className="text-[12px] text-gm-muted 2xl:text-[13px]">上下滑动查看更多</span>}
                  </div>
                  <div
                    ref={byTechItemScroll.ref}
                    data-testid="gm-by-tech-item-list"
                    className="gm-scroll-y relative grid h-[112px] grid-cols-2 content-start gap-2.5 pr-0.5 2xl:h-[160px] 2xl:grid-cols-4 2xl:gap-4"
                  >
                    {currentByTechItems.map((it) => {
                      const q = it.priceByTech[currentByTech.id];
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => openSelection(it.id, currentByTech.id)}
                          className="tap gm-card-gpu relative flex h-[78px] items-end justify-between rounded-xl border border-gm-gold/14 bg-gradient-to-br from-gm-card-hi to-gm-card-lo p-3 text-left transition-colors hover:border-gm-gold-mid 2xl:h-[112px] 2xl:rounded-2xl 2xl:p-4"
                        >
                          <div className="min-w-0 flex-1 pr-2">
                            <div className="truncate text-[14px] font-medium text-gm-ink 2xl:text-[18px]">{it.name}</div>
                            <div className="mt-0.5 text-[12px] text-gm-muted 2xl:mt-1 2xl:text-[13px]">
                              {it.durationMinutes ? `${it.durationMinutes} 分钟` : '标准时长'} · {it.groupName}
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-col items-end gap-1">
                            <span className="text-[14px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[18px]">{formatYuan(q?.priceCents ?? it.minPriceCents)}</span>
                            <span className="text-[12px] text-gm-gold">选此项 →</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {screen.kind === 'project_detail' &&
            itemById.get(screen.itemId) &&
            (() => {
              const it = itemById.get(screen.itemId)!;
              const freeCount = it.techIds.filter((id) => techById.get(id)?.status === 'idle').length;
              return (
                <GuestMassageProjectDetailView
                  mode={mode}
                  view={view}
                  item={it}
                  freeCount={freeCount}
                  onPickTech={() => {
                    setSelectedItemId(it.id);
                    setScreen({ kind: 'by_project' });
                  }}
                />
              );
            })()}

          {screen.kind === 'tech_profile' &&
            techById.get(screen.techId) &&
            (() => {
              const tech = techById.get(screen.techId)!;
              const list = tech.itemIds.map((id) => itemById.get(id)).filter((i): i is GuestMassageItem => Boolean(i));
              return <GuestMassageTechProfileView tech={tech} items={list} now={now} onSelectItem={(itemId) => openSelection(itemId, tech.id)} onBack={() => setScreen({ kind: 'by_tech' })} />;
            })()}

          {screen.kind === 'clock' && (
            <GuestMassageClockPanel
              mode={mode}
              view={view}
              sessions={view.activeSessions}
              selectedSession={selectedClockSession}
              now={now}
              swipedCardUid={clockSwipedCardUid}
              onClearSwipedCard={clearClockSwipedCard}
              onSelectSession={(id) => {
                setClockSelectedSessionId(id);
                setClockSwipedCardUid(null);
              }}
              onSessionUpdated={() => void refreshSnapshot()}
              onBack={() => setScreen({ kind: 'by_project' })}
            />
          )}

          {screen.kind === 'extend' && (
            <GuestMassageExtendPanel
              mode={mode}
              view={view}
              sessions={extendSessions}
              selectedSession={selectedExtendSession}
              selectedExtendMode={selectedExtendMode}
              now={now}
              unlock={unlock}
              unlockLeftSec={unlockLeftSec}
              cardBusy={cardBusy}
              cardMessage={cardMessage}
              lookupTagHint={lookupTagHint}
              onSelectSession={(id) => {
                setSelectedSessionId(id);
                setCardMessage(null);
              }}
              onSelectExtendMode={setSelectedExtendMode}
              onClearUnlock={() => {
                clearUnlock(true, unlock);
                setCardMessage(null);
              }}
              onBack={() => setScreen({ kind: 'by_project' })}
            />
          )}

          {screen.kind === 'confirm' && (
            <GuestMassageConfirmView
              mode={mode}
              view={view}
              item={itemById.get(screen.itemId)}
              tech={techById.get(screen.techId)}
              now={now}
              unlock={unlock}
              unlockLeftSec={unlockLeftSec}
              cardBusy={cardBusy}
              cardMessage={cardMessage}
              scheduleOptions={scheduleOptions}
              activeScheduleOption={activeScheduleOption}
              onPickSchedule={setScheduleSlotKey}
              onChangeItem={() => setScreen({ kind: 'by_tech' })}
              onClearUnlock={() => {
                clearUnlock(true, unlock);
                setCardMessage(null);
              }}
              onBack={() => setScreen({ kind: 'by_project' })}
            />
          )}
        </>
      )}
    </div>
  );
}
