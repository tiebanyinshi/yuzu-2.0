import { beforeEach, describe, expect, it } from 'vitest';
import { aheadOf } from '@shared/clockroom';
import { holdShort, holdText, type HoldClaim } from '@shared/desk-hold';
import { DEFAULT_CLOCKROOM_RULES, type BoardSession } from '@shared/clockroom';
import { askWait } from '../src/client/features/frontline/techHolds';
import { clearHolds, reportHolds } from '../src/server/modules/frontdesk/desk-holds';

// 防并发第三期第 2 步 BK25：桌台、台位、技师先占住；点钟选了正忙的技师先说前面还有几位
const NOW = Date.parse('2026-12-23T07:00:00.000Z');
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const session = (technicianId: number, visitId: number, status: 'waiting' | 'serving', minutes: number, end: number | null = null) => ({
  technicianId,
  visitId,
  status,
  minutes,
  plannedEnd: end === null ? null : at(end),
});

describe('点钟选了正忙的技师：前面还有几位、几点轮到', () => {
  it('正在做的加排着的都算；轮到的时候是做完这一个再加排着的几个', () => {
    const list = [session(8, 1, 'serving', 60, 25), session(8, 2, 'waiting', 45), session(9, 3, 'serving', 60, 10)];
    expect(aheadOf(8, list, NOW)).toEqual({ n: 2, serving: true, freeAt: NOW + 70 * 60_000 });
    expect(aheadOf(9, list, NOW)).toEqual({ n: 1, serving: true, freeAt: NOW + 10 * 60_000 });
    expect(aheadOf(7, list, NOW).n).toBe(0);
  });

  it('派了还没到房的也算；到点没下钟的从现在算，不写成过去的钟点', () => {
    expect(aheadOf(8, [session(8, 1, 'waiting', 60)], NOW)).toEqual({ n: 1, serving: false, freeAt: NOW + 60 * 60_000 });
    expect(aheadOf(8, [session(8, 1, 'serving', 60, -12)], NOW).freeAt).toBe(NOW);
  });

  it('同一位客人自己的钟不算排在前面', () => {
    const list = [session(8, 1, 'serving', 60, 25), session(8, 2, 'waiting', 45)];
    expect(aheadOf(8, list, NOW, 1).n).toBe(1);
    expect(aheadOf(8, [list[0]!], NOW, 1).n).toBe(0);
  });
});

// 要派之前再核一次用的就是它：看板当场重取，别处刚把钟派给了这位，先问客人等不等（试营业前排查，2026-12-31：原来不问，直接排到后面去）
describe('在钟上的先问客人等不等', () => {
  const T = { id: 8, techNo: '008', name: '技师甲' };
  const board = (sessions: ReturnType<typeof session>[], askQueued = true) => ({ sessions: sessions as unknown as BoardSession[], rules: { ...DEFAULT_CLOCKROOM_RULES, askQueued } });
  const asked: string[] = [];
  const answer = (v: string | null) => ({
    askFor: (q: { prompt: string }) => {
      asked.push(q.prompt);
      return Promise.resolve(v);
    },
  });
  beforeEach(() => void (asked.length = 0));

  it('空着、看板没取到、门店关了这一问的不问', async () => {
    expect(await askWait(answer(null), board([session(9, 1, 'serving', 60, 25)]), T, 5, NOW)).toBe(true);
    expect(await askWait(answer(null), undefined, T, 5, NOW)).toBe(true);
    expect(await askWait(answer(null), board([session(8, 1, 'serving', 60, 25)], false), T, 5, NOW)).toBe(true);
    expect(asked).toEqual([]);
  });

  it('别处刚派给他的先问：愿意等才派，换一位、按 Esc 都不派；同一位客人自己的钟不算', async () => {
    const busy = board([session(8, 1, 'waiting', 60)]);
    expect(await askWait(answer('wait'), busy, T, 5, NOW)).toBe(true);
    expect(await askWait(answer('swap'), busy, T, 5, NOW)).toBe(false);
    expect(await askWait(answer(null), busy, T, 5, NOW)).toBe(false);
    expect(asked).toHaveLength(3);
    expect(asked[0]).toContain('派了钟还没上，前面还有 1 位');
    expect(await askWait(answer(null), busy, T, 1, NOW)).toBe(true);
    expect(asked).toHaveLength(3);
  });

  it('康美部看不到钟单（看板只给名册与状态）：名册上写不空的照样先问，不当他空着（试营业前排查，2026-12-31）', async () => {
    const blind = (busy: { sessionId: number; status: 'waiting' | 'serving' } | null) => ({ ...board([]), technicians: [{ id: 8, busy }] });
    expect(await askWait(answer(null), blind(null), T, 5, NOW)).toBe(true);
    expect(asked).toEqual([]);
    expect(await askWait(answer('swap'), blind({ sessionId: 1, status: 'waiting' }), T, 5, NOW)).toBe(false);
    expect(await askWait(answer('wait'), blind({ sessionId: 1, status: 'serving' }), T, 5, NOW)).toBe(true);
    expect(asked[0]).toContain('别处刚派了钟给他，还没上');
    expect(asked[1]).toContain('正在上钟');
    // 看得到钟单的照钟单说前面几位；是这位客人自己的钟，名册上写着不空也不问
    expect(await askWait(answer(null), { ...board([session(8, 5, 'serving', 60, 25)]), technicians: [{ id: 8, busy: { sessionId: 1, status: 'serving' } }] }, T, 5, NOW)).toBe(true);
    expect(asked).toHaveLength(2);
  });
});

