// 后台「餐饮规则」里的餐段与裸票餐费（8.2.8，docs/V8228_DINING_MEALS.md）：早餐、午餐、晚餐、夜宵的起止时间与价钱。
// 餐厅入口刷手牌按此刻的餐段记一行餐费（含餐的抵扣成 0）；价钱填 0 = 这一段不供餐。结束早于开始的跨过午夜（夜宵）。
// 1205-00（店主 2026-12-05 新规则）：每一段「单独卖 / 不单独计费」。1206-07 起入口不再拦：按实际定票种时不单独计费的那几段先找含它的票，
//   票种不参与的照这里的价收（票种单定了价的照票种的价）。
// 菜单配置第 2 批（MC9、MC24）：起止时间「餐饮设置」的人能改，餐费与「单独卖」照旧只有店主（能「修改经营规则设置」的人）能改。
import { MEAL_PERIOD_LABELS, mealPeriodRange, type MealPeriod } from '@shared/dining-meals';
import { centsToInput, parseYuan } from '@shared/money';
import { Input, PendingBadge, Segmented } from '../../components/ui';

const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromTime = (v: string) => {
  const [h, m] = v.split(':').map(Number);
  return Number.isInteger(h) && Number.isInteger(m) ? h! * 60 + m! : NaN;
};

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
            <Input
              type="time"
              value={Number.isNaN(p.start) ? '' : toTime(p.start)}
              disabled={!timesEditable}
              onChange={(e) => patch(i, { start: fromTime(e.target.value) })}
              fullWidth={false}
              className="num h-9 w-28"
              aria-label={`${MEAL_PERIOD_LABELS[p.key]}开始`}
              data-testid={`meal-period-${p.key}-start`}
            />
            <span className="text-ink-3">–</span>
            <Input
              type="time"
              value={Number.isNaN(p.end) ? '' : toTime(p.end)}
              disabled={!timesEditable}
              onChange={(e) => patch(i, { end: fromTime(e.target.value) })}
              fullWidth={false}
              className="num h-9 w-28"
              aria-label={`${MEAL_PERIOD_LABELS[p.key]}结束`}
              data-testid={`meal-period-${p.key}-end`}
            />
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
