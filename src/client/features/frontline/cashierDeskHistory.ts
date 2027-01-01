import { useMemo } from 'react';
import { useBusinessToday } from '../../lib/revenue';
import { useCheckouts } from '../frontdesk/queries';
import { useRowPick } from './deskRowPick';

/** 收银台「历史账单」：今天的结账单，新的在前；选中的是那一张，别的收银台又结了一单也不换成另一张（打开页签时从最新一张开始） */
export function useCashierHistory(open: boolean) {
  const hist = useCheckouts(useBusinessToday(), true, true);
  const histRows = useMemo(() => [...(hist.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [hist.data]);
  const histPick = useRowPick(
    histRows.map((h) => h.id),
    { scope: open ? 'open' : null, gone: 'stay' },
  );
  return { hist, histRows, histPick };
}
