// 后厨本机待重提记录只认哪几种请求（8.4.5，Codex 安全审查 #249，kitchenOps.tsx 用）：本机存储谁都能改，
// 只认记损耗、做好一批、用完 / 倒掉，以及厨房单的补打、「不用打了」（餐厅第 1 批）几种请求的封闭格式（地址、方法、字段都对得上，操作编号就是记录的编号），
// 不带名字之类的说明字段——列表与确认框上的明细按服务端现查。纯函数，tests/kitchen-ops-format.test.ts。

import { WASTE_REASON_LABELS, WASTE_REASONS, type WasteReason } from '@shared/kitchen-waste';
import type { LocalOp } from '../../lib/localOps';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAKE_URL = /^\/api\/kitchen\/prep\/([1-9]\d{0,17})\/batches$/;
export const CLOSE_URL = /^\/api\/kitchen\/prep\/batches\/([1-9]\d{0,17})\/close$/;
export const REPRINT_URL = /^\/api\/kitchen\/tickets\/([1-9]\d{0,17})\/reprint$/;
export const DISMISS_URL = /^\/api\/kitchen\/tickets\/([1-9]\d{0,17})\/dismiss$/;
const WASTE_FIELDS = new Set(['clientKey', 'reason', 'subject', 'subjectId', 'qtyMilli', 'warehouseId']);

type Body = Record<string, unknown>;
const isBody = (x: unknown): x is Body => typeof x === 'object' && x !== null && !Array.isArray(x);
const only = (b: Body, fields: readonly string[] | Set<string>) => Object.keys(b).every((k) => (fields instanceof Set ? fields.has(k) : fields.includes(k)));
const posInt = (x: unknown) => Number.isInteger(x) && (x as number) > 0;

/** 认得的后厨请求，返回列表上显示的说明（按内容生成）；认不得的返回 null */
export function kitchenOpLabel(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): string | null {
  const b = op.body;
  if (op.method !== 'POST' || !UUID.test(op.key) || !isBody(b) || b.clientKey !== op.key) return null;
  if (op.url === '/api/kitchen/waste') {
    if (!only(b, WASTE_FIELDS) || !WASTE_REASONS.includes(b.reason as WasteReason) || !['item', 'material', 'tray'].includes(String(b.subject))) return null;
    if (!posInt(b.subjectId) || !posInt(b.qtyMilli) || (b.warehouseId !== null && b.warehouseId !== undefined && !posInt(b.warehouseId))) return null;
    return `记损耗（${WASTE_REASON_LABELS[b.reason as WasteReason]}）`;
  }
  if (MAKE_URL.test(op.url)) return only(b, ['clientKey']) ? '备菜做好一批' : null;
  if (CLOSE_URL.test(op.url)) {
    if (!only(b, ['clientKey', 'kind']) || (b.kind !== 'used' && b.kind !== 'discarded')) return null;
    return b.kind === 'used' ? '备菜这一批用完了' : '备菜这一批倒掉了';
  }
  if (REPRINT_URL.test(op.url)) return only(b, ['clientKey', 'deviceId']) && (b.deviceId === undefined || posInt(b.deviceId)) ? '补打厨房单' : null;
  if (DISMISS_URL.test(op.url)) return only(b, ['clientKey']) ? '厨房单不用打了' : null;
  return null;
}
