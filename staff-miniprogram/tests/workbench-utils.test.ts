// 工作台各页的显示（排班、考勤记录、假期余额、工资条、通讯录、通知的跳转、月份与金额）。

import { describe, expect, it } from 'vitest';
import type { MyAttendance, MySchedule } from '../../src/shared/oa';
import type { Directory } from '../../src/shared/oa-directory';
import type { MyPayslipDetail } from '../../src/shared/oa-payroll';
import { attendanceRows, balanceRows, dayRows, entryText, shiftInfoRows } from '../src/utils/attendance';
import { directoryGroups } from '../src/utils/directory';
import { pageOfLink } from '../src/utils/links';
import { centsOf, yuan } from '../src/utils/money';
import { dayOfMonthLabel, monthLabel, shiftMonth, shiftRange } from '../src/utils/month';
import { payslipView } from '../src/utils/payslip';

describe('月份与金额', () => {
  it('加减月份跨年、写法', () => {
    expect(shiftMonth('2026-11', 1)).toBe('2026-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(monthLabel('2026-03')).toBe('2026 年 3 月');
    expect(dayOfMonthLabel('2026-11-27')).toBe('27 日 周五');
    expect(shiftRange(540, 1080)).toBe('09:00–18:00');
    expect(shiftRange(1320, 120)).toBe('22:00–次日 02:00');
  });

  it('金额：分 → 元（千分位）；元 → 分', () => {
    expect(yuan(128000)).toBe('1,280.00');
    expect(yuan(-5)).toBe('-0.05');
    expect(yuan(123456789)).toBe('1,234,567.89');
    expect(centsOf('12.5')).toBe(1250);
    expect(centsOf('0.01')).toBe(1);
    expect(centsOf('1.234')).toBeNull();
    expect(centsOf('abc')).toBeNull();
  });
});

describe('排班与考勤', () => {
  it('排班：今天标出来，请假半天写上午 / 下午', () => {
    const s = {
      month: '2026-11',
      today: '2026-11-27',
      days: [
        { date: '2026-11-26', items: [{ shiftId: 1, name: '早班', startMinute: 540, endMinute: 1080, inAdvanceMinutes: 0, consecutive: false }], status: 'work' },
        { date: '2026-11-27', items: [], status: 'leave', leavePart: 'am' },
        { date: '2026-11-28', items: [], status: 'rest' },
      ],
      following: { date: '2026-12-01', items: [] },
    } as unknown as MySchedule;
    const rows = dayRows(s);
    expect(rows[0]).toMatchObject({ title: '早班', shifts: '早班 09:00–18:00', past: true, isToday: false, tonight: false });
    expect(rows[1]).toMatchObject({ isToday: true, statusText: '请假（上午）', title: '请假（上午）' });
    expect(rows[2]).toMatchObject({ statusText: '休息', title: '休', shifts: '' });
  });

  it('排班（WCP RD-06）：几个班写班次名、时间点开看；第二天 00:00 上班的前一天标「今晚」（月底看下个月 1 号）', () => {
    const item = (name: string, startMinute: number, endMinute: number) => ({ shiftId: 1, name, startMinute, endMinute, inAdvanceMinutes: 0, consecutive: false });
    const s = {
      month: '2026-11',
      today: '2026-11-01',
      days: [
        { date: '2026-11-29', items: [item('早班', 540, 1080), item('晚班', 1080, 1380)], status: 'work' },
        { date: '2026-11-30', items: [], status: 'absent' },
      ],
      following: { date: '2026-12-01', items: [item('夜班', 0, 480)] },
    } as unknown as MySchedule;
    const rows = dayRows(s);
    expect(rows[0]).toMatchObject({ title: '早班、晚班', shifts: '早班 09:00–18:00；晚班 18:00–23:00', tonight: false });
    expect(rows[1]).toMatchObject({ title: '缺勤', tonight: true });
  });

  it('班次信息：名称、上下班（跨天写「次日」）、休息段', () => {
    const rows = shiftInfoRows([
      { id: 1, name: '早班', startMinute: 540, endMinute: 1080, restStartMinute: 720, restEndMinute: 780 },
      { id: 2, name: '夜班', startMinute: 1320, endMinute: 360, restStartMinute: null, restEndMinute: null },
    ]);
    expect(rows[0]).toEqual({ id: 1, name: '早班', times: '上班 09:00 · 下班 18:00', overnight: false, rest: '休息 12:00–13:00' });
    expect(rows[1]).toEqual({ id: 2, name: '夜班', times: '上班 22:00 · 下班 次日 06:00', overnight: true, rest: '' });
  });

  it('考勤：缺卡、30 天内、没有审批中的补卡单才给补卡', () => {
    const row = (id: number, date: string, over: Record<string, unknown> = {}) => ({
      id,
      staffId: 1,
      staffName: 'a',
      businessDate: date,
      shiftId: 1,
      shiftName: '早班',
      startMinute: 540,
      endMinute: 1080,
      status: 'abnormal',
      lateMinutes: 0,
      earlyMinutes: 0,
      missingIn: true,
      missingOut: false,
      inAt: null,
      outAt: { date, time: '18:01' },
      outwork: false,
      outworkCounted: true,
      facePending: false,
      cover: null,
      coverApprovalId: null,
      settledAt: '',
      ...over,
    });
    const a = {
      month: '2026-11',
      today: '2026-11-27',
      rows: [row(1, '2026-11-26'), row(2, '2026-10-20'), row(3, '2026-11-25'), row(4, '2026-11-24', { status: 'normal', missingIn: false })],
      summary: {},
      pendingMakeups: [{ date: '2026-11-25', shiftId: 1, kind: 'in', approvalId: 99 }],
    } as unknown as MyAttendance;
    const rows = attendanceRows(a);
    expect(rows.map((r) => r.id)).toEqual([1, 3, 4, 2]);
    expect(rows[0]).toMatchObject({ makeup: { kind: 'in', date: '2026-11-26', shiftId: 1 }, issues: '缺上班卡', bad: true, times: '--:-- – 18:01' });
    expect(rows[1]).toMatchObject({ makeup: null, pendingApprovalId: 99 });
    expect(rows[2]).toMatchObject({ makeup: null, issues: '', bad: false });
    expect(rows[3]!.makeup).toBeNull(); // 超过 30 天
  });

  it('AT5：上班卡打在下班时段里的（看着是迟到、不缺卡）也给「补上班卡」；只迟到一会儿的不给', () => {
    const base = {
      id: 5,
      businessDate: '2026-11-26',
      shiftId: 1,
      shiftName: '早班',
      startMinute: 540,
      endMinute: 1080,
      status: 'abnormal',
      lateMinutes: 538,
      earlyMinutes: 0,
      missingIn: false,
      missingOut: false,
      inAt: { date: '2026-11-26', time: '17:58' },
      outAt: { date: '2026-11-26', time: '17:59' },
      cover: null,
    };
    const a = (over: Record<string, unknown>) => ({ month: '2026-11', today: '2026-11-27', rows: [{ ...base, ...over }], summary: {}, pendingMakeups: [] }) as unknown as MyAttendance;
    expect(attendanceRows(a({ inCardInOutWindow: true }))[0]!.makeup).toEqual({ kind: 'in', date: '2026-11-26', shiftId: 1 });
    expect(attendanceRows(a({ inCardInOutWindow: false, lateMinutes: 5 }))[0]!.makeup).toBeNull();
    expect(attendanceRows(a({}))[0]!.makeup).toBeNull();
  });

  it('假期余额（半天为单位）', () => {
    expect(balanceRows([{ leaveTypeId: 1, name: '年假', grantedHalves: 10, usedHalves: 3 }])).toEqual([{ id: 1, name: '年假', left: '3.5 天', detail: '共 5 天 · 用了 1.5 天' }]);
    expect(entryText({ kind: 'use', halves: -2, leaveTypeName: '年假' })).toBe('年假 · 请假扣减 -1 天');
    expect(entryText({ kind: 'grant', halves: 10, leaveTypeName: '年假' })).toBe('年假 · 按规则发放 +5 天');
  });
});

describe('工资条、通讯录、通知', () => {
  it('工资条：实发放上面，其余一行一行；异议带上那一月', () => {
    const d = {
      id: 1,
      month: '2026-10',
      title: '十月工资',
      publishedAt: '',
      signedAt: null,
      net: 650050,
      name: 'a',
      fields: [
        { key: 'f1', label: '基本工资', kind: 'money' },
        { key: 'f2', label: '出勤天数', kind: 'number' },
        { key: 'f3', label: '实发', kind: 'money', net: true },
        { key: 'f4', label: '备注', kind: 'text' },
      ],
      values: { f1: 600000, f2: 26, f3: 650050, f4: null },
    } as unknown as MyPayslipDetail;
    const v = payslipView(d);
    expect(v.net).toBe('6,500.50');
    expect(v.rows).toEqual([
      { key: 'f1', label: '基本工资', value: '6,000.00', money: true },
      { key: 'f2', label: '出勤天数', value: '26', money: false },
      { key: 'f4', label: '备注', value: '—', money: false },
    ]);
    expect(v.objection).toBe('2026 年 10 月 · 十月工资');
  });

  it('通讯录：按部门分组、主管在前；搜姓名、工号，打码的不按手机号搜、不能拨', () => {
    const person = (staffId: number, name: string, department: string | null, over: Record<string, unknown> = {}) => ({
      staffId,
      name,
      empNo: `E${staffId}`,
      department,
      position: null,
      positionName: '员工',
      phone: '13800000000',
      phoneMasked: false,
      headOf: [],
      ...over,
    });
    const dir = {
      departments: [
        { key: 'front', name: '前厅部', parentKey: null, headId: 2, group: null, canCreateGroup: false },
        { key: 'spa', name: '水疗部', parentKey: null, headId: null, group: null, canCreateGroup: false },
      ],
      people: [person(1, '阿丽', 'front'), person(2, '大卫', 'front', { headOf: ['front'] }), person(3, '小卡', 'spa', { phone: '138****0000', phoneMasked: true }), person(4, '临时', null)],
      phoneScope: 'managers',
      canSeePhones: true,
      canConfigure: false,
    } as unknown as Directory;
    const g = directoryGroups(dir);
    expect(g.map((x) => x.name)).toEqual(['前厅部', '水疗部', '其他']);
    expect(g[0]!.people.map((p) => p.name)).toEqual(['大卫', '阿丽']);
    expect(g[1]!.people[0]).toMatchObject({ callable: false, initial: '小' });
    expect(directoryGroups(dir, 'E3').flatMap((x) => x.people.map((p) => p.name))).toEqual(['小卡']);
    // 按手机号搜：打码的那位（小卡）不出来
    expect(directoryGroups(dir, '0000').flatMap((x) => x.people.map((p) => p.name))).toEqual(['大卫', '阿丽', '临时']);
  });

  it('通知的跳转：网页地址换成小程序页面；对不上的只看文字', () => {
    expect(pageOfLink('/oa/approvals/12')).toBe('/pages/approval/index?id=12');
    // 柚子信箱有新留言（8.2.44 的通知）去柚子信箱（1.8.0）；后台别的页签不跳
    expect(pageOfLink('/admin/canteen?tab=mailbox')).toBe('/pages/mailbox/index');
    expect(pageOfLink('/admin/canteen?tab=menus')).toBeNull();
    expect(pageOfLink('/oa/payslips/3?x=1')).toBe('/pages/payslip/index?id=3');
    expect(pageOfLink('/oa/my/payslips/3')).toBe('/pages/payslip/index?id=3');
    expect(pageOfLink('/oa/announcements/5')).toBe('/pages/announcement/index?id=5');
    expect(pageOfLink('/oa/schedule')).toBe('/pages/schedule/index');
    // 收到排班授权的通知：点开去排班管理（1.4.0）
    expect(pageOfLink('/oa/schedule/manage')).toBe('/pages/schedule-manage/index');
    expect(pageOfLink('/oa/schedule/grants')).toBe('/pages/schedule-grants/index');
    // 业财法审批的通知（1.5.0）：一张单去详情，列表带上页签
    expect(pageOfLink('/oa/gov/12')).toBe('/pages/gov-doc/index?id=12');
    // 人脸录入审核的结果（1.6.0）
    expect(pageOfLink('/oa/face')).toBe('/pages/face/index');
    expect(pageOfLink('/oa/gov?box=cc')).toBe('/pages/gov/index?box=cc');
    expect(pageOfLink('/oa/gov?box=specials')).toBe('/pages/gov/index');
    expect(pageOfLink('/oa/leave')).toBe('/pages/leave/index');
    // 学堂派必修课、学习地图的通知（academy/admin.ts 的 notifyAssigned）
    expect(pageOfLink('/oa/academy/courses/8')).toBe('/pages/academy-course/index?id=8');
    expect(pageOfLink('/oa/academy/paths/4')).toBe('/pages/academy-path/index?id=4');
    expect(pageOfLink('/oa/academy')).toBe('/pages/learn/index');
    expect(pageOfLink('/oa/academyx')).toBeNull();
    // 消息（1.7.0）：新消息、@ 我的通知去那个会话
    expect(pageOfLink('/oa/im/7')).toBe('/pages/chat/index?id=7');
    expect(pageOfLink('/oa/im')).toBe('/pages/messages/index');
    expect(pageOfLink(null)).toBeNull();
  });
});
