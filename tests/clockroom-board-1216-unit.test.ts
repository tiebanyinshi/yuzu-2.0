// 技师板块第 1 批（docs/TECH_1216.md 第 3 节）：钟房看板不带界面的规矩——轮数、打白板、准备中的倒计时、缺技师、即将上班、能补的人、在牌上的时间。
import { describe, expect, it } from 'vitest';
import type { BoardSession, BoardTechnician } from '../src/shared/clockroom';
import {
  boardPositionOf,
  boardTimesOf,
  fillInsFor,
  isWhiteboard,
  laneOf,
  lateMinutesOf,
  minutesUntil,
  onBoardMinutesAt,
  prepLook,
  roundsOf,
  shortageByKind,
  upcomingOf,
} from '../src/shared/clockroom-board';

const T0 = Date.parse('2026-12-16T12:00:00Z');
const MIN = 60_000;

type Tech = Parameters<typeof shortageByKind>[0][number] & Pick<BoardTechnician, 'shiftToday' | 'restToday' | 'rounds' | 'onBoardMinutes' | 'todayClocks'>;
let seq = 0;
const tech = (p: Partial<Tech> = {}): Tech => ({
  id: ++seq,
  kind: '足疗',
  active: true,
  listed: true,
  allItems: p.allItems ?? p.skillItems === undefined,
  skills: [],
  skillItems: [],
  grade: 'professional',
  state: 'on',
  busy: null,
  booking: null,
  suspendedAt: null,
  shiftToday: null,
  restToday: false,
  rounds: [],
  onBoardMinutes: 0,
  todayClocks: 0,
  ...p,
});

describe('轮数与打白板（JF6、JF7）', () => {
  it('一张钟单一轮，点钟与 call 钟另数', () => {
    const t = tech({
      rounds: [
        { callType: 'rotation', at: '' },
        { callType: 'designated', at: '' },
        { callType: 'call', at: '' },
      ],
    });
    expect(roundsOf(t)).toEqual({ total: 3, picked: 2 });
    expect(roundsOf(tech({ rounds: undefined }))).toEqual({ total: 0, picked: 0 });
  });

  it('在牌上满 3 小时、0 轮、手上没钟才算白板；还在牌上的按此刻接着算', () => {
    const t = tech({ onBoardMinutes: 170 });
    expect(isWhiteboard(t, T0, T0)).toBe(false);
    expect(onBoardMinutesAt(t, T0, T0 + 10 * MIN)).toBe(180);
    expect(isWhiteboard(t, T0, T0 + 10 * MIN)).toBe(true);
    // 暂离中的不往上加，也不算白板
    expect(onBoardMinutesAt({ ...t, state: 'rest' }, T0, T0 + 10 * MIN)).toBe(170);
    expect(isWhiteboard({ ...t, state: 'rest', onBoardMinutes: 200 }, T0, T0)).toBe(false);
    expect(isWhiteboard({ ...t, onBoardMinutes: 200, rounds: [{ callType: 'rotation', at: '' }] }, T0, T0)).toBe(false);
    expect(isWhiteboard({ ...t, onBoardMinutes: 200, busy: { sessionId: 1, status: 'waiting' } }, T0, T0)).toBe(false);
  });
});

describe('在牌上的时间（JF6）', () => {
  it('上牌、回来开始计，暂离、下牌停；第一次上牌记下来', () => {
    const ev = (kind: string, m: number, technicianId = 1) => ({ technicianId, kind, at: T0 + m * MIN });
    const out = boardTimesOf([ev('sign_in', 0), ev('rest', 60), ev('back', 90), ev('sign_out', 150), ev('sign_in', 200)], T0 + 230 * MIN);
    expect(out.get(1)).toEqual({ signedInAt: T0, onBoardMinutes: 60 + 60 + 30 });
    // 只有暂离、没有上牌的（隔天的状态）不算
    expect(boardTimesOf([ev('rest', 0, 2)], T0 + 60 * MIN).get(2)).toEqual({ signedInAt: null, onBoardMinutes: 0 });
  });

  it('迟到早到按门店时区的分钟，跨零点取近的一边', () => {
    expect(lateMinutesOf(9 * 60 + 12, 9 * 60)).toBe(12);
    expect(lateMinutesOf(8 * 60 + 50, 9 * 60)).toBe(-10);
    expect(lateMinutesOf(5, 23 * 60 + 50)).toBe(15);
    expect(lateMinutesOf(23 * 60 + 40, 10)).toBe(-30);
  });
});

