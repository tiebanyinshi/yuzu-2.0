// 新版一线页面共用的「认刷卡」（需求方 2026-12-01：「新版里所有敲手牌号的地方都认刷卡。如果是重复手牌号则不二次读取；
// 如果是多个手牌号则根据页面需求读取，比如发牌台的男女手牌数量框里只读取滴卡数量，然后旁边的接待单里读取手牌号」）。
//
// 为什么不直接用旧版的 TagCardInput：新版五页（收银台、发卡台、房态、点单、钟房）整页只有一个命令框（发卡台是底部几个数量框），
// 光标一直在框里，页面自己在 window 上收按键；读卡器打进来的卡号先被页面当成敲的字收进框里，回车再跑页面自己的动作——
// 需求方截图里男宾数量框只收了前 6 位「000777」，回车提示「没有牌号 000777，不在号段里」。所以这里：
//   · 在 window 的捕获阶段收按键（抢在页面自己的按键处理、React 的 onKeyDown 之前），输入框里、输入框外都认；
//   · 按按键间隔认读卡器（照 TagCardInput 的 onKeyDown、@shared/devices 的 createWedgeRecognizer：很快、以回车结束），
//     认出来的那一次回车 preventDefault + stopPropagation，页面原来的回车动作不跑；
//   · 读卡器打进框里的字恢复成滴卡前的内容：一串很快的按键开头时先记下（页面给 snapshot / restore；光标在输入框里时
//     另把那个框的 DOM 值也记下、恢复），框有 maxLength、只收数字也一样恢复；
//   · 本机设备服务（桥）报的读卡也收（照 useCardReader）；
//   · 认出一张卡：先按芯片号查绑定（resolveScan），查到了就当这张手牌号交给页面（等于店员敲了这个牌号，按这一页敲牌号的规矩走）；
//     没绑定、而这串本身像牌号的（扫了印着牌号的码）才当牌号；都不是写清「这张卡没绑手牌」；
//   · 同一次操作（一张接待单、一次结账……由页面给 opKey）里再滴同一张，不回调页面，只提示「A8071 本次已刷」。
// 多张怎么读由页面定（发卡台：数量框只记张数、接待单列牌号；收银台：别组的牌「加入本单」）——这里只把一张一张的牌号交出去。
// 手输照旧一直能用：人敲的字按键间隔慢，不会被认成刷卡。

import { useEffect, useRef } from 'react';
import { WEDGE_MAX_GAP_MS, WEDGE_MIN_LENGTH } from '@shared/devices';
import { TAG_CODE_PATTERN } from '@shared/frontdesk';
import { resolveScan, type ScanResolution, type TagByCard, type TagCardFound } from '@shared/frontdesk-risk';
import { masterTagLabel, type MasterTagBrief } from '@shared/master-tags';
import { toHalfWidth } from '@shared/halfwidth';
import { errorMessage } from '../../lib/api';
import { isTypingTarget } from '../../lib/utils';
import { useTerminalBridge, useTerminalState } from '../devices/terminal';
import { lookupCard, type CardMessage } from '../frontdesk/TagCardInput';

export type { CardMessage };

// ───────────── 认读卡器（纯逻辑，不依赖 React 与 DOM） ─────────────

/**
 * 慢的读卡器：有的 USB 读卡器字符间隔 60–100 毫秒（走查时 Playwright delay 80 模拟），超过柚子原来的 50 毫秒。
 * 只放宽给长的一串（至少 8 位：芯片号是 8 位十六进制或 10 位十进制），短的一串（印着牌号的码、4–7 位）仍要 50 毫秒以内，
 * 人手快敲一个牌号再回车不会被当成刷卡。
 */
export const SWIPE_SLOW_GAP_MS = 120;
export const SWIPE_SLOW_MIN_LENGTH = 8;

/** 读卡器只打可见的 ASCII（与 @shared/devices 的读卡报文一样，1–64 位） */
const SWIPE_CODE_RE = /^[\x21-\x7e]{1,64}$/;

