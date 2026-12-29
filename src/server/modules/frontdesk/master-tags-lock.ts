// 万能卡硬件操作会话级咨询锁（2026-12-22，PR #938 审查 P1）：
//   1. master_card_sync:<store>:<masterTagId>：发卡器写万能卡全锁柜权限（事务外调用硬件）期间持有，
//      阻止并发换绑/解绑/停用/软删把旧芯片号释放给普通客人手牌；写卡与主档修改均用非阻塞 try-lock，绝不死锁；
//   2. master_open_flight:<store>:<eventKey>：联网柜锁下发开柜期间持有，阻止相同 eventKey 并发重叠双开，
//      配合 Phase 1 预写入 master_tag_logs 唯一索引占号，在硬件调用前即持久化操作编号且绝不长时间占着数据库事务。

import type { ReservedConnection, Sql, Tx } from '../../db';
import { conflict } from '../../lib/errors';

const syncKey = (store: number, masterTagId: number) => `master_card_sync:${store}:${masterTagId}`;
const openFlightKey = (store: number, eventKey: string) => `master_open_flight:${store}:${eventKey}`;

/** 会话级非阻塞独占锁：保护发卡器写万能卡期间该万能卡的芯片绑定不被并发改走或释放 */
export async function withMasterCardSyncLock<T>(sql: Sql, store: number, masterTagId: number, fn: (conn: ReservedConnection) => Promise<T>): Promise<T> {
  const key = syncKey(store, masterTagId);
  const conn = await sql.reserve();
  let locked = false;
  try {
    const [row] = await conn<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtextextended(${key}, 0)) AS ok`;
    if (!row?.ok) throw conflict('MASTER_CARD_SYNCING', '这张万能卡正在向发卡器写卡，请等待写卡完成后再操作');
    locked = true;
    return await fn(conn);
  } finally {
    if (locked) await conn`SELECT pg_advisory_unlock(hashtextextended(${key}, 0))`.catch(() => undefined);
    conn.release();
  }
}

/** 事务内检查该万能卡未处于发卡器写卡中，并持事务级锁直至提交，防写卡期间换绑/解绑/停用/删除 */
export async function assertMasterCardNotSyncingTx(tx: Tx, store: number, masterTagId: number): Promise<void> {
  const key = syncKey(store, masterTagId);
  const [row] = await tx<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS ok`;
  if (!row?.ok) throw conflict('MASTER_CARD_SYNCING', '这张万能卡正在向发卡器写卡，请等待写卡完成后再修改或更换芯片号');
}

/** 会话级非阻塞独占锁：同一 eventKey 在联网柜锁下发期间互斥，重叠请求立即拒收而不重复开柜 */
export async function withMasterOpenFlightLock<T>(sql: Sql, store: number, eventKey: string, fn: (conn: ReservedConnection) => Promise<T>): Promise<T> {
  const key = openFlightKey(store, eventKey);
  const conn = await sql.reserve();
  let locked = false;
  try {
    const [row] = await conn<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtextextended(${key}, 0)) AS ok`;
    if (!row?.ok) throw conflict('MASTER_OPEN_IN_PROGRESS', '该笔万能卡开柜请求正在向柜锁下发中，请稍候查回结果，切勿重复发起');
    locked = true;
    return await fn(conn);
  } finally {
    if (locked) await conn`SELECT pg_advisory_unlock(hashtextextended(${key}, 0))`.catch(() => undefined);
    conn.release();
  }
}

/** 查询某个 eventKey 此刻是否仍有会话正在向柜锁控制器下发（非阻塞试探，不持锁） */
export async function isMasterOpenInFlight(sql: Sql, store: number, eventKey: string): Promise<boolean> {
  const key = openFlightKey(store, eventKey);
  return sql.begin(async (tx) => {
    const [row] = await tx<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS ok`;
    return !row?.ok;
  });
}
