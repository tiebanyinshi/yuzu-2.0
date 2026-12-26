import { useState } from 'react';
import type { ErpOpType } from '@shared/erp';
import { errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';

type ToastItem = Parameters<ReturnType<typeof useToast>>[0];

/**
 * 弹窗、表单里带操作编号的提交（ERP 各页共用）：先记在本机再发（lib/erpPending），按结果分三路收尾——
 *   · 办成了：ok 里提示、刷新，再关窗；
 *   · 没收到结果：已经留在页面上方的「结果待确认」里，弹 unsure 这一句、关窗，不当成失败，也不在这里另起一笔；
 *   · 被明确拒绝：原因留在 error 里（给了 failed 就交给它），窗不关、填的内容不丢。
 * 三路都走完再 onSettled（不管结果如何都要刷新的列表）。
 */
export function useErpSubmit(
  type: ErpOpType,
  {
    mine,
    onClose,
    onUnsure,
    onSettled,
  }: {
    /** 记录里带上经办人编号：页面上方只列本人的那几类 */
    mine?: boolean;
    onClose?: () => void;
    onUnsure?: () => void;
    onSettled?: () => unknown;
  } = {},
) {
  const session = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async <T>(o: {
    url: string;
    method?: 'POST' | 'PUT';
    /** 不含操作编号，发的时候带上 */
    body: Record<string, unknown>;
    /** 固定的操作编号（表单打开时就定好的）；不给就每次用新的 */
    clientKey?: string;
    summary: string;
    ok: (result: T) => unknown;
    unsure: ToastItem;
    failed?: (message: string, cause: unknown) => void;
  }): Promise<'ok' | 'uncertain' | 'error'> => {
    const clientKey = o.clientKey ?? uuid();
    setBusy(true);
    setError(null);
    try {
      const result = await sendErpOp<T>({
        key: clientKey,
        type,
        url: o.url,
        method: o.method,
        body: { clientKey, ...o.body },
        summary: o.summary,
        staffName: session.staff.displayName,
        ...(mine ? { staffId: session.staff.id } : {}),
      });
      await o.ok(result);
      onClose?.();
      return 'ok';
    } catch (e) {
      if (e instanceof UncertainError) {
        toast(o.unsure);
        onUnsure?.();
        onClose?.();
        return 'uncertain';
      }
      if (o.failed) o.failed(errorMessage(e), e);
      else setError(errorMessage(e));
      return 'error';
    } finally {
      setBusy(false);
      await onSettled?.();
    }
  };
  return { submit, busy, error, setError };
}
