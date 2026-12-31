// 一张预约的改动（确认、改时间、到店、取消、记爽约）与选时段（v0.7.28 ③，docs/SCHEDULE_FINISH.md 第 4 节）。
// 前台「预约」（派对房、客房）与技师预约页共用：店主 2026-12-14（TB5）技师预约从前台撤掉，改时间、记爽约跟着挪到技师预约页
// （docs/TECH_1213.md 第 10 节）。写操作与前台一样有「结果待确认」：断网后查回、原样重提或确认作废。

import { useMemo, useState } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BOOKING_KIND_LABELS, BOOKING_STATUS_LABELS, type BookingBoard, type BookingDetail, type BookingKind, type BookingSlot } from '@shared/bookings';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { api } from '../../lib/api';
import { useReasons, useSession } from '../../lib/session';
import { ReasonChips } from '../../components/ReasonChips';
import { serverNowMs } from '../../lib/serverClock';
import { cn, formatTime } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useRecordHold } from '../../components/RecordHold';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice, Options, Select, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';

/** 一天的预约看板（前台「预约」与技师预约页的一报多、改时间、记爽约共用这一份缓存） */
export const bookingBoardKey = (date: string) => ['bookings', date] as const;

export type BookingAction = 'confirm' | 'reschedule' | 'arrive' | 'cancel' | 'no_show';

/** 选时段：技师、派对房按时段格子；客房选预计到店（营业时段内每半小时） */
/**
 * 三种状态分开（需求 3）：正在取（骨架）、没取回来（写明加载失败 + 重试，原来会一直停在骨架上）、这一天真的没有能约的时段（一句话）。
 * 重试只重发时段这一个请求，弹窗里已经填的都不动。
 */
export function SlotPicker({
  kind,
  query,
  value,
  onChange,
  current = null,
}: {
  kind: BookingKind;
  query: UseQueryResult<BookingSlot[]>;
  value: string | null;
  onChange: (iso: string) => void;
  /** 改时间（前台体验 05）：这张预约现在的开始时刻——标出来、不能再选它（选了等于没改） */
  current?: string | null;
}) {
  const slots = query.data;
  if (!slots) {
    if (query.isError)
      return (
        <LoadFailed title="时段加载失败，请检查网络" onRetry={() => void query.refetch()} retrying={query.isFetching} testId="booking-slots-error">
          能约的时段没有取回来，不是没有时段。已经填的内容都还在，点「重试」再取一次。
        </LoadFailed>
      );
    // 还没选好项目 / 房间 / 房型时不会去取
    if (query.fetchStatus === 'idle')
      return (
        <p className="text-[13px] text-ink-3" data-testid="booking-slots-idle">
          {kind === 'technician' ? '先选项目，再选时段' : kind === 'space' ? '先选房间，再选时段' : '先选房型，再选预计到店时间'}
        </p>
      );
    return (
      <div data-testid="booking-slots-loading">
        <Skeleton className="h-16" />
      </div>
    );
  }
  if (kind === 'room') {
    const s = slots[0];
    if (!s)
      return (
        <p className="text-[13px] text-ink-3" data-testid="booking-slots-empty">
          这一天不能约
        </p>
      );
    // 预计到店：能约的时段内每半小时，已经过了的不列
    const options: string[] = [];
    for (let t = Date.parse(s.startsAt); t < Date.parse(s.endsAt); t += 30 * 60_000) if (t >= serverNowMs() - 5 * 60_000) options.push(new Date(t).toISOString());
    return (
      <div className="space-y-1">
        <p className="text-[13px]">
          这个房型当天还剩 <span className="num font-bold">{s.free}</span> 间
        </p>
        <Select value={value ?? ''} onChange={(e) => onChange(e.target.value)} disabled={s.free < 1} aria-label="预计到店" data-testid="booking-arrival-time">
          <option value="">选预计到店时间</option>
          <Options of={options} label={(o) => formatTime(o)} />
        </Select>
      </div>
    );
  }
  if (slots.length === 0)
    return (
      <p className="text-[13px] text-ink-3" data-testid="booking-slots-empty">
        这一天没有能约的时段了
      </p>
    );
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="booking-slots">
      {slots.map((s) => (
        <button
          key={s.startsAt}
          type="button"
          disabled={s.free < 1 || s.startsAt === current}
          onClick={() => onChange(s.startsAt)}
          title={s.startsAt === current ? '现在就是这个时段' : undefined}
          className={cn(
            'num rounded-md border px-2.5 py-1 text-[13px] disabled:cursor-not-allowed',
            s.startsAt === current ? 'border-dashed border-pine text-pine' : 'disabled:opacity-35',
            value === s.startsAt ? 'border-pine bg-pine text-white' : s.startsAt !== current && 'border-line bg-card hover:border-pine',
          )}
          data-current={s.startsAt === current || undefined}
          data-testid={`booking-slot-${formatTime(s.startsAt)}`}
        >
          {formatTime(s.startsAt)}
          {s.startsAt === current && ' 现在'}
        </button>
      ))}
    </div>
  );
}

