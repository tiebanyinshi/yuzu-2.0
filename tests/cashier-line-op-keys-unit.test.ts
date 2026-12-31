// 收银台「单项操作」接不接键盘（试营业前排查，2026-12-31）：点中一项以后按 F8 问「收多少」、「全部功能 → 转项」问「转到哪张」，
// 敲的数字全进了单项操作（1 赠送 / 2 打折 / 3 改价 / 4 退项），牛肉面真的被赠送掉了。
// 拦什么：页面在问一句、上面盖着别的框、光标在别的输入框里，它还接键。它自己的子步骤（打几折、改成多少、原因）照旧。秒级，不连数据库。
import { expect } from 'vitest';
import { test } from './steps';
import { lineOpTakesKeys, lineOpWhyNot } from '../src/client/features/frontline/CashierLineOps';

/** 假的页面元素：装着哪几样 */
const box = (...inside: object[]) => {
  const self = { contains: (x: object | null) => x === self || inside.includes(x as object) };
  return self as unknown as Node;
};
const el = (tagName: string, type = '') => ({ tagName, type, isContentEditable: false }) as unknown as EventTarget;

test('单项操作接不接键盘', async ({ step }) => {
  const body = el('BODY');
  const reason = el('INPUT', 'text');
  const strip = box(reason);

  await step('平常：展开着就接（数字选赠送、打折、改价、退项）；光标在它自己的原因、金额框里也接', () => {
    expect(lineOpTakesKeys(strip, body, [], false)).toBe(true);
    expect(lineOpTakesKeys(strip, el('BUTTON'), [], false)).toBe(true);
    expect(lineOpTakesKeys(strip, reason, [], false)).toBe(true);
  });

  await step('页面正在问一句（收多少、转到哪张）：一个键都不接，哪怕光标还在它的原因框里', () => {
    for (const at of [body, reason, el('INPUT', 'text')]) expect(lineOpTakesKeys(strip, at, [], true)).toBe(false);
  });

  await step('光标在别的输入框（命令栏、找功能、补录条）：不接；勾完左边手牌的勾选框接着按照样接', () => {
    for (const at of [el('INPUT', 'text'), el('TEXTAREA'), el('SELECT')]) expect(lineOpTakesKeys(strip, at, [], false)).toBe(false);
    expect(lineOpTakesKeys(strip, el('INPUT', 'checkbox'), [], false)).toBe(true);
  });

  await step('上面盖着别的框（换牌、退款、授权）：不接；房态中心的账单框里展开的，装着它的那个框不算', () => {
    expect(lineOpTakesKeys(strip, body, [box()], false)).toBe(false);
    expect(lineOpTakesKeys(strip, body, [box(strip)], false)).toBe(true);
    expect(lineOpTakesKeys(strip, body, [box(strip), box()], false)).toBe(false);
  });

  await step('还没画出来：不接', () => {
    expect(lineOpTakesKeys(null, body, [], false)).toBe(false);
  });
});

test('按了回车办不成，写明还差什么（cash4-2）；填够了不写', () => {
  expect(lineOpWhyNot('void', null, '退')).toBe('退项原因至少写 2 个字，接着敲就行');
  expect(lineOpWhyNot('free', 0, ' 送 ')).toBe('赠送原因至少写 2 个字，接着敲就行');
  expect(lineOpWhyNot('rate', null, '')).toContain('8 是八折'); // 八折写成 80
  expect(lineOpWhyNot('price', null, '')).toContain('先写改成多少钱');
  expect(lineOpWhyNot('void', null, '客人不要了')).toBeNull();
  expect(lineOpWhyNot('rate', 8000, '')).toBeNull(); // 打折、改价的原因选填
  expect(lineOpWhyNot('restore', null, '')).toBeNull();
  expect(lineOpWhyNot(null, null, '')).toBeNull();
});
