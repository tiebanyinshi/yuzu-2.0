/**
 * 前端线第三波第 1 组：休闲娱乐新版；8.3.19 起换到原地址 /crm/leisure，8.3.23 旧版删了（docs/FRONTLINE_MERGE.md）。
 * 照「收银员工作台」demo 的休闲娱乐页整页重做，不弹窗；验收单 docs/FRONTLINE_LEISURE.md，要主线补的 docs/FRONTLINE_LEISURE_API.md。
 *
 * 需求方 2026-12-01 定：
 *   1 A 刷手牌开台：刷牌（或敲牌号）后右下就地问「开哪一台」，回车开最近的空台；不填人数（开单传 guests 1）。也可以先选台再刷手牌。
 *     新老页面合并（docs/FRONTLINE_MERGE.md）补：开台前问一句备注（选填，直接回车不写）；结束那一问写人数、收费项目；没设计费的写去哪设、提醒场次费到收银台挂；
 *     底部常显读卡器连没连上（共用的 ReaderStatusLine）。
 *   2 B 没结束计时就去结账：照柚子，收银台拦下、结账框里就地「结束使用并挂房费」——这一页只在规矩、详情里写清楚。
 *   3 B 开错了：保留柚子的撤单，F8，写原因，不收费（POST /api/usages/:id/cancel）。
 *   4 B 一小时内有预订的台：开台前就地问一句「确认占用？」，确认了带 useReserved（照旧版开单框）。
 *
 * 版面：左边类别页签（Tab 换）、计费说明、台位卡片；右边「刚刚」「选中的这一台」「今天结束的」「这一页的规矩」；
 * 底部左是整页唯一的输入框和一排键，右是「就地问一句」与「结果待确认」。
 * 接口都是柚子现成的：看板 /api/usages/board（5 秒刷新）、维修与预订读 /api/room-center、今天的单 /api/usages?date=营业日；
 * 开台、结束、撤单走 /api/usages 那三个写接口，带操作编号走「结果待确认」（features/frontdesk/pending.tsx），服务端一行没动。
 * 认刷卡用新版共用的 deskCard.ts（useDeskCardSwipe，docs/FRONTLINE.md 第 6 节）：底部输入框、「刷客人的手牌」那一问都认，光标在不在框里都认。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, NavLink } from 'react-router';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import type { RoomCard } from '@shared/room-center';
import { pricingText, usageMinutes, type UsageBoard, type UsageDetail } from '@shared/usages';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { serverNowMs, useServerNow } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn, formatDateTime, formatTime, isTypingTarget } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Kbd, Notice, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { lookupCard, ReaderStatusLine } from '../frontdesk/TagCardInput';
import { roomCenterKey, useRoomAction, useRoomCenter } from './roomQueries';
import { roomsKey } from '../../lib/rooms';
import { useDeskCardSwipe, type CardMessage, type DeskCardSwipe } from './deskCard';
import { AskPanel, useAsk } from './deskKit';
import {
  bookedSoon,
  endAsk,
  endedSay,
  JUST_MS,
  leisureCardLookup,
  leisureCardProblem,
  leisureSwipePaused,
  leisureSwipeRoute,
  looksLikeScan,
  matchSpace,
  noFeeText,
  noteAsk,
  TABLE_SETUP_PATH,
  TABLE_SETUP_PLACE,
  tableStateActs,
  usageNoteProblem,
  type Space,
  type TableStateKey,
} from './leisureDeskModel';
import { DetailBox, RecentBox, RulesBox, SpaceCard, statusOf, TodayBox } from './leisureDeskSide';
import { askNote, createDigitHold, REPAIR_CHOICES } from './roomDeskModel';
import { LeisureSwitch } from './LeisureSwitch';
import { autoFocusOn, keyed, noKeys } from '../../lib/keysMode';

const boardKey = ['usages', 'board'] as const;
const PARK_URL = '/api/leisure/park-tickets';
type ParkTicket = { visitId: number; tagCode: string; name: string; amount: number };
/** 底部一排键（照 demo 的键位：Enter 开台或结束、F6 结束计时、F8 撤单、方向键选台、Tab 换一类、Esc 返回） */
const KEYS = [
  { key: 'Enter', name: '开台 / 结束' },
  { key: 'F6', name: '结束计时' },
  // 畅玩券（2026-12-10，WQ6、WQ10，docs/PLAY_PASS.md）：录新生乐园门票，随门票结
  { key: 'F7', name: '新生乐园门票' },
  { key: 'F8', name: '撤单' },
  // 店主 2026-12-15：台位改房态（台位不在房态页上，就在这一页收拾、报修）；iPad 上点这几个键
  { key: 'F9', name: '清洁完成' },
  { key: 'F10', name: '标待清' },
  { key: 'F11', name: '维修' },
  // 只给键盘用的（iPad 不显示：选台直接点、换一类点上面的分类、返回点问答框里的按钮）
  { key: 'ArrowRight', label: '↑↓←→', name: '选台', keysOnly: true },
  { key: 'Tab', name: '换一类', keysOnly: true },
  { key: 'Escape', label: 'Esc', name: '返回', keysOnly: true },
] as const;
type Recent = { title: string; body?: string; spaceId: number | null; code: string | null; tone: 'ok' | 'warn' | 'error'; at: number };
type Focus = { spaceId: number | null; usageId: number | null };

