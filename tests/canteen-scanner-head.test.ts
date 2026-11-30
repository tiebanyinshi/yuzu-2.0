// 终端机的扫码窗口（扫码头，docs/CANTEEN.md 第 22 节）：认饭卡码、「模拟按键」一个个按进来的字怎么攒。不连数据库。

import { describe, expect, it } from 'vitest';
import { formatCanteenCode } from '../src/shared/canteen';
import { emptyKeyBuffer, feedKey, KEY_GAP_MS, mealCodeIn, type KeyBuffer } from '../src/client/canteen-kit/scanner-head';

const CODE = formatCanteenCode(42, 58_000_123, 'ABCDEFGH');

/** 按顺序按下一串键，每个隔 gap 毫秒；返回凑出来的饭卡码与扫到的别的码 */
function press(keys: string[], gap = 5, start = 1_000, buf: KeyBuffer = emptyKeyBuffer()) {
  const codes: string[] = [];
  const junk: string[] = [];
  let at = start;
  for (const k of keys) {
    const r = feedKey(buf, k, at);
    buf = r.buf;
    if (r.code) codes.push(r.code);
    if (r.junk) junk.push(r.junk);
    at += gap;
  }
  return { codes, junk, buf };
}

describe('扫码头送来的字认不认得出饭卡码', () => {
  it('完整的饭卡码认；首尾空白、小写都规整成大写；缺一位、多一段、别的码都不认', () => {
    expect(mealCodeIn(CODE)).toBe(CODE);
    expect(mealCodeIn(`  ${CODE.toLowerCase()}\n`)).toBe(CODE);
    expect(mealCodeIn(CODE.slice(0, -1))).toBeNull();
    expect(mealCodeIn(`${CODE}:X`)).toBeNull();
    expect(mealCodeIn('https://staff.yuzusystem.xyz/#patrol=ABC')).toBeNull();
    expect(mealCodeIn('')).toBeNull();
  });

  it('「模拟按键」：一个字一个字按，凑齐最后一位就交，后面的回车不再报', () => {
    const r = press([...CODE.split(''), 'Enter']);
    expect(r.codes).toEqual([CODE]);
    expect(r.junk).toEqual([]);
    expect(r.buf.text).toBe('');
  });

  it('Shift 之类的功能键夹在中间（按冒号要按 Shift）不打断', () => {
    const keys = CODE.split('').flatMap((c) => (c === ':' ? ['Shift', c] : [c]));
    expect(press(keys).codes).toEqual([CODE]);
  });

  it('两个键隔得太久（人手敲的、上一次没扫完的）从头算：前面半截丢掉，后面一整串照样认', () => {
    const half = press(CODE.slice(0, 10).split(''));
    expect(half.codes).toEqual([]);
    const r = press(CODE.split(''), 5, 1_000 + 10 * 5 + KEY_GAP_MS + 50, half.buf);
    expect(r.codes).toEqual([CODE]);
  });

  it('慢慢敲的字不算扫码：中间隔得久，凑不成饭卡码', () => {
    expect(press(CODE.split(''), KEY_GAP_MS + 10).codes).toEqual([]);
  });

  it('扫到别的码：回车时报一下（够长才报，偶尔按到的回车不报）', () => {
    const r = press([...'HELLO-123'.split(''), 'Enter']);
    expect(r.codes).toEqual([]);
    expect(r.junk).toEqual(['HELLO-123']);
    expect(press(['a', 'Enter']).junk).toEqual([]);
    expect(press(['Enter']).junk).toEqual([]);
  });

  it('两个员工接着扫：各认各的', () => {
    const other = formatCanteenCode(7, 58_000_123, 'ZZZZ2345');
    const r = press([...CODE.split(''), 'Enter', ...other.split(''), 'Enter']);
    expect(r.codes).toEqual([CODE, other]);
  });

  it('攒得太长还不是饭卡码就丢掉，不会越攒越多', () => {
    const r = press('X'.repeat(500).split(''));
    expect(r.buf.text.length).toBeLessThanOrEqual(120);
  });
});
