// 排班管理与排班授权（员工小程序 1.4.0，店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）：
// 照网页手机版 /oa/schedule/manage、/oa/schedule/grants（src/client/features/oa/MobileScheduleManagePage.tsx、ScheduleDialogs.tsx、
// ScheduleGrantsTab.tsx）做，接口与规则都在门店系统（谁能看、能排、能发布、能授权由 resolveScheduleAccess 当场核对）。
// 这里是不依赖界面的部分：一周的日子、草稿（改过的格子与原来的样子）、保存分批、格子怎么显示、改一格时能选哪些班次；
// 授权的范围文字、筛选、新建表单的默认值与核对。纯函数，tests/schedule-manage.test.ts 核对。

import type { OaShift, ScheduleCell, ScheduleGrant, ScheduleGrantPage, ScheduleGrantPerm, ScheduleScopeType, ScheduleWeek, ScheduleWeekMember } from '../../../src/shared/oa';
import { hhmm } from './format';

// ── 日子 ──

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

/** 日期往后（负数往前）几天 */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}

const weekdayOf = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
};

/** 那一周的星期一（一周从星期一起，与网页 mondayOf 一样） */
export function mondayOf(date: string): string {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

/** 星期一起的七天 */
export function weekDates(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** 「一」…「日」 */
export const weekdayText = (date: string) => WEEK[weekdayOf(date)]!;
/** 「周一 12-01」 */
export const dayHeading = (date: string) => `周${weekdayText(date)} ${date.slice(5)}`;

/** 班次的上下班：08:00–16:00，跨天写「次日」（与门店系统 shiftTimeText 一样，tests 核对） */
export const shiftTimeText = (s: Pick<OaShift, 'startMinute' | 'endMinute'>) => `${hhmm(s.startMinute)}–${s.endMinute <= s.startMinute ? '次日 ' : ''}${hhmm(s.endMinute)}`;

// ── 格子与草稿 ──

export interface CellState {
  shiftIds: number[];
  consecutive: boolean;
}
export const EMPTY_CELL: CellState = { shiftIds: [], consecutive: false };
/** 一天最多几个班次（与门店系统 SCHEDULE_MAX_SHIFTS_PER_DAY 一样） */
export const MAX_SHIFTS_PER_DAY = 4;
/** 一次保存最多几格（与门店系统 SCHEDULE_SAVE_MAX_CELLS 一样）；一个人的格子总在同一批里 */
export const SAVE_MAX_CELLS = 500;

export const cellKey = (staffId: number, date: string) => `${staffId}|${date}`;

/** 两格是不是一样（班次不看先后） */
export function sameCell(a: CellState, b: CellState): boolean {
  const x = [...a.shiftIds].sort((p, q) => p - q);
  const y = [...b.shiftIds].sort((p, q) => p - q);
  return a.consecutive === b.consecutive && x.length === y.length && x.every((v, i) => v === y[i]);
}

/** 手机上改过的格子：cell 现在的样子，expected 第一次改之前门店系统那边的样子（保存时带回去，别人先改过就拒绝） */
export type Draft = Record<string, { staffId: number; date: string; cell: CellState; expected: CellState }>;

/** 门店系统给的格子按「人|日」放好 */
export function cellMap(cells: readonly ScheduleCell[]): Record<string, ScheduleCell> {
  const out: Record<string, ScheduleCell> = {};
  for (const c of cells) out[cellKey(c.staffId, c.date)] = c;
  return out;
}

const stateOf = (c: ScheduleCell | undefined): CellState => (c ? { shiftIds: [...c.shiftIds], consecutive: c.consecutive } : { ...EMPTY_CELL, shiftIds: [] });

/** 改一格：第一次改时记下门店系统那边原来的样子；改回原样的就不算改过 */
export function editCell(draft: Draft, server: Record<string, ScheduleCell>, staffId: number, date: string, next: CellState): Draft {
  const k = cellKey(staffId, date);
  const expected = draft[k]?.expected ?? stateOf(server[k]);
  const cell: CellState = { shiftIds: [...next.shiftIds], consecutive: next.shiftIds.length ? next.consecutive : false };
  const out = { ...draft };
  if (sameCell(cell, expected)) delete out[k];
  else out[k] = { staffId, date, cell, expected };
  return out;
}

/** 一格现在显示什么：改过的照手机上的，没改的照门店系统的 */
export function shownCell(draft: Draft, server: Record<string, ScheduleCell>, staffId: number, date: string): CellState {
  const k = cellKey(staffId, date);
  return draft[k]?.cell ?? stateOf(server[k]);
}

export interface SaveCell {
  staffId: number;
  date: string;
  shiftIds: number[];
  consecutive: boolean;
  expected: CellState;
}

/** 要保存的格子按人分批（一批最多 SAVE_MAX_CELLS 格，一个人的格子不拆开），按人、按日子排好 */
export function saveBatches(draft: Draft, max = SAVE_MAX_CELLS): SaveCell[][] {
  const byStaff = new Map<number, SaveCell[]>();
  for (const v of Object.values(draft).sort((a, b) => a.staffId - b.staffId || a.date.localeCompare(b.date))) {
    const list = byStaff.get(v.staffId) ?? [];
    list.push({
      staffId: v.staffId,
      date: v.date,
      shiftIds: [...v.cell.shiftIds],
      consecutive: v.cell.consecutive,
      expected: { shiftIds: [...v.expected.shiftIds], consecutive: v.expected.consecutive },
    });
    byStaff.set(v.staffId, list);
  }
  const out: SaveCell[][] = [];
  let batch: SaveCell[] = [];
  for (const cells of byStaff.values()) {
    if (batch.length && batch.length + cells.length > max) {
      out.push(batch);
      batch = [];
    }
    batch = batch.concat(cells);
  }
  if (batch.length) out.push(batch);
  return out;
}

/** 这一格能不能改：这个人我能排、日子还没过、没在交东西 */
export const cellLocked = (member: Pick<ScheduleWeekMember, 'editable'>, date: string, today: string, busy: boolean) => !member.editable || date < today || busy;

export interface CellView {
  rest: boolean;
  chips: { id: number; name: string; time: string; inactive: boolean }[];
  consecutive: boolean;
  /** 未保存（手机上改了）/ 待发布（门店系统里有没发布的改动）/ 空 */
  tag: '' | '未保存' | '待发布';
}

/** 一格画成什么：休息，或几个班次（名字 + 上下班，停用的标出来）、连班、未保存 / 待发布 */
export function cellView(cell: CellState, shifts: readonly OaShift[], changed: boolean, unpublished: boolean): CellView {
  const byId = new Map(shifts.map((s) => [s.id, s]));
  const chips = cell.shiftIds.map((id) => {
    const s = byId.get(id);
    return { id, name: s?.name ?? `班次 ${id}`, time: s ? shiftTimeText(s) : '', inactive: !!s && !s.active };
  });
  return { rest: chips.length === 0, chips, consecutive: chips.length > 0 && cell.consecutive, tag: changed ? '未保存' : unpublished ? '待发布' : '' };
}

export interface ShiftOption {
  id: number;
  name: string;
  time: string;
  inactive: boolean;
  picked: boolean;
}

/** 改一格时能选的班次：启用的，加上这一格原来排着的停用班次（标「已停用」；门店系统不收停用的，要换掉才保存得了） */
export function shiftOptions(shifts: readonly OaShift[], picked: readonly number[]): ShiftOption[] {
  return shifts.filter((s) => s.active || picked.includes(s.id)).map((s) => ({ id: s.id, name: s.name, time: shiftTimeText(s), inactive: !s.active, picked: picked.includes(s.id) }));
}

/** 点一个班次：选上或去掉；已经选满 MAX_SHIFTS_PER_DAY 个时再点新的不加（返回 null，页面提示一句） */
export function togglePick(picked: readonly number[], id: number): number[] | null {
  if (picked.includes(id)) return picked.filter((x) => x !== id);
  if (picked.length >= MAX_SHIFTS_PER_DAY) return null;
  return [...picked, id];
}

/**
 * 发布的范围（主线 8.3.68，店主 2026-12-05「发布排班不按周，一次发布就更新排好的所有班次」）：今天到 publishTo（今天 + 排班可提前天数），
 * 不再按看着的这一周
 */
export function publishRange(w: Pick<ScheduleWeek, 'today' | 'publishTo'>): { from: string; to: string } {
  return { from: w.today, to: w.publishTo };
}

/** 底栏一行：未保存几格 / 待发布几格（含其他周）/ 排班都已发布 */
export function barStatus(dirty: number, w: Pick<ScheduleWeek, 'unpublishedCount' | 'unpublishedTotal'>): string {
  if (dirty) return `未保存 ${dirty} 格`;
  if (!w.unpublishedTotal) return '排班都已发布';
  return w.unpublishedCount && w.unpublishedCount !== w.unpublishedTotal
    ? `本周 ${w.unpublishedCount} 格、共 ${w.unpublishedTotal} 格待发布（含其他周）`
    : `待发布 ${w.unpublishedTotal} 格（含其他周）`;
}

/** 「发布排班」确认框的正文 */
export function publishConfirmText(w: Pick<ScheduleWeek, 'unpublishedTotal'>): string {
  return `发布今天起所有周的排班（共 ${w.unpublishedTotal} 格）。不用每周发一次。发布以后员工的「我的排班」和打卡按新的来，排班有变动的员工会收到通知。`;
}

// ── 排班授权 ──

export const PERM_LABELS: Record<ScheduleGrantPerm, string> = { view: '查看排班', edit: '编排排班', publish: '发布排班' };
export const SCOPE_LABELS: Record<ScheduleScopeType, string> = { group: '指定考勤组', dept: '指定部门', dept_tree: '部门及下级部门', staff: '指定员工', all_company: '全公司' };
export const STATUS_LABELS: Record<ScheduleGrant['status'], string> = { active: '生效中', pending: '未生效', expired: '已过期', transferred: '调岗失效', revoked: '已撤销' };
/** 授权的默认有效期（天）、备注最多几个字（与门店系统一样） */
export const GRANT_DEFAULT_DAYS = 365;
export const GRANT_NOTE_MAX = 200;
export const SCOPE_STAFF_MAX = 200;

/** 授权管到哪些人（与网页 scopeText 一样） */
export function scopeText(g: Pick<ScheduleGrant, 'scopeType' | 'scopeGroupName' | 'scopeGroupId' | 'scopeDeptName' | 'scopeDeptKey' | 'scopeStaffNames' | 'scopeCapDepts'>): string {
  let text: string;
  if (g.scopeType === 'all_company') text = '全公司';
  else if (g.scopeType === 'group') text = `考勤组：${g.scopeGroupName ?? g.scopeGroupId ?? ''}`;
  else if (g.scopeType === 'dept') text = `部门：${g.scopeDeptName ?? g.scopeDeptKey ?? ''}`;
  else if (g.scopeType === 'dept_tree') text = `部门及下级：${g.scopeDeptName ?? g.scopeDeptKey ?? ''}`;
  else {
    const names = g.scopeStaffNames;
    text = `指定员工：${names.slice(0, 4).join('、')}${names.length > 4 ? ` 等 ${names.length} 人` : ''}`;
  }
  return g.scopeCapDepts && g.scopeCapDepts.length ? `${text}（限部门范围内的人）` : text;
}

export type GrantFilter = 'all' | 'live' | 'ended';
export const GRANT_FILTERS: { key: GrantFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'live', label: '生效中、未生效' },
  { key: 'ended', label: '已失效、已撤销' },
];

export function filterGrants(grants: readonly ScheduleGrant[], f: GrantFilter): ScheduleGrant[] {
  if (f === 'all') return [...grants];
  const live = (g: ScheduleGrant) => g.status === 'active' || g.status === 'pending';
  return grants.filter((g) => (f === 'live' ? live(g) : !live(g)));
}

/** 能选的范围：全公司只给人事（部门经理选了门店系统也拒） */
export const scopeTypes = (isHr: boolean): ScheduleScopeType[] => ['group', 'dept', 'dept_tree', 'staff', ...(isHr ? (['all_company'] as const) : [])];

export interface GrantForm {
  granteeStaffId: number | null;
  permissions: ScheduleGrantPerm[];
  scopeType: ScheduleScopeType;
  scopeGroupId: number | null;
  scopeDeptKey: string | null;
  scopeStaffIds: number[];
  validFrom: string;
  validTo: string;
  note: string;
}

/** 新建授权的默认值（与网页一样）：第一位不是自己的人、查看 + 编排、有考勤组先按考勤组、有效期一年 */
export function grantFormDefaults(page: Pick<ScheduleGrantPage, 'today' | 'candidates' | 'groups' | 'departments'>, meId: number): GrantForm {
  const grantee = page.candidates.find((c) => c.staffId !== meId);
  return {
    granteeStaffId: grantee ? grantee.staffId : null,
    permissions: ['view', 'edit'],
    scopeType: page.groups.length ? 'group' : 'dept',
    scopeGroupId: page.groups[0]?.id ?? null,
    scopeDeptKey: page.departments[0]?.key ?? null,
    scopeStaffIds: [],
    validFrom: page.today,
    validTo: addDays(page.today, GRANT_DEFAULT_DAYS),
    note: '',
  };
}

/** 勾 / 去掉一项权限：能编排或发布就一定能查看（勾编排、发布时带上查看；那时查看去不掉） */
export function togglePerm(perms: readonly ScheduleGrantPerm[], p: ScheduleGrantPerm): ScheduleGrantPerm[] {
  const set = new Set(perms);
  if (set.has(p)) {
    if (p === 'view' && (set.has('edit') || set.has('publish'))) return [...perms];
    set.delete(p);
  } else {
    set.add(p);
    if (p !== 'view') set.add('view');
  }
  return (['view', 'edit', 'publish'] as const).filter((x) => set.has(x));
}

/** 新建授权：先在手机上核对（与网页一样的几句），通过了给要提交的内容（不含操作编号、门店） */
export function grantBody(f: GrantForm): { error: string } | { body: Record<string, unknown> } {
  if (!f.granteeStaffId) return { error: '请选择被授权的员工' };
  if (!f.permissions.length) return { error: '请至少勾选一项排班权限' };
  if (f.scopeType === 'group' && !f.scopeGroupId) return { error: '请选择考勤组' };
  if ((f.scopeType === 'dept' || f.scopeType === 'dept_tree') && !f.scopeDeptKey) return { error: '请选择部门' };
  if (f.scopeType === 'staff' && !f.scopeStaffIds.length) return { error: '请至少勾选一位范围内的员工' };
  if (f.scopeType === 'staff' && f.scopeStaffIds.length > SCOPE_STAFF_MAX) return { error: `一次最多指定 ${SCOPE_STAFF_MAX} 位员工` };
  if (f.validTo < f.validFrom) return { error: '截止日期不能早于开始日期' };
  const note = f.note.trim();
  if (note.length > GRANT_NOTE_MAX) return { error: `备注最多 ${GRANT_NOTE_MAX} 个字` };
  return {
    body: {
      granteeStaffId: f.granteeStaffId,
      permissions: f.permissions,
      scopeType: f.scopeType,
      ...(f.scopeType === 'group' ? { scopeGroupId: f.scopeGroupId } : {}),
      ...(f.scopeType === 'dept' || f.scopeType === 'dept_tree' ? { scopeDeptKey: f.scopeDeptKey } : {}),
      ...(f.scopeType === 'staff' ? { scopeStaffIds: f.scopeStaffIds } : {}),
      validFrom: f.validFrom,
      validTo: f.validTo,
      note,
    },
  };
}
