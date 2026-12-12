// 杯贴打到标签打印机的版面（店主 2026-12-12，docs/HARDWARE.md 第 11.3 节）：不要数据库。
//   · ESC/POS（得力 GE231 等）：一杯一张，每张初始化、打完发 GS FF 走到下一张标签开头；不切纸；
//   · TSPL（芯烨等）：每张 SIZE / GAP / CLS / TEXT / PRINT，SIZE 按登记的标签宽高；
//   · 按标签的行数取舍：长品名、长备注截到标签放得下，末行时刻与单号；窄标签不倍高。

import { describe, expect, it } from 'vitest';
import type { CupLabels } from '../src/shared/dining';
import { buildCupLabels, clipByWidth, cupLabelLines, labelGrid, NEXT_LABEL, wrapByWidth } from '../src/server/devices/cup-labels';
import { decodePrintedText, textWidth } from '../src/server/devices/escpos';

const order: CupLabels = {
  orderNo: 'CD20261212-0007',
  pickupNo: 12,
  where: '手牌 A012',
  createdAt: '2026-12-12T06:03:00.000Z',
  total: 2,
  labels: [
    { name: '柠檬茶', note: '少冰，加珍珠', seq: 1 },
    { name: '冰美式', note: '', seq: 2 },
  ],
};
const tz = 'Asia/Shanghai';
const count = (buf: Buffer, needle: Buffer) => {
  let n = 0;
  for (let i = buf.indexOf(needle); i >= 0; i = buf.indexOf(needle, i + 1)) n += 1;
  return n;
};

describe('杯贴的版面', () => {
  it('ESC/POS：一杯一张，每张 GS FF 走到下一张开头；中文按 GB18030；不切纸', () => {
    const buf = buildCupLabels(order, { labelLanguage: 'escpos', labelWidthMm: 50, labelHeightMm: 30, timeZone: tz });
    expect(count(buf, NEXT_LABEL)).toBe(2);
    expect(buf.subarray(-2)).toEqual(NEXT_LABEL);
    expect(count(buf, Buffer.from([0x1b, 0x40]))).toBe(2);
    expect(count(buf, Buffer.from([0x1d, 0x56]))).toBe(0);
    const text = decodePrintedText(buf);
    for (const s of ['取餐号 A012', '1/2', '2/2', '柠檬茶', '少冰，加珍珠', '冰美式', '14:03', 'CD20261212-0007']) expect(text, s).toContain(s);
    expect(text).not.toContain('?');
    // 50 毫米的标签（打印宽 48 毫米）一行 32 个半角字，每一行都不超
    for (const line of text.split('\n')) expect(textWidth(line), line).toBeLessThanOrEqual(32);
  });

  it('TSPL：每张 SIZE 按登记的宽高、各自 PRINT；第几杯靠右', () => {
    const buf = buildCupLabels(order, { labelLanguage: 'tspl', labelWidthMm: 40, labelHeightMm: 30, timeZone: tz });
    const text = new TextDecoder('gb18030').decode(buf);
    expect(text.match(/SIZE 40 mm,30 mm/g)).toHaveLength(2);
    expect(text.match(/PRINT 1,1/g)).toHaveLength(2);
    expect(text).toContain('"取餐号 A012"');
    expect(text).toContain('"少冰，加珍珠"');
    // 右边的「1/2」：40 毫米 = 320 点，减去边距 16 与 3 个半角字（36 点）
    expect(text).toContain('TEXT 268,16,"TSS24.BF2",0,1,1,"1/2"');
  });

  it('长品名、长备注截到标签放得下；末行时刻与单号；没有取餐号写手牌桌号', () => {
    const grid = labelGrid({ labelLanguage: 'escpos', labelWidthMm: 50, labelHeightMm: 30 });
    expect(grid).toEqual({ cols: 32, rows: 7 });
    const long: CupLabels = {
      ...order,
      pickupNo: null,
      where: '桌 A1',
      labels: [{ name: '超大杯手打柠檬绿茶（三分糖、去冰、换燕麦奶、加两份椰果）', note: '备注'.repeat(40), seq: 1 }],
      total: 1,
    };
    const lines = cupLabelLines(long, long.labels[0]!, grid, tz);
    expect(lines[0]).toMatchObject({ text: '桌 A1', right: '1/1', tall: true });
    // 头一行倍高占 2 行 + 末行 1 行，品名、备注一共最多 4 行，加起来不超过 7 行
    const used = lines.reduce((n, l) => n + (l.tall ? 2 : 1), 0);
    expect(used).toBeLessThanOrEqual(grid.rows);
    for (const l of lines) expect(textWidth(l.text + (l.right ? ` ${l.right}` : ''))).toBeLessThanOrEqual(grid.cols);
    expect(lines.some((l) => l.text.endsWith('…'))).toBe(true);
    expect(lines.at(-1)!.text).toBe('14:03 CD20261212-0007');
  });

  it('矮标签（20 毫米高）：头一行不倍高，品名照样有', () => {
    const grid = labelGrid({ labelLanguage: 'escpos', labelWidthMm: 40, labelHeightMm: 20 });
    expect(grid.rows).toBeLessThan(6);
    const lines = cupLabelLines(order, order.labels[0]!, grid, tz);
    expect(lines[0]!.tall).toBe(false);
    expect(lines.map((l) => l.text)).toContain('柠檬茶');
    expect(lines.reduce((n, l) => n + (l.tall ? 2 : 1), 0)).toBeLessThanOrEqual(grid.rows);
  });

  it('按显示宽度换行、截断', () => {
    expect(wrapByWidth('柠檬茶abc', 4)).toEqual(['柠檬', '茶ab', 'c']);
    expect(wrapByWidth('', 4)).toEqual(['']);
    expect(clipByWidth('柠檬绿茶', 6)).toBe('柠檬…');
    expect(clipByWidth('柠檬', 6)).toBe('柠檬');
  });
});
