// 单价保密（8.3.14 FR-08，docs/ERP_V11.md 第 4 节）：看不到单价的人（seesPrices 不成立），接口回的单价、金额一律为空。
// 挂在路由的 preSerialization 上，按字段名把整份回复里的单价与金额换成空（嵌套的单据行、补货建议的分组一样处理），
// 比在每个查询里各藏一遍不容易漏：单据的保存、提交、审批等十几个接口回的都是整张单据。
// 例外：自己开的、还能改的无采购单收货单（草稿、被退回）——单价是本人填的，藏掉了改单时就得重填；与此前成交价的比较照样去掉。

import type { FastifyReply, FastifyRequest } from 'fastify';
import { seesPrices } from '@shared/inventory';
import { can } from '@shared/permissions';
import type { Actor } from '../../lib/context';

export const canSeePrices = (actor: Actor) => seesPrices((p) => can(actor, p));

/**
 * 换成空的字段：所有金额字段（按约定以 Cents 结尾：单价、金额、合计、已收货 / 已付 / 未付货款、报价……，Codex 安全审查 a598f96：
 * 只列几个名字会漏掉采购单上的已收货金额之类，从数量就能倒推单价）；退货扣款的去向换成空；与上次成交价的比较整个去掉
 */
const isMoneyKey = (k: string) => k.endsWith('Cents') || k === 'returnCredit';
const DROP_KEYS = new Set(['compare']);

type DocLike = { docType?: unknown; lines?: unknown; noPo?: unknown; createdBy?: unknown; status?: unknown };

function ownEditableReceipt(v: DocLike, actorId: number): boolean {
  return v.docType === 'receipt' && Array.isArray(v.lines) && v.noPo === true && v.createdBy === actorId && (v.status === 'draft' || v.status === 'returned');
}

export function hidePrices(v: unknown, actorId: number): unknown {
  if (Array.isArray(v)) return v.map((x) => hidePrices(x, actorId));
  if (v === null || typeof v !== 'object' || v instanceof Date || Buffer.isBuffer(v)) return v;
  // 自己的草稿：自己填的单价、金额照常给，与此前成交价的比较照样去掉（比较里是别人收货的价，Codex 审查 3da61dd）
  if (ownEditableReceipt(v as DocLike, actorId)) {
    const d = v as Record<string, unknown> & { lines: unknown[] };
    return { ...d, lines: d.lines.map((l) => (l && typeof l === 'object' ? Object.fromEntries(Object.entries(l).filter(([k]) => !DROP_KEYS.has(k))) : l)) };
  }
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (DROP_KEYS.has(k)) continue;
    out[k] = isMoneyKey(k) ? null : hidePrices(x, actorId);
  }
  return out;
}

export async function priceGuard(req: FastifyRequest, _reply: FastifyReply, payload: unknown) {
  return req.actor && !canSeePrices(req.actor) ? hidePrices(payload, req.actor.id) : payload;
}
