import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CircleCheck, Download, FileSearch, FileUp } from 'lucide-react';
import { SUPPLIER_ARCHIVE_PATH } from '@shared/erp';
import {
  PAY_TERMS_LABELS,
  SUPPLIER_ENTITY_LABELS,
  SUPPLIER_IMPORT_MAX_ROWS,
  type SupplierProfileImportLine,
  type SupplierProfileImportPreview,
  type SupplierProfileImportResult,
  type SupplierProfileImportSettleLine,
} from '@shared/supplier-profile';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { useCan, useSession } from '../../lib/session';
import { useTableImport } from '../../lib/useTableImport';
import { formatDateTime, uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Badge, Button, Notice, Skeleton } from '../../components/ui';
import { useInvalidateInventory } from './queries';

// 供应商按模板导入（需求 10，店主 2026-12-10《供应商入库信息表模版》，docs/ERP_SUPPLY_1209.md 第 7 节）：
// 下载模板 → 新增供应商的同事填「供应商主档」、应付岗填「结算资料」→ 预览 → 写入。
// 已有的供应商跳过、不覆盖；新的一律先「待审核」（补登营业执照、负责人准入）；有一处问题整份不写。

const TEMPLATE_URL = '/api/inventory/supplier-imports/template';
const HISTORY_KEY = ['inv', 'supplier-imports'];

