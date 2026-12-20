// 吧台叫号本机待重提记录只认哪一种请求（pickupCallOps.ts 用，照 rushOpsFormat.ts）：本机存储谁都能改，
// 只认叫号请求的封闭格式（地址、方法、字段都对得上，操作编号就是记录的编号）。纯函数，tests/pickup-calls.test.ts。

import type { LocalOp } from '../../lib/localOps';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 出品单号（CD20261217-0001 这样，字母、数字、短横线） */
export const PICKUP_CALL_URL = /^\/api\/dining\/pickups\/([A-Za-z0-9-]{1,40})\/call$/;

/** 叫这一单的号发到哪 */
export const pickupCallUrl = (orderNo: string) => `/api/dining/pickups/${encodeURIComponent(orderNo)}/call`;

/** 认得的叫号请求返回「叫号」，认不得的返回 null */
export function pickupCallOpLabel(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): string | null {
  const b = op.body as Record<string, unknown> | null;
  if (op.method !== 'POST' || !UUID.test(op.key) || !PICKUP_CALL_URL.test(op.url)) return null;
  if (typeof b !== 'object' || b === null || Array.isArray(b)) return null;
  return Object.keys(b).length === 1 && b.clientKey === op.key ? '叫号' : null;
}
