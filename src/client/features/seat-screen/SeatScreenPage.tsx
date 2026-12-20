// 座位屏：对客技师照片墙与刷手牌下单（技师板块第 6 批，店主 2026-12-16，docs/TECH_1216.md 第 5 节；JF14–JF17、JF21、JF23–JF25）。
// 休息大厅床位旁的触屏，按 1920 × 1080 横屏做；对客页面固定浅色（lib/theme.ts 的 LIGHT_ONLY），以照片为主。
// 座位屏就是绑在床位上的包房终端：没绑、绑的是技师房的回包房终端页（那里选床位绑定）。
//   顶部：店名、床位号、「呼叫服务顾问」（与包房终端同一个呼叫，进康美养生页的呼叫提示）；
//   榜名与一句口径，右边分段「新人 / 人气 / 综合 / 全部技师」；下一行工种筛选与「只看空闲」；
//   照片墙：一行 5 张 3:4 大照片卡，名次、空闲 / 服务中、新人标；今天休息的灰显、不能下单（JF25）；
//   点照片：居中大卡，左边照片（多张可切）、右边资料 → 选项目 → 刷手牌 → 确认 → 完成（20 秒回照片墙）。整屏 60 秒没人碰回首页、清掉没完成的选择。
// 下单带操作编号：没收到结果的只能原样重提或按编号查回（seatOps.ts），列在照片墙上方。
// 后台预览（/seat-screen/preview，#733）：同一个页面、同一份照片墙，店员登录就能看；只读到选项目为止，不刷手牌、不下单、不呼叫。

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { BellRing, Check, ChevronLeft, ChevronRight, Clock3, Nfc, RefreshCw, Star, TriangleAlert, X } from 'lucide-react';
import { createWedgeRecognizer } from '@shared/devices';
import { normalizeCardUid } from '@shared/frontdesk-risk';
import { formatYuan } from '@shared/money';
import {
  SEAT_BOARD_LABELS,
  SEAT_BOARD_NOTES,
  SEAT_BOARDS,
  SEAT_DONE_RESET_SECONDS,
  SEAT_IDLE_RESET_SECONDS,
  SEAT_POLL_MS,
  seatBoardOf,
  seatOrderable,
  seatStatusText,
  type SeatBoard,
  type SeatBoardRow,
  type SeatItem,
  type SeatItemsView,
  type SeatOrderView,
  type SeatTagCheck,
  type SeatTech,
  type SeatView,
} from '@shared/seat-screen';
import { CALL_BUTTON_LABEL } from '@shared/room-terminal';
import { api, ApiError, errorMessage, isRejected } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { Button, Spinner } from '../../components/ui';
import { Dialog } from '../../components/Overlay';
import { callOp, terminalOps } from '../room-terminal/terminalOps';
import type { LocalOp } from '../../lib/localOps';
import { seatOpLabel, seatOps, seatOrderOp } from './seatOps';

type Step = 'detail' | 'items' | 'swipe' | 'confirm' | 'sending' | 'done';
const STEPS: { key: Step[]; label: string }[] = [
  { key: ['items'], label: '选项目' },
  { key: ['swipe'], label: '刷手牌' },
  { key: ['confirm', 'sending'], label: '确认' },
  { key: ['done'], label: '完成' },
];

interface Flow {
  tech: SeatTech;
  step: Step;
  photo: number;
  items: SeatItemsView | null;
  item: SeatItem | null;
  tag: { uid: string; hint: string } | null;
  /** 客人选的是「排这位的下一钟」 */
  queued: boolean;
  order: SeatOrderView | null;
  /** 这一步的提醒（服务端拒绝的原因、没读到卡……） */
  message: { tone: 'error' | 'warning'; text: string } | null;
  /**
   * 没收到结果的那一次下单（原编号与原请求）：只能原样重提或查回，不能退回去改、不能换编号再下（AGENTS.md「结果待确认」，
   * Codex 审查 ca779b1 的 P1）。服务端明确拒绝的才清掉
   */
  unsure: LocalOp | null;
}

