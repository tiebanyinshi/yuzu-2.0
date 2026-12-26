// Design → 电子菜单 → 菜品图文（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 4、5 节，MU3、MU13–MU17、MU27、MU28）：
//   · 中英对照表：在售的菜一行一道，中文一列、英文紧挨着一列；每行有主图、详情大图的小图，拖一张照片到主图那一格就换上；
//   · 筛：英文不齐（MU14）、缺照片、名字两行放不下（MU17）、还没上平板的；
//   · 导出图文表（筛出来的这些，一行一个现有的 SKU，带已有内容）；批量上传图文表与照片（dishMediaUpload.tsx）；
//   · 点「改」打开这道菜的图文（与以前菜品管理里的「图文」是同一个框）；菜品管理的「图文」跳到这里、打开那道菜（?dish=编号）。
// 写入都走菜品的规矩：带操作编号与打开时的版本，没收到结果的进「结果待确认」（dishPendingStore.ts）。

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Download, ImagePlus, Pencil, Upload } from 'lucide-react';
import { DISH_MEDIA_SHEET_COLUMNS, dishEnglishGaps, joinAttrs, longNameIssues, type DishMediaSheetColumn } from '@shared/dish-media-sheet';
import type { DishMediaInput, DishRow, DishSaveResult } from '@shared/dishes';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useSession } from '../../lib/session';
import { cn, downloadCsvRows, uuid } from '../../lib/utils';
import { DishManageLink } from '../../components/DishManageLink';
import { imagePayload } from '../../components/Images';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, Segmented, Skeleton } from '../../components/ui';
import { DishMediaDialog } from '../dining/DishMediaDialog';
import { DishPendingNotice } from '../dining/DishPendingNotice';
import { dishesKey, useDishes, useRefreshDishes } from '../dining/dishQueries';
import { pendingOf, sendDishOp, useDishPending } from '../dining/dishPendingStore';
import { DishMediaUploadDialog } from './dishMediaUpload';

type Filter = 'all' | 'english' | 'photo' | 'long' | 'offTablet';

interface Facts {
  dish: DishRow;
  code: string;
  gaps: string[];
  long: string[];
  noPhoto: boolean;
  offTablet: boolean;
}

const FILTERS: { key: Filter; label: string; test: (f: Facts) => boolean }[] = [
  { key: 'all', label: '全部', test: () => true },
  { key: 'english', label: '英文不齐', test: (f) => f.gaps.length > 0 },
  { key: 'photo', label: '缺照片', test: (f) => f.noPhoto },
  { key: 'long', label: '名字太长', test: (f) => f.long.length > 0 },
  { key: 'offTablet', label: '还没上平板', test: (f) => f.offTablet },
];

/** SKU 编码（菜品表里没带）：菜 id → 编码 */
export const useDishSkuCodes = () =>
  useQuery({ queryKey: [...dishesKey, 'sku-codes'] as const, queryFn: () => api.get<{ codes: Record<string, string> }>('/api/dining/dishes/sku-codes'), staleTime: 60_000 });

const factsOf = (d: DishRow, codes: Record<string, string>): Facts => ({
  dish: d,
  code: codes[String(d.id)] ?? '',
  gaps: dishEnglishGaps({ ...d.media, nameEn: d.nameEn ?? '' }),
  long: longNameIssues({ name: d.name, menuName: d.media.menuName, nameEn: d.nameEn ?? '' }),
  noPhoto: d.imageId === null,
  offTablet: d.emenuDish === null,
});

/** 图文表的一行（导出）：与上传认的列一样 */
function sheetRow(f: Facts): string[] {
  const d = f.dish;
  const cells: Record<DishMediaSheetColumn, string> = {
    'SKU 编码': f.code,
    菜名: d.name,
    平板上的菜名: d.media.menuName,
    英文名: d.nameEn ?? '',
    菜名后的小字: d.media.tagline,
    小字英文: d.media.taglineEn,
    介绍: d.media.intro,
    介绍英文: d.media.introEn,
    口味标签: joinAttrs(d.media.attrs),
    口味标签英文: joinAttrs(d.media.attrsEn),
    单位英文: d.media.unitEn,
  };
  return DISH_MEDIA_SHEET_COLUMNS.map((c) => cells[c]);
}

