// 桌台批量导入（店主 2026-12-11，规则见 @shared/tables-import）：后台「餐饮 → 桌台」新建桌台旁边的「批量导入」。
// 下载模板（门店给的《桌台列表导入表格》）→ 选 Excel 或 CSV → 预览（逐行核对，什么都不写）→ 导入（有一行不对整份不写）。
// 没收到结果的：已经有、四样都一样的桌算「已有，不变」，原样再导一次同一份文件，建过的不会再建（不另记操作编号）。

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Download, FileSearch, FileUp } from 'lucide-react';
import type { TablesAdmin } from '@shared/dining';
import {
  MAX_TABLE_IMPORT_ROWS,
  TABLE_IMPORT_COLUMNS,
  TABLE_IMPORT_DEFAULT_SEATS,
  TABLE_IMPORT_TEMPLATE_FILE,
  type TableImportFile,
  type TableImportPreview,
  type TableImportResult,
} from '@shared/tables-import';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Notice } from '../../components/ui';
import { StatusChip } from '../dining/DishChips';

const TEMPLATE_URL = '/api/admin/dining/tables/import/template';

export function TableImportDialog({ open, roomTypes, queryKey, onClose }: { open: boolean; roomTypes: TablesAdmin['roomTypes']; queryKey: readonly unknown[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<TableImportPreview | null>(null);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 导入没收到结果：说明怎么核对、怎么原样再导 */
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
  const body = (): TableImportFile => ({ fileName: file!.fileName, csv: file!.csv, xlsxBase64: file!.xlsxBase64 });
  const activeTypes = roomTypes.filter((r) => r.active).map((r) => r.name);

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
      const result = await api.post<TableImportPreview>('/api/admin/dining/tables/import/preview', body(), { timeoutMs: 60_000 });
      if (selection.current === ticket) setPreview(result);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };

  const nothing = !!preview && preview.createCount === 0;
  const blocked = !preview ? '先预览' : preview.issues.length > 0 ? '有问题的行要先改好' : nothing ? '表里的桌都已经有了' : null;

  const apply = async () => {
    if (!file || !preview || blocked) return;
    setBusy('apply');
    setError(null);
    setUncertain(false);
    try {
      const r = await api.post<TableImportResult>('/api/admin/dining/tables/import', body(), { timeoutMs: 60_000 });
      qc.setQueryData(queryKey, r.admin);
      void qc.invalidateQueries({ queryKey: ['dining'] });
      toast({
        tone: 'success',
        title: `已导入 ${r.created} 张桌台`,
        body: [r.unchanged ? `${r.unchanged} 张已有、没变` : '', r.newZones.length ? `新加分区：${r.newZones.join('、')}` : ''].filter(Boolean).join('；') || undefined,
      });
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) setUncertain(true);
      else setError(errorMessage(e));
      // 拒绝（预览以后有人改过）或没收到结果：都要重新预览再导
      setPreview(null);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy === 'apply' ? () => {} : onClose}
      title="批量导入桌台"
      description="先预览、再导入。整份里有一行有问题就都不写，改好再导。"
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
            data-testid="table-import-preview"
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
            data-testid="table-import-apply"
          >
            导入{preview && !blocked ? ` ${preview.createCount} 张` : ''}
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="table-import">
        <ul className="list-disc space-y-0.5 pl-5 text-[12.5px] leading-relaxed text-ink-3">
          <li>
            列：{TABLE_IMPORT_COLUMNS.join('、')}。第一行是表头，下面一行一张桌，一次最多 {MAX_TABLE_IMPORT_ROWS} 张。
          </li>
          <li>桌台号必填，最多 12 个字，不能和已有的桌、表里别的行重名。</li>
          <li>桌台类型：包房写「包房房型」里的房型名{activeTypes.length ? `（现有：${activeTypes.join('、')}）` : '（还没有房型，先在上面「包房房型」里建）'}；不是包房写「散台」或空着。</li>
          <li>消费分区：写「餐饮设置 → 分区」里的分区名，空着为不分区；列表里没有的导入时自动加进去。</li>
          <li>标准用餐人数：就是座位数（1–99，开台时人数默认按它），空着按 {TABLE_IMPORT_DEFAULT_SEATS} 位。低消、服务费、排序导入后在列表里点「编辑」设。</li>
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-h-11 min-w-0 flex-1 basis-64 cursor-pointer items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-2 text-[13.5px] hover:border-ink-3">
            <FileUp className="size-5 shrink-0 text-ink-3" aria-hidden />
            <span className="min-w-0 truncate font-semibold">{file ? `${file.fileName}（${file.encoding}）` : busy === 'read' ? '读取中…' : '选择 Excel（.xlsx）或 CSV 文件'}</span>
            <input
              type="file"
              accept=".csv,.xlsx,text/csv"
              className="sr-only"
              aria-label="选择导入文件"
              disabled={busy === 'preview' || busy === 'apply'}
              onChange={(e) => {
                void choose(e.target.files?.[0]);
                // 同一个文件改完再选一次也要读
                e.target.value = '';
              }}
              data-testid="table-import-file"
            />
          </label>
          <a
            href={TEMPLATE_URL}
            download={TABLE_IMPORT_TEMPLATE_FILE}
            className="tap relative flex min-h-11 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
            data-testid="table-import-template"
          >
            <Download className="size-4" aria-hidden />
            下载模板
          </a>
        </div>

        {uncertain && (
          <Notice tone="warning" title="没收到导入结果，这次可能已经导入了" data-testid="table-import-uncertain">
            关掉窗口看桌台列表里有没有这些桌；没有或不全的，把同一份文件原样再预览、导入一次——已经建好的会显示「已有，不变」，不会重复建。
          </Notice>
        )}
        {error && <Notice tone="error" title={error} data-testid="table-import-error" />}

        {preview && (
          <section className="space-y-3" data-testid="table-import-result">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
              <span className="font-bold">共 {preview.rowCount} 行</span>
              <span>
                新建 <b className="num">{preview.createCount}</b> 张
              </span>
              {preview.unchangedCount > 0 && <span className="text-ink-3">已有、没变 {preview.unchangedCount} 张</span>}
              {preview.newZones.length > 0 && <span className="text-ink-3">新加分区：{preview.newZones.join('、')}</span>}
              {preview.issues.length > 0 ? (
                <StatusChip tone="clay" icon={<CircleAlert />} testId="table-import-state">
                  {preview.issues.length} 处要先改好
                </StatusChip>
              ) : nothing ? (
                <StatusChip tone="neutral" testId="table-import-state">
                  表里的桌都已经有了
                </StatusChip>
              ) : (
                <StatusChip tone="pine" icon={<CircleCheck />} testId="table-import-state">
                  可以导入
                </StatusChip>
              )}
            </div>
            {preview.issues.length > 0 && (
              <ul className="divide-y divide-line/70 rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid="table-import-issues">
                {preview.issues.map((i, k) => (
                  <li key={k} className="px-4 py-2">
                    <span className="num font-bold">第 {i.row} 行</span>
                    <span className="ml-2">{i.message}</span>
                  </li>
                ))}
              </ul>
            )}
            {preview.rows.length > 0 && (
              <ul className="max-h-80 divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-line bg-card text-[13px]" data-testid="table-import-rows">
                {preview.rows.map((r) => (
                  <li key={r.row} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
                    <span className="num w-14 text-ink-3">第 {r.row} 行</span>
                    <Badge tone={r.action === 'create' ? 'pine' : 'neutral'}>{r.action === 'create' ? '新建' : '已有，不变'}</Badge>
                    <span className="num min-w-[72px] text-[14px] font-bold">{r.name}</span>
                    <span className="min-w-0 flex-1 text-ink-2">
                      {r.area || '不分区'}
                      {r.newZone ? '（新分区）' : ''} · {r.seats} 座 · {r.roomTypeName ? `包房 ${r.roomTypeName}` : '散台'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
