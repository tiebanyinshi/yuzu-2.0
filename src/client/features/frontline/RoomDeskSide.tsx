/**
 * 前端线第二波：房态新版右栏的几块（只管显示；动作都在 RoomDeskPage 里，按钮等于按对应的键）。
 * 需求方 2026-11-30 定：点房间以后详情在右栏常驻，不弹窗。
 * 8.3.23 补（照柚子旧版房间详情）：每位客人的会员档阶、登记备注、客人偏好与前台备注；派对房的人数、备注；房内点单几单多少钱。
 * 8.3.23 第二批（docs/FRONTLINE_ROOMS.md 第 2.10 节）：预订一行带「去预约看板」，房间历史看全部、带日期，到房核对异常点房号选中那间，
 * 「结果待确认」的「去处理」那一笔（ResumeBox）；房间卡片那一片（RoomGrid）也从 RoomDeskPage 挪到这里。
 */
import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ChevronRight } from 'lucide-react';
import type { BookingDetail } from '@shared/bookings';
import type { BoardTechnician } from '@shared/clockroom';
import type { ImageRef } from '@shared/requests';
import { ROOM_STATUS_LABELS, asksOvernight, elapsedText, type RoomCard as Room, type RoomCenterBoard, type RoomGuestView, type RoomTagAlert } from '@shared/room-center';
import { CALL_TYPE_LABELS } from '@shared/technicians';
import { CLEAN_MODE_LABELS, CREDIT_KIND_LABELS, creditText, vipText } from '@shared/room-center-1211';
import { cn, formatDateTime, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Badge, Kbd, Notice } from '../../components/ui';
import { GuestNoteStrip } from '../frontdesk/guest';
import { NightPick } from './NightPick';
import { NightSlipLine } from './NightSlip';
import { GUEST_LABEL } from './roomDeskGuest';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { useRoomHistory } from './roomQueries';
import { RoomCard } from './RoomCard';
import { bookingFits, type ResumeAt } from './roomDeskMerge';
import { capacityText } from './roomDeskCrm';
import { DIRTY_LATE_MINUTES, awaitingOf, minutesSince, overdueOf, roomName, sessionText, sessionsOf, techLabel, type DeskKey, type GuestSession } from './roomDeskModel';

const box = 'rounded-[14px] border border-line bg-card px-4 py-3';

/** 「刚刚」：上一件事做完去了哪，留 2 分钟，点它回到那间房 */
export function RecentBox({ text, onClick }: { text: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="tap relative rounded-[14px] border border-yuzu bg-yuzu-soft/40 px-4 py-2.5 text-left" data-testid="room-recent">
      <span className="text-[12px] font-semibold text-yuzu-deep">刚刚</span>
      <span className="mt-0.5 block text-[13px] text-ink">{text}</span>
    </button>
  );
}

type OrderRow = {
  k: string;
  v: string;
  ok: boolean;
  /** 店主 2026-12-12：点一下开弹窗点选（项目、房间两行；敲字照旧） */
  pick?: () => void;
  head?: boolean;
  night?: { on: boolean; set: (on: boolean) => void };
  /** 滑动开关（店主 2026-12-12：VIP 队列），v 写在开关右边；label 给读屏，kbd 是同样能切换的键 */
  toggle?: { on: boolean; set: (on: boolean) => void; label: string; kbd: string };
};

/** 滑动开关：开是松林绿、圆钮在右，关是灰底、圆钮在左；点一下切换（role=switch，空格、回车照按钮的规矩） */
function SlideSwitch({ on, onChange, label, testId }: { on: boolean; onChange: (on: boolean) => void; label: string; testId: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cn(
        'tap relative inline-flex h-6 w-11 shrink-0 touch-manipulation items-center rounded-full border p-0.5 transition-colors duration-150',
        on ? 'border-pine bg-pine' : 'border-line-strong bg-paper-3',
      )}
      data-testid={testId}
    >
      <span className={cn('size-4.5 rounded-full bg-card shadow-sm transition-transform duration-150 ease-out', on ? 'translate-x-5' : 'translate-x-0')} aria-hidden />
    </button>
  );
}

/**
 * 「这一单 · 安排项目」：手牌、项目、房间、技师、出单几行，现在缺哪一样那一行亮着。
 * 店主 2026-12-10：客人的信息（head 的几行：手牌、入场；偏好与风险；这次的消费、前台备注）合成一块放在最上面，另一个底色，和下面的安排分开
 */
