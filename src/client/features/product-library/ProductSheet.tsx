// 一样商品的档案抽屉：编码（含分档编码、以前的编码）、类目、档案在哪、建档备注、这样商品的改动记录。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, X } from 'lucide-react';
import { Link } from 'react-router';
import { categoryPath, PRODUCT_CHANGE_LABELS, PRODUCT_NOTE_MAX, PRODUCT_SOURCE_LABELS, productCodeRows, type LibraryCategory, type LibraryProduct, type ProductChange } from '@shared/product-library';
import { formatYuan } from '@shared/money';
import { api, ApiError } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { DISH_MANAGE_PATH, DishManageLink } from '../../components/DishManageLink';
import { LoadFailed } from '../../components/LoadFailed';
import { Sheet } from '../../components/Overlay';
import type { ReactNode } from 'react';
import { Badge, Button, Field, IconButton, Notice, Skeleton, Textarea } from '../../components/ui';
import { changesKey, LIBRARY_API, maybeApplied, productState, STATE_LABELS, STATE_TONES, useLibraryRefresh, writeErrorText } from './lib';

/** 一项说明：长的换行，不截断 */
function Fact({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2 min-w-0' : 'min-w-0'}>
      <dt className="text-[12px] font-semibold text-ink-3">{label}</dt>
      <dd className="text-[13px] leading-relaxed font-semibold [overflow-wrap:anywhere] text-ink">{children}</dd>
    </div>
  );
}

