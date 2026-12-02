import { useRef, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CircleCheck, Download, FileSearch, FileUp } from 'lucide-react';
import { MATERIAL_IMPORT_COLUMNS, MATERIAL_IMPORT_MAX_ROWS, MATERIAL_IMPORT_REQUIRED, type MaterialImportIssue, type MaterialImportPreview, type MaterialImportResult } from '@shared/inventory';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useCan, useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Badge, Button, Notice, Skeleton } from '../../components/ui';
import { useInvalidateInventory } from './queries';

// 物料批量导入（8.3.14 ERP V1.1 FR-04）：下载模板 → 选 CSV 或 Excel → 预览（逐行校验）→ 写入。
// 编码已存在的跳过并提示；有问题的行不建、其余照常建；结果写明建了几样、跳过与失败的行号和原因（导入记录里留着）。

const TEMPLATE_URL = '/api/inventory/material-imports/template';
const useMaterialImports = (enabled: boolean) => useQuery({ queryKey: ['inv', 'material-imports'], queryFn: () => api.get<MaterialImportResult[]>('/api/inventory/material-imports'), enabled });

export function MaterialImportPage() {
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidateInventory = useInvalidateInventory();
  const allowed = can('inventory.master');
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<MaterialImportPreview | null>(null);
  const [result, setResult] = useState<MaterialImportResult | null>(null);
  // 每换一次文件就加一：晚回来的预览对不上现在选的文件，丢掉
  const selection = useRef(0);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useErpPending(['erp_import']);
  const history = useMaterialImports(allowed);
  if (!allowed) return <Navigate to="/inventory/master" replace />;

  const invalidate = async () => {
    await invalidateInventory();
    await qc.invalidateQueries({ queryKey: ['inv', 'material-imports'] });
  };
  const reset = () => {
    selection.current += 1;
    setFile(null);
    setPreview(null);
    setError(null);
  };
  const body = () => ({ fileName: file!.fileName, csv: file!.csv, xlsxBase64: file!.xlsxBase64, encoding: file!.encoding });

  const choose = async (f: File | undefined) => {
    reset();
    setResult(null);
    if (!f) return;
    const ticket = selection.current;
    setBusy('read');
    try {
      const loaded = await loadTableFile(f);
      if (selection.current === ticket) setFile(loaded);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const runPreview = async () => {
    if (!file) return;
    const ticket = selection.current;
    setBusy('preview');
    setError(null);
    try {
      const r = await api.post<MaterialImportPreview>('/api/inventory/material-imports/preview', body());
      if (selection.current === ticket) setPreview(r);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  // 写入带新的操作编号：先把编号与原请求记在本机并读回核对，记不下就不发；结果不明的由页面上方查回、原样重新提交或作废
  const apply = async () => {
    if (!file || !preview) return;
    if (pending.length > 0) return setError('上一次导入结果待确认：请先在页面上方查回、按原内容重新提交或作废');
    const clientKey = uuid();
    setBusy('apply');
    setError(null);
    try {
      const r = await sendErpOp<{ import: MaterialImportResult; replayed: boolean }>({
        key: clientKey,
        type: 'erp_import',
        url: '/api/inventory/material-imports',
        body: { ...body(), clientKey },
        summary: `物料 · ${file.fileName} · ${preview.rowCount} 行`,
        staffName: session.staff.displayName,
      });
      await invalidate();
      toast({ tone: 'success', title: r.replayed ? '这个文件之前已经导入过' : `已建 ${r.import.createdCount} 样物料`, body: r.import.fileName });
      reset();
      setResult(r.import);
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '导入结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废，不要改了文件再导入。' });
        reset();
      } else if (e instanceof ErpPendingStoreError) setError(`${e.message} 文件较大时也可以拆成几份分批导入。`);
      else setError(e instanceof ApiError ? e.message : errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader
        dateMode="calendar"
        title={
          <span className="flex items-center gap-2.5">
            <Link to="/inventory/master" className="tap relative -ml-1 flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink" aria-label="返回物料档案">
              <ArrowLeft className="size-[18px]" />
            </Link>
            批量导入物料
          </span>
        }
        subtitle="先预览；编码已存在的跳过，有问题的行不建，其余照常建。同一个文件只能写入一次"
      />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1080px] space-y-4 px-5 py-5 md:px-7" data-testid="material-import">
          <ErpPendingPanel types={['erp_import']} className="space-y-2" onFound={() => void invalidate()} />
          <section className="space-y-3 rounded-lg border border-line bg-card p-5 shadow-card">
            <div className="flex flex-wrap items-center gap-3">
              <a
                href={TEMPLATE_URL}
                download="物料导入模板.xlsx"
                className="tap relative flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
                data-testid="material-import-template"
              >
                <Download className="size-4" />
                下载模板
              </a>
              <span className="text-[12.5px] text-ink-3">Excel 模板带两行示例，导入前删掉</span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-ink-3">
              列：{MATERIAL_IMPORT_COLUMNS.join('、')}。{MATERIAL_IMPORT_REQUIRED.join('、')}必填；采购单位空着同库存单位，换算写「1 个采购单位合多少库存单位」（空着按 1）；小数位 0–3；参考价写元；
              默认供应商写供应商编码；管效期写「是」或「否」。一份最多 {MATERIAL_IMPORT_MAX_ROWS} 行。
            </p>
            <label className="flex cursor-pointer flex-wrap items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-3 text-[13px] hover:border-ink-3">
              <FileUp className="size-5 text-ink-3" />
              <span className="font-semibold">{file ? `${file.fileName}（${file.encoding}）` : '选择 CSV 或 Excel 文件'}</span>
              <input
                type="file"
                accept=".csv,.xlsx,text/csv"
                className="sr-only"
                aria-label="选择导入文件"
                disabled={busy === 'preview' || busy === 'apply'}
                onChange={(e) => void choose(e.target.files?.[0])}
                data-testid="material-import-file"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={!file} loading={busy === 'preview'} icon={<FileSearch className="size-4" />} onClick={runPreview} data-testid="material-import-preview">
                预览
              </Button>
              <Button
                variant="primary"
                disabled={!preview || preview.ready.length === 0 || !!preview.duplicateOf || pending.length > 0}
                loading={busy === 'apply'}
                icon={<CircleCheck className="size-4" />}
                onClick={apply}
                data-testid="material-import-apply"
              >
                {preview && preview.ready.length > 0 ? `建 ${preview.ready.length} 样物料` : '写入'}
              </Button>
            </div>
            {pending.length > 0 && <Notice tone="warning" title="上一次导入结果待确认：请先在页面上方处理，再写入新的一份" />}
            {error && <Notice tone="error" title={error} />}
          </section>

          {preview && (
            <section className="space-y-3" data-testid="material-import-preview-result">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="font-bold">共 {preview.rowCount} 行</span>
                <Badge tone="pine">能建 {preview.ready.length}</Badge>
                {preview.skipped.length > 0 && <Badge tone="lake">编码已存在、跳过 {preview.skipped.length}</Badge>}
                {preview.failed.length > 0 && <Badge tone="clay">有问题 {preview.failed.length}</Badge>}
              </div>
              {preview.duplicateOf && (
                <Notice tone="warning" title={`这个文件已经在 ${formatDateTime(preview.duplicateOf.createdAt)} 由 ${preview.duplicateOf.createdByName} 导入过`}>
                  同一个文件只能写入一次。
                </Notice>
              )}
              {preview.failed.length > 0 && <IssueList title="有问题的行（写入时不建，改好后可以另存一份再导入）" tone="clay" items={preview.failed} testId="material-import-failed" />}
              {preview.skipped.length > 0 && <IssueList title="编码已存在、跳过的行" tone="lake" items={preview.skipped} testId="material-import-skipped" />}
              {preview.ready.length > 0 && (
                <p className="text-[12.5px] text-ink-3">
                  能建的：
                  {preview.ready
                    .slice(0, 30)
                    .map((r) => `${r.code} ${r.name}`)
                    .join('、')}
                  {preview.ready.length > 30 && ` 等 ${preview.ready.length} 样`}
                </p>
              )}
            </section>
          )}

          {result && <ResultCard r={result} />}

          <section>
            <h2 className="mb-2 text-[13px] font-bold text-ink-2">导入记录</h2>
            {history.isPending ? (
              <Skeleton className="h-24" />
            ) : !history.data?.length ? (
              <EmptyState art="calm" title="还没有导入过物料" className="rounded-lg border border-dashed border-line-strong py-6" />
            ) : (
              <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card shadow-card">
                {history.data.map((h) => (
                  <HistoryRow key={h.id} h={h} />
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

function IssueList({ title, tone, items, testId }: { title: string; tone: 'clay' | 'lake'; items: MaterialImportIssue[]; testId: string }) {
  return (
    <div className={tone === 'clay' ? 'rounded-lg border border-clay/40 bg-clay-soft/30' : 'rounded-lg border border-line bg-card'} data-testid={testId}>
      <p className="border-b border-line/70 px-4 py-2 text-[12.5px] font-bold text-ink-2">{title}</p>
      <ul className="max-h-72 divide-y divide-line/70 overflow-y-auto text-[13px]">
        {items.map((i) => (
          <li key={`${i.row}-${i.message}`} className="px-4 py-2">
            <span className="num font-bold">第 {i.row} 行</span>
            {i.code && <span className="num ml-2 text-ink-3">{i.code}</span>}
            <span className="ml-2">{i.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ResultCard({ r }: { r: MaterialImportResult }) {
  return (
    <section className="space-y-3 rounded-lg border border-pine/40 bg-card p-4 shadow-card" data-testid="material-import-result">
      <p className="text-[14px] font-bold">
        {r.fileName}：建了 {r.createdCount} 样{r.skipped.length > 0 && `，跳过 ${r.skipped.length} 行`}
        {r.failed.length > 0 && `，失败 ${r.failed.length} 行`}
      </p>
      {r.failed.length > 0 && <IssueList title="失败的行" tone="clay" items={r.failed} testId="material-import-result-failed" />}
      {r.skipped.length > 0 && <IssueList title="跳过的行（编码已存在）" tone="lake" items={r.skipped} testId="material-import-result-skipped" />}
    </section>
  );
}

function HistoryRow({ h }: { h: MaterialImportResult }) {
  const [open, setOpen] = useState(false);
  const problems = h.skipped.length + h.failed.length;
  return (
    <li className="px-4 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">{h.fileName}</span>
        <span className="text-ink-3">
          {h.rowCount} 行 · 建了 {h.createdCount} 样{h.skipped.length > 0 && ` · 跳过 ${h.skipped.length}`}
          {h.failed.length > 0 && ` · 失败 ${h.failed.length}`} · {h.createdByName} · {formatDateTime(h.createdAt)}
        </span>
        <span className="flex-1" />
        {problems > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)}>
            {open ? '收起' : '看跳过与失败的行'}
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2">
          {h.failed.length > 0 && <IssueList title="失败的行" tone="clay" items={h.failed} testId={`material-import-history-failed-${h.id}`} />}
          {h.skipped.length > 0 && <IssueList title="跳过的行（编码已存在）" tone="lake" items={h.skipped} testId={`material-import-history-skipped-${h.id}`} />}
        </div>
      )}
    </li>
  );
}
