// 供应商档案只列在用的（店主 2026-12-13「列表只列在用的」，LS13，docs/CONVENTIONS.md 第 4 节；#549）：
// 默认「全部在用」不列停用的、件数不算停用的；停用的在「已停用」里单独看；准入的三项只算在用的；关键词在当前这一组里搜
import { expect } from 'vitest';
import { test } from './steps';
import { SUPPLIER_FILTERS, suppliersInView, type SupplierFilter } from '../src/client/features/inventory/supplierFilters';

const sup = (code: string, active: boolean, admission: 'approved' | 'pending' | 'suspended', name = `供应商${code}`) => ({
  code,
  name,
  active,
  admission,
  contact: '',
  phone: '',
  note: '',
  profile: { categories: '', mainGoods: '', creditCode: '' },
});

const rows = [sup('A', true, 'approved', '鲜果行'), sup('B', false, 'approved', '鲜果批发'), sup('C', true, 'pending'), sup('D', false, 'pending'), sup('E', true, 'suspended')];
const codes = (status: SupplierFilter, kw = '') => suppliersInView(rows, status, kw).map((s) => s.code);
const count = (status: SupplierFilter) => rows.filter(SUPPLIER_FILTERS.find((f) => f.value === status)!.test).length;

test('供应商档案的状态筛选', async ({ step }) => {
  await step('默认「全部在用」：停用的不列、件数不算；值还是 all（清除筛选回到它）', () => {
    expect(SUPPLIER_FILTERS[0]).toMatchObject({ value: 'all', label: '全部在用' });
    expect(codes('all')).toEqual(['A', 'C', 'E']);
    expect(count('all')).toBe(3);
  });
  await step('「已停用」只列停用的，不管准入到哪一步', () => {
    expect(codes('inactive')).toEqual(['B', 'D']);
    expect(count('inactive')).toBe(2);
  });
  await step('准入的三项只算在用的', () => {
    expect(codes('approved')).toEqual(['A']);
    expect(codes('pending')).toEqual(['C']);
    expect(codes('suspended')).toEqual(['E']);
  });
  await step('关键词在当前这一组里搜：默认搜不到停用的那家，切到「已停用」搜得到', () => {
    expect(codes('all', '鲜果')).toEqual(['A']);
    expect(codes('inactive', '鲜果')).toEqual(['B']);
    expect(codes('all', '  ')).toEqual(['A', 'C', 'E']);
  });
});
