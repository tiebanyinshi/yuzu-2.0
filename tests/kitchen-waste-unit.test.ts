// 备菜到期的三色与写法（8.4.3，docs/KITCHEN_OVERVIEW.md 第 2.4 节）：剩不到四分之一变黄、到点变红。
import { describe, expect, it } from 'vitest';
import { PREP_PRESETS, prepRemainingMinutes, prepRemainingText, prepState, shelfText } from '../src/shared/kitchen-waste';

const at = (minutesAgo: number, shelfMinutes = 120) => ({ madeAt: new Date(Date.UTC(2026, 11, 6, 12, 0) - minutesAgo * 60_000).toISOString(), shelfMinutes });
const now = Date.UTC(2026, 11, 6, 12, 0);

describe('备菜到期', () => {
  it('还早、快到了（剩不到四分之一）、过期（到点就算）', () => {
    expect(prepState(at(0), now)).toBe('fresh');
    expect(prepState(at(89), now)).toBe('fresh'); // 剩 31 分钟，超过 30
    expect(prepState(at(91), now)).toBe('soon');
    expect(prepState(at(120), now)).toBe('expired');
    expect(prepState(at(200), now)).toBe('expired');
  });

  it('还剩几分钟（向下取整，过期为负）与写法', () => {
    expect(prepRemainingMinutes(at(85), now)).toBe(35);
    expect(prepRemainingMinutes(at(130), now)).toBe(-10);
    expect(prepRemainingText(35)).toBe('还剩 35 分钟');
    expect(prepRemainingText(185)).toBe('还剩 3 小时 5 分');
    expect(prepRemainingText(120)).toBe('还剩 2 小时');
    expect(prepRemainingText(-10)).toBe('过期 10 分钟');
    expect(shelfText(120)).toBe('2 小时');
    expect(shelfText(1440)).toBe('1 天');
    expect(shelfText(90)).toBe('90 分钟');
  });

  it('常用的备菜不重名，时长在 5 分钟到 7 天之间', () => {
    expect(new Set(PREP_PRESETS.map((p) => p.name)).size).toBe(PREP_PRESETS.length);
    for (const p of PREP_PRESETS) {
      expect(p.shelfMinutes).toBeGreaterThanOrEqual(5);
      expect(p.shelfMinutes).toBeLessThanOrEqual(7 * 1440);
      expect(p.name.length).toBeLessThanOrEqual(16);
    }
  });
});
