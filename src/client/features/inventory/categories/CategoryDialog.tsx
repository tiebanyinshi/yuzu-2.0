// 新增、修改小类：编码四位（前两位是大类），有 SKU 归在里面的编码不能改；大类名称改了，同一个大类的几个小类一起改。
import { useState } from 'react';
import { MANAGE_MODE_HINTS, MANAGE_MODE_LABELS, MANAGE_MODES, majorCodeOf, type ManageMode, type MaterialCategoryRow } from '@shared/material-categories';
import { useResetOnOpen } from '../../../lib/useResetOnOpen';
import { Dialog } from '../../../components/Overlay';
import { useToast } from '../../../components/Toast';
import { Button, Field, Input, Notice, Segmented } from '../../../components/ui';
import { CATEGORY_API, useCategoryWrite } from './useCategories';

const blank = { code: '', majorName: '', name: '', definition: '', contents: '', manageMode: 'consume' as ManageMode, active: true };
const TEXTAREA = 'w-full rounded-md border border-line-strong bg-card px-3 py-2 text-[14px] leading-relaxed outline-none focus:border-pine';

export function CategoryDialog({ editing, rows, onClose }: { editing: MaterialCategoryRow | 'new' | null; rows: readonly MaterialCategoryRow[]; onClose: () => void }) {
  const toast = useToast();
  const write = useCategoryWrite('material_category');
  const row = editing && editing !== 'new' ? editing : null;
  const [form, setForm] = useState(blank);
  useResetOnOpen(!!editing, () => {
    setForm(row ? { code: row.code, majorName: row.majorName, name: row.name, definition: row.definition, contents: row.contents, manageMode: row.manageMode, active: row.active } : blank);
    write.setError(null);
  });
  const set = (p: Partial<typeof blank>) => setForm((f) => ({ ...f, ...p }));
  // 大类已经有了的，名称照现在的填上；新增时不能在这里改大类的名字
  const siblings = form.code.length >= 2 ? rows.filter((r) => majorCodeOf(r.code) === form.code.slice(0, 2) && r.id !== row?.id) : [];
  const major = siblings[0]?.majorName;
  const sameMajor = !!row && majorCodeOf(row.code) === form.code.slice(0, 2);
  const majorLocked = !!major && !sameMajor;
  const majorName = majorLocked ? major : form.majorName;
  const save = async () => {
    const { active, ...fields } = { ...form, majorName };
    if (!/^\d{4}$/.test(form.code)) return write.setError('小类编码是 4 位数字，前两位是大类');
    if (!majorName.trim() || !form.name.trim()) return write.setError('请填写大类名称和小类名称');
    const r = await write.run({
      method: row ? 'PUT' : 'POST',
      url: row ? `${CATEGORY_API}/${row.id}` : CATEGORY_API,
      body: row ? { ...fields, active, version: row.version } : fields,
      summary: `${row ? '修改' : '新增'}小类 ${form.code} ${form.name.trim()}`,
    });
    if (r.status === 'ok') toast({ tone: 'success', title: `小类「${form.name.trim()}」已保存` });
    if (r.status !== 'error') onClose();
  };
  return (
    <Dialog
      open={!!editing}
      onClose={onClose}
      width="max-w-xl"
      title={row ? `修改小类 · ${row.code} ${row.name}` : '新增小类'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={write.busy} disabled={write.blocked} onClick={() => void save()} data-testid="category-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2" data-testid="category-dialog">
        <Field label="小类编码" htmlFor="mc-code" hint={row && row.skuTotal > 0 ? `有 ${row.skuTotal} 样 SKU 归在这里，编码不能改` : '4 位数字，前两位是大类'}>
          <Input
            id="mc-code"
            value={form.code}
            maxLength={4}
            inputMode="numeric"
            className="num"
            disabled={!!row && row.skuTotal > 0}
            onChange={(e) => set({ code: e.target.value.replace(/\D/g, '') })}
            data-testid="category-code"
          />
        </Field>
        <Field label="小类名称" htmlFor="mc-name">
          <Input id="mc-name" value={form.name} maxLength={14} onChange={(e) => set({ name: e.target.value })} data-testid="category-name" />
        </Field>
        <Field
          label="大类名称"
          htmlFor="mc-major"
          className="sm:col-span-2"
          hint={majorLocked ? '这个大类已经有了，名称照原来的' : siblings.length ? `改了以后，同一个大类的另外 ${siblings.length} 个小类一起改` : '大类和小类名称加起来最多 15 个字'}
        >
          <Input id="mc-major" value={majorName} maxLength={14} disabled={majorLocked} onChange={(e) => set({ majorName: e.target.value })} data-testid="category-major" />
        </Field>
        <Field label="管法" className="sm:col-span-2" hint={MANAGE_MODE_HINTS[form.manageMode]}>
          <Segmented
            value={form.manageMode}
            onChange={(v) => set({ manageMode: v })}
            ariaLabel="管法"
            className="w-full"
            options={MANAGE_MODES.map((m) => ({ value: m, label: MANAGE_MODE_LABELS[m] }))}
          />
        </Field>
        <Field label="具体释义（选填）" htmlFor="mc-def" className="sm:col-span-2">
          <textarea id="mc-def" className={TEXTAREA} rows={2} maxLength={300} value={form.definition} onChange={(e) => set({ definition: e.target.value })} />
        </Field>
        <Field label="包含内容（选填）" htmlFor="mc-con" className="sm:col-span-2" hint="建 SKU 选小类时直接看得到，写几样常见的东西">
          <textarea id="mc-con" className={TEXTAREA} rows={2} maxLength={500} value={form.contents} onChange={(e) => set({ contents: e.target.value })} />
        </Field>
        {row && (
          <Field label="状态" className="sm:col-span-2" hint="停用以后新 SKU 不能再选它，已经归在里面的不受影响">
            <Segmented
              value={form.active ? 'on' : 'off'}
              onChange={(v) => set({ active: v === 'on' })}
              ariaLabel="状态"
              options={[
                { value: 'on', label: '在用' },
                { value: 'off', label: '停用' },
              ]}
            />
          </Field>
        )}
        {write.blocked && <Notice tone="warning" title="上一次分类修改还没确认结果，请先在页面上方处理" className="sm:col-span-2" />}
        {write.error && <Notice tone="error" title={write.error} className="sm:col-span-2" data-testid="category-error" />}
      </div>
    </Dialog>
  );
}
