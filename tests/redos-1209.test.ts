// 重点观察：上传文件的格式识别正则回溯（ReDoS）；到期 2027-02-28；来源 PR #345
// 2026-12-09 CodeQL 报的正则回溯（ReDoS，#13 #14 #15）与同文件一起查出的同类（docs/VERIFICATION.md 第 6 节）：
// 不是 DXF / SVG 的对抗输入要在限时内给出结论，正常文件照旧认得出。
// 原来的写法在这些输入上指数级或平方级回溯（本机实测：DXF 124 字节 3 秒、SVG 215 字节 86 秒、$ACADVER 后 64 KB 空行 2 秒），
// 上传平面图、UI 工作台素材就能把服务卡住。
import { describe, expect, it } from 'vitest';
import { floorplanSampleDxf } from '../src/server/demo/floorplan-sample';
import { isDxf, readDxf } from '../src/server/floorplan/read-dxf';
import { AppError } from '../src/server/lib/errors';
import { parseStudioAsset, startsAsSvg } from '../src/server/modules/studio/assets';

const enc = (s: string) => new TextEncoder().encode(s);
/** 改好以后这些输入都在几毫秒内；原来的写法要几秒到几十秒。留足机器忙时的余量 */
const LIMIT_MS = 500;

function timed<T>(fn: () => T): { ms: number; value: T } {
  const start = performance.now();
  const value = fn();
  return { ms: performance.now() - start, value };
}

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof AppError ? e.code : String(e);
  }
  return undefined;
}

// 原来的识别正则，只拿来跟新写法对照正常输入（对抗输入上它会卡住，不能拿来跑）
const OLD_DXF = /^\s*(999\s*\r?\n[^\n]*\r?\n\s*)*0\s*\r?\n\s*SECTION\b/;
const OLD_SVG = /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i;

describe('平面图：DXF 识别不回溯（CodeQL #13 #14）', () => {
  it('对抗输入限时内判为不是 DXF', () => {
    for (const s of ['999' + '\n\n\n999'.repeat(1000) + 'x', '999\n' + '\r\n999\n'.repeat(1000), '\n'.repeat(4000) + 'x', ' \r\n'.repeat(1300) + '0']) {
      const r = timed(() => isDxf(enc(s)));
      expect(r.value).toBe(false);
      expect(r.ms).toBeLessThan(LIMIT_MS);
    }
  });

  it('正常文件照旧认得出：999 注释、CRLF、BOM、开头空行、0 与 SECTION 之间空行', () => {
    const yes = [
      floorplanSampleDxf(),
      '0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n',
      '999\nmade by AutoCAD\n0\nSECTION\n',
      '999\nfirst\n999\n\n0\nSECTION\n',
      '999\r\ncomment\r\n  0\r\nSECTION\r\n2\r\nHEADER\r\n',
      '﻿0\nSECTION\n',
      '\n\n  0  \n\n  SECTION\n',
    ];
    const no = ['0\nENTITIES\n', '999\ncomment\n', '9990\nSECTION\n', '0\nSECTIONS\n', '0 SECTION\n', 'AC1032\0\0', '%PDF-1.7', '楼层,编码\nL3,S301', ''];
    for (const s of yes) expect(isDxf(enc(s)), JSON.stringify(s.slice(0, 40))).toBe(true);
    for (const s of no) expect(isDxf(enc(s)), JSON.stringify(s)).toBe(false);
    // 与原来的正则逐个对照（BOM 由 isDxf 先去掉，不在对照里）
    for (const s of [...yes, ...no].filter((x) => !x.startsWith('﻿'))) expect(isDxf(enc(s)), JSON.stringify(s.slice(0, 40))).toBe(OLD_DXF.test(s));
  });

  it('文件头里 $ACADVER、$DWGCODEPAGE 后面一长串空行：限时内读完（原来平方级回溯）', () => {
    for (const key of ['$ACADVER', '$DWGCODEPAGE']) {
      const s = `0\nSECTION\n2\nHEADER\n9\n${key}${'\n'.repeat(60_000)}x\n0\nENDSEC\n0\nEOF\n`;
      const r = timed(() => errorCode(() => readDxf(enc(s))));
      expect(r.ms, key).toBeLessThan(LIMIT_MS);
    }
  });
});

describe('UI 工作台素材：SVG 识别不回溯（CodeQL #15）', () => {
  it('对抗输入限时内判为不是 SVG，上传接口照旧拒绝', () => {
    const inputs = ['<!--' + '--><!--'.repeat(1000) + 'x', '<!--' + '-'.repeat(200_000), '<?xml' + ' '.repeat(200_000), ' '.repeat(200_000) + 'x'];
    for (const s of inputs) {
      const r = timed(() => startsAsSvg(s));
      expect(r.value).toBe(false);
      expect(r.ms).toBeLessThan(LIMIT_MS);
      const p = timed(() => errorCode(() => parseStudioAsset(Buffer.from(s + '</svg>').toString('base64'))));
      expect(p.value).toBe('ASSET_TYPE');
      expect(p.ms).toBeLessThan(LIMIT_MS);
    }
  });

  it('几兆的注释后面跟 <svg>：线性扫完、认得出', () => {
    const r = timed(() => startsAsSvg('<!---->'.repeat(600_000) + '<svg>'));
    expect(r.value).toBe(true);
    expect(r.ms).toBeLessThan(LIMIT_MS);
  });

  it('正常 SVG 照旧认得出：XML 声明、多段注释、DOCTYPE、大小写', () => {
    const yes = [
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      '  \n<SVG viewBox="0 0 1 1">',
      '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Generator: Figma -->\n<!-- a - b -- c -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">\n<svg>',
      '<!----><!---->\n<svg\n>',
      '<!-- <svg> -->\n<svg>',
    ];
    const no = ['<svgx>', '<html><svg>', '<!-- 没写完 <svg>', '<?xml?><div/><svg>', '<!DOCTYPE html><svg>', ''];
    for (const s of yes) expect(startsAsSvg(s), s).toBe(true);
    for (const s of no) expect(startsAsSvg(s), s).toBe(false);
    for (const s of [...yes, ...no]) expect(startsAsSvg(s), s).toBe(OLD_SVG.test(s));
    // 只有一处比原来严：两段注释之间夹着正文（原来的懒惰匹配能跨过第一个 --> 把它算进注释），这本来就不是合法的 XML
    expect(OLD_SVG.test('<!-- a --> 正文 --> <svg>')).toBe(true);
    expect(startsAsSvg('<!-- a --> 正文 --> <svg>')).toBe(false);
  });

  it('上传接口：正常 SVG 收下、带脚本的照旧拒绝', () => {
    const ok = '<?xml version="1.0"?><!-- x --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20"/></svg>\n';
    const parsed = parseStudioAsset(Buffer.from(ok).toString('base64'));
    expect(parsed.mime).toBe('image/svg+xml');
    expect([parsed.width, parsed.height]).toEqual([40, 20]);
    const bad = '<!-- x --><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    expect(errorCode(() => parseStudioAsset(Buffer.from(bad).toString('base64')))).toBe('ASSET_SVG_UNSAFE');
  });
});
