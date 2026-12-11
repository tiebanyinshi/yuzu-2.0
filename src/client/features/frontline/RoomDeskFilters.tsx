/**
 * 房态新版的筛选：房型页签、状态小块（含下钟超时、过夜）、房间消费、休息大厅分区。从 RoomDeskPage 拆出来（8.3.23，页面行数有上限）。
 * 8.3.23 换到原地址之前补的（docs/FRONTLINE_ROOMS.md 第 2.10 节 R-13）：地址上的筛选照柚子旧版房态认——
 * ?tab=（房型的键，或 hotel / party = 第一个客房 / 派对房页签）、?status=、?overnight=1、?zone=（分区编号或 none）；
 * 页面上改了筛选也写回地址（刷新、转发照样是这几样），房间消费不写。
 * 第三批：平面图视图（?view=map，R-17）也记在地址上；房号从大到小排（R-18）照旧版记在这台设备上（与旧版同一个键）。
 * CRM 房态 P02 需求 11（店主 2026-12-08）：按部门分开，房型页签、状态小块、数量都只算这个部门的，不交叉显示。
 * 第二份文档需求 3（店主 2026-12-09）：两个部门各是侧栏上的一个入口——「康美养生」（/crm/room-center）、休闲娱乐的房间（/crm/leisure/rooms），
 * 页面里不再切；另一个部门的房间（敲房号、提醒点进来的）右边照样看详情，格子不动。
 * 店主 2026-12-10：同一个大类的房型合成一个页签（按摩房下有按摩中式房、按摩泰式房），选了大类下面一行再按房型分；
 * 一间房都没有的房型按它的板块放在那一页；不再有「其他」页签（没归到房型的房间只在「全部」里）。
 * 店主 2026-12-11：休息大厅分区（第几排）只在休息大厅那个页签里出，只数休息大厅的床位；「全部」和别的页签（足浴房、轰趴房……）不出，
 * 换页签清掉分区筛选（原来开单即占用的房间——棋牌房、轰趴房——也算进「床位」，那些页签里多出一行分区）。
 */
import { useEffect, useMemo, useState } from 'react';
import type { SetURLSearchParams } from 'react-router';
import { ArrowDownWideNarrow, ArrowUpNarrowWide } from 'lucide-react';
import {
  arrangeRooms,
  ROOM_SORT_KEY_LABELS,
  ROOM_SORT_KEYS,
  ROOM_STATUS_LABELS,
  ROOM_STATUSES,
  roomOrderLabel,
  type RoomCard as Room,
  type RoomCenterBoard,
  type RoomOrder,
  type RoomSortKey,
  type RoomStatus,
} from '@shared/room-center';
import { DEPARTMENT_NAMES, type RoomDepartment } from '@shared/room-center-rules';
import { cn } from '../../lib/utils';
import { Kbd } from '../../components/ui';
import { ALL_TABS, filtersFromUrl, filtersToUrl, groupTabs, readRoomOrder, readRoomSortKey, resolveTab, saveRoomOrder, saveRoomSortKey, tabKeys, type RoomView } from './roomDeskMerge';
import { isLobbyBed, overdueOf, zoneBedsOf } from './roomDeskModel';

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

/** 两个部门（板块）的名字：第二份文档需求 3（店主 2026-12-09）房态中心改名「康美养生」，休闲娱乐在侧栏另有入口 */
export const DEPARTMENT_LABELS = DEPARTMENT_NAMES;

