// 出入库台账（8.1.20，docs/ERP_V8120.md，PENDING_DECISIONS「8.1.20」LD1–LD10）：「库管入库」页右上角的
// 「导入出入库台账」「导出台账」「下载模板」，以及导入页（/inventory/direct/import，代替 8.1.9 的「导入入库台账」）。
// 模板照门店的《仓库出入库记录》：一种物料一行，入库（日期、数量）、出库（日期、数量、领料人及部门）。
// 选 Excel 或 CSV → 预览（逐行核对，有问题的行标红、写明为什么；上期库存量、库存量对不上只提醒）→ 导入：入库生成库管入库、
// 出库生成部门领料，都马上生效。同一份文件只能导入一次；导出的台账只用来对账，不能再导入。
// 导入带操作编号（业务类型 ledger_import）：结果不明时记在本机，页面上方查回、按原内容重新提交或作废（AGENTS.md）；
// 8.1.9 旧模板的导入（receipt_import）结果待确认的也在这里查回。

import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { FileDown } from 'lucide-react';
import { LEDGER_LINES_PER_DOC, LEDGER_MAX_ROWS, type LedgerImportPreview, type LedgerImportResult, type LedgerImportRow } from '@shared/ledger-import';
import { formatAmount } from '@shared/money';
import { formatQty } from '@shared/quantity';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DataTable } from '../../components/DataTable';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Notice } from '../../components/ui';
import { useInvalidateInventory, useInvSettings } from './queries';

import { LEDGER_TEMPLATE_FILE, LEDGER_TEMPLATE_URL as TEMPLATE_URL, ledgerExportFile, ledgerExportUrl as exportUrl } from './LedgerActions';
import { fileBody, ImportButtons, ImportFilePicker, SheetLink, useErpTableImport } from './importParts';
import { BackTitle } from './formParts';

const qty = (milli: number, unit: string) => `${formatQty(milli)}${unit}`;

function flows(r: LedgerImportRow) {
  const unit = r.material?.inventoryUnit ?? '';
  return [
    ...r.ins.map((e) => `入 ${e.date ?? '?'} ${e.qtyMilli !== null ? qty(e.qtyMilli, unit) : '?'}`),
    ...r.outs.map(
      (e) =>
        `出 ${e.date ?? '?'} ${e.qtyMilli !== null ? qty(e.qtyMilli, unit) : '?'} → ${e.department ? `${e.department.name}${e.receiver && e.receiver !== e.department.name ? ` ${e.receiver}` : ''}` : e.who || '?'}`,
    ),
  ];
}

