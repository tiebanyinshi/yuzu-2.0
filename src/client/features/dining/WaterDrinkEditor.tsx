// 水吧饮品的编辑弹窗（店主 2026-12-15，2027-01-02 全面升级规格与自定义标签，docs/WATER_DRINKS.md）：
//   · 基本信息：饮品名称、档口（只列水吧的档口）、分类、售价（新增时）、单位（默认「杯」）、基础规格/容量（如 550ml）；
//   · 温度和糖度：保留「/」写法输入框与常用组合，新增单选项快捷点选胶囊（如仅热饮直接点一下「热」）；
//     填了的必选组默认选第一个，只有 1 项（热、冰沙、无糖）时点单自动带上并印在杯贴，不再多弹一次；
//   · 自定义规格与制作标签：支持添加自定义单选规格组（杯型、奶底、茶底、浓度、奶油顶或任意自填组名，可设必选与加价）
//     以及可多选的自定义制作标签（去奶盖、不要吸管、双份浓缩+5 等），全部落到现有做法模型，兼容点单、出品单与杯贴；
//   · 不设套餐、不新增小料（老饮品原有的加料照留，不要了点「去掉」）；档口时段、同时出单档口不显示、不改；
//   · 保存照菜品维护的老办法：带操作编号与打开时的版本，没收到结果的进「结果待确认」（dishPendingStore）。

import { useMemo, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { groupsInUse, MAX_DINING_GROUP_NAME, outletDef } from '@shared/dining';
import { MEAL_PERIOD_KEYS, type MealPeriodKey } from '@shared/dining-meals';
import {
  DISH_MEDIA_LIMITS,
  DISH_PRICE_TIER,
  MAX_DISH_METHOD_GROUP_LENGTH,
  MAX_DISH_METHOD_GROUPS,
  MAX_DISH_NAME,
  MAX_DISH_SPEC,
  dishDraftText,
  plusYuan,
  pricesText,
  type DishBody,
  type DishMethodGroup,
  type DishMethodOption,
  type DishRow,
  type DishesBoard,
} from '@shared/dishes';
import { parseYuan } from '@shared/money';
import {
  isWaterGroup,
  mergeWater,
  parseWaterChoices,
  splitWater,
  toggleWaterChoice,
  WATER_CUSTOM_GROUP_TEMPLATES,
  WATER_FIELDS,
  WATER_GROUP,
  WATER_OPTION_CHIPS,
  WATER_SPEC_PRESETS,
  WATER_TAG_CHIPS,
  waterChoicesText,
  waterPresetsOf,
  waterTextOf,
  type WaterField,
} from '@shared/water-drinks';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Field, Input, MoneyInput, Notice, Options, Select } from '../../components/ui';
import { mealsOfPeriods, periodsOf, Section } from './DishEditor';
import { DishLocationsField, useDishLocZones, type DishLocDraft } from './DishLocationsField';
import { DishPendingNotice } from './DishPendingNotice';
import { pendingOf, useDishPending } from './dishPendingStore';
import { DishMealFields } from './DishTimeFields';
import { DishFacts } from './DishFacts';
import { useDiningOutlets } from './queries';
import { useDishSave } from './useDishSave';

/** 水吧饮品默认的单位 */
const DRINK_UNIT = '杯';
const BAD_GROUP_NAME = /[，,、;；/\s+＋:：（）()]/;

/** 这道菜打开水吧饮品弹窗：水吧的菜，不是套餐（套餐还在通用编辑框里改） */
export const isWaterDrink = (d: DishRow): boolean => d.outlet === 'water' && d.combo.length === 0;

interface CustomGroupDraft {
  name: string;
  required: boolean;
  choices: string;
}

interface Draft {
  name: string;
  stationId: number | null;
  group: string;
  unit: string;
  spec: string;
  price: string;
  active: boolean;
  temp: string;
  sugar: string;
  /** 自定义单选规格组（如杯型、奶底、茶底、浓度；老饮品原有的非温度/糖度做法组也自动载入此处可编辑） */
  customGroups: CustomGroupDraft[];
  /** 自定义制作标签（不分组，点单可多选，用「/」隔开，如 去奶盖/不要吸管/双份浓缩+5） */
  customTags: string;
  meals: MealPeriodKey[];
  loc: DishLocDraft | null;
  waterGift: boolean;
  /** 老饮品上原来的加料：照留；点了「去掉」才清掉 */
  dropAddons: boolean;
}

