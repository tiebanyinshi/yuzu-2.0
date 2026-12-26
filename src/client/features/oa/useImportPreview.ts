import { useRef, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';

/**
 * 办公的三个导入弹窗（批量开通、信息覆盖、工资表）共用：选好文件，读出来马上送去预览。
 * 写入的请求还在路上（busy 为 apply）时不换文件（Codex 审查 3568884：换文件会把 busy 改掉，对话框又能关了）。
 * before 在读文件以前跑：清掉上一次的结果，或文件不收就抛错。选文件的框（input）每次清空，同一个文件改好能再选一次。
 */
export function useImportPreview<P>(send: (file: LoadedTable) => Promise<P>, before?: (file: File) => void) {
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<P | null>(null);
  const [busy, setBusy] = useState<'read' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const choose = async (f: File | undefined) => {
    if (!f || busy === 'apply') return;
    setPreview(null);
    setError(null);
    setBusy('read');
    try {
      before?.(f);
      const loaded = await loadTableFile(f);
      setFile(loaded);
      setPreview(await send(loaded));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  };
  return { file, preview, busy, setBusy, error, setError, input, choose };
}
