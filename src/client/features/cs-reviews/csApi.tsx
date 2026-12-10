// CRM「客服」板块 · 差评评查的取数与写操作（店主 2026-12-09，docs/CS_REVIEWS.md）。
// 写操作（登记、评查、批量闭环、转发、部门回复）都带操作编号，照 AGENTS.md 开发约定走「结果待确认」：
// 发以前把原请求存进本机并读回核对（lib/localOps.ts），存不了就不发；超时、断网、5xx 留着，只能原样重提——
// 服务端同编号同内容返回第一次的结果、内容不同拒绝，所以原样重提不会多登记一条、多发一次抄送。
// 本机存储谁都能改（同 kitchenOps.tsx）：只认这五种请求的封闭格式；列表与确认里显示的说明按请求内容现写，就是要发出去的那些字。

import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { CS_STATUS_LABELS, CS_STATUSES, type CsDepartment, type CsMe, type CsStatus } from '@shared/cs-reviews';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Notice } from '../../components/ui';

export const CS_KEY = ['cs-reviews'] as const;

export function useCsMe() {
  return useQuery({ queryKey: [...CS_KEY, 'me'], queryFn: () => api.get<CsMe>('/api/cs-reviews/me'), staleTime: 60_000 });
}

export function useCsDepartments() {
  return useQuery({ queryKey: [...CS_KEY, 'departments'], queryFn: () => api.get<CsDepartment[]>('/api/cs-reviews/departments'), staleTime: 60_000 });
}

/** 写完以后差评的各处都重取（公示栏、队列、统计、抄送记录、详情） */
export function useCsRefresh() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ queryKey: CS_KEY }), [qc]);
}

/** 公示栏、队列的筛选 */
export interface CsFilter {
  from: string;
  to: string;
  dept: string;
  status: CsStatus | 'open' | 'all';
  q: string;
}

export function listQuery(f: CsFilter, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.dept) p.set('dept', f.dept);
  p.set('status', f.status);
  if (f.q.trim()) p.set('q', f.q.trim());
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p.toString();
}

// ───────────────────────── 结果待确认 ─────────────────────────

type Body = Record<string, unknown>;
const ID_URL = /^\/api\/cs-reviews\/(\d+)\/(review|reply)$/;
const isUuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const str = (v: unknown, max = 1000) => typeof v === 'string' && [...v].length <= max;
const ids = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= 200 && v.every((x) => Number.isInteger(x) && x > 0);
const clip = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s);

/** 这条记录说的是什么（按请求内容现写）；不认的格式为 null：不列、不发 */
export function csOpLabel(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): string | null {
  const b = (op.body ?? {}) as Body;
  if (op.method !== 'POST' || !isUuid(b.clientKey) || b.clientKey !== op.key) return null;
  if (op.url === '/api/cs-reviews') {
    if (!str(b.content) || !str(b.deptKey, 12) || !str(b.occurredOn, 10)) return null;
    return `登记差评（${b.occurredOn}）：${clip(String(b.content), 40)}`;
  }
  if (op.url === '/api/cs-reviews/batch-close') return ids(b.ids) ? `批量闭环 ${(b.ids as number[]).length} 条差评` : null;
  if (op.url === '/api/cs-reviews/forward') {
    if (!ids(b.ids) || !Array.isArray(b.to) || !str(b.note ?? '', 500)) return null;
    return `转发 ${(b.ids as number[]).length} 条差评给 ${(b.to as number[]).length} 位${b.note ? `：${clip(String(b.note), 30)}` : ''}`;
  }
  const m = ID_URL.exec(op.url);
  if (!m) return null;
  if (m[2] === 'review') {
    if (!(CS_STATUSES as readonly unknown[]).includes(b.status) || !str(b.note ?? '')) return null;
    return `差评 #${m[1]} 评查为「${CS_STATUS_LABELS[b.status as CsStatus]}」${b.note ? `：${clip(String(b.note), 30)}` : ''}`;
  }
  if (!str(b.note)) return null;
  return `回复差评 #${m[1]} 的整改：${clip(String(b.note), 40)}`;
}

const ops = createLocalOps('yuzu.csReviewOps.v1', { accept: (op) => csOpLabel(op) !== null });

/** 发一次差评的写操作（先存本机再发）；没收到结果时同一个编号原样再发一次，还不确定就留在本机等原样重提 */
export function useCsOp() {
  const me = useSession().staff.id;
  return useCallback(
    async <T,>(url: string, body: Body & { clientKey: string }): Promise<T> => {
      const op = { key: body.clientKey, method: 'POST' as const, url, body, summary: csOpLabel({ key: body.clientKey, method: 'POST', url, body }) ?? '', staffId: me };
      try {
        return await ops.send<T>(op);
      } catch (e) {
        if (!(e instanceof UncertainError)) throw e;
        return ops.send<T>(op);
      }
    },
    [me],
  );
}

/** 本人没确认的差评操作：页面上方列出来，只能原样重提 */
export function CsPendingPanel({ className }: { className?: string }) {
  const me = useSession().staff.id;
  const all = ops.useOps();
  const list = useMemo(() => all.filter((op) => op.staffId === me), [all, me]);
  const toast = useToast();
  const refresh = useCsRefresh();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<LocalOp | null>(null);
  if (!list.length) return null;
  const resend = async (op: LocalOp) => {
    const label = csOpLabel(op) ?? '这一笔';
    setConfirming(null);
    setBusy(op.key);
    try {
      await ops.send({ ...op, staffId: me });
      toast({ tone: 'success', title: `已确认：${label}` });
    } catch (e) {
      toast({ tone: 'error', title: `${label}：没确认`, body: errorMessage(e) });
    } finally {
      setBusy(null);
      void refresh();
    }
  };
  return (
    <Notice tone="warning" title={`有 ${list.length} 笔差评操作没收到结果`} className={className} data-testid="cs-pending-ops">
      <p>网络断了或超时，不知道记上没有：点「原样重提」核对，记过的会返回原来的结果，不会多登记一条、多发一次抄送；确认以前别另外再记同一笔。</p>
      <ul className="mt-1.5 space-y-1.5">
        {list.map((op) => (
          <li key={op.key} className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{csOpLabel(op)}</span>
            <Button size="sm" loading={busy === op.key} icon={<RotateCw className="size-3.5" aria-hidden />} onClick={() => setConfirming(op)} data-testid="cs-pending-resend">
              原样重提
            </Button>
          </li>
        ))}
      </ul>
      <Dialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title="原样重提这一笔？"
        description="看清楚是不是你刚才做的：是的话原样重提（记过的不会多记）；不是你做的不要点，告诉店长。"
        footer={
          <div className="flex w-full justify-end gap-3">
            <Button variant="ghost" onClick={() => setConfirming(null)}>
              不是我做的
            </Button>
            <Button variant="primary" onClick={() => confirming && void resend(confirming)} data-testid="cs-pending-confirm">
              是我做的，原样重提
            </Button>
          </div>
        }
      >
        <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">{confirming ? csOpLabel(confirming) : ''}</p>
      </Dialog>
    </Notice>
  );
}
