/**
 * 收银台会员卡收款的两样页面部件（8.3.26，I15）：余额不足时就地续充，与结账因余额、额度、价格、班次变了被拒后马上重取。
 * 扣谁、扣多少的算法在 cashierDeskPay.ts。
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Sheet } from '../../components/Overlay';
import { RechargeFlow } from '../flows/RechargeFlow';
import { useMember } from '../../lib/queries';
import { shiftKeys } from '../shift/ShiftGate';
import type { OpState } from '../frontdesk/pending';

/** 余额不足时的「去充值」（I15）：在收银台上直接打开会员充值，充完刷新结账核对与余额，回到这一单；不充也能组合支付结清 */
export function CashierDeskRecharge({ memberId, onClose }: { memberId: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const member = useMember(memberId);
  const close = () => {
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
    void qc.invalidateQueries({ queryKey: shiftKeys.all });
    onClose();
  };
  return (
    <Sheet open={memberId !== null && !!member.data} onClose={close} label="会员充值">
      {member.data && <RechargeFlow key={`r-${member.data.id}`} member={member.data} onClose={close} onSwitchToConsume={close} />}
    </Sheet>
  );
}

/** 结账被拒是因为余额、额度、扣款构成、价格或班次变了（I15 Bug 6）：马上重取结账核对、手牌与班次，不等定时刷新 */
const STALE_PAY_CODES = new Set(['INSUFFICIENT_BALANCE', 'RECHARGE_SPEND_CAP', 'SPLIT_CHANGED', 'PRICE_CHANGED', 'SHIFT_CLOSED']);
export function useStalePayRefresh(state: OpState) {
  const qc = useQueryClient();
  useEffect(() => {
    if (state.phase !== 'error' || !state.code || !STALE_PAY_CODES.has(state.code)) return;
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
    void qc.invalidateQueries({ queryKey: shiftKeys.all });
  }, [state, qc]);
}
