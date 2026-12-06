// 8.1.19（品牌部《工作台需求汇总 1.3》，店主 2026-11-20「所有的英文字体都要替换为数据包提供的示例字体」，PENDING_DECISIONS.md PD1、PD5）：
// 电子菜单里的英文一律先用授权的品牌英文字体 ABC Arizona Flare（Tangqi Brand En；中文字体串里是只含拉丁字母的 Tangqi Brand Latin）。
// 核对样式表里的三串字体与工作台主题的每个字体选项：行框字体之后紧跟着品牌字体。

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMENU_SURFACE } from '../src/shared/studio/surfaces';

const css = readFileSync(new URL('../src/client/features/emenu/emenu.css', import.meta.url), 'utf8');
const stackOf = (name: string) => {
  const m = new RegExp(`${name}:\\s*([^;]+);`).exec(css);
  if (!m) throw new Error(`样式表里没有 ${name}`);
  return m[1]!.split(',').map((f) => f.trim().replace(/^'|'$/g, ''));
};
const split = (stack: string) => stack.split(',').map((f) => f.trim().replace(/^'|'$/g, ''));

describe('电子菜单的英文都先用品牌字体（8.1.19）', () => {
  it('样式表：英文、衬线展示体、中文三串字体，行框之后就是品牌字体', () => {
    expect(stackOf('--em-en').slice(0, 2)).toEqual(['Em Box En', 'Tangqi Brand En']);
    // 衬线展示体（菜品英文名、顶栏分类英文）8.3.9 起统一是随应用打包的 Lusitana，排在品牌字体前面（PE1）
    expect(stackOf('--em-en-display').slice(0, 4)).toEqual(['Em Box En', 'Lusitana', 'Tangqi Brand En', 'Playfair Display']);
    // 品牌部《工作台需求汇总 1.31》（ZF1）：没放授权文件时，中文里的数字、字母落到 Em Zh Num（Average Sans），再往后才是朱雀仿宋
    expect(stackOf('--em-zh').slice(0, 4)).toEqual(['Em Box Zh', 'Tangqi Brand Latin', 'Em Zh Num', 'Zhuque Fangsong']);
  });

  it('工作台主题：每个英文字体选项都先用品牌字体；每个中文选项里的字母也是', () => {
    for (const f of EMENU_SURFACE.fonts.en) expect(split(f.stack).slice(0, 2), f.key).toEqual(['Em Box En', 'Tangqi Brand En']);
    for (const f of EMENU_SURFACE.fonts.zh) expect(split(f.stack).slice(0, 3), f.key).toEqual(['Em Box Zh', 'Tangqi Brand Latin', 'Em Zh Num']);
  });
});

describe('菜品英文名、分类英文用 Lusitana（8.3.9，PE1）', () => {
  it('随应用打包的就是品牌部给的那份（原样、没改名），许可文件跟着；量字宽的那串字体与样式表一致', () => {
    const font = readFileSync(new URL('../src/client/features/emenu/fonts/Lusitana-Regular.ttf', import.meta.url));
    expect(createHash('sha256').update(font).digest('hex')).toBe('a8516f2a7e397be6e072537eb3c5a4b1bb54b901d65d5a461f301d98ec022b98');
    const ofl = readFileSync(new URL('../src/client/features/emenu/fonts/OFL.txt', import.meta.url), 'utf8');
    expect(ofl).toContain('Reserved Font Name Lusitana');
    expect(ofl).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(css).toMatch(/font-family: 'Lusitana';[\s\S]*?src: url\('\.\/fonts\/Lusitana-Regular\.ttf'\) format\('truetype'\)/);
    const header = readFileSync(new URL('../src/client/features/emenu/header.tsx', import.meta.url), 'utf8');
    const measured = split(/const EN_FONTS = "([^"]+)"/.exec(header)![1]!);
    expect(measured.slice(0, 3)).toEqual(stackOf('--em-en-display').slice(1, 4));
  });
});

describe('中文里的数字、字母与手牌号同一款（《工作台需求汇总 1.31》，ZF1）', () => {
  it('Em Zh Num 就是随应用打包的 Average Sans，只管数字与大小写字母；顶栏量字宽的中文字体串也带上它', () => {
    const face = /@font-face \{\s*font-family: 'Em Zh Num';([\s\S]*?)\}/.exec(css)?.[1] ?? '';
    expect(face).toContain("url('@fontsource/average-sans/files/average-sans-latin-400-normal.woff2')");
    expect(face).toMatch(/unicode-range: U\+0030-0039, U\+0041-005A, U\+0061-007A;/);
    const header = readFileSync(new URL('../src/client/features/emenu/header.tsx', import.meta.url), 'utf8');
    const measured = split(/const ZH_FONTS = "([^"]+)"/.exec(header)![1]!);
    expect(measured.slice(0, 3)).toEqual(stackOf('--em-zh').slice(1, 4));
  });
});
