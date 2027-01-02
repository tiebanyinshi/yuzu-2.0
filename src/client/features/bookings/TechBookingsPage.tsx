// 预约技师（店主 2026-12-13 第一份技师需求第 5 条，docs/TECH_1213.md 第 6 节）：/crm/tech-bookings，两个页签——
//   · 预约技师：一天的技师预约（默认今天）；
//   · 技师预约查询：一段日期（最多 92 天，往前往后都行），看历史和以后的单。
// 两个页签同样的筛选：搜技师（工号、名字、花名、拼音首字母）、组别、订单状态（待支付、待接单、待确认、待使用、已完成、已超时，旁边写条数）。
// 每张单能做下一步（登记已付款、技师接单、钟房确认）、到店、取消；新建在右上角。权限「技师预约」。
// 店主 2026-12-14（《技师预约功能需求》，TB1）：入口挪到主导航「技师」组（上钟轮播与技师管理之间），地址从「预约」下面的
// /crm/bookings/technicians 换成 /crm/tech-bookings（旧地址跳过来），打开时侧栏停在技师组、不再落到前台；页面本身不改。
// 店主 2026-12-14（TB5）：技师预约从前台「预约」撤掉，只在这一页录入与处理；原来只在前台有的一报多（页头）、改时间、记爽约（每张单）、
// 已到店没派钟的「去派钟」挪过来，用法与前台原来一样。页头原来回前台的「全部预约」去掉（前台「预约」不再列技师预约）。
// 「结果待确认」的「去处理」带 ?b=那张单 回到这一页，那张单标出来。

import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Plus, Search, Smartphone } from 'lucide-react';
import { shiftDate } from '@shared/labels';
import { normalizeQuery } from '@shared/pinyin-initials';
import { sectionAllowed } from '@shared/store-sections';
import { matchesTechnician } from '@shared/technician-admin';
import {
  orderStatusOf,
  stepOf,
  TECH_BOOKING_MAX_DAYS,
  TECH_BOOKING_STEP_LABELS,
  TECH_BOOKING_TYPE_LABELS,
  TECH_CONFIRM_STATUS_LABELS,
  TECH_ORDER_STATUS_LABELS,
  TECH_ORDER_STATUSES,
  type TechBookingList,
  type TechBookingRow,
  type TechConfirmStatus,
  type TechOrderStatus,
} from '@shared/tech-bookings';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { serverNowMs } from '../../lib/serverClock';
import { cn, formatTime } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { canSeeRooms } from '../../components/storeNav';
import { DateNav } from '../../components/DateNav';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { HeldMark, useHeldTexts } from '../../components/RecordHold';
import { SubPane, SubTabPage, type SubTab } from '../../components/SubNav';
import { Badge, Button, Card, Input, Options, Select, Skeleton } from '../../components/ui';
import { TechBatchBookingDialog, TechBookingActionDialog, TechBookingChangeDialog, TechBookingCreateDialog, type TechBookingAction } from './TechBookingDialogs';

const BASE = '/crm/tech-bookings';
const TABS: SubTab[] = [
  { key: 'list', label: '预约技师', testId: 'tb-tab-list' },
  { key: 'query', label: '技师预约查询', testId: 'tb-tab-query' },
];
const STATUS_TONE: Record<TechOrderStatus, 'lake' | 'pine' | 'ember' | 'clay' | 'ink'> = {
  unpaid: 'ember',
  accepting: 'ember',
  confirming: 'ember',
  ready: 'lake',
  done: 'pine',
  overdue: 'clay',
  cancelled: 'ink',
};
const CONFIRM_TONE: Record<TechConfirmStatus, 'ember' | 'pine' | 'clay'> = {
  pending: 'ember',
  confirmed: 'pine',
  declined: 'clay',
};
/** 一张单上能点的：下一步、确认、到店、取消（TechBookingActionDialog），改时间、记爽约（前台同一个弹窗，TB5） */
type RowAction = TechBookingAction | 'reschedule' | 'no_show';

/** 六个筛选（已取消只在「全部」里列） */
const FILTERS = TECH_ORDER_STATUSES.filter((s) => s !== 'cancelled');

export const techBookingsKey = (from: string, to: string) => ['tech-bookings', from, to] as const;

