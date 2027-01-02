import { describe, expect, it } from 'vitest';
import { DOUBLE_PRESS_MS, heldAct } from '../src/client/features/frontline/deskHeldKeys';
import { tooSoon } from '../src/client/features/frontline/deskKit';

// 按住不放、手快连按（内测复盘，2027-01-01）：按住回车不到一秒，一路替人答完问句，菜一道接一道退掉
const on = (tagName: string) => ({ tagName, isContentEditable: false }) as unknown as EventTarget;
const press = (key: string, repeat: boolean, target: EventTarget | null = null) => heldAct({ key, repeat, target });

describe('工作台上按住不放的键', () => {
  it('第一下都算；重复的回车、F 键、Delete、字母、空格都不算第二次', () => {
    for (const key of ['Enter', 'F5', 'F12', 'Delete', ' ', 's', '1']) {
      expect(press(key, false), key).toBe(false);
      expect(press(key, true), key).toBe(true);
    }
  });

  it('光标在输入框里：重复的回车照样不算，打字、退格、删字照旧能按住', () => {
    expect(press('Enter', true, on('INPUT'))).toBe(true);
    for (const key of ['0', ' ', 'Backspace', 'Delete']) expect(press(key, true, on('INPUT')), key).toBe(false);
  });

  it('↑ ↓、翻页、退格按住照旧；多行的框里按住回车是换行', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'PageDown', 'Backspace', 'Tab', 'Shift']) expect(press(key, true), key).toBe(false);
    expect(press('Enter', true, on('TEXTAREA'))).toBe(false);
  });
});

describe('问句刚出来就跟着的第二下回车', () => {
  it('写了 settle 的问句：0.3 秒内的空回车当连按，过了才算答', () => {
    expect(tooSoon({ settle: true }, '', 50)).toBe(true);
    expect(tooSoon({ settle: true }, '  ', DOUBLE_PRESS_MS - 1)).toBe(true);
    expect(tooSoon({ settle: true }, '', DOUBLE_PRESS_MS)).toBe(false);
  });

  it('敲了字的、没写 settle 的照收', () => {
    expect(tooSoon({ settle: true }, '3', 50)).toBe(false);
    expect(tooSoon({}, '', 0)).toBe(false);
  });
});