export function LeisureDeskPage() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const kit = useAsk(inputRef);
  /** 正在问「刷哪张手牌」（读卡器刷到的牌只在这时填进去） */
  const askingTag = useRef(false);
  /**
   * 这一次操作在处理哪张手牌：刷到（或敲了）一张起，到开台、结束、撤单做完（或 Esc 不做）为止。
   * 这中间再刷这一张只提示「X 本次已刷」，刷别的不读（deskCard 的 isDuplicate、leisureSwipeRoute）
   */
  const flowTag = useRef<string | null>(null);
  /** 认刷卡（下面的 useDeskCardSwipe）：这一次操作做完时让它忘掉这张，马上再刷是新的一次（不当成 3 秒内报两遍） */
  const cardSwipe = useRef<DeskCardSwipe | null>(null);
  const inFlow = async (tag: string, run: () => Promise<void>) => {
    if (flowTag.current) return run();
    flowTag.current = tag;
    try {
      await run();
    } finally {
      flowTag.current = null;
      cardSwipe.current?.forget(tag);
    }
  };
  /**
   * 就地问一句有选项时按的单个数字先等一下再选（roomDeskModel 的 createDigitHold，150 毫秒）：键盘式读卡器打卡号时头几个字先进页面，
   * 卡号以 1–9 开头就会把选项按下去；等的这一下里又来了字就不算（人接着敲的连成一串，读卡器打的回车时恢复）。digitHeld 是先压着的那个数字
   */
  const digitHold = useRef(createDigitHold()).current;
  const digitHeld = useRef<string | null>(null);
  // 又来了一个字：等着的那一下数字键不做了。在 window 捕获阶段看：deskCard 从一串的第 4 个字起就拦下，页面自己的监听、输入框都收不到
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (digitHold.pending() && e.key.length === 1) digitHold.cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [digitHold]);
  useEffect(() => {
    digitHeld.current = null;
    digitHold.cancel();
  }, [kit.ask, digitHold]);
  // 照旧版的看得到、能动手：看板 room.operate / room.housekeep / frontdesk.checkout 都能看；开台、结束、撤单要 room.operate
  const canRead = can('room.operate') || can('room.housekeep') || can('frontdesk.checkout');
  const canOp = can('room.operate');
  // 店主 2026-12-15：台位的清洁完成、查房完成、标待清、维修、恢复照房态的权限（客房打扫、维修），只能打扫的岗位也能做
  const canHousekeep = can('room.housekeep');
  // 台位在后台「房间 → 台位」配（店主 2026-12-18）：能改的（系统设置）这一页给个去那里的链接，别的岗位只写请店长去配
  const canSetup = can('settings.manage');

  const boardQ = useQuery({ queryKey: boardKey, queryFn: () => api.get<UsageBoard>('/api/usages/board'), enabled: canRead });
  useLivePoll(
    async (isLive) => {
      if (canRead && isLive()) await boardQ.refetch({ cancelRefetch: false });
    },
    [canRead],
    { intervalMs: 5000 },
  );
  // 维修、预订、营业日：看板不带，读房态中心的（同一份缓存，10 秒刷新）
  const rcQ = useRoomCenter();
  const date = rcQ.data?.businessDate ?? null;
  const dayQ = useQuery({ queryKey: ['usages', 'day', date], queryFn: () => api.get<UsageDetail[]>(`/api/usages?date=${date}`), enabled: canRead && !!date });
  useLivePoll(
    async (isLive) => {
      if (canRead && date && isLive()) await dayQ.refetch({ cancelRefetch: false });
    },
    [canRead, date],
    { intervalMs: 15_000 },
  );
  const now = useServerNow(rcQ.data?.serverTime, 5000);

  const board = boardQ.data ?? null;
  const types = useMemo(() => {
    if (!board) return [];
    // 店主 2026-12-10：台位只列后台选进台位的业态（PS5、台球、乒乓球……一键建时自动加上）；没设的不拿派对房、轰趴房顶——那些是房间，在「房间」那一页
    return (board.leisureTypes ?? []).filter((t) => board.spaces.some((s) => s.businessType === t));
  }, [board]);
  const all = useMemo(() => (board?.spaces ?? []).filter((s) => types.includes(s.businessType)), [board, types]);
  const roomOf = useMemo(() => {
    const m = new Map<number, RoomCard>();
    for (const r of [...(rcQ.data?.tables ?? []), ...(rcQ.data?.rooms ?? [])]) if (r.spaceId !== null && !m.has(r.spaceId)) m.set(r.spaceId, r);
    return m;
  }, [rcQ.data]);
  const [type, setType] = useState('');
  const current = type && types.includes(type) ? type : (types[0] ?? '');
  const spaces = all.filter((s) => s.businessType === current);
  const [selId, setSelId] = useState<number | null>(null);
  const sel = spaces.find((s) => s.id === selId) ?? spaces[0] ?? null;
  const [text, setText] = useState('');
  const [recent, setRecent] = useState<Recent | null>(null);
  const maintOf = (s: Space) => statusOf(s, roomOf.get(s.id)) === 'maintenance';
  const freeIn = (list: Space[]) => list.filter((s) => !s.usage && !maintOf(s));
  const today = useMemo(
    () => (dayQ.data ?? []).filter((u) => u.status !== 'open' && types.includes(u.businessType)).sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? '') || b.id - a.id),
    [dayQ.data, types],
  );

  // ── 结果待确认：这一页台位上的开台、结束、撤单，有一笔没收到结果就先处理它（别的写操作都先不做） ──
  const allPending = useFrontdeskPending();
  const waiting = useMemo(() => {
    const ids = new Set(all.map((s) => s.id));
    const usages = new Set([...all.flatMap((s) => (s.usage ? [s.usage.id] : [])), ...(dayQ.data ?? []).filter((u) => types.includes(u.businessType)).map((u) => u.id)]);
    return (
      allPending.find((p) =>
        p.type === 'usage_open' ? p.spaceId != null && ids.has(p.spaceId) : (p.type === 'usage_end' || p.type === 'usage_cancel') && !!p.usageIds?.some((id) => usages.has(id)),
      ) ?? null
    );
  }, [allPending, all, dayQ.data, types]);
  const [focus, setFocus] = useState<Focus>({ spaceId: null, usageId: null });
  const staffName = session.staff.displayName;
  const open = useFrontdeskOp<UsageDetail>({
    type: 'usage_open',
    visitId: null,
    spaceId: waiting?.type === 'usage_open' ? (waiting.spaceId ?? null) : focus.spaceId,
    staffName,
    pick: (f) => (f.type === 'usage_open' ? f.usage : null),
  });
  const end = useFrontdeskOp<UsageDetail>({
    type: 'usage_end',
    visitId: null,
    usageId: waiting?.type === 'usage_end' ? (waiting.usageIds?.[0] ?? null) : focus.usageId,
    staffName,
    pick: (f) => (f.type === 'usage_end' ? f.usage : null),
  });
  const cancel = useFrontdeskOp<UsageDetail>({
    type: 'usage_cancel',
    visitId: null,
    usageId: waiting?.type === 'usage_cancel' ? (waiting.usageIds?.[0] ?? null) : focus.usageId,
    staffName,
    pick: (f) => (f.type === 'usage_cancel' ? f.usage : null),
  });
  const waitOp = !waiting ? null : waiting.type === 'usage_open' ? open : waiting.type === 'usage_end' ? end : cancel;
  // 台位改房态（店主 2026-12-15）走房态中心的接口（操作编号类型 space_state）：这一页台位上有一笔没收到结果的，绑到那一台、先处理它
  const stateWaiting = useMemo(() => {
    const ids = new Set(all.map((s) => s.id));
    return allPending.find((p) => p.type === 'space_state' && p.spaceId != null && ids.has(p.spaceId)) ?? null;
  }, [allPending, all]);
  const stateSpace = (stateWaiting ? all.find((s) => s.id === stateWaiting.spaceId) : null) ?? sel;
  const state = useRoomAction(stateSpace ? { spaceId: stateSpace.id, code: stateSpace.code } : { spaceId: null, code: '' }, 'space_state');
  // 录新生乐园门票（挂账，操作编号类型 bill_post）：没收到结果的单独一块处理
  const park = useQuery({
    queryKey: ['leisure', 'park'],
    queryFn: () => api.get<{ active: boolean; parkItem: { id: number; name: string; price: number } | null; passPrice: number | null }>('/api/leisure/park'),
  });
  const parkWaiting = useMemo(() => allPending.find((p) => p.type === 'bill_post' && p.url === PARK_URL) ?? null, [allPending]);
  const parkOp = useFrontdeskOp<ParkTicket>({
    type: 'bill_post',
    visitId: null,
    url: PARK_URL,
    staffName,
    pick: (f) => (f.type === 'bill_post' ? { visitId: f.visit.id, tagCode: f.visit.tag.code, name: park.data?.parkItem?.name ?? '新生乐园门票', amount: 0 } : null),
  });
  const canPark = can('frontdesk.operate');
  const [pendHidden, setPendHidden] = useState(false);
  /**
   * 提交以前先把操作编号挂到要动的那一台（或那张使用单）上：等页面按新的对象重画一次，再用那一次的 submit。
   * （「结果待确认」按对象记：同一台上没处理完的，别的入口也认得出来）
   */
  const live = useRef({ open, end, cancel, focus });
  live.current = { open, end, cancel, focus };
  const waiters = useRef<{ ok: () => boolean; done: () => void }[]>([]);
  useEffect(() => {
    waiters.current = waiters.current.filter((w) => {
      if (!w.ok()) return true;
      w.done();
      return false;
    });
  });
  const focusOn = (spaceId: number | null, usageId: number | null) =>
    new Promise<void>((done) => {
      const ok = () => live.current.focus.spaceId === spaceId && live.current.focus.usageId === usageId;
      if (ok()) return done();
      waiters.current.push({ ok, done });
      setFocus({ spaceId, usageId });
    });

  /** 写操作回来的使用单先放进看板（开着的挂到那一台上，结束、撤单的拿掉），不等下一次取数，紧接着按 F6、F8 也认得 */
  const refresh = (u?: UsageDetail) => {
    if (u) qc.setQueryData<UsageBoard>(boardKey, (b) => (b ? { ...b, spaces: b.spaces.map((s) => (s.id === u.spaceId ? { ...s, usage: u.status === 'open' ? u : null } : s)) } : b));
    void boardQ.refetch();
    void dayQ.refetch();
    void qc.invalidateQueries({ queryKey: roomCenterKey });
    void qc.invalidateQueries({ queryKey: roomsKey });
  };
  const codeOf = (id: number | null) => all.find((s) => s.id === id)?.code ?? null;
  const say = (title: string, body: string | undefined, spaceId: number | null, tone: Recent['tone'] = 'ok') => {
    setRecent({ title, body, spaceId, code: codeOf(spaceId), tone, at: serverNowMs() });
    toast({ tone: tone === 'ok' ? 'success' : tone === 'warn' ? 'info' : 'error', title, body });
  };
  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  /** 选中一台（在别的类别里就换过去） */
  const locate = (s: Space) => {
    setType(s.businessType);
    setSelId(s.id);
  };

  // 写操作被拒绝：「刚刚」写原因（一小时内有预订被拦的，下次开这一台先问一句）
  const forceAsk = useRef(new Set<number>());
  useEffect(() => {
    for (const [name, o] of [
      ['开台', open],
      ['结束', end],
      ['撤单', cancel],
      ['录新生乐园门票', parkOp],
      ['改房态', state.op],
    ] as const) {
      if (o.state.phase !== 'error') continue;
      if (name === '开台' && o.state.code === 'SPACE_BOOKED' && live.current.focus.spaceId) forceAsk.current.add(live.current.focus.spaceId);
      const at = name === '开台' ? live.current.focus.spaceId : name === '改房态' ? (stateSpace?.id ?? null) : (all.find((s) => s.usage?.id === live.current.focus.usageId)?.id ?? null);
      say(`${name}没成`, o.state.message, at, 'error');
      o.clearError();
    }
  }, [open.state, end.state, cancel.state, parkOp.state, state.op.state]); // eslint-disable-line react-hooks/exhaustive-deps
  // 改房态那一笔没收到结果：右下打开处理
  useEffect(() => {
    if (stateWaiting) setPendHidden(false);
  }, [stateWaiting?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // 出现一笔没收到结果的：「刚刚」写一句、右下打开处理；处理完了（作废的不会回调）也写一句
  const lastWait = useRef<string | null>(null);
  const resolvedKey = useRef<string | null>(null);
  useEffect(() => {
    const key = waiting?.key ?? null;
    const prev = lastWait.current;
    lastWait.current = key;
    if (key && key !== prev) {
      setPendHidden(false);
      say(`结果待确认：${waiting!.tagCodes.join('、')} ${waiting!.summary}`, '网络断了，没收到结果。查回、按原内容重提、确认作废，都在右下', waiting!.spaceId ?? null, 'warn');
    } else if (!key && prev) {
      refresh();
      // 查回、重提生效的由处理区回调写「核对过了」（回调比这里晚一步到）；等一下还没回调的，就是确认作废了
      const timer = window.setTimeout(() => {
        if (resolvedKey.current !== prev) say('那一笔待确认处理完了：确认作废，没有生效', '可以重新开台、结束或撤单', null, 'warn');
      }, 800);
      return () => window.clearTimeout(timer);
    }
  }, [waiting?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const blocked = () => {
    if (parkWaiting) {
      setPendHidden(false);
      no('先处理右下「结果待确认」那一笔新生乐园门票', '查回、按原内容重提或确认作废；处理完之前不能做别的写操作');
      return true;
    }
    if (stateWaiting) {
      setPendHidden(false);
      no('先处理右下「结果待确认」那一笔改房态', '查回、按原内容重提或确认作废；处理完之前不能做别的写操作');
      return true;
    }
    if (!waiting) return false;
    setPendHidden(false);
    no('先处理右下「结果待确认」那一步', '查回、按原内容重提或确认作废；处理完之前不能做别的写操作');
    return true;
  };
  const guardOp = () => {
    if (!canOp) no('只能看：开台、结束、撤单要「客房入住、退房」权限', '可以输台号或手牌找到那一台');
    return canOp;
  };

  /**
   * 敲进来的是哪张手牌：像牌号的直接用。读卡器刷的卡由 deskCard 认（按芯片号查绑定），到不了这里；
   * 人手敲的一串芯片号（每个字隔得比读卡器久）照旧当敲的字，不去查绑定（同房态 K-14）
   */
  const toTag = (raw: string): string | null => {
    const code = normalizeTagCode(raw);
    if (TAG_CODE_PATTERN.test(code)) return code;
    no(`没有找到「${raw.trim()}」`, `刷手牌（例如 A8062）或输台号（例如 ${all[0]?.code ?? 'NB03'}）`);
    return null;
  };

  /** 开台：没选台的先问开哪一台（第一项是最近的空台）；一小时内有预订的问一句确认占用；再问备注（选填）；人数记 1 */
  const openFor = async (tag: string, preset: Space | null) => {
    if (blocked() || !guardOp()) return;
    return inFlow(tag, () => openTable(tag, preset));
  };
  const openTable = async (tag: string, preset: Space | null) => {
    const using = all.find((s) => s.usage?.tagCode === tag);
    if (using) return no(`手牌 ${tag} 已经在用一台了（${using.code}），先结束那一台`, '同一张手牌只能开一台');
    let target = preset;
    let useReserved = false;
    for (;;) {
      if (!target) {
        const free = freeIn(spaces);
        if (!free.length) return no(`${current}都在用，换一类或等人结束`, types.length > 1 ? keyed('按 Tab 换一类', '点上面的分类换一类') : undefined);
        const v = await kit.askFor({
          title: `开台 · 手牌 ${tag}`,
          prompt: `开哪一台？回车开第一台（最近的空台）${free.length > 9 ? '；后面的敲台号' : ''}`,
          options: free.slice(0, 9).map((s, i) => ({
            label: s.code,
            sub: i === 0 ? '最近的空台（推荐）' : roomOf.get(s.id)?.booking ? `${formatTime(roomOf.get(s.id)!.booking!.startsAt)} 有预订` : '空闲',
            value: `#${s.id}`,
          })),
          placeholder: '回车开第一台，或敲台号',
        });
        if (v === null) return;
        target = free.find((s) => `#${s.id}` === v) ?? matchSpace(v, all);
        if (!target) return no(`没有「${v}」这一台`, '敲台号，例如 ' + free[0]!.code);
      }
      const t: Space = target;
      if (t.usage) return no(`${t.code} 已经有人在用（手牌 ${t.usage.tagCode}），换一台`);
      if (maintOf(t)) return no(`${t.code} 维修中（${roomOf.get(t.id)?.maintenance?.reason ?? '没写原因'}），不能开台，换一台`);
      const room = roomOf.get(t.id);
      if (bookedSoon(room, serverNowMs()) || forceAsk.current.has(t.id)) {
        const b = room?.booking;
        const v = await kit.askFor({
          title: `${t.code} 一小时内有预订`,
          prompt: `${b ? `预订 ${b.bookingNo}（${b.guest || '客人'} ${b.guests} 位，${formatTime(b.startsAt)} 到）。` : ''}是预订的客人到了，请从「预约」点到店开单；现场客人要占用就选 1，会记进操作日志`,
          options: [
            { label: `确认占用 ${t.code}`, sub: '记进审计', value: 'yes' },
            { label: '换一台', sub: '回到选台', value: 'other' },
          ],
        });
        if (v === 'other') {
          target = null;
          continue;
        }
        if (v !== 'yes') return;
        useReserved = true;
      }
      break;
    }
    const t: Space = target;
    // 备注（选填，照旧版开单框）：问完再挂操作编号，Esc 不开；太长、像刷到的卡号的重新问
    let note = '';
    for (;;) {
      const v = await kit.askFor(noteAsk(t, tag));
      if (v === null) return;
      const why = usageNoteProblem(v);
      if (!why) {
        note = v.trim();
        break;
      }
      toast({ tone: 'error', title: why, body: '还没开台：重新写备注，或直接回车不写' });
    }
    await focusOn(t.id, null);
    const u = await live.current.open.submit((key) => ({
      url: '/api/usages',
      body: { clientKey: key, spaceId: t.id, tagCode: tag, guests: 1, note, ...(useReserved ? { useReserved: true } : {}) },
      tagCodes: [`台 ${t.code}`],
      summary: `开台（手牌 ${tag}）${note ? `，备注 ${note}` : ''}${useReserved ? '，占用已预订的台' : ''}`,
      amount: null,
    }));
    if (!u) return;
    forceAsk.current.delete(t.id);
    refresh(u);
    locate(t);
    say(
      `${u.spaceCode} 开台了：手牌 ${u.tagCode}，从 ${formatTime(u.openedAt)} 开始计时`,
      [t.pricing ? pricingText(t.pricing, formatYuan) : noFeeText(t), note ? `备注 ${note}` : '', '再刷一次手牌结束', useReserved ? '占用了已预订的台（已记审计）' : '', `使用单 ${u.usageNo}`]
        .filter(Boolean)
        .join('；'),
      t.id,
    );
  };

  /** 选中空台回车：就地问刷哪张手牌，回车就开 */
  const openSelected = async (s: Space) => {
    if (blocked() || !guardOp()) return;
    if (maintOf(s)) return no(`${s.code} 维修中（${roomOf.get(s.id)?.maintenance?.reason ?? '没写原因'}），不能开台，换一台`);
    askingTag.current = true;
    const v = await kit.askFor({ title: `开台 · ${s.code}`, prompt: '刷客人的手牌（或输牌号），回车就开', placeholder: '手牌号' }).finally(() => {
      askingTag.current = false;
    });
    if (!v?.trim()) return;
    const tag = toTag(v);
    if (tag) await openFor(tag, s);
  };

  /** 结束计时（F6、刷在用的手牌、选中在用的台回车）：问一句确认金额；也可以在这里改成撤单 */
  const endFlow = async (s: Space) => {
    // 先选中那一台再看能不能动手：只能看的岗位刷手牌、按 F6 也能找到那一台
    locate(s);
    if (blocked() || !guardOp()) return;
    const u = s.usage;
    if (!u) return no(`${s.code} 这台没在用`, '开台：选中按回车再刷手牌，或直接刷手牌');
    return inFlow(u.tagCode, () => endUsage(s, u));
  };
  const endUsage = async (s: Space, u: NonNullable<Space['usage']>) => {
    const a = endAsk(u, u.pricing ?? s.pricing ?? null, usageMinutes(u, serverNowMs()));
    const v = await kit.askFor({
      title: `结束计时 · ${s.code} · 手牌 ${u.tagCode}`,
      prompt: a.prompt,
      options: [
        { label: a.label, sub: a.sub, value: 'end' },
        { label: '撤单（开错了）', sub: '写原因，不收费', value: 'cancel' },
        { label: '先不结束', value: 'no' },
      ],
    });
    if (v === 'cancel') return cancelFlow(s);
    if (v !== 'end') return;
    await focusOn(null, u.id);
    const d = await live.current.end.submit((key) => ({ url: `/api/usages/${u.id}/end`, body: { clientKey: key }, tagCodes: [`台 ${s.code}`], summary: `结束计时 ${u.usageNo}`, amount: null }));
    if (!d) return;
    refresh(d);
    const said = endedSay(d, serverNowMs());
    say(said.title, said.body, s.id, said.tone);
  };

  /** 撤单（F8，开错了）：写原因（至少 2 个字），不收费 */
  const cancelFlow = async (s: Space) => {
    locate(s);
    if (blocked() || !guardOp()) return;
    const u = s.usage;
    if (!u) return no(`${s.code} 这台没在用，没有可撤的`);
    return inFlow(u.tagCode, () => cancelUsage(s, u));
  };
  const cancelUsage = async (s: Space, u: NonNullable<Space['usage']>) => {
    const reason = await kit.askFor({
      title: `撤单 · ${s.code} · 手牌 ${u.tagCode}`,
      prompt: '开错了才撤：写一下原因（至少 2 个字），回车。不收费，台位空出来',
      placeholder: '例如 刷错台，客人要旁边那台',
    });
    if (reason === null) return;
    if (reason.trim().length < 2) return toast({ tone: 'error', title: '撤单原因至少写 2 个字' });
    // 键盘式读卡器在问原因时刷了一下：打进来的是牌号或芯片号加回车，不能当原因撤掉（会漏收钱）
    if (looksLikeScan(reason)) return toast({ tone: 'error', title: '这像是刷到的卡号，不是撤单原因', body: keyed('没有撤单。要撤单再按 F8，用字写原因', '没有撤单。要撤单再点「撤单」，用字写原因') });
    await focusOn(null, u.id);
    const d = await live.current.cancel.submit((key) => ({
      url: `/api/usages/${u.id}/cancel`,
      body: { clientKey: key, reason: reason.trim() },
      tagCodes: [`台 ${s.code}`],
      summary: `撤单（${reason.trim()}）${u.usageNo}`,
      amount: null,
    }));
    if (!d) return;
    refresh(d);
    say(`${d.spaceCode} 撤单了：手牌 ${d.tagCode}，不收费`, `原因：${reason.trim()}；记进操作日志 · 使用单 ${d.usageNo}`, s.id);
  };

  /**
   * 台位改房态（店主 2026-12-15「台位完成之后只能是待清，不能再继续更改台位的状态」）：12-10 起台位不在房态页上，就在这一页做。
   * F9 收拾好了（待清 → 清洁完成，台位直接空闲；待查 → 查房完成；维修 → 恢复使用）、F10 标待清、F11 维修（写原因、选预计多久修好）。
   * 照房态页：标待清、恢复使用先问一句选填的说明；带房态版本号（两台电脑同时点的，后点的被拒绝、请刷新）；操作编号走「结果待确认」
   */
  const tableState = async (s: Space, key: TableStateKey) => {
    locate(s);
    if (blocked()) return;
    const room = roomOf.get(s.id);
    const a = tableStateActs(statusOf(s, room), canHousekeep).find((x) => x.key === key)!;
    if (!a.action) return no(`${s.code} 现在不能${a.name}`, a.why);
    // 房态（版本号、维修信息）读房态中心的看板；刚建的台还没取到时等一下
    if (!room || stateSpace?.id !== s.id) return no(`${s.code} 的房态还没取到`, '稍等几秒再按');
    if (a.action === 'maintenance') {
      const reason = await kit.askFor({
        title: `${a.name} · ${s.code}`,
        prompt: `哪里坏了？至少 2 个字。维修期间这一台不能开台${room.maintenance ? `（现在：${room.maintenance.reason}）` : ''}`,
        placeholder: '原因',
      });
      if (reason === null) return;
      if (reason.trim().length < 2) return no('写一下原因，至少 2 个字', keyed('没有设维修：要设再按 F11', '没有设维修：要设再点「维修」'));
      if (looksLikeScan(reason))
        return toast({ tone: 'error', title: '这像是刷到的卡号，不是维修原因', body: keyed('没有设维修：要设再按 F11，用字写原因', '没有设维修：要设再点「维修」，用字写原因') });
      const v = await kit.askFor({
        title: `预计多久修好 · ${s.code}`,
        prompt: '按数字选一档，或输小时数（12）、天数（2天）',
        options: REPAIR_CHOICES.map((x) => ({
          label: x.label,
          sub: `预计 ${formatDateTime(serverNowMs() + x.hours * 3_600_000)}`,
          value: String(x.hours),
        })),
        placeholder: '12 或 2天',
      });
      if (v === null) return;
      const m = v.trim().match(/^(\d+(?:\.\d+)?)\s*(天|d)?$/i);
      if (!m) return no('输小时数（12）或天数（2天），或按数字选一档', '没有设维修');
      const hours = Number(m[1]) * (m[2] ? 24 : 1);
      if (!(hours > 0) || hours > 365 * 24) return no('预计时间要比现在晚、一年以内', '没有设维修');
      const expectedAt = new Date(serverNowMs() + hours * 3_600_000);
      const ok = await state.run('maintenance', { reason: reason.trim(), expectedAt: expectedAt.toISOString(), expectedVersion: room.version }, `维修 台 ${s.code}：${reason.trim()}`);
      if (ok) say(`${s.code} 设为维修：${reason.trim()}`, `预计 ${formatDateTime(expectedAt)} 修好；维修期间不能开台，${keyed('修好以后选中它按 F9 恢复使用', '修好以后选中它点「恢复使用」')}`, s.id);
      return;
    }
    const action = a.action;
    const note =
      action === 'dirty' || action === 'restore'
        ? await askNote(kit, `${a.name} · ${s.code}`, action === 'dirty' ? '说明，例如 客人洒了饮料' : `${room.maintenance ? `「${room.maintenance.reason}」修好了？` : ''}说明，例如 配件换好了`)
        : '';
    if (note === null) return;
    const ok = await state.run(action, { expectedVersion: room.version, ...(action === 'dirty' || action === 'restore' ? { note } : {}) }, `${a.name} 台 ${s.code}`);
    if (!ok) return;
    say(
      `${s.code} ${a.name}`,
      action === 'dirty'
        ? keyed('收拾好了选中它按 F9 清洁完成（待清的台照样能开）', '收拾好了选中它点「清洁完成」（待清的台照样能开）')
        : action === 'restore'
          ? '回到维修以前的样子，能开台了'
          : '空闲了，可以开台',
      s.id,
    );
  };

  /**
   * 录新生乐园门票（F7，WQ6、WQ10）：刷手牌，记原价、随门票结；这张票没有畅玩券的结账时收一张畅玩券（套餐含的不重复收）。
   * 一张手牌同时只一个项目：还开着一台的先结束那一台（服务端锁住来访再核对一遍）
   */
  const parkFlow = async () => {
    if (blocked()) return;
    if (!canPark) return no('录新生乐园门票要「接待发牌、挂账」权限', '找前台或店长');
    const item = park.data?.parkItem;
    if (!park.data?.active || !item) return no('新生乐园门票还不能录', '店主在后台「价目与套餐 → 畅玩券」打开规则、选好「新生乐园门票是哪一项」');
    askingTag.current = true;
    const v = await kit
      .askFor({
        title: `录新生乐园门票 · ${item.name} ${formatYuan(item.price)}`,
        prompt: `刷客人的手牌（或输牌号），回车就录。随门票结：这张票没有畅玩券的，结账时收一张畅玩券${park.data.passPrice ? ` ${formatYuan(park.data.passPrice)}` : ''}`,
        placeholder: '手牌号',
      })
      .finally(() => {
        askingTag.current = false;
      });
    if (!v?.trim()) return;
    const tag = toTag(v);
    if (!tag) return;
    const using = all.find((s) => s.usage?.tagCode === tag);
    if (using) return no(`手牌 ${tag} 还在用 ${using.code}`, '一张手牌同时只能一个项目：先结束那一台，再录新生乐园门票');
    return inFlow(tag, async () => {
      const r = await parkOp.submit((key) => ({ url: PARK_URL, body: { clientKey: key, tagCode: tag }, tagCodes: [tag], summary: `录新生乐园门票（手牌 ${tag}）`, amount: null }));
      if (!r) return;
      say(`手牌 ${r.tagCode} 录了「${r.name}」`, `原价 ${formatYuan(r.amount)} 随门票结；这张票没有畅玩券的，结账时收一张畅玩券（套餐含的不重复收）`, null);
    });
  };

  /** 刷手牌（或敲牌号）：在用的直接问结束，没在用的问开哪一台 */
  const swipe = async (tag: string) => {
    const using = all.find((s) => s.usage?.tagCode === tag);
    // 在用的手牌先选中它开着的那一台（只能看、待确认没处理完的时候也能找到），再问结束
    if (using) return endFlow(using);
    if (blocked()) return;
    return openFor(tag, null);
  };
  const enter = async () => {
    if (kit.ask) return kit.enter();
    const raw = text.trim();
    if (raw) {
      setText('');
      const s = matchSpace(raw, all);
      if (s) return locate(s);
      const tag = toTag(raw);
      if (tag) await swipe(tag);
      return;
    }
    if (!sel) return no('这一类没有台位');
    if (sel.usage) return endFlow(sel);
    return openSelected(sel);
  };
  const turnType = (delta: number) => {
    if (types.length < 2) return;
    const i = types.indexOf(current);
    setType(types[(i + delta + types.length) % types.length]!);
    setSelId(null);
  };
  /** 方向键选台：左右一台，上下一行（行宽按网格现在排了几列） */
  const moveSel = (key: string) => {
    if (!spaces.length) return;
    const cols = gridRef.current ? Math.max(1, getComputedStyle(gridRef.current).gridTemplateColumns.split(' ').length) : 1;
    const i = Math.max(
      0,
      spaces.findIndex((s) => s.id === sel?.id),
    );
    const d = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : key === 'ArrowDown' ? cols : -cols;
    const next = spaces[Math.max(0, Math.min(spaces.length - 1, i + d))];
    if (next) setSelId(next.id);
  };

  // 认刷卡（共用部件 deskCard.ts，需求方 2026-12-01）：键盘式读卡器光标在不在输入框里都认，本机设备服务报的读卡也收；
  // 读卡器打进框里的字恢复成滴卡前的，它的回车不跑页面原来的回车动作。滴卡 = 敲了这个牌号：
  //   没在做别的时候同敲牌号回车（在用的问结束，没在用的问开哪一台）；问「刷客人的手牌」时填进去；
  //   这一次操作（flowTag）正在处理的这张再刷只提示「本次已刷」；问别的、正在提交时不读，只提示一句
  // 读卡的结果另写在底部读卡器那一行（共用的 ReaderStatusLine，照旧版牌号框），框里敲字时清掉
  const [readerMsg, setReaderMsg] = useState<CardMessage | null>(null);
  const onReader = (m: CardMessage) => {
    setReaderMsg(m);
    toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  };
  cardSwipe.current = useDeskCardSwipe<{ text: string; askText: string }>({
    active: canRead && !!board,
    paused: kit.ask && !askingTag.current && !flowTag.current ? leisureSwipePaused(kit.ask.title) : null,
    lookup: leisureCardLookup(can('frontdesk.read'), lookupCard),
    opKey: kit.ask ? `ask:${kit.ask.title}:${kit.ask.prompt}` : 'idle',
    isDuplicate: (c) => flowTag.current === c,
    // 开台要有在店的客人：芯片号查到的牌没有在店的来访，先写原因（问别的、正在处理别的牌时不看，下面只提示刷卡没有读）
    check: (f) => (flowTag.current || (kit.ask && !askingTag.current) ? null : leisureCardProblem(f)),
    snapshot: () => ({ text, askText: kit.text }),
    restore: (x) => {
      digitHold.cancel();
      digitHeld.current = null;
      setText(x.text);
      if (kit.ask && kit.text !== x.askText && !/^[1-9]$/.test(x.askText)) kit.onInput(x.askText);
    },
    onTag: (hit) => {
      const r = leisureSwipeRoute({ askTitle: kit.ask?.title ?? null, askingTag: askingTag.current, flowTag: flowTag.current });
      if (r.kind === 'fill') {
        setReaderMsg({ tone: 'ok', text: `读到手牌 ${hit.code}` });
        kit.done(hit.code);
        return true;
      }
      if (r.kind === 'busy') {
        onReader({ tone: 'warn', text: r.text });
        return false;
      }
      // 扫码枪很快扫进来的台号（没绑芯片、对得上一台）照敲台号回车处理：先认台号、选中那一台，不当手牌（同 enter）
      const space = hit.found ? null : matchSpace(hit.raw, all);
      if (space) {
        locate(space);
        return false;
      }
      // 开不了台（待确认没处理完、只能看）：提示原因，不记作本次已刷，马上再刷照样提示原因（在用的照旧问结束）
      const using = all.some((s) => s.usage?.tagCode === hit.code);
      if (!using && (blocked() || !guardOp())) return false;
      // 这一类没有空台：开不了，读卡器那一行不写成绿的（原因照旧在提示里），马上再刷照样提示
      if (!using && !freeIn(spaces).length) {
        setReaderMsg({ tone: 'warn', text: `读到手牌 ${hit.code}，没开台（${current}都在用）` });
        void swipe(hit.code);
        return false;
      }
      setReaderMsg({ tone: 'ok', text: `读到手牌 ${hit.code}` });
      void swipe(hit.code);
      return true;
    },
    onMessage: onReader,
  });
  /** 问一句的输入框：有选项时敲了单个数字先等一下（卡号以 1–9 开头时不能把选项按下去）；接着又敲了字就连起来当一串 */
  const onAskInput = (v: string) => {
    const held = digitHeld.current;
    digitHeld.current = null;
    digitHold.cancel();
    const value = held !== null && v !== '' ? held + v : v;
    const a = kit.ask;
    if (a?.options?.length && !kit.text && /^[1-9]$/.test(value) && a.options[Number(value) - 1]) {
      digitHeld.current = value;
      return digitHold.defer(() => {
        digitHeld.current = null;
        kit.onInput(value);
      });
    }
    kit.onInput(value);
  };
  const onAskKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (digitHold.pending() && e.key === 'Enter') {
      // 人敲了数字马上回车：就是选这一项
      e.preventDefault();
      e.stopPropagation();
      return digitHold.flush();
    }
    if (e.key === 'Escape') {
      digitHeld.current = null;
      digitHold.cancel();
    }
    void kit.onInputKey(e);
  };

  // 全页按键（照 demo）：直接敲字就进输入框；Enter 开台或结束；F6 结束、F8 撤单；方向键选台；Tab 换一类；Esc 一层层退
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask) return no(keyed('先完成右下这一步，或按 Esc 返回', '先完成右边这一步，或点「返回」'));
        if (e.key === 'F7') return void parkFlow();
        if (e.key === 'F9' || e.key === 'F10' || e.key === 'F11') {
          if (!sel) return no(keyed('先选一台（↑↓←→）', '先点一台'));
          return void tableState(sel, e.key);
        }
        if (e.key !== 'F6' && e.key !== 'F8') return no(`${e.key} 在这一页没有用`, '看底下的快捷键：F6 结束计时、F7 新生乐园门票、F8 撤单、F9 清洁完成、F10 标待清、F11 维修');
        if (!sel) return no('先选一台在用的（↑↓←→）');
        return void (e.key === 'F6' ? endFlow(sel) : cancelFlow(sel));
      }
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      // 光标不在输入框、先压着一个数字（下面）：又来了字就连成一串进输入框；人按了回车，先把那一下选了
      if (kit.ask && digitHeld.current !== null && e.target !== inputRef.current) {
        if (e.key.length === 1 && plain) {
          e.preventDefault();
          const v = digitHeld.current + e.key;
          digitHeld.current = null;
          digitHold.cancel();
          inputRef.current?.focus();
          return kit.onInput(v);
        }
        if (e.key === 'Enter' && digitHold.pending()) {
          e.preventDefault();
          return digitHold.flush();
        }
        digitHeld.current = null;
        digitHold.cancel();
      }
      // 就地问一句有选项、光标不在输入框里：数字键选哪一项也先等一下（读卡器打的头一个字不能把选项按下去）
      const opt = kit.ask && e.target !== inputRef.current && plain && /^[1-9]$/.test(e.key) ? kit.ask.options?.[Number(e.key) - 1] : undefined;
      if (opt) {
        e.preventDefault();
        digitHeld.current = e.key;
        return digitHold.defer(() => {
          digitHeld.current = null;
          kit.done(opt.value);
        });
      }
      if (kit.onWindowKey(e)) return;
      if (!plain) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        if ((waiting || parkWaiting || stateWaiting) && !pendHidden) setPendHidden(true);
        else if (text) setText('');
      } else if (e.key === 'Tab') {
        e.preventDefault();
        turnType(e.shiftKey ? -1 : 1);
      } else if (e.key.startsWith('Arrow') && !text) {
        e.preventDefault();
        moveSel(e.key);
      } else if (e.key.length === 1 && e.target !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
        setText((x) => (x + e.key).slice(0, 40));
      } else if (e.key === 'Backspace' && e.target !== inputRef.current) {
        e.preventDefault();
        setText((x) => x.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    if (sel) gridRef.current?.querySelector(`[data-testid="leisure-space-${sel.code}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.code]); // eslint-disable-line react-hooks/exhaustive-deps

  // 侧栏的导航表里没有这一页（新版先放新地址），门店外壳不会替它按权限拦，这里自己拦：能看旧版看板的才进来
  if (!canRead) return <Navigate to="/crm" replace />;
  const fresh = recent && now - recent.at < JUST_MS ? recent : null;
  const counts = {
    inUse: spaces.filter((s) => s.usage).length,
    free: freeIn(spaces).length,
    dirty: spaces.filter((s) => statusOf(s, roomOf.get(s.id)) === 'dirty').length,
    inspect: spaces.filter((s) => statusOf(s, roomOf.get(s.id)) === 'inspect').length,
    maint: spaces.filter((s) => !s.usage && maintOf(s)).length,
  };
  const full = spaces.length > 0 && counts.free === 0;
  const acts = sel
    ? sel.usage
      ? [
          { key: 'F6', name: '结束计时', on: canOp, why: '要「客房入住、退房」权限' },
          { key: 'F8', name: '撤单', on: canOp, why: '要「客房入住、退房」权限' },
        ]
      : [
          { key: 'Enter', name: '开台（再刷手牌）', on: canOp && !maintOf(sel), why: maintOf(sel) ? '维修中的台不能开' : '要「客房入住、退房」权限' },
          // 店主 2026-12-15：台位改房态（F9 收拾好了、F10 标待清、F11 维修），能做的才亮
          ...tableStateActs(statusOf(sel, roomOf.get(sel.id)), canHousekeep).map(({ key, name, on, why }) => ({ key, name, on, why })),
        ]
    : [];
  const placeholder = kit.ask ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车') : canOp ? '刷手牌：没在用的开台，在用的结束计时；也可以输台号' : '输台号或手牌找到那一台（只能看）';

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="leisure-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold">休闲娱乐</h1>
        {/* 第二份文档需求 3：轰趴房、电竞房这些归休闲娱乐的房间在「房间」那一页（按房态看） */}
        <LeisureSwitch at="tables" />
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
          {!canOp && (canHousekeep ? ' · 只能改房态' : ' · 只能看')}
        </span>
      </header>
      <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：类别页签、计费说明、台位卡片 */}
        <section className="flex min-h-0 min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card" data-testid="leisure-main">
          {/* 一个台位都没有时不出空的页签行 */}
          {types.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
              <div role="tablist" aria-label="娱乐类别" className="scroll-thin flex max-w-full min-w-0 gap-1 overflow-x-auto overscroll-x-contain [&>*]:shrink-0" data-testid="leisure-tabs">
                {types.map((t) => {
                  const list = all.filter((s) => s.businessType === t);
                  return (
                    <button
                      key={t}
                      type="button"
                      role="tab"
                      aria-selected={t === current}
                      onClick={() => {
                        setType(t);
                        setSelId(null);
                      }}
                      className={cn('tap relative h-9 rounded-full px-3.5 text-[14px] font-semibold', t === current ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
                    >
                      {t}{' '}
                      <span className="num ml-1 opacity-80">
                        {list.filter((s) => s.usage).length}/{list.length}
                      </span>
                    </button>
                  );
                })}
              </div>
              {types.length > 1 && (
                <span className="text-[12px] text-ink-3 nokeys:hidden">
                  <Kbd>Tab</Kbd> 换一类
                </span>
              )}
            </div>
          )}
          {spaces.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-1.5 text-[12.5px] text-ink-2" data-testid="leisure-info">
              {spaces[0]!.pricing ? (
                <span>{`${current} ${pricingText(spaces[0]!.pricing, formatYuan)}，不足一个按一个`}</span>
              ) : (
                <span className="font-semibold text-ember-deep" data-testid="leisure-unpriced">
                  {noFeeText(spaces[0]!)}
                  {canSetup && (
                    <NavLink to={TABLE_SETUP_PATH} className="ml-2 text-pine underline-offset-2 hover:underline" data-testid="leisure-unpriced-link">
                      去{TABLE_SETUP_PLACE}
                    </NavLink>
                  )}
                </span>
              )}
              <span>
                在用 <b className="num text-ink">{counts.inUse}</b> · 空闲 <b className="num text-ink">{counts.free}</b>
                {(counts.dirty > 0 || counts.inspect > 0) && (
                  <span className="text-ink-3">（其中{[counts.dirty ? `待清 ${counts.dirty}` : '', counts.inspect ? `待查 ${counts.inspect}` : ''].filter(Boolean).join('、')}）</span>
                )}
                {counts.maint > 0 && (
                  <>
                    {' '}
                    · 维修 <b className="num text-ink">{counts.maint}</b>
                  </>
                )}
              </span>
            </div>
          )}
          {full && (
            <p className="shrink-0 border-b border-line bg-clay-soft px-4 py-1.5 text-[12.5px] font-semibold text-clay" data-testid="leisure-full">
              {current}都在用，换一类或等人结束
            </p>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {boardQ.isError ? (
              <LoadFailed title="台位没取到" onRetry={() => void boardQ.refetch()} />
            ) : boardQ.isPending ? (
              <Skeleton className="h-40" />
            ) : types.length === 0 ? (
              <Notice tone="info" title="还没有休闲娱乐的台位" data-testid="leisure-empty">
                {canSetup ? (
                  <>
                    台位在{TABLE_SETUP_PLACE}配：点「加台位类型」，写名字（台球、PS5……）、台位号和收费，保存以后这里就有。
                    <NavLink to={TABLE_SETUP_PATH} className="ml-2 font-semibold text-pine underline-offset-2 hover:underline" data-testid="leisure-empty-link">
                      去{TABLE_SETUP_PLACE}
                    </NavLink>
                  </>
                ) : (
                  `台位在${TABLE_SETUP_PLACE}配，请店长去加台位类型、台位号和收费。`
                )}
              </Notice>
            ) : (
              <div ref={gridRef} className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-2.5" data-testid="leisure-spaces">
                {spaces.map((s) => (
                  <SpaceCard
                    key={s.id}
                    space={s}
                    room={roomOf.get(s.id)}
                    now={now}
                    selected={s.id === sel?.id}
                    just={!!fresh && fresh.spaceId === s.id}
                    onPick={() => {
                      setSelId(s.id);
                      if (waiting) blocked();
                      // iPad：点台不弹软键盘（要刷手牌时再点输入框）
                      if (!noKeys()) inputRef.current?.focus();
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 右：刚刚、选中的这一台、今天结束的、这一页的规矩 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[clamp(270px,32cqw,400px)] lg:shrink-0" data-testid="leisure-side">
          <RecentBox
            recent={recent}
            onGo={() => {
              const s = all.find((x) => x.id === recent?.spaceId);
              if (!s) return;
              locate(s);
              no(`选中了刚才那一台：${s.code}`);
            }}
          />
          {sel && <DetailBox space={sel} room={roomOf.get(sel.id)} now={now} acts={acts} />}
          <TodayBox list={today} />
          <RulesBox />
        </aside>
      </main>

      {/* 底部：左输入框 + 一排键，右「就地问一句」与「结果待确认」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="leisure-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <div className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="shrink-0 rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="leisure-input-label">
              {kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : '手牌'}
            </span>
            <input
              ref={inputRef}
              autoFocus={autoFocusOn()}
              value={kit.ask ? kit.text : text}
              onChange={(e) => {
                setReaderMsg(null);
                if (kit.ask) return onAskInput(e.target.value);
                setText(e.target.value.slice(0, 40));
              }}
              onKeyDown={onAskKey}
              placeholder={placeholder}
              aria-label={kit.ask ? kit.ask.title : '手牌号或台号'}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="leisure-input"
            />
          </div>
          <ReaderStatusLine message={readerMsg} className="mt-2 py-1.5" />
          <div
            className="scroll-thin mt-2 hidden flex-wrap items-center gap-1.5 md:flex pointer-coarse:flex-nowrap pointer-coarse:overflow-x-auto pointer-coarse:overscroll-x-contain pointer-coarse:py-1.5 pointer-coarse:[&>*]:shrink-0"
            data-testid="leisure-keys"
          >
            {KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }))}
                className={cn(
                  'tap relative flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong',
                  'keysOnly' in k && 'nokeys:hidden',
                )}
              >
                <Kbd>{'label' in k ? k.label : k.key}</Kbd> {k.name}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[400px]" data-testid="leisure-ask">
          <AskPanel kit={kit} />
          {!kit.ask && waitOp && waiting && !pendHidden && (
            <div className="max-h-[45vh] overflow-y-auto rounded-[14px] border border-yuzu bg-card px-3.5 py-3 shadow-lift" data-testid="leisure-pending">
              <p className="text-[14px] font-bold">
                结果待确认 · {waiting.tagCodes.join('、')} {waiting.summary}
              </p>
              <p className="mb-2 text-[12.5px] text-ink-2">网络断了，没收到结果。原编号已存在本机；这一步处理完之前不能做别的写操作。{keyed('按 Esc 先收起。', '')}</p>
              <PendingPanel
                op={waitOp}
                onResolved={(u) => {
                  resolvedKey.current = waiting.key;
                  refresh(u);
                  // 结束计时：照当场结束的说法（收了多少、没设计费的提醒挂场次费），只在前面写「核对过了」（#146 审查）
                  if (waiting.type === 'usage_end' && u.status !== 'cancelled') {
                    const said = endedSay(u, serverNowMs());
                    return say(`核对过了：已经生效 · ${said.title}`, said.body, u.spaceId, said.tone);
                  }
                  say(
                    `${u.spaceCode} 那一笔核对过了：已经生效`,
                    `${u.status === 'open' ? '在用' : u.status === 'cancelled' ? '已撤单' : '已结束'} · 手牌 ${u.tagCode} · 使用单 ${u.usageNo}`,
                    u.spaceId,
                  );
                }}
              />
              {waitOp.state.phase === 'error' && <Notice tone="error" title={waitOp.state.message} className="mt-2" />}
            </div>
          )}
          {!kit.ask && parkWaiting && !pendHidden && (
            <div className="max-h-[45vh] overflow-y-auto rounded-[14px] border border-yuzu bg-card px-3.5 py-3 shadow-lift" data-testid="leisure-park-pending">
              <p className="text-[14px] font-bold">结果待确认 · {parkWaiting.summary}</p>
              <p className="mb-2 text-[12.5px] text-ink-2">网络断了，没收到结果。原编号已存在本机；这一步处理完之前不能做别的写操作。{keyed('按 Esc 先收起。', '')}</p>
              <PendingPanel op={parkOp} onResolved={(r) => say(`新生乐园门票那一笔核对过了：已经生效`, `手牌 ${r.tagCode} · 随门票结`, null)} />
              {parkOp.state.phase === 'error' && <Notice tone="error" title={parkOp.state.message} className="mt-2" />}
            </div>
          )}
          {!kit.ask && stateWaiting && !pendHidden && (
            <div className="max-h-[45dvh] overflow-y-auto rounded-[14px] border border-yuzu bg-card px-3.5 py-3 shadow-lift" data-testid="leisure-state-pending">
              <p className="text-[14px] font-bold">
                结果待确认 · {stateWaiting.tagCodes.join('、')} {stateWaiting.summary}
              </p>
              <p className="mb-2 text-[12.5px] text-ink-2">网络断了，没收到结果。原编号已存在本机；这一步处理完之前不能做别的写操作。{keyed('按 Esc 先收起。', '')}</p>
              <PendingPanel
                op={state.op}
                onResolved={() => {
                  state.resolved();
                  say(`${stateWaiting.tagCodes.join('、')} 那一笔改房态核对过了：已经生效`, stateWaiting.summary, stateWaiting.spaceId ?? null);
                }}
              />
            </div>
          )}
          {!kit.ask && (waiting || stateWaiting) && pendHidden && (
            <button
              type="button"
              onClick={() => setPendHidden(false)}
              className="tap relative w-full rounded-[14px] border border-yuzu bg-yuzu-soft/40 px-3.5 py-2 text-left text-[13px] font-semibold"
              data-testid="leisure-pending-reopen"
            >
              还有一笔结果待确认（{(waiting ?? stateWaiting)!.tagCodes.join('、')}），点这里处理
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
