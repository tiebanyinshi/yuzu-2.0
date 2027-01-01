// 员工小程序 1.15.0（店主 2026-12-06「搜索对应员工点击进去与员工详情页需要可以支持看到员工对应信息和给他发消息和打电话」
// 「我的模块只需要改个人资料的一个交互」；建群选人面板改版）：src/utils/directory.ts、src/utils/picker.ts 的纯函数。

import { describe, expect, it } from 'vitest';
import type { Directory } from '../../src/shared/oa-directory';
import type { ApprovalPerson } from '../../src/shared/oa-approval';
import type { StaffMpMe } from '../../src/shared/staffmp';
import { colleagueView, profileRows, searchColleagues } from '../src/utils/directory';
import { ALL_DEPTS, PICKER_LIST_MAX, pickerSubs, pickerView } from '../src/utils/picker';

const dept = (key: string, name: string, parentKey: string | null) => ({ key, name, parentKey, headId: null, group: null, canCreateGroup: false });
const person = (staffId: number, name: string, department: string | null, over: Record<string, unknown> = {}) => ({
  staffId,
  name,
  empNo: `E${staffId}`,
  department,
  position: null,
  positionName: '服务员',
  phone: '13800000000',
  phoneMasked: false,
  headOf: [],
  ...over,
});

const dir = {
  departments: [dept('company', '深圳市汤崎酒店管理有限公司', null), dept('tq', '汤崎·汤泉生活', 'company'), dept('front', '前厅部', 'tq'), dept('kitchen', '出品部', 'tq')],
  people: [
    person(1, '老板', 'company', { positionName: '总经理' }),
    person(2, '阿丽', 'front'),
    person(3, '大卫', 'front', { headOf: ['front'], positionName: '前厅经理', jobTitleName: '值班经理', hireDate: '2025-03-02', hireDateHidden: false }),
    person(4, '小厨', 'kitchen', { phone: '138****0000', phoneMasked: true, empNo: null, jobTitleName: '厨师', hireDate: '2025-01-01', hireDateHidden: true }),
    person(5, '无号', null, { phone: null }),
  ],
  phoneScope: 'managers',
  canSeePhones: true,
  canConfigure: false,
} as unknown as Directory;

describe('员工资料页', () => {
  it('部门写上级路径、不写公司；看得到手机号的能打电话，主管标出来', () => {
    expect(colleagueView(dir, 3)).toEqual({
      id: 3,
      name: '大卫',
      initial: '大',
      positionName: '前厅经理',
      jobTitleName: '值班经理',
      hireDate: '2025-03-02',
      dept: '汤崎·汤泉生活 / 前厅部',
      empNo: 'E3',
      phone: '13800000000',
      callable: true,
      head: true,
      avatarUrl: '',
    });
  });
  it('打码的手机号不能打；没工号、没手机、没部门的写空', () => {
    expect(colleagueView(dir, 3, 'cached')?.hireDate).toBe('');
    expect(colleagueView(dir, 4)).toMatchObject({ phone: '138****0000', callable: false, empNo: '', head: false, jobTitleName: '厨师', hireDate: '' });
    expect(colleagueView(dir, 5)).toMatchObject({ phone: '', callable: false, dept: '', jobTitleName: '', hireDate: '' });
  });
  it('换过头像的带上门店系统的头像地址（1.17.0）', () => {
    const d = { ...dir, people: dir.people.map((p) => (p.staffId === 2 ? { ...p, avatarUrl: '/api/staffmp/oa/attachments/9/thumb' } : p)) } as Directory;
    expect(colleagueView(d, 2)?.avatarUrl).toBe('/api/staffmp/oa/attachments/9/thumb');
    expect(searchColleagues(d, '阿丽', 1)[0]?.avatarUrl).toBe('/api/staffmp/oa/attachments/9/thumb');
  });
  it('公司本级的人部门写公司；不在通讯录里的（离职、调走）返回 null', () => {
    expect(colleagueView(dir, 1)?.dept).toBe('深圳市汤崎酒店管理有限公司');
    expect(colleagueView(dir, 99)).toBeNull();
  });
});

