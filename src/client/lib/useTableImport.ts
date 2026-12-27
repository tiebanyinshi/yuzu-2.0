import { useRef, useState } from 'react';
import { errorMessage } from './api';
import { loadTableFile, type LoadedTable } from './import-file';

/**
 * 「选文件 → 预览」两步的导入页共用的状态（技师导入、物料批量导入，8.3.16 收拢：原来各写一份）：
 * 每换一次文件 selection 加一，晚回来的读文件、预览结果对不上现在选的文件就丢掉；写入那一步各页自己写。
 * load：表里带图片的页面自己读文件（features/inventory/sheet-pictures.ts），不给的照 loadTableFile。
 */
export function useTableImport<P, F extends LoadedTable = LoadedTable>(load: (f: File) => Promise<F> = loadTableFile as (f: File) => Promise<F>) {
  const [file, setFile] = useState<F | null>(null);
  const [preview, setPreview] = useState<P | null>(null);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selection = useRef(0);

  const reset = () => {
    selection.current += 1;
    setFile(null);
    setPreview(null);
    setError(null);
  };
  const guarded = async (step: 'read' | 'preview', run: () => Promise<void>) => {
    const ticket = selection.current;
    setBusy(step);
    setError(null);
    try {
      await run();
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const choose = async (f: File | undefined) => {
    reset();
    if (!f) return;
    const ticket = selection.current;
    await guarded('read', async () => {
      const loaded = await load(f);
      if (selection.current === ticket) setFile(loaded);
    });
  };
  const runPreview = async (send: (file: F) => Promise<P>) => {
    if (!file) return;
    const ticket = selection.current;
    await guarded('preview', async () => {
      const r = await send(file);
      if (selection.current === ticket) setPreview(r);
    });
  };

  return { file, preview, setPreview, busy, setBusy, error, setError, reset, choose, runPreview };
}
