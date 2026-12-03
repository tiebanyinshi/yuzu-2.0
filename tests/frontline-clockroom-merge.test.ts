// 钟房新版换到原地址之前照旧版补的（docs/FRONTLINE_MERGE.md 第 3 节「钟房」、docs/FRONTLINE_CLOCKROOM.md 第 2.10 节）的纯逻辑：
// 上钟中的倒计时、快到钟与超时，待上钟（在等上一钟、派了 5 分钟没到），页头今日统计，性别与连续被退，
// 「结果待确认」带回（?resume=technician_state&t=）与横幅去哪处理，预约到店带入派钟（?booking=）。
import { describe, expect, it } from 'vitest';
import type { BookingDetail } from '../src/shared/bookings';
import type { PendingLine } from '../src/shared/clockroom';
import { bookingPlan, clockText, genderText, logAlert, resumeTechOf, servingLook, servingOf, streakText, todayText, waitingLook, waitingOf } from '../src/client/features/frontline/clockDeskModel';
import { frontlineResumePath, MERGE_PAGES } from '../src/client/features/frontline/frontlinePaths';

const NOW = new Date('2026-12-03T15:00:00+08:00').getTime();
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

describe('上钟中：倒计时、快到钟、超时（照旧版钟房的上钟中卡片）', () => {
  it('倒计时的写法：分:秒，过了 1 小时写时:分:秒；超时的按绝对值', () => {
    expect(clockText(5 * 60_000 + 9_000)).toBe('5:09');
    expect(clockText(0)).toBe('0:00');
    expect(clockText(12 * 60_000)).toBe('12:00');
    expect(clockText(65 * 60_000 + 9_000)).toBe('1:05:09');
    expect(clockText(-(3 * 60_000 + 500))).toBe('3:00');
  });

  it('还早：绿色、没有提示；走了一半进度 0.5', () => {
    const v = servingLook({ startedAt: at(-30), plannedEnd: at(30) }, NOW, 5)!;
    expect(v).toMatchObject({ over: false, soon: false, timer: '30:00', note: '' });
    expect(v.progress).toBeCloseTo(0.5);
  });

  it('离下钟不到提醒的分钟数是快到钟；正好过了预计下钟是超时，大字前面带「+」', () => {
    expect(servingLook({ startedAt: at(-56), plannedEnd: at(4) }, NOW, 5)).toMatchObject({ soon: true, over: false, note: '快到钟了' });
    expect(servingLook({ startedAt: at(-55), plannedEnd: at(5) }, NOW, 5)).toMatchObject({ soon: true });
    expect(servingLook({ startedAt: at(-55), plannedEnd: at(6) }, NOW, 5)).toMatchObject({ soon: false });
    const over = servingLook({ startedAt: at(-63), plannedEnd: at(-3) }, NOW, 5)!;
    expect(over).toMatchObject({ over: true, soon: false, timer: '+3:00', note: '已超时，请提醒下钟或加钟', progress: 1 });
  });

  it('还没上钟（没有开始、预计下钟）的不算', () => {
    expect(servingLook({ startedAt: null, plannedEnd: null }, NOW, 5)).toBeNull();
  });

  it('上钟中的离下钟最近的在前（超时的最前）；待上钟的另列', () => {
    const s = (id: number, status: 'serving' | 'waiting', plannedEnd: string | null) => ({ id, status, plannedEnd, createdAt: at(-id) });
    const board = { sessions: [s(1, 'serving', at(20)), s(2, 'waiting', null), s(3, 'serving', at(-2)), s(4, 'serving', at(5))] } as never;
    expect(servingOf(board).map((x) => x.id)).toEqual([3, 4, 1]);
    expect(waitingOf(board).map((x) => x.id)).toEqual([2]);
    expect(servingOf(undefined)).toEqual([]);
  });
});

describe('待上钟：在等上一钟、派了 5 分钟还没到', () => {
  const techs = [
    { id: 1, busy: { sessionId: 10, status: 'serving' as const } },
    { id: 2, busy: { sessionId: 20, status: 'waiting' as const } },
  ];
  it('这位手上还有在钟上的：在等上一钟，不算晚', () => {
    expect(waitingLook({ technicianId: 1, createdAt: at(-12) }, techs, NOW)).toEqual({ queued: true, waited: 12, late: false });
  });
  it('派了不到 5 分钟不标；到了 5 分钟标出来', () => {
    expect(waitingLook({ technicianId: 2, createdAt: at(-4) }, techs, NOW)).toEqual({ queued: false, waited: 4, late: false });
    expect(waitingLook({ technicianId: 2, createdAt: at(-5) }, techs, NOW)).toEqual({ queued: false, waited: 5, late: true });
  });
});

