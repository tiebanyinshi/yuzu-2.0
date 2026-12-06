// 个人资料页的几行（员工小程序 1.17.0，店主 2026-12-06 CH6，主线 #261 的 GET /api/oa/me/profile）。纯函数，tests/profile.test.ts 核对。

import type { MyProfile } from '../../../src/shared/oa-profile';
import type { ProfileRow } from './directory';

/** 部门路径不写最上面的公司（只有公司一级的照写） */
export function deptText(path: readonly string[]): string {
  return (path.length > 1 ? path.slice(1) : path).join(' / ');
}

/** 门店系统给的资料 → 页面上的几行；空的写「—」 */
export function profileViewRows(p: MyProfile): ProfileRow[] {
  const rows: ProfileRow[] = [
    { label: '姓名', value: p.name, note: '' },
    { label: '工号', value: p.empNo ?? '', note: '' },
    { label: '部门', value: deptText(p.departmentPath), note: '' },
    { label: '岗位', value: p.positionName, note: '' },
    { label: '职务', value: p.jobTitleName ?? '', note: '' },
    { label: '职级', value: p.grade ?? '', note: '' },
    { label: '手机号', value: p.phone ?? '', note: p.phone ? '仅自己与有权限的同事可见' : '' },
    { label: '入职日期', value: p.hireDate ?? '', note: '' },
    { label: '门店', value: p.stores.join('、'), note: '' },
  ];
  return rows.map((r) => ({ ...r, value: r.value || '—' }));
}
