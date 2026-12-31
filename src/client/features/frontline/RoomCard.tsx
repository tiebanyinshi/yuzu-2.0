// 房态中心的房间卡片：房号、状态（颜色 + 文字 + 图标）、客人、技师、已用时长、金额（《浴族系统需求汇总》房态中心第 3 条）。
// 点卡片：空闲的技师服务房间直接登记、空闲的派对房直接开单、客房打开入住或入住单；别的打开房间详情。右上角的「详情」什么时候都能点。
// 客房的卡片多两行客房原来的内容：手牌、几号入住（预离）或钟点房已住多久、押金（8.1.16，原来的「客房」页并进来）。
// 回测整改 P08：「在用」的房间多一个「点单」（只有能在水吧或果吧下单的账号看得到），卡片上写房里现在的客人从房态点了几单、多少钱。
// 排版优化（店主 2026-11-24）：房号 + 右上角状态标签、区域与房型小字；空闲写「可排房」；维修的斜纹底。
// 福田店整改（2026-11-26）：FT-01 点卡片直接弹出「详情与动作」（去掉右侧详情栏）；FT-08 右键（触屏长按）设置房态。
// CRM 房态 P02–P03（店主 2026-12-08）：需求 10 卡片缩小——空闲的只有房号、房型、几人间、房态；在用的加手牌号、技师号、上钟情况，
// 空的不占位；需求 8 派了没上的写待上钟；需求 2 钟都做完了写几分钟后自动转待清。
// CRM 房态第二份文档 P01（店主 2026-12-09）：需求 2 标题行写房间号（与详情同一个写法）；需求 4 手牌只写号、不标「休息」、不另写「技师待排钟」，
// 技师写「S401 待上钟」→ 上钟后「S401 已上钟 N 分钟」；需求 8 在用的人数只写「N 位」。
// 店主 2026-12-10（v8.4.63 试用截图：卡片上看不到房号）：房号放在「几人间」左边，加粗、字号大一点；房态标签挪到卡片右下角。
// 店主 2026-12-11（v8.4.95 截图）：标题行以核定人数为准写「N 人间」，在用的也写；在用的右下角房态标签旁加人数小标识「1/2」；
// 没填核定人数的写「未设人数」（休息大厅的床位、客房不写人数，第 40 节）。docs/CRM_ROOM_FLOW.md 第 30 节。

