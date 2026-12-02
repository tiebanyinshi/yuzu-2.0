// 吧台新版（BarDeskPage）另外要取的两样：每一单的取餐号、叫号屏上的号。都是柚子现成的只读接口。
//   · 取餐号：柚子的厨房看板（GET /api/kitchen）每一杯不带取餐号（要主线补，docs/FRONTLINE_BAR_API.md 第 1 项）；
//     补上以前一单一单查现成的杯贴接口 GET /api/dining/cup-labels/:orderNo（它带 pickupNo），号发了就不变，取到一次一直用。
//     这一单的饮品都撤了、或这一单没有水吧饮品时接口回 404，卡片上写单号。
//   · 叫号屏：GET /api/dining/pickups（8.2.19，同旧版「取餐叫号」页签，5 秒一次）。
import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import type { CupLabels } from '@shared/dining';
import type { PickupBoard } from '@shared/dining-meals';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';

export const pickupNoKey = (orderNo: string) => ['frontline', 'bar', 'pickup-no', orderNo] as const;

/** 这几单的取餐号（单号 → 号；没有取餐号的为 null，还没取到的不在里面） */
export function usePickupNos(orderNos: readonly string[], enabled: boolean): Map<string, number | null> {
  const uniq = useMemo(() => [...new Set(orderNos)].sort(), [orderNos]);
  const results = useQueries({
    queries: uniq.map((no) => ({
      queryKey: pickupNoKey(no),
      queryFn: async () => (await api.get<CupLabels>(`/api/dining/cup-labels/${encodeURIComponent(no)}`)).pickupNo,
      enabled,
      staleTime: Infinity,
      gcTime: 60 * 60_000,
      retry: false,
    })),
  });
  const map = new Map<string, number | null>();
  uniq.forEach((no, i) => {
    const r = results[i];
    if (r?.isSuccess) map.set(no, r.data);
    else if (r?.isError) map.set(no, null);
  });
  return map;
}

/** 叫号屏：今天制作中、请取餐的号（5 秒一次，同旧版「取餐叫号」页签；后台不取、断网不取）。bump 变了马上再取一次（推进一步以后） */
export function usePickupBoard(enabled: boolean, bump: number): PickupBoard | null {
  const [board, setBoard] = useState<PickupBoard | null>(null);
  useLivePoll(
    async (isLive) => {
      if (!enabled) return;
      try {
        const b = await api.get<PickupBoard>('/api/dining/pickups');
        if (isLive()) setBoard(b);
      } catch {
        // 取不到等下一次
      }
    },
    [enabled, bump],
    { intervalMs: 5000 },
  );
  return board;
}
