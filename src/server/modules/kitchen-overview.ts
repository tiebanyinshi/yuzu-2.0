// 后厨总览的人数（店主 2026-12-05，docs/KITCHEN_OVERVIEW.md）：自助餐每个餐段进了几位（餐厅入口的进餐登记）、员工食堂每一餐打了几次卡。
// 只读、不加表；后厨与吧台的数在页面上从厨房看板（GET /api/kitchen）现算，不在这里重复。

import type { FastifyInstance } from 'fastify';
import { minuteOfDay } from '@shared/business-date';
import { MEAL_LABELS } from '@shared/canteen';
import { MEAL_PERIOD_LABELS, mealPeriodAt, mealPeriodRange, type MealPeriodKey } from '@shared/dining-meals';
import type { KitchenHeadcount } from '@shared/kitchen-overview';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import type { Deps } from '../lib/context';
import { currentStoreId } from '../lib/store-context';
import { canteenToday } from './canteen';
import { loadDiningRules } from './dining';
import { enabledErpModules } from './erp';
import { businessDate } from './frontdesk/index';

export async function kitchenHeadcount(db: Db, deps: Deps, now = new Date()): Promise<KitchenHeadcount> {
  const date = await businessDate(db, deps, now);
  const rules = await loadDiningRules(db);
  // 开着的餐段（价钱大于 0），按开始时间
  const periods = rules.mealPeriods.filter((p) => p.price > 0).sort((a, b) => a.start - b.start);
  const rows = await db<{ period: MealPeriodKey; included: number; paid: number }[]>`
    SELECT e.period,
           count(DISTINCT e.visit_id) FILTER (WHERE e.kind = 'included')::int AS included,
           count(DISTINCT e.visit_id) FILTER (WHERE e.kind = 'paid')::int AS paid
    FROM meal_entries e JOIN bill_lines l ON l.id = e.line_id
    WHERE e.store_id = ${currentStoreId()} AND e.business_date = ${date} AND l.status = 'active'
    GROUP BY e.period`;
  const buffet: KitchenHeadcount['buffet'] = {
    current: mealPeriodAt(rules.mealPeriods, minuteOfDay(now, deps.config.timezone))?.key ?? null,
    periods: periods.map((p) => {
      const r = rows.find((x) => x.period === p.key);
      return { key: p.key, label: MEAL_PERIOD_LABELS[p.key], range: mealPeriodRange(p), included: r?.included ?? 0, paid: r?.paid ?? 0 };
    }),
  };

  // 员工食堂按 ERP 的模块开关（ADMIN_SECTION_MODULES）：关着不给
  let canteen: KitchenHeadcount['canteen'] = null;
  if ((await enabledErpModules(db)).has('canteen')) {
    const t = await canteenToday(db, deps.config, now.getTime());
    const [s] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM canteen_employees WHERE active`;
    canteen = {
      current: t.current?.meal ?? null,
      staff: s?.n ?? 0,
      meals: t.meals.map((m) => ({ meal: m.meal, label: MEAL_LABELS[m.meal], enabled: m.enabled, eaten: t.counts[m.meal] ?? 0 })),
    };
  }
  return { businessDate: date, buffet, canteen };
}

export function registerKitchenOverviewRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/kitchen/headcount', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async () => kitchenHeadcount(deps.sql, deps));
}
