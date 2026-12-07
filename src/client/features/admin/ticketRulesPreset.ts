/**
 * 1205-00「按 2026-12-05 新规则设置」（店主 2026-12-05：门票配置、餐饮的餐段与裸票餐费照最新规则；「套餐那一块跟旧有系统上的项目有差异，请以新版为准」）。
 * 这里只算「要改哪几样」（纯函数，用例直接调）：页面按顺序走现有的接口（票种、餐饮规则、前台规则），每一步照旧核权限、记审计；
 * 按名字认票种，已经是新规则的那几样不再提交，按第二遍什么也不改。
 *
 *   门票               12 小时  24 小时  含几餐  含哪几段              这张票吃晚餐
 *   非餐门票（原不含餐）   499      599      0       —                    399
 *   含餐门票（晚餐另付）   699      899      3       早餐、午餐、夜宵        299
 *   含四餐门票           998      1198     4       哪一段都算              —（含）
 *   夜间票 21:00–11:00   599      599      2       早餐、夜宵              —
 * 餐段：早餐 07:30–10:00、午餐 11:30–14:00、夜宵 23:30–02:00 不单独计费；晚餐 17:30–21:00 单独卖 399。跳档宽限 30 分钟。
 * 服务费 10%（规则表「全场消费加 10%，配上了要在全部账单内体现」；后台「前台规则」里的服务费比例，按钮之外默认 0 = 不收）。
 * 全日自助餐停用（还有团队套餐用着的不停，写明先换套餐）。待确认的几样见 PendingBadge 与交接说明。
 * 1206-07（店主 2026-12-06）：这四种票都勾上「参与按实际定票种」（结账时按吃了哪几餐、在店多久、进出时间取应收最少的那一种，docs/TICKET_PICK.md）。
 */
import { ticketWindowText, type TicketType } from '@shared/checkout';
import { MEAL_PERIOD_LABELS, mealPeriodRange, type MealPeriod, type MealPeriodKey } from '@shared/dining-meals';
import { formatYuan } from '@shared/money';

interface TicketSpec {
  name: string;
  /** 旧名字：找到了改名（保留原来的编号，接待记录、团购券、次卡都还认它） */
  formerly: string[];
  price12h: number;
  price24h: number;
  meals: number;
  mealPeriods: MealPeriodKey[];
  mealPrices: Partial<Record<MealPeriodKey, number>>;
  window: { start: number; end: number } | null;
  note: string;
  sortOrder: number;
}

const at = (h: number, m = 0) => h * 60 + m;

export const TICKETS_1205: readonly TicketSpec[] = [
  {
    name: '非餐门票',
    formerly: ['不含餐'],
    price12h: 49900,
    price24h: 59900,
    meals: 0,
    mealPeriods: [],
    mealPrices: { dinner: 39900 },
    window: null,
    note: '入场 12 / 24 小时，不含餐；晚餐另付 399',
    sortOrder: 10,
  },
  {
    name: '含餐门票（晚餐另付）',
    formerly: ['含餐门票'],
    price12h: 69900,
    price24h: 89900,
    meals: 3,
    mealPeriods: ['breakfast', 'lunch', 'supper'],
    mealPrices: { dinner: 29900 },
    window: null,
    note: '早餐、午餐、夜宵任选 3 餐；晚餐另付 299',
    sortOrder: 20,
  },
  {
    name: '含四餐门票',
    formerly: [],
    price12h: 99800,
    // 规则表只给了 12 小时 998：24 小时档先按 12 小时档 + 200 填（同含餐门票 699 → 899 的差价），待确认
    price24h: 119800,
    meals: 4,
    mealPeriods: [],
    mealPrices: {},
    window: null,
    note: '早餐、午餐、夜宵任选 3 餐 + 晚餐',
    sortOrder: 25,
  },
  {
    name: '夜间票',
    formerly: [],
    price12h: 59900,
    price24h: 59900,
    meals: 2,
    mealPeriods: ['breakfast', 'supper'],
    mealPrices: {},
    window: { start: at(21), end: at(11) },
    note: '21:00 入场到次日 11:00 离场；含早餐、夜宵任选 2 餐',
    sortOrder: 35,
  },
];