describe('页头今日统计、技师的性别等级与连续被退、日志里标出来的', () => {
  it('同旧版的页头：营业日、今日几钟（点钟、轮钟）；有扩钟的另写', () => {
    expect(todayText({ businessDate: '2026-12-03', today: { clocks: 7, designated: 3, rotation: 4, call: 0 } })).toBe('营业日 2026-12-03 · 今日 7 钟（点钟 3 · 轮钟 4）');
    expect(todayText({ businessDate: '2026-12-03', today: { clocks: 8, designated: 3, rotation: 4, call: 1 } })).toBe('营业日 2026-12-03 · 今日 8 钟（点钟 3 · 轮钟 4 · 扩钟 1）');
  });
  it('性别一个字；连续被退的写几次，没有被退的不写', () => {
    expect(genderText({ gender: 'female' })).toBe('女');
    expect(genderText({ gender: 'male' })).toBe('男');
    expect(streakText({ rejectStreak: 2 })).toBe('已连续被退 2 次');
    expect(streakText({ rejectStreak: 0 })).toBe('');
  });
  it('钟房日志里跳过、退钟、排到队尾、调整排位标出来（同旧版）', () => {
    expect(['skip', 'reject', 'to_end', 'queue'].every((k) => logAlert(k as never))).toBe(true);
    expect(logAlert('sign_in')).toBe(false);
  });
});

describe('「结果待确认」带回处理', () => {
  it('认得横幅带来的 ?resume=technician_state&t=技师；别的类型、没带技师的不认', () => {
    expect(resumeTechOf(new URLSearchParams('resume=technician_state&t=12'))).toBe(12);
    expect(resumeTechOf(new URLSearchParams('resume=technician_state'))).toBeNull();
    expect(resumeTechOf(new URLSearchParams('resume=bill_post&t=12'))).toBeNull();
  });
  it('新版认得了（resumeOnNew）：换过去以后横幅去原地址（新版），没换之前照旧去原地址（旧版）', () => {
    expect(MERGE_PAGES.clockroom.resumeOnNew).toBe(true);
    expect(frontlineResumePath('clockroom')).toBe('/crm/clockroom');
    expect(frontlineResumePath('clockroom', { ...MERGE_PAGES, clockroom: { ...MERGE_PAGES.clockroom, switched: true } })).toBe('/crm/clockroom');
  });
});

describe('预约到店带入派钟（同旧版钟房 ?booking=）', () => {
  const booking = (p: Partial<BookingDetail> = {}) =>
    ({
      id: 5,
      bookingNo: 'YY1203001',
      kind: 'technician',
      status: 'arrived',
      service: null,
      arrivalTagCode: 'A6010',
      itemId: 9,
      itemName: '足疗',
      technicianId: 3,
      memberName: null,
      guestName: '王女士',
      ...p,
    }) as BookingDetail;
  const line = { lineId: 77, visitId: 4, tagCode: 'A6010', itemId: 9 } as PendingLine;

  it('不是已到店的技师预约、已经派过钟的不派', () => {
    expect(bookingPlan(booking({ status: 'confirmed' }), { pending: [] })).toEqual({ kind: 'bad', title: '预约 YY1203001 不是已到店的技师预约' });
    expect(bookingPlan(booking({ kind: 'room' }), { pending: [] }).kind).toBe('bad');
    expect(bookingPlan(booking({ service: { kind: 'session', no: 'S88' } }), { pending: [] })).toEqual({ kind: 'done', title: '预约 YY1203001 已经派过钟（S88）' });
  });

  it('没记项目的说清楚去哪点', () => {
    const p = bookingPlan(booking({ itemId: null }), { pending: [] });
    expect(p).toMatchObject({ kind: 'bad', title: '预约 YY1203001 没记项目' });
  });

  it('前台已经点了同一张手牌、同一个项目：给那一条补派；带着预约编号、预约的技师和说明', () => {
    const p = bookingPlan(booking(), { pending: [{ ...line, tagCode: 'A6011' }, line] });
    expect(p).toEqual({
      kind: 'assign',
      line,
      carry: { id: 5, no: 'YY1203001', technicianId: 3, note: '预约 YY1203001 到店（王女士）：手牌、项目、技师已带好' },
    });
  });

  it('前台还没点：按预约派钟（手牌、项目带好）；没约技师的说明里不写技师、散客写散客', () => {
    const p = bookingPlan(booking({ technicianId: null, guestName: '' }), { pending: [{ ...line, itemId: 10 }] });
    expect(p).toEqual({
      kind: 'dispatch',
      tagCode: 'A6010',
      itemId: 9,
      carry: { id: 5, no: 'YY1203001', technicianId: null, note: '预约 YY1203001 到店（散客）：手牌、项目已带好' },
    });
  });
});
