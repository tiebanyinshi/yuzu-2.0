import type { Receipt } from './types';

interface Submission {
  mode: string | null | undefined;
  previousStatus?: Receipt['status'];
  kind: Receipt['kind'];
  status: Receipt['status'];
  manager: boolean;
  reason: string;
  pendingCount: number;
  summaryConfirmed: boolean;
  keepLegacyItems: boolean;
}

/** 先确定按钮对应的状态，再按原来的顺序检查确认、退款和作废条件。 */
export function receiptSubmission({
  mode,
  previousStatus,
  kind,
  status,
  manager,
  reason,
  pendingCount,
  summaryConfirmed,
  keepLegacyItems,
}: Submission): { status: Receipt['status'] } | { error: string } {
  const submitStatus: Receipt['status'] =
    mode === 'draft'
      ? previousStatus && ['已确认', '已作废'].includes(previousStatus)
        ? status
        : kind === '退款单'
          ? '待复核'
          : status === '已作废'
            ? '已作废'
            : '待核对'
      : mode === 'confirm' && kind === '结算单' && status !== '已作废'
        ? '已确认'
        : status;
  if (submitStatus === '已确认') {
    if (kind !== '结算单') {
      return { error: '当前仅结算单可以确认；退款等凭证请保存待复核。' };
    }
    if (!keepLegacyItems && pendingCount) {
      return { error: `还有${pendingCount}项异常未处理，请修正必改字段，或对照原图核实相应异常。` };
    }
    if (!summaryConfirmed) {
      return { error: '请核对会员、总额与必要异常后确认整单。' };
    }
  }
  if (kind === '退款单' && submitStatus !== '待复核') {
    return { error: '退款凭证只保存待复核，逐支付退款执行尚未启用。' };
  }
  if (submitStatus === '已作废' && (!manager || !reason.trim())) {
    return { error: '作废需管理员操作并填写原因。' };
  }

  return { status: submitStatus };
}
