// 水吧饮品的编辑弹窗（店主 2026-12-15：「水吧的菜品单独有一个编辑弹窗，跟别的菜品不一样，加料和套餐的功能都去掉，
// 固定有温度和糖度的配置项」，docs/WATER_DRINKS.md）。
//   · 和菜品表的一行同样的几格：饮品名称、档口（只列水吧的档口）、分类、售价（新增时）、出餐时间、出餐位置；单位默认「杯」；
//   · 温度、糖度固定两栏，写法和饮品表一样用「/」隔开（「正常冰/少冰/少少冰/去冰」「冰沙」「冷/热」）；常用的点一下填上，
//     下面照点单时的样子排出来（第一个是默认）。空着 = 这杯不选这一项。存成这杯饮品上的「温度」「糖度」两个必选做法组；
//   · 没有加料、套餐。原来挂着加料、别的做法的老饮品照留，写明是什么，不要了点「去掉」（套餐仍在通用编辑框里改）；
//   · 档口时段、同时出单档口不显示、不交（不改）；
//   · 保存照菜品维护的老办法：带操作编号与打开时的版本，没收到结果的进「结果待确认」（dishPendingStore）。

import { useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { groupsInUse, MAX_DINING_GROUP_NAME, outletDef } from '@shared/dining';
import { MEAL_PERIOD_KEYS, type MealPeriodKey } from '@shared/dining-meals';
import {
  DISH_MEDIA_LIMITS,
  DISH_PRICE_TIER,
  MAX_DISH_NAME,
  dishDraftText,
  methodsCellText,
  plusYuan,
  pricesText,
  type DishBody,
  type DishRow,
  type DishSaveResult,
  type DishesBoard,
} from '@shared/dishes';
import { parseYuan } from '@shared/money';
import { mergeWater, parseWaterChoices, splitWater, WATER_FIELDS, WATER_GROUP, waterPresetsOf, waterTextOf, type WaterField } from '@shared/water-drinks';
import { ApiError, errorMessage, UncertainError } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { cn, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Field, Input, MoneyInput, Notice, Select } from '../../components/ui';
import { mealsOfPeriods, periodsOf, Section } from './DishEditor';
import { DishLocationsField, useDishLocZones, type DishLocDraft } from './DishLocationsField';
import { DishPendingNotice } from './DishPendingNotice';
import { pendingOf, sendDishOp, useDishPending } from './dishPendingStore';
import { DishMealFields } from './DishTimeFields';
import { DishFacts } from './DishFacts';
import { useDiningOutlets } from './queries';

/** 水吧饮品默认的单位 */
const DRINK_UNIT = '杯';

/** 这道菜打开水吧饮品弹窗：水吧的菜，不是套餐（套餐还在通用编辑框里改） */
export const isWaterDrink = (d: DishRow): boolean => d.outlet === 'water' && d.combo.length === 0;

interface Draft {
  name: string;
  stationId: number | null;
  group: string;
  unit: string;
  price: string;
  active: boolean;
  temp: string;
  sugar: string;
  meals: MealPeriodKey[];
  loc: DishLocDraft | null;
  waterGift: boolean;
  /** 老饮品上原来的加料、别的做法：照留；点了「去掉」才清掉 */
  dropAddons: boolean;
  dropOthers: boolean;
}

const draftOf = (d: DishRow | null): Draft => {
  const text = d ? waterTextOf(d.methodOptions, d.methodGroups) : { temp: '', sugar: '' };
  return {
    name: d?.name ?? '',
    stationId: d?.stationId ?? null,
    group: d?.group ?? '',
    unit: d ? (d.unit ?? '') : DRINK_UNIT,
    price: '',
    active: true,
    temp: text.temp,
    sugar: text.sugar,
    meals: d ? (mealsOfPeriods(d.salePeriods) ?? [...(d.sheet?.meals ?? MEAL_PERIOD_KEYS)]) : [...MEAL_PERIOD_KEYS],
    loc: d?.sheet ? { zones: [...d.sheet.zones], rooms: d.sheet.rooms } : null,
    waterGift: d?.waterGift ?? true,
    dropAddons: false,
    dropOthers: false,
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
  const session = useSession();
  const [f, setF] = useState<Draft>(() => draftOf(null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
      setBusy(false);
      setError(null);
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
  const others = dish ? splitWater(dish.methodOptions, dish.methodGroups).others : null;
  const othersText = others && others.options.length ? methodsCellText(others.options, others.groups) : '';
  const addonNames = dish?.addons.map((a) => a.name) ?? [];

  const save = async () => {
    const name = f.name.trim();
    if (!name) return setError('请填写饮品名称');
    if (f.stationId === null) return setError('请选择档口');
    const group = f.group.trim();
    if (!group) return setError('请填写分类（点单页的分类）');
    if (f.meals.length === 0) return setError('出餐时间至少勾一个');
    if (loc.zones.length === 0 && !loc.rooms) return setError('出餐位置至少勾一个');
    const temp = parseWaterChoices(f.temp, WATER_GROUP.temp);
    if (!temp.ok) return setError(temp.message);
    const sugar = parseWaterChoices(f.sugar, WATER_GROUP.sugar);
    if (!sugar.ok) return setError(sugar.message);
    const base = dish && !f.dropOthers ? { options: dish.methodOptions, groups: dish.methodGroups } : { options: [], groups: [] };
    const merged = mergeWater(base, { temp: temp.choices, sugar: sugar.choices });
    if (!merged.ok) return setError(merged.message);
    const body: DishBody = {
      name,
      category: dish?.category ?? '',
      group,
      stationId: f.stationId,
      imageId: dish?.imageId ?? null,
      unit: f.unit.trim(),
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
        summary: dish ? `编辑「${dish.name}」` : `新增水吧饮品「${name}」`,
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
    <Dialog
      open={target !== null}
      onClose={() => !busy && onClose()}
      title={dish ? `编辑水吧饮品 · ${dish.name}` : '新增水吧饮品'}
      description="水吧的饮品只设温度和糖度，没有加料、套餐。点这杯时先选温度、再选糖度，默认选第一个；改价、上下架在菜品表里另点。"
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
              {stations.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.active ? '' : '（已停用）'}
                </option>
              ))}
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
          <Field label="单位" htmlFor="water-unit" hint="小票、出品单上跟在数量后面">
            <Input id="water-unit" value={f.unit} onChange={(e) => set({ unit: e.target.value })} maxLength={DISH_MEDIA_LIMITS.unit} className="w-28" data-testid="dish-unit" />
          </Field>
          {!dish && (
            <label className="inline-flex min-h-11 items-center gap-2 text-[13.5px] font-semibold text-ink-2 sm:col-span-2">
              <input type="checkbox" className="size-4" checked={f.active} onChange={(e) => set({ active: e.target.checked })} data-testid="dish-active" />
              建好就上架（不勾的先放着，以后在菜品表里点「上架」）
            </label>
          )}
        </section>

        <Section title="温度和糖度" hint="几种用「/」隔开，和饮品表的写法一样；第一个是默认。只有一种的（冰沙、无糖）点单时直接带上。空着 = 这杯不选这一项。要加价的写「热+2」。">
          <div className="space-y-4">
            {WATER_FIELDS.map((x) => (
              <WaterChoiceField key={x.key} field={x.key} value={f[x.key]} presets={presets[x.key]} onChange={(v) => set({ [x.key]: v } as Partial<Draft>)} />
            ))}
          </div>
        </Section>

        {(othersText || addonNames.length > 0) && (
          <Section title="原来设的别的" hint="水吧饮品只设温度和糖度。这杯以前设过的别的做法、加料照留，点单时照样能选；不要了点「去掉」，保存后生效。">
            <ul className="space-y-1.5" data-testid="water-legacy">
              {othersText && <LegacyLine label="别的做法" text={othersText} dropped={f.dropOthers} onToggle={() => set({ dropOthers: !f.dropOthers })} testId="water-legacy-methods" />}
              {addonNames.length > 0 && (
                <LegacyLine label="加料" text={addonNames.join('、')} dropped={f.dropAddons} onToggle={() => set({ dropAddons: !f.dropAddons })} testId="water-legacy-addons" />
              )}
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
          <DishLocationsField loc={loc} locZones={locZones} onChange={(next) => set({ loc: next })} />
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

/** 温度或糖度一栏：写法、常用的、点单时的样子 */
function WaterChoiceField({ field, value, presets, onChange }: { field: WaterField; value: string; presets: readonly string[]; onChange: (v: string) => void }) {
  const label = WATER_GROUP[field];
  const parsed = parseWaterChoices(value, label);
  const id = `water-${field}`;
  // 写到一半（「热+」）不报错：离开这一栏以后才报，改对了马上撤掉（保存时照样核对）
  const [left, setLeft] = useState(false);
  return (
    <div className="space-y-2" data-testid={id}>
      <Field label={label} htmlFor={`${id}-input`} error={parsed.ok || !left ? null : parsed.message}>
        <Input
          id={`${id}-input`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setLeft(true)}
          maxLength={120}
          placeholder={field === 'temp' ? '例如 正常冰/少冰/少少冰/去冰' : '例如 正常糖/少糖/少少糖/无糖'}
          data-testid={`${id}-input`}
        />
      </Field>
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
