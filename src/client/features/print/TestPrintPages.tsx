// 本机打印的测试页（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：装好驱动、设好纸张以后，不用先开一张单子就能试打。
// 测试小票按 80mm 小票排（爱普生 TM-T83III 这类前台热敏机）；测试标签按这台电脑设的标签纸排两张（得力 GE231 这类标签机），
// 标签四边画一圈细框：框印全了、第二张从第二张标签的开头起，说明纸张尺寸与标签机的间隙定位都对。
import { stampTextOf } from '@shared/business-date';
import { touchillCup, supportsTouchillPaper } from '@shared/touchill-print';
import { TouchillLabel } from './TouchillLabel';
import { INSTANCE_LABELS } from '@shared/instance';
import { labelPaperText, labelTextScale } from '@shared/label-paper';
import { useSession } from '../../lib/session';
import { LabelBox, PrintedAt, PrintFrame, Row, Rule } from './PrintFrame';
import { TouchillBrandHead } from './TouchillSlip';
import { useLocalPrint } from './localPrint';

export function TestReceiptPrintPage() {
  const session = useSession();
  return (
    <PrintFrame receipt={{ template: 'test' }} title="测试小票" ready error={null}>
      <div data-testid="print-test-receipt">
        <TouchillBrandHead pill="打印测试" />
        <Rule />
        <Row left="门店" right={session.storeName} />
        <Row left="实例" right={INSTANCE_LABELS[session.instance] ?? INSTANCE_LABELS.unset} />
        <Row left="版本" right={session.version} />
        <Row left="打印方式" right="本机打印（浏览器）" />
        <Rule />
        <p>中文样张：柚子 yuzu 门店系统</p>
        <p>汤泉、助浴、水吧、餐厅、客房、钟房</p>
        <p>全角标点：，。、；：？！（）【】《》</p>
        <p className="num">数字字母：0123456789 ABCabc ¥1,234.50</p>
        <p className="mt-1 text-center text-[22px] font-bold">大字测试</p>
        <Rule />
        <p className="text-[11px]">两边的字都印全、没有被切掉，说明纸宽与边距设对了（驱动选 80mm 卷纸，浏览器边距「无」、缩放 100%）。</p>
        <PrintedAt />
      </div>
    </PrintFrame>
  );
}

export function TestLabelPrintPage() {
  const session = useSession();
  const { labelPaper, touchill } = useLocalPrint();
  const now = stampTextOf(new Date(), session.timezone);
  if (!labelPaper) {
    // 没设标签纸：照杯贴原来的样子，按 80mm 小票的宽度排一张
    return (
      <PrintFrame title="测试标签" ready error={null}>
        <div data-testid="print-test-label" className="border-b border-dashed border-black py-2">
          <p className="text-[22px] font-bold">测试标签</p>
          <p className="mt-1 text-[14px] font-bold">{session.storeName}</p>
          <p className="mt-1 text-[11px]">这台电脑还没设标签纸：按 80mm 小票的宽度排 · {now}</p>
        </div>
      </PrintFrame>
    );
  }
  if (touchill && supportsTouchillPaper(labelPaper)) {
    const data = {
      orderNo: 'TEST-0001',
      where: '手牌 B505',
      pickupNo: 1,
      createdAt: new Date().toISOString(),
      total: 2,
      labels: [
        { name: '老椰清补凉', note: '测试勿做', seq: 1 },
        { name: '冰美式', note: '测试勿做', seq: 2 },
      ],
    };
    return (
      <PrintFrame title="测试标签" ready error={null} paper={labelPaper}>
        {data.labels.map((item) => (
          <LabelBox key={item.seq} paper={labelPaper} bleed testId="print-test-label">
            <TouchillLabel layout={touchillCup(data, item, labelPaper, session.timezone)!} />
          </LabelBox>
        ))}
      </PrintFrame>
    );
  }
  const t = labelTextScale(labelPaper);
  return (
    <PrintFrame title="测试标签" ready error={null} paper={labelPaper}>
      {[1, 2].map((n) => (
        <LabelBox key={n} paper={labelPaper} testId="print-test-label">
          <div className="flex min-h-0 flex-1 flex-col border border-black px-1 py-0.5">
            <p className="flex items-baseline justify-between gap-1 leading-tight">
              <span className="font-bold" style={{ fontSize: t.big }}>
                测试标签
              </span>
              <span className="num shrink-0" style={{ fontSize: t.sub }}>
                {n}/2
              </span>
            </p>
            <p className="truncate leading-snug font-bold" style={{ fontSize: t.main }}>
              {session.storeName}
            </p>
            <p className="leading-snug" style={{ fontSize: t.sub }}>
              {labelPaperText(labelPaper)}
            </p>
            <p className="mt-auto truncate leading-tight" style={{ fontSize: t.meta }}>
              {session.instance !== 'prod' ? `${INSTANCE_LABELS[session.instance] ?? INSTANCE_LABELS.unset} · ` : ''}
              {now}
            </p>
          </div>
        </LabelBox>
      ))}
    </PrintFrame>
  );
}
