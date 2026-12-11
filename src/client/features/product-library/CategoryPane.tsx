// 类目：十个一级各一块，下面列二级、三级。能加下一级（自动排号）、改名、改说明、调顺序、停用；编码建了不改、不能删。

import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { CATEGORY_MAX_LEVEL, CATEGORY_NAME_MAX, CATEGORY_NOTE_MAX, SKU_PREFIX_RE, SKU_RESERVED_PREFIXES, type LibraryCategory, type ProductLibrary } from '@shared/product-library';
import { api, ApiError } from '../../lib/api';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Card, Field, IconButton, Input, Notice, Segmented, Skeleton } from '../../components/ui';
import { countByCategory, LIBRARY_API, maybeApplied, useLibraryRefresh, writeErrorText } from './lib';

type Editing = { mode: 'create'; parent: LibraryCategory | null } | { mode: 'edit'; category: LibraryCategory };

export function CategoryPane({ library }: { library: ProductLibrary | undefined }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const refresh = useLibraryRefresh();
  if (!library) return <Skeleton className="h-72" />;
  const { categories, products } = library;
  const counts = countByCategory(categories, products);
  const childrenOf = (id: number) => categories.filter((c) => c.parentId === id);
  const row = (c: LibraryCategory) => (
    <li key={c.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 py-2', c.level === 3 && 'pl-6')} data-testid={`category-row-${c.code}`}>
      <span className="num w-[76px] shrink-0 text-[12.5px] text-ink-3">{c.code}</span>
      <span className={cn('min-w-0 flex-1 text-[13px] [overflow-wrap:anywhere]', c.active ? 'font-semibold text-ink' : 'text-ink-3 line-through')}>
        {c.name}
        {c.note && <span className="ml-2 text-[12px] font-normal text-ink-3 no-underline">{c.note}</span>}
      </span>
      {!c.active && <Badge>停用</Badge>}
      {c.builtin && <Badge tone="lake">内置</Badge>}
      <span className="num w-14 shrink-0 text-right text-[12.5px] text-ink-3">{counts.get(c.id) ?? 0} 样</span>
      <span className="inline-flex shrink-0 items-center">
        {c.level < CATEGORY_MAX_LEVEL && c.active && (
          <IconButton label={`在「${c.name}」下面加类目`} onClick={() => setEditing({ mode: 'create', parent: c })} data-testid={`category-add-${c.code}`}>
            <Plus className="size-4" />
          </IconButton>
        )}
        <IconButton label={`改「${c.name}」`} onClick={() => setEditing({ mode: 'edit', category: c })} data-testid={`category-edit-${c.code}`}>
          <Pencil className="size-4" />
        </IconButton>
      </span>
    </li>
  );
  return (
    <div className="space-y-4" data-testid="category-pane">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-ink-3">一级类目的两位字母就是 SKU 编码的前缀。下一级自动排号；类目能改名、能停用，编码建了不改、不能删。</p>
        <Button icon={<Plus className="size-4" />} onClick={() => setEditing({ mode: 'create', parent: null })} data-testid="category-add-root">
          加一级类目
        </Button>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        {categories
          .filter((c) => c.level === 1)
          .map((root) => (
            <Card key={root.id} className="p-4" data-testid={`category-card-${root.code}`}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="num rounded-md bg-pine-soft px-2 py-0.5 text-[14px] font-bold text-pine">{root.code}</span>
                <h3 className={cn('min-w-0 flex-1 text-[15px] font-bold', root.active ? 'text-ink' : 'text-ink-3 line-through')}>{root.name}</h3>
                <span className="num text-[12.5px] text-ink-3">{counts.get(root.id) ?? 0} 样</span>
                <span className="inline-flex items-center">
                  {root.active && (
                    <IconButton label={`在「${root.name}」下面加类目`} onClick={() => setEditing({ mode: 'create', parent: root })} data-testid={`category-add-${root.code}`}>
                      <Plus className="size-4" />
                    </IconButton>
                  )}
                  <IconButton label={`改「${root.name}」`} onClick={() => setEditing({ mode: 'edit', category: root })} data-testid={`category-edit-${root.code}`}>
                    <Pencil className="size-4" />
                  </IconButton>
                </span>
              </div>
              {root.note && <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">{root.note}</p>}
              <ul className="mt-2 divide-y divide-line border-t border-line">{childrenOf(root.id).flatMap((c) => [row(c), ...childrenOf(c.id).map(row)])}</ul>
            </Card>
          ))}
      </div>
      {editing && (
        <CategoryDialog
          editing={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

function CategoryDialog({ editing, onClose, onDone }: { editing: Editing; onClose: () => void; onDone: () => void }) {
  const refresh = useLibraryRefresh();
  const had = editing.mode === 'edit' ? editing.category : null;
  const parent = editing.mode === 'create' ? editing.parent : null;
  const newRoot = editing.mode === 'create' && parent === null;
  const [name, setName] = useState(had?.name ?? '');
  const [note, setNote] = useState(had?.note ?? '');
  const [prefix, setPrefix] = useState('');
  const [sortOrder, setSortOrder] = useState(String(had?.sortOrder ?? 0));
  const [active, setActive] = useState(had?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: 'name' | 'prefix' | 'sortOrder'; message: string } | null>(null);
  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return setError({ field: 'name', message: '请填类目名称' });
    const code = prefix.trim().toUpperCase();
    if (newRoot && !SKU_PREFIX_RE.test(code)) return setError({ field: 'prefix', message: '前缀要两位英文字母' });
    if (newRoot && SKU_RESERVED_PREFIXES.includes(code)) return setError({ field: 'prefix', message: `「${code}」是系统里单号用的字母，容易看混，请换两个字母` });
    if (had && !/^\d{1,4}$/.test(sortOrder.trim())) return setError({ field: 'sortOrder', message: '顺序填 0–9999 的整数' });
    setBusy(true);
    setError(null);
    try {
      if (had) await api.put(`${LIBRARY_API}/categories/${had.id}`, { name: trimmed, note: note.trim(), sortOrder: Number(sortOrder), active, version: had.version });
      else await api.post(`${LIBRARY_API}/categories`, { parentId: parent?.id ?? null, ...(newRoot ? { prefix: code } : {}), name: trimmed, note: note.trim() });
      onDone();
    } catch (e) {
      setError({ message: writeErrorText(e) });
      // 没收到结果、或类目在别处改过：重新读一遍，后面的类目表是最新的
      if (maybeApplied(e) || (e instanceof ApiError && e.code === 'VERSION_CONFLICT')) void refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={had ? `改类目 ${had.code}` : newRoot ? '加一级类目' : `在「${parent!.name}」下面加类目`}
      description={had ? '编码不改。改名不影响已经归在里面的商品。' : newRoot ? '一级类目的两位字母是这一类商品 SKU 编码的前缀，定了不能改。' : '编码自动排号。'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={submit} loading={busy} data-testid="category-save">
            {had ? '保存' : '加上'}
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="category-dialog">
        {newRoot && (
          <Field label="前缀（两位字母）" htmlFor="category-prefix" error={error?.field === 'prefix' ? error.message : null} hint="例：WZ。会自动转成大写">
            <Input
              id="category-prefix"
              value={prefix}
              maxLength={2}
              autoCapitalize="characters"
              invalid={error?.field === 'prefix'}
              onChange={(e) => setPrefix(e.target.value)}
              data-testid="category-prefix"
            />
          </Field>
        )}
        <Field label="名称" htmlFor="category-name" error={error?.field === 'name' ? error.message : null}>
          <Input id="category-name" value={name} maxLength={CATEGORY_NAME_MAX} invalid={error?.field === 'name'} onChange={(e) => setName(e.target.value)} data-testid="category-name" />
        </Field>
        <Field label="说明（选填）" htmlFor="category-note" hint="这一类放什么，给建档的同事看">
          <Input id="category-note" value={note} maxLength={CATEGORY_NOTE_MAX} onChange={(e) => setNote(e.target.value)} data-testid="category-note" />
        </Field>
        {had && (
          <>
            <Field label="顺序" htmlFor="category-sort" error={error?.field === 'sortOrder' ? error.message : null} hint="同一级里从小到大排">
              <Input id="category-sort" inputMode="numeric" value={sortOrder} invalid={error?.field === 'sortOrder'} onChange={(e) => setSortOrder(e.target.value)} data-testid="category-sort" />
            </Field>
            <Field label="状态" hint={had.builtin ? '内置的类目不能停用' : '停用以后不能再往里放商品；里面还有商品、还有在用的下一级时停不了'}>
              <Segmented
                value={active ? 'on' : 'off'}
                onChange={(v) => setActive(v === 'on')}
                ariaLabel="状态"
                options={[
                  { value: 'on', label: '在用' },
                  { value: 'off', label: '停用', disabled: had.builtin },
                ]}
              />
            </Field>
          </>
        )}
        {error && !error.field && <Notice tone="error">{error.message}</Notice>}
      </div>
    </Dialog>
  );
}
