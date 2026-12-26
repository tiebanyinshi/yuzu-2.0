// 单据详情里处理按钮（提交、同意、退回、撤回、作废……）的两种发法。busy 都是正在办的那一个的 key。

import { api, errorMessage, UncertainError } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useToast } from '../../components/Toast';
import { useRun } from '../inventory/useRun';
import { postDocAction } from './uncertain';

/**
 * 库存单据、采购单、供应商往来：办完、被拒绝都先重新取单据。
 * 同意、退回带着审批单与级别：没收到结果时记下，之后只能按原内容重新提交（uncertain.ts）。办成了返回 true
 */
export function useDocAction(docNo: string, invalidate: () => Promise<unknown>) {
  const session = useSession();
  const toast = useToast();
  const { run: attempt, busyKey } = useRun();
  const run = async (key: string, url: string, body: unknown, success: string): Promise<boolean> => {
    let done = false;
    await attempt(
      async () => {
        await postDocAction(url, body, docNo, session.staff.id);
        await invalidate();
        toast({ tone: 'success', title: success, body: docNo });
        done = true;
      },
      {
        key,
        onError: async (e) => {
          toast({ tone: 'error', title: errorMessage(e) });
          await invalidate();
        },
      },
    );
    return done;
  };
  return { run, busy: busyKey };
}

/** 合同、付款申请：服务端靠版本号或单据状态挡住重复，没收到结果时请人刷新后看状态。again 是「再做一次」会怎样 */
export function usePlainAction(docNo: string, { again = '再做一次不会重复（带了版本号）', onOk, onSettled }: { again?: string; onOk: () => void; onSettled: () => unknown }) {
  const toast = useToast();
  const { run: attempt, busyKey } = useRun({ onSettled });
  const run = (key: string, url: string, body: unknown, success: string) =>
    attempt(
      async () => {
        await api.post(url, body);
        toast({ tone: 'success', title: success, body: docNo });
        onOk();
      },
      {
        key,
        onError: (e) =>
          toast(e instanceof UncertainError ? { tone: 'error', title: `没收到结果：${errorMessage(e)}`, body: `刷新后看状态；${again}` } : { tone: 'error', title: errorMessage(e), body: docNo }),
      },
    );
  return { run, busy: busyKey };
}
