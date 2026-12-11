// 编码规则：给同事看的说明——SKU 编码怎么编、类目怎么分、新商品怎么建档。文字与导出的第一张表是同一份（@shared/product-library）。

import { PRODUCT_RULES, productRoot, SKU_RESERVED_PREFIXES, type ProductLibrary } from '@shared/product-library';
import { Card, SectionTitle, Skeleton } from '../../components/ui';
import { countByCategory } from './lib';

export function RulesPane({ library }: { library: ProductLibrary | undefined }) {
  if (!library) return <Skeleton className="h-72" />;
  const counts = countByCategory(library.categories, library.products);
  const roots = library.categories.filter((c) => c.level === 1);
  return (
    <div className="space-y-4" data-testid="rules-pane">
      <Card className="p-5">
        <SectionTitle>一级类目与编码前缀</SectionTitle>
        <ul className="mt-3 grid gap-x-6 gap-y-3 md:grid-cols-2">
          {roots.map((c) => (
            <li key={c.id} className="flex items-start gap-3">
              <span className="num mt-px shrink-0 rounded-md bg-pine-soft px-2 py-0.5 text-[14px] font-bold text-pine">{c.code}</span>
              <div className="min-w-0">
                <p className="text-[14px] font-bold text-ink">
                  {c.name}
                  <span className="num ml-2 text-[12px] font-normal text-ink-3">
                    {c.code}0001 起 · 现有 {counts.get(c.id) ?? 0} 样
                  </span>
                </p>
                <p className="text-[12.5px] leading-relaxed text-ink-3">{c.note || productRoot(c.code)?.scope}</p>
              </div>
            </li>
          ))}
        </ul>
      </Card>
      {PRODUCT_RULES.map((g) => (
        <Card key={g.title} className="p-5">
          <SectionTitle>{g.title}</SectionTitle>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[13px] leading-relaxed text-ink-2">
            {g.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        </Card>
      ))}
      <Card className="p-5">
        <SectionTitle>不能当前缀的字母</SectionTitle>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-2">这些两位字母是系统里各种单号的开头（入库 RK、采购 CG、需求 XQ……），或留给 ERP 的物料与供应商；新加一级类目时请避开：</p>
        <p className="num mt-1.5 text-[12.5px] leading-relaxed [overflow-wrap:anywhere] text-ink-3">{SKU_RESERVED_PREFIXES.join(' ')}</p>
      </Card>
    </div>
  );
}
