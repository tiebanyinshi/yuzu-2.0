// 底图转换失败的提示（8.3.76，店主 2026-12-05，docs/FLOORPLAN.md 第 4 节）：批次上只存失败原因的文字，页面按关键词归类成
// 一句话原因 + 下一步 + 要不要找设计方。这里用读图程序真的抛出来的原因核对归类，改了原文的措辞这里会先报出来；
// 转换进程与批次写库那几句（run.ts、modules/floorplans.ts）不在这里跑，核对原文还在源码里。不连数据库。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FLOORPLAN_DESIGNER_REQUEST, MAX_FLOORPLAN_FILE_BYTES, fileSizeText, floorplanFailure, type FloorplanFailureKind } from '../src/shared/floorplans';
import { floorplanSamplePdf } from '../src/server/demo/floorplan-sample';
import { convertDrawing } from '../src/server/floorplan/convert';
import { readDrawing } from '../src/server/floorplan/read';
import { readDwg } from '../src/server/floorplan/read-dwg';
import { readDxf } from '../src/server/floorplan/read-dxf';
import { readPdf } from '../src/server/floorplan/read-pdf';

const enc = (s: string) => new TextEncoder().encode(s);

async function thrown(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('应当失败却读出来了');
}

const kindOf = (message: string): FloorplanFailureKind => floorplanFailure(message).kind;

describe('读图程序抛出的原因 → 归类', () => {
  it('PDF：扫描件、文字转曲线、没比例、损坏', async () => {
    expect(kindOf(await thrown(() => readPdf(floorplanSamplePdf('scanned'))))).toBe('no_vectors');
    expect(kindOf(await thrown(() => readPdf(floorplanSamplePdf('no-text'), { scale: 100 })))).toBe('no_text');
    expect(kindOf(await thrown(() => readPdf(floorplanSamplePdf('no-scale'))))).toBe('no_scale');
    expect(kindOf(await thrown(() => readPdf(floorplanSamplePdf(), { scale: 0 })))).toBe('no_scale');
    expect(kindOf(await thrown(() => readPdf(enc('%PDF-1.7\nhello\n'))))).toBe('unreadable');
  });

  it('DXF：二进制、组码损坏；不是图纸的文件', async () => {
    expect(kindOf(await thrown(() => readDxf(enc('AutoCAD Binary DXF\r\n\x1a\0'))))).toBe('binary_dxf');
    expect(kindOf(await thrown(() => readDxf(enc('0\nSECTION\n2\nENTITIES\nabc\nLINE\n'))))).toBe('unreadable');
    expect(kindOf(await thrown(() => readDrawing(enc('\x89PNG\r\n\x1a\n 改了扩展名的图片'))))).toBe('not_cad');
  });

  it('DWG：读不了（加载 LibreDWG 的 WebAssembly）', async () => {
    expect(kindOf(await thrown(() => readDwg(enc('AC1032 不是真的 DWG'))))).toBe('unreadable');
  });

  it('图片描成线的 DXF（门店传的 image1_矢量.dxf 那种）：线都在 0 层、没有文字，转出来没有楼层 → 批次记「没认出楼层」', () => {
    const lines: string[] = [];
    // 一间 6 × 4 米的方框，再加几条零散的线（描图工具描出来的样子）
    const seg = (x1: number, y1: number, x2: number, y2: number) => lines.push(`0\nLINE\n8\n0\n10\n${x1}\n20\n${y1}\n11\n${x2}\n21\n${y2}\n`);
    seg(0, 0, 6000, 0);
    seg(6000, 0, 6000, 4000);
    seg(6000, 4000, 0, 4000);
    seg(0, 4000, 0, 0);
    for (let i = 0; i < 20; i++) seg(i * 300, 5000, i * 300 + 200, 5600);
    const drawing = readDxf(enc(`0\nSECTION\n2\nENTITIES\n${lines.join('')}0\nENDSEC\n0\nEOF\n`));
    expect(drawing.texts).toHaveLength(0);
    expect(convertDrawing(drawing).floors).toHaveLength(0);
    const message = readFileSync('src/server/modules/floorplans.ts', 'utf8').match(/'(图上没认出楼层[^']*)'/)?.[1];
    expect(message).toBeTruthy();
    expect(floorplanFailure(message)).toMatchObject({ kind: 'no_floors', askDesigner: true });
  });

  it('转换进程、系统重启那几句（原文在 run.ts 与 modules/floorplans.ts）', () => {
    const run = readFileSync('src/server/floorplan/run.ts', 'utf8');
    const mod = readFileSync('src/server/modules/floorplans.ts', 'utf8');
    for (const phrase of ['转换进程启动失败', '没完成，已停止', '可能是内存不足', '转换进程异常退出']) expect(run).toContain(phrase);
    expect(mod).toContain('转换中断（系统重启），请重新上传');
    expect(mod).toContain('转换出错：');
    expect(kindOf('转换进程启动失败：spawn ENOENT')).toBe('server');
    expect(kindOf('转换超过 15 分钟 没完成，已停止')).toBe('server');
    expect(kindOf('转换进程被终止（SIGKILL），可能是内存不足')).toBe('server');
    expect(kindOf('转换出错：读不了这个文件')).toBe('server');
    expect(kindOf('转换中断（系统重启），请重新上传')).toBe('interrupted');
    expect(kindOf('图纸太大，读图时内存不够；请把图纸拆小（例如只保留 L1–L3）后再上传')).toBe('too_big');
    expect(kindOf('这个 PDF 设了打开密码，请另存一份不带密码的再上传')).toBe('password');
  });
});

describe('页面上怎么写', () => {
  it('要 CAD 原文件的几类才给转发的话；比例、重启、二进制 DXF 自己能处理', () => {
    const ask = (k: string) => floorplanFailure(k).askDesigner;
    expect(ask('PDF 里没有矢量线条，可能是扫描件')).toBe(true);
    expect(ask('PDF 里没有可读的文字（可能导出时把文字转成了曲线）')).toBe(true);
    expect(ask('只收 DWG、ASCII DXF 或矢量 PDF 图纸')).toBe(true);
    expect(ask('PDF 上没有认出图纸比例（如 1:100），请在上传时填写比例')).toBe(false);
    expect(ask('转换中断（系统重启），请重新上传')).toBe(false);
    expect(ask('这是二进制 DXF，请另存为 ASCII DXF，或直接上传 DWG')).toBe(false);
  });

  it('认不出的原因：列表上写原文的开头（长的截断），没记下原因的照样有一句', () => {
    expect(floorplanFailure('某个没见过的原因：细节')).toMatchObject({ kind: 'other', short: '某个没见过的原因', askDesigner: false });
    expect(floorplanFailure('一'.repeat(40)).short).toBe(`${'一'.repeat(24)}…`);
    expect(floorplanFailure(null)).toMatchObject({ kind: 'other', short: '原因没记下' });
    expect(floorplanFailure('')).toMatchObject({ kind: 'other', short: '原因没记下' });
  });

  it('转发给设计方的话：要 DWG 原文件、保留图层与文字、写上大小上限与 PDF 要比例', () => {
    expect(FLOORPLAN_DESIGNER_REQUEST).toContain('DWG 原文件');
    expect(FLOORPLAN_DESIGNER_REQUEST).toContain('不要炸开、不要转成曲线');
    expect(FLOORPLAN_DESIGNER_REQUEST).toContain(fileSizeText(MAX_FLOORPLAN_FILE_BYTES));
    expect(FLOORPLAN_DESIGNER_REQUEST).toContain('图纸比例');
  });
});
