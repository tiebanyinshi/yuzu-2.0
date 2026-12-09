// 房态中心的房间卡片：房号、状态（颜色 + 文字 + 图标）、客人、技师、已用时长、金额（《浴族系统需求汇总》房态中心第 3 条）。
// 点卡片：空闲的技师服务房间直接登记、空闲的派对房直接开单、客房打开入住或入住单；别的打开房间详情。右上角的「详情」什么时候都能点。
// 客房的卡片多两行客房原来的内容：手牌、几号入住（预离）或钟点房已住多久、押金（8.1.16，原来的「客房」页并进来）。
// 回测整改 P08：「在用」的房间多一个「点单」（只有能在水吧或果吧下单的账号看得到），卡片上写房里现在的客人从房态点了几单、多少钱。
// 排版优化（店主 2026-11-24）：房号 + 右上角状态标签、区域与房型小字；空闲写「可排房」；维修的斜纹底。
// 福田店整改（2026-11-26）：FT-01 点卡片直接弹出「详情与动作」（去掉右侧详情栏）；FT-08 右键（触屏长按）设置房态。
// CRM 房态 P02–P03（店主 2026-12-08）：需求 10 卡片缩小——空闲的只有房号、房型、几人间、房态；在用的加手牌号、技师号、上钟情况，
// 空的不占位；需求 8 派了没上的写「房号号待上钟」；需求 2 钟都做完了写几分钟后自动转待清。

