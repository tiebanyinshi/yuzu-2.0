// 公共选物料、选供应商部件（店主 2026-12-27「支持分大小类去选中或手动输入搜索」）：
// 分类拆级、排先后、按大类小类筛、搜索的纯计算。秒级，不连数据库。
import { expect } from 'vitest';
import { test } from './steps';
import { exactPick, pickMajors, pickSections, toPickList, type PickableItem } from '../src/client/lib/pickGroups';
import { splitCategory, supplierGroups, toPickBrief, type PickGroup } from '../src/shared/pick-groups';

/** 门店分类表：客用品排在食品前面（照编码，不照拼音） */
const TABLE: PickGroup[] = [
  { major: '客用品', minor: '洗浴用品' },
  { major: '客用品', minor: '一次性用品' },
  { major: '食品', minor: '蔬菜' },
];
const goods: (PickableItem & { category: string })[] = [
  { id: 1, code: '03010001', name: '土豆', category: '食品/蔬菜' },
  { id: 2, code: '01010002', name: '沐浴露', specification: '500ml', category: '客用品/洗浴用品' },
  { id: 3, code: '01020003', name: '一次性拖鞋', brand: '云栖', category: '客用品/一次性用品' },
  { id: 4, code: 'M004', name: '旧货架', category: '' },
  { id: 5, code: '01010005', name: '洗发水', specification: '5L 大桶', category: '客用品/洗浴用品' },
  { id: 6, code: 'M006', name: '杂项', category: '客用品' },
  { id: 7, code: 'M007', name: '旧分类的东西', category: '杂物/其他' },
];
const brief = toPickBrief(
  TABLE,
  goods.map((g) => ({ id: g.id, groups: [splitCategory(g.category)], keys: g.id === 3 ? '6901234567892 OLD-3' : '' })),
);
/** 各页的名单只给编号、编码、名称，不带分类 */
const list = toPickList(
  goods.map(({ category: _, ...g }) => g),
  brief,
);
const ids = (q: string, at: Parameters<typeof pickSections>[2] = null) => pickSections(list, q, at).flatMap((s) => s.items.map((i) => i.id));

test('选物料：大类小类', async ({ step }) => {
  await step('分类拆成两级；拆不开的整段算大类', () => {
    expect(splitCategory('食品/蔬菜')).toEqual({ major: '食品', minor: '蔬菜' });
    expect(splitCategory(' 杂物 ')).toEqual({ major: '杂物', minor: '' });
    expect(splitCategory('食品/')).toEqual({ major: '食品/', minor: '' });
    expect(splitCategory('')).toEqual({ major: '', minor: '' });
  });
  await step('先后照分类表；没分小类的在这个大类最后，旧的文字分类跟在后面，没分类的在最后；只列名单里用到的', () => {
    expect(list.groups.map((g) => `${g.major}/${g.minor}`)).toEqual(['客用品/洗浴用品', '客用品/一次性用品', '客用品/', '食品/蔬菜', '杂物/其他', '/']);
    expect(toPickList([{ id: 1, name: '土豆' }], brief).groups).toEqual([{ major: '食品', minor: '蔬菜' }]);
  });
  await step('大类与各自的小类：大类的数量是小类加起来，没分类的不再往下分', () => {
    expect(pickMajors(list).map((m) => [m.major, m.count, m.minors.map((x) => `${x.minor}${x.count}`)])).toEqual([
      ['客用品', 4, ['洗浴用品2', '一次性用品1', '1']],
      ['食品', 1, ['蔬菜1']],
      ['杂物', 1, ['其他1']],
      ['', 1, []],
    ]);
  });
  await step('选了大类只出这个大类的，选了小类只出那一类的；在一类里搜也只搜这一类', () => {
    expect(ids('', { major: '客用品' })).toEqual([2, 5, 3, 6]);
    expect(ids('', { major: '客用品', minor: '一次性用品' })).toEqual([3]);
    expect(ids('', { major: '客用品', minor: '' })).toEqual([6]);
    expect(ids('', { major: '', minor: '' })).toEqual([4]);
    expect(ids('洗', { major: '客用品' })).toEqual([2, 5]);
    expect(ids('土豆', { major: '客用品' })).toEqual([]);
  });
  await step('统一的分类没取到，或者刚建的还不在里面：照名单自己带的分类分组', () => {
    expect(toPickList(goods).groups).toHaveLength(6);
    const fresh = toPickList([...goods.slice(0, 1), { id: 99, name: '新建的', category: '食品/水产' }], brief);
    expect(fresh.groups.map((g) => g.minor)).toEqual(['蔬菜', '水产']);
  });
});

test('选物料：搜索', async ({ step }) => {
  await step('编码、名称、规格、品牌、分类、条形码、旧编码都认；空格隔开的几段都要对得上', () => {
    expect(ids('01010002')).toEqual([2]);
    expect(ids('5l')).toEqual([5]);
    expect(ids('云栖')).toEqual([3]);
    expect(ids('蔬菜')).toEqual([1]);
    expect(ids('690123')).toEqual([3]);
    expect(ids('old-3')).toEqual([3]);
    expect(ids('洗浴 沐浴')).toEqual([2]);
    expect(ids('沐浴 拖鞋')).toEqual([]);
  });
  await step('拼音首字母；夹着数字的不当拼音', () => {
    expect(ids('tx')).toEqual([3]);
    expect(ids('myl')).toEqual([2]);
    expect(ids('tx9')).toEqual([]);
  });
  await step('编码、条形码、旧编码一字不差的，回车就是它；只对上一段、或不止一样的不算', () => {
    expect(exactPick(list, ' 6901234567892 ')?.id).toBe(3);
    expect(exactPick(list, 'old-3')?.id).toBe(3);
    expect(exactPick(list, 'm004')?.id).toBe(4);
    expect(exactPick(list, '0101')).toBeUndefined();
    expect(exactPick(list, '')).toBeUndefined();
    expect(exactPick(toPickList([goods[3]!, { ...goods[3]!, id: 40 }]), 'M004')).toBeUndefined();
  });
});

test('选供应商：供货品类对到大类小类', async ({ step }) => {
  await step('先认小类、再认大类，都不是的自己算一类', () => {
    expect(supplierGroups('蔬菜、客用品，办公用品', TABLE)).toEqual([
      { major: '食品', minor: '蔬菜' },
      { major: '客用品', minor: '' },
      { major: '办公用品', minor: '' },
    ]);
    expect(supplierGroups(' ', TABLE)).toEqual([]);
  });
  await step('供好几类的：每一类里都找得到，「全部」里只列一次，大类也只算一家', () => {
    const suppliers = toPickList(
      [
        { id: 1, name: '百货行' },
        { id: 2, name: '菜场' },
        { id: 3, name: '没写品类' },
      ],
      toPickBrief(TABLE, [
        { id: 1, groups: [TABLE[1]!, TABLE[0]!, TABLE[2]!, TABLE[0]!], keys: '' },
        { id: 2, groups: [TABLE[2]!], keys: '' },
        { id: 3, groups: [], keys: '' },
      ]),
    );
    const at = (a: Parameters<typeof pickSections>[2]) => pickSections(suppliers, '', a).flatMap((s) => s.items.map((i) => i.id));
    expect(at(null)).toEqual([1, 2, 3]);
    expect(at({ major: '客用品', minor: '一次性用品' })).toEqual([1]);
    expect(at({ major: '食品' })).toEqual([1, 2]);
    expect(pickMajors(suppliers).map((m) => [m.major, m.count])).toEqual([
      ['客用品', 1],
      ['食品', 2],
      ['', 1],
    ]);
  });
});
