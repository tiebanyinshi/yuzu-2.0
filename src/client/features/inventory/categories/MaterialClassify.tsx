// SKU 上的归类与管法：新增 / 编辑 SKU 里的几格、勾选几样批量改小类、名称相近的提醒、财务与库管点开一样时的小窗（只有自己能改的几项）。
import { useState, type ReactNode } from 'react';
import type { Material } from '@shared/inventory';
import { DEFAULT_MANAGE_MODE, isIssuedCode, MANAGE_MODE_HINTS, MANAGE_MODE_LABELS, MANAGE_MODES, type ManageMode, type MaterialCategoryOpResult } from '@shared/material-categories';
import type { SimilarMaterial } from '@shared/material-similar';
import { ApiError } from '../../../lib/api';
import { useCan } from '../../../lib/session';
import { useResetOnOpen } from '../../../lib/useResetOnOpen';
import { Dialog } from '../../../components/Overlay';
import { useToast } from '../../../components/Toast';
import { Badge, Button, ConfirmCheck, Field, Input, Notice, Select } from '../../../components/ui';
import { CategoryPicker } from './CategoryPicker';
import { CATEGORY_API, useCategoryWrite, useMaterialCategories } from './useCategories';

export interface ClassifyForm {
  categoryId: number | null;
  /** '' = 照小类 */
  manageMode: ManageMode | '';
  recode: boolean;
}
export const classifyForm = (m: Material | null): ClassifyForm => ({ categoryId: m?.categoryId ?? null, manageMode: m?.manageMode ?? '', recode: false });

/** 小类、管法、要不要换新编码。material 为空是新增（编码留空自动编） */
export function ClassifyFields({ material, form, onChange, className }: { material: Material | null; form: ClassifyForm; onChange: (p: Partial<ClassifyForm>) => void; className?: string }) {
  const q = useMaterialCategories();
  const cats = q.data?.rows ?? [];
  const cat = cats.find((c) => c.id === form.categoryId);
  const moved = !!material && !!form.categoryId && form.categoryId !== material.categoryId;
  // 已经发过八位新编码的不再换；还是旧编码的，归类时默认一起换
  const issued = !!material && isIssuedCode(material.code, new Set(cats.map((c) => c.code)));
  const ofCategory = cat?.manageMode ?? DEFAULT_MANAGE_MODE;
  return (
    <>
      <Field
        label="小类"
        htmlFor="m-category"
        className={className}
        aside={!material && <span className="text-[12px] font-semibold text-clay">必填</span>}
        hint={material && !material.categoryId ? `原来的分类：${material.category || '没填'}` : '选项下面写着包含哪些东西'}
      >
        <CategoryPicker
          id="m-category"
          categories={cats}
          value={form.categoryId}
          disabled={!q.data}
          placeholder={q.error ? '分类表没取回来，请刷新' : '请选小类'}
          onChange={(c) => onChange({ categoryId: c.id, recode: !!material && !issued })}
          testId="material-category"
        />
      </Field>
      <Field label="管法" htmlFor="m-mode" className={className} hint={MANAGE_MODE_HINTS[form.manageMode || ofCategory]}>
        <Select id="m-mode" value={form.manageMode} onChange={(e) => onChange({ manageMode: e.target.value as ManageMode | '' })} data-testid="material-mode">
          <option value="">照小类（{MANAGE_MODE_LABELS[ofCategory]}）</option>
          {MANAGE_MODES.map((m) => (
            <option key={m} value={m}>
              单独设成：{MANAGE_MODE_LABELS[m]}
            </option>
          ))}
        </Select>
      </Field>
      {moved && issued && <p className="text-[12.5px] text-ink-3 sm:col-span-6">编码 {material.code} 不变：发过的编码，改小类也不换。</p>}
      {material && !issued && !!form.categoryId && (
        <div className="sm:col-span-6">
          <ConfirmCheck checked={form.recode} onChange={(recode) => onChange({ recode })}>
            <span data-testid="material-recode">换成小类的 8 位新编码（旧编码 {material.code} 照样搜得到，库存和单据不动）</span>
          </ConfirmCheck>
        </div>
      )}
      {!!material?.formerCodes?.length && <p className="text-[12.5px] text-ink-3 sm:col-span-6">以前的编码：{material.formerCodes.join('、')}（搜得到）</p>}
    </>
  );
}

/** 服务端说「已经有名称相近的」（SIMILAR_MATERIAL）：带回来的那几样；别的错误返回 null */
export function similarOf(e: unknown): SimilarMaterial[] | null {
  if (!(e instanceof ApiError) || e.code !== 'SIMILAR_MATERIAL') return null;
  const list = e.details?.similar;
  return Array.isArray(list) ? (list as SimilarMaterial[]) : [];
}

export function SimilarNotice({ list, action }: { list: readonly SimilarMaterial[]; action: ReactNode }) {
  return (
    <Notice tone="warning" title="已经有名称相近的，先看是不是同一样" data-testid="material-similar">
      <ul className="my-1 space-y-0.5">
        {list.map((m) => (
          <li key={m.id} className="flex flex-wrap items-baseline gap-x-2 text-ink-2">
            <b className="text-ink">{m.name}</b>
            <span>{m.specification}</span>
            <span className="num text-ink-3">{m.code}</span>
            {!m.active && <Badge>已停用</Badge>}
          </li>
        ))}
      </ul>
      <p className="mb-2">是同一样就不用再建，停用的可以重新启用。</p>
      {action}
    </Notice>
  );
}