const draftOf = (d: DishRow | null): Draft => {
  const split = d ? splitWater(d.methodOptions, d.methodGroups) : null;
  const text = d ? waterTextOf(d.methodOptions, d.methodGroups) : { temp: '', sugar: '' };
  const customGroups: CustomGroupDraft[] = split
    ? split.others.groups.map((g) => ({
        name: g.name,
        required: g.required,
        choices: waterChoicesText(split.others.options.filter((o) => o.group === g.name)),
      }))
    : [];
  const customTags = split ? waterChoicesText(split.others.options.filter((o) => !o.group || !split.others.groups.some((g) => g.name === o.group))) : '';
  return {
    name: d?.name ?? '',
    stationId: d?.stationId ?? null,
    group: d?.group ?? '',
    unit: d ? (d.unit ?? '') : DRINK_UNIT,
    spec: d?.spec ?? '',
    price: '',
    active: true,
    temp: text.temp,
    sugar: text.sugar,
    customGroups,
    customTags,
    meals: d ? (mealsOfPeriods(d.salePeriods) ?? [...(d.sheet?.meals ?? MEAL_PERIOD_KEYS)]) : [...MEAL_PERIOD_KEYS],
    loc: d?.sheet ? { zones: [...d.sheet.zones], rooms: d.sheet.rooms } : null,
    waterGift: d?.waterGift ?? true,
    dropAddons: false,
  };
};

