// 水吧饮品的温度、糖度（店主 2026-12-15，docs/WATER_DRINKS.md）：纯规则，不连库。
// 拦：店主饮品表里的写法读不进来（「/」隔开、「无糖（不推荐）」带括号、「冰沙」只有一种）、空着被当成一种、加价写法读错、
// 换温度糖度时把别的做法组弄丢、同一个名字写在两组里、超过一道菜的做法上限照样存。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { fixedMethodBadges, hasSelectableMethods, MAX_DISH_METHOD_LENGTH, MAX_DISH_METHODS, singleRequiredMethods, type DishMethodGroup, type DishMethodOption } from '../src/shared/dishes';
import {
  MAX_WATER_CHOICES,
  mergeWater,
  parseWaterChoices,
  parseWaterExtraSpecs,
  splitWater,
  toggleWaterChoice,
  waterChoicesText,
  waterExtraText,
  waterPresetsOf,
  waterTextOf,
  type WaterChoice,
} from '../src/shared/water-drinks';

const ok = (raw: string) => {
  const r = parseWaterChoices(raw, '温度');
  if (!r.ok) throw new Error(r.message);
  return r;
};
const bad = (raw: string) => {
  const r = parseWaterChoices(raw, '糖度');
  expect(r.ok, raw).toBe(false);
  return r.ok ? '' : r.message;
};
const names = (list: readonly WaterChoice[]) => list.map((c) => c.name);

test('一格的写法', async ({ step }) => {
  await step('店主饮品表里的几种写法都认', () => {
    expect(names(ok('正常冰/少冰/少少冰/去冰').choices)).toEqual(['正常冰', '少冰', '少少冰', '去冰']);
    expect(names(ok('正常糖/少糖/少少糖/无糖（不推荐）').choices)).toEqual(['正常糖', '少糖', '少少糖', '无糖（不推荐）']);
    expect(ok('冰沙')).toEqual({ ok: true, choices: [{ name: '冰沙', price: 0 }], text: '冰沙' });
    expect(ok(' 冷 / 热 ').text).toBe('冷/热');
  });
  await step('全角斜杠、顿号、逗号、空格、换行也当隔开；整理成「/」', () => expect(ok('正常冰／少冰、去冰，常温\n热').text).toBe('正常冰/少冰/去冰/常温/热'));

  await step('空着、「无」「不设」= 这杯不设这一项', () => {
    for (const raw of ['', '   ', '无', '不设']) expect(ok(raw)).toEqual({ ok: true, choices: [], text: '' });
  });
  await step('加价写在后面「+元」，加号两边的空格、¥、元都认；整理后的写法读回一样', () => {
    const r = ok('冷/热 + 2/加冰+¥0.5/双倍+3元');
    expect(r.choices).toEqual([
      { name: '冷', price: 0 },
      { name: '热', price: 200 },
      { name: '加冰', price: 50 },
      { name: '双倍', price: 300 },
    ]);
    expect(r.text).toBe('冷/热+2/加冰+0.50/双倍+3');
    expect(ok(r.text).choices).toEqual(r.choices);
  });
  await step('一长串空格、制表符不拖慢（CodeQL #644：原来的「\\s*[+]\\s*」要平方的时间）；加号两边的空格只在同一段里拼回', () => {
    const started = performance.now();
    expect(ok(`冷${'\t'.repeat(50_000)}热`).text).toBe('冷/热');
    expect(ok(`冷${' '.repeat(50_000)}+${' '.repeat(50_000)}2`).text).toBe('冷+2');
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(ok('冷 \t + \t 2 / 热').text).toBe('冷+2/热');
    expect(bad('热+/冷')).toContain('看不懂');
  });
  await step('看不懂的、太长的、重复的、太多的、加价太大的拒绝，说清是哪一项', () => {
    expect(bad('少糖+')).toContain('糖度「少糖+」看不懂');
    expect(bad('糖度：少糖')).toContain('看不懂');
    expect(bad('超级无敌巨无霸少少糖')).toContain(`一种最多 ${MAX_DISH_METHOD_LENGTH} 个字`);
    expect(bad('少糖/少糖')).toContain('「少糖」写了两次');
    expect(bad(Array.from({ length: MAX_WATER_CHOICES + 1 }, (_, i) => `糖${i}`).join('/'))).toContain(`最多 ${MAX_WATER_CHOICES} 种`);
    expect(bad('少糖+1000')).toContain('加价不对');
  });
  await step('标准写法：加价整元不带小数', () => {
    expect(
      waterChoicesText([
        { name: '热', price: 200 },
        { name: '冷', price: 0 },
        { name: '大', price: 250 },
      ]),
    ).toBe('热+2/冷/大+2.50');
  });
});

