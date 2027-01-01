import { useEffect, useState } from 'react';
import { Usb } from 'lucide-react';
import { Button, Card, Select } from '../../components/ui';
import { openPrintWindow } from './localPrint';
import { bindPrinter, boundPrinter, columnOptions, reconnect, savePrinter } from './webUsb';

export function UsbPrinterSettings() {
  const [printer, setPrinter] = useState(boundPrinter);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState<boolean | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!printer) return;
    let active = true;
    void reconnect(printer).then((device) => {
      if (active) setOnline(!!device);
    });
    return () => {
      active = false;
    };
  }, [printer]);

  async function update(action: 'connect' | 'remove' | number) {
    setBusy(true);
    setError('');
    try {
      if (action === 'connect') setPrinter(await bindPrinter());
      else {
        const next = printer && action !== 'remove' ? { ...printer, columns: action } : null;
        savePrinter(next);
        setPrinter(next);
      }
      setOnline(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '连接失败，请检查 USB 线和授权');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3 p-4">
      <h2 className="text-base font-bold">安卓 USB 小票机 · 80 mm</h2>
      {printer ? (
        <>
          <p className="break-all text-sm">
            {printer.name} · {printer.serial}
          </p>
          <label className="flex items-center gap-2 text-sm">
            每行半角字数
            <Select className="w-auto" value={printer.columns} disabled={busy} onChange={(e) => void update(Number(e.target.value))}>
              {columnOptions.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </Select>
          </label>
          {online === false && <p className="text-sm text-clay">未检测到已绑定的打印机，请检查 USB 线或重新连接。</p>}
        </>
      ) : (
        <p className="text-sm text-ink-2">接好爱普生小票机后，选择设备并允许访问。仅这台设备的结账单和测试小票使用 USB。</p>
      )}
      <div className="flex flex-wrap gap-2">
        {printer && (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              if (!openPrintWindow('/print/test-receipt?auto=1')) setError('请允许本站打开打印窗口');
            }}
          >
            测试打印
          </Button>
        )}
        {(!printer || online === false) && (
          <Button icon={<Usb className="size-4" />} variant="primary" loading={busy} onClick={() => void update('connect')}>
            连接 USB 打印机
          </Button>
        )}
        {printer && (
          <Button variant="ghost" disabled={busy} onClick={() => void update('remove')}>
            解除绑定
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-clay">
          {error}
        </p>
      )}
    </Card>
  );
}
