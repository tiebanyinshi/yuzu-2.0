// 菜品 SKU 表第 2 批（店主 2026-12-14 SM17「餐厅点单必须选桌」常开，2026-12-15 再确认「照 SM17，必须先开台」；docs/DISH_SKU_MATRIX.md）：
// 点单页只刷手牌的单不能点餐厅的菜，要先开台、在桌上点。会点餐厅的菜的用例用这里的专用桌：
//   · ensureOrderTable：没有就建（区域「E2E 点单区」，收费位置）、打开桌台点单；上次中断留下的开台先退菜、撤台；开好一桌返回；
//   · orderAtTable：在这桌上下单（与点单页选桌以后下单是同一个接口）；
//   · closeOrderTable：收尾，退掉有效明细、撤台（不结账、不碰钱箱）。
// 建桌、开桌台点单要「管理价目」与餐饮设置的权限：传店主的请求。

import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';

export const ORDER_TABLE_AREA = 'E2E 点单区';

interface TableTile {
  id: number;
  name: string;
  session: { id: number } | null;
}
interface SessionDetail {
  id: number;
  billId: number;
  kind?: 'regular' | 'buffet' | 'tag';
  lines: { id: number; status: string; addonOf?: number | null }[];
}

async function call<T>(req: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await req[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const sessionOf = async (req: APIRequestContext, name: string) => (await call<{ tables: TableTile[] }>(req, 'get', '/api/dining/tables')).tables.find((t) => t.name === name);

/** 收尾：这桌开着的台退掉有效明细（连加料）、撤台。平板刷手牌开的台，菜记在手牌账单上（开台详情里也列着，试营业前排查 2026-12-31），跟着手牌退，这里只撤台 */
export async function closeOrderTable(req: APIRequestContext, name: string): Promise<void> {
  const t = await sessionOf(req, name);
  if (!t?.session) return;
  const d = await call<SessionDetail>(req, 'get', `/api/dining/tables/sessions/${t.session.id}`);
  for (const l of d.kind === 'tag' ? [] : d.lines.filter((x) => x.status === 'active' && !x.addonOf)) {
    await call(req, 'post', `/api/dining/tables/lines/${l.id}/void`, { reason: 'E2E：收尾', withAddons: true });
  }
  await call(req, 'post', `/api/dining/tables/sessions/${t.session.id}/cancel`, { reason: 'E2E：收尾' });
}

/**
 * 只建好这张专用桌与它的区域（「E2E 点单区」），不开台。
 * 菜品 SKU 表第 3 批 3b：在菜品管理里新建的菜按建的时候已有的位置默认勾，后来才有的位置不勾（和表里新加一列一样）；
 * 要在这桌上点新建的菜，先调这个再建菜
 */
export async function prepareOrderTable(owner: APIRequestContext, name: string): Promise<void> {
  const admin = await call<{ rules: { enabled: boolean; tablesEnabled: boolean } }>(owner, 'get', '/api/admin/dining');
  if (!admin.rules.enabled || !admin.rules.tablesEnabled) await call(owner, 'put', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true });
  const tables = await call<{ tables: { id: number; name: string; active: boolean }[] }>(owner, 'get', '/api/admin/dining/tables');
  const old = tables.tables.find((t) => t.name === name);
  if (!old) await call(owner, 'post', '/api/admin/dining/tables', { name, area: ORDER_TABLE_AREA, seats: 4 });
  else if (!old.active) await call(owner, 'put', `/api/admin/dining/tables/${old.id}`, { name, area: ORDER_TABLE_AREA, seats: 4, active: true });
}

/** 准备一张专用桌并开台（店主的请求）；返回桌名、开台编号、账单 */
export async function ensureOrderTable(owner: APIRequestContext, name: string, opts: { guests?: number; guestLabel?: string } = {}): Promise<{ name: string; sessionId: number; billId: number }> {
  await prepareOrderTable(owner, name);
  await closeOrderTable(owner, name);
  const id = (await sessionOf(owner, name))!.id;
  const s = await call<SessionDetail>(owner, 'post', '/api/dining/tables/open', {
    clientKey: randomUUID(),
    tableId: id,
    guests: opts.guests ?? 2,
    ...(opts.guestLabel ? { guestLabel: opts.guestLabel } : {}),
  });
  return { name, sessionId: s.id, billId: s.billId };
}

/** 在这桌上下单（行与点单页一样：itemId、quantity、methods、note、addonOf……） */
export async function orderAtTable(req: APIRequestContext, sessionId: number, lines: Record<string, unknown>[], expectedTotal: number): Promise<SessionDetail> {
  return call<SessionDetail>(req, 'post', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal });
}
