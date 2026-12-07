// 组织架构调整层级（店主 2026-12-07「需要支持在 WCP 模块进行手动分组更改，需要支持整组移动排布」，docs/OA.md 第 4 节）：
// 页面上的草稿怎么动（纯函数，秒级）。整组移动 = 只改那一个部门的上级，下面的跟着走；同级先后就是列表里的先后。
import { describe, expect, it } from 'vitest';
import { flattenOrgTree, moveOrgDept, type OrgLayoutItem } from '../src/shared/oa';

// 公司 ─ 总经办 ─ 人力
//      └ 汤泉生活 ─ 前厅、男宾
//      └ 乐园
const base: OrgLayoutItem[] = [
  { key: 'company', parentKey: null },
  { key: 'gmo', parentKey: 'company' },
  { key: 'hr', parentKey: 'gmo' },
  { key: 'life', parentKey: 'company' },
  { key: 'front', parentKey: 'life' },
  { key: 'male', parentKey: 'life' },
  { key: 'park', parentKey: 'company' },
];
const view = (items: OrgLayoutItem[] | string) => {
  if (typeof items === 'string') return items;
  return flattenOrgTree(items.map((i) => ({ ...i, name: i.key }))).map(({ dept, depth }) => `${'-'.repeat(depth)}${dept.key}`);
};
const ok = (r: OrgLayoutItem[] | string) => {
  if (typeof r === 'string') throw new Error(r);
  return r;
};

describe('调整层级的草稿', () => {
  it('移到别的部门下面：整组一起走，排在新上级的最后', () => {
    expect(view(moveOrgDept(base, 'gmo', { into: 'life' }))).toEqual(['company', '-life', '--front', '--male', '--gmo', '---hr', '-park']);
  });

  it('上移、下移：和同级换位置，下面的部门跟着；到头了给原因', () => {
    expect(view(moveOrgDept(base, 'park', 'up'))).toEqual(['company', '-gmo', '--hr', '-park', '-life', '--front', '--male']);
    expect(view(moveOrgDept(base, 'gmo', 'down'))).toEqual(['company', '-life', '--front', '--male', '-gmo', '--hr', '-park']);
    expect(moveOrgDept(base, 'gmo', 'up')).toBe('已经是这一层的第一个');
    expect(moveOrgDept(base, 'park', 'down')).toBe('已经是这一层的最后一个');
  });

  it('升一级排在原上级后面；降一级放进上面那个同级部门；公司不动、不能移到自己下面', () => {
    expect(view(moveOrgDept(base, 'front', 'outdent'))).toEqual(['company', '-gmo', '--hr', '-life', '--male', '-front', '-park']);
    expect(view(moveOrgDept(base, 'life', 'indent'))).toEqual(['company', '-gmo', '--hr', '--life', '---front', '---male', '-park']);
    expect(moveOrgDept(base, 'gmo', 'outdent')).toContain('公司在最上面');
    expect(moveOrgDept(base, 'gmo', 'indent')).toContain('上面没有同级部门');
    expect(moveOrgDept(base, 'company', 'down')).toContain('不能移动');
    expect(moveOrgDept(base, 'life', { into: 'male' })).toContain('自己下面');
  });

  it('几步连着做（拖过去再排序）不丢部门、不重复', () => {
    const r = ok(moveOrgDept(ok(moveOrgDept(ok(moveOrgDept(base, 'park', { into: 'gmo' })), 'park', 'up')), 'life', 'up'));
    expect(r.map((i) => i.key).sort()).toEqual(base.map((i) => i.key).sort());
    expect(view(r)).toEqual(['company', '-life', '--front', '--male', '-gmo', '--park', '--hr']);
  });
});
