// 杯贴（8.2.30，docs/V8230_CASHIER.md 第 4 节，CM-21）：一单的饮品一杯一张——取餐号、品名、做法与备注、第几杯、手牌或桌号、下单时刻。
// 浏览器打印：贴纸打印机当普通打印机用。这台电脑设了标签纸（本机打印设置，店主 2026-12-10）的一杯一张标签、按标签的宽高排；
// 没设的照旧按 80mm 小票的宽度排、每张之间分页。厨房屏水吧的出品单上点「杯贴」。
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import type { CupLabels } from '@shared/dining';
import { labelTextScale } from '@shared/label-paper';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { LabelBox, PrintFrame, stamp } from './PrintFrame';
import { useLocalPrint } from './localPrint';

export function CupLabelsPrintPage() {
  const orderNo = useParams().orderNo ?? '';
  const session = useSession();
  const { labelPaper } = useLocalPrint();
  const q = useQuery({
    queryKey: ['print', 'cup-labels', orderNo],
    queryFn: () => api.get<CupLabels>(`/api/dining/cup-labels/${encodeURIComponent(orderNo)}`),
    enabled: orderNo.length > 0,
    refetchOnWindowFocus: false,
  });
  const d = q.data;
  const head = (dd: CupLabels) => (dd.pickupNo !== null ? `取餐号 A${String(dd.pickupNo).padStart(3, '0')}` : dd.where);
  const meta = (dd: CupLabels) => `${dd.pickupNo !== null && dd.where ? `${dd.where} · ` : ''}${stamp(dd.createdAt, session.timezone)} · ${dd.orderNo}`;
  if (labelPaper) {
    const t = labelTextScale(labelPaper);
    return (
      <PrintFrame title={`杯贴 ${orderNo}`} ready={!!d} error={q.error ? errorMessage(q.error) : null} paper={labelPaper}>
        {d &&
          d.labels.map((l) => (
            <LabelBox key={l.seq} paper={labelPaper} testId="print-cup-label">
              <p className="flex items-baseline justify-between gap-1 leading-tight">
                <span className="min-w-0 truncate font-bold" style={{ fontSize: t.big }}>
                  {head(d)}
                </span>
                <span className="num shrink-0" style={{ fontSize: t.sub }}>
                  {l.seq}/{d.total}
                </span>
              </p>
              <p className="mt-0.5 line-clamp-2 leading-snug font-bold" style={{ fontSize: t.main }}>
                {l.name}
              </p>
              {l.note && (
                <p className="line-clamp-2 leading-snug font-bold break-all" style={{ fontSize: t.sub }}>
                  {l.note}
                </p>
              )}
              <p className="mt-auto truncate leading-tight" style={{ fontSize: t.meta }}>
                {meta(d)}
              </p>
            </LabelBox>
          ))}
      </PrintFrame>
    );
  }
  return (
    <PrintFrame title={`杯贴 ${orderNo}`} ready={!!d} error={q.error ? errorMessage(q.error) : null}>
      {d && (
        <div data-testid="print-cup-labels">
          {d.labels.map((l) => (
            <div key={l.seq} className="break-after-page border-b border-dashed border-black py-2" data-testid="print-cup-label">
              <p className="flex items-baseline justify-between">
                <span className="text-[22px] font-bold">{head(d)}</span>
                <span className="num text-[13px]">
                  {l.seq}/{d.total}
                </span>
              </p>
              <p className="mt-1 text-[17px] leading-snug font-bold">{l.name}</p>
              {l.note && <p className="mt-0.5 text-[14px] font-bold break-all">{l.note}</p>}
              <p className="mt-1 text-[11px]">{meta(d)}</p>
            </div>
          ))}
        </div>
      )}
    </PrintFrame>
  );
}
