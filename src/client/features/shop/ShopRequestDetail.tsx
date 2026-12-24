// 采购商城：我的采购需求 / 需求池里的一张单（从 ShopPage.tsx 拆出来，地址 /erp/shop/mine/<单>、/erp/shop/pool/<单>）。
//   · 进度节点、单头、每行的进度；退回的在原单补资料，不采购、撤回的按原单再提（8.1.51、8.2.38）
//   · 每行的核库结果（ES38，店主 2026-12-12）：总仓现有、领用 / 平替 / 转采购；采购核库推荐了平替的（ES39），提单人、部门主管在行里直接答复（ShopStock.tsx）

import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { formatYuan } from '@shared/money';
import { formatQty } from '@shared/quantity';
import type { MallDisplayStatus, MallRequest } from '@shared/mall';
import { isTerminatedRequest } from '@shared/mall-fix';
import { PAYMENT_INTENT_LABELS, PRIORITY_LABELS } from '@shared/requests';
import type { ShopCart, ShopCartLine, ShopCatalog } from '@shared/shop';
import { api } from '../../lib/api';
import { cn, formatDateTime } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, Skeleton } from '../../components/ui';
import { ImageThumbs } from '../../components/Images';
import { PriorityDot } from '../requests/parts';
import { RequestStopsPanel } from '../requests/RequestStops';
import { MallFixSection } from './ShopFix';
import { CustomSpecView, lineDetailsText, ResubmitPanel, SourcingPanel } from './ShopPilot';
import { MallLineStock } from './ShopStock';
import { LineHoldText } from '../dept-request/holds';

const BASE = '/erp/shop';
type Cart = ShopCart;
type CartLine = ShopCartLine;

export const DISPLAY_TONE: Partial<Record<MallDisplayStatus, 'pine' | 'ember' | 'clay' | 'neutral' | 'lake'>> = {
  dept_pending: 'ember',
  stock_check: 'ember',
  stock_confirming: 'ember',
  reviewing: 'lake',
  returned: 'clay',
  rejected: 'clay',
  cancelled: 'neutral',
  received: 'pine',
  issued: 'pine',
};