export function useSlots(q: {
  kind: BookingKind;
  date: string;
  itemId?: number | null;
  technicianId?: number | null;
  spaceId?: number | null;
  roomTypeId?: number | null;
  durationMinutes?: number | null;
  /** 改时间：这张预约自己占的时段不算冲突（前台体验 05） */
  excludeBookingId?: number | null;
}) {
  const ready = q.kind === 'technician' ? !!q.itemId : q.kind === 'space' ? !!q.spaceId : !!q.roomTypeId;
  const params = new URLSearchParams({ kind: q.kind, date: q.date });
  if (q.itemId) params.set('itemId', String(q.itemId));
  if (q.technicianId) params.set('technicianId', String(q.technicianId));
  if (q.spaceId) params.set('spaceId', String(q.spaceId));
  if (q.roomTypeId) params.set('roomTypeId', String(q.roomTypeId));
  if (q.durationMinutes) params.set('durationMinutes', String(q.durationMinutes));
  if (q.excludeBookingId) params.set('excludeBookingId', String(q.excludeBookingId));
  return useQuery({ queryKey: ['bookings', 'slots', params.toString()], queryFn: () => api.get<BookingSlot[]>(`/api/bookings/slots?${params}`), enabled: ready });
}

const ACTION_TITLES: Record<BookingAction, string> = { confirm: '确认预约', reschedule: '改时间', arrive: '到店', cancel: '取消预约', no_show: '记爽约' };