/** 停用的旧票种（还有团队套餐用着的不停） */
export const RETIRED_1205 = '全日自助餐';

/** 餐段：时间、价钱（不单独计费的那几段的价钱是含餐抵扣时记的原价，原来是 0 的按价目表 1119 的零售价填）、能不能单买 */
const PERIODS_1205: Record<MealPeriodKey, { start: number; end: number; sellAlone: boolean; price: number | null; fallback: number }> = {
  breakfast: { start: at(7, 30), end: at(10), sellAlone: false, price: null, fallback: 9900 },
  lunch: { start: at(11, 30), end: at(14), sellAlone: false, price: null, fallback: 19900 },
  dinner: { start: at(17, 30), end: at(21), sellAlone: true, price: 39900, fallback: 39900 },
  supper: { start: at(23, 30), end: at(2), sellAlone: false, price: null, fallback: 9900 },
};

export const GRACE_1205 = 30;
/** 规则表的服务费 10%（万分之 1000） */
export const SERVICE_FEE_1205 = 1000;

/** 现在的设置（页面从现有接口取来） */
export interface PresetState {
  /** 全部票种（含停用的） */
  types: readonly TicketType[];
  mealPeriods: readonly MealPeriod[];
  graceMinutes: number;
  /** 前台规则里现在的服务费（万分之几） */
  serviceFeeBp: number;
  /** 在用的团队套餐（看全日自助餐还有没有人用）；取不到为 null（不停用，写明原因） */
  packages: readonly { name: string; ticketTypeId: number | null }[] | null;
}

/** 一步：走哪个接口、给人看的一句 */
export interface PresetStep {
  method: 'post' | 'put';
  url: string;
  body: Record<string, unknown>;
  label: string;
}

const sameKeys = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k) => b.includes(k));
const samePrices = (a: Partial<Record<MealPeriodKey, number>>, b: Partial<Record<MealPeriodKey, number>>) => {
  const keys = (x: Partial<Record<MealPeriodKey, number>>) => (Object.keys(x) as MealPeriodKey[]).filter((k) => x[k] !== undefined);
  return sameKeys(keys(a), keys(b)) && keys(a).every((k) => a[k] === b[k]);
};
const periodsText = (ks: readonly MealPeriodKey[]) => ks.map((k) => MEAL_PERIOD_LABELS[k]).join('、');

function ticketText(s: TicketSpec): string {
  const meals = s.meals === 0 ? '不含餐' : `含 ${s.meals} 餐（${s.mealPeriods.length ? `${periodsText(s.mealPeriods)}任选` : '哪一餐都算'}）`;
  const own = (Object.keys(s.mealPrices) as MealPeriodKey[]).map((k) => `${MEAL_PERIOD_LABELS[k]}另付 ${formatYuan(s.mealPrices[k]!)}`);
  const window = s.window ? `只能 ${ticketWindowText(s.window)} 入场；` : '';
  return `${window}12 小时 ${formatYuan(s.price12h)} / 24 小时 ${formatYuan(s.price24h)}，${[meals, ...own].join('，')}；参与按实际定票种`;
}

