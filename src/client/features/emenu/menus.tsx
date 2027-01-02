// Design → 电子菜单 → 菜单（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 6 节，MU1、MU2、MU5、MU25、MU26）：
//   · 每份菜单一张卡：中英文名、用在哪几个出餐位置、哪几个出餐时间，「平板现在用」标出来；
//   · 新建 / 修改（勾位置与时间）、复制一份、一键导入（只在空菜单上）、待上平板「全部补进」、要处理（换到图文页、去补英文、去写短名、停用旧的「板块·分类」）。
// 菜能不能卖只读 SKU 表（出餐位置、出餐时间），菜名、分类、价格在餐饮 → 菜品管理里改；英文与照片在「菜品图文」里补。
// 写入都带这份菜单打开时的版本：别人先改过会被拒绝（EMENU_CHANGED），重新载入再点；一键导入、补进、换版再点一次不会多排。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ListPlus, Pencil, Plus, Wand2 } from 'lucide-react';
import { MEAL_PERIOD_KEYS, MEAL_PERIOD_LABELS, type MealPeriodKey } from '@shared/dining-meals';
import { DISH_SHEET_ROOMS } from '@shared/dish-sheet';
import type { EmenuAdmin } from '@shared/emenu';
import {
  describeMenu,
  EMENU_MENU_MAX_NAME,
  EMENU_MENU_MAX_NAME_EN,
  MENU_TODO_LABELS,
  sortMealPeriods,
  type EmenuMenuAdmin,
  type EmenuMenuZone,
  type MenuTodoKind,
  type MenuWork,
} from '@shared/emenu-menus';
import { api, errorMessage } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { cn } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { invalidateDomain } from '../../lib/queryDomains';
import { DishManageLink } from '../../components/DishManageLink';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog, DialogActions } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Options, Select, Skeleton } from '../../components/ui';

export interface MenusData {
  menus: EmenuMenuAdmin[];
  zones: EmenuMenuZone[];
  tabletMenuId: number | null;
}

export const menusKey = ['admin', 'emenu', 'menus'] as const;
export const useEmenuMenus = () => useQuery({ queryKey: menusKey, queryFn: () => api.get<MenusData>('/api/admin/emenu/menus') });
const workKey = (id: number) => [...menusKey, 'work', id] as const;
const useMenuWork = (id: number | null) => useQuery({ queryKey: workKey(id ?? 0), queryFn: () => api.get<MenuWork>(`/api/admin/emenu/menus/${id}/work`), enabled: id !== null });

/** 写完以后：菜单、分类与版面、这份菜单的待上平板都再取一次 */
function useRefreshMenus() {
  const qc = useQueryClient();
  return () => invalidateDomain(qc, 'emenu');
}