export function ProductSheet({ product, categories, onClose, onFile }: { product: LibraryProduct; categories: LibraryCategory[]; onClose: () => void; onFile: () => void }) {
  const qc = useQueryClient();
  const refresh = useLibraryRefresh();
  const [note, setNote] = useState(product.note);
  /** 分档编码（几档价各一个；双钟项目多出加单钟的 -4、-5、-6，店主 2026-12-15） */
  const codeRows = productCodeRows(product);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changes = useQuery({
    queryKey: [...changesKey, 'sku', product.id, product.version],
    queryFn: () => api.get<{ items: ProductChange[] }>(`${LIBRARY_API}/changes?skuId=${product.id}&limit=50`),
  });
  const state = productState(product);
  const category = product.categoryId === null ? null : (categories.find((c) => c.id === product.categoryId) ?? null);
  const dirty = note.trim() !== product.note;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.put(`${LIBRARY_API}/products/${product.id}`, { note: note.trim(), version: product.version });
      await refresh();
      await qc.invalidateQueries({ queryKey: changesKey });
    } catch (e) {
      setError(writeErrorText(e));
      // 没收到结果、或这样商品在别处变过：重新读（版本变了抽屉会换成最新的）
      if (maybeApplied(e) || (e instanceof ApiError && e.code === 'VERSION_CONFLICT')) void refresh();
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (dirty && !window.confirm('备注改了还没保存，确定关掉吗？')) return;
    onClose();
  };
  return (
    <Sheet open onClose={close} label={`商品档案：${product.name}`}>
      <header className="flex items-start gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1">
          <p className="num text-[13px] font-bold text-pine" data-testid="product-sheet-code">
            {product.skuCode ?? '还没有编码'}
          </p>
          <h2 className="mt-0.5 text-[18px] leading-snug font-bold [overflow-wrap:anywhere] text-ink">{product.name}</h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge tone={STATE_TONES[state]}>{STATE_LABELS[state]}</Badge>
            <Badge>{PRODUCT_SOURCE_LABELS[product.sourceKind]}</Badge>
            {product.categoryLocked && <Badge tone="lake">人归过类</Badge>}
          </div>
        </div>
        <IconButton label="关闭" onClick={close}>
          <X className="size-5" />
        </IconButton>
      </header>
      <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-4" data-testid="product-sheet">
        {state === 'pending' && (
          <Notice
            tone="warning"
            title="待建档"
            action={
              <Button size="sm" onClick={onFile}>
                去归类
              </Button>
            }
          >
            系统认不出它该放哪个类目，所以还没发编码。归类以后自动取号。
          </Notice>
        )}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
          <Fact label="类目" wide>
            {category ? (
              <span>
                <span className="num text-ink-3">{category.code}</span>　{categoryPath(categories, category.id)}
              </span>
            ) : (
              '—'
            )}
          </Fact>
          <Fact label="价格">{product.priceText}</Fact>
          <Fact label="编码谁发的">{product.codeOrigin === 'price' ? '价目表（沿用）' : product.codeOrigin === 'library' ? '商品库' : '—'}</Fact>
          {product.spec && (
            <Fact label="规格" wide>
              {product.spec}
            </Fact>
          )}
          {product.formerCodes.length > 0 && (
            <Fact label="以前的编码（作废留档）" wide>
              <span className="num">{product.formerCodes.join('、')}</span>
            </Fact>
          )}
        </dl>
        {codeRows.length > 1 && (
          <section>
            <h3 className="text-[13px] font-bold text-ink-2">分档编码</h3>
            <ul className="mt-1.5 divide-y divide-line rounded-lg border border-line" data-testid="product-sheet-codes">
              {codeRows.map((t) => (
                <li key={t.code} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                  <span className="num font-bold text-ink">{t.code}</span>
                  <span className="text-ink-2">{t.label}</span>
                  <span className="num ml-auto text-ink">{formatYuan(t.cents)}</span>
                </li>
              ))}
            </ul>
            {product.clock === 'double' && <p className="mt-1 text-[12px] text-ink-3">双钟项目：加单钟是半个项目，按这一档价格的一半</p>}
          </section>
        )}
        <div className="flex flex-wrap gap-2">
          {product.link === DISH_MANAGE_PATH && product.sourceKind === 'service_item' ? (
            // 菜直接打开它的编辑框（商品库里菜的来源编号就是菜的编号）；没有菜品权限的只看到文字
            <DishManageLink from="商品库" dish={Number(product.sourceKey)} label="去改名称、价格、上下架" className="min-h-9" />
          ) : product.link ? (
            <Link
              to={product.link}
              className="tap relative inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
              data-testid="product-sheet-link"
            >
              <ExternalLink className="size-4" />
              去改名称、价格、上下架
            </Link>
          ) : null}
          {state !== 'pending' && (
            <Button variant="secondary" size="sm" onClick={onFile} data-testid="product-sheet-file">
              换类目
            </Button>
          )}
        </div>
        <section className="space-y-2">
          <Field label="建档备注" htmlFor="product-note" hint={`只在商品库里看，不影响开单；最多 ${PRODUCT_NOTE_MAX} 个字`}>
            <Textarea id="product-note" rows={2} maxLength={PRODUCT_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} data-testid="product-note" />
          </Field>
          {error && <Notice tone="error">{error}</Notice>}
          {dirty && (
            <Button variant="primary" size="sm" onClick={save} loading={busy} data-testid="product-note-save">
              保存备注
            </Button>
          )}
        </section>
        <section>
          <h3 className="text-[13px] font-bold text-ink-2">改动记录</h3>
          {changes.isPending ? (
            <Skeleton className="mt-2 h-20" />
          ) : changes.isError ? (
            <LoadFailed title="改动记录没有取回来" onRetry={() => changes.refetch()} retrying={changes.isFetching} className="mt-2" />
          ) : (
            <ol className="mt-1.5 space-y-2">
              {changes.data.items.map((c) => (
                <li key={c.id} className="text-[12.5px] leading-relaxed text-ink-2">
                  <span className="font-bold text-ink">{PRODUCT_CHANGE_LABELS[c.action] ?? c.action}</span>　{c.text}
                  <span className="block text-ink-3">
                    {formatDateTime(c.createdAt)} · {c.staffName ?? '系统自动'}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </Sheet>
  );
}
