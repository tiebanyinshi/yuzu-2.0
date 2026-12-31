// 厨房收不到纸单的档口（试营业前排查，2026-12-31）。
// 出厂默认「厨房屏」停用（SM22）：餐厅的菜出单就记「已出餐」，厨房只照纸单做；档口又没绑打印机时照 ZB10「不出纸单、照旧看屏」——屏是停用的，
// 菜就这么没人做，全程也没有提醒。不拦下单、不动开关，只把这样的档口算出来给点单页、桌台页、厨房出品页写明白。
// 出不出得了纸和 registerKitchenTickets 同一个判断：打印方式不是「本机打印」（ZB11），档口自己、总档口、总档口的传菜口、区域打印机有一样就算有。
// 只读、不加锁。

import type { KitchenNoPaper } from '@shared/kitchen-print';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';
import { onPaper, paperKitchen, type DishRaw } from './kitchen-screen';
import { loadSettings } from './settings';

export async function kitchenNoPaper(db: Db): Promise<KitchenNoPaper | null> {
  const screen = await paperKitchen(db);
  if (!screen.paper) return null;
  const local = (await loadSettings(db)).printMode === 'local';
  const rows = await db<(DishRaw & { id: number; name: string; covered: boolean })[]>`
    SELECT s.id, s.name, s.name AS item_station, d.item_id, d.dining_outlet, d.dining_group, d.category,
           EXISTS (SELECT 1 FROM kitchen_station_printers sp WHERE sp.store_id = ${currentStoreId()} AND sp.station_id IN (s.id, top.id))
           OR EXISTS (SELECT 1 FROM kitchen_pass_settings ps JOIN kitchen_pass_printers pp ON pp.store_id = ps.store_id
                       WHERE ps.store_id = ${currentStoreId()} AND ps.mode = 'pass' AND pp.station_id = coalesce(top.id, s.id))
           OR EXISTS (SELECT 1 FROM kitchen_pass_settings ps JOIN kitchen_area_printers ap ON ap.store_id = ps.store_id
                       WHERE ps.store_id = ${currentStoreId()} AND ps.mode = 'area') AS covered
    FROM kitchen_stations s LEFT JOIN kitchen_stations top ON top.id = s.parent_id AND top.active
    JOIN (SELECT station_id, min(id) AS item_id, dining_outlet, dining_group, category FROM service_items
           WHERE active AND station_id IS NOT NULL GROUP BY station_id, dining_outlet, dining_group, category) d ON d.station_id = s.id
    WHERE s.active ORDER BY s.sort_order, s.id`;
  const stations = new Map<number, string>();
  for (const r of rows) if ((local || !r.covered) && onPaper(r, screen)) stations.set(Number(r.id), r.name);
  return stations.size ? { local, stations: [...stations].map(([id, name]) => ({ id, name })) } : null;
}
