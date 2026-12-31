// 钟房新版换到原地址之前照旧版补的（docs/FRONTLINE_MERGE.md 第 3 节「钟房」、docs/FRONTLINE_CLOCKROOM.md 第 2.10 节）的纯逻辑：
// 上钟中的倒计时、快到钟与超时，待上钟（在等上一钟、派了 5 分钟没到），页头今日统计，性别与连续被退，
// 「结果待确认」带回（?resume=technician_state&t=）与横幅去哪处理，预约到店带入派钟（?booking=）；
// 第二组：给空闲 / 在钟上的叫号、按项目分类与多个工种叠加筛、按状态排、取消休假、暂离中直接下牌与休假中停牌、休假自填原因与「休完自动上牌」、去销假。
import { describe, expect } from 'vitest';
import { test } from './steps';
import type { BookingDetail } from '../src/shared/bookings';
import type { BoardTechnician, PendingLine } from '../src/shared/clockroom';
import {
  approvedLeaveText,
  bookingPlan,
  byStatus,
  callCheck,
  categoriesOf,
  clockText,
  genderText,
  inScope,
  leavePlan,
  leaveReasonProblem,
  leaveRequest,
  LEAVES_PATH,
  logAlert,
  resumeTechOf,
  servingLook,
  servingOf,
  signPlan,
  streakText,
  suspendPlan,
  todayText,
  toggled,
  waitingLook,
  waitingOf,
} from '../src/client/features/frontline/clockDeskModel';
import { MERGE_PAGES } from '../src/client/features/frontline/frontlinePaths';

const NOW = new Date('2026-12-03T15:00:00+08:00').getTime();
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

test('上钟中：倒计时、快到钟、超时（照旧版钟房的上钟中卡片）', async ({ step }) => {
  await step('倒计时的写法：分:秒，过了 1 小时写时:分:秒；超时的按绝对值', () => {
    expect(clockText(5 * 60_000 + 9_000)).toBe('5:09');
    expect(clockText(0)).toBe('0:00');
    expect(clockText(12 * 60_000)).toBe('12:00');
    expect(clockText(65 * 60_000 + 9_000)).toBe('1:05:09');
    expect(clockText(-(3 * 60_000 + 500))).toBe('3:00');
  });
  await step('还早：绿色、没有提示；走了一半进度 0.5', () => {
    const v = servingLook({ startedAt: at(-30), plannedEnd: at(30) }, NOW, 5)!;
    expect(v).toMatchObject({ over: false, soon: false, timer: '30:00', note: '' });
    expect(v.progress).toBeCloseTo(0.5);
  });
  await step('离下钟不到提醒的分钟数是快到钟；正好过了预计下钟是超时，大字前面带「+」', () => {
    expect(servingLook({ startedAt: at(-56), plannedEnd: at(4) }, NOW, 5)).toMatchObject({ soon: true, over: false, note: '快到钟了' });
    expect(servingLook({ startedAt: at(-55), plannedEnd: at(5) }, NOW, 5)).toMatchObject({ soon: true });
    expect(servingLook({ startedAt: at(-55), plannedEnd: at(6) }, NOW, 5)).toMatchObject({ soon: false });
    const over = servingLook({ startedAt: at(-63), plannedEnd: at(-3) }, NOW, 5)!;
    expect(over).toMatchObject({ over: true, soon: false, timer: '+3:00', note: '已超时，请提醒下钟或加钟', progress: 1 });
  });
  await step('还没上钟（没有开始、预计下钟）的不算', () => expect(servingLook({ startedAt: null, plannedEnd: null }, NOW, 5)).toBeNull());

  await step('上钟中的离下钟最近的在前（超时的最前）；待上钟的另列', () => {
    const s = (id: number, status: 'serving' | 'waiting', plannedEnd: string | null) => ({ id, status, plannedEnd, createdAt: at(-id) });
    const board = { sessions: [s(1, 'serving', at(20)), s(2, 'waiting', null), s(3, 'serving', at(-2)), s(4, 'serving', at(5))] } as never;
    expect(servingOf(board).map((x) => x.id)).toEqual([3, 4, 1]);
    expect(waitingOf(board).map((x) => x.id)).toEqual([2]);
    expect(servingOf(undefined)).toEqual([]);
  });
});

