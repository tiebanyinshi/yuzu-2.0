// 新增版式（店主 2026-12-15《工作台优化需求》第 4 条「新增版面功能」，docs/EMENU_STUDIO_1215.md 第 5 节）：
//   · 「版式」里「+ 添加版式」：上传版式文件（别的工作台导出的），或照现有的一种复制一份，加进来的是新增的一种版式；
//   · 选中一种版式时：导出成版式文件；新增的那一种还能改名、删掉；
//   · 哪一页用新增的那一种：右边「这一页用的版式」里换（elementPanel.tsx 的 ScopeBar）。
// 版式文件的读写与核对在 @shared/studio/layout-file.ts，加进版面在 emenu-edit.ts（addCustomLayout 等）。
// 自定义版式（店主 2026-12-16，docs/EMENU_STUDIO_1216.md 第 6 节）：「+ 添加版式 → 新建」定几道菜（1–8）、每道几张图（1、2）、
// 怎么排（一排、两排、左图右字），各块照这三样排好、带上菜名价格加号；选中它时还能改名、改道数（菜单里没页用时）、删掉。
// 哪一页用它在后台排页时选（数据库里这一页的版式就是它的编号）。照自定义版式复制、上传它的文件，加进来的也是自定义版式。

import { useRef, useState } from 'react';
import { Download, LayoutGrid, Pencil, Trash2 } from 'lucide-react';
import {
  EMENU_GRID_ARRANGE_HINTS,
  EMENU_GRID_ARRANGE_LABELS,
  EMENU_GRID_ARRANGES,
  EMENU_GRID_MAX_DISHES,
  emenuLayoutInfo,
  EMENU_LAYOUTS,
  gridLayoutKey,
  gridSpecLabel,
  isEmenuLayout,
  isGridLayout,
  isStdLayout,
  parseGridLayout,
  parseVariantLayout,
  variantLayoutKey,
  type EmenuGridSpec,
  type EmenuLayout,
  type EmenuMenu,
} from '@shared/emenu';
import {
  addCustomLayout,
  addGridLayout,
  changeGridSpec,
  deleteCustomLayout,
  deleteGridLayout,
  gridLayoutsOf,
  gridTemplate,
  layoutName,
  layoutNameTaken,
  newGridKey,
  renameGridLayout,
  layoutFileName,
  layoutFileOf,
  pagesUsingVariant,
  parseLayoutFile,
  renameCustomLayout,
  STUDIO_MAX_LAYOUTS,
  uniqueLayoutName,
  type StudioCustomLayout,
  type StudioDoc,
} from '@shared/studio';
import { cn, downloadBlob } from '../../lib/utils';
import { Dialog, DialogActions } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Input, Options, Select } from '../../components/ui';
import type { TplEditor } from './tplEditor';
import { pagesOfVariant } from './templateModel';

type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;

/** 新增版式的编号：u 加 8 位小写字母数字，不撞已有的 */
export function newLayoutId(doc: Pick<StudioDoc, 'layouts'>, rand: () => number = Math.random): string {
  for (;;) {
    const id = `u${Math.floor(rand() * 36 ** 8)
      .toString(36)
      .padStart(8, '0')}`;
    if (!doc.layouts?.[id]) return id;
  }
}

/** 新增的各种版式，按基础版式（11 种的先后）、名字排 */
export function customLayouts(doc: Pick<StudioDoc, 'layouts'>): Array<[string, StudioCustomLayout]> {
  const order = (b: string) => (EMENU_LAYOUTS as readonly string[]).indexOf(b);
  return Object.entries(doc.layouts ?? {}).sort(([, a], [, b]) => order(a.base) - order(b.base) || a.name.localeCompare(b.name, 'zh'));
}

/** 版式的名字：新增的、自定义的写名字，11 种的写原来的 */
export const variantLabel = (doc: Pick<StudioDoc, 'layouts' | 'grids'>, layout: EmenuLayout, variant: string | null): string => (variant && doc.layouts?.[variant]?.name) || layoutName(doc, layout);

