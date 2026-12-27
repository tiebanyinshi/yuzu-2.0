// 补资料（docs/OLD_STOCK.md 第 4、5 节）：旧货入库时自动新建的，采购在「SKU 维护 → 待补资料」里两选一——
//   新物品：补小类、参考价、供应商，走平时的「编辑物料」（material_save），填齐就不在待补里；临时编号换成小类的正式编码；
//   其实已有：并到原来那一样（material_merge），各仓的数量一起转过去，这一样停用。
import { useMemo, useState } from 'react';
import type { Material } from '@shared/inventory';
import { ownCodeIn } from '@shared/material-categories';
import { sameUnit, tidyName, type MaterialMergeResult } from '@shared/old-stock';
import { centsToInput, parseYuan } from '@shared/money';
import { formatQty, parseQty } from '@shared/quantity';
import { cn } from '../../../lib/utils';
import { useResetOnOpen } from '../../../lib/useResetOnOpen';
import { SupplierSelect } from '../../../components/ItemPicker';
import { Dialog } from '../../../components/Overlay';
import { useToast } from '../../../components/Toast';
import { Badge, Button, Field, Input, Notice, Segmented } from '../../../components/ui';
import { CategoryPicker } from '../categories/CategoryPicker';
import { similarOf, SimilarNotice } from '../categories/MaterialClassify';
import { useCategoryWrite, useMaterialCategories } from '../categories/useCategories';
import { DialogActions, MoneyField, TextField } from '../formParts';
import { matchesMaterial, PickByCategory, stockText } from '../inputs';
import { useMaterials, useSuppliers } from '../queries';
import type { SimilarMaterial } from '@shared/material-similar';

type Way = 'new' | 'merge';
const MERGE_SHOWN = 6;
const formOf = (m: Material | null) => ({
  name: m?.name ?? '',
  spec: m?.specification ?? '',
  categoryId: m?.categoryId ?? null,
  purchaseUnit: m?.purchaseUnit ?? '',
  factor: m ? formatQty(m.purchaseFactorMilli).replace(/,/g, '') : '',
  price: m?.refPriceCents == null ? '' : centsToInput(m.refPriceCents),
  supplierId: m?.defaultSupplierId ? String(m.defaultSupplierId) : '',
});
/** 一个名称包含另一个：先列出来给采购看 */
const alike = (a: string, b: string) => a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a));
/** 还缺哪几样 */
const missing = (m: Pick<Material, 'categoryId' | 'refPriceCents' | 'defaultSupplierId'>) =>
  [!m.categoryId && '小类', m.refPriceCents === null && '参考价', !m.defaultSupplierId && '供应商'].filter(Boolean).join('、');

