// 新版一线页面共用的「认刷卡」（src/client/features/frontline/deskCard.ts，需求方 2026-12-01）：
// 认键盘式读卡器（快、慢、带不带回车、人手敲）、读卡器打进框里的字恢复成原来的、同一次操作重复刷不再读、换一单清空、
// 先查芯片号绑定，没绑定且像牌号的才当牌号。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import type { TagByCard, TagCardFound } from '../src/shared/frontdesk-risk';
import {
  SWIPE_TEXT,
  createSwipeCatcher,
  createSwipeLedger,
  createSwipeRecognizer,
  defaultSwipeTarget,
  insertIntoField,
  resolveDeskSwipe,
  restoreField,
  snapshotField,
  type SwipeKey,
} from '../src/client/features/frontline/deskCard';

/** 一串按键：每个字隔 gap 毫秒，最后可带回车 */
const keys = (text: string, gap: number, opts: { enter?: boolean; from?: number; enterGap?: number } = {}): SwipeKey[] => {
  let at = opts.from ?? 1_000;
  const out: SwipeKey[] = [...text].map((key) => ({ key, at: (at += gap) }));
  if (opts.enter !== false) out.push({ key: 'Enter', at: (at += opts.enterGap ?? gap) });
  return out;
};
const run = (ks: SwipeKey[], rec = createSwipeRecognizer()) => ks.map((k) => rec.feed(k));
const codeOf = (ks: SwipeKey[]) => run(ks).at(-1)?.code ?? null;

const tag = (code: string, over: Partial<TagCardFound> = {}): TagCardFound => ({
  found: true,
  cardUid: '0007779411',
  tag: { id: 1, code, zone: 'male', kind: 'normal', vipLevel: null, locked: false, lockReason: null, active: true },
  state: 'free',
  visit: null,
  ...over,
});

it('房态的长卡允许首位和结束回车停顿，仍按原速度区分人手输入', () => {
  const reader = () => createSwipeRecognizer({ firstGapMs: 220, enterGapMs: 220 });
  const events = keys('1357924680', 95, { enterGap: 140 });
  for (const event of events.slice(1)) event.at += 85;
  expect(run(events, reader()).at(-1)?.code).toBe('1357924680');
  expect(run(keys('1357924680', 150), reader()).at(-1)?.code).toBeNull();
  expect(run(keys('Q381', 40, { enterGap: 180 }), reader()).at(-1)?.code).toBeNull();
});

