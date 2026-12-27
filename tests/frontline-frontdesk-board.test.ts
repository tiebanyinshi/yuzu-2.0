// 新版发卡台补的几条（店主 2026-12-02，docs/FRONTLINE_MERGE.md 第 3 节）用到的纯函数（src/client/features/frontline/issueDeskModel.ts）：
// 整页手牌板列哪几个分区、按状态筛；客人卡那一位的同组；页头「高风险」几位；在店已登记那一栏哪些牌要列色标。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import type { BoardTag, BoardVisit } from '../src/shared/frontdesk';
import { boardShows, boardZones, groupMates, groupTags, visitMarked } from '../src/client/features/frontline/issueDeskModel';
import { pendingGuests } from '../src/shared/guest-pending';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const RULES = { risk: { stayHours: 24, amountCents: 200_000, notify: 'page' as const } };

const visit = (id: number, over: Partial<BoardVisit> = {}): BoardVisit => ({
  id,
  visitNo: `V${id}`,
  billId: id,
  checkedInAt: hoursAgo(1),
  memberId: null,
  memberName: null,
  memberPhoneTail: null,
  guestLabel: '',
  groupId: null,
  groupNo: null,
  groupOpenCount: 1,
  amountCents: 0,
  lineCount: 0,
  memberGradeLabel: null,
  coupons: 0,
  gifts: 0,
  awaySince: null,
  awayLockUntil: null,
  openTodos: 0,
  remarkTags: [],
  guestCategory: '散客',
  ...over,
});
let nextId = 1;
const tag = (code: string, over: Partial<BoardTag> = {}): BoardTag =>
  ({ id: nextId++, code, zone: 'male', kind: 'normal', vipLevel: null, active: true, locked: false, lockReason: null, serviceStatus: 'normal', serviceNote: null, visit: null, ...over }) as BoardTag;

test('整页手牌板：分区与状态筛选', async ({ step }) => {
  await step('只有男宾、女宾的牌时不列儿童区；库里还有旧儿童区的牌才列', () => {
    expect(boardZones([tag('A1'), tag('B1', { zone: 'female' })])).toEqual(['male', 'female']);
    expect(boardZones([tag('A1'), tag('C1', { zone: 'child' })])).toEqual(['male', 'female', 'child']);
  });
  await step('在店 / 空闲 / 锁定一栏：空闲只算现在能发的，锁定一栏也列暂停使用、维修中的', () => {
    const inUse = tag('A1', { visit: visit(1) });
    const free = tag('A2');
    const locked = tag('A3', { locked: true, lockReason: '未归还' });
    const paused = tag('A4', { serviceStatus: 'paused' });
    const repair = tag('A5', { serviceStatus: 'repair' });
    const off = tag('A6', { active: false });
    const all = [inUse, free, locked, paused, repair, off];
    const pick = (s: Parameters<typeof boardShows>[1]) => all.filter((t) => boardShows(t, s)).map((t) => t.code);
    expect(pick('all')).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
    expect(pick('in')).toEqual(['A1']);
    expect(pick('free')).toEqual(['A2']);
    expect(pick('locked')).toEqual(['A3', 'A4', 'A5']);
  });
});

describe('客人卡那一位的同组', () => {
  it('同一组在店的都算（含自己）；没开客人卡、不在店里时是空的', () => {
    const tags = [tag('A1', { visit: visit(1, { groupId: 7 }) }), tag('A2', { visit: visit(2, { groupId: 7 }) }), tag('A3', { visit: visit(3) })];
    const groups = groupTags(tags);
    expect([...groupMates(groups, 2)].sort()).toEqual([1, 2]);
    expect([...groupMates(groups, 3)]).toEqual([3]);
    expect(groupMates(groups, null).size).toBe(0);
    expect(groupMates(groups, 99).size).toBe(0);
  });
});

test('页头「客人待处理」与在店已登记的色标', async ({ step }) => {
  await step('满 24 小时、或挂账到门槛的算，一位只算一次；门槛为 0 不按金额；空闲的牌不算', () => {
    const tags = [
      tag('A1', { visit: visit(1, { checkedInAt: hoursAgo(25) }) }),
      tag('A2', { visit: visit(2, { amountCents: 200_000 }) }),
      tag('A3', { visit: visit(3, { checkedInAt: hoursAgo(23), amountCents: 199_999 }) }),
      tag('A4'),
      tag('A5', { visit: visit(5, { checkedInAt: hoursAgo(30), amountCents: 300_000 }) }),
    ];
    const codes = (rules: Parameters<typeof pendingGuests>[3]) => pendingGuests(tags, [], NOW, rules).map((g) => g.tagCode);
    expect(codes(RULES).sort()).toEqual(['A1', 'A2', 'A5']);
    // 浴票按满 24 小时，不看后台「在店超过几小时」那一项
    expect(codes({ risk: { ...RULES.risk, stayHours: 0, amountCents: 0 } }).sort()).toEqual(['A1', 'A5']);
  });
  await step('满 24 小时（第 2 张浴票，收银台改版 CX37 取代超 12 小时）、挂账多、外出、锁牌外出、上报没处理的要标；刚进店、什么都没有的不标', () => {
    expect(visitMarked(visit(1), NOW, RULES)).toBe(false);
    expect(visitMarked(visit(1, { checkedInAt: hoursAgo(11.9) }), NOW, RULES)).toBe(false);
    // 只看浴票：12 小时不标，满 24 小时标
    const noStayRisk = { risk: { ...RULES.risk, stayHours: 0 } };
    expect(visitMarked(visit(1, { checkedInAt: hoursAgo(12) }), NOW, noStayRisk)).toBe(false);
    expect(visitMarked(visit(1, { checkedInAt: hoursAgo(23.9) }), NOW, noStayRisk)).toBe(false);
    expect(visitMarked(visit(1, { checkedInAt: hoursAgo(24) }), NOW, noStayRisk)).toBe(true);
    expect(visitMarked(visit(1, { amountCents: 200_000 }), NOW, RULES)).toBe(true);
    expect(visitMarked(visit(1, { awaySince: hoursAgo(0.5) }), NOW, RULES)).toBe(true);
    expect(visitMarked(visit(1, { awayLockUntil: hoursAgo(-1) }), NOW, RULES)).toBe(true);
    expect(visitMarked(visit(1, { pendingIncidents: [{ id: 9, kind: 'report', note: '客人醉酒', amountCents: null, byName: '小王', at: hoursAgo(1) }] }), NOW, RULES)).toBe(true);
  });
});
