// 下单新版（OrderDeskPage）右下「就地选做法」的面板：一组一步（做法组、不分组的做法、套餐里能换的一样、加料）。
// 只画；选哪一组、选哪一项、下一步 / 加入都由页面给（数字键、← →、Enter 也在页面）。
// 手指点哪一组里的哪一项就选哪一项（和吧台一样）：以前点别的组第一下只是换到那一组，做法、加料没选上也看不出来，
// 照样加进了这一单——出品单少写、钱少收（试营业前排查，2026-12-31）
import type { MenuDish } from '@shared/dining';
import { comboChoice, methodsExtra } from '@shared/dishes';
import { formatYuan } from '@shared/money';
import { cn } from '../../lib/utils';
import { Button, Kbd } from '../../components/ui';
import { firstSelectableStep, methodOptionsOf, swappableOf } from '../dining/DishOptionsDialog';
import { addonSteps, methodSteps } from './dishOrderKit';

export type Step = {
  kind: 'group' | 'loose' | 'swap' | 'addon';
  name: string;
  required: boolean;
  multi: boolean;
  from?: number;
  opts: { label: string; sub?: string; value: string; off?: string }[];
};
export type Picking = { dish: MenuDish; qty: number; steps: Step[]; at: number; chosen: string[][] };

/** 做法面板要问哪几步。必选的组默认带上排第一的那个（照 demo）；可不选的组默认不选；焦点跳过单选项固定必选组 */
export function buildPicking(d: MenuDish, qty: number, dishOf: (id: number) => MenuDish | null | undefined, addonOff: (id: number) => string | null): Picking {
  const steps = methodSteps(d);
  const outOf = (id: number, need: number) => (dishOf(id)?.remaining ?? Infinity) < need;
  for (const p of swappableOf(d)) {
    steps.push({
      kind: 'swap',
      name: `套餐 · ${p.name}`,
      required: true,
      multi: false,
      from: p.itemId,
      opts: [
        { label: p.name, sub: '不换', value: String(p.itemId), off: outOf(p.itemId, p.quantity * qty) ? '今天卖完了' : undefined },
        ...(p.swaps ?? []).map((w) => ({
          label: w.name,
          sub: w.priceDiff ? `${w.priceDiff > 0 ? '+' : '−'}${formatYuan(Math.abs(w.priceDiff))}` : '同价',
          value: String(w.itemId),
          off: !w.available || outOf(w.itemId, p.quantity * qty) ? '今天没有' : undefined,
        })),
      ],
    });
  }
  steps.push(...addonSteps(d, '加料', addonOff));
  const chosen = steps.map((st) => (st.kind === 'swap' ? [(st.opts.find((o) => !o.off) ?? st.opts[0]!).value] : st.kind === 'group' && st.required ? [st.opts[0]!.value] : []));
  return { dish: d, qty, steps, at: firstSelectableStep(steps), chosen };
}

/** onPick：选第 k 组的第 i 项 */
export function PickPanel({
  picking,
  free = false,
  onAt,
  onPick,
  onNext,
  onCancel,
}: {
  picking: Picking;
  /** 点给自助桌的菜：做法加价、加料一起折成 0 */
  free?: boolean;
  onAt: (k: number) => void;
  onPick: (i: number, k: number) => void;
  onNext: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="rounded-[14px] border border-pine bg-card px-3.5 py-3 shadow-lift" role="group" aria-label={`${picking.dish.name}的做法`} data-testid="pick-panel">
      <div className="flex items-baseline gap-2">
        <span className="text-[14px] font-bold">{picking.dish.name}</span>
        {picking.qty > 1 && <span className="num text-[13px] text-ink-2">× {picking.qty}</span>}
        <span className="num ml-auto text-[14px] font-bold">
          {(() => {
            if (free) return '自助 ¥0';
            const d = picking.dish;
            const of = (kind: Step['kind']) => picking.steps.flatMap((st, k) => (st.kind === kind ? picking.chosen[k]! : []));
            const swaps = picking.steps.flatMap((st, k) => (st.kind === 'swap' && Number(picking.chosen[k]![0]) !== st.from ? [{ from: st.from!, to: Number(picking.chosen[k]![0]) }] : []));
            const unit = d.price + methodsExtra(methodOptionsOf(d), [...of('group'), ...of('loose')]) + comboChoice(d.combo ?? [], swaps).extra;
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
              {st.kind === 'group' && st.required && st.opts.length === 1 ? '（固定）' : st.required ? '' : '（可不选）'}
            </button>
            {st.opts.map((o, i) => {
              const times = picking.chosen[k]!.filter((v) => v === o.value).length;
              return (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => onPick(i, k)}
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
        <Button variant="secondary" size="sm" className="ml-auto" onClick={onCancel} data-testid="pick-cancel">
          不加
        </Button>
        <Button variant="primary" size="sm" onClick={onNext} data-testid="pick-add">
          {picking.at < picking.steps.length - 1 ? '下一项' : '加入'}
        </Button>
      </div>
    </div>
  );
}
