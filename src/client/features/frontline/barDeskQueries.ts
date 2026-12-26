// 吧台新版（BarDeskPage）另外要取的：叫号屏上的号（GET /api/dining/pickups，8.2.19）、杯贴打印现在怎样（GET /api/dining/cup-print）。
// 每一单的取餐号 8.3.46 起看板直接带（barDeskModel 的 pickupNosOf），不再一单一单查杯贴接口。
import { useState } from 'react';
import type { CupLabelStatus } from '@shared/cup-label-print';
import type { PickupBoard } from '@shared/dining-meals';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';

/** 5 秒取一次（后台不取、断网不取，取不到等下一次）；bump 变了马上再取一次 */
function useEvery5s<T>(url: string, enabled: boolean, bump: number): T | null {
  const [data, setData] = useState<T | null>(null);
  useLivePoll(
    async (isLive) => {
      if (!enabled) return;
      try {
        const next = await api.get<T>(url);
        if (isLive()) setData(next);
      } catch {
        // 取不到等下一次
      }
    },
    [enabled, bump],
    { intervalMs: 5000 },
  );
  return data;
}

/** 叫号屏：今天制作中、请取餐的号（同旧版「取餐叫号」页签）；推进一步以后 bump */
export const usePickupBoard = (enabled: boolean, bump: number) => useEvery5s<PickupBoard>('/api/dining/pickups', enabled, bump);
/** 杯贴现在怎样；下单、补打以后 bump */
export const useCupPrintStatus = (enabled: boolean, bump: number) => useEvery5s<CupLabelStatus>('/api/dining/cup-print', enabled, bump);
