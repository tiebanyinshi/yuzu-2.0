// 事项的操作编号（gf_docs.client_key，唯一）：同一编号原样重提返回原来那个事项；换了人、换了内容的拒绝。
import { isUniqueViolation, type Db, type Sql, type Tx } from '../../db';
import { conflict } from '../../lib/errors';
import { withTx } from '../../lib/tx';

export interface DocKey {
  clientKey: string;
  /** 发起人：别人的编号不认 */
  actorId: number;
  requestHash: string;
  /** 对不上时的提示 */
  mismatch: string;
}

/** 这个编号建过的事项；没建过返回 null */
export async function docByKey(db: Db, k: DocKey): Promise<number | null> {
  const [r] = await db<{ id: number; createdBy: number; requestHash: string }[]>`SELECT id, created_by, request_hash FROM gf_docs WHERE client_key = ${k.clientKey}`;
  if (!r) return null;
  if (Number(r.createdBy) !== k.actorId || r.requestHash !== k.requestHash) throw conflict('IDEMPOTENCY_CONFLICT', k.mismatch);
  return Number(r.id);
}

/** 新建一个事项，返回它的编号。同一编号并发进来、撞了唯一约束的，回滚以后返回先建好的那个；lock 是查之前要先取的编号锁 */
export async function createDocOnce(sql: Sql, k: DocKey, create: (tx: Tx) => Promise<number>, lock?: (tx: Tx, clientKey: string) => PromiseLike<unknown>): Promise<number> {
  try {
    return await withTx(sql, async (tx) => {
      await lock?.(tx, k.clientKey);
      return (await docByKey(tx, k)) ?? (await create(tx));
    });
  } catch (error) {
    const existing = isUniqueViolation(error, 'gf_docs_client_key_key') ? await docByKey(sql, k) : null;
    if (existing) return existing;
    throw error;
  }
}
