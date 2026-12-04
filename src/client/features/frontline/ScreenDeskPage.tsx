/**
 * 前端线第三波第 5–6 组（docs/FRONTLINE.md 第 9 节）：大屏新版，照「收银员工作台」demo 的「大屏」整页重做，不弹窗。
 * 8.3.55 换到旧版三页的原地址、旧版删了（店主 2026-12-04 QM15，改 QM1「不合并」）：上钟播报 /crm/announcer、上钟轮播 /crm/tech-board、
 * 对客导览 /crm/guide 各是这一页的一块屏，选哪块屏看地址（frontlinePaths.ts 的 SCREEN_PATHS）；/crm/new/screens 跳到这台电脑上次看的那块，
 * 旧版大屏模式 /guide/screen 跳到 /crm/guide。电视、导览屏那头开这一页按 F10 全屏投屏。
 * 验收单 docs/FRONTLINE_SCREENS.md，要主线补的接口 docs/FRONTLINE_SCREENS_API.md。
 *
 * 三块屏合一页（↑↓ / Tab / Alt+1–3 换，地址跟着换，这台电脑记住看哪块）：上面三张屏卡片，下面「这块屏现在放的」，右栏刚刚、这块屏、操作记录；
 * 整页一个底部输入框、一排 F 键（照 demo），右下就地问一句；Esc 一层层退；F10 把下面那一块全屏投屏（这台电脑就是那块屏）。
 *   · 上钟播报：F2 由本机播报 / 接管 / 不再播报，F3 试音，F4 静音，F5 重播上一条，F6 播一条（暂未开放），F7 / F8 音量，输 0–100 调音量；
 *     播报记录后面写技师到没到（超过 5 分钟标红）；输技师号或 Enter 菜单里重叫「叫了还没到」的（需求方第 2 条 B，页面只列派了钟没到房的）。
 *   · 上钟轮播：照柚子的看板（左边排钟顺序、右边按项目或区域分列，需求方第 1 条 B），顶上一行大字最新叫号（带项目、手牌、已叫几分钟，
 *     超 5 分钟变红）；F5 暂停、F7 / F8 翻页、F9 细调（F2 换看法、F3 类型、F4 状态、F6 间隔、F9 重置；输类型、项目、区域、状态筛；
 *     有筛选时 Esc 先清筛选）。
 *   · 对客导览：楼层图、图例、按全店的秒数轮播；F5 换层、输 L2 / 2F / 二层，F7 停住，F8 改每层秒数（只有「门店设置」的，改全店那一份，
 *     需求方第 4 条 B），F9 待机照柚子只在没有底图时自动放待机视频（第 3 条 B）。
 * 这一页没有敲手牌号的地方（重叫输的是技师号），不接刷卡（验收单写明）；有选项的就地问里数字键先等一下（读卡器的头一个字不选项）。
 *
 * 接口都是旧版在用的：GET /api/clockroom（5 秒）、POST /api/clockroom/calls（带 sessionId 重叫）、
 * POST /api/clockroom/announcer（claim / release / heartbeat）、GET /api/tech-board（5 秒）、GET /api/guide（60 秒）、
 * PUT /api/admin/guide/rules（settings.manage）。8.3.44 主线补了大屏接口清单第 2、4–7 项：重叫已经到房的服务端也拒（CALL_NOT_WAITING）；
 * 播报记录每条带钟单现在的状态与到房时刻；/api/tech-board 带最新叫号（latestCall，只看轮播的岗位顶上那一行也有）与每张钟单第一次叫号的时刻（calledAt）。这几个写没有操作编号，柚子的「结果待确认」（frontdesk/pending.tsx）接不上：
 * 照后厨出品新版，断网、超时时马上重新取一次、写清现在是什么样（重叫查回到这一次叫号就不再叫）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { Maximize2 } from 'lucide-react';
import { TECH_FILTER_LABELS, type BoardSession, type BoardTechnician, type ClockroomBoard } from '@shared/clockroom';
import { MAX_CAROUSEL_SECONDS, MIN_CAROUSEL_SECONDS, type GuideData } from '@shared/guide';
import { spaceLabel } from '@shared/spaces';
import { spokenText } from '@shared/technician-admin';
import { TECH_BOARD_MODE_LABELS, TECH_BOARD_REFRESH_MS, TECH_BOARD_STATUSES, type TechBoardMode, type TechBoardView } from '@shared/tech-board';
import { api, errorMessage, isRejected, notSentAsRejection, UncertainError } from '../../lib/api';
import { useDesignSlot } from '../../lib/design';
import { useLivePoll } from '../../lib/livePoll';
import { useServerNow } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn, isTypingTarget } from '../../lib/utils';
import { Kbd } from '../../components/ui';
import { clockroomKey } from './roomQueries';
import { AskPanel, useAsk, type AskOpt } from './deskKit';
import { FrontlineLinks } from './FrontlineNav';
import { useFrontlineAltKeys } from './frontlineAltKeys';
import { SCREEN_PATHS, screenAt } from './frontlinePaths';
import { useScreenAnnouncer } from './screenDeskAnnouncer';
import { useScreenDigitPick } from './screenDeskKeys';
import {
  cycleValue,
  filtersOn,
  filterText,
  findFloor,
  findTech,
  firstCalledAt,
  loadInterval,
  loadMode,
  loadScreen,
  looksLikeCard,
  matchFilter,
  minutesSince,
  nextInterval,
  NO_FILTERS,
  onDutyText,
  parseSeconds,
  parseVolume,
  saveInterval,
  saveMode,
  saveScreen,
  SCREEN_IDS,
  SCREEN_META,
  shapeBoard,
  sortFloors,
  stepScreen,
  topCall,
  waitingSessions,
  type BoardFilters,
  type ScreenId,
} from './screenDeskModel';
import { HintCard, LogCard, RecentCard, ScreenCard, type Act, type Recent } from './screenDeskSide';
import { BoardStage, CallStage, GuideStage } from './screenDeskStages';

const SOON = '暂未开放';
/** 就地问一句最多画几项（deskKit 的 AskPanel 画前 9 项，数字键 1–9） */
const MENU_MAX = 9;
const boardKey = ['tech-board'] as const;
const guideKey = ['guide'] as const;
/** 播报要念得及时：比钟房的 10 秒刷得勤一点（同旧版上钟播报） */
const CALL_REFRESH_MS = 5_000;
const KEY_LABEL: Record<string, string> = { Escape: 'Esc' };
type Key = { key: string; name: string; soon?: boolean; off?: boolean };
type Hint = { text: string; err: boolean };

