// 出单机配置表（店主 2026-12-19，#874，规则见 @shared/printer-config）：后台「设备 → 导入」的「出单机配置表」。
// 下载模板填好 → 选回来预览（逐行看：新登记还是更新、每一格「原来 → 现在」、绑到哪个出品档口）→ 导入（有一处不对整份不写）。
// 带操作编号、走「结果待确认」（业务类型 device_config）：提交前记在本机，没收到结果的在设备页上方查回、按原内容重提或作废。

import { useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Download, FileSearch, FileUp } from 'lucide-react';
import { MAX_PRINTER_CONFIG_ROWS, PRINTER_CONFIG_TEMPLATE_FILE, type PrinterConfigFile, type PrinterConfigPreview, type PrinterConfigResult, type PrinterConfigRow } from '@shared/printer-config';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Notice } from '../../components/ui';

/** 下载模板：设备页的卡片与窗口里各有一个 */
export function PrinterConfigTemplateLink({ testId }: { testId: string }) {
  return (
    <a
      href="/api/devices/config-import/template"
      download={PRINTER_CONFIG_TEMPLATE_FILE}
      className="tap relative flex min-h-11 shrink-0 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
      data-testid={testId}
    >
      <Download className="size-4" aria-hidden />
      下载模板
    </a>
  );
}

const ACTION: Record<PrinterConfigRow['action'], { label: string; tone: 'pine' | 'yuzu' | 'neutral' }> = {
  create: { label: '新登记', tone: 'pine' },
  update: { label: '更新', tone: 'yuzu' },
  same: { label: '不变', tone: 'neutral' },
  skip: { label: '跳过', tone: 'neutral' },
};

