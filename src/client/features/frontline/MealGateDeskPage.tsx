/**
 * 前端线第三波：餐厅入口新版，放在 /crm/new/mealgate，旧版 /crm/dining/entry（点单页的「餐厅入口」页签）不动（docs/FRONTLINE.md 第 5、9 节）。
 * 照「收银员工作台」demo 的餐厅入口页整页重做，不弹窗（只有柚子的当场授权是对话框）；验收单 docs/FRONTLINE_MEALGATE.md，
 * 要主线补的 docs/FRONTLINE_MEALGATE_API.md。
 *
 * 需求方 2026-12-01 定：
 *   1 B 一组里有人登记不上（刚在别处登记过、刚结账离店……）：登上能登的，没登上的在「刚刚」里一位位写原因（逐位调现成的登记接口）。
 *   2 B 作废登记照柚子：小额直接作废、本人规定时间内直接作废、其余当场授权（作废明细 POST /api/frontdesk/lines/:id/void，authorizeLineVoid）。
 *   3 B 空桌只看桌台的空闲桌：柚子没有现成的接口（桌台不记手牌），空桌数写「暂未开放」。
 *   4 B 排队跨了餐段按排队时的餐段收：柚子没有排队，F9 叫下一组写「暂未开放」。
 * 刷卡是这一页的核心：一组人连着滴卡，每滴一张加进这一组（重复的只提示「本次已刷」），一次 Enter 登记整组；
 * 预览里锁牌外出、不在店、这一餐已登记的写原因，不加进来。
 * 合并时照旧版补的（docs/FRONTLINE_MERGE.md 第 3 节）：底部读卡器连没连上（共用的 ReaderStatusLine）、登上以后含餐的写还剩几餐、统计里今天共几条（作废的也算）。
 *
 * 版面：左边此刻的餐段、这一餐的统计、今天登记的列表；右边「刚刚」「这一组」「选中的这一行」「这一页的规矩」；
 * 底部左是整页唯一的输入框和一排键，右是「就地问一句」「结果待确认」与「登记进餐」。
 * 接口都是柚子现成的：预览 GET /api/dining/meal-entries/preview、今天登记的 GET /api/dining/meal-entries（15 秒刷新）、
 * 登记 POST /api/dining/meal-entries（每位一个操作编号，走「结果待确认」，查回 / 作废走 /api/dining/meal-entry-ops/:key）、
 * 芯片号查手牌 GET /api/dining/tags/by-card；锁牌外出与作废时找那一行餐费读 GET /api/frontdesk/visits/:id（要前台读的权限）。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, NavLink } from 'react-router';
import { minuteOfDay } from '@shared/business-date';
import { isSmallDishVoid, type DiningMenu } from '@shared/dining';
import { MEAL_PERIOD_LABELS, mealPeriodRange, type MealEntryPreview, type MealEntryRow, type MealPeriod } from '@shared/dining-meals';
import type { BillLine, VisitDetail } from '@shared/frontdesk';
import type { LineVoidGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import { api, ApiError, errorMessage, isRejected } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Kbd, Notice } from '../../components/ui';
import { menuKey } from '../dining/queries';
import { PENDING_STORE_FAILED, PendingPanel, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { ReaderStatusLine } from '../frontdesk/TagCardInput';
import { useDeskCardSwipe, type CardMessage } from './deskCard';
import { AskPanel, useAsk } from './deskKit';
import { FrontlineLinks } from './FrontlineNav';
import { LEGACY_PATHS } from './frontlinePaths';
import {
  closedText,
  chargeText,
  enteredRow,
  findMealLine,
  groupPaid,
  JUST_MS,
  looksLikeScan,
  mealCardProblem,
  mealDoneText,
  mealSwipePaused,
  periodAt,
  periodStats,
  previewProblem,
  rejectText,
  sortEntries,
  todayTotal,
  toTagCode,
  voidedText,
  type Member,
} from './mealGateDeskModel';
import { DetailBox, EntryTable, GroupBox, RecentBox, RecentStrip, RulesBox, type Recent } from './mealGateDeskSide';
import { orderCardLookup } from './orderDeskCard';

const listKey = ['dining', 'meal-entries'] as const;
type EntryList = { date: string; periods: MealPeriod[]; entries: MealEntryRow[] };
/** 底部一排键（照 demo 的键位：Enter 登记进餐、F8 作废登记、F9 叫下一组、Esc 去掉最后一位、↑↓ 选一行） */
const KEYS = [
  { key: 'Enter', name: '登记进餐' },
  { key: 'F8', name: '作废登记' },
  { key: 'F9', name: '叫下一组' },
  { key: 'Escape', label: 'Esc', name: '去掉最后一位' },
  { key: 'ArrowDown', label: '↑↓', name: '选一行' },
] as const;
const F9_TEXT = '叫下一组（排队叫号）暂未开放';
/** 作废要等当场授权：哪一行、哪一行餐费、写的原因 */
type Voiding = { e: MealEntryRow; line: BillLine; reason: string };

