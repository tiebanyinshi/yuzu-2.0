/**
 * 前端线第二波：房态新版右栏的几块（只管显示；动作都在 RoomDeskPage 里，按钮等于按对应的键）。
 * 需求方 2026-11-30 定：点房间以后详情在右栏常驻，不弹窗。
 * 8.3.22 补（照柚子旧版房间详情）：每位客人的会员档阶、登记备注、客人偏好与前台备注；派对房的人数、备注；房内点单几单多少钱。
 */
import { memo, type ReactNode } from 'react';
import type { BoardTechnician } from '@shared/clockroom';
import { ROOM_STATUS_LABELS, elapsedText, type RoomCard as Room, type RoomTagAlert } from '@shared/room-center';
import { CALL_TYPE_LABELS } from '@shared/technicians';
import { cn, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Badge, Kbd } from '../../components/ui';
import { GuestNoteStrip } from '../frontdesk/guest';
import { useRoomHistory } from '../room-center/queries';
import { DIRTY_LATE_MINUTES, awaitingOf, minutesSince, overdueOf, roomName, sessionText, sessionsOf, techLabel, type DeskKey } from './roomDeskModel';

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

/** 「这一单 · 安排项目」：手牌、项目、房间、技师、出单几行，现在缺哪一样那一行亮着 */
export function OrderBox({
  rows,
  need,
  note,
  visitId,
  children,
}: {
  rows: { k: string; v: string; ok: boolean }[];
  need: string | null;
  note?: ReactNode;
  /** 这一单的客人：客人的类别、偏好与前台备注（8.3.22，柚子旧版派钟框也显示） */
  visitId?: number;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-[14px] border border-pine bg-card px-4 py-3" data-testid="room-order">
      <h2 className="text-[15px] font-bold">这一单 · 安排项目</h2>
      <ul className="mt-2 grid gap-1 text-[13px]">
        {rows.map((r) => (
          <li key={r.k} className={cn('flex gap-3 rounded-md px-2 py-1', !r.ok && need === r.k ? 'bg-yuzu-soft/50 font-semibold' : '')} data-testid={`room-order-${r.k}`}>
            <span className="w-10 shrink-0 text-ink-3">{r.k}</span>
            <span className={cn('min-w-0 flex-1', r.ok ? 'text-ink' : 'text-ink-3')}>{r.v}</span>
          </li>
        ))}
      </ul>
      <GuestNoteStrip visitId={visitId} className="mt-2" />
      {note && <p className="mt-2 text-[12px] text-ink-3">{note}</p>}
      {children}
    </div>
  );
}

/** 选中这间房的详情：房名、状态、一句说明、房里每一个钟、一排动作按钮（写着键，用不了的是灰的） */
export function RoomDetailBox({
  room,
  now,
  dispatchedAt,
  acts,
  showMoney,
  children,
}: {
  room: Room;
  now: number;
  dispatchedAt: (sessionId: number) => string | null;
  acts: { key: string; name: string; on: boolean; why?: string; run?: () => void }[];
  showMoney: boolean;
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
      <p className="text-[12px] text-ink-3">{[room.businessType, room.floor ? `${room.floor} 楼` : '', room.capacity ? `${room.capacity} 人间` : ''].filter(Boolean).join(' · ')}</p>
      <ul className="mt-1.5 grid gap-1 text-[12.5px] text-ink-2">
        {room.status === 'dirty' && (
          <li className={cn(dirtyMin >= DIRTY_LATE_MINUTES && 'font-semibold text-clay')}>
            待清{room.dirtySince ? `，空出来 ${elapsedText(room.dirtySince, now)}${dirtyMin >= DIRTY_LATE_MINUTES ? `（超过 ${DIRTY_LATE_MINUTES} 分钟）` : ''}` : ''}
            {room.dirtyNote ? ` · ${room.dirtyNote}` : ''}
            {room.dirtyOvernight ? ' · 上次的客人留宿' : ''}
          </li>
        )}
        {room.maintenance && (
          <li className={cn(mOver && 'font-semibold text-clay')}>
            维修：{room.maintenance.reason} · 预计 {formatTime(room.maintenance.expectedAt)} 修好{mOver ? `（已经过了 ${mLate} 分钟）` : ''} · {room.maintenance.byName} 报的
          </li>
        )}
        {room.booking && (
          <li>
            预订：{formatTime(room.booking.startsAt)}–{formatTime(room.booking.endsAt)} · {room.booking.guest} · {room.booking.guests} 位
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
                手牌 {g.tagCode} · {g.guest}
              </span>
              {g.memberGradeLabel && <Badge tone="yuzu">{g.memberGradeLabel}</Badge>}
              {g.note && <span>备注：{g.note}</span>}
            </span>
            <GuestNoteStrip visitId={g.visitId} className="mt-1" />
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
                {g.kind === 'bracket' ? ' · 括单' : ''}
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
            </li>
          );
        })}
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
export const TechBox = memo(function TechBox({ techs, now, plannedEnd }: { techs: BoardTechnician[]; now: number; plannedEnd: (sessionId: number) => string | null }) {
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
                    <span className="min-w-0 flex-1 truncate">{techLabel(t)}</span>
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

/** 到房核对的异常（技师填的手牌号对不上），前台核实后点「已处理」 */
export function TagAlertsBar({ alerts, onHandle, busyId }: { alerts: RoomTagAlert[]; onHandle: (a: RoomTagAlert) => void; busyId: number | null }) {
  if (!alerts.length) return null;
  return (
    <div className="shrink-0 border-b border-line bg-clay/10 px-4 py-2 text-[12.5px]" data-testid="room-tag-alerts">
      <p className="font-bold text-clay">到房核对异常 {alerts.length} 条：手牌号对不上，没有开始计时，请前台核实</p>
      <ul className="mt-1 grid gap-1">
        {alerts.slice(0, 5).map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2 text-ink-2">
            <span className="min-w-0 flex-1">
              {a.room} · {a.techNo} 号 {a.techName} 填了「{a.enteredTag}」，钟单是手牌 {a.expectedTag}（{a.sessionNo}）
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
          title={k.st === 'wait' ? '暂未开放' : k.st === 'todo' ? '新版还没接上，先用旧版房态' : undefined}
        >
          <Kbd>{k.key}</Kbd> {k.name}
        </button>
      ))}
    </div>
  );
});

/** 房间历史（输 ls）：这间房的登记、换房、退房、维修、清洁，加上房里的派钟、上钟、下钟、退钟、开单，新的在上（柚子现成的，最近 200 条） */
export function RoomHistoryBox({ spaceId, name, onClose }: { spaceId: number; name: string; onClose: () => void }) {
  const q = useRoomHistory(spaceId);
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
          {q.data.rows.slice(0, 60).map((row) => (
            <li key={row.key} className="flex gap-2">
              <span className="num shrink-0 text-ink-3">{formatTime(row.at)}</span>
              <span className="min-w-0">
                <span className="font-semibold text-ink">{row.label}</span> {row.text} <span className="text-ink-3">· {row.staffName}</span>
              </span>
            </li>
          ))}
          {!q.data.rows.length && <li className="text-ink-3">这间房还没有记录</li>}
        </ul>
      )}
    </div>
  );
}
