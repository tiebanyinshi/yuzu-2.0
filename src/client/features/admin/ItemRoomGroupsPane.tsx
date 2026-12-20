// 后台「价目与套餐 → 按摩项目分类」（店主 2026-12-18：「每个项目能配置到对应的项目分类」「项目还可以调整项目分类，项目分类可以增加可以改名字」；
// docs/ITEM_ROOM_GROUPS.md，迁移 1022）：
//   · 上半页：项目分类的列表——新增、改名、上下排、删除空的；这里的名字与先后就是「房间 → 项目与房间」那张表的行；
//   · 下半页：在用、要技师的项目各归哪一类，一个一个选，或勾几个一起归；没归的照项目原来的分类排房。
// 只管排房：提成、券的适用分类、部门营业额、数字快捷键照旧按「消费项目」里的分类。改要「系统设置」权限（与「项目与房间」那张表一样）。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, Search } from 'lucide-react';
import {
  MAX_ITEM_ROOM_GROUP_ASSIGN,
  MAX_ITEM_ROOM_GROUP_NAME,
  MAX_ITEM_ROOM_GROUPS,
  type ItemRoomGroup,
  type ItemRoomGroupItem,
  type ItemRoomGroupOutsideItem,
  type ItemRoomGroupsAdmin,
} from '@shared/item-room-groups';
import { api, errorMessage, isRejected } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { useCan } from '../../lib/session';
import { cn, formatDate } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Card, Field, IconButton, Input, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';

export const itemRoomGroupsKey = ['admin', 'item-room-groups'] as const;
const URL = '/api/admin/item-room-groups';
/** 下拉里「不归」那一项的值 */
const NONE = 'none';
/** 筛选：全部、没归的、某一类 */
type Filter = 'all' | 'none' | `g${number}`;

/** 改完以后：「项目与房间」的行、前台排房用的项目、房态中心都跟着变 */
function useRefreshAfterSave() {
  const qc = useQueryClient();
  return (next: ItemRoomGroupsAdmin) => {
    qc.setQueryData(itemRoomGroupsKey, next);
    void qc.invalidateQueries({ queryKey: ['admin', 'room-categories'] });
    void qc.invalidateQueries({ queryKey: ['catalog'] });
    void qc.invalidateQueries({ queryKey: ['room-center'] });
    void qc.invalidateQueries({ queryKey: ['admin', 'price-catalog'] });
    void qc.invalidateQueries({ queryKey: ['price-catalog'] });
  };
}

/**
 * 没改成时说什么：服务端明确拒绝的照原因说；超时、断网、服务器出错可能已经改好了，先重新读一遍再看。
 * 这几处原样再点一次不会改两遍（改名带原名、删掉的再删无事、排序与归类照最终样子写、同名的加不进第二个）。
 */
function useFailureText() {
  const qc = useQueryClient();
  return (e: unknown) => {
    if (isRejected(e)) return errorMessage(e);
    void qc.invalidateQueries({ queryKey: itemRoomGroupsKey });
    return `结果待确认：${errorMessage(e)}。已重新读取，请看一眼现在的样子，没改上再重做`;
  };
}

/** 项目分类与项目（这一页和「项目与房间」共用：有生效的价目表时只列价目表里的项目） */
export const useItemRoomGroups = () => useQuery({ queryKey: itemRoomGroupsKey, queryFn: () => api.get<ItemRoomGroupsAdmin>(URL) });

const groupLabel = (groups: readonly ItemRoomGroup[], item: ItemRoomGroupItem) => (item.groupId === null ? null : (groups.find((g) => g.id === item.groupId)?.name ?? null));

export function ItemRoomGroupsPane() {
  const can = useCan();
  const editable = can('settings.manage');
  const q = useItemRoomGroups();
  if (q.isError) return <LoadFailed title="按摩项目分类没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} testId="item-groups-failed" />;
  if (!q.data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-4" data-testid="item-groups">
      <GroupsCard data={q.data} editable={editable} />
      <ItemsCard data={q.data} editable={editable} />
      {q.data.priceList && q.data.outside.length > 0 && <OutsideCard data={q.data} />}
    </div>
  );
}