/** 照新规则要改哪几样；notes 是没改、要人处理的（全日自助餐还有套餐在用） */
export function rulesPresetPlan(state: PresetState): { steps: PresetStep[]; notes: string[] } {
  const steps: PresetStep[] = [];
  const notes: string[] = [];
  for (const spec of TICKETS_1205) {
    const cur = state.types.find((t) => t.name === spec.name) ?? state.types.find((t) => spec.formerly.includes(t.name)) ?? null;
    const body = {
      name: spec.name,
      price12h: spec.price12h,
      price24h: spec.price24h,
      note: spec.note,
      active: true,
      isDefault: cur?.isDefault ?? false,
      sortOrder: spec.sortOrder,
      meals12h: spec.meals,
      meals24h: spec.meals,
      mealPeriods: spec.mealPeriods,
      mealPrices: spec.mealPrices,
      windowStart: spec.window?.start ?? null,
      windowEnd: spec.window?.end ?? null,
      autoPick: true,
    };
    if (!cur) {
      steps.push({ method: 'post', url: '/api/frontdesk/ticket-types', body, label: `新增「${spec.name}」：${ticketText(spec)}` });
      continue;
    }
    const unchanged =
      cur.name === body.name &&
      cur.price12h === body.price12h &&
      cur.price24h === body.price24h &&
      cur.note === body.note &&
      cur.active &&
      cur.sortOrder === body.sortOrder &&
      cur.meals12h === body.meals12h &&
      cur.meals24h === body.meals24h &&
      sameKeys(cur.mealPeriods, body.mealPeriods) &&
      samePrices(cur.mealPrices, body.mealPrices) &&
      cur.windowStart === body.windowStart &&
      cur.windowEnd === body.windowEnd &&
      !!cur.autoPick;
    if (unchanged) continue;
    const head = cur.name === spec.name ? `「${spec.name}」改成` : `「${cur.name}」改名「${spec.name}」`;
    steps.push({ method: 'put', url: `/api/frontdesk/ticket-types/${cur.id}`, body, label: `${head}：${ticketText(spec)}${cur.active ? '' : '（重新启用）'}` });
  }

  const retired = state.types.find((t) => t.name === RETIRED_1205 && t.active);
  if (retired) {
    const users = state.packages?.filter((p) => p.ticketTypeId === retired.id) ?? null;
    if (users === null) notes.push(`「${RETIRED_1205}」没有停用：取不到团队套餐（看不了有没有套餐在用），请到「团队接待 → 套餐」核对后在这里手动停用`);
    else if (users.length) notes.push(`「${RETIRED_1205}」没有停用：团队套餐 ${users.map((p) => `「${p.name}」`).join('、')}还在用它，先把套餐换成别的票种再停用`);
    else {
      const { id, name, price12h, price24h, note, sortOrder } = retired;
      steps.push({
        method: 'put',
        url: `/api/frontdesk/ticket-types/${id}`,
        body: { name, price12h, price24h, note, active: false, isDefault: false, sortOrder },
        label: `停用「${name}」（新规则里没有；已在店的客人照旧按原票价结账）`,
      });
    }
  }

  const periods = state.mealPeriods.map((p) => {
    const s = PERIODS_1205[p.key];
    return { ...p, start: s.start, end: s.end, sellAlone: s.sellAlone, price: s.price ?? (p.price > 0 ? p.price : s.fallback) };
  });
  const periodsChanged = periods.some((p, i) => {
    const o = state.mealPeriods[i]!;
    return p.start !== o.start || p.end !== o.end || p.price !== o.price || p.sellAlone !== o.sellAlone;
  });
  if (periodsChanged) {
    const text = (p: MealPeriod) => `${MEAL_PERIOD_LABELS[p.key]} ${mealPeriodRange(p)}`;
    const notAlone = periods.filter((p) => !p.sellAlone).map(text);
    const alone = periods.filter((p) => p.sellAlone).map((p) => `${text(p)} 单独卖 ${formatYuan(p.price)}`);
    steps.push({
      method: 'put',
      url: '/api/admin/dining/rules',
      body: { mealPeriods: periods },
      label: `餐段：${[notAlone.length ? `${notAlone.join('、')} 不单独计费（结账定票种时先找含这一餐的票）` : '', alone.join('、')].filter(Boolean).join('；')}`,
    });
  }

  // 前台规则一步写：跳档宽限与服务费（只写变了的那几项）
  const rules: Record<string, number> = {};
  const said: string[] = [];
  if (state.graceMinutes !== GRACE_1205) {
    rules.overtimeGraceMinutes = GRACE_1205;
    said.push(`门票跳档宽限 ${state.graceMinutes} → ${GRACE_1205} 分钟（所有门票超时 30 分钟以内不跳档）`);
  }
  if (state.serviceFeeBp !== SERVICE_FEE_1205) {
    rules.serviceFeeBp = SERVICE_FEE_1205;
    said.push(`手牌结账服务费 ${state.serviceFeeBp / 100}% → ${SERVICE_FEE_1205 / 100}%（每张单另起一行「服务费」，按扣掉打折以后的消费算）`);
  }
  if (said.length) steps.push({ method: 'put', url: '/api/frontdesk/rules', body: rules, label: said.join('；') });
  return { steps, notes };
}