describe('准备中的倒计时（JF4、JF5）', () => {
  const rules = { callLateMinutes: 5 };
  const s = (p: Partial<BoardSession>) => ({ status: 'waiting' as const, createdAt: new Date(T0).toISOString(), ...p });

  it('手机端待接单：5 分钟，剩 1 分钟标橙，过了标红', () => {
    expect(prepLook(s({ mobileDispatchStatus: 'pending' }), rules, T0 + 2 * MIN)).toMatchObject({ stage: 'accept', tone: 'ok', left: 3 * MIN });
    expect(prepLook(s({ mobileDispatchStatus: 'pending' }), rules, T0 + 4.5 * MIN)?.tone).toBe('soon');
    expect(prepLook(s({ mobileDispatchStatus: 'pending' }), rules, T0 + 6 * MIN)?.tone).toBe('over');
    expect(prepLook(s({ mobileDispatchStatus: 'expired' }), rules, T0 + MIN)?.tone).toBe('over');
  });

  it('接了单待起钟：从接单起 10 分钟，剩 2 分钟标橙', () => {
    const acc = s({ mobileDispatchStatus: 'accepted', mobileAcceptedAt: new Date(T0 + 3 * MIN).toISOString() });
    expect(prepLook(acc, rules, T0 + 10 * MIN)).toMatchObject({ stage: 'start', tone: 'ok' });
    expect(prepLook(acc, rules, T0 + 11.5 * MIN)?.tone).toBe('soon');
    expect(prepLook(acc, rules, T0 + 14 * MIN)?.tone).toBe('over');
  });

  it('没开手机端的按叫号到房的时限；泡池按准备截止；上了钟的没有', () => {
    expect(prepLook(s({}), rules, T0 + 4 * MIN)).toMatchObject({ stage: 'arrive', tone: 'soon' });
    expect(prepLook(s({ prepUntil: new Date(T0 + 10 * MIN).toISOString() }), rules, T0 + 2 * MIN)).toMatchObject({ stage: 'prep', tone: 'ok' });
    expect(prepLook(s({ status: 'serving' }), rules, T0)).toBeNull();
  });

  it('时限与提前提醒照后台「钟房提醒」（第 3 批）：接单 8 分钟剩 3 分钟标橙', () => {
    const limits = { acceptMinutes: 8, startMinutes: 15, acceptWarnMinutes: 3, startWarnMinutes: 4 };
    expect(prepLook(s({ mobileDispatchStatus: 'pending' }), rules, T0 + 4.5 * MIN, limits)).toMatchObject({ stage: 'accept', tone: 'ok' });
    expect(prepLook(s({ mobileDispatchStatus: 'pending' }), rules, T0 + 5.5 * MIN, limits)?.tone).toBe('soon');
    expect(prepLook(s({ mobileDispatchStatus: 'pending' }), rules, T0 + 9 * MIN, limits)?.tone).toBe('over');
  });

  it('没开手机端的叫号到房照看板给的 arriveMinutes（与服务端起钟超时同一个口径，JF5）；没给的照叫号超时', () => {
    const limits = { acceptMinutes: 5, startMinutes: 10, arriveMinutes: 10 };
    // 叫号超时 5 分钟：6 分钟时已超时；店里开了占屏接钟、看板给 10 分钟：还没到、也没进提前提醒
    expect(prepLook(s({}), rules, T0 + 6 * MIN)?.tone).toBe('over');
    expect(prepLook(s({}), rules, T0 + 6 * MIN, limits)).toMatchObject({ stage: 'arrive', tone: 'ok', left: 4 * MIN });
    expect(prepLook(s({}), rules, T0 + 11 * MIN, limits)?.tone).toBe('over');
  });

  it('起算点、截止照服务端给的（技师板块收尾）：重叫过、接着前一钟派的从 arriveFrom 起算；手机端照服务端记下的接单、起钟截止', () => {
    const limits = { acceptMinutes: 5, startMinutes: 10, arriveMinutes: 10 };
    // 派钟后 8 分钟前一钟才下钟：从那一刻起算，派钟后 12 分钟还剩 6 分钟（以前照派钟算已经超时 2 分钟）
    const behind = s({ arriveFrom: new Date(T0 + 8 * MIN).toISOString() });
    expect(prepLook(behind, rules, T0 + 12 * MIN, limits)).toMatchObject({ stage: 'arrive', tone: 'ok', left: 6 * MIN });
    expect(prepLook(behind, rules, T0 + 19 * MIN, limits)?.tone).toBe('over');
    expect(prepLook(behind, rules, T0 + 12 * MIN, limits)?.progress).toBeCloseTo(0.4);
    // 派单时记下的接单截止（后台后来改了时限也照派单时的）
    const pending = s({ mobileDispatchStatus: 'pending', mobileAcceptDeadline: new Date(T0 + 8 * MIN).toISOString() });
    expect(prepLook(pending, rules, T0 + 6 * MIN, limits)).toMatchObject({ stage: 'accept', tone: 'ok', left: 2 * MIN });
    const accepted = s({ mobileDispatchStatus: 'accepted', mobileAcceptedAt: new Date(T0).toISOString(), mobileStartDeadline: new Date(T0 + 15 * MIN).toISOString() });
    expect(prepLook(accepted, rules, T0 + 12 * MIN, limits)).toMatchObject({ stage: 'start', tone: 'ok', left: 3 * MIN });
  });
});