export function WaterDrinkEditor({
  target,
  board,
  onClose,
  onSaved,
  onRejected,
  onDelete,
}: {
  /** 要编辑的饮品；'new' 为新增；null 为关着 */
  target: DishRow | 'new' | null;
  board: DishesBoard;
  onClose: () => void;
  onSaved: (dish: DishRow, created: boolean) => void;
  onRejected: () => void;
  onDelete?: (dish: DishRow) => void;
}) {
  const dish = target && target !== 'new' ? target : null;
  const outletDefs = useDiningOutlets();
  const [f, setF] = useState<Draft>(() => draftOf(null));
  const [newGroupName, setNewGroupName] = useState('');
  const { busy, error, setError, reset, saveDish } = useDishSave(onRejected);
  const waiting = pendingOf(useDishPending(), dish ? 'update' : 'create', dish?.id ?? null);
  // 水吧的档口（停用的只有原来就挂着的那一个留着）
  const stations = board.stations.filter((s) => s.outlet === 'water' && (s.active || s.id === dish?.stationId));
  useResetOnOpen(
    target !== null,
    () => {
      const next = draftOf(dish);
      // 新增时只有一个水吧档口就先选上
      const open = board.stations.filter((s) => s.outlet === 'water' && s.active);
      if (!dish && open.length === 1) next.stationId = open[0]!.id;
      setF(next);
      setNewGroupName('');
      reset();
    },
    [dish?.id ?? 'new'],
  );
  const set = (patch: Partial<Draft>) => {
    setF((cur) => ({ ...cur, ...patch }));
    setError(null);
  };

  // 分类的提示只列还有在售的饮品用的，加上这一杯原来的（没有菜用的分类自动消失，DISH_SKU_MATRIX 第 4.2 节）
  const groups = groupsInUse(outletDef('water', outletDefs).groups, board.dishes, 'water', dish ? [dish.group] : []);
  const { locZones, locDefault } = useDishLocZones(board);
  const loc = f.loc ?? locDefault('water');
  const clockOnly = dish !== null && mealsOfPeriods(dish.salePeriods) === null && (dish.saleWindows ?? []).length > 0;
  // 常用的写法：店里别的水吧饮品用过的在前（DishRow 上带着做法组），再接上内置的
  const presets = useMemo(() => {
    const drinks = board.dishes.filter((d) => d.outlet === 'water' && !d.deleted && d.id !== dish?.id);
    const texts = drinks.map((d) => waterTextOf(d.methodOptions, d.methodGroups));
    return {
      temp: waterPresetsOf(
        texts.map((t) => t.temp),
        'temp',
      ),
      sugar: waterPresetsOf(
        texts.map((t) => t.sugar),
        'sugar',
      ),
    } satisfies Record<WaterField, string[]>;
  }, [board.dishes, dish?.id]);
  const addonNames = dish?.addons.map((a) => a.name) ?? [];

  const activeBaseGroups = Number(f.temp.trim() !== '') + Number(f.sugar.trim() !== '');
  const maxCustomGroups = Math.max(0, MAX_DISH_METHOD_GROUPS - activeBaseGroups);

  const addCustomGroup = (rawName: string, required = true, choices = '') => {
    const name = rawName.trim();
    if (!name) return;
    if (isWaterGroup(name)) return setError(`「${name}」请直接在上面的「温度和糖度」栏里配置`);
    if (name.length > MAX_DISH_METHOD_GROUP_LENGTH) return setError(`规格组名最多 ${MAX_DISH_METHOD_GROUP_LENGTH} 个字`);
    if (BAD_GROUP_NAME.test(name)) return setError('规格组名里不要带标点、括号或空格');
    if (f.customGroups.some((g) => g.name === name)) return setError(`已经有「${name}」这一组了`);
    if (f.customGroups.length >= maxCustomGroups) return setError(`一杯饮品的规格组最多 ${MAX_DISH_METHOD_GROUPS} 组`);
    set({ customGroups: [...f.customGroups, { name, required, choices }] });
    setNewGroupName('');
  };

  const updateCustomGroup = (name: string, patch: Partial<CustomGroupDraft>) => set({ customGroups: f.customGroups.map((g) => (g.name === name ? { ...g, ...patch } : g)) });

  const removeCustomGroup = (name: string) => set({ customGroups: f.customGroups.filter((g) => g.name !== name) });

  const save = async () => {
    const name = f.name.trim();
    if (!name) return setError('请填写饮品名称');
    if (f.stationId === null) return setError('请选择档口');
    const group = f.group.trim();
    if (!group) return setError('请填写分类（点单页的分类）');
    const spec = f.spec.trim();
    if (spec.length > MAX_DISH_SPEC) return setError(`规格/容量最多 ${MAX_DISH_SPEC} 个字`);
    if (f.meals.length === 0) return setError('出餐时间至少勾一个');
    if (loc.zones.length === 0 && !loc.rooms) return setError('出餐位置至少勾一个');
    const temp = parseWaterChoices(f.temp, WATER_GROUP.temp);
    if (!temp.ok) return setError(temp.message);
    const sugar = parseWaterChoices(f.sugar, WATER_GROUP.sugar);
    if (!sugar.ok) return setError(sugar.message);
    const otherGroups: DishMethodGroup[] = [];
    const otherOptions: DishMethodOption[] = [];
    for (const g of f.customGroups) {
      const parsed = parseWaterChoices(g.choices, g.name);
      if (!parsed.ok) return setError(parsed.message);
      if (parsed.choices.length === 0) return setError(`规格组「${g.name}」还没有选项：请至少写一个，或者去掉这一组`);
      otherGroups.push({ name: g.name, required: g.required });
      otherOptions.push(...parsed.choices.map((c) => ({ name: c.name, group: g.name, price: c.price })));
    }
    const tags = parseWaterChoices(f.customTags, '自定义标签');
    if (!tags.ok) return setError(tags.message);
    otherOptions.push(...tags.choices.map((c) => ({ name: c.name, group: '', price: c.price })));
    const merged = mergeWater(
      { options: dish?.methodOptions ?? [], groups: dish?.methodGroups ?? [] },
      { temp: temp.choices, sugar: sugar.choices, others: { options: otherOptions, groups: otherGroups } },
    );
    if (!merged.ok) return setError(merged.message);
    const body: DishBody = {
      name,
      category: dish?.category ?? '',
      group,
      stationId: f.stationId,
      imageId: dish?.imageId ?? null,
      unit: f.unit.trim(),
      spec,
      methods: merged.options,
      methodGroups: merged.groups,
      addons: dish && !f.dropAddons ? dish.addons.map((a) => a.itemId) : [],
      combo: [],
      salePeriods: periodsOf(f.meals),
      ...(dish && !dish.sheet ? {} : { locations: loc }),
      // 升级前的服务端没有这一项、读回来没带的不交
      ...(dish && dish.waterGift === undefined ? {} : { waterGift: f.waterGift }),
    };
    let extra: Record<string, unknown>;
    if (dish) extra = { rev: dish.rev };
    else {
      const text = f.price.trim();
      if (!text) return setError('请填写售价');
      const cents = parseYuan(text);
      if (cents === null || cents <= 0) return setError(`售价「${text}」不是有效的金额`);
      extra = { prices: { [DISH_PRICE_TIER]: cents }, active: f.active };
    }
    if (waiting) return;
    await saveDish(dish, body, extra, dish ? `编辑「${dish.name}」` : `新增水吧饮品「${name}」`, onSaved);
  };

  return (
    <Dialog
      open={target !== null}
      onClose={() => !busy && onClose()}
      title={dish ? `编辑水吧饮品 · ${dish.name}` : '新增水吧饮品'}
      description="支持基础容量规格（如 550ml）、温度/糖度按杯定制（可只设「热」），以及自定义规格组与可多选制作标签；改价、上下架在菜品表里另点。"
      width="max-w-2xl"
      footer={
        <>
          {dish && onDelete && (
            <Button variant="danger" className="mr-auto min-h-11" icon={<Trash2 className="size-4" />} disabled={busy} onClick={() => onDelete(dish)} data-testid="dish-delete">
              删除
            </Button>
          )}
          <Button variant="ghost" className="min-h-11" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" className="min-h-11 min-w-[112px]" loading={busy} disabled={!!waiting} onClick={() => void save()} data-testid="dish-save">
            {dish ? '保存' : '新增'}
          </Button>
        </>
      }
    >
      {/* 保存的请求在路上时整份锁住（docs/VERIFICATION.md R37）：回来以前不能改、不能关，免得回来的结果和屏幕上的对不上 */}
      <fieldset disabled={busy} className="min-w-0 space-y-5" data-testid="water-drink-editor">
        {waiting && <DishPendingNotice op={waiting} onApplied={(saved) => (saved ? onSaved(saved, !dish) : onRejected())} onAbandoned={onRejected} />}
        {dish?.draft && (
          <Notice tone="warning" title={`这杯饮品是导入的${dishDraftText(dish.draft)}`}>
            {dish.draft.some((x) => x !== '价格') ? '把分类、档口、出餐时间、出餐位置看一遍，点「保存」就算补齐。' : ''}
            {dish.draft.includes('价格') ? '价格在菜品表里点「改价」定。' : ''}补齐以后才能上架。
          </Notice>
        )}
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="饮品名称" htmlFor="water-name" className="sm:col-span-2">
            <Input id="water-name" value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={MAX_DISH_NAME} placeholder="例如 老椰清补凉" data-autofocus data-testid="dish-name" />
          </Field>
          <Field label="档口" htmlFor="water-station" hint="出品单打到这个档口">
            <Select id="water-station" className="min-h-11" value={f.stationId ?? ''} onChange={(e) => set({ stationId: e.target.value ? Number(e.target.value) : null })} data-testid="dish-station">
              <option value="">请选择</option>
              <Options of={stations} label={(s) => `${s.name}${s.active ? '' : '（已停用）'}`} />
            </Select>
            {stations.length === 0 && <p className="text-[12.5px] text-clay">还没有水吧的档口：先在「餐饮设置 → 出品档口」建一个属于水吧的档口</p>}
          </Field>
          <Field label="分类" htmlFor="water-group" hint="点单页上的分类，例如 鲜泡茶、水果茶">
            <Input
              id="water-group"
              value={f.group}
              onChange={(e) => set({ group: e.target.value })}
              maxLength={MAX_DINING_GROUP_NAME}
              list="water-groups"
              placeholder={groups[0] ? `例如 ${groups[0]}` : ''}
              data-testid="dish-group"
            />
            <datalist id="water-groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Field>
          {dish ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-semibold text-ink-2">售价</span>
              <p className="flex min-h-11 flex-wrap items-baseline gap-x-2 rounded-md bg-paper-2 px-3 py-2" data-testid="dish-prices-now">
                <b className="num text-[16px]">{pricesText(dish.prices)}</b>
                <span className="text-[12.5px] text-ink-3">在菜品表里点「改价」</span>
              </p>
            </div>
          ) : (
            <Field label="售价" htmlFor="water-price">
              <MoneyInput id="water-price" value={f.price} onChange={(e) => set({ price: e.target.value })} placeholder="必填" data-testid="dish-price-input" />
            </Field>
          )}
          <Field label="单位" htmlFor="water-unit" hint="如 杯、瓶、壶；只在餐桌平板和菜品表显示">
            <Input id="water-unit" value={f.unit} onChange={(e) => set({ unit: e.target.value })} maxLength={DISH_MEDIA_LIMITS.unit} className="w-28" data-testid="dish-unit" />
          </Field>
          <div className="space-y-2 sm:col-span-2" data-testid="water-spec">
            <Field label="规格 / 容量" htmlFor="water-spec-input" hint="单杯或单瓶的基础容量（如 550ml、330ml/瓶）；如需点单选大杯/小杯，请在下面「自定义规格」添加「杯型」">
              <Input id="water-spec-input" value={f.spec} onChange={(e) => set({ spec: e.target.value })} maxLength={MAX_DISH_SPEC} placeholder="选填，例如 550ml" data-testid="dish-spec" />
            </Field>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12.5px] text-ink-3">常用容量</span>
              {WATER_SPEC_PRESETS.map((p) => {
                const on = f.spec.trim() === p;
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set({ spec: on ? '' : p })}
                    className={cn(
                      'tap relative min-h-9 rounded-full border px-3 text-[12.5px] font-semibold',
                      on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-paper-2 text-ink-2 hover:border-line-strong',
                    )}
                    data-testid={`water-spec-preset-${p}`}
                  >
                    {p}
                  </button>
                );
              })}
              {f.spec.trim() && (
                <button
                  type="button"
                  onClick={() => set({ spec: '' })}
                  className="tap relative min-h-9 rounded-full px-3 text-[12.5px] font-semibold text-ink-3 hover:text-ink"
                  data-testid="water-spec-clear"
                >
                  清空
                </button>
              )}
            </div>
          </div>
          {!dish && (
            <label className="inline-flex min-h-11 items-center gap-2 text-[13.5px] font-semibold text-ink-2 sm:col-span-2">
              <input type="checkbox" className="size-4" checked={f.active} onChange={(e) => set({ active: e.target.checked })} data-testid="dish-active" />
              建好就上架（不勾的先放着，以后在菜品表里点「上架」）
            </label>
          )}
        </section>

        <Section title="温度和糖度" hint="可直接点下面的选项勾选（例如仅热饮只点「热」），或用「/」手写；第一个是默认。只设 1 项时点单自动带上并印在杯贴，不再多弹一次。加价写「热+2」。">
          <div className="space-y-4">
            {WATER_FIELDS.map((x) => (
              <WaterChoiceField key={x.key} field={x.key} value={f[x.key]} presets={presets[x.key]} onChange={(v) => set({ [x.key]: v } as Partial<Draft>)} />
            ))}
          </div>
        </Section>

        <Section title="自定义规格与制作标签" hint="按需补充杯型、奶底、茶底等单选规格组（可设必选与加价），或添加可多选的自定义制作标签（如去奶盖、不要吸管）；都会同步到点单端、出品单和杯贴。">
          <div className="space-y-4" data-testid="water-custom-specs">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12.5px] font-semibold text-ink-2">快捷添加规格组</span>
                {WATER_CUSTOM_GROUP_TEMPLATES.map((tpl) => {
                  const has = f.customGroups.some((g) => g.name === tpl.name);
                  return (
                    <button
                      key={tpl.name}
                      type="button"
                      disabled={has || f.customGroups.length >= maxCustomGroups}
                      onClick={() => addCustomGroup(tpl.name, tpl.required, tpl.choices)}
                      className={cn(
                        'tap relative min-h-9 rounded-full border px-3 text-[12.5px] font-semibold',
                        has ? 'border-pine/40 bg-pine-tint/60 text-pine' : 'border-line bg-paper-2 text-ink-2 hover:border-line-strong disabled:opacity-45',
                      )}
                      data-testid={`water-group-tpl-${tpl.name}`}
                    >
                      {has ? `已加 ${tpl.name}` : `+ ${tpl.name}`}
                    </button>
                  );
                })}
              </div>

              {f.customGroups.length > 0 && (
                <ul className="space-y-2.5" data-testid="water-custom-groups">
                  {f.customGroups.map((g) => (
                    <CustomGroupCard key={g.name} group={g} onChange={(patch) => updateCustomGroup(g.name, patch)} onRemove={() => removeCustomGroup(g.name)} />
                  ))}
                </ul>
              )}

              <div className="flex gap-2">
                <Input
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustomGroup(newGroupName);
                    }
                  }}
                  maxLength={MAX_DISH_METHOD_GROUP_LENGTH}
                  placeholder="自定义规格组名，例如 豆种、小料、冰量"
                  aria-label="自定义规格组名"
                  data-testid="water-custom-group-name"
                />
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-11 shrink-0"
                  icon={<Plus className="size-4" />}
                  disabled={!newGroupName.trim() || f.customGroups.length >= maxCustomGroups}
                  onClick={() => addCustomGroup(newGroupName)}
                  data-testid="water-custom-group-add"
                >
                  加规格组
                </Button>
              </div>
            </div>

            <WaterTagsField value={f.customTags} onChange={(v) => set({ customTags: v })} />
          </div>
        </Section>

        {addonNames.length > 0 && (
          <Section title="原来设的加料" hint="这杯以前挂过的加料照留，点单时照样能选；不要了点「去掉」，保存后生效。">
            <ul className="space-y-1.5" data-testid="water-legacy">
              <LegacyLine label="加料" text={addonNames.join('、')} dropped={f.dropAddons} onToggle={() => set({ dropAddons: !f.dropAddons })} testId="water-legacy-addons" />
            </ul>
          </Section>
        )}

        <Section title="出餐时间" hint="和菜品表的四格一样：勾卖的餐段；水吧另有供应时间（「餐饮设置 → 餐段」）。">
          {clockOnly && (
            <Notice tone="warning" title="这杯原来按自定钟点卖">
              自定钟点不再用了：先按重叠的餐段勾上，看一遍再保存，保存以后按勾的餐段卖。
            </Notice>
          )}
          <DishMealFields meals={f.meals} mealPeriods={board.mealPeriods} outlet="water" barHours={board.barHours} onChange={(meals) => set({ meals })} />
        </Section>

        <Section title="出餐位置" hint="勾了的位置能点；「其他包房」是房态中心的房间。">
          <DishLocationsField loc={loc} locZones={locZones} slot={{ outlet: 'water', group: f.group.trim() }} onChange={(next) => set({ loc: next })} />
        </Section>

        {(!dish || dish.waterGift !== undefined) && (
          <Section title="水吧赠饮" hint="门票客人入场后第一杯免，之后每隔几小时再免一杯（「餐饮规则」里设）；勾上的饮品才算。">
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

        {dish && <DishFacts dish={dish} />}

        {error && <Notice tone="error" title={error} data-testid="dish-editor-error" />}
      </fieldset>
    </Dialog>
  );
}

