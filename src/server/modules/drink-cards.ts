import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { emptyDrinkDetails, type DrinkCard, type DrinkDetails } from '@shared/drink-card';
import { diningSlotOf } from '@shared/dining';
import type { Db } from '../db';
import { guard } from '../auth/guard';
import { ctxOf, type Deps } from '../lib/context';
import { currentStoreId } from '../lib/store-context';
import { badRequest, conflict, notFound } from '../lib/errors';
import { publicationFields, applyPublication } from './print-operation';
import { saveRuleSetting } from '../lib/rule-settings';
import { idParam, parse } from '../lib/validate';
import { loadDiningOutlets } from './dining-v8139';
import { settingRow } from '../lib/store-settings';

export const cardKey = (storeId: number, itemId: number) => 'drink_card:' + storeId + ':' + itemId;
const number = z.number().min(0).max(100000).optional();
export const https = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
};
export const detailsSchema = z.object({
  name: z.string().trim().min(1).max(120),
  intro: z.string().trim().max(320),
  tone: z.enum(['coconut', 'tea', 'coffee', 'fruit']),
  ingredients: z.array(z.object({ name: z.string().trim().min(1).max(32), detail: z.string().trim().max(180) })).max(16),
  portion: z.string().trim().max(80),
  measures: z.object({ energy: number, protein: number, fat: number, carbs: number, sugar: number, caffeine: number }).strict(),
  allergens: z.string().trim().max(180),
  report: z
    .string()
    .trim()
    .max(500)
    .refine((value) => !value || https(value), '报告请填 HTTPS 链接'),
});
const cardInput = z.object({
  ...publicationFields,
  storeId: z.number().int().positive(),
  version: z.number().int().nonnegative(),
  publish: z.boolean(),
  origin: z.string().trim().max(100),
  details: detailsSchema,
});
export async function loadCard(db: Db, storeId: number, itemId: number, name: string): Promise<DrinkCard> {
  const row = await settingRow<DrinkCard>(db, cardKey(storeId, itemId));
  return row?.value ?? { version: 0, link: null, origin: '', details: emptyDrinkDetails(name) };
}

/**
 * 在售的水吧饮品（饮品扫码页能配的那些，与 waterItem 同一个条件）：按菜单里的先后。
 * 批量导入的模板与对表用（drink-card-import.ts）；只读、不加锁。
 */
export async function waterDrinks(db: Db): Promise<{ id: number; name: string }[]> {
  const rows = await db<{ id: number; name: string; outlet: string | null; groupName: string | null; category: string; stationName: string | null }[]>`
 SELECT i.id,i.name,i.dining_outlet AS outlet,i.dining_group AS group_name,i.category,s.name AS station_name
 FROM service_items i LEFT JOIN kitchen_stations s ON i.station_id=s.id
 WHERE i.active AND i.dish_deleted_at IS NULL AND NOT i.technician_required ORDER BY i.sort_order,i.id`;
  const outlets = await loadDiningOutlets(db);
  return rows.filter((r) => diningSlotOf({ ...r, group: r.groupName }, outlets).outlet === 'water').map((r) => ({ id: Number(r.id), name: r.name }));
}

export const ORIGIN_HINT = '请填写本店顾客可访问的 HTTPS 域名，不带路径';
/** 顾客端域名：HTTPS、只到域名（不带路径、不带账号） */
export const validOrigin = (origin: string) => https(origin) && new URL(origin).origin === origin;

/** 发布后的扫码链接：同一个域名下已经有的沿用（已印出的码照常能扫），没有的新发一个；单款发布与批量导入同一套 */
export function publishedLink(before: DrinkCard, origin: string, store: number, id: number): string {
  const path = '/d/' + store + '-' + id + '-';
  const link = before.link?.startsWith(origin + path) ? before.link : origin + path + randomBytes(9).toString('base64url');
  if (link.length > 80) throw badRequest('网址过长，请使用较短的顾客端域名');
  return link;
}

/** 发布前对资料的要求（单款发布与批量导入已公开的饮品同一套）：返回要先改的那一句，没有返回 null */
export function publishIssue(details: DrinkDetails): string | null {
  if (!details.intro && !details.ingredients.length) return '请填写饮品介绍或原料';
  if (Object.keys(details.measures).length && !details.portion) return '请填写营养数据对应的规格和依据';
  return null;
}

async function waterItem(db: Db, id: number) {
  const [row] = await db<{ name: string; outlet: string | null; groupName: string | null; category: string; stationName: string | null }[]>`
 SELECT i.name,i.dining_outlet AS outlet,i.dining_group AS group_name,i.category,s.name AS station_name
 FROM service_items i LEFT JOIN kitchen_stations s ON i.station_id=s.id
 WHERE i.id=${id} AND i.active AND i.dish_deleted_at IS NULL AND NOT i.technician_required`;
  if (!row || diningSlotOf({ ...row, group: row.groupName }, await loadDiningOutlets(db)).outlet !== 'water') throw notFound('请选择在售水吧饮品');
  return row.name;
}

export async function drinkUrls(db: Db, items: readonly number[]) {
  const store = currentStoreId();
  const keys = [...new Set(items)].map((id) => cardKey(store, id));
  const links = new Map<number, string>();
  if (!keys.length) return links;
  const rows = await db<{ key: string; link: string }[]>`SELECT key,value->>'link' AS link FROM settings WHERE key IN ${db(keys)} AND value->>'link' IS NOT NULL`;
  for (const row of rows) links.set(Number(row.key.split(':')[2]), row.link);
  return links;
}

export function registerDrinkCards(app: FastifyInstance, { sql }: Deps) {
  const admin = '/api/admin/dining/drinks/:id';
  const preHandler = guard('settings.manage');
  app.get(admin, { preHandler }, async (req) => {
    const { id } = parse(idParam, req.params);
    return loadCard(sql, currentStoreId(), id, await waterItem(sql, id));
  });
  app.put(admin, { preHandler }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(cardInput, req.body);
    const store = currentStoreId();
    if (input.storeId !== store) throw conflict('VERSION_CONFLICT', '门店已切换，请刷新');
    const { details, origin, publish } = input;
    if (!input.cancel && publish) {
      if (!validOrigin(origin)) throw badRequest(ORIGIN_HINT);
      const issue = publishIssue(details);
      if (issue) throw badRequest(issue);
    }
    return saveRuleSetting<DrinkCard>(
      sql,
      cardKey(store, id),
      async (tx) => loadCard(tx, store, id, await waterItem(tx, id)),
      (before) => applyPublication<DrinkCard>(before, input, () => ({ version: before.version + 1, origin, link: publish ? publishedLink(before, origin, store, id) : null, details })),
      ctxOf(req),
    );
  });
  app.get('/api/public/drinks/:code', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { code } = parse(z.object({ code: z.string().regex(/^[1-9]\d{0,14}-[1-9]\d{0,14}-[a-zA-Z0-9_-]{12}$/) }), req.params);
    const [store, item] = code.split('-').map(Number);
    const [row] = await sql<{ value: DrinkCard }[]>`
    SELECT s.value FROM settings s JOIN stores b ON b.id=${store!} AND b.active
    JOIN service_items i ON i.id=${item!} AND i.active AND i.dish_deleted_at IS NULL
    WHERE s.key=${cardKey(store!, item!)}`;
    if (!row?.value.link || row.value.link !== row.value.origin + '/d/' + code) throw notFound('这款饮品的介绍暂未开放');
    return detailsSchema.parse(row.value.details);
  });
}
