// 饭堂门口的扫码终端（8.2.43，店主 2026-11-30，docs/V8243_CANTEEN_TERMINAL.md）：门店系统上的终端专用扫码页。
// 店主原话：「用设备钥匙登录，只能核餐，并且页面要按照商米的那个终端设备的界面来做……没有摄像头扫二维码了，直接去掉，
// 请把扫码成功失败的那个员工清单做成页面主要成分，注意视觉层次，并且做好语音播报。」
//   · 横屏 1920×1080（商米收银机，型号未定先按这个尺寸）：顶上一条写终端名、现在是哪一餐、今天人次、时间、喇叭；
//     下面整屏是扫码名单——最新的一笔放大在最上面（成功绿、未通过红），往下是这台终端今天扫过的；
//   · 只认终端自带的扫码窗口（扫码头，scanner-head.ts）：不开相机；同一个码 3 秒内只认一次；
//   · 柚子播报（scan-voice.ts，店主 2026-12-09 改词）：「开饭！」「陌生人，不准吃！」……浏览器要先点过屏幕才肯出声；
//   · 还没配对（或在后台停用、重新配对了）：输入后台「柚子饭堂 → 门口终端」给的配对码；
//   · 钟按门店系统的走（8.4.x，店主 2026-12-15「饭卡码一个都刷不上、播报陌生人」）：扫到的时间、顶上的时钟用门店系统的时间
//     （/me 每分钟带回 serverTime，lib/serverClock 记下时差）。员工手机的饭卡码按门店系统的钟出，终端本机时钟慢 1 分钟以上时
//     原来按本机时间报扫到时间，门店系统看码「还没到」，一律当过期（docs/V8243_CANTEEN_TERMINAL.md 第 6 节）。

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, CircleAlert, Clock3, ScanLine, Volume2, VolumeX } from 'lucide-react';
import { MEAL_LABELS, mealWindowText, validMealWindow, type CanteenCheckinRow, type CheckinResult, type MealWindow } from '@shared/canteen';
import { CANTEEN_FACE_AUTO, normalizePairCode, TERMINAL_PAIR_LENGTH, type CanteenFaceAbandon, type CanteenFaceResult, type CanteenTerminalMe } from '@shared/canteen-terminal';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { clockSkewText, localClockSkewMs, serverNowMs } from '../../lib/serverClock';
import { storeMinuteOfDay, storeParts } from '../../lib/storeTime';
import { cn, setDisplayTimeZone, uuid } from '../../lib/utils';
import { faceErrorVoice, faceMissVoice, SCAN_VOICE_LINES, SCAN_VOICE_PREF, SCAN_VOICE_RECORDED, scanVoiceIndex, scanVoiceKey, type ScanVoiceKey } from '../../canteen-kit/scan-voice';
import { useScannerHead } from '../../canteen-kit/scanner-head';
import { useYuzuVoice } from '../../canteen-kit/voice';
import { FacePanel, type FaceOutcome, type FaceShown } from './FacePanel';
import { autoFocusOn } from '../../lib/keysMode';
import { readLocalJson, writeLocal } from '../../lib/localValue';

/** 名单上的一行：成功（这次记上的）、已打过、未通过（码不对、停用……）、没登记上（网络、不在开饭时间……） */
export interface ScanEntry {
  key: string;
  at: number;
  /** pending：发出去了、结果没收到（超时、断网、服务器出错），用同一个操作编号核对中 */
  status: 'ok' | 'already' | 'fail' | 'error' | 'pending';
  name: string | null;
  sub: string;
  message: string;
  /** 记上的那一笔的编号：核对回来的结果与名单里已有的同一笔只留一行（Codex 审查 #94） */
  checkinId?: number;
}

/** 认不出是汤崎的人（与播报的「未识别到汤崎身份」同一组） */
const NOT_RECOGNIZED = new Set(['CODE_INVALID', 'CODE_EXPIRED', 'EMPLOYEE_INACTIVE', 'NOT_FOUND']);

