// 带操作编号的保存（传菜单、水吧杯贴、按正式表套用技师项目三张卡共用）：发以前把原请求存进本机（lib/localOps.ts，存不了就不发），
// 没收到结果的列在卡片上，只能按原内容重提；核对完以前不能另外再存。
import { useState, type ReactNode } from 'react';
import { errorMessage, UncertainError } from '../../lib/api';
import type { createLocalOps, LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { Button, Notice } from '../../components/ui';
import { useToast } from '../../components/Toast';

export function useLocalOpSave<R>(
  ops: ReturnType<typeof createLocalOps>,
  {
    unsure,
    refused,
    onSaved,
    onRefused,
  }: {
    /** 第一次发就没收到结果时弹的那一句 */
    unsure: { title: string; body: string };
    /** 重提被拒绝时弹的标题 */
    refused: string;
    /** 存上了：body 是发出去的那一份，resent 是按原内容重提的 */
    onSaved: (result: R, body: unknown, resent: boolean) => void;
    /** 没存上（服务端拒绝，或本机记不下没有发）：重取最新的 */
    onRefused: (e: unknown, resent: boolean) => void;
  },
) {
  const toast = useToast();
  const me = useSession().staff.id;
  // 本人没收到结果的（同一台电脑换人登录的不列）
  const pending = ops.useOps().filter((op) => op.staffId === me);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async (op: Omit<LocalOp, 'createdAt' | 'staffId'>) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await ops.send<R>({ ...op, staffId: me }), op.body, false);
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', ...unsure });
        return;
      }
      setError(errorMessage(e));
      onRefused(e, false);
    } finally {
      setBusy(false);
    }
  };

  /** 按原内容重提：同一个编号、同一份内容（不拿现在页面上的换掉） */
  const resend = async (op: LocalOp) => {
    setResending(op.key);
    setError(null);
    try {
      onSaved(await ops.send<R>(op), op.body, true);
    } catch (e) {
      const uncertain = e instanceof UncertainError;
      toast({ tone: uncertain ? 'info' : 'error', title: uncertain ? '还是没收到结果，稍后再重提' : refused, body: errorMessage(e) });
      if (!uncertain) onRefused(e, true);
    } finally {
      setResending(null);
    }
  };

  return { pending, busy, resending, error, send, resend };
}

/** 没收到结果的那几次：说明、每一次存的是什么、「按原内容重提」 */
export function PendingResend({
  save: { pending, resending, resend },
  title = '上次保存没收到结果',
  hint = '网络断了或超时，不知道存上没有：点「按原内容重提」核对，存上了的按存好了算；核对完以前不能另外再存。',
  describe,
  testId,
  detailTestId,
}: {
  save: Pick<ReturnType<typeof useLocalOpSave>, 'pending' | 'resending' | 'resend'>;
  title?: string;
  hint?: string;
  describe: (op: LocalOp) => ReactNode;
  testId: string;
  detailTestId?: string;
}) {
  if (!pending.length) return null;
  return (
    <Notice tone="warning" title={title} className="mt-3" data-testid={`${testId}-pending`}>
      <p>{hint}</p>
      <ul className="mt-1.5 space-y-1.5">
        {pending.map((op) => (
          <li key={op.key} className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="min-w-0 flex-1" data-testid={detailTestId}>
              {describe(op)}
            </span>
            <Button size="sm" variant="secondary" loading={resending === op.key} disabled={resending !== null} onClick={() => void resend(op)} data-testid={`${testId}-resend`}>
              按原内容重提
            </Button>
          </li>
        ))}
      </ul>
    </Notice>
  );
}