/** 名字有没有问题：空的、太长、与已有的新增版式、自定义版式重名（except：改名时自己那一种不算） */
export function layoutNameIssue(doc: Pick<StudioDoc, 'layouts' | 'grids'>, name: string, except?: string | null): string | null {
  const n = name.trim();
  if (!n) return '起个名字';
  if (n.length > 16) return '名字最多 16 个字';
  if (layoutNameTaken(doc, n, except ?? undefined)) return `已经有一种叫「${n}」了`;
  return null;
}

/** 导出一种版式：存成「版式-名字.json」 */
export function exportLayoutFile(doc: StudioDoc, layout: EmenuLayout, variant: string | null): boolean {
  const file = layoutFileOf(doc, layout, variant);
  if (!file) return false;
  downloadBlob(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }), layoutFileName(file.name));
  return true;
}

type Source = { kind: 'new' } | { kind: 'file'; layout: StudioCustomLayout; file: string } | { kind: 'copy' };

const CN_NUM = ['一', '两', '三', '四', '五', '六', '七', '八'] as const;
/** 新建的默认名字：「四菜 · 一排」「两菜 · 左图右字 · 两图」 */
const gridDefaultName = (g: EmenuGridSpec) => `${CN_NUM[g.dishes - 1]}菜 · ${EMENU_GRID_ARRANGE_LABELS[g.arrange]}${g.photos === 2 ? ' · 两图' : ''}`;

/** 菜单里的页用着的自定义版式编号（新编号不发给它们） */
export const menuGridKeys = (menu: EmenuMenu | null): string[] => (menu?.categories ?? []).flatMap((c) => c.pages.map((p) => p.layout)).filter(isGridLayout);

/**
 * 自定义版式的小样（新建时看排出来大概什么样）：照编号算的各块，图是浅灰块、文字是两道线，1024 × 768 缩到 240 宽
 */
export function GridSketch({ spec, className }: { spec: EmenuGridSpec; className?: string }) {
  const slots = gridTemplate(gridLayoutKey(spec, 'aaa'))?.slots ?? [];
  return (
    <svg
      viewBox="0 0 1024 768"
      className={cn('h-auto w-[240px] rounded border border-line bg-white', className)}
      role="img"
      aria-label={`排法小样：${gridSpecLabel(spec)}`}
      data-testid="studio-grid-sketch"
    >
      <rect x={0} y={0} width={1024} height={102} fill="var(--color-paper-2)" />
      {slots.map((d) =>
        d.kind === 'photo' ? (
          <rect key={d.key} x={d.x} y={d.y} width={d.w} height={d.h} fill={d.source === 'detail' ? 'var(--color-paper-3)' : 'var(--color-line-strong)'} />
        ) : (
          <g key={d.key} fill="var(--color-ink-4)">
            <rect x={d.x} y={d.y} width={Math.min(d.w * 0.7, 180)} height={14} />
            <rect x={d.x} y={d.y + 24} width={Math.min(d.w * 0.4, 100)} height={10} />
          </g>
        ),
      )}
    </svg>
  );
}