export function FillDialog({ item, onClose }: { item: Material | null; onClose: () => void }) {
  const toast = useToast();
  const open = !!item;
  const materials = useMaterials(true, open);
  const suppliers = useSuppliers(false, open);
  const categories = useMaterialCategories(open);
  const save = useCategoryWrite('material_save');
  const merge = useCategoryWrite('material_merge');
  const [way, setWay] = useState<Way>('new');
  const [form, setForm] = useState(() => formOf(null));
  const [q, setQ] = useState('');
  const [intoId, setIntoId] = useState<number | null>(null);
  const [similar, setSimilar] = useState<SimilarMaterial[] | null>(null);
  useResetOnOpen(open, () => {
    setWay('new');
    setForm(formOf(item));
    setQ('');
    setIntoId(null);
    setSimilar(null);
    save.setError(null);
    merge.setError(null);
  });
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));

  // 能并过去的：在用、记库存、库存单位一样，不是另一样待补的。什么都没搜时先列名称像的
  const usable = useMemo(() => (item ? (materials.data ?? []).filter((m) => m.id !== item.id && m.active && m.tracked && sameUnit(m.inventoryUnit, item.inventoryUnit)) : []), [materials.data, item]);
  const hits = useMemo(() => {
    if (!item) return [];
    if (q.trim()) return usable.filter((m) => matchesMaterial(m, q));
    const name = tidyName(item.name);
    return usable.filter((m) => !m.infoPending && alike(name, tidyName(m.name)));
  }, [usable, item, q]);
  if (!item) return null;
  const into = (materials.data ?? []).find((m) => m.id === intoId) ?? null;
  const write = way === 'new' ? save : merge;
  const cat = categories.data?.rows.find((c) => c.id === form.categoryId);
  const own = cat && ownCodeIn(item, cat.code);
  const sameUnits = form.purchaseUnit.trim() === item.inventoryUnit;
  const qty = item.stockMilli + item.deptStockMilli;

  const fill = async (confirmSimilar = false) => {
    const price = form.price.trim() ? parseYuan(form.price) : null;
    const factor = sameUnits ? 1000 : parseQty(form.factor, item.decimals);
    if (!form.name.trim()) return save.setError('请填写名称');
    if (!form.purchaseUnit.trim()) return save.setError('请填写采购单位；不按箱买的，写库存单位就行');
    if (!factor) return save.setError(`请填 1 ${form.purchaseUnit.trim()}有几${item.inventoryUnit}`);
    if (form.price.trim() && price === null) return save.setError('参考价格式不正确');
    const { id, formerCodes: _former, ...rest } = item;
    const r = await save.run<Material>({
      method: 'PUT',
      url: `/api/inventory/materials/${id}`,
      body: {
        ...rest,
        barcode: item.barcode ?? '',
        manageMode: item.manageMode ?? null,
        name: form.name.trim(),
        specification: form.spec.trim(),
        categoryId: form.categoryId,
        recode: !!form.categoryId,
        confirmSimilar,
        purchaseUnit: form.purchaseUnit.trim(),
        purchaseFactorMilli: factor,
        refPriceCents: price,
        defaultSupplierId: Number(form.supplierId) || null,
      },
      summary: `补资料「${form.name.trim()}」`,
    });
    if (r.status === 'error') {
      const found = similarOf(r.error);
      if (found) {
        setSimilar(found);
        save.setError(null);
      }
      return;
    }
    if (r.status === 'ok') {
      const left = missing(r.result);
      toast({ tone: 'success', title: left ? `已保存，还缺${left}` : `「${r.result.name}」资料补齐了`, body: r.result.code === item.code ? undefined : `编码换成 ${r.result.code}，库存不变` });
    }
    onClose();
  };
  const join = async () => {
    if (!into) return merge.setError('请选要并到哪一样');
    const r = await merge.run<MaterialMergeResult>({ url: `/api/inventory/materials/${item.id}/merge`, body: { intoId: into.id }, summary: `「${item.name}」并到 ${into.code}「${into.name}」` });
    if (r.status === 'error') return;
    if (r.status === 'ok') toast({ tone: 'success', title: `已并到「${into.name}」`, body: `${formatQty(r.result.merge.movedMilli)} ${item.inventoryUnit}一起转过去了` });
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-2xl"
      title={`补资料：${item.name}`}
      description={`编码 ${item.code} · 现有 ${formatQty(qty)} ${item.inventoryUnit}${item.location ? ` · 库位 ${item.location}` : ''}`}
      footer={
        <DialogActions
          onCancel={onClose}
          cancelLabel="先不补"
          cancelVariant="secondary"
          keepCancel
          busy={write.busy}
          disabled={write.blocked}
          onConfirm={() => (way === 'new' ? fill() : join())}
          confirmLabel={way === 'new' ? '保存资料' : '合并过去'}
          testId="fill-save"
        />
      }
    >
      <fieldset disabled={write.busy} className="min-w-0 space-y-4" data-testid="fill-dialog">
        <Segmented
          ariaLabel="怎么补"
          value={way}
          onChange={setWay}
          className="w-full"
          options={[
            { value: 'new', label: '新物品，补齐资料' },
            { value: 'merge', label: '其实已有，合并过去' },
          ]}
        />
        {way === 'new' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="小类"
              htmlFor="f-cat"
              className="sm:col-span-2"
              hint={own === item.code ? `编码 ${item.code} 就是这个小类的，不用换` : `保存后编码换成这个小类的 8 位编码，${item.code} 照样搜得到`}
            >
              <CategoryPicker
                id="f-cat"
                categories={categories.data?.rows ?? []}
                value={form.categoryId}
                onChange={(c) => set({ categoryId: c.id })}
                disabled={!categories.data}
                testId="fill-category"
              />
            </Field>
            <TextField
              label="名称"
              id="f-name"
              value={form.name}
              maxLength={40}
              onValue={(name) => {
                set({ name });
                setSimilar(null);
              }}
            />
            <TextField label="规格" id="f-spec" value={form.spec} maxLength={80} onValue={(spec) => set({ spec })} />
            <Field label="采购单位" htmlFor="f-punit" hint={sameUnits ? '和库存单位一样，不用换算' : `库存单位「${item.inventoryUnit}」已经在用，不能改`}>
              <div className="flex items-center gap-2 text-[14px] font-semibold">
                1
                <Input id="f-punit" value={form.purchaseUnit} maxLength={8} onChange={(e) => set({ purchaseUnit: e.target.value })} fullWidth={false} className="w-20 px-3 text-center" />=
                <Input
                  value={sameUnits ? '1' : form.factor}
                  disabled={sameUnits}
                  inputMode="decimal"
                  aria-label="换算数量"
                  onChange={(e) => set({ factor: e.target.value })}
                  fullWidth={false}
                  className="num w-24 px-3 text-right"
                />
                <span className="whitespace-nowrap">{item.inventoryUnit}</span>
              </div>
            </Field>
            <MoneyField label={`参考价（元/${form.purchaseUnit.trim() || '采购单位'}）`} id="f-price" value={form.price} onValue={(price) => set({ price })} />
            <Field label="供应商" htmlFor="f-sup" className="sm:col-span-2" hint="没有这一家的，先到「供应商」里建">
              <SupplierSelect id="f-sup" value={form.supplierId} items={suppliers.data} onChange={(id) => set({ supplierId: id ? String(id) : '' })} emptyText="还没定" testId="fill-supplier" />
            </Field>
            {similar && (
              <div className="sm:col-span-2">
                <SimilarNotice
                  list={similar}
                  action={
                    <Button size="sm" loading={save.busy} onClick={() => void fill(true)}>
                      不是同一样，照样保存
                    </Button>
                  }
                />
              </div>
            )}
          </div>
        ) : (
          <>
            <Field label="并到哪一样" htmlFor="f-into" hint={`只列库存单位也是「${item.inventoryUnit}」的`}>
              <div className="flex gap-2">
                <Input
                  id="f-into"
                  value={q}
                  onChange={(e) => {
                    setQ(e.target.value);
                    setIntoId(null);
                  }}
                  placeholder="搜编码、名称、拼音首字母"
                  data-testid="fill-into-search"
                />
                <PickByCategory
                  materials={usable}
                  onPick={(m) => {
                    setQ(m.code);
                    setIntoId(m.id);
                  }}
                  extraOf={stockText}
                />
              </div>
            </Field>
            {hits.length > 0 ? (
              <ul className="divide-y divide-line/70 overflow-hidden rounded-md border border-line" role="radiogroup" aria-label="找到的物品">
                {hits.slice(0, MERGE_SHOWN).map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={m.id === intoId}
                      onClick={() => setIntoId(m.id)}
                      className={cn('flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left text-[13.5px]', m.id === intoId ? 'bg-pine-tint' : 'hover:bg-paper')}
                      data-testid={`fill-into-${m.id}`}
                    >
                      <span className="num w-20 shrink-0 text-[12px] font-semibold [overflow-wrap:anywhere] text-ink-3">{m.code}</span>
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <b>{m.name}</b>
                        {m.specification && <span className="ml-2 text-[12.5px] text-ink-3">{m.specification}</span>}
                        {m.infoPending && (
                          <Badge tone="yuzu" className="ml-2">
                            资料待补
                          </Badge>
                        )}
                      </span>
                      <span className="num shrink-0 text-ink-3">
                        {formatQty(m.stockMilli)} {m.inventoryUnit}
                      </span>
                    </button>
                  </li>
                ))}
                {hits.length > MERGE_SHOWN && <li className="px-3 py-2 text-[12.5px] text-ink-3">还有 {hits.length - MERGE_SHOWN} 样，多输几个字再找</li>}
              </ul>
            ) : (
              <p className="text-[12.5px] text-ink-3">{q.trim() ? '没有符合的物品' : '没有名称像的，请搜一下'}</p>
            )}
            {into && (
              <div className="space-y-1 rounded-md bg-pine-tint px-4 py-3">
                <p className="num text-[14px] font-semibold text-pine">
                  {into.name}：{formatQty(into.stockMilli + into.deptStockMilli)} + {formatQty(qty)} = {formatQty(into.stockMilli + into.deptStockMilli + qty)} {into.inventoryUnit}
                </p>
                <p className="text-[12.5px] text-ink-2">「{item.name}」并过去以后停用，不能再分开。</p>
              </div>
            )}
          </>
        )}
        {write.blocked && <Notice tone="warning" title="上一次保存还没确认结果，请先在页面上方处理" />}
        {write.error && !similar && <Notice tone="error" title={write.error} />}
      </fieldset>
    </Dialog>
  );
}
