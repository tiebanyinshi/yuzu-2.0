// 收货明细下面的一行「入库价格」（店主 2026-12-25「库管要管入库价格呀」，docs/DEPT_ASSETS.md 第 6 节）。
// 按采购单收：带出采购价，和送货单一样就不用动，不一样填实际价；没有采购单：照票据填。

import type { ReceiptPriceHint } from '@shared/receipt-price';
import { priceChangePercent } from '@shared/quantity';
import { formatAmount } from '@shared/money';
import { cn } from '../../lib/utils';
import { Money } from '../../components/Money';
import { MoneyInput, Segmented } from '../../components/ui';

export type PriceMode = 'same' | 'differs';

export function ReceiptPriceRow({
  purchaseUnit,
  poPriceCents,
  mode,
  price,
  priceCents,
  amountCents,
  hint,
  locked,
  onChange,
}: {
  purchaseUnit: string;
  /** 采购单价；undefined = 这一行没有采购单 */
  poPriceCents: number | null | undefined;
  mode: PriceMode;
  price: string;
  priceCents: number | null;
  amountCents: number | null;
  hint?: ReceiptPriceHint;
  locked: boolean;
  onChange: (p: { price?: string; priceMode?: PriceMode }) => void;
}) {
  const byPo = poPriceCents !== undefined;
  const base = byPo ? poPriceCents : (hint?.last?.priceCents ?? null);
  const change = priceCents !== null && base ? priceChangePercent(base, priceCents) : null;
  const input = (
    <span className="flex items-center gap-1.5">
      <MoneyInput
        value={price}
        disabled={locked}
        onChange={(e) => onChange({ price: e.target.value })}
        placeholder={!byPo && hint?.refPriceCents != null ? `参考 ${formatAmount(hint.refPriceCents)}` : undefined}
        aria-label={byPo ? `送货单上的价（元/${purchaseUnit}）` : `单价（元/${purchaseUnit}）`}
        className="h-10 w-36 text-right"
        data-testid="receipt-price"
      />
      <span className="whitespace-nowrap text-ink-3">元/{purchaseUnit}</span>
    </span>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] @lg:col-span-3 @5xl:col-span-full" data-testid="receipt-price-row">
      <span className="font-semibold text-ink-3">入库价格</span>
      {byPo ? (
        <>
          <span className="whitespace-nowrap">
            采购单 {poPriceCents === null ? '—' : <Money cents={poPriceCents} className="font-bold text-ink" />}/{purchaseUnit}
          </span>
          <span className={cn(locked && 'pointer-events-none opacity-60')}>
            <Segmented
              size="sm"
              ariaLabel="和送货单上的价一样吗"
              value={mode}
              onChange={(v: PriceMode) => onChange({ priceMode: v, ...(v === 'same' ? { price: '' } : {}) })}
              options={[
                { value: 'same', label: '送货单一样' },
                { value: 'differs', label: '不一样' },
              ]}
            />
          </span>
          {mode === 'differs' && input}
        </>
      ) : (
        input
      )}
      {change !== null && change !== 0 && (
        <span className={cn('font-semibold whitespace-nowrap', change > 0 ? 'text-clay' : 'text-pine')} data-testid="receipt-price-change">
          比{byPo ? '采购单' : '上次'}
          {change > 0 ? '贵' : '便宜'} {Math.abs(change)}%
        </span>
      )}
      {!byPo && hint?.last && (
        <span className="text-ink-3">
          上次 <Money cents={hint.last.priceCents} />（{hint.last.docDate.slice(5)} {hint.last.supplierName}）
        </span>
      )}
      {amountCents !== null && (
        <span className="ml-auto whitespace-nowrap text-ink-3">
          金额 <Money cents={amountCents} className="font-bold text-pine" />
        </span>
      )}
      {byPo && mode === 'differs' && <p className="basis-full text-ink-3">先按采购单的价记账，采购确认后再补差价。</p>}
    </div>
  );
}
