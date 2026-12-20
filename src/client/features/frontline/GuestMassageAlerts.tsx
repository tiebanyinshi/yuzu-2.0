// 康美「项目安排（/crm/room-arrange）」与「康美养生（/crm/room-center）」实时对客按摩新单提醒：
//   · 长轮询 GET /api/guest-massage/orders/live?wait=1&since=...，APK 下单成功 0.5 秒内立即弹窗 + Web Audio 双音提示音；
//   · 方式 C 承接：
//       - 包房按摩（mode = 'room', status = 'pending'）：待康美排房单，在项目安排页点「一键填入安排」自动填入客人手牌、项目与指定技师，
//         选房出单后自动标记为已排房；在康美养生页点「去项目安排排房」直达 /crm/room-arrange?massageOrder=<id>；
//       - 休息按摩（mode = 'lounge', status = 'dispatched'）：已直连挂账派钟，立即弹窗提醒康美并触发房态即时刷新。

import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { BellRing, CalendarClock, Check, PlusCircle, Sparkles, Volume2, VolumeX, X } from 'lucide-react';
import { EXTEND_MODE_LABELS } from '@shared/clockroom';
import {
  canHandleGuestMassageOrders,
  canViewGuestMassageOrders,
  GUEST_MASSAGE_CANCEL_REASONS,
  GUEST_MASSAGE_LIVE_WAIT_SECONDS,
  GUEST_MASSAGE_ORDER_STATUS_LABELS,
  type GuestMassageDeskOrder,
  type GuestMassageLivePayload,
} from '@shared/guest-massage';
import { formatYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { createLocalList } from '../../lib/localList';
import { useCan } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { Button } from '../../components/ui';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { createCallChimePlayer, readCallSoundMuted, writeCallSoundMuted, type CallChimePlayer } from './callAlertSound';

export { canViewGuestMassageOrders };

const dismissed = createLocalList<number>('yuzu.guestMassageDismissed', (v): v is number => Number.isInteger(v));
const KEEP_DISMISSED = 300;
const RETRY_MS = 3_000;

function useLiveGuestMassageOrders() {
  const [state, setState] = useState<{ orders: GuestMassageDeskOrder[]; loaded: boolean }>({ orders: [], loaded: false });
  useEffect(() => {
    let alive = true;
    let since = '';
    void (async () => {
      while (alive) {
        try {
          const q = since ? `?wait=1&since=${encodeURIComponent(since)}` : '?wait=0';
          const live = await api.get<GuestMassageLivePayload>(`/api/guest-massage/orders/live${q}`, {
            timeoutMs: (GUEST_MASSAGE_LIVE_WAIT_SECONDS + 15) * 1000,
            cache: 'no-store',
          });
          if (!alive) return;
          since = live.version;
          setState({ orders: live.orders, loaded: true });
        } catch {
          if (!alive) return;
          since = '';
          await new Promise((r) => setTimeout(r, RETRY_MS));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

export function GuestMassageAlerts({
  surface,
  onFillArrange,
  onOrderArrived,
  autoFillOrderId,
  onAutoFilled,
}: {
  surface: 'arrange' | 'desk';
  onFillArrange?: (order: GuestMassageDeskOrder) => void;
  onOrderArrived?: () => void;
  autoFillOrderId?: number | null;
  onAutoFilled?: () => void;
}) {
  const can = useCan();
  const toast = useToast();
  const navigate = useNavigate();
  const { orders, loaded } = useLiveGuestMassageOrders();
  const closed = dismissed.useAll();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [cancelTarget, setCancelTarget] = useState<GuestMassageDeskOrder | null>(null);
  const [muted, setMuted] = useState(() => readCallSoundMuted());
  const chimeRef = useRef<CallChimePlayer | null>(null);
  const seenIds = useRef<Set<number> | null>(null);
  const autoFilledRef = useRef<number | null>(null);

  const canHandle = canHandleGuestMassageOrders(can);

  // 初始化双音提示播放器，并在有新单到达时播报提示音 + 通知房态立即刷新
  useEffect(() => {
    const player = createCallChimePlayer();
    chimeRef.current = player;
    const unlockAudio = () => void player.unlock();
    window.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
    window.addEventListener('keydown', unlockAudio, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlockAudio, { capture: true });
      window.removeEventListener('keydown', unlockAudio, { capture: true });
      player.dispose();
    };
  }, []);

  useEffect(() => {
    if (!loaded) return;
    const activeIds = orders.filter((o) => o.status === 'pending' || (o.status === 'dispatched' && !o.ackedAt)).map((o) => o.id);
    if (seenIds.current === null) {
      seenIds.current = new Set(activeIds);
      return;
    }
    const fresh = activeIds.filter((id) => !seenIds.current!.has(id));
    for (const id of activeIds) seenIds.current.add(id);
    if (fresh.length > 0) {
      if (!muted) void chimeRef.current?.play();
      onOrderArrived?.();
    }
  }, [loaded, orders, muted, onOrderArrived]);

  // 支持从康美养生页带 ?massageOrder=<id> 跳入「项目安排」自动填入
  useEffect(() => {
    if (surface !== 'arrange' || !autoFillOrderId || !onFillArrange || !loaded) return;
    if (autoFilledRef.current === autoFillOrderId) return;
    const hit = orders.find((o) => o.id === autoFillOrderId && o.status === 'pending');
    if (hit) {
      autoFilledRef.current = autoFillOrderId;
      onFillArrange(hit);
      onAutoFilled?.();
    }
  }, [surface, autoFillOrderId, onFillArrange, loaded, orders, onAutoFilled]);

  // 仅展示未人工关闭且待排房（pending）或尚未确认知晓的新单
  const visible = orders.filter((o) => !closed.includes(o.id) && (o.status === 'pending' || (o.status === 'dispatched' && !o.ackedAt)));
  if (visible.length === 0 && !cancelTarget) return null;

  const closeLocal = (id: number) => {
    const next = [...dismissed.readAll().filter((x) => x !== id), id].slice(-KEEP_DISMISSED);
    dismissed.persist(next);
  };

  const ack = async (o: GuestMassageDeskOrder) => {
    setBusyId(o.id);
    try {
      await api.post(`/api/guest-massage/orders/${o.id}/ack`, {});
      if (o.status === 'dispatched') closeLocal(o.id);
    } catch (e) {
      toast({ tone: 'error', title: '确认失败', body: errorMessage(e) });
    } finally {
      setBusyId(null);
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    writeCallSoundMuted(next);
  };

  return (
    <>
      {visible.length > 0 && (
        <div
          className={cn('fixed right-3 z-[56] flex max-h-[calc(100dvh-24px)] w-[min(370px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto print:hidden', surface === 'desk' ? 'top-20' : 'top-3')}
          role="alert"
          aria-live="assertive"
          data-testid="guest-massage-alerts"
        >
          <div className="flex items-center justify-between rounded-lg border border-line bg-card/95 px-3 py-1.5 text-[12px] text-ink-2 shadow-sm">
            <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
              <Sparkles className="size-3.5 text-clay" aria-hidden />
              对客按摩实时新单（{visible.length}）
            </span>
            <button type="button" onClick={toggleMute} className="tap relative inline-flex items-center gap-1 rounded px-2 py-0.5 text-[12px] text-ink-2 hover:bg-ink/5">
              {muted ? <VolumeX className="size-3.5" aria-hidden /> : <Volume2 className="size-3.5" aria-hidden />}
              {muted ? '已静音' : '提示音开'}
            </button>
          </div>

          {[...visible].reverse().map((o) => {
            const isPendingArrange = o.status === 'pending';
            const isExtend = o.orderKind === 'extend';
            const titleText = isExtend ? (o.mode === 'room' ? '包房按摩加钟' : '休息按摩加钟') : o.mode === 'room' ? '包房按摩新单' : '休息按摩新单';
            return (
              <div
                key={o.id}
                data-testid={`gm-alert-${o.id}`}
                className={cn('flex animate-toast-in gap-3 rounded-lg border bg-card px-4 py-3 shadow-pop', isExtend ? 'border-yuzu/65' : isPendingArrange ? 'border-clay/60' : 'border-lake/50')}
              >
                {isExtend ? (
                  <PlusCircle className="mt-0.5 size-[18px] shrink-0 text-yuzu-deep" aria-hidden />
                ) : (
                  <BellRing className={cn('mt-0.5 size-[18px] shrink-0', isPendingArrange ? 'text-clay' : 'text-lake')} aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[15px] font-bold text-ink">{titleText}</span>
                    {isExtend && o.extendMode ? (
                      <span className="rounded bg-yuzu-soft px-1.5 py-0.5 text-[12px] font-semibold text-yuzu-deep" data-testid={`gm-alert-extend-${o.id}`}>
                        加钟变动 · {EXTEND_MODE_LABELS[o.extendMode]}
                      </span>
                    ) : (
                      <span className="rounded bg-paper-2 px-1.5 py-0.5 text-[12px] text-ink-2">{GUEST_MASSAGE_ORDER_STATUS_LABELS[o.status]}</span>
                    )}
                    {o.scheduledAt && (
                      <span className="inline-flex items-center gap-1 rounded bg-ember-soft px-1.5 py-0.5 text-[12px] font-medium text-ember" data-testid={`gm-alert-sched-${o.id}`}>
                        <CalendarClock className="size-3" aria-hidden />
                        预计 {formatTime(o.scheduledAt)}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[13.5px] font-medium text-ink">
                    {o.sourceSpaceLabel} · 手牌 {o.tagCode}（{o.guestName}）
                  </p>
                  <p className="mt-0.5 text-[13px] text-ink-2">
                    {o.itemName}
                    {o.durationMinutes ? (isExtend ? `（+${o.durationMinutes}分）` : `（${o.durationMinutes}分）`) : ''} · {o.techNo} 号 {o.techName} ·{' '}
                    {isExtend ? `+${formatYuan(o.amountCents)}` : formatYuan(o.amountCents)}
                  </p>
                  <p className="mt-0.5 text-[12px] text-ink-3">
                    {formatTime(o.createdAt)} · 二次确认：{o.unlockedByName}
                  </p>

                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {isPendingArrange && surface === 'arrange' && onFillArrange && (
                      <Button size="sm" variant="primary" onClick={() => onFillArrange(o)} data-testid={`gm-alert-fill-${o.id}`}>
                        一键填入安排
                      </Button>
                    )}
                    {isPendingArrange && surface === 'desk' && (
                      <Button size="sm" variant="primary" onClick={() => navigate(`/crm/room-arrange?massageOrder=${o.id}`)} data-testid={`gm-alert-goto-${o.id}`}>
                        去项目安排排房
                      </Button>
                    )}
                    {isPendingArrange && canHandle && (
                      <Button size="sm" variant="dangerOutline" disabled={busyId === o.id} onClick={() => setCancelTarget(o)}>
                        取消
                      </Button>
                    )}
                    {!isPendingArrange && (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={busyId === o.id}
                        icon={<Check className="size-3.5" aria-hidden />}
                        onClick={() => void ack(o)}
                        data-testid={`gm-alert-ack-${o.id}`}
                      >
                        已确认知晓
                      </Button>
                    )}
                  </div>
                </div>
                {!isPendingArrange && (
                  <button type="button" aria-label="关闭" onClick={() => closeLocal(o.id)} className="tap relative -mt-1 -mr-1 self-start rounded p-1 text-ink-3 hover:bg-ink/5 hover:text-ink">
                    <X className="size-4" aria-hidden />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ReasonDialog
        open={cancelTarget !== null}
        title="取消包房按摩待排房单"
        description={cancelTarget ? `手牌 ${cancelTarget.tagCode} · ${cancelTarget.itemName} · ${cancelTarget.techNo} 号 ${cancelTarget.techName}` : undefined}
        reasons={GUEST_MASSAGE_CANCEL_REASONS}
        confirmLabel="确认取消"
        danger
        busy={cancelTarget !== null && busyId === cancelTarget.id}
        onClose={() => setCancelTarget(null)}
        onConfirm={async (reason) => {
          if (!cancelTarget) return;
          setBusyId(cancelTarget.id);
          try {
            await api.post(`/api/guest-massage/orders/${cancelTarget.id}/cancel`, { reason });
            setCancelTarget(null);
            toast({ tone: 'success', title: '已取消该笔包房按摩待排房单' });
          } catch (e) {
            toast({ tone: 'error', title: '取消失败', body: errorMessage(e) });
          } finally {
            setBusyId(null);
          }
        }}
      />
    </>
  );
}
