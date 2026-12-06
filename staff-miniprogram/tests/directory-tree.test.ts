// 通讯录按层级（员工小程序 1.14.0，店主 2026-12-06「小程序通讯录这里应该按层级去显示」；src/utils/directory.ts）：
//   · 最上面只有公司时直接进公司那一层：下面是四个板块，各带人数（含下级各部门）；
//   · 点进汤崎·汤泉生活：下级是各部门，本级人员单列；点进部门：只列成员、主管在前；路径从公司起；
//   · 搜索不分层，组名写上级路径（不写公司）；上级不存在、有环的不出错。

import { describe, expect, it } from 'vitest';
import type { Directory } from '../../src/shared/oa-directory';
import { deptPath, directoryGroups, directoryLevel } from '../src/utils/directory';

const dept = (key: string, name: string, parentKey: string | null) => ({ key, name, parentKey, headId: null, group: null, canCreateGroup: false });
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
    dept('company', '深圳市汤崎酒店管理有限公司', null),
    dept('tq', '汤崎·汤泉生活', 'company'),
    dept('xs', '新生乐园', 'company'),
    dept('cl', '池里商业', 'company'),
    dept('pj', 'PAJAMA酒吧', 'company'),
    dept('front', '前厅部', 'tq'),
    dept('kitchen', '出品部', 'tq'),
    dept('xs-ops', '运营部', 'xs'),
  ],
  people: [
    person(1, '老板', 'company'),
    person(2, '阿丽', 'front'),
    person(3, '大卫', 'front', { headOf: ['front'] }),
    person(4, '小厨', 'kitchen'),
    person(5, '汤总', 'tq'),
    person(6, '小新', 'xs-ops'),
    person(7, '酒保', 'pj'),
    person(8, '临时', null),
  ],
  phoneScope: 'managers',
  canSeePhones: true,
  canConfigure: false,
} as unknown as Directory;

describe('通讯录按层级', () => {
  it('最上面：直接进公司，四个板块带人数；公司本级与没有部门的人列在下面', () => {
    const v = directoryLevel(dir, null);
    expect(v.title).toBe('深圳市汤崎酒店管理有限公司');
    expect(v.subs).toEqual([
      { key: 'tq', name: '汤崎·汤泉生活', count: 4, hasChildren: true },
      { key: 'xs', name: '新生乐园', count: 1, hasChildren: true },
      { key: 'cl', name: '池里商业', count: 0, hasChildren: false },
      { key: 'pj', name: 'PAJAMA酒吧', count: 1, hasChildren: false },
    ]);
    expect(v.people.map((p) => p.name)).toEqual(['老板', '临时']);
    expect(v.crumbs).toEqual([{ key: 'company', name: '深圳市汤崎酒店管理有限公司' }]);
  });

  it('汤崎·汤泉生活：下级各部门、本级人员；部门里主管在前', () => {
    const v = directoryLevel(dir, 'tq');
    expect(v.subs.map((s) => [s.name, s.count])).toEqual([
      ['前厅部', 2],
      ['出品部', 1],
    ]);
    expect(v.people.map((p) => p.name)).toEqual(['汤总']);
    expect(v.crumbs.map((c) => c.name)).toEqual(['深圳市汤崎酒店管理有限公司', '汤崎·汤泉生活']);
    const f = directoryLevel(dir, 'front');
    expect(f.subs).toEqual([]);
    expect(f.people.map((p) => p.name)).toEqual(['大卫', '阿丽']);
    expect(f.people[0]!.head).toBe(true);
    expect(deptPath(dir, 'front').map((c) => c.name)).toEqual(['深圳市汤崎酒店管理有限公司', '汤崎·汤泉生活', '前厅部']);
  });

  it('搜索不分层：组名写上级路径（不写公司）', () => {
    const g = directoryGroups(dir, '阿', true);
    expect(g.map((x) => x.name)).toEqual(['汤崎·汤泉生活 / 前厅部']);
    expect(directoryGroups(dir, '老板', true).map((x) => x.name)).toEqual(['深圳市汤崎酒店管理有限公司']);
  });

  it('上级不存在的当最上面；有环的切断，不死循环', () => {
    const bad = {
      ...dir,
      departments: [dept('a', '甲', 'b'), dept('b', '乙', 'a'), dept('c', '丙', 'gone')],
      people: [person(1, '某', 'a')],
    } as unknown as Directory;
    const top = directoryLevel(bad, null);
    expect(top.subs.map((s) => s.key).sort()).toEqual(['a', 'c']);
    expect(deptPath(bad, 'b').map((c) => c.key)).toEqual(['a', 'b']);
  });
});
