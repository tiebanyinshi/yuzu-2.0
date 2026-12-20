// 对客按摩双 APK 主页面（包房按摩 /guest-massage/room · 休息按摩 /guest-massage/lounge，店主 2026-12-19 方式 C + 2026-12-20 实时钟房同步升级）：
//   · 保持汤崎黑金质感，同时完整适配 1600×900 (density=1.5 → 1067×600) 平板与 1920×1080 大屏；
//   · 取消「按项目时长」筛选，仅保留「项目分类」筛选（休息按摩默认聚焦足浴/采耳，包房按摩展示 SPA/中医/头疗等）；
//   · GET /api/room-terminal/guest-massage/live 长轮询 ≤ 0.5 秒实时跟随系统钟房，自动刷新在岗/上钟中/即将上班（≤ 10 分钟）技师，
//     下班技师立即移除并刷出下一班次技师，无照片技师显示黑金工号占位卡；
//   · 项目价格与加钟规则（>70 分钟或双钟区分加单钟/加双钟）全页面同步系统价目；
//   · 支持对正在上钟与即将上班技师提前下单预约；首次下单仅整项下单，加钟通过「我要加钟」走服务员权限卡二次确认；
//   · 两个 APK 均不内置「呼叫服务员」按钮，未解锁前下单/加钟按钮灰态锁定并保留底部文字提醒。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Home, LayoutGrid, PlusCircle, RefreshCw, TriangleAlert, UserRound } from 'lucide-react';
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
import { useSession } from '../../lib/session';
import { formatDate, formatTime } from '../../lib/utils';
import type { LocalOp } from '../../lib/localOps';
import { GuestMassageBindPanel } from './GuestMassageBindPanel';
import { GuestMassageConfirmView, GuestMassageProjectDetailView, GuestMassageSubmittedView, GuestMassageTechProfileView, type ScheduleOptionItem } from './GuestMassageConfirmPanel';
import { GuestMassageExtendPanel } from './GuestMassageExtendPanel';
import { TechPhotoCard } from './GuestMassageTechCard';
import { guestMassageExtendOp, guestMassageOpLabel, guestMassageOps, guestMassageOrderOp } from './guestMassageOps';

const TECHS_PER_PAGE_BY_PROJECT = 4;
const SERVICES_PER_PAGE_BY_TECH = 4;

type Screen =
  | { kind: 'by_project' }
  | { kind: 'by_tech' }
  | { kind: 'project_detail'; itemId: number }
  | { kind: 'tech_profile'; techId: number }
  | { kind: 'confirm'; itemId: number; techId: number }
  | { kind: 'extend' }
  | { kind: 'submitted'; order: GuestMassageOrderView };

declare global {
  interface Window {
    onYuzuUsbCardRead?: (uid: string, detail?: { deviceName?: string; source?: string }) => void;
    onYuzuUsbStatus?: (st: { connected: boolean; deviceName: string }) => void;
  }
}

