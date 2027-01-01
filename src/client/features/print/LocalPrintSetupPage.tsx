// 本机打印设置（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：这台电脑接的打印机怎么打——小票机试打、标签机的标签纸尺寸、资产标签的排版。
// 「打印方式」是「本机打印」（默认，店主 2026-11-10）时各台电脑用浏览器打到自己接的打印机，所以设置记在这台电脑的浏览器里。
// 从账号菜单「本机打印」、门店「设备」页、标签打印页上的「改」进来；不要权限（只影响这台电脑怎么排版）。
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowLeft, Check, Copy, Download, Printer, Tag, Usb } from 'lucide-react';
import { LABEL_PAPER_LIMITS, LABEL_PAPER_PRESETS, labelPaperError, labelPaperText, parseLabelPaper, sameLabelPaper } from '@shared/label-paper';
import { MAC_USB_PRINT_DEFAULT_URL, type AutoPrintRoomMode, type MacUsbReceiptMode } from '@shared/mac-usb-print';
import { useSession } from '../../lib/session';
import { Button, Card, Field, Input, Notice, Options, Segmented, Select } from '../../components/ui';
import { localPrintActions, openPrintWindow, useLocalPrint } from './localPrint';
import { checkMacUsbPrinter, isMacDesktopBrowser, isSafariBrowser, printTestToMacUsb, probeMacUsbReady } from './macUsbClient';
import { androidUsb } from './webUsb';
import { UsbPrinterSettings } from './UsbPrinterSettings';

const narrowOptions = 'max-sm:w-full max-sm:[&>button]:h-auto max-sm:[&>button]:min-h-11 max-sm:[&>button]:px-1 max-sm:[&>button]:whitespace-normal';
const keyOf = (p: { widthMm: number; heightMm: number }) => `${p.widthMm}x${p.heightMm}`;

