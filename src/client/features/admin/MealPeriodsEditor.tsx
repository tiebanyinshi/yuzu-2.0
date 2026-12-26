// 后台「餐饮规则」里的餐段与裸票餐费（8.2.8，docs/V8228_DINING_MEALS.md）：早餐、午餐、晚餐、夜宵的起止时间与价钱。
// 餐厅入口刷手牌按此刻的餐段记一行餐费（含餐的抵扣成 0）；价钱填 0 = 这一段不供餐。结束早于开始的跨过午夜（夜宵）。
// 1205-00（店主 2026-12-05 新规则）：每一段「单独卖 / 不单独计费」。1206-07 起入口不再拦：按实际定票种时不单独计费的那几段先找含它的票，
//   票种不参与的照这里的价收（票种单定了价的照票种的价）。
// 菜单配置第 2 批（MC9、MC24）：起止时间「餐饮设置」的人能改，餐费与「单独卖」照旧只有店主（能「修改经营规则设置」的人）能改。
// 店主 2026-12-15（SM40）：同一个文件里另有水吧、果吧的供应时间（BarHoursEditor）。
import { MEAL_PERIOD_LABELS, mealPeriodRange, type MealPeriod } from '@shared/dining-meals';
import { windowText, type DishWindow } from '@shared/dining-v8139';
import { BAR_OUTLETS, type BarHours, type BarOutlet } from '@shared/menu-rules';
import { centsToInput, parseYuan } from '@shared/money';
import { Button, Input, PendingBadge, Segmented } from '../../components/ui';
import { timeInputMinute } from './listOps';
import { minuteText } from '../../lib/rooms';

/** 几点：没设的、没填完的（NaN）空着 */
const TimeInput = ({ minute = NaN, disabled, onChange, label, testId }: { minute?: number; disabled: boolean; onChange: (minute: number) => void; label: string; testId: string }) => (
  <Input
    type="time"
    value={Number.isNaN(minute) ? '' : minuteText(minute)}
    disabled={disabled}
    onChange={(e) => onChange(timeInputMinute(e.target.value))}
    fullWidth={false}
    className="num h-9 w-28"
    aria-label={label}
    data-testid={testId}
  />
);

/** 有问题的写原因（保存前拦下）；没问题为 null */
export function mealPeriodsProblem(periods: readonly MealPeriod[]): string | null {
  for (const p of periods) {
    if (Number.isNaN(p.start) || Number.isNaN(p.end)) return `${MEAL_PERIOD_LABELS[p.key]}的时间没填好`;
    if (p.start === p.end) return `${MEAL_PERIOD_LABELS[p.key]}的开始和结束不能是同一时间`;
    if (!Number.isInteger(p.price) || p.price < 0) return `${MEAL_PERIOD_LABELS[p.key]}的餐费填 0 或以上的金额`;
  }
  return null;
}

