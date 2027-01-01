import { useCallback, useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Printer } from 'lucide-react';
import { stampTextOf } from '@shared/business-date';
import { LABEL_PADDING_MM, labelPaperText, type LabelPaper } from '@shared/label-paper';
import { formatYuan } from '@shared/money';
import { useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { Button } from '../../components/ui';
import { renderPaperToMonoSlips } from './domToMonoBitmap';
import { hasReceiptPrinter, printReceipt, type Receipt } from './receiptPrinter';
import { useLocalPrint } from './localPrint';
import { isMacDesktopBrowser, printSlipsToMacUsb, probeMacUsbReady } from './macUsbClient';

// 80mm 热敏打印（R1.3）：纸宽 80mm，可打印宽度约 72mm，用浏览器打印（@media print）。
// 打印页在新窗口打开（带 ?auto=1 时读到数据后自动调出打印、打完关闭）；屏幕上显示一张纸的预览。
// 热敏纸只打黑色：打印页一律用黑字，不用灰色。打印时 72mm 的内容在纸上居中：驱动按 80mm 报纸宽时两边各留 4mm，按 72mm 报时正好占满。

export const yuan = formatYuan;

/**
 * 打印页外框。paper 默认 80mm 热敏小票；a4 用于日结单（办公打印机或存成 PDF，页边距 12mm）；
 * 给标签纸尺寸（店主 2026-12-10，本机打印设置）时一张标签一页，里面用 LabelBox 排。
 * 全局样式把打印页边距设为 0（热敏机），A4 的页边距、标签的页面尺寸在这里另外声明，后声明的生效。
 * actions：「打印」旁边多放的按钮（杯贴的「打到标签机」）；autoPrint 为 false 时 ?auto=1 也不调浏览器打印（杯贴由服务器直接打的时候）。
 */
export function PrintFrame({
  title,
  ready,
  error,
  children,
  paper = '80mm',
  actions,
  autoPrint = true,
  receipt,
}: {
  title: string;
  ready: boolean;
  error: string | null;
  children: ReactNode;
  paper?: '80mm' | 'a4' | LabelPaper;
  actions?: ReactNode;
  autoPrint?: boolean;
  receipt?: Receipt;
}) {
  const a4 = paper === 'a4';
  const label = typeof paper === 'object' ? paper : null;
  const { macUsbMode, macUsbUrl } = useLocalPrint();
  const shouldAutoProbe = !a4 && !label && macUsbMode === 'auto' && isMacDesktopBrowser();
  const [autoProbe, setAutoProbe] = useState<'idle' | 'probing' | 'ready' | 'none'>(() => (shouldAutoProbe ? 'probing' : 'idle'));
  const useMacUsb = !a4 && !label && (macUsbMode === 'on' || (macUsbMode === 'auto' && autoProbe === 'ready'));
  const waitingAutoProbe = shouldAutoProbe && autoProbe === 'probing';
  const [params] = useSearchParams();
  const auto = params.has('auto') && autoPrint;
  const silent = params.has('silent');
  const silentId = params.get('silentId') ?? '';
  const session = useSession();
  const direct = !!receipt && !silent && !a4 && !label && hasReceiptPrinter();
  const popup = typeof window !== 'undefined' && window.opener !== null;
  const paperRef = useRef<HTMLDivElement>(null);
  const autoFiredRef = useRef(false);
  const silentPostedRef = useRef(false);
  const [usbBusy, setUsbBusy] = useState(false);
  const [usbMessage, setUsbMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const postSilentResult = useCallback(
    (payload: { ok: boolean; printed?: number; error?: string; reason?: string }) => {
      if (!silent || silentPostedRef.current || typeof window === 'undefined') return;
      silentPostedRef.current = true;
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'yuzu:silent-print', id: silentId, ...payload }, window.location.origin);
      }
    },
    [silent, silentId],
  );

  useEffect(() => {
    if (!shouldAutoProbe) {
      setAutoProbe('idle');
      return;
    }
    let cancelled = false;
    setAutoProbe('probing');
    void probeMacUsbReady(macUsbUrl).then((res) => {
      if (!cancelled) setAutoProbe(res ? 'ready' : 'none');
    });
    return () => {
      cancelled = true;
    };
  }, [shouldAutoProbe, macUsbUrl]);

  const printDirect = useCallback(
    async (closeAfter: boolean) => {
      if (!receipt) return;
      setUsbBusy(true);
      setUsbMessage(null);
      try {
        await printReceipt(receipt, session);
        setUsbMessage({ tone: 'ok', text: '小票已发送，请核对出纸' });
        if (closeAfter && window.opener) window.close();
      } catch (err) {
        setUsbMessage({ tone: 'error', text: err instanceof Error ? err.message : '发送失败，请检查打印机' });
      } finally {
        setUsbBusy(false);
      }
    },
    [receipt, session],
  );

  const autoPrintDirect = useEffectEvent(() => printDirect(true));

  const printViaMacUsb = useCallback(
    async (closeAfter: boolean) => {
      const el = paperRef.current;
      if (!el) return;
      setUsbBusy(true);
      setUsbMessage(null);
      try {
        const slips = await renderPaperToMonoSlips(el);
        const res = await printSlipsToMacUsb(macUsbUrl, slips);
        setUsbMessage({ tone: 'ok', text: `已通过 USB 直连打印 ${res.printed} 张（自适应半切）` });
        postSilentResult({ ok: true, printed: res.printed });
        if (closeAfter && window.opener) setTimeout(() => window.close(), 350);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'USB 直连打印失败';
        setUsbMessage({ tone: 'error', text: msg });
        postSilentResult({ ok: false, error: msg });
      } finally {
        setUsbBusy(false);
      }
    },
    [macUsbUrl, postSilentResult],
  );

  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => {
    if (silent && error) {
      postSilentResult({ ok: false, error });
      return;
    }
    if (!auto || !ready || waitingAutoProbe) return;
    if (autoFiredRef.current) return;
    if (direct || useMacUsb) {
      autoFiredRef.current = true;
      if (direct) void autoPrintDirect();
      else void printViaMacUsb(!silent);
      return;
    }
    if (silent) {
      postSilentResult({ ok: false, reason: 'no_usb' });
      return;
    }
    let cancelled = false;
    const done = () => {
      if (window.opener) window.close();
    };
    window.addEventListener('afterprint', done);
    // 等字体加载完再打印，避免打出来的字形与预览不同
    void document.fonts.ready.then(() => {
      if (!cancelled) window.print();
    });
    return () => {
      cancelled = true;
      window.removeEventListener('afterprint', done);
    };
  }, [auto, ready, error, waitingAutoProbe, useMacUsb, silent, printViaMacUsb, postSilentResult, direct]);

  return (
    <div className="min-h-dvh bg-paper-2 py-6 print:min-h-0 print:bg-white print:py-0">
      {a4 && <style>{'@media print { @page { size: A4 portrait; margin: 12mm; } }'}</style>}
      {label && <style>{`@media print { @page { size: ${label.widthMm}mm ${label.heightMm}mm; margin: 0; } }`}</style>}
      <div className={cn('mx-auto mb-4 flex max-w-full flex-wrap items-center gap-2 px-2 print:hidden', a4 ? 'w-[210mm]' : 'w-[80mm]')}>
        <Button
          variant="primary"
          icon={<Printer className="size-4" />}
          loading={usbBusy}
          disabled={!ready || !!error}
          onClick={() => (direct ? void printDirect(false) : useMacUsb ? void printViaMacUsb(false) : window.print())}
          data-testid="print-now"
        >
          {direct || useMacUsb ? 'USB 直连打印' : '打印'}
        </Button>
        {(direct || useMacUsb) && (
          <Button variant="ghost" disabled={!ready || usbBusy} onClick={() => window.print()} data-testid="print-browser-fallback">
            {direct ? '改用系统打印' : '浏览器打印'}
          </Button>
        )}
        {actions}
        <Button variant="ghost" onClick={() => (popup ? window.close() : window.history.back())}>
          {popup ? '关闭' : '返回'}
        </Button>
        {usbMessage && (
          <p
            className={cn('w-full text-[12px] font-medium', usbMessage.tone === 'error' ? 'text-clay' : 'text-pine')}
            role={usbMessage.tone === 'error' ? 'alert' : 'status'}
            data-testid={direct ? 'usb-print-status' : 'mac-usb-print-status'}
          >
            {usbMessage.text}
          </p>
        )}
        <p className="w-full text-[12px] text-ink-3">
          {a4 ? (
            '打印机选 A4 纸的办公打印机（或「存储为 PDF」），边距用默认，缩放 100%。'
          ) : label ? (
            <>
              标签纸 {labelPaperText(label)}（这台电脑的设置，
              <Link className="font-semibold text-pine underline" to="/print/setup" data-testid="print-label-setup">
                改
              </Link>
              ）。打印机选标签机，驱动里的纸张也设成这个尺寸，边距选「无」，缩放 100%。
            </>
          ) : direct ? (
            <>
              USB 使用 80 mm 文字小票。
              <Link className="font-semibold text-pine underline" to="/print/setup">
                本机打印设置
              </Link>
            </>
          ) : useMacUsb ? (
            <>
              {macUsbMode === 'auto' ? '已自动检测到 Mac USB 小票机' : '已开启 Mac USB 直连'}（576 点宽黑白位图 + GS V B 0 自适应半切，不走 macOS 打印队列，
              <Link className="font-semibold text-pine underline" to="/print/setup" data-testid="print-mac-usb-setup">
                改
              </Link>
              ）。
            </>
          ) : (
            '打印机选前台的 80mm 热敏机，边距选「无」，缩放 100%。'
          )}
        </p>
      </div>
      {label ? (
        <div data-testid="print-paper" data-label-paper={`${label.widthMm}x${label.heightMm}`} className="mx-auto flex flex-col items-center gap-3 text-black print:block print:gap-0">
          {error ? <p className="bg-white p-3 font-bold">{error}</p> : ready ? children : <p className="bg-white p-3">正在读取…</p>}
        </div>
      ) : (
        <div
          ref={paperRef}
          data-testid="print-paper"
          className={cn(
            'mx-auto bg-white text-black shadow-[0_1px_3px_rgba(0,0,0,0.15)] print:my-0 print:px-0 print:py-0 print:shadow-none',
            a4 ? 'w-[210mm] max-w-full px-[12mm] py-[12mm] text-[12px] leading-[1.5] print:w-auto print:max-w-none' : 'w-[80mm] px-[4mm] py-[5mm] text-[12px] leading-[1.45] print:w-[72mm]',
          )}
        >
          {error ? <p className="font-bold">{error}</p> : ready ? children : <p>正在读取…</p>}
        </div>
      )}
    </div>
  );
}

