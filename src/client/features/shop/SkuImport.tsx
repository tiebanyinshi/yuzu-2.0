// 采购商城 · SKU 批量导入（8.3.60，店主 2026-12-05，docs/MALL_V8132.md 第 6 节）：下载模板 → 选 CSV 或 Excel → 预览 → 写入。
// 建成草稿（可勾「导入后一并提交审核」）；SKU 编码已有的跳过，有问题的行不建、其余照常建。
// 写入带操作编号：先把编号与原请求记在本机并读回核对，记不下就不发；结果不明的在 SKU 维护上方查回、原样重新提交或作废。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Download, FileSearch, FileUp } from 'lucide-react';
import { formatYuan } from '@shared/money';
import {
  formatTaxRate,
  SHOP_SKU_IMPORT_ACTION_LABELS,
  SHOP_SKU_IMPORT_COLUMNS,
  SHOP_SKU_IMPORT_MAX_ROWS,
  SHOP_SKU_IMPORT_REQUIRED,
  SHOP_SKU_STATUS_LABELS,
  type ShopSkuImportIssue,
  type ShopSkuImportPreview,
  type ShopSkuImportResult,
} from '@shared/shop';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { useTableImport } from '../../lib/useTableImport';
import { formatDateTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Notice } from '../../components/ui';

const TEMPLATE_URL = '/api/erp/shop/sku-imports/template';

