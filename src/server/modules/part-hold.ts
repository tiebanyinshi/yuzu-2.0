// 包房套餐拆分等叫（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》第 6 条，RS4，docs/DINING_ROOM_SETS.md 第 5 节）：
//   · 包房套餐下单以后，套餐里每道菜各一张子项单（dining.ts 的 createKitchenItems 写 split）；这里给其中一道或几道标等叫 / 起菜；
//   · 等叫只能标在还没开始做的（待做）；起菜 = 取消等叫，给打过这几道的厨房单补一张「起菜」小单（只写这几道，ZB17）；
//   · 整套等叫照旧在出品单（POST /api/dining/items/flags），两样各管各的：整套起菜以后，单独等叫的照旧等着；
//   · 套餐那一张上齐了菜，单独等叫的自动起菜（releaseHeldParts），不会在厨房屏上一直等着、又没处起菜。
// 加锁（docs/LOCKING.md「出品」）：与厨房开始做子项单（kitchenPartAction）同一个先后——它们的出品单（id 升序 FOR KEY SHARE）→
// 子项单（id 升序 FOR UPDATE）→ 补的厨房小单（registerKitchenChanges：原单 FOR SHARE）。标记幂等（再标一次一样的不变），不另记操作编号。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { KitchenPartStatus, KitchenStatus } from '@shared/dining';
import { guard } from '../auth/guard';
import type { Db, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { businessDate, setTxTimeouts } from './frontdesk/index';
import { registerKitchenChanges } from './kitchen-print';

/** 还没上的菜（PendingDish）单独出的子项单：包房套餐的每一道、普通套餐在别的档口出的那几样；没有的为 null */
export const pendingPartsColumn = (db: Db) => db`
  (SELECT json_agg(json_build_object('id', p.id, 'itemId', p.item_id, 'name', p.name, 'quantity', p.quantity, 'status', p.status, 'hold', p.hold) ORDER BY p.id)
   FROM kitchen_item_parts p WHERE p.kitchen_item_id = k.id AND p.split AND p.status <> 'cancelled') AS parts`;

const PartFlagsInput = z.object({
  ids: z.array(z.number().int().positive(), '请选菜').min(1, '请选菜').max(100, '一次最多 100 道'),
  hold: z.boolean('请指明等叫还是起菜'),
});

/** 标等叫 / 起菜（一道或几道，可以跨几份套餐）；返回改了几道 */
export async function setPartHold(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ updated: number }> {
  const input = parse(PartFlagsInput, raw);
  const ids = [...new Set(input.ids)].sort((a, b) => a - b);
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    const store = currentStoreId();
    // 先锁套餐那一张（与子项单开始做同一个先后；KEY SHARE 不挡退菜、整套等叫），再锁子项单
    const combos = await tx<{ id: number; status: KitchenStatus; name: string; hold: boolean }[]>`
      SELECT k.id, k.status, bl.name, k.hold FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id
      WHERE k.id IN (SELECT kitchen_item_id FROM kitchen_item_parts WHERE id IN ${tx(ids)} AND store_id = ${store}) AND k.store_id = ${store}
      ORDER BY k.id FOR KEY SHARE OF k`;
    const parts = await tx<{ id: number; kitchenItemId: number; name: string; status: KitchenPartStatus; split: boolean; hold: boolean }[]>`
      SELECT id, kitchen_item_id, name, status, split, hold FROM kitchen_item_parts WHERE id IN ${tx(ids)} AND store_id = ${store} ORDER BY id FOR UPDATE`;
    if (parts.length !== ids.length) throw conflict('DISH_CHANGED', '有菜已经不在了，请刷新');
    const comboOf = new Map(combos.map((c) => [Number(c.id), c]));
    for (const p of parts) {
      const c = comboOf.get(Number(p.kitchenItemId));
      if (!p.split) throw unprocessable('PART_HOLD_INVALID', `「${p.name}」跟着套餐一起出，不能单独等叫`);
      // 套餐已经上齐的：不能再等叫（上齐时单独等叫的已经自动起菜，见 releaseHeldParts）；起菜照常（没有要改的就不变）
      if (!c || (c.status === 'served' && input.hold) || c.status === 'cancelled' || p.status === 'cancelled') {
        throw conflict('DISH_CHANGED', `「${p.name}」已经${c?.status === 'served' ? '上菜' : '退了'}，请刷新后重选`);
      }
      if (input.hold && p.status !== 'queued') throw conflict('DISH_STARTED', `「${p.name}」厨房已经${p.status === 'done' ? '出餐' : '开始做'}了，不能再等叫`);
    }
    const changing = parts.filter((p) => p.hold !== input.hold);
    if (changing.length) {
      await tx`UPDATE kitchen_item_parts SET hold = ${input.hold} WHERE id IN ${tx(changing.map((p) => p.id))}`;
      // 起菜：给打过这几道的厨房单补一张起菜小单（只写这几道）；整套还在等叫的不补（整套起菜时一起写）
      const fired = changing.filter((p) => !comboOf.get(Number(p.kitchenItemId))!.hold);
      if (!input.hold && fired.length) await fireParts(tx, fired, at, ctx.actor.id);
    }
    const names = [...new Set(parts.map((p) => Number(p.kitchenItemId)))].map(
      (k) =>
        `「${comboOf.get(k)!.name}」里的${parts
          .filter((p) => Number(p.kitchenItemId) === k)
          .map((p) => p.name)
          .join('、')}`,
    );
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'dining_kitchen_flags',
      targetType: 'kitchen_item',
      targetId: Number(parts[0]!.kitchenItemId),
      detail: { partIds: ids, summary: `${input.hold ? '单独等叫' : '单独起菜'}：${names.join('；')}`.slice(0, 200) },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    return { updated: changing.length };
  });
}

/**
 * 套餐那一张上齐了菜（服务员点上菜，或「出餐即算上菜」）：还单独等叫着的子项单自动起菜（补起菜小单），厨房照常做完。
 * 在调用方锁住这张出品单（FOR UPDATE）以后：子项单 → 原厨房单 FOR SHARE，与单道起菜同一个先后
 */
export async function releaseHeldParts(tx: Tx, kitchenItemId: number, at: Date, actorId: number): Promise<number> {
  const held = await tx<{ id: number; kitchenItemId: number }[]>`
    UPDATE kitchen_item_parts SET hold = false WHERE kitchen_item_id = ${kitchenItemId} AND hold AND status = 'queued' RETURNING id, kitchen_item_id`;
  if (held.length) await fireParts(tx, held, at, actorId);
  return held.length;
}

const fireParts = (tx: Tx, parts: readonly { id: number; kitchenItemId: number }[], at: Date, actorId: number) =>
  registerKitchenChanges(tx, { kitchenItemIds: parts.map((p) => Number(p.kitchenItemId)), partIds: parts.map((p) => Number(p.id)), kind: 'fire', at, actorId });

export function registerPartHoldRoutes(app: FastifyInstance, deps: Deps) {
  app.post('/api/dining/parts/flags', { preHandler: guard('dining.order') }, async (req) => setPartHold(deps, req.body, ctxOf(req)));
}
