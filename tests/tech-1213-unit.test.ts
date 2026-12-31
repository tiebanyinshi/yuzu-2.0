// 技师功能优化 1（店主 2026-12-13，docs/TECH_1213.md）不要数据库的部分：
//   呼叫弹窗的文字（第 2 条）；提成绩效的时段、按岗位分段与合计（第 3 条）；权限默认给谁（TO5）；
//   预约技师的订单状态与下一步（第 5 条，TO7–TO10）；班次的起止时刻（第 6 条）。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { DEFAULT_STORE_TIMEZONE } from '@shared/business-date';
import { callAlertText } from '@shared/room-terminal';
import { ALL_PERMISSIONS, can } from '@shared/permissions';
import { positionDefaults } from '@shared/positions';
import { shiftWindow } from '@shared/technician-admin';
import { bookingCallType, firstStage, isInviteBooking, nextStage, orderStatusOf, stepOf } from '@shared/tech-bookings';
import type { BookingDetail } from '@shared/bookings';
import type { BoardTechnician } from '@shared/clockroom';
import type { RoomCard, RoomGuestBooking, RoomGuestLookup } from '@shared/room-center';
import type { ServiceItem } from '@shared/types';
import { displayPerformance, emptyUnsettled, groupByKind, includeUnsettledLine, presetRange, sumPerformance, type TechPerformanceRow } from '@shared/technician-performance';
import { assertRoomCallTypeAllowed } from '../src/server/modules/room-center-bookings';
import { bookingPlan } from '../src/client/features/frontline/clockDeskModel';
import { blankRow, planArrange, soloArrangeBody } from '../src/client/features/frontline/roomArrangeModel';
import { bookingTagOf, techBookingProblem, toGuestBooking } from '../src/client/features/frontline/roomDeskBooking';

const row = (p: Partial<TechPerformanceRow>): TechPerformanceRow => ({
  technicianId: 1,
  techNo: '1',
  staffId: null,
  empNo: null,
  name: '甲',
  nickname: '',
  kind: '',
  grade: 'professional',
  groupName: null,
  active: true,
  clocks: 0,
  designated: 0,
  rotation: 0,
  call: 0,
  extension: 0,
  amount: 0,
  commission: 0,
  pending: 0,
  byBoard: {},
  unsettled: emptyUnsettled(),
  ...p,
});

describe('第 2 条 一键呼叫服务', () => {
  it('弹窗写「××房一键呼叫服务」，房号自带「房」的不重复', () => {
    expect(callAlertText('F312')).toBe('F312房一键呼叫服务');
    expect(callAlertText('贵宾房')).toBe('贵宾房一键呼叫服务');
  });
});

