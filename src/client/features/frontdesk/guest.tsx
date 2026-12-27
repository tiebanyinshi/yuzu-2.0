// 8.2.3 前台（发卡台与全店，docs/V8223_FRONTDESK.md）：页面上的几块
//   · GuestProfileCard：客人卡上的类别与偏好（发卡台、收银台都在备注板块上面）；
//   · GuestNoteStrip：全店刷手牌的地方看的那一条（点单、房态中心、钟房派钟）；
//   · GroupMates：客人卡上的同行手牌小标签，上面直接能移出同行组（一键确认）。
import { useQuery } from '@tanstack/react-query';
import { Sparkles, TriangleAlert } from 'lucide-react';
import type { GuestNotes } from '@shared/frontdesk-v8223';
import { api } from '../../lib/api';
import { cn } from '../../lib/utils';
import { StatusChip } from './parts';

/**
 * 全店刷手牌的地方看的那一条：类别、挂账多（客人待处理，店主 2026-12-27 GP9：不写金额，处理完就没有了）、偏好、没撤下的备注；都没有时不占地方。
 * remarks=false 时不列备注（房态「这一单」最上面的客人信息块另有「备注」一行，店主 2026-12-10：同一句不写两遍）
 */
export function GuestNoteStrip({ visitId, className, remarks: withRemarks = true }: { visitId: number | null | undefined; className?: string; remarks?: boolean }) {
  const q = useQuery({
    queryKey: ['frontdesk', 'guest-notes', visitId],
    queryFn: () => api.get<GuestNotes[]>(`/api/frontdesk/guest-notes?visitIds=${visitId}`),
    enabled: !!visitId,
    staleTime: 15_000,
  });
  const n = q.data?.[0];
  const remarks = withRemarks ? (n?.remarks ?? []) : [];
  if (!n || (!n.categoryMark && !n.pending?.length && n.prefs.length === 0 && remarks.length === 0)) return null;
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-paper-2/60 px-2.5 py-1.5 text-[13px]', className)} data-testid="guest-notes" aria-label="客人偏好与备注">
      {n.categoryMark && (
        <StatusChip tone="lake" icon={<Sparkles className="size-4 shrink-0" />}>
          {n.categoryMark}
        </StatusChip>
      )}
      {!!n.pending?.length && (
        <StatusChip tone="clay" icon={<TriangleAlert className="size-4 shrink-0" />} testId="guest-notes-pending" title="请提醒客人到前台结账；前厅部负责人处理完就消失">
          {n.pending.join(' · ')}
        </StatusChip>
      )}
      {n.prefs.map((p) => (
        <span key={p.label} className="rounded-md bg-card px-2 py-0.5" data-testid="guest-notes-pref">
          <b className="text-ink-3">{p.label}</b> {p.value}
        </span>
      ))}
      {remarks.map((r, i) => (
        <span key={i} className="rounded-md bg-card px-2 py-0.5">
          {r.tag && <b className="mr-1 text-clay">{r.tag}</b>}
          {r.note}
        </span>
      ))}
    </div>
  );
}