/** 喂给识别器的一次按键（从 KeyboardEvent 取；测的时候直接造） */
export interface SwipeKey {
  /** KeyboardEvent.key */
  key: string;
  /** 毫秒时间（KeyboardEvent.timeStamp） */
  at: number;
  /** 按住不放的自动重复：人按的，不算 */
  repeat?: boolean;
  /** 按着 Ctrl / ⌘ / Alt：快捷键，不算 */
  modifier?: boolean;
  /** 输入法正在组字：不算 */
  composing?: boolean;
}

export interface SwipeStep {
  /** 这一下是一串的开头：页面现在的样子要记下来（读卡器打完以后恢复成它） */
  start: boolean;
  /** 这一下是读卡器的回车：认出来的那一串（卡号或印着的牌号）；不是为 null */
  code: string | null;
  /**
   * 这一下已经能断定是读卡器在打（一串里第 4 个字起、字与字的间隔都在 50 毫秒以内——人手敲不出来，两个键连按的
   * 「滚键」也只有两三个字）：调用方把它拦下，不让页面收（不进框、不触发页面的快捷键）；前三个字页面已经收了，回车时恢复。
   * 拦下过的一串后面跟着回车（120 毫秒以内）一定认作刷卡，不会把拦下的字丢掉又把回车交给页面
   */
  hold: boolean;
}

export interface SwipeRecognizerOptions {
  /** 快的一串：字符间隔不超过（默认 50 毫秒，同 WEDGE_MAX_GAP_MS） */
  fastGapMs?: number;
  /** 快的一串至少几位（默认 4，同 WEDGE_MIN_LENGTH） */
  fastMinLength?: number;
  /** 慢的一串：字符间隔不超过（默认 120 毫秒） */
  slowGapMs?: number;
  /** 慢的一串至少几位（默认 8） */
  slowMinLength?: number;
  /** 部分读卡器在首字符后或发送结束回车前有额外停顿；串内其他间隔仍按原门槛。 */
  firstGapMs?: number;
  enterGapMs?: number;
}

/**
 * 按按键间隔认读卡器（与 createWedgeRecognizer 同一个认法，多认一档慢的读卡器，并告诉调用方一串从哪开始）：
 * 很短时间内连续打进来、以回车结束的一串认作一次刷卡；不带回车的不算（读卡器都设成带回车），人手敲的间隔慢，不算。
 */
export function createSwipeRecognizer(opts: SwipeRecognizerOptions = {}) {
  const fastGap = opts.fastGapMs ?? WEDGE_MAX_GAP_MS;
  const fastMin = opts.fastMinLength ?? WEDGE_MIN_LENGTH;
  const slowGap = Math.max(fastGap, opts.slowGapMs ?? SWIPE_SLOW_GAP_MS);
  const slowMin = opts.slowMinLength ?? SWIPE_SLOW_MIN_LENGTH;
  let buffer = '';
  /** 这一串里字与字之间最长的一次间隔（不含回车） */
  let widest = 0;
  /** 这一串开始了没有（Shift 也算开头：读卡器打大写字母先按 Shift） */
  let began = false;
  let last = -Infinity;
  const reset = () => {
    buffer = '';
    widest = 0;
    began = false;
  };
  const none: SwipeStep = { start: false, code: null, hold: false };
  return {
    feed(k: SwipeKey): SwipeStep {
      const gap = k.at - last;
      last = k.at;
      let maxGap = slowGap;
      if (k.key === 'Enter' && buffer.length >= slowMin) maxGap = opts.enterGapMs ?? slowGap;
      else if (k.key.length === 1 && buffer.length === 1) maxGap = opts.firstGapMs ?? slowGap;
      if (gap > maxGap) reset();
      if (k.modifier || k.composing || k.repeat) {
        reset();
        return none;
      }
      if (k.key === 'Enter') {
        // 结束回车须在允许的间隔内；字符之间的速度仍单独判断。
        // 长的一串（芯片号）慢的读卡器也认；短的一串（印着的牌号）字与字要快
        const code = buffer;
        const ok = SWIPE_CODE_RE.test(code) && (code.length >= slowMin || (widest <= fastGap && code.length >= fastMin));
        reset();
        return { start: false, code: ok ? code : null, hold: false };
      }
      if (k.key === 'Shift' || k.key.length === 1) {
        const start = !began;
        if (began) widest = Math.max(widest, gap);
        began = true;
        // 8.2.27：输入法全角时读卡器打进来的是全角数字，按半角收
        if (k.key !== 'Shift') buffer += toHalfWidth(k.key);
        return { start, code: null, hold: widest <= fastGap && buffer.length >= fastMin };
      }
      // 退格、方向键、Tab……：人在改，不是读卡器
      reset();
      return none;
    },
    reset() {
      reset();
      last = -Infinity;
    },
  };
}

