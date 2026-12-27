// SKU 维护列表上的商品图与导出（店主 2026-12-27「三样都做」，docs/ERP_V11.md 第 4.7 节）：
//   · 每一行一张封面小图，点开看大图（点小图不会打开编辑）；
//   · 「导出」点开是两样，各有各的文件：SKU 物料信息（全部）、未有商品图的物料信息。它们也都不是「批量导入商品图」的模板。

import { useState } from 'react';
import { Download, ImageOff } from 'lucide-react';
import type { Material } from '@shared/inventory';
import { MATERIAL_EXPORTS, type MaterialExportKind } from '@shared/material-rules';
import { Dialog } from '../../components/Overlay';
import { Button } from '../../components/ui';
import { SheetLink } from './importParts';

const coverUrl = (id: number) => `/api/inventory/material-images/${id}`;

/** 按有没有商品图筛；候选物料放不了图，不算「没有图」，和导出的那一份一样多 */
export type PhotoFilter = 'all' | 'without' | 'with';
export const lacksPhoto = (m: Material) => m.tracked && m.coverImageId === null;
export const matchesPhoto = (m: Material, f: PhotoFilter) => f === 'all' || (f === 'without' ? lacksPhoto(m) : m.coverImageId !== null);

export function MaterialThumb({ material: m, onOpen }: { material: Material; onOpen: (m: Material) => void }) {
  if (m.coverImageId === null)
    return (
      <span
        className="flex size-10 items-center justify-center rounded-md border border-dashed border-line-strong text-ink-4"
        role="img"
        aria-label="没有商品图"
        data-testid={`material-thumb-none-${m.id}`}
      >
        <ImageOff className="size-4" aria-hidden />
      </span>
    );
  return (
    <button
      type="button"
      className="tap relative block size-10 overflow-hidden rounded-md border border-line bg-paper-2 hover:border-ink-3"
      aria-label={`看 ${m.name} 的商品图`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(m);
      }}
      data-testid={`material-thumb-${m.id}`}
    >
      <img src={coverUrl(m.coverImageId)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
    </button>
  );
}

export function MaterialPhotoDialog({ material: m, onClose }: { material: Material | null; onClose: () => void }) {
  return (
    <Dialog open={m !== null} onClose={onClose} title={m?.name ?? ''} description={m ? `${m.code} · ${m.specification || '未填写规格'}` : undefined} footer={null}>
      {m && m.coverImageId !== null && <img src={coverUrl(m.coverImageId)} alt={m.name} className="mx-auto max-h-[65dvh] w-auto max-w-full rounded-md" data-testid="material-photo" />}
    </Dialog>
  );
}

const EXPORTS: { kind: MaterialExportKind; title: string; what: string }[] = [
  { kind: 'all', title: 'SKU 物料信息', what: '在用的 SKU 全部资料。改完到「SKU 物料信息导入」选「按表更新」导回来，只改你改过的。' },
  { kind: 'no-image', title: '未有商品图的物料信息', what: '只列还没有商品图的物料。把图嵌进「商品图」那几格，再到「SKU 物料信息导入」选这个文件，图就加上去了。' },
];

export function MaterialExportButton({ materials }: { materials: readonly Material[] | undefined }) {
  const [open, setOpen] = useState(false);
  const inUse = (materials ?? []).filter((m) => m.active && m.tracked);
  const count = { all: inUse.length, 'no-image': inUse.filter(lacksPhoto).length };
  return (
    <>
      <Button size="sm" variant="secondary" className="h-9" icon={<Download className="size-4" />} disabled={!materials} onClick={() => setOpen(true)} data-testid="material-export-btn">
        导出
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="导出 SKU" description="停用的和候选的不导出。" footer={null}>
        <ul className="space-y-3" data-testid="material-export-dialog">
          {EXPORTS.map(({ kind, title, what }) => (
            <li key={kind} className="flex flex-wrap items-center gap-3 rounded-lg border border-line p-4">
              <div className="min-w-[200px] flex-1">
                <p className="text-[14px] font-bold">
                  {title} <span className="num font-semibold text-ink-3">{count[kind]} 样</span>
                </p>
                <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">{what}</p>
              </div>
              {count[kind] > 0 ? (
                <SheetLink href={MATERIAL_EXPORTS[kind].path} download={`${MATERIAL_EXPORTS[kind].file}.xlsx`} label="导出" testId={`material-export-${kind}`} />
              ) : (
                <span className="text-[12.5px] text-ink-3">{kind === 'all' ? '还没有在用的 SKU' : '都有图了'}</span>
              )}
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}