export function SkuImportButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={<FileUp className="size-4" />} onClick={() => setOpen(true)} data-testid="shop-sku-import-btn">
        批量导入
      </Button>
      {open && <SkuImportDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function SkuImportDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const session = useSession();
  const { file, preview, busy, setBusy, error, setError, reset, choose, runPreview } = useTableImport<ShopSkuImportPreview>();
  const [submit, setSubmit] = useState(false);
  const [result, setResult] = useState<ShopSkuImportResult | null>(null);
  const pending = useErpPending(['mall_sku_import']);
  const history = useQuery({ queryKey: ['shop', 'sku-imports'], queryFn: () => api.get<ShopSkuImportResult[]>('/api/erp/shop/sku-imports') });
  const body = (overwrite = false) => ({ fileName: file!.fileName, csv: file!.csv, xlsxBase64: file!.xlsxBase64, encoding: file!.encoding, overwrite });
  const preview$ = (overwrite = false) => runPreview(() => api.post<ShopSkuImportPreview>('/api/erp/shop/sku-imports/preview', body(overwrite)));
  const work = preview ? preview.ready.length + preview.updates.length : 0;

  const apply = async () => {
    if (!file || !preview) return;
    if (pending.length > 0) return setError('上一次导入结果待确认：请先在 SKU 维护上方查回、按原内容重新提交或作废');
    const clientKey = uuid();
    setBusy('apply');
    setError(null);
    try {
      const r = await sendErpOp<{ import: ShopSkuImportResult; replayed: boolean }>({
        key: clientKey,
        type: 'mall_sku_import',
        url: '/api/erp/shop/sku-imports',
        body: { ...body(preview.overwrite), clientKey, submit },
        summary: `商城 SKU · ${file.fileName} · ${preview.rowCount} 行${submit ? '（一并提交审核）' : ''}`,
        staffName: session.staff.displayName,
      });
      await qc.invalidateQueries({ queryKey: ['shop'] });
      toast({ tone: 'success', title: r.replayed ? '这个文件之前已经导入过' : `已建 ${r.import.createdCount} 条 SKU${r.import.submitted ? '，已提交审核' : '（草稿）'}`, body: r.import.fileName });
      reset();
      setResult(r.import);
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '导入结果待确认', body: '已记在本机：请在 SKU 维护上方查回、按原内容重新提交或作废，不要改了文件再导入。' });
        reset();
        onClose();
      } else if (e instanceof ErpPendingStoreError) setError(`${e.message} 文件较大时也可以拆成几份分批导入。`);
      else setError(e instanceof ApiError ? e.message : errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="批量导入 SKU"
      width="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
          <Button
            variant="primary"
            disabled={!preview || work === 0 || !!preview.duplicateOf || pending.length > 0}
            loading={busy === 'apply'}
            icon={<CircleCheck className="size-4" />}
            onClick={() => void apply()}
            data-testid="shop-sku-import-apply"
          >
            {!preview || work === 0
              ? '写入'
              : preview.updates.length > 0
                ? `建 ${preview.ready.length} 条、覆盖 ${preview.updates.length} 条`
                : `建 ${preview.ready.length} 条 SKU${submit ? '并提交审核' : ''}`}
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="shop-sku-import">
        <div className="flex flex-wrap items-center gap-3">
          <a
            href={TEMPLATE_URL}
            download="商城SKU导入模板.xlsx"
            className="tap relative flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
            data-testid="shop-sku-import-template"
          >
            <Download className="size-4" />
            下载模板
          </a>
          <span className="text-[12.5px] text-ink-3">带两行示例，导入前删掉</span>
        </div>
        <p className="text-[12.5px] leading-relaxed text-ink-3">
          列：{SHOP_SKU_IMPORT_COLUMNS.join('、')}。{SHOP_SKU_IMPORT_REQUIRED.join('、')}必填，物料、供应商写编码或名称（编码优先）。税率写 13 或 13%（空着按 13%），起订量空着按 1、交期空着按 3
          天、运费空着按包邮；有效期写 2026-12-31；适用门店写门店名称或编码，几家用「、」隔开，空着 = 全部门店。SKU 编码已有的，预览后会问你要不要覆盖。一份最多 {SHOP_SKU_IMPORT_MAX_ROWS} 行。
        </p>
        <label className="flex cursor-pointer flex-wrap items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-3 text-[13px] hover:border-ink-3">
          <FileUp className="size-5 text-ink-3" />
          <span className="font-semibold">{file ? `${file.fileName}（${file.encoding}）` : '选择 CSV 或 Excel 文件'}</span>
          <input
            type="file"
            accept=".csv,.xlsx,text/csv"
            className="sr-only"
            aria-label="选择 SKU 导入文件"
            disabled={busy === 'preview' || busy === 'apply'}
            onChange={(e) => {
              setResult(null);
              void choose(e.target.files?.[0]);
            }}
            data-testid="shop-sku-import-file"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" disabled={!file} loading={busy === 'preview'} icon={<FileSearch className="size-4" />} onClick={() => void preview$()} data-testid="shop-sku-import-preview">
            预览
          </Button>
        </div>
        <ConfirmCheck checked={submit} onChange={setSubmit}>
          <span data-testid="shop-sku-import-submit">导入后一并提交审核（不勾就建成草稿，在列表里逐条提交）</span>
        </ConfirmCheck>
        {pending.length > 0 && <Notice tone="warning" title="上一次导入结果待确认：请先在 SKU 维护上方处理，再写入新的一份" />}
        {error && <Notice tone="error" title={error} />}

        {preview && (
          <section className="space-y-3" data-testid="shop-sku-import-result">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="font-bold">共 {preview.rowCount} 行</span>
              <Badge tone="pine">能建 {preview.ready.length}</Badge>
              {preview.updates.length > 0 && <Badge tone="lake">覆盖 {preview.updates.length}</Badge>}
              {preview.skipped.length > 0 && <Badge tone="lake">编码已有、跳过 {preview.skipped.length}</Badge>}
              {preview.failed.length > 0 && <Badge tone="clay">有问题 {preview.failed.length}</Badge>}
              {preview.warnings.length > 0 && <Badge tone="yuzu">提醒 {preview.warnings.length}</Badge>}
            </div>
            {preview.duplicateOf && (
              <Notice tone="warning" title={`这个文件已经在 ${formatDateTime(preview.duplicateOf.createdAt)} 由 ${preview.duplicateOf.createdByName} 导入过`}>
                同一个文件只能写入一次。
              </Notice>
            )}
            {preview.failed.length > 0 && <Issues title="有问题的行（不建，改好后另存一份再导入）" tone="clay" items={preview.failed} testId="shop-sku-import-failed" />}
            {preview.existing.length > 0 && (
              <div className="space-y-2 rounded-lg border border-yuzu/50 bg-yuzu-soft/40 p-4" data-testid="shop-sku-import-existing">
                <p className="text-[13px] font-bold text-ink">有 {preview.existing.length} 行的 SKU 编码已经有了，要不要覆盖？</p>
                <p className="text-[12.5px] leading-relaxed text-ink-2">
                  覆盖按那条 SKU
                  的状态改：草稿直接按表改；已上架的交期、备注直接改，价格、税率、起订量、运费、有效期、适用门店变了的提一张「改动」，审核通过才生效、审核期间暂停采购；待审核、已停用的只能改交期、备注；提交以后的不能换物料、供应商。不覆盖：这几行跳过。
                </p>
                <p className="max-h-40 overflow-y-auto text-[12.5px] leading-relaxed text-ink-2">
                  {preview.existing
                    .slice(0, 200)
                    .map((e) => {
                      const u = preview.updates.find((x) => x.row === e.row);
                      return `第 ${e.row} 行 ${e.skuCode}（${SHOP_SKU_STATUS_LABELS[e.status]}，${e.materialName} · ${e.supplierName}）${u ? ` → ${SHOP_SKU_IMPORT_ACTION_LABELS[u.action]}` : ''}`;
                    })
                    .join('；')}
                  {preview.existing.length > 200 && ` 等 ${preview.existing.length} 行`}
                </p>
                <ConfirmCheck checked={preview.overwrite} onChange={(v) => void preview$(v)}>
                  <span data-testid="shop-sku-import-overwrite">覆盖已有的 SKU（{preview.existing.length} 条）</span>
                </ConfirmCheck>
              </div>
            )}
            {preview.skipped.length > 0 && <Issues title="SKU 编码已有、跳过的行" tone="lake" items={preview.skipped} testId="shop-sku-import-skipped" />}
            {preview.warnings.length > 0 && <Issues title="提醒（照常建）" tone="lake" items={preview.warnings} testId="shop-sku-import-warnings" />}
            {preview.ready.length > 0 && (
              <p className="max-h-40 overflow-y-auto text-[12.5px] leading-relaxed text-ink-3">
                能建的：
                {preview.ready
                  .slice(0, 50)
                  .map((r) => `${r.skuCode} ${r.materialName} · ${r.supplierName} · 未税 ${formatYuan(r.priceCents)}/${r.unit}（税 ${formatTaxRate(r.taxRateBp)}）`)
                  .join('；')}
                {preview.ready.length > 50 && ` 等 ${preview.ready.length} 条`}
              </p>
            )}
          </section>
        )}

        {result && (
          <Notice
            tone="success"
            title={`${result.fileName}：建了 ${result.createdCount} 条${result.submitted ? '，已提交审核' : '草稿'}${result.updatedCount > 0 ? `；覆盖 ${result.updatedCount} 条${result.changeCount > 0 ? `（其中 ${result.changeCount} 条提了改动待审核）` : ''}` : ''}`}
          >
            {result.skipped.length > 0 && `跳过 ${result.skipped.length} 行；`}
            {result.failed.length > 0 && `失败 ${result.failed.length} 行（行号与原因见导入记录）；`}
            上架要另一位有「采购规则」权限的同事审核。
          </Notice>
        )}

        {!!history.data?.length && (
          <section>
            <h3 className="mb-1.5 text-[12.5px] font-bold text-ink-2">导入记录</h3>
            <ul className="divide-y divide-line/70 rounded-lg border border-line text-[12.5px]" data-testid="shop-sku-import-history">
              {history.data.map((h) => (
                <HistoryRow key={h.id} h={h} />
              ))}
            </ul>
          </section>
        )}
      </div>
    </Dialog>
  );
}