/** 温度或糖度一栏：写法、点选单选项、常用组合、点单时的样子 */
function WaterChoiceField({ field, value, presets, onChange }: { field: WaterField; value: string; presets: readonly string[]; onChange: (v: string) => void }) {
  const label = WATER_GROUP[field];
  const parsed = parseWaterChoices(value, label);
  const id = `water-${field}`;
  // 写到一半（「热+」）不报错：离开这一栏以后才报，改对了马上撤掉（保存时照样核对）
  const [left, setLeft] = useState(false);
  const pickedNames = new Set(parsed.ok ? parsed.choices.map((c) => c.name) : []);
  return (
    <div className="space-y-2" data-testid={id}>
      <Field label={label} htmlFor={`${id}-input`} error={parsed.ok || !left ? null : parsed.message}>
        <Input
          id={`${id}-input`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setLeft(true)}
          maxLength={120}
          placeholder={field === 'temp' ? '例如 正常冰/少冰/去冰，或只写「热」' : '例如 正常糖/少糖/无糖'}
          data-testid={`${id}-input`}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12.5px] text-ink-3">点选</span>
        {WATER_OPTION_CHIPS[field].map((opt) => {
          const on = pickedNames.has(opt);
          return (
            <button
              key={opt}
              type="button"
              aria-pressed={on}
              disabled={!parsed.ok}
              onClick={() => {
                const next = toggleWaterChoice(value, opt, label);
                if (next !== null) onChange(next);
              }}
              className={cn(
                'tap relative min-h-9 rounded-lg border px-2.5 text-[12.5px] font-semibold',
                on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2 hover:border-line-strong disabled:opacity-45',
              )}
              data-testid={`${id}-chip-${opt}`}
            >
              {opt}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12.5px] text-ink-3">常用</span>
        {presets.map((p) => {
          const on = parsed.ok && parsed.text === p;
          return (
            <button
              key={p}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(p)}
              className={cn(
                'tap relative min-h-9 rounded-full border px-3 text-[12.5px] font-semibold',
                on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-paper-2 text-ink-2 hover:border-line-strong',
              )}
              data-testid={`${id}-preset-${p}`}
            >
              {p}
            </button>
          );
        })}
        <button
          type="button"
          aria-pressed={parsed.ok && parsed.choices.length === 0}
          onClick={() => onChange('')}
          className="tap relative min-h-9 rounded-full px-3 text-[12.5px] font-semibold text-ink-3 hover:text-ink"
          data-testid={`${id}-none`}
        >
          不设
        </button>
      </div>
      {parsed.ok && (
        <p className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-3" data-testid={`${id}-preview`}>
          <span>点单时</span>
          {parsed.choices.length === 0 ? (
            <span>不选{label}</span>
          ) : parsed.choices.length === 1 ? (
            <>
              <span className="inline-flex min-h-7 items-center gap-1 rounded-full border border-pine/40 bg-pine-tint/60 px-2.5 font-semibold text-pine">
                {parsed.choices[0]!.name}
                {parsed.choices[0]!.price > 0 && <span className="num text-ember-deep">{plusYuan(parsed.choices[0]!.price)}</span>}
                <Badge tone="pine">固定自带</Badge>
              </span>
              <span>自动带上并印在杯贴，不再多弹一次</span>
            </>
          ) : (
            parsed.choices.map((c, i) => (
              <span key={c.name} className="inline-flex min-h-7 items-center gap-1 rounded-full border border-line bg-card px-2.5 font-semibold text-ink-2">
                {c.name}
                {c.price > 0 && <span className="num text-ember-deep">{plusYuan(c.price)}</span>}
                {i === 0 && <Badge tone="pine">默认</Badge>}
              </span>
            ))
          )}
        </p>
      )}
    </div>
  );
}

/** 单个自定义规格组卡片（如杯型、奶底）：组名、必选开关、选项输入、删除 */
function CustomGroupCard({ group, onChange, onRemove }: { group: CustomGroupDraft; onChange: (patch: Partial<CustomGroupDraft>) => void; onRemove: () => void }) {
  const [left, setLeft] = useState(false);
  const parsed = parseWaterChoices(group.choices, group.name);
  const errorText = !left ? null : !parsed.ok ? parsed.message : parsed.choices.length === 0 ? `请至少写一个${group.name}选项` : null;
  return (
    <li className="space-y-2 rounded-lg border border-line bg-paper-2/50 p-3" data-testid={`water-custom-group-${group.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-bold text-ink">{group.name}</span>
        <label className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-card px-2.5 text-[12.5px] font-semibold text-ink-2">
          <input type="checkbox" className="size-4" checked={group.required} onChange={(e) => onChange({ required: e.target.checked })} data-testid={`water-custom-group-req-${group.name}`} />
          必选（单选）
        </label>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto min-h-9 text-ink-3 hover:text-clay"
          icon={<X className="size-3.5" />}
          onClick={onRemove}
          data-testid={`water-custom-group-del-${group.name}`}
        >
          去掉
        </Button>
      </div>
      <Field label={`${group.name}选项`} htmlFor={`water-cg-${group.name}`} error={errorText}>
        <Input
          id={`water-cg-${group.name}`}
          value={group.choices}
          onChange={(e) => onChange({ choices: e.target.value })}
          onBlur={() => setLeft(true)}
          maxLength={120}
          placeholder="几种用「/」隔开，加价写「大杯+4」"
          data-testid={`water-custom-group-input-${group.name}`}
        />
      </Field>
      {parsed.ok && parsed.choices.length > 0 && (
        <p className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3">
          <span>点单时</span>
          {parsed.choices.map((c, i) => (
            <span key={c.name} className="inline-flex min-h-6 items-center gap-1 rounded-full border border-line bg-card px-2 font-semibold text-ink-2">
              {c.name}
              {c.price > 0 && <span className="num text-ember-deep">{plusYuan(c.price)}</span>}
              {group.required && parsed.choices.length === 1 && <Badge tone="pine">固定自带</Badge>}
              {group.required && parsed.choices.length > 1 && i === 0 && <Badge tone="pine">默认</Badge>}
            </span>
          ))}
        </p>
      )}
    </li>
  );
}

/** 自定义制作标签（不分组，点单可多选）：支持点击常用胶囊或自由输入（如 去奶盖/不要吸管/双份浓缩+5） */
function WaterTagsField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [left, setLeft] = useState(false);
  const parsed = parseWaterChoices(value, '自定义标签');
  const pickedNames = new Set(parsed.ok ? parsed.choices.map((c) => c.name) : []);
  return (
    <div className="space-y-2 border-t border-line/70 pt-3" data-testid="water-custom-tags">
      <Field
        label="自定义制作标签（可多选，印在出品单与杯贴）"
        htmlFor="water-custom-tags-input"
        hint="点单时可自由勾选多项，例如 去奶盖/不要吸管/双份浓缩+5；空着 = 不设"
        error={parsed.ok || !left ? null : parsed.message}
      >
        <Input
          id="water-custom-tags-input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setLeft(true)}
          maxLength={120}
          placeholder="例如 去奶盖/少珍珠/双份浓缩+5"
          data-testid="water-custom-tags-input"
        />
      </Field>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12.5px] text-ink-3">常用标签</span>
        {WATER_TAG_CHIPS.map((tag) => {
          const on = pickedNames.has(tag);
          return (
            <button
              key={tag}
              type="button"
              aria-pressed={on}
              disabled={!parsed.ok}
              onClick={() => {
                const next = toggleWaterChoice(value, tag, '自定义标签');
                if (next !== null) onChange(next);
              }}
              className={cn(
                'tap relative min-h-9 rounded-full border px-3 text-[12.5px] font-semibold',
                on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-paper-2 text-ink-2 hover:border-line-strong disabled:opacity-45',
              )}
              data-testid={`water-tag-chip-${tag}`}
            >
              {tag}
            </button>
          );
        })}
        {value.trim() && (
          <button type="button" onClick={() => onChange('')} className="tap relative min-h-9 rounded-full px-3 text-[12.5px] font-semibold text-ink-3 hover:text-ink" data-testid="water-tags-clear">
            清空
          </button>
        )}
      </div>
      {parsed.ok && parsed.choices.length > 0 && (
        <p className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3" data-testid="water-custom-tags-preview">
          <span>点单可多选</span>
          {parsed.choices.map((c) => (
            <span key={c.name} className="inline-flex min-h-6 items-center gap-1 rounded-full border border-line bg-card px-2 font-semibold text-ink-2">
              {c.name}
              {c.price > 0 && <span className="num text-ember-deep">{plusYuan(c.price)}</span>}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function LegacyLine({ label, text, dropped, onToggle, testId }: { label: string; text: string; dropped: boolean; onToggle: () => void; testId: string }) {
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-2 rounded-md border border-line px-3 py-1.5" data-testid={testId}>
      <span className="text-[13px] font-semibold text-ink-2">{label}</span>
      <span className={cn('min-w-0 flex-1 basis-40 text-[13px] [overflow-wrap:anywhere]', dropped ? 'text-ink-4 line-through' : 'text-ink-2')}>{text}</span>
      <Button size="sm" variant="ghost" className="min-h-11" onClick={onToggle} data-testid={`${testId}-toggle`}>
        {dropped ? '留着' : '去掉'}
      </Button>
    </li>
  );
}
