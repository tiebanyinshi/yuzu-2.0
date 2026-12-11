// 归类弹窗：把选中的商品放到一个类目里。待建档的这时发编码；换到另一个一级类目的要多确认一句（会换编码）。

import { useMemo, useState } from 'react';
import { skuPrefixOf, type LibraryCategory, type LibraryProduct } from '@shared/product-library';
import { api, ApiError } from '../../lib/api';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, ConfirmCheck, Field, Notice, Select } from '../../components/ui';
import { fileTargets, LIBRARY_API, maybeApplied, useLibraryRefresh, writeErrorText } from './lib';

interface FileResult {
  filed: number;
  coded: number;
  recoded: number;
}

export function FileDialog({
  products,
  categories,
  initialCategoryId,
  onClose,
  onDone,
}: {
  products: LibraryProduct[];
  categories: LibraryCategory[];
  initialCategoryId: number | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const refresh = useLibraryRefresh();
  const targets = useMemo(() => fileTargets(categories), [categories]);
  const [categoryId, setCategoryId] = useState<number | null>(initialCategoryId !== null && targets.some((t) => t.id === initialCategoryId) ? initialCategoryId : null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = targets.find((t) => t.id === categoryId) ?? null;
  const pending = products.filter((p) => p.skuCode === null);
  const crossing = target ? products.filter((p) => p.skuCode !== null && skuPrefixOf(p.skuCode) !== target.prefix) : [];
  const fromPrice = crossing.filter((p) => p.codeOrigin === 'price');
  const submit = async () => {
    if (!target) return setError('请选一个类目');
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<FileResult>(`${LIBRARY_API}/products/file`, { items: products.map((p) => ({ id: p.id, version: p.version })), categoryId: target.id, allowRecode: agreed });
      // 换了类目在清单里看得见，不再弹提示；发了新编码、换了编码的说一声
      const body = [r.coded ? `新发编码 ${r.coded} 样` : '', r.recoded ? `换编码 ${r.recoded} 样` : ''].filter(Boolean).join('，');
      if (body) toast({ tone: 'success', title: `已归到「${target.path}」`, body });
      onDone();
    } catch (e) {
      // 清单在别处变过（有人刚把它挪到了别的一级）：服务端要求确认换码，这里把那句确认亮出来
      if (e instanceof ApiError && e.code === 'PRODUCT_RECODE_CONFIRM') setError('这几样里有要换到另一个一级类目的，会换成新的编码，请勾上下面那一句再归类');
      else setError(writeErrorText(e));
      // 没收到结果、或清单在别处变过：重新读，弹窗里的这几样跟着换成最新的
      if (maybeApplied(e) || (e instanceof ApiError && e.code === 'VERSION_CONFLICT')) void refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={products.length === 1 ? `给「${products[0]!.name}」归类` : `给 ${products.length} 样商品归类`}
      description="放到二级或三级类目里；拿不准的先放那个一级的「其他」。"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={submit} loading={busy} disabled={fromPrice.length > 0 || (crossing.length > 0 && !agreed)} data-testid="product-file-submit">
            归到这个类目
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="product-file-dialog">
        <Field label="类目" htmlFor="product-file-category">
          <Select
            id="product-file-category"
            value={categoryId ?? ''}
            onChange={(e) => {
              setCategoryId(e.target.value ? Number(e.target.value) : null);
              setAgreed(false);
              setError(null);
            }}
            data-testid="product-file-category"
          >
            <option value="">请选择</option>
            {targets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.code}　{t.path}
              </option>
            ))}
          </Select>
        </Field>
        {target && pending.length > 0 && (
          <p className="text-[12.5px] text-ink-3">
            其中 {pending.length} 样还没有编码，归类后按 {target.prefix} 的顺序发号。
          </p>
        )}
        {fromPrice.length > 0 && (
          <Notice tone="warning" title="价目表发的编码不能换一级类目">
            {fromPrice
              .slice(0, 3)
              .map((p) => `「${p.name}」${p.skuCode}`)
              .join('、')}
            {fromPrice.length > 3 ? ` 等 ${fromPrice.length} 样` : ''}
            的编码跟着价目表的板块走。要换请在全品类价目表里把它挪到对应的表；这里先把它们从选中里去掉。
          </Notice>
        )}
        {fromPrice.length === 0 && crossing.length > 0 && (
          <ConfirmCheck checked={agreed} onChange={setAgreed} tone="clay">
            {crossing.length} 样要从别的一级类目换过来，会换成 {target!.prefix} 开头的新编码；原来的编码作废留档、照样搜得到，但已经印出去、抄到别处的要跟着改。
          </ConfirmCheck>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}
