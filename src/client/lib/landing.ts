// 登录后的首页落在哪（App.tsx 的 Home 与平板电子菜单的退出共用，8.1.15）。

import type { Permission } from '@shared/permissions';
import type { LinedDepartment } from '@shared/positions';
import { lineDepartmentOf } from '@shared/store-sections';

/**
 * 这个账号登录后的首页是不是平板电子菜单：「点餐平板」设备账号（8.0.10）只能打开点餐页。
 * 这样的账号没有主系统可回——在电子菜单里只有「退出登录」，没有「返回工作台」（否则跳到首页又被带回菜单）。
 * 判断与 Home 里的先后一致：能看会员的进会员工作台；只做设计的进工作台；然后才轮到电子菜单。
 */
export function homeIsEmenu(can: (p: Permission) => boolean): boolean {
  if (can('member.read')) return false;
  if (can('studio.edit') && !can('frontdesk.read')) return false;
  return can('emenu.view') && !can('frontdesk.read');
}

/** 「包房终端」设备账号（店主 2026-12-09）：只能打开包房终端（看会员、前台的账号照旧进各自的首页） */
export function homeIsRoomTerminal(can: (p: Permission) => boolean): boolean {
  return can('technician.roomTerminal') && !can('member.read') && !can('frontdesk.read') && !can('studio.edit');
}

/** 没有会员工作台的一线部门，自己的门店页（按先后取侧栏里有的第一个） */
const DEPT_HOME: Partial<Record<LinedDepartment, readonly string[]>> = {
  // 男宾、女宾部没有自己单独的板块：照「不归自己部门的落到侧栏第一个能用的」（docs/CRM_ROOM_FLOW.md 第 57 节），是发卡台（挂账、点单），和门户点进去的一样
  male: ['/crm/frontdesk', '/crm/pool'],
  female: ['/crm/frontdesk', '/crm/pool'],
  ent: ['/crm/leisure', '/crm/dining'],
  dining: ['/crm/dining'],
  kitchen: ['/crm/dining'],
};

/**
 * 直接打开 /crm 时先落自己部门的门店页，再轮到「只用 ERP 的人进 ERP」（试营业前排查，2026-12-31）：那一条看的是有没有 ERP 模块，
 * 8.1.18 起每个岗位都能提采购需求，娱乐、男女宾、餐饮、出品部的员工就都被当成只用 ERP 的人，落到「采购需求单」。
 * 前厅、康美、保健、大客户部有会员工作台，轮不到这里；后勤、财务、外联、自建部门、没有岗位的老账号没有自己的门店页，照旧。
 * shown 是这个账号侧栏里看得到的门店页（权限、功能开关都算过，visibleStoreNav）
 */
export function deptStoreHome(position: string | null | undefined, shown: readonly string[]): string | null {
  const dept = lineDepartmentOf(position);
  return (dept && DEPT_HOME[dept]?.find((to) => shown.includes(to))) || null;
}