describe('认键盘式读卡器', () => {
  it('快的读卡器（每字 8 毫秒，带回车）认作一次刷卡', () => {
    expect(codeOf(keys('0007779411', 8))).toBe('0007779411');
  });

  it('慢的读卡器（每字 80–100 毫秒）：长的一串（≥ 8 位）也认', () => {
    expect(codeOf(keys('0007779411', 80))).toBe('0007779411');
    expect(codeOf(keys('04A1B2C3', 100))).toBe('04A1B2C3');
  });

  it('短的一串（印着的牌号）要快才认；慢的短串是人敲的', () => {
    expect(codeOf(keys('A8071', 10))).toBe('A8071');
    expect(codeOf(keys('A8071', 80))).toBeNull();
  });

  it('拦下过的一串后面的回车（120 毫秒以内）一定认作刷卡', () => {
    expect(codeOf(keys('A8071', 8, { enterGap: 100 }))).toBe('A8071');
  });

  it('不带回车的不算；回车前停顿久了也不算', () => {
    const steps = run(keys('0007779411', 8, { enter: false }));
    expect(steps.every((s) => s.code === null)).toBe(true);
    expect(codeOf(keys('0007779411', 8, { enterGap: 400 }))).toBeNull();
  });

  it('人手敲的（间隔 200 毫秒）不算，太短的（< 4 位）不算', () => {
    expect(codeOf(keys('0007779411', 200))).toBeNull();
    expect(codeOf(keys('12', 5))).toBeNull();
  });

  it('中间有一处停顿：从停顿以后重新算一串', () => {
    // 人先敲了个 3，过一会儿再滴卡：认出来的只是卡号
    const ks = [{ key: '3', at: 100 }, ...keys('0007779411', 8, { from: 2_000 })];
    expect(codeOf(ks)).toBe('0007779411');
  });

  it('退格、方向键、Ctrl 组合键、按住不放、输入法组字都打断', () => {
    // 打断以后剩下的「11」太短，不算；整串卡号也认不出
    const base = keys('0007779411', 8);
    const broken = (k: Partial<SwipeKey>) => [...base.slice(0, 7), { ...base[7]!, ...k }, ...base.slice(8)];
    expect(codeOf(broken({ key: 'Backspace' }))).toBeNull();
    expect(codeOf(broken({ modifier: true }))).toBeNull();
    expect(codeOf(broken({ repeat: true }))).toBeNull();
    expect(codeOf(broken({ composing: true }))).toBeNull();
  });

  it('全角数字按半角收；Shift（打大写字母）不打断', () => {
    expect(codeOf(keys('０００７７７９４１１', 8))).toBe('0007779411');
    const ks: SwipeKey[] = [
      { key: 'Shift', at: 10 },
      { key: 'A', at: 15 },
      { key: '8', at: 20 },
      { key: '0', at: 25 },
      { key: '7', at: 30 },
      { key: '1', at: 35 },
      { key: 'Enter', at: 40 },
    ];
    expect(codeOf(ks)).toBe('A8071');
  });

  it('告诉调用方一串从哪开始（只在开头那一下）', () => {
    const steps = run(keys('0007779411', 8));
    expect(steps.map((s) => s.start)).toEqual([true, ...Array(9).fill(false), false]);
  });

  it('快的一串第 4 个字起断定是读卡器（hold）；人手几个键连按（滚键，间隔 30 毫秒）不拦', () => {
    expect(run(keys('0007779411', 8)).map((s) => s.hold)).toEqual([false, false, false, ...Array(7).fill(true), false]);
    expect(run(keys('123', 30, { enter: false })).some((s) => s.hold)).toBe(false);
    expect(run(keys('0007779411', 80)).some((s) => s.hold)).toBe(false);
  });
});

describe('读卡器打进来的字恢复成原来的', () => {
  /** 照发卡台的男宾数量框：只收数字、最多 6 位（需求方截图里只收了「000777」） */
  const box = (initial: string) => {
    let value = initial;
    /** 页面收到的按键（拦下的不算） */
    const seen: string[] = [];
    const catcher = createSwipeCatcher({ snapshot: () => value, restore: (v) => (value = v) });
    const press = (k: SwipeKey) => {
      const { code, hold } = catcher.feed(k);
      if (code !== null) return code; // 读卡器的回车：页面原来的回车动作不跑
      if (hold) return null; // 已断定是读卡器：不交给页面
      seen.push(k.key);
      if (/^[0-9]$/.test(k.key) && value.length < 6) value += k.key;
      return null;
    };
    return { press, get: () => value, seen };
  };

  it('数量框里滴卡：框里还是滴卡前的「2」，不是「200077」', () => {
    const b = box('2');
    const got = keys('0007779411', 8, { from: 5_000 }).map(b.press);
    expect(got.at(-1)).toBe('0007779411');
    expect(b.get()).toBe('2');
    // 快的读卡器：第 4 个字起就拦下，页面只收到前三个字（回车时已恢复），后面的字不会按到页面的快捷键
    expect(b.seen).toEqual(['0', '0', '0']);
  });

  it('空框里慢的读卡器滴卡：恢复成空的', () => {
    const b = box('');
    keys('0007779411', 80).forEach(b.press);
    expect(b.get()).toBe('');
    // 慢的读卡器拦不下（与人手快敲分不清），字先进页面、回车时恢复
    expect(b.seen).toHaveLength(10);
  });

  it('人手敲的字留着', () => {
    const b = box('');
    keys('12', 250).forEach(b.press);
    expect(b.get()).toBe('12');
  });

  it('输入框：值改回原来的、发一次 input 事件（受控框的 onChange 收到原来的内容）、光标放回原处', () => {
    const fired: string[] = [];
    const el = {
      value: 'A80',
      selectionStart: 3,
      selectionEnd: 3,
      sel: [0, 0] as [number, number],
      setSelectionRange(s: number, e: number) {
        this.sel = [s, e];
      },
      dispatchEvent(e: Event) {
        fired.push(`${e.type}:${this.value}`);
        return true;
      },
    };
    const snap = snapshotField(el);
    el.value = 'A800077794'; // maxLength 10 的框只收了前几位
    restoreField(snap);
    expect(el.value).toBe('A80');
    expect(fired).toEqual(['input:A80']);
    expect(el.sel).toEqual([3, 3]);
    // 没变的不发事件
    restoreField(snapshotField(el));
    expect(fired).toHaveLength(1);
  });
});

