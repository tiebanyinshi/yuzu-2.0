// 套餐在别的档口出的子项单（8.1.17 BW7，docs/DISHES_V8117.md 第 7 节）：套餐里的一样不在套餐的档口做的（热菜的套餐里有水吧的饮料），
// 在那个档口的出品屏上单独出一张——待做 → 制作中 → 已出餐，与普通的菜放在同一列、按下单先后；上菜在套餐那一张上点。
// 套餐那一张（主档口）上写出别的档口的几样各做到哪了。子项单那一张原来也在这里，8.3.24 随旧版厨房出品删了（QM9、QM10），
// 新版的在 frontline/kitchenDeskViews.tsx；这里只剩吧台还在用的这一行。

import { KITCHEN_PART_STATUS_LABELS, type KitchenItem, type KitchenPartStatus } from '@shared/dining';
import { Badge } from '../../components/ui';

const PART_TONE: Record<KitchenPartStatus, 'neutral' | 'yuzu' | 'pine' | 'clay'> = { queued: 'neutral', cooking: 'yuzu', done: 'pine', cancelled: 'clay' };

/** 套餐那一张上：在别的档口做的几样各做到哪了（颜色 + 文字） */
export function PartTicketsLine({ k }: { k: KitchenItem }) {
  if (!k.partTickets?.length) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-3" data-testid={`kds-part-tickets-${k.id}`}>
      <span>单独出的：</span>
      {k.partTickets.map((t) => (
        <Badge key={t.id} tone={PART_TONE[t.status]}>
          {t.name}×{t.quantity} · {t.stationName} {t.hold && t.status === 'queued' ? '等叫' : KITCHEN_PART_STATUS_LABELS[t.status]}
        </Badge>
      ))}
    </p>
  );
}