import { ChevronRight, CupSoda, Link2, Users } from 'lucide-react';
import { elapsedText, type RoomCard as Room } from '@shared/room-center';
import type { StaySummary } from '@shared/rooms';
import { usageEstimate } from '@shared/usages';
import { cn, formatDateTime, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { formatYuan } from '@shared/money';
import { Badge } from '../../components/ui';
import { dayText } from '../../lib/rooms';
import { STATUS_META, StatusChip } from './roomStatus';
import { occupancyText, seatsLeft } from './roomDeskCrm';

/** 服务中的钟还剩几分钟（超了为负） */
const minutesLeft = (plannedEnd: string, now: number) => Math.ceil((new Date(plannedEnd).getTime() - now) / 60_000);

/** 客房在住：手牌、入住与预离（钟点房是已住多久）、几位、押金 */
function StayLines({ stay: s, now }: { stay: StaySummary; now: number }) {
  return (
    <>
      <p className="flex items-center gap-1.5 truncate text-[12.5px] text-ink-2" data-testid="rc-stay">
        <span className="num font-semibold">手牌 {s.tagCode}</span>
        <span className="flex items-center gap-0.5 text-ink-3">
          <Users className="size-3.5" aria-hidden />
          {s.guests}
        </span>
        <span className="truncate text-ink-3">
          {s.kind === 'daily' ? `${dayText(s.businessDate)}入住${s.expectedCheckoutDate ? ` · 预离 ${dayText(s.expectedCheckoutDate)}` : ''}` : `钟点房 · 已住 ${elapsedText(s.checkedInAt, now)}`}
        </span>
      </p>
      {s.depositBalance > 0 && (
        <p className="text-[12.5px] text-ink-3">
          押金 <Money cents={s.depositBalance} className="font-semibold text-ink-2" />
        </p>
      )}
    </>
  );
}

/** 卡片中间那几行：按状态说这间房现在怎么样 */
function CardBody({ room, now, hint, awaitAlert }: { room: Room; now: number; hint: string | null; awaitAlert: number }) {
  if (room.status === 'maintenance') {
    const m = room.maintenance;
    const late = m ? new Date(m.expectedAt).getTime() < now : false;
    return (
      <>
        <p className="line-clamp-2 text-[13px] font-semibold text-ink-2">{m?.reason ?? room.hotel?.maintenanceNote ?? '维修中'}</p>
        {m && (
          <p className={cn('text-[12.5px]', late ? 'font-semibold text-clay' : 'text-ink-3')}>
            {late ? `已过预计时间（${formatDateTime(m.expectedAt)}）` : `预计 ${formatDateTime(m.expectedAt)} 完成`}
          </p>
        )}
      </>
    );
  }
  if (room.status === 'in_use') {
    const left = room.phase === 'serving' && room.plannedEnd ? minutesLeft(room.plannedEnd, now) : null;
    const estimate = room.usage?.pricing && room.since ? usageEstimate(Math.max(0, Math.floor((now - new Date(room.since).getTime()) / 60_000)), room.usage.pricing) : null;
    // 需求 10：在用的写客人的手牌号（姓名在详情里看）；派对房、虫洞、客房照旧
    const tags = room.guests.map((g) => g.tagCode);
    return (
      <>
        <p className="flex items-center gap-1.5 truncate text-[13px] font-bold text-ink" data-testid="rc-guest" title={room.guestText ?? undefined}>
          <span className="num truncate">{tags.length ? `手牌 ${tags.join('、')}` : (room.guestText ?? '有客人')}</span>
          {room.guests.some((g) => g.overnight) && (
            <span className="shrink-0 rounded bg-lake-soft px-1.5 text-[12px] font-semibold text-lake" data-testid="rc-overnight">
              过夜
            </span>
          )}
          {/* 括单（福田店 FT-07）：技师自己带来的客人 */}
          {room.guests.some((g) => g.kind === 'bracket') && (
            <span className="shrink-0 rounded bg-yuzu-soft px-1.5 text-[12px] font-semibold text-yuzu-deep" data-testid="rc-bracket">
              括单
            </span>
          )}
          {/* 8.3.57 FL5（房11）：休息大厅床位上休息的客人 */}
          {room.guests.some((g) => g.kind === 'rest') && (
            <span className="shrink-0 rounded bg-lake-soft px-1.5 text-[12px] font-semibold text-lake" data-testid="rc-rest">
              休息
            </span>
          )}
        </p>
        {room.techText && (
          <p className="truncate text-[12.5px] text-ink-2" data-testid="rc-tech">
            技师 {room.techText}
          </p>
        )}
        {room.hotel?.stay ? (
          <StayLines stay={room.hotel.stay} now={now} />
        ) : (
          <p className="text-[12.5px] text-ink-2" data-testid="rc-elapsed">
            {room.phase === 'await' ? (
              // 8.2.37：候排（先开房、还没排技师），超过后台设的提醒时长标红
              (() => {
                const waited = room.since ? Math.max(0, Math.floor((now - new Date(room.since).getTime()) / 60_000)) : 0;
                const late = awaitAlert > 0 && waited >= awaitAlert;
                return (
                  <span className={cn('font-semibold', late ? 'text-clay' : 'text-ember-deep')} data-testid="rc-await" data-late={late || undefined}>
                    待排钟 · 已等 <b className="num">{waited}</b> 分钟{late ? '，请尽快排技师' : ''}
                  </span>
                );
              })()
            ) : room.phase === 'waiting' ? (
              // 需求 8：派了技师、还没上钟——「房号号待上钟」，技师到房核对客人以后上钟
              <span className="font-semibold text-ember-deep" data-testid="rc-waiting">
                {room.code}号待上钟{room.guests.some((g) => g.sessions.some((x) => x.needsTagCheck)) ? ' · 待技师到房核对' : ''}
              </span>
            ) : room.phase === 'done' ? (
              <span className="font-semibold text-ember-deep" data-testid="rc-done">
                已下钟 ·{' '}
                {room.autoDirtyAt ? (
                  // 需求 2：钟都做完了，到点自动按退房收尾、转待清
                  <>
                    <b className="num">{Math.max(0, minutesLeft(room.autoDirtyAt, now))}</b> 分后自动转待清
                  </>
                ) : (
                  '待退房'
                )}
              </span>
            ) : room.since ? (
              <>
                {room.phase === 'serving' ? '服务中 · ' : ''}已用 <b className="num">{elapsedText(room.since, now)}</b>
                {left !== null && <span className={cn('ml-1.5', left < 0 ? 'font-bold text-clay' : 'text-ink-3')}>{left < 0 ? `超 ${-left} 分` : `剩 ${left} 分`}</span>}
              </>
            ) : null}
          </p>
        )}
        {room.orders && (
          <p className="truncate text-[12.5px] text-ink-2" data-testid="rc-orders">
            <CupSoda className="mr-1 inline size-3.5 text-lake" aria-hidden />
            房内点单 <b className="num">{room.orders.count}</b> 单 · <b className="num">{formatYuan(room.orders.amount)}</b>
          </p>
        )}
        {(room.amount !== null || estimate !== null) && (
          <p className="mt-auto flex items-baseline justify-end gap-1 pt-1 text-[12px] text-ink-3" data-testid="rc-amount">
            {room.amount === null ? '按现在约' : room.hotel ? '房费' : null}
            <Money cents={room.amount ?? estimate ?? 0} className="text-[17px] font-bold text-ink" />
          </p>
        )}
      </>
    );
  }
  if (room.status === 'dirty') {
    return (
      <>
        <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink-2">
          {room.dirtySince ? `${formatTime(room.dirtySince)} 起待清` : '待打扫'}
          {/* FT-04：上次的客人过夜，查房的可以先不查这间 */}
          {room.dirtyOvernight && (
            <span className="shrink-0 rounded bg-lake px-1.5 text-[12px] font-bold text-paper" data-testid="rc-dirty-overnight">
              留宿
            </span>
          )}
        </p>
        {room.dirtyNote && <p className="truncate text-[12.5px] text-ink-3">{room.dirtyNote}</p>}
      </>
    );
  }
  if (room.status === 'booked' && room.booking) {
    return (
      <p className="text-[13px] font-semibold text-ink-2">
        今天 {formatTime(room.booking.startsAt)} · {room.booking.guest} · {room.booking.guests} 人
      </p>
    );
  }
  // 需求 10：空闲的只有房号、房型、几人间、房态；这一单排在这间、留给排队客人这类提示才多一行
  return room.status === 'free' && hint ? (
    <p className={cn('mt-auto truncate pt-0.5 text-[12.5px] font-semibold', STATUS_META.free.text)} data-testid="rc-free-hint">
      {hint}
    </p>
  ) : null;
}

export function RoomCard({
  room,
  now,
  hint,
  area,
  selected = false,
  highlight = false,
  onOpen,
  onDetail,
  onOrder,
  onMenu,
  awaitAlert = 0,
}: {
  room: Room;
  now: number;
  hint: string | null;
  /** 8.2.37：候排超过几分钟标红（后台「房态中心规则」；0 不提醒） */
  awaitAlert?: number;
  /** 区域（房态中心的房型）名，写在房号下面的小字里 */
  area?: string;
  /** 右侧详情栏开着的就是这一张 */
  selected?: boolean;
  /** 预约到店（客房）：同房型的空房标出来 */
  highlight?: boolean;
  onOpen: () => void;
  onDetail: () => void;
  /** 房态点单（回测整改 P08）：只有「在用」的房间、账号能在水吧或果吧下单时给 */
  onOrder?: () => void;
  /** FT-08（福田店 2026-11-26）：右键（触屏长按）打开设置房态的菜单，给鼠标的位置 */
  onMenu?: (x: number, y: number) => void;
}) {
  const order = room.status === 'in_use' ? onOrder : undefined;
  return (
    <div
      className={cn(
        'relative flex min-h-[96px] rounded-xl border border-l-[6px] transition-colors',
        STATUS_META[room.status].card,
        STATUS_META[room.status].bar,
        // 维修：同一个维修色的斜纹底（不加新颜色）
        room.status === 'maintenance' && 'bg-[repeating-linear-gradient(135deg,transparent_0_10px,color-mix(in_srgb,var(--color-room-maintenance)_10%,transparent)_10px_20px)]',
        highlight && 'ring-2 ring-pine ring-offset-1',
        selected && 'ring-2 ring-ink-2 ring-offset-1',
      )}
      data-testid={`rc-room-${room.code}`}
      onContextMenu={
        onMenu
          ? (e) => {
              e.preventDefault();
              onMenu(e.clientX, e.clientY);
            }
          : undefined
      }
      data-status={room.status}
      data-selected={selected ? 'true' : undefined}
      data-highlight={highlight ? 'booking' : undefined}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-expanded={selected}
        className={cn('flex min-w-0 flex-1 flex-col items-stretch gap-0.5 rounded-xl px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-pine/50', order && 'pb-11')}
        data-testid={`rc-open-${room.code}`}
      >
        <span className="flex items-center gap-2 pr-9">
          <span className="num min-w-0 flex-1 truncate text-[18px] leading-6 font-bold text-ink">{room.code}</span>
          {/* CRM 房态 P01 需求 3：当前 / 核定人数（在用的 2/4 人，空着的 4 人间），放在房号这一行，下面那行长了也看得到 */}
          {occupancyText(room) && (
            <span className={cn('num shrink-0 text-[12.5px] font-semibold', room.status === 'in_use' && seatsLeft(room) === 0 ? 'text-clay' : 'text-ink-2')} data-testid="rc-occupancy">
              {occupancyText(room)}
            </span>
          )}
          <StatusChip status={room.status} compact />
        </span>
        {/* 需求 10：房型（与大厅分区）；没归房型的写房间名 */}
        <span className="truncate text-[12px] text-ink-3" data-testid="rc-area">
          {[area ?? room.name, room.hallZone?.name].filter(Boolean).join(' · ')}
        </span>
        {room.merged.length > 1 && (
          <Badge tone="lake" icon={<Link2 className="size-3" />} className="mt-0.5 self-start">
            并房 {room.merged.map((m) => m.code).join(' + ')}
          </Badge>
        )}
        <CardBody room={room} now={now} hint={hint} awaitAlert={awaitAlert} />
      </button>
      {order && (
        <button
          type="button"
          onClick={order}
          aria-label={`${room.code} 点单（水吧、果吧）`}
          className="absolute bottom-2 left-3 flex h-9 items-center gap-1 rounded-lg border border-lake/40 bg-card/80 px-2.5 text-[13px] font-semibold text-lake hover:bg-card"
          data-testid={`rc-order-${room.code}`}
        >
          <CupSoda className="size-4" aria-hidden />
          点单
        </button>
      )}
      <button
        type="button"
        onClick={onDetail}
        aria-label={`${room.code} 的详情、动作与历史`}
        title="详情、动作与历史"
        className="absolute top-1 right-1 flex size-11 items-center justify-center rounded-lg text-ink-3 hover:bg-card/70 hover:text-ink"
        data-testid={`rc-detail-${room.code}`}
      >
        <ChevronRight className="size-5" />
      </button>
    </div>
  );
}
