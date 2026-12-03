/**
 * 前端线第二波（docs/FRONTLINE.md 第 8 节）：钟房新版，放在 /crm/new/clockroom，旧版 /crm/clockroom 不动。
 * 照「收银员工作台」demo 的钟房页整页重做，不弹窗。
 *
 * 需求方 2026-11-30 定：新钟房只管人（上牌、下牌、暂离、调排位、休假、停牌）和盯叫号；
 * 派钟、上钟、下钟、加钟、退钟、换技师在房态新版（/crm/new/rooms）做，钟房和房态一起上。
 * 「待派钟」「叫号记录」「整班上班」「整班下班」四个页签照 demo 留着；技师 12.02（docs/TECH_V1202.md）接上了叫号记录（ClockDeskCalls）、
 * 整班上班 / 整班下班（ClockDeskRoll），技师牌的「叫号超时」一列，钟房记录里调排位的「撤销」（Ctrl+Z）。
 *
 * 版面：左边一张技师表（工种、排位、技师、会做、班次、状态、今日钟、叫号超时），右边「刚刚」、选中这位的详情和动作、各队下一位、钟房记录；
 * 底部左是整页唯一的输入框和一排 F 键，右是「就地问一句」。接口都用现成的（/api/clockroom 及其动作），服务端一行没动。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, NavLink } from 'react-router';
import {
  EVENT_KIND_LABELS,
  TECH_FILTER_LABELS,
  TECH_STATUS_ORDER,
  techFilterOf,
  type BoardTechnician,
  type ClockEvent,
  type ClockroomBoard,
  type PendingLine,
  type TechFilter,
} from '@shared/clockroom';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { spaceLabel } from '@shared/spaces';
import { LEAVE_TYPE_LABELS, leaveRangeText, shiftTimeText, type LeaveType } from '@shared/technician-admin';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useCan, useReasons, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Kbd, Notice } from '../../components/ui';
import { AskPanel, useAsk } from './deskKit';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { FrontlineLinks } from './FrontlineNav';
import { ClockPendingTable, dispatchPending } from './ClockDeskPending';
import { ClockCallsTable, useCallLog } from './ClockDeskCalls';
import { ShiftRollPanel, useShiftRoll } from './ClockDeskRoll';
import { useCatalog } from '../../lib/queries';
import { LEGACY_PATHS } from './frontlinePaths';
import { clockKey, useClockroom } from '../clockroom/ClockroomPage';

type State = Exclude<TechFilter, 'all'>;
type TabKey = 'techs' | 'pending' | 'calls' | 'shiftOn' | 'shiftOff';
/** 五个页签（照 demo） */
const TABS: { key: TabKey; name: string }[] = [
  { key: 'techs', name: '技师牌' },
  // 待派钟（需求方 2026-12-01）：先放柚子现成的「前台点了没派的」，等候名单以后再说
  { key: 'pending', name: '待派钟' },
  // 技师 12.02：叫号记录（今天每一次叫号、几分钟到房、超时标红）；整班上班 / 整班下班（按班次点到）
  { key: 'calls', name: '叫号记录' },
  { key: 'shiftOn', name: '整班上班' },
  { key: 'shiftOff', name: '整班下班' },
];
const ROLL_TAB: Partial<Record<TabKey, 'on' | 'off'>> = { shiftOn: 'on', shiftOff: 'off' };
/** 钟房的 F 键（照 demo 的键位）。st：ok 已接上；wait 还没有接口（暂未开放） */
const KEYS: { key: string; name: string; st: 'ok' | 'wait' }[] = [
  { key: 'F2', name: '上牌 / 下牌', st: 'ok' },
  { key: 'F3', name: '暂离 / 回来', st: 'ok' },
  { key: 'F4', name: '调排位', st: 'ok' },
  { key: 'F5', name: '叫号', st: 'ok' },
  { key: 'F6', name: '休假', st: 'ok' },
  { key: 'F7', name: '排到队尾', st: 'ok' },
  { key: 'F8', name: '今天的班', st: 'wait' },
  { key: 'F9', name: '派待派钟', st: 'ok' },
  { key: 'F10', name: '停牌 / 复牌', st: 'ok' },
  { key: 'F12', name: '筛选', st: 'ok' },
];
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
const kindOf = (t: BoardTechnician) => t.kind.trim() || '未分工种';