/** 「分类与版面」顶上选哪一份菜单：默认平板现在用的那一份 */
export function MenuPicker({ data, value, onChange, disabled = false }: { data: MenusData; value: number | null; onChange: (id: number) => void; disabled?: boolean }) {
  if (data.menus.length === 0) return null;
  return (
    <label className="block">
      <span className="mb-1 block px-1 text-[12.5px] font-semibold text-ink-3">排哪一份菜单</span>
      <Select
        className="h-11 font-semibold"
        value={value ?? ''}
        disabled={disabled}
        title={disabled ? '先保存或放弃现在这个分类的改动，再换菜单' : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
        data-testid="emenu-admin-menu-picker"
      >
        {value === null && <option value="">没有启用的菜单：新建的分类放进「现在的菜单」</option>}
        <Options of={data.menus} label={(m) => `${m.name}${m.id === data.tabletMenuId ? '（平板现在用）' : ''}${m.active ? '' : '（停用）'}`} />
      </Select>
    </label>
  );
}

export function MenusTab({ admin, onOpenPages, onOpenDishes }: { admin: EmenuAdmin; onOpenPages: (menuId: number) => void; onOpenDishes: () => void }) {
  const q = useEmenuMenus();
  const [editing, setEditing] = useState<EmenuMenuAdmin | 'new' | null>(null);
  const [copying, setCopying] = useState<EmenuMenuAdmin | null>(null);
  if (q.isPending) return <Skeleton className="h-64" />;
  if (q.isError && !q.data)
    return (
      <LoadFailed title="菜单没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching}>
        {errorMessage(q.error)}
      </LoadFailed>
    );
  const data = q.data;
  return (
    <div className="space-y-4" data-testid="emenu-menus-tab">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-ink-3">
          一份菜单 = 用在哪几个出餐位置、哪几个出餐时间。新建好点「一键导入」，把那里、那时能卖、英文齐了的菜照 SKU 表的分类排进来；以后的新菜在「待上平板」里补进。
          平板上选了区域，就用管那个位置、这一段的那一份；有两份以上时服务员点一份，顶栏随时能换。
        </p>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-testid="emenu-menu-new">
          新建菜单
        </Button>
      </div>
      {data.menus.length === 0 && <Card className="p-8 text-center text-[14px] text-ink-3">还没有菜单。点「新建菜单」，勾好位置与时间，再一键导入。</Card>}
      {data.menus.map((m) => (
        <MenuCard
          key={m.id}
          menu={m}
          data={data}
          categories={admin.categories.filter((c) => c.menuId === m.id && c.active).length}
          onEdit={() => setEditing(m)}
          onCopy={() => setCopying(m)}
          onOpenPages={() => onOpenPages(m.id)}
          onOpenDishes={onOpenDishes}
        />
      ))}
      <MenuDialog target={editing} data={data} onClose={() => setEditing(null)} />
      <CopyDialog source={copying} onClose={() => setCopying(null)} />
    </div>
  );
}

function MenuCard({
  menu,
  data,
  categories,
  onEdit,
  onCopy,
  onOpenPages,
  onOpenDishes,
}: {
  menu: EmenuMenuAdmin;
  data: MenusData;
  categories: number;
  onEdit: () => void;
  onCopy: () => void;
  onOpenPages: () => void;
  onOpenDishes: () => void;
}) {
  const toast = useToast();
  const refresh = useRefreshMenus();
  const work = useMenuWork(menu.active ? menu.id : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (what: 'import' | 'fill' | 'swap', extra: Record<string, unknown> = {}) => {
    setBusy(what + (extra.itemId ?? ''));
    setError(null);
    try {
      const r = await api.post<{ dishes?: number; categories?: number; pages?: number; blocked?: number; moved?: number }>(`/api/admin/emenu/menus/${menu.id}/${what}`, {
        version: menu.version,
        ...extra,
      });
      if (what === 'swap') toast({ tone: 'success', title: '换到图文页了', body: '平板上 15 秒内跟上。' });
      else
        toast(
          r.dishes
            ? {
                tone: 'success',
                title: what === 'import' ? `导进 ${r.dishes} 道菜` : `补进 ${r.dishes} 道菜`,
                body: `${r.categories ? `新建 ${r.categories} 个分类、` : ''}${r.pages} 页；有图的在三菜页、没图的在文字页。${r.blocked ? `${r.blocked} 道英文不齐没进来。` : ''}`,
              }
            : { tone: 'info', title: r.blocked ? `${r.blocked} 道英文不齐，没补进` : '没有要补进的菜' },
        );
      await refresh();
    } catch (e) {
      // 一键导入、补进、换版再点一次不会多排：没收到结果的重新载入看看，再点一次就行
      setError(errorMessage(e));
      await refresh();
    } finally {
      setBusy(null);
    }
  };
  const w = work.data;
  const ready = w ? w.pending.filter((p) => p.englishGaps.length === 0) : [];
  const groups = w ? groupTodos(w) : [];
  return (
    <Card className="space-y-3 p-4" data-testid={`emenu-menu-${menu.name}`}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-[16px] font-bold">
            {menu.name}
            {menu.nameEn && <span className="text-[13px] font-semibold text-ink-3">{menu.nameEn}</span>}
            {menu.id === data.tabletMenuId && <Badge tone="moss">平板现在用</Badge>}
            {!menu.active && <Badge tone="clay">停用</Badge>}
          </p>
          <p className="text-[13px] text-ink-2" data-testid={`emenu-menu-where-${menu.name}`}>
            {describeMenu(menu, data.zones)} · {categories} 个分类
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={onEdit} data-testid={`emenu-menu-edit-${menu.name}`}>
            改
          </Button>
          <Button size="sm" variant="ghost" icon={<Copy className="size-4" />} onClick={onCopy} data-testid={`emenu-menu-copy-${menu.name}`}>
            复制一份
          </Button>
          <Button size="sm" variant="ghost" onClick={onOpenPages} data-testid={`emenu-menu-pages-${menu.name}`}>
            排版面
          </Button>
        </div>
      </div>
      {error && (
        <Notice tone="error" title="没办成">
          {error}
        </Notice>
      )}
      {menu.active && work.isError && !w && (
        <LoadFailed title="这份菜单要做的事没取回来" onRetry={() => void work.refetch()} retrying={work.isFetching}>
          {errorMessage(work.error)}
        </LoadFailed>
      )}
      {w && categories === 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-paper-2 px-3 py-2.5">
          <p className="min-w-0 flex-1 text-[13px]">
            这份菜单还是空的：能导进 <b className="num">{w.importable}</b> 道{w.blocked ? `，另有 ${w.blocked} 道英文不齐导不进（先去「菜品图文」补）` : ''}。
          </p>
          <Button
            variant="primary"
            icon={<Wand2 className="size-4" />}
            disabled={w.importable === 0 || busy !== null}
            loading={busy === 'import'}
            onClick={() => void run('import')}
            data-testid={`emenu-menu-import-${menu.name}`}
          >
            一键导入
          </Button>
        </div>
      )}
      {w && categories > 0 && w.pending.length > 0 && (
        <div className="space-y-2 rounded-md bg-paper-2 px-3 py-2.5" data-testid={`emenu-menu-pending-${menu.name}`}>
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-[13px] font-semibold">待上平板（{w.pending.length}）：SKU 表里新加的、这份菜单能卖的菜。不点不上平板。</p>
            <Button
              variant="primary"
              icon={<ListPlus className="size-4" />}
              disabled={ready.length === 0 || busy !== null}
              loading={busy === 'fill'}
              onClick={() => void run('fill')}
              data-testid={`emenu-menu-fill-${menu.name}`}
            >
              全部补进（{ready.length}）
            </Button>
          </div>
          <ul className="flex flex-wrap gap-1.5 text-[12.5px]">
            {w.pending.map((p) => (
              <li key={p.itemId} className={cn('rounded-full border px-2.5 py-1', p.englishGaps.length ? 'border-dashed border-line-strong text-ink-4' : 'border-line bg-card text-ink-2')}>
                {p.name}
                <span className="text-ink-3"> · {p.group}</span>
                {p.englishGaps.length > 0 && (
                  <button type="button" className="tap relative ml-1 font-semibold text-clay underline" onClick={onOpenDishes}>
                    缺英文：去补
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {groups.length > 0 && (
        <details className="rounded-md border border-line px-3 py-2" data-testid={`emenu-menu-todo-${menu.name}`}>
          <summary className="tap relative cursor-pointer text-[13px] font-semibold">要处理（{groups.reduce((n, g) => n + g.items.length, 0)}）</summary>
          <div className="mt-2 space-y-2">
            {groups.map((g) => (
              <div key={g.kind}>
                <p className="text-[12.5px] font-bold text-ink-2">{MENU_TODO_LABELS[g.kind]}</p>
                <ul className="space-y-1">
                  {g.items.map((t, i) => (
                    <li key={`${t.itemId ?? t.categoryId}-${i}`} className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span className="font-semibold">{t.name}</span>
                      <span className="text-ink-3">{t.detail}</span>
                      {t.itemId !== null && <DishManageLink from="菜单" dish={t.itemId} />}
                      {t.kind === 'swap' && t.itemId !== null && (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busy === `swap${t.itemId}`}
                          disabled={busy !== null}
                          onClick={() => void run('swap', { itemId: t.itemId })}
                          data-testid={`emenu-menu-swap-${t.name}`}
                        >
                          换到图文页
                        </Button>
                      )}
                      {(t.kind === 'english' || t.kind === 'long') && (
                        <Button size="sm" variant="ghost" onClick={onOpenDishes}>
                          去菜品图文
                        </Button>
                      )}
                      {t.kind === 'legacy' && (
                        <Button size="sm" variant="ghost" onClick={onOpenPages}>
                          去分类与版面停用
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}
    </Card>
  );
}

const TODO_ORDER: MenuTodoKind[] = ['english', 'swap', 'long', 'unsellable', 'legacy'];
function groupTodos(w: MenuWork) {
  return TODO_ORDER.map((kind) => ({ kind, items: w.todos.filter((t) => t.kind === kind) })).filter((g) => g.items.length > 0);
}

/** 新建 / 修改：中英文名、出餐位置（分区 +「其他包房」，或全部）、出餐时间（早中晚宵夜） */
function MenuDialog({ target, data, onClose }: { target: EmenuMenuAdmin | 'new' | null; data: MenusData; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefreshMenus();
  const existing = target && target !== 'new' ? target : null;
  const [name, setName] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [allZones, setAllZones] = useState(false);
  const [zoneIds, setZoneIds] = useState<number[]>([]);
  const [rooms, setRooms] = useState(false);
  const [periods, setPeriods] = useState<MealPeriodKey[]>([]);
  const [sortOrder, setSortOrder] = useState('0');
  const [active, setActive] = useState(true);
  const { busy, error, setError, submit } = useSubmit();
  useResetOnOpen(
    target !== null,
    () => {
      setName(existing?.name ?? '');
      setNameEn(existing?.nameEn ?? '');
      setAllZones(existing?.allZones ?? false);
      setZoneIds(existing?.zoneIds ?? []);
      setRooms(existing?.rooms ?? false);
      setPeriods(existing?.periods ?? []);
      setSortOrder(String(existing?.sortOrder ?? data.menus.reduce((m, x) => Math.max(m, x.sortOrder), 0) + 10));
      setActive(existing?.active ?? true);
      setError(null);
    },
    [existing?.id, existing?.version],
  );
  const save = async () => {
    const order = Number(sortOrder);
    if (!Number.isInteger(order)) return setError('排序请填整数（小的排在前面）');
    if (periods.length === 0) return setError('至少勾一个出餐时间');
    if (!allZones && zoneIds.length === 0 && !rooms) return setError('至少勾一个出餐位置');
    await submit(async () => {
      const body = { name, nameEn, allZones, zoneIds: allZones ? [] : zoneIds, rooms: allZones ? true : rooms, periods, sortOrder: order, active };
      if (existing) await api.put(`/api/admin/emenu/menus/${existing.id}`, { ...body, version: existing.version });
      else await api.post('/api/admin/emenu/menus', body);
      toast({ tone: 'success', title: existing ? '菜单已保存' : `已新建菜单「${name.trim()}」`, body: existing ? undefined : '点「一键导入」把能卖的菜排进来。' });
      await refresh();
      onClose();
    });
  };
  const chip = (on: boolean, label: string, onClick: () => void, testId: string, disabled = false) => (
    <button
      key={testId}
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'tap relative h-9 rounded-full border px-3 text-[13px] font-semibold disabled:opacity-50',
        on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2 hover:border-line-strong',
      )}
      data-testid={testId}
    >
      {label}
    </button>
  );
  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      title={existing ? `修改菜单「${existing.name}」` : '新建菜单'}
      description="勾这份菜单用在哪几个出餐位置、哪几个出餐时间。一键导入、待上平板都按这两样从 SKU 表里挑菜。"
      width="max-w-xl"
      footer={
        <DialogActions onCancel={onClose} className="min-h-11" loading={busy} onClick={() => void save()} data-testid="emenu-menu-save">
          保存
        </DialogActions>
      }
    >
      <div className="space-y-4" data-testid="emenu-menu-dialog">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="名称" htmlFor="em-name" hint="如「自助午餐」「酒水单」">
            <Input id="em-name" value={name} maxLength={EMENU_MENU_MAX_NAME} onChange={(e) => setName(e.target.value)} data-testid="emenu-menu-name" />
          </Field>
          <Field label="英文名" htmlFor="em-name-en" hint="只在后台看，平板上不显示；平板顶栏的英文在「分类」里填">
            <Input id="em-name-en" value={nameEn} maxLength={EMENU_MENU_MAX_NAME_EN} onChange={(e) => setNameEn(e.target.value)} data-testid="emenu-menu-name-en" />
          </Field>
        </div>
        <Field label="出餐位置" hint="与 SKU 表的「出餐位置」一样。勾「全部位置」以后新建的位置也算。">
          <div className="flex flex-wrap gap-1.5" data-testid="emenu-menu-zones">
            {chip(allZones, '全部位置', () => setAllZones(!allZones), 'emenu-menu-zone-all')}
            {data.zones.map((z) =>
              chip(
                allZones || zoneIds.includes(z.id),
                z.name,
                () => setZoneIds(zoneIds.includes(z.id) ? zoneIds.filter((x) => x !== z.id) : [...zoneIds, z.id]),
                `emenu-menu-zone-${z.name}`,
                allZones,
              ),
            )}
            {chip(allZones || rooms, DISH_SHEET_ROOMS, () => setRooms(!rooms), 'emenu-menu-zone-rooms', allZones)}
          </div>
          {data.zones.some((z) => z.buffet && (allZones || zoneIds.includes(z.id))) && (
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3" data-testid="emenu-menu-buffet-note">
              给酒水勾自助位置只是开放展示和点单，系统按原价另收费，不会免费。
            </p>
          )}
        </Field>
        <Field label="出餐时间" hint="餐饮设置里的四个餐段；时间在「餐饮设置 → 餐段」里改。">
          <div className="flex flex-wrap gap-1.5" data-testid="emenu-menu-periods">
            {MEAL_PERIOD_KEYS.map((k) =>
              chip(periods.includes(k), MEAL_PERIOD_LABELS[k], () => setPeriods(periods.includes(k) ? periods.filter((p) => p !== k) : sortMealPeriods([...periods, k])), `emenu-menu-period-${k}`),
            )}
          </div>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="排序" htmlFor="em-sort" hint="小的排在前面；同一个位置、同一段有两份以上时，平板照这个顺序列给服务员选">
            <Input id="em-sort" inputMode="numeric" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} data-testid="emenu-menu-sort" />
          </Field>
          {existing && (
            <Field label="状态">
              <div className="flex gap-1.5">
                {chip(active, '启用', () => setActive(true), 'emenu-menu-on')}
                {chip(!active, '停用', () => setActive(false), 'emenu-menu-off')}
              </div>
            </Field>
          )}
        </div>
        {error && (
          <Notice tone="error" title="没保存" data-testid="emenu-menu-error">
            {error}
          </Notice>
        )}
      </div>
    </Dialog>
  );
}

/** 复制一份（MU2）：分类与页原样复制，位置与时间照原来的；复制好再改 */
function CopyDialog({ source, onClose }: { source: EmenuMenuAdmin | null; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefreshMenus();
  const [name, setName] = useState('');
  const [nameEn, setNameEn] = useState('');
  const { busy, error, setError, submit } = useSubmit();
  useResetOnOpen(
    source !== null,
    () => {
      setName(source ? `${source.name}（副本）`.slice(0, EMENU_MENU_MAX_NAME) : '');
      setNameEn(source?.nameEn ?? '');
      setError(null);
    },
    [source?.id],
  );
  const save = async () => {
    if (!source) return;
    await submit(async () => {
      await api.post(`/api/admin/emenu/menus/${source.id}/copy`, { version: source.version, name, nameEn });
      toast({ tone: 'success', title: `已复制为「${name.trim()}」`, body: '再点「改」勾位置与时间。' });
      await refresh();
      onClose();
    });
  };
  return (
    <Dialog
      open={source !== null}
      onClose={onClose}
      title={source ? `复制「${source.name}」` : ''}
      description="分类、页、每一页放的菜原样复制一份；位置与时间照原来的，复制好再改。"
      footer={
        <DialogActions onCancel={onClose} className="min-h-11" loading={busy} onClick={() => void save()} data-testid="emenu-menu-copy-save">
          复制
        </DialogActions>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="新菜单的名称" htmlFor="emc-name">
          <Input id="emc-name" value={name} maxLength={EMENU_MENU_MAX_NAME} onChange={(e) => setName(e.target.value)} data-testid="emenu-menu-copy-name" />
        </Field>
        <Field label="英文名" htmlFor="emc-name-en">
          <Input id="emc-name-en" value={nameEn} maxLength={EMENU_MENU_MAX_NAME_EN} onChange={(e) => setNameEn(e.target.value)} />
        </Field>
      </div>
      {error && (
        <Notice tone="error" title="没复制" className="mt-3">
          {error}
        </Notice>
      )}
    </Dialog>
  );
}