test('待上钟：在等上一钟、派了 5 分钟还没到', async ({ step }) => {
  const techs = [
    { id: 1, busy: { sessionId: 10, status: 'serving' as const } },
    { id: 2, busy: { sessionId: 20, status: 'waiting' as const } },
  ];
  await step('这位手上还有在钟上的：在等上一钟，不算晚', () => expect(waitingLook({ technicianId: 1, createdAt: at(-12) }, techs, NOW)).toEqual({ queued: true, waited: 12, late: false }));
  await step('派了不到 5 分钟不标；到了 5 分钟标出来', () => {
    expect(waitingLook({ technicianId: 2, createdAt: at(-4) }, techs, NOW)).toEqual({ queued: false, waited: 4, late: false });
    expect(waitingLook({ technicianId: 2, createdAt: at(-5) }, techs, NOW)).toEqual({ queued: false, waited: 5, late: true });
  });
});

test('页头今日统计、技师的性别等级与连续被退、日志里标出来的', async ({ step }) => {
  await step('同旧版的页头：营业日、今日几钟（点钟、轮钟）；有扩钟的另写', () => {
    expect(todayText({ businessDate: '2026-12-03', today: { clocks: 7, designated: 3, rotation: 4, call: 0 } })).toBe('营业日 2026-12-03 · 今日 7 钟（点钟 3 · 轮钟 4）');
    expect(todayText({ businessDate: '2026-12-03', today: { clocks: 8, designated: 3, rotation: 4, call: 1 } })).toBe('营业日 2026-12-03 · 今日 8 钟（点钟 3 · 轮钟 4 · 扩钟 1）');
  });
  await step('性别一个字；连续被退的写几次，没有被退的不写', () => {
    expect(genderText({ gender: 'female' })).toBe('女');
    expect(genderText({ gender: 'male' })).toBe('男');
    expect(streakText({ rejectStreak: 2 })).toBe('已连续被退 2 次');
    expect(streakText({ rejectStreak: 0 })).toBe('');
  });
  await step('钟房日志里跳过、退钟、排到队尾、调整排位标出来（同旧版）', () => {
    expect(['skip', 'reject', 'to_end', 'queue'].every((k) => logAlert(k as never))).toBe(true);
    expect(logAlert('sign_in')).toBe(false);
  });
});

test('「结果待确认」带回处理', async ({ step }) => {
  await step('认得横幅带来的 ?resume=technician_state&t=技师；别的类型、没带技师的不认', () => {
    expect(resumeTechOf(new URLSearchParams('resume=technician_state&t=12'))).toBe(12);
    expect(resumeTechOf(new URLSearchParams('resume=technician_state'))).toBeNull();
    expect(resumeTechOf(new URLSearchParams('resume=bill_post&t=12'))).toBeNull();
  });
  await step('横幅去钟房的原地址（PendingBanner）：没换之前是旧版，换过去以后是新版（8.3.25 起不再分 resumeOnNew：换了的旧版都删了）', () => expect(MERGE_PAGES.clockroom.orig).toBe('/crm/clockroom'));
});

test('预约到店带入派钟（同旧版钟房 ?booking=）', async ({ step }) => {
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

  await step('不是已到店的技师预约、已经派过钟的不派', () => {
    expect(bookingPlan(booking({ status: 'confirmed' }), { pending: [] })).toEqual({ kind: 'bad', title: '预约 YY1203001 不是已到店的技师预约' });
    expect(bookingPlan(booking({ kind: 'room' }), { pending: [] }).kind).toBe('bad');
    expect(bookingPlan(booking({ service: { kind: 'session', no: 'S88' } }), { pending: [] })).toEqual({ kind: 'done', title: '预约 YY1203001 已经派过钟（S88）' });
  });
  await step('没记项目的说清楚去哪点', () => {
    const p = bookingPlan(booking({ itemId: null }), { pending: [] });
    expect(p).toMatchObject({ kind: 'bad', title: '预约 YY1203001 没记项目' });
  });
  await step('前台已经点了同一张手牌、同一个项目：给那一条补派；带着预约编号、预约的技师和说明', () => {
    const p = bookingPlan(booking(), { pending: [{ ...line, tagCode: 'A6011' }, line] });
    expect(p).toEqual({
      kind: 'assign',
      line,
      carry: { id: 5, no: 'YY1203001', technicianId: 3, note: '预约 YY1203001 到店（王女士）：手牌、项目、技师已带好' },
    });
  });
  await step('前台还没点：按预约派钟（手牌、项目带好）；没约技师的说明里不写技师、散客写散客', () => {
    const p = bookingPlan(booking({ technicianId: null, guestName: '' }), { pending: [{ ...line, itemId: 10 }] });
    expect(p).toEqual({
      kind: 'dispatch',
      tagCode: 'A6010',
      itemId: 9,
      carry: { id: 5, no: 'YY1203001', technicianId: null, note: '预约 YY1203001 到店（散客）：手牌、项目已带好' },
    });
  });
});