export function MealGateDeskPage() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  // 照旧版的看得到、能动手：餐饮功能开着、有「点单：在餐厅下单」；锁牌外出、作废要前台读的权限（账单明细），作废还要「退菜：餐厅的菜」
  const canUse = session.dining && can('dining.orderRestaurant');
  const canRead = can('frontdesk.read');
  const canVoid = canRead && can('dining.voidRestaurant');

  const listQ = useQuery({ queryKey: listKey, queryFn: () => api.get<EntryList>('/api/dining/meal-entries'), enabled: canUse });
  // 别的入口也在登记：15 秒刷一次今天的列表（后台、断网时不取）
  useLivePoll(
    async (isLive) => {
      if (canUse && isLive()) await listQ.refetch({ cancelRefetch: false });
    },
    [canUse],
    { intervalMs: 15_000 },
  );
  // 小额退菜上限、本人能自己更正的分钟数：只用来在作废那一问里先说一句要不要授权（服务端照样核对）。
  // 按 F8 时才读一次（5 分钟内用缓存），不常驻轮询整份菜单
  const canMenu = canVoid && (can('dining.order') || can('frontdesk.operate') || can('frontdesk.checkout'));
  const readMenu = () => (canMenu ? qc.fetchQuery({ queryKey: menuKey, queryFn: () => api.get<DiningMenu>('/api/dining/menu'), staleTime: 5 * 60_000 }).catch(() => null) : Promise.resolve(null));
  // 此刻的餐段按门店时区算（同服务端 periodNow），30 秒走一次
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setTick(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const minute = minuteOfDay(new Date(tick), session.timezone);
  const periods = listQ.data?.periods ?? [];
  const period = periodAt(periods, minute);
  const entries = useMemo(() => sortEntries(listQ.data?.entries ?? []), [listQ.data]);
  const stats = periodStats(entries, period?.key ?? null);
  const total = todayTotal(entries);

  const [text, setText] = useState('');
  const [group, setGroupState] = useState<Member[]>([]);
  const groupRef = useRef<Member[]>([]);
  const setGroup = (next: Member[]) => {
    groupRef.current = next;
    setGroupState(next);
  };
  /** 这一组的编号：登记完、清空以后换一个（认刷卡的「本次已刷」跟着清空） */
  const [groupSeq, setGroupSeq] = useState(1);
  const [recent, setRecent] = useState<Recent | null>(null);
  const [selId, setSelId] = useState<number | null>(null);
  const sel = entries.find((e) => e.id === selId) ?? null;
  /** 这一页登记的操作编号（来访:餐段 → 编号）：作废时按它在账单明细里找那一行（明细的 postKey 就是它） */
  const keys = useRef(new Map<string, string>());
  // 选中作废的一行：读一次客人账单里那一行，写「原因 · 作废人 时间」（入口列表不回这几样；要前台读的权限）
  const voidedQ = useQuery({
    queryKey: ['mealgate', 'voided-line', sel?.id ?? 0],
    queryFn: async () => {
      const e = sel!;
      const v = await api.get<VisitDetail>(`/api/frontdesk/visits/${e.visitId}`);
      return findMealLine(v.lines, e, listQ.data?.date ?? '', keys.current.get(`${e.visitId}:${e.period}`) ?? null);
    },
    enabled: !!sel?.voided && canRead && !!listQ.data,
    staleTime: 5 * 60_000,
  });
  const voidedLine = !sel?.voided
    ? null
    : !canRead
      ? '作废原因要前台「查看在店手牌与手牌账单」权限才看得到'
      : voidedQ.isError
        ? '作废原因没取到，稍后再选一次这一行'
        : voidedQ.isPending
          ? null
          : voidedQ.data && voidedQ.data.status === 'voided'
            ? voidedText(voidedQ.data, formatTime)
            : '对不上账单上的那一行，作废原因去收银台这位客人的账单里看';
  const [registering, setRegistering] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [voidAuth, setVoidAuth] = useState<Voiding | null>(null);
  /** 正在看预览的牌（读卡器、手敲的同一张不重复查）：牌号 → 那一次查的结果（Enter 登记整组前等它们都回来） */
  const adding = useRef(new Map<string, Promise<boolean>>());
  /** 正在登记这一组 / 正在作废：同步的标记（连按两下 Enter、F8 时闭包里的 state 可能还是旧的，不能只看 registering、voiding） */
  const busy = useRef<'register' | 'void' | null>(null);
  /** 按 Enter 时还在查的牌没加进来的原因（登记整组时一起写进「刚刚」） */
  const late = useRef<string[]>([]);
  const busyText = () => (busy.current === 'register' ? '正在登记这一组，稍等' : busy.current === 'void' ? '正在作废登记，稍等' : null);

  // ── 结果待确认：登记进餐有一笔没收到结果，先处理它（别的写操作都先不做） ──
  const allPending = useFrontdeskPending();
  const waiting = allPending.find((p) => p.type === 'meal_entry') ?? null;
  const [focusVisit, setFocusVisit] = useState<number | null>(null);
  const op = useFrontdeskOp<MealEntryPreview | number>({
    type: 'meal_entry',
    visitId: waiting ? waiting.visitId : focusVisit,
    staffName: session.staff.displayName,
    pick: (f) => (f.found && f.type === 'meal_entered' ? f.visitId : null),
  });
  const [pendHidden, setPendHidden] = useState(false);
  /** 提交以前先把操作编号挂到这一位的来访上：等页面按新的来访重画一次，再用那一次的 submit（同休闲娱乐） */
  const live = useRef({ op, focusVisit, allPending });
  live.current = { op, focusVisit, allPending };
  const waiters = useRef<{ ok: () => boolean; done: () => void }[]>([]);
  const [, setNudge] = useState(0);
  useEffect(() => {
    waiters.current = waiters.current.filter((w) => {
      if (!w.ok()) return true;
      w.done();
      return false;
    });
  });
  const focusOn = (visitId: number) =>
    new Promise<void>((done) => {
      const ok = () => live.current.focusVisit === visitId;
      if (ok()) return done();
      waiters.current.push({ ok, done });
      setFocusVisit(visitId);
    });
  /** 等页面再画一次（提交没拿到结果时，读那一次的 op.state 看是被拒绝还是不确定） */
  const settled = () =>
    new Promise<void>((done) => {
      waiters.current.push({ ok: () => true, done });
      setNudge((n) => n + 1);
    });

  const say = (r: Omit<Recent, 'at' | 'marks' | 'go'> & Partial<Pick<Recent, 'marks' | 'go'>>) => {
    setRecent({ marks: [], go: null, ...r, at: Date.now() });
    toast({ tone: r.tone === 'ok' ? 'success' : r.tone === 'warn' ? 'info' : 'error', title: r.title, body: r.body });
  };
  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const refresh = () => {
    void listQ.refetch();
    void qc.invalidateQueries({ queryKey: ['dining'] });
    void qc.invalidateQueries({ queryKey: ['mealgate'] });
  };
  /** 选回某次来访某一餐的那一行（列表刷新以后按它找） */
  const goTo = (go: Recent['go']) => {
    if (!go) return;
    const row = entries.find((e) => e.visitId === go.visitId && e.period === go.period && !e.voided) ?? entries.find((e) => e.visitId === go.visitId && e.period === go.period);
    if (row) setSelId(row.id);
  };
  const lastGo = useRef<Recent['go']>(null);
  useEffect(() => {
    // 刚登记、刚作废的：列表刷新回来以后选中那一行
    if (lastGo.current) {
      const g = lastGo.current;
      const row = entries.find((e) => e.visitId === g.visitId && e.period === g.period);
      if (row) {
        setSelId(row.id);
        lastGo.current = null;
      }
    }
  }, [entries]);

  const blocked = () => {
    if (!waiting) return false;
    setPendHidden(false);
    no('先处理上一笔结果待确认', '右下查回、按原内容重新提交或确认作废；处理完之前不能登记、作废，也不加人进这一组');
    return true;
  };

  /** 刷到（或敲了）一张牌：看预览，能登记的加进这一组；不能的写原因（这一餐已登记的选中那一行）。返回加进来没有 */
  const add = (code: string): Promise<boolean> => {
    const stop = (title: string, body?: string) => {
      no(title, body);
      return Promise.resolve(false);
    };
    if (blocked()) return Promise.resolve(false);
    const b = busyText();
    if (b) return stop(b, `登记完再刷 ${code}`);
    if (!listQ.data) return stop('正在取今天的餐段和登记，稍等一下再刷');
    if (!period) return stop(closedText(periods, minute));
    if (groupRef.current.some((m) => m.code === code) || adding.current.has(code)) return stop(`${code} 本次已刷`, '已经在这一组里了');
    const run = lookup(code).finally(() => adding.current.delete(code));
    adding.current.set(code, run);
    return run;
  };
  /** 看这张牌的预览，能登记的加进这一组；不能的写原因（正在等它回来再登记整组时，原因记下来一起写进「刚刚」） */
  const lookup = async (code: string): Promise<boolean> => {
    const miss = (title: string, body?: string) => {
      if (busy.current === 'register') late.current.push(title);
      say({ title, body, tone: 'warn' });
      return false;
    };
    let p: MealEntryPreview;
    try {
      p = await api.get<MealEntryPreview>(`/api/dining/meal-entries/preview?tag=${encodeURIComponent(code)}`);
    } catch (e) {
      return miss(`手牌 ${code} 加不进这一组：${errorMessage(e)}`);
    }
    // 锁牌外出：预览不回，有前台读的权限的读一次这位客人的账单（没有的到登记时由服务端拦，写原因）
    let away: string | null = null;
    if (canRead)
      away = await api.get<VisitDetail>(`/api/frontdesk/visits/${p.visitId}`).then(
        (v) => v.awayLock?.lockUntil ?? null,
        () => null,
      );
    const problem = previewProblem(p, entries, away, formatTime);
    if (problem) {
      const row = p.period && p.entered ? enteredRow(entries, p.visitId, p.period.key) : null;
      if (row) setSelId(row.id);
      return miss(problem, groupRef.current.length ? `这一组还是 ${groupRef.current.length} 位` : undefined);
    }
    if (groupRef.current.some((m) => m.preview.visitId === p.visitId)) {
      no(`${p.tagCode} 本次已刷`, '已经在这一组里了');
      return false;
    }
    setGroup([...groupRef.current, { code: p.tagCode, preview: p }]);
    if (busy.current !== 'register') no(`手牌 ${p.tagCode}：${chargeText(p)}`, `这一组 ${groupRef.current.length} 位，同来的接着刷，刷完按 Enter 登记`);
    return true;
  };
  /**
   * Enter：逐位登记这一组（需求方 1 B：能登的登上，没登上的一位位写原因；有一位没收到结果就停下，后面的留在这一组）。
   * 防重入：连按两下 Enter 只登记一遍（busy 是同步的标记，第一个 await 之前就置上）；刷完最后一张、预览还没回来就按 Enter 的，等它回来一起登记
   */
  const register = async () => {
    const b = busyText();
    if (b) return no(b, busy.current === 'register' ? '这一组只登记一遍，结果写在右上「刚刚」' : '这一步做完再按 Enter');
    if (blocked()) return;
    if (!groupRef.current.length && !adding.current.size) return no(period ? '先刷客人手牌：一起来的连着刷，刷完按 Enter 登记' : closedText(periods, minute), '登记错了选中那一行按 F8 作废');
    if (!period) return no(closedText(periods, minute), '这一组先留着，到点再按 Enter');
    busy.current = 'register';
    late.current = [];
    setRegistering(true);
    /** 登上的：这一位与登记接口回的登记以后的预览（写还剩几餐） */
    const ok: { m: Member; after: MealEntryPreview | null }[] = [];
    const bad: { m: Member; why: string }[] = [];
    let stuck: Member | null = null;
    let unsent: Member | null = null;
    try {
      if (adding.current.size) {
        no(`还在查 ${[...adding.current.keys()].join('、')}，查完一起登记`);
        await Promise.all(adding.current.values());
      }
      const list = groupRef.current;
      for (const m of list) {
        const p = m.preview;
        if (!p.period || !p.kind) {
          bad.push({ m, why: `手牌 ${m.code}：现在不是供餐时间` });
          continue;
        }
        await focusOn(p.visitId);
        let key = '';
        const r = await live.current.op.submit((k) => {
          key = k;
          return {
            url: '/api/dining/meal-entries',
            // 预览时屏幕上的收费一起带上：提交时对不上（刚改了价、含餐数、换了餐段）服务端要求重新刷牌核对
            body: { clientKey: k, tagCode: m.code, visitId: p.visitId, expected: { period: p.period!.key, kind: p.kind, price: p.period!.price } },
            tagCodes: [m.code],
            summary: `登记进餐 ${p.period!.label}`,
            amount: null,
          };
        });
        if (r) {
          keys.current.set(`${p.visitId}:${p.period.key}`, key);
          ok.push({ m, after: typeof r === 'number' ? null : r });
          setGroup(groupRef.current.filter((x) => x.code !== m.code));
          continue;
        }
        await settled();
        const st = live.current.op.state;
        // 本机存不下待确认记录（页面自己的情况，不是服务端的码）：按提示原文认，这位不算被拒、留在组里
        if (st.phase === 'error' && st.message !== PENDING_STORE_FAILED) {
          bad.push({ m, why: rejectText(st.message, m.code) });
          live.current.op.clearError();
          setGroup(groupRef.current.filter((x) => x.code !== m.code));
          continue;
        }
        if (st.phase === 'error') {
          // 本机存不下待确认记录：这一位没发，后面的也不发，都留在这一组
          bad.push({ m, why: st.message });
          live.current.op.clearError();
          break;
        }
        if (live.current.allPending.some((x) => x.key === key) || st.phase === 'uncertain' || st.phase === 'not_found') {
          // 没收到结果（本机留着这一笔的待确认记录；右下可能已经在自动查回）：停下，这一位和后面的都留在这一组，先处理右下的「结果待确认」
          keys.current.set(`${p.visitId}:${p.period.key}`, key);
          stuck = m;
          break;
        }
        // 没有发出去（例如别处刚留下一笔待确认）：这一位和后面的都留在这一组，不当成断网
        unsent = m;
        break;
      }
    } finally {
      busy.current = null;
      setRegistering(false);
    }
    if (!groupRef.current.length) setGroupSeq((s) => s + 1);
    refresh();
    const label = MEAL_PERIOD_LABELS[period.key];
    const paid = groupPaid(ok.map((x) => x.m));
    const doneText = ok.map((x) => mealDoneText(x.m.code, x.m.preview, x.after));
    const marks = ok.map(({ m }) => ({ visitId: m.preview.visitId, period: m.preview.period!.key as string }));
    const go = marks[0] ?? null;
    lastGo.current = go;
    const missed = [...late.current.map((why) => ({ why })), ...bad];
    late.current = [];
    const lines = [...doneText.map((text) => ({ text, ok: true })), ...missed.map((b) => ({ text: b.why, ok: false }))];
    if (stuck) lines.push({ text: `${stuck.code} 结果待确认：网络断了，没收到结果，先在右下处理`, ok: false });
    if (unsent) lines.push({ text: `${unsent.code} 和后面的没有发出去，还在这一组，按 Enter 接着登记`, ok: false });
    const notOk = missed.length + (stuck ? 1 : 0) + (unsent ? 1 : 0);
    if (!ok.length && !notOk) return no('这一组空了，没有要登记的', '刷手牌再按 Enter');
    const title = !ok.length
      ? stuck && !missed.length
        ? `结果待确认：手牌 ${stuck.code} 登记进餐`
        : '这一组没有人登记上'
      : notOk
        ? `登上 ${ok.length} 位，${missed.length + (stuck ? 1 : 0)} 位没登上${unsent ? '，还有没发出去的' : ''}`
        : `${ok.length} 位登记了${label}`;
    say({
      title,
      body: ok.length ? `${paid ? `照价的 ${formatYuan(paid)} 已挂到各自手牌；` : '都含餐，不另收；'}请客人入座，在桌上的平板输一次手牌开台点菜` : undefined,
      // 登上的一位位写怎么收、含餐的还剩几餐（只登上一位也写，同旧版登记后的那一句）
      lines: lines.length ? lines : undefined,
      tone: notOk ? (ok.length ? 'warn' : 'error') : 'ok',
      go,
      marks,
    });
  };

  // 出现一笔没收到结果的：右下打开处理；处理完了（作废的不会回调）也写一句
  const lastWait = useRef<string | null>(null);
  const resolvedKey = useRef<string | null>(null);
  useEffect(() => {
    const key = waiting?.key ?? null;
    const prev = lastWait.current;
    lastWait.current = key;
    if (key && key !== prev) setPendHidden(false);
    else if (!key && prev) {
      refresh();
      const timer = window.setTimeout(() => {
        if (resolvedKey.current === prev) return;
        const left = groupRef.current.length;
        say({ title: '那一笔待确认处理完了：确认作废，没有登记上', body: left ? `那一位还在这一组（${left} 位），按 Enter 接着登记` : '要登记就再刷一次牌', tone: 'warn' });
      }, 800);
      return () => window.clearTimeout(timer);
    }
  }, [waiting?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 作废登记（F8，需求方 2 B：照柚子的作废明细） ──
  const voidFlow = async () => {
    if (kit.ask) return no('先完成右下这一步，或按 Esc 返回');
    const b = busyText();
    if (b) return no(b, '这一步做完再按 F8');
    if (blocked()) return;
    const e = sel;
    if (!e) return no('先用 ↑↓ 选中要作废的那一行');
    if (e.voided) return no(`手牌 ${e.tagCode} 的这一条已经作废了`);
    if (!canVoid) return no('你的岗位不能作废登记', '要前台「查看在店手牌与手牌账单」和「退菜：餐厅的菜」的权限，请找前台同事');
    const date = listQ.data?.date;
    if (!date) return;
    busy.current = 'void';
    setVoiding(true);
    let line: BillLine | null = null;
    let menu: DiningMenu | null = null;
    try {
      const v = await api.get<VisitDetail>(`/api/frontdesk/visits/${e.visitId}`);
      if (v.status !== 'open') return no(`手牌 ${e.tagCode} 已经${v.status === 'settled' ? '结账离店' : '撤销了'}，餐费去收银台退项`);
      line = findMealLine(v.lines, e, date, keys.current.get(`${e.visitId}:${e.period}`) ?? null);
      if (!line) return no(`对不上手牌 ${e.tagCode} 账单上的那一行餐费`, `请到收银台在这位客人的账单里作废「${MEAL_PERIOD_LABELS[e.period]}自助」那一行`);
      if (line.status === 'voided') {
        refresh();
        return no(`手牌 ${e.tagCode} 的这一条已经由${line.voidedByName ?? '别人'}作废了`);
      }
      menu = await readMenu();
    } catch (err) {
      return no('作废之前没取到这位客人的账单', errorMessage(err));
    } finally {
      busy.current = null;
      setVoiding(false);
    }
    const rules = menu?.rules;
    const selfMinutes = menu?.selfVoidMinutes ?? 15;
    const small = !!rules && isSmallDishVoid(rules, { source: line.source, amount: line.amount });
    const mine = line.postedById === session.staff.id && (Date.now() - Date.parse(line.postedAt)) / 60_000 <= selfMinutes;
    const direct = small || can('frontdesk.correct') || mine;
    const reason = await kit.askFor({
      title: `作废登记 · 手牌 ${e.tagCode} ${MEAL_PERIOD_LABELS[e.period]}${e.kind === 'paid' ? ` ${formatYuan(e.price)}` : '（含餐）'}`,
      prompt: `写一下原因（至少 2 个字），回车。${
        direct
          ? small
            ? '小额，直接作废'
            : ''
          : `不是你本人 ${selfMinutes} 分钟内登记的${rules && rules.voidFreeCents > 0 ? `，超过小额退菜上限 ${formatYuan(rules.voidFreeCents)}` : ''}：写完原因要值班经理及以上当场授权`
      }`,
      placeholder: '作废原因，例如：刷错了牌',
    });
    if (reason === null) return;
    if (reason.trim().length < 2) return toast({ tone: 'error', title: '作废原因至少写 2 个字' });
    // 键盘式读卡器在问原因时刷了一下：打进来的是牌号或芯片号，不能当原因作废
    if (looksLikeScan(reason)) return toast({ tone: 'error', title: '这像是刷到的卡号，不是作废原因', body: '没有作废。要作废再按 F8，用字写原因' });
    await doVoid({ e, line, reason: reason.trim() });
  };
  const doVoid = async (v: Voiding, grantId?: string) => {
    if (busy.current) return no(busyText() ?? '稍等');
    busy.current = 'void';
    setVoiding(true);
    const go = { visitId: v.e.visitId, period: v.e.period };
    try {
      await api.post(`/api/frontdesk/lines/${v.line.id}/void`, { reason: v.reason, ...(grantId ? { grantId } : {}) });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VOID_NEEDS_GRANT') {
        no(err.message);
        return setVoidAuth(v);
      }
      if (err instanceof ApiError && err.code === 'VISIT_CLOSED') return say({ title: `手牌 ${v.e.tagCode} 已经结账离店，餐费去收银台退项`, tone: 'warn' });
      refresh();
      // 别人刚作废了这一行：写服务端那句（谁作废的），不当成自己作废成功
      if (err instanceof ApiError && err.code === 'ALREADY_VOIDED')
        return say({ title: `手牌 ${v.e.tagCode} 的${MEAL_PERIOD_LABELS[v.e.period]}登记已经作废了，这次没再作废`, body: err.message, tone: 'warn', go });
      return say({
        title: isRejected(err) ? `手牌 ${v.e.tagCode} 的登记没作废` : `手牌 ${v.e.tagCode} 的作废结果不确定`,
        body: isRejected(err) ? errorMessage(err) : `${errorMessage(err)}；看列表里这一行划线了没有，没划线再按 F8`,
        tone: 'error',
        go,
      });
    } finally {
      busy.current = null;
      setVoiding(false);
    }
    refresh();
    lastGo.current = { visitId: v.e.visitId, period: v.e.period };
    say({
      title: `手牌 ${v.e.tagCode} 的${MEAL_PERIOD_LABELS[v.e.period]}登记作废了（${v.reason}）`,
      body: `${v.e.kind === 'paid' ? `手牌上不再收 ${formatYuan(v.e.price)}` : '含的那一餐还回去了'}；这以后在点单页点的餐厅菜不再按自助折 0。要重新登记就再刷一次牌${grantId ? '（当场授权）' : ''}`,
      tone: 'ok',
      go,
      marks: [go],
    });
  };

  const enter = async () => {
    if (kit.ask) return kit.enter();
    const raw = text.trim();
    if (raw && busy.current) return no(busyText() ?? '稍等', `「${raw}」先留在框里，这一步做完再按 Enter`);
    if (raw) {
      setText('');
      const code = toTagCode(raw);
      if (!code) return no(`没有找到「${raw}」`, '刷手牌或输牌号（例如 A8061、8061）');
      await add(code);
      return;
    }
    return register();
  };
  /** ↑↓ 选一行 */
  const moveSel = (d: number) => {
    if (!entries.length) return;
    const i = entries.findIndex((e) => e.id === selId);
    const next = entries[i < 0 ? 0 : (i + d + entries.length) % entries.length]!;
    setSelId(next.id);
  };
  /** Esc 一层层退：收起「结果待确认」→ 清掉输入框 → 去掉最后一位（就地问一句在前面由它自己退） */
  const back = () => {
    if (waiting && !pendHidden) return setPendHidden(true);
    if (text) return setText('');
    const g = groupRef.current;
    if (!g.length) return;
    const last = g[g.length - 1]!;
    setGroup(g.slice(0, -1));
    cardSwipe.forget(last.code);
    no(`去掉手牌 ${last.code}`, g.length > 1 ? `这一组还剩 ${g.length - 1} 位` : '这一组空了');
  };

  // 认刷卡（共用部件 deskCard.ts，需求方 2026-12-01）：键盘式读卡器光标在不在输入框里都认，本机设备服务报的读卡也收；
  // 读卡器打进框里的字恢复成滴卡前的，它的回车不跑页面原来的回车动作（不会把这一组登记掉）。滴卡 = 敲了这个牌号：加进这一组；
  // 同一组里再滴只提示「本次已刷」；问作废原因、正在登记、正在作废时不读，只提示一句
  // 读卡的结果另写在底部读卡器那一行（共用的 ReaderStatusLine，照旧版牌号框；连没连上也常显在那里），框里敲字时清掉
  const [readerMsg, setReaderMsg] = useState<CardMessage | null>(null);
  const onReader = (m: CardMessage) => {
    setReaderMsg(m);
    toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  };
  const cardSwipe = useDeskCardSwipe<{ text: string; askText: string }>({
    active: canUse && !!listQ.data && !voidAuth,
    paused: mealSwipePaused({ askTitle: kit.ask?.title ?? null, registering, voiding }),
    lookup: orderCardLookup(can),
    opKey: `group:${groupSeq}`,
    isDuplicate: (c) => groupRef.current.some((m) => m.code === c) || adding.current.has(c),
    check: mealCardProblem,
    snapshot: () => ({ text, askText: kit.text }),
    restore: (x) => {
      setText(x.text);
      if (kit.ask && kit.text !== x.askText) kit.onInput(x.askText);
    },
    // 读卡器那一行照 add 的结果写：加进这一组才写绿的「读到手牌」，被拦下的（已登记、不在店、锁牌外出、不在饭点、结果待确认…）写没加进，原因看提示
    onTag: async (hit) => {
      const checking: CardMessage = { tone: 'warn', text: `读到手牌 ${hit.code}，正在查` };
      setReaderMsg(checking);
      const ok = await add(hit.code);
      // 查的时候又滴了别的卡、或者框里敲了字，这一行已经换掉了，就不再写回这一张
      setReaderMsg((cur) => (cur !== checking ? cur : ok ? { tone: 'ok', text: `读到手牌 ${hit.code}` } : { tone: 'warn', text: `读到手牌 ${hit.code}，没加进这一组（原因看提示）` }));
      return ok;
    },
    onMessage: onReader,
  });

  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => void kit.onInputKey(e);

  // 全页按键（照 demo）：直接敲字就进输入框；Enter 加这张牌或登记整组；F8 作废、F9 叫下一组；↑↓ 选一行；Esc 一层层退
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask) return no('先完成右下这一步，或按 Esc 返回');
        if (e.key === 'F8') return void voidFlow();
        if (e.key === 'F9') return no(F9_TEXT, '满座时请客人稍等，有空桌了再刷手牌登记');
        return no(`${e.key} 在这一页没有用`, '看底下的快捷键：F8 作废登记、F9 叫下一组');
      }
      if (kit.onWindowKey(e)) return;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (!plain) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      if (e.key === 'Enter') {
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        back();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        moveSel(e.key === 'ArrowDown' ? 1 : -1);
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
    if (sel) document.querySelector(`[data-testid="mealgate-row-${sel.id}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // 侧栏的导航表里没有这一页（新版先放新地址），门店外壳不会替它按权限拦，这里自己拦：照旧版入口
  if (!canUse) return <Navigate to="/crm" replace />;
  const fresh = recent && Date.now() - recent.at < JUST_MS ? recent : null;
  const marked = (e: MealEntryRow) => !!fresh && fresh.marks.some((m) => m.visitId === e.visitId && m.period === e.period);
  const paidSum = groupPaid(group);
  const waitingCode = waiting ? (waiting.tagCodes[0] ?? null) : null;
  const placeholder = kit.ask
    ? (kit.ask.placeholder ?? '敲一句，回车')
    : !period
      ? `${closedText(periods, minute)}；可以选中一行按 F8 作废`
      : group.length
        ? '接着刷同来的手牌；刷完按 Enter 登记进餐'
        : '刷手牌（或输牌号）：一起来的连着刷，刷完按 Enter 登记';
  const acts = sel
    ? [
        { key: 'F8', name: '作废这次登记', on: canVoid && !sel.voided, why: sel.voided ? '已经作废了' : '要前台「查看在店手牌与手牌账单」和「退菜：餐厅的菜」权限' },
        { key: 'F9', name: '叫下一组', on: false, why: F9_TEXT },
      ]
    : [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="mealgate-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold">餐厅入口</h1>
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
        </span>
        <NavLink to={LEGACY_PATHS.mealgate} className="text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline" data-testid="mealgate-old">
          旧版餐厅入口
        </NavLink>
        <FrontlineLinks current="mealgate" />
      </header>
      <main className="flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：此刻的餐段、这一餐的统计、今天登记的列表 */}
        <section className="flex min-h-0 min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card" data-testid="mealgate-main">
          <div className="shrink-0 border-b border-line px-4 py-2.5" data-testid="mealgate-period">
            {listQ.data ? (
              period ? (
                <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <b className="text-[18px]">{MEAL_PERIOD_LABELS[period.key]}</b>
                  <span className="text-[12.5px] text-ink-2">
                    {mealPeriodRange(period)} · 没含餐的 {formatYuan(period.price)} / 位，含餐的折 0
                  </span>
                </p>
              ) : (
                <p className="text-[14px] font-bold text-clay" data-testid="mealgate-closed">
                  {closedText(periods, minute)}
                </p>
              )
            ) : (
              <p className="text-[13px] text-ink-3">正在取今天的餐段…</p>
            )}
            <div className="mt-1.5 flex flex-wrap gap-1.5 text-[12.5px]" data-testid="mealgate-stats">
              <span className="rounded-full bg-paper-3 px-2.5 py-0.5">
                {period ? '这一餐登记' : '今天登记'} <b className="num">{stats.count} 位</b>
              </span>
              <span className="rounded-full bg-pine-tint px-2.5 py-0.5 text-pine">
                含餐 <b className="num">{stats.included}</b>
              </span>
              <span className="rounded-full bg-paper-3 px-2.5 py-0.5">
                照价{' '}
                <b className="num">
                  {stats.paid} 位 <Money cents={stats.paidSum} />
                </b>
              </span>
              {listQ.data && (
                <span className="rounded-full bg-paper-3 px-2.5 py-0.5" data-testid="mealgate-today-total">
                  今天共 <b className="num">{total.all} 条</b>
                  {total.voided ? `（作废 ${total.voided}）` : ''}
                </span>
              )}
              <span className="rounded-full bg-paper-3 px-2.5 py-0.5 text-ink-3" data-testid="mealgate-free-tables">
                空桌 暂未开放
              </span>
              <span className="rounded-full bg-paper-3 px-2.5 py-0.5 text-ink-3" data-testid="mealgate-queue">
                排队 暂未开放
              </span>
            </div>
          </div>
          <p className="shrink-0 border-b border-line bg-paper-2 px-4 py-1.5 text-[12.5px] text-ink-2">
            含餐按票种数次数（12 / 24 小时档含几餐），用完了照价 · 同一位同一餐只登记一次 · 不在供餐时间、锁牌外出、已经结账离店的牌不能登记
          </p>
          <div className="min-h-0 flex-1 overflow-y-auto" data-testid="mealgate-list">
            <EntryTable
              rows={listQ.data ? entries : undefined}
              selId={sel?.id ?? null}
              marked={marked}
              onPick={(e) => {
                setSelId(e.id);
                inputRef.current?.focus();
              }}
              failed={listQ.isError && !listQ.data}
              onRetry={() => void listQ.refetch()}
            />
          </div>
        </section>

        {/* 右：刚刚、这一组、选中的这一行、这一页的规矩 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[400px] lg:shrink-0" data-testid="mealgate-side">
          <RecentBox recent={recent} onGo={() => goTo(recent?.go ?? null)} />
          <GroupBox group={group} waitingCode={waitingCode} />
          {sel && <DetailBox e={sel} acts={acts} voided={voidedLine} />}
          <RulesBox />
        </aside>
      </main>

      {/* 底部：左输入框 + 一排键，右「就地问一句」、「结果待确认」与登记进餐 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="mealgate-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <RecentStrip recent={fresh} onGo={() => goTo(recent?.go ?? null)} />
          <div className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="shrink-0 rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold whitespace-nowrap text-ink-2" data-testid="mealgate-input-label">
              {kit.ask ? '输入' : group.length ? `这一组 ${group.length} 位` : '手牌'}
            </span>
            <input
              ref={inputRef}
              autoFocus
              value={kit.ask ? kit.text : text}
              onChange={(e) => {
                if (kit.ask) return kit.onInput(e.target.value);
                setReaderMsg(null);
                setText(e.target.value.slice(0, 40));
              }}
              onKeyDown={onInputKey}
              placeholder={placeholder}
              aria-label={kit.ask ? kit.ask.title : '手牌号'}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="mealgate-input"
            />
          </div>
          <ReaderStatusLine message={readerMsg} className="mt-1.5 py-1" />
          <div className="mt-2 hidden flex-wrap items-center gap-1.5 md:flex" data-testid="mealgate-keys">
            {KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => {
                  inputRef.current?.focus();
                  window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }));
                }}
                className="tap relative flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
              >
                <Kbd>{'label' in k ? k.label : k.key}</Kbd> {k.name}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[400px]" data-testid="mealgate-ask">
          <AskPanel kit={kit} />
          {!kit.ask && waiting && !pendHidden && (
            <div className="max-h-[45vh] overflow-y-auto rounded-[14px] border border-yuzu bg-card px-3.5 py-3 shadow-lift" data-testid="mealgate-pending">
              <p className="text-[14px] font-bold">
                结果待确认 · {waiting.tagCodes.join('、')} {waiting.summary}
              </p>
              <p className="mb-2 text-[12.5px] text-ink-2">网络断了，没收到结果。原编号已存在本机；这一步处理完之前不能登记、作废，也不加人进这一组。按 Esc 先收起。</p>
              <PendingPanel
                op={op}
                onResolved={(r) => {
                  resolvedKey.current = waiting.key;
                  const visitId = typeof r === 'number' ? r : r.visitId;
                  const m = groupRef.current.find((x) => x.preview.visitId === visitId);
                  if (m) setGroup(groupRef.current.filter((x) => x !== m));
                  refresh();
                  const go = m?.preview.period ? { visitId, period: m.preview.period.key as string } : null;
                  lastGo.current = go;
                  say({
                    title: `那一笔核对过了：手牌 ${m?.code ?? waiting.tagCodes.join('、')} 已经登记上`,
                    body: groupRef.current.length ? `这一组还剩 ${groupRef.current.length} 位，按 Enter 接着登记` : '这一组都登记完了',
                    // 按原内容重新提交回的是登记以后的预览：写还剩几餐；查回只回来访编号，不写
                    lines: m ? [{ text: mealDoneText(m.code, m.preview, typeof r === 'number' ? null : r), ok: true }] : undefined,
                    tone: 'ok',
                    go,
                    marks: go ? [go] : [],
                  });
                }}
              />
              {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-2" />}
            </div>
          )}
          {!kit.ask && waiting && pendHidden && (
            <button
              type="button"
              onClick={() => setPendHidden(false)}
              className="tap relative mb-2 w-full rounded-[14px] border border-yuzu bg-yuzu-soft/40 px-3.5 py-2 text-left text-[13px] font-semibold"
              data-testid="mealgate-pending-reopen"
            >
              还有一笔结果待确认（{waiting.tagCodes.join('、')}），点这里处理
            </button>
          )}
          {!kit.ask && (!waiting || pendHidden) && (
            <div className="grid gap-2" data-testid="mealgate-submit-box">
              <p className="flex items-baseline justify-between gap-3 text-[13px] text-ink-2">
                <span>
                  这一组 <b className="num text-ink">{group.length}</b> 位 · 照价合计
                </span>
                <Money cents={paidSum} size="key" />
              </p>
              <button
                type="button"
                disabled={registering}
                onClick={() => {
                  inputRef.current?.focus();
                  void register();
                }}
                className={cn(
                  'tap relative flex h-12 items-center justify-center gap-2 rounded-[14px] text-[15px] font-bold',
                  group.length && period ? 'bg-pine text-paper' : 'border border-line bg-card text-ink-3',
                )}
                data-testid="mealgate-submit"
              >
                {registering ? '正在登记…' : '登记进餐'} <Kbd>Enter</Kbd>
              </button>
            </div>
          )}
        </div>
      </footer>

      <AuthorizeDialog<LineVoidGrantRequest>
        open={!!voidAuth}
        request={{ purpose: 'line_void', scope: { lineId: voidAuth?.line.id ?? 0, amount: voidAuth?.line.amount ?? 0, name: voidAuth?.line.name ?? '', reason: voidAuth?.reason ?? '' } }}
        lines={
          voidAuth
            ? [
                `作废登记 · 手牌 ${voidAuth.e.tagCode}「${voidAuth.line.name}」${formatYuan(voidAuth.line.amount)}${voidAuth.e.kind === 'included' ? '（含餐，折 0）' : ''}`,
                `${voidAuth.e.staffName} ${formatTime(voidAuth.e.at)} 登记 · 原因：${voidAuth.reason}`,
              ]
            : []
        }
        onClose={() => {
          setVoidAuth(null);
          no('没有授权，这一行没作废');
        }}
        onGranted={(g) => {
          const v = voidAuth;
          setVoidAuth(null);
          if (v) void doVoid(v, g.grantId);
        }}
      />
    </div>
  );
}