export function ScreenDeskPage() {
  const session = useSession();
  const can = useCan();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const kit = useAsk(inputRef);

  // 谁看得到哪块屏（照旧版三页的权限；技师类的要开了技师功能）
  const canCall = session.technicians && (can('technician.announce') || can('technician.dispatch'));
  const canRest = session.technicians && (can('technician.board') || can('technician.dispatch') || can('technician.announce'));
  const canGuide = can('guide.view');
  const canSettings = can('settings.manage');
  const visible = SCREEN_IDS.filter((s) => (s === 'call' ? canCall : s === 'rest' ? canRest : canGuide));
  // 选哪块屏看地址（8.3.55 起三块屏各占旧版一页的原地址）；/crm/new/screens 或者看不到这块屏的地址跳到看得到的那块（画到下面再跳）
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const atScreen = screenAt(pathname);
  // 页面里换屏（↑↓、页签、Alt+数字）先在本页换，接着按的键马上落到新屏上，再改地址：路由提交新地址是排队的，
  // 没提交以前以这里为准；地址一变（自己改的提交了，或者侧栏点了别的屏）就以地址为准
  const [picked, setPicked] = useState<{ from: string; s: ScreenId } | null>(null);
  const pending = picked?.from === pathname ? picked.s : null;
  const wanted: ScreenId = pending ?? atScreen ?? loadScreen();
  const screen: ScreenId = visible.includes(wanted) ? wanted : (visible[0] ?? 'call');
  // 这台电脑记住看的哪块（/crm/new/screens、侧栏「新版」里的「大屏」来的跳到这一块）
  useEffect(() => {
    if (atScreen === screen) saveScreen(screen);
  }, [atScreen, screen]);

  // ───────────── 数据 ─────────────

  const clockQ = useQuery({ queryKey: clockroomKey, queryFn: () => api.get<ClockroomBoard>('/api/clockroom'), enabled: canCall });
  useLivePoll(
    async (isLive) => {
      if (!canCall) return;
      try {
        const next = await api.get<ClockroomBoard>('/api/clockroom');
        if (isLive()) qc.setQueryData(clockroomKey, next);
      } catch {
        /* 取不到：下一轮再取，页面照旧显示上一次的 */
      }
    },
    [qc, canCall],
    { intervalMs: CALL_REFRESH_MS },
  );
  const boardQ = useQuery({ queryKey: boardKey, queryFn: () => api.get<TechBoardView>('/api/tech-board'), enabled: canRest });
  useLivePoll(
    async (isLive) => {
      if (canRest && isLive()) await qc.refetchQueries({ queryKey: boardKey, exact: true });
    },
    [qc, canRest],
    { intervalMs: TECH_BOARD_REFRESH_MS },
  );
  const guideQ = useQuery({ queryKey: guideKey, queryFn: () => api.get<GuideData>('/api/guide'), enabled: canGuide });
  // 导览一分钟取一次（同旧版导览；后台、断网不取）
  useLivePoll(
    async (isLive) => {
      if (canGuide && isLive()) await qc.refetchQueries({ queryKey: guideKey, exact: true });
    },
    [qc, canGuide],
    { intervalMs: 60_000 },
  );
  const idleVideo = useDesignSlot('guide.screen.video');

  const clock = canCall ? (clockQ.data ?? null) : null;
  const board = canRest ? (boardQ.data ?? null) : null;
  const guide = canGuide ? (guideQ.data ?? null) : null;
  const now = useServerNow(clock?.serverTime ?? board?.serverTime, 15_000);
  const setClock = useCallback((b: ClockroomBoard) => qc.setQueryData(clockroomKey, b), [qc]);
  const ann = useScreenAnnouncer(clock, setClock);
  const { claim, mine, pref, speech } = ann;
  const muted = mine && pref.muted;

  // ───────────── 页面状态 ─────────────

  const [text, setText] = useState('');
  const [hint, setHintState] = useState<Hint>({ text: '↑↓ 选一块屏，右边是它的详情和能做的事；Enter 看能做什么', err: false });
  const [recent, setRecent] = useState<Recent[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [full, setFull] = useState(false);
  /** 想不想全屏（Esc 按得比浏览器真进全屏还快时，进全屏那一下回来要立刻退掉，见下面 fullscreenchange） */
  const wantFull = useRef(false);
  // 轮播
  const [sub, setSub] = useState(false);
  const [filters, setFilters] = useState<BoardFilters>(NO_FILTERS);
  const [mode, setModeState] = useState<TechBoardMode>(loadMode);
  const [interval, setIntervalSec] = useState(loadInterval);
  const [paused, setPaused] = useState(false);
  const [page, setPage] = useState(0);
  const [perPage, setPerPage] = useState(3);
  /** 全屏投屏时一屏放几行（0 = 不全屏，不按行分页、这一块自己滚） */
  const [rowsPer, setRowsPer] = useState(0);
  // 导览
  const [gIndex, setGIndex] = useState(0);
  const [gStopped, setGStopped] = useState(false);

  const shape = useMemo(() => (board ? shapeBoard(board, filters, mode) : null), [board, filters, mode]);
  // 列（项目、区域）一屏放不下按列翻页；全屏投屏时行（技师）放不下也翻：先翻完这几行的列，再翻下几行
  const colPages = shape ? Math.max(1, Math.ceil(shape.columns.length / perPage)) : 1;
  const rowPages = shape && full && rowsPer > 0 ? Math.max(1, Math.ceil(shape.techs.length / rowsPer)) : 1;
  const pages = colPages * rowPages;
  const current = Math.min(page, pages - 1);
  const floors = useMemo(() => sortFloors(guide?.floors ?? []), [guide]);
  const gN = floors.length;
  const gAt = gN ? gIndex % gN : 0;
  const seconds = guide?.carouselSeconds ?? 15;
  const fOn = filtersOn(filters);

  // 轮播自动翻页（暂停、只有一页时不翻；每翻一页重新计时）；只在看这块屏时翻
  useEffect(() => {
    if (screen !== 'rest' || paused || pages <= 1) return;
    const t = window.setTimeout(() => setPage((p) => (Math.min(p, pages - 1) + 1) % pages), interval * 1000);
    return () => window.clearTimeout(t);
  }, [screen, current, paused, pages, interval]);
  // 导览自己按楼层轮播（同旧版大屏模式）
  useEffect(() => {
    if (screen !== 'guide' || gStopped || gN < 2) return;
    const t = window.setTimeout(() => setGIndex((i) => (i + 1) % gN), seconds * 1000);
    return () => window.clearTimeout(t);
  }, [screen, gAt, gStopped, gN, seconds]);

  // 全屏投屏：浏览器全屏（能用时）+ 页面上只留那一块；Esc 或浏览器退出全屏都回来。
  // 浏览器进全屏是异步的：F10 紧跟着 Esc（店员手快）时 Esc 那一下还没进去、退不了，等它进去了这里立刻退掉，不然页面以为退了、屏还全着；
  // 进全屏时浏览器把光标从输入框拿走了（输入框不在全屏那一块里），退出来放回去，接着敲字就进框
  useEffect(() => {
    const onChange = () => {
      if (document.fullscreenElement) {
        if (!wantFull.current) void document.exitFullscreen().catch(() => undefined);
        return;
      }
      wantFull.current = false;
      setFull(false);
      if (!document.querySelector('[role="dialog"]')) inputRef.current?.focus();
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const tell = (t: string, err = false) => setHintState({ text: t, err });
  // 全屏投屏时底部提示行看不见：提示换了在屏底下亮 5 秒（按了 F 键看得到结果）
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (!full) {
      setFlash(false);
      return;
    }
    setFlash(true);
    const t = window.setTimeout(() => setFlash(false), 5_000);
    return () => window.clearTimeout(t);
  }, [hint, full]);
  const say = (r: Omit<Recent, 'id' | 'at'>) => {
    setRecent((list) => [{ ...r, id: Date.now() + Math.random(), at: Date.now() }, ...list].slice(0, 6));
    tell(r.title, r.tone === 'err');
  };
  const blocked = () => {
    if (busyRef.current) {
      tell('上一笔正在提交，等它回来再按', true);
      return true;
    }
    return false;
  };
  const begin = () => {
    busyRef.current = true;
    setBusy(true);
  };
  const end = () => {
    busyRef.current = false;
    setBusy(false);
  };
  const reason = (e: unknown) => (e instanceof UncertainError ? (e.reason === 'server' ? '服务器出了点问题' : e.message) : errorMessage(e));

  const setScreen = (s: ScreenId) => {
    if (kit.ask) kit.done(null);
    // 地址跟着换（不添一条浏览记录）；几个地址挂在同一个页面下面，页面不重新画，播报终端、全屏投屏照旧
    if (s !== screen) {
      setPicked({ from: pathname, s });
      void navigate(SCREEN_PATHS[s], { replace: true });
    }
    setSub(false);
    setText('');
    const m = SCREEN_META[s];
    tell(`选中 ${m.name}（${m.where}）：右边是它的详情；F 键直接做，Enter 看能做什么`);
  };
  const turnScreen = (delta: number) => {
    if (visible.length < 2) return tell(`你的岗位只看得到「${SCREEN_META[screen].name}」这一块屏`);
    setScreen(stepScreen(visible, screen, delta));
  };
  const enterFull = () => {
    if (kit.ask) return tell('先完成右下这一步，或按 Esc 返回', true);
    setFull(true);
    wantFull.current = true;
    void stageRef.current?.requestFullscreen?.().catch(() => undefined);
    tell(`${SCREEN_META[screen].name}全屏投屏了：这台电脑就是那块屏；Esc 退出`);
  };
  const exitFull = () => {
    setFull(false);
    wantFull.current = false;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    tell('退出全屏了');
  };

  // ───────────── 上钟播报 ─────────────

  const whoSpeaks = () => (mine ? (pref.muted ? '本机静音中，不出声' : '本机会念一遍') : claim ? `${claim.label || '另一台终端'}念` : '现在没有终端在念，不会出声（F2 由本机播报）');
  const localOk = (what: string) => {
    if (!claim) return (tell('现在没有终端在念，先按 F2 由本机播报', true), false);
    if (!mine) return (tell(`现在是「${claim.label || '另一台终端'}」在念，本机不出声；要在这里${what}先按 F2 由本机接管`, true), false);
    if (pref.muted) return (tell(`现在静音，先按 F4 取消静音再${what}`, true), false);
    return true;
  };
  /** 断网、超时以后马上重新取一次排位：done = 查回来已经是想要的样子（「刚刚」标绿、写「断网后查回」）；查不到、取不回来的照旧标黄「不确定」 */
  const recheckClock = async (look: (b: ClockroomBoard) => boolean) => {
    try {
      const b = await api.get<ClockroomBoard>('/api/clockroom');
      setClock(b);
      return look(b) ? 'done' : 'not-yet';
    } catch {
      return 'unknown';
    }
  };
  const RECHECK_UNKNOWN = '现在什么样也没取到，页面每 5 秒自己刷新一次，看上面的';

  const hostToggle = async () => {
    if (!canCall || !clock) return tell('播报还没取到，稍等一下', true);
    if (blocked()) return;
    if (!mine && !speech.supported) return tell('这个浏览器不能朗读：换一台能朗读的终端（门店电脑的浏览器）来播报', true);
    const action = mine ? 'release' : 'claim';
    const from = claim && !mine ? claim.label || '另一台终端' : null;
    const what = action === 'release' ? '本机不再播报' : from ? '由本机接管播报' : '由本机播报';
    begin();
    try {
      setClock(await ann.send(action));
      if (action === 'claim') {
        if (!pref.muted) speech.speak('本机开始播报叫号', pref.volume / 100);
        say({
          tone: 'ok',
          title: from ? `由本机接管播报（原来是 ${from}）` : '由本机播报叫号了',
          sub: pref.muted ? '现在是静音，取消静音（F4）以后才出声' : '派钟、重叫时本机念一遍；别的终端写明本机在念、不出声',
        });
      } else say({ tone: 'ok', title: '本机不再播报了', sub: '现在没有终端在念，派钟不会出声，直到有一台终端按 F2「由本机播报」' });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) say({ tone: 'err', title: `${what}没成`, sub: e.message });
      else {
        const state = await recheckClock((b) => (b.announcer?.clientId === ann.clientId) === (action === 'claim'));
        if (state === 'done') say({ tone: 'ok', title: `${action === 'claim' ? '已由本机播报' : '本机已经不念了'}（断网后查回）`, sub: `${reason(e)}；刚重新取了一次，已经是这样了，不用再按 F2` });
        else
          say({
            tone: 'wait',
            title: `${what}：成没成不确定`,
            sub: `${reason(e)}；${state === 'unknown' ? RECHECK_UNKNOWN : action === 'claim' ? '刚重新取了一次，还没换到本机，要换再按 F2' : '刚重新取了一次，还是本机在念，要放下再按 F2'}`,
          });
      }
    } finally {
      end();
    }
  };
  const testVoice = () => {
    if (!localOk('试音')) return;
    speech.prime();
    speech.speak('上钟播报试音', pref.volume / 100);
    say({ tone: 'ok', title: `试音：「上钟播报试音」，音量 ${pref.volume}`, sub: speech.hasVoice ? '听不到就调大音箱，或看浏览器有没有静音' : '没找到中文的朗读声音，可能念不出来' });
  };
  const toggleMute = () => {
    if (!mine) return tell(`静音只管本机；现在${claim ? `是「${claim.label || '另一台终端'}」在念` : '没有终端在念'}，本机本来就不出声`, true);
    if (pref.muted) {
      const n = ann.missed;
      ann.setPref({ ...pref, muted: false });
      ann.setMissed(0);
      speech.prime();
      return say({ tone: 'ok', title: '取消静音了', sub: `静音期间有 ${n} 次叫号没有念，不补念（看播报记录）` });
    }
    ann.setPref({ ...pref, muted: true });
    ann.setMissed(0);
    speech.stop();
    say({ tone: 'ok', title: '静音了：派钟照常，但不念', sub: '静音期间漏了几条记着数；F4 取消静音。只管本机' });
  };
  const replay = () => {
    const last = clock?.calls.at(-1);
    if (!last) return tell('最近 10 分钟没有叫号，没有上一条', true);
    if (!localOk('重播')) return;
    speech.speak(spokenText(last.text), pref.volume / 100);
    say({ tone: 'ok', title: `重播：${last.text}` });
  };
  const setVolume = (v: number, note?: string) => {
    const tail = note ? `；${note}` : '';
    if (!mine) return tell(`音量只管本机；现在${claim ? `是「${claim.label || '另一台终端'}」在念` : '没有终端在念'}${tail}`, true);
    if (pref.muted) return tell(`现在静音，先按 F4 取消静音再调音量${tail}`, true);
    const next = Math.max(0, Math.min(100, Math.round(v)));
    if (next === pref.volume) return tell(`音量已经是 ${next}${next === 100 ? '，最大了' : next === 0 ? '，最小了' : ''}${tail}`, true);
    const old = pref.volume;
    ann.setPref({ ...pref, volume: next });
    say({ tone: 'ok', title: `上钟播报音量 ${old} → ${next}`, sub: (next === 0 ? '听不到了；要完全不念用 F4 静音。只记在本机' : '只记在本机') + tail });
  };
  const sayOne = () => tell(`播一条（念自己写的一句话、记下是谁播的）${SOON}：现在能重叫叫了没到的技师（输技师号，或 Enter 菜单里选）`, true);

  /** 重叫：只列派了钟还没到房的（需求方第 2 条 B）；服务端照旧谁都能叫，页面先拦 */
  const recall = async (s: BoardSession) => {
    if (!canCall || !clock) return;
    if (blocked()) return;
    const label = `${s.techNo} 号 ${s.techName}`;
    const where = s.space ? spaceLabel(s.space.code, s.space.displayName) : '没选房间';
    const before = clock.calls.reduce((m, c) => Math.max(m, c.id), 0);
    const waited = minutesSince(firstCalledAt(clock, s), now);
    begin();
    try {
      const b = await api.post<ClockroomBoard>('/api/clockroom/calls', { technicianId: s.technicianId, sessionId: s.id });
      setClock(b);
      const c = [...b.calls].reverse().find((x) => x.sessionId === s.id && x.id > before);
      say({ tone: 'ok', title: `已重叫：${c?.text ?? label}`, sub: `手牌 ${s.tagCode} · ${s.itemName} · ${where} · 已叫 ${waited} 分钟还没到；${whoSpeaks()}` });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) say({ tone: 'err', title: `${label} 没叫成`, sub: e.message });
      else {
        const state = await recheckClock((b) => b.calls.some((x) => x.id > before && x.sessionId === s.id));
        if (state === 'done') say({ tone: 'ok', title: `已重叫 ${label}（断网后查回）`, sub: `${reason(e)}；刚重新取了一次，这一次已经叫上了（不用再叫）；${whoSpeaks()}` });
        else
          say({
            tone: 'wait',
            title: `重叫 ${label}：叫没叫上不确定`,
            sub: `${reason(e)}；${state === 'unknown' ? RECHECK_UNKNOWN : '刚重新取了一次，没查到这一次叫号；要叫再输一次技师号'}`,
          });
      }
    } finally {
      end();
    }
  };
  const recallTech = (t: BoardTechnician) => {
    const s = t.busy?.status === 'waiting' ? (clock?.sessions.find((x) => x.id === t.busy!.sessionId) ?? null) : null;
    if (!s) return tell(`${t.techNo} 号 ${t.name} 现在没有叫了没到的钟；派钟在房态、钟房做，这里只能重叫派了钟还没到房的`, true);
    void recall(s);
  };

  // ───────────── 轮播（休息区电视） ─────────────

  const boardFoot = () =>
    `${onDutyText(board?.techs.length ?? 0, shape?.techs.length ?? 0, fOn)} · 第 ${current + 1} / ${pages} 页 · ${pages < 2 ? '一屏放得下' : paused ? '翻页已暂停' : `每 ${interval} 秒自动翻页`} · ${TECH_BOARD_MODE_LABELS[mode]}${fOn ? ` · 只看 ${filterText(filters)}` : ''} · 叫号 5 分钟没到房标红`;
  const applyFilters = (next: BoardFilters, title: string) => {
    setFilters(next);
    setPage(0);
    say({ tone: 'ok', title, sub: filtersOn(next) ? `只看 ${filterText(next)}（再输一个叠加；F9 重置）` : '看全部在岗技师（休假、未上牌的不列）' });
  };
  const restPause = () => {
    const was = paused;
    setPaused(!was);
    say({ tone: 'ok', title: was ? `轮播继续自动翻页，每 ${interval} 秒一页` : `轮播停在第 ${current + 1} 页`, sub: was ? undefined : 'F7 / F8 手动翻；F5 继续' });
  };
  const flip = (d: number) => {
    if (pages < 2) return tell('只有 1 页，不用翻', true);
    const p = (current + d + pages) % pages;
    setPage(p);
    say({ tone: 'ok', title: `轮播翻到第 ${p + 1} / ${pages} 页`, sub: paused ? undefined : `${interval} 秒后接着自动翻` });
  };
  const restSub = () => {
    setSub(true);
    tell('细调轮播：F2 换看法、F3 筛类型、F4 筛状态、F6 翻页间隔、F9 重置；输项目、区域、类型、状态筛；有筛选时 Esc 先清筛选，再按一次回到三块屏');
  };
  const restMode = () => {
    const m: TechBoardMode = mode === 'area' ? 'item' : 'area';
    setModeState(m);
    saveMode(m);
    setPage(0);
    say({ tone: 'ok', title: `轮播${m === 'area' ? '按区域分列' : '按项目分列'}`, sub: '左边排钟顺序不变；这台电脑记住' });
  };
  const restKind = () => {
    if (!board?.kinds.length) return tell('技师还没有分类型（技师管理里设），不用按类型筛', true);
    const kind = cycleValue(board.kinds, filters.kind);
    applyFilters({ ...filters, kind }, kind ? `轮播只看「${kind}」` : '轮播的类型筛选去掉了');
  };
  const restStatus = () => {
    const status = cycleValue(TECH_BOARD_STATUSES, filters.status);
    applyFilters({ ...filters, status }, status ? `轮播只看「${TECH_FILTER_LABELS[status]}」的` : '轮播的状态筛选去掉了');
  };
  const restInterval = () => {
    const n = nextInterval(interval);
    setIntervalSec(n);
    saveInterval(n);
    say({ tone: 'ok', title: `轮播翻页间隔 ${interval} → ${n} 秒`, sub: '可选 5、8、10、15 秒；这台电脑记住' });
  };
  const restReset = () => {
    if (!fOn) return tell('现在没有筛选，看的就是全部在岗技师', true);
    applyFilters(NO_FILTERS, `筛选重置了：轮播看全部在岗技师（${board?.techs.length ?? 0} 位）`);
  };

  // ───────────── 导览 ─────────────

  const goFloor = (i: number) => {
    if (!gN) return tell(idleVideo ? '还没有在用的底图，导览屏在放待机视频' : '还没有在用的底图，导览屏写「对客导览」', true);
    const f = floors[i]!;
    if (i === gAt) return tell(`导览屏现在就在 ${f.code}${f.title ? ` ${f.title}` : ''}`, true);
    setGIndex(i);
    say({ tone: 'ok', title: `导览换到 ${f.code}${f.title ? ` ${f.title}` : ''}`, sub: gStopped ? '轮播停住了，会一直停在这一层；F7 继续' : `${seconds} 秒后接着自动轮播` });
  };
  const guideAuto = () => {
    if (gN < 2) return tell(gN ? '只有一层，不用轮播' : '还没有在用的底图', true);
    const was = gStopped;
    setGStopped(!was);
    const f = floors[gAt]!;
    say({ tone: 'ok', title: was ? `导览继续轮播：每层 ${seconds} 秒` : `导览停在 ${f.code}，不再自动换`, sub: was ? undefined : 'F7 继续轮播；F5 换层' });
  };
  const guideStandby = () => tell('照柚子（需求方第 3 条 B）：导览屏只在没有在用的底图时自动放待机视频；要临时撤下导览，店主到后台「空间台账 → 底图」停用', true);
  /** 每层停几秒：只有「门店设置」的能改、改全店那一份（需求方第 4 条 B，PUT /api/admin/guide/rules） */
  const guideSeconds = async () => {
    if (!canSettings) return tell(`每层停几秒是全店的「对客导览」设置，要「门店设置」权限（默认只有店主）；现在每层 ${seconds} 秒`, true);
    if (blocked()) return;
    // 就地问一句在页面右下，全屏投屏时看不见：先退出全屏再问（全屏和问句不会同时开着，Esc 的顺序也就一层一层对得上）
    if (full) exitFull();
    let n: number | null = null;
    for (;;) {
      const v = await kit.askFor({
        title: `导览每层停几秒 · 全店设置`,
        prompt: `现在每层 ${seconds} 秒；输 ${MIN_CAROUSEL_SECONDS}–${MAX_CAROUSEL_SECONDS} 的新秒数回车（改的是后台「对客导览」那一份）`,
        placeholder: '新秒数',
      });
      if (v === null) return tell('没改');
      n = parseSeconds(v, MIN_CAROUSEL_SECONDS, MAX_CAROUSEL_SECONDS);
      if (n !== null) break;
      tell(looksLikeCard(v) ? '这像是刷到的卡号，不是秒数；输 5 到 300 之间的整数' : `输 ${MIN_CAROUSEL_SECONDS} 到 ${MAX_CAROUSEL_SECONDS} 之间的整数秒`, true);
    }
    if (n === seconds) return tell(`已经是每层 ${n} 秒，没改`);
    if (blocked()) return;
    const old = seconds;
    begin();
    try {
      await api.put('/api/admin/guide/rules', { carouselSeconds: n });
      await qc.invalidateQueries({ queryKey: guideKey });
      say({ tone: 'ok', title: `导览每层停 ${old} → ${n} 秒`, sub: `改的是全店的对客导览设置（后台同一处）；导览屏下次换层起按新的秒数${gStopped ? '；现在轮播停住了，F7 继续' : ''}` });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) say({ tone: 'err', title: '每层秒数没改成', sub: e.message });
      else {
        let g: GuideData | null = null;
        try {
          g = await api.get<GuideData>('/api/guide');
          qc.setQueryData(guideKey, g);
        } catch {
          /* 取不回来：照旧不确定 */
        }
        if (g?.carouselSeconds === n) say({ tone: 'ok', title: `导览每层停 ${old} → ${n} 秒（断网后查回）`, sub: `${reason(e)}；刚重新取了一次，已经是每层 ${n} 秒了，不用再改` });
        else
          say({
            tone: 'wait',
            title: `每层 ${n} 秒：改没改上不确定`,
            sub: `${reason(e)}；${g ? `刚重新取了一次，还是每层 ${g.carouselSeconds} 秒，要改再按 F8` : '现在什么样也没取到，过一会儿看右边「轮播」那一行'}`,
          });
      }
    } finally {
      end();
    }
  };

  // ───────────── 每块屏的键（照 demo） ─────────────

  const actsOf = (s: ScreenId): Act[] => {
    if (s === 'call') {
      const host = mine ? '本机不再播报' : claim ? '由本机接管播报' : '由本机播报';
      const notMine = !mine && '本机没在念';
      return [
        { key: 'F2', name: host, run: () => void hostToggle(), off: !mine && !speech.supported && '浏览器不能朗读' },
        { key: 'F3', name: '试音', run: testVoice, off: notMine },
        { key: 'F4', name: muted ? '取消静音' : '静音', run: toggleMute, off: notMine },
        { key: 'F5', name: '重播上一条', run: replay, off: notMine },
        { key: 'F6', name: '播一条', run: sayOne, soon: true },
        { key: 'F7', name: '音量 −10', run: () => setVolume(pref.volume - 10), off: notMine },
        { key: 'F8', name: '音量 +10', run: () => setVolume(pref.volume + 10), off: notMine },
        { key: 'F10', name: '全屏投屏', run: enterFull },
      ];
    }
    if (s === 'rest' && sub)
      return [
        { key: 'F2', name: mode === 'area' ? '按项目分列' : '按区域分列', run: restMode },
        { key: 'F3', name: '筛类型', run: restKind },
        { key: 'F4', name: '筛状态', run: restStatus },
        { key: 'F5', name: paused ? '继续翻页' : '暂停翻页', run: restPause },
        { key: 'F6', name: '翻页间隔', run: restInterval },
        { key: 'F7', name: '上一页', run: () => flip(-1) },
        { key: 'F8', name: '下一页', run: () => flip(1) },
        { key: 'F9', name: '重置筛选', run: restReset, off: !fOn && '没有筛选' },
        { key: 'F10', name: '全屏投屏', run: enterFull },
      ];
    if (s === 'rest')
      return [
        { key: 'F5', name: paused ? '继续翻页' : '暂停翻页', run: restPause },
        { key: 'F7', name: '上一页', run: () => flip(-1) },
        { key: 'F8', name: '下一页', run: () => flip(1) },
        { key: 'F9', name: '细调（筛选、换看法）', run: restSub },
        { key: 'F10', name: '全屏投屏', run: enterFull },
      ];
    return [
      { key: 'F5', name: '换楼层', run: () => goFloor(gN ? (gAt + 1) % gN : 0) },
      { key: 'F7', name: gStopped ? '继续轮播' : '停住不轮播', run: guideAuto },
      { key: 'F8', name: '改每层秒数', run: () => void guideSeconds(), off: !canSettings && '要「门店设置」权限' },
      { key: 'F9', name: '待机（柚子：只自动放）', run: guideStandby },
      { key: 'F10', name: '全屏投屏', run: enterFull },
    ];
  };
  const fkey = (k: string) => {
    const hit = actsOf(screen).find((a) => a.key === k);
    if (hit) return hit.run();
    if (screen === 'rest' && !sub && ['F2', 'F3', 'F4', 'F6'].includes(k)) return tell('换看法、筛选、翻页间隔在细调里：按 F9', true);
    tell(`${k} 在这块屏上没有用；看底下的快捷键`, true);
  };

  // ───────────── 就地问一句：Enter 菜单 ─────────────

  /**
   * Enter 菜单（照 demo）：先是这块屏能做的事（F 键，数字每次都一样），播报屏后面接「重叫 xx 号」（叫得最早的在前）；
   * 就地问一句最多画 9 项，重叫只占剩下的位置，放不下的在问句里写「还有 n 位，输技师号重叫」，能做的事一项不截。
   * 数字键选项先等一下（读卡器的头一个字不能把选项按下去），见 screenDeskKeys.ts
   */
  const menu = async () => {
    const shown: AskOpt[] = [];
    for (const a of actsOf(screen)) if (!a.off) shown.push({ label: a.name + (a.soon ? `（${SOON}）` : ''), sub: a.key, value: a.key });
    const waiting = screen === 'call' && clock ? waitingSessions(clock) : [];
    const room = Math.max(0, MENU_MAX - shown.length);
    for (const s of waiting.slice(0, room))
      shown.push({
        label: `重叫 ${s.techNo} 号 ${s.techName}`,
        sub: `叫了 ${minutesSince(firstCalledAt(clock!, s), now)} 分钟 · ${s.space ? s.space.code : '没选房间'} · 手牌 ${s.tagCode}`,
        value: `recall:${s.id}`,
      });
    const more = waiting.length - Math.min(room, waiting.length);
    const prompt =
      screen !== 'call'
        ? '选一项'
        : !waiting.length
          ? '现在没有叫了还没到的；能做的事在下面'
          : more > 0
            ? `叫了还没到的接在后面，可以就地重叫；还有 ${more} 位放不下，输技师号重叫（${waiting
                .slice(room)
                .map((s) => s.techNo)
                .join('、')}）`
            : '叫了还没到的接在后面，可以就地重叫';
    const picked = await kit.askFor({ title: `${SCREEN_META[screen].name} · 要做什么`, prompt, options: shown });
    if (picked === null) return tell('退回了');
    if (!shown.some((o) => o.value === picked))
      return tell(looksLikeCard(picked) ? '这一页不认刷卡，菜单里什么也没选；要做什么再按 Enter，用数字键选' : `菜单里没有「${picked}」这一项：再按 Enter，用数字键选`, true);
    if (picked.startsWith('recall:')) {
      const s = clock?.sessions.find((x) => `recall:${x.id}` === picked && x.status === 'waiting');
      if (!s) return tell('这一位已经到房了（或钟已结束），不用重叫', true);
      return void recall(s);
    }
    fkey(picked);
  };

  // ───────────── 输入框 ─────────────

  const notFound = (raw: string, what: string) => (looksLikeCard(raw) ? tell('这一页不认刷卡：没有敲手牌号的地方；重叫输技师号（例如 D03）', true) : tell(`没有对得上「${raw}」的${what}`, true));
  const take = (raw: string) => {
    if (screen === 'call') {
      if (!clock) return tell('播报还没取到，稍等一下', true);
      // 0–100 的纯数字先当音量（照 demo）：技师号也可以是纯数字（8、60），要重叫这样的输「60号」或「#60」
      const v = parseVolume(raw);
      if (v !== null) return setVolume(v, findTech(clock.technicians, `${v}号`) ? `要重叫 ${v} 号技师输「${v}号」` : undefined);
      const t = findTech(clock.technicians, raw);
      if (t) return recallTech(t);
      return notFound(raw, '技师号或音量：输技师号（D03，纯数字的输「60号」）重叫没到的，输 0–100 调音量');
    }
    if (screen === 'rest') {
      if (!board) return tell('轮播还没取到，稍等一下', true);
      const m = matchFilter(board, raw);
      if (m === 'reset') return restReset();
      if (!m) return notFound(raw, '类型、项目、区域或状态（足疗、项目名、区域名、空闲、上钟、待上钟、暂离、停牌）');
      setSub(true);
      return applyFilters({ ...filters, ...m }, `轮播只看 ${filterText({ ...filters, ...m })}`);
    }
    if (!guide) return tell('导览还没取到，稍等一下', true);
    const i = findFloor(floors, raw);
    if (i < 0) return notFound(raw, `楼层：输 L2、2F、二层${gN ? `（现在有 ${floors.map((f) => f.code).join('、')}）` : '；还没有在用的底图'}`);
    goFloor(i);
  };
  const enter = () => {
    if (kit.ask) return kit.enter();
    const t = text.trim();
    if (t) {
      setText('');
      return take(t);
    }
    if (screen === 'rest' && sub) return flip(1);
    void menu();
  };
  const esc = () => {
    if (full) return exitFull();
    if (text) return setText('');
    if (screen === 'rest' && fOn) return applyFilters(NO_FILTERS, '筛选清掉了：轮播看全部在岗技师');
    if (sub) {
      setSub(false);
      return tell('回到三块屏');
    }
    tell('已经在最外层：↑↓ 换屏，Enter 看能做什么');
  };

  // 数字键选项先等一下（screenDeskKeys.ts）
  const pick = useScreenDigitPick(kit, inputRef);

  // ⌥1–⌥3 换屏（排在全局快捷键前面，不跳页）
  useFrontlineAltKeys((k) => {
    const i = Number(k) - 1;
    if (!(i >= 0 && i < visible.length)) return false;
    if (kit.ask) tell('先完成右下这一步，或按 Esc 返回', true);
    else setScreen(visible[i]!);
    return true;
  });

  // 全页按键（照 demo）：直接敲字进输入框；Enter 看能做什么；↑↓ / Tab 换屏；F 键；Esc 一层层退
  useEffect(() => {
    const busyAsk = () => tell('先完成右下这一步，或按 Esc 返回', true);
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const k = e.key;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (/^F([1-9]|1[0-2])$/.test(k)) {
        e.preventDefault();
        return kit.ask ? busyAsk() : fkey(k);
      }
      if (pick.onWindowKey(e, plain)) return;
      if (plain && k === 'Tab') {
        e.preventDefault();
        return kit.ask ? busyAsk() : turnScreen(e.shiftKey ? -1 : 1);
      }
      if (kit.onWindowKey(e) || !plain) return;
      const inInput = e.target === inputRef.current;
      if (!inInput && isTypingTarget(e.target)) return;
      // 全屏投屏时只认 Esc（退出）和 F 键
      const act: (() => void) | null =
        k === 'Escape'
          ? esc
          : full
            ? null
            : k === 'Enter'
              ? enter
              : (k === 'ArrowDown' || k === 'ArrowUp') && !text
                ? () => turnScreen(k === 'ArrowDown' ? 1 : -1)
                : inInput
                  ? null
                  : k.length === 1
                    ? () => {
                        inputRef.current?.focus();
                        setText((x) => (x + k).slice(0, 40));
                      }
                    : k === 'Backspace'
                      ? () => setText((x) => x.slice(0, -1))
                      : null;
      if (!act) return;
      e.preventDefault();
      act();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 门店外壳按侧栏的入口（上钟播报、上钟轮播、导览）拦权限；/crm/new/screens 不在导航表里、技师功能关着时入口也照旧放行，这里自己拦：
  // 三块屏一块都看不到的回 /crm；地址不是看得到的那块屏的，跳到选中的那块（查询参数不带：这一页不认）
  if (!visible.length) return <Navigate to="/crm" replace />;
  if (!pending && atScreen !== screen) return <Navigate to={SCREEN_PATHS[screen]} replace />;

  // ───────────── 画 ─────────────

  const meta = SCREEN_META[screen];
  const acts = actsOf(screen);
  const waits = clock ? waitingSessions(clock) : [];
  const keyList: Key[] = [
    { key: '↑↓', name: '换屏' },
    { key: 'Enter', name: screen === 'rest' && sub ? '下一页' : '能做什么' },
    ...acts.map((a) => ({ key: a.key, name: a.name, soon: a.soon, off: !!a.off })),
    { key: 'Escape', name: full ? '退出全屏' : text ? '清空' : screen === 'rest' && fOn ? '清筛选' : sub ? '回到三块屏' : '退一步' },
  ];
  const pressKey = (k: string) => {
    inputRef.current?.focus();
    if (k === '↑↓') return turnScreen(1);
    if (k === 'Enter') return enter();
    if (k === 'Escape') return esc();
    if (kit.ask) return tell('先完成右下这一步，或按 Esc 返回', true);
    fkey(k);
  };

  const tabChips = (s: ScreenId): { text: string; tone: 'ok' | 'warn' | 'bad' | 'plain' }[] => {
    if (s === 'call') {
      if (!clock) return [{ text: '正在取…', tone: 'plain' }];
      return [
        mine
          ? pref.muted
            ? { text: `静音 · 漏 ${ann.missed}`, tone: 'bad' }
            : { text: `本机播报 · ${pref.volume}`, tone: 'ok' }
          : claim
            ? { text: `${claim.label || '另一台'} 在念`, tone: ann.stale ? 'bad' : 'warn' }
            : { text: '没有终端在念', tone: 'bad' },
        ...(waits.length ? [{ text: `叫了没到 ${waits.length}`, tone: 'warn' as const }] : []),
      ];
    }
    if (s === 'rest') {
      if (!board) return [{ text: '正在取…', tone: 'plain' }];
      return [
        { text: onDutyText(board.techs.length, shape?.techs.length ?? 0, fOn), tone: 'plain' },
        { text: `第 ${current + 1} / ${pages} 页${paused ? ' · 暂停' : ''}`, tone: 'plain' },
        ...(fOn ? [{ text: '筛选中', tone: 'warn' as const }] : []),
      ];
    }
    if (!guide) return [{ text: '正在取…', tone: 'plain' }];
    return gN ? [{ text: `${floors[gAt]!.code}${gStopped ? ' · 停住' : ' · 轮播'}`, tone: 'ok' }] : [{ text: idleVideo ? '没有底图 · 放待机视频' : '没有底图', tone: 'warn' }];
  };

  const status: { text: string; tone: 'ok' | 'warn' | 'bad' } =
    screen === 'call'
      ? mine
        ? pref.muted
          ? { text: '静音', tone: 'bad' }
          : { text: '播报中', tone: 'ok' }
        : claim
          ? { text: '在另一台', tone: 'warn' }
          : { text: '没人在念', tone: 'bad' }
      : screen === 'rest'
        ? sub
          ? { text: '细调中', tone: 'warn' }
          : paused
            ? { text: '暂停翻页', tone: 'warn' }
            : { text: '显示中', tone: 'ok' }
        : !gN
          ? { text: '待机', tone: 'warn' }
          : gStopped
            ? { text: '停住', tone: 'warn' }
            : { text: '显示中', tone: 'ok' };
  const facts: [string, string][] =
    screen === 'call'
      ? [
          ['哪台在念', claim ? `${mine ? '本机' : claim.label || '另一台终端'}（只有这一台出声）${ann.stale ? `；已经 ${ann.awayMinutes} 分钟没报到` : ''}` : '现在没有终端在念'],
          ['本机', `${ann.label}${mine ? '（在念）' : ''}`],
          ['音量', mine ? (pref.muted ? `静音（漏了 ${ann.missed} 条，不补念）` : `${pref.volume}（只记在本机）`) : '本机没在念'],
          ['念什么', `派钟自动叫号、重叫；播一条${SOON}`],
          ['叫了没到', waits.length && clock ? waits.map((s) => `${s.techNo} ${minutesSince(firstCalledAt(clock, s), now)} 分`).join('、') : '没有'],
          ['谁能控制', '有「上钟播报」或「钟房派钟」权限的岗位'],
        ]
      : screen === 'rest'
        ? [
            ['内容', '最新叫号 + 在岗技师看板（左边排钟顺序，右边按项目或区域分列）'],
            ['在岗', `${onDutyText(board?.techs.length ?? 0, shape?.techs.length ?? 0, fOn)}（休假、未上牌的不列；暂离、停牌的排在后面）`],
            ['翻页', `${paused ? '已暂停' : `每 ${interval} 秒一页`}；现在 ${pages} 页，放到第 ${current + 1} 页`],
            ['看法', TECH_BOARD_MODE_LABELS[mode]],
            ['筛选', fOn ? filterText(filters) : '全部在岗'],
            ['电视那头', `开这一页（${SCREEN_PATHS.rest}，侧栏「上钟轮播」）按 F10 全屏投屏`],
            ['在不在线', `${SOON}；远程翻页、换筛选也${SOON}`],
          ]
        : [
            ['现在放', gN ? `${floors[gAt]!.code}${floors[gAt]!.title ? ` ${floors[gAt]!.title}` : ''}` : idleVideo ? '没有底图，放待机视频' : '没有底图'],
            ['轮播', gN < 2 ? (gN ? '只有一层' : '—') : gStopped ? '停住了（F7 继续）' : `每层 ${seconds} 秒，自己换`],
            ['每层几秒', `${seconds} 秒（全店设置，${MIN_CAROUSEL_SECONDS}–${MAX_CAROUSEL_SECONDS} 秒；${canSettings ? '你能改：F8' : '店主能改'}）`],
            ['谁能看', '有「看对客导览」的岗位（默认每个岗位都有）'],
            ['屏那头', `开这一页（${SCREEN_PATHS.guide}，侧栏「导览」）按 F10 全屏投屏`],
            ['在不在线', `${SOON}；远程换层、停住也${SOON}`],
          ];
  const flow =
    screen === 'call'
      ? '只有一台终端念；别的终端写明谁在念、可以接管 · 音量、静音只管本机'
      : screen === 'rest'
        ? sub
          ? '细调轮播：F2 换看法 · F3 类型 · F4 状态 · 输项目、区域、类型、状态筛 · F9 重置 · Esc 先清筛选、再回到三块屏'
          : '给休息区的技师看：叫到谁了、排第几、谁在哪个钟上；只看，不能在这里上钟下钟 · F9 细调筛选和看法'
        : '给客人看：楼层平面的区域一级、中英文、设施图标；不显示房号、人数';
  const placeholder = kit.ask
    ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车')
    : screen === 'call'
      ? '输技师号（D03）重叫没到的；输 0–100 调音量；Enter 看能做什么'
      : screen === 'rest'
        ? sub
          ? '输类型、项目、区域、状态筛（足疗、空闲、待上钟）；直接 Enter 翻下一页'
          : '↑↓ 换屏；F5 暂停、F7 / F8 翻页、F9 细调；输类型、状态也能直接筛'
        : '输楼层（L2、2F、二层）换过去；F5 换下一层；Enter 看能做什么';
  const inputLabel = kit.ask ? (kit.ask.options?.length ? '选一项' : '输入') : screen === 'rest' && sub ? '轮播细调' : `大屏 · ${meta.name}`;
  const askHint =
    screen === 'call'
      ? '派钟、重叫时本机念（本机在念时）。输技师号就地重叫叫了还没到的；Enter 菜单里也列着'
      : screen === 'rest'
        ? '这台电脑全屏投屏（F10）就是休息区那块电视；翻页、筛选只管这台电脑'
        : '这台电脑全屏投屏（F10）就是大堂导览屏；换层、停住只管这台电脑；每层几秒是全店设置';
  const loadFailed = (screen === 'call' && clockQ.isError && !clock) || (screen === 'rest' && boardQ.isError && !board) || (screen === 'guide' && guideQ.isError && !guide);

  const stage = (() => {
    if (loadFailed) {
      const q = screen === 'call' ? clockQ : screen === 'rest' ? boardQ : guideQ;
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-[13px] text-ink-3" data-testid="screens-failed">
          {meta.name}没取到：{errorMessage(q.error)}
          <button type="button" className="font-semibold text-pine underline-offset-2 hover:underline" onClick={() => void q.refetch()}>
            重试
          </button>
        </div>
      );
    }
    if (screen === 'call') return clock ? <CallStage board={clock} ann={ann} now={now} canRecall={canCall} /> : <p className="p-6 text-center text-[13px] text-ink-3">正在取…</p>;
    if (screen === 'rest')
      return (
        <BoardStage
          shape={shape}
          clock={clock}
          top={topCall(board, clock)}
          next={board?.next ?? null}
          mode={mode}
          page={current % colPages}
          perPage={perPage}
          onPerPage={setPerPage}
          now={now}
          full={full}
          foot={boardFoot()}
          rowPage={Math.floor(current / colPages)}
          rowsPerPage={rowsPer}
          onRows={setRowsPer}
          progress={{ seconds: interval, running: !paused && pages > 1, keyId: `${current}-${interval}` }}
          loading={!board}
          empty={fOn ? `没有对得上「${filterText(filters)}」的技师；Esc 清筛选` : '现在没有在岗的技师（休假、未上牌的不列）'}
        />
      );
    if (!guide) return <p className="p-6 text-center text-[13px] text-ink-3">正在取…</p>;
    return (
      <GuideStage
        data={guide}
        floors={floors}
        index={gAt}
        idleVideo={idleVideo}
        full={full}
        foot={gN ? (gN < 2 ? '只有一层' : gStopped ? '停在这一层' : `每层 ${seconds} 秒自动换`) : '还没有在用的底图'}
        progress={{ seconds, running: !gStopped && gN > 1, keyId: `${gAt}-${seconds}` }}
      />
    );
  })();

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="screens-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold">大屏</h1>
        <span className="text-[12.5px] text-ink-3" data-testid="screens-who">
          {session.storeName} · {session.staff.displayName}
        </span>
        <button
          type="button"
          onClick={enterFull}
          className="flex h-8 items-center gap-1.5 rounded-full border border-line-strong bg-card px-3 text-[12.5px] font-semibold text-ink-2 hover:text-ink"
          data-testid="screens-full"
        >
          <Maximize2 className="size-3.5" aria-hidden /> 全屏投屏 <Kbd>F10</Kbd>
        </button>
        <span className="hidden md:contents">
          <FrontlineLinks current="screens" />
        </span>
      </header>
      {/* 矮屏（平板横屏 1024×768、1280×720）上「这块屏现在放的」至少留够看几行，整块竖着滚，不把屏挤成一条缝 */}
      <main className="flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:p-6">
        {/* 左：三张屏卡片、这块屏现在放的 */}
        <section className="flex min-w-0 flex-1 basis-[560px] flex-col rounded-[14px] border border-line bg-card lg:min-h-[540px]" data-testid="screens-main">
          <div className="grid shrink-0 grid-cols-1 gap-2 p-3 sm:grid-cols-3" role="tablist" aria-label="选一块屏" data-testid="screens-tabs">
            {visible.map((s, i) => (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={s === screen}
                onClick={() => (kit.ask ? tell('先完成右下这一步，或按 Esc 返回', true) : setScreen(s))}
                className={cn('min-w-0 rounded-[12px] border px-3 py-2 text-left', s === screen ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2 hover:border-line-strong')}
                data-testid={`screens-tab-${s}`}
              >
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-[15px] font-bold">{SCREEN_META[s].name}</span>
                  <span className="hidden text-[12px] text-ink-3 sm:inline">
                    <Kbd>Alt {i + 1}</Kbd>
                  </span>
                  <span className="text-[12px] text-ink-3">{SCREEN_META[s].where}</span>
                </span>
                <span className="mt-1 flex flex-wrap gap-1">
                  {tabChips(s).map((c) => (
                    <span
                      key={c.text}
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[12px] font-semibold',
                        c.tone === 'ok' ? 'bg-pine-soft text-pine' : c.tone === 'warn' ? 'bg-ember-soft text-ember-deep' : c.tone === 'bad' ? 'bg-clay-soft text-clay' : 'bg-card text-ink-2',
                      )}
                    >
                      {c.text}
                    </span>
                  ))}
                </span>
              </button>
            ))}
          </div>
          <p className="shrink-0 border-b border-line px-4 pb-2 text-[12.5px] text-ink-3" data-testid="screens-flow">
            {flow}
          </p>
          <div className="flex min-h-0 flex-1 flex-col p-3">
            <div
              ref={stageRef}
              className={cn(
                full ? 'fixed inset-0 z-[70] overflow-hidden bg-paper' : 'h-[440px] min-h-0 overflow-hidden rounded-[12px] border border-line lg:h-auto lg:flex-1',
                screen === 'call' && 'overflow-y-auto bg-paper-2 p-3',
              )}
              data-testid="screens-stage"
              data-screen={screen}
              data-full={full ? 'true' : undefined}
            >
              {stage}
              {full && flash && (
                <p
                  className={cn(
                    'pointer-events-none absolute bottom-[4%] left-1/2 z-10 max-w-[90%] -translate-x-1/2 rounded-[12px] border px-4 py-2 text-center text-[clamp(14px,1.1vw,32px)] font-semibold shadow-lg',
                    hint.err ? 'border-clay bg-clay-soft text-clay' : 'border-line bg-card text-ink',
                  )}
                  role="status"
                  data-testid="screens-full-hint"
                >
                  {hint.text}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* 右：刚刚、这块屏、操作记录 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 lg:w-[380px] lg:shrink-0 lg:overflow-y-auto" data-testid="screens-side">
          <RecentCard recent={recent} />
          <ScreenCard
            name={meta.name}
            where={meta.where}
            status={status.text}
            tone={status.tone}
            facts={facts}
            acts={acts}
            readOnly={screen === 'guide' && !canSettings ? '每层几秒你只能看' : undefined}
          />
          <LogCard note={screen === 'call' ? '叫号记录是现成的（左边「播报记录」）；接管、放下、静音这些本机做过的在「刚刚」' : '这台电脑上做过的在「刚刚」；谁在别的屏上做了什么还记不下来'} />
          {screen === 'rest' && <p className="px-1 text-[12px] text-ink-3">技师看自己排第几、收派钟通知、自己上钟下钟做在技师手机端，不在这一页</p>}
        </aside>
      </main>

      {/* 底部：左输入框 + 提示 + 一排键，右「就地问一句」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="screens-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <label className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span data-testid="screens-input-label" className="max-w-[9em] shrink-0 truncate rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2">
              {inputLabel}
            </span>
            <input
              data-testid="screens-input"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              aria-label={kit.ask ? kit.ask.title : '技师号、音量、筛选、楼层'}
              placeholder={placeholder}
              autoComplete="off"
              autoFocus
              ref={inputRef}
              value={kit.ask ? kit.text : text}
              onKeyDown={pick.onInputKey}
              onChange={(e) => (kit.ask ? pick.onInput(e.target.value) : setText(e.target.value.slice(0, 40)))}
            />
            {busy && <span className="shrink-0 text-[12.5px] text-ink-3">正在提交…</span>}
          </label>
          <p className={cn('mt-1.5 min-h-[1.25em] text-[12.5px]', hint.err ? 'font-semibold text-clay' : 'text-ink-2')} aria-live="polite" data-testid="screens-hint">
            {hint.text}
          </p>
          {/* 窄屏（商米 V3 没有键盘）照样显示这排键，一行横着滚 */}
          <div className="mt-1.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap md:overflow-visible md:pb-0" data-testid="screens-keys">
            {keyList.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => pressKey(k.key)}
                title={k.soon ? SOON : undefined}
                className={cn(
                  'flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold hover:border-line-strong',
                  k.soon || k.off ? 'text-ink-3' : 'text-ink-2',
                )}
                data-testid={`screens-key-${k.key}`}
              >
                <Kbd>{KEY_LABEL[k.key] ?? k.key}</Kbd> {k.name}
                {k.soon && <span className="text-[12px] font-normal text-ink-4">{SOON}</span>}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[380px]" data-testid="screens-ask">
          {kit.ask ? (
            // 选项多（叫了没到的好几位）时这一块自己滚，不把上面的屏挤没
            <div className="scroll-thin max-h-[36vh] overflow-y-auto rounded-[14px]">
              <AskPanel kit={kit} />
            </div>
          ) : (
            <div className="hidden md:block">
              <HintCard text={askHint} />
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}
