// 经营总览的「按商品类目」（店主 2026-12-11，docs/PRODUCT_LIBRARY.md 第 12 节）：部门项目明细按商品库的一级类目重新分组，
// 每个项目带 SKU 编码。与「部门项目明细」同一份数（每一行原样归到一个一级，不拆），合计一分不差；对不上商品库的（服务费、房费等）单列一组。
// 一级类目默认收起，点开看下面的项目。

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Download } from 'lucide-react';
import { productRootTable, sharePercent, type ExecutiveReport, type ProductRootGroup } from '@shared/reports';
import { downloadUrl } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Money } from '../../components/Money';
import { Button, Card, SectionTitle } from '../../components/ui';
import { useReportScope } from '../../lib/reportScope';

/** 一行：一级类目那一行，或点开以后它下面的一个项目 */
type Row = { kind: 'group'; key: string; g: ProductRootGroup } | { kind: 'item'; key: string; i: ProductRootGroup['items'][number] };

const NUM = 'num whitespace-nowrap';

export function ProductRootsCard({ report }: { report: ExecutiveReport }) {
  const scope = useReportScope();
  const table = useMemo(() => productRootTable(report.items ?? [], report.productRoots ?? []), [report.items, report.productRoots]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const keyOf = (prefix: string | null) => prefix ?? '';
  const keys = table.groups.map((g) => keyOf(g.prefix));
  const allOpen = keys.length > 0 && keys.every((k) => open.has(k));
  const toggle = (k: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  const rows: Row[] = table.groups.flatMap((g): Row[] => {
    const k = keyOf(g.prefix);
    return [{ kind: 'group', key: `g:${k}`, g }, ...(open.has(k) ? g.items.map((i): Row => ({ kind: 'item', key: `i:${k}:${i.category}:${i.name}`, i })) : [])];
  });
  // 升级前的服务端不带 SKU 编码：这一块不显示
  if (!report.productRoots) return null;

  const columns: DataColumn<Row>[] = [
    {
      key: 'name',
      header: '商品类目 / 项目',
      cell: (r) => {
        if (r.kind === 'item')
          return (
            <span className="pl-[22px]">
              <span className="font-semibold text-ink">{r.i.name}</span>
              <span className="ml-2 text-[12px] text-ink-4">{r.i.category}</span>
            </span>
          );
        const k = keyOf(r.g.prefix);
        const shown = open.has(k);
        return (
          <button type="button" onClick={() => toggle(k)} aria-expanded={shown} className="flex w-full items-center gap-1.5 rounded text-left font-bold text-ink hover:text-pine">
            {shown ? <ChevronDown className="size-4 shrink-0 text-ink-3" aria-hidden /> : <ChevronRight className="size-4 shrink-0 text-ink-3" aria-hidden />}
            <span className="truncate">{r.g.name}</span>
            <span className="shrink-0 text-[12px] font-semibold text-ink-3">{r.g.items.length} 个项目</span>
          </button>
        );
      },
    },
    { key: 'sku', header: 'SKU 编码', cell: (r) => (r.kind === 'item' ? <span className="num text-[12.5px] text-ink-2">{(r.i.skuCodes ?? []).join('、') || '—'}</span> : null) },
    { key: 'qty', header: '销售数量', numeric: true, cell: (r) => <span className={r.kind === 'group' ? 'font-bold' : undefined}>{r.kind === 'group' ? r.g.quantity : r.i.quantity}</span> },
    {
      key: 'amount',
      header: '销售金额（应收）',
      numeric: true,
      cell: (r) => <Money cents={r.kind === 'group' ? r.g.amount : r.i.amount} className={r.kind === 'group' ? 'font-bold' : undefined} />,
      cellTestId: (r) => (r.kind === 'group' ? 'overview-skus-group-amount' : undefined),
    },
    { key: 'share', header: '占比', numeric: true, cell: (r) => <span className="text-ink-2">{sharePercent(r.kind === 'group' ? r.g.share : r.i.share)}</span> },
    { key: 'net', header: '净额', numeric: true, cell: (r) => <Money cents={r.kind === 'group' ? r.g.net : r.i.net} className={r.kind === 'group' ? 'font-bold' : undefined} /> },
  ];

  return (
    <Card className="p-5" data-testid="overview-skus">
      <SectionTitle
        aside={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={keys.length === 0} onClick={() => setOpen(allOpen ? new Set() : new Set(keys))} data-testid="overview-skus-toggle-all">
              {allOpen ? '全部收起' : '全部展开'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<Download className="size-4" />}
              disabled={keys.length === 0}
              onClick={() => downloadUrl(`/api/reports/executive/skus.csv?from=${report.from}&to=${report.to}${scope.q}`)}
              data-testid="overview-skus-export"
            >
              导出 CSV
            </Button>
          </div>
        }
      >
        按商品类目
      </SectionTitle>
      <DataTable
        variant="plain"
        className="mt-3"
        tableClassName="min-w-[640px]"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.key}
        rowClassName={(r) => (r.kind === 'group' ? 'bg-paper-2/60' : undefined)}
        rowTestId={(r) => (r.kind === 'group' ? 'overview-skus-group' : 'overview-skus-row')}
        empty="这段时间没有结账"
        caption="按商品类目"
        footer={
          <tr className="border-t-2 border-line font-bold text-ink" data-testid="overview-skus-total">
            <td className="py-2" colSpan={2}>
              合计（与部门项目明细一致）
            </td>
            <td className={`${NUM} text-right`}>{table.total.quantity}</td>
            <td className={`${NUM} text-right`}>
              <Money cents={table.total.amount} className="font-bold" />
            </td>
            <td />
            <td className={`${NUM} text-right`}>
              <Money cents={table.total.net} className="font-bold" />
            </td>
          </tr>
        }
      />
    </Card>
  );
}
