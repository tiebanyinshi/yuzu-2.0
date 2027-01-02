// 技师板块第 5 批（docs/TECH_1216.md 第 6 节；JF11–JF13、JF25）：三张榜怎么排（不要数据库）——
// 统计窗口（今天之前的整营业日）、入职天数、人气值权重、同分规则、新人榜置顶、上榜条件、前三名、全部技师的先后。

import { expect } from 'vitest';
import { test } from './steps';
import {
  DEFAULT_TECHNICIAN_RANKING_RULES,
  EMPTY_STATS,
  hiredDaysOf,
  isNewcomer,
  rankBoards,
  rankingWindow,
  withRankingDefaults,
  yearsInStoreOf,
  type RankingCandidate,
  type TechnicianRankingRules,
} from '../src/shared/technician-ranking';

const TODAY = '2026-12-16';
let order = 0;
const cand = (id: number, over: Partial<RankingCandidate> = {}): RankingCandidate => ({
  id,
  techNo: String(id),
  order: order++,
  hiredOn: '2020-01-01',
  hiredDays: hiredDaysOf('2020-01-01', TODAY),
  eligible: true,
  status: 'idle',
  freeInMinutes: null,
  star: 3,
  stats: EMPTY_STATS,
  ...over,
});
const hired = (date: string) => ({ hiredOn: date, hiredDays: hiredDaysOf(date, TODAY) });
const rules = (over: Partial<TechnicianRankingRules> = {}) => withRankingDefaults(over);
const ids = (list: { techId: number }[]) => list.map((e) => e.techId);

