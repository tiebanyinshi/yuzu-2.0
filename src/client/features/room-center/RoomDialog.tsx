// 房间详情（技师服务的房间、派对房一类、大厅类）：现在的状态与里面的客人，能做的动作，房间历史。
// 动作按状态给：空闲 → 登记 / 开单、标待清、维修；在用 → 上钟、下钟、续钟、同房加人、换房、并房 / 拆并、退房（派对房是结束计费、撤单）；
// 待清 → 清洁完成；维修 → 恢复、改维修信息。没有权限的按钮是灰的（写明要哪项权限）。客房不在这里：点客房卡片打开的是客房原来的对话框。
// 房间动作带操作编号（8.1.16）：这间房上有一笔「结果待确认」时顶上写明、能查回 / 原样重提 / 确认作废，同一类的动作先锁住。

import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  ArrowRightLeft,
  CalendarClock,
  Camera,
  ShoppingBag,
  UtensilsCrossed,
  CircleCheck,
  DoorOpen,
  FilePlus2,
  History,
  Link2,
  Play,
  Plus,
  ScanLine,
  Shuffle,
  Sparkles,
  Square,
  Timer,
  Undo2,
  Unlink,
  UserPlus,
  Wrench,
} from 'lucide-react';
import {
  elapsedText,
  isLobbyBusinessType,
  REGISTRATION_KIND_LABELS,
  ROOM_SOURCE_HINTS,
  ROOM_SOURCE_LABELS,
  type RoomCard,
  type RoomCenterBoard,
  type RoomEventKind,
  type RoomGuestView,
  type RoomSessionView,
} from '@shared/room-center';
import { formatYuan } from '@shared/money';
import { spaceLabel } from '@shared/spaces';
import { usageEstimate } from '@shared/usages';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn, formatDateTime, formatTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Notice, SectionTitle, Skeleton } from '../../components/ui';
import { roomUrl, useRefreshRoomCenter, useRoomAction, useRoomHistory } from '../frontline/roomQueries';
import { uploadPhoto } from '../oa/oaImage';
import { RoomActionStatus } from './RoomActions';
import { revokeLeft, swapLeft, type RoomLimits } from './RoomFutianDialogs';
import { StatusChip } from '../frontline/roomStatus';
import { GuestNoteStrip } from '../frontdesk/guest';
import { awaitedMinutes } from './AwaitDialogs';

export type RoomDialogAction =
  | { kind: 'register'; join: boolean }
  | { kind: 'usage_open' }
  | { kind: 'usage_close'; mode: 'end' | 'cancel' }
  | { kind: 'extend'; session: RoomSessionView }
  /** 福田店 FT-06：限时内换技师 */
  | { kind: 'swap'; session: RoomSessionView }
  /** 福田店 FT-09 撤房、FT-19 补单 */
  | { kind: 'move' | 'merge' | 'checkout' | 'maintenance' | 'dirty' | 'restore' | 'revoke' | 'backfill' }
  /** 福田店批次 4：同一工位加项目（FT-14）、零售与杂项（FT-17）、虫洞下单 / 离开（FT-18） */
  | { kind: 'add_item' | 'goods' | 'wormhole' }
  /** 8.2.37 第五项：候排的客人补排技师；技师到房核对手牌 */
  | { kind: 'assign'; guest: RoomGuestView }
  | { kind: 'arrive'; session: RoomSessionView };

const SESSION_STATE: Record<RoomSessionView['status'], string> = { waiting: '待上钟', serving: '服务中', done: '已下钟' };
const EVENT_TONE: Partial<Record<RoomEventKind, 'pine' | 'lake' | 'yuzu' | 'clay' | 'neutral'>> = {
  register: 'lake',
  extend: 'lake',
  move_in: 'lake',
  move_out: 'yuzu',
  checkout: 'yuzu',
  revoke: 'clay',
  backfill: 'lake',
  room_fee: 'yuzu',
  dirty: 'yuzu',
  cleaned: 'pine',
  maintenance: 'clay',
  restore: 'pine',
};

