// 按模板汇总发券、用券、过期和作废情况。
import { useState } from 'react';
import { ISO_DATE } from '@shared/business-date';
import { COUPON_KIND_LABELS } from '@shared/coupons';
import { errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Money } from '../../components/Money';
import { Card, Notice, SectionTitle, Skeleton } from '../../components/ui';
import { useCouponStats } from '../coupons/queries';
import { CouponRange } from './CouponRange';

export function CouponStatsCard() {
  const session = useSession();
  const [range, setRange] = useState({ from: session.today, to: session.today });
  const valid = ISO_DATE.test(range.from) && ISO_DATE.test(range.to) && range.from <= range.to;
  const stats = useCouponStats(range.from, range.to, valid);
  const monthStart = `${session.today.slice(0, 8)}01`;
  const d = stats.data;
  return (
    <Card className="space-y-4 p-5" data-testid="coupon-stats">
      <SectionTitle>统计</SectionTitle>
      <div className="flex flex-wrap items-end gap-3">
        <CouponRange
          range={range}
          onChange={(patch) => setRange((r) => ({ ...r, ...patch }))}
          fromLabel="从"
          quick={[
            { key: 'today', label: '今天', from: session.today },
            { key: 'month', label: '本月', from: monthStart },
          ]}
          testId="coupon-stats"
        />
      </div>
      {!valid ? (
        <Notice tone="error" title="请填写正确的日期，开始日期不能晚于结束日期" />
      ) : stats.error ? (
        <Notice tone="error" title={errorMessage(stats.error)} />
      ) : !d ? (
        <Skeleton className="h-40" />
      ) : d.rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3" data-testid="coupon-stats-empty">
          {d.from === d.to ? d.from : `${d.from} 至 ${d.to}`} 没有发券、用券、过期或作废
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[600px] text-[13px]" data-testid="coupon-stats-table">
            <thead className="bg-paper-2/70 text-[12px] font-bold text-ink-3">
              <tr>
                <th className="px-3 py-2 text-left">券</th>
                <th className="px-3 py-2 text-right">发券（张）</th>
                <th className="px-3 py-2 text-right">用券（张）</th>
                <th className="px-3 py-2 text-right">抵扣金额</th>
                <th className="px-3 py-2 text-right">过期（张）</th>
                <th className="px-3 py-2 text-right">作废（张）</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/70">
              {d.rows.map((r) => (
                <tr key={r.templateId} data-testid={`coupon-stats-row-${r.templateId}`}>
                  <td className="px-3 py-2">
                    <span className="font-semibold text-ink">{r.name}</span> <span className="text-[12px] text-ink-3">{COUPON_KIND_LABELS[r.kind]}</span>
                  </td>
                  <td className="num px-3 py-2 text-right">{r.issued}</td>
                  <td className="num px-3 py-2 text-right">{r.used}</td>
                  <td className="px-3 py-2 text-right">
                    <Money cents={r.usedAmount} />
                  </td>
                  <td className="num px-3 py-2 text-right">{r.expired}</td>
                  <td className="num px-3 py-2 text-right">{r.voided}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-line bg-paper-2/40 font-bold" data-testid="coupon-stats-totals">
              <tr>
                <td className="px-3 py-2">合计</td>
                <td className="num px-3 py-2 text-right">{d.totals.issued}</td>
                <td className="num px-3 py-2 text-right">{d.totals.used}</td>
                <td className="px-3 py-2 text-right">
                  <Money cents={d.totals.usedAmount} />
                </td>
                <td className="num px-3 py-2 text-right">{d.totals.expired}</td>
                <td className="num px-3 py-2 text-right">{d.totals.voided}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="text-[12px] leading-relaxed text-ink-3">
        按营业日：发券按发券的那一天；用券按结账的那一天，反结账退回的冲减（张数与金额）；过期是有效期最后一天在这段时间里、到今天还没用的；作废按作废的那一天。
      </p>
    </Card>
  );
}