/** CSV 一格：有逗号、引号、换行的加引号 */
const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** 一道菜的图文整组（换主图时带上其余原样） */
const mediaBodyOf = (d: DishRow): DishMediaInput => ({
  menuName: d.media.menuName,
  nameEn: d.nameEn ?? '',
  unit: d.unit ?? '',
  unitEn: d.media.unitEn,
  tagline: d.media.tagline,
  taglineEn: d.media.taglineEn,
  intro: d.media.intro,
  introEn: d.media.introEn,
  attrs: d.media.attrs,
  attrsEn: d.media.attrsEn,
  imageId: d.imageId,
  detailImageId: d.media.detailImageId,
});

export function DishMediaTab() {
  const dishes = useDishes();
  const codes = useDishSkuCodes();
  const refresh = useRefreshDishes();
  const toast = useToast();
  const session = useSession();
  const pending = useDishPending();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<DishRow | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [dropping, setDropping] = useState<number | null>(null);

  const facts = useMemo(() => (dishes.data?.dishes ?? []).filter((d) => !d.deleted).map((d) => factsOf(d, codes.data?.codes ?? {})), [dishes.data, codes.data]);
  const counts = Object.fromEntries(FILTERS.map((f) => [f.key, facts.filter(f.test).length])) as Record<Filter, number>;
  const needle = q.trim().toLowerCase();
  const shown = facts.filter(FILTERS.find((f) => f.key === filter)!.test).filter((f) => {
    if (!needle) return true;
    const d = f.dish;
    return [d.name, d.media.menuName, d.nameEn ?? '', f.code].some((s) => s.toLowerCase().includes(needle));
  });

  // 菜品管理的「图文」跳过来：?dish=编号 打开那一道
  const want = Number(params.get('dish') ?? '');
  useEffect(() => {
    if (!want || !dishes.data) return;
    const hit = dishes.data.dishes.find((d) => d.id === want);
    if (hit) setEditing(hit);
    setParams(
      (p) => {
        p.delete('dish');
        return p;
      },
      { replace: true },
    );
  }, [want, dishes.data, setParams]);

  const exportSheet = () => {
    const rows = [[...DISH_MEDIA_SHEET_COLUMNS], ...shown.map(sheetRow)].map((r) => r.map(csvCell));
    const label = FILTERS.find((f) => f.key === filter)!.label;
    downloadCsvRows(rows, `菜品图文表-${label}-${shown.length}道.csv`);
  };

  /** 拖一张照片到这一行的主图上：传上去、整组带上换这一张 */
  const dropImage = async (d: DishRow, file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) return toast({ tone: 'error', title: '只能拖照片（jpg、png、webp）' });
    if (pendingOf(pending, 'media', d.id)) return toast({ tone: 'error', title: `「${d.name}」上一次保存还没有结果，先在上面处理` });
    setDropping(d.id);
    try {
      const img = await api.post<{ id: number; url: string }>('/api/dining/dishes/images', await imagePayload(file), { timeoutMs: 30_000 });
      const key = uuid();
      await sendDishOp<DishSaveResult>({
        key,
        type: 'media',
        itemId: d.id,
        method: 'post',
        url: `/api/dining/dishes/${d.id}/media`,
        body: { clientKey: key, rev: d.rev, ...mediaBodyOf(d), imageId: img.id },
        summary: `「${d.name}」换主图`,
        staffName: session.staff.displayName,
      });
      toast({ tone: 'success', title: `「${d.name}」换了主图`, body: '平板上 15 秒内跟上。' });
    } catch (e) {
      toast({ tone: isRejected(e) ? 'error' : 'info', title: `「${d.name}」的主图没换上`, body: errorMessage(e) });
    } finally {
      setDropping(null);
      await refresh();
    }
  };

  const columns: DataColumn<Facts>[] = [
    {
      key: 'image',
      header: '主图 · 大图',
      sticky: 'left',
      cell: (f) => (
        <div className="flex items-center gap-1.5">
          <label
            className={cn(
              'tap relative flex size-12 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-line bg-paper-2',
              !f.dish.imageUrl && 'border-dashed border-line-strong text-ink-4',
              dropping === f.dish.id && 'opacity-50',
            )}
            title="拖一张照片到这里，或点一下选一张，换主图"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void dropImage(f.dish, e.dataTransfer.files[0]);
            }}
            data-testid={`dish-media-drop-${f.dish.name}`}
          >
            {f.dish.imageUrl ? <img src={f.dish.imageUrl} alt="" className="size-full object-cover" /> : <ImagePlus className="size-4" />}
            <input type="file" accept="image/*" className="sr-only" aria-label={`换主图 ${f.dish.name}`} disabled={dropping !== null} onChange={(e) => void dropImage(f.dish, e.target.files?.[0])} />
          </label>
          {f.dish.media.detailImageUrl ? (
            <img src={f.dish.media.detailImageUrl} alt="" className="size-9 rounded border border-line object-cover" title="详情大图" />
          ) : (
            <span className="text-[12px] text-ink-4" title="没有详情大图：点开详情用主图">
              —
            </span>
          )}
        </div>
      ),
    },
    { key: 'code', header: 'SKU 编码', cell: (f) => <span className="num text-[12.5px] text-ink-3">{f.code || '—'}</span> },
    {
      key: 'name',
      header: '菜名',
      cell: (f) => (
        <div className="max-w-[14rem] min-w-[8rem]">
          <div className="font-semibold">{f.dish.name}</div>
          {f.dish.media.menuName && f.dish.media.menuName !== f.dish.name && <div className="text-[12.5px] text-ink-3">平板上：{f.dish.media.menuName}</div>}
          <DishManageLink from="菜品图文" dish={f.dish.id} />
        </div>
      ),
    },
    { key: 'nameEn', header: '英文名', cell: (f) => <Cell text={f.dish.nameEn ?? ''} missing={!f.dish.nameEn?.trim()} /> },
    { key: 'tagline', header: '小字', cell: (f) => <Cell text={f.dish.media.tagline} /> },
    { key: 'taglineEn', header: '小字英文', cell: (f) => <Cell text={f.dish.media.taglineEn} missing={!!f.dish.media.tagline.trim() && !f.dish.media.taglineEn.trim()} /> },
    { key: 'intro', header: '介绍', cell: (f) => <Cell text={f.dish.media.intro} wide /> },
    { key: 'introEn', header: '介绍英文', cell: (f) => <Cell text={f.dish.media.introEn} wide missing={!!f.dish.media.intro.trim() && !f.dish.media.introEn.trim()} /> },
    { key: 'attrs', header: '口味标签', cell: (f) => <Cell text={joinAttrs(f.dish.media.attrs)} /> },
    {
      key: 'attrsEn',
      header: '标签英文',
      cell: (f) => <Cell text={joinAttrs(f.dish.media.attrsEn)} missing={f.dish.media.attrs.length > f.dish.media.attrsEn.length} />,
    },
    {
      key: 'state',
      header: '要处理',
      cell: (f) => (
        <div className="flex max-w-[16rem] flex-wrap gap-1" data-testid={`dish-media-state-${f.dish.name}`}>
          {f.gaps.length > 0 && <Badge tone="yuzu">缺{f.gaps.join('、')}</Badge>}
          {f.long.map((x) => (
            <Badge key={x} tone="clay">
              {x}
            </Badge>
          ))}
          {f.noPhoto && <Badge tone="neutral">没照片</Badge>}
          {f.offTablet && <Badge tone="neutral">没上平板</Badge>}
          {f.gaps.length === 0 && f.long.length === 0 && !f.noPhoto && <Badge tone="moss">齐了</Badge>}
        </div>
      ),
    },
    {
      key: 'edit',
      header: '',
      sticky: 'right',
      cell: (f) => (
        <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(f.dish)} aria-label={`改图文 ${f.dish.name}`} data-testid={`dish-media-edit-${f.dish.name}`}>
          改
        </Button>
      ),
    },
  ];

  const mediaPending = pending.filter((op) => op.type === 'media' || op.type === 'media_bulk');
  if (dishes.isPending) return <Skeleton className="h-64" />;
  if (dishes.isError && !dishes.data)
    return (
      <LoadFailed title="菜品没取回来" onRetry={() => void dishes.refetch()} retrying={dishes.isFetching}>
        {errorMessage(dishes.error)}
      </LoadFailed>
    );

  return (
    <div className="space-y-3" data-testid="dish-media-tab">
      <p className="text-[13px] leading-relaxed text-ink-3">
        每道菜在平板上的样子：中文、英文对照着补。<b className="text-ink-2">英文齐了才能进菜单、上平板</b>（英文名必填；写了中文的小字、介绍、口味标签都要有英文；单位不用填）；照片可以以后补。
        名字平板上最多两行，放不下的标红，在「平板上的菜名」写个短的。菜名、价格、分类在餐饮 → 菜品管理里改。
      </p>
      {mediaPending.map((op) => (
        <DishPendingNotice key={op.key} op={op} onApplied={() => void refresh()} onAbandoned={() => void refresh()} />
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {/* 手持点单机上放不下几格时这一排自己左右滑（和菜品管理的状态那一排一样） */}
        <div className="max-w-full overflow-x-auto">
          <Segmented value={filter} onChange={setFilter} ariaLabel="筛选" options={FILTERS.map((f) => ({ value: f.key, label: `${f.label} ${counts[f.key]}` }))} />
        </div>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜菜名、英文、编码" className="w-56" aria-label="搜菜" data-testid="dish-media-search" />
        <span className="flex-1" />
        <Button icon={<Download className="size-4" />} onClick={exportSheet} disabled={shown.length === 0} data-testid="dish-media-export">
          导出图文表（{shown.length} 道）
        </Button>
        <Button variant="primary" icon={<Upload className="size-4" />} onClick={() => setUploadOpen(true)} data-testid="dish-media-upload">
          批量上传图文、照片
        </Button>
      </div>
      <DataTable
        columns={columns}
        rows={shown}
        rowKey={(f) => f.dish.id}
        rowTestId={(f) => `dish-media-row-${f.dish.name}`}
        empty={filter === 'all' ? '还没有菜：先在餐饮 → 菜品管理里建' : `没有${FILTERS.find((f) => f.key === filter)!.label}的菜`}
        stickyHeader
        testId="dish-media-table"
      />
      <DishMediaDialog
        dish={editing}
        onClose={() => setEditing(null)}
        onRejected={() => void refresh()}
        onSaved={(dish) => {
          setEditing(null);
          void refresh();
          toast({ tone: 'success', title: `「${dish.name}」的平板图文已保存`, body: '平板上 15 秒内跟上。' });
        }}
      />
      <DishMediaUploadDialog open={uploadOpen} onClose={() => setUploadOpen(false)} onDone={() => void refresh()} />
    </div>
  );
}

/** 对照表的一格：长的截两行，鼠标停上去看全文；该有英文没有的标「缺」 */
function Cell({ text, missing, wide }: { text: string; missing?: boolean; wide?: boolean }) {
  if (missing) return <span className="text-[12.5px] font-semibold text-clay">缺</span>;
  if (!text.trim()) return <span className="text-ink-4">—</span>;
  return (
    <span className={cn('line-clamp-2 text-[13px]', wide ? 'max-w-[16rem] min-w-[10rem]' : 'max-w-[11rem]')} title={text}>
      {text}
    </span>
  );
}