describe('缺技师（JF2）', () => {
  const items = new Map([
    [1, { id: 1, category: '足疗', prices: [{ tier: 'standard' as const }] }],
    [2, { id: 2, category: '按摩', prices: [{ tier: 'standard' as const }] }],
  ]);
  const order = (itemId: number, m: number) => ({ itemId, since: new Date(T0 - m * MIN).toISOString() });

  it('单按会做的人最多的工种归队；单比空闲的人多才缺', () => {
    const footSkill = [{ id: 1, name: '足疗', category: '足疗' }];
    const massageSkill = [{ id: 2, name: '按摩', category: '按摩' }];
    const techs = [
      tech({ kind: '足疗', allItems: false, skillItems: footSkill }),
      tech({ kind: '足疗', allItems: false, skillItems: footSkill, busy: { sessionId: 1, status: 'serving' } }),
      tech({ kind: '按摩', allItems: false, skillItems: massageSkill, busy: { sessionId: 2, status: 'serving' } }),
      tech({ kind: '按摩', allItems: false, skillItems: massageSkill, booking: { startsAt: '', locked: true } }),
    ];
    const out = shortageByKind(techs, [order(1, 3), order(1, 8), order(2, 6)], items, true, ['足疗', '按摩']);
    expect(out).toEqual([
      { kind: '足疗', orders: 2, idle: 1, short: 1, since: new Date(T0 - 8 * MIN).toISOString() },
      { kind: '按摩', orders: 1, idle: 0, short: 1, since: new Date(T0 - 6 * MIN).toISOString() },
    ]);
  });

  it('没人会做的归未分工种；停用、未挂牌的不算会做', () => {
    const footSkill = [{ id: 1, name: '足疗', category: '足疗' }];
    const massageSkill = [{ id: 2, name: '按摩', category: '按摩' }];
    const techs = [
      tech({ kind: '足疗', allItems: false, skillItems: footSkill }),
      tech({ kind: '按摩', allItems: false, skillItems: massageSkill, active: false }),
      tech({ kind: '按摩', allItems: false, skillItems: massageSkill, listed: false }),
    ];
    expect(shortageByKind(techs, [order(2, 1)], items, true).map((x) => x.kind)).toEqual(['未分工种']);
    expect(shortageByKind(techs, [], items, true)).toEqual([]);
  });
});

