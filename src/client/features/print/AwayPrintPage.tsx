import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { awayDepositMethodsText, awayUntilText, type AwayList, type AwayListItem } from '@shared/away-lock';
import { clockTextOf, stampTextOf } from '@shared/business-date';
import { TAG_DEPOSIT_METHOD_LABELS } from '@shared/tag-deposit';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PrintedAt, PrintFrame, Row, yuan } from './PrintFrame';
import { pair, TouchillBrandHead, TouchillCallout, TouchillHero, TouchillMetaList, TouchillSectionTitle, TouchillSignRow, TouchillStripeBanner } from './TouchillSlip';

// 锁牌外出的手牌保管条（80mm 汤崎极简高定风）：
// 右上角黑底「存放格位」胶囊 + 超大手牌与返店时限主角，前台 1 秒找牌。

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
  const keepLocation = first.keepAt || '前台';
  const untilLabel = awayUntilText(first.lockUntil, (iso) => clockTextOf(iso, tz));

  return (
    <div data-testid="print-away">
      <TouchillStripeBanner left="外出寄存 · 手牌放在前台" right="CUSTODY" />
      <TouchillBrandHead pill={first.keepAt ? `存放 · ${first.keepAt}` : '手牌保管条'} />

      <TouchillHero
        leftKicker="寄存手牌 · TAG"
        leftMain={rows.length === 1 ? first.tagCode : `${first.tagCode} 等 ${rows.length} 张`}
        leftSub={`手牌放在：${keepLocation}`}
        rightKicker="返店时限"
        rightMain={untilLabel}
        rightSub={`锁牌 ${clockTextOf(first.lockedAt, tz)}`}
      />

      <TouchillMetaList
        rows={[
          {
            left: pair('锁牌时间', stampTextOf(first.lockedAt, tz), 'num'),
            right: pair('经办', first.lockedByName),
          },
        ]}
      />

      <TouchillSectionTitle left="寄存手牌明细" right={rows.length > 1 ? `共 ${rows.length} 张` : undefined} />
      <div className="divide-y divide-dotted divide-black border-b border-black">
        {rows.map((r) => (
          <div key={r.lockId} className="py-1.5">
            <Row
              left={
                <span>
                  <b>{r.tagCode}</b> · {r.guest}
                </span>
              }
              right={r.deposit ? `预付 ${yuan(r.deposit.amount)}` : '没收预付'}
              strong
            />
            {r.deposit && <p className="text-[10.5px]">预付方式：{awayDepositMethodsText(r.deposit, TAG_DEPOSIT_METHOD_LABELS)}</p>}
          </div>
        ))}
      </div>
      {rows.length > 1 && (
        <div className="mt-1">
          <Row left={`${rows.length} 张一起外出，预付合计`} right={yuan(prepaid)} strong />
        </div>
      )}

      <TouchillCallout title="取牌须知 · RETURN">
        <p>客人回来凭此条到收银台取回手牌、解锁。外出期间门票照常从入场计费；锁着的手牌不能消费、挂账。</p>
        {first.lockUntil && <p className="mt-0.5 font-bold">限时外出到点不自动解锁，请按时回来。</p>}
      </TouchillCallout>

      <TouchillSignRow label="客人签字" />
      <PrintedAt />
    </div>
  );
}
