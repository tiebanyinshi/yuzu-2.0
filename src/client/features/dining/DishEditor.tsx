// 菜品管理：新增 / 编辑一道菜（8.1.15，docs/DISHES_V8115.md 第 7 节）。
// 菜品 SKU 表第 3 批 3b（docs/DISH_SKU_MATRIX.md 第 3 节）：和菜品表同样的几格——菜名、分类（点单页的分类）、出餐时间（四个餐段）、
// 出餐位置（在用的位置与「其他包房」）、档口1 与同时出单档口；出品口跟着档口1 所属的那一处（档口1 没换照原来的），不再单独选；
// 价目分类不显示（原样带回，新菜按出品口给）。表里没有的照旧在这里设：档口时段、单位、做法、加料、套餐、水吧赠饮。
// 名称、档口、单位；售价（新增时定价，一道菜一个售价，3d SM11；以后改价走「改价」，要写原因）；
// 做法（点单时选了写进出品备注；8.1.17 起可以分组、设必选、加价，docs/DISHES_V8117.md 第 2 节）、
// 加料（另外的菜，点单时另起一行、备注「配 某菜」）、套餐内容（含哪几样、每样几份；8.1.17 起每一样可以标「可换」，
// 列出能换成哪几样与每份补的差价，docs/DISHES_V8117.md 第 7 节）。
// 保存带操作编号与打开时的版本：别人先改过会被拒绝；没收到结果的进「结果待确认」（8.1.16，dishPendingStore.ts）——
// 弹窗里列着那一笔，查回、按原内容重新提交（同一个编号）或确认作废之前不能再保存。

import { useMemo, useState, type ReactNode } from 'react';
import { CircleOff, Plus, Trash2, X } from 'lucide-react';
import { DINING_OUTLET_LABELS, groupsInUse, MAX_DINING_GROUP_NAME, outletDef, type DiningOutlet } from '@shared/dining';
import { MEAL_PERIOD_KEYS, type MealPeriodKey } from '@shared/dining-meals';
import {
  MAX_COMBO_ITEMS,
  DISH_MEDIA_LIMITS,
  DISH_PRICE_TIER,
  MAX_COMBO_SWAP_DIFF,
  MAX_COMBO_SWAPS,
  MAX_DISH_ADDONS,
  MAX_DISH_METHOD_GROUP_LENGTH,
  MAX_DISH_METHOD_GROUPS,
  MAX_DISH_METHOD_LENGTH,
  MAX_DISH_METHOD_PRICE,
  MAX_DISH_METHODS,
  MAX_DISH_NAME,
  MAX_DISH_SPEC,
  dishDraftText,
  plusYuan,
  pricesText,
  type DishBody,
  type DishMethodOption,
  type DishRow,
  type DishesBoard,
} from '@shared/dishes';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { QtyInput } from '../../components/QtyInput';
import { Button, Field, Input, MoneyInput, Notice, Options, Select } from '../../components/ui';
import { StatusChip } from './DishChips';
import { DishPendingNotice } from './DishPendingNotice';
import { pendingOf, useDishPending } from './dishPendingStore';
import { DishMealFields, drinkMealsHint, DishStationWindowsField, stationDraftOf, stationWindowsFromDraft, type StationWindowDraft } from './DishTimeFields';
import { DishPrintStationsField, printStationsFromDraft, type PrintStationDraft } from './DishPrintStationsField';
import { DishLocationsField, useDishLocZones } from './DishLocationsField';
import { DishFacts } from './DishFacts';
import type { SalePeriod } from '@shared/menu-rules';
import { useDiningOutlets } from './queries';
import { useDishSave } from './useDishSave';

/** 常用的做法，点一下加进去 */
const QUICK_METHODS = ['不辣', '微辣', '中辣', '特辣', '免葱', '免蒜', '免香菜', '去冰', '少冰', '热', '少糖', '无糖'];

interface Draft {
  name: string;
  /** 价目分类：不显示，编辑时原样带回；新菜空着（服务端按出品口给） */
  category: string;
  /** 点单分类（表里的「分类」）；果吧不分类 */
  group: string;
  stationId: number | null;
  /** 菜的图在 Design → 电子菜单 → 菜品图文里改（店主 2026-12-14 MU3）：这里不显示，保存时原样带回 */
  imageId: number | null;
  /** 中文单位（份、例，MU33：小票、出品单要用） */
  unit: string;
  /** 基础规格/容量（如 550ml、330ml/瓶；店主 2027-01-02，迁移 1207） */
  spec: string;
  /** 售价（元）：一道菜一个售价（3d，SM11），新建时填 */
  price: string;
  active: boolean;
  /** 做法（8.1.17：所在的组、加价——加价是输入框里的元） */
  methods: { name: string; group: string; price: string }[];
  groups: { name: string; required: boolean }[];
  addons: number[];
  /** 套餐内容（8.1.17：可换的、能换成哪几样，差价是输入框里的元） */
  combo: { itemId: number; quantity: number; swappable: boolean; swaps: { itemId: number; diff: string }[] }[];
  /** 8.1.39：档口时段（输入框里的「11:00」） */
  station: StationWindowDraft[];
  /** 同时出单档口（店主 2026-12-14，TS7） */
  prints: PrintStationDraft[];
  /** 出餐时间：勾的餐段（四个都勾为全天）；原来按自定钟点卖的按重叠的餐段先勾上，保存时改成按餐段 */
  meals: MealPeriodKey[];
  /** 出餐位置：勾了的在用的位置、「其他包房」；null 为新菜还没动过（跟着出品口按默认勾） */
  loc: { zones: number[]; rooms: boolean } | null;
  /** 参与水吧赠送（店主 2026-12-13 WG5）：只有水吧的菜显示，默认参与 */
  waterGift: boolean;
}

