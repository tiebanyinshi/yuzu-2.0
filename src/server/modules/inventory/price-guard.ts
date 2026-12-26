// 单价保密（8.3.14 FR-08，docs/ERP_V11.md 第 4 节）：看不到单价的人（seesPrices 不成立），接口回的单价、金额一律为空。
// 挂在路由的 preSerialization 上，按字段名把整份回复里的单价与金额换成空（嵌套的单据行、补货建议的分组一样处理），
// 比在每个查询里各藏一遍不容易漏：单据的保存、提交、审批等十几个接口回的都是整张单据。
// 店主 2026-12-25「库管要管入库价格呀」（docs/DEPT_ASSETS.md 第 6 节）改掉 2026-12-13 收货这一半：有「看、核对入库价格」的人，
// 收货单上的单价、金额和采购单每一行的单价看得到（docPriceGuard、poPriceGuard），别的单据、采购单的合计与已付未付照旧藏。

import type { FastifyReply, FastifyRequest } from 'fastify';
import { seesPrices } from '@shared/inventory';
import { can } from '@shared/permissions';
import { seesReceiptPrices } from '@shared/receipt-price';
import type { Actor } from '../../lib/context';

export const canSeePrices = (actor: Actor) => seesPrices((p) => can(actor, p));

/**
 * 换成空的字段：所有金额字段（按约定以 Cents 结尾：单价、金额、合计、已收货 / 已付 / 未付货款、报价……，Codex 安全审查 a598f96：
 * 只列几个名字会漏掉采购单上的已收货金额之类，从数量就能倒推单价）；退货扣款的去向换成空；与上次成交价的比较整个去掉
 */
const isMoneyKey = (k: string) => k.endsWith('Cents') || k === 'returnCredit';
const DROP_KEYS = new Set(['compare']);

export function hidePrices(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => hidePrices(x));
  if (v === null || typeof v !== 'object' || v instanceof Date || Buffer.isBuffer(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (DROP_KEYS.has(k)) continue;
    out[k] = isMoneyKey(k) ? null : hidePrices(x);
  }
  return out;
}

export async function priceGuard(req: FastifyRequest, _reply: FastifyReply, payload: unknown) {
  return req.actor && !canSeePrices(req.actor) ? hidePrices(payload) : payload;
}

const receiptOnly = (actor: Actor | null | undefined): actor is Actor => !!actor && !canSeePrices(actor) && seesReceiptPrices((p) => can(actor, p));
const isReceipt = (v: unknown) => typeof v === 'object' && v !== null && (v as { docType?: unknown }).docType === 'receipt';

/** 库存单据：只管入库价格的人，收货单原样给，别的单据照旧藏 */
function hideExceptReceipts(v: unknown): unknown {
  if (isReceipt(v)) return v;
  if (Array.isArray(v)) return v.map(hideExceptReceipts);
  if (typeof v !== 'object' || v === null) return v;
  const o = v as Record<string, unknown>;
  // 单据本身照旧藏；包着单据的（{ doc, docs }）再往里看
  if ('docType' in o) return hidePrices(o);
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, k === 'doc' || k === 'docs' ? hideExceptReceipts(x) : (hidePrices({ [k]: x }) as Record<string, unknown>)[k]]));
}
export async function docPriceGuard(req: FastifyRequest, reply: FastifyReply, payload: unknown) {
  return receiptOnly(req.actor) ? hideExceptReceipts(payload) : priceGuard(req, reply, payload);
}

/** 采购单：只管入库价格的人看得到每一行的单价（收货要核对），合计、已收已付照旧藏 */
export async function poPriceGuard(req: FastifyRequest, reply: FastifyReply, payload: unknown) {
  const hidden = await priceGuard(req, reply, payload);
  if (!receiptOnly(req.actor)) return hidden;
  const raw = payload as { lines?: { priceCents: number | null }[] };
  const out = hidden as { lines?: { priceCents: number | null }[] };
  return raw.lines && out.lines ? { ...out, lines: out.lines.map((l, i) => ({ ...l, priceCents: raw.lines![i]!.priceCents })) } : hidden;
}