export function BookingActionDialog({ board, booking: b, action, onClose }: { board: BookingBoard; booking: BookingDetail; action: BookingAction; onClose: () => void }) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  // 8.0.8（A04）：这位会员此刻在店的，手牌自动带出（可改）
  const [tag, setTag] = useState(action === 'arrive' ? (b.memberOpenTag ?? '') : '');
  const [reason, setReason] = useState('');
  const cancelReasons = useReasons('bookingCancelReasons');
  const [date, setDate] = useState(b.businessDate);
  const [startsAt, setStartsAt] = useState<string | null>(null);
  const [technicianId, setTechnicianId] = useState<number | null>(b.technicianId);
  const duration = Math.round((Date.parse(b.endsAt) - Date.parse(b.startsAt)) / 60_000);
  const slots = useSlots(
    action === 'reschedule'
      ? { kind: b.kind, date, itemId: b.itemId, technicianId, spaceId: b.spaceId, roomTypeId: b.roomTypeId, durationMinutes: b.kind === 'space' ? duration : null, excludeBookingId: b.id }
      : { kind: b.kind, date },
  );
  const op = useFrontdeskOp<BookingDetail>({
    type: 'booking_change',
    visitId: null,
    bookingId: b.id,
    staffName: session.staff.displayName,
    pick: (f) => (f.type === 'booking_change' ? f.booking : null),
  });
  // 先占住（防并发 BK29）：别处正在处理同一张预约的当场问，不等提交才说「刚被改过」
  const held = useRecordHold({ kind: 'booking', act: 'handle', id: b.id, name: `预约 ${b.bookingNo}`, why: '两边一起改，后提交的会被退回。', locked: op.busy || op.locked, onDrop: onClose });
  const tagCode = normalizeTagCode(tag);
  const ok = action === 'arrive' ? TAG_CODE_PATTERN.test(tagCode) : action === 'cancel' ? reason.trim().length >= 2 : action === 'reschedule' ? !!startsAt : true;
  const finish = (r: BookingDetail) => {
    void qc.invalidateQueries({ queryKey: ['bookings'] });
    // 技师预约页（12.14 起改时间、记爽约在那里）的列表也刷新
    void qc.invalidateQueries({ queryKey: ['tech-bookings'] });
    toast({ tone: 'success', title: `${b.bookingNo} ${BOOKING_STATUS_LABELS[r.status]}`, body: r.arrivalRef ? `已开使用单 ${r.arrivalRef}` : undefined });
    onClose();
    // 8.0.8（A04）：到店后一步到位——技师预约直接打开派钟、客房预约到客房页挑这个房型的空房（带着手牌、项目、技师、房型）
    if (action === 'arrive' && r.status === 'arrived' && !r.service) {
      if (r.kind === 'technician') navigate(`/crm/clockroom?booking=${r.id}`);
      if (r.kind === 'room') navigate(`/crm/room-center?booking=${r.id}`);
    }
  };
  const submit = async () => {
    if (!ok) return;
    const body =
      action === 'confirm'
        ? { action, expectedVersion: b.version }
        : action === 'reschedule'
          ? { action, expectedVersion: b.version, startsAt, ...(b.kind === 'technician' ? { technicianId } : {}), ...(b.kind === 'space' ? { durationMinutes: duration } : {}) }
          : action === 'arrive'
            ? { action, tagCode }
            : action === 'cancel'
              ? { action, reason: reason.trim() }
              : { action };
    const r = await op.submit((key) => ({
      url: `/api/bookings/${b.id}/change`,
      body: { clientKey: key, ...body },
      tagCodes: [b.bookingNo],
      summary: `${ACTION_TITLES[action]} ${b.bookingNo}`,
      amount: null,
      // 技师预约的改时间、记爽约 12.14 起在技师预约页（TB5）：「去处理」回那里
      ...(b.kind === 'technician' ? { bookingPage: 'tech' as const } : {}),
    }));
    if (r) finish(r);
  };
  const hint = useMemo(() => {
    if (action !== 'arrive') return null;
    if (b.kind === 'space') return `到店即在 ${b.spaceCode} 开使用单（开单即占用），使用人是这张手牌。`;
    if (b.kind === 'technician') return '到店后直接打开钟房派钟，手牌、项目、技师都带好（约了技师按点钟，没约按轮钟）。';
    return '到店后打开客房页，标出这个房型的空房，点一间就入住（手牌、人数带好）。';
  }, [action, b]);
  return (
    <>
      {held}
      <Dialog
        open
        onClose={op.busy ? () => {} : onClose}
        title={`${ACTION_TITLES[action]} · ${b.bookingNo}`}
        description={`${formatTime(b.startsAt)} · ${BOOKING_KIND_LABELS[b.kind]} · ${b.memberName ?? b.guestName ?? ''}`}
        footer={
          <>
            <Button variant="ghost" onClick={onClose} disabled={op.busy}>
              关闭
            </Button>
            <Button
              variant={action === 'cancel' || action === 'no_show' ? 'danger' : 'primary'}
              size="lg"
              disabled={!ok || op.locked}
              loading={op.busy}
              onClick={submit}
              data-testid="booking-action-submit"
            >
              {ACTION_TITLES[action]}
            </Button>
          </>
        }
      >
        <PendingPanel op={op} onResolved={finish} />
        <div className="space-y-3" data-testid="booking-action">
          {action === 'arrive' && (
            <>
              <Field label="客人的手牌号（先在前台接待开手牌）" htmlFor="booking-tag">
                <Input id="booking-tag" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="例如 A023" data-autofocus data-testid="booking-arrive-tag" />
              </Field>
              {hint && <p className="text-[13px] text-ink-2">{hint}</p>}
            </>
          )}
          {action === 'cancel' && (
            <Field label="取消原因" htmlFor="booking-cancel-reason">
              <ReasonChips reasons={cancelReasons} value={reason} onPick={setReason} />
              <Input id="booking-cancel-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="例如 客人改天" data-testid="booking-cancel-reason" />
            </Field>
          )}
          {action === 'no_show' && (
            <Notice tone="warning">
              记爽约后这张预约不再占时段
              {board.rules.noShowBanDays > 0 && `；会员 ${board.rules.noShowWindowDays} 天内爽约 ${board.rules.noShowLimit} 次，之后 ${board.rules.noShowBanDays} 天不能在小程序预约`}。
            </Notice>
          )}
          {action === 'confirm' && <p className="text-[13.5px]">确认后顾客在小程序看到「已预约」。</p>}
          {action === 'reschedule' && (
            <>
              <Field label="日期" htmlFor="booking-date">
                <Input
                  id="booking-date"
                  type="date"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setStartsAt(null);
                  }}
                />
              </Field>
              {b.kind === 'technician' && (
                <Field label="技师" htmlFor="booking-retech">
                  <Select
                    id="booking-retech"
                    value={technicianId ?? ''}
                    onChange={(e) => {
                      setTechnicianId(Number(e.target.value) || null);
                      setStartsAt(null);
                    }}
                  >
                    <option value="">不指定</option>
                    <Options of={board.technicians} label={(t) => `${t.techNo} 号 ${t.name} · ${t.gender === 'female' ? '女' : '男'}`} />
                  </Select>
                </Field>
              )}
              {/* 前台体验 05：这张预约自己占的时段不算冲突，晚半小时可以直接改；别人占着的照旧不能选 */}
              {b.kind !== 'room' && (
                <p className="text-[12.5px] text-ink-3" data-testid="booking-reschedule-now">
                  现在是 {b.businessDate.slice(5)} {formatTime(b.startsAt)}–{formatTime(b.endsAt)}；它自己占的时段可以直接改过去，别的预约占着的不能选
                </p>
              )}
              <SlotPicker kind={b.kind} query={slots} value={startsAt} onChange={setStartsAt} current={b.kind !== 'technician' || technicianId === b.technicianId ? b.startsAt : null} />
            </>
          )}
          {op.state.phase === 'error' && <Notice tone="error">{op.state.message}</Notice>}
        </div>
      </Dialog>
    </>
  );
}
