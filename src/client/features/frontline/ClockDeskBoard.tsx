/**
 * 前端线 8.3.23：钟房新版换到原地址之前补的几块（docs/FRONTLINE_MERGE.md 第 3 节「钟房」，验收单 docs/FRONTLINE_CLOCKROOM.md 第 2.10 节）。
 * 照旧版钟房（8.3.23 删了）的看板与日志，改成新钟房的页签：
 *   · 「上钟中」：每个钟一张卡片，倒计时按服务器时间每秒走，快到钟黄、超时红（下钟、加钟、转钟、退钟、换项目在新版房态做）；
 *   · 「待上钟」：派了钟、技师还没到房的，回车或 F5 重叫（上钟、到房核对、取消在新版房态做）；
 *   · 「钟房日志」：今天的全部记录（旧版是一个弹窗，新版不弹窗）；
 *   · 右边一条「上钟播报移到了…」的提示，点「去上钟播报」过去，「知道了」以后这台设备不再提示（同旧版，记在同一个本机开关里）。
 * 只读：接口都是现成的（/api/clockroom 看板、/api/clockroom/events），服务端一行没动。
 */
import { useState, type ReactNode } from 'react';
import { AlarmClock } from 'lucide-react';
import { Link, NavLink } from 'react-router';
import { EVENT_KIND_LABELS, type BoardSession, type ClockEvent, type ClockroomBoard } from '@shared/clockroom';
import { spaceLabel } from '@shared/spaces';
import { sectionPageBlocked } from '@shared/store-sections';
import { CALL_TYPE_LABELS } from '@shared/technicians';
import { useServerNow } from '../../lib/serverClock';
import { useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Badge } from '../../components/ui';
import { readPref, savePref } from './devicePref';
import { logAlert, servingLook, waitingLook } from './clockDeskModel';
import { FRONTLINE_PATHS, LEISURE_ROOMS_PATH } from './frontlinePaths';

const PICKED = 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu';
const room = (s: BoardSession) => (s.space ? spaceLabel(s.space.code, s.space.displayName) : '没选房间');
const guestLine = (s: BoardSession) => `${s.tagCode} ${s.guest} · ${s.itemName} × ${s.clocks}`;
const callBadge = (s: BoardSession) => (
  <>
    <Badge tone={s.callType === 'rotation' ? 'neutral' : 'yuzu'}>{CALL_TYPE_LABELS[s.callType]}</Badge>
    {s.changed && <Badge tone="lake">换过项目</Badge>}
  </>
);

/** 页签顶上一行说明：这一页能做什么、别的去房态 */
function TabNote({ children }: { children: ReactNode }) {
  // 娱乐部进不了「康美养生」：带到自己那一页的房间，也能下钟、加钟（原来点了被送回首页）；男宾、女宾两页都进不了，不给链接
  const { staff } = useSession();
  const rooms = !sectionPageBlocked(staff, 'kangmei') ? FRONTLINE_PATHS.rooms : !sectionPageBlocked(staff, 'leisure') ? LEISURE_ROOMS_PATH : null;
  return (
    <p className="border-b border-line px-4 py-2 text-[12.5px] text-ink-3">
      {children}{' '}
      {rooms && (
        <NavLink to={rooms} className="font-semibold text-pine underline-offset-2 hover:underline">
          去房态 →
        </NavLink>
      )}
    </p>
  );
}