/** 交上去的出餐时间：四个都勾是全天 */
export const periodsOf = (meals: readonly MealPeriodKey[]): SalePeriod[] => (meals.length === MEAL_PERIOD_KEYS.length ? ['all'] : [...meals]);

/** 按餐段卖的菜勾的几个餐段（全天为四个都勾）；自定钟点的为 null */
export const mealsOfPeriods = (periods: readonly SalePeriod[] | null | undefined): MealPeriodKey[] | null =>
  periods && periods.length ? (periods.includes('all') ? [...MEAL_PERIOD_KEYS] : MEAL_PERIOD_KEYS.filter((k) => periods.includes(k))) : null;

const emptyDraft = (): Draft => ({
  name: '',
  category: '',
  group: '',
  stationId: null,
  imageId: null,
  unit: '',
  spec: '',
  price: '',
  active: true,
  methods: [],
  groups: [],
  addons: [],
  combo: [],
  station: [],
  prints: [],
  meals: [...MEAL_PERIOD_KEYS],
  loc: null,
  waterGift: true,
});

const draftOf = (d: DishRow): Draft => ({
  name: d.name,
  category: d.category,
  group: d.group,
  stationId: d.stationId,
  imageId: d.imageId,
  unit: d.unit ?? '',
  spec: d.spec ?? '',
  price: '',
  active: d.active,
  methods: d.methodOptions.map((m) => ({ name: m.name, group: m.group, price: m.price ? centsToInput(m.price) : '' })),
  groups: d.methodGroups.map((g) => ({ ...g })),
  addons: d.addons.map((a) => a.itemId),
  combo: d.combo.map((c) => ({
    itemId: c.itemId,
    quantity: c.quantity,
    swappable: c.swappable,
    swaps: c.swaps.map((w) => ({ itemId: w.itemId, diff: w.priceDiff ? centsToInput(w.priceDiff) : '' })),
  })),
  station: stationDraftOf(d.stationWindows),
  prints: (d.printStations ?? []).map((p) => ({ stationId: p.stationId, task: p.task })),
  meals: mealsOfPeriods(d.salePeriods) ?? [...(d.sheet?.meals ?? MEAL_PERIOD_KEYS)],
  loc: d.sheet ? { zones: [...d.sheet.zones], rooms: d.sheet.rooms } : null,
  waterGift: d.waterGift ?? true,
});