export function SeatScreenPage({ preview = false }: { preview?: boolean }) {
  const navigate = useNavigate();
  const staffId = useSession().staff.id;
  const [view, setView] = useState<SeatView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [board, setBoard] = useState<SeatBoard>('popular');
  const [kind, setKind] = useState<string | null>(null);
  const [idleOnly, setIdleOnly] = useState(false);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [banner, setBanner] = useState<{ tone: 'ok' | 'error' | 'warning'; text: string } | null>(null);
  const [calling, setCalling] = useState(false);
  const ops = seatOps.useOps();
  const pending = preview ? [] : ops.filter((o) => o.staffId === staffId);

  const load = useCallback(
    async (isLive: () => boolean = () => true) => {
      try {
        const v = await api.get<SeatView>(preview ? '/api/seat-screen/preview' : '/api/room-terminal/seat');
        if (!isLive()) return;
        setView(v);
        setLoadError(null);
      } catch (e) {
        if (!isLive()) return;
        // 没绑床位、绑的是技师房：回包房终端页（那里选床位绑定）
        if (!preview && e instanceof ApiError && (e.code === 'TERMINAL_NOT_BOUND' || e.code === 'NOT_SEAT_SCREEN')) navigate('/room-terminal', { replace: true });
        else setLoadError(errorMessage(e));
      }
    },
    [navigate, preview],
  );
  useLivePoll(load, [load], { intervalMs: SEAT_POLL_MS });

  // 整屏没人碰回首页（清掉没完成的选择）；完成页 20 秒回照片墙。发送中不打断
  const touched = useRef(Date.now());
  useEffect(() => {
    const mark = () => (touched.current = Date.now());
    window.addEventListener('pointerdown', mark, true);
    window.addEventListener('keydown', mark, true);
    return () => {
      window.removeEventListener('pointerdown', mark, true);
      window.removeEventListener('keydown', mark, true);
    };
  }, []);
  const resetHome = useCallback(() => {
    setFlow(null);
    setBoard('popular');
    setKind(null);
    setIdleOnly(false);
    setBanner(null);
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (flow?.step === 'sending') return;
      const quiet = (Date.now() - touched.current) / 1000;
      const limit = flow?.step === 'done' ? SEAT_DONE_RESET_SECONDS : SEAT_IDLE_RESET_SECONDS;
      const dirty = flow !== null || board !== 'popular' || kind !== null || idleOnly || banner !== null;
      if (dirty && quiet >= limit) resetHome();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [flow, board, kind, idleOnly, banner, resetHome]);

  const callAdvisor = async () => {
    setCalling(true);
    try {
      await terminalOps.send(callOp('座位屏', staffId));
      setBanner({ tone: 'ok', text: '已呼叫服务顾问，请稍等，马上过来' });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CALL_OPEN') setBanner({ tone: 'ok', text: '已经呼叫过服务顾问，正在赶来，请稍等' });
      else setBanner({ tone: 'warning', text: isRejected(e) ? errorMessage(e) : '呼叫没收到回应，请再点一次，或举手示意店员' });
    } finally {
      setCalling(false);
    }
  };

  const list = useMemo(() => (view ? seatBoardOf(view, board, { kind, idleOnly }) : []), [view, board, kind, idleOnly]);
  const update = (patch: Partial<Flow>) => setFlow((f) => (f ? { ...f, ...patch } : f));

  const openTech = (tech: SeatTech) => setFlow({ tech, step: 'detail', photo: 0, items: null, item: null, tag: null, queued: tech.status !== 'idle', order: null, message: null, unsure: null });

  const toItems = async () => {
    if (!flow) return;
    update({ step: 'items', message: null });
    try {
      const items = await api.get<SeatItemsView>(preview ? `/api/seat-screen/preview/techs/${flow.tech.id}/items` : `/api/room-terminal/seat/techs/${flow.tech.id}/items`);
      update({ items });
    } catch (e) {
      update({ message: { tone: 'error', text: errorMessage(e) } });
    }
  };

  // 刷手牌：键盘式读卡器（JF17）打进来的一串，只在「刷手牌」这一步收
  const onCard = useCallback(
    async (raw: string) => {
      const uid = normalizeCardUid(raw);
      update({ message: null });
      try {
        const r = await api.post<SeatTagCheck>('/api/room-terminal/seat/tag', { cardUid: uid });
        update({ tag: { uid, hint: r.tagHint }, step: 'confirm' });
      } catch (e) {
        update({ message: { tone: 'error', text: isRejected(e) ? errorMessage(e) : '没读到手牌的信息，请再刷一次' } });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    if (flow?.step !== 'swipe') return;
    const wedge = createWedgeRecognizer();
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const code = wedge.feed(e.key, e.timeStamp);
      if (code) {
        e.preventDefault();
        e.stopPropagation();
        void onCard(code);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [flow?.step, onCard]);

  const submit = async () => {
    if (!flow?.item || !flow.tag) return;
    // 这台座位屏还有没确认的下单（别的客人的、或这一单上一次的）：不建新编号，只能原样重提那一次或查回（照片墙上方）
    const other = pending.find((o) => o.key !== flow.unsure?.key);
    if (other) {
      update({ message: { tone: 'warning', text: '这台座位屏上一单还没核对结果，暂时不能再下：请呼叫服务顾问在照片墙上方查回' } });
      return;
    }
    const op =
      flow.unsure ??
      ({
        ...seatOrderOp({ cardUid: flow.tag.uid, technicianId: flow.tech.id, itemId: flow.item.id, expectedTotal: flow.item.priceCents, queued: flow.queued }, staffId),
        createdAt: new Date().toISOString(),
      } satisfies LocalOp);
    update({ step: 'sending', message: null, unsure: null });
    try {
      const order = await seatOps.send<SeatOrderView>(op);
      update({ step: 'done', order });
      touched.current = Date.now();
      void load();
    } catch (e) {
      if (!isRejected(e)) {
        update({ step: 'confirm', unsure: op, message: { tone: 'warning', text: '这一单没收到结果，可能已经记上：可以点「原样重提」核对（不会多记），或呼叫服务顾问' } });
        return;
      }
      // 技师刚被派走：让客人看清楚，可以排这位的下一钟（JF15）
      if (e instanceof ApiError && e.code === 'SEAT_TECH_JUST_TAKEN') {
        update({ step: 'confirm', queued: true, message: { tone: 'warning', text: errorMessage(e) } });
        return;
      }
      update({ step: 'confirm', message: { tone: 'error', text: errorMessage(e) } });
    }
  };

  const recheck = async (key: string, resend: boolean) => {
    const op = pending.find((o) => o.key === key);
    if (!op) return;
    try {
      if (resend) await seatOps.send<SeatOrderView>(op);
      else {
        await api.get<SeatOrderView>(`/api/room-terminal/seat/orders/${key}`);
        seatOps.settle(key);
      }
      setBanner({ tone: 'ok', text: `已核对：${seatOpLabel(op) ?? '这一单'}已经记上` });
      void load();
    } catch (e) {
      if (!resend && e instanceof ApiError && e.status === 404) setBanner({ tone: 'warning', text: '没查到这一单：可能没记上，也可能还在路上。请原样重提，或呼叫服务顾问核对' });
      else setBanner({ tone: isRejected(e) ? 'error' : 'warning', text: isRejected(e) ? errorMessage(e) : '还是没收到结果，请呼叫服务顾问核对' });
    }
  };

  if (!view) {
    return (
      <div className="grid min-h-dvh place-items-center bg-paper-2 text-ink">
        {loadError ? (
          <div className="space-y-4 text-center">
            <p className="text-[20px] font-semibold">照片墙暂时打不开</p>
            <p className="text-[15px] text-ink-3">{loadError}</p>
            <Button size="lg" variant="secondary" icon={<RefreshCw className="size-5" />} onClick={() => void load()}>
              再试一次
            </Button>
          </div>
        ) : (
          <Spinner className="size-8" />
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col bg-paper-2 text-ink select-none" data-testid="seat-screen">
      <header className="flex items-center gap-4 px-10 pt-7 pb-3">
        <p className="text-[22px] font-semibold tracking-tight">柚子 · 技师</p>
        {preview ? (
          <span className="rounded-full bg-lake-soft px-4 py-1.5 text-[17px] font-semibold text-lake" data-testid="seat-preview">
            预览{view.bed.label ? ` · 项目按座位 ${view.bed.label}` : ''} · 不能下单
          </span>
        ) : (
          <span className="rounded-full bg-card px-4 py-1.5 text-[17px] font-semibold text-ink-2 shadow-[0_1px_2px_rgb(28_35_31/0.08)]" data-testid="seat-bed">
            座位 {view.bed.label}
          </span>
        )}
        <div className="ml-auto flex items-center gap-3">
          {loadError && <span className="text-[14px] text-ember-deep">网络不稳，显示的是刚才的状态</span>}
          {preview ? (
            <Button size="lg" variant="secondary" icon={<ChevronLeft className="size-5" />} onClick={() => navigate('/admin/screens')} data-testid="seat-preview-back">
              回后台
            </Button>
          ) : (
            <Button size="lg" variant="primary" icon={<BellRing className="size-5" />} loading={calling} onClick={() => void callAdvisor()} data-testid="seat-call">
              {CALL_BUTTON_LABEL}
            </Button>
          )}
        </div>
      </header>

      {pending.length > 0 && (
        <div className="mx-10 mb-2 rounded-2xl border border-ember/40 bg-ember-soft px-5 py-3" data-testid="seat-pending">
          <p className="flex items-center gap-2 text-[15px] font-semibold text-ember-deep">
            <TriangleAlert className="size-5" aria-hidden />有 {pending.length} 单没收到结果，可能已经记上，请店员核对
          </p>
          <ul className="mt-2 space-y-2">
            {pending.map((o) => (
              <li key={o.key} className="flex items-center gap-3 text-[15px]">
                <span className="flex-1 text-ink-2">{seatOpLabel(o)}</span>
                <Button size="md" variant="secondary" onClick={() => void recheck(o.key, false)}>
                  查回
                </Button>
                <Button size="md" variant="secondary" onClick={() => void recheck(o.key, true)}>
                  原样重提
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {banner && (
        <div
          role="status"
          className={cn(
            'mx-10 mb-2 flex items-center gap-3 rounded-2xl px-5 py-3 text-[16px] font-medium',
            banner.tone === 'ok' ? 'bg-moss-soft text-moss' : banner.tone === 'error' ? 'bg-clay-soft text-clay' : 'bg-ember-soft text-ember-deep',
          )}
        >
          <span className="flex-1">{banner.text}</span>
          <button type="button" className="tap relative rounded-full p-1" aria-label="关闭提示" onClick={() => setBanner(null)}>
            <X className="size-5" />
          </button>
        </div>
      )}

      <section className="flex items-end gap-6 px-10 pt-2">
        <div className="min-w-0 flex-1">
          <h1 className="text-[40px] leading-tight font-bold tracking-tight">{board === 'all' ? '全部技师' : `${SEAT_BOARD_LABELS[board]}榜`}</h1>
          <p className="mt-1 text-[17px] text-ink-3">
            {SEAT_BOARD_NOTES[board]}
            {board !== 'all' ? ` · 近 ${view.windowDays} 天` : ''}
          </p>
        </div>
        <BigSegmented value={board} onChange={setBoard} options={SEAT_BOARDS.map((b) => ({ value: b, label: SEAT_BOARD_LABELS[b] }))} label="榜单" />
      </section>
      <section className="flex flex-wrap items-center gap-3 px-10 pt-5 pb-4">
        <Chip active={kind === null} onClick={() => setKind(null)}>
          全部工种
        </Chip>
        {view.kinds.map((k) => (
          <Chip key={k} active={kind === k} onClick={() => setKind(k)}>
            {k}
          </Chip>
        ))}
        <label className="ml-auto flex cursor-pointer items-center gap-3 text-[17px] font-medium text-ink-2">
          只看空闲
          <Toggle on={idleOnly} onChange={setIdleOnly} label="只看空闲" />
        </label>
      </section>

      <main className="relative flex-1 overflow-y-auto px-10 pb-10">
        {list.length === 0 ? (
          <div className="grid h-[50vh] place-items-center text-[20px] text-ink-3">{idleOnly ? '这会儿没有空闲的技师，可以关掉「只看空闲」排下一钟' : '这里暂时没有技师'}</div>
        ) : (
          <ul className="grid grid-cols-2 gap-6 md:grid-cols-3 lg:grid-cols-5" data-testid="seat-wall">
            {list.map((row) => (
              <li key={row.tech.id}>
                <TechCard row={row} board={board} display={view.display} onOpen={() => openTech(row.tech)} />
              </li>
            ))}
          </ul>
        )}
      </main>

      {flow && (
        <Dialog
          open
          onClose={() => (flow.step === 'sending' ? undefined : setFlow(null))}
          dismissible={flow.step !== 'sending'}
          width="max-w-[1240px]"
          title={
            <span className="flex items-center gap-4">
              <span className="text-[24px]">{flow.tech.name}</span>
              {flow.step !== 'detail' && <Progress step={flow.step} />}
            </span>
          }
        >
          <div className="grid grid-cols-1 gap-8 md:grid-cols-[minmax(0,420px)_minmax(0,1fr)]" data-testid="seat-detail">
            <PhotoPane tech={flow.tech} index={flow.photo} onIndex={(photo) => update({ photo })} />
            <div className="flex min-h-[520px] flex-col">
              <FlowBody
                flow={flow}
                onItems={() => void toItems()}
                onPickItem={(item) =>
                  preview ? update({ item, message: { tone: 'warning', text: `预览到这里为止：客人选了「${item.name}」以后刷手牌、确认就下单了` } }) : update({ item, step: 'swipe', message: null })
                }
                onBack={(step) => update({ step, message: null })}
                onSubmit={() => void submit()}
                onDone={resetHome}
                onCall={preview ? undefined : () => void callAdvisor()}
                calling={calling}
              />
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function TechCard({ row, board, display, onOpen }: { row: SeatBoardRow; board: SeatBoard; display: SeatView['display']; onOpen: () => void }) {
  const { tech, rank, pinned, value } = row;
  const off = tech.status === 'off';
  // 右边那一项（JF13）：新人榜入职天数，人气榜人气值，综合榜开了「写钟数」写出单量；其余写星级
  const metric = value === null ? null : board === 'newcomer' ? `入职 ${value} 天` : board === 'popular' ? `人气 ${value}` : board === 'overall' && display.overallClocks ? `出单 ${value}` : null;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="tap relative group block w-full overflow-hidden rounded-[22px] bg-card text-left shadow-[0_1px_3px_rgb(28_35_31/0.08)] transition-shadow hover:shadow-[0_6px_20px_rgb(28_35_31/0.12)]"
      data-testid={`seat-card-${tech.techNo}`}
      aria-label={`${tech.name}，${seatStatusText(tech)}`}
    >
      <div className="relative aspect-[3/4] overflow-hidden bg-paper-3">
        <img src={tech.photos[0]} alt="" loading="lazy" className={cn('size-full object-cover', off && 'opacity-55 grayscale')} />
        {pinned && <span className="absolute top-3 left-3 rounded-full bg-ink px-3 py-1.5 text-[14px] font-bold text-paper">店长推荐</span>}
        {rank !== null && (
          <span
            className={cn(
              'absolute top-3 left-3 grid size-10 place-items-center rounded-full text-[17px] font-bold',
              rank <= 3 ? 'bg-ink text-paper' : 'bg-card/90 text-ink shadow-[0_1px_2px_rgb(28_35_31/0.15)]',
            )}
          >
            {rank}
          </span>
        )}
        {display.status && (
          <span className="absolute top-3 right-3 flex items-center gap-1.5 rounded-full bg-card/92 px-3 py-1 text-[14px] font-semibold text-ink shadow-[0_1px_2px_rgb(28_35_31/0.12)]">
            <span className={cn('size-2.5 rounded-full', tech.status === 'idle' ? 'bg-moss' : tech.status === 'busy' ? 'bg-ember' : 'bg-ink-4')} aria-hidden />
            {seatStatusText(tech)}
          </span>
        )}
        {tech.isNew && !off && <span className="absolute bottom-3 left-3 rounded-full bg-yuzu px-3 py-1 text-[13px] font-bold text-on-bright">新人</span>}
      </div>
      <div className="flex items-end gap-2 px-4 pt-3 pb-4">
        <div className="min-w-0 flex-1">
          <p className={cn('truncate text-[22px] font-semibold', off && 'text-ink-3')}>{tech.name}</p>
          <p className="truncate text-[14px] text-ink-3">
            No.{tech.techNo}
            {tech.kind ? ` · ${tech.kind}` : ''} · {tech.gradeLabel}
          </p>
        </div>
        {metric ? <span className="shrink-0 text-[15px] font-semibold text-ink-2">{metric}</span> : <Stars value={tech.star} />}
      </div>
    </button>
  );
}

function FlowBody({
  flow,
  onItems,
  onPickItem,
  onBack,
  onSubmit,
  onDone,
  onCall,
  calling,
}: {
  flow: Flow;
  onItems: () => void;
  onPickItem: (item: SeatItem) => void;
  onBack: (step: Step) => void;
  onSubmit: () => void;
  onDone: () => void;
  /** 预览里没有（不呼叫服务顾问） */
  onCall?: () => void;
  calling: boolean;
}) {
  const t = flow.tech;
  const message = flow.message && (
    <div className={cn('mt-4 rounded-2xl px-4 py-3 text-[16px] leading-relaxed', flow.message.tone === 'error' ? 'bg-clay-soft text-clay' : 'bg-ember-soft text-ember-deep')} role="alert">
      <p>{flow.message.text}</p>
      {onCall && (
        <Button className="mt-2" variant="secondary" size="md" icon={<BellRing className="size-4" />} loading={calling} onClick={onCall}>
          {CALL_BUTTON_LABEL}
        </Button>
      )}
    </div>
  );

  if (flow.step === 'detail') {
    return (
      <>
        <p className="text-[16px] text-ink-3">
          No.{t.techNo}
          {t.kind ? ` · ${t.kind}` : ''} · {t.gradeLabel}
        </p>
        <div className="mt-3 flex items-center gap-4">
          <Stars value={t.star} large />
          <span className="flex items-center gap-2 text-[17px] font-semibold">
            <span className={cn('size-3 rounded-full', t.status === 'idle' ? 'bg-moss' : t.status === 'busy' ? 'bg-ember' : 'bg-ink-4')} aria-hidden />
            {seatStatusText(t)}
          </span>
        </div>
        {t.intro && <p className="mt-6 text-[19px] leading-relaxed text-ink-2">{t.intro}</p>}
        {t.specialties.length > 0 && (
          <div className="mt-5 flex flex-wrap gap-2">
            {t.specialties.map((s) => (
              <span key={s} className="rounded-full bg-paper-2 px-4 py-1.5 text-[15px] text-ink-2">
                {s}
              </span>
            ))}
          </div>
        )}
        <dl className="mt-8 grid grid-cols-3 gap-4">
          <Fact label="人气" value={t.popularity === null ? '—' : String(t.popularity)} />
          <Fact label="星级" value={t.star ? `${t.star} 星` : '—'} />
          <Fact label="在本店" value={t.hiredDays === null ? '—' : t.yearsInStore ? `${t.yearsInStore} 年` : `${t.hiredDays} 天`} />
        </dl>
        <div className="mt-auto pt-8">
          {seatOrderable(t) ? (
            <Button size="lg" variant="primary" className="h-16 w-full rounded-2xl text-[20px]" onClick={onItems} data-testid="seat-choose">
              {t.status === 'idle' ? '选这位做项目' : '排这位的下一钟'}
            </Button>
          ) : (
            <p className="rounded-2xl bg-paper-2 px-5 py-4 text-center text-[18px] text-ink-3">今天休息，不能下单</p>
          )}
          {t.status !== 'idle' && seatOrderable(t) && <p className="mt-3 text-center text-[15px] text-ink-3">这位技师手上的钟做完就来；不用付订金</p>}
        </div>
      </>
    );
  }

  if (flow.step === 'items') {
    return (
      <>
        <StepTitle onBack={() => onBack('detail')}>选一个项目</StepTitle>
        <p className="text-[15px] text-ink-3">价钱是价目表上的价，会员折扣、券在离店结账时算</p>
        {!flow.items && !flow.message && <Spinner className="mx-auto mt-10 size-7" />}
        {flow.items && (
          <ul className="mt-5 grid max-h-[440px] grid-cols-1 gap-3 overflow-y-auto pr-1" data-testid="seat-items">
            {flow.items.items.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  onClick={() => onPickItem(i)}
                  className="tap relative flex w-full items-center gap-4 rounded-2xl border border-line bg-card px-5 py-4 text-left hover:border-line-strong"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[20px] font-semibold">{i.name}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[15px] text-ink-3">
                      <Clock3 className="size-4" aria-hidden />
                      {i.durationMinutes ? `${i.durationMinutes} 分钟` : '时长到店核对'}
                      {i.tierLabel ? ` · ${i.tierLabel}` : ''}
                    </span>
                  </span>
                  <span className="text-[22px] font-bold tabular-nums">{formatYuan(i.priceCents)}</span>
                  <ChevronRight className="size-5 text-ink-4" aria-hidden />
                </button>
              </li>
            ))}
            {flow.items.items.length === 0 && <li className="rounded-2xl bg-paper-2 px-5 py-6 text-center text-[17px] text-ink-3">这位技师在座位上能做的项目暂时没有，请呼叫服务顾问安排</li>}
          </ul>
        )}
        {flow.items && flow.items.roomOnly > 0 && <p className="mt-3 text-[15px] text-ink-3">其他项目要进房间做，请呼叫服务顾问</p>}
        {message}
      </>
    );
  }

  if (flow.step === 'swipe') {
    return (
      <>
        <StepTitle onBack={() => onBack('items')}>刷手牌</StepTitle>
        <div className="flex flex-1 flex-col items-center justify-center gap-5 py-6 text-center" data-testid="seat-swipe">
          <span className="grid size-36 place-items-center rounded-full bg-paper-2">
            <Nfc className="size-16 text-pine" aria-hidden />
          </span>
          <p className="text-[26px] font-semibold">把手牌贴近屏幕下方的感应区</p>
          <p className="text-[17px] text-ink-3">
            {flow.item?.name} · {formatYuan(flow.item?.priceCents ?? 0)}，记在这张手牌上，离店时一起结
          </p>
        </div>
        {message}
      </>
    );
  }

  if (flow.step === 'confirm' || flow.step === 'sending') {
    const sending = flow.step === 'sending';
    // 没收到结果的那一次：不能退回去改手牌、项目，只能原样重提（或呼叫服务顾问查回）
    const locked = sending || flow.unsure !== null;
    return (
      <>
        <StepTitle onBack={locked ? undefined : () => onBack('swipe')}>确认一下</StepTitle>
        <dl className="mt-2 divide-y divide-line rounded-2xl border border-line bg-card" data-testid="seat-confirm">
          <Row label="手牌">{flow.tag?.hint}</Row>
          <Row label="技师">
            {t.name}（No.{t.techNo}）
          </Row>
          <Row label="项目">{flow.item?.name}</Row>
          <Row label="到座位">{flow.queued ? '手上这钟做完就来' : '马上安排，到座位后开始'}</Row>
          <Row label="费用">
            <span className="text-[24px] font-bold tabular-nums">{formatYuan(flow.item?.priceCents ?? 0)}</span>
            <span className="ml-2 text-[14px] text-ink-3">记在手牌上，离店一起结</span>
          </Row>
        </dl>
        {message}
        <div className="mt-auto grid grid-cols-[1fr_2fr] gap-3 pt-6">
          <Button size="lg" variant="secondary" className="h-16 rounded-2xl text-[18px]" disabled={locked} onClick={() => onBack('swipe')}>
            不是我的手牌
          </Button>
          <Button size="lg" variant="primary" className="h-16 rounded-2xl text-[20px]" loading={sending} onClick={onSubmit} data-testid="seat-submit">
            {flow.unsure ? '原样重提' : '确认下单'}
          </Button>
        </div>
      </>
    );
  }

  // 完成
  const o = flow.order!;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center" data-testid="seat-done">
      <span className="grid size-24 place-items-center rounded-full bg-moss-soft">
        <Check className="size-12 text-moss" aria-hidden />
      </span>
      <p className="text-[30px] font-bold">下好了</p>
      <p className="text-[19px] leading-relaxed text-ink-2">
        {o.techName}（No.{o.techNo}）{o.queued ? '手上这钟做完就来' : '马上过来'}，到座位 {o.bedLabel} 为您做「{o.itemName}」
      </p>
      <p className="text-[16px] text-ink-3">
        {formatYuan(o.amountCents)} 记在手牌 {o.tagHint} 上，离店一起结；要改请呼叫服务顾问
      </p>
      <Button size="lg" variant="secondary" className="mt-4 h-14 rounded-2xl px-10 text-[18px]" onClick={onDone}>
        回照片墙
      </Button>
    </div>
  );
}

function PhotoPane({ tech, index, onIndex }: { tech: SeatTech; index: number; onIndex: (i: number) => void }) {
  const n = tech.photos.length;
  const i = Math.min(index, n - 1);
  return (
    <div>
      <div className="relative aspect-[3/4] overflow-hidden rounded-[22px] bg-paper-3">
        <img src={tech.photos[i]} alt={`${tech.name}的照片`} className={cn('size-full object-cover', tech.status === 'off' && 'opacity-60 grayscale')} />
        {n > 1 && (
          <>
            <PhotoArrow side="left" onClick={() => onIndex((i - 1 + n) % n)} />
            <PhotoArrow side="right" onClick={() => onIndex((i + 1) % n)} />
          </>
        )}
      </div>
      {n > 1 && (
        <div className="mt-3 flex justify-center gap-2">
          {tech.photos.map((p, k) => (
            <button key={p} type="button" aria-label={`第 ${k + 1} 张`} onClick={() => onIndex(k)} className={cn('tap relative h-2.5 rounded-full', k === i ? 'w-6 bg-ink' : 'w-2.5 bg-ink-4')} />
          ))}
        </div>
      )}
    </div>
  );
}

function PhotoArrow({ side, onClick }: { side: 'left' | 'right'; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={side === 'left' ? '上一张' : '下一张'}
      onClick={onClick}
      className={cn('tap absolute top-1/2 grid size-12 -translate-y-1/2 place-items-center rounded-full bg-card/85 shadow', side === 'left' ? 'left-3' : 'right-3')}
    >
      {side === 'left' ? <ChevronLeft className="size-6" /> : <ChevronRight className="size-6" />}
    </button>
  );
}

function Progress({ step }: { step: Step }) {
  const at = STEPS.findIndex((s) => s.key.includes(step));
  return (
    <ol className="flex items-center gap-2 text-[14px] font-medium" aria-label="下单进度">
      {STEPS.map((s, k) => (
        <li key={s.label} className={cn('flex items-center gap-1.5', k <= at ? 'text-ink' : 'text-ink-4')} aria-current={k === at ? 'step' : undefined}>
          <span className={cn('grid size-6 place-items-center rounded-full text-[12px]', k < at ? 'bg-moss text-paper' : k === at ? 'bg-ink text-paper' : 'bg-paper-3 text-ink-3')}>
            {k < at ? <Check className="size-3.5" /> : k + 1}
          </span>
          {s.label}
        </li>
      ))}
    </ol>
  );
}

function StepTitle({ children, onBack }: { children: ReactNode; onBack?: () => void }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      {onBack && (
        <button type="button" onClick={onBack} className="tap relative -ml-2 grid size-11 place-items-center rounded-full hover:bg-paper-2" aria-label="上一步">
          <ChevronLeft className="size-6" />
        </button>
      )}
      <h2 className="text-[26px] font-bold">{children}</h2>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-5 py-4">
      <dt className="w-24 shrink-0 text-[16px] text-ink-3">{label}</dt>
      <dd className="min-w-0 flex-1 text-[19px] font-semibold">{children}</dd>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-paper-2 px-4 py-3">
      <dt className="text-[14px] text-ink-3">{label}</dt>
      <dd className="mt-1 text-[22px] font-bold">{value}</dd>
    </div>
  );
}

function Stars({ value, large }: { value: number | null; large?: boolean }) {
  if (!value) return null;
  return (
    <span className="flex shrink-0 items-center gap-0.5" aria-label={`${value} 星`}>
      {Array.from({ length: 5 }, (_, k) => (
        <Star key={k} className={cn(large ? 'size-5' : 'size-4', k < value ? 'fill-yuzu text-yuzu' : 'text-line-strong')} aria-hidden />
      ))}
    </span>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn('tap relative h-12 rounded-full px-6 text-[17px] font-medium transition-colors', active ? 'bg-ink text-paper' : 'bg-card text-ink-2 shadow-[0_1px_2px_rgb(28_35_31/0.08)]')}
    >
      {children}
    </button>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cn('tap relative h-9 w-16 rounded-full transition-colors', on ? 'bg-moss' : 'bg-ink-4/50')}
    >
      <span className={cn('absolute top-1 left-1 size-7 rounded-full bg-card shadow transition-transform', on && 'translate-x-7')} />
    </button>
  );
}

function BigSegmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-2xl bg-paper-3 p-1.5" data-testid="seat-boards">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'tap relative h-12 min-w-24 rounded-xl px-6 text-[17px] font-semibold transition-colors',
            o.value === value ? 'bg-card text-ink shadow-[0_1px_3px_rgb(28_35_31/0.12)]' : 'text-ink-3',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