/** 「上钟中」页签：卡片，离下钟最近的在前；↑ ↓ 选、回车或点一张看这位技师 */
export function ServingBoard({ board, list, cur, onOpen }: { board: ClockroomBoard; list: BoardSession[]; cur: number; onOpen: (s: BoardSession) => void }) {
  // 倒计时每秒走一次（以服务器时间为准，前台电脑的钟不准也不影响）；只有开着这个页签时才每秒重画
  const now = useServerNow(board.serverTime, 1000);
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="clock-serving">
      <TabNote>技师在钟上的，倒计时按服务器时间走，快到钟（{board.rules.remindMinutes} 分钟内）黄、超时红。↑ ↓ 选，回车或点一张看这位技师；下钟、加钟、转钟、退钟、换项目在房态做。</TabNote>
      {list.length === 0 ? (
        <p className="px-4 py-8 text-center text-[13px] text-ink-3">现在没有技师在钟上</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 2xl:grid-cols-3">
          {list.map((s, i) => {
            const v = servingLook(s, now, board.rules.remindMinutes);
            const tone = v?.over ? 'text-clay' : v?.soon ? 'text-yuzu-deep' : 'text-pine';
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onOpen(s)}
                className={cn('flex flex-col rounded-[14px] border bg-card p-4 text-left', v?.over ? 'border-clay/60' : v?.soon ? 'border-yuzu-deep/60' : 'border-line', i === cur && PICKED)}
                data-testid={`serving-${s.sessionNo}`}
                data-state={v?.over ? 'over' : v?.soon ? 'soon' : 'ok'}
              >
                <span className="flex w-full items-baseline gap-2">
                  <span className="num text-[22px] font-bold">{s.techNo}</span>
                  <span className="min-w-0 flex-1 truncate text-[15px] font-bold">{s.techName}</span>
                  {callBadge(s)}
                </span>
                <span className="mt-1 block w-full truncate text-[13px] text-ink-2">
                  {guestLine(s)} · {room(s)}
                </span>
                <span className="mt-3 flex w-full items-baseline justify-between gap-2">
                  <span className={cn('num text-[26px] font-bold', tone)} data-testid={`clock-timer-${s.sessionNo}`}>
                    {v?.timer ?? '—'}
                  </span>
                  <span className="text-[12px] text-ink-3">
                    {s.startedAt ? formatTime(s.startedAt) : ''} – {s.plannedEnd ? formatTime(s.plannedEnd) : ''} · {s.minutes} 分钟
                  </span>
                </span>
                <span className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full bg-paper-2">
                  <span className={cn('block h-full rounded-full', v?.over ? 'bg-clay' : v?.soon ? 'bg-yuzu-deep' : 'bg-pine')} style={{ width: `${(v?.progress ?? 0) * 100}%` }} />
                </span>
                {/* 钟的状态（YS-2）：16 像素加图标，超时红、快到钟黄（同旧版） */}
                <span className={cn('mt-1 flex min-h-6 items-center gap-1 text-[16px] font-bold', tone)} data-testid={`clock-state-${s.sessionNo}`}>
                  {v?.note && <AlarmClock className="size-4 shrink-0" aria-hidden />}
                  {v?.note}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** 「待上钟」页签：派了钟、技师还没到房的；回车、F5 或点「叫号」重叫 */
export function WaitingTable({
  board,
  list,
  cur,
  now,
  onPick,
  onCall,
  onArrive,
}: {
  board: ClockroomBoard;
  list: BoardSession[];
  cur: number;
  now: number;
  onPick: (i: number) => void;
  onCall: (s: BoardSession) => void;
  /** 12.08 第 2 批：准备中的钟「确认到岗」 */
  onArrive: (s: BoardSession) => void;
}) {
  const columns: DataColumn<BoardSession>[] = [
    {
      key: 'tech',
      header: '技师',
      className: 'pl-4',
      cell: (s) => (
        <>
          <span className="num font-bold">{s.techNo}</span> <span className="font-semibold">{s.techName}</span>
        </>
      ),
    },
    { key: 'call', header: '方式', cell: callBadge },
    { key: 'guest', header: '手牌 · 客人 · 项目', cellClassName: 'text-ink-2', cell: guestLine },
    { key: 'room', header: '房间', cellClassName: 'text-ink-2', cell: room },
    {
      key: 'at',
      header: '派钟',
      cell: (s) => {
        const w = waitingLook(s, board.technicians, now);
        return (
          <span className={cn(w.late ? 'font-semibold text-clay' : 'text-ink-2')}>
            {formatTime(s.createdAt)} 派 · {w.prep ?? (w.queued ? '在等上一钟' : `已等 ${w.waited} 分钟`)}
          </span>
        );
      },
    },
    {
      key: 'go',
      header: '',
      cell: (s) => (
        <span className="flex gap-1.5">
          {s.prepUntil && (
            <button
              type="button"
              onClick={() => onArrive(s)}
              className="tap relative h-8 rounded-full bg-pine px-3 text-[12.5px] font-semibold text-paper hover:bg-pine-hover"
              data-testid={`waiting-arrive-${s.sessionNo}`}
            >
              确认到岗
            </button>
          )}
          <button
            type="button"
            onClick={() => onCall(s)}
            className="tap relative h-8 rounded-full border border-line px-3 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
            data-testid={`waiting-call-${s.sessionNo}`}
          >
            叫号
          </button>
        </span>
      ),
    },
  ];
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="clock-waiting">
      <TabNote>
        派了钟、技师还没到房的，派了 5 分钟还没到标红；泡池派的先「准备中」，过了准备截止标红，到了回车或点「确认到岗」才上钟计时。↑ ↓ 选，回车或 F5
        重叫（上钟播报会再念一次）；上钟、到房核对、转钟、换项目、取消在房态做。
      </TabNote>
      <DataTable
        columns={columns}
        rows={list}
        rowKey={(s) => s.id}
        variant="plain"
        stickyHeader
        onRowClick={(s) => onPick(list.indexOf(s))}
        rowLabel={(s) => `${s.techNo} 号 ${s.techName} 手牌 ${s.tagCode}`}
        rowClassName={(s) => (list.indexOf(s) === cur ? PICKED : undefined)}
        rowTestId={(s) => `waiting-${s.sessionNo}`}
        empty="没有待上钟的"
        caption="待上钟"
        tableClassName="w-full min-w-[640px]"
      />
    </div>
  );
}

/** 「钟房日志」页签：今天的全部记录，最新的在上；输入框里敲的字筛记录（工号、名字、类型、内容） */
export function ClockLogTable({ events, total }: { events: ClockEvent[]; total: number }) {
  const columns: DataColumn<ClockEvent>[] = [
    { key: 'at', header: '时间', className: 'pl-4', cellClassName: 'num text-ink-3', cell: (e) => formatTime(e.at) },
    { key: 'kind', header: '类型', cell: (e) => <Badge tone={logAlert(e.kind) ? 'clay' : 'neutral'}>{EVENT_KIND_LABELS[e.kind]}</Badge> },
    { key: 'tech', header: '技师', cellClassName: 'font-semibold', cell: (e) => (e.techNo ? `${e.techNo} 号 ${e.techName ?? ''}` : '—') },
    { key: 'text', header: '内容', cellClassName: 'text-ink-2', cell: (e) => e.text },
    { key: 'staff', header: '经办', cellClassName: 'text-ink-3', cell: (e) => e.staffName },
  ];
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="clock-log-all">
      <p className="border-b border-line px-4 py-2 text-[12.5px] text-ink-3">
        今天的上牌、派钟、跳过、上下钟、加钟、退钟与排位调整（只追加，不能改），共 {total} 条{events.length !== total ? `，筛出 ${events.length} 条` : ''}。敲工号、名字或字筛，Esc 清掉。
      </p>
      <DataTable
        columns={columns}
        rows={events}
        rowKey={(e) => e.id}
        variant="plain"
        stickyHeader
        rowTestId={(e) => `log-${e.id}`}
        empty={total ? '没有对得上的记录；按 Esc 清掉' : '今天还没有记录'}
        caption="钟房日志"
        tableClassName="w-full min-w-[640px]"
      />
    </div>
  );
}

const MOVED_KEY = 'yuzu.clock.announcerMoved';

/** 上钟播报不在钟房（回测整改 P03，同旧版的提示）：去上钟播报；「知道了」以后这台设备不再提示 */
export function AnnouncerTip() {
  const [gone, setGone] = useState(() => readPref(MOVED_KEY) === '1');
  if (gone) return null;
  return (
    <div className="rounded-[14px] border border-lake/40 bg-lake-soft px-4 py-2.5 text-[12.5px] text-ink-2" data-testid="clock-announcer-moved">
      <span className="block font-bold text-ink">上钟播报移到了「技师 → 上钟播报」</span>
      自动叫号、重播、音量与静音、播报记录都在那一页，要出声的终端开着那一页；这里按 F5 叫号照旧记一条叫号。
      <span className="mt-1 flex gap-3">
        <Link to="/crm/announcer" className="font-bold text-lake hover:underline" data-testid="clock-go-announcer">
          去上钟播报
        </Link>
        <button
          type="button"
          className="tap relative font-semibold text-ink-3 hover:text-ink"
          onClick={() => {
            setGone(true);
            savePref(MOVED_KEY, '1'); // 存不了：这一次照样收起
          }}
          data-testid="clock-announcer-ok"
        >
          知道了
        </button>
      </span>
    </div>
  );
}
