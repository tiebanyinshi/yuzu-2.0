// 吧台叫号本机待重提记录只认哪一种请求（pickupCallOps.ts 用，照 rushOpsFormat.ts）：本机存储谁都能改，
// 只认叫号请求的封闭格式（地址、方法、字段都对得上，操作编号就是记录的编号）。纯函数，tests/pickup-calls.test.ts。

import { isKeyedPost } from './rushOpsFormat';

/** 出品单号（CD20261217-0001 这样，字母、数字、短横线） */
export const PICKUP_CALL_URL = /^\/api\/dining\/pickups\/([A-Za-z0-9-]{1,40})\/call$/;

/** 叫这一单的号发到哪 */
export const pickupCallUrl = (orderNo: string) => `/api/dining/pickups/${encodeURIComponent(orderNo)}/call`;

/** 认得的叫号请求返回「叫号」，认不得的返回 null */
export const pickupCallOpLabel = (op: Parameters<typeof isKeyedPost>[0]) => (isKeyedPost(op, PICKUP_CALL_URL) ? '叫号' : null);
