// 供应商档案的筛法（ES33 并进来的按状态筛；店主 2026-12-13「列表只列在用的」，LS13，docs/CONVENTIONS.md 第 4 节，#549）：
// 默认只列在用的，「全部在用」的件数也只算在用的；停用的放进状态筛选「已停用」单独看。只改页面的筛法，接口照旧带回全部（下拉、历史单据照旧认得停用的名称）。
import type { Supplier } from '@shared/inventory';

export type SupplierFilter = 'all' | 'approved' | 'pending' | 'suspended' | 'inactive';

type Row = Pick<Supplier, 'active' | 'admission'>;

/** 状态筛选的几项：「全部在用」（默认，值仍是 all）只算在用的；准入的三项也只算在用的；停用的只在「已停用」里 */
export const SUPPLIER_FILTERS: { value: SupplierFilter; label: string; test: (s: Row) => boolean }[] = [
  { value: 'all', label: '全部在用', test: (s) => s.active },
  { value: 'approved', label: '已准入', test: (s) => s.active && s.admission === 'approved' },
  { value: 'pending', label: '待准入', test: (s) => s.active && s.admission === 'pending' },
  { value: 'suspended', label: '准入暂停', test: (s) => s.active && s.admission === 'suspended' },
  { value: 'inactive', label: '已停用', test: (s) => !s.active },
];

type Searchable = Row & Pick<Supplier, 'code' | 'name' | 'contact' | 'phone' | 'note'> & { profile: Pick<Supplier['profile'], 'categories' | 'mainGoods' | 'creditCode'> };

/** 列表上列哪几家：按状态筛，再按关键词（名称、编码、联系人、电话、备注、供货品类、主营、信用代码）筛 */
export function suppliersInView<T extends Searchable>(suppliers: readonly T[], status: SupplierFilter, keyword: string): T[] {
  const test = SUPPLIER_FILTERS.find((f) => f.value === status)!.test;
  const kw = keyword.trim().toLowerCase();
  return suppliers.filter(
    (s) => test(s) && (!kw || `${s.code} ${s.name} ${s.contact} ${s.phone} ${s.note} ${s.profile.categories} ${s.profile.mainGoods} ${s.profile.creditCode}`.toLowerCase().includes(kw)),
  );
}