export function TechBookingsPage() {
  const can = useCan();
  const session = useSession();
  const [creating, setCreating] = useState(false);
  // 一报多（8.2.2；12.14 起入口在这里，TB5）
  const [batching, setBatching] = useState(false);
  const [day, setDay] = useState(session.today);
  if (!can('booking.technician')) return <Navigate to="/crm/bookings" replace />;
  return (
    <>
      <PageHeader
        title="预约技师"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" icon={<Plus className="size-4" />} onClick={() => setBatching(true)} data-testid="tb-batch">
              一报多
            </Button>
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)} data-testid="tb-new">
              新建预约
            </Button>
          </div>
        }
      />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1280px] px-5 py-5 md:px-7" data-testid="tech-bookings">
          <SubTabPage tabs={TABS} base={BASE} label="预约技师的页签">
            <SubPane tab="list">
              <DayTab day={day} onDay={setDay} today={session.today} />
            </SubPane>
            <SubPane tab="query" lazy>
              <QueryTab today={session.today} />
            </SubPane>
          </SubTabPage>
        </div>
      </div>
      {creating && (
        <TechBookingCreateDialog
          today={session.today}
          onClose={(day) => {
            setCreating(false);
            // 新建了别的日子的单：「预约技师」跳到那一天
            if (day) setDay(day);
          }}
        />
      )}
      {batching && (
        <TechBatchBookingDialog
          day={day}
          today={session.today}
          onClose={(createdOn) => {
            setBatching(false);
            if (createdOn) setDay(createdOn);
          }}
        />
      )}
    </>
  );
}

function DayTab({ day, onDay, today }: { day: string; onDay: (d: string) => void; today: string }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <DateNav value={day} today={today} max={shiftDate(today, TECH_BOOKING_MAX_DAYS - 1)} onChange={onDay} />
      </div>
      <BookingBoard from={day} to={day} today={today} />
    </div>
  );
}

function QueryTab({ today }: { today: string }) {
  const [from, setFrom] = useState(shiftDate(today, -6));
  const [to, setTo] = useState(shiftDate(today, 7));
  const days = from && to ? Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1 : 0;
  const bad = !from || !to || days < 1 || days > TECH_BOOKING_MAX_DAYS;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-44" aria-label="开始日期" data-testid="tb-from" />
        <span className="text-ink-3">至</span>
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-44" aria-label="结束日期" data-testid="tb-to" />
        {(
          [
            ['近 7 天', -6, 0],
            ['今后 7 天', 0, 6],
            ['近 30 天', -29, 0],
          ] as const
        ).map(([label, a, b]) => (
          <Button
            key={label}
            size="sm"
            variant="ghost"
            onClick={() => {
              setFrom(shiftDate(today, a));
              setTo(shiftDate(today, b));
            }}
          >
            {label}
          </Button>
        ))}
        {bad && <span className="text-clay">起止日期不对：最多查 {TECH_BOOKING_MAX_DAYS} 天</span>}
      </div>
      {!bad && <BookingBoard from={from} to={to} today={today} showDate />}
    </div>
  );
}

