// 8.2.30 收银合并的餐饮补全（docs/V8230_CASHIER.md 第 4 节）：
//   · 出品单的标记（CM-16）：一道或整单标等叫（先不做，点「起菜」再做）、加急、打包；只是标记，不动金额；
//   · 沽清一键恢复（CM-17）：开市时把今天的沽清、限量全部取消（柚子的沽清本来按营业日记，第二天自动不算）。
// 分次上菜（CM-19）在 dining.ts 的 kitchenAction，待催（CM-18）在 tables.ts 的桌台看板。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { diningSlotOf } from '@shared/dining';
import { can } from '@shared/permissions';
import { isEntBarStaff } from '@shared/store-sections';
import { guard, guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { businessDate } from './frontdesk/index';
import { cupLabels } from './cup-label-data';
import { kitchenBoard } from './dining';
import { loadDiningOutlets } from './dining-v8139';
import { registerKitchenChanges } from './kitchen-print';
import { paperKitchenDone } from './kitchen-screen';

const FlagsInput = z
  .object({
    ids: z.array(z.number().int().positive()).min(1, '请选菜').max(100, '一次最多 100 道'),
    hold: z.boolean().optional(),
    urgent: z.boolean().optional(),
    takeaway: z.boolean().optional(),
  })
  .refine((x) => x.hold !== undefined || x.urgent !== undefined || x.takeaway !== undefined, '请选要标什么');

const FLAG_LABELS = { hold: '等叫', urgent: '加急', takeaway: '打包' } as const;

/**
 * 标记出品单：按 id 升序锁住这几道。等叫只能标在还没开始做的（待做）；「起菜」= 取消等叫；加急、打包在没上菜之前都能改。
 * 已退、已上菜的跳过不了：整批拒绝，页面刷新后重选
 */
export async function setKitchenFlags(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ updated: number }> {
  const input = parse(FlagsInput, raw);
  const ids = [...new Set(input.ids)].sort((a, b) => a - b);
  return withTx(deps.sql, async (tx) => {
    const at = ctx.at ?? new Date();
    const rows = await tx<{ id: number; status: string; name: string; hold: boolean; urgent: boolean }[]>`
      SELECT k.id, k.status, l.name, k.hold, k.urgent FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id
      WHERE k.id IN ${tx(ids)} AND k.store_id = ${currentStoreId()} ORDER BY k.id FOR UPDATE OF k`;
    if (rows.length !== ids.length) throw conflict('DISH_CHANGED', '有菜已经不在了，请刷新');
    const done = rows.find((r) => r.status === 'served' || r.status === 'cancelled');
    if (done) throw conflict('DISH_CHANGED', `「${done.name}」已经${done.status === 'served' ? '上菜' : '退了'}，请刷新后重选`);
    if (input.hold === true) {
      const started = rows.find((r) => r.status !== 'queued');
      if (started) throw conflict('DISH_STARTED', `「${started.name}」厨房已经开始做了，不能再等叫`);
      // 套餐在别的档口的子项（Codex 审查 06b2eee）：有一样开始做了也不能等叫。出品单已锁，子项单开始做要先对出品单加共享锁，这里读到的不会过时
      const [part] = await tx<{ name: string }[]>`
        SELECT name FROM kitchen_item_parts WHERE kitchen_item_id IN ${tx(ids)} AND split AND status IN ('cooking', 'done') ORDER BY id LIMIT 1`;
      if (part) throw conflict('DISH_STARTED', `套餐里的「${part.name}」别的档口已经开始做了，不能再等叫`);
    }
    await tx`
      UPDATE kitchen_items SET
        hold = ${input.hold ?? tx`hold`},
        urgent = ${input.urgent ?? tx`urgent`},
        takeaway = ${input.takeaway ?? tx`takeaway`}
      WHERE id IN ${tx(ids)}`;
    // 餐厅第 2 批（ZB17）：新加急的、等叫起菜的，给打过这几道的每张厨房单各补一张小单（出品单已锁；原单还没交给打印机的不补）
    const actor = ctx.actor.id;
    if (input.urgent === true) {
      const fresh = rows.filter((r) => !r.urgent).map((r) => Number(r.id));
      if (fresh.length) await registerKitchenChanges(tx, { kitchenItemIds: fresh, kind: 'urgent', at, actorId: actor });
    }
    if (input.hold === false) {
      const fired = rows.filter((r) => r.hold).map((r) => Number(r.id));
      if (fired.length) {
        await registerKitchenChanges(tx, { kitchenItemIds: fired, kind: 'fire', at, actorId: actor });
        // 厨房屏关着（菜品 SKU 表第 2 批 2c，SM22）：起菜出单就算已出餐
        await paperKitchenDone(tx, { itemIds: fired, at, actorId: actor });
      }
    }
    const what = (Object.keys(FLAG_LABELS) as (keyof typeof FLAG_LABELS)[])
      .filter((k) => input[k] !== undefined)
      .map((k) => (k === 'hold' && input.hold === false ? '起菜' : `${input[k] ? '' : '取消'}${FLAG_LABELS[k]}`));
    await auditOp(tx, ctx, {
      action: 'dining_kitchen_flags',
      targetType: 'kitchen_item',
      targetId: ids[0]!,
      detail: { ids, summary: `${what.join('、')}：${rows.map((r) => r.name).join('、')}`.slice(0, 200) },
      businessDate: await businessDate(tx, deps, at),
    });
    return { updated: ids.length };
  });
}

/** 沽清一键恢复（CM-17）：取消今天全部的沽清与限量（记审计，列出取消了哪几道） */
export async function restoreAllLimits(deps: Deps, ctx: OpContext): Promise<{ restored: number }> {
  return withTx(deps.sql, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const barOnly = isEntBarStaff(ctx.actor) && !can(ctx.actor, 'dish.restaurant');
    // 与下单扣沽清同一个顺序：按菜品 id 升序先锁住，再删
    await tx`SELECT item_id FROM dish_limits WHERE business_date = ${today} ORDER BY item_id FOR UPDATE`;
    let allowedIds: number[] | null = null;
    if (barOnly) {
      const outlets = await loadDiningOutlets(tx);
      const rows = await tx<{ itemId: number; diningOutlet: string | null; diningGroup: string; category: string; stationName: string | null }[]>`
        SELECT d.item_id, i.dining_outlet, i.dining_group, i.category, s.name AS station_name
        FROM dish_limits d JOIN service_items i ON i.id = d.item_id LEFT JOIN kitchen_stations s ON s.id = i.station_id
        WHERE d.business_date = ${today} ORDER BY d.item_id`;
      allowedIds = rows
        .filter((r) => diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, outlets).outlet !== 'restaurant')
        .map((r) => Number(r.itemId));
      if (!allowedIds.length) return { restored: 0 };
    }
    const gone = await tx<{ itemId: number; name: string; remaining: number }[]>`
      DELETE FROM dish_limits d USING service_items i
      WHERE i.id = d.item_id AND d.business_date = ${today} ${allowedIds ? tx`AND d.item_id IN ${tx(allowedIds)}` : tx``}
      RETURNING d.item_id, i.name, d.remaining`;
    if (gone.length) {
      await auditOp(tx, ctx, {
        action: 'dish_limit_set',
        targetType: 'item',
        targetId: Number(gone[0]!.itemId),
        detail: { summary: `沽清全部恢复（${gone.length} 道）：${gone.map((g) => g.name).join('、')}`.slice(0, 200), remaining: null },
        businessDate: today,
      });
    }
    return { restored: gone.length };
  });
}

export function registerDiningV8230Routes(app: FastifyInstance, deps: Deps) {
  app.get('/api/dining/cup-labels/:orderNo', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) =>
    cupLabels(deps.sql, parse(z.object({ orderNo: z.string().trim().min(1).max(40) }), req.params).orderNo),
  );
  app.post('/api/dining/items/flags', { preHandler: guard('dining.order') }, async (req) => setKitchenFlags(deps, req.body, ctxOf(req)));
  app.post('/api/kitchen/limits/restore-all', { preHandler: guard('dining.kitchen') }, async (req) => {
    const r = await restoreAllLimits(deps, ctxOf(req));
    return { ...r, board: await kitchenBoard(deps.sql, deps) };
  });
}
