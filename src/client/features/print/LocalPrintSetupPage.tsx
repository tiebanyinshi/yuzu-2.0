// 本机打印设置（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：这台电脑接的打印机怎么打——小票机试打、标签机的标签纸尺寸、资产标签的排版。
// 「打印方式」是「本机打印」（默认，店主 2026-11-10）时各台电脑用浏览器打到自己接的打印机，所以设置记在这台电脑的浏览器里。
// 从账号菜单「本机打印」、门店「设备」页、标签打印页上的「改」进来；不要权限（只影响这台电脑怎么排版）。
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowLeft, Printer, Tag } from 'lucide-react';
import { LABEL_PAPER_LIMITS, LABEL_PAPER_PRESETS, labelPaperError, labelPaperText, parseLabelPaper, sameLabelPaper } from '@shared/label-paper';
import { useSession } from '../../lib/session';
import { Button, Card, Field, Input, Notice, Segmented, Select } from '../../components/ui';
import { localPrintActions, openPrintWindow, useLocalPrint } from './localPrint';

const keyOf = (p: { widthMm: number; heightMm: number }) => `${p.widthMm}x${p.heightMm}`;

export function LocalPrintSetupPage() {
  const navigate = useNavigate();
  const session = useSession();
  const { labelPaper, assetLayout, touchill, hideRoomPrice } = useLocalPrint();
  const preset = labelPaper ? LABEL_PAPER_PRESETS.find((p) => sameLabelPaper(p, labelPaper)) : undefined;
  const [custom, setCustom] = useState(!!labelPaper && !preset);
  const [w, setW] = useState(labelPaper ? String(labelPaper.widthMm) : '50');
  const [h, setH] = useState(labelPaper ? String(labelPaper.heightMm) : '30');
  const [error, setError] = useState<string | null>(null);
  const selectValue = custom ? 'custom' : labelPaper ? keyOf(labelPaper) : 'none';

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
            爱普生 TM-T83III 这类前台小票机：装好厂家驱动，纸张选 80mm 卷纸，设为默认打印机；第一次在 Chrome 里打印时「更多设置」边距选「无」、缩放 100%、不勾「页眉和页脚」。结账单、交班表、预结单都按
            80mm 排，不用另设。
          </p>
          <Button icon={<Printer className="size-4" />} onClick={() => openPrintWindow('/print/test-receipt?auto=1')} data-testid="local-print-test-receipt">
            打印测试小票
          </Button>
        </Card>

        <Card className="space-y-3 p-4" data-testid="local-print-label">
          <h2 className="text-[15px] font-bold">标签纸（标签机）</h2>
          <Field label="这台电脑的标签纸" hint="杯贴、测试标签按它排：一张标签一页。没设的照旧按 80mm 小票的宽度连着排（标签机当小票机用）。">
            <Select value={selectValue} onChange={(e) => choose(e.target.value)} data-testid="local-print-label-paper">
              <option value="none">没设（按 80mm 小票的宽度连着排）</option>
              {LABEL_PAPER_PRESETS.map((p) => (
                <option key={keyOf(p)} value={keyOf(p)}>
                  {labelPaperText(p)}
                </option>
              ))}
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
            ），后台登记时接法选「经打印服务器」、IP 填那台电脑的 IP。
          </Notice>
        )}
      </div>
    </div>
  );
}
