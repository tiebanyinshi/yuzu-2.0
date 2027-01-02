// 发卡台自动分好的牌定下来（内测复盘，2027-01-01）：推荐的区跟着看板变，接待单上的牌不跟着换；
// 只有这张真发不了了（别处发走、停用）、别处正在发、锁离线而还有好柜时才换，只换那一张，补在原来的位置上。
import { describe, expect, it } from 'vitest';
import { areaStatuses, issueAreaOrder } from '../src/shared/desk-areas';
import type { BoardTag, BoardVisit } from '../src/shared/frontdesk';
import { planTags, type AvoidTags, type Sex } from '../src/client/features/frontline/issueDeskModel';

const NOW = Date.parse('2027-01-01T02:00:00Z');
let nextId = 1;
const tag = (code: string, over: Partial<BoardTag> = {}): BoardTag => ({
  id: nextId++,
  code,
  zone: 'male',
  kind: 'normal',
  vipLevel: null,
  cabinetTier: null,
  active: true,
  isSynthetic: false,
  locked: false,
  lockReason: null,
  serviceStatus: 'normal',
  serviceNote: null,
  lockerFault: null,
  needsCleaning: false,
  visit: null,
  lastReleasedAt: null,
  ...over,
});
const used = { visit: { id: 1, checkedInAt: new Date(NOW - 60_000).toISOString() } as unknown as BoardVisit };
const row = (area: string, from: number, n: number) => Array.from({ length: n }, (_, i) => tag(`${area}${from + i}`));
const plan = (tags: BoardTag[], n: number, keep: string[], opts: { pref?: string | null; manual?: string[]; avoid?: AvoidTags } = {}) =>
  planTags(tags, areaStatuses(tags, NOW), (s: Sex) => (s === 'male' ? n : 0), { male: opts.pref ?? null, female: null }, { male: opts.manual ?? [], female: [] }, opts.avoid, {
    male: keep,
    female: [],
  }).male;
const now = (tags: BoardTag[], over: Record<string, Partial<BoardTag>>) => tags.map((t) => ({ ...t, ...over[t.code] }));

describe('自动分好的牌不跟着看板换', () => {
  const hall = [...row('A', 8001, 6), ...row('B', 8101, 6)];

  it('别处往这个区发了几张、推荐换了区：还是原来那张；没分过的照新的推荐分', () => {
    const first = plan(hall, 1, []).codes;
    expect(first).toEqual(['A8001']);
    const later = now(hall, { A8004: used, A8005: used, A8006: used });
    expect(issueAreaOrder(areaStatuses(later, NOW), 'male')[0]).toBe('B');
    expect(plan(later, 1, []).codes).toEqual(['B8101']);
    expect(plan(later, 1, first).codes).toEqual(['A8001']);
  });

  it('同区号码更小的一张打扫好了、选的区又空出来一张：不换', () => {
    const dirty = now(hall, { A8001: { needsCleaning: true } });
    expect(plan(dirty, 1, []).codes).toEqual(['A8002']);
    expect(plan(hall, 1, ['A8002']).codes).toEqual(['A8002']);
    expect(plan(hall, 2, ['B8101', 'A8003'], { pref: 'B' }).codes).toEqual(['B8101', 'A8003']);
  });

  it('其中一张被别处发走、停用了：只换那一张，补在原来的位置，先从同一区拿', () => {
    expect(plan(now(hall, { A8002: used }), 3, ['A8001', 'A8002', 'A8003'])).toEqual({ codes: ['A8001', 'A8004', 'A8003'], short: 0, areas: ['A'] });
    expect(plan(now(hall, { B8101: { serviceStatus: 'repair' } }), 2, ['B8101', 'B8102']).codes).toEqual(['B8103', 'B8102']);
  });

  it('别处正在发这一张：还有别的就换，都没有了才留着；别处放回来的不算', () => {
    expect(plan(hall, 2, ['A8001', 'A8002'], { avoid: new Map([['A8001', 2]]) }).codes).toEqual(['A8003', 'A8002']);
    expect(plan(hall, 2, ['A8001', 'A8002'], { avoid: new Map([['A8001', 1]]) }).codes).toEqual(['A8001', 'A8002']);
    const two = row('A', 8001, 2);
    const both: AvoidTags = new Map([
      ['A8001', 2],
      ['A8002', 2],
    ]);
    expect(plan(two, 2, ['A8002', 'A8001'], { avoid: both }).codes).toEqual(['A8002', 'A8001']);
  });

  it('柜锁报离线了：还有好柜就换，整店都离线（网关掉线）就不换', () => {
    const off = { lockerFault: 'comm_fault' as const };
    expect(plan(now(hall, { A8001: off }), 1, ['A8001']).codes).toEqual(['A8002']);
    const all = now(hall, Object.fromEntries(hall.map((t) => [t.code, off])));
    expect(plan(all, 2, ['B8102', 'B8104']).codes).toEqual(['B8102', 'B8104']);
  });

  it('手点了一张：顶替最后一张自动分的，别的不动；手点的就是自动分的那张也不多换', () => {
    expect(plan(hall, 3, ['B8101', 'B8102', 'B8103'], { manual: ['A8006'] }).codes).toEqual(['A8006', 'B8101', 'B8102']);
    expect(plan(hall, 3, ['B8101', 'B8102', 'B8103'], { manual: ['B8102'] }).codes).toEqual(['B8102', 'B8101', 'B8103']);
  });

  it('空牌不够：留着的照留，还差几张照样数', () => {
    const few = row('A', 8001, 3);
    expect(plan(now(few, { A8003: used }), 3, ['A8003', 'A8001', 'A8002'])).toEqual({ codes: ['A8001', 'A8002'], short: 1, areas: ['A'] });
  });
});
