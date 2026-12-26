/** 前台、收银台改一次来访的几种操作（换牌、锁牌、锁单、门票、代付……）共用：带操作编号，走「结果待确认」；被拒绝的弹一句。收押金、退押金、团员离场收款各写各的，不走这里 */
import { useEffect } from 'react';
import type { VisitDetail } from '@shared/frontdesk';
import { useToast } from '../../components/Toast';
import { useFrontdeskOp, type FrontdeskOpType, type OpState } from '../frontdesk/pending';

/** 这种操作被拒绝时弹一句：title 是什么没办成，下面写服务端的原因 */
export function useOpErrorToast(op: { state: OpState }, title: string | undefined) {
  const toast = useToast();
  useEffect(() => {
    if (title && op.state.phase === 'error') toast({ tone: 'error', title, body: op.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [op.state]);
}

/** 回来的是改好的来访的操作；failed 是被拒绝时弹的那一句（不给就由调用方自己写） */
export function useVisitOp(type: FrontdeskOpType, visitId: number | null, staffName: string, failed?: string) {
  const op = useFrontdeskOp<VisitDetail>({ type, visitId, staffName, pick: (found) => ('visit' in found ? found.visit : null) });
  useOpErrorToast(op, failed);
  return op;
}
