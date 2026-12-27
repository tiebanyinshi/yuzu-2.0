// 商品图批量导入（8.1.55）：下载模板（在用的物料已经列好，店主 2026-12-27）→ 选一份 Excel（WPS「嵌入单元格」的图片，一列物料编码或名称、一列或几列图片）→ 预览逐行核对 → 写入。
// 写入可以原样再发（追加不重复、替换结果一样），所以不走「结果待确认」那一套：没收到结果时再点一次写入即可。

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FileUp } from 'lucide-react';
import { SHOP_IMAGE_TEMPLATE_FILE, SHOP_MAX_MATERIAL_IMAGES, type ShopImageImportResult } from '@shared/shop';
import { api } from '../../lib/api';
import { bytesToBase64 } from '../../lib/import-file';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Notice, Segmented } from '../../components/ui';
import { DialogActions } from '../inventory/formParts';
import { SheetLink } from '../inventory/importParts';
import { useRun } from '../inventory/useRun';

const IMPORT_URL = '/api/erp/shop/materials/images/import';

export function ShopImageImportButton({ disabled }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" className="h-9" disabled={disabled} onClick={() => setOpen(true)} data-testid="shop-img-import-btn">
        <FileUp className="size-4" />
        批量导入商品图
      </Button>
      {open && <ImportDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ fileName: string; xlsxBase64: string } | null>(null);
  const [mode, setMode] = useState<'append' | 'replace'>('append');
  const [preview, setPreview] = useState<ShopImageImportResult | null>(null);
  const { run, busy, error, setError } = useRun();

  const send = (f: { fileName: string; xlsxBase64: string }, m: 'append' | 'replace', apply: boolean) =>
    run(async () => {
      const r = await api.post<ShopImageImportResult>(IMPORT_URL, { ...f, mode: m, apply });
      if (apply) {
        toast({ tone: 'success', title: `商品图已导入：改了 ${r.changedCount} 样物料` });
        void qc.invalidateQueries({ queryKey: ['shop'] });
        void qc.invalidateQueries({ queryKey: ['inv'] });
        onClose();
      } else setPreview(r);
    });

  const choose = async (f: File | undefined) => {
    setPreview(null);
    setError(null);
    if (!f) return;
    if (!/\.xlsx$/i.test(f.name)) return setError('只能导入 Excel（.xlsx）文件');
    if (f.size > 10 * 1024 * 1024) return setError('Excel 文件超过 10 MB，请分几份导入');
    const loaded = { fileName: f.name, xlsxBase64: bytesToBase64(await f.arrayBuffer()) };
    setFile(loaded);
    await send(loaded, mode, false);
  };

  const changeMode = (m: 'append' | 'replace') => {
    setMode(m);
    if (file) void send(file, m, false);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="批量导入商品图"
      width="max-w-2xl"
      footer={
        <DialogActions
          onCancel={onClose}
          keepCancel
          busy={busy}
          disabled={!file || !preview || preview.issueCount > 0 || preview.changedCount === 0}
          onConfirm={() => file && void send(file, mode, true)}
          testId="shop-img-import-apply"
          confirmLabel={`写入${preview ? `（${preview.changedCount} 样物料）` : ''}`}
        />
      }
    >
      <div className="space-y-3 text-[13px]">
        <ol className="list-decimal space-y-1 pl-5 leading-relaxed text-ink-2">
          <li>下载模板。在用的物料已经列好，还没有图的排在最前面。</li>
          <li>用 WPS 打开，点中图片那一格，选「插入 → 图片 → 嵌入单元格」。没有图的行空着，导入时跳过。</li>
          <li>选择放好图的文件，核对以后写入。</li>
        </ol>
        <p className="text-[12.5px] leading-relaxed text-ink-3">
          每样物料最多 {SHOP_MAX_MATERIAL_IMAGES} 张，第 1 张是封面；每张不超过 1 MB，整个文件不超过 10
          MB，图多就分几份导。用自己的表也行：要有一列「物料编码」（没有编码时写「物料名称」），图片那几列的名字里带「图」。
        </p>
        <Segmented
          ariaLabel="导入方式"
          value={mode}
          onChange={changeMode}
          options={[
            { value: 'append', label: '追加到已有的后面' },
            { value: 'replace', label: '替换成表里的' },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2">
          <SheetLink href={`${IMPORT_URL}/template`} download={SHOP_IMAGE_TEMPLATE_FILE} testId="shop-img-import-template" />
          <input
            ref={input}
            type="file"
            accept=".xlsx"
            className="hidden"
            // 清掉上次选的：改好以后再选同一个文件，浏览器才会当成新选的
            onClick={(e) => (e.currentTarget.value = '')}
            onChange={(e) => void choose(e.target.files?.[0])}
            data-testid="shop-img-import-file"
          />
          <Button size="sm" variant="secondary" className="h-9!" loading={busy && !preview} onClick={() => input.current?.click()}>
            {file ? `换一份（现在：${file.fileName}）` : '选择 Excel 文件'}
          </Button>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        {preview && (
          <div className="space-y-2" data-testid="shop-img-import-preview">
            <p className="font-semibold text-ink">
              放了图的 {preview.rows.length} 行：要改 {preview.changedCount} 样物料{preview.issueCount ? `，${preview.issueCount} 行有问题（改好后重新选文件，有问题时一行都不写）` : ''}
            </p>
            {preview.skippedCount > 0 && <p className="text-ink-3">另有 {preview.skippedCount} 行没放图，跳过，原来的图不变。</p>}
            <ul className="max-h-72 divide-y divide-line overflow-auto rounded-lg border border-line">
              {preview.rows.map((r) => (
                <li key={r.row} className="flex items-start justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink">
                      第 {r.row} 行 · {r.materialName || r.materialCode || '（没写物料）'}
                      {r.materialCode ? <span className="text-ink-3"> · {r.materialCode}</span> : null}
                    </p>
                    {r.issues.map((i) => (
                      <p key={i} className="text-ember">
                        {i}
                      </p>
                    ))}
                  </div>
                  {r.issues.length ? (
                    <Badge tone="ember">有问题</Badge>
                  ) : r.changed ? (
                    <Badge tone="pine">
                      {r.before} → {r.after} 张
                    </Badge>
                  ) : (
                    <Badge tone="neutral">不变</Badge>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}
