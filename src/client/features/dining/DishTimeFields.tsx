// 菜品编辑里的「出餐时间」与「档口时段」。
//   · 出餐时间（菜品 SKU 表第 3 批 3b，与表里那四格一样）：勾早餐、午餐、晚餐、夜宵，时间跟着「餐饮设置」的餐段走，
//     两餐之间的空档不卖；四个都勾就是全天。原来的「自定钟点」删掉（docs/DISH_SKU_MATRIX.md 第 4.5 节）；
//   · 档口时段（8.1.39，docs/V8139_DINING_B.md，SM8 保留）：这几段时间里到另一个出品档口出品（例如夜宵时段到水吧出），
//     不设的时候都在档口1。结束时间早于开始的是跨零点（22:00 到次日 02:00）。

import { Plus, Trash2 } from 'lucide-react';
import { MAX_STATION_WINDOWS, formatMinute, parseMinute, windowsProblem, type DishStationWindow } from '@shared/dining-v8139';
import { MEAL_PERIOD_KEYS, type MealPeriodKey } from '@shared/dining-meals';
import { SALE_PERIOD_LABELS, barSaleWindows, barWindowOf, type BarHours } from '@shared/menu-rules';
import { DINING_OUTLET_LABELS, isRestaurantDrinkSlot, type DiningOutlet } from '@shared/dining';
import { windowText, windowsText } from '@shared/dining-v8139';
import { Button, Input, Options, Select } from '../../components/ui';
import { cn } from '../../lib/utils';

export interface WindowDraft {
  start: string;
  end: string;
}
export interface StationWindowDraft extends WindowDraft {
  stationId: number | null;
}

export const stationDraftOf = (ws: readonly DishStationWindow[] | undefined): StationWindowDraft[] =>
  (ws ?? []).map((w) => ({ start: formatMinute(w.start), end: formatMinute(w.end), stationId: w.stationId }));

/** 表单里的档口时段换成要交的；不对返回给人看的原因 */
export function stationWindowsFromDraft(station: StationWindowDraft[]): { start: number; end: number; stationId: number }[] | string {
  const stationWindows: { start: number; end: number; stationId: number }[] = [];
  for (const w of station) {
    const start = parseMinute(w.start);
    const end = parseMinute(w.end);
    if (start === null || end === null) return '档口时段的时间没填全，请按「11:00」这样填';
    if (w.stationId === null) return '档口时段要选到哪个档口出品';
    stationWindows.push({ start, end, stationId: w.stationId });
  }
  return windowsProblem(stationWindows, '档口时段', MAX_STATION_WINDOWS) ?? stationWindows;
}

function TimePair({ value, onChange, label, testId }: { value: WindowDraft; onChange: (v: WindowDraft) => void; label: string; testId: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <Input
        type="time"
        step={60}
        value={value.start}
        onChange={(e) => onChange({ ...value, start: e.target.value })}
        aria-label={`${label}开始`}
        className="w-[118px]"
        fullWidth={false}
        data-testid={`${testId}-start`}
      />
      <span className="text-[13px] text-ink-3">到</span>
      <Input
        type="time"
        step={60}
        value={value.end}
        onChange={(e) => onChange({ ...value, end: e.target.value })}
        aria-label={`${label}结束`}
        className="w-[118px]"
        fullWidth={false}
        data-testid={`${testId}-end`}
      />
    </span>
  );
}

/** 出餐时间：勾的几个餐段（按餐段的先后）；四个都勾就是全天 */
export const toggleMeal = (cur: readonly MealPeriodKey[], k: MealPeriodKey): MealPeriodKey[] => MEAL_PERIOD_KEYS.filter((x) => (x === k ? !cur.includes(k) : cur.includes(x)));

/** 餐厅的酒水没勾全四个餐段：别的时间点不了，醒目提示（店主 2027-01-02 MX13「全天能点」；餐段仍然只在这一处管） */
export const drinkMealsHint = (outlet: DiningOutlet | null, group: string, meals: readonly MealPeriodKey[]): boolean =>
  outlet !== null && isRestaurantDrinkSlot({ outlet, group: group.trim() }) && meals.length < MEAL_PERIOD_KEYS.length;

