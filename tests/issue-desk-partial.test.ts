// 1205-02 复核（PR 245 审查）：发卡台一单超过一次能提交的位数、后面一次没发成，留在接待单里的人数。
// 这里核对：没发的牌回到男 / 女格，按留下的人数重新分牌正好是没发的那几张、不多分。
// 1 米以下儿童（店主 2026-12-17，docs/KIDS_REGISTRATION.md）不占牌：男童记在这一单第一张男宾牌、女童记在第一张女宾牌，
// 没有那一边的记在第一张；只发出去一部分时，记在没发的牌上的儿童留下、接着发时再记。秒级，不连数据库。

import { expect } from 'vitest';
import { test } from './steps';
import type { AreaStatus } from '../src/shared/desk-areas';
import type { BoardTag } from '../src/shared/frontdesk';
import { kidHosts, kidsLeftAfterPartial, leftAfterPartial, planTags, type Sex } from '../src/client/features/frontline/issueDeskModel';

const tag = (code: string, zone: Sex) => ({ code, zone, kind: 'normal', active: true, locked: false, serviceStatus: 'normal', visit: null }) as unknown as BoardTag;
const TAGS = [...Array.from({ length: 20 }, (_, i) => tag(`A${101 + i}`, 'male')), ...Array.from({ length: 6 }, (_, i) => tag(`B${201 + i}`, 'female'))];
const area = (zone: Sex, name: string) => ({ zone, area: name, total: 20, inStore: 0, free: 20, recent: 0, lastIssuedAt: null, state: 'normal', recommended: true }) as AreaStatus;
const AREAS = [area('male', 'A'), area('female', 'B')];
const NO_PREF = { male: null, female: null };
const NO_MANUAL = { male: [], female: [] };

const order = (adults: Record<Sex, number>, manual: Record<Sex, string[]> = NO_MANUAL) => planTags(TAGS, AREAS, (s) => adults[s], NO_PREF, manual);
const num = (s: string) => (s ? Number(s) : 0);

test('leftAfterPartial：只发出去一部分以后留在接待单里的', async ({ step }) => {
  await step('男宾 9 + 女宾 1，第一次发了 8 张男宾和那张女宾：留下 1 张男宾，按留下的重新分正好是那一张', () => {
    const first = order({ male: 9, female: 1 });
    const got = new Set([...first.male.codes.slice(0, 8), ...first.female.codes]);
    const left = leftAfterPartial(first, got);
    expect(left.manual).toEqual({ male: [first.male.codes[8]], female: [] });
    expect(left.buf).toEqual({ male: '1', female: '' });
    const again = order({ male: num(left.buf.male), female: num(left.buf.female) }, left.manual);
    expect(again.male.codes).toEqual(left.manual.male);
    expect(again.female.codes).toEqual([]);
  });
  await step('两边都没发完：没发的照原顺序留作手点', () => {
    const first = order({ male: 10, female: 4 });
    const got = new Set(first.male.codes.slice(0, 10).concat(first.female.codes.slice(0, 2)));
    expect(leftAfterPartial(first, got)).toEqual({ manual: { male: [], female: first.female.codes.slice(2) }, buf: { male: '', female: '2' } });
  });
});

test('kidHosts：1 米以下儿童记在哪张牌上', async ({ step }) => {
  await step('爸爸妈妈带一男一女：男童记第一张男宾牌，女童记第一张女宾牌', () => {
    const plan = order({ male: 1, female: 1 });
    expect(kidHosts(plan, { boys: 1, girls: 1 })).toEqual({ [plan.male.codes[0]!]: { boys: 1, girls: 0 }, [plan.female.codes[0]!]: { boys: 0, girls: 1 } });
  });
  await step('只有妈妈带男童：没有男宾，记在第一张牌（妈妈的牌）', () => {
    const plan = order({ male: 0, female: 1 });
    expect(kidHosts(plan, { boys: 2, girls: 0 })).toEqual({ [plan.female.codes[0]!]: { boys: 2, girls: 0 } });
  });
  await step('只有爸爸带一男一女：两位都记在爸爸的牌上', () => {
    const plan = order({ male: 2, female: 0 });
    expect(kidHosts(plan, { boys: 1, girls: 1 })).toEqual({ [plan.male.codes[0]!]: { boys: 1, girls: 1 } });
  });
  await step('只填了儿童、没有大人：一张都不记（页面拦住不发）', () => {
    expect(kidHosts(order({ male: 0, female: 0 }), { boys: 1, girls: 0 })).toEqual({});
  });
  await step('没有儿童：什么都不记', () => {
    expect(kidHosts(order({ male: 3, female: 2 }), { boys: 0, girls: 0 })).toEqual({});
  });
});

test('kidsLeftAfterPartial：只发出去一部分时还没记上的儿童', async ({ step }) => {
  const plan = order({ male: 2, female: 2 });
  const hosts = kidHosts(plan, { boys: 1, girls: 2 });
  await step('记男童的那张发出去了、记女童的没发：女童留下', () => {
    expect(kidsLeftAfterPartial(hosts, new Set(plan.male.codes))).toEqual({ boys: 0, girls: 2 });
  });
  await step('都发出去了：没有留下的', () => {
    expect(kidsLeftAfterPartial(hosts, new Set([...plan.male.codes, ...plan.female.codes]))).toEqual({ boys: 0, girls: 0 });
  });
  await step('都没发出去：全留下', () => {
    expect(kidsLeftAfterPartial(hosts, new Set())).toEqual({ boys: 1, girls: 2 });
  });
});