/**
 * 认读卡器，并在认出来时把页面恢复成这一串开头时的样子：一串开头时 snapshot()，读卡器的回车时 restore(记下的)。
 * 键盘式读卡器的字不能先拦下来（打到回车才知道是读卡器），只能先让页面收进去、回车时再恢复。
 */
export function createSwipeCatcher<S>(cfg: { snapshot: () => S; restore: (s: S) => void; recognizer?: SwipeRecognizerOptions }) {
  const rec = createSwipeRecognizer(cfg.recognizer);
  let saved: { s: S } | null = null;
  return {
    /** 喂一次按键；认出一次刷卡时已经恢复好，code 为那一串；hold 为这一下该拦下（见 SwipeStep） */
    feed(k: SwipeKey): { code: string | null; hold: boolean } {
      const step = rec.feed(k);
      if (step.start) saved = { s: cfg.snapshot() };
      if (step.code === null) return { code: null, hold: step.hold };
      if (saved) cfg.restore(saved.s);
      saved = null;
      return { code: step.code, hold: true };
    },
    reset() {
      rec.reset();
      saved = null;
    },
  };
}

// ───────────── 输入框的内容：记下、恢复 ─────────────

/** 输入框（测的时候造一个有 value、dispatchEvent 的对象就行） */
export interface FieldLike {
  value: string;
  selectionStart?: number | null;
  selectionEnd?: number | null;
  setSelectionRange?: (start: number, end: number) => void;
  dispatchEvent?: (e: Event) => boolean;
}
export interface FieldSnapshot {
  el: FieldLike;
  value: string;
  selStart: number | null;
  selEnd: number | null;
}

export function snapshotField(el: FieldLike): FieldSnapshot {
  let selStart: number | null = null;
  let selEnd: number | null = null;
  try {
    selStart = el.selectionStart ?? null;
    selEnd = el.selectionEnd ?? null;
  } catch {
    /* type=number 等不支持选区 */
  }
  return { el, value: el.value, selStart, selEnd };
}

/**
 * 把输入框恢复成记下的内容。受控输入框（React）直接改 value 不会触发 onChange，页面的状态还是读卡器打的字；
 * 所以用原型上的 value 写法改、再发一次 input 事件，React 的 onChange 收到原来的内容（页面过滤、转大写照常跑）。
 */
export function restoreField(snap: FieldSnapshot): void {
  const { el } = snap;
  if (el.value !== snap.value) {
    const proto = Object.getPrototypeOf(el) as object | null;
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
    if (setter) setter.call(el, snap.value);
    else el.value = snap.value;
    el.dispatchEvent?.(new Event('input', { bubbles: true }));
  }
  if (snap.selStart !== null && snap.selEnd !== null) {
    try {
      el.setSelectionRange?.(snap.selStart, snap.selEnd);
    } catch {
      /* 不支持选区的框 */
    }
  }
}

