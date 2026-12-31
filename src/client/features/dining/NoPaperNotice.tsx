// 厨房收不到纸单的提醒（试营业前排查，2026-12-31）：厨房屏停用、档口又没绑出单打印机（或本机打印）时，下了单系统就记「已出餐」，
// 厨房什么都看不到。点单页、桌台页、上菜页、厨房出品页用同一句；不拦下单
import type { MenuDish } from '@shared/dining';
import { noPaperText, type KitchenNoPaper } from '@shared/kitchen-print';
import { Notice } from '../../components/ui';

export function NoPaperNotice({ info, className }: { info: KitchenNoPaper | null | undefined; className?: string }) {
  if (!info) return null;
  const t = noPaperText(info);
  return (
    <Notice tone="warning" title={t.title} className={className} data-testid="kitchen-no-paper">
      {t.body}
    </Notice>
  );
}

/** 点单页「下单」键上面的一句：这一单里哪几道厨房收不到纸单 */
export const NoPaperCart = ({ dishes }: { dishes: string | null }) =>
  dishes && (
    <Notice tone="warning" title={`厨房收不到纸单：${dishes}`} className="mb-2" data-testid="order-no-paper">
      照常下单；下完马上口头告诉厨房（这几道不出纸单，厨房屏也停用着）
    </Notice>
  );

/** 这几道里厨房收不到纸单的：「清蒸鱼、白灼菜心（蒸锅、热菜档）」；都收得到为 null。水吧、果吧照吧台屏做，不算 */
export function noPaperDishes(info: KitchenNoPaper | null | undefined, lines: readonly { dish: Pick<MenuDish, 'name' | 'outlet' | 'stationId' | 'stationName'> | null }[]): string | null {
  const hit = lines.flatMap(({ dish: d }) => (d && d.outlet !== 'water' && d.outlet !== 'fruit' && info?.stations.some((s) => s.id === d.stationId) ? [d] : []));
  const uniq = (xs: string[]) => [...new Set(xs)].join('、');
  return hit.length ? `${uniq(hit.map((d) => d.name))}（${uniq(hit.map((d) => d.stationName))}）` : null;
}