/** 几道、几张、怎么排（新建与改道数共用） */
export function GridSpecFields({ spec, onChange }: { spec: EmenuGridSpec; onChange: (next: EmenuGridSpec) => void }) {
  const seg = (on: boolean) => cn('h-8 min-w-8 flex-1 rounded border px-2 text-[12.5px]', on ? 'border-pine bg-pine-tint text-pine' : 'border-line text-ink-2 hover:bg-paper-2');
  return (
    <div className="space-y-2.5" data-testid="studio-grid-spec">
      <div className="space-y-1">
        <p className="text-[13px] font-semibold text-ink-2">一页几道菜</p>
        <div className="flex gap-1" role="radiogroup" aria-label="一页几道菜">
          {Array.from({ length: EMENU_GRID_MAX_DISHES }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={spec.dishes === n}
              className={seg(spec.dishes === n)}
              onClick={() => onChange({ ...spec, dishes: n })}
              data-testid={`studio-grid-dishes-${n}`}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-1">
        <p className="text-[13px] font-semibold text-ink-2">每道几张图</p>
        <div className="flex gap-1" role="radiogroup" aria-label="每道几张图">
          {([1, 2] as const).map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={spec.photos === n}
              className={seg(spec.photos === n)}
              onClick={() => onChange({ ...spec, photos: n })}
              data-testid={`studio-grid-photos-${n}`}
            >
              {n === 1 ? '1 张（餐品图）' : '2 张（加详情大图）'}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-1">
        <p className="text-[13px] font-semibold text-ink-2">怎么排</p>
        <div className="flex gap-1" role="radiogroup" aria-label="怎么排">
          {EMENU_GRID_ARRANGES.map((a) => (
            <button
              key={a}
              type="button"
              role="radio"
              aria-checked={spec.arrange === a}
              className={seg(spec.arrange === a)}
              onClick={() => onChange({ ...spec, arrange: a })}
              title={EMENU_GRID_ARRANGE_HINTS[a]}
              data-testid={`studio-grid-arrange-${a}`}
            >
              {EMENU_GRID_ARRANGE_LABELS[a]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 「+ 添加版式」：新建（几道菜、每道几张图、怎么排）、照现有的一种复制一份，或上传版式文件 */
export function AddLayoutDialog({
  doc,
  menu,
  tpl,
  onChange,
  onClose,
}: {
  doc: StudioDoc;
  /** 画布上看的菜单（新编号不发给它的页用着的） */
  menu: EmenuMenu | null;
  /** 现在看的那一种（复制一份默认照它）；加好以后选中新的那一种 */
  tpl: Pick<TplEditor, 'layout' | 'variant' | 'setLayout' | 'setPageNo'>;
  onChange: Change;
  onClose: () => void;
}) {
  const layout = tpl.layout === 'header' ? null : tpl.layout;
  const variant = tpl.variant;
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<Source>({ kind: 'new' });
  const [spec, setSpec] = useState<EmenuGridSpec>({ dishes: 4, photos: 1, arrange: 'row' });
  const [from, setFrom] = useState<string>(variant ?? (layout ? (parseVariantLayout(layout)?.id ?? layout) : 'cover'));
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const customs = customLayouts(doc);
  const grids = gridLayoutsOf(doc);

  /** 照哪一种复制：11 种的一种、自定义网格版式或基于 11 种的衍生版式（键可以是 u 编号或 var_…） */
  const copyOf = (key: string): StudioCustomLayout | null => {
    const varId = parseVariantLayout(key)?.id ?? key;
    const custom = doc.layouts?.[varId];
    const base = (custom?.base ?? key) as EmenuLayout;
    if (!isEmenuLayout(base)) return null;
    const f = layoutFileOf(doc, base, custom ? varId : null);
    return f ? { name: f.name, base, slots: f.slots } : null;
  };
  const picked = source.kind === 'new' ? null : source.kind === 'file' ? source.layout : copyOf(from);
  // 加进来的是一种自定义网格版式：新建的；照自定义网格版式复制、上传它的文件（同样的排法换一个新编号，后台排页里能选）
  const gridSpec = source.kind === 'new' ? spec : picked ? parseGridLayout(picked.base) : null;
  const full = grids.length + customs.length >= STUDIO_MAX_LAYOUTS;
  const defaultName = uniqueLayoutName(doc, source.kind === 'new' ? gridDefaultName(spec) : !picked ? '' : source.kind === 'file' ? picked.name : `${picked.name} 副本`);
  const finalName = (name || defaultName).trim();

  const readFile = async (file: File) => {
    setError(null);
    const r = parseLayoutFile(await file.text());
    if ('error' in r) {
      setError(r.error);
      return;
    }
    setSource({ kind: 'file', layout: r.layout, file: file.name });
    setName('');
  };

  const add = () => {
    if (source.kind !== 'new' && !picked) return;
    const why = full ? `最多 ${STUDIO_MAX_LAYOUTS} 种自定义版式，先删掉不用的` : layoutNameIssue(doc, finalName);
    if (why) {
      setError(why);
      return;
    }
    if (gridSpec) {
      const key = newGridKey(doc, gridSpec, menuGridKeys(menu));
      onChange((d) => addGridLayout(d, key, finalName, picked?.slots));
      tpl.setLayout(key);
      tpl.setPageNo(0);
      toast({
        tone: 'success',
        title: `加了一种自定义版式「${finalName}」`,
        body: `${gridSpecLabel(gridSpec)}。画布上照常挪、改；哪一页用它在后台「电子菜单 → 分类与版面」排页时选（发布以后平板上照改过的样子画）。`,
      });
      onClose();
      return;
    }
    const id = newLayoutId(doc);
    const base = picked!.base as EmenuLayout;
    onChange((d) => addCustomLayout(d, id, { ...picked!, name: finalName }));
    if (isStdLayout(base)) tpl.setLayout(variantLayoutKey(base, id));
    else tpl.setLayout(base, id);
    tpl.setPageNo(0);
    toast({
      tone: 'success',
      title: `加了一种自定义版式「${finalName}」`,
      body: `基于「${emenuLayoutInfo(base).label}」创建。画布上照常挪、改；哪一页用它在后台「电子菜单 → 分类与版面」排页时选（发布以后平板上照改过的样子画）。`,
    });
    onClose();
  };

  const seg = (on: boolean) => cn('h-8 flex-1 rounded border text-[12.5px]', on ? 'border-pine bg-pine-tint text-pine' : 'border-line text-ink-2');
  return (
    <Dialog
      open
      title="添加版式"
      description="新建一种自定义版式（几道菜、每道几张图自己定），或照现有的一种复制、上传版式文件。加好以后画布上照常改。"
      onClose={onClose}
      footer={
        <DialogActions onCancel={onClose} disabled={(source.kind !== 'new' && !picked) || full} onClick={add} data-testid="studio-layout-add-confirm">
          添加
        </DialogActions>
      }
    >
      <div className="space-y-3" data-testid="studio-layout-add-dialog">
        <div className="flex gap-1.5">
          <button
            type="button"
            className={seg(source.kind === 'new')}
            onClick={() => {
              setError(null);
              setSource({ kind: 'new' });
              setName('');
            }}
            data-testid="studio-layout-new"
          >
            新建
          </button>
          <button
            type="button"
            className={seg(source.kind === 'copy')}
            onClick={() => {
              setError(null);
              setSource({ kind: 'copy' });
              setName('');
            }}
            data-testid="studio-layout-copy"
          >
            照现有的复制一份
          </button>
          <button
            type="button"
            className={seg(source.kind === 'file')}
            onClick={() => {
              setError(null);
              fileRef.current?.click();
            }}
            data-testid="studio-layout-upload"
          >
            上传版式文件
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void readFile(f);
          }}
          data-testid="studio-layout-file"
        />
        {source.kind === 'new' ? (
          <div className="flex flex-wrap items-start gap-4" data-testid="studio-layout-new-form">
            <div className="min-w-[260px] flex-1">
              <GridSpecFields
                spec={spec}
                onChange={(next) => {
                  setSpec(next);
                  setName('');
                }}
              />
            </div>
            <div className="space-y-1">
              <GridSketch spec={spec} />
              <p className="w-[240px] text-[12px] leading-snug text-ink-3">每道菜默认配菜名、英文名、价格和加号。{spec.photos === 2 ? '第 2 张图用菜品的详情大图，没有时用餐品图。' : ''}</p>
            </div>
          </div>
        ) : source.kind === 'file' ? (
          <p className="rounded-md bg-paper-2 px-3 py-2 text-[12.5px] text-ink-2" data-testid="studio-layout-file-info">
            「{source.file}」：{isGridLayout(source.layout.base) ? `自定义版式（${gridSpecLabel(parseGridLayout(source.layout.base)!)}）` : `在「${emenuLayoutInfo(source.layout.base).label}」上改的`}
            ，改过 {Object.keys(source.layout.slots).length} 块。
          </p>
        ) : (
          <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink-2">
            照哪一种
            <Select
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setName('');
              }}
              data-testid="studio-layout-copy-from"
            >
              <Options of={EMENU_LAYOUTS} label={(l) => emenuLayoutInfo(l).label} />
              <Options of={grids} value={(g) => g.key} label={(g) => `${g.name}（自定义，${gridSpecLabel(g.spec)}）`} />
              <Options of={customs} value={([id]) => id} label={([, l]) => `${l.name}（自定义，基于${layoutName(doc, l.base)}）`} />
            </Select>
          </label>
        )}
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink-2">
          名字
          <Input value={name} placeholder={defaultName} maxLength={16} onChange={(e) => setName(e.target.value)} data-testid="studio-layout-name" />
        </label>
        {source.kind !== 'new' && <p className="text-[12px] leading-relaxed text-ink-3">版式文件在别的工作台「版式」里点「导出版式文件」得到：只有各块的位置、大小、字的样子，没有菜和图片。</p>}
        {full && <p className="text-[12.5px] text-clay">已经有 {STUDIO_MAX_LAYOUTS} 种了，先删掉不用的再加。</p>}
        {error && (
          <p className="text-[12.5px] font-medium text-clay" role="alert" data-testid="studio-layout-add-error">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** 选中一种版式时：导出；新增的那一种、自定义版式还能改名、删掉；自定义版式菜单里没页用时还能改道数、图数、排法 */
export function LayoutFileBar({
  doc,
  menu,
  layout,
  variant,
  onChange,
  onLayout,
}: {
  doc: StudioDoc;
  /** 画布上看的菜单：数有几页用着这种自定义版式 */
  menu: EmenuMenu | null;
  layout: EmenuLayout;
  variant: string | null;
  onChange: Change;
  /** 改了道数、图数、排法以后选中换了编号的那一种 */
  onLayout: (layout: EmenuLayout) => void;
}) {
  const toast = useToast();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [respec, setRespec] = useState<EmenuGridSpec | null>(null);
  const parsedVar = !variant ? parseVariantLayout(layout) : null;
  const customId = variant ?? (parsedVar && doc.layouts?.[parsedVar.id]?.base === parsedVar.base ? parsedVar.id : null);
  const custom = customId ? doc.layouts?.[customId] : undefined;
  const grid = !customId && isGridLayout(layout) ? doc.grids?.[layout] : undefined;
  const own = customId ?? (grid ? layout : null);
  const ownName = custom?.name ?? grid?.name ?? '';
  const nameIssue = renaming !== null && own ? layoutNameIssue(doc, renaming, own) : null;
  const usedHere = grid ? menuGridKeys(menu).filter((k) => k === layout).length : customId ? pagesOfVariant(doc, menu, layout, variant).length : 0;
  const doRename = () => {
    if (!own || renaming === null || nameIssue) return;
    onChange((d) => (customId ? renameCustomLayout(d, customId, renaming) : renameGridLayout(d, layout, renaming)));
    setRenaming(null);
  };
  const doRespec = () => {
    if (!grid || !respec) return;
    const cur = parseGridLayout(layout)!;
    if (cur.dishes === respec.dishes && cur.photos === respec.photos && cur.arrange === respec.arrange) {
      setRespec(null);
      return;
    }
    const key = newGridKey(doc, respec, menuGridKeys(menu));
    onChange((d) => changeGridSpec(d, layout, key));
    onLayout(key);
    setRespec(null);
    toast({ tone: 'success', title: `「${grid.name}」改成了 ${gridSpecLabel(respec)}`, body: '原来挪过、改过的位置是照原来的排法改的，已经去掉了（可以撤销）。' });
  };
  return (
    <div className="space-y-1.5" data-testid="studio-layout-file-bar">
      {own && renaming !== null && (
        <div className="space-y-1">
          <div className="flex gap-1.5">
            <Input
              value={renaming}
              maxLength={16}
              className="h-8 text-[12.5px]"
              autoFocus
              onChange={(e) => setRenaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') doRename();
                if (e.key === 'Escape') setRenaming(null);
              }}
              data-testid="studio-layout-rename-input"
            />
            <Button size="sm" disabled={!!nameIssue} onClick={doRename} data-testid="studio-layout-rename-ok">
              好
            </Button>
          </div>
          {nameIssue && <p className="text-[12px] text-clay">{nameIssue}</p>}
        </div>
      )}
      {grid && respec && (
        <div className="space-y-2 rounded-md border border-line p-2" data-testid="studio-grid-respec">
          <GridSpecFields spec={respec} onChange={setRespec} />
          <GridSketch spec={respec} className="w-full" />
          <p className="text-[12px] leading-snug text-ink-3">改了以后原来挪过、改过的位置去掉，照新的排法从头排。</p>
          <div className="flex justify-end gap-1.5">
            <DialogActions onCancel={() => setRespec(null)} variant="secondary" size="sm" onClick={doRespec} data-testid="studio-grid-respec-ok">
              改好了
            </DialogActions>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            if (exportLayoutFile(doc, layout, variant)) toast({ tone: 'success', title: '版式文件导出来了', body: '在别的工作台「版式」里「+ 添加版式 → 上传版式文件」就能用。' });
          }}
          data-testid="studio-layout-export"
        >
          <Download className="size-3.5" /> 导出版式文件
        </Button>
        {own && (
          <Button size="sm" variant="ghost" onClick={() => setRenaming(renaming === null ? ownName : null)} data-testid="studio-layout-rename">
            <Pencil className="size-3.5" /> 改名
          </Button>
        )}
        {grid && (
          <Button
            size="sm"
            variant="ghost"
            disabled={usedHere > 0}
            title={usedHere > 0 ? `这份菜单里有 ${usedHere} 页用它：先在后台把这几页换成别的版式，或照它复制一份再改` : '改一页几道菜、每道几张图、怎么排'}
            onClick={() => setRespec(respec ? null : parseGridLayout(layout))}
            data-testid="studio-grid-respec-open"
          >
            <LayoutGrid className="size-3.5" /> 改道数、排法
          </Button>
        )}
        {own && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (customId) {
                const legacyN = pagesUsingVariant(doc, customId).length;
                const baseLabel = emenuLayoutInfo(parsedVar?.base ?? layout).label;
                const totalUsed = Math.max(usedHere, legacyN);
                const pages = totalUsed ? `这份菜单里还有 ${totalUsed} 页用它：删掉以后那几页照「${baseLabel}」的默认样子画，可到后台换成别的版式。` : '';
                if (window.confirm(`删掉自定义版式「${ownName}」？${pages}（可以撤销）`)) onChange((d) => deleteCustomLayout(d, customId));
                return;
              }
              const pages = usedHere ? `这份菜单里还有 ${usedHere} 页用它：删掉以后那几页照「${emenuLayoutInfo(layout).label}」的默认样子画，到后台换成别的版式。` : '';
              if (window.confirm(`删掉自定义版式「${ownName}」？${pages}（可以撤销）`)) onChange((d) => deleteGridLayout(d, layout));
            }}
            data-testid="studio-layout-delete"
          >
            <Trash2 className="size-3.5" /> 删掉这种
          </Button>
        )}
      </div>
      {grid && usedHere > 0 && <p className="text-[12px] leading-snug text-ink-3">这份菜单里有 {usedHere} 页用它，道数、排法先不能改。</p>}
    </div>
  );
}
