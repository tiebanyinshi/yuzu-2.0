// 选同事面板（建群、拉人进群，1.15.0 改版，店主 2026-12-06 确认的预览）：上面一排部门页签（全部 + 名单里出现的部门），
// 选「全部」时按部门分组、组名小字，选某个部门只列那个部门；搜姓名或部门。纯函数，tests/picker.test.ts 核对。

import type { ApprovalPerson } from '../../../src/shared/oa-approval';

/** 一次最多列几位（多的写「还有 x 位，搜一下名字」） */
export const PICKER_LIST_MAX = 80;
export const ALL_DEPTS = '全部';

export interface PickerRow {
  id: number;
  name: string;
  initial: string;
  /** 岗位 · 工号（通讯录里有的才写） */
  sub: string;
  on: boolean;
}

export interface PickerGroup {
  /** 组名（选「全部」时是部门名；选了部门时为空，不写组名） */
  title: string;
  rows: PickerRow[];
}

export interface PickerView {
  tabs: string[];
  groups: PickerGroup[];
  more: number;
}

const NO_DEPT = '其他';

export function pickerView(
  people: readonly ApprovalPerson[],
  opts: { query: string; dept: string; exclude: readonly number[]; chosen: readonly number[]; subs?: Readonly<Record<number, string>> },
): PickerView {
  const deptOf = (p: ApprovalPerson) => p.department || NO_DEPT;
  const pool = people.filter((p) => opts.exclude.indexOf(p.id) < 0);
  const tabs = [ALL_DEPTS];
  for (const p of pool) if (tabs.indexOf(deptOf(p)) < 0) tabs.push(deptOf(p));
  const dept = tabs.indexOf(opts.dept) >= 0 ? opts.dept : ALL_DEPTS;
  const k = opts.query.trim().toLowerCase();
  const hit = pool.filter((p) => (dept === ALL_DEPTS || deptOf(p) === dept) && (!k || p.name.toLowerCase().includes(k) || deptOf(p).toLowerCase().includes(k)));
  const shown = hit.slice(0, PICKER_LIST_MAX);
  const row = (p: ApprovalPerson): PickerRow => ({ id: p.id, name: p.name, initial: p.name.trim().charAt(0) || '·', sub: (opts.subs && opts.subs[p.id]) || '', on: opts.chosen.indexOf(p.id) >= 0 });
  let groups: PickerGroup[];
  if (dept !== ALL_DEPTS) groups = shown.length ? [{ title: '', rows: shown.map(row) }] : [];
  else {
    const order: string[] = [];
    for (const p of shown) if (order.indexOf(deptOf(p)) < 0) order.push(deptOf(p));
    groups = order.map((d) => ({ title: d, rows: shown.filter((p) => deptOf(p) === d).map(row) }));
  }
  return { tabs, groups, more: Math.max(0, hit.length - shown.length) };
}

/** 通讯录 → 每位同事的「岗位 · 工号」 */
export function pickerSubs(people: readonly { staffId: number; positionName: string; empNo?: string | null }[]): Record<number, string> {
  const out: Record<number, string> = {};
  for (const p of people) out[p.staffId] = [p.positionName, p.empNo || ''].filter(Boolean).join(' · ');
  return out;
}
