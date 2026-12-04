// 吧台新版（BarDeskPage）另外要取的：叫号屏上的号（GET /api/dining/pickups，8.2.19，同旧版「取餐叫号」页签，5 秒一次）。
// 每一单的取餐号 8.3.45 起看板直接带（barDeskModel 的 pickupNosOf），不再一单一单查杯贴接口。
import { useState } from 'react';
import type { PickupBoard } from '@shared/dining-meals';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';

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