/** 一笔结果 → 名单上的一行（纯函数，用例里核对） */
export function entryOf(result: { ok: CheckinResult } | { error: { code: string; message: string } }, at: number): ScanEntry {
  if ('ok' in result) {
    const c = result.ok.checkin;
    return {
      key: `c${c.id}-${at}`,
      // 已打过回的是原来那一笔：不带编号，免得把名单里那一行「成功」顶掉
      checkinId: result.ok.status === 'ok' ? c.id : undefined,
      at,
      status: result.ok.status,
      name: c.name,
      sub: [c.empNo, c.department].filter(Boolean).join(' · '),
      message: result.ok.status === 'ok' ? `可以开饭 · ${MEAL_LABELS[c.meal]}第 ${result.ok.mealCount} 位` : `这一餐 ${timeOf(c.scannedAt)} 已经打过卡`,
    };
  }
  const { code, message } = result.error;
  return { key: `e${at}-${code}`, at, status: NOT_RECOGNIZED.has(code) ? 'fail' : 'error', name: null, sub: NOT_RECOGNIZED.has(code) ? '未识别到汤崎身份' : '没登记上', message };
}

const pendingKey = (p: { clientKey: string }) => `p${p.clientKey}`;
const pendingEntry = (p: { clientKey: string; at: number }): ScanEntry => ({
  key: pendingKey(p),
  at: p.at,
  status: 'pending',
  name: null,
  sub: '结果待确认',
  message: '没收到门店系统的回复，正在用原来的编号核对，请稍等',
});

const fromRow = (c: CanteenCheckinRow): ScanEntry => ({
  key: `c${c.id}`,
  checkinId: c.id,
  at: Date.parse(c.recordedAt),
  status: 'ok',
  name: c.name,
  sub: [c.empNo, c.department].filter(Boolean).join(' · '),
  message: `可以开饭 · ${MEAL_LABELS[c.meal]}`,
});

