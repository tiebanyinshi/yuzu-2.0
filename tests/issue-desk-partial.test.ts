// 1205-02 复核（PR 245 审查）：发卡台一单超过一次能提交的位数、后面一次没发成，留在接待单里的人数。
// 这里核对：没发的牌回到男 / 女格，按留下的人数重新分牌正好是没发的那几张、不多分。
// 1 米以下儿童（店主 2026-12-17，docs/KIDS_REGISTRATION.md）不占牌：男童记在这一单第一张男宾牌、女童记在第一张女宾牌，
// 没有那一边的记在第一张；只发出去一部分时，记在没发的牌上的儿童留下、接着发时再记。秒级，不连数据库。

import { expect } from 'vitest';
import { test } from './steps';
import type { AreaStatus } from '../src/shared/desk-areas';
import type { BoardTag } from '../src/shared/frontdesk';
import {
  cellCount,
  dropCode,
  EMPTY_CELL,
  eraseCell,
  missCell,
  tagIntoCells,
  typeCell,
  type CountCell,
  issueTabs,
  orderCounts,
  carryMarks,
  kidHosts,
  kidsLeftAfterPartial,
  leftAfterPartial,
  movedCodes,
  planTags,
  type AvoidTags,
  type Sex,
} from '../src/client/features/frontline/issueDeskModel';

const tag = (code: string, zone: Sex) => ({ code, zone, kind: 'normal', active: true, locked: false, serviceStatus: 'normal', visit: null }) as unknown as BoardTag;
const TAGS = [...Array.from({ length: 20 }, (_, i) => tag(`A${101 + i}`, 'male')), ...Array.from({ length: 6 }, (_, i) => tag(`B${201 + i}`, 'female'))];
const area = (zone: Sex, name: string) => ({ zone, area: name, total: 20, inStore: 0, free: 20, recent: 0, lastIssuedAt: null, state: 'normal', recommended: true }) as AreaStatus;
const AREAS = [area('male', 'A'), area('female', 'B')];
const NO_PREF = { male: null, female: null };
const NO_MANUAL = { male: [], female: [] };

const order = (adults: Record<Sex, number>, manual: Record<Sex, string[]> = NO_MANUAL) => planTags(TAGS, AREAS, (s) => adults[s], NO_PREF, manual);

