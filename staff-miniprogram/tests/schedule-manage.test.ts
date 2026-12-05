// 排班管理与排班授权（src/utils/schedule-manage.ts，员工小程序 1.4.0）：一周的日子、草稿、保存分批、格子怎么画、选班次；
// 授权的范围文字、筛选、新建表单的默认值、权限勾选、提交前核对。与门店系统一样的几处（上下班文字、几个上限）对着门店系统核对。

import { describe, expect, it } from 'vitest';
import type { OaShift, ScheduleCell, ScheduleGrant } from '../../src/shared/oa';
import {
  SCHEDULE_GRANT_DEFAULT_DAYS,
  SCHEDULE_GRANT_NOTE_MAX,
  SCHEDULE_GRANT_PERM_LABELS,
  SCHEDULE_GRANT_STATUS_LABELS,
  SCHEDULE_MAX_SHIFTS_PER_DAY,
  SCHEDULE_SAVE_MAX_CELLS,
  SCHEDULE_SCOPE_LABELS,
} from '../../src/shared/oa';
import { shiftTimeText as storeShiftTimeText } from '../../src/shared/technician-admin';
import {
  addDays,
  cellLocked,
  cellMap,
  cellView,
  dayHeading,
  editCell,
  EMPTY_CELL,
  filterGrants,
  GRANT_DEFAULT_DAYS,
  GRANT_NOTE_MAX,
  grantBody,
  grantFormDefaults,
  MAX_SHIFTS_PER_DAY,
  mondayOf,
  PERM_LABELS,
  barStatus,
  publishConfirmText,
  publishRange,
  SAVE_MAX_CELLS,
  saveBatches,
  SCOPE_LABELS,
  scopeText,
  scopeTypes,
  shiftOptions,
  shiftTimeText,
  shownCell,
  STATUS_LABELS,
  togglePerm,
  togglePick,
  weekDates,
  type Draft,
} from '../src/utils/schedule-manage';

const shift = (id: number, name: string, startMinute: number, endMinute: number, active = true): OaShift => ({ id, name, startMinute, endMinute, active }) as OaShift;
const SHIFTS = [shift(1, '早班', 480, 960), shift(2, '晚班', 960, 0), shift(3, '老夜班', 0, 480, false)];

describe('和门店系统一样的几处', () => {
  it('上下班文字、一天几个班次、一次保存几格、授权的默认有效期与备注上限、几组文字', () => {
    for (const s of SHIFTS) expect(shiftTimeText(s)).toBe(storeShiftTimeText(s));
    expect(shiftTimeText(SHIFTS[1]!)).toBe('16:00–次日 00:00');
    expect(MAX_SHIFTS_PER_DAY).toBe(SCHEDULE_MAX_SHIFTS_PER_DAY);
    expect(SAVE_MAX_CELLS).toBe(SCHEDULE_SAVE_MAX_CELLS);
    expect(GRANT_DEFAULT_DAYS).toBe(SCHEDULE_GRANT_DEFAULT_DAYS);
    expect(GRANT_NOTE_MAX).toBe(SCHEDULE_GRANT_NOTE_MAX);
    expect(PERM_LABELS).toEqual(SCHEDULE_GRANT_PERM_LABELS);
    expect(SCOPE_LABELS).toEqual(SCHEDULE_SCOPE_LABELS);
    expect(STATUS_LABELS).toEqual(SCHEDULE_GRANT_STATUS_LABELS);
  });
});

describe('一周的日子', () => {
  it('星期一起；跨月、跨年都对', () => {
    expect(mondayOf('2026-11-30')).toBe('2026-11-30');
    expect(mondayOf('2026-12-06')).toBe('2026-11-30');
    expect(mondayOf('2027-01-01')).toBe('2026-12-28');
    expect(weekDates('2026-12-28')).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(dayHeading('2026-12-06')).toBe('周日 12-06');
  });

  it('发布不按周（主线 8.3.68，店主 2026-12-05）：一次发今天到 publishTo，与看着哪一周无关', () => {
    expect(publishRange({ today: '2026-12-05', publishTo: '2027-01-04' })).toEqual({ from: '2026-12-05', to: '2027-01-04' });
  });

  it('底栏：未保存优先；本周与全部待发布的格数；都发了写「排班都已发布」', () => {
    expect(barStatus(3, { unpublishedCount: 2, unpublishedTotal: 9 })).toBe('未保存 3 格');
    expect(barStatus(0, { unpublishedCount: 2, unpublishedTotal: 9 })).toBe('本周 2 格、共 9 格待发布（含其他周）');
    expect(barStatus(0, { unpublishedCount: 0, unpublishedTotal: 9 })).toBe('待发布 9 格（含其他周）');
    expect(barStatus(0, { unpublishedCount: 4, unpublishedTotal: 4 })).toBe('待发布 4 格（含其他周）');
    expect(barStatus(0, { unpublishedCount: 0, unpublishedTotal: 0 })).toBe('排班都已发布');
  });

  it('确认框：一次发今天起所有周，写总格数', () => {
    const t = publishConfirmText({ unpublishedTotal: 12 });
    expect(t).toContain('今天起所有周');
    expect(t).toContain('共 12 格');
    expect(t).toContain('不用每周发一次');
  });
});

