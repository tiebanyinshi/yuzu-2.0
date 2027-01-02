// 包房技师终端（店主 2026-12-09，docs/ROOM_TERMINAL.md）：技师房里的小维智能面板（显示区 155 × 88 毫米），按 1024 × 600 横屏做（BT4 / BT12）；
// 1280 宽以下两侧栏收窄、顶栏与边距变小，1280 宽起照原来的版式。
// 整页没有门店系统的导航（bare 外壳）；终端号（「包房终端」账号）登录后直接进来，只能看、只能操作这台设备绑的那一间房。
// 没绑房间的设备先在这里选房型、房号绑定（店主 2026-12-14，BindPanel.tsx）；顶栏「换房间」把这台设备换到别的房间。
//   左：这间房里还没结束的钟；中：选中的那一张——待上钟的刷工牌、核对客人手牌、上钟并播报，上钟中的大倒计时（按服务器时间）与操作；
//   右：提交给钟房的申请、呼叫服务的进度。
// 加钟、下钟（12.13 第 1 条，docs/TECH_1213.md 第 2 节）确认后 5 秒才发（这段时间点「撤销」什么都不发）；换技师 / 换项目 / 换房只提交申请，钟房确认（BT1）；
// 呼叫服务 12.18 起更名为「一键呼叫服务」并迁移至独立底栏包（方案 B2，com.yuzu.roomcall），包房终端「按摩安排」页不再显示呼叫按钮；康美养生页右上角弹窗并响提示音；
// 退钟、加项目终端上没有，由钟房直接办（BT11）；
// 暂停的时间不计入提成（BT2）；不显示提成（BT3）。写操作不做乐观更新：没收到结果的进上方「结果待确认」，只能原样重提。

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Clock3, DoorOpen, Hand, LogOut, Pause, Play, Plus, ReceiptText, RefreshCw, Repeat2, TimerOff, TriangleAlert, UserRound } from 'lucide-react';
import { Navigate } from 'react-router';
import { normalizeTagCode } from '@shared/frontdesk';
import { isLobbyBusinessType } from '@shared/room-center';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import { EXTEND_MODE_LABELS, extensionOptionsFor, type ExtendMode } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import type { PoolTechnician } from '@shared/pool';
import {
  EXTEND_UNDO_SECONDS,
  PAUSE_REASONS,
  SERVICE_CALL_STATUS_LABELS,
  SERVICE_CALL_TARGET_LABELS,
  TERMINAL_SUBMIT_KINDS,
  TERMINAL_REQUEST_LABELS,
  TERMINAL_REQUEST_REASONS,
  TERMINAL_REQUEST_STATUS_LABELS,
  type TerminalBill,
  type TerminalSubmitKind,
  type TerminalSession,
  type TerminalView,
} from '@shared/room-terminal';
import { api, ApiError, errorMessage, isRejected } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useServerNow } from '../../lib/serverClock';
import { useSession } from '../../lib/session';
import { useSpeech } from '../../lib/speech';
import { composing } from '../../lib/keymap';
import { cn, formatTime } from '../../lib/utils';
import { Badge, Button, Field, Input, Notice, Spinner } from '../../components/ui';
import { OFFLINE_BANNER_DELAY_MS } from '../../components/NetworkBanner';
import { Dialog, DialogActions } from '../../components/Overlay';
import { DataTable } from '../../components/DataTable';
import { bindOps, extendBlocked as extendBlockedBy, extendOp, pauseOp, requestOp, resumeOp, terminalOpLabel, terminalOps } from './terminalOps';
import { askedSession, pickedSession } from './terminalPick';
import { BindPanel } from './BindPanel';

const POLL_MS = 5_000;
const CALL_TYPE_LABELS: Record<TerminalSession['callType'], string> = { designated: '点钟', rotation: '轮钟', call: '叫钟' };
/** 上钟中离下钟还有这几分钟时，倒计时下面的提醒点亮 */
const REMIND_AT = [15, 10, 5, 0] as const;

