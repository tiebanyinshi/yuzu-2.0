// 后台「价目与套餐 → 按摩项目分类」（店主 2026-12-18：「每个项目能配置到对应的项目分类」「项目还可以调整项目分类，项目分类可以增加可以改名字」；
// docs/ITEM_ROOM_GROUPS.md，迁移 1022）：
//   · 上半页：项目分类的列表——新增、改名、上下排、删除空的；这里的名字与先后就是「房间 → 项目与房间」那张表的行；
//   · 下半页：在用、要技师的项目各归哪一类，一个一个选，或勾几个一起归；没归的照项目原来的分类排房。
// 只管排房：提成、券的适用分类、部门营业额、数字快捷键照旧按「消费项目」里的分类。改要「系统设置」权限（与「项目与房间」那张表一样）。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { CATEGORY_HOTKEYS } from '@shared/catalog';
import {
  inferGroupDefaults,
  ITEM_VENUE_SCOPE_HINTS,
  ITEM_VENUE_SCOPE_LABELS,
  ITEM_VENUE_SCOPES,
  MAX_ITEM_ROOM_GROUP_ASSIGN,
  MAX_ITEM_ROOM_GROUP_NAME,
  MAX_ITEM_ROOM_GROUPS,
  PRODUCT_MASSAGE_CATEGORIES,
  type ItemRoomGroup,
  type ItemRoomGroupItem,
  type ItemRoomGroupOutsideItem,
  type ItemRoomGroupsAdmin,
  type ItemVenueScope,
} from '@shared/item-room-groups';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn, formatDate } from '../../lib/utils';
import { invalidateDomain } from '../../lib/queryDomains';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Card, Field, Input, Notice, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { DialogActions, NameInput, OnOffSwitch, OrderButtons, optionList } from './formParts';
import { useSaving, useTaggedSaving } from './useSaving';
import { swapped } from './listOps';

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
    void invalidateDomain(qc, 'prices', { keep: itemRoomGroupsKey });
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
    void invalidateDomain(qc, 'prices');
    return `结果待确认：${errorMessage(e)}。已重新读取，请看一眼现在的样子，没改上再重做`;
  };
}

/** 项目分类与项目（这一页和「项目与房间」共用：有生效的价目表时只列价目表里的项目） */
export const useItemRoomGroups = () => useQuery({ queryKey: itemRoomGroupsKey, queryFn: () => api.get<ItemRoomGroupsAdmin>(URL) });

const groupLabel = (groups: readonly ItemRoomGroup[], item: ItemRoomGroupItem) => (item.groupId === null ? null : (groups.find((g) => g.id === item.groupId)?.name ?? null));

export function ItemRoomGroupsPane() {
  const can = useCan();
  const canManageGroups = can('settings.manage');
  const canAssignItems = can('catalog.manage') || canManageGroups;
  const q = useItemRoomGroups();
  if (q.isError) return <LoadFailed title="项目分类没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} testId="item-groups-failed" />;
  if (!q.data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-4" data-testid="item-groups">
      <GroupsCard data={q.data} editable={canManageGroups} />
      <ItemsCard data={q.data} editable={canAssignItems} />
      {q.data.priceList && q.data.outside.length > 0 && <OutsideCard data={q.data} />}
    </div>
  );
}

const VENUE_BADGE_TONE: Record<ItemVenueScope, 'pine' | 'lake' | 'neutral'> = {
  room: 'pine',
  pool_bath: 'lake',
  bath_care: 'neutral',
};