describe('草稿', () => {
  const server = cellMap([{ staffId: 7, date: '2026-12-01', shiftIds: [1], consecutive: false } as ScheduleCell]);

  it('第一次改记下原来的样子，再改也不变；改回原样就不算改过', () => {
    let d: Draft = {};
    d = editCell(d, server, 7, '2026-12-01', { shiftIds: [2], consecutive: false });
    expect(d['7|2026-12-01']).toMatchObject({ cell: { shiftIds: [2] }, expected: { shiftIds: [1], consecutive: false } });
    d = editCell(d, server, 7, '2026-12-01', { shiftIds: [1, 2], consecutive: true });
    expect(d['7|2026-12-01']!.expected).toEqual({ shiftIds: [1], consecutive: false });
    d = editCell(d, server, 7, '2026-12-01', { shiftIds: [1], consecutive: false });
    expect(d).toEqual({});
  });

  it('没排过的格子原来是休息；都不选就是休息，休息时去掉连班', () => {
    let d: Draft = {};
    d = editCell(d, server, 8, '2026-12-02', { shiftIds: [1], consecutive: true });
    expect(d['8|2026-12-02']!.expected).toEqual(EMPTY_CELL);
    d = editCell(d, server, 7, '2026-12-01', { shiftIds: [], consecutive: true });
    expect(d['7|2026-12-01']!.cell).toEqual({ shiftIds: [], consecutive: false });
    expect(shownCell(d, server, 7, '2026-12-01')).toEqual({ shiftIds: [], consecutive: false });
    expect(shownCell({}, server, 7, '2026-12-01')).toEqual({ shiftIds: [1], consecutive: false });
  });

  it('保存分批：按人排好，一个人的格子不拆开，一批不超过上限', () => {
    let d: Draft = {};
    for (const staffId of [3, 1, 2]) for (const day of ['2026-12-02', '2026-12-01']) d = editCell(d, {}, staffId, day, { shiftIds: [1], consecutive: false });
    const one = saveBatches(d);
    expect(one).toHaveLength(1);
    expect(one[0]!.map((c) => `${c.staffId}|${c.date}`)).toEqual(['1|2026-12-01', '1|2026-12-02', '2|2026-12-01', '2|2026-12-02', '3|2026-12-01', '3|2026-12-02']);
    expect(one[0]![0]).toEqual({ staffId: 1, date: '2026-12-01', shiftIds: [1], consecutive: false, expected: { shiftIds: [], consecutive: false } });
    expect(saveBatches(d, 3).map((b) => b.map((c) => c.staffId))).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    expect(saveBatches(d, 4).map((b) => b.length)).toEqual([4, 2]);
  });

  it('哪些格子不能改：这个人我不能排、日子过了、正在交', () => {
    expect(cellLocked({ editable: true }, '2026-12-02', '2026-12-02', false)).toBe(false);
    expect(cellLocked({ editable: true }, '2026-12-01', '2026-12-02', false)).toBe(true);
    expect(cellLocked({ editable: false }, '2026-12-03', '2026-12-02', false)).toBe(true);
    expect(cellLocked({ editable: true }, '2026-12-03', '2026-12-02', true)).toBe(true);
  });
});

describe('格子怎么画、选班次', () => {
  it('休息；几个班次带上下班，停用的标出来；连班；未保存比待发布要紧', () => {
    expect(cellView(EMPTY_CELL, SHIFTS, false, false)).toEqual({ rest: true, chips: [], consecutive: false, tag: '' });
    const v = cellView({ shiftIds: [1, 3], consecutive: true }, SHIFTS, false, true);
    expect(v.chips).toEqual([
      { id: 1, name: '早班', time: '08:00–16:00', inactive: false },
      { id: 3, name: '老夜班', time: '00:00–08:00', inactive: true },
    ]);
    expect([v.rest, v.consecutive, v.tag]).toEqual([false, true, '待发布']);
    expect(cellView({ shiftIds: [1], consecutive: false }, SHIFTS, true, true).tag).toBe('未保存');
  });

  it('能选的班次：启用的，加上这一格原来排着的停用班次', () => {
    expect(shiftOptions(SHIFTS, []).map((o) => o.id)).toEqual([1, 2]);
    expect(shiftOptions(SHIFTS, [3]).map((o) => [o.id, o.inactive, o.picked])).toEqual([
      [1, false, false],
      [2, false, false],
      [3, true, true],
    ]);
  });

  it('点班次：选上、去掉；选满 4 个再点新的不加', () => {
    expect(togglePick([1], 2)).toEqual([1, 2]);
    expect(togglePick([1, 2], 1)).toEqual([2]);
    expect(togglePick([1, 2, 3, 4], 5)).toBeNull();
    expect(togglePick([1, 2, 3, 4], 4)).toEqual([1, 2, 3]);
  });
});

