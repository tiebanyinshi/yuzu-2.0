// 8.1.15 前台 1 细化（docs/DESKS_V8115.md 第 7 节，PENDING_DECISIONS「8.1.15 追加」YB2）——不要数据库的一档：
//   · 两个台的入口谁看得到：按「接待发牌、挂账、换牌」「结账收款」两项权限分；默认的岗位权限下前台的四个岗位两个台都看得到，
//     后台「岗位权限」去掉其中一项就只剩一个台。
// 结账预览分列（YB3、YB5–YB7）是旧版预结账框的，旧版 8.3.23 删了；接口与用例在收银台抢救时一起删掉（docs/CASHIER_RESCUE.md 第 3.4 节）。

import { describe, expect, it } from 'vitest';
import { deskEntries } from '../src/shared/frontdesk';
import { overridesFrom, permissionsOf, ROLES, type EditableRole, type Permission, type Role, type RoleOverrides } from '../src/shared/permissions';

describe('两个台的入口按权限显示（YB2）', () => {
  const READ: Permission = 'frontdesk.read';
  const OPERATE: Permission = 'frontdesk.operate';
  const CHECKOUT: Permission = 'frontdesk.checkout';

  it('有「接待发牌、挂账、换牌」的看得到发卡台，有「结账收款」的看得到收银台；只有查看的两个都看得到；连查看都没有的都看不到', () => {
    expect(deskEntries([READ, OPERATE, CHECKOUT])).toEqual({ issue: true, cashier: true });
    expect(deskEntries([READ, OPERATE])).toEqual({ issue: true, cashier: false });
    expect(deskEntries([READ, CHECKOUT])).toEqual({ issue: false, cashier: true });
    expect(deskEntries([READ])).toEqual({ issue: true, cashier: true });
    expect(deskEntries([])).toEqual({ issue: false, cashier: false });
    // 两个台的页面都要「查看在店手牌」才进得去，光有操作的权限、没有查看的不显示入口
    expect(deskEntries([OPERATE, CHECKOUT])).toEqual({ issue: false, cashier: false });
  });

  const entriesOf = (role: Role, overrides?: RoleOverrides) => deskEntries(permissionsOf({ position: null, role, duties: [] }, overrides));

  it('默认的岗位权限：店主、店总、值班经理、前台店员两个台都看得到，别的岗位都看不到', () => {
    const both = ROLES.filter((r) => entriesOf(r).issue && entriesOf(r).cashier);
    expect(both).toEqual(['owner', 'store_manager', 'duty_manager', 'clerk']);
    for (const role of ROLES.filter((r) => !both.includes(r))) expect(entriesOf(role), role).toEqual({ issue: false, cashier: false });
  });

  it('后台「岗位权限」去掉其中一项，就把这个岗位分到一个台；两项都去掉只留查看的，两个台都能进去看', () => {
    const base = permissionsOf({ position: null, role: 'clerk', duties: [] });
    const without = (...drop: Permission[]) => overridesFrom({ clerk: base.filter((p) => !drop.includes(p)) } satisfies Partial<Record<EditableRole, Permission[]>>);
    expect(entriesOf('clerk', without(CHECKOUT))).toEqual({ issue: true, cashier: false });
    expect(entriesOf('clerk', without(OPERATE))).toEqual({ issue: false, cashier: true });
    expect(entriesOf('clerk', without(OPERATE, CHECKOUT))).toEqual({ issue: true, cashier: true });
    expect(entriesOf('clerk', without(READ, OPERATE, CHECKOUT))).toEqual({ issue: false, cashier: false });
    // 只调了前台店员，别的岗位不受影响
    expect(entriesOf('duty_manager', without(CHECKOUT))).toEqual({ issue: true, cashier: true });
  });
});