/** 一张钟单：技师、项目、计时与金额；上钟、下钟、续钟 */
function SessionRow({
  s,
  now,
  canDispatch,
  canPost,
  busy,
  onClock,
  onArrive,
  onExtend,
  swapLeftMin,
  onSwap,
}: {
  s: RoomSessionView;
  now: number;
  canDispatch: boolean;
  canPost: boolean;
  busy: boolean;
  onClock: (action: 'start' | 'finish') => void;
  /** 8.2.37：要到房核对的钟单，「上钟」换成「到房核对」 */
  onArrive: () => void;
  onExtend: () => void;
  /** FT-06：还剩几分钟能换技师（0 = 不能换，不给按钮） */
  swapLeftMin: number;
  onSwap: () => void;
}) {
  const left = s.plannedEnd ? Math.ceil((new Date(s.plannedEnd).getTime() - now) / 60_000) : null;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5" data-testid={`rc-session-${s.sessionNo}`}>
      <span className="min-w-0 flex-1 basis-48">
        <span className="block text-[14px] font-bold text-ink">
          {s.techNo} 号 {s.techName} · {s.itemName}
          {s.clocks > 1 && <span className="ml-1 text-[12.5px] font-semibold text-ink-3">（加钟 {s.clocks - 1} 次）</span>}
          <span className="ml-1 text-[12.5px] font-normal text-ink-3">· 共 {s.minutes} 分钟</span>
        </span>
        <span className="block text-[12.5px] text-ink-3">
          <span className={cn('font-semibold', s.status === 'serving' ? 'text-lake' : 'text-ember-deep')}>{SESSION_STATE[s.status]}</span>
          {s.status === 'serving' && s.startedAt && (
            <>
              {' '}
              · {formatTime(s.startedAt)} 上钟，已用 {elapsedText(s.startedAt, now)}
              {left !== null && <span className={left < 0 ? 'font-bold text-clay' : undefined}>{left < 0 ? `，超 ${-left} 分` : `，剩 ${left} 分`}</span>}
            </>
          )}
          {s.status === 'done' && s.endedAt && ` · ${formatTime(s.endedAt)} 下钟`} · {s.sessionNo}
        </span>
      </span>
      <Money cents={s.amount} className="text-[16px] font-bold text-ink" />
      <span className="flex gap-1.5">
        {swapLeftMin > 0 && (
          <Button size="sm" variant="ghost" icon={<ArrowRightLeft className="size-3.5" />} disabled={!canPost || busy} onClick={onSwap} data-testid={`rc-swap-${s.sessionNo}`}>
            换技师{s.status === 'serving' && <span className="num ml-0.5 text-[12px] text-ink-3">剩 {swapLeftMin} 分</span>}
          </Button>
        )}
        {s.status === 'waiting' &&
          (s.needsTagCheck ? (
            <Button size="sm" variant="primary" icon={<ScanLine className="size-3.5" />} disabled={busy} onClick={onArrive} data-testid={`rc-arrive-${s.sessionNo}`}>
              到房核对
            </Button>
          ) : (
            <Button size="sm" variant="primary" icon={<Play className="size-3.5" />} disabled={!canDispatch || busy} onClick={() => onClock('start')} data-testid={`rc-start-${s.sessionNo}`}>
              上钟
            </Button>
          ))}
        {s.status === 'serving' && (
          <>
            <Button size="sm" variant="secondary" icon={<Plus className="size-3.5" />} disabled={!canPost || busy} onClick={onExtend} data-testid={`rc-extend-${s.sessionNo}`}>
              加钟
            </Button>
            <Button size="sm" variant="secondary" icon={<Square className="size-3.5" />} disabled={!canDispatch || busy} onClick={() => onClock('finish')} data-testid={`rc-finish-${s.sessionNo}`}>
              下钟
            </Button>
          </>
        )}
      </span>
    </li>
  );
}

