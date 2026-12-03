// 下单新版（OrderDeskPage）右下「就地选做法」的面板：一组一步（规格、做法组、不分组的做法、套餐里能换的一样、加料）。
// 只画；选哪一组、选哪一项、下一步 / 加入都由页面给（数字键、← →、Enter 也在页面）。
import type { PriceTier } from '@shared/catalog';
import type { MenuDish } from '@shared/dining';
import { comboChoice, methodsExtra } from '@shared/dishes';
import { formatYuan } from '@shared/money';
import { cn } from '../../lib/utils';
import { Button, Kbd } from '../../components/ui';
import { methodOptionsOf, tierPriceOf } from '../dining/DishOptionsDialog';

export type Step = {
  kind: 'tier' | 'group' | 'loose' | 'swap' | 'addon';
  name: string;
  required: boolean;
  multi: boolean;
  from?: number;
  opts: { label: string; sub?: string; value: string; off?: string }[];
};
export type Picking = { dish: MenuDish; qty: number; steps: Step[]; at: number; chosen: string[][] };

export function PickPanel({ picking, onAt, onPick, onNext }: { picking: Picking; onAt: (k: number) => void; onPick: (i: number) => void; onNext: () => void }) {
  return (
    <div className="rounded-[14px] border border-pine bg-card px-3.5 py-3 shadow-lift" role="group" aria-label={`${picking.dish.name}的做法`} data-testid="pick-panel">
      <div className="flex items-baseline gap-2">
        <span className="text-[14px] font-bold">{picking.dish.name}</span>
        {picking.qty > 1 && <span className="num text-[13px] text-ink-2">× {picking.qty}</span>}
        <span className="num ml-auto text-[14px] font-bold">
          {(() => {
            const d = picking.dish;
            const of = (kind: Step['kind']) => picking.steps.flatMap((st, k) => (st.kind === kind ? picking.chosen[k]! : []));
            const swaps = picking.steps.flatMap((st, k) => (st.kind === 'swap' && Number(picking.chosen[k]![0]) !== st.from ? [{ from: st.from!, to: Number(picking.chosen[k]![0]) }] : []));
            const unit = tierPriceOf(d, of('tier')[0] as PriceTier | undefined) + methodsExtra(methodOptionsOf(d), [...of('group'), ...of('loose')]) + comboChoice(d.combo ?? [], swaps).extra;
            const extra = of('addon').reduce((sum, id) => sum + (d.addons?.find((x) => String(x.id) === id)?.price ?? 0), 0);
            return d.priceMode === 'open' ? '时价' : `${formatYuan(unit)}${d.priceMode === 'weight' ? '/斤' : ' 一份'}${extra ? `，加料 ${formatYuan(extra)}` : ''}`;
          })()}
        </span>
      </div>
      <div className="mt-2 grid max-h-[38vh] gap-1 overflow-y-auto">
        {picking.steps.map((st, k) => (
          <div key={`${st.kind}-${st.name}`} className={cn('flex flex-wrap items-center gap-1.5 rounded-[10px] px-2 py-1.5', k === picking.at ? 'bg-pine-tint' : '')} data-testid={`pick-step-${k}`}>
            <button type="button" onClick={() => onAt(k)} className="w-[92px] shrink-0 text-left text-[12.5px] font-semibold text-ink-2">
              {st.name}
              {st.required ? '' : '（可不选）'}
            </button>
            {st.opts.map((o, i) => {
              const times = picking.chosen[k]!.filter((v) => v === o.value).length;
              return (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => (k !== picking.at ? onAt(k) : onPick(i))}
                  className={cn(
                    'flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px]',
                    times ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2',
                    o.off && 'opacity-50',
                  )}
                >
                  {k === picking.at && <span className="num opacity-70">{i + 1}</span>}
                  <span className="font-semibold">{o.label}</span>
                  {(o.off ?? o.sub) && <span className="opacity-80">{o.off ?? o.sub}</span>}
                  {st.kind === 'addon' && times > 0 && <span className="num">× {times}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="text-[12px] text-ink-3">
          数字键选 · <Kbd>←</Kbd> <Kbd>→</Kbd> 换组 · <Kbd>Enter</Kbd> 下一项，最后一项加入 · <Kbd>Esc</Kbd> 不加
        </span>
        <Button variant="primary" size="sm" className="ml-auto" onClick={onNext} data-testid="pick-add">
          {picking.at < picking.steps.length - 1 ? '下一项' : '加入'}
        </Button>
      </div>
    </div>
  );
}
