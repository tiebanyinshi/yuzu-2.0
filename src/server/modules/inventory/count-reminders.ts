// 到时候提醒部门主管盘点（docs/DEPT_ASSETS.md 第 5.2 节）：存货每月盘点日起、设备和虚拟资产每一期（默认每季度）各提醒一次。
// 一个小仓一期只看一次：看的时候已经盘完、没有东西要盘的不发，也不再看。没设主管的不提醒，页面上的提醒照旧在。

import type { Sql } from '../../db';
import { todayIn } from '../../lib/dates';
import { currentStoreId } from '../../lib/store-context';
import { eachIsolated } from '../../lib/throttle';
import { setTxTimeouts } from '../../lib/tx';
import { notify } from '../oa';
import { assetCountStatus, assetPeriodStart } from './count-assets';
import { deptStocktakeWindow, stocktakeProgress } from './cycles';
import { loadInventorySettings } from './common';

/** 返回提醒了几条 */
export async function sweepCountReminders(sql: Sql, timeZone: string): Promise<number> {
  const win = await deptStocktakeWindow(sql, timeZone);
  if (!win.active) return 0;
  const today = todayIn(timeZone);
  const assetPeriod = assetPeriodStart(today, (await loadInventorySettings(sql)).assetCountMonths);
  const due = await sql<{ warehouseId: number; departmentId: number; name: string; headId: number; kind: 'stock' | 'assets'; period: string }[]>`
    SELECT w.id AS warehouse_id, d.id AS department_id, d.name, h.id AS head_id, k.kind, k.period::text AS period
    FROM warehouses w JOIN departments d ON d.id = w.department_id AND d.active JOIN staff h ON h.id = d.head_id AND h.active,
         (VALUES ('stock', ${win.from}::date), ('assets', ${assetPeriod}::date)) AS k (kind, period)
    WHERE w.store_id = ${currentStoreId()}
      AND NOT EXISTS (SELECT 1 FROM stock_count_reminders r WHERE r.warehouse_id = w.id AND r.kind = k.kind AND r.period = k.period)
    ORDER BY w.id, k.kind LIMIT 100`;
  let sent = 0;
  await eachIsolated(
    due,
    (r) =>
      sql.begin(async (tx) => {
        await setTxTimeouts(tx);
        // 先占住这一期：两台服务器同时跑也只发一次
        const [mine] = await tx`INSERT INTO stock_count_reminders (warehouse_id, kind, period) VALUES (${r.warehouseId}, ${r.kind}, ${r.period}) ON CONFLICT DO NOTHING RETURNING kind`;
        if (!mine) return;
        let body: string;
        if (r.kind === 'stock') {
          const [p] = await stocktakeProgress(tx, [{ id: r.warehouseId, name: r.name, kind: 'department', departmentId: r.departmentId }], win);
          if (p!.done) return;
          body = `本月还有 ${p!.required - p!.counted} 样东西没盘。`;
        } else {
          const a = (await assetCountStatus(tx, [r.departmentId], today)).get(r.departmentId)!;
          if (!a.due) return;
          body = `设备和软件账号共 ${a.total} 件，这一期还没盘。开始盘点时会一起带上。`;
        }
        await notify(tx, [r.headId], {
          kind: 'system',
          title: r.kind === 'stock' ? `${r.name}该盘点了` : `${r.name}的设备和账号该盘点了`,
          body,
          link: `/erp/dept-count?dept=${r.departmentId}`,
          ref: { type: 'stock_count', id: r.warehouseId },
        });
        sent += 1;
      }),
    (r) => r.name,
  );
  return sent;
}
