import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ChevronDown, Download } from 'lucide-react';
import type { SettlementSummary } from '@shared/types';
import { sensitiveGroupText, sensitiveOpsOf, SENSITIVE_NO_AMOUNT, type SensitiveOpGroup, type SensitiveOpKind } from '@shared/sensitive-ops';
import { useCan } from '../../lib/session';
import { cn, downloadUrl, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Card, SectionTitle } from '../../components/ui';

/**
 * 每日敏感操作汇总（8.3.33，PRD I16）：从「异常与提醒」里挑出门票降档、打折、优惠、反结账、退项等，按类数笔数与金额（撤销记负、净额相抵）；
 * 每天营业日切换以后发给总经办的就是这一份。
 * CX71（店主 2026-12-07）：每一类点开是这一类的完整清单（地址带 ?sensitive=类别 的直接展开那一类）；下面按经办人（收银员）分一节
 */
export function SensitiveOpsCard({ s }: { s: SettlementSummary }) {
  const r = sensitiveOpsOf(s.businessDate, s.anomalies);
  const [params] = useSearchParams();
  const [open, setOpen] = useState<ReadonlySet<SensitiveOpKind>>(() => new Set(params.getAll('sensitive') as SensitiveOpKind[]));
  const toggle = (k: SensitiveOpKind) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(k)) next.add(k);
      return next;
    });
  return (
    <Card className="p-5" data-testid="sensitive-ops">
      <SectionTitle aside={<span className="text-[12px] text-ink-3">{r.count} 笔</span>}>敏感操作汇总</SectionTitle>
      {r.groups.length === 0 ? (
        <p className="mt-2 text-[13px] text-ink-3">没有门票降档、打折、优惠、反结账、退项这类操作。</p>
      ) : (
        <>
          <ul className="mt-3 divide-y divide-line/70">
            {r.groups.map((g) => (
              <GroupRow key={g.kind} g={g} date={s.businessDate} open={open.has(g.kind)} onToggle={() => toggle(g.kind)} />
            ))}
          </ul>
          <div className="mt-4 border-t border-line pt-3" data-testid="sensitive-staff">
            <h3 className="text-[12.5px] font-bold text-ink-2">按经办人</h3>
            <ul className="mt-1.5 space-y-1.5">
              {r.byStaff.map((p) => (
                <li key={p.staffId ?? p.name} className="text-[13px]" data-testid={`sensitive-staff-${p.name}`}>
                  <span className="font-bold text-ink">{p.name}</span>
                  <span className="ml-2 text-ink-3 tabular-nums">{p.count} 笔</span>
                  <span className="ml-2 text-[12.5px] text-ink-2">{p.kinds.map((k) => `${k.label} ${k.count}`).join(' · ')}</span>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </Card>
  );
}

function GroupRow({ g, date, open, onToggle }: { g: SensitiveOpGroup; date: string; open: boolean; onToggle: () => void }) {
  const noAmount = SENSITIVE_NO_AMOUNT.has(g.kind);
  const can = useCan();
  return (
    <li className="py-1.5" data-testid={`sensitive-group-${g.kind}`}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        title={sensitiveGroupText(g)}
        className="flex w-full items-baseline justify-between gap-3 rounded-sm text-left text-[13.5px] transition-colors hover:text-pine focus-visible:outline-2 focus-visible:outline-pine"
      >
        <span className="flex items-center gap-1 font-bold text-ink">
          <ChevronDown className={cn('size-3.5 shrink-0 text-ink-3 transition-transform duration-150', open ? '' : '-rotate-90')} />
          {g.label}
        </span>
        <span className="text-ink-3 tabular-nums">
          {g.count} 笔{noAmount ? '' : <Money cents={g.amount} className="ml-2 font-bold text-ink" />}
        </span>
      </button>
      {open && (
        <ul className="mt-1.5 mb-1 space-y-1 pl-5" data-testid={`sensitive-items-${g.kind}`}>
          {g.items.map((i, n) => (
            <li key={n} className="flex items-baseline gap-2 text-[12.5px] leading-relaxed text-ink-2">
              <span className="num shrink-0 text-ink-3">{i.at ? formatTime(i.at) : '—'}</span>
              <span className="min-w-0 flex-1">
                {i.docNo && <span className="num mr-1.5 text-ink-3">{i.docNo}</span>}
                {i.description}
                {i.memberId && can('member.read') && (
                  <Link to={`/crm?m=${i.memberId}`} className="ml-1.5 font-semibold text-pine hover:underline" data-testid="sensitive-member">
                    看会员
                  </Link>
                )}
              </span>
              {!noAmount && i.amount !== null && <Money cents={i.amount} className="shrink-0 text-ink" />}
            </li>
          ))}
          {/* 收银台改版 CX73：手工登记的电子支付每天导出（参考号、金额、收银员），和 POS、商户后台对账 */}
          {g.kind === 'manual_epay' && (
            <li>
              <button
                type="button"
                onClick={() => downloadUrl(`/api/reports/manual-epay/export?date=${date}`)}
                className="mt-1 inline-flex items-center gap-1 rounded-sm text-[12.5px] font-semibold text-pine hover:underline focus-visible:outline-2 focus-visible:outline-pine"
                data-testid="manual-epay-export"
              >
                <Download className="size-3.5" />
                导出这一天的手工电子支付（对账用）
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
