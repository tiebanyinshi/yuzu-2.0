// 发卡台「在店已登记」选中的那一组（试营业前排查，2026-12-31）：原来记的是第几行，别的机器发了新牌、清单往下移一行，
// 选中的就成了另一组，接着按 Delete、+、F8 落到别人那一组。拦的是：清单变了以后选中的跟着行号走、不跟着人走。
import { expect } from 'vitest';
import { test } from './steps';
import { pickRow, rowOf } from '../src/client/features/frontline/issueDeskGroupCursor';
import type { IssueGroup } from '../src/client/features/frontline/issueDeskModel';

const group = (...visits: number[]) => ({ key: `v${visits[0]}`, tags: visits.map((id) => ({ code: `A${id}`, visit: { id } })) }) as unknown as IssueGroup;

test('在店已登记：选中的跟着人，不跟着行号', async ({ step }) => {
  await step('选中第 1 组，别处又发了两组：还是原来那一组', () => {
    const before = [group(3), group(2), group(1)];
    const p = pickRow(before, 0);
    expect(rowOf([group(5), group(4), ...before], p)).toBe(2);
  });
  await step('那一组加了人、换了编组、先走了一位：照样认得出', () => {
    const p = pickRow([group(7, 8), group(6)], 0);
    expect(rowOf([group(6), group(9, 8)], p)).toBe(1);
  });
  await step('刚发出去、清单还没取回来：先停在最上面，取回来就是他们那一组', () => {
    const p = { visits: [11], row: 0 };
    expect(rowOf([group(10)], p)).toBe(0);
    expect(rowOf([group(12), group(11), group(10)], p)).toBe(1);
  });
  await step('那一组都走了停在原来那一行；清单短了、空了不越界', () => {
    const p = pickRow([group(1), group(2), group(3)], 2);
    expect(rowOf([group(1), group(2)], p)).toBe(1);
    expect(rowOf([], p)).toBe(0);
    expect(rowOf([group(1), group(2)], { visits: null, row: 0 })).toBe(0);
  });
});