import { ChevronRight, CupSoda, Hand, Link2, Users } from 'lucide-react';
import { elapsedText, type RoomCard as Room } from '@shared/room-center';
import type { StaySummary } from '@shared/rooms';
import { partyRoomFee } from '@shared/party-room-price';
import { usageEstimate } from '@shared/usages';
import { cn, formatDateTime, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { formatYuan } from '@shared/money';
import { Badge } from '../../components/ui';
import { dayText } from '../../lib/rooms';
import { STATUS_META, StatusChip } from './roomStatus';
import { roomName } from './roomDeskModel';
import { bookedWho, capacityText, doneTechNos, headcountOf, lastEndedAt, occupancyText, seatsLeft, showsHeadcount, techStatusOf } from './roomDeskCrm';
import { useLongPress } from '../../lib/longPress';

/** 到某个时刻还有几分钟（超了为负） */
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

/**
 * 第 3 批 3b（店主 2026-12-15，docs/ROOM_BILLING_1215.md 第 4.4 节）：门店打开「新房费计价」以后技师服务房的房费——
 * 计费中写到这一刻整张应收多少、怎么算、这一档到几点；没开始计费的写「未计费」（FJ5：下钟以后也不自动收）
 */
function FeeLine({ room, now }: { room: Room; now: number }) {
  const fee = room.fee;
  if (!fee) return null;
  // 5e-2a（JG3、JG18）：按摩类房下钟后免费到点、前台还没点「还在」或「已走」——变红，右栏「待确认」里一键处理
  if (fee.pending) {
    return (
      <p
        className="truncate text-[12.5px] font-semibold text-clay"
        data-testid="rc-fee"
        data-fee="pending"
        title={`待确认：下钟后免费到点，客人还在点「还在」、走了点「已走」${fee.status === 'running' ? `；到现在 ${formatYuan(fee.amount)}` : ''}`}
      >
        待确认
        {fee.freeUntil && (
          <span className="num">
            {' '}
            · 免费到 {formatTime(fee.freeUntil)}，过了 <b>{elapsedText(fee.freeUntil, now)}</b>
          </span>
        )}
        {fee.status === 'running' && <span className="num"> · {formatYuan(fee.amount)}</span>}
      </p>
    );
  }
  if (fee.freeUntil && new Date(fee.freeUntil).getTime() > now) {
    return (
      <p className="truncate text-[12.5px] font-semibold text-ink-3" data-testid="rc-fee" data-fee="free">
        下钟后免费 · 到 <span className="num">{formatTime(fee.freeUntil)}</span>
        {fee.status === 'running' && <span className="num"> · {formatYuan(fee.amount)}</span>}
      </p>
    );
  }
  if (fee.status === 'off') {
    // 3c（第 4.4 节）：钟都下了还没开始计费的，写下钟多久了，提醒前台客人还在用房（FJ5、FJ37）
    const ended = room.phase === 'done' ? lastEndedAt(room) : null;
    return (
      <p className="text-[12.5px] font-semibold text-ink-3" data-testid="rc-fee" data-fee="off">
        未计费
        {ended && (
          <span data-testid="rc-fee-done">
            {' '}
            · 已下钟 <b className="num">{elapsedText(ended, now)}</b>
          </span>
        )}
      </p>
    );
  }
  return (
    <p className="truncate text-[12.5px] text-ink-2" data-testid="rc-fee" data-fee="running" title={fee.text}>
      <span className="font-semibold text-pine">计费中</span>
      {fee.startedAt && (
        <>
          {' '}
          <b className="num" data-testid="rc-fee-used">
            {elapsedText(fee.startedAt, now)}
          </b>
        </>
      )}{' '}
      · <b className="num">{formatYuan(fee.amount)}</b>
      {fee.until && (
        <span className="text-ink-3">
          {' '}
          · {fee.round ?? ''}到 {formatTime(fee.until)}
        </span>
      )}
    </p>
  );
}

/** 卡片中间那几行：按状态说这间房现在怎么样 */
function CardBody({ room, now, awaitAlert }: { room: Room; now: number; awaitAlert: number }) {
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
        {/* 店主 2026-12-18（第 70 节）：维修期间手动派进来的客人走了，还没清洁、查房 */}
        {m?.pending && (
          <p className="text-[12.5px] font-semibold text-room-dirty-ink" data-testid="rc-maint-pending">
            {m.pending === 'dirty' ? '客人走了，还没清洁' : '清洁好了，还没查房'}
          </p>
        )}
      </>
    );
  }
  // 店主 2026-12-18（第 70 节）：占用——写原因与谁占的；取消占用以后才能用
  if (room.status === 'blocked') {
    const b = room.blocked;
    return (
      <>
        <p className="line-clamp-2 text-[13px] font-semibold text-ink-2" data-testid="rc-blocked">
          {b?.reason || '占用中'}
        </p>
        <p className="truncate text-[12.5px] text-ink-3">{b ? `${b.byName ? `${b.byName} ` : ''}${formatDateTime(b.at)} 占用` : '取消占用以后才能用'}</p>
      </>
    );
  }
  if (room.status === 'in_use') {
    // 需求 10：在用的写客人的手牌号（姓名在详情里看）；第二份文档需求 4：只写号（B8202），不带「手牌」两个字
    // 轰趴房（店主 2026-12-16）开着使用单的照使用单写（开单的手牌、几人），房里做项目的客人看下一行的技师与详情
    const tags = room.usage ? [] : room.guests.map((g) => g.tagCode);
    // 第二份文档需求 4：每位技师「S401 待上钟」「S401 已上钟 12 分钟」（钟房的数据，按上钟时刻走）
    const techs = techStatusOf(room, now);
    return (
      <>
        <p className="flex items-center gap-1.5 truncate text-[13px] font-bold text-ink" data-testid="rc-guest" title={room.guestText ?? undefined}>
          <span className="num truncate">{tags.length ? tags.join('、') : (room.guestText ?? '有客人')}</span>
          {room.guests.some((g) => g.overnight) && (
            <span className="shrink-0 rounded bg-lake-soft px-1.5 text-[12px] font-semibold text-lake" data-testid="rc-overnight">
              过夜
            </span>
          )}
          {/* 房态优化需求 6：VIP 队列的客人 */}
          {room.guests.some((g) => g.vip) && (
            <span className="shrink-0 rounded bg-ember-soft px-1.5 text-[12px] font-bold text-ember-deep" data-testid="rc-vip">
              VIP
            </span>
          )}
          {/* 店主 2026-12-18（第 70 节）：维修的房间手动派进了客人，照在用显示、标一下还在维修 */}
          {room.maintenance && (
            <span className="shrink-0 rounded bg-room-maintenance-soft px-1.5 text-[12px] font-semibold text-room-maintenance-ink" data-testid="rc-in-maint" title={room.maintenance.reason}>
              维修中
            </span>
          )}
          {/* 括单（福田店 FT-07）：技师自己带来的客人 */}
          {room.guests.some((g) => g.kind === 'bracket') && (
            <span className="shrink-0 rounded bg-yuzu-soft px-1.5 text-[12px] font-semibold text-yuzu-deep" data-testid="rc-bracket">
              括单
            </span>
          )}
          {/* 第二份文档需求 4：休息大厅床位上休息的客人不再标「休息」，状态只写「在用」（详情里照旧写） */}
        </p>
        {techs.length > 0 && (
          <p className="flex flex-wrap gap-x-2.5 text-[12.5px]" data-testid="rc-tech">
            {techs.map((t) => (
              <span
                key={t.sessionId}
                className={cn('num font-semibold', t.status === 'waiting' ? 'text-ember-deep' : t.left !== null && t.left < 0 ? 'text-clay' : 'text-ink-2')}
                data-testid={t.status === 'waiting' ? 'rc-waiting' : 'rc-serving'}
              >
                {t.text}
                {t.needsCheck ? ' · 待到房核对' : ''}
                {t.left !== null && <span className={cn('ml-1 font-normal', t.left < 0 ? 'font-bold text-clay' : 'text-ink-3')}>{t.left < 0 ? `超 ${-t.left} 分` : `剩 ${t.left} 分`}</span>}
              </span>
            ))}
          </p>
        )}
        {room.hotel?.stay ? (
          <StayLines stay={room.hotel.stay} now={now} />
        ) : room.phase === 'await' ? (
          // 8.2.37：候排（先开房、还没排技师），超过后台设的提醒时长标红；第二份文档需求 4：上面不再另写「技师待排钟」
          (() => {
            const waited = room.since ? Math.max(0, Math.floor((now - new Date(room.since).getTime()) / 60_000)) : 0;
            const late = awaitAlert > 0 && waited >= awaitAlert;
            return (
              <p className="text-[12.5px]" data-testid="rc-elapsed">
                <span className={cn('font-semibold', late ? 'text-clay' : 'text-ember-deep')} data-testid="rc-await" data-late={late || undefined}>
                  待排钟 · 已等 <b className="num">{waited}</b> 分钟{late ? '，请尽快排技师' : ''}
                </span>
              </p>
            );
          })()
        ) : room.phase === 'done' && techs.length === 0 ? (
          <p className="text-[12.5px]" data-testid="rc-elapsed">
            <span className="font-semibold text-ember-deep" data-testid="rc-done">
              <span className="num">{doneTechNos(room).join('、')}</span> 已下钟 ·{' '}
              {room.autoDirtyAt ? (
                // 需求 2：钟都做完了，到点自动按退房收尾、转待清
                <>
                  <b className="num">{Math.max(0, minutesLeft(room.autoDirtyAt, now))}</b> 分后自动转待清
                </>
              ) : (
                '待退房'
              )}
            </span>
          </p>
        ) : (techs.length === 0 || room.usage) && room.since ? (
          // 派对房（里面有人做按摩也写）、休息大厅床位上休息的客人：从开单（开房）起已经用了多久
          <p className="text-[12.5px] text-ink-2" data-testid="rc-elapsed">
            已用 <b className="num">{elapsedText(room.since, now)}</b>
          </p>
        ) : null}
        <FeeLine room={room} now={now} />
        {room.orders && (
          <p className="truncate text-[12.5px] text-ink-2" data-testid="rc-orders">
            <CupSoda className="mr-1 inline size-3.5 text-lake" aria-hidden />
            房内点单 <b className="num">{room.orders.count}</b> 单 · <b className="num">{formatYuan(room.orders.amount)}</b>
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
        {/* 房态优化需求 7：指派给了谁打扫（店主 2026-12-14 起待清的派清房员） */}
        {room.cleanTask && (
          <p className="truncate text-[12.5px] font-semibold text-pine" data-testid="rc-clean">
            {room.cleanTask.assigneeName} 清房中
          </p>
        )}
      </>
    );
  }
  if (room.status === 'inspect') {
    // 店主 2026-12-14：收拾好了等查房员看（待清 → 待查 → 空闲）
    return (
      <>
        <p className="text-[13px] font-semibold text-ink-2">{room.inspectSince ? `${formatTime(room.inspectSince)} 清洁完成，待查` : '待查'}</p>
        {room.cleanTask && (
          <p className="truncate text-[12.5px] font-semibold text-pine" data-testid="rc-clean">
            {room.cleanTask.assigneeName} 查房中
          </p>
        )}
      </>
    );
  }
  if (room.status === 'booked' && room.booking) {
    return (
      <p className="text-[13px] font-semibold text-ink-2">
        今天 {formatTime(room.booking.startsAt)} · {bookedWho(room.booking)} · {room.booking.guests} 人
      </p>
    );
  }
  return null;
}

/** 在用的人数小标识（右下角、房态标签左边）：「1/2」；满了标红 */
function OccupancyBadge({ room }: { room: Room }) {
  const text = occupancyText(room);
  if (!text) return null;
  const full = seatsLeft(room) === 0;
  return (
    <span
      className={cn(
        'num inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full border bg-card px-1.5 text-[13px] leading-none font-bold',
        full ? 'border-clay/40 text-clay' : 'border-line text-ink-2',
      )}
      title={room.capacity ? `来了 ${headcountOf(room)} 位 / ${room.capacity} 人间` : `来了 ${headcountOf(room)} 位`}
      data-testid="rc-occupancy"
      data-full={full || undefined}
    >
      <Users className="size-3.5" aria-hidden />
      {text}
    </span>
  );
}

/** 卡片最底下一行的左边（右边是房态标签）：在用的金额；空闲的「这一单排在这间」「留给排队客人」这类提示 */
function CardFoot({ room, now, hint }: { room: Room; now: number; hint: string | null }) {
  if (room.status === 'in_use') {
    const used = room.since ? Math.max(0, Math.floor((now - new Date(room.since).getTime()) / 60_000)) : null;
    // 价目表「轰趴房」写了这间房号的按那几档估（2026-12-11），在业态计费之前；与结束时记账同一个算法
    const catalog = room.usage?.catalog;
    // 5e-3a：按价格表开的轰趴房照服务端按快照算的（看板刷新时的应收）
    const estimate =
      used === null
        ? null
        : room.usage?.price
          ? room.usage.price.amount
          : catalog
            ? (partyRoomFee(catalog.tiers, used, catalog.graceMinutes)?.amount ?? null)
            : room.usage?.pricing
              ? usageEstimate(used, room.usage.pricing)
              : null;
    if (room.amount === null && estimate === null) return null;
    return (
      <span className="flex items-baseline gap-1 text-[12px] whitespace-nowrap text-ink-3" data-testid="rc-amount">
        {room.amount === null ? '按现在约' : room.hotel ? '房费' : null}
        <Money cents={room.amount ?? estimate ?? 0} className="text-[17px] font-bold text-ink" />
      </span>
    );
  }
  // 需求 10：空闲的只有房号、房型、几人间、房态；这一单排在这间、留给排队客人这类提示才写
  if (room.status === 'free' && hint) {
    return (
      <span className={cn('block truncate text-[12.5px] font-semibold', STATUS_META.free.text)} data-testid="rc-free-hint">
        {hint}
      </span>
    );
  }
  return null;
}

export function RoomCard({
  room,
  now,
  hint,
  held,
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
  /** 别处正在用这间（防并发 BK19）：「小王 正在开房」 */
  held?: string;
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
  // iPad 长按打开改房态的菜单（Safari 长按不出右键菜单，lib/longPress.ts）
  const longPress = useLongPress(onMenu);
  return (
    <div
      {...longPress}
      className={cn(
        'relative flex min-h-[96px] rounded-xl border border-l-[6px] transition-colors',
        STATUS_META[room.status].card,
        STATUS_META[room.status].bar,
        // 维修：同一个维修色的斜纹底（不加新颜色）
        room.status === 'maintenance' && 'bg-[repeating-linear-gradient(135deg,transparent_0_10px,color-mix(in_srgb,var(--color-room-maintenance)_10%,transparent)_10px_20px)]',
        // 5e-2a：下钟后免费到点、待前台确认的房，卡片变红（JG3）
        room.fee?.pending && 'border-clay ring-2 ring-clay/60',
        highlight && 'ring-2 ring-pine ring-offset-1',
        selected && 'ring-2 ring-ink-2 ring-offset-1',
      )}
      data-testid={`rc-room-${room.code}`}
      data-pending={room.fee?.pending ? 'true' : undefined}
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
        className={cn(
          'flex min-w-0 flex-1 touch-manipulation flex-col items-stretch gap-0.5 rounded-xl px-3 py-2 text-left outline-none select-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-pine/50',
          order && 'pb-11',
        )}
        data-testid={`rc-open-${room.code}`}
      >
        {/* 第二份文档需求 2 + 店主 2026-12-10：第一行房号，「几人间」（在用的「N 位」）跟在右边；房号加粗、比几人间大一点。
            两样都不截：放不下时几人间换到下一行。原来房号、人数、状态挤一行，房号被截没了（v8.4.63，docs/VERIFICATION.md 第 6 节）；
            房间另有的名字（如「SPA 004」）放在悬停提示与详情里 */}
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 pr-9" title={roomName(room)} data-testid="rc-no">
          <span className="num shrink-0 text-[16px] leading-6 font-bold text-ink" data-testid="rc-code">
            {room.code}
          </span>
          {/* 店主 2026-12-11：以核定人数为准，在用的也写「N 人间」（来了几位在右下角）；没填的写「未设人数」；休息大厅的床位、客房都不写（店主 2026-12-12） */}
          {capacityText(room) ? (
            <span className="num shrink-0 text-[13px] text-ink-2" data-testid="rc-capacity">
              {capacityText(room)}
            </span>
          ) : (
            showsHeadcount(room) && (
              <span className="shrink-0 text-[12px] text-ink-3" title="到后台「房间 → 价格表」点这间房的房号填几人间" data-testid="rc-capacity" data-unset="true">
                未设人数
              </span>
            )
          )}
        </span>
        {/* 需求 10：房型；没归房型的写房间名。店主 2026-12-14：休息大厅的床位卡片不写第几排（分区只在上面那一行筛） */}
        <span className="min-w-0 truncate text-[12px] text-ink-3" data-testid="rc-area">
          {area ?? room.name}
        </span>
        {held && (
          <Badge tone="yuzu" icon={<Hand className="size-3 shrink-0" />} className="mt-0.5 max-w-full self-start" data-testid={`rc-held-${room.code}`}>
            <span className="truncate" title={held}>
              {held}
            </span>
          </Badge>
        )}
        {room.merged.length > 1 && (
          <Badge tone="lake" icon={<Link2 className="size-3" />} className="mt-0.5 self-start">
            并房 {room.merged.map((m) => m.code).join(' + ')}
          </Badge>
        )}
        <CardBody room={room} now={now} awaitAlert={awaitAlert} />
        {/* 店主 2026-12-10：房态标签在右下角，左边是金额或排房提示；有「点单」时标签与点单同一行（下面另放） */}
        {order ? (
          <span className="mt-auto pt-1 empty:hidden">
            <CardFoot room={room} now={now} hint={hint} />
          </span>
        ) : (
          // 「房费」「按现在约」不折字；金额长、一行放不下时房态换到下一行，照样靠右
          <span className="mt-auto flex flex-wrap items-end gap-x-2 gap-y-1 pt-1">
            <span className="max-w-full min-w-0">
              <CardFoot room={room} now={now} hint={hint} />
            </span>
            <span className="ml-auto flex items-center gap-1.5">
              <OccupancyBadge room={room} />
              <StatusChip status={room.status} compact />
            </span>
          </span>
        )}
      </button>
      {order && (
        <span className="pointer-events-none absolute right-3 bottom-3.5 flex items-center gap-1.5">
          <OccupancyBadge room={room} />
          <StatusChip status={room.status} compact />
        </span>
      )}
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
