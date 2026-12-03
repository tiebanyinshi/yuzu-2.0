// 8.1.39 菜品的计价方式（docs/V8139.md 第 2 节）：按价目 / 时价、杂项（点的时候填价）/ 称重（点的时候填斤数）。
// 在「改价」弹窗里，与改价同一项权限；选了就保存（只改以后点的，已经点了的照点的时候记的）。
// 旧版点单页填价的对话框 8.3.24 随旧版点单删了（QM9、QM10）；新版点单在 frontline/OrderDeskPage.tsx 里用一行提问填价、斤数。

import { useState } from 'react';
import { PRICE_MODE_HINTS, PRICE_MODE_LABELS, PRICE_MODES, type PriceMode } from '@shared/dish-price-mode';
import type { DishRow } from '@shared/dishes';
import { api, errorMessage } from '../../lib/api';
import { Notice, Segmented } from '../../components/ui';

export function DishPriceModeSection({ dish, onSaved }: { dish: DishRow; onSaved: (dish: DishRow) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (priceMode: PriceMode) => {
    if (priceMode === dish.priceMode || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ id: number; priceMode: PriceMode }>(`/api/dining/dishes/${dish.id}/price-mode`, { priceMode });
      onSaved({ ...dish, priceMode: r.priceMode });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-2 border-t border-line pt-3" data-testid="dish-price-mode">
      <h3 className="text-[14px] font-bold">计价方式</h3>
      <Segmented
        ariaLabel="计价方式"
        value={dish.priceMode}
        onChange={(v) => void change(v)}
        options={PRICE_MODES.map((m) => ({ value: m, label: PRICE_MODE_LABELS[m], disabled: busy }))}
        className="flex-wrap"
      />
      <p className="text-[12.5px] leading-relaxed text-ink-3">{PRICE_MODE_HINTS[dish.priceMode]}。小程序扫码点餐、平板电子菜单点不了时价、称重的菜，要服务员点。</p>
      {error && <Notice tone="error" title={error} />}
    </section>
  );
}