describe('拦下的字还回输入框（人手敲得很快、没按回车）', () => {
  it('插在光标处、发一次 input、光标放到插进去的字后面', () => {
    const fired: string[] = [];
    const el = {
      value: 'Z99',
      selectionStart: 3,
      selectionEnd: 3,
      sel: [0, 0] as [number, number],
      setSelectionRange(s: number, e: number) {
        this.sel = [s, e];
      },
      dispatchEvent(e: Event) {
        fired.push(`${e.type}:${this.value}`);
        return true;
      },
    };
    insertIntoField(el, '99');
    expect(el.value).toBe('Z9999');
    expect(fired).toEqual(['input:Z9999']);
    expect(el.sel).toEqual([5, 5]);
    // 光标在中间、选中了一段：替换选中的那段
    el.selectionStart = 1;
    el.selectionEnd = 3;
    insertIntoField(el, 'AB');
    expect(el.value).toBe('ZAB99');
    expect(el.sel).toEqual([3, 3]);
    // 空串不动
    insertIntoField(el, '');
    expect(fired).toHaveLength(2);
  });

  it('快敲 5 个字不按回车：第 4 个字起拦下（hold），回车没来，这一串不当刷卡', () => {
    const r = createSwipeRecognizer();
    const steps = keys('Z9999', 40, { enter: false }).map((k) => r.feed(k));
    expect(steps.map((x) => x.hold)).toEqual([false, false, false, true, true]);
    expect(steps.every((x) => x.code === null)).toBe(true);
  });
});

describe('同一次操作里刷过的', () => {
  it('刷过的算重复；换一单（opKey 变了）清空', () => {
    const l = createSwipeLedger();
    l.sync('单1');
    l.add('A8071', 0);
    expect(l.has('A8071', 10_000)).toBe(true);
    l.sync('单1');
    expect(l.has('A8071', 10_000)).toBe(true);
    l.sync('单2');
    expect(l.has('A8071', 10_000)).toBe(false);
  });

  it('forget 以后再刷能再读；只看最近几秒的', () => {
    const l = createSwipeLedger();
    l.add('A8071', 0);
    expect(l.has('A8071', 5_000, 3_000)).toBe(false);
    expect(l.has('A8071', 2_000, 3_000)).toBe(true);
    l.forget('A8071');
    expect(l.has('A8071', 1)).toBe(false);
  });
});

