// 新增 SKU 的「名称相近」（src/shared/material-similar.ts），不要数据库。
import { expect, it } from 'vitest';
import { nameSimilarity, SIMILAR_MIN, similarByName } from '../src/shared/material-similar';

it('标点、空格、全角不算差别；一个包着另一个、差一两个字的提醒；不相干的不提醒', () => {
  expect(nameSimilarity('洗发水（5L）', '洗发水 ５ｌ')).toBe(1);
  for (const [a, b] of [
    ['一次性拖鞋', '一次性棉拖鞋'],
    ['面巾纸', '面巾纸大包'],
    ['浴巾70*140', '浴巾 70×150'],
  ] as const)
    expect(nameSimilarity(a, b), `${a} / ${b}`).toBeGreaterThanOrEqual(SIMILAR_MIN);
  for (const [a, b] of [
    ['一次性拖鞋', '一次性牙刷'],
    ['土豆', '土豆淀粉增稠剂'],
    ['洗发水', '洗衣液'],
    ['', '拖鞋'],
  ] as const)
    expect(nameSimilarity(a, b), `${a} / ${b}`).toBeLessThan(SIMILAR_MIN);
  expect(similarByName('大毛巾', [{ name: '毛巾' }, { name: '大毛巾' }, { name: '垃圾袋' }]).map((m) => m.name)).toEqual(['大毛巾', '毛巾']);
});