function Issues({ title, tone, items, testId }: { title: string; tone: 'clay' | 'lake'; items: ShopSkuImportIssue[]; testId: string }) {
  return (
    <div className={tone === 'clay' ? 'rounded-lg border border-clay/40 bg-clay-soft/30' : 'rounded-lg border border-line bg-card'} data-testid={testId}>
      <p className="border-b border-line/70 px-4 py-2 text-[12.5px] font-bold text-ink-2">{title}</p>
      <ul className="max-h-56 divide-y divide-line/70 overflow-y-auto text-[13px]">
        {items.map((i) => (
          <li key={`${i.row}-${i.message}`} className="px-4 py-2">
            <span className="num font-bold">第 {i.row} 行</span>
            {i.skuCode && <span className="num ml-2 text-ink-3">{i.skuCode}</span>}
            <span className="ml-2">{i.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function HistoryRow({ h }: { h: ShopSkuImportResult }) {
  const [open, setOpen] = useState(false);
  const problems = [...h.failed, ...h.skipped];
  return (
    <li className="px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">{h.fileName}</span>
        <span className="text-ink-3">
          {h.rowCount} 行 · 建了 {h.createdCount} 条{h.submitted ? '（已提交审核）' : '（草稿）'}
          {h.updatedCount > 0 && ` · 覆盖 ${h.updatedCount} 条${h.changeCount > 0 ? `（改动待审 ${h.changeCount}）` : ''}`}
          {h.skipped.length > 0 && ` · 跳过 ${h.skipped.length}`}
          {h.failed.length > 0 && ` · 失败 ${h.failed.length}`} · {h.createdByName} · {formatDateTime(h.createdAt)}
        </span>
        <span className="flex-1" />
        {problems.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)}>
            {open ? '收起' : '看跳过与失败的行'}
          </Button>
        )}
      </div>
      {open && <Issues title="跳过与失败的行" tone="lake" items={problems.sort((a, b) => a.row - b.row)} testId={`shop-sku-import-history-${h.id}`} />}
    </li>
  );
}
