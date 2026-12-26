// 入库价格的接口（docs/DEPT_ASSETS.md 第 6 节）：等确认的清单、填价参考、补报 / 撤回 / 确认。规则在 receipt-price.ts。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { guard, guardAny } from '../../auth/guard';
import { readSnapshot } from '../../db';
import type { Deps } from '../../lib/context';
import { idParam, parse } from '../../lib/validate';
import { getDoc } from './docs';
import { docPriceGuard } from './price-guard';
import { actReceiptPrice, pendingPriceDocs, receiptPriceHints, withPriceDiffs } from './receipt-price';

const HintQuery = z.object({
  ids: z
    .string()
    .regex(/^\d{1,15}(,\d{1,15}){0,99}$/, '物料编号格式不正确')
    .transform((s) => [...new Set(s.split(',').map(Number))]),
});

export function registerReceiptPriceRoutes(app: FastifyInstance, deps: Deps) {
  const { sql, config } = deps;
  const anyone = guardAny('purchase.manage', 'inventory.receiptPrice');
  app.get('/api/inventory/price-diffs', { preHandler: anyone }, async (req) => readSnapshot(sql, (tx) => pendingPriceDocs(tx, req.actor)));
  app.get('/api/inventory/receipt-price-hints', { preHandler: guardAny('inventory.receiptPrice', 'purchase.manage', 'inventory.cost', 'payable.read') }, async (req) =>
    receiptPriceHints(sql, config.timezone, parse(HintQuery, req.query).ids),
  );
  app.post('/api/inventory/docs/:id/price', { preSerialization: docPriceGuard, preHandler: [guard('inventory.read'), anyone] }, async (req) => {
    const { id } = parse(idParam, req.params);
    const r = await actReceiptPrice(deps, id, req.body, req.actor, req.ip);
    return { doc: await withPriceDiffs(sql, req.actor, await getDoc(sql, id, config.timezone)), replayed: r.replayed };
  });
}
