import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { awayUntilText, type AwayList, type AwayListItem } from '@shared/away-lock';
import { TAG_DEPOSIT_METHOD_LABELS } from '@shared/tag-deposit';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PrintedAt, PrintFrame, Row, Rule, SignLine, SlipHeader, stamp, yuan } from './PrintFrame';

// 锁牌外出的手牌保管条（收银台改版 CX35，店主 2026-12-07「手牌放在前台；加保管位置并打印」；docs/CASHIER_REVAMP.md 第 11 节）：
// 锁完在收银台打一张 80mm，牌号、客人、锁的时刻、锁多久、预付、手牌放在哪；几个人一起外出的（CX32）打在一张上。
// 只读：数据是外出清单（GET /api/frontdesk/away-locks，本店此刻锁着的），这几张已经解锁的就打不出来。

export function AwayPrintPage() {
  const params = useParams();
  const ids = (params.visitIds ?? '')
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  const q = useQuery({
    queryKey: ['print', 'away', ids.join(',')],
    queryFn: () => api.get<AwayList>('/api/frontdesk/away-locks'),
    enabled: ids.length > 0,
    refetchOnWindowFocus: false,
  });
  const rows = (q.data?.items ?? []).filter((r) => ids.includes(r.visitId));
  const error = !ids.length ? '没有要打的手牌' : q.error ? errorMessage(q.error) : q.data && !rows.length ? '这几张手牌现在没有锁着（可能已经解锁或结账了）' : null;
  return (
    <PrintFrame title="手牌保管条" ready={!!q.data && rows.length > 0} error={error}>
      {rows.length > 0 && <AwaySlip rows={rows} />}
    </PrintFrame>
  );
}

function AwaySlip({ rows }: { rows: AwayListItem[] }) {
  const tz = useSession().timezone;
  const first = rows[0]!;
  const prepaid = rows.reduce((n, r) => n + (r.deposit?.amount ?? 0), 0);
  return (
    <div data-testid="print-away">
      <SlipHeader title="手牌保管条" />
      <p className="text-center font-bold">（外出，手牌放在前台）</p>
      <Row left="锁牌时间" right={stamp(first.lockedAt, tz)} />
      <Row left="锁多久" right={awayUntilText(first.lockUntil, (iso) => stamp(iso, tz).slice(11))} />
      <Row left="手牌放在" right={first.keepAt || '前台'} strong />
      <Rule />
      <div className="space-y-0.5">
        {rows.map((r) => (
          <Row key={r.lockId} left={`${r.tagCode} · ${r.guest}`} right={r.deposit ? `预付 ${yuan(r.deposit.amount)}（${TAG_DEPOSIT_METHOD_LABELS[r.deposit.method]}）` : '没收预付'} />
        ))}
        {rows.length > 1 && <Row left={`${rows.length} 张一起外出，预付合计`} right={yuan(prepaid)} strong />}
      </div>
      <Rule />
      <Row left="经办" right={first.lockedByName} />
      <Rule double />
      <p className="mt-1">客人回来凭此条到收银台取回手牌、解锁。外出期间门票照常从入场计费；锁着的手牌不能消费、挂账。</p>
      {first.lockUntil && <p className="mt-1 font-bold">限时外出到点不自动解锁，请按时回来。</p>}
      <SignLine label="客人签字" />
      <PrintedAt />
    </div>
  );
}