describe('排班授权', () => {
  const g = (over: Partial<ScheduleGrant>): ScheduleGrant =>
    ({ scopeType: 'staff', scopeGroupName: null, scopeGroupId: null, scopeDeptName: null, scopeDeptKey: null, scopeStaffNames: [], scopeCapDepts: null, status: 'active', ...over }) as ScheduleGrant;

  it('范围文字与网页一样', () => {
    expect(scopeText(g({ scopeType: 'all_company' }))).toBe('全公司');
    expect(scopeText(g({ scopeType: 'group', scopeGroupName: '前厅组' }))).toBe('考勤组：前厅组');
    expect(scopeText(g({ scopeType: 'dept_tree', scopeDeptName: '前厅部', scopeCapDepts: ['front'] as never }))).toBe('部门及下级：前厅部（限部门范围内的人）');
    expect(scopeText(g({ scopeStaffNames: ['甲', '乙'] }))).toBe('指定员工：甲、乙');
    expect(scopeText(g({ scopeStaffNames: ['甲', '乙', '丙', '丁', '戊'] }))).toBe('指定员工：甲、乙、丙、丁 等 5 人');
  });

  it('筛选：生效中与未生效算一组，过期、调岗失效、撤销算一组', () => {
    const list = (['active', 'pending', 'expired', 'transferred', 'revoked'] as const).map((status, i) => g({ id: i, status }));
    expect(filterGrants(list, 'all')).toHaveLength(5);
    expect(filterGrants(list, 'live').map((x) => x.status)).toEqual(['active', 'pending']);
    expect(filterGrants(list, 'ended').map((x) => x.status)).toEqual(['expired', 'transferred', 'revoked']);
  });

  it('全公司只给人事选', () => {
    expect(scopeTypes(true)).toContain('all_company');
    expect(scopeTypes(false)).not.toContain('all_company');
  });

  it('新建的默认值：第一位不是自己的人、查看 + 编排、有考勤组先按考勤组、有效期一年', () => {
    const page = {
      today: '2026-11-30',
      candidates: [
        { staffId: 1, name: '我' },
        { staffId: 2, name: '小菲' },
      ],
      groups: [{ id: 9, name: '前厅组' }],
      departments: [{ key: 'front', name: '前厅部' }],
    } as never;
    expect(grantFormDefaults(page, 1)).toEqual({
      granteeStaffId: 2,
      permissions: ['view', 'edit'],
      scopeType: 'group',
      scopeGroupId: 9,
      scopeDeptKey: 'front',
      scopeStaffIds: [],
      validFrom: '2026-11-30',
      validTo: '2027-11-30',
      note: '',
    });
    expect(grantFormDefaults({ today: '2026-11-30', candidates: [], groups: [], departments: [] } as never, 1)).toMatchObject({
      granteeStaffId: null,
      scopeType: 'dept',
      scopeGroupId: null,
      scopeDeptKey: null,
    });
  });

  it('勾权限：编排、发布带上查看；那时查看去不掉', () => {
    expect(togglePerm(['view'], 'publish')).toEqual(['view', 'publish']);
    expect(togglePerm([], 'edit')).toEqual(['view', 'edit']);
    expect(togglePerm(['view', 'edit'], 'view')).toEqual(['view', 'edit']);
    expect(togglePerm(['view', 'edit'], 'edit')).toEqual(['view']);
    expect(togglePerm(['view'], 'view')).toEqual([]);
  });

  it('提交前核对，只带上这种范围要的那一项', () => {
    const base = {
      granteeStaffId: 2,
      permissions: ['view'] as never,
      scopeType: 'staff' as const,
      scopeGroupId: 9,
      scopeDeptKey: 'front',
      scopeStaffIds: [3],
      validFrom: '2026-11-30',
      validTo: '2027-11-30',
      note: ' 代排 ',
    };
    expect(grantBody(base)).toEqual({ body: { granteeStaffId: 2, permissions: ['view'], scopeType: 'staff', scopeStaffIds: [3], validFrom: '2026-11-30', validTo: '2027-11-30', note: '代排' } });
    expect(grantBody({ ...base, scopeType: 'group' })).toMatchObject({ body: { scopeGroupId: 9 } });
    expect('scopeStaffIds' in (grantBody({ ...base, scopeType: 'dept' }) as { body: object }).body).toBe(false);
    expect(grantBody({ ...base, granteeStaffId: null })).toEqual({ error: '请选择被授权的员工' });
    expect(grantBody({ ...base, permissions: [] })).toEqual({ error: '请至少勾选一项排班权限' });
    expect(grantBody({ ...base, scopeStaffIds: [] })).toEqual({ error: '请至少勾选一位范围内的员工' });
    expect(grantBody({ ...base, scopeType: 'dept', scopeDeptKey: null })).toEqual({ error: '请选择部门' });
    expect(grantBody({ ...base, validTo: '2026-11-01' })).toEqual({ error: '截止日期不能早于开始日期' });
  });
});