/** 勾了几样一起改小类：还是旧编码的一起换成新编码，发过新编码的不变 */
export function BatchClassifyButton({ picked, onDone }: { picked: readonly number[]; onDone: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const cats = useMaterialCategories(open);
  const write = useCategoryWrite('material_category');
  useResetOnOpen(open, () => {
    setCategoryId(null);
    write.setError(null);
  });
  if (!picked.length) return null;
  const save = async () => {
    const cat = cats.data?.rows.find((c) => c.id === categoryId);
    if (!cat) return write.setError('请选小类');
    const r = await write.run<MaterialCategoryOpResult>({
      url: `${CATEGORY_API}/assign`,
      body: { groups: [{ categoryId: cat.id, materialIds: [...picked].sort((a, b) => a - b) }], reassign: true },
      summary: `${picked.length} 样 SKU 归到 ${cat.code} ${cat.name}`,
    });
    if (r.status === 'error') return;
    if (r.status === 'ok')
      toast({ tone: 'success', title: `${r.result.materials} 样已归到「${cat.name}」`, body: r.result.recoded ? `${r.result.recoded} 样换了新编码，旧编码照样搜得到` : undefined });
    setOpen(false);
    onDone();
  };
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)} data-testid="material-batch-category">
        批量改小类（已选 {picked.length}）
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`${picked.length} 样一起改小类`}
        description="还是旧编码的一起换成 8 位新编码，旧编码照样搜得到；已经是新编码的不变。"
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={write.busy} disabled={write.blocked} onClick={() => void save()} data-testid="material-batch-category-save">
              保存
            </Button>
          </>
        }
      >
        {/* 留出下拉展开的地方，不然小窗里只露半截 */}
        <div className="min-h-80 space-y-3">
          <Field label="归到" htmlFor="batch-category">
            <CategoryPicker id="batch-category" categories={cats.data?.rows ?? []} value={categoryId} onChange={(c) => setCategoryId(c.id)} disabled={!cats.data} testId="batch-category" />
          </Field>
          {write.blocked && <Notice tone="warning" title="上一次分类修改还没确认结果，请先在页面上方处理" />}
          {write.error && <Notice tone="error" title={write.error} />}
        </div>
      </Dialog>
    </>
  );
}

/** 不能维护整份资料的人点开一样：财务改小类与管法，库管补条码与库位（DA3） */
export function MaterialPartsDialog({ material: m, onClose }: { material: Material | null; onClose: () => void }) {
  const can = useCan();
  const toast = useToast();
  const classify = can('inventory.category');
  const shelf = can('inventory.operate');
  const write = useCategoryWrite('material_save');
  const [form, setForm] = useState<ClassifyForm>(classifyForm(null));
  const [barcode, setBarcode] = useState('');
  const [location, setLocation] = useState('');
  useResetOnOpen(!!m, () => {
    setForm(classifyForm(m));
    setBarcode(m?.barcode ?? '');
    setLocation(m?.location ?? '');
    write.setError(null);
  });
  const save = async () => {
    if (!m) return;
    const classifyChanged = classify && (form.categoryId !== (m.categoryId ?? null) || form.manageMode !== (m.manageMode ?? '') || form.recode);
    const shelfChanged = shelf && (barcode.trim() !== (m.barcode ?? '') || location.trim() !== m.location);
    // 两项权限都有的（自定义岗位）两件事各发各的：前一件没成就停在这里
    if (classifyChanged) {
      const r = await write.run({
        method: 'PUT',
        url: `/api/inventory/materials/${m.id}/classify`,
        body: { categoryId: form.categoryId, manageMode: form.manageMode || null, recode: form.recode },
        summary: `${m.code} ${m.name} 改小类、管法`,
      });
      if (r.status === 'error') return;
      if (r.status === 'uncertain') return onClose();
    }
    if (shelfChanged) {
      const r = await write.run({
        method: 'PUT',
        url: `/api/inventory/materials/${m.id}/shelf`,
        body: { barcode: barcode.trim(), location: location.trim() },
        summary: `${m.code} ${m.name} 改条码、库位`,
      });
      if (r.status === 'error') return;
      if (r.status === 'uncertain') return onClose();
    }
    if (classifyChanged || shelfChanged) toast({ tone: 'success', title: '已保存', body: m.name });
    onClose();
  };
  return (
    <Dialog
      open={!!m}
      onClose={onClose}
      width="max-w-xl"
      title={m ? `${m.code} · ${m.name}` : ''}
      description="别的资料由采购维护。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={write.busy} disabled={write.blocked} onClick={() => void save()} data-testid="material-parts-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-6" data-testid="material-parts">
        {classify && <ClassifyFields material={m} form={form} onChange={(p) => setForm((f) => ({ ...f, ...p }))} className="sm:col-span-3" />}
        {shelf && (
          <>
            <Field label="对外条形码" htmlFor="mp-barcode" className="sm:col-span-3" hint="扫码枪对准这里扫一下">
              <Input
                id="mp-barcode"
                value={barcode}
                maxLength={32}
                className="num"
                onChange={(e) => setBarcode(e.target.value.replace(/\s/g, ''))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
                data-testid="parts-barcode"
              />
            </Field>
            <Field label="库位" htmlFor="mp-location" className="sm:col-span-3" hint="总仓里哪个架位，如 J-2">
              <Input id="mp-location" value={location} maxLength={20} onChange={(e) => setLocation(e.target.value)} data-testid="parts-location" />
            </Field>
          </>
        )}
        {write.blocked && <Notice tone="warning" title="上一次 SKU 保存还没确认结果，请先在页面上方处理" className="sm:col-span-6" />}
        {write.error && <Notice tone="error" title={write.error} className="sm:col-span-6" />}
      </div>
    </Dialog>
  );
}
