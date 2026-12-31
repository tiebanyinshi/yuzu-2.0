// MC4 房间矩阵显式三态（2026-12-31）：E2E 用例自建测试分类后，按业态把该分类加进目标房型的允许清单（不覆盖原配置）。
import { expect, type APIRequestContext } from '@playwright/test';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';

export async function allowCategoryInRoomMatrix(req: APIRequestContext, categoryName: string, businessTypes?: readonly string[]) {
  const res = await req.get('/api/admin/room-categories');
  expect(res.ok(), `/api/admin/room-categories → ${res.status()}`).toBe(true);
  const admin = (await res.json()) as RoomCategoriesAdmin;
  const types: { categoryId: number; categories: string[]; preferred: string[] }[] = [];
  for (const c of admin.categories) {
    if (!c.active) continue;
    if (c.source !== 'service' && c.source !== 'hall' && c.source !== 'party' && !c.groupDispatch) continue;
    if (businessTypes && businessTypes.length > 0 && !c.businessTypes.some((bt) => businessTypes.includes(bt))) continue;
    const cur = admin.itemCategories[String(c.id)] ?? [];
    if (cur.includes(categoryName)) continue;
    types.push({ categoryId: c.id, categories: [...cur, categoryName], preferred: admin.itemPreferred[String(c.id)] ?? [] });
  }
  if (!types.length) return;
  const put = await req.put('/api/admin/room-item-matrix', { data: { types } });
  expect(put.ok(), `/api/admin/room-item-matrix → ${put.status()} ${await put.text()}`).toBe(true);
}
