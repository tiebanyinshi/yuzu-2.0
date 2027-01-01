/**
 * 前端线第二波（docs/FRONTLINE.md 第 8 节）：钟房新版。8.3.23 换到原地址 /crm/clockroom、旧版删了（店主 2026-12-03 QM9、QM10），
 * /crm/new/clockroom 与 /crm/clockroom-old 跳回原地址（查询参数照带）。
 * 照「收银员工作台」demo 的钟房页整页重做，不弹窗。
 *
 * 需求方 2026-11-30 定：新钟房只管人（上牌、下牌、暂离、调排位、休假、停牌）和盯叫号；
 * 派钟、上钟、下钟、加钟、退钟、换技师在房态新版（/crm/room-center）做，钟房和房态一起上。
 * 「待派钟」「叫号记录」「整班上班」「整班下班」四个页签照 demo 留着；技师 12.02（docs/TECH_V1202.md）接上了叫号记录（ClockDeskCalls）、
 * 整班上班 / 整班下班（ClockDeskRoll），技师牌的「叫号超时」一列，钟房记录里调排位的「撤销」（Ctrl+Z）。
 * 技师板块第 1 批（docs/TECH_1216.md 第 3 节）：一打开是看板；整班上班、整班下班并成看板旁边的「点到」（左上班、右下班）。
 *
 * 版面：左边一张技师表（工种、排位、技师、会做、班次、状态、今日钟、叫号超时），右边「刚刚」、选中这位的详情和动作、各队下一位、钟房记录；
 * 底部左是整页唯一的输入框和一排 F 键，右是「就地问一句」。接口都用现成的（/api/clockroom 及其动作），服务端一行没动。
 *
 * 8.3.23 换到原地址之前照旧版补的（docs/FRONTLINE_MERGE.md 第 3 节「钟房」，验收单第 2.10 节）：「上钟中」「待上钟」「钟房日志」三个页签（ClockDeskBoard.tsx）、
 * 页头今日统计、技师的性别等级与连续被退次数、顶部「结果待确认」带回（?resume=technician_state&t=）、预约到店带入派钟（?booking=，ClockDeskPending.tsx）、
 * 上钟播报的提示和链接；第二组：给空闲 / 在钟上的技师叫号、按项目分类与多个工种叠加筛、按状态排、取消休假、暂离中直接下牌与休假中停牌、
 * 休假自填原因与选不选「休完自动上牌」、休假单「去销假」（规矩在 clockDeskModel.ts）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownUp, ChevronDown } from 'lucide-react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import type { BookingDetail } from '@shared/bookings';
import {
  EVENT_KIND_LABELS,
  TECH_FILTER_LABELS,
  TECH_STATUS_ORDER,
  techFilterOf,
  type BoardSession,
  type BoardTechnician,
  type ClockEvent,
  type ClockroomBoard,
  type PendingLine,
  type TechFilter,
} from '@shared/clockroom';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { spaceLabel } from '@shared/spaces';
import { LEAVE_TYPE_LABELS, shiftTimeText, type LeaveType } from '@shared/technician-admin';
import { CALL_TYPE_LABELS, gradeLabel, skillsText, type CallType } from '@shared/technicians';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useServerNow } from '../../lib/serverClock';
import { useCan, useReasons, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Kbd, Notice } from '../../components/ui';
import { useTechHolds } from './techHolds';
import { useDeskKeys } from './deskKeys';
import { useRowPick } from './deskRowPick';
import { AskPanel, DeskInput, KeyChip, typeIntoInput, useAsk } from './deskKit';
import { PendingPanel, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { ClockPendingTable, dispatchBooking, dispatchPending } from './ClockDeskPending';
import { AnnouncerTip, ClockLogTable, ServingBoard, WaitingTable } from './ClockDeskBoard';
import {
  approvedLeaveText,
  awayText,
  bookingPlan,
  busyText,
  byStatus,
  callCheck,
  categoriesOf,
  genderText,
  extraKindsOf,
  inScope,
  kindOf,
  kindPositionOf,
  kindsText,
  leavePlan,
  leaveReasonProblem,
  leaveRequest,
  LEAVES_PATH,
  queueKindsOf,
  resumeTechOf,
  servingOf,
  signPlan,
  streakText,
  suspendPlan,
  todayText,
  toggled,
  waitingOf,
  type BookingCarry,
  type Refusal,
} from './clockDeskModel';
import { callsText, ClockCallsTable, useCallLog } from './ClockDeskCalls';
import { SeatOrderAlerts } from './SeatOrderAlerts';
import { ClockStartOverdueAlerts } from './ClockStartOverdueAlerts';
import { ClockDeskKanban, type BoardAlert } from './ClockDeskKanban';
import { BoardAlertPanel, TechLookupPanel } from './ClockDeskLookup';
import { inKind, laneOf } from '@shared/clockroom-board';
import { RollDesk, useRollDesk } from './ClockDeskRoll';
import { useCatalog } from '../../lib/queries';
import { clockroomKey, useClockroom } from './roomQueries';
import { autoFocusField } from '../../lib/keysMode';

type State = Exclude<TechFilter, 'all'>;
type TabKey = 'board' | 'roll' | 'techs' | 'serving' | 'waiting' | 'pending' | 'log' | 'calls';
/** 页签（照 demo 的五个；8.3.23 照旧版加了上钟中、待上钟、钟房日志；技师 12.02 接上了叫号记录、整班上班、整班下班） */
const TABS: { key: TabKey; name: string }[] = [
  // 技师板块第 1 批（docs/TECH_1216.md 第 3 节）：一打开停在看板；原来的技师牌（表格）留作第二个页签
  { key: 'board', name: '看板' },
  // 第 3.5 节：整班上班、整班下班并成「点到」，放在看板旁边（左栏上班、右栏下班）
  { key: 'roll', name: '点到' },
  { key: 'techs', name: '技师牌' },
  { key: 'serving', name: '上钟中' },
  { key: 'waiting', name: '待上钟' },
  // 待派钟（需求方 2026-12-01）：先放柚子现成的「前台点了没派的」，等候名单以后再说
  { key: 'pending', name: '待派钟' },
  { key: 'log', name: '钟房日志' },
  // 技师 12.02：叫号记录（今天每一次叫号、几分钟到房、超时标红）
  { key: 'calls', name: '叫号记录' },
];
/** 钟房的 F 键（照 demo 的键位）。st：ok 已接上；wait 还没有接口（暂未开放） */
const KEYS: { key: string; name: string; st: 'ok' | 'wait' }[] = [
  { key: 'F2', name: '上牌 / 下牌', st: 'ok' },
  { key: 'F3', name: '暂离 / 回来', st: 'ok' },
  { key: 'F4', name: '调排位', st: 'ok' },
  { key: 'F5', name: '叫号', st: 'ok' },
  { key: 'F6', name: '休假 / 取消休假', st: 'ok' },
  { key: 'F7', name: '排到队尾', st: 'ok' },
  { key: 'F8', name: '技师查询', st: 'ok' },
  { key: 'F9', name: '派待派钟', st: 'ok' },
  { key: 'F10', name: '停牌 / 复牌', st: 'ok' },
  { key: 'F12', name: '筛选', st: 'ok' },
];
/** 不在技师牌时按 F 键的提示 */
const TAB_KEYS_HINT: Partial<Record<TabKey, string>> = {
  pending: '待派钟页签里：回车或 F9 补派',
  serving: '上钟中页签里：回车看这位技师；下钟、加钟在房态做',
  waiting: '待上钟页签里：回车或 F5 重叫；准备中的回车是确认到岗',
  log: '钟房日志只能看；敲字筛记录',
};
/** 暂离的原因（照 demo 的三个） */
const REST_REASONS = ['用餐', '抽烟 / 休息', '临时有事'];
const LEAVE_TYPES: readonly LeaveType[] = ['personal', 'sick', 'rest', 'annual'];
const STATE_TONE: Record<State, string> = {
  idle: 'text-pine',
  brought: 'text-pine',
  serving: 'text-yuzu-deep',
  waiting: 'text-ink',
  rest: 'text-ink-2',
  leave: 'text-ink-3',
  suspended: 'text-clay',
  off: 'text-ink-3',
};
const doneOnFound = () => true as const;
const label = (t: BoardTechnician) => `${t.techNo} 号 ${t.name}`;
const refused = (x: unknown): x is Refusal => typeof x === 'object' && x !== null;

