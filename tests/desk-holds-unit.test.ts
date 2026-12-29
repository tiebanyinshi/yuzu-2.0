import { beforeEach, describe, expect, it } from 'vitest';
import { holdShort, holdText, holdsClash, type HoldClaim } from '@shared/desk-hold';
import { PRESENCE_EXPIRE_MS } from '@shared/desk-presence';
import { clearHolds, reportHolds } from '../src/server/modules/frontdesk/desk-holds';

// 先占住（防并发 BK19）：谁先选中一间房、一张手牌就先替谁占着，后来的当场拿到「谁占着」；可以接手，接手只算一次
const STORE = 91;
const WANG = { login: 'w', staffId: 1, by: '小王' };
const LI = { login: 'l', staffId: 2, by: '小李' };
const ZHAO = { login: 'z', staffId: 3, by: '小赵' };
const T = 1_000_000;
const claim = (id: string, over: Partial<HoldClaim> = {}): HoldClaim => ({ id, kind: 'room', act: 'open', keys: ['s1'], party: 1, seats: 1, auto: false, take: false, ...over });
const seqs = new Map<string, number>();
// 每台机器、每个页签各有各的页面编号
const report = (who: typeof WANG, holds: HoldClaim[], now = T, page = `p-${who.login}`, seq?: number) => {
  const n = seq ?? (seqs.get(who.login + page) ?? 0) + 1;
  seqs.set(who.login + page, Math.max(n, seqs.get(who.login + page) ?? 0));
  return reportHolds(STORE, who, { page, seq: n, device: who === WANG ? '收银台1' : '', holds }, now);
};

beforeEach(() => {
  clearHolds(STORE);
  seqs.clear();
});

describe('先占住：谁先选中算谁的', () => {
  it('后来的当场拿到谁占着、什么时候占的；先占的不受影响，放开了马上能占', () => {
    expect(report(WANG, [claim('a')])).toEqual({ holds: [], clashes: [] });
    const li = report(LI, [claim('b')], T + 30_000);
    expect(li.clashes).toEqual([{ claim: 'b', key: 's1', taken: false, by: expect.objectContaining({ by: '小王', device: '收银台1', since: T, keys: ['s1'] }) }]);
    expect(li.holds).toHaveLength(1);
    expect(report(WANG, [claim('a')], T + 31_000)).toEqual({ holds: [], clashes: [] });
    report(WANG, [], T + 32_000);
    expect(report(LI, [claim('b')], T + 33_000)).toEqual({ holds: [], clashes: [] });
    expect(report(WANG, [claim('c')], T + 34_000).clashes[0]?.by.by).toBe('小李');
  });

  it('不同的房间、同一处登录的另一个页面互不影响', () => {
    report(WANG, [claim('a')]);
    expect(report(LI, [claim('b', { keys: ['s2'] })]).clashes).toEqual([]);
    expect(report(WANG, [claim('c')], T, 'p2').clashes).toEqual([]);
  });

  it('每处登录各自只留最近八页的占用，刷新旧页会把它移回末尾', () => {
    report(ZHAO, [claim('z', { keys: ['s10'] })]);
    const hold = (n: number) => report(WANG, [claim('a', { keys: ['s' + n] })], T, 'tab-' + n);
    for (let i = 1; i <= 8; i++) hold(i);
    hold(1);
    hold(9);
    const keys = report(LI, []).holds.flatMap((h) => h.keys);
    expect(keys).toEqual(['s10', 's3', 's4', 's5', 's6', 's7', 's8', 's1', 's9']);
  });

  it('同一个页面换了账号：原来那处登录占着的跟着走，不当成别人占着；别的机器照旧看得到新账号占着', () => {
    report(WANG, [claim('a')], T, 'tab');
    expect(report(LI, [claim('b')], T + 1_000, 'tab')).toEqual({ holds: [], clashes: [] });
    expect(report(ZHAO, [claim('c')], T + 2_000).clashes[0]?.by.by).toBe('小李');
  });

  it('45 秒没报到就放开；回来时别处占上了，拿到谁占着', () => {
    report(WANG, [claim('a')]);
    expect(report(LI, [claim('b')], T + PRESENCE_EXPIRE_MS - 1).clashes).toHaveLength(1);
    expect(report(LI, [claim('b')], T + PRESENCE_EXPIRE_MS).clashes).toEqual([]);
    expect(report(WANG, [claim('a')], T + PRESENCE_EXPIRE_MS + 5).clashes[0]?.by.by).toBe('小李');
  });

  it('晚到的旧报到不算：已经放开的不会又占回来', () => {
    report(WANG, [claim('a')], T, 'p', 1);
    report(WANG, [], T, 'p', 3);
    report(WANG, [claim('a')], T, 'p', 2);
    expect(report(LI, [claim('b')]).clashes).toEqual([]);
  });

  it('同一个页面换个写法再占同一间（多选了一位）：还是按原来占的时候算，中间不让出去', () => {
    report(WANG, [claim('a', { seats: 3 })]);
    report(LI, [claim('b', { seats: 3, party: 3 })]);
    report(WANG, [claim('a2', { seats: 3, party: 2 })], T + 30_000);
    expect(report(LI, [], T + 31_000).holds).toEqual([expect.objectContaining({ party: 2, since: T })]);
  });
});