// ── 第二组 ──

type T = Pick<BoardTechnician, 'techNo' | 'active' | 'suspendedAt' | 'suspendedReason' | 'state' | 'busy' | 'approvedLeave' | 'todayClocks' | 'kind' | 'allItems' | 'skills' | 'skillItems'> & {
  id: number;
  waiting?: number;
};
const tech = (p: Partial<T> = {}): T => ({
  id: 1,
  techNo: '08',
  active: true,
  suspendedAt: null,
  suspendedReason: null,
  state: 'on',
  busy: null,
  approvedLeave: null,
  todayClocks: 0,
  kind: '',
  allItems: p.allItems ?? p.skillItems === undefined,
  skills: [],
  skillItems: [],
  ...p,
});
const serving = { sessionId: 9, status: 'serving' as const };
const waiting = { sessionId: 9, status: 'waiting' as const };
const approved = { id: 3, fromDate: '2026-12-02', toDate: '2026-12-05', leaveType: 'annual' as const };
const stopped = { suspendedAt: '2026-12-03T09:00:00+08:00', suspendedReason: '迟到' };

test('F2 上牌 / 下牌：暂离中直接下牌（同旧版钟房）', async ({ step }) => {
  await step('在牌上、暂离中的是下牌；未上牌、今天休假的是上牌（上牌即取消休假）', () => {
    expect(signPlan(tech())).toBe('sign_out');
    expect(signPlan(tech({ state: 'rest' }))).toBe('sign_out');
    expect(signPlan(tech({ state: 'off' }))).toBe('sign_in');
    expect(signPlan(tech({ state: 'leave' }))).toBe('sign_in');
  });
  await step('在钟上、叫了没到的不能下牌（暂离中的也一样）；停用、停牌、批过的休假单说清楚去哪', () => {
    expect(signPlan(tech({ busy: serving }))).toMatchObject({ title: '08 号在钟上，先下钟或在房态换技师，再下牌' });
    expect(signPlan(tech({ state: 'rest', busy: waiting }))).toMatchObject({ title: '08 号叫了还没到房，先下钟或在房态换技师，再下牌' });
    expect(signPlan(tech({ active: false }))).toMatchObject({ body: '要到技师管理启用' });
    expect(signPlan(tech({ state: 'off', ...stopped }))).toMatchObject({ title: '08 号在停牌（迟到）', body: '先按 F10 复牌再上牌' });
    expect(signPlan(tech({ state: 'leave', approvedLeave: approved }))).toMatchObject({ title: '08 号的休假是批过的休假单，钟房不能取消' });
    expect((signPlan(tech({ state: 'leave', approvedLeave: approved })) as { body: string }).body).toContain('技师管理 → 休假名册');
  });
});

test('F5 叫号：空闲、已带、派了没到的能叫（同旧版钟房 8.1.15；8.3.44 起只在钟上的不叫）', async ({ step }) => {
  await step('在牌上没钟的（空闲、已带）、派了没到的、在钟上但还有等着的钟的能叫', () => {
    expect(callCheck(tech())).toBeNull();
    expect(callCheck(tech({ todayClocks: 2 }))).toBeNull();
    expect(callCheck(tech({ busy: waiting }))).toBeNull();
    expect(callCheck(tech({ busy: serving, waiting: 1 }))).toBeNull();
  });
  await step('只在钟上（已经到房）的不叫：需求方定钟房、大屏都只重叫派了钟还没到房的，服务端也拒（CALL_NOT_WAITING）', () =>
    expect(callCheck(tech({ busy: serving }))).toMatchObject({ title: '08 号在钟上（已经到房），不用重叫' }),
  );
  await step('暂离、休假、未上牌、停牌、停用的不叫，说清楚是什么状态', () => {
    expect(callCheck(tech({ state: 'rest' }))).toMatchObject({ title: '08 号现在是「暂离」，不能叫号' });
    expect(callCheck(tech({ state: 'leave' }))).toMatchObject({ title: '08 号现在是「休假」，不能叫号' });
    expect(callCheck(tech({ state: 'off' }))).toMatchObject({ title: '08 号现在是「未上牌」，不能叫号' });
    expect(callCheck(tech({ state: 'off', ...stopped }))).toMatchObject({ title: '08 号在停牌（迟到），不能叫号' });
    expect(callCheck(tech({ active: false }))).not.toBeNull();
  });
});