function useViewportSize() {
  const [size, setSize] = useState(() => ({
    tall: typeof window !== 'undefined' ? window.innerHeight >= 800 : true,
    wide: typeof window !== 'undefined' ? window.innerWidth >= 1536 : true,
  }));
  useEffect(() => {
    const update = () => setSize({ tall: window.innerHeight >= 800, wide: window.innerWidth >= 1536 });
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return size;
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

export function GuestMassagePage({ mode }: { mode: GuestMassageMode }) {
  const { staff } = useSession();
  const staffId = staff.id;
  const meta = GUEST_MASSAGE_MODE_META[mode];
  const vp = useViewportSize();
  const projectsPerPage = vp.tall ? 7 : 5;
  const techsPerPageByTech = vp.wide ? 6 : 4;

  const [view, setView] = useState<GuestMassageView | null>(null);
  const [needBind, setNeedBind] = useState(() => new URLSearchParams(window.location.search).has('bind'));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  // 筛选与分页状态（已取消按项目时长筛选，仅保留项目分类）
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [idleOnly, setIdleOnly] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [selectedTechId, setSelectedTechId] = useState<number | null>(null);
  const [projPage, setProjPage] = useState(0);
  const [techPage, setTechPage] = useState(0);
  const [byTechPage, setByTechPage] = useState(0);
  const [byTechItemPage, setByTechItemPage] = useState(0);
  const [screen, setScreen] = useState<Screen>({ kind: 'by_project' });

  // 提前预约时间选项（上钟中 / 即将上班技师）
  const [scheduleSlotKey, setScheduleSlotKey] = useState<ScheduleOptionItem['key']>('auto');

  // 二次确认加钟状态
  const [lookupSessions, setLookupSessions] = useState<GuestMassageActiveSession[]>([]);
  const [lookupTagHint, setLookupTagHint] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(null);
  const [selectedExtendMode, setSelectedExtendMode] = useState<ExtendMode>('single');

  // 双刷卡解锁与下单/加钟状态
  const [unlock, setUnlock] = useState<GuestMassageUnlockView | null>(null);
  const [cardBusy, setCardBusy] = useState(false);
  const [cardMessage, setCardMessage] = useState<{ tone: 'error' | 'warning' | 'info'; text: string } | null>(null);
  const [usbStatus, setUsbStatus] = useState<{ connected: boolean; deviceName: string }>({ connected: true, deviceName: '' });

  // 结果待确认队列
  const allPending = guestMassageOps.useOps();
  const pending = useMemo(() => allPending.filter((o) => o.staffId === staffId), [allPending, staffId]);
  const [retryingKey, setRetryingKey] = useState<string | null>(null);
  const [pendingMsg, setPendingMsg] = useState<string | null>(null);

  const now = useServerNow(view?.serverTime, 1000);

  // ── 实时钟房长轮询（≤ 0.5 秒自动推送，无需手动刷新） ──
  const refreshSnapshot = useCallback(async () => {
    if (needBind) return;
    try {
      const v = await api.get<GuestMassageView>(`/api/room-terminal/guest-massage?mode=${mode}`, { cache: 'no-store' });
      setView(v);
      setLoadError(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TERMINAL_NOT_BOUND') {
        setNeedBind(true);
        setLoadError(null);
      }
    }
  }, [mode, needBind]);

  useEffect(() => {
    if (needBind) return;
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
          if (e instanceof ApiError && e.code === 'TERMINAL_NOT_BOUND') {
            setNeedBind(true);
            setLoadError(null);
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
  }, [mode, needBind, reloadSeq]);

  useEffect(() => {
    if (needBind) return;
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
  }, [needBind, refreshSnapshot]);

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
      setCardMessage({ tone: 'warning', text: '权限卡解锁已超时，功能已重新锁定；请服务员重新刷固定权限卡解锁。' });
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
    setProjPage(0);
    setTechPage(0);
    setScheduleSlotKey('auto');
    setLookupSessions([]);
    setLookupTagHint(null);
    setCardMessage(null);
  }, []);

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
      if (cardBusy || needBind) return;
      const elapsedSec = (Date.now() - touchedAt.current) / 1000;
      if (screen.kind === 'submitted' && elapsedSec >= GUEST_MASSAGE_DONE_RESET_SECONDS) {
        resetHome();
      } else if (screen.kind !== 'by_project' && elapsedSec >= GUEST_MASSAGE_IDLE_RESET_SECONDS) {
        resetHome();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cardBusy, needBind, screen.kind, resetHome]);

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

  const openSelection = (itemId: number, techId: number) => {
    setCardMessage(null);
    setScheduleSlotKey('auto');
    setScreen({ kind: 'confirm', itemId, techId });
  };

  const openExtendPanel = () => {
    setCardMessage(null);
    setLookupSessions([]);
    setLookupTagHint(null);
    const firstServing = view?.activeSessions.find((s) => s.status === 'serving') ?? view?.activeSessions[0] ?? null;
    setSelectedSessionId(firstServing?.sessionId ?? null);
    setSelectedExtendMode(firstServing?.extendOptions[0]?.mode ?? 'single');
    setScreen({ kind: 'extend' });
  };

  // ── 双刷卡处理逻辑（同时支持「确认安排」与「二次确认加钟」） ──
  const handleCardSwipe = useCallback(
    async (rawUid: string) => {
      if ((screen.kind !== 'confirm' && screen.kind !== 'extend') || cardBusy) return;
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
            text: isRejected(e) ? errorMessage(e) : '权限卡校验未收到结果，请重新刷员工固定权限卡',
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
        setCardBusy(true);
        try {
          const order = await guestMassageOps.send<GuestMassageOrderView>(extDraft);
          setUnlock(null);
          setLookupSessions([]);
          setLookupTagHint(null);
          setScreen({ kind: 'submitted', order });
          void refreshSnapshot();
        } catch (e) {
          if (isRejected(e)) {
            if (e instanceof ApiError && (e.code === 'UNLOCK_REQUIRED' || e.code === 'UNLOCK_EXPIRED')) {
              setUnlock(null);
              setCardMessage({ tone: 'warning', text: errorMessage(e) });
            } else if (e instanceof ApiError && e.code === 'PRICE_CHANGED') {
              void refreshSnapshot();
              setCardMessage({ tone: 'warning', text: errorMessage(e) });
            } else {
              setCardMessage({ tone: 'error', text: errorMessage(e) });
            }
          } else if (guestMassageOps.list().some((x) => x.key === extDraft.key)) {
            setCardMessage({ tone: 'warning', text: '网络抖动未收到加钟结果：已在顶部记入「结果待确认」，请点「查回结果 / 原样重提」，勿重复刷卡。' });
          } else {
            setCardMessage({ tone: 'error', text: errorMessage(e) });
          }
        } finally {
          setCardBusy(false);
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
      setCardBusy(true);
      try {
        const order = await guestMassageOps.send<GuestMassageOrderView>(opDraft);
        setUnlock(null);
        setScreen({ kind: 'submitted', order });
        void refreshSnapshot();
      } catch (e) {
        if (isRejected(e)) {
          if (e instanceof ApiError && (e.code === 'UNLOCK_REQUIRED' || e.code === 'UNLOCK_EXPIRED')) {
            setUnlock(null);
            setCardMessage({ tone: 'warning', text: errorMessage(e) });
          } else if (e instanceof ApiError && (e.code === 'PRICE_CHANGED' || e.code === 'SEAT_TECH_OFF')) {
            void refreshSnapshot();
            setCardMessage({ tone: 'warning', text: errorMessage(e) });
          } else {
            setCardMessage({ tone: 'error', text: errorMessage(e) });
          }
        } else if (guestMassageOps.list().some((x) => x.key === opDraft.key)) {
          setCardMessage({ tone: 'warning', text: '网络抖动未收到下单结果：已在顶部记入「结果待确认」，请点「查回 / 原样重提」，勿重复换单刷卡。' });
        } else {
          setCardMessage({ tone: 'error', text: errorMessage(e) });
        }
      } finally {
        setCardBusy(false);
      }
    },
    [screen, cardBusy, unlock, pending.length, selectedExtendSession, selectedExtendMode, mode, staffId, refreshSnapshot, itemById, activeScheduleOption],
  );

  const swipeRef = useRef(handleCardSwipe);
  swipeRef.current = handleCardSwipe;

  useEffect(() => {
    window.onYuzuUsbCardRead = (uid) => {
      void swipeRef.current(uid);
    };
    window.onYuzuUsbStatus = (st) => setUsbStatus(st);
    return () => {
      if (window.onYuzuUsbCardRead) delete window.onYuzuUsbCardRead;
      if (window.onYuzuUsbStatus) delete window.onYuzuUsbStatus;
    };
  }, []);

  useEffect(() => {
    if (screen.kind !== 'confirm' && screen.kind !== 'extend') return;
    const wedge = createWedgeRecognizer();
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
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

  if (needBind) {
    return (
      <GuestMassageBindPanel
        mode={mode}
        currentLabel={view?.space.label}
        onBound={() => {
          setNeedBind(false);
          setReloadSeq((n) => n + 1);
        }}
        onCancel={view ? () => setNeedBind(false) : undefined}
      />
    );
  }

  const projTotalPages = Math.max(1, Math.ceil(filteredItems.length / projectsPerPage));
  const safeProjPage = Math.min(projPage, projTotalPages - 1);
  const visibleProjects = filteredItems.slice(safeProjPage * projectsPerPage, (safeProjPage + 1) * projectsPerPage);

  const techTotalPages = Math.max(1, Math.ceil(projectTechs.length / TECHS_PER_PAGE_BY_PROJECT));
  const safeTechPage = Math.min(techPage, techTotalPages - 1);
  const visibleProjectTechs = projectTechs.slice(safeTechPage * TECHS_PER_PAGE_BY_PROJECT, (safeTechPage + 1) * TECHS_PER_PAGE_BY_PROJECT);

  const byTechTotalPages = Math.max(1, Math.ceil(allSelectableTechs.length / techsPerPageByTech));
  const safeByTechPage = Math.min(byTechPage, byTechTotalPages - 1);
  const visibleByTechs = allSelectableTechs.slice(safeByTechPage * techsPerPageByTech, (safeByTechPage + 1) * techsPerPageByTech);

  const byTechItemTotalPages = Math.max(1, Math.ceil(currentByTechItems.length / SERVICES_PER_PAGE_BY_TECH));
  const safeByTechItemPage = Math.min(byTechItemPage, byTechItemTotalPages - 1);
  const visibleByTechItems = currentByTechItems.slice(safeByTechItemPage * SERVICES_PER_PAGE_BY_TECH, (safeByTechItemPage + 1) * SERVICES_PER_PAGE_BY_TECH);

  const servingCount = view?.activeSessions.filter((s) => s.status === 'serving').length ?? 0;

  return (
    <div
      className="flex h-dvh w-full flex-col overflow-hidden bg-gm-bg px-5 pb-3 text-gm-ink select-none 2xl:px-10 2xl:pb-6"
      data-testid={`guest-massage-${mode}`}
      data-gm-busy={screen.kind === 'confirm' || screen.kind === 'extend' || unlock !== null || cardBusy || pending.length > 0 ? '1' : '0'}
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
          <span>{formatDate(now)}</span>
          <span className="h-3.5 w-px bg-gm-gold/20 2xl:h-4" />
          <span className="text-[20px] font-medium tracking-wider text-gm-ink tabular-nums 2xl:text-[28px]">{formatTime(now)}</span>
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

          {/* 精简一行「项目分类」筛选条（已取消按项目时长筛选） */}
          {(screen.kind === 'by_project' || screen.kind === 'by_tech') && (
            <div
              className="mb-2.5 flex h-[38px] shrink-0 items-center justify-between gap-3 rounded-xl border border-gm-gold/12 bg-gm-card px-3.5 2xl:mb-4 2xl:h-[48px] 2xl:px-4"
              data-testid="gm-filter-strip"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
                <span className="mr-1 shrink-0 text-[12px] text-gm-muted 2xl:text-[13px]">项目分类</span>
                <button
                  type="button"
                  onClick={() => {
                    setGroupFilter(null);
                    setProjPage(0);
                    setByTechItemPage(0);
                  }}
                  data-testid="gm-cat-all"
                  className={`tap relative shrink-0 rounded-full px-3.5 py-0.5 text-[12px] transition 2xl:px-4 2xl:py-1 2xl:text-[14px] ${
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
                      setProjPage(0);
                      setByTechItemPage(0);
                    }}
                    data-testid={`gm-cat-${g}`}
                    className={`tap relative shrink-0 rounded-full px-3.5 py-0.5 text-[12px] transition 2xl:px-4 2xl:py-1 2xl:text-[14px] ${
                      groupFilter === g
                        ? 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo font-semibold text-gm-ink-dark'
                        : 'border border-gm-gold/14 bg-gm-card-hi text-gm-ink-3 hover:border-gm-gold/40'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>
              <span className="hidden shrink-0 text-[12px] text-gm-muted lg:inline 2xl:text-[13px]">在岗/即将上班技师 {view.techs.length} 位 · 价格与单双钟规则实时同步系统</span>
            </div>
          )}

          {/* 按项目选 */}
          {screen.kind === 'by_project' && (
            <div className="grid flex-1 min-h-0 grid-cols-[290px_minmax(0,1fr)] gap-4 2xl:grid-cols-[410px_minmax(0,1fr)] 2xl:gap-6">
              <div className="flex min-h-0 flex-col gap-2 2xl:gap-2.5">
                {visibleProjects.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-gm-gold/12 bg-gm-card p-6 text-center text-[14px] text-gm-muted 2xl:text-[15px]">
                    当前项目分类下暂无可用项目，请切换分类。
                  </div>
                ) : (
                  <div className="flex flex-1 min-h-0 flex-col gap-2 2xl:gap-2.5">
                    {visibleProjects.map((it) => {
                      const active = it.id === currentItem?.id;
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => {
                            setSelectedItemId(it.id);
                            setTechPage(0);
                          }}
                          data-testid={`gm-item-${it.id}`}
                          className={`tap relative flex max-h-[86px] min-h-[58px] flex-1 items-center justify-between gap-2.5 rounded-xl border px-3.5 text-left transition 2xl:rounded-2xl 2xl:px-4 ${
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
                  {projTotalPages > 1 && (
                    <div className="flex items-center gap-1.5 2xl:gap-2">
                      <button
                        type="button"
                        disabled={safeProjPage <= 0}
                        onClick={() => setProjPage((p) => Math.max(0, p - 1))}
                        className="tap relative rounded-full border border-gm-gold/16 bg-gm-card px-2.5 py-0.5 text-[12px] text-gm-ink-2 disabled:opacity-35 2xl:px-3 2xl:py-1 2xl:text-[13px]"
                      >
                        上一页
                      </button>
                      <span className="tabular-nums">
                        {safeProjPage + 1} / {projTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeProjPage >= projTotalPages - 1}
                        onClick={() => setProjPage((p) => Math.min(projTotalPages - 1, p + 1))}
                        className="tap relative rounded-full border border-gm-gold/16 bg-gm-card px-2.5 py-0.5 text-[12px] text-gm-ink-2 disabled:opacity-35 2xl:px-3 2xl:py-1 2xl:text-[13px]"
                      >
                        下一页
                      </button>
                    </div>
                  )}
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
                        {itemExtendSummary(currentItem) || (mode === 'room' ? '包房专享疗愈体验，下单后实时传达至康美安排专属包房。' : '员工权限卡解锁后刷手牌直连系统安排技师。')}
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
                    <button
                      type="button"
                      onClick={() => {
                        setIdleOnly((v) => !v);
                        setTechPage(0);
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
                    <div className="flex items-center gap-1.5 text-[12px] text-gm-ink-3 2xl:gap-2.5 2xl:text-[14px]">
                      <button
                        type="button"
                        disabled={safeTechPage <= 0}
                        onClick={() => setTechPage((p) => Math.max(0, p - 1))}
                        className="tap relative inline-flex items-center gap-0.5 rounded-full border border-gm-gold/16 bg-gm-card px-2.5 py-0.5 text-gm-ink-2 disabled:opacity-35 2xl:gap-1 2xl:px-3.5 2xl:py-1.5"
                      >
                        <ChevronLeft className="size-3.5 2xl:size-4" aria-hidden />
                        上一页
                      </button>
                      <span className="tabular-nums">
                        {safeTechPage + 1} / {techTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeTechPage >= techTotalPages - 1}
                        onClick={() => setTechPage((p) => Math.min(techTotalPages - 1, p + 1))}
                        className="tap relative inline-flex items-center gap-0.5 rounded-full border border-gm-gold/16 bg-gm-card px-2.5 py-0.5 text-gm-ink-2 disabled:opacity-35 2xl:gap-1 2xl:px-3.5 2xl:py-1.5"
                      >
                        下一页
                        <ChevronRight className="size-3.5 2xl:size-4" aria-hidden />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="mt-1.5 grid flex-1 min-h-0 grid-cols-4 gap-3 2xl:mt-2 2xl:gap-4">
                  {visibleProjectTechs.length === 0 ? (
                    <div className="col-span-4 flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-gm-gold/12 bg-gm-card text-[14px] text-gm-muted 2xl:text-[16px]">
                      <span>{idleOnly ? '当前暂无空闲技师，可关闭「仅看空闲」查看上钟中及即将上班技师并提前预约。' : '系统钟房当前暂无可做该项目的在岗或即将上班技师。'}</span>
                    </div>
                  ) : (
                    visibleProjectTechs.map((t, idx) => {
                      const q = currentItem?.priceByTech[t.id];
                      return (
                        <TechPhotoCard
                          key={t.id}
                          tech={t}
                          rank={safeTechPage * TECHS_PER_PAGE_BY_PROJECT + idx + 1}
                          now={now}
                          priceCents={q?.priceCents}
                          tierLabel={q?.tierLabel}
                          onClick={() => currentItem && openSelection(currentItem.id, t.id)}
                        />
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 按技师选 */}
          {screen.kind === 'by_tech' && (
            <div className="flex flex-1 min-h-0 flex-col gap-2.5 2xl:gap-4">
              <div className="flex shrink-0 items-center justify-between">
                <div className="flex items-baseline gap-3">
                  <h2 className="text-[16px] font-medium text-gm-ink 2xl:text-[22px]">选择技师</h2>
                  <span className="text-[13px] text-gm-muted 2xl:text-[16px]">{allSelectableTechs.length} 位</span>
                </div>
                <div className="flex items-center gap-3 text-[12px] text-gm-ink-3 2xl:text-[14px]">
                  <button
                    type="button"
                    onClick={() => {
                      setIdleOnly((v) => !v);
                      setByTechPage(0);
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
                  <button
                    type="button"
                    disabled={safeByTechPage <= 0}
                    onClick={() => setByTechPage((p) => Math.max(0, p - 1))}
                    className="tap relative rounded-full border border-gm-gold/16 bg-gm-card px-3 py-1 text-gm-ink-2 disabled:opacity-35"
                  >
                    ‹ 上一页
                  </button>
                  <span className="tabular-nums">
                    {safeByTechPage + 1} / {byTechTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeByTechPage >= byTechTotalPages - 1}
                    onClick={() => setByTechPage((p) => Math.min(byTechTotalPages - 1, p + 1))}
                    className="tap relative rounded-full border border-gm-gold/16 bg-gm-card px-3 py-1 text-gm-ink-2 disabled:opacity-35"
                  >
                    下一页 ›
                  </button>
                </div>
              </div>

              <div className={`grid flex-1 min-h-0 gap-3 2xl:gap-4 ${vp.wide ? 'grid-cols-6' : 'grid-cols-4'}`}>
                {visibleByTechs.length === 0 ? (
                  <div className="col-span-full flex items-center justify-center rounded-2xl border border-gm-gold/12 bg-gm-card text-[14px] text-gm-muted 2xl:text-[16px]">
                    当前暂无符合条件的在岗或即将上班技师。
                  </div>
                ) : (
                  visibleByTechs.map((t, idx) => (
                    <TechPhotoCard
                      key={t.id}
                      tech={t}
                      rank={safeByTechPage * techsPerPageByTech + idx + 1}
                      now={now}
                      selected={t.id === currentByTech?.id}
                      onClick={() => {
                        setSelectedTechId(t.id);
                        setByTechItemPage(0);
                      }}
                    />
                  ))
                )}
              </div>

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
                    {byTechItemTotalPages > 1 && (
                      <div className="flex items-center gap-2 text-[12px] text-gm-ink-3 2xl:text-[14px]">
                        <button
                          type="button"
                          disabled={safeByTechItemPage <= 0}
                          onClick={() => setByTechItemPage((p) => Math.max(0, p - 1))}
                          className="tap relative rounded-full border border-gm-gold/16 bg-gm-card px-2.5 py-0.5 text-gm-ink-2 disabled:opacity-35 2xl:px-3 2xl:py-1"
                        >
                          ‹ 上一页
                        </button>
                        <span className="tabular-nums">
                          {safeByTechItemPage + 1} / {byTechItemTotalPages}
                        </span>
                        <button
                          type="button"
                          disabled={safeByTechItemPage >= byTechItemTotalPages - 1}
                          onClick={() => setByTechItemPage((p) => Math.min(byTechItemTotalPages - 1, p + 1))}
                          className="tap relative rounded-full border border-gm-gold/16 bg-gm-card px-2.5 py-0.5 text-gm-ink-2 disabled:opacity-35 2xl:px-3 2xl:py-1"
                        >
                          下一页 ›
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-4 gap-3 2xl:gap-4">
                    {visibleByTechItems.map((it) => {
                      const q = it.priceByTech[currentByTech.id];
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => openSelection(it.id, currentByTech.id)}
                          className="tap relative flex h-[78px] items-end justify-between rounded-xl border border-gm-gold/14 bg-gradient-to-br from-gm-card-hi to-gm-card-lo p-3 text-left transition hover:border-gm-gold-mid 2xl:h-[112px] 2xl:rounded-2xl 2xl:p-4"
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
              usbConnected={usbStatus.connected}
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
              usbConnected={usbStatus.connected}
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
