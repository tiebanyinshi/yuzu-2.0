// 万能卡独立操作日志的实时推送（长轮询唤醒）：
// 硬件柜锁桥实时回调、前台刷卡开锁或后台维护万能卡事务提交后，立即按门店唤醒等待中的长轮询连接，
// 让后台与前台独立日志视图在 0.5 秒内自动出现新记录，跨进程场景由每 2 秒轻量检查兜底。

import { waiterSet } from '../../lib/waiters';

export const MASTER_TAG_LIVE_RECHECK_MS = 2_000;

const waitersByStore = new Map<number, ReturnType<typeof waiterSet>>();

/** 本店万能卡日志有新增：立即叫醒所有等待中的长轮询 */
export function wakeMasterTagLogWatchers(storeId: number): void {
  waitersByStore.get(storeId)?.wake();
}

/** 等待本店万能卡日志更新，或 ms 毫秒超时（先到先返） */
export async function waitForMasterTagLogChange(storeId: number, ms: number, signal?: AbortSignal): Promise<void> {
  let set = waitersByStore.get(storeId);
  if (!set) {
    set = waiterSet();
    waitersByStore.set(storeId, set);
  }
  await set.wait(ms, signal);
  if (!set.size && waitersByStore.get(storeId) === set) waitersByStore.delete(storeId);
}
