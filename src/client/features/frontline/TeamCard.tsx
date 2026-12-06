// 团队手牌的套餐与备注（2026-12-04 收银需求 10：团队手牌入场后，客人消费时在下单和买单的地方都要能看到完整的团队套餐和备注）。
// 收银台（买单、补单都在这一页）的手牌抬头下面、点单页的客人抬头下面各放一块；不是团队的牌不画。

import { useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { GROUP_PAY_MODE_LABELS, quotaText, teamPayText, type VisitTeamCard } from '@shared/group-reception';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import { cn } from '../../lib/utils';

const teamCardKey = (visitId: number) => ['frontdesk', 'visit-team', visitId] as const;

function useVisitTeam(visitId: number | null) {
  return useQuery({
    queryKey: teamCardKey(visitId ?? 0),
    queryFn: () => api.get<{ team: VisitTeamCard | null }>(`/api/frontdesk/visits/${visitId}/team`),
    enabled: visitId !== null,
    staleTime: 60_000,
  });
}

/** 一块：团队名、套餐、谁付什么、备注；取不到或不是团队的不画（不挡下单、买单） */
export function TeamCard({ visitId, className }: { visitId: number | null; className?: string }) {
  const q = useVisitTeam(visitId);
  const t = q.data?.team;
  if (!t) return null;
  return (
    <div className={cn('rounded-[10px] border border-lake/30 bg-lake/5 px-3 py-2 text-[12.5px] text-ink-2', className)} data-testid="team-card">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-semibold text-ink">
        <Users className="size-3.5 text-lake" aria-hidden />
        团队「{t.teamName}」{t.isMaster && <span className="rounded-sm bg-pine px-1 text-[12px] text-paper">主手牌</span>}
        <span className="font-normal text-ink-3">
          {t.bookingNo} · 负责人 {t.leaderName}
        </span>
      </p>
      <p className="mt-0.5" data-testid="team-card-package">
        套餐：{t.packageName ?? '没选套餐'}
        {t.perPersonPriceCents !== null && `（每人${t.quota ? '' : '参考'} ${formatYuan(t.perPersonPriceCents)}）`}
        {t.ticketTypeName && ` · 票种 ${t.ticketTypeName}`} · {GROUP_PAY_MODE_LABELS[t.payMode]}：{teamPayText(t)}
      </p>
      {t.quota && (
        <p className="mt-0.5" data-testid="team-card-quota">
          每人含：{quotaText(t.quota)}
        </p>
      )}
      {t.packageNote && <p className="mt-0.5">套餐说明：{t.packageNote}</p>}
      {t.specialRequirements && (
        <p className="mt-0.5 font-semibold text-ember" data-testid="team-card-note">
          备注：{t.specialRequirements}
        </p>
      )}
    </div>
  );
}
