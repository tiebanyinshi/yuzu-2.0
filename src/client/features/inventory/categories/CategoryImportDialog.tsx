// 导入分类表：选文件 → 预览（什么都不写）→ 写入。按编码更新或新建，表里没有的不动。
import { useState } from 'react';
import { Download, FileUp } from 'lucide-react';
import { CATEGORY_IMPORT_TEMPLATE_FILE, MANAGE_MODE_LABELS, type CategoryImportPreview, type MaterialCategoryOpResult } from '@shared/material-categories';
import { api } from '../../../lib/api';
import { useResetOnOpen } from '../../../lib/useResetOnOpen';
import { useTableImport } from '../../../lib/useTableImport';
import { ImportProblems } from '../../../components/ImportProblems';
import { Dialog } from '../../../components/Overlay';
import { useToast } from '../../../components/Toast';
import { Badge, Button, ConfirmCheck, Notice } from '../../../components/ui';
import { CATEGORY_API, useCategoryWrite } from './useCategories';

export function CategoryImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const write = useCategoryWrite('material_category');
  const t = useTableImport<CategoryImportPreview>();
  const [skip, setSkip] = useState(false);
  useResetOnOpen(open, () => {
    t.reset();
    write.setError(null);
    setSkip(false);
  });
  const p = t.preview;
  const file = () => ({ fileName: t.file!.fileName, csv: t.file!.csv, xlsxBase64: t.file!.xlsxBase64 });
  const changed = p?.rows.filter((r) => r.action !== 'unchanged') ?? [];
  const blocked = !t.file
    ? '先选文件'
    : !p
      ? '先点「预览」'
      : !changed.length && !p.notices.some((n) => n.startsWith('大类'))
        ? '没有要改的：表里的小类都已经有了、一样'
        : p.issues.length && !skip
          ? '有问题的行先改好，或勾选「先跳过」'
          : write.blocked
            ? '上一次分类修改还没确认结果，请先在页面上方处理'
            : null;
  const apply = async () => {
    if (!p || blocked) return;
    const r = await write.run<MaterialCategoryOpResult>({
      url: `${CATEGORY_API}/import`,
      body: { ...file(), digest: p.digest, skipInvalid: skip },
      summary: `导入分类表 · ${t.file!.fileName} · 新建 ${p.createCount}、修改 ${p.updateCount}`,
    });
    if (r.status === 'ok') toast({ tone: 'success', title: `分类表已写入：${r.result.categories} 个小类`, body: r.result.materials ? `${r.result.materials} 样 SKU 的分类名称跟着改了` : undefined });
    if (r.status === 'error') t.setPreview(null);
    else onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={write.busy ? () => {} : onClose}
      width="max-w-3xl"
      title="导入分类表"
      description="按小类编码更新或新建，表里没有的不动。先预览，看好了再写入。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={write.busy}>
            关闭
          </Button>
          {p ? (
            <Button variant="primary" loading={write.busy} disabled={!!blocked} onClick={() => void apply()} data-testid="category-import-apply">
              写入{changed.length ? ` ${changed.length} 个小类` : ''}
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={t.busy === 'preview'}
              disabled={!t.file}
              onClick={() => {
                write.setError(null);
                void t.runPreview(() => api.post<CategoryImportPreview>(`${CATEGORY_API}/import/preview`, file()));
              }}
              data-testid="category-import-preview"
            >
              预览
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3" data-testid="category-import">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex min-h-11 min-w-0 flex-1 basis-60 cursor-pointer items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-2 text-[13.5px] hover:border-ink-3">
            <FileUp className="size-5 shrink-0 text-ink-3" aria-hidden />
            <span className="min-w-0 truncate font-semibold">{t.file ? t.file.fileName : t.busy === 'read' ? '读取中…' : '选择 Excel 或 CSV 文件'}</span>
            <input
              type="file"
              accept=".csv,.xlsx,text/csv"
              className="sr-only"
              aria-label="选择分类表文件"
              disabled={!!t.busy || write.busy}
              onChange={(e) => {
                setSkip(false);
                void t.choose(e.target.files?.[0]);
                e.target.value = '';
              }}
              data-testid="category-import-file"
            />
          </label>
          <a
            href={`${CATEGORY_API}/workbook`}
            download={CATEGORY_IMPORT_TEMPLATE_FILE}
            className="tap relative flex min-h-11 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
            data-testid="category-import-template"
          >
            <Download className="size-4" aria-hidden />
            下载现在的分类表
          </a>
        </div>
        <p className="text-[12.5px] leading-relaxed text-ink-3">认门店《SKU 录入》表里的「分类字典」，也认这里下载的表。多一列「管法」（消耗、耐用、商品、布草）的一起改，没有这一列的保持原样。</p>
        {(t.error || write.error) && <Notice tone="error" title={t.error ?? write.error} data-testid="category-import-error" />}
        {p && (
          <>
            <p className="flex flex-wrap items-center gap-2 text-[13.5px]" data-testid="category-import-summary">
              <b>共 {p.rowCount} 行</b>
              <Badge tone="pine">新建 {p.createCount}</Badge>
              <Badge tone="yuzu">修改 {p.updateCount}</Badge>
              <Badge>没变 {p.unchangedCount}</Badge>
            </p>
            {(p.notices.length > 0 || p.materialCount > 0) && (
              <Notice tone="warning" title="写入前看一眼">
                <ul className="list-disc space-y-0.5 pl-5">
                  {p.materialCount > 0 && <li>改了名称的小类里有 {p.materialCount} 样 SKU，分类名称会跟着改，编码不变</li>}
                  {p.notices.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </Notice>
            )}
            <ImportProblems
              title={`有 ${p.issues.length} 行有问题`}
              items={p.issues.map((i, k) => ({ key: `${i.row}-${k}`, label: i.label, where: `第 ${i.row} 行`, reasons: i.message.split('；') }))}
              testId="category-import-problems"
            />
            {p.issues.length > 0 && changed.length > 0 && (
              <ConfirmCheck checked={skip} onChange={setSkip}>
                有问题的 {p.issues.length} 行先跳过，只写没问题的
              </ConfirmCheck>
            )}
            {changed.length > 0 && (
              <ul className="divide-y divide-line/70 rounded-lg border border-line text-[13px]" data-testid="category-import-rows">
                {changed.map((r) => (
                  <li key={r.row} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2">
                    <Badge tone={r.action === 'create' ? 'pine' : 'yuzu'}>{r.action === 'create' ? '新建' : '修改'}</Badge>
                    <span className="num font-bold">{r.code}</span>
                    <span className="font-semibold">
                      {r.majorName} / {r.name}
                    </span>
                    <span className="min-w-0 [overflow-wrap:anywhere] text-ink-3">{r.action === 'create' ? MANAGE_MODE_LABELS[r.manageMode] : r.changes.join('；')}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {p && blocked && <p className="text-[12.5px] font-semibold text-ink-2">现在还不能写入：{blocked}</p>}
      </div>
    </Dialog>
  );
}