test('F6 休假 / 取消休假 / 去销假，F10 休假中也能停牌', async ({ step }) => {
  await step('没在休假的设休假（暂离、未上牌的也能）；今天的休假是取消；批过的休假单去技师管理销假', () => {
    expect(leavePlan(tech())).toBe('set');
    expect(leavePlan(tech({ state: 'rest' }))).toBe('set');
    expect(leavePlan(tech({ state: 'off' }))).toBe('set');
    expect(leavePlan(tech({ state: 'leave' }))).toBe('cancel');
    expect(leavePlan(tech({ state: 'leave', approvedLeave: approved }))).toBe('revoke');
    expect(LEAVES_PATH).toBe('/crm/technicians/leaves');
    expect(approvedLeaveText(tech({ approvedLeave: approved }))).toBe('2026-12-02 至 2026-12-05 · 年假');
  });
  await step('在钟上、叫了没到、停牌、停用的不设休假', () => {
    expect(leavePlan(tech({ busy: serving }))).toMatchObject({ title: '08 号在钟上，先下钟或在房态换技师，再休假' });
    expect(leavePlan(tech({ state: 'off', ...stopped }))).toMatchObject({ title: '08 号在停牌（迟到），不用设休假' });
    expect(leavePlan(tech({ active: false }))).toHaveProperty('title');
  });
  await step('休假中（今天的、批过的休假单）也能停牌；停牌中是复牌；在钟上、叫了没到的不能停牌', () => {
    expect(suspendPlan(tech({ state: 'leave' }))).toBe('suspend');
    expect(suspendPlan(tech({ state: 'leave', approvedLeave: approved }))).toBe('suspend');
    expect(suspendPlan(tech({ state: 'off' }))).toBe('suspend');
    expect(suspendPlan(tech({ state: 'off', ...stopped }))).toBe('resume');
    expect(suspendPlan(tech({ busy: waiting }))).toMatchObject({ title: '08 号叫了还没到房，先下钟或在房态换技师，再停牌' });
  });
});

test('休假自填原因与选不选「休完自动上牌」（同旧版钟房的休假对话框，接口不变）', async ({ step }) => {
  await step('原因选填：空着记假的类型；写了的至少 2 个字；休 1 天的记成「类型：原因」，总共不超过 100 字', () => {
    expect(leaveReasonProblem('', 'personal', 1)).toBeNull();
    expect(leaveReasonProblem('  ', 'personal', 3)).toBeNull();
    expect(leaveReasonProblem('病', 'sick', 1)).toBe('原因至少写 2 个字，或空着回车（记假的类型）');
    expect(leaveReasonProblem('家里有事', 'personal', 1)).toBeNull();
    expect(leaveReasonProblem('字'.repeat(97), 'personal', 1)).toBeNull();
    expect(leaveReasonProblem('字'.repeat(98), 'personal', 1)).toBe('原因最多 97 字');
    expect(leaveReasonProblem('字'.repeat(100), 'personal', 3)).toBeNull();
    expect(leaveReasonProblem('字'.repeat(101), 'personal', 3)).toBe('原因最多 100 字');
  });
  await step('休 1 天：只管今天（action=leave），原因写「类型：原因」，没写的写类型', () => {
    expect(leaveRequest(7, { days: 1, leaveType: 'personal', reason: ' 家里有事 ', autoReturn: true })).toEqual({
      url: '/api/clockroom/technicians/7/state',
      body: { action: 'leave', reason: '事假：家里有事' },
      summary: '今天休假（事假）：家里有事',
    });
    expect(leaveRequest(7, { days: 1, leaveType: 'sick', reason: '', autoReturn: false }).body).toEqual({ action: 'leave', reason: '病假' });
  });
  await step('休几天：记成休假单，带类型、原因（空着记类型）和选不选休完自动上牌', () => {
    expect(leaveRequest(7, { days: 3, leaveType: 'annual', reason: '回老家', autoReturn: false })).toEqual({
      url: '/api/clockroom/technicians/7/leave-days',
      body: { days: 3, leaveType: 'annual', reason: '回老家', autoReturn: false },
      summary: '休假 3 天（年假，休完不自动上牌）：回老家',
    });
    const r = leaveRequest(7, { days: 2, leaveType: 'rest', reason: '', autoReturn: true });
    expect(r.body).toEqual({ days: 2, leaveType: 'rest', reason: '调休', autoReturn: true });
    expect(r.summary).toBe('休假 2 天（调休，休完自动上牌）');
  });
});

