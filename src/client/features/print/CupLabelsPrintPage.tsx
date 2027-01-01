// 杯贴（8.2.30，docs/V8230_CASHIER.md 第 4 节，CM-21）：一单的饮品一杯一张——取餐号、品名、做法与备注、第几杯、手牌或桌号、下单时刻。
// 浏览器打印：贴纸打印机当普通打印机用。这台电脑设了标签纸（本机打印设置，店主 2026-12-10）的一杯一张标签、按标签的宽高排；
// 没设的照旧按 80mm 小票的宽度排、每张之间分页。厨房屏水吧的出品单上点「杯贴」。
// 服务器直连（店主 2026-12-12，docs/HARDWARE.md 第 11.3 节）：打印方式是「服务器直连」、后台登记了标签打印机时，多一个「打到标签机」，
// 由服务器直接发到标签机（这台电脑不用装驱动）。带 ?auto=1（水吧 F7）时直接打到本机记过的那台（只有一台就是那台），打成了关掉窗口；
// 没登记标签机的照旧调浏览器打印。
import { stampTextOf } from '@shared/business-date';
import { labelType, cupFields } from '@shared/print-design';
import { PaperCanvas } from '../print-design/PaperCanvas';
import { touchillCup, cupDestination } from '@shared/touchill-print';
import { TouchillLabel } from './TouchillLabel';
import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router';
import type { CupLabels } from '@shared/dining';
import type { DeviceJob } from '@shared/devices';
import { labelTextScale } from '@shared/label-paper';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { NetPrintButton, printersQuery } from './NetPrintButton';
import { LabelBox, PrintFrame } from './PrintFrame';
import { useLocalPrint } from './localPrint';

export function CupLabelsPrintPage() {
  const orderNo = useParams().orderNo ?? '';
  const session = useSession();
  const can = useCan();
  const { labelPaper, touchill } = useLocalPrint();
  const [params, setParams] = useSearchParams();
  // 打开时带没带 ?auto=1（打完会去掉，刷新不再打一遍）
  const autoAtOpen = useRef(params.has('auto')).current;
  const q = useQuery({
    queryKey: ['print', 'cup-labels', orderNo],
    queryFn: () => api.get<CupLabels>(`/api/dining/cup-labels/${encodeURIComponent(orderNo)}`),
    enabled: orderNo.length > 0,
    refetchOnWindowFocus: false,
  });
  const d = q.data;
  const server = can('print.network') && session.rules.printMode === 'network';
  const labelPrinters = useQuery({ ...printersQuery('label_printer'), enabled: server });
  const hasLabelPrinter = (labelPrinters.data?.length ?? 0) > 0;
  // 浏览器自动打印：不是服务器直连，或者读完了没有标签机（读不到的也照旧用浏览器）
  const browserAuto = !server || labelPrinters.isError || (labelPrinters.isSuccess && !hasLabelPrinter);
  const onServerDone = (job: DeviceJob | null) => {
    if (params.has('auto'))
      setParams(
        (p) => {
          p.delete('auto');
          return p;
        },
        { replace: true },
      );
    if (job?.status === 'done' && autoAtOpen && window.opener) setTimeout(() => window.close(), 1_200);
  };
  const actions =
    server && hasLabelPrinter && d ? (
      <NetPrintButton doc={{ type: 'cup_labels', orderNo: d.orderNo }} docName={`杯贴 ${d.orderNo}`} auto={autoAtOpen} onDone={onServerDone} testId="cup-labels-netprint" />
    ) : null;
  const frame = { title: `杯贴 ${orderNo}`, ready: !!d, error: q.error ? errorMessage(q.error) : null, actions, autoPrint: browserAuto };
  const head = (dd: CupLabels) => (touchill && labelPaper ? cupDestination(dd).head : dd.pickupNo !== null ? `取餐号 A${String(dd.pickupNo).padStart(3, '0')}` : dd.where);
  const meta = (dd: CupLabels) => `${dd.pickupNo !== null && dd.where ? `${dd.where} · ` : ''}${stampTextOf(dd.createdAt, session.timezone)} · ${dd.orderNo}`;
  if (labelPaper) {
    if (d) {
      const type = labelType(labelPaper.widthMm, labelPaper.heightMm);
      const custom = type ? d.prints?.[type] : undefined;
      if (custom || touchill) {
        const pages = d.labels.map((item) => touchillCup(d, item, labelPaper, session.timezone));
        if (custom || pages.every((layout) => layout !== null))
          return (
            <PrintFrame {...frame} paper={labelPaper}>
              {d.labels.map((item, index) => (
                <LabelBox key={index} paper={labelPaper} bleed testId="print-cup-label">
                  {custom ? (
                    <PaperCanvas layout={custom} values={cupFields(d, item, session.timezone, custom.type)} fallback={pages[index] ? <TouchillLabel layout={pages[index]!} /> : undefined} />
                  ) : (
                    <TouchillLabel layout={pages[index]!} />
                  )}
                </LabelBox>
              ))}
            </PrintFrame>
          );
      }
    }
    const t = labelTextScale(labelPaper);
    return (
      <PrintFrame {...frame} paper={labelPaper}>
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
    <PrintFrame {...frame}>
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
