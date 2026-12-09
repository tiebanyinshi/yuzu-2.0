/**
 * 房态新版的筛选：房型页签、状态小块（含下钟超时、过夜）、房间消费、休息大厅分区。从 RoomDeskPage 拆出来（8.3.23，页面行数有上限）。
 * 8.3.23 换到原地址之前补的（docs/FRONTLINE_ROOMS.md 第 2.10 节 R-13）：地址上的筛选照柚子旧版房态认——
 * ?tab=（房型的键，或 hotel / party = 第一个客房 / 派对房页签）、?status=、?overnight=1、?zone=（分区编号或 none）；
 * 页面上改了筛选也写回地址（刷新、转发照样是这几样），房间消费不写。
 * 第三批：平面图视图（?view=map，R-17）也记在地址上；房号从大到小排（R-18）照旧版记在这台设备上（与旧版同一个键）。
 * CRM 房态 P02 需求 11（店主 2026-12-08）：按部门分开——默认只看康美部的房间，「休闲娱乐」一个开关切过去（?dept=leisure），
 * 房型页签、状态小块、数量都只算这个部门的，不交叉显示；地址上的房型页签是休闲娱乐的、要选中的房间在另一个部门的，自动切过去。
 */
import { useEffect, useMemo, useState } from 'react';
import type { SetURLSearchParams } from 'react-router';
import { arrangeRooms, ROOM_ORDER_LABELS, ROOM_STATUS_LABELS, ROOM_STATUSES, type RoomCard as Room, type RoomCenterBoard, type RoomOrder, type RoomStatus } from '@shared/room-center';
import type { RoomDepartment } from '@shared/room-center-rules';
import { cn } from '../../lib/utils';
import { Kbd } from '../../components/ui';
import { ALL_TABS, filtersFromUrl, filtersToUrl, readRoomOrder, saveRoomOrder, type RoomView } from './roomDeskMerge';
import { overdueOf } from './roomDeskModel';