export function DishEditor({
  target,
  board,
  outlets,
  onClose,
  onSaved,
  onRejected,
  onDelete,
}: {
  target: DishRow | 'new' | null;
  board: DishesBoard;
  /** 这位员工能维护的出品口 */
  outlets: DiningOutlet[];
  onClose: () => void;
  onSaved: (dish: DishRow, created: boolean) => void;
  /** 服务端明确拒绝了（别人先改过、重名……）：外面把菜品表刷新一下，关掉重新打开看到的就是最新的 */
  onRejected: () => void;
  /** 删除这道菜（8.1.17 BW10：下架并从菜品表隐藏）：外面问一句再删 */
  onDelete?: (dish: DishRow) => void;
}) {
  const dish = target && target !== 'new' ? target : null;
  // 点单分类的名单（菜品表定，SM6）：分类那一格的提示
  const outletDefs = useDiningOutlets();
  const [f, setF] = useState<Draft>(() => emptyDraft());
  const [method, setMethod] = useState('');
  const [groupName, setGroupName] = useState('');
  const { busy, error, setError, reset, saveDish } = useDishSave(onRejected);
  const [qtyHint, setQtyHint] = useState<string | null>(null);
  // 这道菜（新增：任何一笔新增）上一笔保存的结果待确认：处理好之前不能再保存
  const waiting = pendingOf(useDishPending(), dish ? 'update' : 'create', dish?.id ?? null);
  useResetOnOpen(
    target !== null,
    () => {
      setF(dish ? draftOf(dish) : emptyDraft());
      setMethod('');
      setGroupName('');
      reset();
      setQtyHint(null);
    },
    [dish?.id ?? 'new'],
  );
  const set = (patch: Partial<Draft>) => {
    setF((cur) => ({ ...cur, ...patch }));
    setError(null);
  };

  const byId = useMemo(() => new Map(board.dishes.map((d) => [d.id, d])), [board.dishes]);
  // 能当加料、放进套餐的：别的菜，自己不是套餐
  const candidates = useMemo(() => board.dishes.filter((d) => d.id !== dish?.id && d.combo.length === 0), [board.dishes, dish?.id]);
  const stations = board.stations.filter((s) => s.active || s.id === dish?.stationId);
  // 出品口跟着档口1 所属的那一处（SM1）；档口1 没换的照这道菜原来的（SM13：原来就挂在别处档口上的菜不挪）
  const outlet: DiningOutlet | null = f.stationId === null ? null : dish && f.stationId === dish.stationId ? dish.outlet : (board.stations.find((s) => s.id === f.stationId)?.outlet ?? 'restaurant');
  // 分类那一格的提示：只列还有在售的菜用的（没有菜用的分类自动消失，第 4.2 节；名单等下一次加分类、上传时才去掉），加上这道菜原来的
  const groups = outlet && outlet !== 'fruit' ? groupsInUse(outletDef(outlet, outletDefs).groups, board.dishes, outlet, dish ? [dish.group] : []) : [];
  // 出餐位置：在用的位置（叫「其他包房」的那个分区合进最后一列，SM27）；新菜没动过的按出品口的默认勾
  const { locZones, locDefault } = useDishLocZones(board);
  const loc = f.loc ?? (outlet ? locDefault(outlet) : null);
  // 原来按自定钟点卖的菜：出餐时间按重叠的餐段先勾上，保存以后改成按餐段卖（自定钟点删了，第 4.5 节）
  const clockOnly = dish !== null && mealsOfPeriods(dish.salePeriods) === null && (dish.saleWindows ?? []).length > 0;
  // 已经当了别人的加料、进了别的套餐的菜不能再做成套餐
  const comboBlocked = dish && dish.usedBy.length > 0 ? `这道菜已经是${dish.usedBy.join('、')}，不能再做成套餐。` : null;

  const addMethod = (raw: string) => {
    const m = raw.trim();
    if (!m) return;
    if (m.length > MAX_DISH_METHOD_LENGTH) return setError(`一种做法最多 ${MAX_DISH_METHOD_LENGTH} 个字`);
    if (/[，,、;；/\s+＋:：]/.test(m)) return setError('一种做法写一个，不要带逗号、顿号、斜杠、冒号、加号或空格');
    if (f.methods.some((x) => x.name === m)) return setMethod('');
    if (f.methods.length >= MAX_DISH_METHODS) return setError(`一道菜最多 ${MAX_DISH_METHODS} 种做法`);
    set({ methods: [...f.methods, { name: m, group: '', price: '' }] });
    setMethod('');
  };
  /** 做法分组（8.1.17）：同一组点单时只能选一个；必选的组不选不能下单 */
  const addGroup = (raw: string) => {
    const g = raw.trim();
    if (!g) return;
    if (g.length > MAX_DISH_METHOD_GROUP_LENGTH) return setError(`组名最多 ${MAX_DISH_METHOD_GROUP_LENGTH} 个字`);
    if (/[，,、;；/\s+＋:：（）()]/.test(g)) return setError('组名里不要带标点、括号或空格');
    if (f.groups.some((x) => x.name === g)) return setGroupName('');
    if (f.groups.length >= MAX_DISH_METHOD_GROUPS) return setError(`做法最多分 ${MAX_DISH_METHOD_GROUPS} 组`);
    set({ groups: [...f.groups, { name: g, required: false }] });
    setGroupName('');
  };
  const setMethodAt = (name: string, patch: Partial<Draft['methods'][number]>) => set({ methods: f.methods.map((m) => (m.name === name ? { ...m, ...patch } : m)) });

  const save = async () => {
    const name = f.name.trim();
    if (!name) return setError('请填写菜名');
    if (f.stationId === null || outlet === null) return setError('请选择档口1（主档口）');
    const group = outlet === 'fruit' ? '' : f.group.trim();
    if (outlet !== 'fruit' && !group) return setError(`${DINING_OUTLET_LABELS[outlet]}的菜要填分类（点单页的分类）`);
    if (f.meals.length === 0) return setError('出餐时间至少勾一个');
    if (loc && loc.zones.length === 0 && !loc.rooms) return setError('出餐位置至少勾一个');
    const methods: DishMethodOption[] = [];
    for (const m of f.methods) {
      const price = m.price.trim() ? parseYuan(m.price) : 0;
      if (price === null || price > MAX_DISH_METHOD_PRICE) return setError(`做法「${m.name}」的加价「${m.price}」不对（最多 ${formatYuan(MAX_DISH_METHOD_PRICE)}）`);
      methods.push({ name: m.name, group: f.groups.some((g) => g.name === m.group) ? m.group : '', price });
    }
    const empty = f.groups.find((g) => !methods.some((m) => m.group === g.name));
    if (empty) return setError(`做法的组「${empty.name}」里还没有做法：给它选几种做法，或者把这一组去掉`);
    // 套餐（8.1.17）：可换的至少能换成一样；差价是每份套餐补的钱
    const combo: DishBody['combo'] = [];
    for (const c of f.combo) {
      const partName = byId.get(c.itemId)?.name ?? '这一样';
      if (c.swappable && c.swaps.length === 0) return setError(`套餐里的「${partName}」标了可换：请加上能换成的菜，或者取消「可换」`);
      const swaps: { itemId: number; priceDiff: number }[] = [];
      for (const w of c.swappable ? c.swaps : []) {
        const diff = w.diff.trim() ? parseYuan(w.diff) : 0;
        if (diff === null || diff > MAX_COMBO_SWAP_DIFF) return setError(`「${partName}」换成「${byId.get(w.itemId)?.name ?? ''}」的差价「${w.diff}」不对（最多 ${formatYuan(MAX_COMBO_SWAP_DIFF)}）`);
        swaps.push({ itemId: w.itemId, priceDiff: diff });
      }
      combo.push({ itemId: c.itemId, quantity: c.quantity, swappable: c.swappable, swaps });
    }
    const stationWindows = stationWindowsFromDraft(f.station);
    if (typeof stationWindows === 'string') return setError(stationWindows);
    // 升级前的服务端没有同时出单档口、读回来没带的不交（与水吧赠送同一个做法）
    const sendPrints = !dish || dish.printStations !== undefined;
    const prints = sendPrints ? printStationsFromDraft(f.prints, f.stationId, (id) => board.stations.find((s) => s.id === id)?.name ?? '') : [];
    if (typeof prints === 'string') return setError(prints);
    const body: DishBody = {
      stationWindows,
      salePeriods: periodsOf(f.meals),
      name,
      category: f.category,
      group,
      stationId: f.stationId,
      imageId: f.imageId,
      unit: f.unit.trim(),
      spec: f.spec.trim(),
      methods,
      methodGroups: f.groups,
      addons: f.addons,
      combo,
      // 读回来没带表里那一行的（删除了的菜）不交出餐位置，免得把没显示过的写回去
      ...(loc ? { locations: loc } : {}),
      ...(sendPrints ? { printStations: prints } : {}),
      // 升级前的服务端没有这一项、读回来没带的不交（免得把没显示过的设置写回去）
      ...(dish && dish.waterGift === undefined ? {} : { waterGift: f.waterGift }),
    };
    let extra: Record<string, unknown>;
    if (dish) extra = { rev: dish.rev };
    else {
      const text = f.price.trim();
      const freeFruitAllowed = outlet === 'fruit' && Boolean(board.fruitFree);
      if (!text && !freeFruitAllowed) return setError('请填写售价');
      const cents = !text && freeFruitAllowed ? 0 : parseYuan(text);
      if (cents === null || (freeFruitAllowed ? cents < 0 : cents <= 0)) return setError(`售价「${text}」不是有效的金额`);
      // 一道菜一个售价，记在价目的「标准」那一档（字段名照旧）；果吧免费供应填 0 或留空时交 0，由服务端按名义价落库并在下单时自动免单
      extra = { prices: { [DISH_PRICE_TIER]: cents }, active: f.active };
    }
    if (waiting) return;
    await saveDish(dish, body, extra, dish ? `编辑「${dish.name}」` : `新增「${name}」`, onSaved);
  };

  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      title={dish ? `编辑菜品 · ${dish.name}` : '新增菜品'}
      description={dish ? '和菜品表同样的几格：分类、出餐时间、出餐位置、档口；改价、上下架在菜品表里另点。' : '和菜品表的一行一样：建好以后点单页、商品库里都有它，SKU 编码由商品库发。'}
      width="max-w-2xl"
      footer={
        <>
          {dish && onDelete && (
            <Button variant="danger" className="mr-auto min-h-11" icon={<Trash2 className="size-4" />} disabled={busy} onClick={() => onDelete(dish)} data-testid="dish-delete">
              删除
            </Button>
          )}
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" className="min-h-11 min-w-[112px]" loading={busy} disabled={!!waiting} onClick={() => void save()} data-testid="dish-save">
            {dish ? '保存' : '新增'}
          </Button>
        </>
      }
    >
      <div className="space-y-5" data-testid="dish-editor">
        {waiting && <DishPendingNotice op={waiting} onApplied={(saved) => (saved ? onSaved(saved, !dish) : onRejected())} onAbandoned={onRejected} />}
        {/* 2026-12-11：导入的草稿——小类、出品档口、分区看一遍、保存就算补齐；价格要在菜品表里改价 */}
        {dish?.draft && (
          <Notice tone="warning" title={`这道菜是导入的${dishDraftText(dish.draft)}`} data-testid="dish-editor-draft">
            {dish.draft.some((f) => f !== '价格') ? '把分类、档口、出餐时间、出餐位置看一遍，点「保存」就算补齐。' : ''}
            {dish.draft.includes('价格') ? '价格在菜品表里点「改价」定。' : ''}补齐以后才能上架。
          </Notice>
        )}
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="菜名" htmlFor="dish-name" className="sm:col-span-2">
            <Input id="dish-name" value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={MAX_DISH_NAME} placeholder="例如 牛肉面" data-autofocus data-testid="dish-name" />
          </Field>
          <Field
            label="档口1（主档口）"
            htmlFor="dish-station"
            hint={outlet ? `出品单打到这个档口；这道菜跟着它算${DINING_OUTLET_LABELS[outlet]}的菜` : '出品单打到这个档口；菜跟着它属于餐厅、水吧还是果吧'}
          >
            <Select id="dish-station" className="min-h-11" value={f.stationId ?? ''} onChange={(e) => set({ stationId: e.target.value ? Number(e.target.value) : null })} data-testid="dish-station">
              <option value="">请选择</option>
              {stations.map((s) => {
                const own = s.id === dish?.stationId;
                const denied = !own && s.outlet !== undefined && !outlets.includes(s.outlet);
                return (
                  <option key={s.id} value={s.id} disabled={denied}>
                    {s.name}
                    {s.active ? '' : '（已停用）'}
                    {denied ? '（没有这一处的权限）' : ''}
                  </option>
                );
              })}
            </Select>
          </Field>
          <Field label="分类" htmlFor="dish-group" hint={outlet === 'fruit' ? '果吧不分类' : '点单页上的分类；写一个新的就多一个分类'}>
            <Input
              id="dish-group"
              value={outlet === 'fruit' ? '' : f.group}
              onChange={(e) => set({ group: e.target.value })}
              maxLength={MAX_DINING_GROUP_NAME}
              list="dish-groups"
              disabled={outlet === null || outlet === 'fruit'}
              placeholder={outlet === null ? '先选档口1' : outlet === 'fruit' ? '不用填' : groups[0] ? `例如 ${groups[0]}` : ''}
              data-testid="dish-group"
            />
            <datalist id="dish-groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Field>
          {(!dish || dish.printStations !== undefined) && (
            <div className="sm:col-span-2">
              <DishPrintStationsField rows={f.prints} stations={board.stations} mainStationId={f.stationId} onChange={(prints) => set({ prints })} />
            </div>
          )}
          <Field label="单位" htmlFor="dish-unit" hint="选填：份、例、杯……只在餐桌平板上显示，小票、出品单上没有；平板上的英文在 Design → 电子菜单 → 菜品图文">
            <Input id="dish-unit" value={f.unit} onChange={(e) => set({ unit: e.target.value })} maxLength={DISH_MEDIA_LIMITS.unit} className="w-28" data-testid="dish-unit" />
          </Field>
          <Field label="规格 / 容量" htmlFor="dish-spec" hint="选填：如 550ml、330ml/瓶、约500g">
            <Input id="dish-spec" value={f.spec} onChange={(e) => set({ spec: e.target.value })} maxLength={MAX_DISH_SPEC} placeholder="选填，例如 550ml" data-testid="dish-spec" />
          </Field>
        </section>

        <Section title="售价" hint="一道菜一个售价。大份小份、大杯小杯这类在下面的「做法」里设一组必选的做法、各带加价。">
          {dish ? (
            <p className="rounded-md bg-paper-2 px-3 py-2.5 text-[16px]" data-testid="dish-prices-now">
              <b className="num">{pricesText(dish.prices)}</b>
              <span className="ml-2 text-[12.5px] text-ink-3">改价请在菜品表里点「改价」（要写原因，留改价记录）</span>
            </p>
          ) : (
            <>
              <Field label="售价" htmlFor="dish-price" hint={outlet === 'fruit' && board.fruitFree ? '本店已开启「果吧免费供应」，下单自动免单实收 ¥0.00；此处可留空或填 0。' : undefined}>
                <MoneyInput
                  id="dish-price"
                  value={f.price}
                  onChange={(e) => set({ price: e.target.value })}
                  placeholder={outlet === 'fruit' && board.fruitFree ? '留空或 0（免费）' : '必填'}
                  className="w-40"
                  data-testid="dish-price-input"
                />
              </Field>
              <label className="mt-3 inline-flex min-h-11 items-center gap-2 text-[13.5px] font-semibold text-ink-2">
                <input type="checkbox" className="size-4" checked={f.active} onChange={(e) => set({ active: e.target.checked })} data-testid="dish-active" />
                建好就上架（不勾的先放着，以后在菜品表里点「上架」）
              </label>
            </>
          )}
        </Section>

        <Section
          title={`做法 ${f.methods.length ? f.methods.length : ''}`}
          hint="点单时选了写进出品单的口味备注，例如「微辣，免葱」。可以分组（同一组只能选一个，组可以设必选），可以加价（按份加在这道菜的单价上，账单上写「特辣 +¥2」）。"
        >
          <div className="flex flex-wrap items-center gap-1.5" data-testid="dish-method-groups">
            <span className="text-[13px] font-semibold text-ink-2">分组：</span>
            {f.groups.length === 0 && <span className="text-[13px] text-ink-3">不分组（都可以多选）</span>}
            {f.groups.map((g) => (
              <span key={g.name} className="inline-flex h-11 items-center gap-1 rounded-full bg-lake-soft pr-1 pl-3 text-[13.5px] font-semibold text-lake" data-testid={`dish-group-${g.name}`}>
                {g.name}
                <label className="ml-1 inline-flex h-9 items-center gap-1 rounded-full px-1.5 text-[13px] font-semibold">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={g.required}
                    onChange={(e) => set({ groups: f.groups.map((x) => (x.name === g.name ? { ...x, required: e.target.checked } : x)) })}
                    data-testid={`dish-group-required-${g.name}`}
                  />
                  必选
                </label>
                <button
                  type="button"
                  aria-label={`去掉做法的组 ${g.name}`}
                  title={`去掉这一组（组里的做法改成不分组）`}
                  onClick={() => set({ groups: f.groups.filter((x) => x.name !== g.name), methods: f.methods.map((m) => (m.group === g.name ? { ...m, group: '' } : m)) })}
                  className="tap relative flex size-9 items-center justify-center rounded-full hover:bg-lake/10"
                >
                  <X className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              addGroup(groupName);
            }}
          >
            <Input
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              maxLength={MAX_DISH_METHOD_GROUP_LENGTH}
              placeholder="加一组，例如 辣度、冰量"
              aria-label="做法的组名"
              data-testid="dish-group-input"
            />
            <Button type="submit" className="min-h-11 shrink-0" icon={<Plus className="size-4" />} disabled={!groupName.trim()} data-testid="dish-group-add">
              加一组
            </Button>
          </form>
          <ul className="mt-3 space-y-1.5" data-testid="dish-methods">
            {f.methods.length === 0 && <li className="text-[13px] text-ink-3">还没有做法</li>}
            {f.methods.map((m) => (
              <li key={m.name} className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-1.5" data-testid={`dish-method-${m.name}`}>
                <span className="min-w-0 flex-1 basis-20 truncate text-[15px] font-semibold">{m.name}</span>
                <Select
                  className="min-h-11 w-32"
                  fullWidth={false}
                  value={m.group}
                  onChange={(e) => setMethodAt(m.name, { group: e.target.value })}
                  aria-label={`${m.name} 在哪一组`}
                  data-testid={`dish-method-group-${m.name}`}
                >
                  <option value="">不分组</option>
                  <Options of={f.groups} value={(g) => g.name} label={(g) => g.name} />
                </Select>
                <span className="w-28">
                  <MoneyInput
                    value={m.price}
                    onChange={(e) => setMethodAt(m.name, { price: e.target.value })}
                    placeholder="不加钱"
                    aria-label={`${m.name} 加价（元）`}
                    data-testid={`dish-method-price-${m.name}`}
                  />
                </span>
                {parseYuan(m.price) ? <span className="num text-[13px] font-semibold text-ember-deep">{plusYuan(parseYuan(m.price)!)}</span> : null}
                <RemoveButton label={`去掉做法 ${m.name}`} onClick={() => set({ methods: f.methods.filter((x) => x.name !== m.name) })} />
              </li>
            ))}
          </ul>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              addMethod(method);
            }}
          >
            <Input value={method} onChange={(e) => setMethod(e.target.value)} maxLength={MAX_DISH_METHOD_LENGTH} placeholder="写一种做法，回车加上" aria-label="做法" data-testid="dish-method-input" />
            <Button type="submit" className="min-h-11" icon={<Plus className="size-4" />} disabled={!method.trim()} data-testid="dish-method-add">
              加上
            </Button>
          </form>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {QUICK_METHODS.filter((m) => !f.methods.some((x) => x.name === m)).map((m) => (
              <button key={m} type="button" className="tap relative h-9 rounded-full bg-paper-2 px-3 text-[12.5px] font-semibold text-ink-3 hover:text-ink" onClick={() => addMethod(m)}>
                + {m}
              </button>
            ))}
          </div>
        </Section>

        <Section title="出餐时间" hint="和菜品表的四格一样：勾卖的餐段，时间跟着「餐饮设置 → 餐段」走。">
          {clockOnly && (
            <Notice tone="warning" title="这道菜原来按自定钟点卖" data-testid="dish-clock-only">
              自定钟点不再用了：先按重叠的餐段勾上，看一遍再保存，保存以后按勾的餐段卖。
            </Notice>
          )}
          <DishMealFields meals={f.meals} mealPeriods={board.mealPeriods} outlet={outlet} barHours={board.barHours} onChange={(meals) => set({ meals })} />
          {drinkMealsHint(outlet, f.group, f.meals) && <Notice tone="warning" className="mt-2" title="这道酒水没有勾全四个餐段，别的时间点不了；要全天卖请四个都勾" data-testid="dish-drink-meals" />}
        </Section>

        <Section title="出餐位置" hint="和菜品表的出餐位置那几列一样：勾了的位置能点；自助位置勾了的免费，餐厅的酒水除外（照原价记客人手牌）；「其他包房」是房态中心的房间（康美房、休息房、客房）。">
          {loc === null || outlet === null ? (
            <p className="text-[13px] text-ink-3">先选档口1：没动过的按这一处的默认勾。</p>
          ) : (
            <DishLocationsField loc={loc} locZones={locZones} slot={{ outlet, group: f.group.trim() }} onChange={(next) => set({ loc: next })} />
          )}
        </Section>

        <Section title="档口时段" hint="不在菜品表里：某段时间换到另一个档口出（例如夜里到宵夜档），要改就在这里改。">
          <DishStationWindowsField station={f.station} stations={board.stations} onChange={(station) => set({ station })} />
        </Section>

        {outlet === 'water' && (
          <Section title="水吧赠饮" hint="门票客人（免票的除外）入场后第一杯免，之后每隔几小时（「餐饮规则」里设，默认 2 小时）再免一杯；勾上的饮品才算。">
            <button
              type="button"
              aria-pressed={f.waterGift}
              onClick={() => set({ waterGift: !f.waterGift })}
              className={cn(
                'tap relative flex min-h-11 items-center gap-2 rounded-lg border px-3 text-[14px] font-semibold',
                f.waterGift ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2 hover:border-line-strong',
              )}
              data-testid="dish-water-gift"
            >
              {f.waterGift ? '参与水吧赠送' : '不参与水吧赠送'}
            </button>
          </Section>
        )}

        <Section title={`加料 ${f.addons.length ? f.addons.length : ''}`} hint="另外的菜（各有各的价、沽清、档口）。点单时另起一行，出品单上写「配 这道菜」。">
          <ul className="space-y-1.5" data-testid="dish-addons">
            {f.addons.map((id) => {
              const a = byId.get(id);
              return (
                <li key={id} className="flex min-h-11 items-center gap-2 rounded-md border border-line px-3">
                  <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{a?.name ?? '已经不是菜品'}</span>
                  {a && <span className="num text-[16px] font-semibold text-ink-2">+{formatYuan(a.price)}</span>}
                  {a && !a.active && (
                    <StatusChip tone="neutral" icon={<CircleOff />}>
                      已下架
                    </StatusChip>
                  )}
                  <RemoveButton label={`去掉加料 ${a?.name ?? ''}`} onClick={() => set({ addons: f.addons.filter((x) => x !== id) })} />
                </li>
              );
            })}
          </ul>
          {f.addons.length < MAX_DISH_ADDONS && (
            <DishPicker candidates={candidates.filter((d) => !f.addons.includes(d.id))} placeholder="搜菜名，加一种料" testId="dish-addon" onPick={(d) => set({ addons: [...f.addons, d.id] })} />
          )}
        </Section>

        <Section
          title={`套餐内容 ${f.combo.length ? f.combo.length : ''}`}
          hint="填了就是套餐：下单一行、按这道菜自己的价，出品单上列出含的几样；每一样在自己的档口出、扣自己的沽清与用料。标了「可换」的点单时可以换成列出的菜（补差价的加在这一行上）。"
        >
          {comboBlocked ? (
            <p className="text-[13px] text-ink-3" data-testid="dish-combo-blocked">
              {comboBlocked}
            </p>
          ) : (
            <>
              <ul className="space-y-1.5" data-testid="dish-combo">
                {f.combo.map((c) => {
                  const it = byId.get(c.itemId);
                  const name = it?.name ?? '这一样';
                  const patch = (p: Partial<Draft['combo'][number]>) => set({ combo: f.combo.map((x) => (x.itemId === c.itemId ? { ...x, ...p } : x)) });
                  return (
                    <li key={c.itemId} className="rounded-md border border-line px-3 py-1" data-testid={`dish-combo-part-${name}`}>
                      <div className="flex min-h-11 flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 basis-24 truncate text-[15px] font-semibold">{it?.name ?? '已经不是菜品'}</span>
                        {it && !it.active && (
                          <StatusChip tone="neutral" icon={<CircleOff />}>
                            已下架
                          </StatusChip>
                        )}
                        <span className="text-[13px] text-ink-3">×</span>
                        <QtyInput
                          value={c.quantity}
                          onChange={(n) => patch({ quantity: n })}
                          onHint={setQtyHint}
                          label={`${name} 每份套餐含几份`}
                          className="h-9 w-11 rounded-md border border-line-strong text-[15px]"
                          testId={`dish-combo-qty-${it?.name ?? c.itemId}`}
                        />
                        {/* 8.1.17（BW7）：点单时能不能换成别的 */}
                        <label className="inline-flex h-11 items-center gap-1.5 px-1 text-[13.5px] font-semibold text-ink-2">
                          <input type="checkbox" className="size-4" checked={c.swappable} onChange={(e) => patch({ swappable: e.target.checked })} data-testid={`dish-combo-swappable-${name}`} />
                          可换
                        </label>
                        <RemoveButton label={`去掉 ${it?.name ?? ''}`} onClick={() => set({ combo: f.combo.filter((x) => x.itemId !== c.itemId) })} />
                      </div>
                      {c.swappable && (
                        <div className="mb-1.5 ml-2 border-l-2 border-line pl-3" data-testid={`dish-combo-swaps-${name}`}>
                          <p className="text-[12.5px] text-ink-3">点单时可以换成（每份套餐补的差价，空着 = 同价）：</p>
                          <ul className="mt-1 space-y-1">
                            {c.swaps.map((w) => {
                              const to = byId.get(w.itemId);
                              return (
                                <li key={w.itemId} className="flex min-h-11 flex-wrap items-center gap-2" data-testid={`dish-combo-swap-${name}-${to?.name ?? w.itemId}`}>
                                  <span className="min-w-0 flex-1 basis-20 truncate text-[14.5px] font-semibold">{to?.name ?? '已经不是菜品'}</span>
                                  {to && !to.active && (
                                    <StatusChip tone="neutral" icon={<CircleOff />}>
                                      已下架
                                    </StatusChip>
                                  )}
                                  <span className="w-28">
                                    <MoneyInput
                                      value={w.diff}
                                      onChange={(e) => patch({ swaps: c.swaps.map((x) => (x.itemId === w.itemId ? { ...x, diff: e.target.value } : x)) })}
                                      placeholder="同价"
                                      aria-label={`${name} 换成 ${to?.name ?? ''} 补差价（元）`}
                                      data-testid={`dish-combo-swap-diff-${name}-${to?.name ?? w.itemId}`}
                                    />
                                  </span>
                                  <RemoveButton label={`不能换成 ${to?.name ?? ''}`} onClick={() => patch({ swaps: c.swaps.filter((x) => x.itemId !== w.itemId) })} />
                                </li>
                              );
                            })}
                          </ul>
                          {c.swaps.length < MAX_COMBO_SWAPS && (
                            <DishPicker
                              candidates={candidates.filter((d) => d.id !== c.itemId && !c.swaps.some((w) => w.itemId === d.id))}
                              placeholder={`搜菜名，${name}可以换成什么`}
                              testId={`dish-combo-swap-${name}`}
                              onPick={(d) => patch({ swaps: [...c.swaps, { itemId: d.id, diff: '' }] })}
                            />
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {qtyHint && (
                <p className="mt-1 text-[12.5px] font-semibold text-clay" role="status">
                  {qtyHint}
                </p>
              )}
              {f.combo.length < MAX_COMBO_ITEMS && (
                <DishPicker
                  candidates={candidates.filter((d) => !f.combo.some((c) => c.itemId === d.id))}
                  placeholder="搜菜名，加进套餐"
                  testId="dish-combo"
                  onPick={(d) => set({ combo: [...f.combo, { itemId: d.id, quantity: 1, swappable: false, swaps: [] }] })}
                />
              )}
            </>
          )}
        </Section>

        {dish && <DishFacts dish={dish} />}

        {error && <Notice tone="error" title={error} data-testid="dish-editor-error" />}
      </div>
    </Dialog>
  );
}

export function Section({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-4">
      <h3 className="text-[14px] font-bold text-ink">{title}</h3>
      <p className="mt-0.5 mb-2.5 text-[12.5px] leading-relaxed text-ink-3">{hint}</p>
      {children}
    </section>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-clay">
      <Trash2 className="size-4" />
    </button>
  );
}

/** 从菜品里挑一道：打字筛，点一下选上（最多列 6 道，没打字时列前 6 道） */
function DishPicker({ candidates, placeholder, testId, onPick }: { candidates: DishRow[]; placeholder: string; testId: string; onPick: (d: DishRow) => void }) {
  const [q, setQ] = useState('');
  const hits = candidates.filter((d) => d.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 6);
  return (
    <div className="mt-2">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} maxLength={MAX_DISH_NAME} aria-label={placeholder} data-testid={`${testId}-search`} />
      {candidates.length === 0 ? (
        <p className="mt-1.5 text-[12.5px] text-ink-3">没有可以选的菜了（套餐不能选进来）。</p>
      ) : hits.length === 0 ? (
        <p className="mt-1.5 text-[12.5px] text-ink-3">没有叫这个名字的菜。</p>
      ) : (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {hits.map((d) => (
            <button
              key={d.id}
              type="button"
              className="inline-flex h-11 items-center gap-1.5 rounded-md border border-line bg-card px-3 text-[15px] font-semibold text-ink-2 hover:border-pine"
              onClick={() => {
                onPick(d);
                setQ('');
              }}
              data-testid={`${testId}-pick-${d.name}`}
            >
              <Plus className="size-3.5" />
              {d.name}
              <span className="num text-[16px] font-normal text-ink-3">{formatYuan(d.price)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
