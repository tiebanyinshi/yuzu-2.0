// 后台「空间台账 → 房态房型」（8.1.15 / 8.1.16，docs/ROOM_CENTER_V8115.md 第 7.4 节）：房态页按房型分页签，房型在这里配——
// 名称、大类、板块、排序、管空间台账里的哪几种业态、是哪一类房间（技师服务的房间 / 开单即占用的房间 / 客房 / 大厅类）、启用或停用（CategoryDialog）。
// 一种业态同时只归一个在用的房型；来源与业态要对得上（客房只管「客房」，技师服务的房间只管技师服务类的业态）——保存前页面先提示，服务端再核对一遍。
// 店主 2026-12-10（docs/CRM_ROOM_FLOW.md 第 18 节）：按板块（康美养生 / 休闲娱乐）分两栏列，栏里同一个大类的房型排在一起、写几间；
// 房态页不再有「其他」页签——有空间、却没归到房型的业态列在最上面，就地选一个房型归进去，或用它新建一个房型。修改带着看到的版本号，刚被别人改过的拒绝。
// 「批量建房间」（店主 2026-11-24 设数量，2026-12-02 改成批量新建）：某种业态一次新建几间 / 几个床位，建进空间台账（RoomCountDialog）；
// 房型上记「房间编号开头字母」（8.3.11），批量建房间默认用它当编码前缀。「房间」（8.3.11）：列出这个房型的房间，单间改显示名。
// 「点单开关」（8.2.37，店主 2026-11-30《房态中心改造》第六项）：每个房型开放哪几样点单（餐饮、水吧、果吧），按房型批量设，单间可覆盖
// （比如某间足浴房临时关掉）；没设为默认（升级前的样子：水吧、果吧开，餐饮只足浴房开）。只管新下的单，已挂未结的照常结账。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { categoryProblem, MAX_CATEGORY_NAME, MAX_CATEGORY_TYPES, ROOM_SOURCE_LABELS, roomKindOf, type RoomCategoriesAdmin, type RoomCategory, type RoomSource } from '@shared/room-center';
import { DEPARTMENT_NAMES, ROOM_DEPARTMENTS } from '@shared/room-center-rules';
import { defaultOrderSwitches, effectiveOrderSwitches, ORDER_SWITCH_LABELS, ORDER_SWITCHES, type OrderSwitch } from '@shared/room-orders';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';
import { PriceSheetLink } from './AdminShell';
import { CategoryDialog } from './RoomCategoryDialog';
import { RoomCountDialog } from './RoomCountDialog';
import { RoomNamesDialog } from './RoomNamesDialog';

const KEY = ['admin', 'room-categories'] as const;

type Editing = RoomCategory | { preset: { name: string; source: RoomSource; businessTypes: string[] } } | 'new';

/** 按大类排在一起（大类按里面第一个房型的先后）；没写大类的自己一类 */
function byGroup(list: readonly RoomCategory[]): [string, RoomCategory[]][] {
  const groups = new Map<string, RoomCategory[]>();
  for (const c of list) groups.set(c.groupName || c.name, [...(groups.get(c.groupName || c.name) ?? []), c]);
  return [...groups];
}

