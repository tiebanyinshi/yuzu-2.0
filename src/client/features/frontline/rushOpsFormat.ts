// 催菜本机待重提记录只认哪一种请求（菜品 SKU 表第 2 批 2c 审查修正，rushOps.ts 用）：本机存储谁都能改，
// 只认催菜请求的封闭格式（地址、方法、字段都对得上，操作编号就是记录的编号）。纯函数，tests/rush-ops-format.test.ts。

import type { LocalOp } from '../../lib/localOps';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RUSH_URL = /^\/api\/dining\/items\/([1-9]\d{0,17})\/rush$/;

/** 是不是只带操作编号的那一种请求：POST 到认得的地址，内容只有操作编号，而且就是记录的编号 */
export function isKeyedPost(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>, url: RegExp): boolean {
  const b = op.body as Record<string, unknown> | null;
  if (op.method !== 'POST' || !UUID.test(op.key) || !url.test(op.url)) return false;
  return typeof b === 'object' && b !== null && !Array.isArray(b) && Object.keys(b).length === 1 && b.clientKey === op.key;
}

/** 认得的催菜请求返回「催菜」，认不得的返回 null（纯函数，tests/rush-ops-format.test.ts） */
export const rushOpLabel = (op: Parameters<typeof isKeyedPost>[0]) => (isKeyedPost(op, RUSH_URL) ? '催菜' : null);
