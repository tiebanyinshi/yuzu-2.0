// 自助桌与「酒水另收费、记在客人手牌」的用例共用的准备与收尾（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md）：
// 建一个位置（自助或收费）和它的桌、发一张手牌、把一桌的菜都上了；收尾退菜、撤台、停用桌与位置、撤销来访。
// 都走接口、传店主的请求。平板整条流程在 emenu-buffet-drinks.spec.ts，点单页、桌台页各一条在 frontline-order、frontline-tables。
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import type { DiningAdmin, DiningZonesAdmin, KitchenBoard, TableSessionDetail, TablesAdmin, TablesBoard } from '../src/shared/dining';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';

export async function call<T>(api: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await api[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const zonesOf = async (owner: APIRequestContext) => (await call<DiningZonesAdmin>(owner, 'get', '/api/admin/dining/zones')).zones;
const tablesOf = async (owner: APIRequestContext) => (await call<TablesAdmin>(owner, 'get', '/api/admin/dining/tables')).tables;
export const tileOf = async (api: APIRequestContext, name: string) => (await call<TablesBoard>(api, 'get', '/api/dining/tables')).tables.find((t) => t.name === name)!;
export const sessionAt = async (api: APIRequestContext, name: string) => call<TableSessionDetail>(api, 'get', `/api/dining/tables/sessions/${(await tileOf(api, name)).session!.id}`);

/** 这个位置和它的几张桌：没有就建，停用的开回来；buffet 是自助位置。返回位置的编号 */
export async function placeTables(owner: APIRequestContext, area: string, names: readonly string[], buffet: boolean): Promise<number> {
  const old = (await zonesOf(owner)).find((z) => z.name === area);
  if (old && !old.active) await call(owner, 'put', `/api/admin/dining/zones/${old.id}`, { name: area, active: true, buffet });
  const have = await tablesOf(owner);
  for (const name of names) {
    const t = have.find((x) => x.name === name);
    if (!t) await call(owner, 'post', '/api/admin/dining/tables', { name, area, seats: 4 });
    else if (!t.active || t.area !== area) await call(owner, 'put', `/api/admin/dining/tables/${t.id}`, { name, area, seats: 4, active: true });
  }
  const zone = (await zonesOf(owner)).find((z) => z.name === area)!;
  if (!!zone.buffet !== buffet) await call(owner, 'put', `/api/admin/dining/zones/${zone.id}`, { name: area, active: true, buffet });
  return zone.id;
}

/** 收尾：桌上开着的台退菜、撤台，桌与位置停用 */
export async function clearPlace(owner: APIRequestContext, area: string, names: readonly string[]): Promise<void> {
  for (const name of names) {
    const open = (await tileOf(owner, name))?.session;
    if (!open) continue;
    const d = await call<TableSessionDetail>(owner, 'get', `/api/dining/tables/sessions/${open.id}`);
    // 手牌开的台菜记在手牌上，跟着手牌退（cancelGuest）
    for (const l of d.kind === 'tag' ? [] : d.lines.filter((x) => x.status === 'active' && !x.addonOf))
      await call(owner, 'post', `/api/dining/tables/lines/${l.id}/void`, { reason: 'E2E：收尾', withAddons: true });
    await call(owner, 'post', `/api/dining/tables/sessions/${open.id}/cancel`, { reason: 'E2E：收尾' });
  }
  for (const t of (await tablesOf(owner)).filter((x) => x.active && x.area === area && names.includes(x.name)))
    await call(owner, 'put', `/api/admin/dining/tables/${t.id}`, { name: t.name, area, seats: t.seats, active: false });
  const zone = (await zonesOf(owner)).find((z) => z.name === area);
  if (zone?.active) await call(owner, 'put', `/api/admin/dining/zones/${zone.id}`, { name: area, active: false, buffet: !!zone.buffet });
}

export interface TagGuest {
  visitId: number;
  tag: string;
  /** 只输数字就认得出是这张牌 */
  digits: string;
}
/**
 * 登记 n 位客人，各发一张空闲的男宾普通柜。从空牌的中间挑（别的用例挑第一张、最后一张、或写死牌号），
 * 只挑数字不和别的牌重的：平板上只输数字就能认出来，不用再点选
 */
export async function checkinGuests(api: APIRequestContext, n: number, guestLabel: string): Promise<TagGuest[]> {
  const digitsOf = (code: string) => code.replace(/\D/g, '');
  const { tags } = await call<{ tags: BoardTag[] }>(api, 'get', '/api/frontdesk/board');
  const seen = new Map<string, number>();
  for (const t of tags) seen.set(digitsOf(t.code), (seen.get(digitsOf(t.code)) ?? 0) + 1);
  const free = tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit && /^[A-Z]+\d+$/.test(t.code) && seen.get(digitsOf(t.code)) === 1)
    .map((t) => t.code)
    .sort();
  const from = Math.floor(free.length / 2);
  const codes = free.slice(from, from + n);
  expect(codes, '有空闲的男宾普通柜').toHaveLength(n);
  const out: TagGuest[] = [];
  for (const tag of codes) {
    const r = await call<{ visits: { id: number }[] }>(api, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', guestLabel }] });
    out.push({ visitId: r.visits[0]!.id, tag, digits: digitsOf(tag) });
  }
  return out;
}

export const visitOf = (api: APIRequestContext, g: TagGuest) => call<VisitDetail>(api, 'get', `/api/frontdesk/visits/${g.visitId}`);

/** 收尾：手牌上的明细作废、来访撤销 */
export async function cancelGuest(owner: APIRequestContext, g: TagGuest): Promise<void> {
  const v = await visitOf(owner, g);
  if (v.status !== 'open') return;
  for (const l of v.lines.filter((x) => x.status === 'active' && !x.addonOf)) await call(owner, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E：收尾' });
  await call(owner, 'post', `/api/frontdesk/visits/${g.visitId}/cancel`, { reason: 'E2E：收尾' });
}

/** 这张桌的菜都上了：开始做 → 出餐 → 上菜（厨房屏停用时出单就算已出餐，只差上菜） */
export async function serveTable(owner: APIRequestContext, tableName: string): Promise<void> {
  for (const k of (await call<KitchenBoard>(owner, 'get', '/api/kitchen')).items.filter((x) => x.tableName === tableName)) {
    const todo = { queued: ['start', 'done', 'serve'], cooking: ['done', 'serve'], done: ['serve'] }[k.status as 'queued' | 'cooking' | 'done'] ?? [];
    for (const action of todo) await call(owner, 'post', `/api/kitchen/items/${k.id}/${action}`, {});
  }
}

/** 餐饮规则照 patch 改，返回改回原样的函数 */
export async function patchDining(owner: APIRequestContext, patch: Partial<Record<'enabled' | 'tablesEnabled' | 'trackServed', boolean>>): Promise<() => Promise<void>> {
  const { rules } = await call<DiningAdmin>(owner, 'get', '/api/admin/dining');
  const was = Object.fromEntries((Object.keys(patch) as (keyof typeof patch)[]).map((k) => [k, !!rules[k]]));
  await call(owner, 'put', '/api/admin/dining/rules', patch);
  return async () => void (await call(owner, 'put', '/api/admin/dining/rules', was));
}
