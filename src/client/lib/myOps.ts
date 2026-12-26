// 本机没确认的操作（lib/localOps）在页面上怎么用：门店的电脑、平板多人轮流登录，只列、只重提本人的。
// 学堂、团队接待、后厨、差评评查共用；发什么、认哪些请求、说明怎么写由各模块自己的 createLocalOps 定。

import { useCallback, useMemo, useState } from 'react';
import { useToast } from '../components/Toast';
import { errorMessage, UncertainError } from './api';
import type { createLocalOps, LocalOp } from './localOps';
import { useSession } from './session';

type LocalOps = ReturnType<typeof createLocalOps>;

/** 本人没确认的操作 */
export function useMyOps(ops: LocalOps): LocalOp[] {
  const me = useSession().staff.id;
  const all = ops.useOps();
  return useMemo(() => all.filter((op) => op.staffId === me), [all, me]);
}

/** 发一次写操作（新的或原样重提），记录带上现在登录的人 */
export function useSendOp(ops: LocalOps) {
  const me = useSession().staff.id;
  return useCallback(<T = unknown>(op: Omit<LocalOp, 'createdAt' | 'staffId'>) => ops.send<T>({ ...op, staffId: me }), [ops, me]);
}

/** 发一次新的写操作（先存本机再发）；没收到结果时同一个编号自动原样再发一次，还不确定就留在本机等原样重提。label 按请求内容写说明 */
export function usePostOp(ops: LocalOps, label: (op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>) => string | null) {
  const send = useSendOp(ops);
  return useCallback(
    async <T>(url: string, body: Record<string, unknown> & { clientKey: string }): Promise<T> => {
      const op = { key: body.clientKey, method: 'POST' as const, url, body };
      const record = { ...op, summary: label(op) ?? '' };
      try {
        return await send<T>(record);
      } catch (e) {
        // 没收到结果时记录留着；原样再发一次（这一次算重提）
        if (!(e instanceof UncertainError)) throw e;
        return send<T>(record);
      }
    },
    [send, label],
  );
}

/** 列表上的「原样重提」：busy 是正在重提的那一笔；成没成都弹提示、都刷新（onSettled） */
export function useResendOp(ops: LocalOps, label: (op: LocalOp) => string | null, onSettled: () => unknown) {
  const send = useSendOp(ops);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const resend = async (op: LocalOp) => {
    const what = label(op) ?? '这一笔';
    setBusy(op.key);
    try {
      await send(op);
      toast({ tone: 'success', title: `已确认：${what}` });
    } catch (e) {
      toast({ tone: 'error', title: `${what}：没确认`, body: errorMessage(e) });
    } finally {
      setBusy(null);
      await onSettled();
    }
  };
  return { busy, resend };
}
