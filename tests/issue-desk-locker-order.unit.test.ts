// 发卡台自动分牌先取哪张柜（试营业前排查，2026-12-31）：
//   · 泰格网关掉线时整店的柜都报「离线」：好柜不够才回落到离线的，照「应急」写清楚；锁具异常的不回落；
//   · 刚离场还没打扫的柜排在打扫过的后面，取到时写一句，不拦发牌；
//   · 因为锁故障标的维修中，锁报正常了才算「已修好待上架」，门坏、漏水报修的不算。
import { describe, expect, it } from 'vitest';
import { areaStatuses, issueAreaOrder } from '../src/shared/desk-areas';
import type { BoardTag } from '../src/shared/frontdesk';
import { isLockerFaultNote, isLockerNeedsCleaning, parseLockerSource, type LockerRetryResult, type LockerSyncItemView } from '../src/shared/lockers';
import { areaText, planTags, type AvoidTags, type Sex } from '../src/client/features/frontline/issueDeskModel';
import { faultRepairNote } from '../src/client/features/frontline/issueDeskFault';
import { dirtyTagsText, offlineTagsText } from '../src/client/features/frontline/issueDeskLockers';
import { retrySyncText } from '../src/client/features/frontline/lockerDeskModel';
import { buildRecoveredList } from '../src/client/features/frontline/lockerDeskTriageModel';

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

  it('区域卡片：只剩离线柜的区写「锁离线，应急 N 张」，不写已满；换区在有好柜的区里换，整店离线时才换离线的区', () => {
    const allOff = areaStatuses([offline('A8001'), offline('B8101'), tag('B8102', { lockerFault: 'lock_fault' })], NOW);
    expect(allOff.find((a) => a.area === 'B')).toMatchObject({ free: 0, faultFree: 2, offlineFree: 1, state: 'full', recommended: false });
    expect(areaText(allOff.find((a) => a.area === 'B')!, NOW)).toBe('锁离线，应急 1 张');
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

  it('打扫过的不够一行人：剩下的先从已经拿了牌的那一区拿，不把一行人拆到推荐的区去', () => {
    const tags = [...['A8001', 'A8002', 'A8003', 'A8004'].map((c) => dirty(c)), tag('B8101'), tag('B8102'), dirty('B8103')];
    expect(issueAreaOrder(areaStatuses(tags, NOW), 'male')[0]).toBe('A');
    expect(plan(tags, 3)).toEqual({ codes: ['B8101', 'B8102', 'B8103'], short: 0, areas: ['B'] });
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

describe('「待打扫」不被后来的来源抹掉', () => {
  it('来源后面跟着「还没打扫」的记号：读出来的来源不变，空着时照样算待打扫', () => {
    expect(parseLockerSource('manual:dirty')).toEqual({ source: 'manual', dirty: true });
    expect(parseLockerSource('cancel:dirty')).toEqual({ source: 'cancel', dirty: true });
    expect(parseLockerSource('checkout')).toEqual({ source: 'checkout', dirty: true });
    expect(parseLockerSource('cleaned')).toEqual({ source: 'cleaned', dirty: false });
    expect(parseLockerSource(null)).toEqual({ source: null, dirty: false });
    expect(isLockerNeedsCleaning({ inStore: false, desiredSource: 'manual:dirty' })).toBe(true);
    expect(isLockerNeedsCleaning({ inStore: true, desiredSource: 'manual:dirty' })).toBe(false);
    expect(isLockerNeedsCleaning({ inStore: false, desiredSource: 'manual' })).toBe(false);
  });
});

describe('「已修好待上架」只收因为锁故障标的', () => {
  const sync = (tagId: number): [number, LockerSyncItemView] => [tagId, { tagId, remoteRunStatus: 'ok', remoteReportedAt: '2026-12-31T10:00:00Z' } as LockerSyncItemView];

  it('三处自动写的说明都认；门坏、漏水、手机柜预留、没写原因的都不算', () => {
    const notes = ['红牌清池：泰格锁离线，已下架待修', faultRepairNote('comm_fault'), faultRepairNote('lock_fault'), '收银台离场收牌检测到泰格锁具异常，已放入待修盒'];
    for (const n of notes) expect(isLockerFaultNote(n), n).toBe(true);
    for (const n of ['门坏了', '柜子漏水', '泰格锁离线', '正在自动释放手机柜 P012（系统：放成了或确定没放成就恢复）', '', null]) expect(isLockerFaultNote(n), String(n)).toBe(false);

    const byLock = notes.map((n, i) => tag(`A80${i}0`, { serviceStatus: 'repair', serviceNote: n }));
    const byStaff = [
      tag('A8090', { serviceStatus: 'repair', serviceNote: '门坏了' }),
      tag('A8091', { serviceStatus: 'paused', serviceNote: '柜子漏水' }),
      tag('A8092', { serviceStatus: 'paused', serviceNote: '正在自动释放手机柜 P012（系统：放成了或确定没放成就恢复）' }),
      tag('A8093', { serviceStatus: 'repair', serviceNote: null }),
    ];
    const all = [...byLock, ...byStaff];
    expect(buildRecoveredList(all, new Map(all.map((t) => sync(t.id))), Date.parse('2026-12-31T10:00:01Z')).map((r) => r.tag.code)).toEqual(['A8000', 'A8010', 'A8020', 'A8030']);
  });
});

describe('柜况页「一键重试」写哪几句', () => {
  const r = (over: Partial<LockerRetryResult>): LockerRetryResult => ({ attempted: 0, succeeded: 0, failed: 0, bridgeUnavailable: false, remaining: 0, ...over });

  it('桥不回话：写明先停下、还有几个、自动接着补', () => {
    const t = retrySyncText(r({ attempted: 1, failed: 1, bridgeUnavailable: true, remaining: 40 }));
    expect(t).toMatchObject({ title: '柜锁桥没有回话，先停下', tone: 'warn' });
    expect(t.body).toContain('还有 40 个没补，每分钟自动接着补，在店客人的先补');
  });

  it('到时间了还有剩的：不说失败，写还有几个', () => {
    expect(retrySyncText(r({ attempted: 30, succeeded: 30, remaining: 12 }))).toEqual({
      title: '补发泰格衣柜同步：成功 30 / 30',
      body: '还有 12 个没补，每分钟自动接着补，在店客人的先补。',
      tone: 'ok',
    });
  });

  it('全补完、没有可补的、有几个没成功', () => {
    expect(retrySyncText(r({ attempted: 3, succeeded: 3 }))).toEqual({ title: '补发泰格衣柜同步：成功 3 / 3', body: undefined, tone: 'ok' });
    expect(retrySyncText(r({}))).toEqual({ title: '当前没有待重试的衣柜同步', body: undefined, tone: 'ok' });
    expect(retrySyncText(r({ attempted: 3, succeeded: 2, failed: 1 }))).toMatchObject({ body: '1 个没成功，请检查泰格 9001 接口网络后重试。', tone: 'warn' });
  });
});
