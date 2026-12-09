/**
 * 收银台页头「团队预授权」（收银台改版 CX23，店主 2026-12-07「定金为主、预授权为辅」；docs/CASHIER_REVAMP.md 第 12 节）：
 * 团队负责人先离场时登记的预授权，还没做单、没撤销的都列在这里——快到期（默认提前 1 天，待确认）、已过期的标出来；
 * 每一笔两个按钮：做单（必须填完成参考号）、撤销（写原因）。做单、撤销的问句与「结果待确认」在 useTeamLeave（cashierDeskTeamLeave.tsx）。
 * 没有登记着的预授权时不画东西。
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatYuan } from '@shared/money';
import type { TeamPreauth } from '@shared/team-preauth';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';

const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export function TeamPreauthBanner({ onAct }: { onAct: (p: TeamPreauth, action: 'complete' | 'void') => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['team-preauths', 'open'], queryFn: () => api.get<{ preauths: TeamPreauth[] }>('/api/frontdesk/team-preauths?open=1') });
  useLivePoll(() => qc.invalidateQueries({ queryKey: ['team-preauths'] }), [qc], { intervalMs: 60_000 });
  const items = list.data?.preauths ?? [];
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-line bg-card px-3 py-2 text-[13px]" data-testid="team-preauth-banner">
      <span className="font-bold text-ink">团队预授权</span>
      {items.map((p) => (
        <span key={p.id} className="flex flex-wrap items-center gap-1.5 rounded-full border border-line px-2.5 py-0.5 text-ink-2" data-testid={`team-preauth-${p.preauthNo}`}>
          <span>
            {p.teamName} · <b className="num">{formatYuan(p.amount)}</b> · POS {p.posRef} · 到期 <span className="num">{when(p.expiresAt)}</span> · 担保 {p.guarantor}
          </span>
          {(p.expired || p.dueSoon) && <span className="rounded-full bg-clay-soft px-1.5 font-bold text-clay">{p.expired ? '已过期' : '快到期'}</span>}
          <button type="button" className="tap relative rounded-full border border-line px-2 text-ink hover:border-yuzu" onClick={() => onAct(p, 'complete')}>
            做单
          </button>
          <button type="button" className="tap relative rounded-full border border-line px-2 text-clay hover:border-clay" onClick={() => onAct(p, 'void')}>
            撤销
          </button>
        </span>
      ))}
    </div>
  );
}
