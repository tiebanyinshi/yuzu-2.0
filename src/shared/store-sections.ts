// 门店主导航里三个按部门分的板块（店主 2026-12-15，docs/CRM_ROOM_FLOW.md 第 57 节）：
//   店主原话：「康美部的员工就不应该能看到这个休闲娱乐这个属于娱乐部的东西，店主这种肯定需要能看到各部门的」；
//   问到康美养生、餐饮要不要也按部门分，店主选「三个板块都按部门分」。
//   · 康美养生（含项目安排：只排康美养生的房间）：康美部、保健部（钟房）；
//   · 餐饮：餐饮部、出品部；
//   · 休闲娱乐：娱乐部；
//   · 店主、店总、总裁、总经办、技术支持部看全部。
// 只管侧栏看不看得到、登录后落到哪一页（页面与接口的准入照旧按权限：康美部在房间里点单要进点单页）。
// 店主 2026-12-16（docs/POSITIONS_V8118.md 第 6 节）：男宾部、女宾部不看房态（康美养生、项目安排、休闲娱乐），娱乐部不看康美养生、项目安排——
// 这几个连地址也不进（SECTION_PAGE_BLOCKED）；别的部门照 12-15（RF97）只管侧栏。
// 没有新岗位的老账号带「康美部」职责的按康美部（与房态的 FT-13 同一个认法），其余老账号、专用账号、自建部门照旧只看权限。

import { ALL_PERMISSION_POSITIONS, LINED_DEPARTMENTS, type LinedDepartment } from './positions';

export const DEPT_SECTIONS = ['kangmei', 'leisure', 'dining'] as const;
export type DeptSection = (typeof DEPT_SECTIONS)[number];

/** 每个板块归哪几个部门（店主 2026-12-30：水吧、果吧归娱乐部运营，娱乐部侧栏开放水吧果吧/餐饮工作台入口） */
export const SECTION_DEPARTMENTS: Record<DeptSection, readonly LinedDepartment[]> = {
  kangmei: ['kangmei', 'wellness'],
  leisure: ['ent'],
  dining: ['dining', 'kitchen', 'ent'],
};

export interface SectionStaff {
  role: string;
  position?: string | null;
  duties?: readonly string[] | null;
}

/** 岗位在哪个内置部门（康美部员工 → kangmei）；总裁、总经办、自建部门、没有岗位的为 null */
export function lineDepartmentOf(position: string | null | undefined): LinedDepartment | null {
  const dept = position?.split('.')[0];
  return dept && (LINED_DEPARTMENTS as readonly string[]).includes(dept) ? (dept as LinedDepartment) : null;
}

/** 看全部板块的账号：店主、店总（旧岗位）、总裁、总经办、技术支持部 */
export const seesAllSections = (s: SectionStaff): boolean =>
  s.role === 'owner' || s.role === 'store_manager' || s.position === 'gmo' || (ALL_PERMISSION_POSITIONS as readonly string[]).includes(s.position ?? '');

/** 仅按娱乐部岗位进入水吧/果吧工作台的账号（看全部的超级/跨部门账号仍显示完整餐饮视角） */
export const isEntBarStaff = (s?: SectionStaff | null): boolean => !!s && !seesAllSections(s) && lineDepartmentOf(s.position) === 'ent';

/**
 * 连页面地址也不进的板块（店主 2026-12-16「男宾部、女宾部……不能看房态」「娱乐部也不能看到康美养生和项目安排这些板块」）：
 * 门店外壳按它把这几个部门送回首页（storeNav 的 storePageDenied）。只管页面，接口照旧按权限
 */
export const SECTION_PAGE_BLOCKED: Partial<Record<LinedDepartment, readonly DeptSection[]>> = {
  male: ['kangmei', 'leisure'],
  female: ['kangmei', 'leisure'],
  ent: ['kangmei'],
};

/** 这个账号连这个板块的页面也不能打开（看全部的、老账号、专用账号、自建部门不受限） */
export function sectionPageBlocked(s: SectionStaff, section: DeptSection): boolean {
  if (seesAllSections(s)) return false;
  const dept = lineDepartmentOf(s.position);
  return !!dept && !!SECTION_PAGE_BLOCKED[dept]?.includes(section);
}

/**
 * 这个账号的侧栏有没有这个板块（还要有那一页的权限）：看全部的都有；岗位在内置部门的只有自己部门的；
 * 没有岗位、带「康美部」职责的老账号只有康美养生；别的（老账号、专用账号、自建部门）不按部门分
 */
export function sectionAllowed(s: SectionStaff, section: DeptSection): boolean {
  if (seesAllSections(s)) return true;
  const dept = lineDepartmentOf(s.position);
  if (dept) return SECTION_DEPARTMENTS[section].includes(dept);
  if (!s.position && s.duties?.includes('kangmei')) return section === 'kangmei';
  return true;
}
