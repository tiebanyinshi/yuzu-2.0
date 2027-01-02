/**
 * 桌台页右栏：自助桌另收费的酒水（店主 2027-01-02 MX6，docs/EMENU_BUFFET_DRINKS.md 第 6 节）。只看：钱记在各位客人的手牌上、离店一起结，
 * 不算进这张桌的金额；退、作废在前台按手牌做，清台也不动它们。
 */
import type { TableTagDrink } from '@shared/dining';
import { formatYuan } from '@shared/money';
import { cn, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';

/** 每张手牌一段、各有小计；作废的列着、不算钱 */
export function drinksByTag(drinks: readonly TableTagDrink[]): { tagCode: string; total: number; lines: TableTagDrink[] }[] {
  return [...new Set(drinks.map((d) => d.tagCode))].map((tagCode) => {
    const lines = drinks.filter((d) => d.tagCode === tagCode);
    return { tagCode, lines, total: lines.reduce((n, d) => n + (d.status === 'active' ? d.amount : 0), 0) };
  });
}

export function TagDrinksBox({ drinks }: { drinks: readonly TableTagDrink[] | undefined }) {
  if (!drinks?.length) return null;
  const groups = drinksByTag(drinks);
  return (
    <section className="rounded-xl border border-line bg-paper px-3 py-2" aria-label="另收费酒水" data-testid="tables-tag-drinks">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[12.5px] font-bold text-ink">另收费酒水 · 记在手牌</h3>
        <Money cents={groups.reduce((n, g) => n + g.total, 0)} size="key" className="shrink-0" />
      </div>
      {groups.map((g) => (
        <div key={g.tagCode} className="mt-1.5" data-testid={`tables-tag-drinks-${g.tagCode}`}>
          <p className="num flex justify-between gap-2 text-[12.5px] font-semibold text-ink-2">
            <span>手牌 {g.tagCode}</span>
            {groups.length > 1 && <span>{formatYuan(g.total)}</span>}
          </p>
          <ul className="mt-0.5 grid grid-cols-1 gap-0.5">
            {g.lines.map((d) => (
              <li key={d.lineId} className={cn('flex items-baseline gap-2 text-[13px]', d.status === 'voided' && 'text-ink-3')}>
                <span className={cn('min-w-0 flex-1 truncate', d.status === 'voided' && 'line-through')}>
                  {d.name} <span className="num">×{d.quantity}</span>
                </span>
                <span className="num shrink-0 text-[12px] text-ink-3">{formatTime(d.postedAt)}</span>
                <span className={cn('shrink-0 text-[12px] font-semibold', d.status === 'active' && d.pending ? 'text-ember-deep' : 'text-ink-3')}>
                  {d.status === 'voided' ? '已作废' : d.pending ? `差 ${d.pending} 份没上` : '上齐了'}
                </span>
                <span className="num w-16 shrink-0 text-right font-semibold">{d.status === 'voided' ? '—' : formatYuan(d.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="mt-1.5 text-[12px] leading-relaxed text-ink-3">不算在这张桌里，客人离店时一起结，清台不影响。要退请到前台，按手牌作废。</p>
    </section>
  );
}