export function useRoomFilters(c: {
  board: RoomCenterBoard | undefined;
  rooms: Room[];
  now: number;
  gridNow: number;
  showMoney: boolean;
  params: URLSearchParams;
  setParams: SetURLSearchParams;
  no: (title: string, body?: string) => void;
  /** 这一页是哪个部门（板块）：康美养生（/crm/room-center）或休闲娱乐的房间（/crm/leisure/rooms），各是侧栏上的一个入口，页面里不切 */
  dept: RoomDepartment;
  /** 这一页正要跳到另一个部门的页（旧链接上的页签是那边的）：不认地址、不往地址里写，免得跳之前把地址改回这一页 */
  leaving?: boolean;
}) {
  const { board, rooms: all, params, setParams, no, dept } = c;
  const rooms = useMemo(() => all.filter((r) => r.department === dept), [all, dept]);
  // 需求 11：页签只列这个部门的房间所在的房型，数量也按这个部门的算；一间都没有的空房型按它的板块放（店主 2026-12-10：宠物轰趴房、派对房不在康美养生）
  const cats = useMemo(
    () =>
      (board?.categories ?? []).flatMap((x) => {
        const mine = rooms.filter((r) => r.categoryKey === x.key);
        const n = mine.length;
        if (!(n > 0 || (x.counts.total === 0 && x.department === dept))) return [];
        // 第二份文档需求 3：一个房型的房间分在两个部门（旧的默认房型「派对房」里有娱乐室，娱乐室这一版起归康美养生）——页签写这个部门里的业态
        const split = n > 0 && all.some((r) => r.categoryKey === x.key && r.department !== dept);
        return [{ ...x, name: split ? [...new Set(mine.map((r) => r.businessType))].join('、') : x.name, counts: { ...x.counts, total: n } }];
      }),
    [board, rooms, all, dept],
  );
  /** 页签那一行：按大类合并（只有一个房型的大类就是那个房型） */
  const groups = useMemo(() => groupTabs(cats), [cats]);
  // 不用看板就认得的（状态、只看过夜、视图）打开页面就照地址摆好：看板还没取到时点了「平面图」、状态，不能等看板到了又被地址改回去
  const [first] = useState(() => filtersFromUrl(params, [], []));
  const [tab, setTab] = useState(ALL_TABS);
  const [status, setStatus] = useState<RoomStatus | null>(first.status);
  const [extra, setExtra] = useState<Extra>(first.overnight ? 'overnight' : null);
  const [spend, setSpend] = useState<Spend | null>(null);
  const [zone, setZone] = useState<number | 'none' | null>(null);
  const [view, setView] = useState<RoomView>(first.view);
  const [order, setOrderState] = useState<RoomOrder>(readRoomOrder);
  const [sortKey, setSortKeyState] = useState<RoomSortKey>(readRoomSortKey);
  /** 房型页签、大厅区域要看板才认得：看板第一次取到时照地址摆好；摆好以前不往地址里写（免得把地址上的筛选先抹掉） */
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || !board || c.leaving) return;
    const f = filtersFromUrl(
      params,
      board.categories,
      board.hallZones.map((z) => z.id),
    );
    // 地址上的房型页签不在这一页的页签里（另一个部门的；全在那边的页面已经跳过去了）不认，看全部；空的房型在康美养生照样认
    setTab(resolveTab(f.tab, cats));
    setZone(f.zone);
    setReady(true);
  }, [ready, board, params, cats, c.leaving]);

  const keys = useMemo(() => tabKeys(tab, cats), [tab, cats]);
  const inTab = useMemo(() => rooms.filter((r) => keys === null || keys.includes(r.categoryKey)), [rooms, keys]);
  /** 这个页签里的休息大厅床位：只有选了休息大厅那个页签（不是「全部」）才按分区筛（店主 2026-12-11） */
  const lobbyBeds = useMemo(() => zoneBedsOf(inTab, keys === null), [inTab, keys]);
  const zoneOn = lobbyBeds.length > 0 ? zone : null;
  // 地址上写的是用上的分区：不在休息大厅页签时不写（旧链接只带了 ?zone= 的也不认）
  useEffect(() => {
    if (!ready || c.leaving) return;
    const next = filtersToUrl(params, { tab, status, overnight: extra === 'overnight', zone: zoneOn, view });
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [ready, params, setParams, tab, status, extra, zoneOn, view, c.leaving]);
  /** 选中的页签所在的大类（选了大类里的一个房型，大类照样亮着） */
  const group = groups.find((g) => g.key === tab || g.members.some((m) => m.key === tab)) ?? null;
  const { gridNow } = c;
  /** 按房型排（需求 8）：房型页签上的名字（看板的房型），没归到房型的写业态 */
  const typeName = useMemo(() => {
    const names = new Map((board?.categories ?? []).map((x) => [x.key, x.name]));
    return (r: Room) => names.get(r.categoryKey) ?? r.businessType;
  }, [board?.categories]);
  const shown = useMemo(
    () =>
      arrangeRooms(
        inTab.filter(
          (r) =>
            (!status || r.status === status) &&
            (extra !== 'overdue' || overdueOf(r, gridNow)) &&
            (extra !== 'overnight' || r.guests.some((g) => g.overnight)) &&
            (!spend || inSpend(r, spend)) &&
            (zoneOn === null || (isLobbyBed(r) && (zoneOn === 'none' ? !r.hallZone : r.hallZone?.id === zoneOn))),
        ),
        { order, overnightOnly: false, key: sortKey, typeName },
      ),
    [inTab, status, extra, spend, zoneOn, gridNow, order, sortKey, typeName],
  );
  const overdueN = inTab.filter((r) => overdueOf(r, c.now)).length;
  const nightN = inTab.filter((r) => r.guests.some((g) => g.overnight)).length;
  const countOf = (s: RoomStatus) => inTab.filter((r) => r.status === s).length;
  const filtering = !!status || !!extra || !!spend || zoneOn !== null;

  return {
    view,
    order,
    sortKey,
    dept,
    /** 这个部门的房间（「全部」页签的数量） */
    rooms,
    tab,
    status,
    extra,
    spend,
    zone: zoneOn,
    /** 分区那一行数的床位：只在休息大厅的页签里有 */
    lobbyBeds,
    cats,
    groups,
    group,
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
      setZone(null);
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
    /** 需求 8：按房号 / 房型 / 房态排（方向照「从小到大 / 从大到小」那个按钮） */
    setSortKey: (v: RoomSortKey) => {
      setSortKeyState(v);
      saveRoomSortKey(v);
    },
    /** 按预约入住（R-20）：到房间卡片、第一个客房页签，筛选清掉 */
    goHotel: () => {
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
      // 另一个部门的房间（敲房号、提醒点进来的）不在这一页的格子里：右边照样是它的详情，格子不动
      if (r && r.department !== dept) return;
      if (r && keys !== null && !keys.includes(r.categoryKey)) {
        setTab(ALL_TABS);
        setZone(null);
      }
      if (status && (anyStatus || r?.status !== status)) setStatus(null);
    },
    /** Tab / Shift+Tab 换房型（按大类那一行换） */
    turnTab: (delta: number) => {
      const all = [ALL_TABS, ...groups.map((x) => x.key)];
      setTab(all[(all.indexOf(group?.key ?? ALL_TABS) + delta + all.length) % all.length]!);
      setStatus(null);
      setZone(null);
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
        // 房态优化需求 8（店主 2026-12-11）：按房号、房型、房态排，升序 / 降序；只排这一页筛出来的卡片，记在这台设备上
        <span className="flex items-center gap-1" role="group" aria-label="房间排序" data-testid="room-sort">
          <span className="text-[12px] text-ink-3">排序</span>
          <span className="flex rounded-full border border-line bg-paper-2 p-0.5">
            {ROOM_SORT_KEYS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => f.setSortKey(k)}
                aria-pressed={f.sortKey === k}
                className={cn('tap relative h-7 rounded-full px-2.5 text-[12.5px] font-semibold', f.sortKey === k ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
                data-testid={`room-sort-${k}`}
              >
                {ROOM_SORT_KEY_LABELS[k]}
              </button>
            ))}
          </span>
          <button
            type="button"
            onClick={() => f.setOrder(f.order === 'asc' ? 'desc' : 'asc')}
            aria-pressed={f.order === 'desc'}
            className={chip(f.order === 'desc')}
            title="点一下反过来排；记在这台设备上"
            data-testid="room-order-toggle"
          >
            {f.order === 'desc' ? <ArrowDownWideNarrow className="size-3.5" aria-hidden /> : <ArrowUpNarrowWide className="size-3.5" aria-hidden />}
            {roomOrderLabel(f.sortKey, f.order)}
          </button>
        </span>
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
  const { tab, status, extra, spend, zone, inTab, lobbyBeds: hallBeds } = f;
  const total = f.rooms.length;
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
        <div role="tablist" aria-label="房型" className="flex flex-wrap gap-1" data-testid="room-tabs">
          {[{ key: ALL_TABS, name: '全部', n: total }, ...f.groups].map((x) => {
            const on = x.key === (f.group?.key ?? ALL_TABS);
            return (
              <button
                key={x.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => f.pickTab(x.key)}
                className={cn('tap relative h-9 rounded-full px-3.5 text-[14px] font-semibold', on ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
              >
                {x.name} <span className="num ml-1 opacity-80">{x.n}</span>
              </button>
            );
          })}
        </div>
        <span className="text-[12px] text-ink-3">
          <Kbd>Tab</Kbd> 换房型
        </span>
        <ViewChips f={f} />
      </div>
      {f.group && f.group.members.length > 0 && (
        // 大类里的细分房型（店主 2026-12-10）：「全部」是整个大类
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-paper-2 px-4 py-1.5" role="group" aria-label={`${f.group.name}里的房型`} data-testid="room-subtabs">
          {[{ key: f.group.key, name: `全部${f.group.name}`, n: f.group.n }, ...f.group.members.map((m) => ({ key: m.key, name: m.name, n: m.counts.total }))].map((x) => (
            <button key={x.key} type="button" onClick={() => f.pickTab(x.key)} aria-pressed={x.key === tab} className={chip(x.key === tab)} data-testid={`room-subtab-${x.key}`}>
              {x.name} <span className="num opacity-70">{x.n}</span>
            </button>
          ))}
        </div>
      )}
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
