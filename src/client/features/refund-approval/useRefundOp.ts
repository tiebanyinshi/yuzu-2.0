import { useQueryClient } from '@tanstack/react-query';
import { invalidateRevenue } from '../../lib/revenue';
import { useToast } from '../../components/Toast';
import { useErpSubmit } from '../inventory/useErpSubmit';

export const refundApprovalKeys = { requests: ['refund-requests'] as const, checks: ['refund-checks'] as const };

/** 申请单、每日核对、会员余额、日结一起刷新 */
export function useRefreshRefunds(): () => Promise<void> {
  const qc = useQueryClient();
  return async () => {
    await Promise.all([...Object.values(refundApprovalKeys), ['member'], ['members'], ['member-refunds'], ['activity']].map((queryKey) => qc.invalidateQueries({ queryKey })));
    await invalidateRevenue(qc);
  };
}

/**
 * 退储值审批的每一步（提交、核对、批准、驳回、撤回、办理、打款、每日核对）：没收到结果的记在页面上方「结果待确认」，可以关掉表单；
 * 被明确拒绝的把原因留在 error 里，填的内容不丢。返回能不能关掉表单
 */
export function useRefundOp(type: 'refund_request' | 'refund_check' = 'refund_request') {
  const toast = useToast();
  const { submit, busy, error, setError } = useErpSubmit(type, { mine: true, onSettled: useRefreshRefunds() });
  const send = async (o: { url: string; body: Record<string, unknown>; summary: string; done: string }): Promise<boolean> => {
    const outcome = await submit({
      url: o.url,
      body: o.body,
      summary: o.summary,
      ok: () => toast({ tone: 'success', title: o.done, body: o.summary }),
      unsure: { tone: 'error', title: '没收到结果', body: '记在页面上方的「结果待确认」里：查回、按原内容重新提交，或者作废' },
    });
    return outcome !== 'error';
  };
  return { submit: send, busy, error, clearError: () => setError(null) };
}