describe('技师、桌台先占住', () => {
  const STORE = 92;
  const WANG = { login: 'w', staffId: 1, by: '小王' };
  const LI = { login: 'l', staffId: 2, by: '小李' };
  let seq = 0;
  const tech = (id: string, over: Partial<HoldClaim> = {}): HoldClaim => ({ id, kind: 'tech', act: 'assign', keys: ['8'], party: null, seats: null, auto: false, take: false, ...over });
  const report = (who: typeof WANG, holds: HoldClaim[], now = NOW) => reportHolds(STORE, who, { page: `p-${who.login}`, seq: ++seq, device: '', holds }, now);
  beforeEach(() => clearHolds(STORE));

  it('点名选了同一位：后来的当场知道谁在安排，接手以后原来那边知道', () => {
    report(WANG, [tech('a')]);
    report(WANG, [tech('a')], NOW + 40_000);
    const li = report(LI, [tech('b')], NOW + 60_000);
    expect(li.clashes[0]).toMatchObject({ key: '8', taken: false, by: { by: '小王', auto: false } });
    expect(holdText(li.clashes[0]!.by, NOW + 60_000)).toBe('小王 正在安排这位技师（1 分钟前开始）');
    expect(holdShort(li.holds)).toBe('小王 正在安排');
    expect(report(LI, [tech('c', { take: true })], NOW + 61_000).clashes).toEqual([]);
    expect(report(WANG, [tech('a')], NOW + 62_000).clashes[0]).toMatchObject({ taken: true, by: { by: '小李' } });
  });

  it('轮钟轮到的只让别处看到：客人点名的不用问，直接归点名的', () => {
    report(WANG, [tech('a', { auto: true })]);
    const li = report(LI, [tech('b')]);
    expect(li.clashes).toEqual([]);
    expect(report(WANG, [tech('a', { auto: true })]).holds).toMatchObject([{ by: '小李', auto: false }]);
  });

  it('轮钟、点名在看板上分得清：自动的带着 auto', () => {
    report(WANG, [tech('a', { auto: true })]);
    expect(report(LI, []).holds).toMatchObject([{ kind: 'tech', auto: true }]);
  });

  it('桌台：开台、转台到同一张都只给一处；编号一样的房间不受影响', () => {
    report(WANG, [tech('a', { kind: 'table', act: 'seat', keys: ['5'] })]);
    const li = report(LI, [tech('b', { kind: 'table', act: 'shift', keys: ['5'] }), tech('c', { kind: 'tag', act: 'issue', keys: ['5'] })]);
    expect(li.clashes.map((x) => x.claim)).toEqual(['b']);
    expect(holdShort(li.holds)).toBe('小王 正在开台');
  });
});
