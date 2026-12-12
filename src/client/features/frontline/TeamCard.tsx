// 团队手牌的套餐与备注（2026-12-04 收银需求 10：团队手牌入场后，客人消费时在下单和买单的地方都要能看到完整的团队套餐和备注）。
// 收银台（买单、补单都在这一页）的手牌抬头下面、点单页的客人抬头下面各放一块；不是团队的牌不画。

import { useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { discountRateText, GROUP_PAY_MODE_LABELS, quotaText, teamPayText, type TeamSplit, type VisitTeamCard } from '@shared/group-reception';
import { formatYuan } from '@shared/money';
import { Money } from '../../components/Money';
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
        {/* 店主 2026-12-11（TD2/TD3）：预订上记了成交价的写成交价，收银对照 */}
        {t.dealPriceCents != null && t.perPersonPriceCents !== null ? (
          <span data-testid="team-card-deal">
            （成交价每人 {formatYuan(t.dealPriceCents)}
            {t.dealPriceCents < t.perPersonPriceCents && ` · 门市价 ${formatYuan(t.perPersonPriceCents)} · ${discountRateText(t.dealPriceCents, t.perPersonPriceCents)}`}
            {t.minCount != null && ` · 保底 ${t.minCount} 人`}）
          </span>
        ) : (
          t.perPersonPriceCents !== null && `（每人${t.quota ? '' : '参考'} ${formatYuan(t.perPersonPriceCents)}）`
        )}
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

/** 明细上的「套餐内」（团队套餐按成交价收，店主 2026-12-11）：只抵了一部分的写「部分套餐内」 */
export function DealTag({ partial = false, testId }: { partial?: boolean; testId?: string }) {
  return (
    <span className="ml-2 rounded-sm bg-lake/10 px-1 text-[12px] font-bold text-lake" data-testid={testId}>
      {partial ? '部分套餐内' : '套餐内'}
    </span>
  );
}

/**
 * 团员的本人应付（店主 2026-12-11：个人的账单合计要看到他自己的应付金额）：照团员离场的分账（team-split，与离场时收的同一个数），
 * 大字写本人应付，转给主手牌的另列。主手牌、不是团队的、取不到的不画（不挡买单）；stamp 是账单的样子，变了重新取
 */
export function TeamSelfDue({ visitId, stamp }: { visitId: number; stamp: string }) {
  const card = useVisitTeam(visitId).data?.team;
  const member = !!card && !card.isMaster;
  const q = useQuery({
    queryKey: ['frontdesk', 'team-self-due', visitId, stamp] as const,
    queryFn: () => api.get<{ split: TeamSplit | null }>(`/api/frontdesk/visits/${visitId}/team-split`),
    enabled: member,
    staleTime: 30_000,
  });
  const s = q.data?.split;
  if (!member || !s || s.master || s.leftAt) return null;
  return (
    <div className="flex shrink-0 items-end justify-between gap-3 border-t border-line bg-lake/5 px-5 py-2.5" data-testid="team-self-due">
      <span className="min-w-0 text-[12.5px] text-ink-3">
        转给主手牌 {s.masterTagCode ?? ''} <Money cents={s.masterAmount} className="font-semibold text-ink-2" />
        {s.dealPrice != null && <span>（含团队套餐 1 份）</span>}
      </span>
      <span className="shrink-0 text-right">
        <span className="mr-2 text-[13px] font-semibold text-ink-2">本人应付</span>
        <Money cents={s.selfAmount} className="text-[22px] leading-none font-bold text-ink" />
      </span>
    </div>
  );
}
