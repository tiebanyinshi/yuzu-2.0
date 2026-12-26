// 部门提需求的表格导入（供应链二次整改 02，docs/ERP_ROUND2.md 第 3 节）：「提需求」页的「导入表格」。
// 下载模板（需求表带下拉与提示、填写说明、选项）→ 选 Excel 或 CSV → 预览（逐行核对，有问题的行标红、写明哪一列为什么）→ 导入；
// 导入出来的需求单都是「待审核」，与手填的一样审核、截单。同一份文件再导入要勾「确认再导入一次」。
// 导入带操作编号（业务类型与手填的需求单一样）：结果不明时记在本机，页面上方查回、按原内容重新提交或作废（AGENTS.md）。

import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { Download } from 'lucide-react';
import { formatAmount } from '@shared/money';
import { formatQty } from '@shared/quantity';
import { DEPT_SHEET_LINES_PER_REQUEST, DEPT_SHEET_MAX_ROWS, DEPT_SHEET_REQUIRED, PRIORITY_LABELS, type DeptSheetPreview, type DeptSheetResult } from '@shared/requests';
import { api } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DataTable } from '../../components/DataTable';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Button, ConfirmCheck, Notice } from '../../components/ui';
import { PriorityDot, ImportGroups, ImportedRequests } from './parts';
import { useInvalidateRequests, useRequestMeta } from './queries';
import { fileBody, ImportButtons, ImportFilePicker, useErpTableImport } from '../inventory/importParts';
import { BackTitle } from '../inventory/formParts';

