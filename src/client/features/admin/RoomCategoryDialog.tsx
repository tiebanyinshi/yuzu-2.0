// 后台「空间台账 → 房态房型」的新建、修改一个房型（从 RoomCategoriesCard 拆出来，店主 2026-12-10 加「大类」「板块」）：
// 名称、大类（同一个大类的房型在房态页上合成一个页签）、板块（康美养生 / 休闲娱乐，客房一律康美养生；没单独设过、房间按业态分在两边的
// 多一个「按业态分」照旧）、是哪一类房间、管哪几种业态、房间编号开头字母、排序、启用或停用。保存前页面先核对，服务端再核对一遍。

import { useState } from 'react';
import {
  categoryProblem,
  MAX_CATEGORY_GROUP,
  MAX_CATEGORY_NAME,
  MAX_CATEGORY_TYPES,
  ROOM_SOURCE_HINTS,
  ROOM_SOURCE_LABELS,
  ROOM_SOURCES,
  type RoomCategoriesAdmin,
  type RoomCategory,
  type RoomSource,
} from '@shared/room-center';
import { DEPARTMENT_NAMES, type RoomDepartment } from '@shared/room-center-rules';
import { MAX_BUSINESS_TYPE, SPACE_BATCH_PREFIX_RE } from '@shared/spaces';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice } from '../../components/ui';

type DeptChoice = RoomDepartment | 'auto';

export interface CategoryPreset {
  name?: string;
  source?: RoomSource;
  businessTypes?: string[];
  groupName?: string;
  department?: RoomDepartment;
}
const DEPT_CHOICES: DeptChoice[] = ['kangmei', 'leisure', 'auto'];

/** 大类可以点选的：别的房型写过的大类、别的房型的名字（把它当大类，例如按摩中式房的大类选「按摩房」） */
function groupChoices(admin: RoomCategoriesAdmin, self: number | null): string[] {
  const others = admin.categories.filter((c) => c.id !== self);
  return [...new Set([...others.map((c) => c.groupName).filter(Boolean), ...others.filter((c) => c.active).map((c) => c.name)])];
}