function BookingBoard({ from, to, today, showDate }: { from: string; to: string; today: string; showDate?: boolean }) {
  const can = useCan();
  const session = useSession();
  const canRoomCenter = canSeeRooms(session) && sectionAllowed(session.staff, 'kangmei');
  const canClockroom = can('technician.dispatch');
  const q = useQuery({ queryKey: techBookingsKey(from, to), queryFn: () => api.get<TechBookingList>(`/api/tech-bookings?from=${from}&to=${to}`) });
  const [text, setText] = useState('');
  const [groupId, setGroupId] = useState<string>('');
  const [status, setStatus] = useState<TechOrderStatus | 'all'>('all');
  const [acting, setActing] = useState<{ row: TechBookingRow; action: RowAction } | null>(null);
  const heldTexts = useHeldTexts('booking', q.refetch); // 别处正在处理哪一张（防并发 BK29）
  // 「结果待确认」的「去处理」带过来的那张单（?b=编号）：标出来、滚到那里
  const [params] = useSearchParams();
  const focus = Number(params.get('b')) || null;
  useEffect(() => {
    if (focus && q.data?.rows.some((r) => r.id === focus)) document.getElementById(`tb-booking-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [focus, q.data]);
  const list = q.data;
  const nickname = useMemo(() => new Map((list?.technicians ?? []).map((t) => [t.id, t.nickname])), [list]);
  if (!list) {
    if (q.isError) return <LoadFailed title="技师预约没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} testId="tb-failed" />;
    return <Skeleton className="h-60" />;
  }
  // 订单状态按此刻算（「已超时」跟着时间走）；页面每次取回列表时重算
  const now = serverNowMs();
  const query = normalizeQuery(text);
  const rows = list.rows
    .map((r) => ({ row: r, status: orderStatusOf(r, now, list.noShowMinutes) }))
    .filter(
      ({ row }) =>
        matchesTechnician(query, { techNo: row.techNo ?? '', name: row.techName ?? '', nickname: (row.technicianId && nickname.get(row.technicianId)) || '' }) &&
        (groupId === '' || (groupId === 'none' ? row.groupId === null : row.groupId === Number(groupId))),
    );
  const count = (s: TechOrderStatus) => rows.filter((r) => r.status === s).length;
  const shown = status === 'all' ? rows : rows.filter((r) => r.status === status);
  return (
    <Card className="p-5" data-testid="tb-board">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="搜技师：工号、名字、花名" className="w-64 pl-9" aria-label="搜技师" data-testid="tb-search" />
        </div>
        <Select value={groupId} onChange={(e) => setGroupId(e.target.value)} aria-label="组别" className="w-40" data-testid="tb-group">
          <option value="">全部组别</option>
          <Options of={list.groups} />
          <option value="none">未分组</option>
        </Select>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="订单状态" data-testid="tb-status">
        {(['all', ...FILTERS] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setStatus(s)}
            aria-pressed={status === s}
            className={cn('h-9 rounded-md border px-3 text-[13px] font-semibold', status === s ? 'border-pine bg-pine text-white' : 'border-line bg-card text-ink-2 hover:border-ink-3')}
            data-testid={`tb-status-${s}`}
          >
            {s === 'all' ? '全部' : TECH_ORDER_STATUS_LABELS[s]}
            <span className="num ml-1 font-normal">{s === 'all' ? rows.length : count(s)}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <EmptyState title="没有这样的技师预约" description={rows.length ? '换个筛选看看' : showDate ? '这段日期还没有技师预约' : '这一天还没有技师预约'} className="mt-4" testId="tb-empty" />
      ) : (
        <div className="mt-4 divide-y divide-line rounded-md border border-line" data-testid="tb-rows">
          {shown.map(({ row, status: s }) => (
            <BookingLine
              key={row.id}
              b={row}
              held={heldTexts.get(String(row.id))}
              status={s}
              showDate={!!showDate}
              today={today}
              focused={row.id === focus}
              canRoomCenter={canRoomCenter}
              canClockroom={canClockroom}
              onAction={(action) => setActing({ row, action })}
            />
          ))}
        </div>
      )}
      {acting &&
        (acting.action === 'reschedule' || acting.action === 'no_show' ? (
          <TechBookingChangeDialog row={acting.row} action={acting.action} onClose={() => setActing(null)} />
        ) : (
          <TechBookingActionDialog row={acting.row} action={acting.action} toRooms={canRoomCenter} onClose={() => setActing(null)} />
        ))}
    </Card>
  );
}

function BookingLine({
  b,
  held,
  status,
  showDate,
  today,
  focused,
  canRoomCenter,
  canClockroom,
  onAction,
}: {
  b: TechBookingRow;
  held: string | undefined;
  status: TechOrderStatus;
  showDate: boolean;
  today: string;
  focused: boolean;
  canRoomCenter: boolean;
  canClockroom: boolean;
  onAction: (a: RowAction) => void;
}) {
  const open = b.status === 'pending' || b.status === 'confirmed';
  const next = b.status === 'confirmed' ? stepOf(b.stage) : null;
  const ready = open && (b.stage === null || b.stage === 'ready') && b.status === 'confirmed';
  return (
    <div id={`tb-booking-${b.id}`} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-[13.5px]', focused && 'bg-yuzu-tint')} data-testid={`tb-row-${b.bookingNo}`}>
      <span className="num w-32 font-bold">
        {showDate && <span className="mr-1 font-normal text-ink-3">{b.businessDate === today ? '今天' : b.businessDate.slice(5)}</span>}
        {formatTime(b.startsAt)}
      </span>
      <Badge tone={STATUS_TONE[status]} data-testid={`tb-row-status-${b.bookingNo}`}>
        {TECH_ORDER_STATUS_LABELS[status]}
      </Badge>
      {b.techConfirmStatus && (
        <span data-testid={`tb-row-tech-confirm-${b.bookingNo}`}>
          <Badge tone={CONFIRM_TONE[b.techConfirmStatus]}>{TECH_CONFIRM_STATUS_LABELS[b.techConfirmStatus]}</Badge>
        </span>
      )}
      <span className="min-w-0 flex-1 truncate max-sm:basis-full max-sm:whitespace-normal">
        <span className="font-semibold">{b.techNo ? `${b.techNo} 号 ${b.techName}` : '不指定'}</span> · {b.itemName ?? '—'}
        {b.itemTier && b.itemTier !== 'standard' && <span className="text-ink-3">（{b.itemTier === 'premium' ? '资深' : '专业'}）</span>} · {b.memberName ?? b.guestName}{' '}
        <span className="num">{b.guestPhone}</span>
        {b.note && <span className="text-ink-3"> · {b.note}</span>}
        {b.techDeclineReason && <span className="text-clay"> · 技师婉拒：{b.techDeclineReason}</span>}
      </span>
      <span className="text-[12px] text-ink-3">
        {TECH_BOOKING_TYPE_LABELS[b.bookingType]} · {b.bookingNo}
        {b.tagCode && ` · 手牌 ${b.tagCode}`}
        {b.cancelReason && ` · ${b.cancelReason}`}
      </span>
      {open && (
        <span className="flex flex-wrap gap-1.5">
          {b.status === 'pending' && (
            <Button size="sm" variant="primary" onClick={() => onAction('mp_confirm')} data-testid={`tb-confirm-${b.bookingNo}`}>
              确认
            </Button>
          )}
          {next && (
            <Button size="sm" variant="primary" onClick={() => onAction(next)} data-testid={`tb-step-${b.bookingNo}`}>
              {TECH_BOOKING_STEP_LABELS[next]}
            </Button>
          )}
          {b.technicianId !== null && b.techConfirmStatus !== 'confirmed' && (
            <Button size="sm" variant="secondary" icon={<Smartphone className="size-3.5" />} onClick={() => onAction('push_tech')} data-testid={`tb-push-tech-${b.bookingNo}`}>
              {b.techConfirmStatus ? '重推技师' : '推送技师'}
            </Button>
          )}
          {ready && (
            <Button size="sm" variant="primary" onClick={() => onAction('arrive')} data-testid={`tb-arrive-${b.bookingNo}`}>
              到店
            </Button>
          )}
          {/* 改时间、记爽约：原来在前台「预约」（TB5） */}
          <Button size="sm" variant="secondary" onClick={() => onAction('reschedule')} data-testid={`tb-reschedule-${b.bookingNo}`}>
            改时间
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onAction('cancel')} data-testid={`tb-cancel-${b.bookingNo}`}>
            取消
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onAction('no_show')} data-testid={`tb-noshow-${b.bookingNo}`}>
            爽约
          </Button>
        </span>
      )}
      {/* 已到店：派了钟的写哪一钟；还没派的按权限提供去康美选房 / 钟房直派入口，无派钟与康美权限（如前厅部）显示待派钟状态 */}
      {b.status === 'arrived' &&
        (b.sessionNo ? (
          // Badge 不往下传 data-testid：外面包一层
          <span data-testid={`tb-session-${b.bookingNo}`}>
            <Badge tone="pine">已派钟 {b.sessionNo}</Badge>
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-2.5">
            {canRoomCenter && (
              <Link to={`/crm/room-center?booking=${b.id}`} className="text-[13px] font-semibold text-pine hover:underline" data-testid={`tb-go-dispatch-${b.bookingNo}`}>
                去康美选房 →
              </Link>
            )}
            {canClockroom && (
              <Link to={`/crm/clockroom?booking=${b.id}`} className="text-[12.5px] font-medium text-ink-3 hover:text-ink hover:underline" data-testid={`tb-go-clockroom-${b.bookingNo}`}>
                钟房直派
              </Link>
            )}
            {!canRoomCenter && !canClockroom && <Badge tone="lake">已到店 · 待派钟</Badge>}
            {/* 到店以后、约定结束以前技师照样给他留着（JD7）：客人又不做了的在这里取消，技师才放得开 */}
            {Date.parse(b.endsAt) > serverNowMs() && (
              <Button size="sm" variant="ghost" onClick={() => onAction('cancel')} data-testid={`tb-cancel-${b.bookingNo}`}>
                取消
              </Button>
            )}
          </span>
        ))}
      <HeldMark text={held} testId={`tb-held-${b.bookingNo}`} />
    </div>
  );
}
