// 8.3.61 审批流程模板的新建、员工信息导入覆盖的执行：「结果待确认」的本机记录（AGENTS.md 开发约定，Codex 审查 d7b33b9）。
// 发请求以前把操作编号与原请求存进本机并读回核对，存不了就不发（lib/localOps.ts）；没收到结果的在页面上方原样重提，
// 服务端按操作编号（client_key）原样返回原来那一个；确认以前不让发新的（新建按钮、执行按钮锁住）。
// 只认这两种请求的封闭格式（本机存储谁都能改，见 localOps 的 accept），列表上的说明照内容重新生成。

import { useCallback, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { errorMessage } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { useToast } from '../../components/Toast';
import { Button, Notice } from '../../components/ui';

export const TEMPLATE_CREATE_URL = '/api/oa/approval/designer/templates';
export const STAFF_OVERWRITE_URL = '/api/oa/staff-overwrites';
type Url = typeof TEMPLATE_CREATE_URL | typeof STAFF_OVERWRITE_URL;

type Body = { clientKey?: unknown; draft?: { name?: unknown }; fileName?: unknown };
const body = (op: Pick<LocalOp, 'body'>) => (op.body && typeof op.body === 'object' ? (op.body as Body) : {});

const ops = createLocalOps('yuzu.oaApprovalOps.v1', {
  accept: (op) => {
    const b = body(op);
    if (op.method !== 'POST' || b.clientKey !== op.key) return false;
    if (op.url === TEMPLATE_CREATE_URL) return typeof b.draft?.name === 'string';
    if (op.url === STAFF_OVERWRITE_URL) return typeof b.fileName === 'string';
    return false;
  },
});

/** 列表上的说明照内容生成（不用存着的 summary） */
const summaryOf = (op: Pick<LocalOp, 'url' | 'body'>) => {
  const b = body(op);
  return op.url === TEMPLATE_CREATE_URL ? `新建审批模板「${String(b.draft?.name ?? '')}」` : `导入覆盖员工信息 · ${String(b.fileName ?? '')}`;
};

/** 本人这一种还没确认的记录 */
export function useOaOps(url: Url): LocalOp[] {
  const me = useSession().staff.id;
  const all = ops.useOps();
  return useMemo(() => all.filter((op) => op.staffId === me && op.url === url), [all, me, url]);
}

/** 发一次（新的或原样重提），记录带上现在登录的人 */
export function useOaOp() {
  const me = useSession().staff.id;
  return useCallback(<T,>(url: Url, key: string, payload: object) => ops.send<T>({ key, method: 'POST', url, body: payload, summary: summaryOf({ url, body: payload }), staffId: me }), [me]);
}

/** 没收到结果的：原样重提 */
export function OaOpsPanel({ url, invalidate }: { url: Url; invalidate: readonly (readonly string[])[] }) {
  const list = useOaOps(url);
  const send = useOaOp();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (!list.length) return null;
  return (
    <Notice tone="warning" title="有操作没收到结果：先原样重提，确认以后才能再提交新的" data-testid="oa-pending-ops">
      <ul className="mt-1 space-y-1.5">
        {list.map((op) => (
          <li key={op.key} className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="min-w-0 flex-1">{summaryOf(op)}</span>
            <Button
              size="sm"
              loading={busy === op.key}
              icon={<RotateCw className="size-3.5" />}
              onClick={async () => {
                setBusy(op.key);
                try {
                  await send(url, op.key, op.body as object);
                  toast({ tone: 'success', title: '已确认：这次操作已生效' });
                } catch (e) {
                  toast({ tone: 'error', title: '还是没确认', body: errorMessage(e) });
                } finally {
                  setBusy(null);
                  for (const k of invalidate) void qc.invalidateQueries({ queryKey: k });
                }
              }}
              data-testid={`oa-pending-retry-${op.key}`}
            >
              原样重提
            </Button>
          </li>
        ))}
      </ul>
    </Notice>
  );
}