/** 左右两端对齐的一行：左边说明，右边金额或取值 */
export function Row({ left, right, strong, big }: { left: ReactNode; right: ReactNode; strong?: boolean; big?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-2', strong && 'font-bold', big && 'text-[15px] font-bold')}>
      <span className="min-w-0 break-all">{left}</span>
      <span className="num shrink-0 text-right">{right}</span>
    </div>
  );
}

export function Rule({ double }: { double?: boolean }) {
  return <hr className={cn('my-1.5 border-0 border-t border-black', double ? 'border-double border-t-[3px]' : 'border-dashed')} />;
}

/** 签字栏：留出手写的空白 */
export function SignLine({ label, name }: { label: string; name?: string | null }) {
  return (
    <div className="mt-2">
      <p>
        {label}：{name ?? ''}
      </p>
      <div className="mt-7 border-b border-black" />
    </div>
  );
}

export function PrintedAt() {
  const session = useSession();
  return <p className="mt-3 text-center text-[11px]">打印时间 {stampTextOf(new Date(), session.timezone)}</p>;
}

/**
 * 一张标签（店主 2026-12-10）：正好一页（按标签纸的宽高，四边留一点白），印不下的裁掉，不跑到下一张。
 * 高度比标签少 0.3mm：浏览器换算毫米有零头，正好等高时偶尔多出一张白页。最后一张后面不分页。
 */
export function LabelBox({ paper, children, className, testId, bleed }: { bleed?: boolean; paper: LabelPaper; children: ReactNode; className?: string; testId?: string }) {
  const style: CSSProperties = { width: `${paper.widthMm}mm`, height: `${paper.heightMm - 0.3}mm`, padding: bleed ? 0 : `${LABEL_PADDING_MM}mm` };
  return (
    <div
      style={style}
      className={cn(
        'box-border flex flex-col overflow-hidden bg-white text-black shadow-[0_1px_3px_rgba(0,0,0,0.15)] break-inside-avoid print:shadow-none [&:not(:last-child)]:break-after-page',
        className,
      )}
      data-testid={testId}
    >
      {children}
    </div>
  );
}