describe('兼做工种（第 4 批，JF1）', () => {
  const items = new Map([[1, { id: 1, category: '足疗', prices: [{ tier: 'standard' as const }] }]]);
  const order = (m: number) => ({ itemId: 1, since: new Date(T0 - m * MIN).toISOString() });

  it('缺技师：兼做足疗的空闲按摩技师算在足疗的空闲人数里，归队时也计人数', () => {
    const techs = [
      tech({ kind: '足疗', busy: { sessionId: 1, status: 'serving' } }),
      tech({ kind: '按摩', extraKinds: ['足疗'] }),
      tech({ kind: '按摩', busy: { sessionId: 2, status: 'serving' } }),
      tech({ kind: '按摩', busy: { sessionId: 3, status: 'serving' } }),
    ];
    // 四位都会做：按摩 3 位、足疗 2 位（一位兼做）——一样按会做的人数归队，归按摩
    expect(shortageByKind(techs, [order(2)], items, true, ['足疗', '按摩'])).toMatchObject([{ kind: '按摩', orders: 1, idle: 1, short: 0 }]);
    // 只有足疗的人会做：归足疗，兼做的那位空闲，不缺
    const footOnly = techs.map((t, i) => (i >= 2 ? { ...t, allItems: false, skillItems: [{ id: 2, name: '按摩', category: '按摩' }] } : t));
    expect(shortageByKind(footOnly, [order(2), order(1)], items, true, ['足疗', '按摩'])).toMatchObject([{ kind: '足疗', orders: 2, idle: 1, short: 1 }]);
  });

  it('能补的人：兼做这个工种的也列', () => {
    const extra = tech({ kind: '按摩', extraKinds: ['足疗'], state: 'off', restToday: true });
    expect(fillInsFor('足疗', [extra], [], T0, 12 * 60).map((x) => x.t.id)).toEqual([extra.id]);
  });

  it('看板排位：「全部」是总排位，主工种页签是本工种号，兼做页签取各工种排位，不在这一队为 null', () => {
    const t = { kind: '足疗', position: 2, totalPosition: 5, kindPositions: { 足疗: 2, 按摩: 3 } };
    expect(boardPositionOf(t, null)).toBe(5);
    expect(boardPositionOf(t, '足疗')).toBe(2);
    expect(boardPositionOf(t, '按摩')).toBe(3);
    expect(boardPositionOf(t, 'SPA')).toBeNull();
    expect(boardPositionOf({ ...t, position: null }, null)).toBeNull();
    // 升级前的服务端没有总排位：用主工种的号
    expect(boardPositionOf({ kind: '足疗', position: 4 }, null)).toBe(4);
  });
});

describe('即将上班与能补的人（JF8）', () => {
  const shift = (startMinute: number) => ({ id: 1, name: '晚班', startMinute, endMinute: (startMinute + 480) % 1440 });

  it('未上牌、排了班、60 分钟内开工的；跨零点也算', () => {
    const a = tech({ state: 'off', shiftToday: shift(18 * 60) });
    const b = tech({ state: 'off', shiftToday: shift(17 * 60 + 30) });
    const far = tech({ state: 'off', shiftToday: shift(20 * 60) });
    const on = tech({ state: 'on', shiftToday: shift(17 * 60 + 40) });
    const restDay = tech({ state: 'off', restToday: true, shiftToday: shift(17 * 60 + 40) });
    expect(upcomingOf([a, b, far, on, restDay], 17 * 60 + 10).map((x) => [x.t.id, x.inMinutes])).toEqual([
      [b.id, 20],
      [a.id, 50],
    ]);
    expect(minutesUntil(10, 23 * 60 + 40)).toBe(30);
  });

  it('先列 10 分钟内下钟的，再列快上班的，再列今天排休的', () => {
    const back = tech({ busy: { sessionId: 9, status: 'serving' } });
    const later = tech({ busy: { sessionId: 10, status: 'serving' } });
    const soon = tech({ state: 'off', shiftToday: shift(12 * 60 + 30) });
    const rest = tech({ state: 'off', restToday: true });
    const other = tech({ kind: '按摩', state: 'off', restToday: true });
    const sessions = [
      { technicianId: back.id, status: 'serving' as const, plannedEnd: new Date(T0 + 7 * MIN).toISOString() },
      { technicianId: later.id, status: 'serving' as const, plannedEnd: new Date(T0 + 40 * MIN).toISOString() },
    ];
    const out = fillInsFor('足疗', [back, later, soon, rest, other], sessions, T0, 12 * 60);
    expect(out.map((x) => [x.t.id, x.why, x.minutes])).toEqual([
      [back.id, 'back', 7],
      [soon.id, 'shift', 30],
      [rest.id, 'rest', 0],
    ]);
    // 「即将上班」改成 20 分钟：30 分钟后上班的不列
    expect(fillInsFor('足疗', [soon, rest], sessions, T0, 12 * 60, 20).map((x) => x.why)).toEqual(['rest']);
  });
});

describe('看板分段', () => {
  it('派了没上的在准备，在钟上的在服务，空闲、暂离在等待，其余没当班', () => {
    expect(laneOf(tech({ busy: { sessionId: 1, status: 'waiting' } }))).toBe('prep');
    expect(laneOf(tech({ busy: { sessionId: 1, status: 'serving' } }))).toBe('serve');
    expect(laneOf(tech({ state: 'rest' }))).toBe('wait');
    expect(laneOf(tech())).toBe('wait');
    expect(laneOf(tech({ state: 'leave' }))).toBe('off');
    expect(laneOf(tech({ suspendedAt: 'x' }))).toBe('off');
  });
});