test('三张榜的排法', async ({ step }) => {
  await step('统计窗口：今天之前的 N 个整营业日，跨月、跨年都对；今天不算', () => {
    expect(rankingWindow(TODAY, 7)).toEqual({ days: 7, from: '2026-12-09', to: '2026-12-15' });
    expect(rankingWindow('2026-03-01', 7)).toEqual({ days: 7, from: '2026-02-22', to: '2026-02-28' });
    expect(rankingWindow('2027-01-03', 14)).toEqual({ days: 14, from: '2026-12-20', to: '2027-01-02' });
    expect(rankingWindow(TODAY, 30).from).toBe('2026-11-16');
  });
  await step('入职天数：入职当天是第 1 天；新人 = 1 到 N 天；在本店满几年', () => {
    expect(hiredDaysOf(TODAY, TODAY)).toBe(1);
    expect(hiredDaysOf('2026-12-15', TODAY)).toBe(2);
    expect(hiredDaysOf('2026-09-18', TODAY)).toBe(90);
    expect(hiredDaysOf('2026-12-20', TODAY)).toBe(0); // 入职日期填在以后
    expect(hiredDaysOf(null, TODAY)).toBeNull();
    expect(isNewcomer(90, 90)).toBe(true);
    expect(isNewcomer(91, 90)).toBe(false);
    expect(isNewcomer(0, 90)).toBe(false);
    expect(isNewcomer(null, 90)).toBe(false);
    expect(yearsInStoreOf('2024-12-16', TODAY)).toBe(2);
    expect(yearsInStoreOf('2024-12-17', TODAY)).toBe(1);
    expect(yearsInStoreOf('2026-06-01', TODAY)).toBe(0);
  });
  await step('设置缺项按默认补（旧设置、嵌套的权重与显示各自补；取消星级后 display.star 恒为 false）', () => {
    const r = withRankingDefaults({ windowDays: 14, weights: { designated: 3 } as never, display: { star: true } as never });
    expect(r).toMatchObject({ windowDays: 14, newcomerDays: 90, minClocks: 1, boardSize: 10, overallIncludesExtension: true });
    expect(r.weights).toEqual({ designated: 3, call: 1, extension: 1 });
    expect(r.display).toEqual({ star: false, status: true, popularity: true, overallClocks: false });
    expect(withRankingDefaults(undefined)).toEqual(DEFAULT_TECHNICIAN_RANKING_RULES);
  });
  await step('人气榜：点钟 + call 钟 + 加钟，按权重；同分点钟多的在前；人气为 0 的不上', () => {
    const list = [
      cand(1, { stats: { designated: 2, call: 0, rotation: 9, extension: 1 } }), // 人气 3
      cand(2, { stats: { designated: 1, call: 1, rotation: 0, extension: 1 } }), // 人气 3，点钟少
      cand(3, { stats: { designated: 0, call: 0, rotation: 5, extension: 0 } }), // 人气 0
      cand(4, { stats: { designated: 0, call: 4, rotation: 0, extension: 0 } }), // 人气 4
    ];
    let r = rankBoards(list, rules());
    expect(ids(r.boards.popular)).toEqual([4, 1, 2]);
    expect(r.boards.popular.map((e) => e.value)).toEqual([4, 3, 3]);
    expect(r.boards.popular.map((e) => e.podium)).toEqual([1, 2, 3]);
    // 权重：点钟 3、call 钟 0、加钟 1
    r = rankBoards(list, rules({ weights: { designated: 3, call: 0, extension: 1 } }));
    expect(ids(r.boards.popular)).toEqual([1, 2]);
    expect(r.boards.popular.map((e) => e.value)).toEqual([7, 4]);
    // 后台关了「人气值」：不给数
    r = rankBoards(list, rules({ display: { ...DEFAULT_TECHNICIAN_RANKING_RULES.display, popularity: false } }));
    expect(r.boards.popular.every((e) => e.value === null)).toBe(true);
  });
  await step('综合榜：出单量（全部钟数，加钟算不算看设置）；同分人气高的在前，再按名册顺序；不再显示星级，开写钟数时写钟数', () => {
    const list = [
      cand(11, { star: 4, stats: { designated: 0, call: 0, rotation: 5, extension: 0 } }), // 5 钟，人气 0
      cand(12, { star: 5, stats: { designated: 1, call: 0, rotation: 2, extension: 2 } }), // 5 钟（含加钟 2），人气 3
      cand(13, { star: null, stats: { designated: 0, call: 0, rotation: 5, extension: 0 } }), // 5 钟，人气 0，名册靠后
    ];
    let r = rankBoards(list, rules());
    expect(ids(r.boards.overall)).toEqual([12, 11, 13]);
    expect(r.boards.overall.map((e) => e.value)).toEqual([null, null, null]);
    r = rankBoards(list, rules({ overallIncludesExtension: false }));
    expect(ids(r.boards.overall)).toEqual([11, 13, 12]);
    expect(r.clocks.get(12)).toBe(3);
    r = rankBoards(list, rules({ display: { ...DEFAULT_TECHNICIAN_RANKING_RULES.display, overallClocks: true } }));
    expect(r.boards.overall.map((e) => e.value)).toEqual([5, 5, 5]);
  });
  await step('新人榜：入职 N 天以内，按出单量排，同分入职晚的在前；写入职天数', () => {
    const list = [
      cand(21, { ...hired('2026-11-01'), stats: { ...EMPTY_STATS, rotation: 3 } }),
      cand(22, { ...hired('2026-12-01'), stats: { ...EMPTY_STATS, rotation: 3 } }), // 同分、入职晚
      cand(23, { ...hired('2026-12-10'), stats: { ...EMPTY_STATS, rotation: 5 } }),
      cand(24, { ...hired('2026-01-01'), stats: { ...EMPTY_STATS, rotation: 9 } }), // 不是新人
      cand(25, { hiredOn: null, hiredDays: null, stats: { ...EMPTY_STATS, rotation: 9 } }), // 没填入职日期
    ];
    const r = rankBoards(list, rules());
    expect(ids(r.boards.newcomer)).toEqual([23, 22, 21]);
    expect(r.boards.newcomer.map((e) => e.value)).toEqual([7, 16, 46]);
    expect(r.boards.newcomer.map((e) => e.rank)).toEqual([1, 2, 3]);
    expect(ids(rankBoards(list, rules({ newcomerDays: 10 })).boards.newcomer)).toEqual([23]);
  });
  await step('新人榜置顶：最多 3 位、按设置的先后、不看钟数、写店长推荐不标名次；不是新人、上不了屏的不显示', () => {
    const list = [
      cand(31, { ...hired('2026-12-01'), stats: { ...EMPTY_STATS, rotation: 4 } }),
      cand(32, { ...hired('2026-12-12') }), // 0 钟，置顶
      cand(33, { ...hired('2026-12-05'), stats: { ...EMPTY_STATS, rotation: 2 } }),
      cand(34, { ...hired('2025-01-01') }), // 过了新人期
      cand(35, { ...hired('2026-12-11'), eligible: false }), // 没照片
    ];
    const r = rankBoards(list, rules({ pinnedNewcomers: [33, 34, 32, 35] }));
    expect(r.boards.newcomer.map((e) => [e.techId, e.pinned, e.rank, e.podium])).toEqual([
      [33, true, null, null],
      [32, true, null, null],
      [31, false, 1, 1],
    ]);
    // 超过 3 位的只看前 3 位（第 4 位 32 不置顶，0 钟也就不上）
    expect(ids(rankBoards(list, rules({ pinnedNewcomers: [34, 35, 33, 32] })).boards.newcomer)).toEqual([33, 31]);
    // 0 钟、没置顶的不上
    expect(ids(rankBoards(list, rules()).boards.newcomer)).toEqual([31, 33]);
  });
  await step('上榜条件：不 eligible 的哪张榜都不上；近 N 天至少几钟（可改为 0）；每榜几位；前三名三张榜都标', () => {
    const list = [
      cand(41, { stats: { ...EMPTY_STATS, rotation: 1, designated: 1 } }),
      cand(42, { eligible: false, stats: { ...EMPTY_STATS, rotation: 9, designated: 9 } }),
      cand(43),
      ...Array.from({ length: 12 }, (_, i) => cand(100 + i, { stats: { ...EMPTY_STATS, designated: 20 - i } })),
    ];
    let r = rankBoards(list, rules());
    expect(r.boards.overall).toHaveLength(10);
    expect(ids(r.boards.overall)).not.toContain(42);
    expect(ids(r.boards.overall)).not.toContain(43);
    expect(r.boards.overall.slice(0, 4).map((e) => e.podium)).toEqual([1, 2, 3, null]);
    r = rankBoards(list, rules({ boardSize: 30, minClocks: 0 }));
    expect(ids(r.boards.overall)).toContain(43);
    expect(r.boards.overall).toHaveLength(14);
    r = rankBoards(list, rules({ boardSize: 30, minClocks: 2 }));
    expect(ids(r.boards.overall)).toContain(41);
    r = rankBoards(list, rules({ boardSize: 30, minClocks: 3 }));
    expect(ids(r.boards.overall)).not.toContain(41);
  });
  await step('全部技师：上得了屏、今天在店的（不看钟数），空闲在前，在忙的按几分钟后空，再按名册；今天休息的不列（三张榜照列）', () => {
    order = 0;
    const list = [
      cand(51, { status: 'busy', freeInMinutes: null, stats: { ...EMPTY_STATS, designated: 3 } }),
      cand(52, { status: 'busy', freeInMinutes: 12 }),
      cand(53, { status: 'idle' }),
      cand(54, { status: 'rest', stats: { ...EMPTY_STATS, designated: 5 } }),
      cand(55, { status: 'busy', freeInMinutes: 3 }),
      cand(56, { status: 'idle', eligible: false }),
      cand(57, { status: 'idle' }),
    ];
    const r = rankBoards(list, rules());
    expect(r.all).toEqual([53, 57, 55, 52, 51]);
    expect(ids(r.boards.popular)).toEqual([54, 51]); // 今天休息的照样在榜上（页面灰显）
  });
});