test('leftAfterPartial：只发出去一部分以后留在接待单里的', async ({ step }) => {
  await step('男宾 9 + 女宾 1，第一次发了 8 张男宾和那张女宾：留下 1 张男宾，按留下的重新分正好是那一张', () => {
    const first = order({ male: 9, female: 1 });
    const got = new Set([...first.male.codes.slice(0, 8), ...first.female.codes]);
    const left = leftAfterPartial(first, got);
    expect(left.manual).toEqual({ male: [first.male.codes[8]], female: [] });
    expect(left.cells).toMatchObject({ male: { text: '1' }, female: { text: '' } });
    const again = order({ male: cellCount(left.cells.male), female: cellCount(left.cells.female) }, left.manual);
    expect(again.male.codes).toEqual(left.manual.male);
    expect(again.female.codes).toEqual([]);
  });
  await step('两边都没发完：没发的照原顺序留作手点', () => {
    const first = order({ male: 10, female: 4 });
    const got = new Set(first.male.codes.slice(0, 10).concat(first.female.codes.slice(0, 2)));
    expect(leftAfterPartial(first, got)).toMatchObject({ manual: { male: [], female: first.female.codes.slice(2) }, cells: { male: { text: '' }, female: { text: '2' } } });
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

// 防并发 BK19（docs/PENDING_DECISIONS.md「防并发」）：别处发卡台正在发的牌不自动分；换了牌，会员、称呼跟过去
test('planTags：别处正在发的牌', async ({ step }) => {
  const plan = (male: number, avoid: AvoidTags, manual: Record<Sex, string[]> = NO_MANUAL) => planTags(TAGS, AREAS, (s) => (s === 'male' ? male : 0), NO_PREF, manual, avoid).male;
  const busy = (codes: readonly string[], level: 1 | 2 = 2) => new Map(codes.map((c) => [c, level] as const));
  await step('跳过别处正在发的，接着往下分', () => {
    expect(plan(2, new Map()).codes).toEqual(['A101', 'A102']);
    expect(plan(2, busy(['A101', 'A103'])).codes).toEqual(['A102', 'A104']);
  });
  await step('别处放回来的也不跳回去（牌可能已经拿在手上了），别的用完了再用', () => {
    expect(plan(2, busy(['A101', 'A103'], 1)).codes).toEqual(['A102', 'A104']);
    expect(plan(19, new Map([['A101', 2] as const, ['A102', 1] as const])).codes.slice(-1)).toEqual(['A102']);
  });
  await step('空牌只剩别处正在发的：照样分到、不说不够（按 Enter 时再问要不要接手），排在最后', () => {
    const got = plan(20, busy(['A101', 'A102']));
    expect([got.short, got.codes.length, got.codes.slice(-2)]).toEqual([0, 20, ['A101', 'A102']]);
    expect(plan(21, busy(['A101'])).short).toBe(1);
  });
  await step('手点、滴卡的牌照旧先占位，不管别处', () => {
    expect(plan(2, busy(['A105']), { male: ['A105'], female: [] }).codes).toEqual(['A105', 'A101']);
  });
  await step('先找一个能一次放下的区：别处正在发的不算空位', () => {
    const two = [area('male', 'A'), area('male', 'C')];
    const tags = [tag('A1', 'male'), tag('A2', 'male'), tag('C1', 'male'), tag('C2', 'male')];
    const of = (avoid: AvoidTags) => planTags(tags, two, (s) => (s === 'male' ? 2 : 0), NO_PREF, NO_MANUAL, avoid).male.codes;
    expect(of(new Map())).toEqual(['A1', 'A2']);
    expect(of(busy(['A2']))).toEqual(['C1', 'C2']);
  });
});

test('movedCodes、carryMarks：换了牌，会员、称呼、类型跟过去', async ({ step }) => {
  const before = order({ male: 3, female: 1 });
  const after = planTags(TAGS, AREAS, (s) => (s === 'male' ? 3 : 1), NO_PREF, NO_MANUAL, new Map([['A101', 2]]));
  const moved = movedCodes(before, after);
  await step('A101 让出去，换上 A104；没换的不动', () => {
    expect([...moved]).toEqual([['A101', 'A104']]);
    expect(carryMarks({ A101: '王先生', A102: '李先生' }, moved)).toEqual({ A104: '王先生', A102: '李先生' });
    const same = { A102: '李先生' };
    expect(carryMarks(same, moved)).toBe(same);
  });
  await step('人数改少了：少掉的没有换上的，不算换牌', () => {
    expect(movedCodes(before, order({ male: 2, female: 1 })).size).toBe(0);
  });
});

test('发卡台展示统计不改变手牌池顺序和分区', async ({ step }) => {
  const vip = (code: string, zone: Sex) => ({ ...tag(code, zone), kind: 'vip' as const });
  const tags = [vip('B10', 'male'), vip('B2', 'male'), vip('B3', 'female'), vip('A1', 'female'), vip('A9', 'male'), tag('A8', 'male'), tag('B4', 'female')];
  const before = [...tags];
  await step('同前缀跨分区不混用，同行 VIP 跟普通柜，其余数值排序', () => {
    const tabs = issueTabs(tags, [...AREAS].reverse());
    expect(tabs.shownAreas).toEqual(AREAS);
    expect(tabs.vipTabs.map((v) => [v.key, v.list.map((t) => t.code)])).toEqual([
      ['male:vip-only', ['B2', 'B10']],
      ['female:vip-only', ['A1']],
    ]);
    expect(tags).toEqual(before);
    expect(issueTabs(tags, [...AREAS, area('female', 'A'), area('male', 'B')]).vipTabs).toEqual([]);
  });
  await step('按首现顺序保留空前缀、双字母和查不到的牌，VIP 另计', () => {
    const result = orderCounts(['B4', 'B2', 'A8', 'AA2', '001', 'B9', 'A1'], new Map(tags.map((t) => [t.code, t])));
    expect([...result.normal]).toEqual([
      ['B', 2],
      ['A', 1],
      ['AA', 1],
      ['', 1],
    ]);
    expect(result.vip).toBe(2);
  });
});

// 发卡台男 / 女格：人数和牌号共用一格。原来一律接在后面——VIP 8001 进单后格子写着 1，接着敲 8002 成了「没有牌号 18002」；
// 进单 1 张后敲 3 成了 13 位，按回车就真发 13 张（试营业前排查，2026-12-31）
test('男 / 女格：牌进单以后接着敲，从头算', async ({ step }) => {
  type Cells = Record<Sex, CountCell>;
  const typeAll = (c: Cells, s: Sex, text: string): Cells => ({ ...c, [s]: [...text].reduce(typeCell, c[s]) });
  const EMPTY: Cells = { male: EMPTY_CELL, female: EMPTY_CELL };
  const one = tagIntoCells(typeAll(EMPTY, 'male', '8001'), 'male', 'male', 1);

  await step('8001 进单写 1 位；接着敲 8002、A8060 都是下一张牌号，敲的时候还是 1 位', () => {
    expect(one.male.text).toBe('1');
    for (const next of ['8002', 'A8060']) {
      const typing = typeAll(one, 'male', next);
      expect(typing.male.text).toBe(next);
      expect(cellCount(typing.male)).toBe(1);
      expect(tagIntoCells(typing, 'male', 'male', 2).male.text).toBe('2');
    }
  });
  await step('进单 1 张后敲 3 是一共 3 位，敲 12 是 12 位（原来成了 13、112）', () => {
    expect(cellCount(typeAll(one, 'male', '3').male)).toBe(3);
    expect(cellCount(typeAll(one, 'male', '12').male)).toBe(12);
  });
  await step('先敲 3 位再敲牌号：牌进单以后还是 3 位，剩下的接着分；敲一半删光、换格都回到 3 位', () => {
    const three = typeAll(EMPTY, 'male', '3');
    const typing = typeAll(three, 'male', 'A8060');
    expect(cellCount(typing.male)).toBe(3);
    expect(tagIntoCells(typing, 'male', 'male', 1).male.text).toBe('3');
    expect(cellCount(tagIntoCells(typeAll(tagIntoCells(three, 'male', 'male', 1), 'male', '8002'), 'male', 'male', 2).male)).toBe(3);
    expect(dropCode(typing.male).text).toBe('3');
    // 换到女宾再换回来：几位算定下了，再敲是重新敲（原来 1 换走再回来敲 2 成了 12 位）
    expect(typeCell(dropCode(typeAll(EMPTY, 'male', '1').male), '2').text).toBe('2');
    expect(dropCode(EMPTY.male).text).toBe('');
    expect([...'A8060'].reduce(eraseCell, typing.male).text).toBe('3');
  });
  await step('没找到的牌号留在格子里看得到，再敲就是下一个；几位不丢', () => {
    const bad = typeAll(typeAll(EMPTY, 'male', '2'), 'male', 'A9999');
    const missed = missCell(bad.male, 'A9999');
    expect(missed.text).toBe('A9999');
    const again = [...'A8060'].reduce(typeCell, missed);
    expect(again.text).toBe('A8060');
    expect(cellCount(again)).toBe(2);
    expect(missCell(again, 'A9999')).toBe(again);
  });
  await step('女宾的牌敲在男宾格里：记到女宾格，男宾格收掉牌号、几位照旧', () => {
    const cells = tagIntoCells(typeAll(typeAll(EMPTY, 'male', '2'), 'male', 'B6211'), 'male', 'female', 1);
    expect(cells.male.text).toBe('2');
    expect(cells.female.text).toBe('1');
  });
  await step('人自己敲的人数照旧接在后面（12 位）；退格删到空', () => {
    expect(typeAll(EMPTY, 'male', '12').male.text).toBe('12');
    expect(eraseCell(one.male).text).toBe('');
  });
});
