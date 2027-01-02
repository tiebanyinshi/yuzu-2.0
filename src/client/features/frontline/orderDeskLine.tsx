// 点单页「这一单」里的一行：菜名、份数、这一行要付多少、做法备注、标记。只画；点一下选中它。
import type { MenuDish } from '@shared/dining';
import { weightText } from '@shared/dish-price-mode';
import { comboChoice, composeLineNote, pickedMethods } from '@shared/dishes';
import { formatYuan } from '@shared/money';
import { cn } from '../../lib/utils';
import { Money } from '../../components/Money';
import { methodOptionsOf } from '../dining/DishOptionsDialog';
import { isExtraDish } from './orderDeskBuffet';
import { FLAG_LABELS, FLAGS, unitOf, type CartLine } from './orderDeskCart';
import { holdPartsText } from './orderDeskRoomSet';

export function OrderLine({
  l,
  at,
  on,
  free,
  buffet,
  onPick,
}: {
  l: CartLine & { dish: MenuDish | null };
  at: number;
  on: boolean;
  /** 这一行客人不用付，写什么（「自助 ¥0」「免费」）；要付的为空 */
  free: string;
  /** 点给自助桌：酒水写明另收费 */
  buffet: boolean;
  onPick: () => void;
}) {
  const d = l.dish;
  const small = d ? composeLineNote({ methods: pickedMethods(methodOptionsOf(d), l.methods ?? []), swaps: comboChoice(d.combo ?? [], l.swaps).texts, note: l.note }) : l.note;
  const priced = l.custom ? `临时项目 · ${l.custom.stationName}` : d?.priceMode === 'open' ? '时价' : l.weight && d ? `每斤 ${formatYuan(l.customPrice ?? d.price)}` : '';
  const sub = [buffet && !l.addonOf && isExtraDish(d) ? '另收费，记客人手牌' : '', priced, small].filter(Boolean).join(' · ');
  const flags = [...FLAGS.filter((f) => l[f]).map((f) => FLAG_LABELS[f]), holdPartsText(d, l.holdParts)].filter(Boolean);
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={on}
      className={cn('mb-1.5 block w-full rounded-[10px] border px-3 py-2 text-left', on ? 'border-yuzu ring-1 ring-yuzu' : 'border-line')}
      data-testid={`cart-${at}`}
    >
      <span className="flex items-baseline gap-2">
        <span className={cn('min-w-0 flex-1 truncate text-[14px] font-semibold', l.addonOf && 'pl-4 text-[13px] font-normal text-ink-2')}>
          {l.addonOf ? '＋ ' : ''}
          {d?.name ?? '这道菜已经下架'}
        </span>
        <span className="num text-[13px] text-ink-2">{l.weight ? weightText(l.weight) : `× ${l.quantity}`}</span>
        {free ? <span className="w-[84px] text-[14px] font-bold">{free}</span> : <Money cents={unitOf(l, d) * l.quantity} className="w-[84px] text-right text-[14px] font-bold" />}
      </span>
      {sub && <span className="mt-0.5 block text-[12.5px] text-ink-3">{sub}</span>}
      {flags.length > 0 && (
        <span className="mt-1 flex flex-wrap gap-1">
          {flags.map((t) => (
            <span key={t} className="rounded-full bg-yuzu-soft px-2 py-0.5 text-[12px] font-semibold text-yuzu-deep">
              {t}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}
