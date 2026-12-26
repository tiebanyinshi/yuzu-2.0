// 按表格导入的公共部分。弹窗里选 Excel 或 CSV → 预览 → 导入（餐饮桌台、设备登记两处）：写入带操作编号、走「结果待确认」，由各弹窗自己发；
// 预览里的一块（价格表、空间台账基础信息两处）。
import { useRef, useState, type ReactNode } from 'react';
import { FileSearch, FileUp } from 'lucide-react';
import { errorMessage, UncertainError } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { cn } from '../../lib/utils';
import { Button } from '../../components/ui';

export function useSheetImport<P>(onReset?: () => void) {
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<P | null>(null);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 导入没收到结果：弹窗里说明怎么核对、怎么原样再导 */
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
    onReset?.();
  };
  const load = async <T,>(step: 'read' | 'preview', job: () => Promise<T>, done: (result: T) => void) => {
    const ticket = selection.current;
    setBusy(step);
    try {
      const result = await job();
      if (selection.current === ticket) done(result);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };
  const choose = async (f: File | undefined) => {
    reset();
    if (f) await load('read', () => loadTableFile(f), setFile);
  };
  const runPreview = async (send: (file: LoadedTable) => Promise<P>, onPreviewed?: () => void) => {
    if (!file) return;
    setError(null);
    setUncertain(false);
    await load(
      'preview',
      () => send(file),
      (result) => {
        setPreview(result);
        onPreviewed?.();
      },
    );
  };
  const runApply = async (send: () => Promise<void>) => {
    setBusy('apply');
    setError(null);
    setUncertain(false);
    try {
      await send();
    } catch (e) {
      if (e instanceof UncertainError) setUncertain(true);
      else setError(errorMessage(e));
      // 拒绝（预览以后有人改过）或没收到结果：都要重新预览再导
      setPreview(null);
    } finally {
      setBusy(null);
    }
  };

  return { file, preview, setPreview, busy, error, setError, uncertain, reset, choose, runPreview, runApply };
}

type SheetImport = Pick<ReturnType<typeof useSheetImport>, 'file' | 'busy' | 'choose'>;

/** 选文件的虚线框 */
export function SheetFilePicker({ sheet: { file, busy, choose }, label, testId, className }: { sheet: SheetImport; label: string; testId: string; className?: string }) {
  return (
    <label className={cn('flex min-h-11 min-w-0', className, 'cursor-pointer items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-2 text-[13.5px] hover:border-ink-3')}>
      <FileUp className="size-5 shrink-0 text-ink-3" aria-hidden />
      <span className="min-w-0 truncate font-semibold">{file ? `${file.fileName}（${file.encoding}）` : busy === 'read' ? '读取中…' : '选择 Excel（.xlsx）或 CSV 文件'}</span>
      <input
        type="file"
        accept=".csv,.xlsx,text/csv"
        className="sr-only"
        aria-label={label}
        disabled={busy === 'preview' || busy === 'apply'}
        onChange={(e) => {
          void choose(e.target.files?.[0]);
          // 同一个文件改完再选一次也要读
          e.target.value = '';
        }}
        data-testid={testId}
      />
    </label>
  );
}

/** 弹窗底部：关闭、预览，后面接着「导入」那一个 */
export function SheetImportActions({
  sheet: { file, busy },
  onClose,
  onPreview,
  previewTestId,
  children,
}: {
  sheet: SheetImport;
  onClose: () => void;
  onPreview: () => void;
  previewTestId: string;
  children: ReactNode;
}) {
  return (
    <>
      <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={busy === 'apply'}>
        关闭
      </Button>
      <Button className="min-h-11" disabled={!file || busy === 'apply'} loading={busy === 'preview'} icon={<FileSearch className="size-4" />} onClick={onPreview} data-testid={previewTestId}>
        预览
      </Button>
      {children}
    </>
  );
}

/** 预览里的一块：标题、下面几行小字；要先处理的、会停用删掉的用红标题 */
export function PreviewBlock({ title, tone = 'ink', children, testId }: { title: string; tone?: 'ink' | 'clay'; children: ReactNode; testId: string }) {
  return (
    <section className="space-y-1" data-testid={testId}>
      <h3 className={tone === 'clay' ? 'text-[14px] font-bold text-clay' : 'text-[14px] font-bold text-ink'}>{title}</h3>
      <div className="space-y-0.5 text-[13px] text-ink-2">{children}</div>
    </section>
  );
}