/**
 * 把一串字插回输入框的光标处（照 restoreField 的写法：原型上的 value 写法加一次 input 事件，受控框的 onChange 收得到）。
 * 用于「先拦下、结果不是读卡器」的字：人手敲得很快（每个字 50 毫秒以内）又没按回车，拦下的字要还给输入框。
 */
export function insertIntoField(el: FieldLike, text: string): void {
  if (!text) return;
  const v = el.value;
  let start = v.length;
  let end = v.length;
  try {
    start = el.selectionStart ?? v.length;
    end = el.selectionEnd ?? v.length;
  } catch {
    /* 不支持选区的框：接在最后 */
  }
  const next = v.slice(0, start) + text + v.slice(end);
  const proto = Object.getPrototypeOf(el) as object | null;
  const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
  if (setter) setter.call(el, next);
  else el.value = next;
  el.dispatchEvent?.(new Event('input', { bubbles: true }));
  try {
    el.setSelectionRange?.(start + text.length, start + text.length);
  } catch {
    /* 不支持选区的框 */
  }
}

// ───────────── 同一次操作里刷过的 ─────────────

/** 页面给了 isDuplicate 时，自己再记多久（防读卡器一次滴卡报两遍、页面状态还没跟上） */
export const SWIPE_RECENT_MS = 3_000;

/**
 * 这一次操作里已经刷过的牌号。opKey（一张接待单、一次结账……）变了就清空。
 * 页面删掉了单里的一张牌时调 forget，再刷那张就能再读。
 */
export function createSwipeLedger() {
  let opKey: unknown = undefined;
  const seen = new Map<string, number>();
  return {
    /** 对上这一次操作：键变了就清空 */
    sync(key: unknown) {
      if (!Object.is(key, opKey)) {
        opKey = key;
        seen.clear();
      }
    },
    /** 刷过没有；给了 withinMs 时只看这么久以内刷的 */
    has(code: string, now: number, withinMs?: number): boolean {
      const at = seen.get(code);
      if (at === undefined) return false;
      return withinMs === undefined || now - at <= withinMs;
    },
    add(code: string, now: number) {
      seen.set(code, now);
    },
    forget(code: string) {
      seen.delete(code);
    },
    clear() {
      seen.clear();
    },
    list(): string[] {
      return [...seen.keys()];
    },
  };
}
export type SwipeLedger = ReturnType<typeof createSwipeLedger>;

// ───────────── 一张卡认成什么 ─────────────

/** 刷到的一张牌，交给页面按「敲了这个牌号」处理 */
export interface DeskCardHit {
  /** 牌号（大写） */
  code: string;
  /** 按芯片号查到的（手牌、现在的状态、在店的来访）；没绑定、这一串本身是牌号的（扫了印着牌号的码）为 null */
  found: TagCardFound | null;
  /** 读卡器给的原样那一串 */
  raw: string;
  /** bridge 本机设备服务报的；keyboard 键盘式读卡器、扫码枪打进来的 */
  via: 'bridge' | 'keyboard';
}

export const SWIPE_TEXT = {
  unbound: '这张卡没绑手牌：请在后台「手牌与前台 → 手牌池」绑定，这一次先手输牌号',
  master: (label: string) => `这是万能卡 ${label}，专用于开启全部锁柜，不能当客人手牌使用`,
  unreadable: '没读到卡（卡号不完整），请再刷一次，或手输牌号',
  failed: (e: unknown) => `查不到这张卡（${errorMessage(e)}），请手输牌号`,
  duplicate: (code: string) => `${code} 本次已刷`,
  bridgeError: (v: string) => `没读到卡（${v}），请再刷一次，或手输牌号`,
  problem: (p: string) => `${p}；可以换一张牌再刷，或手输牌号`,
} as const;

export interface DeskMasterCardHit {
  cardUid: string;
  masterTag: MasterTagBrief;
  raw: string;
  via: DeskCardHit['via'];
}