describe('一张卡认成什么', () => {
  const pool: Record<string, TagByCard> = { '0007779411': tag('A8071') };
  const lookup = async (uid: string): Promise<TagByCard> => pool[uid] ?? { found: false, cardUid: uid };
  const isTagCode = (c: string) => /^[A-Z]{0,2}[0-9]{1,5}$/.test(c);
  const ctx = (over: Partial<Parameters<typeof resolveDeskSwipe>[2]> = {}) => ({ lookup, isTagCode, ledger: createSwipeLedger(), now: () => 0, ...over });

  it('先查芯片号绑定：查到了交出那张牌（截图里的 0007779411 = A8071）', async () => {
    const r = await resolveDeskSwipe('0007779411', 'keyboard', ctx());
    expect(r).toMatchObject({ kind: 'hit', hit: { code: 'A8071', via: 'keyboard' } });
    expect(r.kind === 'hit' && r.hit.found?.tag.code).toBe('A8071');
  });

  it('没绑定、本身像牌号的（扫了印着牌号的码）当牌号；桥报的不当牌号', async () => {
    expect(await resolveDeskSwipe('a8072', 'keyboard', ctx())).toMatchObject({ kind: 'hit', hit: { code: 'A8072', found: null } });
    expect(await resolveDeskSwipe('A8072', 'bridge', ctx())).toEqual({ kind: 'message', message: { tone: 'error', text: SWIPE_TEXT.unbound } });
  });

  it('没绑定、也不像牌号：写「这张卡没绑手牌」；不完整的写「没读到卡」；查不到写原因', async () => {
    expect(await resolveDeskSwipe('9999999999', 'keyboard', ctx())).toEqual({ kind: 'message', message: { tone: 'error', text: SWIPE_TEXT.unbound } });
    expect(await resolveDeskSwipe('#!', 'keyboard', ctx())).toEqual({ kind: 'message', message: { tone: 'error', text: SWIPE_TEXT.unreadable } });
    const failed = await resolveDeskSwipe('0007779411', 'keyboard', ctx({ lookup: () => Promise.reject(new Error('连不上')) }));
    expect(failed).toMatchObject({ kind: 'message', message: { tone: 'error' } });
    expect(failed.kind === 'message' && failed.message.text).toContain('查不到这张卡');
  });

  it('本次已刷：不交给页面，提示「A8071 本次已刷」', async () => {
    const ledger = createSwipeLedger();
    ledger.add('A8071', 0);
    expect(await resolveDeskSwipe('0007779411', 'keyboard', ctx({ ledger }))).toEqual({ kind: 'message', message: { tone: 'warn', text: 'A8071 本次已刷' } });
  });

  it('页面给了 isDuplicate：以它为准，另外只防 3 秒内报两遍', async () => {
    const ledger = createSwipeLedger();
    ledger.add('A8071', 0);
    expect(await resolveDeskSwipe('0007779411', 'keyboard', ctx({ ledger, isDuplicate: () => false, now: () => 1_000 }))).toMatchObject({ kind: 'message' });
    expect(await resolveDeskSwipe('0007779411', 'keyboard', ctx({ ledger, isDuplicate: () => false, now: () => 10_000 }))).toMatchObject({ kind: 'hit' });
    expect(await resolveDeskSwipe('0007779411', 'keyboard', ctx({ isDuplicate: (c) => c === 'A8071' }))).toMatchObject({ kind: 'message', message: { text: 'A8071 本次已刷' } });
  });

  it('check 不让用的写原因（发卡台：已在店、分区不符……）', async () => {
    const r = await resolveDeskSwipe('0007779411', 'keyboard', ctx({ check: (f) => `手牌 ${f.tag.code} 已在店，不能重复发出` }));
    expect(r).toEqual({ kind: 'message', message: { tone: 'error', text: '手牌 A8071 已在店，不能重复发出；可以换一张牌再刷，或手输牌号' } });
  });
});

describe('哪些按键收', () => {
  const at = (sel: string | null) => ({ closest: (s: string) => (sel && s.includes(sel) ? {} : null) }) as unknown as EventTarget;
  it('旧版牌号框、弹窗里、标了 data-no-swipe 的不收；别处都收', () => {
    expect(defaultSwipeTarget(at('[data-tag-input]'))).toBe(false);
    expect(defaultSwipeTarget(at('[role="dialog"]'))).toBe(false);
    expect(defaultSwipeTarget(at('[data-no-swipe]'))).toBe(false);
    expect(defaultSwipeTarget(at(null))).toBe(true);
    expect(defaultSwipeTarget(null)).toBe(true);
  });
});