function HistoryList({ spaceId }: { spaceId: number }) {
  const q = useRoomHistory(spaceId);
  const [all, setAll] = useState(false);
  if (q.isPending) return <Skeleton className="h-24" />;
  if (q.isError && !q.data) return <LoadFailed title="房间历史没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const rows = q.data!.rows;
  if (rows.length === 0) return <EmptyState art="calm" title="还没有记录" description="登记、换房、退房、维修、清洁完成，以及这间房里的钟、使用单，都会记在这里。" className="py-6" />;
  return (
    <>
      <ol className="divide-y divide-line/70" data-testid="rc-history">
        {(all ? rows : rows.slice(0, 8)).map((r) => (
          <li key={r.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2 text-[13px]" data-testid="rc-history-row">
            <span className="num w-[92px] shrink-0 text-[12.5px] text-ink-3">{formatDateTime(r.at)}</span>
            <Badge tone={r.kind ? (EVENT_TONE[r.kind] ?? 'neutral') : 'neutral'}>{r.label}</Badge>
            <span className="min-w-0 flex-1 basis-56 text-ink-2">{r.text}</span>
            <span className="shrink-0 text-[12.5px] text-ink-3">{r.staffName}</span>
          </li>
        ))}
      </ol>
      {rows.length > 8 && !all && (
        <Button size="sm" variant="ghost" className="mt-1" onClick={() => setAll(true)} data-testid="rc-history-more">
          看全部 {rows.length} 条
        </Button>
      )}
    </>
  );
}

export function RoomDialog({
  room,
  now,
  onClose,
  onAction,
  onOrders,
  onOrder,
  onDining,
  limits,
  statusOnly = false,
}: {
  room: RoomCard;
  now: number;
  /** 康美部的账户（FT-13）：只看房态与客人的手牌号，没有动作与历史 */
  statusOnly?: boolean;
  /** 后台设的时限（撤房、换技师；福田店 FT-06、FT-09） */
  limits: RoomLimits;
  onClose: () => void;
  onAction: (a: RoomDialogAction) => void;
  /** 房态点单（回测整改 P08）：打开这间房的点单记录 */
  onOrders?: () => void;
  /** 点单（FT-01：原来详情栏里的「点单」挪到这里；在用、能在水吧或果吧下单的给） */
  onOrder?: () => void;
  /** 足浴房的「点餐」：点单面板打开在「餐饮」页签（8.2.37）；不能点（没权限）为 undefined */
  onDining?: () => void;
}) {
  const can = useCan();
  const toast = useToast();
  const navigate = useNavigate();
  const refresh = useRefreshRoomCenter();
  const stateAct = useRoomAction(room, 'space_state');
  const dispatchAct = useRoomAction(room, 'space_dispatch');
  const [clockBusy, setClockBusy] = useState(false);
  const [clockError, setClockError] = useState<string | null>(null);
  const canDispatch = can('technician.dispatch');
  const canPost = canDispatch && can('frontdesk.operate');
  const canHousekeep = can('room.housekeep');
  const canUsage = can('room.operate');
  const label = spaceLabel(room.code, room.name);
  const registered = room.guests.some((g) => g.registrationId !== null);
  const lobby = isLobbyBusinessType(room.businessType);

  // 上钟、下钟走钟房原来的接口（钟房日志、技师排位都照旧）
  const clock = async (s: RoomSessionView, action: 'start' | 'finish') => {
    setClockBusy(true);
    setClockError(null);
    try {
      await api.post(`/api/clockroom/sessions/${s.id}/${action}`);
      toast({ tone: 'success', title: `${s.techNo} 号${action === 'start' ? '上钟' : '下钟'}`, body: `${label} · ${s.itemName}` });
    } catch (e) {
      setClockError(errorMessage(e));
    } finally {
      setClockBusy(false);
      refresh();
    }
  };
  /** 清洁完成（改房态那一类）、拆并（调度那一类）：不用另填什么，点了就提交 */
  const cleaned = async () => {
    if (await stateAct.run('cleaned', { expectedVersion: room.version }, `清洁完成 ${room.code}`)) toast({ tone: 'success', title: `${room.code} 清洁完成，可以用了` });
  };
  const unmerge = async () => {
    if (await dispatchAct.run('unmerge', { expectedVersion: room.version }, `拆并 ${room.code}（${room.merged.map((m) => m.code).join(' + ')}）`))
      toast({ tone: 'success', title: `${room.code} 已拆并` });
  };
  const stateOff = !canHousekeep || stateAct.locked;
  const dispatchOff = !canDispatch || dispatchAct.locked;
  const revokeMin = revokeLeft(room, limits, now);
  const canBackfill = canPost && can('frontdesk.backfill');
  const usageMinutes = room.usage ? Math.max(0, Math.floor((now - new Date(room.usage.openedAt).getTime()) / 60_000)) : 0;

  if (statusOnly) {
    return (
      <Dialog
        open
        onClose={onClose}
        width="max-w-md"
        title={
          <span className="flex flex-wrap items-center gap-2">
            {label} <StatusChip status={room.status} />
          </span>
        }
        description={room.businessType}
      >
        <div className="space-y-2" data-testid="rc-room-dialog" data-status={room.status} data-status-only>
          {room.guests.length ? (
            room.guests.map((g) => (
              <p key={g.tagCode} className="num text-[16px] font-bold text-ink" data-testid={`rc-guest-${g.tagCode}`}>
                手牌 {g.tagCode}
              </p>
            ))
          ) : (
            <p className="text-[13px] text-ink-3">{room.guestText ?? '没有客人'}</p>
          )}
          <p className="text-[12.5px] text-ink-3">康美部的账户在房态中心只看房态与客人的手牌号，能点单、挂零售与杂项。</p>
          {/* 康美部在房间里点水吧、果吧照旧（回测整改 P07） */}
          {onOrder && (
            <Button variant="primary" onClick={onOrder} data-testid="rc-room-order">
              点单
            </Button>
          )}
          {/* 康美部给房里的客人挂零售、杂项（店主 2026-11-27）：挂到手牌上，客人离店时在前厅收银台统一结账 */}
          {room.status === 'in_use' && room.guests.length > 0 && can('frontdesk.operate') && (
            <Button variant="secondary" icon={<ShoppingBag className="size-4" />} onClick={() => onAction({ kind: 'goods' })} data-testid="rc-act-goods">
              零售 / 杂项
            </Button>
          )}
          {room.status === 'in_use' && room.guests.length > 0 && <p className="text-[12.5px] text-ink-3">挂的费用记在客人手牌上，离店时在前厅收银台统一结账。</p>}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-2xl"
      title={
        <span className="flex flex-wrap items-center gap-2">
          {label} <StatusChip status={room.status} />
        </span>
      }
      description={`${room.businessType}${room.hallZone ? ` · ${room.hallZone.name}` : ''}${room.floor ? ` · ${room.floor}` : ''}${room.capacity ? ` · ${room.capacity} 人` : ''} · ${ROOM_SOURCE_LABELS[room.kind]}：${ROOM_SOURCE_HINTS[room.kind]}`}
    >
      <div className="space-y-5" data-testid="rc-room-dialog" data-status={room.status}>
        <RoomActionStatus action={stateAct} room={room} />
        <RoomActionStatus action={dispatchAct} room={room} />
        {room.merged.length > 1 && (
          <Notice
            tone="info"
            icon={<Link2 className="size-4" />}
            title={`并房：${room.merged.map((m) => m.code).join(' + ')}（主房 ${room.merged[0]!.code}）`}
            data-testid="rc-merged"
            action={
              <Button size="sm" variant="secondary" icon={<Unlink className="size-3.5" />} disabled={dispatchOff} loading={dispatchAct.busy} onClick={() => void unmerge()} data-testid="rc-unmerge">
                拆并
              </Button>
            }
          >
            只是看板与历史上连在一起，账还在各自客人的手牌上。
          </Notice>
        )}

        {room.status === 'in_use' && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px]" data-testid="rc-room-orders">
            <span className="min-w-0 flex-1">
              房内点单：
              {room.orders ? (
                <b className="num">
                  {room.orders.count} 单 · {formatYuan(room.orders.amount)}
                </b>
              ) : (
                '还没点过'
              )}
              {!can('dining.orderWater') && !can('dining.orderFruit') && (
                <span className="ml-2 text-[12px] text-ink-3">（在房间里点水吧、果吧要「在水吧下单」或「在果吧下单」权限，请找店长在「岗位权限」里开通）</span>
              )}
            </span>
            {onOrder && (
              <Button size="sm" variant="primary" onClick={onOrder} data-testid="rc-room-order">
                点单
              </Button>
            )}
            {onOrders && (
              <Button size="sm" variant="secondary" onClick={onOrders} data-testid="rc-room-orders-open">
                点单记录
              </Button>
            )}
          </div>
        )}
        {room.maintenance && (
          <Notice tone="error" icon={<Wrench className="size-4" />} title={`维修中：${room.maintenance.reason}`} data-testid="rc-maintenance-info">
            预计 {formatDateTime(room.maintenance.expectedAt)} 完成
            {new Date(room.maintenance.expectedAt).getTime() < now && <b className="text-clay">（已过预计时间）</b>} · {room.maintenance.byName} {formatDateTime(room.maintenance.at)} 设的
          </Notice>
        )}
        {room.status === 'dirty' && (
          <Notice tone="warning" icon={<Sparkles className="size-4" />} title={room.dirtySince ? `${formatDateTime(room.dirtySince)} 起待清` : '待清'} data-testid="rc-dirty-info">
            {room.dirtyOvernight && <b className="text-lake">上次的客人留宿（过夜）。</b>}
            {room.dirtyNote ? `${room.dirtyNote}。` : ''}待清的房间不能登记、不能开单；打扫好了点「清洁完成」。
          </Notice>
        )}
        {room.booking && (
          <Notice
            tone="info"
            icon={<CalendarClock className="size-4" />}
            title={`今天 ${formatTime(room.booking.startsAt)}–${formatTime(room.booking.endsAt)} 已预订：${room.booking.guest} · ${room.booking.guests} 人`}
            data-testid="rc-booking-info"
            action={
              <Button size="sm" variant="ghost" disabled={!can('booking.manage')} onClick={() => navigate('/crm/bookings')}>
                去预约看板
              </Button>
            }
          >
            {room.booking.bookingNo}。客人到店时在预约看板点「到店」；现在给别的客人用，注意别和预约的时间撞上。
          </Notice>
        )}

        {room.guests.map((g) => (
          <section key={g.visitId} className="rounded-lg border border-line px-4 py-3" data-testid={`rc-guest-${g.tagCode}`}>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="num text-[16px] font-bold text-ink">手牌 {g.tagCode}</span>
              <span className="text-[14px] font-semibold text-ink-2">{g.guest}</span>
              {g.memberGradeLabel && <Badge tone="yuzu">{g.memberGradeLabel}</Badge>}
              {g.registrationId === null && <Badge tone="neutral">钟房派进来的，没有登记单</Badge>}
              {g.kind === 'bracket' && (
                <span data-testid="rc-guest-bracket">
                  <Badge tone="lake">{REGISTRATION_KIND_LABELS.bracket}</Badge>
                </span>
              )}
            </p>
            <p className="mt-0.5 text-[12.5px] text-ink-3">
              {formatTime(g.since)} {g.registrationId === null ? '派钟' : '登记'}
              {g.sellerNo && ` · 出单员 ${g.sellerNo} ${g.sellerName}`}
              {g.overnight && ' · 过夜'}
              {g.note && ` · 备注：${g.note}`}
            </p>
            {/* 8.2.3：客人的类别、偏好与前台备注（全店刷手牌都看得到） */}
            <GuestNoteStrip visitId={g.visitId} className="mt-1.5" />
            {g.overnight && g.registrationId !== null && <OvernightPhotos room={room} guest={g} />}
            <ul className="mt-1 divide-y divide-line/70">
              {g.sessions.map((s) => (
                <SessionRow
                  key={s.id}
                  s={s}
                  now={now}
                  canDispatch={canDispatch}
                  canPost={canPost}
                  busy={clockBusy}
                  onClock={(a) => void clock(s, a)}
                  onArrive={() => onAction({ kind: 'arrive', session: s })}
                  onExtend={() => onAction({ kind: 'extend', session: s })}
                  swapLeftMin={swapLeft(s, limits, now)}
                  onSwap={() => onAction({ kind: 'swap', session: s })}
                />
              ))}
            </ul>
            {g.pending ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-ember/40 bg-ember-soft/40 px-3 py-2" data-testid={`rc-await-${g.tagCode}`}>
                <span className="min-w-0 flex-1 text-[13px]">
                  <b className="text-ember-deep">待排钟</b> · {g.pending.itemName}
                  {g.pending.quantity > 1 ? ` × ${g.pending.quantity}` : ''} · 已等 {awaitedMinutes(g.since, now)} 分钟
                </span>
                <Button size="sm" variant="primary" disabled={!canPost} onClick={() => onAction({ kind: 'assign', guest: g })} data-testid={`rc-assign-${g.tagCode}`}>
                  排技师
                </Button>
              </div>
            ) : (
              g.sessions.length === 0 && <p className="mt-1 text-[13px] text-ink-3">这位客人在这间房里没有钟了（钟被取消或转走）：可以退房。</p>
            )}
            <p className="mt-1 flex flex-wrap items-baseline justify-end gap-x-4 text-[12.5px] text-ink-3">
              <span>
                这间房 <Money cents={g.amount} className="text-[16px] font-bold text-ink" />
              </span>
              <span>
                手牌账单 <Money cents={g.billAmount} className="font-semibold text-ink-2" />
              </span>
            </p>
          </section>
        ))}
        {room.usage && (
          <section className="rounded-lg border border-line px-4 py-3" data-testid="rc-usage">
            <p className="flex flex-wrap items-center gap-x-2">
              <span className="num text-[16px] font-bold text-ink">手牌 {room.usage.tagCode}</span>
              <span className="text-[14px] text-ink-2">
                {room.usage.guests} 人 · {formatTime(room.usage.openedAt)} 开单，已用 {elapsedText(room.usage.openedAt, now)}
              </span>
            </p>
            <p className="mt-0.5 text-[12.5px] text-ink-3">
              {room.usage.usageNo}
              {room.usage.note && ` · ${room.usage.note}`}
              {room.usage.pricing ? (
                <>
                  {' '}
                  · 按现在结束约 <Money cents={usageEstimate(usageMinutes, room.usage.pricing)} className="text-[16px] font-bold text-ink" />
                </>
              ) : (
                ' · 这个业态没设计费，结束不收房费'
              )}
            </p>
          </section>
        )}
        {clockError && <Notice tone="error" title={clockError} />}

        <div className="flex flex-wrap gap-2" data-testid="rc-actions">
          {/* 休息大厅的床位也能登记（FT-16） */}
          {(room.kind === 'service' || (room.kind === 'hall' && lobby)) && (room.status === 'free' || room.status === 'booked') && (
            <Button
              variant="primary"
              icon={<DoorOpen className="size-4" />}
              className="h-11"
              disabled={!canPost}
              onClick={() => onAction({ kind: 'register', join: false })}
              data-testid="rc-act-register"
            >
              登记
            </Button>
          )}
          {/* 虫洞（FT-18）：没人的下单，有人的离开；清洁时段里是待清，不能下单 */}
          {room.wormhole && (room.status === 'free' || room.status === 'booked' || room.status === 'in_use') && (
            <Button
              variant="primary"
              icon={<DoorOpen className="size-4" />}
              className="h-11"
              disabled={!can('frontdesk.operate')}
              onClick={() => onAction({ kind: 'wormhole' })}
              data-testid="rc-act-wormhole"
            >
              {room.wormhole.stay ? '客人离开' : '虫洞下单'}
            </Button>
          )}
          {/* 同一工位加项目（FT-14）、零售与杂项（FT-17）、足浴房点餐（FT-17；8.2.37 起在点单面板的「餐饮」页签里点，不跳到餐饮板块） */}
          {room.status === 'in_use' && room.guests.some((g) => g.registrationId !== null) && (
            <Button variant="secondary" icon={<Plus className="size-4" />} className="h-11" disabled={!canPost} onClick={() => onAction({ kind: 'add_item' })} data-testid="rc-act-add-item">
              加项目
            </Button>
          )}
          {room.status === 'in_use' && room.guests.length > 0 && (
            <Button
              variant="secondary"
              icon={<ShoppingBag className="size-4" />}
              className="h-11"
              disabled={!can('frontdesk.operate')}
              onClick={() => onAction({ kind: 'goods' })}
              data-testid="rc-act-goods"
            >
              零售 / 杂项
            </Button>
          )}
          {room.status === 'in_use' && room.guests.length > 0 && room.businessType.includes('足浴') && (
            <Button variant="secondary" icon={<UtensilsCrossed className="size-4" />} className="h-11" disabled={!onDining} onClick={onDining} data-testid="rc-act-dining">
              点餐
            </Button>
          )}
          {room.kind === 'party' && (room.status === 'free' || room.status === 'booked') && (
            <Button variant="primary" icon={<DoorOpen className="size-4" />} className="h-11" disabled={!canUsage} onClick={() => onAction({ kind: 'usage_open' })} data-testid="rc-act-usage-open">
              开单
            </Button>
          )}
          {room.usage && (
            <>
              <Button
                variant="primary"
                icon={<Square className="size-4" />}
                className="h-11"
                disabled={!canUsage}
                onClick={() => onAction({ kind: 'usage_close', mode: 'end' })}
                data-testid="rc-act-usage-end"
              >
                {room.usagePriced ? '结束计费' : '结束使用'}
              </Button>
              <Button variant="ghost" className="h-11" disabled={!canUsage} onClick={() => onAction({ kind: 'usage_close', mode: 'cancel' })} data-testid="rc-act-usage-cancel">
                撤单
              </Button>
            </>
          )}
          {room.kind === 'service' && room.status === 'in_use' && (
            <>
              {registered && (
                <Button variant="primary" icon={<DoorOpen className="size-4" />} className="h-11" disabled={dispatchOff} onClick={() => onAction({ kind: 'checkout' })} data-testid="rc-act-checkout">
                  退房
                </Button>
              )}
              <Button variant="secondary" icon={<Shuffle className="size-4" />} className="h-11" disabled={dispatchOff} onClick={() => onAction({ kind: 'move' })} data-testid="rc-act-move">
                换房
              </Button>
              {/* FT-09：开房后限时内撤房（不收费） */}
              {revokeMin > 0 && (
                <Button variant="ghost" icon={<Undo2 className="size-4" />} className="h-11" disabled={dispatchOff} onClick={() => onAction({ kind: 'revoke' })} data-testid="rc-act-revoke">
                  撤房<span className="num ml-1 text-[12px] text-ink-3">剩 {revokeMin} 分</span>
                </Button>
              )}
              {/* 休息大厅不同房加人、不并房（重做第五批，PC24） */}
              {!lobby && (
                <Button
                  variant="secondary"
                  icon={<UserPlus className="size-4" />}
                  className="h-11"
                  disabled={!canPost}
                  onClick={() => onAction({ kind: 'register', join: true })}
                  data-testid="rc-act-join"
                >
                  同房加人
                </Button>
              )}
            </>
          )}
          {(room.kind === 'service' || room.kind === 'party') && !lobby && room.status === 'in_use' && room.merged.length <= 1 && (
            <Button variant="secondary" icon={<Link2 className="size-4" />} className="h-11" disabled={dispatchOff} onClick={() => onAction({ kind: 'merge' })} data-testid="rc-act-merge">
              并房
            </Button>
          )}
          {/* FT-19：补录漏开的单、手工单（值班经理及以上） */}
          {room.kind === 'service' && room.status !== 'maintenance' && (
            <Button variant="secondary" icon={<FilePlus2 className="size-4" />} className="h-11" disabled={!canBackfill} onClick={() => onAction({ kind: 'backfill' })} data-testid="rc-act-backfill">
              补单
            </Button>
          )}
          {room.status === 'dirty' && (
            <Button
              variant="primary"
              icon={<CircleCheck className="size-4" />}
              className="h-11"
              disabled={stateOff}
              loading={stateAct.busy}
              onClick={() => void cleaned()}
              data-testid="rc-act-cleaned"
            >
              清洁完成
            </Button>
          )}
          {(room.status === 'free' || room.status === 'booked') && (
            <Button variant="secondary" icon={<Sparkles className="size-4" />} className="h-11" disabled={stateOff} onClick={() => onAction({ kind: 'dirty' })} data-testid="rc-act-dirty">
              标为待清
            </Button>
          )}
          {room.status === 'maintenance' ? (
            <>
              <Button variant="primary" icon={<CircleCheck className="size-4" />} className="h-11" disabled={stateOff} onClick={() => onAction({ kind: 'restore' })} data-testid="rc-act-restore">
                恢复
              </Button>
              <Button
                variant="secondary"
                icon={<Timer className="size-4" />}
                className="h-11"
                disabled={stateOff}
                onClick={() => onAction({ kind: 'maintenance' })}
                data-testid="rc-act-maintenance-edit"
              >
                改维修信息
              </Button>
            </>
          ) : (
            room.status !== 'in_use' && (
              <Button variant="secondary" icon={<Wrench className="size-4" />} className="h-11" disabled={stateOff} onClick={() => onAction({ kind: 'maintenance' })} data-testid="rc-act-maintenance">
                维修
              </Button>
            )
          )}
        </div>
        {(!canDispatch || !canHousekeep) && (
          <p className="text-[12.5px] text-ink-3">
            灰的按钮是当前岗位没有权限：登记、换房、退房、并房要「钟房派钟」，标待清、清洁完成、维修、恢复要「客房打扫、维修」，派对房开单要「客房入住、退房」。
          </p>
        )}

        <section>
          <SectionTitle className="mb-1">
            <span className="flex items-center gap-1.5">
              <History className="size-4" /> 房间历史
            </span>
          </SectionTitle>
          <HistoryList spaceId={room.spaceId!} />
        </section>
      </div>
    </Dialog>
  );
}

