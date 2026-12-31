// 团队手牌的套餐与备注（2026-12-04 收银需求 10：团队手牌入场后，客人消费时在下单和买单的地方都要能看到完整的团队套餐和备注）。
// 收银台（买单、补单都在这一页）的手牌抬头下面、点单页的客人抬头下面各放一块；不是团队的牌不画。

import { useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { discountRateText, GROUP_PAY_MODE_LABELS, packageListCents, quotaText, selfNetOf, teamPayText, type TeamSplit, type VisitTeamCard } from '@shared/group-reception';
import { formatYuan } from '@shared/money';
import { Money } from '../../components/Money';
import { api } from '../../lib/api';
import { cn, formatTime } from '../../lib/utils';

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
  // 店主 2026-12-13：成交价是含服务费的一口价，清单套餐的门市价也含服务费（清单合计 + 服务费）才能比
  const list = t.perPersonPriceCents === null ? null : t.quota ? packageListCents(t.perPersonPriceCents, t.serviceFeeBp) : t.perPersonPriceCents;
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
        {t.dealPriceCents != null && list !== null ? (
          <span data-testid="team-card-deal">
            （成交价每人 {formatYuan(t.dealPriceCents)}
            {t.dealPriceCents < list && ` · 门市价 ${formatYuan(list)} · ${discountRateText(t.dealPriceCents, list)}`}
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
  if (!member || !s || s.master) return null;
  // 收银改版第一批：已离场的不再写离场前的「本人应付」（看着像还欠钱），写几点走的、收了多少、转给主手牌多少
  if (s.leftAt)
    return (
      <div className="flex shrink-0 items-end justify-between gap-3 border-t border-line bg-pine-tint px-5 py-2.5" data-testid="team-self-due" data-left="1">
        <span className="min-w-0 text-[12.5px] text-ink-2">
          <span className="font-semibold text-pine">{formatTime(s.leftAt)} 已离场</span> · 转给主手牌 {s.masterTagCode ?? ''} <Money cents={s.masterAmount} className="font-semibold" />
          ，等主手牌一起结
        </span>
        <span className="shrink-0 text-right">
          {s.prepaid > 0 ? (
            <>
              <span className="mr-2 text-[13px] font-semibold text-ink-2">
                自己付的已收
                {/* CX95：团员结账时抹掉的零头 */}
                {(s.prepaidRoundOff ?? 0) > 0 && (
                  <span className="font-normal text-ink-3" data-testid="team-self-roundoff">
                    （抹零 <Money cents={s.prepaidRoundOff!} />）
                  </span>
                )}
              </span>
              <Money cents={s.prepaid} className="text-[22px] leading-none font-bold text-ink" />
            </>
          ) : (
            <span className="text-[13px] font-semibold text-ink-2">不用自己付</span>
          )}
        </span>
      </div>
    );
  // 主手牌撤销了、还没重选的：没有谁可以转，这张照普通结账全额收（试营业前排查，2026-12-31）
  if (!s.masterTagCode)
    return (
      <p className="shrink-0 border-t border-line bg-lake/5 px-5 py-2.5 text-[12.5px] text-ink-2" data-testid="team-self-due" data-no-master="1">
        这个团现在没有主手牌，这张按上面的合计全额收；要挂主的，先在发卡台「团队」里点「设为主手牌」再结。
      </p>
    );
  return (
    <div className="flex shrink-0 items-end justify-between gap-3 border-t border-line bg-lake/5 px-5 py-2.5" data-testid="team-self-due">
      <span className="min-w-0 text-[12.5px] text-ink-3">
        转给主手牌 {s.masterTagCode ?? ''} <Money cents={s.masterAmount} className="font-semibold text-ink-2" />
        {s.dealPrice != null && <span>（含团队套餐 1 份）</span>}
      </span>
      <span className="shrink-0 text-right">
        <span className="mr-2 text-[13px] font-semibold text-ink-2">
          本人应付
          {(s.selfFee ?? 0) > 0 && (
            <span className="font-normal text-ink-3" data-testid="team-self-fee">
              （含服务费 <Money cents={s.selfFee!} />）
            </span>
          )}
        </span>
        {/* CX104：大字写折后的，省了多少另起一行（写进括号里窄屏会撑出去） */}
        <Money cents={selfNetOf(s)} className="text-[22px] leading-none font-bold text-ink" />
        {s.memberDiscount && (
          <span className="mt-1 block text-[12.5px] text-ink-3" data-testid="team-self-member">
            已减会员折扣 <Money cents={s.memberDiscount.amount} />
          </span>
        )}
      </span>
    </div>
  );
}