export function PrinterConfigImportDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const session = useSession();
  /** 上一次登记、导入结果待确认：先在设备页上方处理，再导新的 */
  const pending = useErpPending(['device_create', 'device_config']);
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<PrinterConfigPreview | null>(null);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  // 每换一次文件就加一：晚回来的读取、预览对不上现在选的文件，丢掉
  const selection = useRef(0);
  const reset = () => {
    selection.current += 1;
    setFile(null);
    setPreview(null);
    setBusy(null);
    setError(null);
    setUncertain(false);
  };
  useResetOnOpen(open, reset);
  const body = (f: LoadedTable): PrinterConfigFile => ({ fileName: f.fileName, csv: f.csv, xlsxBase64: f.xlsxBase64 });

  const choose = async (f: File | undefined) => {
    reset();
    if (!f) return;
    const ticket = selection.current;
    setBusy('read');
    try {
      const loaded = await loadTableFile(f);
      if (selection.current === ticket) setFile(loaded);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };
  const runPreview = async () => {
    if (!file) return;
    const ticket = selection.current;
    setBusy('preview');
    setError(null);
    setUncertain(false);
    try {
      const result = await api.post<PrinterConfigPreview>('/api/devices/config-import/preview', body(file), { timeoutMs: 60_000 });
      if (selection.current === ticket) setPreview(result);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };

  const p = preview;
  const blocked = !p
    ? pending.length > 0
      ? '上一次登记或导入结果待确认：先在页面上方查回、按原内容重新提交或作废'
      : '先选文件、预览'
    : p.issues.length > 0
      ? '有问题要先改好（见上面）'
      : p.createCount + p.updateCount === 0
        ? '没有要改的：表里的设备与档口都已经是这样了'
        : pending.length > 0
          ? '上一次登记或导入结果待确认：先在页面上方查回、按原内容重新提交或作废'
          : busy === 'preview'
            ? '正在重新预览'
            : null;

  const apply = async () => {
    if (!file || !p || blocked) return;
    setBusy('apply');
    setError(null);
    setUncertain(false);
    // 带操作编号：提交前记在本机、读回核对，记不下就不发；没收到结果的在设备页上方查回、原样重提或作废
    const clientKey = uuid();
    try {
      const r = await sendErpOp<PrinterConfigResult>({
        key: clientKey,
        type: 'device_config',
        url: '/api/devices/config-import',
        body: { ...body(file), planHash: p.planHash, clientKey, storeId: session.store.id },
        summary: `出单机配置表 · ${file.fileName} · 新登记 ${p.createCount}、更新 ${p.updateCount}`,
        staffName: session.staff.displayName,
        timeoutMs: 60_000,
      });
      toast({
        tone: 'success',
        title: '已导入出单机配置表',
        body: `新登记 ${r.created.length} 台、更新 ${r.updated.length} 台${r.bound ? `，绑了 ${r.bound} 个出品档口` : ''}。到主导航「设备」逐台点「测试打印」。`,
      });
      onDone();
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) setUncertain(true);
      else if (e instanceof ErpPendingStoreError) setError(e.message);
      else setError(errorMessage(e));
      // 拒绝（预览以后设备、档口变了）或没收到结果：都要重新预览再导
      setPreview(null);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy === 'apply' ? () => {} : onClose}
      title="导入出单机配置表"
      description="批量填小票打印机的 IP、端口、MAC、纸宽，顺手绑好出品档口。有一处不对整份不写。"
      width="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={busy === 'apply'}>
            关闭
          </Button>
          <Button
            className="min-h-11"
            disabled={!file || busy === 'apply'}
            loading={busy === 'preview'}
            icon={<FileSearch className="size-4" />}
            onClick={() => void runPreview()}
            data-testid="printer-config-preview"
          >
            预览
          </Button>
          <Button
            variant="primary"
            className="min-h-11"
            disabled={!!blocked}
            title={blocked ?? undefined}
            loading={busy === 'apply'}
            icon={<CircleCheck className="size-4" />}
            onClick={() => void apply()}
            data-testid="printer-config-apply"
          >
            {p && !blocked ? `导入（新登记 ${p.createCount}、更新 ${p.updateCount}）` : '导入'}
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="printer-config-import">
        <ul className="list-disc space-y-0.5 pl-5 text-[12.5px] leading-relaxed text-ink-3">
          <li>一行一台网口小票打印机，一次最多 {MAX_PRINTER_CONFIG_ROWS} 行。当前 IP 空着的、名称带「示例」的行不导入。</li>
          <li>有设备编号的按编号更新；编号空着先按 MAC 认，认不出就新登记。已登记的设备，空着的格子保持原来的值。</li>
          <li>档口名称写「餐饮设置 → 出品档口」里的名字，几个档口共用一台用「、」隔开；没写到的档口不动。</li>
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-h-11 min-w-0 flex-1 basis-64 cursor-pointer items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-2 text-[13.5px] hover:border-ink-3">
            <FileUp className="size-5 shrink-0 text-ink-3" aria-hidden />
            <span className="min-w-0 truncate font-semibold">{file ? `${file.fileName}（${file.encoding}）` : busy === 'read' ? '读取中…' : '选择 Excel（.xlsx）或 CSV 文件'}</span>
            <input
              type="file"
              accept=".csv,.xlsx,text/csv"
              className="sr-only"
              aria-label="选择出单机配置表"
              disabled={busy === 'preview' || busy === 'apply'}
              onChange={(e) => {
                void choose(e.target.files?.[0]);
                // 同一个文件改完再选一次也要读
                e.target.value = '';
              }}
              data-testid="printer-config-file"
            />
          </label>
          <PrinterConfigTemplateLink testId="printer-config-dialog-template" />
        </div>

        {uncertain && (
          <Notice tone="warning" title="导入结果待确认：已记在本机" data-testid="printer-config-uncertain">
            关掉窗口，在设备页上方点「查回」看写没写上；没写上的「按原内容重新提交」（同一个编号只写一次），或确认作废以后再重新导入。不要改了文件再导。
          </Notice>
        )}
        {error && <Notice tone="error" title={error} data-testid="printer-config-error" />}

        {p && <PreviewResult p={p} />}
        {blocked && (
          <p className="text-[12.5px] text-clay" data-testid="printer-config-why-not">
            {blocked}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function PreviewResult({ p }: { p: PrinterConfigPreview }) {
  const nothing = p.createCount + p.updateCount === 0;
  return (
    <section className="space-y-3" data-testid="printer-config-result">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
        <span>
          新登记 <b className="num">{p.createCount}</b> 台
        </span>
        <span>
          更新 <b className="num">{p.updateCount}</b> 台
        </span>
        {p.bindCount > 0 && (
          <span>
            绑档口 <b className="num">{p.bindCount}</b> 个
          </span>
        )}
        {p.sameCount > 0 && <span className="text-ink-3">不变 {p.sameCount} 台</span>}
        {p.skipCount > 0 && <span className="text-ink-3">跳过 {p.skipCount} 行</span>}
        {p.issues.length > 0 ? (
          <Badge tone="clay" icon={<CircleAlert className="size-3.5" />} data-testid="printer-config-state">
            {p.issues.length} 处要先改好
          </Badge>
        ) : nothing ? (
          <Badge tone="neutral" data-testid="printer-config-state">
            没有要改的
          </Badge>
        ) : (
          <Badge tone="pine" icon={<CircleCheck className="size-3.5" />} data-testid="printer-config-state">
            可以导入
          </Badge>
        )}
      </div>

      {p.issues.length > 0 && (
        <ul className="max-h-60 divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid="printer-config-issues">
          {p.issues.map((i, k) => (
            <li key={k} className="px-4 py-2 [overflow-wrap:anywhere]">
              <span className="num font-bold">第 {i.row} 行</span>
              <span className="ml-2">{i.message}</span>
            </li>
          ))}
        </ul>
      )}
      {p.rows.some((r) => r.dropsJobs) && (
        <Notice tone="warning" title="有几台改了地址、接法或纸宽" data-testid="printer-config-queue-hint">
          这几台排着还没打的单会记失败，导入后到厨房屏补打，最好在没有排队时导入。
        </Notice>
      )}
      {p.rows.some((r) => r.stations.some((s) => s.parent)) && (
        <p className="text-[12.5px] text-yuzu-deep" data-testid="printer-config-parent-hint">
          有档口要换上级：档口的上下级全公司一套，改了两家店都变。
        </p>
      )}
      {p.rows.length > 0 && (
        <ul className="max-h-80 divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-line bg-card text-[13px]" data-testid="printer-config-rows">
          {p.rows.map((r) => (
            <PreviewRow key={`${r.sheet}-${r.row}`} r={r} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** 一行：新登记的写全设置，更新的写每一格「原来 → 现在」 */
function PreviewRow({ r }: { r: PrinterConfigRow }) {
  const a = ACTION[r.action];
  const settings =
    r.action === 'create' && r.next
      ? [
          `${r.next.host}:${r.next.port}`,
          `${r.next.options.paperWidth} 毫米`,
          r.next.options.mac && `MAC ${r.next.options.mac}`,
          r.next.area,
          [r.next.brand, r.next.model].filter(Boolean).join(' '),
          r.next.note && `备注 ${r.next.note}`,
        ].filter(Boolean)
      : [];
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2" data-testid="printer-config-row">
      <span className="num w-14 shrink-0 text-ink-3">第 {r.row} 行</span>
      <Badge tone={a.tone}>{a.label}</Badge>
      <span className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
        <b>{r.name || '没写名称'}</b>
        {r.code && <span className="num text-ink-2"> · {r.code}</span>}
      </span>
      {(r.skipReason || r.matchedByMac || settings.length > 0 || r.changes.length > 0) && (
        <div className="basis-full space-y-0.5 text-[12.5px] text-ink-2 [overflow-wrap:anywhere] sm:pl-[68px]">
          {r.skipReason && <p className="text-ink-3">{r.skipReason}</p>}
          {r.matchedByMac && <p className="text-ink-3">编号空着，按 MAC 认到的</p>}
          {settings.length > 0 && <p className="num">{settings.join(' · ')}</p>}
          {r.changes.map((c) => (
            <p key={c.label} className="num">
              {c.label} {c.from} → <b>{c.to}</b>
            </p>
          ))}
        </div>
      )}
      {r.notes.map((n) => (
        <p key={n} className="basis-full text-[12.5px] text-yuzu-deep [overflow-wrap:anywhere] sm:pl-[68px]">
          {n}
        </p>
      ))}
    </li>
  );
}