export function OrderBox({
  rows,
  need,
  at,
  note,
  visitId,
  guest,
  nightSlip,
  children,
}: {
  /** pick：这一行点一下开弹窗点选（项目、房间，店主 2026-12-12）；night：「过夜」一行的两个按钮（店主 2026-12-10）；toggle：滑动开关（VIP 队列，店主 2026-12-12）；head：客人信息，放在最上面那一块 */
  rows: OrderRow[];
  /** 选了过夜时接在「过夜」一行下面的留夜确认单（店主 2026-12-11，选填） */
  nightSlip?: ReactNode;
  need: string | null;
  /** 现在在哪一步（CRM 房态 P01 需求 7：Esc 退回到的那一步也高亮，填过的照样显示） */
  at?: string | null;
  note?: ReactNode;
  /** 这一单的客人：客人的类别、偏好与前台备注（8.3.23，柚子旧版派钟框也显示） */
  visitId?: number;
  /** 客人信息块里接在手牌、入场后面的（这次的消费与前台备注） */
  guest?: ReactNode;
  children?: ReactNode;
}) {
  const head = rows.filter((r) => r.head);
  return (
    <div className="rounded-[14px] border border-pine bg-card px-4 py-3" data-testid="room-order">
      <h2 className="text-[15px] font-bold">这一单 · 安排项目</h2>
      {(head.length > 0 || guest) && (
        <section className="mt-2 grid gap-1 rounded-lg border border-line bg-paper-2 px-3 py-2 text-[13px]" aria-label="客人信息" data-testid="room-order-guest">
          {head.map((r) => (
            <p key={r.k} className="flex gap-2" data-testid={`room-order-${r.k}`}>
              <span className={GUEST_LABEL}>{r.k}</span>
              <span className="min-w-0 flex-1 text-ink">{r.v}</span>
            </p>
          ))}
          <GuestNoteStrip visitId={visitId} remarks={!guest} className="my-0.5" />
          {guest}
        </section>
      )}
      <ul className="mt-2 grid gap-1 text-[13px]">
        {rows
          .filter((r) => !r.head)
          .map((r) => (
            <Fragment key={r.k}>
              <li
                className={cn('flex gap-3 rounded-md px-2 py-1', (!r.ok && need === r.k) || at === r.k ? 'bg-yuzu-soft/50 font-semibold' : '')}
                data-testid={`room-order-${r.k}`}
                aria-current={at === r.k ? 'step' : undefined}
              >
                <span className="w-10 shrink-0 text-ink-3">{r.k}</span>
                {r.toggle ? (
                  <span className="-my-0.5 flex min-w-0 flex-1 items-center gap-2">
                    <SlideSwitch on={r.toggle.on} onChange={r.toggle.set} label={r.toggle.label} testId={`room-order-${r.k}-switch`} />
                    <span className={cn('min-w-0 flex-1', r.toggle.on ? 'font-semibold text-pine' : 'text-ink-2')}>{r.v}</span>
                    <span className="shrink-0 text-[12px] text-ink-3">{r.toggle.kbd}</span>
                  </span>
                ) : r.night ? (
                  <span className="-my-0.5 flex min-w-0 flex-1 items-center justify-between gap-2">
                    <NightPick value={r.night.on} onChange={r.night.set} label="这一单过夜" small testId="room-order-night" />
                    <span className="shrink-0 text-[12px] text-ink-3">F5</span>
                  </span>
                ) : r.pick ? (
                  <button
                    type="button"
                    onClick={r.pick}
                    aria-label={`${r.k}：${r.v}。点开按分类选`}
                    className="tap relative -my-0.5 flex min-w-0 flex-1 touch-manipulation items-start justify-between gap-2 rounded px-1 py-0.5 text-left transition-colors hover:bg-paper-2"
                    data-testid={`room-order-${r.k}-pick`}
                  >
                    <span className={cn('min-w-0', r.ok ? 'text-ink' : 'text-ink-3')}>{r.v}</span>
                    <span className="flex shrink-0 items-center gap-0.5 text-[12px] font-semibold text-pine">
                      点选
                      <ChevronRight className="size-3.5" aria-hidden />
                    </span>
                  </button>
                ) : (
                  <span className={cn('min-w-0 flex-1', r.ok ? 'text-ink' : 'text-ink-3')}>{r.v}</span>
                )}
              </li>
              {r.night?.on && nightSlip && <li className="pr-2 pb-1 pl-15">{nightSlip}</li>}
            </Fragment>
          ))}
      </ul>
      {note && <p className="mt-2 text-[12px] text-ink-3">{note}</p>}
      {children}
    </div>
  );
}