describe('按项目分类与多个工种叠加筛、按状态排（MC1 按纯单品归类与显式全能标记）', () => {
  const foot = tech({ id: 1, kind: '足疗', allItems: false, skillItems: [{ id: 1, name: '足疗基础', category: '足疗' }] });
  const spa = tech({
    id: 2,
    kind: '按摩',
    allItems: false,
    skillItems: [
      { id: 2, name: '精油按摩', category: '按摩' },
      { id: 3, name: '经络推拿', category: '推拿' },
    ],
  });
  const all = tech({ id: 3, kind: ' ', allItems: true, skillItems: [] });
  test('多选工种、切换选择与状态排序', async ({ step }) => {
    await step('工种可以多选（选中的任一种就算）；没填工种的算「未分工种」', () => {
      expect([foot, spa, all].filter((t) => inScope(t, { kinds: ['足疗', '按摩'], categories: [] })).map((t) => t.id)).toEqual([1, 2]);
      expect([foot, spa, all].filter((t) => inScope(t, { kinds: ['未分工种'], categories: [] })).map((t) => t.id)).toEqual([3]);
      expect([foot, spa, all].filter((t) => inScope(t, { kinds: [], categories: [] })).map((t) => t.id)).toEqual([1, 2, 3]);
    });
    await step('项目分类可以多选（会做其中任一类单品）；全能技师全部匹配；与工种叠加（都要满足）', () => {
      expect([foot, spa, all].filter((t) => inScope(t, { kinds: [], categories: ['推拿'] })).map((t) => t.id)).toEqual([2, 3]);
      expect([foot, spa, all].filter((t) => inScope(t, { kinds: [], categories: ['足疗', '推拿'] })).map((t) => t.id)).toEqual([1, 2, 3]);
      expect([foot, spa, all].filter((t) => inScope(t, { kinds: ['足疗'], categories: ['推拿'] })).map((t) => t.id)).toEqual([]);
      expect([foot, spa, all].filter((t) => inScope(t, { kinds: ['按摩', '未分工种'], categories: ['推拿'] })).map((t) => t.id)).toEqual([2, 3]);
    });
    await step('点一下选上、再点一下去掉；项目的选项是后台清单加上名册里在用的', () => {
      expect(toggled(['足疗'], '按摩')).toEqual(['足疗', '按摩']);
      expect(toggled(['足疗', '按摩'], '足疗')).toEqual(['按摩']);
      expect(categoriesOf({ categories: ['足疗', '按摩'], technicians: [foot, spa, all] as never })).toEqual(['足疗', '按摩', '推拿']);
      expect(categoriesOf(undefined)).toEqual([]);
    });
    await step('按状态排：空闲、已带、上钟、待中、暂离、休假、停牌、未上牌；同一状态里保持原来的先后（各队排位）', () => {
      const list = [
        tech({ id: 1, state: 'off' }),
        tech({ id: 2, busy: serving }),
        tech({ id: 3 }),
        tech({ id: 4, state: 'leave' }),
        tech({ id: 5, todayClocks: 1 }),
        tech({ id: 6 }),
        tech({ id: 7, state: 'off', ...stopped }),
        tech({ id: 8, state: 'rest' }),
        tech({ id: 9, busy: waiting }),
      ];
      expect(byStatus(list).map((t) => t.id)).toEqual([3, 6, 5, 2, 9, 8, 4, 7, 1]);
    });
  });
});