export function RequestSheetImportPage() {
  const can = useCan();
  const toast = useToast();
  const navigate = useNavigate();
  const invalidate = useInvalidateRequests();
  const [repeat, setRepeat] = useState(false);
  const { file, preview, busy, error, pending, choose, runPreview: previewWith, apply: write } = useErpTableImport<DeptSheetPreview>({ types: ['purchase_request'], onReset: () => setRepeat(false) });
  const [result, setResult] = useState<DeptSheetResult | null>(null);
  // 下单人暂时看不到价格（2026-12-09 需求 1）：核对表里不出「参考单价」一列
  const seesPrices = useRequestMeta().data?.me.seesPrices !== false;
  if (!can('request.create')) return <Navigate to="/erp/requests" replace />;

  const runPreview = () =>
    previewWith(async (f) => {
      const r = await api.post<DeptSheetPreview>('/api/erp/requests/sheet/preview', fileBody(f));
      setRepeat(false);
      return r;
    });
  const apply = async () => {
    if (!file || !preview) return;
    await write<DeptSheetResult>({
      type: 'purchase_request',
      url: '/api/erp/requests/sheet/import',
      body: { ...fileBody(file), confirmRepeat: repeat },
      summary: `表格导入 · ${file.fileName} · ${preview.rows.length} 行`,
      ok: async (r) => {
        await invalidate();
        setResult(r);
        toast({ tone: 'success', title: r.replayed ? '这次导入之前已经办好了' : `已导入 ${r.import.rowCount} 行，合成 ${r.import.requestCount} 张需求单`, body: '都是待审核，等采购审核' });
      },
      // 预览以后别人刚导入过同一份文件：重新预览，显示是谁什么时候导入的
      recheck: { codes: ['IMPORT_REPEAT'], run: runPreview },
      stuck: '上一张需求单（或上一次导入）结果待确认：请先在页面上方查回、按原内容重新提交或作废',
    });
  };

  const blocked = !preview || preview.issueCount > 0 || (!!preview.previous && !repeat) || pending.length > 0;
  const lineCount = preview ? preview.rows.length : 0;
  return (
    <>
      <PageHeader
        dateMode="calendar"
        title={<BackTitle to="/erp/requests/new" back="返回提需求" title="导入表格" />}
        subtitle="按模板一次填好多行需求，导入后都是待审核的需求单（与手填的一样审核、截单）"
      />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] space-y-4 px-5 py-5 md:px-7" data-testid="request-sheet">
          <ErpPendingPanel types={['purchase_request']} className="space-y-2" onFound={(_, ref) => navigate(`/erp/requests?request=${ref.refId}`)} />
          <section className="space-y-3 rounded-lg border border-line bg-card p-5 shadow-card">
            <div className="flex flex-wrap items-center gap-3">
              <a href="/api/erp/requests/sheet/template" download data-testid="request-sheet-template">
                <Button size="sm" variant="secondary" icon={<Download className="size-4" />}>
                  下载模板（部门需求表）
                </Button>
              </a>
              <span className="text-[12.5px] text-ink-3">
                模板里有填写说明和下拉（部门、物品、用途、优先级）；{DEPT_SHEET_REQUIRED.join('、')}必填。只收物料档案里已有的物品——新产品要带参考链接和图片，请在「提需求」页面上填。 一份最多{' '}
                {DEPT_SHEET_MAX_ROWS} 行，按部门 + 优先级 + 期望到货日期合成需求单，一张最多 {DEPT_SHEET_LINES_PER_REQUEST} 行。
              </span>
            </div>
            <ImportFilePicker
              file={file}
              busy={busy}
              onPick={(f) => {
                setResult(null);
                return choose(f);
              }}
              label="选择需求表"
              testId="request-sheet-file"
            />
            <ImportButtons
              hasFile={!!file}
              busy={busy}
              blocked={blocked}
              onPreview={runPreview}
              onApply={apply}
              applyLabel={preview && preview.issueCount === 0 ? `导入（合成 ${preview.groups.length} 张需求单）` : '导入'}
              testId="request-sheet"
            />
            {error && <Notice tone="error" title={error} />}
          </section>

          {preview && (
            <section className="space-y-3 rounded-lg border border-line bg-card p-5 shadow-card" data-testid="request-sheet-preview-result">
              {preview.issueCount > 0 ? (
                <Notice tone="error" title={`有 ${preview.issueCount} 行要先改好`}>
                  标红的行在最后一列写着哪一列、为什么；有一行有问题整份都不导入。在 Excel 里改好后重新选择文件、再预览。
                </Notice>
              ) : (
                <Notice tone="success" title={`${lineCount} 行都能导入，合成 ${preview.groups.length} 张需求单`}>
                  <ImportGroups groups={preview.groups} />
                </Notice>
              )}
              {preview.previous && (
                <div className="space-y-2" data-testid="request-sheet-previous">
                  <Notice tone="warning" title={`这份文件 ${formatDateTime(preview.previous.createdAt)} ${preview.previous.createdByName} 导入过`}>
                    上次合成了 {preview.previous.requestCount} 张需求单。每周补货用同一份表的可以再导入一次；不是的话请检查是不是选错了文件。
                  </Notice>
                  {preview.issueCount === 0 && (
                    <ConfirmCheck checked={repeat} onChange={setRepeat} tone="clay">
                      <span data-testid="request-sheet-repeat">确认再导入一次</span>
                    </ConfirmCheck>
                  )}
                </div>
              )}
              <DataTable
                variant="plain"
                tableClassName="min-w-[980px]"
                rows={preview.rows}
                rowKey={(r) => r.row}
                rowClassName={(r) => cn('align-top', r.issues.length > 0 && 'bg-clay-soft/40')}
                rowTestId={(r) => `request-sheet-row-${r.row}`}
                columns={[
                  { key: 'row', header: '行', cellClassName: 'num text-ink-3', cell: (r) => r.row },
                  { key: 'department', header: '部门', cellClassName: 'whitespace-nowrap', cell: (r) => r.department?.name ?? (r.departmentText || '—') },
                  {
                    key: 'item',
                    header: '物品',
                    cell: (r) => (
                      <>
                        {r.material ? r.material.name : r.name || '—'}
                        {r.material && <span className="num ml-1 text-[12px] text-ink-3">{r.material.code}</span>}
                      </>
                    ),
                  },
                  { key: 'purpose', header: '用途', cellClassName: 'whitespace-nowrap', cell: (r) => r.purpose || '—' },
                  {
                    key: 'qty',
                    header: '数量',
                    numeric: true,
                    cellClassName: 'whitespace-nowrap',
                    cell: (r) => (
                      <>
                        {r.qtyMilli !== null ? formatQty(r.qtyMilli) : '—'} {r.unit}
                      </>
                    ),
                  },
                  {
                    key: 'priority',
                    header: '优先级',
                    cellClassName: 'whitespace-nowrap',
                    cell: (r) => (
                      <span className="inline-flex items-center gap-1">
                        <PriorityDot priority={r.priority} />
                        {PRIORITY_LABELS[r.priority]}
                      </span>
                    ),
                  },
                  { key: 'needBy', header: '期望到货', cellClassName: 'num whitespace-nowrap', cell: (r) => r.needBy ?? '—' },
                  ...(seesPrices
                    ? [
                        {
                          key: 'refPrice',
                          header: '参考单价',
                          numeric: true,
                          cellClassName: 'whitespace-nowrap',
                          cell: (r: DeptSheetPreview['rows'][number]) => (r.refPriceCents !== null ? `¥${formatAmount(r.refPriceCents)}` : '—'),
                        },
                      ]
                    : []),
                  { key: 'issues', header: '问题', headerClassName: 'w-[36%]', cellClassName: 'text-[12.5px] font-semibold text-clay', cell: (r) => r.issues.join('；') },
                ]}
              />
            </section>
          )}

          {result && (
            <section className="space-y-2 rounded-lg border border-pine/30 bg-pine-tint/40 p-5" data-testid="request-sheet-done">
              <p className="text-[14px] font-bold">
                已导入 {result.import.rowCount} 行，合成 {result.import.requestCount} 张需求单（待审核）
              </p>
              <ImportedRequests requests={result.requests} />
              <Link to="/erp/requests" className="text-[13px] font-bold text-lake hover:underline">
                回采购需求单
              </Link>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
