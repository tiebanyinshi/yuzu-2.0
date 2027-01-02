// 采购在途（店主 2026-12-09《ERP 供应链模块优化》需求 7，docs/ERP_SUPPLY_1209.md 第 10 节）：库管看近期下了哪些物品、多少、
// 预计哪天到、是给哪些部门买的，收货与分发有依据、可以提前安排库位。只读，数据取已确认、没到齐的采购单，不带价格。

import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { InTransitDays, InTransitLine, InTransitList } from '@shared/inbound';
import { formatQty } from '@shared/quantity';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { DataTable } from '../../components/DataTable';
import { Badge, Button, Segmented } from '../../components/ui';

const qty = (l: InTransitLine, milli: number) => `${formatQty(milli)} ${l.inventoryUnit}`;

export function InTransitTab() {
  const can = useCan();
  const receive = can('inventory.operate');
  const [days, setDays] = useState<InTransitDays>(30);
  const [history, setHistory] = useState<number[]>([]);
  const cursor = history.at(-1);
  const page = history.length + 1;
  const list = useQuery({
    queryKey: ['inv', 'in-transit', days, cursor],
    queryFn: () => api.get<InTransitList>(`/api/inventory/in-transit?days=${days}${cursor ? `&before=${cursor}` : ''}`),
  });
  const rows = list.data?.lines;
  const nextCursor = list.data?.nextCursor;
  const late = rows?.filter((l) => l.late).length ?? 0;
  return (
    <div className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 md:px-7" data-testid="in-transit-tab">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-[15px] font-bold">采购在途</h2>
        <span className="text-[12.5px] text-ink-3">只列未收齐的物品，数量按库存单位。</span>
        <Segmented<`${InTransitDays}`>
          size="sm"
          className="ml-auto"
          value={`${days}`}
          onChange={(v) => {
            setHistory([]);
            setDays(Number(v) as InTransitDays);
          }}
          ariaLabel="看多近下的采购单"
          options={[
            { value: '7', label: '近 7 天' },
            { value: '30', label: '近 30 天' },
            { value: '90', label: '近 90 天' },
            { value: '0', label: '全部在途' },
          ]}
        />
      </div>
      {(page > 1 || nextCursor) && (
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <Button size="sm" variant="secondary" disabled={page === 1} onClick={() => setHistory(history.slice(0, -1))}>
            上一页
          </Button>
          第 {page} 页
          <Button size="sm" variant="secondary" disabled={!nextCursor} onClick={() => nextCursor && setHistory([...history, nextCursor])}>
            下一页
          </Button>
        </div>
      )}
      {rows && rows.length > 0 && (
        <p className="text-[12.5px] text-ink-2" data-testid="in-transit-summary">
          {page > 1 || nextCursor ? '本页在途' : '在途'} <b className="num">{rows.length}</b> 行
          {late > 0 && (
            <>
              ，其中 <b className="num text-clay">{late}</b> 行过了预计到货日期
            </>
          )}
        </p>
      )}
      <DataTable
        onPage
        testId="in-transit-table"
        tableClassName="min-w-[960px]"
        rows={rows}
        failed={!!list.error}
        failedTitle={list.error ? errorMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        retrying={list.isFetching}
        rowKey={(l) => l.poLineId}
        rowTestId={(l) => `in-transit-${l.poLineId}`}
        rowClassName={(l) => (l.late ? 'bg-clay/5' : undefined)}
        empty={page > 1 ? '本页已无在途物品，请返回上一页' : days === 0 ? '没有在途的采购' : `近 ${days} 天下的采购单都到齐了`}
        emptyDescription="采购单确认以后、收货到齐以前算在途。"
        columns={[
          {
            key: 'expected',
            header: '预计到货',
            cellClassName: 'num whitespace-nowrap',
            cell: (l) => (
              <span className="inline-flex items-center gap-1.5">
                {l.expectedDate ?? <span className="text-ink-4">没填</span>}
                {l.late && <Badge tone="clay">已过期</Badge>}
              </span>
            ),
          },
          {
            key: 'material',
            header: '物料',
            cell: (l) => (
              <>
                <span className="num mr-1.5 text-[12px] text-ink-3">{l.materialCode}</span>
                <span className="font-semibold">{l.materialName}</span>
                {l.specification && <span className="ml-1.5 text-[12px] text-ink-3">{l.specification}</span>}
              </>
            ),
          },
          {
            key: 'remaining',
            header: '在途数量',
            numeric: true,
            cell: (l) => (
              <span data-testid={`in-transit-remaining-${l.poLineId}`}>
                <b>{qty(l, l.remainingMilli)}</b>
                {l.receivedMilli > 0 && (
                  <span className="ml-1 text-[12px] text-ink-3">
                    （订 {formatQty(l.orderedMilli)}，已到 {formatQty(l.receivedMilli)}）
                  </span>
                )}
              </span>
            ),
          },
          {
            key: 'departments',
            header: '关联部门',
            cell: (l) =>
              l.departments.length === 0 ? (
                <span className="text-ink-4">没关联需求单</span>
              ) : (
                <span className="flex flex-wrap gap-x-2 gap-y-0.5" data-testid={`in-transit-depts-${l.poLineId}`}>
                  {l.departments.map((d) => (
                    <span key={d.id} title={`需求单 ${d.requestNos.join('、')}`}>
                      <b>{d.name}</b>
                      <span className="num ml-1 text-[12px] text-ink-3">{d.requestNos.join('、')}</span>
                    </span>
                  ))}
                </span>
              ),
          },
          {
            key: 'po',
            header: '采购单',
            cell: (l) => (
              <>
                <span className="num font-semibold">{l.poNo}</span>
                <span className="ml-1.5 text-[12px] text-ink-3">
                  {l.supplierName} · {l.orderDate} 下单
                </span>
              </>
            ),
          },
          { key: 'location', header: '档案库位', cellClassName: 'text-ink-2', cell: (l) => l.location || <span className="text-ink-4">没填</span> },
          ...(receive
            ? [
                {
                  key: 'receive',
                  header: '收货',
                  cell: (l: InTransitLine) => (
                    <Link
                      to={`/inventory/new/receipt?po=${l.poId}`}
                      className="tap relative inline-flex h-9 items-center rounded-md border border-line-strong bg-card px-3 text-[13px] font-semibold text-ink-2 hover:border-pine hover:text-pine"
                      data-testid={`in-transit-receive-${l.poLineId}`}
                    >
                      去收货
                    </Link>
                  ),
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}