export type SwipeOutcome = { kind: 'hit'; hit: DeskCardHit } | { kind: 'master'; hit: DeskMasterCardHit } | { kind: 'message'; message: CardMessage };

/** resolveScan 的结果写成页面要的：一张牌，一张万能卡，或给店员看的一句话 */
export function swipeOutcome(r: ScanResolution, raw: string, via: DeskCardHit['via']): SwipeOutcome {
  if (r.kind === 'card') return { kind: 'hit', hit: { code: r.found.tag.code, found: r.found, raw, via } };
  if (r.kind === 'master') return { kind: 'master', hit: { cardUid: r.cardUid, masterTag: r.masterTag, raw, via } };
  if (r.kind === 'tag') return { kind: 'hit', hit: { code: r.code, found: null, raw, via } };
  if (r.kind === 'unbound') return { kind: 'message', message: { tone: 'error', text: SWIPE_TEXT.unbound } };
  if (r.kind === 'unreadable') return { kind: 'message', message: { tone: 'error', text: SWIPE_TEXT.unreadable } };
  return { kind: 'message', message: { tone: 'error', text: SWIPE_TEXT.failed(r.error) } };
}

/**
 * 一张卡从头到尾（不含交给页面）：先按芯片号查绑定，没绑定且像牌号的（只有键盘式来的）当牌号；
 * 再看这一次操作里刷过没有、页面的 check 让不让用。
 */
export async function resolveDeskSwipe(
  raw: string,
  via: DeskCardHit['via'],
  ctx: {
    lookup: (uid: string) => Promise<TagByCard>;
    isTagCode: (code: string) => boolean;
    ledger: SwipeLedger;
    /** 这一次操作的键：查完芯片号以后再对一遍（查的时候页面可能已经换了一单） */
    opKey?: () => unknown;
    isDuplicate?: (code: string) => boolean;
    check?: (found: TagCardFound) => CardMessage | string | null;
    now: () => number;
  },
): Promise<SwipeOutcome> {
  const out = swipeOutcome(await resolveScan(raw, { lookup: ctx.lookup, isTagCode: ctx.isTagCode, tagFallback: via === 'keyboard' }), raw, via);
  if (out.kind !== 'hit') return out;
  const { code, found } = out.hit;
  if (ctx.opKey) ctx.ledger.sync(ctx.opKey());
  const dup = ctx.isDuplicate ? ctx.isDuplicate(code) || ctx.ledger.has(code, ctx.now(), SWIPE_RECENT_MS) : ctx.ledger.has(code, ctx.now());
  if (dup) return { kind: 'message', message: { tone: 'warn', text: SWIPE_TEXT.duplicate(code) } };
  const problem = found && ctx.check ? ctx.check(found) : null;
  if (problem) return { kind: 'message', message: typeof problem === 'string' ? { tone: 'error', text: SWIPE_TEXT.problem(problem) } : problem };
  return out;
}

/** 这一下按键交不交给识别器：旧版的牌号框（TagCardInput 自己收）、弹窗里（弹窗自己的部件收）、标了 data-no-swipe 的不收 */
export function defaultSwipeTarget(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el || typeof el.closest !== 'function') return true;
  return !el.closest('[data-tag-input], [data-no-swipe], [role="dialog"], [role="alertdialog"]');
}

// ───────────── 钩子 ─────────────

