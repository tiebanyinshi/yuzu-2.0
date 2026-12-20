// 不收服务费的项目集中设（2026-12-18，PENDING_DECISIONS FJ56）：后台「手牌 → 前台规则」的服务费卡片里列出哪些项目不收服务费，
// 能加入、移出。改的就是消费项目上那一个勾（service_items.no_service_fee，迁移 702，FJ26），算法不变：
// 手牌结账（checkout-charges.ts 的 serviceFeePlanOf）、团员结账（team-leave.ts）、桌台结账（table-charges.ts）都按结账那一刻的勾选不算这一项。
// 菜也是消费项目（挂了出品档口、不要技师的），以前没有地方勾（消费项目页不列菜，菜品编辑也没有这一项），餐厅的开瓶费、包房房费这类就收了服务费；
// 这里菜和别的项目一起列、一起改。
//
// 权限：与服务费比例同一项（settings.manage，店主）。项目全公司一套，勾一次各店都一样（与消费项目页的勾选同一列）。
// 不带操作编号：存的是这几项的整份状态（设成不收 / 收），原样重提结果一样（与消费项目保存、项目与房间同，docs/LOCKING.md 第 1 节）。
// 锁：这几项（service_items，id 升序 FOR NO KEY UPDATE，与菜品维护、价目表同步同一种行锁、同一个顺序；不取「菜品维护」咨询锁，
// 不取价目表的锁，所以不会与它们反着等；不挡点单、挂账写明细时对项目的外键检查）→ 在锁里读现在的勾选，只改不一样的那几项 → 每项一条审计。
// 不改 updated_at：菜品编辑、消费项目编辑带的版本照旧有效，那两处保存都不写这一列（菜品编辑没有这一项；消费项目编辑不带这一项时保持原值）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { diningSlotOf, slotLabel } from '@shared/dining';
import { MAX_FEE_EXEMPT_BATCH, type FeeExemptItem, type FeeExemptList } from '@shared/service-fee-exempt';
import { guard } from '../auth/guard';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps } from '../lib/context';
import { notFound, unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { loadDiningOutlets } from './dining-v8139';

const ExemptInput = z.object({
  itemIds: z.array(z.number('项目编号不正确').int('项目编号不正确').positive('项目编号不正确')).min(1, '请选要改的项目').max(MAX_FEE_EXEMPT_BATCH, `一次最多改 ${MAX_FEE_EXEMPT_BATCH} 项`),
  noServiceFee: z.boolean('请指明是不收还是照收服务费'),
});

/** 全部项目（删除了的菜不列）：不收服务费的排前面，再按在用、排序 */
export async function loadFeeExempt(db: Db): Promise<FeeExemptList> {
  const rows = await db<
    {
      id: number;
      name: string;
      category: string;
      price: number;
      active: boolean;
      noServiceFee: boolean;
      dish: boolean;
      diningOutlet: string | null;
      diningGroup: string | null;
      stationName: string | null;
    }[]
  >`
    SELECT i.id, i.name, i.category, i.price, i.active, i.no_service_fee, (i.station_id IS NOT NULL AND NOT i.technician_required) AS dish,
           i.dining_outlet, i.dining_group, s.name AS station_name
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id
    WHERE i.dish_deleted_at IS NULL
    ORDER BY i.no_service_fee DESC, i.active DESC, i.sort_order, i.id`;
  const outlets = rows.some((r) => r.dish) ? await loadDiningOutlets(db) : undefined;
  const items = rows.map(
    (r): FeeExemptItem => ({
      id: Number(r.id),
      name: r.name,
      place: r.dish ? slotLabel(diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, outlets)) : r.category,
      dish: r.dish,
      price: Number(r.price),
      active: r.active,
      noServiceFee: r.noServiceFee,
    }),
  );
  return { items };
}

export function registerServiceFeeExemptRoutes(app: FastifyInstance, { sql }: Deps) {
  app.get('/api/admin/service-fee-exempt', { preHandler: guard('settings.manage') }, async () => loadFeeExempt(sql));

  app.put('/api/admin/service-fee-exempt', { preHandler: guard('settings.manage') }, async (req) => {
    const input = parse(ExemptInput, req.body);
    const ids = [...new Set(input.itemIds)].sort((a, b) => a - b);
    await sql.begin(async (tx) => {
      const rows = await tx<{ id: number; name: string; noServiceFee: boolean; deleted: boolean }[]>`
        SELECT id, name, no_service_fee, dish_deleted_at IS NOT NULL AS deleted FROM service_items WHERE id IN ${tx(ids)} ORDER BY id FOR NO KEY UPDATE`;
      if (rows.length !== ids.length) throw notFound('有的项目已经不在了，刷新后再选');
      // 删除了的菜不列、不能点，不让它进「不收服务费」；已经勾着的照样能移出
      const gone = rows.find((r) => r.deleted && input.noServiceFee && !r.noServiceFee);
      if (gone) throw unprocessable('ITEM_DELETED', `「${gone.name}」已删除，刷新后再选`);
      const changed = rows.filter((r) => r.noServiceFee !== input.noServiceFee);
      if (!changed.length) return;
      await tx`UPDATE service_items SET no_service_fee = ${input.noServiceFee} WHERE id IN ${tx(changed.map((r) => Number(r.id)))}`;
      for (const r of changed)
        await writeAudit(tx, {
          staffId: req.actor.id,
          action: 'item_no_service_fee',
          targetType: 'item',
          targetId: Number(r.id),
          detail: { name: r.name, noServiceFee: input.noServiceFee, from: '服务费设置' },
          ip: req.ip,
        });
    });
    return loadFeeExempt(sql);
  });
}
