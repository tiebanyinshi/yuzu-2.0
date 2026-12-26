// 按名称给没归类的 SKU 建议小类（店主 2026-12-26，docs/DEPT_ASSETS.md 第 3.1 节）。
// 拦的是：词表里写了分类表没有的编码；名称里带着别的品名时分错（酱油碟是碟，不是酱油）；没把握的硬猜一个。
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { guessCategoryCode } from '../src/shared/category-guess';

const codesIn = (path: string, re: RegExp) => new Set([...readFileSync(new URL(path, import.meta.url), 'utf8').matchAll(re)].map((m) => m[1]!));

it('词表里的小类编码，内置的分类表里都有', () => {
  const known = codesIn('../src/server/migrations/1144_material_categories_v2.sql', /^ {2}\('(\d{4})'/gm);
  const used = codesIn('../src/shared/category-guess.ts', /'(\d{4})'/g);
  expect(known.size).toBe(122);
  expect([...used].filter((c) => !known.has(c))).toEqual([]);
});

it.each([
  ['菠菜', '食品类/蔬菜', '0101'],
  ['平板拖把', '物料类/清洁用具', '0907'],
  ['抽取式面巾纸 200 抽', '', '0407'],
  ['一次性拖鞋', '物料类/一次性用品', '0406'],
])('%s（%s）→ %s', (name, category, code) => {
  expect(guessCategoryCode(name, category)).toBe(code);
});

it('写在名称末尾的品名才是它本身；没把握的不猜', () => {
  expect(guessCategoryCode('酱油碟', '')).not.toBe('0109');
  expect(guessCategoryCode('说不清的东西', '杂项')).toBeNull();
});

it('品名在末尾就认得出，前面带的编码、批次不影响；浏览器用例的随机码照这样放', () => {
  for (const code of ['a64f11', 'bb36db', '1c2e3f', '000000', 'ffffff', 'fa4a4b']) {
    expect(guessCategoryCode(`${code}验收牛肉`, '')).toBe('0103');
    expect(guessCategoryCode(`${code}验收浴巾`, '')).not.toMatch(/^01/);
  }
});
