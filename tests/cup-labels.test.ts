// 杯贴打到标签打印机的版面（店主 2026-12-12，docs/HARDWARE.md 第 11.3 节）：不要数据库。
//   · ESC/POS（得力 GE231 等）：一杯一张，每张初始化、打完发 GS FF 走到下一张标签开头；不切纸；
//   · TSPL（芯烨等）：每张 SIZE / GAP / CLS / TEXT / PRINT，SIZE 按登记的标签宽高；
//   · 按标签的行数取舍：长品名、长备注截到标签放得下，末行时刻与单号；窄标签不倍高。

import { expect } from 'vitest';
import { test } from './steps';
import type { CupLabels } from '../src/shared/dining';
import { PRINT_PAYLOAD_MAX_BYTES } from '../src/shared/devices';
import { originalLayout } from '../src/shared/print-design';
import { BLACK_MARK_CUT, buildCupLabels, clipByWidth, cupLabelLines, labelGrid, NEXT_LABEL, wrapByWidth } from '../src/server/devices/cup-labels';
import { buildTestLabel, decodePrintedText, textWidth } from '../src/server/devices/escpos';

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

test('杯贴的版面', async ({ step }) => {
  await step('ESC/POS：一杯一张，每张 GS FF 走到下一张开头；中文按 GB18030；不切纸', () => {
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
  await step('TSPL：每张 SIZE 按登记的宽高、各自 PRINT；第几杯靠右', () => {
    const buf = buildCupLabels(order, { labelLanguage: 'tspl', labelWidthMm: 40, labelHeightMm: 30, timeZone: tz });
    const text = new TextDecoder('gb18030').decode(buf);
    expect(text.match(/SIZE 40 mm,30 mm/g)).toHaveLength(2);
    expect(text.match(/PRINT 1,1/g)).toHaveLength(2);
    expect(text).toContain('"取餐号 A012"');
    expect(text).toContain('"少冰，加珍珠"');
    // 右边的「1/2」：40 毫米 = 320 点，减去边距 16 与 3 个半角字（36 点）
    expect(text).toContain('TEXT 268,16,"TSS24.BF2",0,1,1,"1/2"');
  });
  await step('长品名、长备注截到标签放得下；末行时刻与单号；没有取餐号写手牌桌号', () => {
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
  await step('矮标签（20 毫米高）：头一行不倍高，品名照样有', () => {
    const grid = labelGrid({ labelLanguage: 'escpos', labelWidthMm: 40, labelHeightMm: 20 });
    expect(grid.rows).toBeLessThan(6);
    const lines = cupLabelLines(order, order.labels[0]!, grid, tz);
    expect(lines[0]!.tall).toBe(false);
    expect(lines.map((l) => l.text)).toContain('柠檬茶');
    expect(lines.reduce((n, l) => n + (l.tall ? 2 : 1), 0)).toBeLessThanOrEqual(grid.rows);
  });
  await step('按显示宽度换行、截断', () => {
    expect(wrapByWidth('柠檬茶abc', 4)).toEqual(['柠檬', '茶ab', 'c']);
    expect(wrapByWidth('', 4)).toEqual(['']);
    expect(clipByWidth('柠檬绿茶', 6)).toBe('柠檬…');
    expect(clipByWidth('柠檬', 6)).toBe('柠檬');
  });
  await step('ESC/POS 已发布 50×70 版式与 TM-L100 左边距校正、定长/黑标自动切纸', () => {
    const published: CupLabels = { ...order, prints: { portrait: originalLayout('portrait') } };
    const cutAtZero = Buffer.from([0x1d, 0x56, 0x42, 0x00]);
    const rasterHdr = Buffer.from([0x1d, 0x76, 0x30, 0x00]);
    const buf = buildCupLabels(published, {
      labelLanguage: 'escpos',
      labelWidthMm: 50,
      labelHeightMm: 70,
      labelCut: 'cut',
      labelLeftMarginMm: 4,
      labelGapMm: 2,
      timeZone: tz,
    });
    // 未显式开 touchill 时，门店已发布的 50×70 版式也在 ESC/POS 标签机上直接生效
    expect(buf.length).toBeLessThanOrEqual(PRINT_PAYLOAD_MAX_BYTES);
    expect(count(buf, rasterHdr)).toBeGreaterThanOrEqual(2);
    expect(count(buf, cutAtZero)).toBe(2);
    expect(count(buf, NEXT_LABEL)).toBe(0);
    // 核对每个光栅条带左侧 4 字节（32 点 = 4mm）全白，且每张标签总走纸点高 = (70 + 2) * 8 = 576 点
    const cupDots: number[] = [];
    let curDots = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 0x1b && buf[i + 1] === 0x4a) {
        curDots += buf[i + 2]!;
        i += 2;
      } else if (buf[i] === 0x1d && buf[i + 1] === 0x76 && buf[i + 2] === 0x30 && i + 7 < buf.length) {
        const stride = buf.readUInt16LE(i + 4);
        const rows = buf.readUInt16LE(i + 6);
        const payloadStart = i + 8;
        expect(stride).toBeGreaterThan(4);
        for (let r = 0; r < rows; r++) {
          for (let col = 0; col < 4; col++) expect(buf[payloadStart + r * stride + col], `row ${r} col ${col}`).toBe(0);
        }
        curDots += rows;
        i += 7 + stride * rows;
      } else if (buf[i] === 0x1d && buf[i + 1] === 0x56 && buf[i + 2] === 0x42) {
        cupDots.push(curDots);
        curDots = 0;
        i += 3;
      }
    }
    expect(cupDots).toEqual([576, 576]);
    // 黑标寻标切纸：发 FS ( L fn=66 + GS V 1
    const bm = buildCupLabels(published, {
      labelLanguage: 'escpos',
      labelWidthMm: 50,
      labelHeightMm: 70,
      labelCut: 'black_mark',
      timeZone: tz,
    });
    expect(count(bm, BLACK_MARK_CUT)).toBe(2);
    expect(count(bm, NEXT_LABEL)).toBe(0);
    // 未发布版式但开启汤崎样式时，ESC/POS 50×70 也走内置光栅版式
    const builtIn = buildCupLabels(order, { labelLanguage: 'escpos', labelWidthMm: 50, labelHeightMm: 70, touchill: true, labelCut: 'cut', timeZone: tz });
    expect(count(builtIn, rasterHdr)).toBeGreaterThanOrEqual(2);
    expect(count(builtIn, cutAtZero)).toBe(2);
    // 通用文字回退（非标尺寸）同样生效 GS L 左边距 + 定长切纸，且 decodePrintedText 正常还原中文
    const plain = buildCupLabels(order, {
      labelLanguage: 'escpos',
      labelWidthMm: 58,
      labelHeightMm: 40,
      labelCut: 'cut',
      labelLeftMarginMm: 4,
      labelGapMm: 2,
      timeZone: tz,
    });
    expect(count(plain, Buffer.from([0x1d, 0x4c, 32, 0]))).toBe(2);
    expect(count(plain, cutAtZero)).toBe(2);
    expect(decodePrintedText(plain)).toContain('柠檬茶');
    // TSPL 标签机未开 touchill 但门店已发布 40×30 版式时也自动生效
    const tsplPublished = buildCupLabels({ ...order, prints: { compact: originalLayout('compact') } }, { labelLanguage: 'tspl', labelWidthMm: 40, labelHeightMm: 30, timeZone: tz });
    expect(tsplPublished.includes('BITMAP 0,0,40,240,0,')).toBe(true);
    // ESC/POS 测试标签支持左边距校准与定长切纸
    const testLbl = buildTestLabel({
      storeName: '汤崎宝安',
      instanceLabel: '正式服',
      production: true,
      version: '8.5.310',
      device: { code: 'LBL-SB-20', name: '标签机1', area: '水吧', model: 'TM-L100', host: '10.1.1.50', port: 9100 },
      printedAt: '2027-01-01 18:00:00',
      jobId: 1,
      labelLanguage: 'escpos',
      labelWidthMm: 50,
      labelHeightMm: 70,
      labelCut: 'cut',
      labelLeftMarginMm: 4,
      labelGapMm: 2,
    });
    expect(count(testLbl, Buffer.from([0x1d, 0x4c, 32, 0]))).toBe(1);
    expect(count(testLbl, cutAtZero)).toBe(1);
    expect(decodePrintedText(testLbl)).toContain('左边距 4mm · 间隙 2mm');
  });
});