/** 按门店时区显示（与 CRM 各页一致；平板自己的时区设错了也不会差几个钟头） */
const clock = (ms: number) => formatTime(new Date(ms).toISOString());
const pad = (n: number) => String(n).padStart(2, '0');
function countdown(ms: number): string {
  const over = ms < 0;
  const s = Math.floor(Math.abs(ms) / 1000);
  const text = `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  return over ? `+${text}` : text;
}

/** 刷到 / 输入的工牌：像芯片号的先按芯片号查，没绑的再按工号查 */
async function findTechnician(raw: string): Promise<PoolTechnician> {
  const v = raw.trim();
  const uid = normalizeCardUid(v);
  if (uid.length >= 8 && CARD_UID_PATTERN.test(uid)) {
    try {
      return await api.get<PoolTechnician>(`/api/room-terminal/technician?uid=${encodeURIComponent(uid)}`);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
  }
  return api.get<PoolTechnician>(`/api/room-terminal/technician?code=${encodeURIComponent(v)}`);
}

export function RoomTerminalPage() {
  const session = useSession();
  return <RoomTerminalBody staffId={session.staff.id} panelDevice={false} />;
}

/** 免账号 6 位设备码面板直进入口（由 RoomTerminalGate 在 yuzu_panel_device 已绑定时渲染，支持 APK cloud_web 热页模式） */
export function RoomTerminalPanelView({ staffId, onLost }: { staffId: number; onLost: () => void }) {
  return <RoomTerminalBody staffId={staffId} panelDevice onLost={onLost} />;
}

function RoomTerminalBody({ staffId, panelDevice, onLost }: { staffId: number; panelDevice: boolean; onLost?: () => void }) {
  const [view, setView] = useState<TerminalView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [showOfflineBadge, setShowOfflineBadge] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [billOpen, setBillOpen] = useState(false);
  /** 正在问的那一框，是给哪一钟开的（开框时就记下，terminalPick.ts） */
  const [dialog, setDialog] = useState<{ kind: 'extend' | 'finish' | 'pause' | 'more'; of: TerminalSession } | null>(null);
  // 加钟、下钟确认后的 5 秒倒计时（同一时刻只有一个）
  const [undo, setUndo] = useState<
    { kind: 'finish'; session: TerminalSession; left: number } | { kind: 'extend'; session: TerminalSession; left: number; extendMode: ExtendMode; minutes: number; amount: number } | null
  >(null);
  // 正在发的下钟
  const [finishing, setFinishing] = useState<number | null>(null);
  const speech = useSpeech();
  const allPending = terminalOps.useOps();
  const pending = allPending.filter((o) => o.staffId === staffId);
  // 设备绑房间：没确认的绑定（没收到结果）留在绑定页上原样重提；换房间时打开绑定页（免账号面板不允许自助换房）
  const bindPending = !panelDevice && bindOps.useOps().filter((o) => o.staffId === staffId).length > 0;
  // 座位屏（技师板块第 6 批）换床位：地址带 ?bind=1 打开绑定页（座位屏上不放换床位的按钮，免得客人点到）
  const [changingRoom, setChangingRoom] = useState(() => !panelDevice && new URLSearchParams(window.location.search).has('bind'));
  // 正在发的加钟（本机记录在发出去的这段时间不列在「结果待确认」里）
  const [extending, setExtending] = useState<number | null>(null);
  const extendBlocked = (sessionId: number) => extendBlockedBy(sessionId, { counting: undo !== null, sending: extending !== null, pending: allPending });

  const load = useCallback(
    async (isLive: () => boolean = () => true) => {
      try {
        const v = await api.get<TerminalView>('/api/room-terminal');
        if (!isLive()) return;
        if (panelDevice && (!v.terminal || !v.room)) {
          onLost?.();
          return;
        }
        setView(v);
        setLoadError(null);
        setOfflineSince(null);
        setShowOfflineBadge(false);
      } catch (e) {
        if (!isLive()) return;
        if (panelDevice && e instanceof ApiError && (e.status === 401 || e.status === 403 || e.code === 'TERMINAL_NOT_BOUND' || e.code === 'TERMINAL_ACCOUNT_OFF')) {
          onLost?.();
          return;
        }
        setLoadError(errorMessage(e));
        setOfflineSince((prev) => prev ?? Date.now());
      }
    },
    [panelDevice, onLost],
  );
  useLivePoll(load, [load], {
    intervalMs: POLL_MS,
    onOffline: () => setOfflineSince((prev) => prev ?? Date.now()),
  });

  useEffect(() => {
    if (offlineSince === null) {
      setShowOfflineBadge(false);
      return;
    }
    const left = offlineSince + OFFLINE_BANNER_DELAY_MS - Date.now();
    if (left <= 0) {
      setShowOfflineBadge(true);
      return;
    }
    const t = window.setTimeout(() => setShowOfflineBadge(true), left + 50);
    return () => window.clearTimeout(t);
  }, [offlineSince]);

  const sessions = view?.sessions ?? [];
  const current = pickedSession(sessions, selected);
  const gone = sessions.length === 0;
  useEffect(() => {
    if (current && current.id !== selected) setSelected(current.id);
    // 这间房的钟都做完了：下一钟派过来照旧自动选上
    else if (gone) setSelected(null);
  }, [current, selected, gone]);

  const say = (tone: 'success' | 'error' | 'warning', text: string) => setNotice({ tone, text });
  // 框还开着，那一钟在别处结束了：框关上、说一句，什么都没发（内测复盘，2027-01-01）
  const asked = dialog && askedSession(sessions, dialog.of.id);
  useEffect(() => {
    if (!dialog || asked) return;
    setDialog(null);
    say('warning', `${dialog.of.techNo} 号 ${dialog.of.techName} 这一钟已经结束了，不用再做；要做别的钟，点左边选好是哪一位`);
  }, [dialog, asked]);

  /** 发一笔带编号的写操作：成功刷新；被拒绝写原因；没收到结果的留在上方「结果待确认」 */
  const send = async (op: Parameters<typeof terminalOps.send>[0], done: string) => {
    try {
      const v = await terminalOps.send<TerminalView>(op);
      setView(v);
      say('success', done);
      return true;
    } catch (e) {
      say(isRejected(e) ? 'error' : 'warning', isRejected(e) ? errorMessage(e) : `${terminalOpLabel(op) ?? '这一笔'}没收到结果，已记在上方「结果待确认」，请原样重新提交核对`);
      return false;
    }
  };

  /**
   * 下钟（12.13，TO1）：不带操作编号——没收到结果时刷新看这张钟下了没有；原样重提时已经下了的服务端算成功，不会下两次
   */
  const finish = async (s: TerminalSession) => {
    setFinishing(s.id);
    try {
      setView(await api.post<TerminalView>(`/api/room-terminal/sessions/${s.id}/finish`));
      say('success', `${s.techNo} 号已下钟：${s.itemName}，钟房同步`);
    } catch (e) {
      if (isRejected(e)) say('error', errorMessage(e));
      else say('warning', '下钟没收到结果：请点右上角「刷新」看这张钟下了没有；没下的再点一次「下钟」（已经下了的不会再下一次）');
    } finally {
      setFinishing(null);
    }
  };

  // 加钟、下钟：确认后 5 秒才发，撤销什么都不发
  const undoTimer = useRef<number | null>(null);
  useEffect(() => {
    if (!undo) return;
    if (undo.left <= 0) {
      const s = undo.session;
      setUndo(null);
      if (undo.kind === 'finish') {
        void finish(s);
        return;
      }
      const { extendMode, minutes, amount } = undo;
      setExtending(s.id);
      void send(extendOp(s.id, amount, staffId, extendMode), `已${EXTEND_MODE_LABELS[extendMode]}：${s.itemName} ${minutes} 分钟，${formatYuan(amount)} 记到客人手牌`).finally(() =>
        setExtending(null),
      );
      return;
    }
    undoTimer.current = window.setTimeout(() => setUndo((u) => (u ? { ...u, left: u.left - 1 } : u)), 1000);
    return () => {
      if (undoTimer.current) clearTimeout(undoTimer.current);
    };
    // send 每次渲染都是新的，只按倒计时走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undo]);

  if (!view) {
    return (
      <Shell roomLabel={null} panelDevice={panelDevice} onReload={() => void load()}>
        <div className="grid flex-1 place-items-center">
          {loadError ? (
            <Notice tone="error" title="没取到这间房的数据">
              {loadError}
            </Notice>
          ) : (
            <Spinner className="size-6" />
          )}
        </div>
      </Shell>
    );
  }
  const bound = view.terminal && view.room ? view.room : null;
  if (!bound || (!panelDevice && (changingRoom || bindPending))) {
    if (panelDevice) {
      return (
        <Shell roomLabel={null} serverTime={view.serverTime} offline={showOfflineBadge} panelDevice onReload={() => void load()}>
          <div className="grid flex-1 place-items-center">
            <Spinner className="size-6" />
          </div>
        </Shell>
      );
    }
    return (
      <Shell roomLabel={bound?.label ?? null} serverTime={view.serverTime} offline={showOfflineBadge} panelDevice={false} onReload={() => void load()}>
        <BindPanel
          staffId={staffId}
          currentSpaceId={bound?.id ?? null}
          onCancel={bound ? () => setChangingRoom(false) : undefined}
          onBound={(v) => {
            setView(v);
            setChangingRoom(false);
            setSelected(null);
            say('success', `已绑定：这台设备属于 ${v.room?.label ?? '这间房'}`);
          }}
        />
      </Shell>
    );
  }

  // 绑的是休息大厅的床位：这台是座位屏（技师照片墙，对客固定浅色的另一页）
  if (isLobbyBusinessType(bound.businessType)) return <Navigate to="/guest-massage/lounge" replace />;

  return (
    <Shell
      roomLabel={bound.label}
      serverTime={view.serverTime}
      offline={showOfflineBadge}
      panelDevice={panelDevice}
      onReload={() => void load()}
      onChangeRoom={panelDevice ? undefined : () => setChangingRoom(true)}
    >
      {pending.length > 0 && (
        <div className="border-b border-ember/40 bg-ember-soft px-5 py-2.5" data-testid="rt-pending">
          <p className="flex items-center gap-2 text-[13px] font-semibold text-ember-deep">
            <TriangleAlert className="size-4" aria-hidden />
            结果待确认：下面几笔没收到结果，请原样重新提交核对（不会重复记账）
          </p>
          <ul className="mt-1.5 flex flex-wrap gap-2">
            {pending.map((o) => (
              <li key={o.key} className="flex items-center gap-2 rounded-md bg-card px-3 py-1.5 text-[13px]">
                {terminalOpLabel(o)}
                <Button size="sm" variant="secondary" onClick={() => void send(o, '已核对：这一笔已生效')}>
                  原样重新提交
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-[208px_minmax(0,1fr)_232px] xl:grid-cols-[280px_minmax(0,1fr)_300px]">
        <aside className="flex min-h-0 flex-col border-r border-line bg-paper-2">
          <h2 className="px-4 pt-4 pb-2 text-[13px] font-semibold text-ink-3">本房的钟 · {sessions.length}</h2>
          <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 pb-4">
            {sessions.length === 0 && <li className="px-1 py-6 text-[13px] text-ink-3">现在没有派到这间房的钟。钟房派好以后会出现在这里。</li>}
            {sessions.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => setSelected(s.id)}
                  className={cn(
                    'tap relative w-full touch-manipulation rounded-md border px-3 py-3 text-left transition-colors',
                    s.id === current?.id ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-ink-4',
                  )}
                  data-testid={`rt-session-${s.id}`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-[15px] font-semibold">
                      {s.techNo} 号 {s.techName}
                    </span>
                    <Badge tone={s.status === 'serving' ? (s.pausedAt ? 'yuzu' : 'pine') : 'neutral'}>{s.status === 'waiting' ? '待上钟' : s.pausedAt ? '已暂停' : '上钟中'}</Badge>
                  </span>
                  <span className="mt-1 block text-[12.5px] text-ink-3">
                    {s.itemName} · {s.minutes} 分钟 · {CALL_TYPE_LABELS[s.callType]}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <main className="relative flex min-h-0 flex-col overflow-y-auto overscroll-contain p-4 xl:p-6">
          {notice && (
            <Notice tone={notice.tone} className="mb-4" data-testid="rt-notice">
              {notice.text}
            </Notice>
          )}
          {undo && (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-yuzu bg-yuzu-tint px-4 py-3" role="status" data-testid="rt-undo">
              <span className="text-[14px] font-semibold">
                {undo.kind === 'finish'
                  ? `${undo.left} 秒后下钟：${undo.session.techNo} 号 ${undo.session.techName} · ${undo.session.itemName}`
                  : `${undo.left} 秒后${EXTEND_MODE_LABELS[undo.extendMode]}：${undo.session.itemName} ${undo.minutes} 分钟 · ${formatYuan(undo.amount)}`}
              </span>
              <Button variant="secondary" onClick={() => (setUndo(null), say('success', undo.kind === 'finish' ? '已撤销下钟，还在计时' : '已撤销加钟，没有记账'))} data-testid="rt-undo-cancel">
                撤销
              </Button>
            </div>
          )}
          {!current ? (
            <div className="grid flex-1 place-items-center text-center text-ink-3">
              <div data-testid={gone ? undefined : 'rt-pick'}>
                <Hand className="mx-auto size-10" aria-hidden />
                <p className="mt-3 text-[15px]">{gone ? '这间房现在没有钟' : '刚才看的那一钟已经结束了'}</p>
                <p className="mt-1 text-[13px]">{gone ? '钟房派好钟以后会出现在这里' : '要做别的钟，点左边选好是哪一位'}</p>
              </div>
            </div>
          ) : current.status === 'waiting' ? (
            <StartPanel
              key={current.id}
              s={current}
              onStarted={(v, tech) => {
                setView(v);
                say('success', `${tech.techNo} 号已上钟：${current.itemName} ${current.minutes} 分钟`);
                speech.speak(`${tech.techNo}号技师上钟，${current.itemName}，${current.minutes}分钟`, 1);
              }}
            />
          ) : (
            <ServingPanel
              s={current}
              serverTime={view.serverTime}
              busy={extendBlocked(current.id)}
              finishBusy={undo !== null || finishing !== null}
              onExtend={() => setDialog({ kind: 'extend', of: current })}
              onFinish={() => setDialog({ kind: 'finish', of: current })}
              onPause={() => setDialog({ kind: 'pause', of: current })}
              onResume={() => current.pauseId !== null && void send(resumeOp(current.id, current.pauseId, staffId), '已恢复计时')}
              onMore={() => setDialog({ kind: 'more', of: current })}
            />
          )}
        </main>

        <aside className="flex min-h-0 flex-col border-l border-line bg-paper-2">
          <div className="grid grid-cols-1 gap-2 p-3">
            <Button size="lg" variant="secondary" icon={<ReceiptText className="size-4" aria-hidden />} onClick={() => setBillOpen(true)} data-testid="rt-bill">
              只读账单
            </Button>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-3 pb-4">
            <section>
              <h2 className="pb-2 text-[13px] font-semibold text-ink-3">交给钟房的申请</h2>
              {view.requests.length === 0 ? (
                <p className="text-[12.5px] text-ink-3">没有。换技师、换项目、换房要钟房确认，在钟单下面提交；退钟、加项目请找钟房。</p>
              ) : (
                <ul className="space-y-2">
                  {view.requests.map((r) => (
                    <li key={r.id} className="rounded-md bg-card px-3 py-2 text-[13px]" data-testid={`rt-request-${r.id}`}>
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-semibold">
                          {TERMINAL_REQUEST_LABELS[r.kind]} · {r.techLabel}
                        </span>
                        <Badge tone={r.status === 'pending' ? 'yuzu' : r.status === 'done' ? 'pine' : r.status === 'rejected' ? 'clay' : 'neutral'}>{TERMINAL_REQUEST_STATUS_LABELS[r.status]}</Badge>
                      </span>
                      <span className="mt-0.5 block text-[12.5px] text-ink-3">
                        {r.reason}
                        {r.handleNote ? ` · 钟房：${r.handleNote}` : ''}
                      </span>
                      {r.status === 'pending' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="mt-1"
                          onClick={() =>
                            void api
                              .post<TerminalView>(`/api/room-terminal/requests/${r.id}/cancel`)
                              .then((v) => (setView(v), say('success', '已撤回申请')))
                              .catch((e) => say('error', errorMessage(e)))
                          }
                        >
                          撤回
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {view.calls.length > 0 && (
              <section>
                <h2 className="pb-2 text-[13px] font-semibold text-ink-3">呼叫</h2>
                <ul className="space-y-2">
                  {view.calls.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-2 rounded-md bg-card px-3 py-2 text-[13px]" data-testid={`rt-call-${c.id}`}>
                      <span>
                        <span className="font-semibold">{SERVICE_CALL_TARGET_LABELS[c.target]}</span>
                        {c.note && <span className="text-ink-3"> · {c.note}</span>}
                      </span>
                      <span className="flex items-center gap-1">
                        <Badge tone={c.status === 'pending' ? 'yuzu' : c.status === 'acked' ? 'lake' : 'neutral'}>{SERVICE_CALL_STATUS_LABELS[c.status]}</Badge>
                        {c.status === 'pending' && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void api
                                .post<TerminalView>(`/api/room-terminal/calls/${c.id}/cancel`)
                                .then((v) => (setView(v), say('success', '已取消呼叫')))
                                .catch((e) => say('error', errorMessage(e)))
                            }
                          >
                            取消
                          </Button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </aside>
      </div>

      {asked && dialog?.kind === 'extend' && (
        <ExtendDialog
          open
          s={asked}
          serverTime={view.serverTime}
          onClose={() => setDialog(null)}
          onConfirm={(picked) => {
            setDialog(null);
            if (extendBlocked(asked.id)) return say('warning', '上一笔加钟还没确认，请先在上方「结果待确认」里原样重新提交核对');
            setNotice(null);
            setUndo({ kind: 'extend', session: asked, left: EXTEND_UNDO_SECONDS, extendMode: picked.mode, minutes: picked.minutes, amount: picked.unitPrice });
          }}
        />
      )}
      {asked && dialog?.kind === 'finish' && (
        <FinishDialog
          open
          s={asked}
          serverTime={view.serverTime}
          onClose={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            if (undo || finishing !== null) return say('warning', '上一笔还在倒计时或正在发，请稍等');
            setNotice(null);
            setUndo({ kind: 'finish', session: asked, left: EXTEND_UNDO_SECONDS });
          }}
        />
      )}
      {asked && dialog?.kind === 'pause' && (
        <PauseDialog
          open
          s={asked}
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => (await send(pauseOp(asked.id, reason, staffId), '已暂停计时：暂停的时间不算钟数，恢复后接着计时')) && setDialog(null)}
        />
      )}
      {asked && dialog?.kind === 'more' && (
        <RequestDialog
          open
          s={asked}
          onClose={() => setDialog(null)}
          onConfirm={async (kind, reason, detail) => (await send(requestOp(asked.id, kind, reason, detail, staffId), `已提交「${TERMINAL_REQUEST_LABELS[kind]}」，等钟房确认`)) && setDialog(null)}
        />
      )}
      <BillDialog open={billOpen} onClose={() => setBillOpen(false)} />
    </Shell>
  );
}

/** 整页外框：顶栏写房间、服务器时间；传统终端登录态才有「换房间」与「退出登录」，免账号面板只由后台改绑/解绑 */
function Shell({
  roomLabel,
  serverTime,
  offline,
  panelDevice,
  onReload,
  onChangeRoom,
  children,
}: {
  roomLabel: string | null;
  serverTime?: string;
  offline?: boolean;
  panelDevice?: boolean;
  onReload: () => void;
  onChangeRoom?: () => void;
  children: ReactNode;
}) {
  const now = useServerNow(serverTime, 1000);
  return (
    <div className="flex h-dvh flex-col overflow-x-clip bg-paper text-ink" data-testid="room-terminal">
      <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-line bg-card px-4 xl:h-14 xl:px-5">
        <div className="flex items-center gap-3">
          <span className="text-[18px] font-bold">{roomLabel ?? '包房终端'}</span>
          {offline && <Badge tone="yuzu">网络同步中（显示上次数据）</Badge>}
        </div>
        <div className="flex items-center gap-2">
          <span className="num flex items-center gap-1.5 text-[16px] font-semibold text-ink-2">
            <Clock3 className="size-4" aria-hidden />
            {clock(now)}
          </span>
          <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" aria-hidden />} onClick={onReload}>
            刷新
          </Button>
          {!panelDevice && onChangeRoom && (
            <Button size="sm" variant="ghost" icon={<DoorOpen className="size-3.5" aria-hidden />} onClick={onChangeRoom} data-testid="rt-change-room">
              换房间
            </Button>
          )}
          {!panelDevice && (
            <Button size="sm" variant="ghost" icon={<LogOut className="size-3.5" aria-hidden />} onClick={() => void api.post('/api/auth/logout').finally(() => window.location.assign('/login'))}>
              退出登录
            </Button>
          )}
        </div>
      </header>
      {children}
    </div>
  );
}

/** 待上钟：① 刷工牌认技师（要是派给这一位的） ② 当面核对客人的手牌号（自己填，不带入） ③ 上钟并播报 */
function StartPanel({ s, onStarted }: { s: TerminalSession; onStarted: (v: TerminalView, tech: PoolTechnician) => void }) {
  const [badge, setBadge] = useState('');
  const [tech, setTech] = useState<PoolTechnician | null>(null);
  const [tag, setTag] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tagRef = useRef<HTMLInputElement>(null);

  const identify = async () => {
    if (!badge.trim()) return setError('请刷工牌，或输入工号');
    setBusy(true);
    setError(null);
    try {
      const t = await findTechnician(badge);
      if (t.id !== s.technicianId) {
        setError(`刷到的是 ${t.techNo} 号 ${t.name}，这张钟派给 ${s.techNo} 号 ${s.techName}。请刷自己的工牌；要换技师请钟房改派`);
        return;
      }
      setTech(t);
      setTimeout(() => tagRef.current?.focus(), 0);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (!tech) return;
    const code = normalizeTagCode(tag);
    if (!code) return setError('请填写客人的手牌号');
    setBusy(true);
    setError(null);
    try {
      onStarted(await api.post<TerminalView>(`/api/room-terminal/sessions/${s.id}/start`, { technicianId: tech.id, tagCode: code }), tech);
    } catch (e) {
      setError(isRejected(e) ? errorMessage(e) : '没收到结果：请点上方「刷新」，看这张钟是不是已经上钟了，没上再核对一次');
    } finally {
      setBusy(false);
    }
  };
  const enter = (fn: () => void) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !composing(e)) {
      e.preventDefault();
      fn();
    }
  };

  return (
    <div className="mx-auto w-full max-w-[560px]" data-testid="rt-start">
      <p className="text-[13px] text-ink-3">
        钟单 {s.sessionNo} · {CALL_TYPE_LABELS[s.callType]}
      </p>
      <h1 className="mt-1 text-[22px] font-bold">
        {s.itemName} · {s.minutes} 分钟
      </h1>
      <p className="mt-1 text-[15px] text-ink-2">
        派给 {s.techNo} 号 {s.techName}
      </p>
      <ol className="mt-6 space-y-5">
        <li>
          <Field label="① 刷工牌（或输入工号）" htmlFor="rt-badge">
            <div className="flex gap-2">
              <Input
                id="rt-badge"
                autoFocus
                value={badge}
                disabled={!!tech}
                onChange={(e) => setBadge(e.target.value)}
                onKeyDown={enter(() => void identify())}
                enterKeyHint="next"
                autoComplete="off"
                data-testid="rt-badge"
              />
              {tech ? (
                <Button variant="ghost" onClick={() => (setTech(null), setBadge(''))}>
                  重刷
                </Button>
              ) : (
                <Button variant="secondary" loading={busy} onClick={() => void identify()} data-testid="rt-badge-go">
                  认技师
                </Button>
              )}
            </div>
          </Field>
          {tech && (
            <p className="mt-2 flex items-center gap-1.5 text-[14px] font-semibold text-pine">
              <UserRound className="size-4" aria-hidden />
              {tech.techNo} 号 {tech.name}
            </p>
          )}
        </li>
        <li>
          <Field label="② 当面问客人的手牌号，自己填" htmlFor="rt-tag" hint="不带入，核对不上不会开始计时">
            <Input
              id="rt-tag"
              ref={tagRef}
              value={tag}
              disabled={!tech}
              inputMode="text"
              autoComplete="off"
              onChange={(e) => setTag(e.target.value)}
              onKeyDown={enter(() => void start())}
              enterKeyHint="done"
              data-testid="rt-tag"
            />
          </Field>
        </li>
      </ol>
      {error && (
        <Notice tone="error" className="mt-5" data-testid="rt-start-error">
          {error}
        </Notice>
      )}
      <Button variant="primary" size="lg" className="mt-6 h-14 w-full text-[16px]" disabled={!tech} loading={busy && !!tech} onClick={() => void start()} data-testid="rt-start-go">
        核对无误 · 上钟并播报
      </Button>
    </div>
  );
}

/** 上钟中：大倒计时（服务器时间；暂停时冻结）、提醒点、操作 */
function ServingPanel({
  s,
  serverTime,
  busy,
  finishBusy,
  onExtend,
  onFinish,
  onPause,
  onResume,
  onMore,
}: {
  s: TerminalSession;
  serverTime: string;
  busy: boolean;
  /** 倒计时里、正在发下钟：下钟按钮灰 */
  finishBusy: boolean;
  onExtend: () => void;
  onFinish: () => void;
  onPause: () => void;
  onResume: () => void;
  onMore: () => void;
}) {
  const now = useServerNow(serverTime, 1000);
  // 暂停中：倒计时停在暂停那一刻（服务端给的计划下钟已经顺延到取数那一刻，这里按暂停起点算剩多少）
  const end = s.plannedEnd ? Date.parse(s.plannedEnd) : now;
  const at = s.pausedAt ? Date.parse(serverTime) : now;
  const left = end - at;
  const leftMin = Math.ceil(left / 60_000);
  return (
    <div className="flex flex-1 flex-col" data-testid="rt-serving">
      <p className="text-[13px] text-ink-3">
        钟单 {s.sessionNo} · {CALL_TYPE_LABELS[s.callType]} · 手牌 {s.tagHint}
      </p>
      <h1 className="mt-1 text-[22px] font-bold">
        {s.techNo} 号 {s.techName} · {s.itemName}
      </h1>
      <div className="mt-4 flex flex-1 flex-col items-center justify-center xl:mt-6">
        <p className={cn('num text-[76px] leading-none font-bold tracking-tight', left < 0 ? 'text-clay' : s.pausedAt ? 'text-yuzu-deep' : 'text-ink')} data-testid="rt-countdown">
          {countdown(left)}
        </p>
        <p className="mt-3 text-[15px] text-ink-2">
          {s.pausedAt ? '已暂停：暂停的时间不算钟数' : left < 0 ? '已到下钟时间' : `${clock(end)} 下钟`} · 共 {s.minutes} 分钟
          {s.pausedSeconds > 0 ? ` · 已暂停 ${Math.round(s.pausedSeconds / 60)} 分钟` : ''}
        </p>
        <ul className="mt-5 flex gap-2" aria-label="下钟提醒">
          {REMIND_AT.map((m) => (
            <li key={m} className={cn('rounded-full px-3 py-1 text-[12.5px] font-semibold', leftMin <= m ? 'bg-yuzu-soft text-yuzu-deep' : 'bg-paper-2 text-ink-3')}>
              {m === 0 ? '到点' : `剩 ${m} 分`}
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-2 xl:mt-6 xl:gap-3">
        <Button
          variant="primary"
          size="lg"
          className="h-16 px-3 text-[15px] xl:px-5 xl:text-[16px]"
          icon={<Plus className="size-5" aria-hidden />}
          disabled={busy || s.unitPrice === null}
          onClick={onExtend}
          data-testid="rt-extend"
        >
          加钟
        </Button>
        {/* 12.13 第 1 条：下钟在加钟右侧，同样确认后 5 秒内可撤销 */}
        <Button
          variant="secondary"
          size="lg"
          className="h-16 px-3 text-[15px] xl:px-5 xl:text-[16px]"
          icon={<TimerOff className="size-5" aria-hidden />}
          disabled={finishBusy}
          onClick={onFinish}
          data-testid="rt-finish"
        >
          下钟
        </Button>
        {s.pausedAt ? (
          <Button variant="accent" size="lg" className="h-16 px-3 text-[15px] xl:px-5 xl:text-[16px]" icon={<Play className="size-5" aria-hidden />} onClick={onResume} data-testid="rt-resume">
            恢复计时
          </Button>
        ) : (
          <Button variant="secondary" size="lg" className="h-16 px-3 text-[15px] xl:px-5 xl:text-[16px]" icon={<Pause className="size-5" aria-hidden />} onClick={onPause} data-testid="rt-pause">
            暂停计时
          </Button>
        )}
        <Button
          variant="secondary"
          size="lg"
          className="h-16 px-3 text-[15px] leading-tight xl:px-5 xl:text-[16px]"
          icon={<Repeat2 className="size-5 shrink-0" aria-hidden />}
          onClick={onMore}
          aria-label="换技师 / 换项目 / 换房"
          data-testid="rt-more"
        >
          换人 / 项目 / 房
        </Button>
      </div>
      {s.unitPrice === null && <p className="mt-2 text-[12.5px] text-ink-3">这张钟没有有效的挂账，加不了钟，请找钟房。</p>}
    </div>
  );
}

function ExtendDialog({
  open,
  s,
  serverTime,
  onClose,
  onConfirm,
}: {
  open: boolean;
  s: TerminalSession;
  serverTime: string;
  onClose: () => void;
  onConfirm: (picked: { mode: ExtendMode; minutes: number; unitPrice: number }) => void;
}) {
  const now = useServerNow(serverTime, 30_000);
  const end = s.plannedEnd ? Math.max(now, Date.parse(s.plannedEnd)) : now;
  const options = s.extendOptions && s.extendOptions.length > 0 ? s.extendOptions : s.unitPrice !== null ? extensionOptionsFor(s.perClockMinutes, s.unitPrice, undefined, s.clockCategory ?? null) : [];
  const [mode, setMode] = useState<ExtendMode>(options[0]?.mode ?? 'single');
  useEffect(() => {
    if (open && options.length > 0) setMode(options[0]!.mode);
  }, [open, s.id, options.length]);
  const picked = options.find((o) => o.mode === mode) ?? options[0] ?? null;
  const mins = picked?.minutes ?? s.perClockMinutes;
  const price = picked?.unitPrice ?? s.unitPrice;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="加钟"
      description={
        options.length > 1 ? '本项目为双钟项目：可选加单钟（原价一半、时长一半）或加双钟（原价、完整时长），同一位技师接着做' : '本项目为单钟项目：加钟按原价、原时长，同一位技师接着做，记到客人手牌上'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            不加了
          </Button>
          <Button variant="primary" disabled={!picked} onClick={() => picked && onConfirm({ mode: picked.mode, minutes: picked.minutes, unitPrice: picked.unitPrice })} data-testid="rt-extend-confirm">
            确认{picked ? EXTEND_MODE_LABELS[picked.mode] : '加钟'}（{EXTEND_UNDO_SECONDS} 秒内可撤销）
          </Button>
        </>
      }
    >
      {options.length > 1 && (
        <div className="mb-4 grid grid-cols-2 gap-2" role="radiogroup" aria-label="选择加单钟或加双钟">
          {options.map((o) => (
            <button
              key={o.mode}
              type="button"
              role="radio"
              aria-checked={picked?.mode === o.mode}
              onClick={() => setMode(o.mode)}
              className={cn('tap relative rounded-lg border px-3 py-3 text-left transition-colors', picked?.mode === o.mode ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-ink-4')}
              data-testid={`rt-extend-mode-${o.mode}`}
            >
              <div className="text-[14.5px] font-bold">{EXTEND_MODE_LABELS[o.mode]}</div>
              <div className="mt-1 text-[12.5px] text-ink-3">
                {o.minutes} 分钟 · <span className="num font-semibold text-ink">{formatYuan(o.unitPrice)}</span>
              </div>
            </button>
          ))}
        </div>
      )}
      <dl className="grid grid-cols-[96px_1fr] gap-y-2 text-[14px]">
        <dt className="text-ink-3">项目</dt>
        <dd className="font-semibold">
          {s.itemName} · {picked ? `${EXTEND_MODE_LABELS[picked.mode]} ${mins} 分钟` : `${mins} 分钟`}
        </dd>
        <dt className="text-ink-3">技师</dt>
        <dd>
          {s.techNo} 号 {s.techName}
        </dd>
        <dt className="text-ink-3">下钟时间</dt>
        <dd className="num">
          {clock(end)} → <span className="font-semibold">{clock(end + mins * 60_000)}</span>
        </dd>
        <dt className="text-ink-3">记到</dt>
        <dd>
          手牌 {s.tagHint} · <span className="num font-semibold">{price !== null ? formatYuan(price) : '—'}</span>
        </dd>
      </dl>
      <p className="mt-3 text-[12.5px] text-ink-3">和这间房后面的预约冲突时，提交会被拦下，请找钟房换房或改约。</p>
    </Dialog>
  );
}

/** 下钟确认（12.13 第 1 条）：写清哪位技师、什么项目、已上钟几分钟；确认后 5 秒才下，期间能撤销 */
function FinishDialog({ open, s, serverTime, onClose, onConfirm }: { open: boolean; s: TerminalSession; serverTime: string; onClose: () => void; onConfirm: () => void }) {
  const now = useServerNow(serverTime, 30_000);
  const started = s.startedAt ? Date.parse(s.startedAt) : now;
  const served = Math.max(0, Math.round((now - started - s.pausedSeconds * 1000) / 60_000));
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="下钟"
      description="服务做完了再下钟；下了以后钟房、技师业绩马上同步，要改请找钟房"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            还没做完
          </Button>
          <Button variant="primary" onClick={onConfirm} data-testid="rt-finish-confirm">
            确认下钟（{EXTEND_UNDO_SECONDS} 秒内可撤销）
          </Button>
        </>
      }
    >
      <dl className="grid grid-cols-[96px_1fr] gap-y-2 text-[14px]">
        <dt className="text-ink-3">技师</dt>
        <dd className="font-semibold">
          {s.techNo} 号 {s.techName}
        </dd>
        <dt className="text-ink-3">项目</dt>
        <dd>
          {s.itemName} · 共 {s.minutes} 分钟
        </dd>
        <dt className="text-ink-3">已上钟</dt>
        <dd className="num">{served} 分钟</dd>
      </dl>
    </Dialog>
  );
}

function ReasonPicker({ options, value, onChange }: { options: readonly string[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((r) => (
        <button
          key={r}
          type="button"
          onClick={() => onChange(r)}
          className={cn(
            'tap relative touch-manipulation rounded-full border px-3 py-1.5 text-[13px] transition-colors',
            value === r ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2',
          )}
        >
          {r}
        </button>
      ))}
    </div>
  );
}

function PauseDialog({ open, s, onClose, onConfirm }: { open: boolean; s: TerminalSession; onClose: () => void; onConfirm: (reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="暂停计时"
      description={`${s.techNo} 号 ${s.techName} · ${s.itemName}：暂停期间倒计时停住，暂停的时间不算钟数、不算提成；恢复后接着计时。钟房看得到每一次暂停`}
      footer={
        <DialogActions
          onCancel={onClose}
          cancelText="不暂停"
          loading={busy}
          disabled={reason.trim().length < 2}
          onClick={async () => {
            setBusy(true);
            await onConfirm(reason.trim());
            setBusy(false);
          }}
          data-testid="rt-pause-confirm"
        >
          暂停计时
        </DialogActions>
      }
    >
      <Field label="暂停原因" htmlFor="rt-pause-reason">
        <ReasonPicker options={PAUSE_REASONS} value={reason} onChange={setReason} />
        <Input id="rt-pause-reason" className="mt-2" value={reason} maxLength={40} onChange={(e) => setReason(e.target.value)} placeholder="也可以自己写" />
      </Field>
    </Dialog>
  );
}

function RequestDialog({
  open,
  s,
  onClose,
  onConfirm,
}: {
  open: boolean;
  s: TerminalSession;
  onClose: () => void;
  onConfirm: (kind: TerminalSubmitKind, reason: string, detail: string) => Promise<unknown>;
}) {
  const [kind, setKind] = useState<TerminalSubmitKind>('transfer');
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setKind('transfer');
      setReason('');
      setDetail('');
    }
  }, [open]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="提交给钟房"
      description={`${s.techNo} 号 ${s.techName} · ${s.itemName}：钟房确认后才生效，终端上看得到处理结果`}
      footer={
        <DialogActions
          onCancel={onClose}
          cancelText="不提交"
          loading={busy}
          disabled={reason.trim().length < 2}
          onClick={async () => {
            setBusy(true);
            await onConfirm(kind, reason.trim(), detail.trim());
            setBusy(false);
          }}
          data-testid="rt-request-confirm"
        >
          提交「{TERMINAL_REQUEST_LABELS[kind]}」
        </DialogActions>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="申请什么">
          {TERMINAL_SUBMIT_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => (setKind(k), setReason(''))}
              className={cn(
                'tap relative h-12 touch-manipulation rounded-md border text-[14px] font-semibold transition-colors',
                kind === k ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card',
              )}
              data-testid={`rt-kind-${k}`}
            >
              {TERMINAL_REQUEST_LABELS[k]}
            </button>
          ))}
        </div>
        <Field label="原因" htmlFor="rt-req-reason">
          <ReasonPicker options={TERMINAL_REQUEST_REASONS[kind]} value={reason} onChange={setReason} />
          <Input id="rt-req-reason" className="mt-2" value={reason} maxLength={60} onChange={(e) => setReason(e.target.value)} placeholder="也可以自己写" />
        </Field>
        <Field label="补充（选填）" htmlFor="rt-req-detail" hint="例如想换成哪位技师、哪个项目、哪间房">
          <Input id="rt-req-detail" value={detail} maxLength={60} onChange={(e) => setDetail(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function BillDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [bill, setBill] = useState<TerminalBill | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setBill(null);
    setError(null);
    api
      .get<TerminalBill>('/api/room-terminal/bill')
      .then((b) => live && setBill(b))
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [open]);
  return (
    <Dialog open={open} onClose={onClose} title="本房账单（只读）" description="这间房里客人的挂账；结账请到前台" width="max-w-[640px]">
      {error ? (
        <Notice tone="error">{error}</Notice>
      ) : !bill ? (
        <Spinner className="size-5" />
      ) : bill.lines.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有挂账。</p>
      ) : (
        <DataTable
          variant="plain"
          testId="rt-bill-table"
          caption="本房账单"
          rows={bill.lines}
          rowKey={(l) => l.id}
          tableClassName="w-full"
          columns={[
            { key: 'tag', header: '手牌', cell: (l) => <span className="num">{l.tagHint}</span> },
            { key: 'name', header: '项目', cell: (l) => l.name },
            { key: 'tech', header: '技师', cell: (l) => l.technician ?? '—' },
            { key: 'qty', header: '数量', numeric: true, cell: (l) => l.quantity },
            { key: 'amount', header: '金额', numeric: true, cell: (l) => formatYuan(l.amount) },
          ]}
          footer={
            <tr className="border-t border-line-strong font-semibold">
              <td colSpan={4} className="px-3 py-2">
                合计
              </td>
              <td className="num px-3 py-2 text-right">{formatYuan(bill.total)}</td>
            </tr>
          }
        />
      )}
    </Dialog>
  );
}
