// 预约（v0.7.28 ③，docs/SCHEDULE_FINISH.md 第 4 节）：前台预约看板——一天的预约按派对房等、客房分组，
// 新建（前台、电话）、确认（小程序的）、改时间、到店（派对房直接开使用单；客房的去客房开房）、取消、记爽约。
// 店主 2026-12-14（《技师预约功能需求》，TB5，docs/TECH_1213.md 第 10 节）：技师预约从这一页撤掉，只在技师组的「技师预约」
// （/crm/tech-bookings）录入与处理；一报多、改时间、记爽约、去派钟跟着挪过去。这一页的入口只要「预约」权限。
// 写操作与前台一样有「结果待确认」：断网后查回、原样重提或确认作废。

import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Plus } from 'lucide-react';
import {
  BOOKING_KIND_LABELS,
  BOOKING_SOURCE_LABELS,
  BOOKING_STATUS_LABELS,
  bookingKindsOf,
  DEFAULT_BOOKING_RULES,
  MAX_BOOKING_GUESTS,
  MAX_BOOKING_NOTE,
  type BookingBoard,
  type BookingDetail,
  type BookingKind,
  type BookingStatus,
} from '@shared/bookings';
import { describeDate, shiftDate } from '@shared/labels';
import type { MemberSummary } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DateNav } from '../../components/DateNav';
import { EmptyState } from '../../components/EmptyState';
import { Dialog } from '../../components/Overlay';
import { HeldMark, useHeldTexts } from '../../components/RecordHold';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, Input, Notice, Options, Segmented, Select, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { OtaOrdersPanel } from '../ota/OtaPanels';
import { BookingActionDialog, bookingBoardKey, SlotPicker, useSlots, type BookingAction } from './BookingActionDialog';

/** 这一页列的预约种类：派对房、客房（技师预约 12.14 起只在技师预约页，TB5） */
const deskKindsOf = (can: Parameters<typeof bookingKindsOf>[0]): BookingKind[] => bookingKindsOf(can).filter((k) => k !== 'technician');
const STATUS_TONE: Record<BookingStatus, 'lake' | 'pine' | 'ember' | 'clay' | 'ink'> = {
  pending: 'ember',
  confirmed: 'lake',
  arrived: 'pine',
  cancelled: 'ink',
  no_show: 'clay',
};

