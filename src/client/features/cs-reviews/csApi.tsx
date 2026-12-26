// CRM「客服」板块 · 差评评查的取数与写操作（店主 2026-12-09，docs/CS_REVIEWS.md）。
// 写操作（登记、评查、批量闭环、转发、部门回复）都带操作编号，照 AGENTS.md 开发约定走「结果待确认」：
// 发以前把原请求存进本机并读回核对（lib/localOps.ts），存不了就不发；超时、断网、5xx 留着，只能原样重提——
// 服务端同编号同内容返回第一次的结果、内容不同拒绝，所以原样重提不会多登记一条、多发一次抄送。
// 本机存储谁都能改（同 kitchenOps.tsx）：只认这五种请求的封闭格式；列表与确认里显示的说明按请求内容现写，就是要发出去的那些字。

import { useCallback, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import {
  CS_STATUS_LABELS,
  CS_STATUSES,
  type CsActivity,
  type CsDepartment,
  type CsMe,
  type CsRankRange,
  type CsRanking,
  type CsReviewSettings,
  type CsStaffOption,
  type CsStats,
  type CsStatus,
} from '@shared/cs-reviews';
import { api } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useMyOps, usePostOp, useResendOp } from '../../lib/myOps';
import { Dialog, DialogActions } from '../../components/Overlay';
import { Button, Notice } from '../../components/ui';

export const CS_KEY = ['cs-reviews'] as const;

export function useCsMe() {
  return useQuery({ queryKey: [...CS_KEY, 'me'], queryFn: () => api.get<CsMe>('/api/cs-reviews/me'), staleTime: 60_000 });
}

export function useCsDepartments() {
  return useQuery({ queryKey: [...CS_KEY, 'departments'], queryFn: () => api.get<CsDepartment[]>('/api/cs-reviews/departments'), staleTime: 60_000 });
}

/** 统计：近一个月、没闭环、超时、按部门的条数（公示栏的统计条与 TOP 3 共用一次取数） */
export function useCsStats() {
  return useQuery({ queryKey: [...CS_KEY, 'stats'], queryFn: () => api.get<CsStats>('/api/cs-reviews/stats') });
}

/** 改进关注榜（KF13）：按近 7 天 / 近一个月 / 全部排；换范围时先留着上一次的数，不闪成骨架 */
export function useCsRanking(range: CsRankRange) {
  return useQuery({
    queryKey: [...CS_KEY, 'ranking', range],
    queryFn: () => api.get<CsRanking>(`/api/cs-reviews/ranking?range=${range}`),
    placeholderData: keepPreviousData,
  });
}

/** 实时动态（全店都能看，KF16）：登记、评查、转发、部门回复，新的在前 */
export function useCsActivity() {
  return useQuery({ queryKey: [...CS_KEY, 'activity'], queryFn: () => api.get<CsActivity[]>('/api/cs-reviews/activity') });
}

export function useCsReviewSettings(enabled = true) {
  return useQuery({
    queryKey: [...CS_KEY, 'settings'],
    queryFn: () => api.get<CsReviewSettings>('/api/admin/cs-reviews/settings'),
    enabled,
    staleTime: 30_000,
  });
}

export function useCsStaff(enabled = true) {
  return useQuery({
    queryKey: [...CS_KEY, 'staff'],
    queryFn: () => api.get<CsStaffOption[]>('/api/cs-reviews/staff'),
    enabled,
    staleTime: 60_000,
  });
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

/** 勾选的这几条（导出 CSV、打印用）：不带别的筛选 */
export const pickedQuery = (ids: readonly number[]) => new URLSearchParams({ status: 'all', ids: [...ids].sort((a, b) => a - b).join(',') }).toString();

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
const ID_URL = /^\/api\/cs-reviews\/(\d+)\/(review|reply|edit)$/;
const isUuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const str = (v: unknown, max = 1000) => typeof v === 'string' && [...v].length <= max;
const ids = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= 200 && v.every((x) => Number.isInteger(x) && x > 0);
const clip = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s);

/** 这条记录说的是什么（按请求内容现写）；不认的格式为 null：不列、不发 */
export function csOpLabel(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): string | null {
  const b = (op.body ?? {}) as Body;
  if (op.method !== 'POST' || !isUuid(b.clientKey) || b.clientKey !== op.key) return null;
  if (op.url === '/api/cs-reviews') {
    const hasDepts = Array.isArray(b.deptKeys) && b.deptKeys.length > 0 && b.deptKeys.length <= 20 && b.deptKeys.every((k) => str(k, 12));
    if (!str(b.content) || (!hasDepts && !str(b.deptKey, 12)) || !str(b.occurredOn, 10)) return null;
    const deptCount = hasDepts ? (b.deptKeys as string[]).length : 1;
    return `登记差评（${b.occurredOn}${deptCount > 1 ? ` · ${deptCount}个部门` : ''}）：${clip(String(b.content), 40)}`;
  }
  if (op.url === '/api/cs-reviews/batch-close') return ids(b.ids) ? `批量闭环 ${(b.ids as number[]).length} 条差评` : null;
  if (op.url === '/api/cs-reviews/forward') {
    if (!ids(b.ids) || !Array.isArray(b.to) || !str(b.note ?? '', 500)) return null;
    return `转发 ${(b.ids as number[]).length} 条差评给 ${(b.to as number[]).length} 位${b.note ? `：${clip(String(b.note), 30)}` : ''}`;
  }
  const m = ID_URL.exec(op.url);
  if (!m) return null;
  if (m[2] === 'edit') {
    if (!str(b.content) || !Array.isArray(b.deptKeys) || b.deptKeys.length === 0) return null;
    return `修改差评 #${m[1]}：${clip(String(b.content), 36)}`;
  }
  if (m[2] === 'review') {
    if (!(CS_STATUSES as readonly unknown[]).includes(b.status) || !str(b.note ?? '')) return null;
    return `差评 #${m[1]} 对客回复（${CS_STATUS_LABELS[b.status as CsStatus]}）${b.note ? `：${clip(String(b.note), 30)}` : ''}`;
  }
  if (!str(b.note)) return null;
  return `差评 #${m[1]} 部门回复：${clip(String(b.note), 40)}`;
}

const ops = createLocalOps('yuzu.csReviewOps.v1', { accept: (op) => csOpLabel(op) !== null });

/** 发一次差评的写操作（先存本机再发）；没收到结果时同一个编号原样再发一次，还不确定就留在本机等原样重提 */
export const useCsOp = () => usePostOp(ops, csOpLabel);

/** 本人没确认的差评操作：页面上方列出来，只能原样重提 */
export function CsPendingPanel({ className }: { className?: string }) {
  const list = useMyOps(ops);
  const { busy, resend } = useResendOp(ops, csOpLabel, useCsRefresh());
  const [confirming, setConfirming] = useState<LocalOp | null>(null);
  if (!list.length) return null;
  const confirm = () => {
    if (confirming) void resend(confirming);
    setConfirming(null);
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
            <DialogActions onCancel={() => setConfirming(null)} cancelText="不是我做的" onClick={confirm} data-testid="cs-pending-confirm">
              是我做的，原样重提
            </DialogActions>
          </div>
        }
      >
        <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">{confirming ? csOpLabel(confirming) : ''}</p>
      </Dialog>
    </Notice>
  );
}
