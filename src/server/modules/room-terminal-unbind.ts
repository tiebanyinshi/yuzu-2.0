// 房间停用、删除时把绑在上面的包房终端 / 座位屏一起解绑（房间价格表 5e-3d，JG32：「价格表停用、删除房间时包房终端一起解绑」）。
// 走的入口：价格表改房间（停用）、价格表整张导入（表里没有的房间）、旧《房间与房价》导入（文件里没有的房间）、空间台账停用一间、
// 空间台账删除停用的空间（这次以前停用、还绑着的补上）。
// 锁顺序与设备上绑房间一样：先锁 spaces 那一行（停用的 UPDATE 已经锁了），再锁 room_terminals；
// 绑房间那边锁住 spaces 以后看见已停用就拒绝，所以停用以后不会再有新的绑定。解绑只改 active（历史留着），每台记一条审计。
import type { Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { currentStoreId } from '../lib/store-context';

export type RoomRetireReason = '价格表停用房间' | '价格表导入删房间' | '房间与房价导入删房间' | '空间台账停用' | '空间台账删除';

/** 在停用房间的同一个事务里调用（spaces 那几行已经被这次的 UPDATE 锁住）；返回解绑了几台 */
export async function unbindTerminalsOfRoomsTx(tx: Tx, spaceIds: readonly number[], ctx: { actorId: number; at: Date; ip?: string; reason: RoomRetireReason }): Promise<number> {
  if (!spaceIds.length) return 0;
  const ended = await tx<{ id: number; spaceId: number; staffId: number; byDevice: boolean }[]>`
    UPDATE room_terminals SET active = false, ended_by = ${ctx.actorId}, ended_at = ${ctx.at}
    WHERE active AND store_id = ${currentStoreId()} AND space_id IN ${tx(spaceIds.map(Number))}
    RETURNING id, space_id, staff_id, device_hash IS NOT NULL AS by_device`;
  for (const t of ended.sort((a, b) => Number(a.id) - Number(b.id))) {
    await writeAudit(tx, {
      staffId: ctx.actorId,
      action: 'room_terminal_unbind',
      targetType: 'room_terminal',
      targetId: Number(t.id),
      detail: { staffId: Number(t.staffId), spaceId: Number(t.spaceId), byDevice: t.byDevice, reason: ctx.reason },
      ip: ctx.ip,
    });
  }
  return ended.length;
}
