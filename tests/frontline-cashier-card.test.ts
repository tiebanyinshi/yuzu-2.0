// 新版收银台（/crm/new/cashier）认刷卡用到的几样纯逻辑（src/client/features/frontline/cashierDeskModel.ts，需求方 2026-12-01）：
// 数字键「等一下再选」（读卡器先漏进页面的数字不能当成选第几项）、这时候滴卡读不读、问几张手牌时滴到的是哪一项；
// 以及这一页用 deskCard 默认的认法（审稿：慢读卡器放宽到 200 毫秒会把人手敲的长串吞掉）。秒级，不连数据库。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferredPick, PICK_DELAY_MS, swipeOption, swipePausedText, type Ask } from '../src/client/features/frontline/cashierDeskModel';
import { createSwipeRecognizer, SWIPE_SLOW_GAP_MS, type SwipeKey } from '../src/client/features/frontline/deskCard';

const ask = (over: Partial<Ask> = {}): Ask => ({ title: '整单减免', prompt: '减多少', resolve: () => undefined, ...over });

/** 一串按键：每个字隔 gap 毫秒，最后带回车 */
const keys = (text: string, gap: number): SwipeKey[] => {
  const out: SwipeKey[] = [...text].map((key, i) => ({ key, at: 1000 + i * gap }));
  out.push({ key: 'Enter', at: 1000 + text.length * gap });
  return out;
};
const codeOf = (ks: SwipeKey[]) => {
  const r = createSwipeRecognizer();
  let code: string | null = null;
  for (const k of ks) code = r.feed(k).code ?? code;
  return code;
};

describe('数字键等一下再选（createDeferredPick）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('按了数字等 PICK_DELAY_MS 才选', () => {
    const p = createDeferredPick();
    const run = vi.fn();
    p.schedule(run);
    vi.advanceTimersByTime(PICK_DELAY_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    // 选过了就没有等着的：再 flush 不会再选
    expect(p.flush()).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('等着的时候又来了别的键（读卡器在打）：cancel 以后不选', () => {
    const p = createDeferredPick();
    const run = vi.fn();
    p.schedule(run);
    vi.advanceTimersByTime(8);
    p.cancel();
    vi.advanceTimersByTime(PICK_DELAY_MS * 2);
    expect(run).not.toHaveBeenCalled();
  });

  it('人按的回车：flush 马上选，返回 true；没有等着的返回 false', () => {
    const p = createDeferredPick();
    const run = vi.fn();
    expect(p.flush()).toBe(false);
    p.schedule(run);
    expect(p.flush()).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PICK_DELAY_MS * 2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('再排一次顶掉上一次：只选最后那一个数字', () => {
    const p = createDeferredPick();
    const first = vi.fn();
    const second = vi.fn();
    p.schedule(first);
    p.schedule(second);
    vi.advanceTimersByTime(PICK_DELAY_MS);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('等的时间比 deskCard 认慢读卡器的字间隔长：慢读卡器最后一个字是数字时，它的回车（最晚 SWIPE_SLOW_GAP_MS）赶得上作废', () => {
    expect(PICK_DELAY_MS).toBeGreaterThan(SWIPE_SLOW_GAP_MS + 50);
    const p = createDeferredPick();
    const run = vi.fn();
    p.schedule(run); // 慢读卡器最后一个字「1」
    vi.advanceTimersByTime(SWIPE_SLOW_GAP_MS); // 它的回车到了：deskCard 认出刷卡，页面 restore 里作废
    p.cancel();
    vi.advanceTimersByTime(PICK_DELAY_MS);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('这时候滴卡读不读（swipePausedText）', () => {
  const idle = { ask: null, paying: false, lineOp: false, supplement: false };

  it('平常（命令栏）照常读', () => {
    expect(swipePausedText(idle)).toBeNull();
  });

  it('问牌号（tag）、问几张手牌（option）的那一句照常读', () => {
    expect(swipePausedText({ ...idle, ask: ask({ title: '换手牌', swipe: 'tag' }) })).toBeNull();
    expect(swipePausedText({ ...idle, ask: ask({ title: '代付', swipe: 'option' }) })).toBeNull();
  });

  it('问金额、原因、备注时不读：写清是哪一步', () => {
    const t = swipePausedText({ ...idle, ask: ask() });
    expect(t).toContain('正在「整单减免」');
    expect(t).toContain('不认刷卡');
  });

  it('问句优先于收款；收款、单项操作、补单台各有各的话', () => {
    expect(swipePausedText({ ...idle, ask: ask({ title: '代付', swipe: 'option' }), paying: true })).toBeNull();
    expect(swipePausedText({ ...idle, paying: true })).toMatch(/^正在收款：刷卡没有读/);
    expect(swipePausedText({ ...idle, lineOp: true })).toMatch(/^正在做单项操作/);
    expect(swipePausedText({ ...idle, supplement: true })).toMatch(/^补单台开着/);
  });
});

describe('问几张手牌时滴到的是哪一项（swipeOption）', () => {
  const a = ask({
    title: '代付',
    swipe: 'option',
    options: [
      { label: 'A8071', value: '11' },
      { label: 'B8287', value: '12' },
      { label: '撤销代付', value: 'undo' },
    ],
  });

  it('牌号对上一项：选上那一项', () => {
    expect(swipeOption(a, 'B8287')?.value).toBe('12');
  });

  it('不在列出来的几张里：null（页面提示「不在这几张里」）', () => {
    expect(swipeOption(a, 'C1234')).toBeNull();
    expect(swipeOption(ask(), 'A8071')).toBeNull();
  });
});

describe('这一页用 deskCard 默认的认法（不放宽慢读卡器）', () => {
  it('慢读卡器（80、100 毫秒一个字）的芯片号认得出', () => {
    expect(codeOf(keys('0007779411', 80))).toBe('0007779411');
    expect(codeOf(keys('E2EC29C03', 100))).toBe('E2EC29C03');
  });

  it('人手 150、180 毫秒一个字敲 8 位以上再回车：不算刷卡（金额、POS 参考号、手机号照常能敲）', () => {
    expect(codeOf(keys('10000000', 150))).toBeNull();
    expect(codeOf(keys('10000000', 180))).toBeNull();
    expect(codeOf(keys('202612010001', 150))).toBeNull();
  });
});