export function SupplierImportPage() {
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidateInventory = useInvalidateInventory();
  const canMain = can('inventory.master');
  const canSettle = can('payable.manage');
  const allowed = canMain || canSettle;
  const { file, preview, busy, setBusy, error, setError, reset, choose: chooseFile, runPreview: previewWith } = useTableImport<SupplierProfileImportPreview>();
  const [result, setResult] = useState<SupplierProfileImportResult | null>(null);
  const pending = useErpPending(['erp_import']);
  const history = useQuery({ queryKey: HISTORY_KEY, queryFn: () => api.get<SupplierProfileImportResult[]>('/api/inventory/supplier-imports'), enabled: allowed });
  if (!allowed) return <Navigate to={SUPPLIER_ARCHIVE_PATH} replace />;

  const invalidate = async () => {
    await invalidateInventory();
    await qc.invalidateQueries({ queryKey: HISTORY_KEY });
  };
  const body = () => ({ fileName: file!.fileName, csv: file!.csv, xlsxBase64: file!.xlsxBase64, encoding: file!.encoding });
  const choose = (f: File | undefined) => {
    setResult(null);
    return chooseFile(f);
  };
  const runPreview = () => previewWith(() => api.post<SupplierProfileImportPreview>('/api/inventory/supplier-imports/preview', body()));
  const work = preview ? preview.createCount + preview.settleLines.filter((l) => l.target.kind === 'existing').length : 0;
  const blocked = !preview || preview.issues.length > 0 || work === 0 || !!preview.duplicateOf || pending.length > 0;

  // 写入带新的操作编号：先把编号与原请求记在本机并读回核对，记不下就不发；结果不明的由页面上方查回、原样重新提交或作废
  const apply = async () => {
    if (!file || !preview) return;
    if (pending.length > 0) return setError('上一次导入结果待确认：请先在页面上方查回、按原内容重新提交或作废');
    const clientKey = uuid();
    setBusy('apply');
    setError(null);
    try {
      const r = await sendErpOp<{ import: SupplierProfileImportResult; replayed: boolean }>({
        key: clientKey,
        type: 'erp_import',
        url: '/api/inventory/supplier-imports',
        body: { ...body(), clientKey },
        summary: `供应商（按模板） · ${file.fileName} · 主档 ${preview.mainCount} 行、结算资料 ${preview.settleCount} 行`,
        staffName: session.staff.displayName,
      });
      await invalidate();
      toast({ tone: 'success', title: r.replayed ? '这个文件之前已经导入过' : resultTitle(r.import), body: r.import.fileName });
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
            <Link to={SUPPLIER_ARCHIVE_PATH} className="tap relative -ml-1 flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink" aria-label="返回供应商档案">
              <ArrowLeft className="size-[18px]" />
            </Link>
            按模板导入供应商
          </span>
        }
        subtitle="已有的供应商跳过、不覆盖；新的先「待审核」。有一处问题整份不写，按预览改好再导"
      />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1080px] space-y-4 px-5 py-5 md:px-7" data-testid="supplier-import">
          <ErpPendingPanel types={['erp_import']} className="space-y-2" onFound={() => void invalidate()} />
          <section className="space-y-3 rounded-lg border border-line bg-card p-5 shadow-card">
            <div className="flex flex-wrap items-center gap-3">
              <a
                href={TEMPLATE_URL}
                download="供应商入库信息表.xlsx"
                className="tap relative flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
                data-testid="supplier-import-template"
              >
                <Download className="size-4" />
                下载模板
              </a>
              <span className="text-[12.5px] text-ink-3">《供应商入库信息表》：供应商主档、结算资料两张录入表，加一张填写说明</span>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-[12.5px] leading-relaxed text-ink-3">
              <li>
                <b className="text-ink-2">供应商主档</b>
                ：新增供应商的同事填。统一社会信用代码、编码或全称与档案里已有的对上就跳过；新的一律先「待审核」，在供应商档案里补登营业执照、负责人准入后才能下采购单；写「停用」的建成停用；编码空着的按
                S + 流水号编。
              </li>
              <li>
                <b className="text-ink-2">结算资料</b>
                ：应付岗填，可以和主档一起导，也可以以后单独导（按编码或全称对上档案里的供应商）。带了收款账户的，要另一位应付或店主在供应商的「收款账户」里复核，批量付款才用它。
              </li>
              <li>CSV 只能放一张表；Excel 按工作表名「供应商主档」「结算资料」读。一份最多 {SUPPLIER_IMPORT_MAX_ROWS} 家。</li>
            </ul>
            {!canMain && <Notice tone="info" title="你能导入的是结算资料：主档要有「维护物料、供应商、部门档案」的同事导入" />}
            {!canSettle && <Notice tone="info" title="结算资料要应付岗导入：表里「结算资料」那张空着就行" />}
            <label className="flex cursor-pointer flex-wrap items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-3 text-[13px] hover:border-ink-3">
              <FileUp className="size-5 text-ink-3" aria-hidden />
              <span className="font-semibold">{file ? `${file.fileName}（${file.encoding}）` : '选择 Excel 或 CSV 文件'}</span>
              <input
                type="file"
                accept=".xlsx,.csv,text/csv"
                className="sr-only"
                aria-label="选择导入文件"
                disabled={busy === 'preview' || busy === 'apply'}
                onChange={(e) => void choose(e.target.files?.[0])}
                data-testid="supplier-import-file"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={!file}
                loading={busy === 'preview'}
                icon={<FileSearch className="size-4" />}
                onClick={() => void runPreview()}
                data-testid="supplier-import-preview"
              >
                预览
              </Button>
              <Button variant="primary" disabled={blocked} loading={busy === 'apply'} icon={<CircleCheck className="size-4" />} onClick={apply} data-testid="supplier-import-apply">
                {applyLabel(preview)}
              </Button>
            </div>
            {preview && preview.issues.length > 0 && <p className="text-[12.5px] text-clay">有 {preview.issues.length} 处问题，改好表以后重新选文件预览</p>}
            {pending.length > 0 && <Notice tone="warning" title="上一次导入结果待确认：请先在页面上方处理，再写入新的一份" />}
            {error && <Notice tone="error" title={error} />}
          </section>

          {preview && <PreviewView p={preview} />}
          {result && <ResultCard r={result} />}

          <section>
            <h2 className="mb-2 text-[13px] font-bold text-ink-2">导入记录</h2>
            {history.isPending ? (
              <Skeleton className="h-24" />
            ) : !history.data?.length ? (
              <EmptyState art="calm" title="还没有按模板导入过供应商" className="rounded-lg border border-dashed border-line-strong py-6" />
            ) : (
              <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card shadow-card" data-testid="supplier-import-history">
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

function applyLabel(p: SupplierProfileImportPreview | null) {
  if (!p || p.issues.length > 0) return '写入';
  const settleOld = p.settleLines.filter((l) => l.target.kind === 'existing').length;
  const parts = [p.createCount > 0 && `新建 ${p.createCount} 家`, settleOld > 0 && `写 ${settleOld} 家已有供应商的结算资料`].filter(Boolean);
  return parts.length ? parts.join('、') : '写入';
}

function PreviewView({ p }: { p: SupplierProfileImportPreview }) {
  const lineCols: DataColumn<SupplierProfileImportLine>[] = [
    { key: 'row', header: '行', numeric: true, cell: (l) => l.row },
    { key: 'name', header: '供应商全称', cell: (l) => <span className="font-semibold">{l.name}</span>, cellClassName: 'max-w-[16rem] whitespace-normal [overflow-wrap:anywhere]' },
    { key: 'code', header: '编码', cell: (l) => (l.code ? <span className="num">{l.code}</span> : <span className="text-ink-3">写入时编号</span>) },
    { key: 'entity', header: '主体类型', cell: (l) => (l.entityType ? SUPPLIER_ENTITY_LABELS[l.entityType] : '—') },
    { key: 'credit', header: '统一社会信用代码', cell: (l) => <span className="num">{l.creditCode || '—'}</span> },
    { key: 'contact', header: '联系人', cell: (l) => `${l.contact} ${l.phone}` },
    {
      key: 'outcome',
      header: '导入后',
      cell: (l) =>
        l.outcome.kind === 'skip' ? (
          <Badge tone="lake">
            已有 {l.outcome.existingCode}，跳过（{l.outcome.reason}）
          </Badge>
        ) : (
          <span className="flex flex-wrap gap-1">
            <Badge tone={l.outcome.status === 'inactive' ? 'neutral' : 'yuzu'}>{l.outcome.status === 'inactive' ? '新建 · 停用' : '新建 · 待审核'}</Badge>
            {l.settlement && <Badge tone="pine">带结算资料</Badge>}
          </span>
        ),
      cellTestId: (l) => `supplier-import-outcome-${l.row}`,
    },
  ];
  const settleCols: DataColumn<SupplierProfileImportSettleLine>[] = [
    { key: 'row', header: '行', numeric: true, cell: (l) => l.row },
    { key: 'name', header: '供应商', cell: (l) => <span className="font-semibold">{l.name}</span>, cellClassName: 'max-w-[16rem] whitespace-normal [overflow-wrap:anywhere]' },
    { key: 'target', header: '对上', cell: (l) => (l.target.kind === 'new' ? `主档第 ${l.target.mainRow} 行（新建）` : `档案里的 ${l.target.code}`) },
    { key: 'terms', header: '结算方式', cell: (l) => (l.payTerms ? PAY_TERMS_LABELS[l.payTerms] : '—') },
    { key: 'days', header: '账期', numeric: true, cell: (l) => (l.paymentDays === null ? '—' : `${l.paymentDays} 天`) },
    { key: 'currency', header: '币种', cell: (l) => <span className="num">{l.currency}</span> },
    {
      key: 'bank',
      header: '收款账户',
      cell: (l) => (l.bank ? <Badge tone="ember">带了，待复核</Badge> : <span className="text-ink-3">没带</span>),
      cellTestId: (l) => `supplier-import-bank-${l.row}`,
    },
  ];
  return (
    <section className="space-y-3" data-testid="supplier-import-preview-result">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="font-bold">
          主档 {p.mainCount} 家 · 结算资料 {p.settleCount} 行
        </span>
        <Badge tone="pine">新建 {p.createCount}</Badge>
        {p.skipCount > 0 && <Badge tone="lake">已有、跳过 {p.skipCount}</Badge>}
        {p.issues.length > 0 && <Badge tone="clay">有问题 {p.issues.length}</Badge>}
      </div>
      {p.duplicateOf && (
        <Notice tone="warning" title={`这个文件已经在 ${formatDateTime(p.duplicateOf.createdAt)} 由 ${p.duplicateOf.createdByName} 导入过`}>
          同一个文件只能写入一次；要补的内容另存一份再导。
        </Notice>
      )}
      {p.issues.length > 0 && (
        <div className="rounded-lg border border-clay/40 bg-clay-soft/30" data-testid="supplier-import-issues">
          <p className="border-b border-line/70 px-4 py-2 text-[12.5px] font-bold text-ink-2">有问题的地方（整份不写入）</p>
          <ul className="max-h-72 divide-y divide-line/70 overflow-y-auto overscroll-contain text-[13px]">
            {p.issues.map((i) => (
              <li key={`${i.sheet}-${i.row}-${i.message}`} className="px-4 py-2">
                <span className="font-bold">
                  {i.sheet} 第 <span className="num">{i.row}</span> 行
                </span>
                <span className="ml-2">{i.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {p.notices.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-line bg-card px-4 py-3 text-[12.5px] leading-relaxed text-ink-2" data-testid="supplier-import-notices">
          {p.notices.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {p.lines.length > 0 && <DataTable caption="供应商主档" columns={lineCols} rows={p.lines} rowKey={(l) => String(l.row)} testId="supplier-import-lines" />}
      {p.settleLines.length > 0 && <DataTable caption="结算资料" columns={settleCols} rows={p.settleLines} rowKey={(l) => String(l.row)} testId="supplier-import-settle" />}
    </section>
  );
}

function ResultCard({ r }: { r: SupplierProfileImportResult }) {
  return (
    <section className="space-y-2 rounded-lg border border-pine/40 bg-card p-4 shadow-card" data-testid="supplier-import-result">
      <p className="text-[14px] font-bold">
        {r.fileName}：{resultTitle(r)}
      </p>
      <ResultLists r={r} />
    </section>
  );
}

function ResultLists({ r }: { r: SupplierProfileImportResult }) {
  return (
    <div className="space-y-1.5 text-[13px] leading-relaxed text-ink-2">
      {r.created.length > 0 && (
        <p>
          <b>新建（待审核）</b>：{r.created.map((c) => `${c.code} ${c.name}`).join('、')}
        </p>
      )}
      {r.settled.length > 0 && (
        <p>
          <b>写了结算资料</b>：{r.settled.map((s) => `${s.code} ${s.name}${s.bank ? '（改了收款账户）' : ''}`).join('、')}
        </p>
      )}
      {r.skipped.length > 0 && (
        <p>
          <b>已有、跳过</b>：{r.skipped.map((s) => `第 ${s.row} 行 ${s.code} ${s.name}（${s.reason}）`).join('、')}
        </p>
      )}
    </div>
  );
}

function HistoryRow({ h }: { h: SupplierProfileImportResult }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="px-4 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold [overflow-wrap:anywhere]">{h.fileName}</span>
        <span className="text-ink-3">
          {resultTitle(h)} · {h.createdByName} · {formatDateTime(h.createdAt)}
        </span>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)}>
          {open ? '收起' : '看明细'}
        </Button>
      </div>
      {open && (
        <div className="mt-2">
          <ResultLists r={h} />
        </div>
      )}
    </li>
  );
}

/** 一句话：新建几家、写了几家的结算资料、跳过几家 */
function resultTitle(r: SupplierProfileImportResult) {
  const bank = r.settled.filter((s) => s.bank).length;
  return [
    r.created.length > 0 && `新建 ${r.created.length} 家（待审核）`,
    r.settled.length > 0 && `写了 ${r.settled.length} 家的结算资料${bank ? `（${bank} 家改了收款账户，待复核）` : ''}`,
    r.skipped.length > 0 && `跳过已有的 ${r.skipped.length} 家`,
  ]
    .filter(Boolean)
    .join('，');
}
