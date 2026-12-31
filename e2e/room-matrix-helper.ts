// MC4 房间矩阵显式三态（2026-12-31）：E2E 用例自建测试分类后，按业态把该分类加进目标房型的允许清单（不覆盖原配置）。
import { expect, type APIRequestContext } from '@playwright/test';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';

export async function allowCategoryInRoomMatrix(req: APIRequestContext, categoryName: string, businessTypes?: readonly string[], categoryIds?: readonly number[]) {
  const res = await req.get('/api/admin/room-categories');
  expect(res.ok(), `/api/admin/room-categories → ${res.status()}`).toBe(true);
  const admin = (await res.json()) as RoomCategoriesAdmin;
  const types: { categoryId: number; categories: string[]; preferred: string[] }[] = [];
  let matched = 0;
  for (const c of admin.categories) {
    if (!c.active) continue;
    if (c.source !== 'service' && c.source !== 'hall' && c.source !== 'party' && !c.groupDispatch) continue;
    const byId = categoryIds && categoryIds.length > 0 ? categoryIds.includes(c.id) : false;
    const byBt =
      businessTypes && businessTypes.length > 0
        ? c.businessTypes.some((bt) => businessTypes.includes(bt)) || admin.spaces.some((s) => (s.categoryId === c.id || s.roomCategoryId === c.id) && businessTypes.includes(s.businessType))
        : false;
    if ((categoryIds?.length || businessTypes?.length) && !byId && !byBt) continue;
    matched++;
    const cur = admin.itemCategories[String(c.id)] ?? [];
    if (cur.includes(categoryName)) continue;
    types.push({ categoryId: c.id, categories: [...cur, categoryName], preferred: admin.itemPreferred[String(c.id)] ?? [] });
  }
  if (categoryIds?.length) expect(matched, `未在可排房矩阵中找到目标房型 ${categoryIds.join(',')}`).toBeGreaterThan(0);
  if (!types.length) return;
  const put = await req.put('/api/admin/room-item-matrix', { data: { types } });
  expect(put.ok(), `/api/admin/room-item-matrix → ${put.status()} ${await put.text()}`).toBe(true);
}