export function LedgerImportPage() {
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const invalidate = useInvalidateInventory();
  const settings = useInvSettings(can('inventory.operate'));
  const { file, preview, busy, error, pending, choose, runPreview: previewWith, apply: write } = useErpTableImport<LedgerImportPreview>({ types: ['ledger_import', 'receipt_import'] });
  const [result, setResult] = useState<LedgerImportResult | null>(null);
  const [month, setMonth] = useState(session.calendarToday.slice(0, 7));
  if (!can('inventory.operate')) return <Navigate to="/inventory" replace />;

  const runPreview = () => previewWith((f) => api.post<LedgerImportPreview>('/api/inventory/ledger/import/preview', fileBody(f)));
  const apply = async () => {
    if (!file || !preview) return;
    await write<LedgerImportResult>({
      type: 'ledger_import',
      url: '/api/inventory/ledger/import',
      body: { ...fileBody(file), previewDigest: preview.digest },
      summary: `出入库台账导入 · ${file.fileName} · ${preview.rows.length} 行`,
      ok: async (r) => {
        await invalidate();
        setResult(r);
        toast({
          tone: 'success',
          title: r.replayed ? '这次导入之前已经办好了' : `已导入 ${r.import.rowCount} 行`,
          body: `生成 ${r.import.receiptCount} 张库管入库、${r.import.issueCount} 张部门领料，都已生效`,
        });
      },
      recheck: { codes: ['IMPORT_REPEAT', 'IMPORT_STALE'], run: runPreview },
    });
  };

  const off = settings.data?.directReceipt === false;
  const blocked = off || !preview || preview.issueCount > 0 || !!preview.previous || preview.docs.length === 0 || pending.length > 0;
  const receipts = preview?.docs.filter((d) => d.kind === 'receipt').length ?? 0;
  const issues = (preview?.docs.length ?? 0) - receipts;
  return (
    <>
      <PageHeader
        dateMode="calendar"
        title={<BackTitle to="/inventory/direct/new" back="返回库管入库" title="导入入库台账" />}
        subtitle="导入即生效。同一份文件只能导入一次。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="month"
              value={month}
              max={session.calendarToday.slice(0, 7)}
              onChange={(e) => setMonth(e.target.value)}
              aria-label="导出哪个月"
              className="h-9 rounded-md border border-line-strong bg-card px-2 text-[13px] outline-none focus:border-pine"
              data-testid="ledger-export-month"
            />
            <SheetLink
              href={/^\d{4}-\d{2}$/.test(month) ? exportUrl(month) : undefined}
              download={ledgerExportFile(month)}
              label="导出台账"
              icon={<FileDown className="size-4" />}
              testId="ledger-export"
            />
            <SheetLink href={TEMPLATE_URL} download={LEDGER_TEMPLATE_FILE} testId="ledger-template" />
          </div>
        }
      />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] space-y-4 px-4 py-5 md:px-7" data-testid="ledger-import">
          <ErpPendingPanel types={['ledger_import', 'receipt_import']} className="space-y-2" onFound={() => void invalidate()} />
          {off && (
            <Notice tone="warning" title="库管入库已在库存设置里关掉">
              要用的话请店主在「ERP 设置 → 库存与审批开关」里打开。
            </Notice>
          )}
          <section className="space-y-3 rounded-lg border border-line bg-card p-5 shadow-card">
            <p className="text-[13px] text-ink-2">填「仓库库位表」，每种物品一行。按库存单位填数量，同名物品请填规格或物料编号。入库要填供应商。</p>
            <ImportFilePicker
              file={file}
              busy={busy}
              onPick={(f) => {
                setResult(null);
                return choose(f);
              }}
              label="选择出入库台账"
              nameClassName="min-w-0 font-semibold break-all"
              testId="ledger-import-file"
            />
            <ImportButtons
              hasFile={!!file}
              busy={busy}
              blocked={blocked}
              onPreview={runPreview}
              onApply={apply}
              applyLabel={preview && preview.issueCount === 0 && preview.docs.length ? `导入（${receipts} 张入库、${issues} 张领料）` : '导入'}
              testId="ledger-import"
            />
            <details className="text-[12.5px] text-ink-3">
              <summary className="cursor-pointer py-1">日期、单价和合单规则</summary>
              <p>入库日期填在第 2 列，单价按采购单位填，留空取参考价。出库每组填数量、日期、领料人及部门。「入库登记表」不导入。</p>
              <p>
                同日入库按供应商合单，领料按部门和领料人合单。每份文件最多 {LEDGER_MAX_ROWS} 行，每张单最多 {LEDGER_LINES_PER_DOC} 行。
              </p>
            </details>
            {error && <Notice tone="error" title={error} />}
          </section>

          {preview && (
            <section className="space-y-3 rounded-lg border border-line bg-card p-5 shadow-card" data-testid="ledger-import-preview-result">
              {preview.previous ? (
                <Notice tone="error" title={`这份文件 ${formatDateTime(preview.previous.createdAt)} ${preview.previous.createdByName} 已经导入过`}>
                  上次生成了 {preview.previous.receiptCount} 张库管入库、{preview.previous.issueCount} 张部门领料。同一份文件不能再导入（重复记账会多出、多扣库存）；新发生的出入库请另做一份台账。
                </Notice>
              ) : preview.issueCount > 0 ? (
                <Notice tone="error" title={`有 ${preview.issueCount} 行要先改好`}>
                  整份尚未导入。请按下方提示改好文件，重新选择并预览。
                </Notice>
              ) : preview.docs.length === 0 ? (
                <Notice tone="warning" title="这份台账里没有入库也没有出库，没有要导入的" />
              ) : (
                <Notice
                  tone="success"
                  title={`${preview.rows.length} 行都能导入：${receipts} 张库管入库${preview.amountCents !== null ? `（合计 ¥${formatAmount(preview.amountCents)}）` : ''}、${issues} 张部门领料`}
                >
                  {preview.docs.map((d, i) => (
                    <span key={i} className="mr-3 inline-block">
                      {d.docDate} · {d.kind === 'receipt' ? '入库' : '领料'} · {d.party}
                      {d.kind === 'issue' && d.receiver && d.receiver !== d.party ? ` ${d.receiver}` : ''} · {d.lines} 行
                      {d.kind === 'receipt' && d.amountCents !== null ? ` · ¥${formatAmount(d.amountCents)}` : ''}
                    </span>
                  ))}
                </Notice>
              )}
              {preview.warningCount > 0 && !preview.previous && (
                <Notice tone="warning" title={`${preview.warningCount} 行有提醒（黄色），不挡导入`}>
                  上期库存量、库存量与系统对不上的写在「提醒」一列，导入前请核对一下。
                </Notice>
              )}
              <DataTable
                variant="plain"
                tableClassName="min-w-[1040px]"
                rows={preview.rows}
                rowKey={(r) => r.row}
                rowClassName={(r) => cn('align-top', r.issues.length > 0 ? 'bg-clay-soft/40' : r.warnings.length > 0 && 'bg-yuzu-soft/40')}
                rowTestId={(r) => `ledger-import-row-${r.row}`}
                columns={[
                  { key: 'row', header: '行', cellClassName: 'num text-ink-3', cell: (r) => r.row },
                  {
                    key: 'material',
                    header: '物料',
                    cell: (r) => (
                      <>
                        {r.material ? r.material.name : '—'}
                        {r.material?.specification && <span className="ml-1 font-semibold text-pine">{r.material.specification}</span>}
                        {r.material && <span className="num ml-1 text-[12px] text-ink-3">{r.material.code}</span>}
                        {r.material?.barcode && <span className="num block text-[12px] text-ink-3">条码 {r.material.barcode}</span>}
                        {r.location && (
                          <span className="block text-[12px] text-ink-3">
                            库位 {r.location}
                            {r.locationBefore !== r.location ? `（档案里${r.locationBefore ? `是 ${r.locationBefore}` : '没填'}，会改）` : ''}
                          </span>
                        )}
                      </>
                    ),
                  },
                  { key: 'supplier', header: '供应商', cellClassName: 'whitespace-nowrap', cell: (r) => r.supplier?.name ?? (r.ins.length ? '—' : '') },
                  {
                    key: 'flows',
                    header: '出入库',
                    cellClassName: 'text-[12.5px]',
                    cell: (r) => (
                      <ul className="space-y-0.5">
                        {flows(r).map((t, i) => (
                          <li key={i} className="num whitespace-nowrap">
                            {t}
                          </li>
                        ))}
                      </ul>
                    ),
                  },
                  {
                    key: 'price',
                    header: '单价',
                    numeric: true,
                    cellClassName: 'whitespace-nowrap',
                    cell: (r) =>
                      r.ins.length ? (
                        <>
                          {r.priceCents !== null ? `¥${formatAmount(r.priceCents)}` : '—'}
                          {r.material && <span className="text-[12px] text-ink-3">/{r.material.purchaseUnit}</span>}
                          {r.priceFromRef && <span className="block text-[12px] text-ink-3">参考价</span>}
                        </>
                      ) : (
                        ''
                      ),
                  },
                  {
                    key: 'issues',
                    header: '问题 / 提醒',
                    headerClassName: 'w-[34%]',
                    cellClassName: 'text-[12.5px]',
                    cell: (r) => (
                      <>
                        {r.issues.length > 0 && <p className="font-semibold text-clay">{r.issues.join('；')}</p>}
                        {r.warnings.length > 0 && <p className="text-yuzu-deep">{r.warnings.join('；')}</p>}
                      </>
                    ),
                  },
                ]}
              />
            </section>
          )}

          {result && (
            <section className="space-y-2 rounded-lg border border-pine/30 bg-pine-tint/40 p-5" data-testid="ledger-import-done">
              <p className="text-[14px] font-bold">
                已导入 {result.import.rowCount} 行：{result.import.receiptCount} 张库管入库{result.import.amountCents !== null && `（合计 ¥${formatAmount(result.import.amountCents)}）`}、
                {result.import.issueCount} 张部门领料，都已生效
              </p>
              <ul className="flex flex-wrap gap-2">
                {result.docs.map((d) => (
                  <li key={d.id}>
                    <button
                      type="button"
                      onClick={() => navigate(`/inventory/docs?doc=${d.id}`)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-line bg-card px-2.5 py-1 text-[13px] font-semibold hover:border-line-strong"
                    >
                      <span className="num">{d.docNo}</span> · {d.docType === 'receipt' ? '入库' : '领料'} · {d.party} · {d.lineCount} 行
                    </button>
                  </li>
                ))}
              </ul>
              <Link to="/inventory/docs" className="text-[13px] font-bold text-lake hover:underline">
                去库存单据
              </Link>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
