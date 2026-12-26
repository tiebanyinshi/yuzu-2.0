// 没货要买的（店主 2026-12-25「仓库下单即可」，docs/DEPT_ASSETS.md 第 7.2 节）：库存「物料发配记录」上面，按供应商列好，
// 库管点一下就下一张采购单；到了询价门槛、没有供应商或价格的写明交给采购。走「结果待确认」（keeper_order）。

import { useQuery } from '@tanstack/react-query';
import { ShoppingCart } from 'lucide-react';
import type { ToBuy, ToBuyGroup } from '@shared/dept-request';
import { formatQty } from '@shared/quantity';
import { api } from '../../lib/api';
import { useErpRecorded } from '../../lib/erpPending';
import { LoadFailed } from '../../components/LoadFailed';
import { Badge, Button, Card, Notice } from '../../components/ui';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';

const ORDER_URL = '/api/inventory/to-buy/order';

export function ToBuyPanel() {
  const q = useQuery({ queryKey: ['inv', 'to-buy'], queryFn: () => api.get<ToBuy>('/api/inventory/to-buy') });
  if (q.error) return <LoadFailed title="要买的东西没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!q.data || (!q.data.groups.length && !q.data.forPurchaser.length)) return null;
  const { groups, forPurchaser } = q.data;
  return (
    <Card className="space-y-3 p-4" data-testid="to-buy">
      <div>
        <h2 className="text-[15px] font-bold">没货，要买的</h2>
        <p className="text-[12.5px] text-ink-3">按供应商列好了，点「下单」就开一张采购单，数量按整箱凑。</p>
      </div>
      {groups.length > 0 && (
        <ul className="divide-y divide-line">
          {groups.map((g) => (
            <GroupRow key={g.supplier.id} g={g} />
          ))}
        </ul>
      )}
      {forPurchaser.length > 0 && (
        <p className="text-[12.5px] text-ink-3" data-testid="to-buy-purchaser">
          另外 {forPurchaser.reduce((s, f) => s + f.count, 0)} 样由采购来买：{forPurchaser.map((f) => `${f.count} 样${f.why}`).join('，')}。
        </p>
      )}
    </Card>
  );
}

function GroupRow({ g }: { g: ToBuyGroup }) {
  const { submit, busy, error } = useDeptSubmit('keeper_order');
  // 上一次下单还没确认结果的先不让再下
  const unsettled = useErpRecorded(['keeper_order']).some((op) => (op.body as { supplierId?: number }).supplierId === g.supplier.id);
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0" data-testid={`to-buy-${g.supplier.id}`}>
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <p className="flex flex-wrap items-center gap-2 text-[14px] font-bold">
          {g.supplier.name}
          {g.overQuote && <Badge tone="yuzu">要先询价，交给采购</Badge>}
        </p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
          {g.lines.map((l) => (
            <li key={l.lineId}>
              {l.name}{' '}
              <span className="num font-semibold">
                {formatQty(l.qtyMilli)} {l.unit}
              </span>
              <span className="text-ink-3">（{l.departmentName}）</span>
            </li>
          ))}
        </ul>
        {unsettled && <p className="text-[12.5px] text-clay">上一次下单还没确认结果：先在页面顶部查回、重新提交或确认作废。</p>}
        {error && <Notice tone="error" title={error} />}
      </div>
      {!g.overQuote && (
        <Button
          variant="primary"
          icon={<ShoppingCart className="size-4" />}
          loading={busy}
          disabled={unsettled}
          onClick={() =>
            void submit({ url: ORDER_URL, body: { supplierId: g.supplier.id, lineIds: g.lines.map((l) => l.lineId) }, summary: `向${g.supplier.name}买 ${g.lines.length} 样`, done: '采购单开好了' })
          }
          data-testid={`to-buy-send-${g.supplier.id}`}
        >
          下单
        </Button>
      )}
    </li>
  );
}