/** 房间消费的几档（照 demo）；输「500-1000」「>500」「<300」另加一档。金额是分 */
type Spend = { label: string; min: number | null; max: number | null };
const SPENDS: Spend[] = [
  { label: '不限', min: null, max: null },
  { label: '¥300 以下', min: null, max: 30_000 },
  { label: '¥300–800', min: 30_000, max: 80_000 },
  { label: '¥800 以上', min: 80_000, max: null },
];
/** 输入框里的消费范围：500-1000、>500、<300（元） */
function parseSpend(raw: string): Spend | null {
  const t = raw.replace(/\s+/g, '').replace(/[¥￥元]/g, '');
  let m = t.match(/^(\d+)[-–~～](\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
    return { label: `¥${a}–${b}`, min: a! * 100, max: b! * 100 };
  }
  m = t.match(/^[>＞](\d+)$/);
  if (m) return { label: `¥${m[1]} 以上`, min: Number(m[1]) * 100, max: null };
  m = t.match(/^[<＜](\d+)$/);
  if (m) return { label: `¥${m[1]} 以下`, min: null, max: Number(m[1]) * 100 };
  return null;
}
const inSpend = (r: Room, sp: Spend) => r.amount !== null && r.amount > 0 && (sp.min === null || r.amount >= sp.min) && (sp.max === null || r.amount < sp.max);

type Extra = 'overdue' | 'overnight' | null;

/** 需求 11 的两个部门（板块） */
export const DEPARTMENTS: { key: RoomDepartment; label: string }[] = [
  { key: 'kangmei', label: '康美部' },
  { key: 'leisure', label: '休闲娱乐' },
];

export function useRoomFilters(c: {
  board: RoomCenterBoard | undefined;
  rooms: Room[];
  now: number;
  gridNow: number;
  showMoney: boolean;
  params: URLSearchParams;
  setParams: SetURLSearchParams;
  no: (title: string, body?: string) => void;
}) {
  const { board, rooms: all, params, setParams, no } = c;
  const [dept, setDept] = useState<RoomDepartment>(() => (params.get('dept') === 'leisure' ? 'leisure' : 'kangmei'));
  const rooms = useMemo(() => all.filter((r) => r.department === dept), [all, dept]);
  // 需求 11：页签只列这个部门的房间所在的房型，数量也按这个部门的算（一间都没有的空房型只在康美部列）
  const cats = useMemo(
    () =>
      (board?.categories ?? []).flatMap((x) => {
        const n = rooms.filter((r) => r.categoryKey === x.key).length;
        return n > 0 || (x.counts.total === 0 && dept === 'kangmei') ? [{ ...x, counts: { ...x.counts, total: n } }] : [];
      }),
    [board, rooms, dept],
  );
  const deptCount = (d: RoomDepartment) => all.filter((r) => r.department === d).length;
  // 不用看板就认得的（状态、只看过夜、视图）打开页面就照地址摆好：看板还没取到时点了「平面图」、状态，不能等看板到了又被地址改回去
  const [first] = useState(() => filtersFromUrl(params, [], []));
  const [tab, setTab] = useState(ALL_TABS);
  const [status, setStatus] = useState<RoomStatus | null>(first.status);
  const [extra, setExtra] = useState<Extra>(first.overnight ? 'overnight' : null);
  const [spend, setSpend] = useState<Spend | null>(null);
  const [zone, setZone] = useState<number | 'none' | null>(null);
  const [view, setView] = useState<RoomView>(first.view);
  const [order, setOrderState] = useState<RoomOrder>(readRoomOrder);
  /** 房型页签、大厅区域要看板才认得：看板第一次取到时照地址摆好；摆好以前不往地址里写（免得把地址上的筛选先抹掉） */
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || !board) return;
    const f = filtersFromUrl(
      params,
      board.categories,
      board.hallZones.map((z) => z.id),
    );
    setTab(f.tab);
    setZone(f.zone);
    // 地址上的房型页签是另一个部门的（旧地址 ?tab=party 这一类）：切到那个部门
    const tabRoom = f.tab === ALL_TABS ? undefined : board.rooms.find((r) => r.categoryKey === f.tab);
    if (tabRoom) setDept(tabRoom.department);
    setReady(true);
  }, [ready, board, params]);
  useEffect(() => {
    if (!ready) return;
    const next = filtersToUrl(params, { tab, status, overnight: extra === 'overnight', zone, view });
    if (dept === 'leisure') next.set('dept', 'leisure');
    else next.delete('dept');
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [ready, params, setParams, tab, status, extra, zone, view, dept]);

  const inTab = useMemo(() => rooms.filter((r) => tab === ALL_TABS || r.categoryKey === tab), [rooms, tab]);
  const { gridNow } = c;
  const shown = useMemo(
    () =>
      arrangeRooms(
        inTab.filter(
          (r) =>
            (!status || r.status === status) &&
            (extra !== 'overdue' || overdueOf(r, gridNow)) &&
            (extra !== 'overnight' || r.guests.some((g) => g.overnight)) &&
            (!spend || inSpend(r, spend)) &&
            (zone === null || (r.kind === 'hall' && (zone === 'none' ? !r.hallZone : r.hallZone?.id === zone))),
        ),
        { order, overnightOnly: false },
      ),
    [inTab, status, extra, spend, zone, gridNow, order],
  );
  const overdueN = inTab.filter((r) => overdueOf(r, c.now)).length;
  const nightN = inTab.filter((r) => r.guests.some((g) => g.overnight)).length;
  const countOf = (s: RoomStatus) => inTab.filter((r) => r.status === s).length;
  const filtering = !!status || !!extra || !!spend || zone !== null;

  return {
    view,
    order,
    dept,
    deptCount,
    /** 这个部门的房间（「全部」页签的数量） */
    rooms,
    pickDept: (d: RoomDepartment) => {
      setDept(d);
      setTab(ALL_TABS);
      setStatus(null);
      setExtra(null);
      setZone(null);
    },
    tab,
    status,
    extra,
    spend,
    zone,
    cats,
    inTab,
    shown,
    overdueN,
    nightN,
    countOf,
    /** 有筛选或不在「全部」页签（Esc 清掉） */
    any: filtering || tab !== ALL_TABS,
    pickTab: (key: string) => {
      setTab(key);
      setStatus(null);
    },
    setStatus,
    setExtra,
    setSpend,
    setZone,
    setView,
    setOrder: (v: RoomOrder) => {
      setOrderState(v);
      saveRoomOrder(v);
    },
    /** 按预约入住（R-20）：到房间卡片、第一个客房页签，筛选清掉 */
    goHotel: () => {
      setDept('kangmei');
      setTab(board?.categories.find((x) => x.source === 'hotel')?.key ?? ALL_TABS);
      setStatus(null);
      setExtra(null);
      setSpend(null);
      setZone(null);
      setView('cards');
    },
    clear: () => {
      setTab(ALL_TABS);
      setStatus(null);
      setExtra(null);
      setSpend(null);
      setZone(null);
    },
    /** 要选中的房间被页签、状态筛选挡住时放开，让它看得见（照 demo）；anyStatus：有状态筛选就放开 */
    reveal: (r: Room | null | undefined, anyStatus: boolean) => {
      if (r && r.department !== dept) {
        setDept(r.department);
        setTab(ALL_TABS);
        setZone(null);
      }
      if (r && tab !== ALL_TABS && r.categoryKey !== tab) setTab(ALL_TABS);
      if (status && (anyStatus || r?.status !== status)) setStatus(null);
    },
    /** Tab / Shift+Tab 换房型 */
    turnTab: (delta: number) => {
      const all = [ALL_TABS, ...cats.map((x) => x.key)];
      setTab(all[(all.indexOf(tab) + delta + all.length) % all.length]!);
      setStatus(null);
    },
    /** F12 按状态轮着筛：全部、各状态、下钟超时、过夜（照 demo） */
    turnStatus: () => {
      const all: (RoomStatus | 'overdue' | 'overnight' | null)[] = [
        null,
        ...ROOM_STATUSES.filter((s) => countOf(s) > 0),
        ...(overdueN ? (['overdue'] as const) : []),
        ...(nightN ? (['overnight'] as const) : []),
      ];
      const next = all[(all.indexOf(extra ?? status) + 1) % all.length] ?? null;
      setStatus(next === 'overdue' || next === 'overnight' ? null : next);
      setExtra(next === 'overdue' || next === 'overnight' ? next : null);
      no(next ? `只看「${next === 'overdue' ? '下钟超时' : next === 'overnight' ? '过夜' : ROOM_STATUS_LABELS[next]}」` : '看全部状态', '再按 F12 换下一种');
    },
    /** 输入框里敲的是消费范围（500-1000、>500、<300）就按它筛，返回 true */
    trySpend: (raw: string): boolean => {
      const sp = parseSpend(raw);
      if (!sp) return false;
      if (!c.showMoney) {
        no('你的岗位看不到房间消费');
        return true;
      }
      setSpend(sp);
      no(inTab.some((r) => inSpend(r, sp)) ? `按房间消费筛：${sp.label}` : `没有消费在 ${sp.label} 的房间`, 'Esc 取消');
      return true;
    },
  };
}