export function RoomCategoriesCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<RoomCategoriesAdmin>('/api/admin/room-categories') });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [counting, setCounting] = useState<RoomCategory | null>(null);
  const [naming, setNaming] = useState<RoomCategory | null>(null);
  const [switching, setSwitching] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = (data: RoomCategoriesAdmin) => {
    qc.setQueryData(KEY, data);
    void qc.invalidateQueries({ queryKey: ['room-center'] });
  };
  const defaults = async () => {
    setBusy(true);
    setError(null);
    try {
      saved(await api.post<RoomCategoriesAdmin>('/api/admin/room-categories/defaults'));
      toast({ tone: 'success', title: '已按默认建好房型' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  /** 没归到房型的业态加进一个房型（照改房型：带版本号，别的几样不动） */
  const assign = async (type: string, c: RoomCategory) => {
    setAssigning(type);
    setError(null);
    try {
      saved(
        await api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/${c.id}`, {
          name: c.name,
          source: c.source,
          businessTypes: [...c.businessTypes, type],
          sortOrder: c.sortOrder,
          active: c.active,
          version: c.version,
        }),
      );
      toast({ tone: 'success', title: `「${type}」归到了房型「${c.name}」` });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAssigning(null);
    }
  };
  if (q.isPending) return <Skeleton className="h-48" />;
  if (q.isError && !q.data) return <LoadFailed title="房型没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const d = q.data!;
  const place = new Map(d.placement.map((p) => [p.id, p]));
  const roomsOf = (c: RoomCategory) => place.get(c.id)?.rooms ?? 0;
  const sections = ROOM_DEPARTMENTS.map((dept) => {
    // 房间都在一边的列在那一边；房间按业态分在两边的（没单独设板块）列在房型本身算的那一栏（旧默认「派对房」管派对房、娱乐室，列在休闲娱乐），写明
    const sectionOf = (c: RoomCategory) => {
      const p = place.get(c.id);
      return !p ? 'kangmei' : p.department === 'split' ? p.home : p.department;
    };
    const list = d.categories.filter((c) => c.active && sectionOf(c) === dept);
    return { dept, list, rooms: list.reduce((n, c) => n + roomsOf(c), 0) };
  });
  const inactive = d.categories.filter((c) => !c.active);
  const row = (c: RoomCategory, lone: boolean) => (
    <CategoryRow
      key={c.id}
      c={c}
      d={d}
      rooms={roomsOf(c)}
      split={place.get(c.id)?.department === 'split'}
      showGroup={lone}
      onEdit={() => setEditing(c)}
      onCount={() => setCounting(c)}
      onNames={() => setNaming(c)}
      onSwitch={() => setSwitching(c.id)}
    />
  );
  return (
    <Card className="space-y-4 p-5" data-testid="room-categories">
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle className="flex-1">房态房型</SectionTitle>
        <Button variant="primary" icon={<Plus className="size-4" />} className="h-11" onClick={() => setEditing('new')} data-testid="room-category-new">
          新建房型
        </Button>
      </div>
      <PriceSheetLink sheet="room" />
      <p className="text-[13px] text-ink-2">
        房型按「板块」分到侧栏「康美养生」「休闲娱乐」两页；同一个「大类」的房型（按摩中式房、按摩泰式房都属按摩房）在房态页上合成一个页签，页签里再按房型分，卡片上写细的房型。每个房型管空间台账里的几种业态（一种业态只归一个在用的房型），或按房号直接管房间（房型台账导入）。
      </p>
      {d.unmapped.length > 0 && (
        <Notice tone="warning" title="这些业态的房间还没归到房型：房态页上只在「全部」里，没有页签" data-testid="room-categories-unmapped">
          <ul className="mt-2 space-y-2 text-ink">
            {d.unmapped.map((t) => {
              const fits = d.categories.filter((c) => c.active && c.businessTypes.length < MAX_CATEGORY_TYPES && categoryProblem(c.source, [...c.businessTypes, t]) === null);
              return (
                <li key={t} className="flex flex-wrap items-center gap-2" data-testid={`room-unmapped-${t}`}>
                  <span className="min-w-24 text-[14px] font-bold">{t}</span>
                  <span className="num text-[13px] text-ink-2">{d.businessTypes.find((x) => x.type === t)?.spaces ?? 0} 间</span>
                  <Select
                    fullWidth={false}
                    className="w-52"
                    value=""
                    disabled={assigning !== null || fits.length === 0}
                    aria-label={`把「${t}」归到哪个房型`}
                    onChange={(e) => {
                      const c = fits.find((x) => String(x.id) === e.target.value);
                      if (c) void assign(t, c);
                    }}
                    data-testid={`room-unmapped-assign-${t}`}
                  >
                    <option value="">{fits.length ? '归到房型…' : '没有对得上的房型'}</option>
                    {fits.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="secondary"
                    className="h-11"
                    onClick={() => setEditing({ preset: { name: [...t].slice(0, MAX_CATEGORY_NAME).join(''), source: roomKindOf(t, d.usageTypes), businessTypes: [t] } })}
                    data-testid={`room-unmapped-new-${t}`}
                  >
                    用它新建房型
                  </Button>
                </li>
              );
            })}
          </ul>
        </Notice>
      )}
      {error && <Notice tone="error" title={error} />}
      {d.categories.length === 0 ? (
        <EmptyState
          art="calm"
          title="还没有房型"
          description="按默认建一份（按摩房、足浴房、SPA 房、休息大厅、宠物轰趴房、派对房、娱乐室、客房），再按门店的实际情况改。"
          action={
            <Button variant="primary" className="h-11" loading={busy} onClick={() => void defaults()} data-testid="room-category-defaults">
              按默认建房型
            </Button>
          }
        />
      ) : (
        <div className="space-y-5" data-testid="room-category-list">
          {sections.map((sec) => (
            <section key={sec.dept} className="space-y-2" data-testid={`room-category-section-${sec.dept}`}>
              <h3 className="flex flex-wrap items-baseline gap-2 text-[15px] font-bold text-ink">
                {DEPARTMENT_NAMES[sec.dept]}
                <span className="num text-[13px] font-normal text-ink-3">
                  {sec.list.length} 个房型 · {sec.rooms} 间
                </span>
              </h3>
              {sec.list.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line px-4 py-3 text-[13px] text-ink-3">这一页还没有房型：修改一个房型，「板块」选{DEPARTMENT_NAMES[sec.dept]}。</p>
              ) : (
                <div className="divide-y divide-line/70 overflow-hidden rounded-lg border border-line">
                  {byGroup(sec.list).map(([g, list]) =>
                    list.length > 1 ? (
                      <div key={g} data-testid={`room-category-group-${g}`}>
                        <div className="flex flex-wrap items-baseline gap-2 bg-paper-2 px-4 py-2">
                          <span className="text-[12.5px] text-ink-3">大类</span>
                          <span className="text-[14px] font-bold text-ink">{g}</span>
                          <span className="num text-[12.5px] text-ink-3">
                            {list.length} 个房型 · {list.reduce((n, c) => n + roomsOf(c), 0)} 间
                          </span>
                        </div>
                        <ul className="divide-y divide-line/70 border-t border-line/70">{list.map((c) => row(c, false))}</ul>
                      </div>
                    ) : (
                      <ul key={g}>{row(list[0]!, true)}</ul>
                    ),
                  )}
                </div>
              )}
            </section>
          ))}
          {inactive.length > 0 && (
            <section className="space-y-2" data-testid="room-category-section-inactive">
              <h3 className="flex flex-wrap items-baseline gap-2 text-[15px] font-bold text-ink-2">
                停用的房型<span className="num text-[13px] font-normal text-ink-3">{inactive.length} 个，不出页签</span>
              </h3>
              <ul className="divide-y divide-line/70 rounded-lg border border-line">{inactive.map((c) => row(c, true))}</ul>
            </section>
          )}
        </div>
      )}
      {naming && <RoomNamesDialog category={naming} spaceIds={d.spaces.filter((sp) => sp.categoryId === naming.id).map((sp) => sp.spaceId)} onClose={() => setNaming(null)} />}
      {counting && <RoomCountDialog category={counting} counts={new Map(d.businessTypes.map((x) => [x.type, x.spaces]))} onClose={() => setCounting(null)} />}
      {editing && (
        <CategoryDialog
          admin={d}
          category={editing === 'new' || 'preset' in editing ? null : editing}
          preset={editing !== 'new' && 'preset' in editing ? editing.preset : undefined}
          onClose={() => setEditing(null)}
          onSaved={saved}
        />
      )}
      {switching !== null && d.categories.some((c) => c.id === switching) && (
        <OrderSwitchDialog admin={d} category={d.categories.find((c) => c.id === switching)!} onClose={() => setSwitching(null)} onSaved={saved} />
      )}
    </Card>
  );
}

/** 一个房型的一行：名称、几间、（单独一行时）大类、板块按业态分在两边的写明、是哪一类、管的业态、开头字母、点单开关与几个按钮 */
function CategoryRow({
  c,
  d,
  rooms,
  split,
  showGroup,
  onEdit,
  onCount,
  onNames,
  onSwitch,
}: {
  c: RoomCategory;
  d: RoomCategoriesAdmin;
  rooms: number;
  split: boolean;
  showGroup: boolean;
  onEdit: () => void;
  onCount: () => void;
  onNames: () => void;
  onSwitch: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-testid={`room-category-${c.name}`}>
      <span className="min-w-0 flex-1 basis-64">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[15px] font-bold text-ink">{c.name}</span>
          <span className="num text-[13px] font-semibold text-ink-2" data-testid={`room-category-n-${c.name}`}>
            {rooms} 间
          </span>
          {!c.active && <Badge>停用</Badge>}
          {showGroup && c.groupName && c.groupName !== c.name && <Badge tone="lake">大类 {c.groupName}</Badge>}
          {split && <Badge tone="ember">房间按业态分在两个板块</Badge>}
          <span className="text-[12.5px] text-ink-3">{ROOM_SOURCE_LABELS[c.source]}</span>
          <span className="text-[12.5px] text-ink-3">排序 {c.sortOrder}</span>
          <span className="text-[12.5px] text-ink-3" data-testid={`room-category-prefix-${c.name}`}>
            开头字母 {c.codePrefix ?? '未设'}
          </span>
        </span>
        <span className="mt-1 block text-[12.5px] text-ink-3" data-testid={`room-category-switches-${c.name}`}>
          点单：{switchText(c)}
          {c.source !== 'hotel' && c.department === null && <> · 板块没单独设，按业态分</>}
        </span>
        <span className="mt-1 flex flex-wrap gap-1.5">
          {c.businessTypes.length === 0 ? (
            <span className="text-[12.5px] text-ink-3">按房号直接管房间（房型台账导入）</span>
          ) : (
            c.businessTypes.map((t) => (
              <Badge key={t} tone="lake">
                {t}
                <span className="num text-ink-3">{d.businessTypes.find((x) => x.type === t)?.spaces ?? 0}</span>
              </Badge>
            ))
          )}
        </span>
      </span>
      {c.source === 'hotel' ? (
        <span className="text-[12.5px] text-ink-3">客房数量在「客房 → 房间」里加</span>
      ) : (
        <>
          <Button size="sm" variant="ghost" onClick={onCount} data-testid={`room-category-count-${c.name}`}>
            批量建房间
          </Button>
          <Button size="sm" variant="ghost" onClick={onNames} data-testid={`room-category-rooms-${c.name}`}>
            房间
          </Button>
        </>
      )}
      <Button size="sm" variant="ghost" onClick={onSwitch} data-testid={`room-category-order-${c.name}`}>
        点单开关
      </Button>
      <Button size="sm" variant="secondary" onClick={onEdit} data-testid={`room-category-edit-${c.name}`}>
        修改
      </Button>
    </li>
  );
}

/** 房型这一行写的点单开关：设了的列出来，没设的写「默认」 */
function switchText(c: RoomCategory): string {
  if (c.orderOutlets === null) {
    const all = [...new Set(c.businessTypes.flatMap(defaultOrderSwitches))];
    // 按房号直接管房间的房型（没选业态）：默认跟着每间房自己的业态，不写空括号
    if (all.length === 0) return '默认（跟着每间房的业态）';
    return `默认（${ORDER_SWITCHES.filter((o) => all.includes(o))
      .map((o) => ORDER_SWITCH_LABELS[o])
      .join('、')}${all.includes('restaurant') ? '；餐饮只足浴房' : ''}）`;
  }
  return c.orderOutlets.length ? c.orderOutlets.map((o) => ORDER_SWITCH_LABELS[o]).join('、') : '都关了';
}

/** 三个开关（餐饮、水吧、果吧） */
function SwitchBoxes({ value, onChange, disabled, testId }: { value: OrderSwitch[]; onChange: (v: OrderSwitch[]) => void; disabled?: boolean; testId: string }) {
  return (
    <span className="flex flex-wrap gap-1.5" role="group" aria-label="点单开关">
      {ORDER_SWITCHES.map((o) => {
        const on = value.includes(o);
        return (
          <button
            key={o}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(on ? value.filter((x) => x !== o) : ORDER_SWITCHES.filter((x) => x === o || value.includes(x)))}
            className={cn(
              'tap relative inline-flex h-9 items-center rounded-full border px-3 text-[13px] font-semibold disabled:opacity-50',
              on ? 'border-pine bg-pine-soft text-pine' : 'border-line-strong text-ink-3 line-through',
            )}
            data-testid={`${testId}-${o}`}
          >
            {ORDER_SWITCH_LABELS[o]}
          </button>
        );
      })}
    </span>
  );
}

/**
 * 点单开关（8.2.37 第六项）：上面按房型批量设（或恢复默认），下面这个房型里的每一间可以单独覆盖（跟房型 / 单独设）。
 * 点一下就保存；关掉以后这些房间的卡片、点单面板不出对应入口，新单也下不了（服务端拦）；已挂未结的照常结账
 */
function OrderSwitchDialog({ admin, category, onClose, onSaved }: { admin: RoomCategoriesAdmin; category: RoomCategory; onClose: () => void; onSaved: (d: RoomCategoriesAdmin) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<RoomCategoriesAdmin>, ok: string) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await fn());
      toast({ tone: 'success', title: ok });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const saveCategory = (outlets: OrderSwitch[] | null) =>
    run(
      () => api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/${category.id}/order-outlets`, { outlets }),
      outlets === null ? `「${category.name}」的点单开关恢复默认` : `「${category.name}」的点单开关已保存`,
    );
  const saveRoom = (spaceId: number, code: string, outlets: OrderSwitch[] | null) =>
    run(() => api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/spaces/${spaceId}/order-outlets`, { outlets }), outlets === null ? `${code} 改回跟房型` : `${code} 的点单开关已保存`);
  const rooms = category.source === 'hotel' ? [] : admin.spaces.filter((sp) => sp.categoryId === category.id);
  const catValue = category.orderOutlets ?? [...new Set(category.businessTypes.flatMap(defaultOrderSwitches))];
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      width="max-w-2xl"
      title={`点单开关 · ${category.name}`}
      description="开放哪几样点单：关掉的，房态卡片与点单面板不出这个入口、新单也下不了；已挂未结的照常结账。点一下就保存。"
      footer={
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          关闭
        </Button>
      }
    >
      <div className="space-y-4" data-testid="order-switch-dialog">
        <section className="space-y-2 rounded-lg border border-line p-3">
          <div className="flex flex-wrap items-center gap-2">
            <b className="flex-1 text-[14px]">整个房型</b>
            {category.orderOutlets === null ? (
              <Badge tone="neutral">默认</Badge>
            ) : (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void saveCategory(null)} data-testid="order-switch-category-reset">
                恢复默认
              </Button>
            )}
          </div>
          <SwitchBoxes value={catValue} disabled={busy} onChange={(v) => void saveCategory(v)} testId="order-switch-category" />
          {category.orderOutlets === null && <p className="text-[12.5px] text-ink-3">默认：水吧、果吧开，餐饮只在足浴房开（升级前的样子）。</p>}
        </section>
        {rooms.length > 0 && (
          <section className="space-y-2">
            <b className="text-[14px]">单间覆盖</b>
            <ul className="divide-y divide-line/70 rounded-lg border border-line" data-testid="order-switch-rooms">
              {rooms.map((sp) => {
                const own = sp.orderOutlets !== null;
                const value = effectiveOrderSwitches(category.orderOutlets, sp.orderOutlets, sp.businessType);
                return (
                  <li key={sp.spaceId} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]" data-testid={`order-switch-room-${sp.code}`}>
                    <span className="num w-16 font-bold">{sp.code}</span>
                    <span className="min-w-0 flex-1 truncate text-ink-3">{sp.name}</span>
                    {own ? (
                      <>
                        <SwitchBoxes value={value} disabled={busy} onChange={(v) => void saveRoom(sp.spaceId, sp.code, v)} testId={`order-switch-room-${sp.code}`} />
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void saveRoom(sp.spaceId, sp.code, null)} data-testid={`order-switch-room-${sp.code}-follow`}>
                          跟房型
                        </Button>
                      </>
                    ) : (
                      <>
                        <span className="text-ink-3">跟房型（{value.map((o) => ORDER_SWITCH_LABELS[o]).join('、') || '都关了'}）</span>
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void saveRoom(sp.spaceId, sp.code, value)} data-testid={`order-switch-room-${sp.code}-own`}>
                          单独设
                        </Button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}