export interface DeskCardSwipeOptions<S = unknown> {
  /** 收不收读卡。关掉时键盘式读卡器的字照常进页面（与没接一样） */
  active: boolean;
  /**
   * 页面就地问一句要输别的（输金额、输原因）时给一句话：读卡器打的字照样恢复、回车照样拦下，不读这张卡，只提示这句话
   * （例如「正在输金额，刷卡没有读；先回车或 Esc 结束这一步」）。不给（或空）时照常读
   */
  paused?: string | null;
  /**
   * paused 时读卡器打的这一串页面自己要不要：收下的返回 true，不再提示 paused 那句话
   * （收银台收款中扫码盒扫到小程序会员码：改用会员储值收，亮会员码结账第二批 LM12）
   */
  onPaused?: (raw: string) => boolean;
  /**
   * 刷到一张牌（已过去重、check）：按这一页敲了这个牌号的规矩处理。返回 false（或 Promise<false>）表示没收下
   * （例如页面说了不能发的原因），这张不记作「本次已刷」，换好以后再刷还能读
   */
  onTag: (hit: DeskCardHit) => void | boolean | Promise<void | boolean>;
  /** 刷到万能卡手牌时的专属回调（如柜况页应急刷开任意锁柜）；未传时提示不能当客人手牌使用 */
  onMasterTag?: (hit: DeskMasterCardHit) => void | Promise<void>;
  /** 没绑定、读不出、查不到、本次已刷、check 不让用、paused 的那句话；页面决定放哪（「刚刚」、右下问句或 toast） */
  onMessage: (message: CardMessage) => void;
  /** 按芯片号查手牌；默认前台的 /api/frontdesk/tags/by-card，点单等用餐厅的 /api/dining/tags/by-card */
  lookup?: (uid: string) => Promise<TagByCard>;
  /** 没绑定时这一串算不算牌号（扫了印着牌号的码）；默认按牌号的格式。页面有手牌池的，传「池里有这张」更稳 */
  isTagCode?: (code: string) => boolean;
  /** 这一次操作的键（接待单、结账单的编号……）：变了就清空已刷的 */
  opKey?: unknown;
  /** 同一处读卡会有不同用途时，入队、出队和回包都要是同一步。opKey 只管去重，有的页面连刷时它会变。 */
  swipeScope?: () => string;
  /** 页面自己判断重复（例如收银台：这张牌已经在这一单里）；给了以后以它为准，这里另外只防 3 秒内同一张报两遍 */
  isDuplicate?: (code: string) => boolean;
  /** 按芯片号查到的牌这里能不能用（发卡台用 cardProblem）：能用返回 null；字符串按原因（error）显示 */
  check?: (found: TagCardFound) => CardMessage | string | null;
  /** 一串很快的按键开头时页面现在的样子（例如发卡台的男 / 女数量 buf）；光标在输入框里时框的 DOM 值另外自动记下 */
  snapshot?: () => S;
  /** 读卡器打完以后恢复成 snapshot 记下的样子（例如 setBuf(记下的)） */
  restore?: (saved: S) => void;
  /** 这一下按键收不收（默认 defaultSwipeTarget）：页面还有别的框不该认刷卡的，在这里排除，或给那个框标 data-no-swipe */
  accept?: (target: EventTarget | null) => boolean;
  /** 识别的间隔、位数（一般不用给） */
  recognizer?: SwipeRecognizerOptions;
}

export interface DeskCardSwipe {
  /** 当一张卡读一次（页面自己拿到一串卡号时用，例如手敲进来的不是牌号）；via 默认 keyboard */
  read: (raw: string, via?: DeskCardHit['via']) => void;
  /** 单里删掉了这张牌：再刷能再读 */
  forget: (code: string) => void;
  /** 清空这一次已刷的（换了 opKey 会自己清） */
  reset: () => void;
}

const isField = (t: EventTarget | null): t is HTMLInputElement | HTMLTextAreaElement => isTypingTarget(t) && ((t as HTMLElement).tagName === 'INPUT' || (t as HTMLElement).tagName === 'TEXTAREA');

/**
 * 新版页面认刷卡：键盘式读卡器（输入框里、外都认）与本机桥报的读卡。整页挂一个；回调、snapshot 等都用最新的（不用放进依赖）。
 * 认出来的一张卡依次处理（上一张交给页面以后才处理下一张），同一次滴卡报两遍也只读一遍。
 */