const spec: DishMethodGroup = { name: '规格', required: true };
const options: DishMethodOption[] = [
  { name: '正常冰', group: '温度', price: 0 },
  { name: '去冰', group: '温度', price: 0 },
  { name: '中杯', group: '规格', price: 0 },
  { name: '大杯', group: '规格', price: 300 },
  { name: '少糖', group: '糖度', price: 0 },
  { name: '打包', group: '', price: 0 },
];
const groups: DishMethodGroup[] = [{ name: '温度', required: false }, spec, { name: '糖度', required: true }];

test('拆开与换上', async ({ step }) => {
  await step('拆出温度、糖度，别的做法组与不分组的原样留着', () => {
    const s = splitWater(options, groups);
    expect(names(s.temp)).toEqual(['正常冰', '去冰']);
    expect(names(s.sugar)).toEqual(['少糖']);
    expect(s.others.groups).toEqual([spec]);
    expect(s.others.options.map((o) => o.name)).toEqual(['中杯', '大杯', '打包']);
    expect(waterTextOf(options, groups)).toEqual({ temp: '正常冰/去冰', sugar: '少糖' });
  });
  await step('换上新的：温度、糖度在前且必选，别的组接在后面；没给的那一项照原样（连原来的必选设置）', () => {
    const r = mergeWater({ options, groups }, { sugar: ok('正常糖/无糖').choices });
    if (!r.ok) throw new Error(r.message);
    expect(r.groups).toEqual([{ name: '温度', required: false }, { name: '糖度', required: true }, spec]);
    expect(r.options.map((o) => `${o.group}:${o.name}`)).toEqual(['温度:正常冰', '温度:去冰', '糖度:正常糖', '糖度:无糖', '规格:中杯', '规格:大杯', ':打包']);
    const both = mergeWater({ options, groups }, { temp: ok('冰沙').choices, sugar: [] });
    if (!both.ok) throw new Error(both.message);
    expect(both.groups).toEqual([{ name: '温度', required: true }, spec]);
    expect(both.options.filter((o) => o.group === '温度' || o.group === '糖度')).toEqual([{ name: '冰沙', group: '温度', price: 0 }]);
  });
  await step('新饮品：只有温度、糖度', () => {
    const r = mergeWater({ options: [], groups: [] }, { temp: ok('冷/热+2').choices, sugar: ok('无糖').choices });
    expect(r).toEqual({
      ok: true,
      groups: [
        { name: '温度', required: true },
        { name: '糖度', required: true },
      ],
      options: [
        { name: '冷', group: '温度', price: 0 },
        { name: '热', group: '温度', price: 200 },
        { name: '无糖', group: '糖度', price: 0 },
      ],
    });
  });
  await step('同一个名字写在两处、超过一道菜的做法上限的拒绝', () => {
    const clash = mergeWater({ options, groups }, { temp: ok('打包/去冰').choices });
    expect(clash).toEqual({ ok: false, message: '「打包」在温度和其他做法里都有：一种只能写在一处' });
    const across = mergeWater({ options: [], groups: [] }, { temp: ok('常温').choices, sugar: ok('常温').choices });
    expect(across.ok).toBe(false);
    const many = Array.from({ length: MAX_WATER_CHOICES }, (_, i) => ({ name: `甲${i}`, price: 0 }));
    const loose = Array.from({ length: MAX_DISH_METHODS - MAX_WATER_CHOICES }, (_, i) => ({ name: `乙${i}`, group: '', price: 0 }));
    const over = mergeWater({ options: loose, groups: [] }, { temp: many, sugar: [{ name: '丙', price: 0 }] });
    expect(over.ok ? '' : over.message).toContain(`最多 ${MAX_DISH_METHODS} 种`);
  });
});

describe('常用的写法', () => {
  it('店里用得多的在前，再接上内置的；去重、限个数', () => {
    expect(waterPresetsOf(['冷/热', '正常冰/少冰/少少冰/去冰', '冷/热', '', '冰沙/去冰'], 'temp', 4)).toEqual(['冷/热', '正常冰/少冰/少少冰/去冰', '冰沙/去冰', '冰沙']);
    expect(waterPresetsOf([], 'sugar')).toEqual(['正常糖/少糖/少少糖/无糖（不推荐）', '无糖']);
  });
});

