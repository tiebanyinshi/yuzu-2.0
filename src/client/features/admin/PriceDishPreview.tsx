// 零点菜品导入预览里逐道核对：图片、中文名、英文名、售价与单位一行对一行（店主 2026-12-09《品牌部餐厅菜单成本表》：
// 「图片、菜品名称、对应的英语、价格必须一一对应」，docs/PRICE_CATALOG.md 第 11 节）。
// 图片是这一格自己的那张（按格子里的图片编号对回来，不按先后）；表里没有图的写「没有图」，不拿别的图顶上。
// 另：从表格文件里逐张取出图片、压缩、上传（uploadSheetImages），一张传完再传下一张。

import { useMemo, useState } from 'react';
import { DISH_SECTIONS, type PriceCatalogEntry } from '@shared/price-catalog';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import { readZipEntry, type ZipEntry } from '../../lib/xlsx-slim';
import { imagePayload } from '../../components/Images';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Badge, Segmented } from '../../components/ui';

export const priceImageUrl = (id: number) => `/api/admin/price-catalog/images/${id}`;

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' };

/**
 * 表格里认出的图（路径）逐张上传：按路径在文件里取出那一张 → 浏览器里压缩（最长边 1600、不超过 1 MB）→ 上传拿到编号。
 * 一张一张来（不并发），已经传过的（done 里有）不再传；哪一张不行写明是哪道菜的图。返回「路径 → 图片编号」
 */
export async function uploadSheetImages(
  source: Blob,
  entries: ZipEntry[],
  refs: string[],
  done: Record<string, number>,
  dishOf: (ref: string) => string,
  onProgress: (n: number, total: number) => void,
): Promise<Record<string, number>> {
  const out = { ...done };
  for (const [i, ref] of refs.entries()) {
    onProgress(i, refs.length);
    if (out[ref]) continue;
    const entry = entries.find((e) => e.name === ref);
    if (!entry) throw new Error(`「${dishOf(ref)}」的图片在文件里找不到（${ref}），请在 WPS 里重新插入这张图`);
    const ext = (ref.split('.').pop() ?? '').toLowerCase();
    const mime = MIME[ext];
    if (!mime) throw new Error(`「${dishOf(ref)}」的图片格式（.${ext}）认不出，请换成 JPG 或 PNG`);
    const blob = await readZipEntry(source, entry);
    let payload;
    try {
      payload = await imagePayload(new File([blob], ref.split('/').pop() ?? 'image', { type: mime }));
    } catch (e) {
      throw new Error(`「${dishOf(ref)}」的图片：${e instanceof Error ? e.message : String(e)}`);
    }
    const { id } = await api.post<{ id: number }>('/api/admin/price-catalog/images', payload, { timeoutMs: 60_000 });
    out[ref] = id;
  }
  onProgress(refs.length, refs.length);
  return out;
}

type Filter = 'all' | 'noImage' | 'noEnglish';

/** 一行：图片 · 中文 / 英文 · 售价 / 单位 · 餐段与分类 · 表格第几行 */
export function PriceDishPreview({ entries }: { entries: PriceCatalogEntry[] }) {
  const dishes = useMemo(() => entries.filter((e) => e.sheet === 'dish'), [entries]);
  const [filter, setFilter] = useState<Filter>('all');
  const withImage = dishes.filter((d) => d.imageId).length;
  const withEnglish = dishes.filter((d) => d.nameEn).length;
  const rows = dishes.filter((d) => (filter === 'noImage' ? !d.imageId : filter === 'noEnglish' ? !d.nameEn : true));
  const columns: DataColumn<PriceCatalogEntry>[] = [
    {
      key: 'image',
      header: '图片',
      dataLabel: '图片',
      cell: (d) =>
        d.imageId ? (
          <img src={priceImageUrl(d.imageId)} alt={d.name} loading="lazy" className="size-16 rounded-md border border-line object-cover" data-testid="price-dish-image" />
        ) : (
          <Badge tone="ember">没有图</Badge>
        ),
    },
    {
      key: 'name',
      header: '菜品名称',
      dataLabel: '菜品名称',
      cell: (d) => (
        <span className="block min-w-0">
          <span className="block text-[14px] font-bold" data-testid="price-dish-zh">
            {d.name}
          </span>
          {d.nameEn ? (
            <span className="block text-[12.5px] text-ink-2" lang="en" data-testid="price-dish-en">
              {d.nameEn}
            </span>
          ) : (
            <span className="block text-[12px] text-ember-deep">没有英文</span>
          )}
        </span>
      ),
    },
    {
      key: 'price',
      header: '售价',
      numeric: true,
      dataLabel: '售价',
      cell: (d) => (
        <span className={d.priceCents === null ? 'text-ember-deep' : 'font-bold'} data-testid="price-dish-price">
          {d.priceCents === null ? '待定价' : formatYuan(d.priceCents)}
          {d.unit ? <span className="ml-0.5 text-[12px] font-normal text-ink-3">/{d.unit}</span> : null}
        </span>
      ),
    },
    {
      key: 'where',
      header: '餐段 · 分类',
      dataLabel: '分类',
      cell: (d) => (
        <span className="text-[12.5px] text-ink-2">
          {d.section} · {d.category}
          {d.categoryEn ? (
            <span className="block text-ink-3" lang="en">
              {d.categoryEn}
            </span>
          ) : null}
        </span>
      ),
    },
    { key: 'row', header: '表格', dataLabel: '表格', cell: (d) => <span className="num text-[12.5px] text-ink-3">{d.sourceRow !== null ? `第 ${d.sourceRow} 行` : ''}</span> },
  ];
  if (!dishes.length) return null;
  return (
    <div data-testid="price-dish-preview">
      <p className="text-[13px] font-bold">逐道核对：图片、中文名、英文名、售价是不是一一对应</p>
      <p className="mt-0.5 text-[12.5px] text-ink-3" data-testid="price-dish-summary">
        共 {dishes.length} 道（{DISH_SECTIONS.map((s) => `${s} ${dishes.filter((d) => d.section === s).length}`).join('、')}）：有图 {withImage}、有英文 {withEnglish}
      </p>
      <Segmented<Filter>
        size="sm"
        className="mt-2"
        value={filter}
        onChange={setFilter}
        ariaLabel="只看"
        options={[
          { value: 'all', label: '全部' },
          { value: 'noImage', label: `没有图（${dishes.length - withImage}）` },
          { value: 'noEnglish', label: `没有英文（${dishes.length - withEnglish}）` },
        ]}
      />
      <DataTable
        className="mt-2 max-h-[32rem] overflow-y-auto"
        stickyHeader
        columns={columns}
        rows={rows}
        rowKey={(d) => `${d.section}-${d.sortOrder}`}
        rowTestId={() => 'price-dish-row'}
        empty="没有"
      />
    </div>
  );
}