/** 门店时区的「时:分:秒」（不按终端自己设的时区，docs/CONVENTIONS.md 第 7 节） */
function timeOf(iso: string | number): string {
  const p = storeParts(typeof iso === 'number' ? iso : Date.parse(iso));
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}`;
}

/** 拿到终端信息时按门店时区显示（终端不登录，没有会话里的门店时区） */
function withStoreZone(m: CanteenTerminalMe): CanteenTerminalMe {
  if (m.timezone) setDisplayTimeZone(m.timezone);
  return m;
}

export function CanteenTerminalPage() {
  const [me, setMe] = useState<CanteenTerminalMe | null>(null);
  const [state, setState] = useState<'loading' | 'pair' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setMe(withStoreZone(await api.get<CanteenTerminalMe>('/api/canteen-terminal/me')));
      setState('ready');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setState('pair');
      else {
        setError(errorMessage(e));
        setState((s) => (s === 'ready' ? s : 'error'));
      }
    }
  }, []);
  useEffect(() => void load(), [load]);
  // 每分钟刷新一次：换餐、今天的人次
  useEffect(() => {
    const t = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(t);
  }, [load]);

  return (
    <div className="h-dvh w-full overflow-hidden bg-paper text-ink" data-testid="canteen-terminal">
      <FitScreen>
        {state === 'loading' ? (
          <div className="flex h-full items-center justify-center text-[28px] text-ink-3">正在连门店系统…</div>
        ) : state === 'pair' ? (
          <PairScreen
            onPaired={(m) => {
              setMe(withStoreZone(m));
              setState('ready');
            }}
          />
        ) : state === 'error' || !me ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-center" data-testid="terminal-error">
            <p className="text-[32px] font-bold">连不上门店系统</p>
            <p className="text-[20px] text-ink-2">{error}</p>
            <button type="button" className="tap relative h-14 rounded-xl bg-pine px-8 text-[20px] font-semibold text-paper" onClick={() => void load()}>
              再试一次
            </button>
          </div>
        ) : (
          <ScanScreen me={me} onUnpaired={() => setState('pair')} onRefresh={() => void load()} />
        )}
      </FitScreen>
    </div>
  );
}

/** 页面按 1920 × 1080 画；商米收银机把系统「显示大小」调大（如 1.5 倍，网页只剩 1280 × 720）或别的屏幕时，整页等比缩放到正好铺满（8.2.47，店主「适配」） */
const DESIGN_WIDTH = 1920;
const DESIGN_HEIGHT = 1080;

/** 按窗口算缩放：取宽、高两个比例里小的那个，限在 0.5–1.5 倍 */
export function fitScale(width: number, height: number): number {
  return Math.min(1.5, Math.max(0.5, Math.min(width / DESIGN_WIDTH, height / DESIGN_HEIGHT)));
}

function useViewport() {
  const read = () => ({ width: window.innerWidth, height: window.innerHeight });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const onResize = () => setSize(read());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

/** 里面按设计尺寸排版（宽、高按缩放换算回去），整块用 zoom 缩放：字号、行高、扫码头的输入框都跟着走，不出滚动条 */
function FitScreen({ children }: { children: ReactNode }) {
  const { width, height } = useViewport();
  const scale = fitScale(width, height);
  return (
    <div data-testid="terminal-fit" data-scale={scale.toFixed(3)} style={{ width: width / scale, height: height / scale, zoom: scale }}>
      {children}
    </div>
  );
}

function PairScreen({ onPaired }: { onPaired: (me: CanteenTerminalMe) => void }) {
  const [code, setCode] = useState('');
  const { busy, error, submit: run } = useSubmit();
  const clean = normalizePairCode(code);
  const submit = () =>
    run(async () => {
      onPaired(await api.post<CanteenTerminalMe>('/api/canteen-terminal/pair', { code: clean }));
    });
  return (
    <div className="flex h-full items-center justify-center p-8" data-testid="terminal-pair">
      <form
        className="w-full max-w-2xl space-y-6 rounded-3xl border border-line bg-card p-12 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (clean.length === TERMINAL_PAIR_LENGTH && !busy) void submit();
        }}
      >
        <div className="space-y-2">
          <p className="text-[36px] font-bold">柚子饭堂 · 门口扫码终端</p>
          <p className="text-[20px] text-ink-2">输入后台「应用工作台 → 柚子饭堂 → 门口终端」给的 {TERMINAL_PAIR_LENGTH} 位配对码，这台终端就能扫员工的饭卡码核餐。</p>
        </div>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoFocus={autoFocusOn()}
          autoComplete="off"
          spellCheck={false}
          maxLength={TERMINAL_PAIR_LENGTH + 4}
          placeholder="配对码"
          className="h-20 w-full rounded-2xl border border-line-strong bg-paper px-6 text-center text-[40px] font-bold tracking-[0.3em] uppercase outline-none focus:border-pine"
          data-testid="terminal-pair-code"
        />
        {error && (
          <p className="text-[20px] font-semibold text-clay" data-testid="terminal-pair-error">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={clean.length !== TERMINAL_PAIR_LENGTH || busy}
          className="tap relative h-16 w-full rounded-2xl bg-pine text-[24px] font-bold text-paper disabled:opacity-40"
          data-testid="terminal-pair-submit"
        >
          {busy ? '正在配对…' : '配对'}
        </button>
      </form>
    </div>
  );
}

const STATUS_STYLE: Record<ScanEntry['status'], { label: string; row: string; badge: string; hero: string }> = {
  ok: { label: '成功', row: 'border-l-pine', badge: 'bg-pine text-paper', hero: 'bg-pine text-paper' },
  already: { label: '已打过', row: 'border-l-yuzu-deep', badge: 'bg-yuzu-soft text-yuzu-deep', hero: 'bg-yuzu-soft text-ink' },
  fail: { label: '未通过', row: 'border-l-clay', badge: 'bg-clay text-paper', hero: 'bg-clay text-paper' },
  error: { label: '没登记上', row: 'border-l-ember-deep', badge: 'bg-ember-soft text-ember-deep', hero: 'bg-ember-soft text-ink' },
  pending: { label: '结果待确认', row: 'border-l-lake', badge: 'bg-lake-soft text-lake', hero: 'bg-lake-soft text-ink' },
};

/**
 * 结果待确认的核餐（Codex 审查 #94 P1）：发之前先把操作编号与饭卡码存在本机，结果没收到就用同一个编号重发核对
 * （服务端按操作编号认，已经记上的回原来那笔，不会变成「已打过」）；存不了就不发。刷新、断电以后打开页面接着核对。
 * 每次都带扫到的时间（scannedAt）：网络晚恢复也按扫码那一刻核对饭卡码、定餐次（Codex 审查 #94）。
 */
interface PendingScan {
  clientKey: string;
  code: string;
  at: number;
  /** 发出去过、结果没收到：以后的重发被拒绝也不能断定第一次没记上（Codex 审查 #94） */
  uncertain?: boolean;
}
/**
 * 结果待确认的那笔，重发被拒绝时什么情况下能下结论（Codex 审查 #94 第三轮）：
 * 服务端先按操作编号查回原来那笔、再核对饭卡码与开饭时间，这几种拒绝说明查回时没有；第一次那个事务最多跑 2 分钟
 * （语句 10 秒、事务空闲 2 分钟就断），过了 3 分钟查不回就是真没记上。模块关着、没配对、没配密钥这类在查回之前就拒绝，不能下结论。
 */
const SETTLED_REJECTIONS = new Set(['CODE_INVALID', 'CODE_EXPIRED', 'EMPLOYEE_INACTIVE', 'NOT_FOUND', 'NOT_MEAL_TIME', 'SCAN_TOO_OLD', 'CLOCK_AHEAD']);
const ORIGINAL_SETTLED_MS = 3 * 60_000;
const PENDING_KEY = 'yuzu_canteen_terminal_pending';
function readPending(): PendingScan[] {
  const v = readLocalJson(PENDING_KEY);
  return Array.isArray(v) ? (v as PendingScan[]).filter((x) => typeof x?.clientKey === 'string' && typeof x.code === 'string') : [];
}
/** 存得下返回 true（存不下的不发请求） */
const writePending = (list: PendingScan[]): boolean => writeLocal(PENDING_KEY, JSON.stringify(list));
const PENDING_RETRY_MS = 5000;

/**
 * 结果待确认的刷脸（8.3.87）：只存操作编号与时间（画面不存，FV14）。之后按编号「确认作废」：
 * 服务端在编号的锁里核对——已经记上的回那一笔，还没记的作废（原请求之后到了也不写），所以作废回来才能下「没记上」的结论
 * （Codex 审查 #239：只读查回查不到不能断定没记上）。作废发不出去（断网）就留着，下次再发。
 */
interface PendingFace {
  clientKey: string;
  at: number;
}
const FACE_PENDING_KEY = 'yuzu_canteen_terminal_face_pending';
function readFacePending(): PendingFace[] {
  const v = readLocalJson(FACE_PENDING_KEY);
  return Array.isArray(v) ? (v as PendingFace[]).filter((x) => typeof x?.clientKey === 'string' && typeof x.at === 'number') : [];
}
const writeFacePending = (list: PendingFace[]): boolean => writeLocal(FACE_PENDING_KEY, JSON.stringify(list));
const facePendingEntry = (p: PendingFace, message = '刷脸没收到回复：请先扫饭卡码，这一笔会接着核对'): ScanEntry => ({
  key: `f${p.clientKey}`,
  at: p.at,
  status: 'pending',
  name: null,
  sub: '刷脸 · 结果待确认',
  message,
});

/**
 * 该去「确认作废」的刷脸：存着的里面去掉还在路上的（回复还没到）。在路上的不能作废——门店系统正认着，作废抢在前面的话，
 * 认出来的那一笔也写不进去（8.3.87 起每 5 秒核对一次时没分这两种，赶上的那一笔会被自己作废掉；8.4.x 修，docs/VERIFICATION.md 第 6 节）
 */
export function faceToSettle<T extends { clientKey: string }>(pending: T[], inFlight: ReadonlySet<string>): T[] {
  return pending.filter((p) => !inFlight.has(p.clientKey));
}

/** 刷脸的结果 → 名单上的一行（纯函数，用例里核对） */
export function faceEntryOf(result: CanteenFaceResult, at: number, key: string): ScanEntry {
  if (result.status === 'unrecognized') return { key, at, status: 'fail', name: null, sub: '刷脸没认出来', message: result.message };
  const e = entryOf({ ok: result }, at);
  return { ...e, key, message: `刷脸 · ${e.message}` };
}

/** 刷脸的结果 → 刷脸那一块底下写的一条字（纯函数，用例里核对） */
export function faceShownOf(result: CanteenFaceResult): FaceShown {
  if (result.status === 'unrecognized') return { tone: 'miss', text: result.message };
  return result.status === 'ok' ? { tone: 'ok', text: `${result.checkin.name} · 可以开饭` } : { tone: 'already', text: `${result.checkin.name} · 这一餐已经打过卡` };
}

/**
 * 自动刷脸（8.4.x）刷到「已打过」时要不要安静：这个人刚在这台终端出过结果（扫码或刷脸，lastAt），人还站在跟前、或刚扫完码又被摄像头看到，
 * 不重复播报、不进名单；隔得久了（吃过又来）照常提示。手动点的、记上的一律照常
 */
export function faceQuiet(status: 'ok' | 'already', auto: boolean, lastAt: number | undefined, now: number): boolean {
  return auto && status === 'already' && lastAt !== undefined && now - lastAt < CANTEEN_FACE_AUTO.quietMs;
}

/**
 * 不在开饭时间时刷脸那一块写的字（纯函数，用例里核对）：带上下一餐几点开始，例如「现在不是开饭时间 · 下一餐 午餐 10:30 开始」。
 * minute 是终端本机的「一天里第几分钟」（终端就在店里）；没有开着的开饭时间只写前半句
 */
export function closedTextOf(meals: readonly MealWindow[], minute: number): string {
  const start = (w: MealWindow) => Number(w.start.slice(0, 2)) * 60 + Number(w.start.slice(3, 5));
  const on = meals.filter((w) => w.enabled && validMealWindow(w)).sort((a, b) => start(a) - start(b));
  const next = on.find((w) => start(w) > minute) ?? on[0];
  return next ? `现在不是开饭时间 · 下一餐 ${MEAL_LABELS[next.meal]} ${next.start} 开始` : '现在不是开饭时间';
}

function ScanScreen({ me, onUnpaired, onRefresh }: { me: CanteenTerminalMe; onUnpaired: () => void; onRefresh: () => void }) {
  const [entries, setEntries] = useState<ScanEntry[]>(() => [...readPending().map(pendingEntry), ...readFacePending().map((p) => facePendingEntry(p)), ...me.recent.map(fromRow)]);
  const [faceBusy, setFaceBusy] = useState(false);
  const [now, setNow] = useState(() => serverNowMs());
  // 每秒随顶上的钟重算：本机钟差一分钟以上时提示一句
  const skewText = clockSkewText(localClockSkewMs());
  // 一笔一笔发：前一笔还没回来时扫的排队，不丢（Codex 审查 #94 P2）
  const queue = useRef<Promise<void>>(Promise.resolve());
  const lastCode = useRef({ code: '', at: 0 });
  const voice = useYuzuVoice(SCAN_VOICE_LINES, { recorded: SCAN_VOICE_RECORDED, prefKey: SCAN_VOICE_PREF });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  /** 刚在这台终端出过结果的人（饭堂员工编号 → 时间）：自动刷脸又刷到他「已打过」时安静（faceQuiet） */
  const seen = useRef(new Map<number, number>());
  /** 正在发、回复还没到的刷脸（操作编号）：定时核对不碰它们（faceToSettle） */
  const faceInFlight = useRef(new Set<string>());
  useEffect(() => {
    const t = window.setInterval(() => setNow(serverNowMs()), 1000);
    return () => window.clearInterval(t);
  }, []);
  // 过了一天（终端开着过夜）：名单换成新一天的（Codex 审查 #94 P2）；还在核对的留着
  const day = useRef(me.today);
  useEffect(() => {
    if (me.today === day.current) return;
    day.current = me.today;
    setEntries((xs) => [...xs.filter((x) => x.status === 'pending'), ...me.recent.map(fromRow)]);
  }, [me.today, me.recent]);

  /** 念一句；null 是店主 2026-12-09 删掉的那几种，不出声（屏幕上照旧写） */
  const say = (key: ScanVoiceKey | null) => {
    const v = voiceRef.current;
    if (key && v.on && v.available) v.autoSay(scanVoiceIndex(key));
  };
  /** 新的一行放最上面；同一个编号的（核对中的那行）换成结果 */
  // 同一笔记录（刷新后名单里已有、又核对回来）也只留一行
  const put = (entry: ScanEntry) => setEntries((xs) => [entry, ...xs.filter((x) => x.key !== entry.key && (entry.checkinId === undefined || x.checkinId !== entry.checkinId))].slice(0, 60));

  /** 发一笔（新扫的或核对中的）；返回 true 表示有了确定的结果 */
  const send = async (p: PendingScan): Promise<boolean> => {
    const key = pendingKey(p);
    try {
      const result = await api.post<CheckinResult>('/api/canteen-terminal/checkins', { clientKey: p.clientKey, code: p.code, scannedAt: new Date(p.at).toISOString() });
      writePending(readPending().filter((x) => x.clientKey !== p.clientKey));
      put({ ...entryOf({ ok: result }, p.at), key });
      say(scanVoiceKey({ status: result.status }));
      seen.current.set(result.checkin.employeeId, Date.now());
      onRefresh();
      return true;
    } catch (e) {
      if (e instanceof UncertainError) {
        if (!p.uncertain) writePending(readPending().map((x) => (x.clientKey === p.clientKey ? { ...x, uncertain: true } : x)));
        put(pendingEntry(p));
        return false;
      }
      if (e instanceof ApiError && e.status === 401) {
        onUnpaired();
        return true;
      }
      if (p.uncertain && !(e instanceof ApiError && SETTLED_REJECTIONS.has(e.code) && serverNowMs() - p.at >= ORIGINAL_SETTLED_MS)) {
        // 之前那次可能已经记上：留着接着核对，不当作没登记上
        put({ ...pendingEntry(p), message: `暂时核对不了（${errorMessage(e)}），会接着用原来的编号核对` });
        return false;
      }
      writePending(readPending().filter((x) => x.clientKey !== p.clientKey));
      const err = e instanceof ApiError ? { code: e.code, message: e.message } : { code: 'NETWORK', message: errorMessage(e) };
      put({ ...entryOf({ error: err }, p.at), key });
      say(scanVoiceKey({ status: 'error', code: err.code }));
      return true;
    }
  };

  const record = async (code: string) => {
    // 扫到的时间按门店系统的钟（与员工手机出码同一个钟）：门店系统按它核对饭卡码、定餐次
    const p: PendingScan = { clientKey: uuid(), code, at: serverNowMs() };
    if (!writePending([...readPending(), p])) {
      put(entryOf({ error: { code: 'STORAGE', message: '这台终端存不了数据，不能核餐：请检查浏览器设置后刷新' } }, p.at));
      return;
    }
    await send(p);
  };

  /**
   * 刷脸一笔：先存操作编号（存不了不发），认出来和扫码一样出结果；认不出提示扫饭卡码。
   * auto：自动抓的（8.4.x）。没认出来、被拒绝只在刷脸那一块写，不进名单、不播报（没录脸的同事本来就是来扫码的）；
   * 认出来的照常；结果待确认的照常进名单接着核对。回给刷脸那一块：结果算哪一种、写什么
   */
  const recordFace = async (frames: string[], auto: boolean): Promise<FaceOutcome> => {
    const p: PendingFace = { clientKey: uuid(), at: serverNowMs() };
    const key = `f${p.clientKey}`;
    if (!writeFacePending([...readFacePending(), p])) {
      const message = '这台终端存不了数据，不能刷脸：请扫饭卡码';
      if (!auto) put(entryOf({ error: { code: 'STORAGE', message } }, p.at));
      return { kind: 'error', shown: { tone: 'error', text: message } };
    }
    setFaceBusy(true);
    faceInFlight.current.add(p.clientKey);
    try {
      const result = await api.post<CanteenFaceResult>('/api/canteen-terminal/face', { clientKey: p.clientKey, frames });
      writeFacePending(readFacePending().filter((x) => x.clientKey !== p.clientKey));
      const shown = faceShownOf(result);
      if (result.status === 'unrecognized') {
        // 自动的不进名单；念哪一句由刷脸那一块按「还认不认」定（faceMissVoice）
        if (!auto) {
          put(faceEntryOf(result, p.at, key));
          say(faceMissVoice(result.reason, 'manual') ?? 'faceMiss');
        }
        return { kind: 'miss', shown, reason: result.reason };
      }
      const now = Date.now();
      const quiet = faceQuiet(result.status, auto, seen.current.get(result.checkin.employeeId), now);
      seen.current.set(result.checkin.employeeId, now);
      if (!quiet) {
        put(faceEntryOf(result, p.at, key));
        say(result.status === 'ok' ? 'faceOk' : 'already');
      }
      onRefresh();
      return { kind: 'recognized', shown };
    } catch (e) {
      if (e instanceof UncertainError) {
        put(facePendingEntry(p));
        return { kind: 'error', shown: { tone: 'error', text: '刷脸没收到回复：请先扫饭卡码' } };
      }
      writeFacePending(readFacePending().filter((x) => x.clientKey !== p.clientKey));
      if (e instanceof ApiError && e.status === 401) {
        onUnpaired();
        return { kind: 'error', shown: null };
      }
      const err = e instanceof ApiError ? { code: e.code, message: e.message } : { code: 'NETWORK', message: errorMessage(e) };
      if (!auto) put({ ...entryOf({ error: err }, p.at), key, sub: '刷脸没登记上' });
      // 自动的也念（店主 2026-12-07）：出错以后歇一阵才再认，不会一直念；刷脸暂时用不了的不出声（店主 2026-12-09）
      say(faceErrorVoice(err.code));
      return { kind: 'error', shown: { tone: 'error', text: err.message } };
    } finally {
      // 回复到了（或确定没收到）：结果待确认的那笔从这里起交给定时核对去作废
      faceInFlight.current.delete(p.clientKey);
      setFaceBusy(false);
    }
  };

  /**
   * 叫门店系统先把认人的模型备好（8.4.x，docs/FACE_V2.md 第 11.6 节）：模型闲 10 分钟会放掉，再用要先加载 1 秒多。
   * 只是提醒一声：不等回复、不管成没成（不走 api，免得连不上时把终端标成断网），认人照旧走 recordFace
   */
  const warmFace = useCallback(() => {
    void fetch('/api/canteen-terminal/face/warm', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined);
  }, []);

  /** 结果待确认的刷脸：确认作废（已经记上的回那一笔；没记上的作废，之后不会再记） */
  const settleFace = async (p: PendingFace) => {
    const key = `f${p.clientKey}`;
    try {
      const r = await api.post<CanteenFaceAbandon>(`/api/canteen-terminal/face/${p.clientKey}/abandon`, {});
      writeFacePending(readFacePending().filter((x) => x.clientKey !== p.clientKey));
      if (r.status === 'recorded') {
        put({ ...fromRow(r.checkin), key, at: p.at, message: `刷脸 · 可以开饭 · ${MEAL_LABELS[r.checkin.meal]}` });
        onRefresh();
      } else {
        put({ key, at: p.at, status: 'error', name: null, sub: '刷脸没登记上', message: '核对过了，这一笔刷脸没记上（已作废），以扫码为准' });
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onUnpaired();
      // 别的（断网、服务器出错、结果又不确定）：留着下次再作废
    }
  };

  // 核对中的：每 5 秒用原来的编号重发一次，直到有确定的结果
  useEffect(() => {
    const t = window.setInterval(() => {
      const faces = faceToSettle(readFacePending(), faceInFlight.current);
      if (faces.length) queue.current = queue.current.then(async () => void (await Promise.all(faces.map(settleFace))));
      const list = readPending();
      if (!list.length) return;
      queue.current = queue.current.then(async () => {
        for (const p of readPending()) if (!(await send(p))) break;
      });
    }, PENDING_RETRY_MS);
    return () => window.clearInterval(t);
    // send 每次渲染都是新的，但只用到稳定的 ref 与 setState：定时器只开一次
  }, []);

  const head = useScannerHead(
    (code) => {
      const at = Date.now();
      if (code === lastCode.current.code && at - lastCode.current.at < 3000) return;
      lastCode.current = { code, at };
      queue.current = queue.current.then(() => record(code));
    },
    () => {
      put(entryOf({ error: { code: 'CODE_INVALID', message: '这不是柚子饭堂的饭卡码' } }, serverNowMs()));
      say('fail');
    },
  );

  const [hero, ...rest] = entries;
  const okCount = entries.filter((e) => e.status === 'ok').length;
  const badCount = entries.filter((e) => e.status === 'fail' || e.status === 'error').length;
  const current = me.current;
  const window_ = current ? me.meals.find((m) => m.meal === current.meal) : null;

  return (
    <div
      className="flex h-full flex-col"
      onPointerDown={() => {
        // 浏览器要先点过屏幕才肯出声：点哪里都算
        voice.prime();
        head.grab();
      }}
    >
      {head.inputProps && <input {...head.inputProps} />}
      <header className="flex h-24 shrink-0 items-center gap-6 border-b border-line bg-card px-10">
        <ScanLine className="size-10 text-pine" />
        <div className="min-w-0">
          <p className="text-[30px] leading-tight font-bold" data-testid="terminal-name">
            柚子饭堂 · {me.terminal.name}
          </p>
          <p className="text-[18px] text-ink-2" data-testid="terminal-meal">
            {current && window_ ? `${MEAL_LABELS[current.meal]}开饭中 · ${mealWindowText(window_)} · 已有 ${me.counts[current.meal]} 人次` : '现在不是开饭时间'}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-6">
          <span className="text-[22px] font-semibold text-pine" data-testid="terminal-ok-count">
            成功 {okCount}
          </span>
          <span className="text-[22px] font-semibold text-clay" data-testid="terminal-bad-count">
            未通过 {badCount}
          </span>
          <span className="num flex items-center gap-2 text-[30px] font-bold">
            <Clock3 className="size-7 text-ink-3" />
            {timeOf(now)}
          </span>
          {/* 本机钟差一分钟以上：照旧按门店系统的钟走，提示一句让人把终端的自动对时打开（店主 2026-12-15） */}
          {skewText && (
            <span className="text-[18px] text-clay" data-testid="terminal-clock-skew">
              {skewText}
            </span>
          )}
          {voice.available && (
            <button
              type="button"
              onClick={() => voice.toggle()}
              className="tap relative flex size-14 items-center justify-center rounded-full border border-line"
              aria-label={voice.on ? '关掉播报' : '打开播报'}
              data-testid="terminal-voice"
            >
              {voice.on ? <Volume2 className="size-7" /> : <VolumeX className="size-7 text-ink-3" />}
            </button>
          )}
        </div>
      </header>

      {voice.on && voice.blocked && (
        <p className="shrink-0 bg-yuzu-soft py-3 text-center text-[20px] font-semibold" data-testid="terminal-sound-hint">
          点一下屏幕，打开语音播报（扫码、刷脸的结果才会念出来）
        </p>
      )}

      <div className="flex min-h-0 flex-1 gap-6 p-8">
        <main className="flex min-h-0 flex-1 flex-col gap-4">
          {!hero ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 rounded-3xl border-2 border-dashed border-line-strong text-center" data-testid="terminal-empty">
              <ScanLine className="size-24 text-ink-3" />
              <p className="text-[40px] font-bold">请把饭卡码对准下方的扫码窗口</p>
              <p className="text-[22px] text-ink-2">打开汤崎 WCP 员工小程序 → 柚子饭堂 → 饭卡码{me.face ? '；录过人脸的同事站到右边的摄像头前就行' : ''}</p>
            </div>
          ) : (
            <>
              <HeroRow entry={hero} />
              <ol className="min-h-0 flex-1 space-y-2 overflow-y-auto" data-testid="terminal-list">
                {rest.map((e) => (
                  <li
                    key={e.key}
                    className={cn('flex h-[72px] items-center gap-6 rounded-xl border border-l-8 border-line bg-card px-6', STATUS_STYLE[e.status].row)}
                    data-testid={`terminal-row-${e.status}`}
                  >
                    <span className="num w-28 text-[20px] text-ink-3">{timeOf(e.at)}</span>
                    <span className="w-56 truncate text-[26px] font-bold">{e.name ?? '—'}</span>
                    <span className="w-72 truncate text-[18px] text-ink-2">{e.sub}</span>
                    <span className="min-w-0 flex-1 truncate text-[18px] text-ink-2">{e.message}</span>
                    <span className={cn('rounded-full px-4 py-1 text-[18px] font-bold', STATUS_STYLE[e.status].badge)}>{STATUS_STYLE[e.status].label}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </main>
        {me.face && <FacePanel busy={faceBusy} open={!!current} closedText={closedTextOf(me.meals, storeMinuteOfDay(now))} onFrames={recordFace} onSay={say} onWarm={warmFace} />}
      </div>
    </div>
  );
}

/** 最新的一笔：放大在名单最上面（成功绿、未通过红、已打过黄、没登记上橙） */
function HeroRow({ entry }: { entry: ScanEntry }) {
  const s = STATUS_STYLE[entry.status];
  const good = entry.status === 'ok';
  return (
    <section className={cn('flex h-[220px] shrink-0 items-center gap-10 rounded-3xl px-12', s.hero)} data-testid="terminal-latest" data-status={entry.status}>
      {good || entry.status === 'already' ? (
        <CheckCircle2 className="size-28 shrink-0" />
      ) : entry.status === 'pending' ? (
        <Clock3 className="size-28 shrink-0" />
      ) : (
        <CircleAlert className="size-28 shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-[76px] leading-none font-black" data-testid="terminal-latest-title">
          {entry.name ?? (entry.status === 'fail' ? '未识别到汤崎身份' : entry.status === 'pending' ? '正在核对' : '没登记上')}
        </p>
        <p className="mt-4 truncate text-[26px] font-semibold opacity-90">
          {/* 认不出人时大字已经写了「未识别到汤崎身份」，这一行只写原因 */}
          {[entry.name ? entry.sub : null, entry.message].filter(Boolean).join(' · ')}
        </p>
      </div>
      <div className="text-right">
        <p className="text-[56px] leading-none font-black">{good ? '可以开饭' : s.label}</p>
        <p className="num mt-3 text-[22px] opacity-80">{timeOf(entry.at)}</p>
      </div>
    </section>
  );
}