type Filters = ReturnType<typeof useRoomFilters>;

const chip = (on: boolean) =>
  cn('tap relative flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold', on ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2');

/** 房间卡片 / 平面图（R-17）、房号排序（R-18）：房型页签那一行的右边 */
function ViewChips({ f }: { f: Filters }) {
  return (
    <div className="ml-auto flex flex-wrap items-center gap-1.5" data-testid="room-view">
      {f.view === 'cards' && (
        <button
          type="button"
          onClick={() => f.setOrder(f.order === 'asc' ? 'desc' : 'asc')}
          aria-pressed={f.order === 'desc'}
          className={chip(f.order === 'desc')}
          title="记在这台设备上"
          data-testid="room-order-toggle"
        >
          {ROOM_ORDER_LABELS[f.order]}
        </button>
      )}
      {(['cards', 'map'] as const).map((v) => (
        <button key={v} type="button" onClick={() => f.setView(v)} aria-pressed={f.view === v} className={chip(f.view === v)} data-testid={`room-view-${v}`}>
          {v === 'cards' ? '房态' : '平面图'}
        </button>
      ))}
      <span className="text-[12px] text-ink-3">
        <Kbd>pm</Kbd> 换视图
      </span>
    </div>
  );
}

/** 房型页签、状态小块、房间消费、休息大厅分区（房间卡片上面那几行）；平面图只留一行 */
export function RoomFilterBars({ f, board, showMoney }: { f: Filters; board: RoomCenterBoard | undefined; showMoney: boolean }) {
  const { tab, status, extra, spend, zone, inTab } = f;
  const total = f.rooms.length;
  const hallBeds = inTab.filter((r) => r.kind === 'hall');
  if (f.view === 'map')
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <span className="text-[13px] font-semibold text-ink-2">平面图：点图上的房间，右边看这间房的详情；按房间的颜色看状态</span>
        <ViewChips f={f} />
      </div>
    );
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        {/* 需求 11：先选部门（板块），下面的房型、状态只算这个部门的 */}
        {f.deptCount('leisure') > 0 && (
          <div className="flex rounded-full border border-line bg-paper-2 p-0.5" role="group" aria-label="部门" data-testid="room-dept">
            {DEPARTMENTS.map((d) => (
              <button
                key={d.key}
                type="button"
                onClick={() => f.pickDept(d.key)}
                aria-pressed={f.dept === d.key}
                className={cn('tap relative h-8 rounded-full px-3 text-[13px] font-semibold', f.dept === d.key ? 'bg-ink text-paper' : 'text-ink-2')}
                data-testid={`room-dept-${d.key}`}
              >
                {d.label} <span className="num opacity-80">{f.deptCount(d.key)}</span>
              </button>
            ))}
          </div>
        )}
        <div role="tablist" aria-label="房型" className="flex flex-wrap gap-1" data-testid="room-tabs">
          {[{ key: ALL_TABS, name: '全部', n: total }, ...f.cats.map((x) => ({ key: x.key, name: x.name, n: x.counts.total }))].map((x) => (
            <button
              key={x.key}
              type="button"
              role="tab"
              aria-selected={x.key === tab}
              onClick={() => f.pickTab(x.key)}
              className={cn('tap relative h-9 rounded-full px-3.5 text-[14px] font-semibold', x.key === tab ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
            >
              {x.name} <span className="num ml-1 opacity-80">{x.n}</span>
            </button>
          ))}
        </div>
        <span className="text-[12px] text-ink-3">
          <Kbd>Tab</Kbd> 换房型
        </span>
        <ViewChips f={f} />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" data-testid="room-chips">
        <button type="button" onClick={() => f.setStatus(null)} aria-pressed={!status} className={chip(!status)}>
          全部 <span className="num opacity-70">{inTab.length}</span>
        </button>
        {ROOM_STATUSES.map((s) => (
          <button key={s} type="button" onClick={() => f.setStatus(s === status ? null : s)} aria-pressed={s === status} className={chip(s === status)} data-testid={`chip-${s}`}>
            {ROOM_STATUS_LABELS[s]} <span className="num opacity-70">{f.countOf(s)}</span>
          </button>
        ))}
        {f.overdueN > 0 && (
          <button
            type="button"
            onClick={() => f.setExtra(extra === 'overdue' ? null : 'overdue')}
            aria-pressed={extra === 'overdue'}
            className={cn(chip(extra === 'overdue'), 'text-clay')}
            data-testid="chip-overdue"
          >
            下钟超时 <span className="num opacity-70">{f.overdueN}</span>
          </button>
        )}
        {f.nightN > 0 && (
          <button
            type="button"
            onClick={() => f.setExtra(extra === 'overnight' ? null : 'overnight')}
            aria-pressed={extra === 'overnight'}
            className={chip(extra === 'overnight')}
            data-testid="chip-overnight"
          >
            过夜 <span className="num opacity-70">{f.nightN}</span>
          </button>
        )}
        <span className="text-[12px] text-ink-3">
          <Kbd>F12</Kbd> 按状态筛
        </span>
      </div>
      {showMoney && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-1.5" data-testid="room-spend">
          <span className="text-[12px] text-ink-3">房间消费</span>
          {SPENDS.map((x) => {
            const on = spend?.label === x.label || (!spend && x.min === null && x.max === null);
            return (
              <button key={x.label} type="button" onClick={() => f.setSpend(x.min === null && x.max === null ? null : x)} aria-pressed={on} className={chip(on)}>
                {x.label}
              </button>
            );
          })}
          {spend && !SPENDS.some((x) => x.label === spend.label) && (
            <button type="button" onClick={() => f.setSpend(null)} aria-pressed className={chip(true)} data-testid="room-spend-custom">
              {spend.label} ✕
            </button>
          )}
          <span className="text-[12px] text-ink-3">也可以输 500-1000、&gt;500、&lt;300</span>
        </div>
      )}
      {hallBeds.length > 0 && board && board.hallZones.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-1.5" data-testid="room-zones">
          <span className="text-[12px] text-ink-3">休息大厅分区</span>
          {[
            { id: null as number | 'none' | null, name: '全部', n: hallBeds.length },
            { id: 'none' as const, name: '未分区', n: hallBeds.filter((r) => !r.hallZone).length },
            ...board.hallZones.map((z) => ({ id: z.id, name: z.name, n: hallBeds.filter((r) => r.hallZone?.id === z.id).length })),
          ].map((z) => (
            <button key={String(z.id)} type="button" onClick={() => f.setZone(z.id)} aria-pressed={zone === z.id} className={chip(zone === z.id)}>
              {z.name} <span className="num opacity-70">{z.n}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
