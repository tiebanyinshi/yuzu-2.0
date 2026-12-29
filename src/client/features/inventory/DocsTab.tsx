import { useEffect, useState } from 'react';
import { INV_DOC_META, INV_DOC_TYPES, INV_STATUS_LABELS, type InvDocStatus, type InvDocType, type Warehouse } from '@shared/inventory';
import { DOC_ROW_WIDE } from '../../lib/docRow';
import { errorMessage } from '../../lib/api';
import { cn, formatDateTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { Money } from '../../components/Money';
import { Badge, Button, Input, Notice, Select, Skeleton } from '../../components/ui';
import { DocSheet } from './DocSheet';
import { DocTypeChip, StatusChip } from './parts';
import { useInvDocs } from './queries';
import { ValueOptions } from './formParts';
import { SearchBox, useUrlPatch } from './listParts';

export function DocsTab({ warehouses }: { warehouses: Warehouse[] }) {
  const [params, update] = useUrlPatch();
  const [q, setQ] = useState(params.get('q') ?? '');
  const filter = {
    type: params.get('type') ?? undefined,
    status: params.get('status') ?? undefined,
    from: params.get('from') ?? undefined,
    to: params.get('to') ?? undefined,
    q: params.get('q') ?? undefined,
    // v0.7.11：按仓、急采、未签收的领料（工作台的待办链接带过来）
    warehouseId: params.get('warehouseId') ?? undefined,
    urgent: params.get('urgent') ?? undefined,
    unsigned: params.get('unsigned') ?? undefined,
  };
  const centralName = warehouses.find((w) => w.kind === 'central')?.name;
  const docs = useInvDocs(filter);
  const openId = Number(params.get('doc')) || null;

  const urlQ = params.get('q') ?? '';
  const filtered = !!q || Object.values(filter).some(Boolean);
  const clear = () => {
    setQ('');
    update({ type: null, status: null, from: null, to: null, warehouseId: null, urgent: null, unsigned: null, q: null });
  };
  useEffect(() => {
    if (q.trim() === urlQ) return;
    const t = setTimeout(() => update({ q: q.trim() || null }), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, urlQ, params]);

  return (
    <>
      <div className="scroll-thin flex max-h-[45%] shrink-0 flex-wrap items-center gap-2 overflow-y-auto border-b border-line px-5 py-3 md:px-7">
        <Select
          fullWidth={false}
          value={filter.type ?? ''}
          onChange={(e) => {
            const type = e.target.value || null;
            update({ type, ...(type && type !== 'receipt' ? { urgent: null } : {}), ...(type && type !== 'issue' ? { unsigned: null } : {}) });
          }}
          className="h-9 min-w-[128px] text-[13px]"
          aria-label="单据类型"
        >
          <option value="">全部类型</option>
          {INV_DOC_TYPES.map((t) => (
            <option key={t} value={t}>
              {INV_DOC_META[t].title}
            </option>
          ))}
        </Select>
        <Select fullWidth={false} value={filter.status ?? ''} onChange={(e) => update({ status: e.target.value || null })} className="h-9 min-w-[120px] text-[13px]" aria-label="状态">
          <option value="">全部状态</option>
          <ValueOptions values={Object.keys(INV_STATUS_LABELS) as InvDocStatus[]} labels={INV_STATUS_LABELS} />
        </Select>
        {warehouses.length > 1 && (
          <Select fullWidth={false} value={filter.warehouseId ?? ''} onChange={(e) => update({ warehouseId: e.target.value || null })} className="h-9 min-w-[128px] text-[13px]" aria-label="仓库">
            <option value="">全部仓库</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.kind === 'central' ? `总仓 · ${w.name}` : w.name}
              </option>
            ))}
          </Select>
        )}
        {(filter.urgent || filter.unsigned) && (
          <button
            type="button"
            onClick={() => update({ urgent: null, unsigned: null })}
            className="tap relative flex h-9 items-center gap-1 rounded-full bg-yuzu-soft px-3 text-[12.5px] font-bold text-yuzu-deep"
            aria-label={filter.urgent ? '移除急采筛选' : '移除未签收筛选'}
          >
            {filter.urgent === '1' ? '只看急采' : filter.urgent === '0' ? '不含急采' : '只看部门没签收的领料'} ×
          </button>
        )}
        <span className="flex max-w-full items-center gap-1.5 text-[13px] text-ink-3">
          <Input
            fullWidth={false}
            type="date"
            value={filter.from ?? ''}
            onChange={(e) => update({ from: e.target.value || null })}
            className="h-9 min-w-0 w-[150px] text-[13px]"
            aria-label="开始日期"
          />
          至
          <Input fullWidth={false} type="date" value={filter.to ?? ''} onChange={(e) => update({ to: e.target.value || null })} className="h-9 min-w-0 w-[150px] text-[13px]" aria-label="结束日期" />
        </span>
        <SearchBox value={q} onChange={setQ} placeholder="单号 / 供应商 / 部门 / 经办" label="搜索单据" />
        {filtered && (
          <Button size="sm" onClick={clear}>
            清空筛选
          </Button>
        )}
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-7">
        {docs.error ? (
          <Notice tone="error" title={errorMessage(docs.error)} />
        ) : docs.isPending ? (
          <div className="space-y-2">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : docs.data.length === 0 ? (
          <EmptyState
            art="calm"
            title={filter.type === 'receipt' && filter.status === 'draft' ? '没有符合条件的收货草稿' : '没有符合条件的单据'}
            className="rounded-lg border border-dashed border-line-strong"
          />
        ) : (
          <ul className="overflow-hidden rounded-lg border border-line bg-card shadow-card">
            {docs.data.map((d) => (
              <li key={d.id} className="border-b border-line/70 last:border-0">
                <button
                  type="button"
                  onClick={() => update({ doc: String(d.id) })}
                  className={cn(
                    'grid w-full items-center gap-x-4 gap-y-1 px-4 py-2.5 text-left transition-colors hover:bg-pine-tint/50 xl:grid-cols-[110px_170px_minmax(0,1fr)_120px_100px_100px]',
                    DOC_ROW_WIDE.grid,
                    openId === d.id && 'bg-pine-tint',
                  )}
                >
                  <span className="hidden xl:block">
                    <DocTypeChip type={d.docType as InvDocType} />
                  </span>
                  <span className="min-w-0">
                    <span className="num block truncate text-[13.5px] font-bold">{d.docNo}</span>
                    <span className="num block text-[12px] text-ink-3">
                      {d.docDate} · {d.createdByName}
                    </span>
                  </span>
                  <span className={DOC_ROW_WIDE.summary}>
                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                      <span className="xl:hidden">
                        <DocTypeChip type={d.docType as InvDocType} />
                      </span>
                      {d.partyName && <span className="truncate text-[13px] font-semibold">{d.partyName}</span>}
                      {d.direct && <Badge tone="lake">库管入库</Badge>}
                      {d.priceFix && <Badge tone="lake">入库差价</Badge>}
                      {d.noPo && d.docType === 'receipt' && !d.urgent && !d.direct && <Badge tone="ember">缺少采购依据</Badge>}
                      {d.urgent && <Badge tone="yuzu">急采</Badge>}
                      {d.needsBackfill && <Badge tone="clay">待补采购单</Badge>}
                      {d.deptSigned === false && <Badge tone="yuzu">待签收</Badge>}
                      {d.warehouseName && d.docType !== 'issue' && d.docType !== 'issue_return' && d.warehouseName !== centralName && <Badge tone="lake">{d.warehouseName}</Badge>}
                    </span>
                    <span className="block truncate text-[12.5px] text-ink-3">
                      {d.summary}
                      {d.lineCount > 3 && ` 等 ${d.lineCount} 项`}
                    </span>
                  </span>
                  <span className={DOC_ROW_WIDE.tail}>
                    <span className="hidden text-right md:block">
                      {d.amountCents === null ? (
                        <span />
                      ) : d.docType === 'receipt' || d.docType === 'supplier_return' ? (
                        <Money cents={d.docType === 'supplier_return' ? -d.amountCents : d.amountCents} className="text-[14px] font-bold" />
                      ) : (
                        <span className="text-[12.5px] text-ink-3">{d.lineCount} 项</span>
                      )}
                    </span>
                    <span className="xl:justify-self-end">
                      <StatusChip status={d.status} />
                    </span>
                    <span className="hidden text-right text-[12px] text-ink-3 xl:block">{formatDateTime(d.createdAt)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {docs.data && docs.data.length >= 200 && <p className="mt-3 text-center text-[12.5px] text-ink-3">只显示最近 200 张，可按日期或类型缩小范围。</p>}
      </div>

      <DocSheet id={openId} onClose={() => update({ doc: null })} />
    </>
  );
}