export function useDeskCardSwipe<S = unknown>(opts: DeskCardSwipeOptions<S>): DeskCardSwipe {
  const latest = useRef(opts);
  latest.current = opts;
  const ledger = useRef<SwipeLedger | null>(null);
  ledger.current ??= createSwipeLedger();
  const queue = useRef<Promise<void>>(Promise.resolve());

  const session = useRef(0);
  const handle = async (raw: string, via: DeskCardHit['via'], started: number, scope: string | undefined) => {
    const accepts = () => {
      const o = latest.current;
      if (!o.active || started !== session.current) return false;
      if (scope === o.swipeScope?.()) return true;
      o.onMessage({ tone: 'warn', text: '操作已切换，请重新刷卡' });
      return false;
    };
    if (!accepts()) return;
    const o = latest.current;
    const book = ledger.current!;
    book.sync(o.opKey);
    if (o.paused) return o.onPaused?.(raw) ? undefined : o.onMessage({ tone: 'warn', text: o.paused });
    const out = await resolveDeskSwipe(raw, via, {
      lookup: o.lookup ?? lookupCard,
      isTagCode: o.isTagCode ?? ((c) => TAG_CODE_PATTERN.test(c)),
      ledger: book,
      // 查芯片号要等服务器，查完时页面可能已经换了一单、单里多了牌：去重、check 按查完时最新的判断
      opKey: () => latest.current.opKey,
      isDuplicate: o.isDuplicate && ((c) => (latest.current.isDuplicate ?? o.isDuplicate!)(c)),
      check: o.check && ((f) => (latest.current.check ?? o.check!)(f)),
      now: () => Date.now(),
    });
    if (!accepts()) return;
    const now = latest.current;
    if (out.kind === 'message') return now.onMessage(out.message);
    if (out.kind === 'master') {
      if (now.onMasterTag) {
        try {
          await now.onMasterTag(out.hit);
        } catch {
          /* 页面自己消化提示 */
        }
      } else {
        now.onMessage({ tone: 'warn', text: SWIPE_TEXT.master(masterTagLabel(out.hit.masterTag)) });
      }
      return;
    }
    let taken: void | boolean = undefined;
    try {
      taken = await now.onTag(out.hit);
    } catch {
      taken = false;
    }
    if (taken !== false) book.add(out.hit.code, Date.now());
  };
  const read = (raw: string, via: DeskCardHit['via'] = 'keyboard') => {
    // 同一串连刷，第二张在等第一张时，页面也可能已经到了另一步。
    const started = session.current;
    const scope = latest.current.swipeScope?.();
    queue.current = queue.current.then(() => handle(raw, via, started, scope)).catch(() => undefined);
  };

  // 本机设备服务（桥）报的读卡：只认打开之后的新事件（照 TagCardInput 的 useCardReader）。
  // 只在这台机器选了终端时才连桥（和门店外壳的 TerminalBridgeRunner 一样）：没选终端的机器（含验收用的浏览器）
  // 不去连 ws://127.0.0.1（没有桥的机器连不上，每开一次白连一次；8.3.43 起页面的 CSP 放行了默认的桥地址）；键盘模式的读卡器不受影响
  const terminalState = useTerminalState();
  useTerminalBridge(opts.active && !!terminalState.terminal);
  const events = terminalState.events;
  const seenEvent = useRef<string | null>(events[0]?.id ?? null);
  useEffect(() => {
    const e = events[0];
    if (!e || e.id === seenEvent.current) return;
    seenEvent.current = e.id;
    if (!latest.current.active || e.source !== 'bridge') return;
    if (e.type === 'card') read(e.value, 'bridge');
    else if (e.type === 'error') latest.current.onMessage({ tone: 'error', text: SWIPE_TEXT.bridgeError(e.value) });
    // read 与回调都读 ref，只跟着新事件跑
  }, [events]);

  // 键盘式读卡器：window 捕获阶段，抢在页面自己的按键处理之前
  useEffect(() => {
    if (!opts.active) return;
    /** 这一下按键落在哪（catcher 在一串开头时同步调 snapshot，那时读它） */
    let target: EventTarget | null = null;
    const catcher = createSwipeCatcher<{ page: S | undefined; field: FieldSnapshot | null }>({
      // 光标在输入框里时，那个框的 DOM 值也记下：页面没给 snapshot / restore 的受控框也能恢复
      snapshot: () => ({ page: latest.current.snapshot?.(), field: isField(target) ? snapshotField(target) : null }),
      restore: (saved) => {
        if (saved.field) restoreField(saved.field);
        const r = latest.current.restore;
        if (r && saved.page !== undefined) r(saved.page);
      },
      recognizer: latest.current.recognizer,
    });
    /**
     * 拦下的字（光标在输入框里时）：读卡器的回车来了就随这一串一起恢复掉；
     * 等不到回车（人手敲得很快、没按回车，或接着敲慢了、按了退格方向键）就原样插回那个框，不丢字
     */
    let held: { el: HTMLInputElement | HTMLTextAreaElement; text: string } | null = null;
    /** 光标不在输入框里时拦下的键（发卡台的数量框、点单页焦点在页面上时）：等不到回车就按原样重发给页面 */
    let heldKeys: { target: EventTarget; keys: string[] } | null = null;
    let replaying = false;
    let heldTimer: ReturnType<typeof setTimeout> | null = null;
    const releaseDelay = Math.max(SWIPE_SLOW_GAP_MS, latest.current.recognizer?.enterGapMs ?? 0) + 30;
    const stopTimer = () => {
      if (heldTimer !== null) clearTimeout(heldTimer);
      heldTimer = null;
    };
    const release = () => {
      stopTimer();
      const h = held;
      held = null;
      if (h && h.el.isConnected) insertIntoField(h.el, h.text);
      const k = heldKeys;
      heldKeys = null;
      if (k) {
        replaying = true;
        try {
          for (const key of k.keys) (k.target as Node & EventTarget).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        } finally {
          replaying = false;
        }
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (replaying) return;
      if (!(latest.current.accept ?? defaultSwipeTarget)(e.target)) return;
      target = e.target;
      const { code, hold } = catcher.feed({ key: e.key, at: e.timeStamp, repeat: e.repeat, modifier: e.ctrlKey || e.metaKey || e.altKey, composing: e.isComposing || e.key === 'Process' });
      target = null;
      if (code === null) {
        // 已经断定是读卡器在打：后面的字不进页面（数量框不会只收 6 位、数字键快捷键不会被读卡器按到）
        if (hold) {
          e.preventDefault();
          e.stopPropagation();
          if (e.key.length === 1 && isField(e.target)) {
            if (!held || held.el !== e.target) {
              release();
              held = { el: e.target, text: '' };
            }
            held.text += e.key;
            stopTimer();
            heldTimer = setTimeout(release, releaseDelay);
          } else if (e.key.length === 1 && e.target) {
            if (!heldKeys || heldKeys.target !== e.target) {
              release();
              heldKeys = { target: e.target, keys: [] };
            }
            heldKeys.keys.push(e.key);
            stopTimer();
            heldTimer = setTimeout(release, releaseDelay);
          }
          return;
        }
        // 这一串不是读卡器（慢下来了、退格方向键、回车但不像卡号）：先把拦下的字还给输入框，这一下按键再照常进页面
        release();
        return;
      }
      // 这一次回车是读卡器打的，不是人按的「确认」：页面原来的回车动作（例如「没有牌号」）不跑；拦下的字随这一串恢复掉
      stopTimer();
      held = null;
      heldKeys = null;
      e.preventDefault();
      e.stopPropagation();
      read(code, 'keyboard');
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      session.current += 1;
      window.removeEventListener('keydown', onKey, true);
      release();
    };
  }, [opts.active]);

  return {
    read,
    forget: (code) => ledger.current?.forget(code),
    reset: () => ledger.current?.clear(),
  };
}