export function LocalPrintSetupPage() {
  const navigate = useNavigate();
  const session = useSession();
  const { labelPaper, assetLayout, touchill, hideRoomPrice, macUsbMode, macUsbUrl, autoPrintRoom } = useLocalPrint();
  const preset = labelPaper ? LABEL_PAPER_PRESETS.find((p) => sameLabelPaper(p, labelPaper)) : undefined;
  const [custom, setCustom] = useState(!!labelPaper && !preset);
  const [w, setW] = useState(labelPaper ? String(labelPaper.widthMm) : '50');
  const [h, setH] = useState(labelPaper ? String(labelPaper.heightMm) : '30');
  const [error, setError] = useState<string | null>(null);
  const [usbUrlDraft, setUsbUrlDraft] = useState(macUsbUrl);
  const [usbBusy, setUsbBusy] = useState(false);
  const [usbStatus, setUsbStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const selectValue = custom ? 'custom' : labelPaper ? keyOf(labelPaper) : 'none';
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://sys.yuzusystem.xyz';
  const originArg = currentOrigin && currentOrigin !== 'https://sys.yuzusystem.xyz' ? ` --origin ${currentOrigin}` : '';
  const installCmd = `curl -fsSL ${currentOrigin}/tools/install-mac-usb-printer.sh -o /tmp/yuzu-mac-print.sh && bash /tmp/yuzu-mac-print.sh${originArg}`;
  const isSafari = isSafariBrowser();

  useEffect(() => {
    setUsbUrlDraft(macUsbUrl);
  }, [macUsbUrl]);

  useEffect(() => {
    if (macUsbMode === 'off' || !isMacDesktopBrowser()) return;
    let cancelled = false;
    void probeMacUsbReady(macUsbUrl, { force: true, timeoutMs: 1_200 }).then((res) => {
      if (cancelled || !res?.printer) return;
      const name = [res.printer.manufacturer, res.printer.product].filter(Boolean).join(' ') || 'EPSON 小票机';
      setUsbStatus(
        (prev) =>
          prev ?? {
            tone: 'ok',
            text: `已自动检测到本机服务：${name}（VID ${res.printer!.vid} / PID ${res.printer!.pid}，端点 ${res.printer!.endpointOut}${res.printer!.serial ? `，序列号 ${res.printer!.serial}` : ''}）`,
          },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [macUsbMode, macUsbUrl]);

  const handleCopyInstallCmd = async () => {
    try {
      await navigator.clipboard.writeText(installCmd);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2_000);
    } catch {
      /* 非 HTTPS 或权限受限时用户可手动复制下方命令 */
    }
  };

  const saveMacUsbUrl = (): string | null => {
    const saved = localPrintActions.setMacUsbUrl(usbUrlDraft);
    if (!saved) {
      setUsbStatus({ tone: 'error', text: `仅支持本机回环地址（如 ${MAC_USB_PRINT_DEFAULT_URL}）` });
      return null;
    }
    setUsbUrlDraft(saved);
    return saved;
  };

  const handleCheckMacUsb = async () => {
    const url = saveMacUsbUrl();
    if (!url) return;
    setUsbBusy(true);
    setUsbStatus(null);
    try {
      const res = await checkMacUsbPrinter(url);
      if (res.connected && res.printer) {
        const name = [res.printer.manufacturer, res.printer.product].filter(Boolean).join(' ') || 'EPSON 小票机';
        setUsbStatus({
          tone: 'ok',
          text: `已连接：${name}（VID ${res.printer.vid} / PID ${res.printer.pid}，端点 ${res.printer.endpointOut}${res.printer.serial ? `，序列号 ${res.printer.serial}` : ''}）`,
        });
      } else {
        setUsbStatus({ tone: 'error', text: res.error || '本机打印服务在线，但未检测到 VID 0x04B8 的 USB 小票打印机' });
      }
    } catch (err) {
      setUsbStatus({ tone: 'error', text: err instanceof Error ? err.message : '检测失败' });
    } finally {
      setUsbBusy(false);
    }
  };

  const handleTestMacUsb = async (kind: 'short' | 'long') => {
    const url = saveMacUsbUrl();
    if (!url) return;
    setUsbBusy(true);
    setUsbStatus(null);
    try {
      const res = await printTestToMacUsb(url, kind);
      setUsbStatus({
        tone: 'ok',
        text: `${kind === 'short' ? '短单' : '长单'}已发送（${res.width}×${res.height} 点，${res.bytesWritten} 字节，末尾自动半切）`,
      });
    } catch (err) {
      setUsbStatus({ tone: 'error', text: err instanceof Error ? err.message : '试打失败' });
    } finally {
      setUsbBusy(false);
    }
  };

  const choose = (v: string) => {
    setError(null);
    if (v === 'custom') {
      setCustom(true);
      return;
    }
    setCustom(false);
    if (v === 'none') {
      localPrintActions.setLabelPaper(null);
      localPrintActions.setAssetLayout('a4');
      return;
    }
    const p = LABEL_PAPER_PRESETS.find((x) => keyOf(x) === v) ?? null;
    localPrintActions.setLabelPaper(p);
    if (p) {
      setW(String(p.widthMm));
      setH(String(p.heightMm));
    }
  };
  const saveCustom = () => {
    const err = labelPaperError(w, h);
    setError(err);
    if (err) return;
    localPrintActions.setLabelPaper(parseLabelPaper({ widthMm: w, heightMm: h }));
  };

  return (
    <div className="min-h-dvh bg-paper px-4 py-6" data-testid="local-print-setup">
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}>
            返回
          </Button>
          <div className="min-w-0">
            <h1 className="text-[18px] font-bold">本机打印</h1>
            <p className="text-[12.5px] text-ink-3">这台电脑接的打印机怎么打。设置记在这台电脑的浏览器里，别的电脑不受影响。</p>
          </div>
        </div>

        {androidUsb() && <UsbPrinterSettings />}
        <Card className="space-y-3 p-4">
          <Field label="浏览器打印样式">
            <Select
              value={touchill ? 'touchill' : 'standard'}
              onChange={(event) => {
                const selected = event.target.value === 'touchill';
                localPrintActions.setTouchill(selected);
                if (selected && !labelPaper) {
                  localPrintActions.setLabelPaper({ widthMm: 40, heightMm: 30 });
                  setCustom(false);
                  setW('40');
                  setH('30');
                }
              }}
            >
              <option value="standard">通用</option>
              <option value="touchill">汤崎 · 极简高定版（全店票据与 C 款杯贴）</option>
            </Select>
          </Field>
          <p className="text-[12.5px] text-ink-3">杯贴支持 40×30 和 50×70 毫米，发布饮品资料后显示对应二维码。服务器直连请在后台设备里单独选打印样式。</p>
          <label className="flex cursor-pointer items-center gap-2 pt-1 text-[13px] text-ink-2">
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-pine)]"
              checked={hideRoomPrice}
              onChange={(e) => localPrintActions.setHideRoomPrice(e.target.checked)}
              data-testid="local-print-hide-room-price"
            />
            <span>康美开房单隐藏项目参考价（仅印房号、手牌、项目、技师与备注，适合直接挂门夹）</span>
          </label>
        </Card>
        <Card className="space-y-3 p-4" data-testid="local-print-receipt">
          <h2 className="text-[15px] font-bold">小票（80mm 热敏机）</h2>
          <p className="text-[13px] text-ink-2">
            爱普生 TM-T83III 这类前台小票机：Windows 装好厂家驱动后在 Chrome 里选 80mm 卷纸、边距「无」、缩放 100%；macOS 默认「自动检测」PyUSB 直连——只需在接了小票机的 Mac
            上执行一次一键安装命令，此后打 80mm 小票自动输出 576 点宽位图并由打印机自适应半切，彻底避免固定纸高与长单分页断开，无需在网页里手工开关。
          </p>
          {isSafari && (
            <Notice tone="warning" title="当前使用 Safari（或 Safari 添加到程序坞）" data-testid="local-print-safari-notice">
              苹果 Safari 会拦截 HTTPS 门店系统访问本机 <code className="font-mono">http://127.0.0.1:17891</code> 打印服务。接了 TM-T83III 小票机的 Mac 请改用 <b>Chrome 或 Edge</b>{' '}
              打开门店系统，再点地址栏右侧「安装柚子」放到程序坞即可（不接 USB 小票机的 Mac 照旧可用 Safari）。
            </Notice>
          )}
          <div className="space-y-1.5" data-testid="local-print-mac-usb-mode">
            <p className="text-[12.5px] font-medium text-ink">Mac USB 小票直连（PyUSB 576 点宽位图 + GS V B 0 自适应半切）</p>
            <Segmented<MacUsbReceiptMode>
              className={narrowOptions}
              ariaLabel="Mac USB 小票直连模式"
              value={macUsbMode}
              onChange={(v) => localPrintActions.setMacUsbMode(v)}
              options={[
                { value: 'auto', label: '自动检测（推荐）' },
                { value: 'on', label: '始终直连' },
                { value: 'off', label: '关闭（浏览器打印）' },
              ]}
            />
            <p className="text-[12px] text-ink-3">
              {macUsbMode === 'auto'
                ? 'Mac 上检测到本机打印服务在线时自动走 USB 自适应半切；没接小票机或 Windows / iPad 自动走普通打印，零配置。'
                : macUsbMode === 'on'
                  ? '强制走 Mac 本机 USB 直连打印（服务未启动时会提示报错，不再静默回退到浏览器打印）。'
                  : '已关闭 Mac USB 直连，全部小票按浏览器打印对话框输出。'}
            </p>
          </div>
          {macUsbMode !== 'off' && (
            <div className="space-y-2.5 rounded-lg border border-line bg-paper p-3" data-testid="local-print-mac-usb-panel">
              <div className="space-y-1.5 text-[12px] text-ink-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium text-ink">一键安装并开机自启（仅接 USB 小票机的 Mac 在「终端」执行一次即可）：</p>
                  <Button
                    variant="ghost"
                    icon={copiedCmd ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                    onClick={() => void handleCopyInstallCmd()}
                    data-testid="local-print-mac-usb-copy"
                  >
                    {copiedCmd ? '已复制命令' : '复制一键命令'}
                  </Button>
                </div>
                <p className="overflow-x-auto rounded bg-paper-2 px-2 py-1.5 font-mono text-[11px] text-ink" data-testid="local-print-mac-usb-install-cmd">
                  {installCmd}
                </p>
                <p>
                  脚本自动检查 <code className="font-mono">pyusb</code> + <code className="font-mono">libusb-package</code>、清理残留 TM-T83III CUPS 队列、写入开机自启（固定监听本机{' '}
                  <code className="font-mono">{MAC_USB_PRINT_DEFAULT_URL}</code>，不会随 Wi-Fi/局域网 IP 变化）并打一张验收短单。
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="本机打印服务地址" hint="固定为本机回环地址，无需修改" className="min-w-56 flex-1">
                  <Input
                    value={usbUrlDraft}
                    onChange={(e) => setUsbUrlDraft(e.target.value)}
                    onBlur={() => void saveMacUsbUrl()}
                    placeholder={MAC_USB_PRINT_DEFAULT_URL}
                    data-testid="local-print-mac-usb-url"
                  />
                </Field>
                <Button variant="ghost" icon={<Usb className="size-4" />} loading={usbBusy} onClick={() => void handleCheckMacUsb()} data-testid="local-print-mac-usb-check">
                  检测连接
                </Button>
                <Button variant="ghost" loading={usbBusy} onClick={() => void handleTestMacUsb('short')} data-testid="local-print-mac-usb-test-short">
                  试打短单
                </Button>
                <Button variant="ghost" loading={usbBusy} onClick={() => void handleTestMacUsb('long')} data-testid="local-print-mac-usb-test-long">
                  试打长单
                </Button>
              </div>
              {usbStatus && (
                <p
                  className={usbStatus.tone === 'error' ? 'text-[12.5px] font-medium text-clay' : 'text-[12.5px] font-medium text-pine'}
                  role={usbStatus.tone === 'error' ? 'alert' : 'status'}
                  data-testid="local-print-mac-usb-status"
                >
                  {usbStatus.text}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-4 text-[12px]">
                <a className="inline-flex items-center gap-1 font-semibold text-pine underline" href="/tools/install-mac-usb-printer.sh" download data-testid="local-print-mac-usb-installer-download">
                  <Download className="size-3.5" />
                  下载一键安装脚本（install-mac-usb-printer.sh）
                </a>
                <a className="inline-flex items-center gap-1 font-semibold text-pine underline" href="/tools/mac-usb-receipt-printer.py" download data-testid="local-print-mac-usb-download">
                  <Download className="size-3.5" />
                  下载打印服务脚本（mac-usb-receipt-printer.py）
                </a>
              </div>
            </div>
          )}
          <div className="space-y-1.5 border-t border-line pt-3" data-testid="local-print-auto-room">
            <p className="text-[12.5px] font-medium text-ink">康美开房与排队成功自动出单</p>
            <Segmented<AutoPrintRoomMode>
              className={narrowOptions}
              ariaLabel="康美开房与排队成功自动出单"
              value={autoPrintRoom}
              onChange={(v) => localPrintActions.setAutoPrintRoom(v)}
              options={[
                { value: 'auto', label: '自动静默出单（推荐）' },
                { value: 'popup', label: '弹窗打印' },
                { value: 'off', label: '关闭' },
              ]}
            />
            <p className="text-[12px] text-ink-3">
              {autoPrintRoom === 'auto'
                ? '开房成功（康美派钟、项目安排、棋牌/包房开房、只开房）或排队等房成功后，检测到本机接了 Mac USB 小票机自动后台静默出单，不弹窗、不抢光标；没接小票机的电脑或 iPad 不会弹出打印框。'
                : autoPrintRoom === 'popup'
                  ? '开房或排队成功后自动打开打印窗口（适合 Windows 接小票机，请在浏览器允许本站弹窗）。'
                  : '已关闭自动出单，仅在手动点「打房单」「打印排队凭条」时出单。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button icon={<Printer className="size-4" />} onClick={() => openPrintWindow('/print/test-receipt?auto=1')} data-testid="local-print-test-receipt">
              打印测试小票
            </Button>
          </div>
        </Card>

        <Card className="space-y-3 p-4" data-testid="local-print-label">
          <h2 className="text-[15px] font-bold">标签纸（标签机）</h2>
          <Field label="这台电脑的标签纸" hint="杯贴、测试标签按它排：一张标签一页。没设的照旧按 80mm 小票的宽度连着排（标签机当小票机用）。">
            <Select value={selectValue} onChange={(e) => choose(e.target.value)} data-testid="local-print-label-paper">
              <option value="none">没设（按 80mm 小票的宽度连着排）</option>
              <Options of={LABEL_PAPER_PRESETS} value={(p) => keyOf(p)} label={(p) => labelPaperText(p)} />
              <option value="custom">自定义尺寸…</option>
            </Select>
          </Field>
          {custom && (
            <div className="flex flex-wrap items-end gap-2" data-testid="local-print-label-custom">
              <Field label={`宽（毫米，${LABEL_PAPER_LIMITS.width.min}–${LABEL_PAPER_LIMITS.width.max}）`} className="w-36">
                <Input value={w} inputMode="numeric" onChange={(e) => setW(e.target.value.replace(/\D/g, ''))} data-testid="local-print-label-width" />
              </Field>
              <Field label={`高（毫米，${LABEL_PAPER_LIMITS.height.min}–${LABEL_PAPER_LIMITS.height.max}）`} className="w-36">
                <Input value={h} inputMode="numeric" onChange={(e) => setH(e.target.value.replace(/\D/g, ''))} data-testid="local-print-label-height" />
              </Field>
              <Button variant="primary" onClick={saveCustom} data-testid="local-print-label-save">
                用这个尺寸
              </Button>
            </div>
          )}
          {error && (
            <p className="text-[12.5px] font-medium text-clay" role="alert">
              {error}
            </p>
          )}
          <p className="text-[13px] text-ink-2" data-testid="local-print-label-current">
            现在：{labelPaper ? `${labelPaperText(labelPaper)}，一张标签一页` : '没设，按 80mm 小票的宽度连着排'}
          </p>
          <Notice tone="info" title="得力 GE231 这类 2 英寸标签机">
            打印宽度 48 毫米：标签纸宽 50 毫米以内都能印全（常用 40 × 30、50 × 30）。装好得力的驱动后，在「打印首选项」里把纸张设成同一个尺寸、纸张类型选「间隙 /
            标签纸」，再打一张测试标签：细框印全、第二张从第二张标签的开头起就对了；整张往下错位的先在打印机上做一次走纸校准。
          </Notice>
          <Button icon={<Tag className="size-4" />} onClick={() => openPrintWindow('/print/test-label?auto=1')} data-testid="local-print-test-label">
            打印测试标签
          </Button>
        </Card>

        <Card className="space-y-3 p-4" data-testid="local-print-assets">
          <h2 className="text-[15px] font-bold">资产标签</h2>
          <Segmented
            ariaLabel="资产标签的排版"
            value={labelPaper ? assetLayout : 'a4'}
            onChange={(v) => localPrintActions.setAssetLayout(v)}
            options={[
              { value: 'a4', label: 'A4 一页三列' },
              { value: 'label', label: '标签机一张一个', disabled: !labelPaper },
            ]}
          />
          <p className="text-[12.5px] text-ink-3">{labelPaper ? `选「标签机」时按上面的 ${labelPaperText(labelPaper)} 一张印一个（二维码 + 编号 + 名称）。` : '先设好标签纸才能选标签机。'}</p>
        </Card>

        {session.rules.printMode === 'network' && (
          <Notice tone="info" title="这家店的打印方式是「服务器直连」">
            结账单、厨房单等由服务器直接发到后台「设备」里登记的打印机。USB 线接在电脑上的打印机，在那台电脑上开「USB 打印中继」（
            <a className="font-semibold text-pine underline" href="/tools/usb-print-relay.ps1" download>
              下载 Windows 版
            </a>
            {' · '}
            <a className="font-semibold text-pine underline" href="/tools/mac-usb-receipt-printer.py" download>
              下载 Mac PyUSB 版（--relay-port 9101，不走 CUPS）
            </a>
            ），后台登记时接法选「经打印服务器」、IP 填那台电脑的 IP。
          </Notice>
        )}
      </div>
    </div>
  );
}
