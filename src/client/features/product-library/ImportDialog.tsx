// 商品库「导入」（店主 2026-12-11，docs/PRODUCT_LIBRARY.md 第 7 节）：「导出」的「商品清单」改完原样导回来，
// 新商品在最后加一行。先预览、再导入：预览逐行写改什么、哪几行有问题（有问题的跳过、别的照导）；
// 换到另一个一级类目的（要换编码）勾了「确认换编码」才导。
// 导入不带操作编号，带预览算出的摘要：已经生效的再提一次，商品库变了、摘要对不上，会被挡住（IMPORT_CHANGED），不会做两遍；
// 没收到结果时重新读清单，请人先核对（与归类、改备注一样，lib.ts maybeApplied）。

import { useRef, useState } from 'react';
import { CircleAlert, CircleCheck, FileSearch, FileUp, Shuffle } from 'lucide-react';
import { PRODUCT_SHEET, type ProductImportPreview, type ProductImportResult } from '@shared/product-library';
import { api, errorMessage } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, ConfirmCheck, Notice } from '../../components/ui';
import { LIBRARY_API, maybeApplied, writeErrorText } from './lib';

export function ImportDialog({ open, onClose, onDone, onMaybeApplied }: { open: boolean; onClose: () => void; onDone: (r: ProductImportResult) => void; onMaybeApplied: () => void }) {
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<ProductImportPreview | null>(null);
  const [recodeOk, setRecodeOk] = useState(false);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 每换一次文件就加一：晚回来的读取、预览对不上现在选的文件，丢掉
  const selection = useRef(0);
  const reset = () => {
    selection.current += 1;
    setFile(null);
    setPreview(null);
    setRecodeOk(false);
    setBusy(null);
    setError(null);
  };
  useResetOnOpen(open, reset);
  const body = () => ({ fileName: file!.fileName, csv: file!.csv, xlsxBase64: file!.xlsxBase64 });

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
    setRecodeOk(false);
    try {
      const result = await api.post<ProductImportPreview>(`${LIBRARY_API}/import/preview`, body(), { timeoutMs: 60_000 });
      if (selection.current === ticket) setPreview(result);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };

  const nothing = !!preview && preview.createCount + preview.updateCount === 0;
  const recodes = preview?.recodeCount ?? 0;
  const skipped = preview ? new Set(preview.issues.map((i) => i.row)).size : 0;
  const blocked = !preview ? '先预览' : nothing ? '没有要改的' : recodes > 0 && !recodeOk ? '有要换编码的，先勾「确认换编码」' : null;

  const apply = async () => {
    if (!file || !preview || blocked) return;
    const ticket = selection.current;
    setBusy('apply');
    setError(null);
    try {
      const r = await api.post<ProductImportResult>(`${LIBRARY_API}/import`, { ...body(), planHash: preview.planHash, allowRecode: recodeOk }, { timeoutMs: 120_000 });
      onDone(r);
    } catch (e) {
      if (selection.current !== ticket) return;
      // 没收到明确结果：这一次可能已经生效。清单重新读，预览作废（再导之前重新预览，摘要对不上会被挡住）
      if (maybeApplied(e)) {
        setPreview(null);
        onMaybeApplied();
      }
      setError(writeErrorText(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="导入商品"
      description={`用「导出编码规则与清单」里的「${PRODUCT_SHEET}」：改完原样导回来，新商品在最后加一行（登记号、SKU 编码留空）。先预览，再导入；有问题的行跳过、别的照导。`}
      width="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            关闭
          </Button>
          <Button
            className="min-h-11"
            disabled={!file || busy === 'apply'}
            loading={busy === 'preview'}
            icon={<FileSearch className="size-4" />}
            onClick={() => void runPreview()}
            data-testid="product-import-preview"
          >
            预览
          </Button>
          <Button
            variant="primary"
            className="min-h-11"
            disabled={!!blocked || busy === 'preview'}
            title={blocked ?? undefined}
            loading={busy === 'apply'}
            icon={<CircleCheck className="size-4" />}
            onClick={() => void apply()}
            data-testid="product-import-apply"
          >
            导入
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="product-import">
        <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-2 text-[13.5px] hover:border-ink-3">
          <FileUp className="size-5 shrink-0 text-ink-3" aria-hidden />
          <span className="min-w-0 truncate font-semibold">{file ? `${file.fileName}（${file.encoding}）` : busy === 'read' ? '读取中…' : '选择 Excel（.xlsx）或 CSV 文件'}</span>
          <input
            type="file"
            accept=".csv,.xlsx,text/csv"
            className="sr-only"
            aria-label="选择导入文件"
            disabled={busy === 'preview' || busy === 'apply'}
            onChange={(e) => void choose(e.target.files?.[0])}
            data-testid="product-import-file"
          />
        </label>
        <details className="text-[12.5px] leading-relaxed text-ink-3">
          <summary className="cursor-pointer">哪些能改、怎么写</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            <li>按「登记号」或「SKU 编码」对上（以前的编码也认）；格子空着是不改，备注、某一档价格写「无」是清掉。</li>
            <li>换类目改「类目编码」一列（如 AM-01，「类目」页签里查），一、二、三级类目几列只是看的，改了不算。</li>
            <li>每一行能改什么写在「导入能改」一列：门票、充值套餐、次卡、券、管家套餐只改类目与备注，名称、价格、状态在各自的页面改。</li>
            <li>新商品只能放在康美理疗、零售商品或门店自己加的一级下面，导入时建成消费项目、马上发编码；菜品用菜品导入。</li>
          </ul>
        </details>

        {error && <Notice tone="error" title={error} data-testid="product-import-error" />}

        {preview && (
          <section className="space-y-3" data-testid="product-import-result">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
              <span className="font-bold">共 {preview.rowCount} 行</span>
              <span>
                新建 <b className="num">{preview.createCount}</b> 样
              </span>
              <span>
                修改 <b className="num">{preview.updateCount}</b> 样
              </span>
              <span className="text-ink-3">没变 {preview.unchangedCount} 样</span>
              {recodes > 0 && (
                <Badge tone="ember" icon={<Shuffle className="size-3.5" aria-hidden />}>
                  换编码 {recodes} 样
                </Badge>
              )}
              {skipped > 0 && (
                <Badge tone="clay" icon={<CircleAlert className="size-3.5" aria-hidden />}>
                  跳过 {skipped} 行
                </Badge>
              )}
              <span data-testid="product-import-state">
                {nothing ? (
                  <Badge>没有要改的</Badge>
                ) : (
                  <Badge tone="pine" icon={<CircleCheck className="size-3.5" aria-hidden />}>
                    可以导入
                  </Badge>
                )}
              </span>
            </div>
            {preview.issues.length > 0 && (
              <>
                <p className="text-[13px] font-semibold text-clay">这几行跳过、不导入（改好以后可以再导一次）：</p>
                <ul className="divide-y divide-line/70 rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid="product-import-issues">
                  {preview.issues.map((i, k) => (
                    <li key={k} className="px-4 py-2">
                      <span className="num font-bold">第 {i.row} 行</span>
                      <span className="ml-2 [overflow-wrap:anywhere]">{i.message}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {preview.changes.length > 0 && (
              <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card text-[13px]" data-testid="product-import-changes">
                {preview.changes.map((c) => (
                  <li key={c.row} className="px-4 py-2">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="num text-ink-3">第 {c.row} 行</span>
                      <Badge tone={c.action === 'create' ? 'pine' : 'lake'}>{c.action === 'create' ? '新建' : '修改'}</Badge>
                      {c.skuCode && <span className="num font-semibold">{c.skuCode}</span>}
                      <span className="min-w-0 text-[14px] font-bold [overflow-wrap:anywhere]">{c.name}</span>
                      {c.recode && <Badge tone="ember">换编码</Badge>}
                    </p>
                    {c.fields.length > 0 && <p className="mt-0.5 text-ink-2 [overflow-wrap:anywhere]">{c.fields.join('；')}</p>}
                    {c.notes && <p className="mt-0.5 text-[12.5px] text-ink-3">{c.notes.join('；')}</p>}
                  </li>
                ))}
              </ul>
            )}
            {recodes > 0 && (
              <ConfirmCheck checked={recodeOk} onChange={setRecodeOk} tone="clay">
                确认换编码：{recodes} 样换到另一个一级类目，导入时发新的编码，原来的编码作废留档（照样搜得到）
              </ConfirmCheck>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