export function ClockDeskPage() {
  const session = useSession();
  const toast = useToast();
  const can = useCan();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  const boardQ = useClockroom();
  const board = boardQ.data;
  // 钟房记录：每 15 秒取一次（公共的定时取数：页面在后台不取、断网不取）；做完一个动作马上再取一次
  const [events, setEvents] = useState<ClockEvent[]>([]);
  const [eventsTick, setEventsTick] = useState(0);
  useLivePoll(
    async (isLive) => {
      if (!session.technicians) return;
      const list = await api.get<ClockEvent[]>('/api/clockroom/events');
      if (isLive()) setEvents(list);
    },
    [session.technicians, eventsTick],
    { intervalMs: 15_000 },
  );
  const moveReasons = useReasons('queueMoveReasons');
  // 叫号记录（技师 12.02）：叫号记录页签和技师牌「叫号超时」一列共用，每 30 秒取一次
  const callLog = useCallLog(!!session.technicians, eventsTick);
  const callStat = useMemo(() => new Map((callLog.log?.byTech ?? []).map((x) => [x.technicianId, x])), [callLog.log]);
  const [phone, setPhone] = useState<{ id: number; phone: string | null } | null>(null);

  const [tab, setTab] = useState<TabKey>('board');
  // 看板（技师板块第 1 批）：工种页签、显示没当班的、提醒条点开的那件事、右栏的技师查询（F8）
  const [kindTab, setKindTab] = useState<string | null>(null);
  const [showOff, setShowOff] = useState(false);
  const [boardAlert, setBoardAlert] = useState<BoardAlert | null>(null);
  const [lookupOn, setLookupOn] = useState(false);
  const [text, setText] = useState('');
  // 筛选（8.3.23 照旧版钟房：工种、项目分类各自多选，与状态、快到钟、敲的字叠加）；按状态排
  const [kindsPicked, setKindsPicked] = useState<string[]>([]);
  const [cats, setCats] = useState<string[]>([]);
  const [catsOpen, setCatsOpen] = useState(false);
  const [status, setStatus] = useState<State | null>(null);
  const [soonOnly, setSoonOnly] = useState(false);
  const [byState, setByState] = useState(false);
  const [selId, setSelId] = useState<number | null>(null);
  const [recent, setRecent] = useState<{ text: string; techId: number | null; at: number } | null>(null);
  const [armed, setArmed] = useState<string | null>(null); // 要再按一次才做的：全部上牌（'qb'）、复牌（'resume-工号'）
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(timer);
  }, []);

  // 快到钟、超时、待上钟等了几分钟按服务器时间算（前台电脑的钟不准也不影响，同旧版钟房）
  const srvNow = useServerNow(board?.serverTime, 20_000);
  const techs = useMemo(() => board?.technicians ?? [], [board]);
  const kinds = useMemo(() => [...new Set([...(board?.kinds ?? []), ...techs.map(kindOf)])].filter((k) => techs.some((t) => queueKindsOf(t).includes(k))), [board, techs]);
  const stateOf = (t: BoardTechnician): State => techFilterOf(t, true);
  const sessionOf = (t: BoardTechnician) => (t.busy ? (board?.sessions.find((x) => x.id === t.busy!.sessionId) ?? null) : null);
  /** 快到钟：在钟上、离预计下钟不到提醒的分钟数（后台设的，默认 5 分钟） */
  const leftOf = (t: BoardTechnician) => {
    const end = t.busy?.status === 'serving' ? sessionOf(t)?.plannedEnd : null;
    return end ? new Date(end).getTime() - srvNow : null;
  };
  const soonOf = (t: BoardTechnician) => {
    const left = leftOf(t);
    return left !== null && left > 0 && left <= (board?.rules.remindMinutes ?? 5) * 60_000;
  };
  /** 超时：在钟上、过了预计下钟（同旧版钟房标红） */
  const overOf = (t: BoardTechnician) => (leftOf(t) ?? 0) < 0;
  /** 各队在牌上的，按排位（技师板块第 4 批：兼做这个工种的也在这一队，按总队的先后） */
  const queueOf = (k: string) => techs.filter((t) => kindPositionOf(t, k) !== null).sort((a, b) => kindPositionOf(a, k)! - kindPositionOf(b, k)!);
  /** 总队：在牌上的全店一条队（调排位在这里调） */
  const totalQueue = useMemo(() => techs.filter((t) => t.totalPosition != null).sort((a, b) => a.totalPosition! - b.totalPosition!), [techs]);
  const nextIds = useMemo(() => new Set(kinds.map((k) => queueOf(k).find((t) => !t.busy && t.state === 'on')?.id).filter((x): x is number => x !== undefined)), [kinds, techs]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 表里的先后（照 demo）：在牌上的按各队排位在前；不在排位里的按状态排在后 */
  const sorted = useMemo(
    () =>
      [...techs].sort((a, b) => {
        const qa = a.position !== null ? 0 : 1;
        const qb = b.position !== null ? 0 : 1;
        if (qa !== qb) return qa - qb;
        if (qa === 0) return kinds.indexOf(kindOf(a)) - kinds.indexOf(kindOf(b)) || a.position! - b.position!;
        return TECH_STATUS_ORDER.indexOf(techFilterOf(a, true)) - TECH_STATUS_ORDER.indexOf(techFilterOf(b, true)) || a.techNo.localeCompare(b.techNo, 'en', { numeric: true });
      }),
    [techs, kinds],
  );
  const tokens = text.trim().split(/\s+/).filter(Boolean).map(normalizeQuery);
  const typedAll = text.trim().toLowerCase() === 'qb' || text.trim() === '全部上牌';
  const fieldsOf = (t: BoardTechnician) => [
    t.techNo,
    t.name,
    t.nickname,
    kindOf(t),
    ...(t.allItems ? ['全部'] : t.skillItems.map((x) => x.name)),
    TECH_FILTER_LABELS[stateOf(t)],
    genderText(t),
    gradeLabel(t.grade),
    t.shiftToday?.name ?? '',
    t.restToday ? '排休' : '',
  ];
  const scope = { kinds: kindsPicked, categories: cats };
  const picked = sorted.filter((t) => inScope(t, scope) && (!status || stateOf(t) === status) && (!soonOnly || soonOf(t)) && (typedAll || tokens.every((q) => matchesQuery(q, fieldsOf(t)))));
  const shown = byState ? byStatus(picked) : picked;
  // 看板上的：敲的字、工种页签筛；没勾「显示没当班的」时休假、停牌、未上牌的不列（也搜不到）；先后同卡片的三段
  const boardList = useMemo(() => {
    const laneRank = { prep: 0, wait: 1, serve: 2, off: 3 } as const;
    return sorted
      .filter((t) => t.active && t.listed !== false && (kindTab === null || inKind(t, kindTab)) && (showOff || laneOf(t) !== 'off'))
      .filter((t) => typedAll || tokens.every((q) => matchesQuery(q, fieldsOf(t))))
      .sort((a, b) => laneRank[laneOf(a)] - laneRank[laneOf(b)]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sorted, kindTab, showOff, text]);
  // 看板上一位都没筛到时：是不是没当班的（未上牌、休假、停牌），是就能直接打开他
  const offHits =
    tab === 'board' && !boardList.length && text.trim() && !typedAll
      ? sorted.filter((t) => t.active && t.listed !== false && (kindTab === null || inKind(t, kindTab)) && tokens.every((q) => matchesQuery(q, fieldsOf(t))))
      : [];
  const sel = tab === 'board' ? (boardList.find((t) => t.id === selId) ?? boardList[0] ?? null) : (shown.find((t) => t.id === selId) ?? shown[0] ?? null);
  const counts = useMemo(() => {
    const c = Object.fromEntries(TECH_STATUS_ORDER.map((s) => [s, 0])) as Record<State, number>;
    for (const t of techs) if (inScope(t, { kinds: kindsPicked, categories: cats })) c[techFilterOf(t, true)] += 1;
    return c;
  }, [techs, kindsPicked, cats]);
  const soonCount = techs.filter((t) => inScope(t, scope) && soonOf(t)).length;
  const categories = useMemo(() => categoriesOf(board), [board]);
  const filtering = kindsPicked.length > 0 || cats.length > 0 || !!status || soonOnly || byState;
  const clearFilters = () => {
    setKindsPicked([]);
    setCats([]);
    setStatus(null);
    setSoonOnly(false);
    setByState(false);
  };

  // 待派钟：选中的那一行；补派按客人认「结果待确认」（提交时带 visitIds）
  const catalog = useCatalog();
  const pendingLines = useMemo(() => board?.pending ?? [], [board]);
  const pend = useRowPick(
    pendingLines.map((l) => l.lineId),
    { gone: 'stay' },
  ); // 补派还会再问一句派给谁，做完一条接着下一条
  const pendOp = useFrontdeskOp<ClockroomBoard | true>({ type: 'bill_post', visitId: null, claim: 'panel', staffName: session.staff.displayName, pick: doneOnFound });
  /** 补派、按预约派钟共用的：就地问、提交（「结果待确认」记在 pendOp）、做完写进「刚刚」；fromLine：前台已经点了（不另收费） */
  const pendCtx = (carry: BookingCarry | null, fromLine: boolean) => ({
    board,
    items: catalog.data?.items ?? [],
    kit,
    toast,
    op: pendOp,
    holds,
    onDone: (x: Pick<PendingLine, 'tagCode' | 'itemName'>, t: BoardTechnician, how: CallType) => {
      void boardQ.refetch();
      if (carry) void qc.invalidateQueries({ queryKey: ['bookings'] });
      say(
        t,
        `${carry ? `已按预约 ${carry.no} 派钟` : '已补派'}：${label(t)}做手牌 ${x.tagCode} 的${x.itemName}`,
        `${CALL_TYPE_LABELS[how]}，${fromLine ? '前台已点、不另收费' : '挂到手牌上，结账时一起结'}${t.busy ? '；他还在忙，要等钟' : ''}`,
      );
    },
  });
  const runPending = async (line?: PendingLine, carry: BookingCarry | null = null) => {
    const l = line ?? pendingLines[pend.row];
    if (!l) return no('没有待派的钟', '前台点的要技师的项目都派出去了');
    if (pendOp.locked) return no('上一笔补派结果待确认', '先在右边处理完');
    await dispatchPending(l, pendCtx(carry, true), carry);
  };
  const op = useFrontdeskOp<ClockroomBoard | true>({ type: 'technician_state', visitId: null, technicianId: sel?.id ?? null, staffName: session.staff.displayName, pick: doneOnFound });
  /**
   * 写进接口回来的新看板。先取消还在路上的定时刷新：在动作之前发出、之后才回来的那一份是旧的，会把技师盖回动作之前的状态，
   * 接着按的 F 键就照旧状态做（暂离以后马上按 F2，提示少了「暂离中直接下牌」；main f6aec15 的浏览器用例）
   */
  const setBoard = async (b: ClockroomBoard) => {
    await qc.cancelQueries({ queryKey: clockroomKey });
    qc.setQueryData(clockroomKey, b);
  };
  const say = (t: BoardTechnician | null, title: string, body?: string) => {
    setRecent({ text: body ? `${title}。${body}` : title, techId: t?.id ?? null, at: Date.now() });
    toast({ tone: 'success', title, body });
    if (t) setSelId(t.id);
    setEventsTick((x) => x + 1);
  };
  const fail = (title: string, e: unknown) => toast({ tone: 'error', title, body: errorMessage(e) });
  /**
   * 上牌、下牌、暂离、回来没做成：网断了没收到结果的不能写「没上牌」——多半已经生效，照原来的键再来一遍就反过来下了牌、
   * 这位技师整晚派不到（试营业前排查，2026-12-31）。先取回最新的看板，写清他现在是什么状态，要不要再按让人看着办
   */
  const failTech = async (t: BoardTechnician, title: string, e: unknown) => {
    if (!(e instanceof UncertainError)) return fail(title, e);
    const q = await boardQ.refetch();
    const now = q.isSuccess ? q.data.technicians.find((x) => x.id === t.id) : undefined;
    const place = now && placeOf(q.data ?? null, t.id);
    toast({
      tone: 'error',
      title: now ? `没收到回话，查了一下：${label(t)}现在是「${TECH_FILTER_LABELS[stateOf(now)]}」` : `没收到回话，不确定${label(t)}变了没有`,
      body: now ? `${place ? `排在${place}；` : ''}已经是要的样子就不用再按了` : '网络恢复后看板会自己刷新，看清楚现在的状态再按',
    });
  };
  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  // 技师先占住（防并发 BK25）
  const holds = useTechHolds({ kit, clock: board, no, bad: (title, body) => toast({ tone: 'error', title, body }), refetch: () => boardQ.refetch() });
  const roll = useRollDesk({
    open: tab === 'roll',
    text,
    staffName: session.staff.displayName,
    onDone: (title, body) => {
      void boardQ.refetch();
      say(null, title, body);
    },
  });
  /** 撤销调位（技师 12.02）：钟房记录里的「撤销」，或 Ctrl+Z（再按一次确认）；调完以后排位又动过的，服务端拒绝 */
  const undo = async (ev: ClockEvent) => {
    if (op.locked) return no('上一笔操作结果待确认', '先在右边处理完');
    setTab('techs');
    setText('');
    if (ev.technicianId) setSelId(ev.technicianId);
    const who = ev.techNo ? `${ev.techNo} 号 ${ev.techName ?? ''}` : '调排位';
    const done = await op.submit((key) => ({
      url: '/api/clockroom/queue-undo',
      body: { clientKey: key, eventId: ev.id },
      tagCodes: [who],
      summary: `撤销调位：${ev.text}`,
      amount: null,
      ...(ev.technicianId ? { technicianIds: [ev.technicianId] } : {}),
    }));
    if (!done) return;
    if (done !== true) await setBoard(done);
    else await boardQ.refetch();
    say(techs.find((x) => x.id === ev.technicianId) ?? null, `撤销了：${who}${ev.text}`, '回到了调之前的位置');
  };
  /** 叫号记录里点一位：回到技师牌选中他 */
  const pickTech = (id: number) => {
    setTab('techs');
    setText('');
    clearFilters();
    setSelId(id);
  };
  /** 看电话（技师 12.02，门店管理者）：每看一次记审计；换一位技师就收起来 */
  const showPhone = async (t: BoardTechnician) => {
    try {
      const r = await api.get<{ phone: string | null }>(`/api/technician-admin/technicians/${t.id}/phone`);
      setPhone({ id: t.id, phone: r.phone });
    } catch (e) {
      fail('没取到电话', e);
    }
  };
  /** 动作做完以后这位排在哪（从接口回来的新看板里看） */
  const placeOf = (b: ClockroomBoard | null, id: number) => {
    const t = b?.technicians.find((x) => x.id === id);
    return t?.position ? `${kindOf(t)}队第 ${t.position} 位${t.totalPosition ? `（总第 ${t.totalPosition}）` : ''}` : '';
  };
  /** 不用留「待确认」的动作：上牌、下牌、暂离、回来、排到队尾 */
  const post = async (t: BoardTechnician, action: string, reason?: string) => {
    const b = await api.post<ClockroomBoard>(`/api/clockroom/technicians/${t.id}/state`, { action, ...(reason ? { reason } : {}) });
    await setBoard(b);
    return b;
  };
  /** 暂离回来排哪由店里后台「钟房规则」定（需求方 2026-11-30 定：按 demo 保留原位，上线时把这个开关改成回原位） */
  const keepPlace = board ? !board.rules.backToEnd : true;

  /** F2 上牌 / 下牌（暂离中的直接下牌，同旧版） */
  const toggleSign = async (t: BoardTechnician) => {
    const plan = signPlan(t);
    if (refused(plan)) return no(plan.title, plan.body);
    try {
      if (plan === 'sign_out') {
        await post(t, 'sign_out');
        say(t, `${label(t)}下牌了${t.state === 'rest' ? '（暂离中直接下牌）' : ''}`, '轮钟不会派到他；上牌按 F2（排到队尾）');
      } else {
        const b = await post(t, 'sign_in');
        say(t, `${label(t)}上牌了`, [placeOf(b, t.id) ? `排在${placeOf(b, t.id)}` : '', t.state === 'leave' ? '今天的休假取消了' : ''].filter(Boolean).join('；') || undefined);
      }
    } catch (e) {
      await failTech(t, plan === 'sign_out' ? '没下牌' : '没上牌', e);
    }
  };
  /** F3 暂离 / 回来 */
  const toggleRest = async (t: BoardTechnician) => {
    if (t.state !== 'on' && t.state !== 'rest') return no(`${t.techNo} 号现在是「${TECH_FILTER_LABELS[stateOf(t)]}」，不用暂离`);
    try {
      if (t.state === 'rest') {
        const b = await post(t, 'back');
        return say(
          t,
          `${label(t)}回来了`,
          placeOf(b, t.id) ? `${keepPlace ? '还在原来的' : '排到了'}${placeOf(b, t.id)}${keepPlace ? '；要改到队尾按 F7' : '（店里后台「钟房规则」设的是回来排队尾）'}` : undefined,
        );
      }
      if (t.busy) return no(`${t.techNo} 号${busyText(t)}，下钟以后再暂离`);
      const reason = await kit.askFor({
        title: `暂离 · ${label(t)}`,
        prompt: `为什么暂离？暂离期间轮钟跳过他，${keepPlace ? '回来还在原位（要排到队尾，回来后按 F7）' : '回来排到队尾（店里后台「钟房规则」这么设的）'}`,
        options: REST_REASONS.map((r) => ({ label: r, value: r })),
      });
      if (!reason) return;
      await post(t, 'rest', reason);
      say(t, `${label(t)}暂离（${reason}）`, `轮钟先跳过他；回来按 F3${keepPlace ? '，还在原位' : ''}`);
    } catch (e) {
      await failTech(t, t.state === 'rest' ? '没记上回来' : '没记上暂离', e);
    }
  };
  /** F4 调排位：输「#工号」调到那位前面，或输总队第几位；然后写原因。技师板块第 4 批（JF1）：在总队里调，可以调到别的工种的人前面 */
  const move = async (t: BoardTechnician) => {
    if (t.totalPosition == null) return no(`${t.techNo} 号现在不在排位里（${TECH_FILTER_LABELS[stateOf(t)]}）`, '先上牌');
    const queue = totalQueue;
    const at = t.totalPosition;
    if (queue.length < 2) return no(`在牌上的只有 ${t.techNo} 号一位，不用调`);
    const raw = await kit.askFor({
      title: `调排位 · ${label(t)}（总第 ${at} 位，共 ${queue.length} 位）`,
      prompt: `输「#工号」调到那位前面，或输总队第几位。总队：${queue.map((x) => `${x.totalPosition} ${x.techNo} 号${x.kind.trim() ? `（${kindsText(x)}）` : ''}`).join('、')}`,
      placeholder: '#工号 或 第几位',
    });
    if (raw === null) return;
    const v = raw.trim().replace(/^＃/, '#');
    const byNo = (no2: string) => techs.find((x) => x.techNo === no2 || x.techNo === no2.padStart(2, '0'));
    let target: BoardTechnician | undefined;
    let toEndInstead = false;
    if (/^#\S+$/.test(v) || (/^\d{2,}$/.test(v) && byNo(v))) {
      const no2 = v.replace(/^#/, '');
      target = byNo(no2);
      if (!target) return no(`没有 ${no2} 号技师`);
      if (target.id === t.id) return no('就是他自己');
      if (target.totalPosition == null) return no(`${target.techNo} 号不在牌上（${TECH_FILTER_LABELS[stateOf(target)]}）`, '只能调到在牌上的人前面');
    } else if (/^\d+$/.test(v)) {
      const n = Number(v);
      if (n < 1 || n > queue.length) return no(`输 1 到 ${queue.length} 之间的第几位，或 #工号`);
      if (n === at) return no('就是他自己现在的位置');
      if (n === queue.length) toEndInstead = true;
      else target = n < at ? queue[n - 1] : queue[n];
    } else return no('输 #工号 或第几位');
    if (target && target.totalPosition === at + 1) return no(`${t.techNo} 号本来就在 ${target.techNo} 号前面`);
    // 技师 12.02：调之前写清从第几位到第几位，写原因就是确认；调错了按 Ctrl+Z 撤销
    const to = toEndInstead ? queue.length : target!.totalPosition! < at ? target!.totalPosition! : target!.totalPosition! - 1;
    const reason = await kit.askFor({
      title: `调排位 · ${label(t)} · 总第 ${at} 位 → 第 ${to} 位`,
      prompt: `${toEndInstead ? '调到队尾' : `调到 ${target!.techNo} 号前面`}（总第 ${at} 位 → 第 ${to} 位，${kindsText(t)}各队跟着变）：写原因（至少 2 个字）就调，Esc 不调；可以按数字键选`,
      options: moveReasons.slice(0, 9).map((r) => ({ label: r, value: r })),
      placeholder: '原因',
      tooShort: '原因至少写 2 个字',
    });
    if (reason === null) return;
    if (reason.trim().length < 2) return toast({ tone: 'error', title: '原因至少写 2 个字' });
    try {
      if (toEndInstead) {
        const b = await post(t, 'to_end', reason.trim());
        return say(t, `${label(t)}排到了${placeOf(b, t.id) || '队尾'}`, `原因：${reason.trim()}；调错了按 Ctrl+Z 撤销`);
      }
      const done = await op.submit((key) => ({
        url: `/api/clockroom/technicians/${t.id}/move-before`,
        body: { clientKey: key, beforeId: target!.id, reason: reason.trim() },
        tagCodes: [label(t)],
        summary: `调排位到 ${target!.techNo} 号前面：${reason.trim()}`,
        amount: null,
      }));
      if (!done) return;
      if (done !== true) await setBoard(done);
      else await boardQ.refetch();
      say(t, `${label(t)}调到了 ${target!.techNo} 号前面（总第 ${to} 位）`, `原因：${reason.trim()}；调错了按 Ctrl+Z 撤销`);
    } catch (e) {
      await failTech(t, '没调成', e);
    }
  };
  /** F7 排到队尾 */
  const toEnd = async (t: BoardTechnician) => {
    if (t.position === null) return no(`${t.techNo} 号现在不在排位里（${TECH_FILTER_LABELS[stateOf(t)]}）`, '上牌时本来就排队尾');
    const reason = await kit.askFor({ title: `排到队尾 · ${label(t)}`, prompt: '写原因（至少 2 个字），例如 叫了没到', placeholder: '原因', tooShort: '原因至少写 2 个字' });
    if (reason === null) return;
    if (reason.trim().length < 2) return toast({ tone: 'error', title: '原因至少写 2 个字' });
    try {
      const b = await post(t, 'to_end', reason.trim());
      say(t, `${label(t)}排到了${kindOf(t)}队队尾${placeOf(b, t.id) ? `（${placeOf(b, t.id).replace(`${kindOf(t)}队`, '')}）` : ''}`, `原因：${reason.trim()}；调错了按 Ctrl+Z 撤销`);
    } catch (e) {
      await failTech(t, '没排成', e);
    }
  };
  /**
   * F5 叫号（同旧版钟房 8.1.15）：派了钟还没到房的是重叫（「待上钟」页签里按选中的那一张钟单叫，手上还有在钟上的也能叫）；
   * 在牌上空闲、已带的直接叫；8.3.44 起只在钟上的不叫（手上还有等着的钟的叫等着的那一张）；暂离、休假、停牌、未上牌的不叫
   */
  const call = async (t: BoardTechnician, picked: BoardSession | null = sessionOf(t)) => {
    const why = callCheck(t);
    if (why) return no(why.title, why.body);
    const s = picked?.status === 'serving' ? (board?.sessions.find((x) => x.technicianId === t.id && x.status === 'waiting') ?? null) : picked;
    const room = s?.space ? spaceLabel(s.space.code, s.space.displayName) : null;
    try {
      await api.post('/api/clockroom/calls', { technicianId: t.id, ...(s ? { sessionId: s.id } : {}) });
      await boardQ.refetch();
      if (s) say(t, `已重叫：${label(t)}请到 ${room ?? '房间'}`, `手牌 ${s.tagCode} ${s.itemName}；上钟播报会再念一次`);
      else say(t, `已叫：${label(t)}`, `${t.position ? `${kindOf(t)}队第 ${t.position} 位；` : ''}上钟播报会念一次`);
    } catch (e) {
      fail('没叫成', e);
    }
  };
  /**
   * F6 休假 / 取消休假（同旧版钟房的休假对话框，就地问）：没在休假的先问几天、再选类型、再写原因（选填，空着记类型）；休 2 天以上再问休完自不自动上牌。
   * 1 天只管今天；2 天以上记成休假单（有名册权限的直接批准，没有的待审批）。今天的休假再按 F6 是取消（回到未上牌）；批过的休假单问一句去不去技师管理销假
   */
  const leave = async (t: BoardTechnician) => {
    const plan = leavePlan(t);
    if (refused(plan)) return no(plan.title, plan.body);
    if (plan === 'revoke') {
      const go = await kit.askFor({
        title: `去销假 · ${label(t)}`,
        prompt: `批过的休假单（${approvedLeaveText(t)}），钟房不能取消，到「技师管理 → 休假名册」里销假${can('technician.manage') ? '' : '（销假要「维护技师名册」权限，没有的请店长销）'}`,
        options: [{ label: '去技师管理销假', sub: '打开「休假名册」', value: 'go' }],
      });
      if (go === 'go') navigate(LEAVES_PATH);
      return;
    }
    if (plan === 'cancel') {
      try {
        await post(t, 'sign_out');
        return say(t, `${label(t)}取消了今天的休假`, '现在是未上牌；上牌按 F2（排到队尾）');
      } catch (e) {
        return fail('没取消休假', e);
      }
    }
    const d = await kit.askFor({ title: `休假 · ${label(t)} · 休几天`, prompt: '从今天起休几天？1 到 31；空着回车 = 1 天', placeholder: '天数', fallback: '1' });
    if (d === null) return;
    const days = Number(d.trim() || '1');
    if (!Number.isInteger(days) || days < 1 || days > 31) return toast({ tone: 'error', title: '输 1 到 31 的天数' });
    const pickedType = await kit.askFor({ title: `休假 · ${label(t)} · 哪一种假（${days} 天）`, prompt: '哪一种假？', options: LEAVE_TYPES.map((x) => ({ label: LEAVE_TYPE_LABELS[x], value: x })) });
    const leaveType = LEAVE_TYPES.find((x) => x === pickedType);
    if (!leaveType) return;
    const typeName = LEAVE_TYPE_LABELS[leaveType];
    const reason = await kit.askFor({
      title: `休假 · ${label(t)} · 原因（${days} 天${typeName}）`,
      prompt: `写原因（选填，至少 2 个字）；空着回车 = 记「${typeName}」`,
      placeholder: '例如 家里有事',
      fallback: '',
      tooShort: '原因至少写 2 个字',
    });
    if (reason === null) return;
    const problem = leaveReasonProblem(reason, leaveType, days);
    if (problem) return toast({ tone: 'error', title: problem });
    let autoReturn = true;
    if (days > 1) {
      const back = await kit.askFor({
        title: `休假 · ${label(t)} · 休完以后`,
        prompt: `休完以后自动上牌吗？（${days} 天${typeName}）`,
        options: [
          { label: '休完自动上牌', sub: '休完后的第一天排到队尾', value: 'yes' },
          { label: '不自动上牌', sub: '回来时在钟房上牌', value: 'no' },
        ],
      });
      if (back === null) return;
      autoReturn = back !== 'no';
    }
    const r = leaveRequest(t.id, { days, leaveType, reason, autoReturn });
    const done = await op.submit((key) => ({ url: r.url, body: { ...r.body, clientKey: key }, tagCodes: [label(t)], summary: r.summary, amount: null }));
    if (!done) return;
    if (done !== true) await setBoard(done);
    else await boardQ.refetch();
    if (days === 1) say(t, `${label(t)}${r.summary}`, '不进排位、不能派钟；上牌（F2）或再按 F6 就取消');
    else say(t, `${label(t)}${r.summary}`, can('technician.manage') ? '已批准，今天起不进排位' : '记成待审批的休假单，要有名册权限的人批；今天照旧排位');
  };
  /** F10 停牌 / 复牌（休假中也能停牌，同旧版：停了回到未上牌） */
  const suspend = async (t: BoardTechnician) => {
    const plan = suspendPlan(t);
    if (refused(plan)) return no(plan.title, plan.body);
    if (plan === 'resume') {
      if (armed !== `resume-${t.id}`) {
        setArmed(`resume-${t.id}`);
        return no(`${label(t)}复牌（原来停牌：${t.suspendedReason ?? '没写原因'}）`, '再按一次 F10 确认');
      }
      setArmed(null);
      const done = await op.submit((key) => ({ url: `/api/clockroom/technicians/${t.id}/state`, body: { action: 'resume', clientKey: key }, tagCodes: [label(t)], summary: '复牌', amount: null }));
      if (!done) return;
      if (done !== true) await setBoard(done);
      else await boardQ.refetch();
      return say(t, `${label(t)}复牌了`, '现在是未上牌；上牌按 F2（排到队尾）');
    }
    const reason = await kit.askFor({
      title: `停牌 · ${label(t)}`,
      prompt: `写原因（至少 2 个字）。停牌后不进排位、不能派钟，一直停到复牌${t.state === 'leave' ? '；他在休假，停牌后回到未上牌' : ''}`,
      placeholder: '例如 迟到',
      tooShort: '原因至少写 2 个字',
    });
    if (reason === null) return;
    if (reason.trim().length < 2) return toast({ tone: 'error', title: '原因至少写 2 个字' });
    const done = await op.submit((key) => ({
      url: `/api/clockroom/technicians/${t.id}/state`,
      body: { action: 'suspend', reason: reason.trim(), clientKey: key },
      tagCodes: [label(t)],
      summary: `停牌：${reason.trim()}`,
      amount: null,
    }));
    if (!done) return;
    if (done !== true) await setBoard(done);
    else await boardQ.refetch();
    say(t, `${label(t)}停牌了（${reason.trim()}）`, '不进排位、不能派钟，明天也一直停，直到按 F10 复牌');
  };
  /** 全部上牌（柚子原有，输 qb 回车）：先说清上谁、跳过谁，再按一次才上 */
  const signInAll = async () => {
    const off = techs.filter((t) => t.state === 'off' && !t.suspendedAt && t.active);
    const todo = off.filter((t) => !t.restToday);
    const skipped = [
      off.length - todo.length ? `排休 ${off.length - todo.length} 位` : '',
      techs.filter((t) => t.state === 'leave').length ? `休假 ${techs.filter((t) => t.state === 'leave').length} 位` : '',
      techs.filter((t) => t.suspendedAt).length ? `停牌 ${techs.filter((t) => t.suspendedAt).length} 位` : '',
    ]
      .filter(Boolean)
      .join('、');
    if (!todo.length) return no('没有可以上牌的', skipped ? `跳过 ${skipped}` : undefined);
    const who = todo.map((t) => `${t.techNo} 号`).join('、');
    if (armed !== 'qb') {
      setArmed('qb');
      return no(`全部上牌：${who}，共 ${todo.length} 位${skipped ? `；跳过 ${skipped}` : ''}`, '再按一次回车（或再点「全部上牌」）确认');
    }
    setArmed(null);
    try {
      await setBoard(await api.post<ClockroomBoard>('/api/clockroom/sign-in-all'));
      setText('');
      say(null, `上牌 ${todo.length} 位（${who}）`, `都排在各自工种的队尾${skipped ? `；跳过 ${skipped}` : ''}`);
    } catch (e) {
      fail('没上成', e);
    }
  };
  /** F12 筛选：就地选只看哪一种状态，或换成按状态排（同旧版钟房的「按状态」）；放得下时再给一项清空（Esc 也能清空） */
  const pickFilter = async () => {
    const options = [
      ...TECH_STATUS_ORDER.filter((s) => counts[s] > 0).map((s) => ({ label: TECH_FILTER_LABELS[s], sub: `${counts[s]} 位`, value: s as string })),
      byState ? { label: '按排位排', sub: '回到各队的排位', value: 'sort' } : { label: '按状态排', sub: '空闲、已带、上钟、待中……', value: 'sort' },
      { label: '清空筛选', sub: '看全部、按排位排', value: 'clear' },
    ];
    const v = await kit.askFor({ title: '筛选', prompt: '只看哪一种，或换个排法？（工种、项目点顶上的小块，可以多选；也可以直接敲「足疗」）', options: options.slice(0, 9) });
    if (v === null) return;
    if (v === 'clear') clearFilters();
    else if (v === 'sort') setByState((x) => !x);
    else setStatus(v as State);
  };
  const ACTS: { key: string; name: (t: BoardTechnician) => string; on: (t: BoardTechnician) => boolean; run: (t: BoardTechnician) => unknown }[] = [
    { key: 'F2', name: (t) => (t.state === 'on' || t.state === 'rest' ? '下牌' : '上牌'), on: (t) => !refused(signPlan(t)), run: toggleSign },
    { key: 'F3', name: (t) => (t.state === 'rest' ? '回来' : '暂离'), on: (t) => t.state === 'rest' || (t.state === 'on' && !t.busy), run: toggleRest },
    { key: 'F4', name: () => '调排位', on: (t) => t.totalPosition != null && totalQueue.length > 1, run: move },
    { key: 'F5', name: (t) => (t.busy?.status === 'waiting' || t.waiting ? '重叫' : '叫号'), on: (t) => !callCheck(t), run: call },
    { key: 'F6', name: (t) => (t.state !== 'leave' ? '休假' : t.approvedLeave ? '去销假' : '取消休假'), on: (t) => !refused(leavePlan(t)), run: leave },
    { key: 'F7', name: () => '排到队尾', on: (t) => t.position !== null, run: toEnd },
    { key: 'F10', name: (t) => (t.suspendedAt ? '复牌' : '停牌'), on: (t) => !refused(suspendPlan(t)), run: suspend },
  ];
  /** F8 技师查询（技师板块第 1 批）：右栏打开这位的今天的班、近 7 天出勤、资料 */
  const lookup = (t: BoardTechnician) => {
    setSelId(t.id);
    setBoardAlert(null);
    setLookupOn(true);
  };
  /** 看板上点一张卡片：选中这位，右栏换成他的详情、操作按钮与技师查询（JF26：不再弹菜单） */
  const pickCard = (t: BoardTechnician) => {
    setSelId(t.id);
    setBoardAlert(null);
  };
  /**
   * 这位有一笔停牌、复牌、休假、调排位结果待确认（同旧版钟房）：先在右边查回或确认作废，才能做别的（叫号除外），
   * 免得超时的那一笔迟到生效、盖掉之后的操作
   */
  const blocked = (t: BoardTechnician) => {
    if (!op.pending || t.id !== sel?.id) return false;
    no(`${t.techNo} 号有一笔停牌 / 复牌 / 休假 / 调排位结果待确认`, '先在右边查回或确认作废，再做别的操作');
    return true;
  };
  const act = (a: (typeof ACTS)[number], t: BoardTechnician) => {
    if (a.key === 'F5' || !blocked(t)) void a.run(t);
  };
  /** 回车：列出选中这位现在能做的事 */
  const listActs = async (t: BoardTechnician) => {
    if (blocked(t)) return;
    const able = ACTS.filter((a) => a.on(t));
    if (!able.length) return no(`${label(t)}现在没有能做的`, `状态是「${TECH_FILTER_LABELS[stateOf(t)]}」`);
    const v = await kit.askFor({
      title: label(t),
      prompt: `${TECH_FILTER_LABELS[stateOf(t)]}${t.position ? ` · ${kindOf(t)}队第 ${t.position} 位` : ''}：做哪一件？`,
      options: able.map((a) => ({ label: a.name(t), sub: a.key, value: a.key })),
    });
    const picked = able.find((a) => a.key === v);
    if (picked) act(picked, t);
  };
  /** 在技师牌上选中这位（清掉筛选，免得他被筛掉） */
  const showTech = (id: number) => {
    setTab('techs');
    setText('');
    clearFilters();
    setSelId(id);
  };
  // 上钟中、待上钟两个页签（8.3.23 照旧版）：↑ ↓ 选；上钟中回车看这位技师，待上钟回车或 F5 重叫
  const servingList = useMemo(() => servingOf(board), [board]);
  const waitingList = useMemo(() => waitingOf(board), [board]);
  const serv = useRowPick(
    servingList.map((s) => s.id),
    { scope: tab, gone: 'stay' },
  );
  // 待上钟回车直接开始计时：选中的那一钟走了（技师自己点了到岗、到点自动上钟、别处做了）就谁也不选，不滑到另一位技师那一钟上（内测复盘，2027-01-01）
  const wait = useRowPick(
    waitingList.map((s) => s.id),
    { scope: tab, gone: 'none' },
  );
  const waitingAt = () => {
    const s = waitingList[wait.row];
    if (!s && waitingList.length) no('刚才选中的那一钟已经不在待上钟里了', '按 ↑ ↓ 选好是哪一位，再按一次');
    else if (!s) no('没有待上钟的', '派钟在房态做');
    return s;
  };
  const overCount = servingList.filter((x) => x.plannedEnd && new Date(x.plannedEnd).getTime() < srvNow).length;
  const callWaiting = async (s: BoardSession | undefined = waitingAt()) => {
    if (!s) return;
    const t = techs.find((x) => x.id === s.technicianId);
    if (t) await call(t, s);
  };
  // 确认到岗（12.08 第 2 批）：泡池派的钟在「准备中」，技师到了按回车（或点「确认到岗」）上钟，从这一刻起计时
  const arriving = useRef(new Set<number>());
  const arriveWaiting = async (s: BoardSession) => {
    if (arriving.current.has(s.id)) return; // 连按两下回车：这一钟的第一下还没回来
    arriving.current.add(s.id);
    const t = techs.find((x) => x.id === s.technicianId);
    try {
      await api.post(`/api/clockroom/sessions/${s.id}/start`);
      await boardQ.refetch();
      if (t) say(t, `${label(t)} 到岗上钟`, `手牌 ${s.tagCode} ${s.itemName}；从现在起计时、计提成`);
    } catch (e) {
      await boardQ.refetch();
      fail('没上钟', e);
    } finally {
      arriving.current.delete(s.id);
    }
  };
  const openServing = () => {
    const s = servingList[serv.row];
    if (!s) return no('现在没有技师在钟上');
    showTech(s.technicianId);
  };
  // 钟房日志（8.3.23 照旧版的「钟房日志」，不弹窗）：整页的输入框里敲的字筛记录
  const logShown = events.filter((ev) => tokens.every((q) => matchesQuery(q, [ev.techNo ?? '', ev.techName ?? '', EVENT_KIND_LABELS[ev.kind], ev.text, ev.staffName])));

  // 顶部「结果待确认」点「去处理」过来（?resume=technician_state&t=技师，同旧版钟房）：回到技师牌、选中这位，他那一笔在右边详情里查回、原样重提或确认作废
  // 预约到店（?booking=，同旧版 8.0.8 A04）：带着手牌、项目、技师就地派钟——前台已经点了的补派那一条，没点的按预约派钟（默认记扩钟）
  const [params, setParams] = useSearchParams();
  const resumeTech = resumeTechOf(params);
  const bookingId = Number(params.get('booking')) || null;
  const bookingQ = useQuery({
    queryKey: ['bookings', 'one', bookingId],
    queryFn: () => api.get<BookingDetail>(`/api/bookings/${bookingId}`),
    enabled: !!bookingId && can('technician.dispatch'),
  });
  const allPending = useFrontdeskPending();
  const dropParams = (...keys: string[]) =>
    setParams(
      (p) => {
        for (const k of keys) p.delete(k);
        return p;
      },
      { replace: true },
    );
  useEffect(() => {
    if (!resumeTech || !board) return;
    dropParams('resume', 't');
    const t = board.technicians.find((x) => x.id === resumeTech);
    if (!t) return void no('要处理的这位技师不在钟房的名单里了', '可能已经停用；到技师管理看');
    showTech(t.id);
    if (allPending.some((p) => p.type === 'technician_state' && p.technicianIds?.includes(t.id))) no(`${label(t)}有一笔结果待确认`, '在右边详情里查回、按原内容重新提交或确认作废');
    else no(`${label(t)}的那一笔已经处理过了`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeTech, board]);
  const bookingSeen = useRef<number | null>(null);
  useEffect(() => {
    if (!bookingId || bookingSeen.current === bookingId) return;
    const b = bookingQ.data;
    if (bookingQ.isError && !b) {
      bookingSeen.current = bookingId;
      dropParams('booking');
      return void fail('预约没取到', bookingQ.error);
    }
    if (!b || b.id !== bookingId || !board || !catalog.data) return;
    bookingSeen.current = bookingId;
    dropParams('booking');
    const plan = bookingPlan(b, board);
    if (plan.kind === 'bad') return void toast({ tone: 'error', title: plan.title, body: plan.body });
    if (plan.kind === 'done') return void no(plan.title);
    // 权限同旧版钟房的「派钟」：要前台操作（挂账）
    if (!can('frontdesk.operate')) return void no('按预约派钟要「前台操作」权限', '请有前台权限的同事派');
    setTab('pending');
    if (plan.kind === 'assign') {
      pend.pick(pendingLines.indexOf(plan.line));
      void runPending(plan.line, plan.carry);
    } else if (pendOp.locked) no('上一笔派钟结果待确认', '先在「待派钟」里处理完');
    else void dispatchBooking(plan, pendCtx(plan.carry, false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingId, bookingQ.data, bookingQ.isError, board, catalog.data]);
  const enter = async () => {
    if (kit.ask) return kit.enter();
    if (tab === 'pending') return void runPending();
    if (tab === 'serving') return openServing();
    if (tab === 'waiting') {
      const s = waitingAt();
      return void (s && (s.prepUntil ? arriveWaiting(s) : callWaiting(s)));
    }
    if (roll.mode) return roll.enter();
    if (tab !== 'techs' && tab !== 'board') return;
    if (typedAll) return signInAll();
    if (!sel && tab === 'board' && text.trim() && offHits[0]) {
      // 看板上只列当班的：敲工号、名字找一位没上牌的（来上班了要给他上牌），原来只回「没有找到」（试营业前排查，2026-12-31）
      const [t] = offHits;
      if (offHits.length > 1) return no(`「${text.trim()}」有 ${offHits.length} 位没当班的`, '勾上「显示没当班的」看看是哪一位，或者把工号敲全');
      setShowOff(true);
      setSelId(t.id);
      setText('');
      return void (await listActs(t));
    }
    if (!sel) return no(text.trim() ? `没有找到「${text.trim()}」` : '表里没有技师');
    setSelId(sel.id);
    setText('');
    await listActs(sel);
  };
  const turnTab = (delta: number) => setTab((cur) => TABS[(TABS.findIndex((x) => x.key === cur) + delta + TABS.length) % TABS.length]!.key);

  const undoLast = () => {
    const last = events.find((x) => x.undoable);
    if (!last) return no('今天没有能撤销的调排位', '只能撤销今天的调排位、排到队尾，而且调完以后这几位的排位没再动过');
    if (armed !== `undo-${last.id}`) {
      setArmed(`undo-${last.id}`);
      return no(`撤销：${last.techNo ? `${last.techNo} 号 ` : ''}${last.text}`, '再按一次 Ctrl+Z 确认，Esc 不撤');
    }
    setArmed(null);
    void undo(last);
  };

  // 全页按键（照 demo）：直接敲字筛技师；Enter 列出能做的事；↑ ↓ 选人；Tab 换页签；Esc 一层层退；F 键做动作
  useDeskKeys(kit, inputRef, {
    fkey: (key) => {
      if (kit.ask) return toast({ tone: 'info', title: '先完成右边这一步，或按 Esc 返回' });
      const k = KEYS.find((x) => x.key === key);
      if (!k) return no('这个键在钟房没有用', KEYS.map((x) => `${x.key} ${x.name}`).join('　'));
      if (k.st === 'wait') return no(`「${k.name}」暂未开放`);
      if (key === 'F9') return void runPending();
      if (key === 'F5' && tab === 'waiting') return void callWaiting();
      if (key === 'F8') {
        if (tab !== 'techs' && tab !== 'board') setTab('board');
        if (!sel) return no('先选中一位技师', '敲工号、名字，或点一张卡片');
        return lookup(sel);
      }
      if (tab !== 'techs' && tab !== 'board')
        return no(TAB_KEYS_HINT[tab] ?? (roll.mode ? '点到：↑ ↓ 选人，← → 改，Shift + ← → 换左右栏，回车两次确认' : '叫号记录只看不改'), '技师的事先按 Tab 回到「技师牌」');
      if (key === 'F12') return tab === 'board' ? no('看板上点顶上的工种页签筛', '要按状态筛、按项目筛，按 Tab 到「技师牌」') : void pickFilter();
      if (key !== 'F10') setArmed(null);
      if (!sel) return no('先选中一位技师', '↑ ↓ 选，或敲工号、名字');
      const a = ACTS.find((x) => x.key === key);
      return a ? act(a, sel) : undefined;
    },
    // Ctrl+Z（技师 12.02）：撤销最近一次能撤销的调排位，再按一次确认；输入框里有字时照旧是输入框的撤销
    first: (e) => {
      if (kit.onWindowKey(e)) return true; // 问句开着先归它
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || kit.ask || text || (isTypingTarget(e.target) && e.target !== inputRef.current)) return false;
      e.preventDefault();
      undoLast();
      return true;
    },
    key: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        if (boardAlert) setBoardAlert(null);
        else if (text) setText('');
        else if (armed) setArmed(null);
        else if (roll.armed) roll.disarm();
        else if (filtering) clearFilters();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        turnTab(e.shiftKey ? -1 : 1);
      } else if (roll.mode && roll.onKey(e)) {
        e.preventDefault();
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (tab === 'pending' || tab === 'serving' || tab === 'waiting')) {
        e.preventDefault();
        (tab === 'pending' ? pend : tab === 'serving' ? serv : wait).move(e.key === 'ArrowDown' ? 1 : -1);
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && tab === 'board') {
        e.preventDefault();
        const i = boardList.findIndex((t) => t.id === sel?.id);
        const next = boardList[Math.max(0, Math.min(boardList.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) setSelId(next.id);
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && tab === 'techs') {
        e.preventDefault();
        const i = shown.findIndex((t) => t.id === sel?.id);
        const next = shown[Math.max(0, Math.min(shown.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) setSelId(next.id);
      } else typeIntoInput(e, inputRef, setText, 30, () => setArmed(null));
    },
  });
  useEffect(() => {
    document.querySelector(`[data-testid="${tab === 'board' ? 'board-card' : 'tech'}-${sel?.id ?? 0}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.id, tab]);
  // 页签一行放不下时（平板竖屏），按 Tab 换到的那一个滑进来
  useEffect(() => {
    document.querySelector(`[data-testid="clock-tab-${tab}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab]);

  // 8.3.23 起在原地址，门店外壳照侧栏「钟房」的入口拦；这里再拦一次（规矩同那个入口）
  if (!can('technician.dispatch')) return <Navigate to="/crm" replace />;
  if (!session.technicians) return <Notice tone="info" title="技师功能没有开启" className="m-6" />;
  if (boardQ.isError) return <LoadFailed title="钟房没取到" onRetry={() => void boardQ.refetch()} />;
  const tabNow = TABS.find((x) => x.key === tab)!;
  const fresh = recent && now - recent.at < 120_000 ? recent : null;
  const chip = (on: boolean) =>
    cn('flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold', on ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2');
  const selSession = sel ? sessionOf(sel) : null;
  const columns: DataColumn<BoardTechnician>[] = [
    {
      key: 'kind',
      header: '工种',
      className: 'pl-4',
      cell: (t) => (
        <>
          {kindOf(t)}
          {/* 技师板块第 4 批：兼做的工种带「兼」字 */}
          {extraKindsOf(t).map((k) => (
            <span key={k} className="ml-1 rounded bg-paper-2 px-1 text-[12px] text-ink-2" data-testid={`tech-${t.techNo}-extra-${k}`}>
              兼{k}
              {t.kindPositions?.[k] ? ` ${t.kindPositions[k]}` : ''}
            </span>
          ))}
        </>
      ),
    },
    {
      key: 'position',
      header: '排位',
      cellClassName: 'num font-bold',
      cell: (t) => (
        <>
          {/* 8.3.44（钟房接口第 7 项）：暂离中的写回来排第几位（后台设保留原位就是原来的位置），淡一点 */}
          {t.position ??
            (t.away?.position != null ? (
              <span className="text-ink-3" title={`暂离中，回来排第 ${t.away.position} 位`}>
                {t.away.position}
              </span>
            ) : (
              '—'
            ))}
          {t.totalPosition != null && (
            <span className="ml-1 text-[12px] font-normal text-ink-3" data-testid={`tech-${t.techNo}-total`}>
              总{t.totalPosition}
            </span>
          )}
          {nextIds.has(t.id) && <span className="ml-1.5 text-[12px] font-semibold text-pine">下一位</span>}
        </>
      ),
    },
    {
      key: 'tech',
      header: '技师',
      cell: (t) => (
        <>
          <span className={cn('num font-bold', t.startOverdue && 'text-clay')}>{t.techNo}</span> <span className={cn('font-semibold', t.startOverdue && 'text-clay')}>{t.name}</span>
          {t.nickname && <span className="text-ink-3">「{t.nickname}」</span>}
          {/* 性别、等级、连续被退几次（8.3.23 照旧版钟房的技师卡片） */}
          <span className={cn('ml-1.5 text-[12px] font-semibold', t.gender === 'female' ? 'text-clay' : 'text-lake')}>{genderText(t)}</span>
          <span className="ml-1.5 text-[12px] text-ink-3">{gradeLabel(t.grade)}</span>
          {t.rejectStreak > 0 && <span className="ml-1.5 text-[12px] font-semibold text-clay">{streakText(t)}</span>}
          {t.startOverdue && (
            <span className="ml-1.5 inline-flex items-center rounded bg-clay px-1.5 py-0.5 text-[12px] font-bold text-paper" data-testid="tech-start-overdue-badge">
              接单10分钟未起钟
            </span>
          )}
        </>
      ),
    },
    { key: 'skills', header: '会做', cellClassName: 'max-w-[180px] truncate text-ink-2', cell: (t) => skillsText(t) },
    { key: 'shift', header: '班次', cellClassName: 'text-ink-2', cell: (t) => (t.restToday ? '今天排休' : (t.shiftToday?.name ?? '—')) },
    {
      key: 'state',
      header: '状态',
      cellClassName: (t) => cn('font-semibold', STATE_TONE[stateOf(t)]),
      cell: (t) => (
        <>
          {TECH_FILTER_LABELS[stateOf(t)]}
          {t.away && stateOf(t) === 'rest' && <span className="font-normal">{awayText(t.away)}</span>}
          {soonOf(t) && <span className="ml-1.5 text-[12px] text-ember-deep">快到钟</span>}
          {overOf(t) && <span className="ml-1.5 text-[12px] text-clay">超时</span>}
          {t.offAfterSession && <span className="ml-1.5 text-[12px] font-normal text-ink-3">下钟后下牌</span>}
          {t.overtime && <span className="ml-1.5 text-[12px] font-normal text-yuzu-deep">加班</span>}
        </>
      ),
    },
    { key: 'clocks', header: '今日钟', numeric: true, cell: (t) => t.todayClocks },
    {
      key: 'late',
      header: <span title={`今天叫号后 ${callLog.log?.callLateMinutes ?? 5} 分钟还没到房的次数 / 叫了几次`}>叫号超时</span>,
      numeric: true,
      cellClassName: (t) => cn('num', callStat.get(t.id)?.late ? 'font-bold text-clay' : 'text-ink-4'),
      cell: (t) => (callStat.get(t.id) ? `${callStat.get(t.id)!.late}/${callStat.get(t.id)!.calls}` : '—'),
    },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="clock-desk">
      <ClockStartOverdueAlerts alerts={board?.startOverdueAlerts ?? []} earlyFinishAlerts={board?.earlyFinishAlerts ?? []} onPickTech={pickTech} />
      <SeatOrderAlerts />
      <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：页签、筛选小块、技师表 */}
        <section className="flex min-h-0 min-w-0 flex-1 basis-[560px] flex-col rounded-[14px] border border-line bg-card" data-testid="clock-main">
          {/*
            页头两行（8.3.23）：上一行标题、今日统计、去别的新版页（一行，放不下的横着滑；连一小段都放不下时换到下一行）；
            下一行页签（一行，放不下的横着滑）
          */}
          <div className="shrink-0 border-b border-line px-4 pt-2 pb-1.5" data-testid="clock-head">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="shrink-0 text-[16px] font-bold">钟房</h1>
              {/* 页头今日统计（8.3.23 照旧版钟房的页头）：写全，不截断 */}
              {board && (
                <span className="max-w-full shrink-0 text-[12.5px] text-ink-3" data-testid="clock-today">
                  {todayText(board)}
                </span>
              )}
            </div>
            <div className="mt-1.5 flex min-w-0 items-center gap-2">
              <div role="tablist" aria-label="钟房的页签" className="scroll-thin flex min-w-0 flex-1 gap-1 overflow-x-auto" data-testid="clock-tabs">
                {TABS.map((x) => (
                  <button
                    key={x.key}
                    type="button"
                    role="tab"
                    aria-selected={x.key === tab}
                    onClick={() => setTab(x.key)}
                    className={cn('h-9 shrink-0 rounded-full px-3 text-[14px] font-semibold whitespace-nowrap', x.key === tab ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
                    data-testid={`clock-tab-${x.key}`}
                  >
                    {x.name}
                    {x.key === 'techs' && <span className="num ml-1.5 opacity-80">{techs.length}</span>}
                    {x.key === 'pending' && pendingLines.length > 0 && <span className="num ml-1.5 opacity-80">{pendingLines.length}</span>}
                    {x.key === 'serving' && servingList.length > 0 && <span className="num ml-1.5 opacity-80">{servingList.length}</span>}
                    {x.key === 'serving' && overCount > 0 && <span className="ml-1 text-[12px] font-bold text-clay">超时 {overCount}</span>}
                    {x.key === 'waiting' && waitingList.length > 0 && <span className="num ml-1.5 opacity-80">{waitingList.length}</span>}
                    {x.key === 'calls' && !!callLog.log?.late && <span className={cn('num ml-1.5', x.key === tab ? 'opacity-80' : 'text-clay')}>超时 {callLog.log.late}</span>}
                  </button>
                ))}
              </div>
              <span className="hidden shrink-0 text-[12px] text-ink-3 xl:inline">
                <Kbd>Tab</Kbd> 换页签
              </span>
            </div>
          </div>
          {tab === 'board' ? (
            board && (
              <ClockDeskKanban
                board={board}
                list={boardList}
                kinds={kinds}
                kindTab={kindTab}
                onKindTab={setKindTab}
                offFound={
                  offHits.length === 1
                    ? `${label(offHits[0]!)}没当班（${TECH_FILTER_LABELS[stateOf(offHits[0]!)]}），按回车打开`
                    : offHits.length
                      ? `没当班的里有 ${offHits.length} 位，勾上「显示没当班的」看`
                      : ''
                }
                showOff={showOff}
                onShowOff={setShowOff}
                alert={boardAlert}
                onAlert={setBoardAlert}
                held={holds.text}
                selId={sel?.id ?? null}
                onPick={pickCard}
              />
            )
          ) : tab === 'pending' ? (
            <>
              <ClockPendingTable lines={pendingLines} cur={pend.row} onPick={pend.pick} onDispatch={(l) => void runPending(l)} />
              <div className="px-4 pb-2">
                <PendingPanel op={pendOp} onResolved={() => void boardQ.refetch()} />
                {pendOp.state.phase === 'error' && <Notice tone="error" title={pendOp.state.message} className="mt-2" />}
              </div>
            </>
          ) : tab === 'serving' ? (
            board && <ServingBoard board={board} list={servingList} cur={serv.row} onOpen={(x) => showTech(x.technicianId)} />
          ) : tab === 'waiting' ? (
            board && (
              <WaitingTable
                board={board}
                list={waitingList}
                cur={wait.row}
                now={srvNow}
                onPick={wait.pick}
                onCall={(x) => {
                  wait.pick(waitingList.indexOf(x));
                  void callWaiting(x);
                }}
                onArrive={(x) => {
                  wait.pick(waitingList.indexOf(x));
                  void arriveWaiting(x);
                }}
              />
            )
          ) : tab === 'log' ? (
            <ClockLogTable events={logShown} total={events.length} />
          ) : tab === 'calls' ? (
            <ClockCallsTable log={callLog.log} failed={callLog.failed} onPickTech={pickTech} />
          ) : roll.mode ? (
            <RollDesk
              desk={roll}
              board={board}
              now={srvNow}
              onResolved={() => {
                void boardQ.refetch();
                roll.refetch();
                setEventsTick((x) => x + 1);
              }}
            />
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" data-testid="clock-chips">
                <button type="button" onClick={() => setKindsPicked([])} aria-pressed={!kindsPicked.length} className={chip(!kindsPicked.length)}>
                  全部工种 <span className="num opacity-70">{techs.length}</span>
                </button>
                {/* 工种可以多选（8.3.23 照旧版钟房）：选中的任一种都列出来 */}
                {kinds.map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKindsPicked((x) => toggled(x, k))}
                    aria-pressed={kindsPicked.includes(k)}
                    className={chip(kindsPicked.includes(k))}
                    data-testid={`chip-kind-${k}`}
                  >
                    {k} <span className="num opacity-70">{techs.filter((t) => kindOf(t) === k).length}</span>
                  </button>
                ))}
                {categories.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCatsOpen((x) => !x)}
                    aria-expanded={catsOpen || cats.length > 0}
                    disabled={cats.length > 0}
                    className={chip(cats.length > 0)}
                    data-testid="chip-cats"
                  >
                    按项目{cats.length ? <span className="num">{cats.length}</span> : null}
                    <ChevronDown className={cn('size-3.5', (catsOpen || cats.length > 0) && 'rotate-180')} aria-hidden />
                  </button>
                )}
                <span className="mx-1 h-5 w-px bg-line" />
                {TECH_STATUS_ORDER.filter((s) => counts[s] > 0).map((s) => (
                  <button key={s} type="button" onClick={() => setStatus(s === status ? null : s)} aria-pressed={s === status} className={chip(s === status)} data-testid={`chip-${s}`}>
                    {TECH_FILTER_LABELS[s]} <span className="num opacity-70">{counts[s]}</span>
                  </button>
                ))}
                <button type="button" onClick={() => setSoonOnly((x) => !x)} aria-pressed={soonOnly} className={chip(soonOnly)} data-testid="chip-soon">
                  快到钟（{board?.rules.remindMinutes ?? 5} 分钟内） <span className="num opacity-70">{soonCount}</span>
                </button>
                <button type="button" onClick={() => setByState((x) => !x)} aria-pressed={byState} className={chip(byState)} data-testid="chip-sort">
                  <ArrowDownUp className="size-3.5" aria-hidden />
                  按状态排
                </button>
                {filtering && (
                  <button type="button" onClick={clearFilters} className="h-8 rounded-full px-2.5 text-[12.5px] font-semibold text-clay hover:bg-paper-3" data-testid="chip-clear">
                    清空筛选
                  </button>
                )}
              </div>
              {/* 按可做的项目分类筛（8.3.23 照旧版钟房）：可以多选，会做其中任一类的列出来；没设可做分类的技师算全部都做 */}
              {(catsOpen || cats.length > 0) && (
                <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" role="group" aria-label="按可做的项目筛选" data-testid="clock-cats">
                  <span className="mr-1 text-[12.5px] font-semibold text-ink-3">会做</span>
                  {categories.map((c) => (
                    <button key={c} type="button" onClick={() => setCats((x) => toggled(x, c))} aria-pressed={cats.includes(c)} className={chip(cats.includes(c))} data-testid={`chip-cat-${c}`}>
                      {c}
                    </button>
                  ))}
                </div>
              )}
              <div className="min-h-0 flex-1 overflow-auto" data-testid="clock-table">
                <DataTable
                  columns={columns}
                  rows={boardQ.isLoading ? undefined : shown}
                  rowKey={(t) => t.id}
                  variant="plain"
                  stickyHeader
                  onRowClick={(t) => setSelId(t.id)}
                  rowLabel={(t) => `${label(t)}，${TECH_FILTER_LABELS[stateOf(t)]}`}
                  rowClassName={(t) =>
                    t.startOverdue
                      ? cn('bg-clay-soft/80 text-clay', t.id === sel?.id && 'outline outline-1 -outline-offset-1 outline-clay')
                      : t.id === sel?.id
                        ? 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu'
                        : undefined
                  }
                  rowTestId={(t) => `tech-${t.id}`}
                  empty={text.trim() ? `没有找到「${text.trim()}」` : filtering ? '这个筛选下没有技师；按 Esc 清空筛选' : '还没有技师'}
                  caption="技师牌"
                  tableClassName="w-full min-w-[720px]"
                />
              </div>
            </>
          )}
        </section>

        {/* 右：刚刚、详情、各队下一位、钟房记录 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[clamp(290px,34cqw,420px)] lg:shrink-0" data-testid="clock-side">
          {fresh && (
            <button type="button" onClick={() => fresh.techId && setSelId(fresh.techId)} className="rounded-[14px] border border-yuzu bg-yuzu-soft/40 px-4 py-2.5 text-left" data-testid="clock-recent">
              <span className="text-[12px] font-semibold text-yuzu-deep">刚刚</span>
              <span className="mt-0.5 block text-[13px] text-ink">{fresh.text}</span>
            </button>
          )}
          {tab === 'board' && board && boardAlert && (
            <BoardAlertPanel
              board={board}
              alert={boardAlert}
              staffName={session.staff.displayName}
              onPickTech={(id) => {
                setSelId(id);
                setBoardAlert(null);
              }}
              onClose={() => setBoardAlert(null)}
            />
          )}
          {(tab === 'techs' || (tab === 'board' && !boardAlert)) && sel && (
            <div className="rounded-[14px] border border-line bg-card px-4 py-3" data-testid="clock-detail">
              <div className="flex items-baseline gap-2">
                <h2 className="min-w-0 flex-1 truncate text-[15px] font-bold">
                  {label(sel)}
                  {sel.nickname && <span className="ml-1 text-[12.5px] font-normal text-ink-3">「{sel.nickname}」</span>}
                </h2>
                <span className={cn('text-[13px] font-bold', STATE_TONE[stateOf(sel)])}>{TECH_FILTER_LABELS[stateOf(sel)]}</span>
              </div>
              <ul className="mt-1.5 grid gap-0.5 text-[12.5px] text-ink-2">
                <li>
                  {kindOf(sel)}
                  {extraKindsOf(sel).length ? ` · 兼${extraKindsOf(sel).join('、')}` : ''}
                  {sel.position ? ` · 队内第 ${sel.position} 位${sel.totalPosition ? ` · 总第 ${sel.totalPosition} 位` : ''}${nextIds.has(sel.id) ? '（下一位）' : ''}` : ' · 不在排位里'}
                  {sel.groupName ? ` · ${sel.groupName}` : ''}
                </li>
                <li>
                  今天的班：{sel.restToday ? '排休' : sel.shiftToday ? `${sel.shiftToday.name}（${shiftTimeText(sel.shiftToday)}）` : '没排'} · 今日钟 {sel.todayClocks}
                </li>
                <li data-testid="clock-detail-traits">
                  {genderText(sel)} · {gradeLabel(sel.grade)}
                  {sel.rejectStreak ? <span className="font-semibold text-clay"> · {streakText(sel)}</span> : ''}
                </li>
                <li>会做：{skillsText(sel)}</li>
                {sel.startOverdue && (
                  <li className="rounded-md border border-clay/40 bg-clay-soft px-2.5 py-1.5 font-semibold text-clay" data-testid="clock-detail-start-overdue">
                    接单满 10 分钟未在对应终端起钟：{sel.startOverdue.roomLabel ? `${sel.startOverdue.roomLabel} · ` : ''}手牌 {sel.startOverdue.tagCode} · {sel.startOverdue.itemName}
                    （接单 {formatTime(sel.startOverdue.acceptedAt)}）
                  </li>
                )}
                {selSession && (
                  <li className="font-semibold text-ink">
                    {sel.busy?.status === 'serving' ? '在钟上' : '已派钟，还没到房'}：手牌 {selSession.tagCode} · {selSession.itemName}
                    {selSession.space ? ` · ${spaceLabel(selSession.space.code, selSession.space.displayName)}` : ''}
                    {selSession.plannedEnd ? ` · 预计 ${formatTime(selSession.plannedEnd)} 下钟` : ''}
                  </li>
                )}
                {sel.suspendedAt && (
                  <li className="font-semibold text-clay">
                    停牌：{sel.suspendedReason ?? '没写原因'}（{formatTime(sel.suspendedAt)} 起）
                  </li>
                )}
                {/* 批过的休假单：钟房不能取消，「去销假」到技师管理的休假名册（同旧版钟房的链接） */}
                {sel.approvedLeave && (
                  <li data-testid="clock-detail-leave">
                    休假单：{approvedLeaveText(sel)} ·{' '}
                    <Link to={LEAVES_PATH} className="font-semibold text-pine underline-offset-2 hover:underline" data-testid="clock-leave-revoke">
                      去销假
                    </Link>
                    {!can('technician.manage') && <span className="text-ink-3">（要「维护技师名册」权限）</span>}
                  </li>
                )}
                {sel.booking && (
                  <li>
                    有预约：{formatTime(sel.booking.startsAt)}
                    {sel.booking.locked ? '（已锁定，轮钟跳过）' : ''}
                  </li>
                )}
                {sel.away && sel.state === 'rest' && (
                  <li data-testid="clock-away">
                    暂离{awayText(sel.away)}
                    {sel.away.position !== null ? `；回来排第 ${sel.away.position} 位` : ''}
                  </li>
                )}
                {sel.offAfterSession && <li className="font-semibold text-ink">整班下班时还在钟上：下钟以后自动下牌</li>}
                {sel.overtime && <li className="font-semibold text-yuzu-deep">今天加班：整班下班时留在牌上</li>}
                {/*
                  叫号记录比看板晚到：这一行一直占着、到了只换字（手机宽度下一句要两行，也先占两行）。原来到了才多出一行，
                  下面一排按钮跟着往下移，手快点空（Issue #976，与房态页 #975 同一类）
                */}
                <li className="max-sm:min-h-[2lh]" data-testid="clock-detail-calls">
                  {callsText(callLog, callStat.get(sel.id))}
                </li>
                {can('technician.phone') && (
                  <li data-testid="clock-phone">
                    电话：
                    {phone?.id === sel.id ? (
                      <span className="num font-semibold text-ink">{phone.phone ?? '没登记'}</span>
                    ) : (
                      <button type="button" onClick={() => void showPhone(sel)} className="font-semibold text-pine underline-offset-2 hover:underline">
                        看电话（记审计）
                      </button>
                    )}
                  </li>
                )}
              </ul>
              <div className="mt-2 flex flex-wrap gap-1.5" data-testid="clock-acts">
                {/* 原来写在看板卡片菜单顶上的一句（JF26 去掉菜单后搬到这里）：说清下面几样为什么是灰的 */}
                {sel.busy && (
                  <p className="basis-full text-[12px] text-ink-3" data-testid="clock-acts-busy">
                    {busyText(sel)}：下钟后才能暂离、休假、停牌、下牌
                  </p>
                )}
                {ACTS.map((a) => (
                  <button
                    key={a.key}
                    type="button"
                    onClick={() => act(a, sel)}
                    className={cn(
                      'flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold',
                      a.on(sel) ? 'text-ink-2 hover:border-line-strong' : 'text-ink-4',
                    )}
                  >
                    <Kbd>{a.key}</Kbd> {a.name(sel)}
                  </button>
                ))}
              </div>
              <PendingPanel
                op={op}
                onResolved={() => {
                  void boardQ.refetch();
                  say(sel, `${label(sel)}的操作核对过了`);
                }}
              />
              {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-2" />}
            </div>
          )}
          {(tab === 'board' ? !boardAlert : tab === 'techs' && lookupOn) && sel && board && <TechLookupPanel t={sel} board={board} />}
          <AnnouncerTip />
          <div className="rounded-[14px] border border-line bg-card px-4 py-3" data-testid="clock-next">
            <h2 className="text-[13px] font-bold">各队下一位</h2>
            <ul className="mt-1 grid gap-0.5 text-[12.5px] text-ink-2">
              {kinds.map((k) => {
                const q = queueOf(k);
                const next = q.find((t) => !t.busy && t.state === 'on');
                return (
                  <li key={k}>
                    <span className="font-semibold text-ink">{k}</span>：{next ? `${label(next)}（在牌上 ${q.length} 位）` : q.length ? `在牌上 ${q.length} 位都在忙` : '没有人在牌上'}
                  </li>
                );
              })}
              {!kinds.length && <li>还没有技师</li>}
            </ul>
          </div>
          <div className="min-h-[120px] rounded-[14px] border border-line bg-card px-4 py-3" data-testid="clock-log">
            <h2 className="flex items-baseline gap-2 text-[13px] font-bold">
              钟房记录
              {events.some((ev) => ev.undoable) && (
                <span className="text-[12px] font-normal text-ink-3">
                  <Kbd>Ctrl</Kbd>+<Kbd>Z</Kbd> 撤销最近一次调位
                </span>
              )}
              {events.length > 10 && (
                <button type="button" onClick={() => setTab('log')} className="tap relative ml-auto text-[12.5px] font-semibold text-pine hover:underline" data-testid="clock-log-more">
                  看全天 {events.length} 条
                </button>
              )}
            </h2>
            <ul className="mt-1 grid gap-1 text-[12.5px] text-ink-2">
              {events.slice(0, 10).map((ev) => (
                <li key={ev.id} className="flex gap-2">
                  <span className="num shrink-0 text-ink-3">{formatTime(ev.at)}</span>
                  <span className="min-w-0">
                    <span className="font-semibold">{EVENT_KIND_LABELS[ev.kind]}</span> {ev.techNo ? `${ev.techNo} 号 ` : ''}
                    {ev.text} <span className="text-ink-3">· {ev.staffName}</span>
                    {ev.undoable && (
                      <button
                        type="button"
                        onClick={() => void undo(ev)}
                        disabled={op.locked}
                        className="ml-1.5 font-semibold text-pine underline-offset-2 hover:underline disabled:text-ink-4"
                        data-testid={`undo-${ev.id}`}
                      >
                        撤销
                      </button>
                    )}
                  </span>
                </li>
              ))}
              {!events.length && <li className="text-ink-3">今天还没有记录</li>}
            </ul>
          </div>
        </aside>
      </main>

      {/* 底部：左输入框 + F 键，右「就地问一句」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="clock-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <DeskInput
            id="clock"
            kit={kit}
            inputRef={inputRef}
            label={kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : tab === 'techs' || tab === 'board' ? '技师' : tabNow.name}
            text={text}
            onText={(v) => {
              setArmed(null);
              setText(v.slice(0, 30));
            }}
            placeholder={
              kit.ask
                ? (kit.ask.placeholder ?? '按数字键选，或 ↑ ↓ 再回车')
                : tab === 'board'
                  ? '敲工号、名字、首字母找技师；点卡片选中，用右边的按钮或 F 键，回车列出能做的事；qb = 全部上牌'
                  : tab === 'techs'
                    ? '敲工号、名字、首字母、工种、状态找技师（空格隔开是叠加）；回车列出能做的事；qb = 全部上牌'
                    : tab === 'pending'
                      ? '↑ ↓ 选一条待派的钟，回车或 F9 补派；按 Tab 回到技师牌'
                      : tab === 'serving'
                        ? '↑ ↓ 选一个钟，回车看这位技师；按 Tab 换页签'
                        : tab === 'waiting'
                          ? '↑ ↓ 选一个钟，回车或 F5 重叫（准备中的回车是确认到岗）；按 Tab 换页签'
                          : tab === 'log'
                            ? '敲工号、名字或字筛钟房日志；Esc 清掉'
                            : tab === 'roll'
                              ? '敲工号、名字筛两栏；↑ ↓ 选人，← → 改，Shift + ← → 换栏，回车两次确认'
                              : '叫号记录只看不改；按 Tab 换页签'
            }
            name="找技师"
          />
          <div className="mt-2 hidden flex-wrap items-center gap-1.5 md:flex" data-testid="clock-fkeys">
            {KEYS.map((k) => (
              <KeyChip key={k.key} k={k} tone={k.st === 'ok' ? 'text-ink-2' : 'text-ink-4'} title={k.st === 'wait' ? '暂未开放' : undefined} />
            ))}
            <KeyChip
              k={{ key: 'qb', name: '全部上牌' }}
              onClick={() => {
                // 鼠标点和键盘一样（S2 流程测试 #10）：点一下 = 输 qb 回车（先说清上谁、跳过谁），再点一下或回车才上；原来只往输入框里填 qb
                setTab('techs');
                setText('qb');
                autoFocusField(inputRef.current);
                void signInAll();
              }}
              data-testid="clock-all-on"
            />
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[420px]" data-testid="clock-ask">
          <AskPanel kit={kit} />
        </div>
      </footer>
    </div>
  );
}