describe('单选项点选与单选项必选组联动（WD13–WD14）', () => {
  it('toggleWaterChoice 支持一键勾选和取消，保留其他项加价；语法错误时不破坏原文', () => {
    expect(toggleWaterChoice('', '热', '温度')).toBe('热');
    expect(toggleWaterChoice('冷/热+2', '少冰', '温度')).toBe('冷/热+2/少冰');
    expect(toggleWaterChoice('冷/热+2', '热', '温度')).toBe('冷');
    expect(toggleWaterChoice('热+', '冷', '温度')).toBeNull();
  });

  it('parseWaterExtraSpecs 与 waterExtraText 支持自定义规格组与可多选标签互转，并拦截非法写法', () => {
    const raw = '杯型（必选）：中杯/大杯+4；奶底：鲜奶、燕麦奶+3；去奶盖/不要吸管/双份浓缩+5';
    const p = parseWaterExtraSpecs(raw);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.groups).toEqual([
      { name: '杯型', required: true },
      { name: '奶底', required: false },
    ]);
    expect(p.options).toEqual([
      { name: '中杯', group: '杯型', price: 0 },
      { name: '大杯', group: '杯型', price: 400 },
      { name: '鲜奶', group: '奶底', price: 0 },
      { name: '燕麦奶', group: '奶底', price: 300 },
      { name: '去奶盖', group: '', price: 0 },
      { name: '不要吸管', group: '', price: 0 },
      { name: '双份浓缩', group: '', price: 500 },
    ]);
    expect(p.text).toBe('杯型（必选）：中杯/大杯+4；奶底：鲜奶/燕麦奶+3；去奶盖/不要吸管/双份浓缩+5');
    expect(waterExtraText(p.options, p.groups)).toBe(p.text);

    // 拦截温度/糖度误填进自定义规格、组名超长、重名、空选项
    const dupWater = parseWaterExtraSpecs('温度：冷/热');
    expect(dupWater.ok ? '' : dupWater.message).toContain('请填在前面的「温度」列里');
    const emptyGroup = parseWaterExtraSpecs('杯型（必选）：');
    expect(emptyGroup.ok ? '' : emptyGroup.message).toContain('至少写一个选项');
    const dupAcross = parseWaterExtraSpecs('杯型：大杯；大杯');
    expect(dupAcross.ok ? '' : dupAcross.message).toContain('一种只能写在一处');
  });

  it('mergeWater 支持连同自定义规格与标签一起替换，并校验跨组重名与上限', () => {
    const extra = parseWaterExtraSpecs('杯型（必选）：中杯/大杯+4；去奶盖');
    if (!extra.ok) throw new Error(extra.message);
    const merged = mergeWater({ options: [], groups: [] }, { temp: [{ name: '热', price: 0 }], sugar: [], others: { options: extra.options, groups: extra.groups } });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.groups).toEqual([
      { name: '温度', required: true },
      { name: '杯型', required: true },
    ]);
    expect(merged.options.map((o) => `${o.group}:${o.name}`)).toEqual(['温度:热', '杯型:中杯', '杯型:大杯', ':去奶盖']);
  });

  it('单选项必选组自动带出与跳过弹窗判断', () => {
    const hotOnlyOpts: DishMethodOption[] = [{ name: '热', group: '温度', price: 0 }];
    const hotOnlyGroups: DishMethodGroup[] = [{ name: '温度', required: true }];
    expect(singleRequiredMethods(hotOnlyOpts, hotOnlyGroups).map((o) => o.name)).toEqual(['热']);
    expect(hasSelectableMethods(hotOnlyOpts, hotOnlyGroups)).toBe(false);
    expect(fixedMethodBadges(hotOnlyOpts, hotOnlyGroups)).toEqual(['仅热']);

    // 有其他多选项必选组或自定义可多选标签时仍需弹窗
    const hotPlusSugarOpts: DishMethodOption[] = [
      { name: '热', group: '温度', price: 0 },
      { name: '正常糖', group: '糖度', price: 0 },
      { name: '少糖', group: '糖度', price: 0 },
    ];
    const hotPlusSugarGroups: DishMethodGroup[] = [
      { name: '温度', required: true },
      { name: '糖度', required: true },
    ];
    expect(singleRequiredMethods(hotPlusSugarOpts, hotPlusSugarGroups).map((o) => o.name)).toEqual(['热']);
    expect(hasSelectableMethods(hotPlusSugarOpts, hotPlusSugarGroups)).toBe(true);
    expect(fixedMethodBadges(hotPlusSugarOpts, hotPlusSugarGroups)).toEqual(['仅热']);

    const hotPlusLoose: DishMethodOption[] = [
      { name: '冰沙', group: '温度', price: 0 },
      { name: '去奶盖', group: '', price: 0 },
    ];
    expect(hasSelectableMethods(hotPlusLoose, hotOnlyGroups)).toBe(true);
    expect(fixedMethodBadges(hotPlusLoose, hotOnlyGroups)).toEqual(['冰沙']);
  });
});
