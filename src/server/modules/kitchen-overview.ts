// 后厨总览的人数（店主 2026-12-05，docs/KITCHEN_OVERVIEW.md）：自助餐每个餐段进了几位（餐厅入口的进餐登记）、员工食堂每一餐打了几次卡。
// 只读、不加表；后厨与吧台的数在页面上从厨房看板（GET /api/kitchen）现算，不在这里重复。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { minuteOfDay } from '@shared/business-date';
import { MEAL_LABELS } from '@shared/canteen';
import { MEAL_PERIOD_LABELS, mealPeriodAt, mealPeriodRange, type MealPeriodKey } from '@shared/dining-meals';
import { MAX_TRAY_NAME, TRAY_EVENT_KINDS, type BuffetTray, type KitchenHeadcount } from '@shared/kitchen-overview';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import { conflict, notFound } from '../lib/errors';
import { parse } from '../lib/validate';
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
           count(DISTINCT e.visit_id) FILTER (WHERE e.kind IN ('included', 'ticket'))::int AS included,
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

// ───────── 自助餐托盘（8.3.89，docs/KITCHEN_OVERVIEW.md 第 2.2 节）：托盘名单 + 只追加的「低了 / 补满了」，现在怎样取最新一条 ─────────

/** 这家店的托盘（all 为真时带停用的，后台用），每个带最新的一条 */
export async function listTrays(db: Db, all = false): Promise<BuffetTray[]> {
  return db<BuffetTray[]>`
    SELECT t.id, t.name, t.sort_order, t.active,
           CASE WHEN e.id IS NULL THEN NULL ELSE json_build_object('id', e.id, 'kind', e.kind, 'at', e.created_at, 'staffName', s.display_name) END AS last
    FROM buffet_trays t
    LEFT JOIN LATERAL (SELECT id, kind, created_at, staff_id FROM buffet_tray_events WHERE tray_id = t.id ORDER BY id DESC LIMIT 1) e ON true
    LEFT JOIN staff s ON s.id = e.staff_id
    WHERE t.store_id = ${currentStoreId()} ${all ? db`` : db`AND t.active`}
    ORDER BY t.active DESC, t.sort_order, t.id`;
}

const TrayName = z.string('请填托盘名').trim().min(1, '请填托盘名').max(MAX_TRAY_NAME, `托盘名最多 ${MAX_TRAY_NAME} 个字`);
const TrayInput = z.object({ name: TrayName, sortOrder: z.number().int().min(0).max(9999).default(0), active: z.boolean().default(true) });

const nameTaken = (e: unknown) => (e as { code?: string; constraint_name?: string }).constraint_name === 'buffet_trays_active_name_uq';

export function registerKitchenOverviewRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/kitchen/headcount', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async () => kitchenHeadcount(sql, deps));

  // 楼面、后厨看与点：低了 / 补满了（同一个操作编号重发只记一条）
  app.get('/api/kitchen/trays', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async () => listTrays(sql));
  app.post('/api/kitchen/trays/:id/events', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const body = parse(
      z.object({
        clientKey: z.uuid('操作编号不正确'),
        kind: z.enum(TRAY_EVENT_KINDS, '只能是低了或补满了'),
        // 点的时候屏幕上这个托盘最新的一条（没记过为空）：只有它还是最新的才记（Codex 审查 #244：结果不确定的那一次
        // 晚到时，只要这个托盘之后有人点过就不会再生效；同一屏上点两下也只记一条）
        expectedLast: z.number().int().positive().nullable(),
      }),
      req.body,
    );
    await sql.begin(async (tx) => {
      // 只锁这个托盘一行（没有别的锁，不会成环）
      const [tray] = await tx<{ active: boolean }[]>`SELECT active FROM buffet_trays WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
      if (!tray) throw notFound('没有这个托盘');
      // 同一个操作编号重发：已经记过就照旧返回
      const [seen] = await tx<{ trayId: number; kind: string }[]>`SELECT tray_id, kind FROM buffet_tray_events WHERE client_key = ${body.clientKey}`;
      if (seen) {
        // 同一个编号原样重提：照旧返回；内容不同（别的托盘、别的动作）明确拒绝
        if (Number(seen.trayId) !== id || seen.kind !== body.kind) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的业务，请刷新页面后重新发起');
        return;
      }
      if (!tray.active) throw conflict('TRAY_INACTIVE', '这个托盘已经停用了，刷新一下');
      const [cur] = await tx<{ id: number }[]>`SELECT id FROM buffet_tray_events WHERE tray_id = ${id} ORDER BY id DESC LIMIT 1`;
      if ((cur ? Number(cur.id) : null) !== body.expectedLast) throw conflict('TRAY_CHANGED', '这个托盘刚有人点过，看一眼新的颜色再点');
      await tx`INSERT INTO buffet_tray_events (tray_id, kind, client_key, staff_id) VALUES (${id}, ${body.kind}, ${body.clientKey}, ${req.actor!.id})`;
    });
    return listTrays(sql);
  });

  // 后台「餐饮 → 档口与出品」：加、改名、排序、停用（不删）
  app.get('/api/admin/dining/trays', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async () => listTrays(sql, true));
  app.post('/api/admin/dining/trays', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    const b = parse(TrayInput, req.body);
    try {
      await sql.begin((tx) => tx`INSERT INTO buffet_trays (store_id, name, sort_order, active, created_by) VALUES (${currentStoreId()}, ${b.name}, ${b.sortOrder}, ${b.active}, ${req.actor!.id})`);
    } catch (e) {
      if (nameTaken(e)) throw conflict('TRAY_NAME_TAKEN', `已经有在用的托盘叫「${b.name}」`);
      throw e;
    }
    return listTrays(sql, true);
  });
  app.put('/api/admin/dining/trays/:id', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const b = parse(TrayInput, req.body);
    try {
      const done = await sql`UPDATE buffet_trays SET name = ${b.name}, sort_order = ${b.sortOrder}, active = ${b.active} WHERE id = ${id} AND store_id = ${currentStoreId()}`;
      if (done.count === 0) throw notFound('没有这个托盘');
    } catch (e) {
      if (nameTaken(e)) throw conflict('TRAY_NAME_TAKEN', `已经有在用的托盘叫「${b.name}」`);
      throw e;
    }
    return listTrays(sql, true);
  });
}
