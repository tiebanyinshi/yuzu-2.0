// 后台「餐饮 → 包房菜品管理」（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》第 3、4 条，docs/DINING_ROOM_SETS.md 第 4 节）：
//   · 左边一列是包房套餐，按套餐金额从低到高排（一级入口）：「¥888 · 6–8 人 · 8 道菜」，下面写套餐名；顶上「新建包房套餐」；
//   · 右边是选中的那一个：名称、金额（新建时填；以后改价走菜品管理同一个「改价」）、适合几个人「最少～最多」、能在哪些分区点、
//     出品档口、售卖餐段、小类；下面是菜——搜名字加菜（任何一道不是套餐的菜，二楼照卖的也能加），每道几份、上下排、移走。
// 包房套餐就是一道套餐：保存走菜品管理同一个接口（POST /api/dining/dishes、PUT /api/dining/dishes/:id，多一项 roomSet），
// 同样带操作编号与打开时的版本；没收到结果的进「结果待确认」（dishPendingStore.ts），处理好之前不能再保存。
// 做法、加料、图片、可换的设置在这里不改（保存时原样带上），要改去「菜品管理」。

import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { allDiningSlots, slotKey, slotLabel } from '@shared/dining';
import { DISH_OUTLET_PERMISSIONS, DISH_PRICE_PERMISSION, type DishBody, type DishRow, type DishSaveResult, type DishesBoard } from '@shared/dishes';
import { normalizeSalePeriods, SALE_PERIOD_KEYS, SALE_PERIOD_LABELS, type SalePeriod } from '@shared/menu-rules';
import { formatYuan, parseYuan, centsToInput } from '@shared/money';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { MAX_ROOM_SET_GUESTS, MAX_ROOM_SET_ITEMS, roomSetGuestsText, roomSetProblem } from '@shared/room-sets';
import { ApiError, errorMessage, UncertainError } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, uuid } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { QtyInput } from '../../components/QtyInput';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, MoneyInput, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';
import { DishPendingNotice } from './DishPendingNotice';
import { DishPriceDialog } from './DishPriceDialog';
import { useDishes, useRefreshDishes } from './dishQueries';
import { pendingOf, sendDishOp, useDishPending } from './dishPendingStore';
import { useDiningOutlets } from './queries';

/** 按金额从低到高，同价按名字（RS7） */
/** 人数的两格：与别处的输入框一样的边框，固定宽（99 以内两位数） */
const GUESTS_BOX = 'h-11 w-20 rounded-md border border-line-strong bg-card text-[15px]';
const byPrice = (a: DishRow, b: DishRow) => a.price - b.price || a.name.localeCompare(b.name, 'zh-Hans-CN');