/** 新建、修改一个房型：业态从空间台账里用到的与常用的里点选，也能补一个新写的 */
export function CategoryDialog({
  admin,
  category,
  preset,
  onClose,
  onSaved,
}: {
  admin: RoomCategoriesAdmin;
  category: RoomCategory | null;
  /** 新建时先填好的（「没归到房型的业态」那里点「用它新建房型」带业态；树上板块、大类里点「新建房型」带板块、大类） */
  preset?: CategoryPreset;
  onClose: () => void;
  onSaved: (d: RoomCategoriesAdmin) => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(category?.name ?? preset?.name ?? '');
  const [source, setSource] = useState<RoomSource>(category?.source ?? preset?.source ?? 'service');
  const [types, setTypes] = useState<string[]>(category?.businessTypes ?? preset?.businessTypes ?? []);
  const [group, setGroup] = useState(category?.groupName ?? preset?.groupName ?? '');
  // 板块：设过的照设的；没设的照现在的样子（房间分在两边的给「按业态分」）；新建的没点过就按业态猜（都在休闲娱乐清单里的归休闲娱乐）
  const placed = category ? admin.placement.find((p) => p.id === category.id)?.department : undefined;
  const [dept, setDept] = useState<DeptChoice | null>(category ? (category.department ?? (placed === 'split' ? 'auto' : (placed ?? 'kangmei'))) : (preset?.department ?? null));
  const guessed: RoomDepartment = types.some((t) => admin.leisureTypes.includes(t)) ? 'leisure' : 'kangmei';
  const department = dept ?? guessed;
  const [extra, setExtra] = useState('');
  const [sortOrder, setSortOrder] = useState(String(category?.sortOrder ?? admin.categories.reduce((m, c) => Math.max(m, c.sortOrder), 0) + 10));
  const [active, setActive] = useState(category?.active ?? true);
  const [codePrefix, setCodePrefix] = useState(category?.codePrefix ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const order = /^\d{1,4}$/.test(sortOrder.trim()) ? Number(sortOrder.trim()) : null;
  // 别的在用房型已经管着的业态：点不了，写明归在哪
  const takenBy = new Map(admin.categories.filter((c) => c.active && c.id !== category?.id).flatMap((c) => c.businessTypes.map((t) => [t, c.name] as const)));
  // 台位（PS5、台球……休闲娱乐页「台位」里开台的）不是房间，不列来选（店主 2026-12-10）；已经选了的照列、能取消
  const choices = [...new Set([...admin.businessTypes.map((t) => t.type).filter((t) => !admin.tableTypes.includes(t)), ...types])];
  const toggle = (t: string) => setTypes((list) => (list.includes(t) ? list.filter((x) => x !== t) : [...list, t]));
  const typed = extra.trim();
  const taken = active ? types.find((t) => takenBy.has(t)) : undefined;
  /** 按房号直接指定给这个房型的房间（房型台账导入的细分房型）：有的可以不选业态 */
  const direct = category ? admin.spaces.filter((sp) => sp.categoryId === category.id && !category.businessTypes.includes(sp.businessType)).length : 0;
  const problem = !name.trim()
    ? '请填写房型名称'
    : order === null
      ? '排序请填 0–9999 的整数'
      : codePrefix.trim() && !SPACE_BATCH_PREFIX_RE.test(codePrefix.trim())
        ? '开头字母是 1–4 个英文字母，例如 U'
        : [...group.trim()].length > MAX_CATEGORY_GROUP
          ? `大类最多 ${MAX_CATEGORY_GROUP} 个字`
          : (categoryProblem(source, types, direct > 0) ?? (taken ? `「${taken}」已经在房型「${takenBy.get(taken)}」里` : null));
  const save = async () => {
    if (problem) return;
    setBusy(true);
    setError(null);
    const body = {
      name: name.trim(),
      source,
      businessTypes: types,
      sortOrder: order,
      active,
      codePrefix: codePrefix.trim(),
      groupName: group.trim() === name.trim() ? '' : group.trim(),
      // 客房一律在康美养生，不单独设
      department: source === 'hotel' || department === 'auto' ? null : department,
      ...(category ? { version: category.version } : {}),
    };
    try {
      onSaved(category ? await api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/${category.id}`, body) : await api.post<RoomCategoriesAdmin>('/api/admin/room-categories', body));
      toast({ tone: 'success', title: `房型「${name.trim()}」已保存` });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      width="max-w-2xl"
      title={category ? `修改房型 · ${category.name}` : '新建房型'}
      description="名称、大类、板块、是哪一类房间、管哪几种业态（一种业态只归一个在用的房型）、房间编号开头字母、排序、启用或停用。"
      footer={
        <>
          {problem && <span className="mr-auto self-center text-[13px] text-clay">{problem}</span>}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" size="lg" disabled={!!problem} loading={busy} onClick={() => void save()} data-testid="room-category-save">
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="room-category-dialog">
        <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
          <Field label="房型名称" htmlFor="rcat-name">
            <Input id="rcat-name" value={name} maxLength={MAX_CATEGORY_NAME} onChange={(e) => setName(e.target.value)} data-autofocus data-testid="room-category-name" />
          </Field>
          <Field label="排序" htmlFor="rcat-order" hint="小的在前">
            <Input id="rcat-order" inputMode="numeric" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} className="num" data-testid="room-category-order" />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="大类（可不填）" htmlFor="rcat-group" hint="同一个大类的房型在房态页上合成一个页签，页签里再按房型分：按摩中式房、按摩泰式房都填「按摩房」。空着 = 自己就是一个大类">
            <Input
              id="rcat-group"
              value={group}
              maxLength={MAX_CATEGORY_GROUP}
              onChange={(e) => setGroup(e.target.value)}
              list="rcat-groups"
              placeholder={name.trim() || '例如 按摩房'}
              data-testid="room-category-group"
            />
            <datalist id="rcat-groups">
              {groupChoices(admin, category?.id ?? null).map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Field>
          <Field label="板块" hint={source === 'hotel' ? '客房在康美养生' : '这个房型的房间在哪一页列（侧栏「康美养生」或「休闲娱乐」）；只是在哪一页看，房间与单据都不动'}>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="板块" data-testid="room-category-dept">
              {(placed === 'split' || category?.department === null ? DEPT_CHOICES : DEPT_CHOICES.filter((d) => d !== 'auto')).map((d) => (
                <button
                  key={d}
                  type="button"
                  role="radio"
                  aria-checked={source !== 'hotel' && department === d}
                  disabled={source === 'hotel'}
                  onClick={() => setDept(d)}
                  className={cn(
                    'flex h-11 items-center rounded-full border px-3.5 text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-50',
                    source !== 'hotel' && department === d ? 'border-pine bg-pine-tint text-pine' : 'border-line-strong text-ink-2 hover:border-ink-4',
                  )}
                  data-testid={`room-category-dept-${d}`}
                >
                  {d === 'auto' ? (placed === 'split' ? '按业态分（现在两个板块都有）' : '按业态分') : DEPARTMENT_NAMES[d]}
                </button>
              ))}
            </div>
          </Field>
        </div>
        <Field label="是哪一类房间">
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="是哪一类房间">
            {ROOM_SOURCES.map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={source === s}
                onClick={() => setSource(s)}
                className={cn('flex min-h-11 flex-col rounded-lg border px-3 py-2 text-left', source === s ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-line-strong')}
                data-testid={`room-category-source-${s}`}
              >
                <span className="text-[14px] font-bold text-ink">{ROOM_SOURCE_LABELS[s]}</span>
                <span className="text-[12.5px] text-ink-3">{ROOM_SOURCE_HINTS[s]}</span>
              </button>
            ))}
          </div>
        </Field>
        <Field label={`管哪几种业态（最多 ${MAX_CATEGORY_TYPES} 种；数字是空间台账里有几间）`} hint={direct > 0 ? `这个房型按房号直接管 ${direct} 间（房型台账导入），可以不选业态` : undefined}>
          <div className="flex flex-wrap gap-1.5" data-testid="room-category-types">
            {choices.map((t) => {
              const on = types.includes(t);
              const owner = takenBy.get(t);
              const n = admin.businessTypes.find((x) => x.type === t)?.spaces ?? 0;
              return (
                <button
                  key={t}
                  type="button"
                  aria-pressed={on}
                  disabled={!on && !!owner && active}
                  onClick={() => toggle(t)}
                  title={owner ? `已经在房型「${owner}」里` : undefined}
                  className={cn(
                    'flex h-11 items-center gap-1.5 rounded-full border px-3.5 text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-50',
                    on ? 'border-pine bg-pine-tint text-pine' : 'border-line-strong text-ink-2 hover:border-ink-4',
                  )}
                  data-testid={`room-category-type-${t}`}
                >
                  {t}
                  <span className="num text-[12px] text-ink-3">{n}</span>
                  {owner && !on && <span className="text-[12px] font-normal text-ink-3">（{owner}）</span>}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Input
              fullWidth={false}
              value={extra}
              maxLength={MAX_BUSINESS_TYPE}
              onChange={(e) => setExtra(e.target.value)}
              placeholder="另写一种业态"
              className="w-40"
              data-testid="room-category-extra"
            />
            <Button
              variant="secondary"
              className="h-11"
              disabled={!typed || types.includes(typed)}
              onClick={() => {
                setTypes((list) => [...list, typed]);
                setExtra('');
              }}
            >
              加上
            </Button>
          </div>
        </Field>
        <Field label="房间编号开头字母（可不填）" hint="1–4 个英文字母，批量建房间时编码 = 开头字母 + 三位序号，例如 U001；只影响以后新建的，已有房间的编码不变">
          <Input
            id="rcat-prefix"
            value={codePrefix}
            maxLength={4}
            onChange={(e) => setCodePrefix(e.target.value.toUpperCase())}
            placeholder="例如 U"
            className="num w-32"
            data-testid="room-category-prefix"
          />
        </Field>
        <label className="flex min-h-11 items-center gap-2 text-[14px] font-semibold">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="size-4 accent-pine" data-testid="room-category-active" />
          启用（停用的房型不出页签，它的房间只在「全部」里，后台列在「没归到房型」）
        </label>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}