/**
 * 过夜客人的留宿确认单（福田店 FT-03）：选填，不挡开房，可以开房以后补传——写明「已上传 N 张」或「待补传」，点「拍照上传」传一张
 * （照片在浏览器里压缩，经通用附件传上去，再挂到这位客人的登记单上）
 */
function OvernightPhotos({ room, guest: g }: { room: RoomCard; guest: RoomGuestView }) {
  const can = useCan();
  const toast = useToast();
  const refresh = useRefreshRoomCenter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allowed = can('technician.dispatch') || can('frontdesk.operate') || can('room.housekeep');
  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const att = await uploadPhoto(file, `留宿确认单-${g.tagCode}.jpg`);
      const board = await api.post<RoomCenterBoard>(roomUrl(room.spaceId!, 'overnight-photo'), { registrationId: g.registrationId, attachmentId: att.id });
      refresh(board);
      toast({ tone: 'success', title: `手牌 ${g.tagCode} 的留宿确认单已上传` });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const n = g.overnightPhotos.length;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-paper-2 px-3 py-2 text-[13px]" data-testid={`rc-overnight-photos-${g.tagCode}`}>
      <span className="font-semibold">留宿确认单：</span>
      <span className={n ? 'font-bold text-pine' : 'font-bold text-clay'} data-testid="rc-overnight-photo-state">
        {n ? `已上传 ${n} 张` : '待补传'}
      </span>
      {g.overnightPhotos.map((p) => (
        <a key={p.id} href={p.url} target="_blank" rel="noreferrer" className="block size-10 overflow-hidden rounded border border-line" aria-label="看留宿确认单">
          {p.thumbUrl ? <img src={p.thumbUrl} alt="留宿确认单" className="size-full object-cover" /> : <span className="text-[12px]">照片</span>}
        </a>
      ))}
      <label
        className={cn('ml-auto inline-flex h-9 cursor-pointer items-center gap-1 rounded-lg border border-line-strong px-3 font-semibold', (!allowed || busy) && 'pointer-events-none opacity-50')}
      >
        <Camera className="size-4" /> {busy ? '上传中…' : n ? '再传一张' : '拍照上传'}
        <input
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          disabled={!allowed || busy}
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            e.target.value = '';
          }}
          data-testid="rc-overnight-photo-input"
        />
      </label>
      {error && <p className="w-full text-[12.5px] text-clay">{error}</p>}
    </div>
  );
}