function GroupsCard({ data, editable }: { data: ItemRoomGroupsAdmin; editable: boolean }) {
  const refresh = useRefreshAfterSave();
  const failure = useFailureText();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<ItemRoomGroup | null>(null);
  const { groups, items } = data;
  const unassigned = items.filter((i) => i.groupId === null).length;

  const run = async (tag: string, call: () => Promise<ItemRoomGroupsAdmin>) => {
    setBusy(tag);
    setError(null);
    try {
      refresh(await call());
      return true;
    } catch (e) {
      setError(failure(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const add = () => {
    const n = name.trim();
    if (!n) return setError('请填项目分类名称，例如「SPA身体」「足疗采耳」');
    void run('add', () => api.post<ItemRoomGroupsAdmin>(URL, { name: n })).then((ok) => ok && setName(''));
  };
  const move = (i: number, d: -1 | 1) => {
    const ids = groups.map((g) => g.id);
    [ids[i], ids[i + d]] = [ids[i + d]!, ids[i]!];
    void run(`move:${groups[i]!.id}`, () => api.put<ItemRoomGroupsAdmin>(`${URL}/order`, { ids }));
  };

  return (
    <Card className="p-5">
      <SectionTitle>按摩项目分类</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        这里的名字和先后就是「房间 → 项目与房间」那张表的行：每个要技师的项目归到一类，房型能做哪几类、首选哪几类在那张表里配。改名时那张表里这一行的设置跟着走。
        只管排房：提成、券的适用分类、部门营业额、数字快捷键照旧按「消费项目」里的分类。{!editable && '改要「系统设置」权限。'}
      </p>
      {editable && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field
            label={`项目分类名称（最多 ${MAX_ITEM_ROOM_GROUP_NAME} 字，最多 ${MAX_ITEM_ROOM_GROUPS} 个）`}
            htmlFor="item-group-name"
            error={editing ? null : error}
            className="min-w-[12rem] flex-1 basis-56"
          >
            <Input
              id="item-group-name"
              value={name}
              maxLength={MAX_ITEM_ROOM_GROUP_NAME}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !composing(e)) {
                  e.preventDefault();
                  add();
                }
              }}
              enterKeyHint="done"
              data-testid="item-group-name"
            />
          </Field>
          <Button
            icon={<Plus className="size-4" />}
            loading={busy === 'add'}
            disabled={groups.length >= MAX_ITEM_ROOM_GROUPS || (busy !== null && busy !== 'add')}
            onClick={add}
            data-testid="item-group-add"
          >
            加项目分类
          </Button>
        </div>
      )}
      {!editable && error && <p className="mt-2 text-[13px] text-clay">{error}</p>}
      {groups.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">
          还没有项目分类。项目都照「消费项目」里的分类排房；{editable ? '在上面加一个，再在下面把项目归进去。' : '要加请找有「系统设置」权限的人。'}
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-line/70 rounded-lg border border-line">
          {groups.map((g, i) => (
            <li key={g.id} className="flex items-center gap-2 px-3 py-2" data-testid={`item-group-${g.name}`}>
              {editable && (
                <span className="-ml-1 flex shrink-0">
                  <IconButton label={`「${g.name}」往前排`} disabled={i === 0 || busy !== null} onClick={() => move(i, -1)}>
                    <ArrowUp className="size-4" />
                  </IconButton>
                  <IconButton label={`「${g.name}」往后排`} disabled={i === groups.length - 1 || busy !== null} onClick={() => move(i, 1)}>
                    <ArrowDown className="size-4" />
                  </IconButton>
                </span>
              )}
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
                <span className="min-w-0 text-[14.5px] font-bold [overflow-wrap:anywhere]">{g.name}</span>
                <span className="text-[12.5px] whitespace-nowrap text-ink-3">{g.items ? `${g.items} 个项目` : '还没有项目'}</span>
              </span>
              {editable && (
                <Button size="sm" variant="ghost" className="shrink-0" disabled={busy !== null} onClick={() => setEditing(g)} data-testid={`item-group-edit-${g.name}`}>
                  改名或删除
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {unassigned > 0 && (
        <p className="mt-3 text-[12.5px] text-ink-3" data-testid="item-groups-unassigned">
          还有 {unassigned} 个项目没归类，照「消费项目」里的分类排房（在「项目与房间」里按那个分类单列一行）。
        </p>
      )}
      <GroupDialog target={editing} onClose={() => setEditing(null)} />
    </Card>
  );
}

function GroupDialog({ target, onClose }: { target: ItemRoomGroup | null; onClose: () => void }) {
  const refresh = useRefreshAfterSave();
  const failure = useFailureText();
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<ItemRoomGroup | null>(null);
  if (target !== opened) {
    setOpened(target);
    setName(target?.name ?? '');
    setConfirmDelete(false);
    setError(null);
  }
  if (!target) return null;
  const n = name.trim();

  const call = async (what: 'save' | 'delete') => {
    if (what === 'save' && !n) return setError('请填项目分类名称');
    setBusy(what);
    setError(null);
    try {
      refresh(what === 'save' ? await api.put<ItemRoomGroupsAdmin>(`${URL}/${target.id}`, { name: n, from: target.name }) : await api.post<ItemRoomGroupsAdmin>(`${URL}/${target.id}/delete`, {}));
      onClose();
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`项目分类「${target.name}」`}
      footer={
        <>
          {target.items === 0 &&
            (confirmDelete ? (
              <Button variant="danger" className="mr-auto" loading={busy === 'delete'} disabled={busy === 'save'} onClick={() => void call('delete')} data-testid="item-group-delete-confirm">
                确认删掉
              </Button>
            ) : (
              <Button variant="ghost" className="mr-auto text-clay" disabled={busy !== null} onClick={() => setConfirmDelete(true)} data-testid="item-group-delete">
                删掉这个项目分类
              </Button>
            ))}
          <Button variant="ghost" onClick={onClose} disabled={busy !== null}>
            取消
          </Button>
          <Button variant="primary" loading={busy === 'save'} disabled={n === target.name || busy === 'delete'} onClick={() => void call('save')} data-testid="item-group-save">
            保存名称
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field
          label="名称"
          htmlFor="item-group-edit-name"
          hint={n && n !== target.name ? '「项目与房间」里这一行的首选 / 能做跟着改名；归在这一类的项目不用重新归' : `最多 ${MAX_ITEM_ROOM_GROUP_NAME} 字`}
        >
          <Input id="item-group-edit-name" value={name} maxLength={MAX_ITEM_ROOM_GROUP_NAME} onChange={(e) => setName(e.target.value)} data-autofocus data-testid="item-group-edit-name" />
        </Field>
        {target.items > 0 && <p className="text-[12.5px] text-ink-3">这一类里还有 {target.items} 个项目，不能删；先在下面把它们归到别的项目分类。</p>}
        {confirmDelete && <p className="text-[13px] text-clay">删掉以后「项目与房间」里没有项目再照这个名字排房的，这一行的设置一起去掉。再点「确认删掉」。</p>}
        {error && (
          <p className="text-[13px] text-clay" role="alert" data-testid="item-group-dialog-error">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

const matches = (i: ItemRoomGroupItem, groupName: string | null, key: string) =>
  !key || [i.name, i.category, i.section ?? '', i.entryName ?? '', groupName ?? ''].some((t) => t.toLowerCase().replace(/\s+/g, '').includes(key));

function ItemsCard({ data, editable }: { data: ItemRoomGroupsAdmin; editable: boolean }) {
  const refresh = useRefreshAfterSave();
  const failure = useFailureText();
  const { groups, items } = data;
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const [target, setTarget] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 筛的那一类被删了：回到全部
  const activeFilter: Filter = filter.startsWith('g') && !groups.some((g) => `g${g.id}` === filter) ? 'all' : filter;
  const key = search.toLowerCase().replace(/\s+/g, '');
  const shown = useMemo(
    () => items.filter((i) => (activeFilter === 'all' || (activeFilter === 'none' ? i.groupId === null : `g${i.groupId}` === activeFilter)) && matches(i, groupLabel(groups, i), key)),
    [items, groups, activeFilter, key],
  );
  const pickedShown = picked.filter((id) => items.some((i) => i.id === id));
  const allShownPicked = shown.length > 0 && shown.every((i) => pickedShown.includes(i.id));

  const assign = async (tag: string, itemIds: number[], value: string) => {
    setBusy(tag);
    setError(null);
    try {
      refresh(await api.put<ItemRoomGroupsAdmin>(`${URL}/items`, { itemIds, groupId: value === NONE ? null : Number(value) }));
      if (tag === 'bulk') setPicked([]);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(null);
    }
  };
  const toggle = (id: number, on: boolean) => setPicked((p) => (on ? [...new Set([...p, id])] : p.filter((x) => x !== id)));
  const toggleShown = (on: boolean) => setPicked((p) => (on ? [...new Set([...p, ...shown.map((i) => i.id)])] : p.filter((id) => !shown.some((i) => i.id === id))));
  const bulk = () => {
    if (!target) return setError('先选要归到哪个项目分类');
    if (pickedShown.length > MAX_ITEM_ROOM_GROUP_ASSIGN) return setError(`一次最多改 ${MAX_ITEM_ROOM_GROUP_ASSIGN} 个项目，请分几次`);
    void assign('bulk', pickedShown, target);
  };

  return (
    <Card className="p-5">
      <SectionTitle
        className="flex-wrap"
        aside={
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
            <div className="relative min-w-0 flex-1 basis-48 sm:max-w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜项目、分类、板块" aria-label="搜项目" className="h-9 pl-8" data-testid="item-groups-search" />
            </div>
            <Select fullWidth={false} value={activeFilter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="按项目分类筛" className="h-9" data-testid="item-groups-filter">
              <option value="all">全部项目（{items.length}）</option>
              <option value="none">没归类的（{items.filter((i) => i.groupId === null).length}）</option>
              {groups.map((g) => (
                <option key={g.id} value={`g${g.id}`}>
                  {g.name}（{g.items}）
                </option>
              ))}
            </Select>
          </div>
        }
      >
        项目归哪一类
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        {data.priceList ? `只列全品类价目表「${data.priceList.title}」里（按摩及助浴价格）在用、要技师的项目。` : '全品类价目表还没有生效，先列出全部在用、要技师的项目。'}
        选了马上生效，只管以后新安排的，已经在做的不动；「不归类」的照「消费项目」里的分类排房。项目还配了单独的房型、房间的，照项目自己配的（在「项目与房间」里点开那一类看）。
      </p>
      {error && <Notice tone="error" className="mt-3" title={error} data-testid="item-groups-error" />}
      {editable && pickedShown.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-paper-2 px-3 py-2" data-testid="item-groups-bulk">
          <span className="text-[13px] font-semibold whitespace-nowrap">已勾 {pickedShown.length} 个</span>
          <Select fullWidth={false} value={target} onChange={(e) => setTarget(e.target.value)} aria-label="归到哪个项目分类" className="h-9 min-w-40" data-testid="item-groups-bulk-target">
            <option value="">归到…</option>
            {groups.map((g) => (
              <option key={g.id} value={String(g.id)}>
                {g.name}
              </option>
            ))}
            <option value={NONE}>不归类（照原来的分类）</option>
          </Select>
          <Button size="sm" loading={busy === 'bulk'} disabled={busy !== null && busy !== 'bulk'} onClick={bulk} data-testid="item-groups-bulk-apply">
            归过去
          </Button>
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setPicked([])}>
            取消勾选
          </Button>
        </div>
      )}
      {items.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">
          {data.priceList ? '价目表里还没有在用、要技师的项目：先在「全品类价目表」的「按摩及助浴价格」里加好，再切换生效。' : '还没有在用、要技师的项目：先在「全品类价目表」里建好项目。'}
        </p>
      ) : shown.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">
          没有对得上的项目。
          <Button
            size="sm"
            variant="ghost"
            className="ml-2"
            onClick={() => {
              setSearch('');
              setFilter('all');
            }}
          >
            清除筛选
          </Button>
        </div>
      ) : (
        <div className="mt-4 rounded-lg border border-line">
          {editable && (
            <div className="flex items-center gap-3 border-b border-line bg-paper-2 px-3 py-2">
              <label className="flex items-center gap-2 text-[12.5px] font-semibold text-ink-2">
                <input type="checkbox" checked={allShownPicked} onChange={(e) => toggleShown(e.target.checked)} data-testid="item-groups-pick-all" />
                勾选列出的 {shown.length} 个
              </label>
            </div>
          )}
          <ul className="divide-y divide-line/70" aria-label="项目归哪一类">
            {shown.map((i) => {
              const current = groupLabel(groups, i);
              return (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2" data-testid={`item-groups-row-${i.name}`}>
                  {editable && <input type="checkbox" className="shrink-0" checked={pickedShown.includes(i.id)} onChange={(e) => toggle(i.id, e.target.checked)} aria-label={`勾选「${i.name}」`} />}
                  <span className="flex min-w-0 flex-1 basis-56 flex-col">
                    <span className="text-[14px] font-semibold [overflow-wrap:anywhere]">{i.name}</span>
                    <span className="text-[12px] text-ink-3">
                      原来的分类：{i.category || '没分类'}
                      {i.section && i.section !== i.category ? ` · 价目表板块：${i.section}` : ''}
                      {i.entryName && i.entryName !== i.name ? ` · 价目表名称：${i.entryName}` : ''}
                    </span>
                  </span>
                  <span className="ml-auto flex shrink-0 items-center gap-2">
                    {current === null && <Badge tone="neutral">没归类</Badge>}
                    {editable ? (
                      <Select
                        fullWidth={false}
                        value={i.groupId === null ? NONE : String(i.groupId)}
                        disabled={busy !== null}
                        onChange={(e) => void assign(`item:${i.id}`, [i.id], e.target.value)}
                        aria-label={`「${i.name}」归哪个项目分类`}
                        className={cn('h-9 min-w-40', busy === `item:${i.id}` && 'opacity-60')}
                        data-testid={`item-groups-select-${i.name}`}
                      >
                        {groups.map((g) => (
                          <option key={g.id} value={String(g.id)}>
                            {g.name}
                          </option>
                        ))}
                        <option value={NONE}>不归类（照「{i.category || '没分类'}」）</option>
                      </Select>
                    ) : (
                      <span className="text-[13px] font-semibold">{current ?? `照「${i.category || '没分类'}」`}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Card>
  );
}

/**
 * 不在价目表里的技师项目（店主 2026-12-18「只列价目表的，其余停用」，XF7）：列出来，确认后一起停用（不删）。
 * 「开单即占用」规则当房费、开台费用着的不停。停用要「管理消费项目」权限，与「消费项目」里停用一样
 */
function OutsideCard({ data }: { data: ItemRoomGroupsAdmin }) {
  const can = useCan();
  const stoppable = can('catalog.manage');
  const refresh = useRefreshAfterSave();
  const failure = useFailureText();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { outside, groups } = data;
  const toStop = outside.filter((i) => !i.kept).slice(0, MAX_ITEM_ROOM_GROUP_ASSIGN);
  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      refresh(await api.post<ItemRoomGroupsAdmin>(`${URL}/stop-outside`, { itemIds: toStop.map((i) => i.id) }));
      setConfirm(false);
    } catch (e) {
      setConfirm(false);
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  };
  const groupOf = (i: ItemRoomGroupOutsideItem) => (i.groupId === null ? null : (groups.find((g) => g.id === i.groupId)?.name ?? null));

  return (
    <Card className="p-5" data-testid="item-groups-outside">
      <SectionTitle>不在价目表里的技师项目（{outside.length} 个）</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        全品类价目表「{data.priceList?.title}」的「按摩及助浴价格」里没有这些项目，多半是「技师项目正式表」另外建的，或门店原有、没对接价目表的。上面和「项目与房间」都不列它们，但前台现在还能开。
        停用以后前台不能再开；已开的单、历史、券和次卡照旧。要接着卖的，先在「全品类价目表」里加上或对接，再切换生效。
      </p>
      {error && <Notice tone="error" className="mt-3" title={error} data-testid="item-groups-outside-error" />}
      <ul className="mt-3 divide-y divide-line/70 rounded-lg border border-line" aria-label="不在价目表里的技师项目">
        {outside.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-testid={`item-groups-outside-${i.name}`}>
            <span className="flex min-w-0 flex-1 basis-56 flex-col">
              <span className="text-[14px] font-semibold [overflow-wrap:anywhere]">{i.name}</span>
              <span className="text-[12px] text-ink-3">
                原来的分类：{i.category || '没分类'}
                {groupOf(i) ? ` · 归在「${groupOf(i)}」` : ''} · {i.lastSoldAt ? `最近开单 ${formatDate(i.lastSoldAt)}` : '没开过单'}
              </span>
            </span>
            {i.kept && <Badge tone="neutral">当房费、开台费用着，不停用</Badge>}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {stoppable ? (
          toStop.length > 0 && (
            <Button variant="danger" onClick={() => setConfirm(true)} disabled={busy} data-testid="item-groups-outside-stop">
              停用这 {toStop.length} 个
            </Button>
          )
        ) : (
          <span className="text-[12.5px] text-ink-3">停用要「管理消费项目」权限。</span>
        )}
        {outside.length - outside.filter((i) => i.kept).length > MAX_ITEM_ROOM_GROUP_ASSIGN && (
          <span className="text-[12.5px] text-ink-3">一次最多停用 {MAX_ITEM_ROOM_GROUP_ASSIGN} 个，停完再点一次。</span>
        )}
      </div>
      {confirm && (
        <Dialog
          open
          onClose={busy ? () => {} : () => setConfirm(false)}
          title={`停用 ${toStop.length} 个不在价目表里的项目？`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>
                取消
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void stop()} data-testid="item-groups-outside-confirm">
                确认停用
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <p className="text-[13px]">停用以后前台、房态、钟房都不能再开这些项目；已开的单、历史、券和次卡照旧，不删。以后要卖可以在「消费项目」里重新启用。</p>
            <ul className="max-h-60 overflow-y-auto rounded-lg border border-line px-3 py-2 text-[13px]">
              {toStop.map((i) => (
                <li key={i.id} className="py-0.5 [overflow-wrap:anywhere]">
                  {i.name}（{i.category || '没分类'}）
                </li>
              ))}
            </ul>
          </div>
        </Dialog>
      )}
    </Card>
  );
}