describe('消息页搜同事', () => {
  it('搜名字、工号、部门名，自己不列；空搜索不出人', () => {
    expect(searchColleagues(dir, '前厅', 2).map((p) => p.name)).toEqual(['大卫']);
    expect(searchColleagues(dir, 'E2', 1)).toEqual([{ id: 2, name: '阿丽', initial: '阿', sub: '前厅部 · 服务员', avatarUrl: '' }]);
    expect(searchColleagues(dir, '出品', 1).map((p) => p.sub)).toEqual(['出品部 · 服务员']);
    expect(searchColleagues(dir, '  ', 1)).toEqual([]);
  });
  it('最多列 limit 位', () => {
    expect(searchColleagues(dir, 'E', 0, 2)).toHaveLength(2);
  });
});

describe('个人资料页', () => {
  const me = { staff: { id: 3, displayName: '大卫', empNo: 'E3', department: '前厅部', positionTitle: '前厅经理' }, store: { name: '汤崎' } } as unknown as StaffMpMe;
  it('通讯录里有自己：部门写路径、手机号带说明', () => {
    expect(profileRows(me, dir)).toEqual([
      { label: '姓名', value: '大卫', note: '' },
      { label: '工号', value: 'E3', note: '' },
      { label: '部门', value: '汤崎·汤泉生活 / 前厅部', note: '' },
      { label: '岗位', value: '前厅经理', note: '' },
      { label: '手机号', value: '13800000000', note: '仅自己与有权限的同事可见' },
      { label: '门店', value: '汤崎', note: '' },
    ]);
  });
  it('还没取到通讯录：部门用「我是谁」的，手机号写 —', () => {
    const rows = profileRows(me, null);
    expect(rows[2]!.value).toBe('前厅部');
    expect(rows[4]).toEqual({ label: '手机号', value: '—', note: '' });
  });
});

describe('选同事面板', () => {
  const people: ApprovalPerson[] = [
    { id: 1, name: '老板', department: '总经办' },
    { id: 2, name: '阿丽', department: '前厅部' },
    { id: 3, name: '大卫', department: '前厅部' },
    { id: 4, name: '小厨', department: '出品部' },
    { id: 5, name: '临时', department: '' },
  ] as ApprovalPerson[];
  const base = { query: '', dept: ALL_DEPTS, exclude: [] as number[], chosen: [] as number[] };

  it('「全部」：页签按名单里出现的部门，列表按部门分组，没部门的叫「其他」', () => {
    const v = pickerView(people, base);
    expect(v.tabs).toEqual(['全部', '总经办', '前厅部', '出品部', '其他']);
    expect(v.groups.map((g) => [g.title, g.rows.map((r) => r.name)])).toEqual([
      ['总经办', ['老板']],
      ['前厅部', ['阿丽', '大卫']],
      ['出品部', ['小厨']],
      ['其他', ['临时']],
    ]);
  });
  it('选了部门只列那个部门、不写组名；排除的人不列、也不出页签；选上的打勾', () => {
    const v = pickerView(people, { ...base, dept: '前厅部', exclude: [1], chosen: [3] });
    expect(v.tabs).toEqual(['全部', '前厅部', '出品部', '其他']);
    expect(v.groups).toEqual([
      {
        title: '',
        rows: [
          { id: 2, name: '阿丽', initial: '阿', sub: '', on: false },
          { id: 3, name: '大卫', initial: '大', sub: '', on: true },
        ],
      },
    ]);
  });
  it('选的部门已不在页签里（人都排除了）回到「全部」；搜名字或部门', () => {
    expect(pickerView(people, { ...base, dept: '总经办', exclude: [1] }).groups.map((g) => g.title)).toEqual(['前厅部', '出品部', '其他']);
    expect(pickerView(people, { ...base, query: '出品' }).groups).toHaveLength(1);
    expect(pickerView(people, { ...base, query: '阿' }).groups[0]!.rows.map((r) => r.id)).toEqual([2]);
    expect(pickerView(people, { ...base, query: '没有这人' }).groups).toEqual([]);
  });
  it('岗位 · 工号从通讯录来；多的写还有几位', () => {
    const subs = pickerSubs(dir.people);
    expect(subs[3]).toBe('前厅经理 · E3');
    expect(subs[4]).toBe('服务员');
    expect(pickerView(people, { ...base, subs }).groups[1]!.rows[1]!.sub).toBe('前厅经理 · E3');
    const many = Array.from({ length: PICKER_LIST_MAX + 5 }, (_, i) => ({ id: i + 1, name: `同事${i}`, department: '前厅部' })) as ApprovalPerson[];
    const v = pickerView(many, base);
    expect(v.groups[0]!.rows).toHaveLength(PICKER_LIST_MAX);
    expect(v.more).toBe(5);
  });
});