/** 出餐时间（四个勾，与菜品表那四格一样） */
export function DishMealFields({
  meals,
  mealPeriods,
  outlet,
  barHours,
  onChange,
}: {
  meals: MealPeriodKey[];
  mealPeriods?: { key: MealPeriodKey; start: number; end: number }[];
  /** 档口1 属于哪一处；水吧、果吧设了供应时间的写一句实际几点卖（SM40） */
  outlet?: DiningOutlet | null;
  barHours?: BarHours;
  onChange: (meals: MealPeriodKey[]) => void;
}) {
  const bar = outlet ? barWindowOf(barHours, outlet) : null;
  const barWindows =
    bar && outlet && meals.length ? barSaleWindows({ salePeriods: meals.length === MEAL_PERIOD_KEYS.length ? ['all'] : meals }, outlet, { mealPeriods: mealPeriods ?? [], barHours }) : null;
  const timeOf = (k: MealPeriodKey) => {
    const p = mealPeriods?.find((m) => m.key === k);
    return p ? `${formatMinute(p.start)}–${formatMinute(p.end)}` : '';
  };
  return (
    <div>
      <div className="flex flex-wrap gap-2" data-testid="dish-meals">
        {MEAL_PERIOD_KEYS.map((k) => {
          const on = meals.includes(k);
          return (
            <button
              key={k}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(toggleMeal(meals, k))}
              className={cn(
                'tap relative flex min-h-11 flex-col items-start justify-center rounded-lg border px-3 py-1 text-left',
                on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2 hover:border-line-strong',
              )}
              data-testid={`dish-meal-${k}`}
            >
              <span className="text-[14px] font-semibold">{SALE_PERIOD_LABELS[k]}</span>
              {timeOf(k) && <span className="num text-[12px] text-ink-3">{timeOf(k)}</span>}
            </button>
          );
        })}
      </div>
      <p className="mt-1.5 text-[12.5px] text-ink-3" data-testid="dish-meals-summary">
        {meals.length === 0 ? (
          <span className="text-clay">至少勾一个</span>
        ) : meals.length === MEAL_PERIOD_KEYS.length ? (
          '四个都勾：全天都卖'
        ) : (
          '两个餐段中间的空档不卖；不在时间里的点单页灰掉，任何入口都下不了单'
        )}
      </p>
      {bar && outlet && (
        <p className="mt-1 text-[12.5px] text-ink-3" data-testid="dish-meals-bar">
          {DINING_OUTLET_LABELS[outlet]}的饮品还要在{DINING_OUTLET_LABELS[outlet]}供应时间（{windowText(bar)}）里：
          {barWindows === null ? (
            '先勾出餐时间'
          ) : barWindows.length ? (
            <span className="num">实际 {windowsText(barWindows)} 卖</span>
          ) : (
            <span className="text-clay">勾的出餐时间都不在供应时间里，哪一刻都点不了</span>
          )}
          。供应时间在「餐饮设置」里改。
        </p>
      )}
    </div>
  );
}

/** 档口时段（菜品管理里单道设，不进表，SM8） */
export function DishStationWindowsField({
  station,
  stations,
  onChange,
}: {
  station: StationWindowDraft[];
  stations: { id: number; name: string; active: boolean }[];
  onChange: (station: StationWindowDraft[]) => void;
}) {
  return (
    <div className="space-y-4" data-testid="dish-time-fields">
      <div>
        <p className="text-[13px] font-semibold text-ink-2">档口时段 {station.length === 0 && <span className="font-normal text-ink-3">· 一直在档口1 出品</span>}</p>
        <p className="mt-0.5 text-[12px] text-ink-3">这几段时间里点的，送到另一个档口出品（不用为换档口另建一道菜）；已经下的单不跟着改。</p>
        <ul className="mt-2 space-y-2">
          {station.map((w, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2" data-testid={`dish-station-window-${i}`}>
              <TimePair value={w} label="档口时段" testId={`dish-station-${i}`} onChange={(v) => onChange(station.map((x, j) => (j === i ? { ...x, ...v } : x)))} />
              <Select
                fullWidth={false}
                className="min-h-11 w-[150px]"
                value={w.stationId ?? ''}
                onChange={(e) => onChange(station.map((x, j) => (j === i ? { ...x, stationId: e.target.value ? Number(e.target.value) : null } : x)))}
                aria-label="这一段到哪个档口"
                data-testid={`dish-station-${i}-station`}
              >
                <option value="">选档口</option>
                <Options of={stations.filter((s) => s.active || s.id === w.stationId)} label={(s) => `${s.name}${s.active ? '' : '（已停用）'}`} />
              </Select>
              <button
                type="button"
                className="tap relative flex size-9 items-center justify-center rounded-full text-ink-3 hover:bg-paper-2 hover:text-clay"
                aria-label="去掉这一段档口时段"
                onClick={() => onChange(station.filter((_x, j) => j !== i))}
              >
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
        {station.length < MAX_STATION_WINDOWS && (
          <Button
            variant="ghost"
            className="mt-1.5 min-h-11"
            icon={<Plus className="size-4" />}
            onClick={() => onChange([...station, { start: '22:00', end: '02:00', stationId: null }])}
            data-testid="dish-station-add"
          >
            加一段档口时段
          </Button>
        )}
      </div>
    </div>
  );
}
