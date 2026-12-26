import type { ErpOpType } from '@shared/erp';
import { useToast } from '../../components/Toast';
import { useErpSubmit } from '../inventory/useErpSubmit';
import { useInvalidateDeptItems } from './queries';

/** 虚拟资产、部门退库、申请后终止的提交：提示与刷新都一样，页面只给地址、内容和两句话。返回是不是可以关掉表单（没收到结果的也关，已经记在页面上方） */
export function useDeptSubmit(type: ErpOpType) {
  const toast = useToast();
  const { submit, busy, error, setError } = useErpSubmit(type, { onSettled: useInvalidateDeptItems() });
  return {
    submit: async (o: { url: string; method?: 'POST' | 'PUT'; body: Record<string, unknown>; summary: string; done: string }): Promise<boolean> => {
      const outcome = await submit({
        url: o.url,
        method: o.method,
        body: o.body,
        summary: o.summary,
        ok: () => toast({ tone: 'success', title: o.done, body: o.summary }),
        unsure: { tone: 'error', title: '没收到结果', body: '记在页面上方的「结果待确认」里，查回或按原内容重新提交' },
      });
      return outcome !== 'error';
    },
    busy,
    error,
    clearError: () => setError(null),
  };
}