test('第 3 条 提成绩效', async ({ step }) => {
  await step('时段：今天、昨天、本周（周一起）、本月、上月', () => {
    expect(presetRange('today', '2026-12-13')).toEqual({ from: '2026-12-13', to: '2026-12-13' });
    expect(presetRange('yesterday', '2026-12-01')).toEqual({ from: '2026-11-30', to: '2026-11-30' });
    expect(presetRange('week', '2026-12-13')).toEqual({ from: '2026-12-07', to: '2026-12-13' }); // 12-13 是周日
    expect(presetRange('month', '2026-12-13')).toEqual({ from: '2026-12-01', to: '2026-12-13' });
    expect(presetRange('lastMonth', '2026-03-05')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });
  await step('按岗位分段：先按设置里的顺序，再是设置里没有的，没设类型的最后；空的段不列', () => {
    const rows = [row({ technicianId: 1, kind: '按摩' }), row({ technicianId: 2, kind: '' }), row({ technicianId: 3, kind: '足浴' }), row({ technicianId: 4, kind: '修脚' })];
    expect(groupByKind(rows, ['足浴', '按摩', 'SPA']).map((g) => [g.kind, g.rows.map((r) => r.technicianId)])).toEqual([
      ['足浴', [3]],
      ['按摩', [1]],
      ['修脚', [4]],
      ['未设类型', [2]],
    ]);
  });
  await step('合计：钟数、金额、各板块逐项相加，已下钟待结账单列汇总并可按口径切换展示', () => {
    const t = sumPerformance([
      row({
        clocks: 2,
        call: 1,
        commission: 300,
        byBoard: { A: 200, B: 100 },
        unsettled: { ...emptyUnsettled(), clocks: 1, designated: 1, amount: 39800, commission: 13300, byBoard: { A: 13300 } },
      }),
      row({
        clocks: 1,
        extension: 1,
        commission: 50,
        pending: 50,
        byBoard: { B: 50 },
        unsettled: { ...emptyUnsettled(), clocks: 2, rotation: 1, extension: 1, amount: 50000, commission: 20000, byBoard: { B: 20000 } },
      }),
    ]);
    expect(t).toMatchObject({
      clocks: 3,
      call: 1,
      extension: 1,
      commission: 350,
      pending: 50,
      byBoard: { A: 200, B: 150 },
      unsettled: { clocks: 3, designated: 1, rotation: 1, call: 0, extension: 1, amount: 89800, commission: 33300, byBoard: { A: 13300, B: 20000 } },
    });
    expect(displayPerformance(t, false)).toMatchObject({
      clocks: 3,
      commission: 350,
      pending: 50,
      byBoard: { A: 200, B: 150 },
      unsettledClocks: 3,
      unsettledCommission: 33300,
    });
    expect(displayPerformance(t, true)).toMatchObject({
      clocks: 6,
      designated: 1,
      rotation: 1,
      call: 1,
      extension: 2,
      amount: 89800,
      commission: 33650,
      pending: 50,
      byBoard: { A: 13500, B: 20150 },
      unsettledClocks: 3,
      unsettledCommission: 33300,
    });
  });
  await step('已下钟待结账营业日归属（R43：凌晨切换点前后）与跨日反结账防双计', () => {
    const clock = { tz: DEFAULT_STORE_TIMEZONE, startHour: 6 };
    // 北京时间 2026-12-16 02:30（UTC 2026-12-15 18:30），未到 06:00 切换点 → 仍属 2026-12-15 营业日
    const beforeCutoff = '2026-12-15T18:30:00Z';
    expect(includeUnsettledLine(beforeCutoff, 0, { from: '2026-12-15', to: '2026-12-15' }, clock)).toBe(true);
    expect(includeUnsettledLine(beforeCutoff, 0, { from: '2026-12-16', to: '2026-12-16' }, clock)).toBe(false);
    // 北京时间 2026-12-16 06:05（UTC 2026-12-15 22:05），已过 06:00 切换点 → 属 2026-12-16 营业日
    const afterCutoff = '2026-12-15T22:05:00Z';
    expect(includeUnsettledLine(afterCutoff, 0, { from: '2026-12-15', to: '2026-12-15' }, clock)).toBe(false);
    expect(includeUnsettledLine(afterCutoff, 0, { from: '2026-12-16', to: '2026-12-16' }, clock)).toBe(true);
    // 跨日反结账：12-15 结账、12-16 反结账重开——仅查 12-15 时 settledNetSign=+1，跳过防双计；查 12-15~12-16 时净值为 0，恢复计入待结账
    expect(includeUnsettledLine(beforeCutoff, 1, { from: '2026-12-15', to: '2026-12-15' }, clock)).toBe(false);
    expect(includeUnsettledLine(beforeCutoff, 0, { from: '2026-12-15', to: '2026-12-16' }, clock)).toBe(true);
  });
  await step('「技师提成绩效」默认只给店主、店总；新岗位给保健部负责人与总经办，保健部员工没有', () => {
    const actor = (role: 'owner' | 'store_manager' | 'duty_manager' | 'clerk') => ({ role, duties: [] });
    expect(can(actor('owner'), 'technician.performance')).toBe(true);
    expect(can(actor('store_manager'), 'technician.performance')).toBe(true);
    expect(can(actor('duty_manager'), 'technician.performance')).toBe(false);
    expect(can(actor('clerk'), 'technician.performance')).toBe(false);
    expect(positionDefaults('wellness.lead', ALL_PERMISSIONS)).toContain('technician.performance');
    expect(positionDefaults('gmo', ALL_PERMISSIONS)).toContain('technician.performance');
    expect(positionDefaults('wellness.staff', ALL_PERMISSIONS)).not.toContain('technician.performance');
  });
});

describe('第 5 条 预约技师的订单状态', () => {
  const now = Date.parse('2026-12-13T08:00:00Z');
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

  test('起始步骤、顺序和订单状态', async ({ step }) => {
    await step('从哪一步开始：先付款的待支付；技师邀约跳过接单', () => {
      expect(firstStage('store', true)).toBe('unpaid');
      expect(firstStage('outside', false)).toBe('accepting');
      expect(firstStage('invite', false)).toBe('confirming');
      expect(firstStage('invite', true)).toBe('unpaid');
    });
    await step('下一步只能按顺序做：付款 → 接单 → 确认；技师邀约付款后直接待确认', () => {
      expect(nextStage('store', 'unpaid', 'pay')).toBe('accepting');
      expect(nextStage('invite', 'unpaid', 'pay')).toBe('confirming');
      expect(nextStage('store', 'accepting', 'accept')).toBe('confirming');
      expect(nextStage('store', 'confirming', 'confirm')).toBe('ready');
      expect(nextStage('store', 'unpaid', 'accept')).toBeNull();
      expect(nextStage('store', 'ready', 'confirm')).toBeNull();
      expect(nextStage('store', null, 'pay')).toBeNull();
      expect([stepOf('unpaid'), stepOf('accepting'), stepOf('confirming'), stepOf('ready'), stepOf(null)]).toEqual(['pay', 'accept', 'confirm', null, null]);
    });
    await step('订单状态：几步各自的状态；以前的已预约算待使用；小程序待确认算待确认；过了爽约分钟算已超时', () => {
      const s = (status: 'pending' | 'confirmed' | 'arrived' | 'cancelled' | 'no_show', stage: 'unpaid' | 'accepting' | 'confirming' | 'ready' | null, start = 60) =>
        orderStatusOf({ status, stage, startsAt: at(start) }, now, 30);
      expect(s('confirmed', 'unpaid')).toBe('unpaid');
      expect(s('confirmed', 'accepting')).toBe('accepting');
      expect(s('confirmed', 'confirming')).toBe('confirming');
      expect(s('confirmed', 'ready')).toBe('ready');
      expect(s('confirmed', null)).toBe('ready');
      expect(s('pending', null)).toBe('confirming');
      expect(s('arrived', 'ready')).toBe('done');
      expect(s('cancelled', 'unpaid')).toBe('cancelled');
      expect(s('no_show', null)).toBe('overdue');
      // 开始后 29 分钟还没到的不算超时，30 分钟算
      expect(s('confirmed', 'ready', -29)).toBe('ready');
      expect(s('confirmed', 'ready', -30)).toBe('overdue');
      expect(s('arrived', 'ready', -300)).toBe('done');
    });
  });
});

describe('第 6 条 班次的起止时刻', () => {
  const zero = Date.parse('2026-12-12T16:00:00Z'); // 营业日 12-13 的 0 点（东八区）
  const hm = (ms: number) => (ms - zero) / 60_000;

  it('白班当天结束；跨 0 点的晚班结束在第二天；营业日切换以前开始的班算到第二天', () => {
    expect([shiftWindow(zero, 6, { startMinute: 600, endMinute: 840 })].map((w) => [hm(w.start), hm(w.end)])).toEqual([[600, 840]]);
    expect([shiftWindow(zero, 6, { startMinute: 1080, endMinute: 0 })].map((w) => [hm(w.start), hm(w.end)])).toEqual([[1080, 1440]]);
    expect([shiftWindow(zero, 6, { startMinute: 1200, endMinute: 120 })].map((w) => [hm(w.start), hm(w.end)])).toEqual([[1200, 1560]]);
    expect([shiftWindow(zero, 6, { startMinute: 0, endMinute: 240 })].map((w) => [hm(w.start), hm(w.end)])).toEqual([[1440, 1680]]);
  });
});

describe('技师预约与康美开单扩钟闭环（店主 2026-12-16 确认按推荐方案）', () => {
  it('bookingCallType：仅「技师邀约」且派给原预约固定技师记扩钟，其余预约或换人记点钟 / 轮钟', () => {
    expect(isInviteBooking('invite')).toBe(true);
    expect(isInviteBooking('store')).toBe(false);
    expect(isInviteBooking('outside')).toBe(false);
    expect(isInviteBooking(undefined)).toBe(false);

    expect(bookingCallType('invite', 12, 12)).toBe('call');
    expect(bookingCallType('invite', 12, 99)).toBe('designated');
    expect(bookingCallType('invite', 12, null)).toBe('rotation');
    expect(bookingCallType('invite', null, 12)).toBe('designated');
    expect(bookingCallType('store', 12, 12)).toBe('designated');
    expect(bookingCallType('outside', 12, 12)).toBe('designated');
    expect(bookingCallType(undefined, 12, 12)).toBe('designated');
  });

  it('assertRoomCallTypeAllowed：有技师邀约预约且派给原技师时康美部可记扩钟，无预约手选扩钟限钟房派钟权限', () => {
    const inviteBk = { bookingType: 'invite' as const, technicianId: 12 };
    const storeBk = { bookingType: 'store' as const, technicianId: 12 };
    // 普通点钟 / 轮钟不受限
    expect(() => assertRoomCallTypeAllowed({ callType: 'designated', technicianId: 12, booking: null, canDispatch: false })).not.toThrow();
    expect(() => assertRoomCallTypeAllowed({ callType: 'rotation', technicianId: 12, booking: null, canDispatch: false })).not.toThrow();
    // 钟房派钟权限：有无预约均可手选扩钟
    expect(() => assertRoomCallTypeAllowed({ callType: 'call', technicianId: 12, booking: null, canDispatch: true })).not.toThrow();
    expect(() => assertRoomCallTypeAllowed({ callType: 'call', technicianId: 99, booking: storeBk, canDispatch: true })).not.toThrow();
    // 康美部（无 technician.dispatch）：仅对应技师邀约 + 原固定技师放行
    expect(() => assertRoomCallTypeAllowed({ callType: 'call', technicianId: 12, booking: inviteBk, canDispatch: false })).not.toThrow();
    expect(() => assertRoomCallTypeAllowed({ callType: 'call', technicianId: 12, booking: null, canDispatch: false })).toThrow(/钟房派钟/);
    expect(() => assertRoomCallTypeAllowed({ callType: 'call', technicianId: 99, booking: inviteBk, canDispatch: false })).toThrow(/钟房派钟/);
    expect(() => assertRoomCallTypeAllowed({ callType: 'call', technicianId: 12, booking: storeBk, canDispatch: false })).toThrow(/钟房派钟/);
  });

  it('roomDeskBooking 纯函数：识别技师预约状态、手牌提取与摘要转换', () => {
    const base = {
      id: 9,
      bookingNo: 'YY1216001',
      kind: 'technician' as const,
      source: 'front' as const,
      status: 'confirmed' as const,
      stage: 'ready' as const,
      bookingType: 'invite' as const,
      memberId: null,
      memberName: null,
      guestName: '张女士',
      guestPhone: '13800001234',
      guests: 1,
      itemId: 5,
      itemName: '经典SPA',
      itemTier: 'premium' as const,
      technicianId: 12,
      technicianText: '12 号 小王',
      spaceId: null,
      spaceCode: null,
      spaceName: null,
      roomTypeId: null,
      roomTypeName: null,
      startsAt: '2026-12-16T10:00:00Z',
      endsAt: '2026-12-16T11:00:00Z',
      holdUntil: null,
      note: '轻柔',
      businessDate: '2026-12-16',
      createdByName: '店主',
      createdAt: '2026-12-16T08:00:00Z',
      confirmedAt: null,
      arrivedAt: null,
      arrivalTagCode: null,
      arrivalRef: null,
      cancelledAt: null,
      cancelReason: null,
      noShowAt: null,
      version: 1,
      service: null,
      memberOpenTag: 'A008',
      tagCode: '',
    } satisfies BookingDetail;

    expect(techBookingProblem(base)).toBeNull();
    expect(techBookingProblem({ ...base, status: 'arrived' })).toBeNull();
    expect(techBookingProblem({ ...base, stage: 'confirming' })).toContain('待确认');
    expect(techBookingProblem({ ...base, service: { kind: 'session', no: 'ZD01' } })).toContain('已经派过钟');
    expect(techBookingProblem({ ...base, status: 'cancelled' })).toContain('已取消');
    expect(bookingTagOf(base)).toBe('A008');
    expect(bookingTagOf({ ...base, tagCode: 'A009' })).toBe('A009');
    expect(bookingTagOf({ ...base, arrivalTagCode: 'A010', tagCode: 'A009' })).toBe('A010');

    const g = toGuestBooking(base);
    expect(g).toMatchObject({ id: 9, bookingNo: 'YY1216001', bookingType: 'invite', techNo: '12', techName: '小王', itemTier: 'premium', defaultCallType: 'call' });
    expect(toGuestBooking({ ...base, bookingType: 'store' }).defaultCallType).toBe('designated');
    // 钟房 bookingPlan 透传 bookingType
    const plan = bookingPlan({ ...base, status: 'arrived', arrivalTagCode: 'A010' }, { pending: [] });
    expect(plan).toMatchObject({ kind: 'dispatch', carry: { id: 9, bookingType: 'invite', technicianId: 12 } });
  });

  it('项目安排 planArrange 与 soloArrangeBody：透传 bookingId 与扩钟，同预约防重', () => {
    const item = {
      id: 10,
      name: '经典SPA',
      category: 'SPA身体',
      technicianRequired: true,
      durationMinutes: 60,
      priceMode: 'fixed',
      prices: [{ tier: 'professional', price: 39800 }],
      roomCategoryIds: [],
      roomSpaceIds: [],
      active: true,
    } as unknown as ServiceItem;
    const room = {
      key: 's1',
      spaceId: 1,
      code: 'S101',
      name: 'SPA房',
      kind: 'service',
      department: 'kangmei',
      categoryKey: 'c1',
      businessType: 'SPA',
      status: 'free',
      capacity: 2,
      guests: [],
      booking: null,
      wormhole: null,
      itemCategories: ['SPA身体'],
    } as unknown as RoomCard;
    const busyTech = {
      id: 12,
      techNo: '12',
      name: '小王',
      active: true,
      listed: true,
      state: 'on',
      grade: 'professional',
      gender: 'female',
      busy: { id: 99, status: 'serving' },
      allItems: true,
      skills: [],
      skillItems: [],
      suspendedAt: null,
    } as unknown as BoardTechnician;
    const bk: RoomGuestBooking = {
      id: 55,
      bookingNo: 'YY1216055',
      bookingType: 'invite',
      status: 'confirmed',
      stage: 'ready',
      startsAt: '2026-12-16T10:00:00Z',
      technicianId: 12,
      techNo: '12',
      techName: '小王',
      itemId: 10,
      itemName: '经典SPA',
      itemTier: null,
      defaultCallType: 'call',
      note: '',
    };
    const guest = (visitId: number, tagCode: string): RoomGuestLookup => ({
      visitId,
      tagCode,
      zone: 'female',
      guest: `客人${visitId}`,
      memberGradeLabel: null,
      billAmount: 0,
      registeredIn: null,
      checkedInAt: '2026-12-16T08:00:00Z',
      profile: { gender: '女', phone: null, dining: { amount: 0, count: 0, lastAt: null }, massage: { amount: 0, count: 0, lastAt: null }, remark: '' },
      itemNotes: [],
    });
    const r1 = { ...blankRow('r1'), tag: 'A001', guest: guest(1, 'A001'), itemId: 10, roomKey: 's1', techId: 12, callType: 'call' as const, booking: bk };
    const env = {
      items: [item],
      rooms: [room],
      techs: [busyTech],
      rules: { enabled: true, tierByGrade: false } as never,
      capacityCheck: true,
      designatedIdleOnly: true,
      defaultMinutes: 60,
      now: Date.parse('2026-12-16T09:00:00Z'),
      pendingVisit: () => false,
    };
    // 技师邀约扩钟：即使技师在钟上、designatedIdleOnly 开着，也不错拦，且带出 callType = 'call' 和 bookingId
    const res = planArrange([r1], env);
    expect(res.problems).toEqual([]);
    expect(res.plan[0]).toMatchObject({ callType: 'call', bookingId: 55, tagCode: 'A001' });

    // 两列使用同一张预约被拦下
    const r2 = { ...blankRow('r2'), tag: 'A002', guest: guest(2, 'A002'), itemId: 10, roomKey: 's1', techId: null, booking: bk };
    const dup = planArrange([r1, r2], env);
    expect(dup.problems.some((p) => p.text.includes('一张预约只能派一钟'))).toBe(true);

    // soloArrangeBody 透传 bookingId 与扩钟
    const body = soloArrangeBody('00000000-0000-4000-8000-000000000001', {
      tagCode: 'A001',
      spaceId: 1,
      itemId: 10,
      sendTier: undefined,
      technicianId: 12,
      callType: 'call',
      overnight: false,
      join: false,
      autoRoom: false,
      sellerNo: '',
      note: '',
      start: 'later',
      expectedTotal: 39800,
      bookingId: 55,
    });
    expect(body.rows[0]).toMatchObject({ callType: 'call', bookingId: 55 });
  });
});
