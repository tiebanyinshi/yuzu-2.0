import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CircleCheck, Download, FileSearch, FileUp } from 'lucide-react';
import { MATERIAL_ARCHIVE_PATH } from '@shared/erp';
import {
  MATERIAL_CODE_ROLE_LABELS,
  MATERIAL_IMPORT_MAX_ROWS,
  MATERIAL_IMPORT_MODE_LABELS,
  type MaterialCodeChoice,
  type MaterialImportIssue,
  type MaterialImportMode,
  type MaterialImportPreview,
  type MaterialImportResult,
} from '@shared/inventory';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { useCan, useSession } from '../../lib/session';
import { useTableImport } from '../../lib/useTableImport';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { useInvalidateInventory } from './queries';

// 物料批量导入（8.3.14 ERP V1.1 FR-04；8.3.60 认 SCM 商品分类明细等三种表、加「全部覆盖」）：下载模板 → 选方式 → 选 CSV 或 Excel → 预览（逐行校验）→ 写入。
// 追加：编码已存在的跳过；全部覆盖：编码已有的按表更新、原物品编号对上的改成新编号、表里没有的停用（要再勾一次确认）。
// 有问题的行不建、不改，其余照常；结果写明建了、更新了、停用了几样，跳过与失败的行号和原因（导入记录里留着）。
// 店主 2026-12-10（SKU 维护与物料档案合一，docs/ERP_SUPPLY_1209.md 第 14 节）：表头像编码的列（SCM 编码、商品编码、货号……）都认；
// 两列以上时预览里列出来，导入的人定哪一列当 SKU 编码、哪一列记原编码或条形码；两列以上都像 SKU 编码的必须先选。

const TEMPLATE_URL = '/api/inventory/material-imports/template';
const useMaterialImports = (enabled: boolean) => useQuery({ queryKey: ['inv', 'material-imports'], queryFn: () => api.get<MaterialImportResult[]>('/api/inventory/material-imports'), enabled });