export function MealPeriodsEditor({
  value,
  saved,
  onChange,
  timesEditable,
  pricesEditable,
}: {
  value: MealPeriod[];
  /** 已保存的一份：改了起止时间的提示会影响哪些地方 */
  saved: readonly MealPeriod[];
  onChange: (v: MealPeriod[]) => void;
  timesEditable: boolean;
  pricesEditable: boolean;
}) {
  const patch = (i: number, p: Partial<MealPeriod>) => onChange(value.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const retimed = value.filter((p) => {
    const was = saved.find((x) => x.key === p.key);
    return !was || was.start !== p.start || was.end !== p.end;
  });
  return (
    <div className="py-3" data-testid="meal-periods">
      <p className="flex items-center gap-2 text-[14px] font-bold">
        餐段与裸票餐费
        <PendingBadge title="店主 2026-12-05 新规则：早 07:30–10:00、午 11:30–14:00、晚 17:30–21:00、夜宵 23:30–02:00；早餐、午餐、夜宵不单独计费，晚餐 399（含餐门票 299）。可在「项目与价格 → 门票」按新规则一键设置" />
      </p>
      <p className="mt-0.5 text-[12.5px] text-ink-3">
        餐厅入口刷手牌按此刻的餐段记一行餐费：票种含这一餐的抵扣成 0，参与按实际定票种的随门票结（结账时「不单独计费」的先找含它的票），别的照这里的价钱收（票种单定了这一餐价的照票种的价）。餐费填 0 =
        这一段不供餐；结束早于开始的跨过午夜。
        {timesEditable && !pricesEditable && ' 起止时间你能改；餐费和「单独卖」只有店主能改。'}
      </p>
      <div className="mt-2 grid gap-2 2xl:grid-cols-2">
        {value.map((p, i) => (
          <div key={p.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2">
            <span className="w-10 text-[14px] font-bold">{MEAL_PERIOD_LABELS[p.key]}</span>
            <TimeInput minute={p.start} disabled={!timesEditable} onChange={(start) => patch(i, { start })} label={`${MEAL_PERIOD_LABELS[p.key]}开始`} testId={`meal-period-${p.key}-start`} />
            <span className="text-ink-3">–</span>
            <TimeInput minute={p.end} disabled={!timesEditable} onChange={(end) => patch(i, { end })} label={`${MEAL_PERIOD_LABELS[p.key]}结束`} testId={`meal-period-${p.key}-end`} />
            <span className="flex items-center gap-1">
              <span className="text-ink-3">¥</span>
              <Input
                inputMode="decimal"
                value={centsToInput(p.price)}
                disabled={!pricesEditable}
                onChange={(e) => patch(i, { price: parseYuan(e.target.value) ?? NaN })}
                fullWidth={false}
                className="num h-9 w-20"
                aria-label={`${MEAL_PERIOD_LABELS[p.key]}裸票餐费`}
                data-testid={`meal-period-${p.key}-price`}
              />
            </span>
            <Segmented
              size="sm"
              value={p.sellAlone ? 'alone' : 'included'}
              onChange={(v) => patch(i, { sellAlone: v === 'alone' })}
              ariaLabel={`${MEAL_PERIOD_LABELS[p.key]}单独卖还是不单独计费`}
              options={[
                { value: 'alone', label: '单独卖', disabled: !pricesEditable },
                { value: 'included', label: '不单独计费', disabled: !pricesEditable },
              ]}
            />
            {!Number.isNaN(p.start) && !Number.isNaN(p.end) && p.end < p.start && <span className="text-[12px] text-ink-3">{mealPeriodRange(p)}</span>}
          </div>
        ))}
      </div>
      {retimed.length > 0 && (
        <p className="mt-2 rounded-md bg-yuzu-tint px-3 py-2 text-[12.5px] text-ink-2" data-testid="meal-periods-impact">
          改了{retimed.map((p) => MEAL_PERIOD_LABELS[p.key]).join('、')}的时间：保存以后马上按新时间算——餐厅入口刷手牌按哪一餐记餐费、门票含的是哪一餐、后厨总览的「当前餐段」都跟着变。
        </p>
      )}
    </div>
  );
}

// 水吧、果吧的供应时间（店主 2026-12-15 SM40，docs/DISH_SKU_MATRIX.md 第 4.5 节）：各一段，空着 = 不限（照旧只看餐段）。
// 起止时间和餐段一样「餐饮设置」的人能改；没填完的一段 start / end 记 NaN，保存前拦下。
const BAR_LABELS: Record<BarOutlet, string> = { water: '水吧', fruit: '果吧' };

/** 有问题的写原因（保存前拦下）；没问题为 null */
export function barHoursProblem(hours: BarHours): string | null {
  for (const o of BAR_OUTLETS) {
    const w = hours[o];
    if (!w) continue;
    if (Number.isNaN(w.start) || Number.isNaN(w.end)) return `${BAR_LABELS[o]}的供应时间没填好（不限时间就点「不限」）`;
    if (w.start === w.end) return `${BAR_LABELS[o]}供应时间的开始和结束不能是同一时间（不限时间就点「不限」）`;
  }
  return null;
}

export function BarHoursEditor({ value, saved, onChange, editable }: { value: BarHours; saved: BarHours; onChange: (v: BarHours) => void; editable: boolean }) {
  const patch = (o: BarOutlet, p: Partial<DishWindow>) => onChange({ ...value, [o]: { start: NaN, end: NaN, ...value[o], ...p } });
  const changed = BAR_OUTLETS.filter((o) => JSON.stringify(value[o]) !== JSON.stringify(saved[o]));
  return (
    <div className="py-3" data-testid="bar-hours">
      <p className="text-[14px] font-bold">水吧、果吧供应时间</p>
      <p className="mt-0.5 text-[12.5px] text-ink-3">
        设了的，这一处的饮品只在供应时间里卖，再和每道菜勾的出餐时间取重叠：四个出餐时间都勾（全天）的就是整段供应时间。哪些是水吧、果吧的饮品看菜的档口1 属于哪一处，不用逐道设。空着 =
        不限，照旧只看餐段；结束早于开始的跨过午夜。套餐里的饮品跟着套餐卖，不看这里。
      </p>
      <div className="mt-2 grid gap-2 2xl:grid-cols-2">
        {BAR_OUTLETS.map((o) => {
          const w = value[o];
          return (
            <div key={o} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2">
              <span className="w-10 text-[14px] font-bold">{BAR_LABELS[o]}</span>
              <TimeInput minute={w?.start} disabled={!editable} onChange={(start) => patch(o, { start })} label={`${BAR_LABELS[o]}供应开始`} testId={`bar-hours-${o}-start`} />
              <span className="text-ink-3">–</span>
              <TimeInput minute={w?.end} disabled={!editable} onChange={(end) => patch(o, { end })} label={`${BAR_LABELS[o]}供应结束`} testId={`bar-hours-${o}-end`} />
              {w ? (
                <>
                  {!Number.isNaN(w.start) && !Number.isNaN(w.end) && w.start !== w.end && <span className="text-[12px] text-ink-3">{windowText(w)}</span>}
                  {editable && (
                    <Button size="sm" variant="ghost" onClick={() => onChange({ ...value, [o]: null })} data-testid={`bar-hours-${o}-clear`}>
                      不限
                    </Button>
                  )}
                </>
              ) : (
                <span className="text-[12px] text-ink-3">不限</span>
              )}
            </div>
          );
        })}
      </div>
      {changed.length > 0 && (
        <p className="mt-2 rounded-md bg-yuzu-tint px-3 py-2 text-[12.5px] text-ink-2" data-testid="bar-hours-impact">
          改了{changed.map((o) => BAR_LABELS[o]).join('、')}的供应时间：保存以后马上按新时间算——不在时间里的饮品点单页、吧台、平板、房态点单都点不了。
        </p>
      )}
    </div>
  );
}
