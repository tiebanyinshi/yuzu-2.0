// 网吧 N1：已认证的机位只取自己这张使用单。调用方先核对外壳凭据，不能把请求里的台位编号直接传进来。
import { netcafeSeatAt, type NetcafeSeat } from '../../shared/netcafe';
import type { Tx } from '../db';
import { currentStoreId } from '../lib/store-context';
import { getUsage, loadUsageRules } from './usages';

// 原单的台位不可改。计时期间换机只切换使用位置，原计费台和目的台一起保留。
export async function transferAt(tx: Tx, spaceId: number) {
  const [row] = await tx<{ id: number; usageId: number; spaceId: number; targetSpaceId: number; status: 'accepted' | 'done' }[]>`
    SELECT r.id,r.usage_id,r.space_id,r.target_space_id,r.status
    FROM netcafe_requests r JOIN space_usages u ON u.id=r.usage_id AND u.store_id=r.store_id AND u.status='open' AND u.space_id=r.space_id
    WHERE r.store_id=${currentStoreId()} AND r.kind='transfer' AND r.status IN ('accepted','done')
    AND (r.space_id=${spaceId} OR r.target_space_id=${spaceId}) LIMIT 1`;
  return row;
}

/**
 * 调用方在同一份只读快照里查到本机有效绑定，传入绑定的台位和门店服务端时刻。
 * 只读一台，不为每次机位报到拉全场看板。停用、改成房间、不同门店的旧绑定都按未绑定处理。
 */
export async function readNetcafeSeat(tx: Tx, boundSpaceId: number | null, at: Date): Promise<NetcafeSeat> {
  if (boundSpaceId === null) return netcafeSeatAt(null, null, at);
  const [row] = await tx<{ spaceCode: string; businessType: string; maintenance: boolean; usageId: number | null }[]>`
    SELECT s.code AS space_code, s.business_type, coalesce(st.maintenance, false) AS maintenance, u.id AS usage_id
    FROM spaces s
    LEFT JOIN space_room_states st ON st.space_id = s.id AND st.store_id = s.store_id
    LEFT JOIN space_usages u ON u.space_id = s.id AND u.store_id = s.store_id AND u.status = 'open'
    WHERE s.id = ${boundSpaceId} AND s.store_id = ${currentStoreId()} AND s.active AND s.sellable AND st.blocked_at IS NULL`;
  if (!row || !(await loadUsageRules(tx)).leisureTypes?.includes(row.businessType)) return netcafeSeatAt(null, null, at);
  const seat = { spaceId: boundSpaceId, spaceCode: row.spaceCode, maintenance: row.maintenance };
  const move = await transferAt(tx, boundSpaceId);
  if (move && (move.spaceId === boundSpaceId || move.status !== 'done')) return netcafeSeatAt({ ...seat, maintenance: true }, null, at);
  const usageId = move?.usageId ?? row.usageId;
  const usage = row.maintenance || usageId === null ? null : await getUsage(tx, Number(usageId), at);
  if (!move || !usage) return netcafeSeatAt(seat, usage, at);
  const state = netcafeSeatAt({ ...seat, spaceId: move.spaceId, spaceCode: usage.spaceCode }, usage, at);
  return state.status === 'active' ? { ...state, spaceCode: row.spaceCode } : netcafeSeatAt({ ...seat, maintenance: true }, null, at);
}