export function ClockDeskPage() {
  const session = useSession();
  const toast = useToast();
  const can = useCan();
  const qc = useQueryClient();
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

  const [tab, setTab] = useState<TabKey>('techs');
  const [text, setText] = useState('');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState<State | null>(null);
  const [soonOnly, setSoonOnly] = useState(false);
  const [selId, setSelId] = useState<number | null>(null);
  const [recent, setRecent] = useState<{ text: string; techId: number | null; at: number } | null>(null);
  const [armed, setArmed] = useState<string | null>(null); // 要再按一次才做的：全部上牌（'qb'）、复牌（'resume-工号'）
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(timer);
  }, []);

  const techs = useMemo(() => board?.technicians ?? [], [board]);
  const kinds = useMemo(() => [...new Set([...(board?.kinds ?? []), ...techs.map(kindOf)])].filter((k) => techs.some((t) => kindOf(t) === k)), [board, techs]);
  const stateOf = (t: BoardTechnician): State => techFilterOf(t, true);
  const sessionOf = (t: BoardTechnician) => (t.busy ? (board?.sessions.find((x) => x.id === t.busy!.sessionId) ?? null) : null);
  /** 快到钟：在钟上、离预计下钟不到提醒的分钟数（后台设的，默认 5 分钟） */
  const soonOf = (t: BoardTechnician) => {
    const end = t.busy?.status === 'serving' ? sessionOf(t)?.plannedEnd : null;
    if (!end) return false;
    const left = new Date(end).getTime() - now;
    return left > 0 && left <= (board?.rules.remindMinutes ?? 5) * 60_000;
  };
  /** 各队在牌上的，按排位 */
  const queueOf = (k: string) => techs.filter((t) => kindOf(t) === k && t.position !== null).sort((a, b) => a.position! - b.position!);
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
    ...(t.skills.length ? t.skills : ['全部']),
    TECH_FILTER_LABELS[stateOf(t)],
    t.shiftToday?.name ?? '',
    t.restToday ? '排休' : '',
  ];
  const shown = sorted.filter(
    (t) => (!kind || kindOf(t) === kind) && (!status || stateOf(t) === status) && (!soonOnly || soonOf(t)) && (typedAll || tokens.every((q) => matchesQuery(q, fieldsOf(t)))),
  );
  const sel = shown.find((t) => t.id === selId) ?? shown[0] ?? null;
  const counts = useMemo(() => {
    const c = Object.fromEntries(TECH_STATUS_ORDER.map((s) => [s, 0])) as Record<State, number>;
    for (const t of techs) if (!kind || kindOf(t) === kind) c[techFilterOf(t, true)] += 1;
    return c;
  }, [techs, kind]);
  const soonCount = techs.filter((t) => (!kind || kindOf(t) === kind) && soonOf(t)).length;
  const filtering = !!kind || !!status || soonOnly;

  // 待派钟：选中的那一行；补派按客人认「结果待确认」（提交时带 visitIds）
  const catalog = useCatalog();
  const pendingLines = useMemo(() => board?.pending ?? [], [board]);
  const [pendCur, setPendCur] = useState(0);
  const pendOp = useFrontdeskOp<ClockroomBoard | true>({ type: 'bill_post', visitId: null, staffName: session.staff.displayName, pick: doneOnFound });
  const runPending = async (line?: PendingLine) => {
    const l = line ?? pendingLines[Math.min(pendCur, pendingLines.length - 1)];
    if (!l) return no('没有待派的钟', '前台点的要技师的项目都派出去了');
    if (pendOp.locked) return no('上一笔补派结果待确认', '先在右边处理完');
    await dispatchPending(l, {
      board,
      items: catalog.data?.items ?? [],
      kit,
      toast,
      op: pendOp,
      onDone: (x, t, call) => {
        void boardQ.refetch();
        say(t, `已补派：${label(t)}做手牌 ${x.tagCode} 的${x.itemName}`, `${call === 'designated' ? '点钟' : '轮钟'}，前台已点、不另收费${t.busy ? '；他还在忙，要等钟' : ''}`);
      },
    });
  };
  const op = useFrontdeskOp<ClockroomBoard | true>({ type: 'technician_state', visitId: null, technicianId: sel?.id ?? null, staffName: session.staff.displayName, pick: doneOnFound });
  const setBoard = (b: ClockroomBoard) => qc.setQueryData(clockKey, b);
  const say = (t: BoardTechnician | null, title: string, body?: string) => {
    setRecent({ text: body ? `${title}。${body}` : title, techId: t?.id ?? null, at: Date.now() });
    toast({ tone: 'success', title, body });
    if (t) setSelId(t.id);
    setEventsTick((x) => x + 1);
  };
  const fail = (title: string, e: unknown) => toast({ tone: 'error', title, body: errorMessage(e) });
  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const roll = useShiftRoll({
    mode: ROLL_TAB[tab] ?? null,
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
    if (done !== true) setBoard(done);
    else await boardQ.refetch();
    say(techs.find((x) => x.id === ev.technicianId) ?? null, `撤销了：${who}${ev.text}`, '回到了调之前的位置');
  };
  /** 叫号记录里点一位：回到技师牌选中他 */
  const pickTech = (id: number) => {
    setTab('techs');
    setText('');
    setKind('');
    setStatus(null);
    setSoonOnly(false);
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
    return t?.position ? `${kindOf(t)}队第 ${t.position} 位` : '';
  };
  /** 不用留「待确认」的动作：上牌、下牌、暂离、回来、排到队尾 */
  const post = async (t: BoardTechnician, action: string, reason?: string) => {
    const b = await api.post<ClockroomBoard>(`/api/clockroom/technicians/${t.id}/state`, { action, ...(reason ? { reason } : {}) });
    setBoard(b);
    return b;
  };
  /** 暂离回来排哪由店里后台「钟房规则」定（需求方 2026-11-30 定：按 demo 保留原位，上线时把这个开关改成回原位） */
  const keepPlace = board ? !board.rules.backToEnd : true;
  const busyText = (t: BoardTechnician) => (t.busy?.status === 'serving' ? '在钟上' : '叫了还没到房');

  /** F2 上牌 / 下牌 */
  const toggleSign = async (t: BoardTechnician) => {
    if (!t.active) return no(`${t.techNo} 号已经停用（离职）`, '要到技师管理启用');
    if (t.suspendedAt) return no(`${t.techNo} 号在停牌（${t.suspendedReason ?? '没写原因'}）`, '先按 F10 复牌再上牌');
    if (t.state === 'rest') return no(`${t.techNo} 号在暂离`, '回来按 F3');
    if (t.state === 'leave' && t.approvedLeave) return no(`${t.techNo} 号的休假是批过的休假单，钟房不能取消`, '要到技师管理「休假单」里销假');
    // 在钟上不能下牌：照 demo 在页面上先拦（柚子后端现在不拦，写进了 FRONTLINE_CLOCKROOM_API.md）
    if (t.state === 'on' && t.busy) return no(`${t.techNo} 号${busyText(t)}，先下钟或在房态换技师，再下牌`);
    try {
      if (t.state === 'on') {
        await post(t, 'sign_out');
        say(t, `${label(t)}下牌了`, '轮钟不会派到他；上牌按 F2（排到队尾）');
      } else {
        const b = await post(t, 'sign_in');
        say(t, `${label(t)}上牌了`, [placeOf(b, t.id) ? `排在${placeOf(b, t.id)}` : '', t.state === 'leave' ? '今天的休假取消了' : ''].filter(Boolean).join('；') || undefined);
      }
    } catch (e) {
      fail(t.state === 'on' ? '没下牌' : '没上牌', e);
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
      fail(t.state === 'rest' ? '没记上回来' : '没记上暂离', e);
    }
  };
  /** F4 调排位：输「#工号」调到那位前面，或输第几位；然后写原因 */
  const move = async (t: BoardTechnician) => {
    if (t.position === null) return no(`${t.techNo} 号现在不在排位里（${TECH_FILTER_LABELS[stateOf(t)]}）`, '先上牌');
    const queue = queueOf(kindOf(t));
    if (queue.length < 2) return no(`${kindOf(t)}队在牌上的只有 ${t.techNo} 号一位，不用调`);
    const raw = await kit.askFor({
      title: `调排位 · ${label(t)}（${kindOf(t)}队第 ${t.position} 位，共 ${queue.length} 位）`,
      prompt: `输「#工号」调到那位前面，或输第几位。本队：${queue.map((x) => `${x.position} ${x.techNo} 号`).join('、')}`,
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
      if (kindOf(target) !== kindOf(t)) return no(`${target.techNo} 号是${kindOf(target)}队的`, `只能调到同一队（${kindOf(t)}）的人前面`);
      if (target.position === null) return no(`${target.techNo} 号不在牌上（${TECH_FILTER_LABELS[stateOf(target)]}）`, '只能调到在牌上的人前面');
    } else if (/^\d+$/.test(v)) {
      const n = Number(v);
      if (n < 1 || n > queue.length) return no(`输 1 到 ${queue.length} 之间的第几位，或 #工号`);
      if (n === t.position) return no('就是他自己现在的位置');
      if (n === queue.length) toEndInstead = true;
      else target = n < t.position ? queue[n - 1] : queue[n];
    } else return no('输 #工号 或第几位');
    if (target && target.position === t.position + 1) return no(`${t.techNo} 号本来就在 ${target.techNo} 号前面`);
    // 技师 12.02：调之前写清从第几位到第几位，写原因就是确认；调错了按 Ctrl+Z 撤销
    const to = toEndInstead ? queue.length : target!.position! < t.position ? target!.position! : target!.position! - 1;
    const reason = await kit.askFor({
      title: `调排位 · ${label(t)} · 第 ${t.position} 位 → 第 ${to} 位`,
      prompt: `${toEndInstead ? '调到队尾' : `调到 ${target!.techNo} 号前面`}（${kindOf(t)}队第 ${t.position} 位 → 第 ${to} 位）：写原因（至少 2 个字）就调，Esc 不调；可以按数字键选`,
      options: moveReasons.slice(0, 9).map((r) => ({ label: r, value: r })),
      placeholder: '原因',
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
      if (done !== true) setBoard(done);
      else await boardQ.refetch();
      say(t, `${label(t)}调到了 ${target!.techNo} 号前面（第 ${to} 位）`, `原因：${reason.trim()}；调错了按 Ctrl+Z 撤销`);
    } catch (e) {
      fail('没调成', e);
    }
  };
  /** F7 排到队尾 */
  const toEnd = async (t: BoardTechnician) => {
    if (t.position === null) return no(`${t.techNo} 号现在不在排位里（${TECH_FILTER_LABELS[stateOf(t)]}）`, '上牌时本来就排队尾');
    const reason = await kit.askFor({ title: `排到队尾 · ${label(t)}`, prompt: '写原因（至少 2 个字），例如 叫了没到', placeholder: '原因' });
    if (reason === null) return;
    if (reason.trim().length < 2) return toast({ tone: 'error', title: '原因至少写 2 个字' });
    try {
      const b = await post(t, 'to_end', reason.trim());
      say(t, `${label(t)}排到了${kindOf(t)}队队尾${placeOf(b, t.id) ? `（${placeOf(b, t.id).replace(`${kindOf(t)}队`, '')}）` : ''}`, `原因：${reason.trim()}；调错了按 Ctrl+Z 撤销`);
    } catch (e) {
      fail('没排成', e);
    }
  };
  /** F5 叫号（重叫）：只能重叫派了钟还没到房的 */
  const call = async (t: BoardTechnician) => {
    const s = sessionOf(t);
    if (t.busy?.status !== 'waiting' || !s) return no(`${t.techNo} 号现在没有叫了没到的钟`, '派钟在房态做；这里只能重叫派了钟还没到房的');
    try {
      await api.post('/api/clockroom/calls', { technicianId: t.id, sessionId: s.id });
      await boardQ.refetch();
      say(t, `已重叫：${label(t)}请到 ${s.space ? spaceLabel(s.space.code, s.space.displayName) : '房间'}`, `手牌 ${s.tagCode} ${s.itemName}；上钟播报会再念一次`);
    } catch (e) {
      fail('没叫成', e);
    }
  };
  /** F6 休假：先问几天，再选类型。1 天只管今天；2 天以上记成休假单（有名册权限的直接批准，没有的待审批） */
  const leave = async (t: BoardTechnician) => {
    if (!t.active || t.suspendedAt) return no(`${t.techNo} 号现在是「${t.active ? `停牌：${t.suspendedReason ?? ''}` : '停用'}」，不用设休假`);
    if (t.state === 'leave')
      return no(`${t.techNo} 号已经在休假${t.approvedLeave ? `（${leaveRangeText(t.approvedLeave)}）` : ''}`, '今天的休假上牌（F2）就取消；批过的休假单到技师管理「休假单」里销假');
    if (t.busy) return no(`${t.techNo} 号${busyText(t)}，先下钟或在房态换技师，再休假`);
    const d = await kit.askFor({ title: `休假 · ${label(t)} · 1/2 休几天`, prompt: '从今天起休几天？1 到 31；空着回车 = 1 天', placeholder: '天数', fallback: '1' });
    if (d === null) return;
    const days = Number(d.trim() || '1');
    if (!Number.isInteger(days) || days < 1 || days > 31) return toast({ tone: 'error', title: '输 1 到 31 的天数' });
    const picked = await kit.askFor({ title: `休假 · ${label(t)} · 2/2 类型（${days} 天）`, prompt: '哪一种假？', options: LEAVE_TYPES.map((x) => ({ label: LEAVE_TYPE_LABELS[x], value: x })) });
    const leaveType = LEAVE_TYPES.find((x) => x === picked);
    if (!leaveType) return;
    const typeName = LEAVE_TYPE_LABELS[leaveType];
    const done = await op.submit((key) =>
      days > 1
        ? {
            url: `/api/clockroom/technicians/${t.id}/leave-days`,
            body: { clientKey: key, days, leaveType, reason: '钟房代申请', autoReturn: true },
            tagCodes: [label(t)],
            summary: `休假 ${days} 天（${typeName}）`,
            amount: null,
          }
        : { url: `/api/clockroom/technicians/${t.id}/state`, body: { action: 'leave', reason: typeName, clientKey: key }, tagCodes: [label(t)], summary: `今天休假（${typeName}）`, amount: null },
    );
    if (!done) return;
    if (done !== true) setBoard(done);
    else await boardQ.refetch();
    if (days === 1) say(t, `${label(t)}今天休假（${typeName}）`, '不进排位、不能派钟；上牌（F2）就取消');
    else say(t, `${label(t)}休假 ${days} 天（${typeName}）`, can('technician.manage') ? '已批准，今天起不进排位' : '记成待审批的休假单，要有名册权限的人批；今天照旧排位');
  };
  /** F10 停牌 / 复牌 */
  const suspend = async (t: BoardTechnician) => {
    if (!t.active) return no(`${t.techNo} 号已经停用（离职）`);
    if (t.suspendedAt) {
      if (armed !== `resume-${t.id}`) {
        setArmed(`resume-${t.id}`);
        return no(`${label(t)}复牌（原来停牌：${t.suspendedReason ?? '没写原因'}）`, '再按一次 F10 确认');
      }
      setArmed(null);
      const done = await op.submit((key) => ({ url: `/api/clockroom/technicians/${t.id}/state`, body: { action: 'resume', clientKey: key }, tagCodes: [label(t)], summary: '复牌', amount: null }));
      if (!done) return;
      if (done !== true) setBoard(done);
      else await boardQ.refetch();
      return say(t, `${label(t)}复牌了`, '现在是未上牌；上牌按 F2（排到队尾）');
    }
    if (t.state === 'leave') return no(`${t.techNo} 号在休假，不用停牌`);
    if (t.busy) return no(`${t.techNo} 号${busyText(t)}，先下钟或在房态换技师，再停牌`);
    const reason = await kit.askFor({ title: `停牌 · ${label(t)}`, prompt: '写原因（至少 2 个字）。停牌后不进排位、不能派钟，一直停到复牌', placeholder: '例如 迟到' });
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
    if (done !== true) setBoard(done);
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
      return no(`全部上牌：${who}，共 ${todo.length} 位${skipped ? `；跳过 ${skipped}` : ''}`, '再按一次回车确认');
    }
    setArmed(null);
    try {
      setBoard(await api.post<ClockroomBoard>('/api/clockroom/sign-in-all'));
      setText('');
      say(null, `上牌 ${todo.length} 位（${who}）`, `都排在各自工种的队尾${skipped ? `；跳过 ${skipped}` : ''}`);
    } catch (e) {
      fail('没上成', e);
    }
  };
  /** F12 筛选：就地选只看哪一种状态 */
  const pickFilter = async () => {
    const options = [
      ...TECH_STATUS_ORDER.filter((s) => counts[s] > 0).map((s) => ({ label: TECH_FILTER_LABELS[s], sub: `${counts[s]} 位`, value: s as string })),
      { label: '清空筛选', sub: '看全部', value: 'clear' },
    ];
    const v = await kit.askFor({ title: '筛选', prompt: '只看哪一种？（工种点顶上的小块，或直接敲「足疗」）', options: options.slice(0, 9) });
    if (v === null) return;
    if (v === 'clear') {
      setStatus(null);
      setKind('');
      setSoonOnly(false);
    } else setStatus(v as State);
  };
  const ACTS: { key: string; name: (t: BoardTechnician) => string; on: (t: BoardTechnician) => boolean; run: (t: BoardTechnician) => unknown }[] = [
    {
      key: 'F2',
      name: (t) => (t.state === 'on' ? '下牌' : '上牌'),
      on: (t) => t.active && !t.suspendedAt && t.state !== 'rest' && !(t.state === 'leave' && !!t.approvedLeave) && !(t.state === 'on' && !!t.busy),
      run: toggleSign,
    },
    { key: 'F3', name: (t) => (t.state === 'rest' ? '回来' : '暂离'), on: (t) => t.state === 'rest' || (t.state === 'on' && !t.busy), run: toggleRest },
    { key: 'F4', name: () => '调排位', on: (t) => t.position !== null && queueOf(kindOf(t)).length > 1, run: move },
    { key: 'F5', name: () => '叫号', on: (t) => t.busy?.status === 'waiting', run: call },
    { key: 'F6', name: () => '休假', on: (t) => t.active && !t.suspendedAt && t.state !== 'leave' && !t.busy, run: leave },
    { key: 'F7', name: () => '排到队尾', on: (t) => t.position !== null, run: toEnd },
    { key: 'F10', name: (t) => (t.suspendedAt ? '复牌' : '停牌'), on: (t) => t.active && (!!t.suspendedAt || (t.state !== 'leave' && !t.busy)), run: suspend },
  ];
  /** 回车：列出选中这位现在能做的事 */
  const listActs = async (t: BoardTechnician) => {
    const able = ACTS.filter((a) => a.on(t));
    if (!able.length) return no(`${label(t)}现在没有能做的`, `状态是「${TECH_FILTER_LABELS[stateOf(t)]}」`);
    const v = await kit.askFor({
      title: label(t),
      prompt: `${TECH_FILTER_LABELS[stateOf(t)]}${t.position ? ` · ${kindOf(t)}队第 ${t.position} 位` : ''}：做哪一件？`,
      options: able.map((a) => ({ label: a.name(t), sub: a.key, value: a.key })),
    });
    const act = able.find((a) => a.key === v);
    if (act) void act.run(t);
  };
  const enter = async () => {
    if (kit.ask) return kit.enter();
    if (tab === 'pending') return void runPending();
    if (roll.mode) return roll.enter();
    if (tab !== 'techs') return;
    if (typedAll) return signInAll();
    if (!sel) return no(text.trim() ? `没有找到「${text.trim()}」` : '表里没有技师');
    setSelId(sel.id);
    setText('');
    await listActs(sel);
  };
  const turnTab = (delta: number) => setTab((cur) => TABS[(TABS.findIndex((x) => x.key === cur) + delta + TABS.length) % TABS.length]!.key);

  // 全页按键（照 demo）：直接敲字筛技师；Enter 列出能做的事；↑ ↓ 选人；Tab 换页签；Esc 一层层退；F 键做动作
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask) return toast({ tone: 'info', title: '先完成右边这一步，或按 Esc 返回' });
        const k = KEYS.find((x) => x.key === e.key);
        if (!k) return no('这个键在钟房没有用', KEYS.map((x) => `${x.key} ${x.name}`).join('　'));
        if (k.st === 'wait') return no(`「${k.name}」暂未开放`);
        if (e.key === 'F9') return void runPending();
        if (tab !== 'techs')
          return no(tab === 'pending' ? '待派钟页签里：回车或 F9 补派' : roll.mode ? '这个页签里：↑ ↓ 选人，← → 改，回车两次确认' : '叫号记录只看不改', '技师的事先按 Tab 回到「技师牌」');
        if (e.key === 'F12') return void pickFilter();
        if (e.key !== 'F10') setArmed(null);
        if (!sel) return no('先选中一位技师', '↑ ↓ 选，或敲工号、名字');
        return void ACTS.find((a) => a.key === e.key)?.run(sel);
      }
      if (kit.onWindowKey(e)) return;
      // Ctrl+Z（技师 12.02）：撤销最近一次能撤销的调排位，再按一次确认；输入框里有字时照旧是输入框的撤销
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !kit.ask && !text && !(isTypingTarget(e.target) && e.target !== inputRef.current)) {
        e.preventDefault();
        const last = events.find((x) => x.undoable);
        if (!last) return no('今天没有能撤销的调排位', '只能撤销今天的调排位、排到队尾，而且调完以后这几位的排位没再动过');
        if (armed !== `undo-${last.id}`) {
          setArmed(`undo-${last.id}`);
          return no(`撤销：${last.techNo ? `${last.techNo} 号 ` : ''}${last.text}`, '再按一次 Ctrl+Z 确认，Esc 不撤');
        }
        setArmed(null);
        return void undo(last);
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        if (text) setText('');
        else if (armed) setArmed(null);
        else if (roll.armed) roll.disarm();
        else if (filtering) {
          setKind('');
          setStatus(null);
          setSoonOnly(false);
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        turnTab(e.shiftKey ? -1 : 1);
      } else if (roll.mode && roll.onKey(e)) {
        e.preventDefault();
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && tab === 'pending') {
        e.preventDefault();
        setPendCur((c) => Math.max(0, Math.min(pendingLines.length - 1, c + (e.key === 'ArrowDown' ? 1 : -1))));
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && tab === 'techs') {
        e.preventDefault();
        const i = shown.findIndex((t) => t.id === sel?.id);
        const next = shown[Math.max(0, Math.min(shown.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) setSelId(next.id);
      } else if (e.key.length === 1 && e.target !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
        setArmed(null);
        setText((x) => (x + e.key).slice(0, 30));
      } else if (e.key === 'Backspace' && e.target !== inputRef.current) {
        e.preventDefault();
        setText((x) => x.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    document.querySelector(`[data-testid="tech-${sel?.id ?? 0}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.id]);

  // 侧栏的导航表里没有这一页（docs/FRONTLINE.md 第 5 节：新版先放新地址），门店外壳不会替它按权限拦，这里自己拦：规矩同旧版钟房的入口
  if (!can('technician.dispatch')) return <Navigate to="/crm" replace />;
  if (!session.technicians) return <Notice tone="info" title="技师功能没有开启" className="m-6" />;
  if (boardQ.isError) return <LoadFailed title="钟房没取到" onRetry={() => void boardQ.refetch()} />;
  const tabNow = TABS.find((x) => x.key === tab)!;
  const fresh = recent && now - recent.at < 120_000 ? recent : null;
  const chip = (on: boolean) =>
    cn('flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold', on ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2');
  const selSession = sel ? sessionOf(sel) : null;
  const columns: DataColumn<BoardTechnician>[] = [
    { key: 'kind', header: '工种', className: 'pl-4', cell: (t) => kindOf(t) },
    {
      key: 'position',
      header: '排位',
      cellClassName: 'num font-bold',
      cell: (t) => (
        <>
          {t.position ?? '—'}
          {nextIds.has(t.id) && <span className="ml-1.5 text-[12px] font-semibold text-pine">下一位</span>}
        </>
      ),
    },
    {
      key: 'tech',
      header: '技师',
      cell: (t) => (
        <>
          <span className="num font-bold">{t.techNo}</span> <span className="font-semibold">{t.name}</span>
          {t.nickname && <span className="text-ink-3">「{t.nickname}」</span>}
        </>
      ),
    },
    { key: 'skills', header: '会做', cellClassName: 'max-w-[180px] truncate text-ink-2', cell: (t) => (t.skills.length ? t.skills.join('、') : '全部') },
    { key: 'shift', header: '班次', cellClassName: 'text-ink-2', cell: (t) => (t.restToday ? '今天排休' : (t.shiftToday?.name ?? '—')) },
    {
      key: 'state',
      header: '状态',
      cellClassName: (t) => cn('font-semibold', STATE_TONE[stateOf(t)]),
      cell: (t) => (
        <>
          {TECH_FILTER_LABELS[stateOf(t)]}
          {soonOf(t) && <span className="ml-1.5 text-[12px] text-ember-deep">快到钟</span>}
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
      <main className="flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：页签、筛选小块、技师表 */}
        <section className="flex min-h-0 min-w-0 flex-1 basis-[560px] flex-col rounded-[14px] border border-line bg-card" data-testid="clock-main">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
            <h1 className="mr-1 text-[16px] font-bold">钟房</h1>
            <div role="tablist" aria-label="钟房的页签" className="flex flex-wrap gap-1" data-testid="clock-tabs">
              {TABS.map((x) => (
                <button
                  key={x.key}
                  type="button"
                  role="tab"
                  aria-selected={x.key === tab}
                  onClick={() => setTab(x.key)}
                  className={cn('h-9 rounded-full px-3.5 text-[14px] font-semibold', x.key === tab ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
                >
                  {x.name}
                  {x.key === 'techs' && <span className="num ml-1.5 opacity-80">{techs.length}</span>}
                  {x.key === 'pending' && pendingLines.length > 0 && <span className="num ml-1.5 opacity-80">{pendingLines.length}</span>}
                  {x.key === 'calls' && !!callLog.log?.late && <span className={cn('num ml-1.5', x.key === tab ? 'opacity-80' : 'text-clay')}>超时 {callLog.log.late}</span>}
                </button>
              ))}
            </div>
            <span className="text-[12px] text-ink-3">
              <Kbd>Tab</Kbd> 换页签
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
              <FrontlineLinks current="clockroom" />
              <NavLink to={LEGACY_PATHS.clockroom} className="text-[12.5px] font-semibold whitespace-nowrap text-ink-3 underline-offset-2 hover:underline" data-testid="clock-old">
                旧版钟房
              </NavLink>
            </span>
          </div>
          {tab === 'pending' ? (
            <>
              <ClockPendingTable lines={pendingLines} cur={pendCur} onPick={setPendCur} onDispatch={(l) => void runPending(l)} />
              <div className="px-4 pb-2">
                <PendingPanel op={pendOp} onResolved={() => void boardQ.refetch()} />
                {pendOp.state.phase === 'error' && <Notice tone="error" title={pendOp.state.message} className="mt-2" />}
              </div>
            </>
          ) : tab === 'calls' ? (
            <ClockCallsTable log={callLog.log} failed={callLog.failed} onPickTech={pickTech} />
          ) : roll.mode ? (
            <ShiftRollPanel
              roll={roll}
              onResolved={() => {
                void boardQ.refetch();
                void roll.q.refetch();
                setEventsTick((x) => x + 1);
              }}
            />
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" data-testid="clock-chips">
                <button type="button" onClick={() => setKind('')} aria-pressed={!kind} className={chip(!kind)}>
                  全部工种 <span className="num opacity-70">{techs.length}</span>
                </button>
                {kinds.map((k) => (
                  <button key={k} type="button" onClick={() => setKind(k === kind ? '' : k)} aria-pressed={k === kind} className={chip(k === kind)}>
                    {k} <span className="num opacity-70">{techs.filter((t) => kindOf(t) === k).length}</span>
                  </button>
                ))}
                <span className="mx-1 h-5 w-px bg-line" />
                {TECH_STATUS_ORDER.filter((s) => counts[s] > 0).map((s) => (
                  <button key={s} type="button" onClick={() => setStatus(s === status ? null : s)} aria-pressed={s === status} className={chip(s === status)} data-testid={`chip-${s}`}>
                    {TECH_FILTER_LABELS[s]} <span className="num opacity-70">{counts[s]}</span>
                  </button>
                ))}
                <button type="button" onClick={() => setSoonOnly((x) => !x)} aria-pressed={soonOnly} className={chip(soonOnly)} data-testid="chip-soon">
                  快到钟（{board?.rules.remindMinutes ?? 5} 分钟内） <span className="num opacity-70">{soonCount}</span>
                </button>
                {filtering && (
                  <button
                    type="button"
                    onClick={() => {
                      setKind('');
                      setStatus(null);
                      setSoonOnly(false);
                    }}
                    className="h-8 rounded-full px-2.5 text-[12.5px] font-semibold text-clay hover:bg-paper-3"
                  >
                    清空筛选
                  </button>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-auto" data-testid="clock-table">
                <DataTable
                  columns={columns}
                  rows={boardQ.isLoading ? undefined : shown}
                  rowKey={(t) => t.id}
                  variant="plain"
                  stickyHeader
                  onRowClick={(t) => setSelId(t.id)}
                  rowLabel={(t) => `${label(t)}，${TECH_FILTER_LABELS[stateOf(t)]}`}
                  rowClassName={(t) => (t.id === sel?.id ? 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu' : undefined)}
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
        <aside className="flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[420px] lg:shrink-0" data-testid="clock-side">
          {fresh && (
            <button type="button" onClick={() => fresh.techId && setSelId(fresh.techId)} className="rounded-[14px] border border-yuzu bg-yuzu-soft/40 px-4 py-2.5 text-left" data-testid="clock-recent">
              <span className="text-[12px] font-semibold text-yuzu-deep">刚刚</span>
              <span className="mt-0.5 block text-[13px] text-ink">{fresh.text}</span>
            </button>
          )}
          {tab === 'techs' && sel && (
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
                  {sel.position ? ` · 队内第 ${sel.position} 位${nextIds.has(sel.id) ? '（下一位）' : ''}` : ' · 不在排位里'}
                  {sel.groupName ? ` · ${sel.groupName}` : ''}
                </li>
                <li>
                  今天的班：{sel.restToday ? '排休' : sel.shiftToday ? `${sel.shiftToday.name}（${shiftTimeText(sel.shiftToday)}）` : '没排'} · 今日钟 {sel.todayClocks}
                </li>
                <li>会做：{sel.skills.length ? sel.skills.join('、') : '全部'}</li>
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
                {sel.approvedLeave && (
                  <li>
                    休假单：{leaveRangeText(sel.approvedLeave)} · {LEAVE_TYPE_LABELS[sel.approvedLeave.leaveType]}
                  </li>
                )}
                {sel.booking && (
                  <li>
                    有预约：{formatTime(sel.booking.startsAt)}
                    {sel.booking.locked ? '（已锁定，轮钟跳过）' : ''}
                  </li>
                )}
                {sel.offAfterSession && <li className="font-semibold text-ink">整班下班时还在钟上：下钟以后自动下牌</li>}
                {sel.overtime && <li className="font-semibold text-yuzu-deep">今天加班：整班下班时留在牌上</li>}
                {callStat.get(sel.id) && (
                  <li>
                    今天叫号 {callStat.get(sel.id)!.calls} 次，超时 {callStat.get(sel.id)!.late} 次
                    {callStat.get(sel.id)!.avgMinutes !== null ? `，平均 ${callStat.get(sel.id)!.avgMinutes} 分钟到房` : ''}
                  </li>
                )}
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
                {ACTS.map((a) => (
                  <button
                    key={a.key}
                    type="button"
                    onClick={() => void a.run(sel)}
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
          <div className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="shrink-0 rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="clock-input-label">
              {kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : tab === 'techs' ? '技师' : tabNow.name}
            </span>
            <input
              ref={inputRef}
              autoFocus
              value={kit.ask ? kit.text : text}
              onChange={(e) => {
                if (kit.ask) return kit.onInput(e.target.value);
                setArmed(null);
                setText(e.target.value.slice(0, 30));
              }}
              onKeyDown={(e) => void kit.onInputKey(e)}
              placeholder={
                kit.ask
                  ? (kit.ask.placeholder ?? '按数字键选，或 ↑ ↓ 再回车')
                  : tab === 'techs'
                    ? '敲工号、名字、首字母、工种、状态找技师（空格隔开是叠加）；回车列出能做的事；qb = 全部上牌'
                    : tab === 'pending'
                      ? '↑ ↓ 选一条待派的钟，回车或 F9 补派；按 Tab 回到技师牌'
                      : '这个页签暂未开放；按 Tab 回到技师牌'
              }
              aria-label={kit.ask ? kit.ask.title : '找技师'}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="clock-input"
            />
          </div>
          <div className="mt-2 hidden flex-wrap items-center gap-1.5 md:flex" data-testid="clock-fkeys">
            {KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }))}
                className={cn(
                  'flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold hover:border-line-strong',
                  k.st === 'ok' ? 'text-ink-2' : 'text-ink-4',
                )}
                title={k.st === 'wait' ? '暂未开放' : undefined}
              >
                <Kbd>{k.key}</Kbd> {k.name}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setTab('techs');
                setText('qb');
                inputRef.current?.focus();
              }}
              className="flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
              data-testid="clock-all-on"
            >
              <Kbd>qb</Kbd> 全部上牌
            </button>
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[420px]" data-testid="clock-ask">
          <AskPanel kit={kit} />
        </div>
      </footer>
    </div>
  );
}