export function RequestDetail({ id, cart, setCart, c }: { id: number; cart: Cart; setCart: (c: Cart) => void; c: ShopCatalog }) {
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  // 接单、记方案、确认方案、补资料以后：用服务端返回的整张单换掉缓存，列表一起刷新
  const replace = (next: MallRequest) => {
    qc.setQueryData(['shop', 'request', id], next);
    void qc.invalidateQueries({ queryKey: ['shop', 'requests'] });
  };
  const q = useQuery({ queryKey: ['shop', 'request', id], queryFn: () => api.get<MallRequest>(`/api/erp/shop/requests/${id}`) });
  if (q.isPending) {
    return (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 w-full" />
        ))}
      </div>
    );
  }
  if (q.error) return <LoadFailed title="需求单没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const r = q.data;
  const ended = ['returned', 'rejected', 'cancelled'].includes(r.displayStatus);
  // 8.2.38：终止了的申购到此为止，不能按原单再提
  const terminated = isTerminatedRequest(r);
  // 按原单再提：选品的行按 SKU 编码找回现在的报价加进清单（找不到、不能买的跳过并提示）；按物品下单的行（ES38）照物品加回去
  const reorder = () => {
    const lines: CartLine[] = [];
    const materialLines: { materialId: number; qtyMilli: number }[] = [];
    let skipped = 0;
    for (const l of r.lines) {
      const offer = l.skuCode ? c.items.flatMap((i) => i.offers).find((o) => o.skuCode === l.skuCode && !o.block) : undefined;
      if (offer) lines.push({ skuId: offer.skuId, priceVersion: offer.priceVersion, qtyMilli: Math.max(l.qtyMilli, offer.moqMilli) });
      else if (!l.skuCode && l.materialId !== null && c.items.some((i) => i.material.id === l.materialId)) materialLines.push({ materialId: l.materialId, qtyMilli: l.qtyMilli });
      else skipped += 1;
    }
    if (!lines.length && !materialLines.length) {
      toast({ tone: 'error', title: '这张单的商品现在都买不了（或是自主申请）：请重新选购或自主申请' });
      return;
    }
    const same = cart.storeId === c.storeId;
    setCart({
      storeId: c.storeId,
      lines: same ? [...cart.lines.filter((x) => !lines.some((y) => y.skuId === x.skuId)), ...lines] : lines,
      materialLines: same ? [...cart.materialLines.filter((x) => !materialLines.some((y) => y.materialId === x.materialId)), ...materialLines] : materialLines,
    });
    toast({ tone: 'success', title: `已按原单加进清单（${lines.length + materialLines.length} 行）`, body: skipped ? `${skipped} 行现在买不了，没加` : undefined });
    navigate(`${BASE}/cart`);
  };
  return (
    <div className="space-y-4" data-testid="shop-request-detail">
      <Link to={`${BASE}/mine`} className="inline-flex items-center gap-1 text-[13px] font-semibold text-ink-2 hover:text-ink">
        <ArrowLeft className="size-4" /> 返回我的采购需求
      </Link>

      {/* FR-08：退回 / 不采购 / 撤回原因置顶展示 */}
      {r.reason && ended && !r.can.resubmit && !r.can.reorder && (
        <Notice tone={r.displayStatus === 'returned' ? 'warning' : 'info'} title={`${r.displayLabel}：${r.reason}`} data-testid="shop-request-reason" />
      )}
      {/* 退回的（8.1.51）：在原单上补资料、重新提交；8.2.38 起不采购、撤回的也在这里「按原单再提」（原来的信息带出来改或补） */}
      {r.can.resubmit && <ResubmitPanel r={r} categories={c.categories.map((x) => x.name)} onDone={replace} />}
      {r.can.reorder && <ResubmitPanel reorder r={r} categories={c.categories.map((x) => x.name)} onDone={replace} onReordered={(next) => navigate(`${BASE}/mine/${next.id}`)} />}
      {/* 8.2.38：按原单再提的来龙去脉 */}
      {(r.reorderOf || r.reorderedTo.length > 0) && (
        <p className="text-[12.5px] text-ink-2" data-testid="shop-reorder-links">
          {r.reorderOf && (
            <>
              由原单{' '}
              <Link className="font-semibold text-lake hover:underline" to={`${BASE}/mine/${r.reorderOf.id}`}>
                {r.reorderOf.docNo}
              </Link>{' '}
              按原单再提。
            </>
          )}
          {r.reorderedTo.length > 0 && (
            <>
              已按这张再提：
              {r.reorderedTo.map((x, i) => (
                <span key={x.id}>
                  {i > 0 && '、'}
                  <Link className="font-semibold text-lake hover:underline" to={`${BASE}/mine/${x.id}`}>
                    {x.docNo}
                  </Link>
                </span>
              ))}
            </>
          )}
        </p>
      )}

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[17px] font-bold">{r.docNo}</span>
          <Badge tone={DISPLAY_TONE[r.displayStatus] ?? 'neutral'}>{r.displayLabel}</Badge>
          <PriorityDot priority={r.priority} />
          <span className="text-[12.5px] text-ink-2">{PRIORITY_LABELS[r.priority]}</span>
          <span className="ml-auto text-[12.5px] text-ink-3">进度更新于 {formatDateTime(r.progressUpdatedAt)}</span>
        </div>

        {/* FR-08：每节点真实时间与操作人（均来自服务端 timeline，不前端推算） */}
        <ol className="grid gap-2 sm:grid-cols-5" aria-label="进度" data-testid="shop-request-timeline">
          {r.timeline.map((step, i) => (
            <li
              key={step.key}
              data-testid={`shop-timeline-${step.key}`}
              className={cn('rounded-lg border px-2.5 py-2 text-[12.5px]', step.done ? 'border-pine/40 bg-pine-soft/40 text-ink' : 'border-line bg-paper-2/50 text-ink-3')}
            >
              <p className="font-bold">
                {i + 1}. {step.label}
              </p>
              <p className="mt-0.5 truncate text-ink-2">{step.actorName ?? (step.done ? '已完成' : '待处理')}</p>
              <p className="text-ink-3">{step.at ? formatDateTime(step.at) : '—'}</p>
            </li>
          ))}
        </ol>

        <dl className="grid gap-x-4 gap-y-1 text-[13px] sm:grid-cols-3">
          <Info k="部门" v={r.department.name} />
          <Info k="经办人" v={r.contactName || r.requester.name} />
          <Info k="门店" v={r.store?.name ?? '—'} />
          <Info k="费用主体" v={r.entity?.name ?? '—'} />
          <Info k="预算项目" v={r.budgetProject || '—'} />
          <Info k="期望到货" v={r.needBy ?? '—'} />
          <Info k="收货地点" v={r.deliveryAddress || '—'} />
          <Info k="拟定支付" v={r.paymentIntent ? PAYMENT_INTENT_LABELS[r.paymentIntent] : '—'} />
          <Info k="主管确认" v={r.deptConfirm.state === 'pending' ? `等 ${r.deptConfirm.headName ?? '主管'}` : r.deptConfirm.state === 'confirmed' ? '已确认' : '不用'} />
        </dl>
      </Card>
      {/* 采购核库提议了平替（ES38 / ES39）：提单人、部门主管在下面的行里直接答复 */}
      {r.displayStatus === 'stock_confirming' && (
        <Notice tone="warning" title="采购推荐了平替，等你们确认" data-testid="shop-stock-confirming">
          {r.can.answerSubstitute
            ? '仓库没有或不够的行，采购推荐了能平替的现有物品：在下面的行里选「就用平替」或「不用，照原来买」，都答复以后才进采购审核。'
            : '提单人或部门主管答复以后才进采购审核。'}
        </Notice>
      )}
      <Card className="divide-y divide-line">
        {r.lines.map((l) => (
          <div key={l.id} className="space-y-1 p-4 text-[13px]">
            <p className="flex flex-wrap justify-between gap-2">
              <span className="font-bold text-ink">{l.name}</span>
              <span>
                {formatQty(l.qtyMilli)} {l.unit}
                {l.refPriceCents !== null && ` · 预估 ${formatYuan(l.refPriceCents)} / ${l.unit}`}
              </span>
            </p>
            <p className="text-[12.5px] text-ink-3">
              {[
                // 按物品下单的行（ES38）：挂着物品、没有选报价
                !l.skuCode && l.materialId !== null && !l.customKind && '按物品下单（先核库，供应商由采购定）',
                l.supplier && `意向供应商：${l.supplier.name}`,
                l.skuCode && `${l.skuCode}（${l.priceVersion}）`,
                l.brandModel && `型号：${l.brandModel}`,
                lineDetailsText(l),
                l.reasonText && `理由：${l.reasonText}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <CustomSpecView l={l} />
            <LineHoldText line={l} approved={r.status === 'approved'} canRequeue />
            <MallLineStock r={r} l={l} />
            {l.imageIds.length > 0 && <ImageThumbs images={l.imageIds.map((i) => ({ id: i, url: `/api/erp/images/${i}` }))} className="mt-1.5" />}
            {l.link && (
              <a href={l.link} target="_blank" rel="noreferrer noopener" className="text-[12.5px] font-semibold text-lake hover:underline">
                打开参考链接 ↗
              </a>
            )}
            <p className="text-[12.5px] text-ink-2">
              进度：{MALL_LINE_LABELS[l.progress.state]}
              {l.progress.poNo && ` · 采购单 ${l.progress.poNo}（${l.progress.supplierName}）`}
              {l.progress.receivedMilli > 0 && ` · 合格入库 ${formatQty(l.progress.receivedMilli)}`}
              {l.progress.rejectedMilli > 0 && ` · 拒收 ${formatQty(l.progress.rejectedMilli)}`}
              {l.progress.redeliverMilli > 0 && `（其中待补 ${formatQty(l.progress.redeliverMilli)}）`}
              {l.progress.inventoryUnit && (l.progress.receivedMilli > 0 || l.progress.rejectedMilli > 0) && ` ${l.progress.inventoryUnit}`}
            </p>
          </div>
        ))}
      </Card>
      {/* 已通过以后不要了（docs/DEPT_ITEMS.md 第 4 节）；没有已通过的不显示 */}
      <RequestStopsPanel requestId={r.id} version={`${r.displayStatus}|${r.progressUpdatedAt}`} />
      {/* 接单与成交方案（8.1.51） */}
      <SourcingPanel r={r} onChange={replace} />
      {/* 8.2.6：终止申购、退回补资料记录、提交版本 */}
      <MallFixSection r={r} onChange={replace} />
      <div className="flex flex-wrap justify-end gap-2">
        {/* 别人的单（不能按原单再提）：照旧把选品加进自己的清单另提一张；终止了的不给（8.2.38） */}
        {ended && !terminated && !r.can.resubmit && !r.can.reorder && r.lines.some((l) => l.skuCode || l.materialId !== null) && (
          <Button variant="primary" onClick={reorder} data-testid="shop-reorder">
            按原单再提
          </Button>
        )}
        <Link to={`/erp/requests?request=${r.id}`}>
          <Button variant="ghost">在 ERP 里看这张需求单</Button>
        </Link>
      </div>
      {!ended && r.displayStatus !== 'received' && (
        <p className="text-right text-[12.5px] text-ink-3">待审核、退回的可以在这里「终止该申购」；已通过、还没到的点「终止采购」；被退回的在这里「在原单补资料」。</p>
      )}
    </div>
  );
}

const MALL_LINE_LABELS: Record<MallRequest['lines'][number]['progress']['state'], string> = {
  none: '未下单',
  sourcing: '询价中',
  ordered: '已下单',
  partial: '部分到货',
  received: '已到货',
  closed: '采购单已关闭',
  issued: '已从库存领用',
  stopped: '已终止',
};

function Info({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 text-ink-3">{k}</dt>
      <dd className="min-w-0 truncate text-ink">{v}</dd>
    </div>
  );
}
