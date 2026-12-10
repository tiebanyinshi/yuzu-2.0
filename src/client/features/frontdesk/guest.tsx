// 8.2.3 前台（发卡台与全店，docs/V8223_FRONTDESK.md）：页面上的几块
//   · GuestProfileCard：客人卡上的类别与偏好（发卡台、收银台都在备注板块上面）；
//   · GuestNoteStrip：全店刷手牌的地方看的那一条（点单、房态中心、钟房派钟）；
//   · GroupMates：客人卡上的同行手牌小标签，上面直接能移出同行组（一键确认）；
//   · RiskAlertsDialog：高风险提醒列表（发卡台顶上）。
import { useQuery } from '@tanstack/react-query';
import { ShieldAlert, Sparkles } from 'lucide-react';
import { ZONE_LABELS } from '@shared/frontdesk';
import { RISK_REASON_LABELS, type GuestNotes, type RiskAlertRow } from '@shared/frontdesk-v8223';
import { api, errorMessage } from '../../lib/api';
import { cn, formatDateTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { Notice, Skeleton } from '../../components/ui';
import { StatusChip } from './parts';
import { stayText, useGuestRules } from './queries';

/**
 * 全店刷手牌的地方看的那一条：类别、高风险、偏好、没撤下的备注；都没有时不占地方。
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
  if (!n || (!n.categoryMark && !n.highRisk && n.prefs.length === 0 && remarks.length === 0)) return null;
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-paper-2/60 px-2.5 py-1.5 text-[13px]', className)} data-testid="guest-notes" aria-label="客人偏好与备注">
      {n.categoryMark && (
        <StatusChip tone="lake" icon={<Sparkles className="size-4 shrink-0" />}>
          {n.categoryMark}
        </StatusChip>
      )}
      {n.highRisk && (
        <StatusChip tone="clay" icon={<ShieldAlert className="size-4 shrink-0" />} testId="guest-notes-risk">
          {n.highRisk.text}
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

/** 高风险提醒列表（发卡台顶上）：在店超过设定小时数、挂账超过设定金额的客人 */
function useRiskAlerts(enabled: boolean) {
  return useQuery({ queryKey: ['frontdesk', 'risk-alerts'], queryFn: () => api.get<RiskAlertRow[]>('/api/frontdesk/risk-alerts'), enabled });
}

export function RiskAlertsDialog({ open, onClose, onOpenVisit }: { open: boolean; onClose: () => void; onOpenVisit: (id: number) => void }) {
  const q = useRiskAlerts(open);
  const rules = useGuestRules();
  const now = Date.now();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="高风险提醒"
      description={`在店超过 ${rules.risk.stayHours || '—'} 小时、或挂账超过 ${rules.risk.amountCents ? `¥${(rules.risk.amountCents / 100).toLocaleString('en-US')}` : '—'} 的客人（阈值与推送在后台「手牌与前台 → 客人与提醒」）`}
      width="max-w-2xl"
    >
      {q.isPending ? (
        <Skeleton className="h-24" />
      ) : q.isError && !q.data ? (
        <Notice tone="error" title={errorMessage(q.error)} />
      ) : q.data.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-ink-3" data-testid="risk-alerts-empty">
          现在没有超过阈值的客人
        </p>
      ) : (
        <ul className="divide-y divide-line" data-testid="risk-alerts">
          {q.data.map((r) => (
            <li key={r.visitId}>
              <button
                type="button"
                onClick={() => {
                  onOpenVisit(r.visitId);
                  onClose();
                }}
                className="flex min-h-12 w-full flex-wrap items-center gap-x-3 gap-y-1 py-2 text-left hover:text-pine"
              >
                <span className="num text-[16px] font-bold">{r.tagCode}</span>
                <span className="text-[13px] text-ink-2">
                  {ZONE_LABELS[r.zone].short} · {r.guest}
                </span>
                <StatusChip tone="clay" icon={<ShieldAlert className="size-4 shrink-0" />}>
                  {r.risk.reasons.map((x) => RISK_REASON_LABELS[x]).join('、')}
                </StatusChip>
                <span className="ml-auto text-[12.5px] text-ink-3">
                  入场 {formatDateTime(r.checkedInAt)} · 在店 {stayText(r.checkedInAt, now)} · 挂账 <Money cents={r.amountCents} className="font-semibold text-ink" />
                  {r.notified.length > 0 && ' · 已推送'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