export function RoomSetsTab() {
  const board = useDishes();
  const refresh = useRefreshDishes();
  const toast = useToast();
  const can = useCan();
  const [sel, setSel] = useState<number | 'new' | null>(null);
  const [pricing, setPricing] = useState<DishRow | null>(null);
  /** 「还原」：换个 key 让编辑区重新从这道套餐取 */
  const [round, setRound] = useState(0);
  if (board.isPending) return <Skeleton className="h-72" />;
  if (!board.data) return <LoadFailed title="包房套餐没有取到" onRetry={() => void board.refetch()} retrying={board.isFetching} />;
  const sets = board.data.dishes.filter((d) => d.roomSet && !d.deleted).sort(byPrice);
  const picked = sel === 'new' ? 'new' : (sets.find((d) => d.id === sel) ?? sets[0] ?? null);
  const canCreate = can(DISH_OUTLET_PERMISSIONS.restaurant) && can(DISH_PRICE_PERMISSION);
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[300px_minmax(0,1fr)]" data-testid="room-sets">
      <Card className="self-start p-3">
        <SectionTitle
          className="px-1 pb-2"
          aside={
            <Button size="sm" icon={<Plus className="size-4" />} disabled={!canCreate} onClick={() => setSel('new')} data-testid="room-set-new">
              新建包房套餐
            </Button>
          }
        >
          包房套餐（按金额）
        </SectionTitle>
        {!canCreate && <p className="px-1 pb-2 text-[12.5px] text-ink-3">新建要「餐厅菜品」与「定价与改价」两项权限。</p>}
        {sets.length === 0 && sel !== 'new' && <p className="px-1 py-6 text-center text-[13px] text-ink-3">还没有包房套餐：点「新建包房套餐」，定金额、人数，再加菜。</p>}
        <ul className="space-y-1.5" data-testid="room-set-list">
          {sets.map((d) => {
            const on = picked !== 'new' && picked?.id === d.id;
            return (
              <li key={d.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => setSel(d.id)}
                  className={cn('tap relative w-full rounded-lg border px-3 py-2.5 text-left', on ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-line-strong')}
                  data-testid={`room-set-${d.id}`}
                >
                  <span className="num block text-[15px] font-bold text-ink">
                    {formatYuan(d.price)} · {roomSetGuestsText(d.roomSet!)} · {d.combo.length} 道菜
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-[13px] text-ink-2">
                    <span className="truncate">{d.name}</span>
                    {!d.active && <Badge tone="neutral">下架</Badge>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Card>
      {picked ? (
        <RoomSetEditor
          key={`${picked === 'new' ? 'new' : picked.id}-${round}`}
          dish={picked === 'new' ? null : picked}
          board={board.data}
          others={sets}
          onPrice={setPricing}
          onCancel={() => {
            if (picked === 'new') setSel(null);
            setRound((n) => n + 1);
          }}
          onRejected={() => void refresh()}
          onSaved={(dish, created) => {
            void refresh();
            setSel(dish.id);
            toast({ tone: 'success', title: created ? `已新建「${dish.name}」` : `「${dish.name}」已保存`, body: created ? '点单页这一层的「包房套餐」里马上能点。' : undefined });
          }}
        />
      ) : (
        <Card className="p-6 text-[13px] text-ink-3">选左边一个包房套餐，或新建一个。</Card>
      )}
      <DishPriceDialog
        dish={pricing}
        onClose={() => setPricing(null)}
        onRejected={() => void refresh()}
        onSaved={(dish) => {
          setPricing(null);
          void refresh();
          toast({ tone: 'success', title: `「${dish.name}」已改价`, body: `现在是 ${formatYuan(dish.price)}；以前的订单照下单时的价。` });
        }}
      />
    </div>
  );
}

interface Draft {
  name: string;
  price: string;
  min: number;
  max: number;
  stationId: number | null;
  slot: string;
  zones: number[];
  /** 售卖餐段；null 为自定钟点（在菜品管理里改，这里不动） */
  periods: SalePeriod[] | null;
  items: { itemId: number; quantity: number }[];
}

function RoomSetEditor({
  dish,
  board,
  others,
  onPrice,
  onCancel,
  onSaved,
  onRejected,
}: {
  dish: DishRow | null;
  board: DishesBoard;
  /** 已有的包房套餐：新建时默认勾它们用的分区（RS9） */
  others: readonly DishRow[];
  onPrice: (d: DishRow) => void;
  onCancel: () => void;
  onSaved: (dish: DishRow, created: boolean) => void;
  onRejected: () => void;
}) {
  const can = useCan();
  const session = useSession();
  const slots = allDiningSlots(useDiningOutlets()).filter((s) => s.outlet === 'restaurant');
  const [f, setF] = useState<Draft>(() =>
    dish
      ? {
          name: dish.name,
          price: '',
          min: dish.roomSet!.minGuests,
          max: dish.roomSet!.maxGuests,
          stationId: dish.stationId,
          slot: slotKey(dish),
          zones: [...(dish.zoneIds ?? [])],
          periods: dish.salePeriods ? [...dish.salePeriods] : null,
          items: dish.combo.map((c) => ({ itemId: c.itemId, quantity: c.quantity })),
        }
      : {
          name: '',
          price: '',
          min: 6,
          max: 8,
          stationId: board.stations.find((s) => s.active)?.id ?? null,
          slot: slotKey(slots.find((s) => s.group === '包房套餐') ?? slots[0] ?? { outlet: 'restaurant', group: '' }),
          zones: [...new Set(others.flatMap((d) => d.zoneIds ?? []))],
          periods: ['all'],
          items: [],
        },
  );
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const waiting = pendingOf(useDishPending(), dish ? 'update' : 'create', dish?.id ?? null);
  const set = (patch: Partial<Draft>) => {
    setF((cur) => ({ ...cur, ...patch }));
    setError(null);
  };
  const byId = useMemo(() => new Map(board.dishes.map((d) => [d.id, d])), [board.dishes]);
  // 能放进去的：别的菜，自己不是套餐、没删（下架的也能放：套餐卖的时候看套餐自己上没上架）
  const word = normalizeQuery(q);
  const found = word ? board.dishes.filter((d) => d.id !== dish?.id && !d.deleted && d.combo.length === 0 && matchesQuery(word, [d.name])).slice(0, 8) : [];
  const editable = can(DISH_OUTLET_PERMISSIONS.restaurant);
  const stations = board.stations.filter((s) => s.active || s.id === dish?.stationId);
  const single = f.items.reduce((sum, it) => sum + (byId.get(it.itemId)?.price ?? 0) * it.quantity, 0);

  const addItem = (id: number) => {
    setQ('');
    if (f.items.some((it) => it.itemId === id)) return set({ items: f.items.map((it) => (it.itemId === id ? { ...it, quantity: Math.min(99, it.quantity + 1) } : it)) });
    if (f.items.length >= MAX_ROOM_SET_ITEMS) return setError(`一个包房套餐最多含 ${MAX_ROOM_SET_ITEMS} 道菜`);
    set({ items: [...f.items, { itemId: id, quantity: 1 }] });
  };
  const move = (i: number, delta: number) => {
    const j = i + delta;
    if (j < 0 || j >= f.items.length) return;
    const next = [...f.items];
    [next[i], next[j]] = [next[j]!, next[i]!];
    set({ items: next });
  };

  const save = async () => {
    const name = f.name.trim();
    if (!name) return setError('请填写套餐名称');
    if (f.stationId === null) return setError('请选择出品档口');
    const people = roomSetProblem({ minGuests: f.min, maxGuests: f.max });
    if (people) return setError(people);
    if (f.items.length === 0) return setError('包房套餐至少要含一道菜：在下面搜菜名加进来');
    if (f.periods && f.periods.length === 0) return setError('售卖餐段至少勾一项：全天，或卖的餐段');
    // 原来的可换设置、做法、加料、图片照原样带上（这里不改）
    const combo: DishBody['combo'] = f.items.map((it) => {
      const old = dish?.combo.find((c) => c.itemId === it.itemId);
      return { ...it, swappable: old?.swappable ?? false, swaps: (old?.swaps ?? []).map((w) => ({ itemId: w.itemId, priceDiff: w.priceDiff })) };
    });
    const body: DishBody = {
      name,
      category: dish?.category ?? '餐饮',
      slot: f.slot,
      stationId: f.stationId,
      imageId: dish?.imageId ?? null,
      methods: dish ? dish.methodOptions : [],
      methodGroups: dish ? dish.methodGroups : [],
      addons: dish ? dish.addons.map((a) => a.itemId) : [],
      combo,
      zoneIds: f.zones,
      ...(f.periods ? { salePeriods: normalizeSalePeriods(f.periods) } : {}),
      roomSet: { minGuests: f.min, maxGuests: f.max },
    };
    let extra: Record<string, unknown>;
    if (dish) extra = { rev: dish.rev };
    else {
      const cents = parseYuan(f.price.trim());
      if (cents === null || cents <= 0) return setError(f.price.trim() ? `金额「${f.price}」不是有效的金额` : '请填写套餐金额');
      extra = { prices: { standard: cents }, active: true };
    }
    if (waiting) return;
    const key = uuid();
    setBusy(true);
    setError(null);
    try {
      const r = await sendDishOp<DishSaveResult>({
        key,
        type: dish ? 'update' : 'create',
        itemId: dish?.id ?? null,
        method: dish ? 'put' : 'post',
        url: dish ? `/api/dining/dishes/${dish.id}` : '/api/dining/dishes',
        body: { clientKey: key, ...body, ...extra },
        summary: dish ? `编辑包房套餐「${dish.name}」` : `新建包房套餐「${name}」`,
        staffName: session.staff.displayName,
      });
      onSaved(r.dish, !dish);
    } catch (e) {
      if (!(e instanceof UncertainError)) setError(errorMessage(e));
      if (e instanceof ApiError) onRejected();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-5 p-4 sm:p-5" data-testid="room-set-editor">
      <SectionTitle>{dish ? `包房套餐 · ${dish.name}` : '新建包房套餐'}</SectionTitle>
      {waiting && <DishPendingNotice op={waiting} onApplied={(saved) => (saved ? onSaved(saved, !dish) : onRejected())} onAbandoned={onRejected} />}
      {!editable && (
        <Notice tone="info" title="只能看">
          改包房套餐要「餐厅菜品」的维护权限。
        </Notice>
      )}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="套餐名称" htmlFor="room-set-name" className="sm:col-span-2">
          <Input id="room-set-name" value={f.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} placeholder="例如 包房 888 套餐" data-testid="room-set-name" />
        </Field>
        <Field label="套餐金额" htmlFor="room-set-price" hint={dish ? '改价要「定价与改价」权限，写原因，进改价记录' : '以后改价在这里点「改价」'}>
          {dish ? (
            <div className="flex min-h-11 items-center gap-3">
              <span className="num text-[18px] font-bold" data-testid="room-set-price-now">
                {formatYuan(dish.price)}
              </span>
              <Button size="sm" variant="ghost" disabled={!can(DISH_PRICE_PERMISSION)} onClick={() => onPrice(dish)} data-testid="room-set-reprice">
                改价
              </Button>
            </div>
          ) : (
            <MoneyInput id="room-set-price" value={f.price} onChange={(e) => set({ price: e.target.value })} placeholder="888" data-testid="room-set-price" />
          )}
        </Field>
        <Field label="适合人数" hint="只是标注：点的时候这桌人数不在范围里只提示">
          <div className="flex items-center gap-2" data-testid="room-set-guests">
            <QtyInput value={f.min} max={MAX_ROOM_SET_GUESTS} onChange={(n) => set({ min: n })} onHint={setHint} label="最少人数" className={GUESTS_BOX} testId="room-set-min" />
            <span className="text-ink-3">～</span>
            <QtyInput value={f.max} max={MAX_ROOM_SET_GUESTS} onChange={(n) => set({ max: n })} onHint={setHint} label="最多人数" className={GUESTS_BOX} testId="room-set-max" />
            <span className="text-[14px] text-ink-2">人</span>
          </div>
          {hint && <p className="mt-1 text-[12.5px] text-clay">{hint}</p>}
        </Field>
        <Field label="出品档口" htmlFor="room-set-station" hint="套餐那一张出品单出在这里；套餐里的菜各出各的档口">
          <Select
            id="room-set-station"
            className="min-h-11"
            value={f.stationId ?? ''}
            onChange={(e) => set({ stationId: e.target.value ? Number(e.target.value) : null })}
            data-testid="room-set-station"
          >
            {f.stationId === null && <option value="">请选择</option>}
            {stations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.active ? '' : '（已停用）'}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="小类" htmlFor="room-set-slot" hint="点单页上包房套餐单独一栏，小类只管报表与电子菜单">
          <Select id="room-set-slot" className="min-h-11" value={f.slot} onChange={(e) => set({ slot: e.target.value })} data-testid="room-set-slot">
            {slots.map((s) => (
              <option key={slotKey(s)} value={slotKey(s)}>
                {slotLabel(s)}
              </option>
            ))}
          </Select>
        </Field>
      </section>

      <section>
        <SectionTitle className="mb-2">能在哪些分区（楼层）点</SectionTitle>
        {(board.zones ?? []).length === 0 ? (
          <p className="text-[13px] text-ink-3">这家店还没有分区：在「餐饮设置 → 分区」建好楼层，这里再勾。</p>
        ) : (
          <div className="flex flex-wrap gap-2" data-testid="room-set-zones">
            {(board.zones ?? []).map((z) => {
              const on = f.zones.includes(z.id);
              return (
                <button
                  key={z.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ zones: on ? f.zones.filter((x) => x !== z.id) : [...f.zones, z.id] })}
                  className={cn(
                    'tap relative min-h-11 rounded-lg border px-3 text-[14px] font-semibold',
                    on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                  )}
                >
                  {z.name}
                  {z.active ? '' : '（停用）'}
                </button>
              );
            })}
          </div>
        )}
        <p className="mt-1.5 text-[12.5px] text-ink-3">{f.zones.length ? '只在勾的分区点单页上列、能点' : '没勾的话每个分区都列（建议只勾包房所在的楼层）'}</p>
      </section>

      <section>
        <SectionTitle className="mb-2">售卖餐段</SectionTitle>
        {f.periods === null ? (
          <p className="text-[13px] text-ink-3">这道套餐按自定钟点卖：在「菜品管理」里改。</p>
        ) : (
          <div className="flex flex-wrap gap-2" data-testid="room-set-periods">
            {SALE_PERIOD_KEYS.map((k) => {
              const on = f.periods!.includes(k);
              const toggle = () => set({ periods: on ? f.periods!.filter((x) => x !== k) : k === 'all' ? ['all'] : [...f.periods!.filter((x) => x !== 'all'), k] });
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={on}
                  onClick={toggle}
                  className={cn(
                    'tap relative min-h-11 rounded-lg border px-3 text-[14px] font-semibold',
                    on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                  )}
                >
                  {SALE_PERIOD_LABELS[k]}
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <SectionTitle
          className="mb-2"
          aside={
            f.items.length > 0 && (
              <span className="num text-[12.5px] text-ink-3" data-testid="room-set-single">
                单点合计 {formatYuan(single)}
              </span>
            )
          }
        >
          套餐里的菜（{f.items.length} / {MAX_ROOM_SET_ITEMS}）
        </SectionTitle>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜菜名或拼音首字母加菜（二楼照卖的菜也能加）" aria-label="搜菜加进套餐" data-testid="room-set-search" />
        {found.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5" data-testid="room-set-found">
            {found.map((d) => (
              <Button key={d.id} size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => addItem(d.id)}>
                {d.name}
                <span className="num ml-1 text-ink-3">{centsToInput(d.price)}</span>
              </Button>
            ))}
          </div>
        )}
        {word && found.length === 0 && <p className="mt-2 text-[13px] text-ink-3">没有找到「{q.trim()}」（套餐不能放进套餐）</p>}
        <ol className="mt-3 divide-y divide-line rounded-lg border border-line" data-testid="room-set-items">
          {f.items.length === 0 && <li className="px-3 py-5 text-center text-[13px] text-ink-3">还没有菜</li>}
          {f.items.map((it, i) => {
            const d = byId.get(it.itemId);
            return (
              <li key={it.itemId} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2" data-testid={`room-set-item-${it.itemId}`}>
                <span className="num w-5 text-[12.5px] text-ink-3">{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">{d?.name ?? '（已删除的菜）'}</span>
                  <span className="text-[12px] text-ink-3">
                    {d ? `${d.stationName} · 单点 ${formatYuan(d.price)}` : ''}
                    {d && !d.active ? ' · 下架' : ''}
                  </span>
                </span>
                <QtyInput
                  value={it.quantity}
                  max={99}
                  onChange={(n) => set({ items: f.items.map((x) => (x.itemId === it.itemId ? { ...x, quantity: n } : x)) })}
                  onHint={setHint}
                  label={`${d?.name ?? ''} 的份数`}
                />
                <span className="flex gap-1">
                  <Button size="sm" variant="ghost" aria-label="往上挪" disabled={i === 0} onClick={() => move(i, -1)} icon={<ArrowUp className="size-4" />} />
                  <Button size="sm" variant="ghost" aria-label="往下挪" disabled={i === f.items.length - 1} onClick={() => move(i, 1)} icon={<ArrowDown className="size-4" />} />
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`移走 ${d?.name ?? ''}`}
                    onClick={() => set({ items: f.items.filter((x) => x.itemId !== it.itemId) })}
                    icon={<X className="size-4" />}
                  />
                </span>
              </li>
            );
          })}
        </ol>
      </section>

      {error && (
        <Notice tone="error" title="没有保存" data-testid="room-set-error">
          {error}
        </Notice>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" className="min-h-11" onClick={onCancel}>
          {dish ? '还原' : '取消'}
        </Button>
        <Button variant="primary" className="min-h-11 min-w-[112px]" loading={busy} disabled={!editable || !!waiting} onClick={() => void save()} data-testid="room-set-save">
          {dish ? '保存' : '新建'}
        </Button>
      </div>
    </Card>
  );
}
