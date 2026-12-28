// 当前没有接入厂商，不向设备发包。把已核对的逐机计划作为联测结果留存，不能据此认定开关机成功。
import { powerCheck, type PowerAction } from '@shared/netcafe-services';
import type { NetcafeReport } from '@shared/netcafe-monitor';
import type { Tx } from '../db';
import type { Deps } from '../lib/context';
import { currentStoreId } from '../lib/store-context';

export async function recordPower(
  tx: Tx,
  row: { id: number; version: number; code: string; eligible: boolean; reason: string },
  direction: PowerAction,
  key: string,
  staffId: number,
  usageId: number | null,
) {
  await tx`INSERT INTO netcafe_power_events(store_id,machine_id,binding_version,code,direction,usage_id,staff_id,client_key,eligible,reason)
 VALUES(${currentStoreId()},${row.id},${row.version},${row.code},${direction},${usageId},${staffId},${key},${row.eligible},${row.reason})`;
}

export async function onNetcafeOpen(tx: Tx, deps: Deps, space: { id: number; code: string }, usageId: number, key: string, staffId: number) {
  const site = deps.config.netcafe;
  if (!site?.features?.includes('power') || site.storeId !== currentStoreId() || !['test', 'demo', 'dev'].includes(deps.config.instance)) return;
  const [row] = await tx<(NetcafeReport & { id: number; version: number })[]>`SELECT id,binding_version AS version,last_seen_at,last_state,conflict_at FROM netcafe_machines
 WHERE store_id=${site.storeId} AND space_id=${space.id}`;
  if (!row) return;
  const reason = powerCheck({ ...row, bound: true, occupied: true, blocked: false }, 'wake', Date.now());
  await recordPower(tx, { ...row, code: space.code, eligible: !reason, reason }, 'wake', key, staffId, usageId);
}