export function BookingsPage() {
  const can = useCan();
  const session = useSession();
  // 8.2.3：派对房、客房要「预约」；只列这个人能做的那几种（技师预约 12.14 起不在这一页，TB5）
  const kinds = deskKindsOf(can);
  const [params, setParams] = useSearchParams();
  const date = params.get('d') ?? session.today;
  const focus = Number(params.get('b')) || null;
  const board = useQuery({ queryKey: bookingBoardKey(date), queryFn: () => api.get<BookingBoard>(`/api/bookings?date=${date}`), refetchInterval: 30_000 });
  const [creating, setCreating] = useState(false);
  const heldTexts = useHeldTexts('booking', board.refetch); // 别处正在处理哪一张（防并发 BK29）
  // 预约可以约到「今天 + 规则里最远能约的天数」（默认 7 天，后台可改）：日期条只在这一页放开到那一天（需求 2）。
  // 看板还没取回来时先按上一次知道的规则
  const [ahead, setAhead] = useState(DEFAULT_BOOKING_RULES.maxDaysAhead);
  useEffect(() => {
    if (board.data) setAhead(board.data.rules.maxDaysAhead);
  }, [board.data]);
  const lastDay = shiftDate(session.today, ahead);
  // 新建预约填到一半关掉（或时段没取回来先关掉）：再打开时已填的会员、项目、技师、人数、备注都还在（需求 3）；约成了才清掉
  const [draft, setDraft] = useState<CreateDraft | null>(null);
  const [acting, setActing] = useState<{ booking: BookingDetail; action: BookingAction } | null>(null);
  // 待确认的改动：回到那张预约单（顶部提醒点进来带 b=编号）
  useEffect(() => {
    if (!focus || !board.data) return;
    const b = board.data.bookings.find((x) => x.id === focus);
    if (b) document.getElementById(`booking-${b.id}`)?.scrollIntoView({ block: 'center' });
  }, [focus, board.data]);
  const setDate = (d: string) =>
    setParams((p) => {
      p.set('d', d);
      p.delete('b');
      return p;
    });
  // 8.0.21 OTA：渠道订单（导入渠道后台导出的订单表，建客房预约）
  const view = params.get('view') === 'ota' ? 'ota' : 'board';
  const setView = (v: 'board' | 'ota') =>
    setParams((p) => {
      if (v === 'ota') p.set('view', 'ota');
      else p.delete('view');
      return p;
    });
  const viewSwitch = (
    <Segmented
      value={view}
      onChange={setView}
      ariaLabel="页面"
      size="sm"
      options={[
        { value: 'board', label: '预约' },
        { value: 'ota', label: '渠道订单' },
      ]}
    />
  );
  if (view === 'ota') {
    return (
      <>
        <PageHeader title="预约 · 渠道订单" actions={viewSwitch} />
        <div className="space-y-5 p-5 md:p-7">
          <OtaOrdersPanel />
        </div>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="预约"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {viewSwitch}
            <DateNav value={date} today={session.today} max={lastDay} onChange={setDate} />
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)} data-testid="booking-new">
              新建预约
            </Button>
          </div>
        }
      />
      <div className="space-y-5 p-5 md:p-7" data-testid="bookings">
        {!board.data ? (
          board.isError ? (
            <Notice tone="error">{errorMessage(board.error)}</Notice>
          ) : (
            <Skeleton className="h-60" />
          )
        ) : (
          kinds.map((kind) => {
            const list = board.data.bookings.filter((b) => b.kind === kind);
            return (
              <section key={kind} className="space-y-2" data-testid={`bookings-${kind}`}>
                <h2 className="flex items-center gap-2 text-[15px] font-bold">
                  <CalendarClock className="size-4 text-pine" />
                  {BOOKING_KIND_LABELS[kind]}
                  <span className="text-[12.5px] font-normal text-ink-3">{list.filter((b) => b.status === 'pending' || b.status === 'confirmed').length} 个待到店</span>
                </h2>
                {list.length === 0 ? (
                  <EmptyState title={`这一天没有${BOOKING_KIND_LABELS[kind]}预约`} />
                ) : (
                  <div className="divide-y divide-line rounded-lg border border-line bg-card">
                    {list.map((b) => (
                      <BookingRow key={b.id} b={b} held={heldTexts.get(String(b.id))} focused={b.id === focus} onAction={(action) => setActing({ booking: b, action })} />
                    ))}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>
      {creating && board.data && (
        <CreateBookingDialog
          board={board.data}
          date={date}
          lastDay={lastDay}
          draft={draft}
          onClose={(left, createdOn) => {
            setCreating(false);
            setDraft(left);
            // 约的不是正在看的这一天：切过去，刚约的那张马上看得到
            if (createdOn && createdOn !== date) setDate(createdOn);
          }}
        />
      )}
      {acting && board.data && <BookingActionDialog board={board.data} booking={acting.booking} action={acting.action} onClose={() => setActing(null)} />}
    </>
  );
}

function BookingRow({ b, held, focused, onAction }: { b: BookingDetail; held: string | undefined; focused: boolean; onAction: (a: BookingAction) => void }) {
  const open = b.status === 'pending' || b.status === 'confirmed';
  const who = b.memberName ? `${b.memberName}（会员）` : [b.guestName, b.guestPhone].filter(Boolean).join(' ');
  const what = b.kind === 'space' ? `${b.spaceCode} ${b.spaceName}` : b.roomTypeName;
  return (
    <div id={`booking-${b.id}`} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-[13.5px]', focused && 'bg-yuzu-tint')} data-testid={`booking-row-${b.bookingNo}`}>
      <span className="num w-28 font-bold">
        {formatTime(b.startsAt)}
        {b.kind !== 'room' && <span className="font-normal text-ink-3">–{formatTime(b.endsAt)}</span>}
      </span>
      <Badge tone={STATUS_TONE[b.status]}>{BOOKING_STATUS_LABELS[b.status]}</Badge>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-semibold">{what}</span> · {who} · {b.guests} 人{b.kind === 'room' && b.holdUntil && <span className="text-ink-3"> · 保留到 {formatTime(b.holdUntil)}</span>}
        {b.note && <span className="text-ink-3"> · {b.note}</span>}
      </span>
      <span className="text-[12px] text-ink-3">
        {BOOKING_SOURCE_LABELS[b.source]} · {b.bookingNo}
        {b.arrivalTagCode && ` · 手牌 ${b.arrivalTagCode}`}
        {!b.arrivalTagCode && b.tagCode && ` · 报的手牌 ${b.tagCode}`}
        {b.arrivalRef && ` · ${b.arrivalRef}`}
        {b.cancelReason && ` · ${b.cancelReason}`}
      </span>
      {open && (
        <span className="flex flex-wrap gap-1.5">
          {b.status === 'pending' && (
            <Button size="sm" variant="primary" onClick={() => onAction('confirm')} data-testid={`booking-confirm-${b.bookingNo}`}>
              确认
            </Button>
          )}
          <Button size="sm" variant="primary" onClick={() => onAction('arrive')} data-testid={`booking-arrive-${b.bookingNo}`}>
            到店
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onAction('reschedule')} data-testid={`booking-reschedule-${b.bookingNo}`}>
            改时间
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onAction('cancel')} data-testid={`booking-cancel-${b.bookingNo}`}>
            取消
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onAction('no_show')} data-testid={`booking-noshow-${b.bookingNo}`}>
            爽约
          </Button>
        </span>
      )}
      {b.status === 'arrived' && b.service && (
        <Badge tone="pine" data-testid={`booking-service-${b.bookingNo}`}>
          {b.service.kind === 'session' ? '已派钟' : b.service.kind === 'stay' ? '已入住' : '已开单'} {b.service.no}
        </Badge>
      )}
      {/* 8.0.8（A04）：已到店还没入住的，点了带着手牌、房型过去（技师预约的「去派钟」12.14 起在技师预约页） */}
      {b.status === 'arrived' && !b.service && b.kind === 'room' && (
        <Link to={`/crm/room-center?booking=${b.id}`} className="text-[13px] font-semibold text-pine hover:underline" data-testid={`booking-go-checkin-${b.bookingNo}`}>
          去开房 →
        </Link>
      )}
      <HeldMark text={held} testId={`booking-held-${b.bookingNo}`} />
    </div>
  );
}

/** 新建预约填到一半的内容：关掉弹窗再打开时带回来（时段不带，再打开时按最新的重新选） */
interface CreateDraft {
  day: string;
  kind: BookingKind;
  source: 'front' | 'phone';
  term: string;
  member: MemberSummary | null;
  guestName: string;
  guestPhone: string;
  guests: string;
  spaceId: number | null;
  duration: number;
  roomTypeId: number | null;
  note: string;
}

function CreateBookingDialog({
  board,
  date,
  lastDay,
  draft,
  onClose,
}: {
  board: BookingBoard;
  /** 预约页正在看的那一天：在能约的范围里就默认约这一天，看的是以前的日子就默认今天 */
  date: string;
  /** 最远能约到哪一天 */
  lastDay: string;
  draft: CreateDraft | null;
  /** left：没约成、留着下次接着填的内容；createdOn：约成了，约的是哪一天 */
  onClose: (left: CreateDraft | null, createdOn?: string) => void;
}) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const today = session.today;
  const inRange = (d: string) => d >= today && d <= lastDay;
  const has = <T extends { id: number }>(list: T[], id: number | null | undefined) => (id != null && list.some((x) => x.id === id) ? id : null);
  // 预约日期写在弹窗最上面、可以改（需求 2）：原来弹窗里看不出约的是哪一天，也没有别的地方选
  const defaultDay = inRange(date) ? date : today;
  const [day, setDayRaw] = useState(draft && inRange(draft.day) ? draft.day : defaultDay);
  const kinds = deskKindsOf(useCan());
  const [kind, setKind] = useState<BookingKind>(draft?.kind && kinds.includes(draft.kind) ? draft.kind : (kinds[0] ?? 'space'));
  const [source, setSource] = useState<'front' | 'phone'>(draft?.source ?? 'phone');
  const [term, setTerm] = useState(draft?.term ?? '');
  const [member, setMember] = useState<MemberSummary | null>(draft?.member ?? null);
  const [guestName, setGuestName] = useState(draft?.guestName ?? '');
  const [guestPhone, setGuestPhone] = useState(draft?.guestPhone ?? '');
  const [guests, setGuests] = useState(draft?.guests ?? '1');
  // 留下来的房间、房型这段时间可能已经停用：不在名单里的回到默认
  const [spaceId, setSpaceId] = useState<number | null>(has(board.spaces, draft?.spaceId) ?? board.spaces[0]?.id ?? null);
  const [duration, setDuration] = useState<number>(draft && board.rules.spaceDurations.includes(draft.duration) ? draft.duration : (board.rules.spaceDurations[0] ?? 120));
  const [roomTypeId, setRoomTypeId] = useState<number | null>(has(board.roomTypes, draft?.roomTypeId) ?? board.roomTypes[0]?.id ?? null);
  const [startsAt, setStartsAt] = useState<string | null>(null);
  const [note, setNote] = useState(draft?.note ?? '');
  const [restored, setRestored] = useState(!!draft);
  const slots = useSlots({ kind, date: day, spaceId, roomTypeId, durationMinutes: kind === 'space' ? duration : null });
  const found = useQuery({
    queryKey: ['bookings', 'members', term],
    queryFn: () => api.get<MemberSummary[]>(`/api/members?q=${encodeURIComponent(term)}&limit=8`),
    enabled: term.trim().length >= 2 && !member,
  });
  const op = useFrontdeskOp<BookingDetail>({ type: 'booking_create', visitId: null, staffName: session.staff.displayName, pick: (f) => (f.type === 'booking_create' ? f.booking : null) });
  const finish = (b: BookingDetail) => {
    void qc.invalidateQueries({ queryKey: ['bookings'] });
    toast({ tone: 'success', title: `已预约 ${b.bookingNo}`, body: `${describeDate(b.businessDate).md} ${formatTime(b.startsAt)} · ${BOOKING_KIND_LABELS[b.kind]}` });
    onClose(null, b.businessDate);
  };
  /** 没约成就关掉：填了的留着，下次打开接着填 */
  const leave = () => {
    // 动过哪一样都算填过：只改了预约日期（或来源、房间、时长、房型）也要留着——
    // 原来没把这几样算进去，只点了「明天」就关掉，再打开日期回到今天（测试会话 2026-11-14 在 5545835 上报的）
    const touched =
      day !== defaultDay ||
      kind !== (kinds[0] ?? 'space') ||
      source !== 'phone' ||
      !!member ||
      !!term.trim() ||
      !!guestName.trim() ||
      !!guestPhone.trim() ||
      !!note.trim() ||
      guests !== '1' ||
      spaceId !== (board.spaces[0]?.id ?? null) ||
      duration !== (board.rules.spaceDurations[0] ?? 120) ||
      roomTypeId !== (board.roomTypes[0]?.id ?? null);
    onClose(touched ? { day, kind, source, term, member, guestName, guestPhone, guests, spaceId, duration, roomTypeId, note } : null);
  };
  const startOver = () => {
    setRestored(false);
    setDayRaw(defaultDay);
    setKind(kinds[0] ?? 'space');
    setSource('phone');
    setTerm('');
    setMember(null);
    setGuestName('');
    setGuestPhone('');
    setGuests('1');
    setSpaceId(board.spaces[0]?.id ?? null);
    setDuration(board.rules.spaceDurations[0] ?? 120);
    setRoomTypeId(board.roomTypes[0]?.id ?? null);
    setStartsAt(null);
    setNote('');
  };
  const ok = !!startsAt && (member || guestName.trim() || guestPhone.trim()) && Number(guests) >= 1;
  const submit = async () => {
    if (!ok) return;
    const body = {
      kind,
      source,
      memberId: member?.id ?? null,
      guestName: member ? '' : guestName.trim(),
      guestPhone: member ? '' : guestPhone.trim(),
      guests: Number(guests),
      ...(kind === 'space' ? { spaceId, durationMinutes: duration } : {}),
      ...(kind === 'room' ? { roomTypeId } : {}),
      startsAt,
      note: note.trim(),
    };
    const b = await op.submit((key) => ({
      url: '/api/bookings',
      body: { clientKey: key, ...body },
      tagCodes: ['预约'],
      summary: `新建${BOOKING_KIND_LABELS[kind]}预约 ${describeDate(day).md} ${formatTime(startsAt!)}`,
      amount: null,
    }));
    if (b) finish(b);
  };
  const pick =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setStartsAt(null);
    };
  const setDay = pick(setDayRaw);
  const dayText = describeDate(day);
  const dayOffset = day === today ? '今天' : day === shiftDate(today, 1) ? '明天' : day === shiftDate(today, 2) ? '后天' : '';
  return (
    <Dialog
      open
      onClose={op.busy ? () => {} : leave}
      title="新建预约"
      description={`${dayText.md} ${dayText.weekday}${dayOffset ? `（${dayOffset}）` : ''}`}
      footer={
        <>
          <Button variant="ghost" onClick={leave} disabled={op.busy}>
            取消
          </Button>
          <Button variant="primary" size="lg" disabled={!ok || op.locked} loading={op.busy} onClick={submit} data-testid="booking-create-submit">
            预约
          </Button>
        </>
      }
    >
      <PendingPanel op={op} onResolved={finish} />
      <div className="space-y-3" data-testid="booking-create">
        {restored && (
          <Notice
            tone="info"
            title="上次没填完的内容带回来了"
            data-testid="booking-draft-restored"
            action={
              <Button size="sm" variant="secondary" onClick={startOver} data-testid="booking-draft-clear">
                清空重填
              </Button>
            }
          >
            时段请重新选。
          </Notice>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <Field label="预约日期" htmlFor="booking-day" hint={`今天到 ${describeDate(lastDay).md}（最远约 ${board.rules.maxDaysAhead} 天后）`}>
            <Input
              id="booking-day"
              type="date"
              value={day}
              min={today}
              max={lastDay}
              onChange={(e) => {
                const v = e.target.value;
                if (v && inRange(v)) setDay(v);
              }}
              className="w-44"
              data-testid="booking-day"
            />
          </Field>
          <div className="flex gap-1.5 pb-[26px]">
            {[0, 1, 2]
              .map((n) => shiftDate(today, n))
              .filter(inRange)
              .map((d, n) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDay(d)}
                  className={cn('tap relative h-9 rounded-md border px-3 text-[13px] font-semibold', day === d ? 'border-pine bg-pine text-white' : 'border-line bg-card text-ink-2 hover:border-pine')}
                  data-testid={`booking-day-${n}`}
                >
                  {['今天', '明天', '后天'][n]}
                </button>
              ))}
          </div>
        </div>
        <Segmented value={kind} onChange={pick(setKind)} ariaLabel="预约什么" options={kinds.map((k) => ({ value: k, label: BOOKING_KIND_LABELS[k] }))} />
        <Segmented
          value={source}
          onChange={setSource}
          ariaLabel="来源"
          size="sm"
          options={[
            { value: 'phone', label: '电话' },
            { value: 'front', label: '前台' },
          ]}
        />
        {member ? (
          <p className="flex items-center gap-2 text-[13.5px]">
            会员 <span className="font-bold">{member.name}</span> {member.memberNo}
            <Button size="sm" variant="ghost" onClick={() => setMember(null)}>
              换一位
            </Button>
          </p>
        ) : (
          <>
            <Field label="会员（手机号或会员号查）" htmlFor="booking-member">
              <Input id="booking-member" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="不是会员可以不填，下面写客人姓名、电话" data-testid="booking-member" />
            </Field>
            {(found.data ?? []).length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {found.data!.map((m) => (
                  <Button key={m.id} size="sm" variant="secondary" onClick={() => setMember(m)}>
                    {m.name} {m.memberNo}
                  </Button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Field label="客人姓名" htmlFor="booking-guest-name">
                <Input id="booking-guest-name" value={guestName} maxLength={32} onChange={(e) => setGuestName(e.target.value)} data-testid="booking-guest-name" />
              </Field>
              <Field label="客人电话" htmlFor="booking-guest-phone">
                <Input id="booking-guest-phone" value={guestPhone} maxLength={13} onChange={(e) => setGuestPhone(e.target.value)} data-testid="booking-guest-phone" />
              </Field>
            </div>
          </>
        )}
        {kind === 'space' && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="房间" htmlFor="booking-space">
              <Select id="booking-space" value={spaceId ?? ''} onChange={(e) => pick(setSpaceId)(Number(e.target.value) || null)} data-testid="booking-space">
                <Options of={board.spaces} label={(s) => `${s.code} ${s.name}（${s.businessType}）`} />
              </Select>
            </Field>
            <Field label="时长" htmlFor="booking-duration">
              <Select id="booking-duration" value={duration} onChange={(e) => pick(setDuration)(Number(e.target.value))}>
                <Options of={board.rules.spaceDurations} label={(m) => `${m / 60} 小时`} />
              </Select>
            </Field>
          </div>
        )}
        {kind === 'room' && (
          <Field label="房型" htmlFor="booking-room-type">
            <Select id="booking-room-type" value={roomTypeId ?? ''} onChange={(e) => pick(setRoomTypeId)(Number(e.target.value) || null)}>
              <Options of={board.roomTypes} label={(r) => `${r.name}（${r.rooms} 间）`} />
            </Select>
          </Field>
        )}
        <SlotPicker kind={kind} query={slots} value={startsAt} onChange={setStartsAt} />
        {kind === 'room' && <p className="text-[12.5px] text-ink-3">保留到预计到店后 {board.rules.roomHoldMinutes} 分钟，过了自动释放、记爽约。</p>}
        <div className="grid grid-cols-2 gap-2">
          <Field label="人数" htmlFor="booking-guests">
            <Input id="booking-guests" type="number" min={1} max={MAX_BOOKING_GUESTS} value={guests} onChange={(e) => setGuests(e.target.value)} />
          </Field>
          <Field label="备注" htmlFor="booking-note">
            <Input id="booking-note" value={note} maxLength={MAX_BOOKING_NOTE} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        {op.state.phase === 'error' && <Notice tone="error">{op.state.message}</Notice>}
      </div>
    </Dialog>
  );
}