export function MaterialImportPage() {
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidateInventory = useInvalidateInventory();
  const allowed = can('inventory.master');
  const { file, preview, setPreview, busy, setBusy, error, setError, reset, choose: chooseFile, runPreview: previewWith } = useTableImport<MaterialImportPreview>();
  const [result, setResult] = useState<MaterialImportResult | null>(null);
  const [mode, setMode] = useState<MaterialImportMode>('append');
  const [confirmed, setConfirmed] = useState(false);
  // 编码列的用途：null = 按表头猜（两列以上都像 SKU 编码时预览会要求选）；换了文件清掉
  const [columns, setColumns] = useState<MaterialCodeChoice | null>(null);
  const pending = useErpPending(['erp_import']);
  const history = useMaterialImports(allowed);
  if (!allowed) return <Navigate to={MATERIAL_ARCHIVE_PATH} replace />;

  const invalidate = async () => {
    await invalidateInventory();
    await qc.invalidateQueries({ queryKey: ['inv', 'material-imports'] });
  };
  const body = (overwriteOld = false, cols = columns) => ({
    fileName: file!.fileName,
    csv: file!.csv,
    xlsxBase64: file!.xlsxBase64,
    encoding: file!.encoding,
    mode,
    overwriteOld,
    columns: cols,
  });
  // 换了方式，原来的预览不算数，要重新预览、重新确认
  const changeMode = (m: MaterialImportMode) => {
    setMode(m);
    setPreview(null);
    setConfirmed(false);
  };

  const choose = (f: File | undefined) => {
    setResult(null);
    setConfirmed(false);
    setColumns(null);
    return chooseFile(f);
  };
  const runPreview = (overwriteOld = false, cols = columns) => {
    setConfirmed(false);
    return previewWith(() => api.post<MaterialImportPreview>('/api/inventory/material-imports/preview', body(overwriteOld, cols)));
  };
  // 改了编码列的用途：照新的选择重新预览（追加时原编号覆盖的勾选跟着清掉，换了原编码列它就不算数了）
  const pickColumns = (cols: MaterialCodeChoice) => {
    setColumns(cols);
    return runPreview(false, cols);
  };
  const replace = preview?.mode === 'replace';
  const workCount = preview ? preview.ready.length + preview.updates.length : 0;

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
        body: { ...body(preview.overwriteOld, preview.codeChoice), clientKey, confirmReplace: confirmed },
        summary: `物料${preview.mode === 'replace' ? '（全部覆盖）' : ''} · ${file.fileName} · ${preview.rowCount} 行`,
        staffName: session.staff.displayName,
      });
      await invalidate();
      toast({ tone: 'success', title: r.replayed ? '这个文件之前已经这样导入过' : resultTitle(r.import), body: r.import.fileName });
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
            <Link to={MATERIAL_ARCHIVE_PATH} className="tap relative -ml-1 flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink" aria-label="返回 SKU 维护">
              <ArrowLeft className="size-[18px]" />
            </Link>
            批量导入物料
          </span>
        }
        subtitle="先选方式再预览；有问题的行不建、不改，其余照常。同一个文件同一种方式只能写入一次"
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
              <span className="text-[12.5px] text-ink-3">SCM 商品分类明细的样式，带两行示例，导入前删掉</span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-ink-3">
              认得三种表：下载的模板（SCM 商品分类明细）、物资编码总表、SKU 编码清单，以及原来的模板（编码、名称、库存单位……）。表头在前 12 行里自动找，多张工作表用第一张认得出表头的。
              分类按「物资大类/物资子类」记，使用对象（B 员工用、C 顾客用）、采购状态、区域、用途记进备注；单位空着的暂按「个」建；年采购单价记成参考价。一份最多 {MATERIAL_IMPORT_MAX_ROWS} 行。
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[13px] font-bold text-ink-2">导入方式</span>
              <Segmented
                ariaLabel="导入方式"
                value={mode}
                onChange={changeMode}
                options={(['append', 'replace'] as const).map((m) => ({ value: m, label: MATERIAL_IMPORT_MODE_LABELS[m], disabled: busy === 'preview' || busy === 'apply' }))}
              />
            </div>
            <p className="text-[12.5px] leading-relaxed text-ink-3" data-testid="material-import-mode-hint">
              {mode === 'append'
                ? '追加：只建表里的新编码，编码已有的跳过；原物品编号已有的，预览后会问你要不要覆盖（改成新编号、按表更新），不覆盖就跳过。'
                : '全部覆盖：只保留这次导入的物料——编码已有的按表更新，原物品编号对上的改成新编号，表里没有的物料停用（有库存流水，不能删；停用后档案里默认看不到，要用再启用）。已有出入库的物料不改库存单位。'}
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
              <Button
                variant="secondary"
                disabled={!file}
                loading={busy === 'preview'}
                icon={<FileSearch className="size-4" />}
                onClick={() => void runPreview()}
                data-testid="material-import-preview"
              >
                预览
              </Button>
              <Button
                variant="primary"
                disabled={!preview || preview.needsCodeChoice || workCount === 0 || !!preview.duplicateOf || pending.length > 0 || (replace && !confirmed)}
                loading={busy === 'apply'}
                icon={<CircleCheck className="size-4" />}
                onClick={apply}
                data-testid="material-import-apply"
              >
                {!preview || workCount === 0
                  ? '写入'
                  : replace
                    ? `全部覆盖（建 ${preview.ready.length}、更新 ${preview.updates.length}、停用 ${preview.deactivate.length}）`
                    : preview.updates.length > 0
                      ? `建 ${preview.ready.length} 样、覆盖原编号的 ${preview.updates.length} 样`
                      : `建 ${preview.ready.length} 样物料`}
              </Button>
            </div>
            {replace && preview && workCount > 0 && !preview.duplicateOf && (
              <ConfirmCheck tone="clay" checked={confirmed} onChange={setConfirmed}>
                <span data-testid="material-import-confirm-replace">
                  我确认全部覆盖：表里没有的 {preview.deactivate.length} 样物料会停用
                  {preview.deactivate.some((d) => d.hasStock) && `（其中 ${preview.deactivate.filter((d) => d.hasStock).length} 样还有库存）`}，{preview.updates.length} 样按表更新
                </span>
              </ConfirmCheck>
            )}
            {pending.length > 0 && <Notice tone="warning" title="上一次导入结果待确认：请先在页面上方处理，再写入新的一份" />}
            {error && <Notice tone="error" title={error} />}
          </section>

          {preview && (
            <section className="space-y-3" data-testid="material-import-preview-result">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="font-bold">共 {preview.rowCount} 行</span>
                <Badge tone="neutral">{preview.format === 'scm' ? 'SCM 明细 / 编码总表' : '原来的模板'}</Badge>
                <Badge tone="pine">能建 {preview.ready.length}</Badge>
                {replace && (
                  <Badge tone="lake">
                    按表更新 {preview.updates.length}
                    {preview.updates.some((u) => u.from) && `（改编码 ${preview.updates.filter((u) => u.from).length}）`}
                  </Badge>
                )}
                {replace && <Badge tone="ember">停用 {preview.deactivate.length}</Badge>}
                {!replace && preview.updates.length > 0 && <Badge tone="lake">覆盖原编号 {preview.updates.length}</Badge>}
                {preview.skipped.length > 0 && <Badge tone="lake">已存在、跳过 {preview.skipped.length}</Badge>}
                {preview.failed.length > 0 && <Badge tone="clay">有问题 {preview.failed.length}</Badge>}
                {preview.warnings.length > 0 && <Badge tone="yuzu">提醒 {preview.warnings.length}</Badge>}
              </div>
              {preview.codeColumns.length > 1 && (
                <CodeColumns preview={preview} choice={busy === 'preview' && columns ? columns : preview.codeChoice} busy={busy !== null} onPick={(c) => void pickColumns(c)} />
              )}
              {preview.duplicateOf && (
                <Notice tone="warning" title={`这个文件已经在 ${formatDateTime(preview.duplicateOf.createdAt)} 由 ${preview.duplicateOf.createdByName} 这样导入过`}>
                  同一个文件同一种方式只能写入一次。
                </Notice>
              )}
              {preview.failed.length > 0 && <IssueList title="有问题的行（写入时不建，改好后可以另存一份再导入）" tone="clay" items={preview.failed} testId="material-import-failed" />}
              {!replace && preview.oldMatches.length > 0 && (
                <div className="space-y-2 rounded-lg border border-yuzu/50 bg-yuzu-soft/40 p-4" data-testid="material-import-old-matches">
                  <p className="text-[13px] font-bold text-ink">有 {preview.oldMatches.length} 行的原物品编号在物品资料里已经有了，要不要覆盖？</p>
                  <p className="text-[12.5px] leading-relaxed text-ink-2">
                    覆盖：把原来那样物料改成表里的新编号，名称、分类、参考价等按表更新（库存与出入库记录跟着它，不另建）；不覆盖：这几行跳过，原物料不动。
                  </p>
                  <p className="max-h-40 overflow-y-auto text-[12.5px] leading-relaxed text-ink-2">
                    {preview.oldMatches
                      .slice(0, 200)
                      .map((m) => `第 ${m.row} 行 ${m.from}「${m.fromName}」→ ${m.code}「${m.name}」`)
                      .join('；')}
                    {preview.oldMatches.length > 200 && ` 等 ${preview.oldMatches.length} 行`}
                  </p>
                  <ConfirmCheck checked={preview.overwriteOld} onChange={(v) => void runPreview(v)}>
                    <span data-testid="material-import-overwrite-old">覆盖原编号的物料（{preview.oldMatches.length} 样）</span>
                  </ConfirmCheck>
                </div>
              )}
              {preview.skipped.length > 0 && <IssueList title="已存在、跳过的行" tone="lake" items={preview.skipped} testId="material-import-skipped" />}
              {preview.warnings.length > 0 && <IssueList title="提醒（照常导入）" tone="lake" items={preview.warnings} testId="material-import-warnings" />}
              {replace && preview.deactivate.length > 0 && (
                <NameList
                  title={`表里没有、要停用的物料（${preview.deactivate.length} 样）`}
                  items={preview.deactivate.map((d) => `${d.code} ${d.name}${d.hasStock ? '（有库存）' : ''}`)}
                  testId="material-import-deactivate"
                />
              )}
              {replace && preview.updates.length > 0 && (
                <NameList
                  title={`按表更新的物料（${preview.updates.length} 样）`}
                  items={preview.updates.map((u) => (u.from ? `${u.from} → ${u.code} ${u.name}` : `${u.code} ${u.name}`))}
                  testId="material-import-updates"
                />
              )}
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

/**
 * 编码列（店主 2026-12-10）：表里两列以上像编码时，列出每一列与前几行的值；一列当 SKU 编码（单选），其余的选记成原编码、条形码或不导。
 * 两列以上都像 SKU 编码的还没选时，上面不逐行核对、写入按钮不能点
 */
/**
 * choice：显示的用途——重新预览的时候先显示刚选的（点了马上看得到），预览回来以后照预览的（预览没成功就退回预览的那一份，与写入带的一样）
 */
function CodeColumns({ preview, choice, busy, onPick }: { preview: MaterialImportPreview; choice: MaterialCodeChoice | null; busy: boolean; onPick: (c: MaterialCodeChoice) => void }) {
  const c = choice;
  const roleOf = (index: number) => (!c ? null : c.code === index ? 'code' : c.oldCode === index ? 'oldCode' : c.barcode === index ? 'barcode' : null);
  // 选一列当 SKU 编码：它原来是原编码、条形码的，那一项空出来；其余的保持（没选过的按表头猜的用途带上）
  const asCode = (index: number) => {
    const guess = (role: 'oldCode' | 'barcode') => preview.codeColumns.find((x) => x.suggested === role && x.index !== index)?.index ?? null;
    const base = c ?? { code: index, oldCode: guess('oldCode'), barcode: guess('barcode') };
    onPick({ code: index, oldCode: base.oldCode === index ? null : base.oldCode, barcode: base.barcode === index ? null : base.barcode });
  };
  const setOther = (index: number, role: 'oldCode' | 'barcode' | 'none') => {
    if (!c) return;
    const next = { ...c, oldCode: c.oldCode === index ? null : c.oldCode, barcode: c.barcode === index ? null : c.barcode };
    if (role !== 'none') next[role] = index;
    onPick(next);
  };
  return (
    <div className={cn('space-y-2 rounded-lg border p-4', preview.needsCodeChoice ? 'border-yuzu/60 bg-yuzu-soft/40' : 'border-line bg-card')} data-testid="material-import-code-columns">
      <p className="text-[13px] font-bold text-ink">
        {preview.needsCodeChoice ? `表里有 ${preview.codeColumns.length} 列像编码，请选哪一列当 SKU 编码` : `表里有 ${preview.codeColumns.length} 列像编码，按下面的用途导入（可以改）`}
      </p>
      <p className="text-[12.5px] leading-relaxed text-ink-2">SKU 编码就是物品资料里的编码（最多 16 位）；其余的可以记成原编码（全部覆盖时把原编码的物料改成新编码）、条形码，或者不导。</p>
      <ul className="divide-y divide-line/70">
        {preview.codeColumns.map((col) => {
          const role = roleOf(col.index);
          return (
            <li key={col.index} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2" data-testid={`material-import-code-column-${col.index}`}>
              <label className="tap relative flex min-h-9 cursor-pointer items-center gap-2 text-[13px] font-bold">
                <input
                  type="radio"
                  name="material-import-code"
                  className="size-4 accent-pine"
                  checked={role === 'code'}
                  disabled={busy}
                  onChange={() => asCode(col.index)}
                  data-testid={`material-import-code-pick-${col.index}`}
                />
                {col.header}
              </label>
              <span className="num min-w-0 flex-1 truncate text-[12.5px] text-ink-3">{col.samples.length ? `如 ${col.samples.join('、')}` : '前几行都空着'}</span>
              {role === 'code' ? (
                <Badge tone="pine">{MATERIAL_CODE_ROLE_LABELS.code}</Badge>
              ) : c ? (
                <Select
                  aria-label={`${col.header} 记成`}
                  fullWidth={false}
                  className="h-8 w-[120px] text-[12.5px]"
                  value={role ?? 'none'}
                  disabled={busy}
                  onChange={(e) => setOther(col.index, e.target.value as 'oldCode' | 'barcode' | 'none')}
                  data-testid={`material-import-code-role-${col.index}`}
                >
                  <option value="oldCode">记成{MATERIAL_CODE_ROLE_LABELS.oldCode}</option>
                  <option value="barcode">记成{MATERIAL_CODE_ROLE_LABELS.barcode}</option>
                  <option value="none">不导</option>
                </Select>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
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
        {r.fileName}：{resultTitle(r)}
        {r.skipped.length > 0 && `，跳过 ${r.skipped.length} 行`}
        {r.failed.length > 0 && `，失败 ${r.failed.length} 行`}
      </p>
      {r.deactivated.length > 0 && <NameList title={`停用的物料（${r.deactivatedCount} 样）`} items={r.deactivated.map((d) => `${d.code} ${d.name}`)} testId="material-import-result-deactivated" />}
      {r.warnings.length > 0 && <IssueList title="提醒" tone="lake" items={r.warnings} testId="material-import-result-warnings" />}
      {r.failed.length > 0 && <IssueList title="失败的行" tone="clay" items={r.failed} testId="material-import-result-failed" />}
      {r.skipped.length > 0 && <IssueList title="跳过的行（已存在）" tone="lake" items={r.skipped} testId="material-import-result-skipped" />}
    </section>
  );
}

function HistoryRow({ h }: { h: MaterialImportResult }) {
  const [open, setOpen] = useState(false);
  const problems = h.skipped.length + h.failed.length + h.deactivated.length;
  return (
    <li className="px-4 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">{h.fileName}</span>
        <span className="text-ink-3">
          {h.rowCount} 行 · {resultTitle(h)}
          {h.skipped.length > 0 && ` · 跳过 ${h.skipped.length}`}
          {h.failed.length > 0 && ` · 失败 ${h.failed.length}`} · {h.createdByName} · {formatDateTime(h.createdAt)}
        </span>
        <span className="flex-1" />
        {problems > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)}>
            {open ? '收起' : '看明细'}
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2">
          {h.failed.length > 0 && <IssueList title="失败的行" tone="clay" items={h.failed} testId={`material-import-history-failed-${h.id}`} />}
          {h.skipped.length > 0 && <IssueList title="跳过的行（已存在）" tone="lake" items={h.skipped} testId={`material-import-history-skipped-${h.id}`} />}
          {h.deactivated.length > 0 && (
            <NameList
              title={`停用的物料（${h.deactivatedCount} 样${h.deactivatedCount > h.deactivated.length ? `，这里列前 ${h.deactivated.length} 样` : ''}）`}
              items={h.deactivated.map((d) => `${d.code} ${d.name}`)}
              testId={`material-import-history-deactivated-${h.id}`}
            />
          )}
        </div>
      )}
    </li>
  );
}

/** 一句话：建了、更新了、停用了几样 */
function resultTitle(r: MaterialImportResult) {
  if (r.mode !== 'replace') return r.updatedCount > 0 ? `建了 ${r.createdCount} 样，覆盖原编号的 ${r.updatedCount} 样` : `建了 ${r.createdCount} 样`;
  const renamed = r.renamedCount > 0 ? `（其中改编码 ${r.renamedCount}）` : '';
  return `全部覆盖：建了 ${r.createdCount} 样、更新 ${r.updatedCount} 样${renamed}、停用 ${r.deactivatedCount} 样`;
}

function NameList({ title, items, testId }: { title: string; items: string[]; testId: string }) {
  return (
    <div className="rounded-lg border border-line bg-card" data-testid={testId}>
      <p className="border-b border-line/70 px-4 py-2 text-[12.5px] font-bold text-ink-2">{title}</p>
      <p className="max-h-48 overflow-y-auto px-4 py-2 text-[13px] leading-relaxed text-ink-2">
        {items.slice(0, 300).join('、')}
        {items.length > 300 && ` 等 ${items.length} 样`}
      </p>
    </div>
  );
}