function GroupsCard({ data, editable }: { data: ItemRoomGroupsAdmin; editable: boolean }) {
  const refresh = useRefreshAfterSave();
  const failure = useFailureText();
  const [name, setName] = useState('');
  const [venueScope, setVenueScope] = useState<ItemVenueScope>('room');
  const [scopeTouched, setScopeTouched] = useState(false);
  const { busy, error, setError, run } = useTaggedSaving<string>((e) => failure(e));
  const [editing, setEditing] = useState<ItemRoomGroup | null>(null);
  const { groups, items } = data;
  const unassigned = items.filter((i) => i.groupId === null).length;

  const send = (tag: string, call: () => Promise<ItemRoomGroupsAdmin>) => run(tag, async () => refresh(await call()));
  const add = () => {
    const n = name.trim();
    if (!n) return setError('请填项目分类名称，例如「SPA」「包房足浴」「泡池助浴」');
    const effScope = scopeTouched ? venueScope : inferGroupDefaults(n).venueScope;
    void send('add', () => api.post<ItemRoomGroupsAdmin>(URL, { name: n, venueScope: effScope })).then((ok) => {
      if (ok) {
        setName('');
        setVenueScope('room');
        setScopeTouched(false);
      }
    });
  };
  const move = (i: number, d: -1 | 1) => {
    const ids = swapped(groups, i, d).map((g) => g.id);
    void send(`move:${groups[i]!.id}`, () => api.put<ItemRoomGroupsAdmin>(`${URL}/order`, { ids }));
  };

  return (
    <Card className="p-5">
      <SectionTitle>项目分类（唯一主源）</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        全公司按摩及助浴项目共用这一套分类：全品类价目表、房间排房矩阵、技师技能分组、前台点单 Tab 与快捷键（1–9）、对客按摩双 APK、各店按分钟提成、券适用分类与按摩礼遇均按分类编号联动，改名零断链。
        场所属性控制排房与浴区隔离：仅「房厅可排房」进入房间矩阵与房态，「泡池助浴」进入泡池工作台，「浴区护理」仅在浴区服务不进房。{!editable && '新增、改名或改属性需要「系统设置」权限。'}
      </p>
      {editable && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field
            label={`项目分类名称（最多 ${MAX_ITEM_ROOM_GROUP_NAME} 字，最多 ${MAX_ITEM_ROOM_GROUPS} 个）`}
            htmlFor="item-group-name"
            error={editing ? null : error}
            className="min-w-[12rem] flex-1 basis-56"
          >
            <NameInput
              id="item-group-name"
              value={name}
              max={MAX_ITEM_ROOM_GROUP_NAME}
              onChange={(v) => {
                setName(v);
                if (!scopeTouched) setVenueScope(inferGroupDefaults(v).venueScope);
                if (error) setError(null);
              }}
              onEnter={add}
              testId="item-group-name"
            />
          </Field>
          <Field label="场所属性" htmlFor="item-group-venue-new" className="min-w-[10rem]">
            <Select
              id="item-group-venue-new"
              value={venueScope}
              onChange={(e) => {
                setVenueScope(e.target.value as ItemVenueScope);
                setScopeTouched(true);
              }}
              className="h-10"
              data-testid="item-group-venue-new"
            >
              {optionList(ITEM_VENUE_SCOPES, (s) => [s, ITEM_VENUE_SCOPE_LABELS[s]])}
            </Select>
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
          还没有项目分类。{editable ? '在上面加一个，再在下面把项目归进去。' : '要加请找有「系统设置」权限的人。'}
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-line/70 rounded-lg border border-line">
          {groups.map((g, i) => (
            <li key={g.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5" data-testid={`item-group-${g.name}`}>
              {editable && <OrderButtons name={g.name} index={i} count={groups.length} disabled={busy !== null} onMove={(d) => move(i, d)} />}
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="min-w-0 text-[14.5px] font-bold [overflow-wrap:anywhere]">{g.name}</span>
                <Badge tone={VENUE_BADGE_TONE[g.venueScope]}>{ITEM_VENUE_SCOPE_LABELS[g.venueScope]}</Badge>
                {g.hotkey && <Badge tone="neutral">快捷键 {g.hotkey}</Badge>}
                {g.guestDisplayName && <span className="text-[12px] text-ink-2">对客显示：{g.guestDisplayName}</span>}
                {!g.giftEligible && <Badge tone="ember">不计入按摩礼遇</Badge>}
                <span className="text-[12px] whitespace-nowrap text-ink-3">
                  {g.items ? `${g.items} 个项目` : '还没有项目'} · 类目 {g.productCategoryCode}
                </span>
              </span>
              {editable && (
                <Button size="sm" variant="ghost" className="shrink-0" disabled={busy !== null} onClick={() => setEditing(g)} data-testid={`item-group-edit-${g.name}`}>
                  设置或删除
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {unassigned > 0 && (
        <p className="mt-3 text-[12.5px] text-ink-3" data-testid="item-groups-unassigned">
          还有 {unassigned} 个项目尚未绑定分类，请在下方为它们指定项目分类。
        </p>
      )}
      <GroupDialog target={editing} allGroups={groups} onClose={() => setEditing(null)} />
    </Card>
  );
}

function GroupDialog({ target, allGroups, onClose }: { target: ItemRoomGroup | null; allGroups: readonly ItemRoomGroup[]; onClose: () => void }) {
  const refresh = useRefreshAfterSave();
  const failure = useFailureText();
  const [name, setName] = useState('');
  const [venueScope, setVenueScope] = useState<ItemVenueScope>('room');
  const [guestDisplayName, setGuestDisplayName] = useState('');
  const [giftEligible, setGiftEligible] = useState(true);
  const [hotkey, setHotkey] = useState('');
  const [productCategoryCode, setProductCategoryCode] = useState('AM-99');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { busy, error, setError, run } = useTaggedSaving<'save' | 'delete'>((e) => failure(e));
  const [opened, setOpened] = useState<ItemRoomGroup | null>(null);
  if (target !== opened) {
    setOpened(target);
    setName(target?.name ?? '');
    setVenueScope(target?.venueScope ?? 'room');
    setGuestDisplayName(target?.guestDisplayName ?? '');
    setGiftEligible(target?.giftEligible ?? true);
    setHotkey(target?.hotkey ?? '');
    setProductCategoryCode(target?.productCategoryCode ?? 'AM-99');
    setConfirmDelete(false);
    setError(null);
  }
  if (!target) return null;
  const n = name.trim();
  const gd = guestDisplayName.trim();
  const hk = hotkey || null;
  const unchanged =
    n === target.name &&
    venueScope === target.venueScope &&
    (gd || null) === (target.guestDisplayName ?? null) &&
    giftEligible === target.giftEligible &&
    hk === (target.hotkey ?? null) &&
    productCategoryCode === target.productCategoryCode;

  const takenHotkeys = new Map(allGroups.filter((g) => g.id !== target.id && g.hotkey).map((g) => [g.hotkey!, g.name]));
  const switchingToBath = target.venueScope === 'room' && venueScope !== 'room';

  const call = async (what: 'save' | 'delete') => {
    if (what === 'save' && !n) return setError('请填项目分类名称');
    await run(what, async () => {
      refresh(
        what === 'save'
          ? await api.put<ItemRoomGroupsAdmin>(`${URL}/${target.id}`, {
              name: n,
              from: target.name,
              venueScope,
              guestDisplayName: gd || null,
              giftEligible,
              hotkey: hk,
              productCategoryCode,
            })
          : await api.post<ItemRoomGroupsAdmin>(`${URL}/${target.id}/delete`, {}),
      );
      onClose();
    });
  };

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      width="max-w-lg"
      title={`项目分类设置 · 「${target.name}」`}
      footer={
        <DialogActions
          busy={busy === 'save'}
          onCancel={onClose}
          onConfirm={() => void call('save')}
          cancelDisabled={busy !== null}
          label="保存设置"
          disabled={unchanged || busy === 'delete'}
          testId="item-group-save"
        >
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
        </DialogActions>
      }
    >
      <div className="space-y-4">
        <Field
          label="分类名称"
          htmlFor="item-group-edit-name"
          hint={n && n !== target.name ? '改名后全系统（价目表、房间矩阵、技师分组、前台点单、对客屏、提成、券）按编号自动联动，无需手工补改' : `最多 ${MAX_ITEM_ROOM_GROUP_NAME} 字`}
        >
          <Input id="item-group-edit-name" value={name} maxLength={MAX_ITEM_ROOM_GROUP_NAME} onChange={(e) => setName(e.target.value)} data-autofocus data-testid="item-group-edit-name" />
        </Field>
        <Field label="场所属性" hint={ITEM_VENUE_SCOPE_HINTS[venueScope]}>
          <Segmented<ItemVenueScope>
            ariaLabel="场所属性"
            value={venueScope}
            onChange={setVenueScope}
            options={ITEM_VENUE_SCOPES.map((s) => ({ value: s, label: ITEM_VENUE_SCOPE_LABELS[s] }))}
            data-testid="item-group-edit-venue"
          />
          {switchingToBath && <p className="mt-1.5 text-[12.5px] text-ember">从「房厅可排房」切为浴区后，系统会自动将该分类从各店房间矩阵与对客按摩平板移出，以后不能再排进房。</p>}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="对客展示名（选填）" htmlFor="item-group-guest-name" hint="对客按摩平板展示名，留空用分类名称（如 中医 → 中式理疗）">
            <Input
              id="item-group-guest-name"
              value={guestDisplayName}
              maxLength={MAX_ITEM_ROOM_GROUP_NAME}
              placeholder={n || '留空同分类名'}
              onChange={(e) => setGuestDisplayName(e.target.value)}
              data-testid="item-group-edit-guest-name"
            />
          </Field>
          <Field label="前台点单快捷键（1–9）" htmlFor="item-group-hotkey" hint="前台点单与房态页按数字键直切本类">
            <Select id="item-group-hotkey" value={hotkey} onChange={(e) => setHotkey(e.target.value)} className="h-10" data-testid="item-group-edit-hotkey">
              <option value="">不设快捷键</option>
              {CATEGORY_HOTKEYS.map((k) => {
                const owner = takenHotkeys.get(k);
                return (
                  <option key={k} value={k} disabled={!!owner}>
                    数字键 {k}
                    {owner ? `（已占：${owner}）` : ''}
                  </option>
                );
              })}
            </Select>
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="计入按摩礼遇 / 过夜门槛" hint="关闭后本类项目不计入按摩礼遇和过夜免房门槛">
            <OnOffSwitch ariaLabel="计入按摩礼遇" value={giftEligible} onChange={setGiftEligible} on="计入" off="不计入" />
          </Field>
          <Field label="商品库归档类目" htmlFor="item-group-prod-code" hint="本类新建项目自动归入该类目（不改已有 SKU）">
            <Select id="item-group-prod-code" value={productCategoryCode} onChange={(e) => setProductCategoryCode(e.target.value)} className="h-10" data-testid="item-group-edit-prod-code">
              {PRODUCT_MASSAGE_CATEGORIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {target.items > 0 && <p className="text-[12.5px] text-ink-3">这一类里还有 {target.items} 个项目，不能删；先在下面把它们归到别的项目分类。</p>}
        {confirmDelete && <p className="text-[13px] text-clay">删掉以后系统会自动清理各店房间矩阵与对客屏中这一类的配置。再点「确认删掉」。</p>}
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
  const { busy, error, setError, run } = useTaggedSaving<string>((e) => failure(e));
  // 筛的那一类被删了：回到全部
  const activeFilter: Filter = filter.startsWith('g') && !groups.some((g) => `g${g.id}` === filter) ? 'all' : filter;
  const key = search.toLowerCase().replace(/\s+/g, '');
  const shown = useMemo(
    () => items.filter((i) => (activeFilter === 'all' || (activeFilter === 'none' ? i.groupId === null : `g${i.groupId}` === activeFilter)) && matches(i, groupLabel(groups, i), key)),
    [items, groups, activeFilter, key],
  );
  const pickedShown = picked.filter((id) => items.some((i) => i.id === id));
  const allShownPicked = shown.length > 0 && shown.every((i) => pickedShown.includes(i.id));

  const assign = (tag: string, itemIds: number[], value: string) => {
    const groupId = Number(value);
    if (!Number.isInteger(groupId) || groupId <= 0) return;
    return run(tag, async () => {
      refresh(await api.put<ItemRoomGroupsAdmin>(`${URL}/items`, { itemIds, groupId }));
      if (tag === 'bulk') setPicked([]);
    });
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
              {optionList(groups, (g) => [`g${g.id}`, `${g.name}（${g.items}）`])}
            </Select>
          </div>
        }
      >
        项目归哪一类
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        {data.priceList ? `只列全品类价目表「${data.priceList.title}」里（按摩及助浴价格）在用、要技师的项目。` : '全品类价目表还没有生效，先列出全部在用、要技师的项目。'}
        把项目调整到其他分类后，排房与提成板块从此刻起按新分类生效；改类前已挂单提成自动保留旧规则，技师技能不会丢失。单个项目如设了例外房间，可在「房间 → 项目与房间」点开对应分类查看。
      </p>
      {error && <Notice tone="error" className="mt-3" title={error} data-testid="item-groups-error" />}
      {editable && pickedShown.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-paper-2 px-3 py-2" data-testid="item-groups-bulk">
          <span className="text-[13px] font-semibold whitespace-nowrap">已勾 {pickedShown.length} 个</span>
          <Select fullWidth={false} value={target} onChange={(e) => setTarget(e.target.value)} aria-label="归到哪个项目分类" className="h-9 min-w-40" data-testid="item-groups-bulk-target">
            <option value="">归到…</option>
            {optionList(groups, (g) => [String(g.id), g.name])}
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
                        {i.groupId === null && <option value={NONE}>请选择项目分类…</option>}
                        {optionList(groups, (g) => [String(g.id), g.name])}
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
  const { busy, error, run } = useSaving((e) => {
    setConfirm(false);
    return failure(e);
  });
  const { outside, groups } = data;
  const toStop = outside.filter((i) => !i.kept).slice(0, MAX_ITEM_ROOM_GROUP_ASSIGN);
  const stop = () =>
    run(async () => {
      refresh(await api.post<ItemRoomGroupsAdmin>(`${URL}/stop-outside`, { itemIds: toStop.map((i) => i.id) }));
      setConfirm(false);
    });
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
          footer={<DialogActions busy={busy} onCancel={() => setConfirm(false)} onConfirm={stop} label="确认停用" danger testId="item-groups-outside-confirm" />}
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