describe('我来接手', () => {
  it('接手的占上，原来的下一次报到就知道被谁接手；没撤掉之前一直是被接手的，不会又抢回来', () => {
    report(WANG, [claim('a')]);
    expect(report(LI, [claim('b', { take: true })], T + 1).clashes).toEqual([]);
    const lost = report(WANG, [claim('a')], T + 2);
    expect(lost.clashes).toEqual([{ claim: 'a', key: 's1', taken: true, by: expect.objectContaining({ by: '小李' }) }]);
    expect(report(WANG, [claim('a')], T + 3).clashes[0]?.taken).toBe(true);
    expect(report(LI, [claim('b')], T + 4).clashes).toEqual([]);
  });

  it('接手只算一次：回包没收到、又带着接手重发的，不把第三个人刚接手的抢回来', () => {
    report(WANG, [claim('a')]);
    report(LI, [claim('b', { take: true })], T + 1);
    report(ZHAO, [claim('c', { take: true })], T + 2);
    expect(report(LI, [claim('b', { take: true })], T + 3).clashes[0]).toMatchObject({ taken: true, by: { by: '小赵' } });
    expect(report(ZHAO, [claim('c')], T + 4).clashes).toEqual([]);
  });
});

describe('多人间：有位置就能一起排', () => {
  it('放得下的不拦，只让看到；放不下的才说；接手时从最晚的让起，够放就停', () => {
    const two = { act: 'arrange' as const, seats: 2 };
    report(WANG, [claim('a', two)]);
    const li = report(LI, [claim('b', two)], T + 1);
    expect(li.clashes).toEqual([]);
    expect(li.holds).toEqual([expect.objectContaining({ by: '小王', party: 1 })]);
    expect(report(ZHAO, [claim('c', two)], T + 2).clashes[0]?.by.by).toBe('小王');
    expect(report(ZHAO, [claim('d', { ...two, take: true })], T + 3).clashes).toEqual([]);
    expect(report(WANG, [claim('a', two)], T + 4).clashes).toEqual([]);
    expect(report(LI, [claim('b', two)], T + 5).clashes[0]?.taken).toBe(true);
  });

  it('整间都要的（入住、开单、换整间）和谁都放不下；没填核定人数又有人在用的不算满', () => {
    expect(holdsClash({ party: null, seats: null }, [{ party: 1 }])).toBe(true);
    expect(holdsClash({ party: 1, seats: 9 }, [{ party: null }])).toBe(true);
    expect(holdsClash({ party: 1, seats: null }, [{ party: 5 }])).toBe(false);
    expect(holdsClash({ party: null, seats: null }, [])).toBe(false);
  });
});

describe('发手牌：自动分的让给手工要的', () => {
  const tags = (id: string, keys: string[], auto: boolean) => claim(id, { kind: 'tag', act: 'issue', keys, party: null, seats: null, auto });
  it('两台一起自动分到同几张：先到的占上，后到的知道哪几张不能用', () => {
    report(WANG, [tags('a', ['A1', 'A2'], true)]);
    const li = report(LI, [tags('b', ['A2', 'A3'], true)]);
    expect(li.clashes.map((c) => c.key)).toEqual(['A2']);
    expect(li.holds[0]?.keys).toEqual(['A1', 'A2']);
    expect(report(WANG, [tags('a', ['A1', 'A2'], true)]).holds[0]?.keys).toEqual(['A3']);
  });
  it('手工要的（刷了牌、点了牌）从自动分的那里直接拿走；都是手工要的才要问', () => {
    report(WANG, [tags('a', ['A1'], true)]);
    expect(report(LI, [tags('b', ['A1'], false)]).clashes).toEqual([]);
    expect(report(WANG, [tags('a', ['A1'], true)]).clashes[0]).toMatchObject({ key: 'A1', taken: true });
    expect(report(ZHAO, [tags('c', ['A1'], false)]).clashes[0]).toMatchObject({ taken: false, by: { by: '小李' } });
  });
});

describe('怎么说', () => {
  const h = { by: '小王', device: '收银台1', sameStaff: false, act: 'open' as const, since: T, party: 1 };
  it('写谁、在做什么、什么时候开始的', () => {
    expect(holdText(h, T + 30_000)).toBe('小王 · 收银台1 正在开这间房（刚刚开始）');
    expect(holdText({ ...h, act: 'arrange', device: '' }, T + 130_000)).toBe('小王 正在往这间安排客人（1 位）（2 分钟前开始）');
    expect(holdShort([h])).toBe('小王 正在开房');
    expect(holdShort([{ ...h, act: 'arrange' }, h])).toBe('小王 正在安排 1 位，另有 1 处');
    expect(holdShort([])).toBe('');
  });
});
