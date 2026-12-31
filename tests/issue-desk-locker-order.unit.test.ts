// 发卡台自动分牌先取哪张柜（试营业前排查，2026-12-31）：
//   · 泰格网关掉线时整店的柜都报「离线」：好柜不够才回落到离线的，照「应急」写清楚；锁具异常的不回落；
//   · 刚离场还没打扫的柜排在打扫过的后面，取到时写一句，不拦发牌。
import { describe, expect, it } from 'vitest';
import { areaStatuses, issueAreaOrder } from '../src/shared/desk-areas';
import type { BoardTag } from '../src/shared/frontdesk';
import { areaText, planTags, type AvoidTags, type Sex } from '../src/client/features/frontline/issueDeskModel';
import { dirtyTagsText, offlineTagsText } from '../src/client/features/frontline/issueDeskLockers';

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
const offline = (code: string, over: Partial<BoardTag> = {}) => tag(code, { lockerFault: 'comm_fault', ...over });
const dirty = (code: string, over: Partial<BoardTag> = {}) => tag(code, { needsCleaning: true, ...over });
const plan = (tags: BoardTag[], n: number, opts: { pref?: string | null; manual?: string[]; avoid?: AvoidTags } = {}) =>
  planTags(tags, areaStatuses(tags, NOW), (s: Sex) => (s === 'male' ? n : 0), { male: opts.pref ?? null, female: null }, { male: opts.manual ?? [], female: [] }, opts.avoid).male;

describe('柜子报离线时自动分牌照样分得出', () => {
  it('整店都报离线（网关掉线）：照人数分满，一个区放得下就放一个区', () => {
    const tags = [offline('A8001'), offline('A8002'), offline('B8101'), offline('B8102'), offline('B8103')];
    expect(plan(tags, 3)).toEqual({ codes: ['B8101', 'B8102', 'B8103'], short: 0, areas: ['B'] });
    expect(plan(tags, 5)).toMatchObject({ short: 0 });
    expect(plan(tags, 6)).toMatchObject({ short: 1 });
  });

  it('好柜不够才回落到离线的；锁具异常、报修、停用、锁定的都不回落', () => {
    const tags = [
      tag('A8001'),
      offline('A8002'),
      tag('B8101'),
      tag('B8102', { lockerFault: 'lock_fault' }),
      tag('B8103', { serviceStatus: 'repair', lockerFault: 'comm_fault' }),
      offline('B8104', { locked: true }),
      offline('B8105', { active: false }),
    ];
    expect(plan(tags, 2).codes.sort()).toEqual(['A8001', 'B8101']);
    expect(plan(tags, 3)).toMatchObject({ codes: ['A8001', 'B8101', 'A8002'], short: 0 });
    expect(plan(tags, 4)).toMatchObject({ codes: ['A8001', 'B8101', 'A8002'], short: 1 });
  });

  it('你选的区只剩离线的：别的区还有好柜就先用好柜', () => {
    const tags = [offline('A8001'), offline('A8002'), tag('B8101')];
    expect(plan(tags, 1, { pref: 'A' }).codes).toEqual(['B8101']);
    expect(plan(tags, 2, { pref: 'A' }).codes).toEqual(['B8101', 'A8001']);
  });

  it('离线的排在别处放回来的后面、别处正在发的前面', () => {
    const tags = [tag('A8001'), tag('A8002'), offline('A8003')];
    const avoid: AvoidTags = new Map([
      ['A8001', 2],
      ['A8002', 1],
    ]);
    expect(plan(tags, 1, { avoid }).codes).toEqual(['A8002']);
    expect(plan(tags, 2, { avoid }).codes).toEqual(['A8002', 'A8003']);
    expect(plan(tags, 3, { avoid }).codes).toEqual(['A8002', 'A8003', 'A8001']);
  });

  it('区域卡片：只剩离线柜的区写「锁离线，应急可发」，不写已满；换区在有好柜的区里换，整店离线时才换离线的区', () => {
    const allOff = areaStatuses([offline('A8001'), offline('B8101'), tag('B8102', { lockerFault: 'lock_fault' })], NOW);
    expect(allOff.find((a) => a.area === 'B')).toMatchObject({ free: 0, faultFree: 2, offlineFree: 1, state: 'full', recommended: false });
    expect(areaText(allOff.find((a) => a.area === 'B')!, NOW)).toBe('锁离线，应急可发 1 张');
    expect(issueAreaOrder(allOff, 'male')).toEqual(['A', 'B']);

    const mixed = areaStatuses([offline('A8001'), tag('B8101')], NOW);
    expect(issueAreaOrder(mixed, 'male')).toEqual(['B']);
    const broken = areaStatuses([tag('A8001', { lockerFault: 'lock_fault' })], NOW);
    expect(areaText(broken[0]!, NOW)).toBe('已满');
    expect(issueAreaOrder(broken, 'male')).toEqual([]);
  });

  it('这一单里有离线的柜：写明是应急发的、发之前做什么；没有就不写', () => {
    expect(offlineTagsText([tag('A8001'), dirty('A8002')])).toBeNull();
    expect(offlineTagsText([offline('A8001')])).toBe('A8001 锁离线，按应急发：发给客人前先确认柜锁打得开，或安排工作人员协助');
    expect(offlineTagsText(['A8001', 'A8002', 'A8003', 'A8004', 'A8005'].map((c) => offline(c)))).toBe('A8001、A8002、A8003 等 5 个柜锁离线，按应急发：发给客人前先确认柜锁打得开，或安排工作人员协助');
  });
});

describe('还没打扫的柜排在打扫过的后面', () => {
  it('没选区：先把打扫过的用完，再用还没打扫的；再不够才用离线的', () => {
    const tags = [dirty('A8001'), tag('A8002'), dirty('B8101'), tag('B8102'), offline('B8103')];
    expect(plan(tags, 1).codes).toEqual(['A8002']);
    expect(plan(tags, 2).codes).toEqual(['A8002', 'B8102']);
    expect(plan(tags, 4).codes).toEqual(['A8002', 'B8102', 'A8001', 'B8101']);
    expect(plan(tags, 5)).toMatchObject({ codes: ['A8002', 'B8102', 'A8001', 'B8101', 'B8103'], short: 0 });
  });

  it('选了区：在你选的区里先取打扫过的，不会为了打扫过的跑到别的区', () => {
    const tags = [dirty('A8001'), tag('A8002'), tag('B8101')];
    expect(plan(tags, 2, { pref: 'A' }).codes).toEqual(['A8002', 'A8001']);
  });

  it('手点的照旧占位，不因为还没打扫就去掉', () => {
    const tags = [dirty('A8001'), tag('A8002')];
    expect(plan(tags, 2, { manual: ['A8001'] })).toMatchObject({ codes: ['A8001', 'A8002'], short: 0 });
  });

  it('发卡台写「A8060 还没打扫」；都打扫过了不写', () => {
    expect(dirtyTagsText([tag('A8060'), offline('A8061')])).toBeNull();
    expect(dirtyTagsText([dirty('A8060')])).toBe('A8060 还没打扫');
    expect(dirtyTagsText([dirty('A8060'), dirty('A8061')])).toBe('A8060、A8061 还没打扫');
    expect(dirtyTagsText(['A8060', 'A8061', 'A8062', 'A8063'].map((c) => dirty(c)))).toBe('A8060、A8061、A8062 等 4 个柜还没打扫');
  });
});