/** 选中这间房的详情：房名、状态、一句说明、房里每一个钟、一排动作按钮（写着键，用不了的是灰的） */
/** 一单下面的小按钮（换房、换技师、换项目）：用不了的照样列出来、置灰，鼠标移上去写原因 */
function OrderAct({ label, title, off = false, onClick, testId }: { label: string; title: string; off?: boolean; onClick: () => void; testId: string }) {
  return (
    <button
      type="button"
      disabled={off}
      title={title}
      onClick={onClick}
      className="tap relative h-7 rounded-md border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 transition-colors hover:border-pine hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
      data-testid={testId}
    >
      {label}
    </button>
  );
}

export function RoomDetailBox({
  room,
  now,
  dispatchedAt,
  acts,
  showMoney,
  canBook,
  onOvernight,
  overnightBusy = false,
  onNightSlip,
  orderActs,
  children,
}: {
  room: Room;
  now: number;
  dispatchedAt: (sessionId: number) => string | null;
  /** 第二份文档需求 8：在详情里直接切换这位客人过夜 / 不过夜（登记了的、技师房的客人；没有权限的不给） */
  onOvernight?: (g: RoomGuestView) => void;
  overnightBusy?: boolean;
  /** 店主 2026-12-11：过夜的客人补传留夜确认单（传好的那张挂到这位客人的登记单上）；没有权限的不给，只看 */
  onNightSlip?: (g: RoomGuestView, photo: ImageRef) => Promise<void>;
  /**
   * 第二份文档需求 6（店主 2026-12-09）：每一单（还没做完的钟）下面直接有「换房、换技师、换项目」，不用先记 F7、F4、回车菜单；
   * 走的还是原来那三个动作（换房查重房与预约、换技师有时限、换项目重算价格与时长，都留操作记录）。没有派钟权限的不给
   */
  orderActs?: { move: (x: GuestSession) => void; swap: (x: GuestSession) => void; change: (x: GuestSession) => void; swapLeft: (x: GuestSession) => number };
  acts: { key: string; name: string; on: boolean; why?: string; run?: () => void }[];
  showMoney: boolean;
  /** 能不能去预约看板（「预约派对房、客房」权限 booking.manage，照旧版房间详情） */
  canBook: boolean;
  children?: ReactNode;
}) {
  const overdue = overdueOf(room, now);
  const dirtyMin = room.dirtySince ? minutesSince(room.dirtySince, now) : 0;
  const mLate = room.maintenance ? minutesSince(room.maintenance.expectedAt, now) : 0;
  const mOver = !!room.maintenance && new Date(room.maintenance.expectedAt).getTime() < now;
  return (
    <div className={box} data-testid="room-detail">
      <div className="flex items-baseline gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-bold">{roomName(room)}</h2>
        <span className={cn('text-[13px] font-bold', overdue || mOver ? 'text-clay' : 'text-ink-2')} data-testid="room-detail-status">
          {overdue ? '下钟超时' : mOver ? '维修超时' : ROOM_STATUS_LABELS[room.status]}
        </span>
      </div>
      <p className="text-[12px] text-ink-3">{[room.businessType, room.floor ? `${room.floor} 楼` : '', capacityText(room) ?? ''].filter(Boolean).join(' · ')}</p>
      <ul className="mt-1.5 grid gap-1 text-[12.5px] text-ink-2">
        {room.status === 'dirty' && (
          <li className={cn(dirtyMin >= DIRTY_LATE_MINUTES && 'font-semibold text-clay')}>
            待清{room.dirtySince ? `，空出来 ${elapsedText(room.dirtySince, now)}${dirtyMin >= DIRTY_LATE_MINUTES ? `（超过 ${DIRTY_LATE_MINUTES} 分钟）` : ''}` : ''}
            {room.dirtyNote ? ` · ${room.dirtyNote}` : ''}
            {room.dirtyOvernight ? ' · 上次的客人留宿' : ''}
          </li>
        )}
        {/* 房态优化需求 7：待清房指派给了谁（输 qs 指派 / 改派，清洁完成自动结束） */}
        {room.status === 'dirty' && room.cleanTask !== undefined && (
          <li data-testid="room-detail-clean">
            {room.cleanTask
              ? `清扫：${room.cleanTask.assigneeName}（${CLEAN_MODE_LABELS[room.cleanTask.mode]}，${formatTime(room.cleanTask.assignedAt)} ${room.cleanTask.assignedByName} 派的）`
              : '清扫：还没指派（输 qs 指派，或上面「一键分配」）'}
          </li>
        )}
        {room.maintenance && (
          <li className={cn(mOver && 'font-semibold text-clay')}>
            维修：{room.maintenance.reason} · 预计 {formatTime(room.maintenance.expectedAt)} 修好{mOver ? `（已经过了 ${mLate} 分钟）` : ''} · {room.maintenance.byName} 报的
          </li>
        )}
        {room.booking && (
          <li data-testid="room-detail-booking">
            今天 {formatTime(room.booking.startsAt)}–{formatTime(room.booking.endsAt)} 已预订：{room.booking.guest} · {room.booking.guests} 人 · {room.booking.bookingNo}。
            客人到店时在预约看板点「到店」；现在给别的客人用，注意别和预约的时间撞上。
            {canBook ? (
              <Link to="/crm/bookings" className="ml-1 font-semibold text-pine underline-offset-2 hover:underline" data-testid="room-detail-booking-go">
                去预约看板
              </Link>
            ) : (
              <span className="ml-1 text-ink-3">（去预约看板要「预约派对房、客房」权限）</span>
            )}
          </li>
        )}
        {room.usage && (
          <li data-testid="room-detail-usage">
            开单计时：手牌 {room.usage.tagCode} · {room.usage.guests} 人 · {formatTime(room.usage.openedAt)} 开单，已用 {elapsedText(room.usage.openedAt, now)} · {room.usage.usageNo}
            {room.usage.note ? ` · 备注：${room.usage.note}` : ''}
          </li>
        )}
        {room.hotel && room.status === 'in_use' && <li>入住：{room.guestText ?? ''}</li>}
        {room.guests.map((g) => (
          <li key={`guest-${g.visitId}`} data-testid={`room-detail-guest-${g.tagCode}`}>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-semibold text-ink">
                手牌 {g.tagCode}
                {/* 散客没有名字时服务端的 guest 就是「手牌 X」：手牌只写一次（第二份文档需求 2） */}
                {g.guest && g.guest !== `手牌 ${g.tagCode}` ? ` · ${g.guest}` : ''}
              </span>
              {g.memberGradeLabel && <Badge tone="yuzu">{g.memberGradeLabel}</Badge>}
              {g.vip && (
                <span data-testid={`room-detail-vip-${g.tagCode}`}>
                  <Badge tone="ember" className="font-bold">
                    {vipText({ vip: true, vipLevel: g.vipLevel ?? 0 })}
                  </Badge>
                </span>
              )}
              {g.note && <span>备注：{g.note}</span>}
              {onOvernight && g.registrationId !== null && g.kind !== 'rest' && asksOvernight(room.kind, room.businessType) && (
                <span className="ml-auto">
                  <NightPick value={g.overnight} onChange={() => onOvernight(g)} disabled={overnightBusy} small label={`手牌 ${g.tagCode} 过夜`} testId={`room-detail-overnight-${g.tagCode}`} />
                </span>
              )}
            </span>
            {/* 房态优化需求 3：提成人、扩钟人（输 tc 填、改，改的留痕） */}
            {!!g.credits?.length && (
              <span className="mt-0.5 block text-[12.5px]" data-testid={`room-detail-credits-${g.tagCode}`}>
                {g.credits.map((c) => `${CREDIT_KIND_LABELS[c.kind]} ${creditText(c)}${c.changes ? `（改过 ${c.changes} 次）` : ''}`).join(' · ')}
              </span>
            )}
            <GuestNoteStrip visitId={g.visitId} className="mt-1" />
            {g.overnight && g.registrationId !== null && (
              <NightSlipLine photos={g.overnightPhotos} onAdd={onNightSlip ? (photo) => onNightSlip(g, photo) : undefined} testId={`room-detail-slip-${g.tagCode}`} />
            )}
          </li>
        ))}
        {awaitingOf(room).map((g) => (
          <li key={`await-${g.visitId}`} className="rounded-md bg-paper-2 px-2 py-1.5" data-testid="room-detail-await">
            <span className="font-semibold text-ink">
              手牌 {g.tagCode} · {g.pending!.itemName}
              {g.pending!.quantity > 1 ? ` × ${g.pending!.quantity}` : ''}
            </span>
            <span className={cn('block', minutesSince(g.since, now) >= 30 && 'font-semibold text-clay')}>候排：已等 {minutesSince(g.since, now)} 分钟，有空闲技师按 F9 或回车排技师</span>
          </li>
        ))}
        {sessionsOf(room).map(({ g, s }) => {
          const st = sessionText(s, now, dispatchedAt(s.id));
          return (
            <li key={s.id} className="rounded-md bg-paper-2 px-2 py-1.5" data-testid={`room-detail-session-${s.id}`}>
              <span className="font-semibold text-ink">
                手牌 {g.tagCode} · {s.itemName}
                {s.clocks > 1 ? ` · ${s.clocks} 钟` : ''}
                {g.overnight ? ' · 过夜' : ''}
                {g.kind === 'bracket' ? ' · 括单' : g.kind === 'rest' ? ' · 休息' : ''}
              </span>
              <span className={cn('block', st.late && 'font-semibold text-clay')}>
                {CALL_TYPE_LABELS[s.callType]} {s.techName} · {st.text}
                {showMoney ? (
                  <>
                    {' · '}
                    <Money cents={s.amount} />
                  </>
                ) : null}
                {g.sellerNo ? ` · 出单 ${g.sellerNo}` : ''}
              </span>
              {orderActs && room.status === 'in_use' && s.status !== 'done' && (
                <span className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label={`手牌 ${g.tagCode} ${s.itemName}的操作`}>
                  <OrderAct
                    label="换房"
                    title={room.guests.length > 1 ? '只换这一位，钟和计时不变' : '整间一起换，钟和计时不变'}
                    onClick={() => orderActs.move({ g, s })}
                    testId={`room-detail-move-${s.id}`}
                  />
                  <OrderAct
                    label="换技师"
                    title={orderActs.swapLeft({ g, s }) > 0 ? '轮钟或点一位；金额不变，回到「已派」' : '超过换技师的时限了：先退这个项目再重新安排'}
                    off={orderActs.swapLeft({ g, s }) <= 0}
                    onClick={() => orderActs.swap({ g, s })}
                    testId={`room-detail-swap-${s.id}`}
                  />
                  <OrderAct label="换项目" title="换成别的项目，按新项目重算价格与时长" onClick={() => orderActs.change({ g, s })} testId={`room-detail-change-${s.id}`} />
                </span>
              )}
            </li>
          );
        })}
        {/* 8.3.57 FL3（房2）排队的钟：已挂在手牌上，前一个下钟时派 */}
        {room.guests.flatMap((g) =>
          g.queued.map((q) => (
            <li key={`q${q.id}`} className="rounded-md bg-paper-2 px-2 py-1.5" data-testid={`room-detail-queued-${q.id}`}>
              <span className="font-semibold text-ink">
                手牌 {g.tagCode} · 排队 · {q.itemName}
                {q.quantity > 1 ? ` · ${q.quantity} 钟` : ''}
              </span>
              <span className={cn('block', q.holdReason && 'font-semibold text-clay')}>
                {q.techNo ? `${q.techNo} 号 ${q.techName}接着做` : '到时候按轮钟派'}
                {q.afterSessionNo ? ` · 排在 ${q.afterSessionNo} 后面` : ''}
                {q.holdReason ? ` · 没派成：${q.holdReason}` : ''}
                {showMoney ? (
                  <>
                    {' · '}
                    <Money cents={q.amount} />
                  </>
                ) : null}
              </span>
            </li>
          )),
        )}
        {room.status === 'in_use' && room.orders && (
          <li data-testid="room-detail-orders">
            房内点单：{room.orders.count} 单
            {showMoney ? (
              <>
                {' · '}
                <Money cents={room.orders.amount} />
              </>
            ) : null}
            （输 dj 看记录）
          </li>
        )}
        {showMoney && room.amount !== null && room.amount > 0 && (
          <li>
            这间房现在的消费 <Money cents={room.amount} />
          </li>
        )}
      </ul>
      <div className="mt-2 flex flex-wrap gap-1.5" data-testid="room-acts">
        {acts.map((a) => (
          <button
            key={a.key}
            type="button"
            title={a.on ? undefined : a.why}
            onClick={() => (a.run ? a.run() : window.dispatchEvent(new KeyboardEvent('keydown', { key: a.key, bubbles: true })))}
            className={cn(
              'tap relative flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold',
              a.on ? 'text-ink-2 hover:border-line-strong' : 'text-ink-4',
            )}
          >
            <Kbd>{a.key}</Kbd> {a.name}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

/** 没选房间、没在安排时的说明 */
export function IdleBox() {
  return (
    <div className="rounded-[14px] border border-dashed border-line-strong px-4 py-3 text-[12.5px] text-ink-3" data-testid="room-idle">
      <p className="font-semibold text-ink-2">刷手牌开始安排</p>
      <p className="mt-1">在底部输入框刷手牌（或敲牌号），再敲项目名或首字母；选房间、按轮钟定技师，回车派钟。技师到房以后选中那间按 F5 到房核对（技师填客人的手牌号）开始计时，做完再按 F5 下钟。</p>
    </div>
  );
}

/** 技师牌（按轮钟顺序，各工种分队）：钟房调度、楼面主管看。memo：敲字重画页面时不跟着重画（props 稳定时），读卡器的字间隔不被拉长 */
export const TechBox = memo(function TechBox({
  techs,
  now,
  plannedEnd,
  vipSessions,
}: {
  techs: BoardTechnician[];
  now: number;
  plannedEnd: (sessionId: number) => string | null;
  /** 房态优化需求 6：在做 VIP 队列客人的钟（技师牌上标 VIP） */
  vipSessions?: ReadonlySet<number>;
}) {
  const on = techs.filter((t) => t.position !== null);
  const kinds = [...new Set(on.map((t) => t.kind.trim() || '未分工种'))];
  return (
    <div className={box} data-testid="room-techs">
      <h2 className="text-[13px] font-bold">技师牌（按轮钟顺序）</h2>
      {kinds.map((k) => (
        <div key={k} className="mt-1">
          {kinds.length > 1 && <p className="text-[12px] font-semibold text-ink-3">{k}</p>}
          <ul className="grid gap-0.5 text-[12.5px] text-ink-2">
            {on
              .filter((t) => (t.kind.trim() || '未分工种') === k)
              .sort((a, b) => a.position! - b.position!)
              .slice(0, 8)
              .map((t) => {
                const end = t.busy?.status === 'serving' ? plannedEnd(t.busy.sessionId) : null;
                const left = end ? Math.round((new Date(end).getTime() - now) / 60_000) : null;
                return (
                  <li key={t.id} className="flex gap-2">
                    <span className="num w-5 text-ink-3">{t.position}</span>
                    <span className="min-w-0 flex-1 truncate">
                      {techLabel(t)}
                      {t.busy && vipSessions?.has(t.busy.sessionId) && (
                        <span className="ml-1 rounded bg-ember-soft px-1 text-[12px] font-bold text-ember" data-testid={`tech-vip-${t.techNo}`}>
                          VIP
                        </span>
                      )}
                    </span>
                    <span className={t.busy ? (left !== null && left < 0 ? 'text-clay' : 'text-yuzu-deep') : t.state === 'rest' ? 'text-ink-3' : 'text-pine'}>
                      {t.busy
                        ? t.busy.status === 'serving'
                          ? left === null
                            ? '在钟上'
                            : left >= 0
                              ? `还要 ${left} 分钟`
                              : `超时 ${-left} 分钟`
                          : '派了还没到房'
                        : t.state === 'rest'
                          ? '暂离'
                          : '空闲'}
                    </span>
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
      {!on.length && <p className="mt-1 text-[12.5px] text-ink-3">现在没有技师在牌上（上牌在钟房）</p>}
    </div>
  );
});

const roomLink = 'tap relative font-bold text-ink underline underline-offset-2 hover:text-pine';

/** 到房核对的异常（技师填的手牌号对不上），前台核实后点「已处理」；点房号选中那间（照旧版房态） */
export function TagAlertsBar({ alerts, onOpen, onHandle, busyId }: { alerts: RoomTagAlert[]; onOpen: (spaceId: number | null) => void; onHandle: (a: RoomTagAlert) => void; busyId: number | null }) {
  if (!alerts.length) return null;
  return (
    <div className="max-h-[168px] shrink-0 overflow-y-auto border-b border-line bg-clay/10 px-4 py-2 text-[12.5px]" data-testid="room-tag-alerts">
      <p className="font-bold text-clay">到房核对异常 {alerts.length} 条：手牌号对不上，没有开始计时，请前台核实</p>
      <ul className="mt-1 grid gap-1">
        {alerts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2 text-ink-2">
            <span className="min-w-0 flex-1">
              <button type="button" onClick={() => onOpen(a.spaceId)} className={roomLink} data-testid={`room-tag-alert-room-${a.id}`}>
                {a.room}
              </button>{' '}
              · {a.techNo} 号 {a.techName} 填了「{a.enteredTag}」，钟单是手牌 {a.expectedTag}（{a.sessionNo}）
              <span className="text-ink-3">
                {' '}
                · {formatTime(a.at)} {a.staffName}
              </span>
            </span>
            <button
              type="button"
              disabled={busyId === a.id}
              onClick={() => onHandle(a)}
              className="tap relative h-8 rounded-full border border-line bg-card px-3 font-semibold text-ink-2 hover:border-line-strong disabled:text-ink-4"
              data-testid={`room-tag-alert-${a.id}`}
            >
              已处理
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 候排超过提醒时间的房间（照旧版房态）：点房号选中那间 */
export function AwaitLateBar({ rooms, minutes, vipMinutes = 0, onOpen }: { rooms: Room[]; minutes: number; vipMinutes?: number; onOpen: (key: string) => void }) {
  if (!rooms.length) return null;
  const vip = vipMinutes > 0 && rooms.some((r) => awaitingOf(r).some((g) => g.vip));
  return (
    <p className="shrink-0 border-b border-line bg-ember/10 px-4 py-1.5 text-[12.5px] font-semibold text-ember-deep" data-testid="room-await-late">
      {rooms.length} 间房候排超过{vip ? `提醒时间（VIP ${vipMinutes} 分钟${minutes > 0 ? `，其余 ${minutes} 分钟` : ''}）` : ` ${minutes} 分钟`}：
      {rooms.map((r, i) => (
        <span key={r.key}>
          {i > 0 && '、'}
          <button type="button" onClick={() => onOpen(r.key)} className={roomLink}>
            {roomName(r)}
          </button>
        </span>
      ))}
    </p>
  );
}

/** 底部一排可以点的快捷键按钮：点了等于按那个键（memo：keys 是常量，敲字时不重画） */
export const KeyButtons = memo(function KeyButtons({ keys }: { keys: DeskKey[] }) {
  return (
    <div className="mt-2 hidden flex-wrap items-center gap-1.5 md:flex" data-testid="room-fkeys">
      {keys.map((k) => (
        <button
          key={k.key}
          type="button"
          onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }))}
          className={cn(
            'tap relative flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold hover:border-line-strong',
            k.st === 'ok' ? 'text-ink-2' : 'text-ink-4',
          )}
          title={k.st === 'wait' ? '暂未开放' : undefined}
        >
          <Kbd>{k.key}</Kbd> {k.name}
        </button>
      ))}
    </div>
  );
});

/**
 * 房间历史（输 ls）：这间房的登记、换房、退房、维修、清洁，加上房里的派钟、上钟、下钟、退钟、开单，新的在上（柚子现成的，最近 200 条）。
 * 照旧版房间详情：先列 8 条，「看全部」列出取到的全部；时间带日期
 */
export function RoomHistoryBox({ spaceId, name, onClose }: { spaceId: number; name: string; onClose: () => void }) {
  const q = useRoomHistory(spaceId);
  const [all, setAll] = useState(false);
  return (
    <div className={box} data-testid="room-history">
      <div className="flex items-baseline gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-bold">房间历史 · {name}</h2>
        <button type="button" onClick={onClose} className="tap relative text-[12.5px] font-semibold text-ink-3 hover:text-ink">
          收起 <Kbd>ls</Kbd>
        </button>
      </div>
      {q.isPending ? (
        <p className="mt-1 text-[12.5px] text-ink-3">正在取……</p>
      ) : q.isError ? (
        <p className="mt-1 text-[12.5px] text-clay">没取到，稍后再输 ls</p>
      ) : (
        <ul className="mt-1 grid max-h-[320px] gap-1 overflow-y-auto text-[12.5px] text-ink-2">
          {(all ? q.data.rows : q.data.rows.slice(0, 8)).map((row) => (
            <li key={row.key} className="flex gap-2" data-testid="room-history-row">
              <span className="num shrink-0 text-ink-3">{formatDateTime(row.at)}</span>
              <span className="min-w-0">
                <span className="font-semibold text-ink">{row.label}</span> {row.text} <span className="text-ink-3">· {row.staffName}</span>
              </span>
            </li>
          ))}
          {!q.data.rows.length && <li className="text-ink-3">这间房还没有记录</li>}
          {q.data.rows.length > 8 && !all && (
            <li>
              <button type="button" onClick={() => setAll(true)} className="tap relative font-semibold text-pine underline-offset-2 hover:underline" data-testid="room-history-more">
                看全部 {q.data.rows.length} 条
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/**
 * 房间卡片那一片。单独拿出来、props 不随输入框里的字变：一整页房间卡片每敲一个字都重画一遍时，读卡器（尤其是慢的）
 * 字与字的间隔在页面上被拉长（本机 delay 80 量到 110–138 毫秒），超过 deskCard 认慢读卡器的 120 毫秒就认不出来。
 * onMenu：在卡片上点右键（改房态，照旧版房态的右键菜单）；bookingType：按预约入住时标出同房型的空客房（R-20，照旧版）
 */
export const RoomGrid = memo(function RoomGrid({
  rooms,
  now,
  orderRoom,
  recentRoom,
  cats,
  selKey,
  awaitAlert,
  bookingType,
  heldTags,
  onPick,
  onMenu,
}: {
  rooms: Room[];
  now: number;
  orderRoom: string | null;
  recentRoom: string | null;
  cats: RoomCenterBoard['categories'];
  selKey: string | null;
  awaitAlert: number;
  bookingType: string | null;
  /** 留给排队等房客人的房间（1206-05）：空间编号 → 手牌号 */
  heldTags: ReadonlyMap<number, string>;
  onPick: (key: string, open: boolean) => void;
  onMenu: (key: string) => void;
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2" data-testid="room-cards">
      {rooms.map((r) => (
        // 店主 2026-12-10：卡片外面不再加框（原来下钟超时的套一圈红框）——超时照旧在卡片里写红字「超 N 分」，「下钟超时」能筛
        <div key={r.key} data-room={r.key} data-testid={`room-${r.code}`} className="rounded-[14px]">
          <RoomCard
            room={r}
            now={now}
            hint={orderRoom === r.key ? '这一单排在这间' : recentRoom === r.key ? '刚派钟' : r.spaceId !== null && heldTags.has(r.spaceId) ? `留给 ${heldTags.get(r.spaceId)}（排队等房）` : null}
            area={cats.find((c) => c.key === r.categoryKey)?.name}
            selected={r.key === selKey}
            highlight={orderRoom === r.key || (bookingType !== null && bookingFits(r, bookingType))}
            awaitAlert={awaitAlert}
            onOpen={() => onPick(r.key, true)}
            onDetail={() => onPick(r.key, false)}
            onMenu={() => onMenu(r.key)}
          />
        </div>
      ))}
    </div>
  );
});

/** 包房、客房那几笔的「结果待确认」与拒绝原因 */
export function HotelPending<T>({ op, onResolved }: { op: ReturnType<typeof useFrontdeskOp<T>>; onResolved: () => void }) {
  if (!op.pending && op.state.phase !== 'error') return null;
  return (
    <>
      <PendingPanel op={op} onResolved={onResolved} />
      {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-2" />}
    </>
  );
}

/**
 * 顶部「结果待确认」的「去处理」带来的那一笔（R-12）：按横幅带来的房间、入住单、空间、使用单、房态点单认（同旧版房态），
 * 在这里查回、重提或作废；选中那间房的详情里已经列着同一笔的时候不重复列（hidden）。这一笔没有了（处理完、或进来时已经没有）收起
 */
export function ResumeBox({ at, staffName, hidden, onDone }: { at: ResumeAt; staffName: string; hidden: (key: string) => boolean; onDone: (seen: boolean) => void }) {
  const op = useFrontdeskOp<true>({
    type: at.type,
    visitId: null,
    roomId: at.roomId,
    stayId: at.stayId,
    spaceId: at.spaceId,
    usageId: at.usageId,
    roomKey: at.roomKey,
    staffName,
    pick: () => true,
  });
  const key = op.pending?.key ?? null;
  const seen = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (key) seen.current = true;
    else done.current(seen.current);
  }, [key]);
  if (!key || hidden(key)) return null;
  return (
    <div className={box} data-testid="room-resume">
      <h2 className="text-[13px] font-bold">从顶上「结果待确认」过来的这一笔</h2>
      <p className="mt-0.5 mb-2 text-[12.5px] text-ink-3">先查回结果；查不到的按原内容重新提交，或确认作废以后重新做</p>
      <HotelPending op={op} onResolved={() => undefined} />
    </div>
  );
}

/** 按预约入住（R-20，照旧版房态）：预约页「去开房」带来的预约，选中空的客房回车入住 */
export function BookingBox({ bk, onCancel }: { bk: BookingDetail; onCancel: () => void }) {
  return (
    <div className="rounded-[14px] border border-pine bg-card px-4 py-3" data-testid="room-for-booking">
      <h2 className="text-[13px] font-bold">
        预约 {bk.bookingNo} 到店：{bk.roomTypeName ?? ''} · 手牌 {bk.arrivalTagCode ?? ''} · {bk.guests} 人
      </h2>
      <p className="mt-0.5 text-[12.5px] text-ink-2">选中一间空闲的客房回车入住（同房型的空房已标出）；手牌、人数照预约带上，入住记到这张预约，同一张预约不会重复开房。</p>
      <button type="button" onClick={onCancel} className="tap relative mt-1.5 text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline" data-testid="room-for-booking-cancel">
        不按预约开房
      </button>
    </div>
  );
}
